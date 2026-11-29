package core

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"errors"
	"fmt"
	"os"
	"regexp"
	"strings"

	"github.com/xoqiu09/session-steward/internal/store"
)

var (
	itemIDRe      = regexp.MustCompile(`^[A-Z][A-Z0-9]{0,15}-\d{1,6}$`)
	ErrCycle      = errors.New("依赖会形成环")
	ErrBadRequest = errors.New("参数不合法")
)

var itemStatuses = map[string]bool{"todo": true, "in_progress": true, "blocked": true, "review": true, "done": true, "abandoned": true}

type WorkItemInput struct {
	ID         string `json:"id"`
	RepoID     int64  `json:"repo_id"`
	Title      string `json:"title"`
	Acceptance string `json:"acceptance"`
	Branch     string `json:"branch"`
	NeedsMerge *bool  `json:"needs_merge"`
	SessionID  *int64 `json:"session_id,omitempty"`
	RepoPath   string `json:"repo_path,omitempty"`
}

func (c *Core) CreateWorkItem(ctx context.Context, in WorkItemInput) error {
	in.ID = strings.ToUpper(strings.TrimSpace(in.ID))
	if !itemIDRe.MatchString(in.ID) {
		return fmt.Errorf("%w: 编号格式应为 ABC-123", ErrBadRequest)
	}
	if strings.TrimSpace(in.Title) == "" {
		return fmt.Errorf("%w: 标题不能为空", ErrBadRequest)
	}
	var location *locInfo
	if in.RepoPath != "" {
		if in.RepoID != 0 || c.Loc == nil {
			return fmt.Errorf("%w: 请选择项目或填写项目目录", ErrBadRequest)
		}
		info, err := os.Stat(in.RepoPath)
		if err != nil || !info.IsDir() {
			return fmt.Errorf("%w: 项目目录不存在", ErrBadRequest)
		}
		l := c.Loc.Locate(ctx, in.RepoPath)
		location = &locInfo{l.IsGit, l.CommonDir, l.Worktree, l.Branch, l.RepoName}
	}
	needs := 1
	if in.NeedsMerge != nil && !*in.NeedsMerge {
		needs = 0
	}
	mergeState := "not_ready"
	if needs == 0 {
		mergeState = "none"
	}
	now := c.St.NowTS()
	err := c.panelTx(ctx, func(tx *sql.Tx) error {
		var resolveErr error
		in.RepoID, resolveErr = canonicalRepo(tx, in.RepoID)
		if resolveErr != nil {
			return resolveErr
		}
		if location != nil {
			id, err := ensureRepo(tx, location, now)
			if err != nil {
				return err
			}
			in.RepoID = id
		}
		_, err := tx.Exec(`INSERT INTO work_items(id, repo_id, title, acceptance, branch, needs_merge, merge_state, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)`,
			in.ID, nullInt(in.RepoID), strings.TrimSpace(in.Title), in.Acceptance, strings.TrimSpace(in.Branch), needs, mergeState, now, now)
		if err != nil {
			if strings.Contains(err.Error(), "UNIQUE") {
				return fmt.Errorf("%w: 编号 %s 已存在", ErrBadRequest, in.ID)
			}
			return err
		}
		if in.SessionID != nil {
			var exists int
			if err := tx.QueryRow(`SELECT COUNT(1) FROM sessions WHERE id=?`, *in.SessionID).Scan(&exists); err != nil {
				return err
			}
			if exists == 0 {
				return ErrNotFound
			}
			if err := bindRun(tx, *in.SessionID, in.ID, "manual", now, now); err != nil {
				return err
			}
		}
		return store.Touch(tx, now, "work_item", in.ID)
	})
	c.notify()
	return err
}

type WorkItemPatch struct {
	Management             *WorkManagement `json:"management"`
	Title                  *string         `json:"title"`
	Acceptance             *string         `json:"acceptance"`
	Branch                 *string         `json:"branch"`
	Status                 *string         `json:"status"`
	RepoID                 *int64          `json:"repo_id"`
	ExpectedReviewRevision *string         `json:"expected_review_revision"`
	ExpectedStatus         *string         `json:"expected_status"`
}

// Different review rounds and deliveries have distinct row IDs even when their
// timestamps match. A manual review can have no delivery entry.
const reviewRevisionSQL = `COALESCE((SELECT MAX(id) FROM work_item_state_changes
	WHERE work_item_id=w.id AND status='review' AND old_status<>'review'),0) || ':' ||
	COALESCE((SELECT delivery.id FROM brief_entries delivery
	WHERE delivery.work_item_id=w.id AND delivery.field='stage' AND delivery.source='deliver'
	  AND delivery.flagged='' AND NOT EXISTS (SELECT 1 FROM brief_entries reopened
	    WHERE reopened.work_item_id=w.id AND reopened.field='stage' AND reopened.source='reopened'
	      AND (reopened.at,reopened.id) > (delivery.at,delivery.id))
	ORDER BY delivery.at DESC,delivery.id DESC LIMIT 1),0)`

func reviewRevision(delivery, acceptance string) string {
	return fmt.Sprintf("%s:%x", delivery, sha256.Sum256([]byte(acceptance)))
}

// UpdateWorkItem 是人工操作，可以把工作项改为任意状态（包括待验收、已完成）。
func (c *Core) UpdateWorkItem(ctx context.Context, id string, p WorkItemPatch) error {
	return c.updateWorkItem(ctx, id, p, false)
}

// UpdatePanelWorkItem requires the displayed revision for delivery decisions.
func (c *Core) UpdatePanelWorkItem(ctx context.Context, id string, p WorkItemPatch) error {
	return c.updateWorkItem(ctx, id, p, true)
}

func (c *Core) updateWorkItem(ctx context.Context, id string, p WorkItemPatch, fromPanel bool) error {
	directAccept := p.Status != nil && *p.Status == "done"
	if p.Management != nil && p.Status != nil {
		return fmt.Errorf("%w: 管理操作和执行状态请分开提交", ErrBadRequest)
	}
	if err := validateManagement(p.Management); err != nil {
		return err
	}
	if p.Management != nil {
		switch p.Management.State {
		case "accepted":
			v := "done"
			p.Status = &v
		case "active", "delegated":
			v := "in_progress"
			p.Status = &v
		}
	}
	if p.Status != nil && !itemStatuses[*p.Status] {
		return fmt.Errorf("%w: 未知状态 %s", ErrBadRequest, *p.Status)
	}
	changesReview := p.Status != nil && (*p.Status == "done" || *p.Status == "in_progress" || *p.Status == "abandoned")
	if p.ExpectedReviewRevision != nil && (!changesReview || p.ExpectedStatus != nil) {
		return fmt.Errorf("%w: 处理交付时只需指定交付版本", ErrBadRequest)
	}
	if p.ExpectedStatus != nil && (!changesReview || directAccept || *p.ExpectedStatus == "review" || !itemStatuses[*p.ExpectedStatus]) {
		return fmt.Errorf("%w: 仅在待验收以外开始或管理任务时指定原状态", ErrBadRequest)
	}
	if p.RepoID != nil || p.Branch != nil {
		// Finish any in-flight merge check before changing the project or source branch.
		c.mergeMu.Lock()
		defer c.mergeMu.Unlock()
	}
	now := c.St.NowTS()
	err := c.panelTx(ctx, func(tx *sql.Tx) error {
		var oldStatus string
		var oldRepo int64
		if err := tx.QueryRow(`SELECT status,COALESCE(repo_id,0) FROM work_items WHERE id=?`, id).Scan(&oldStatus, &oldRepo); err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				return ErrNotFound
			}
			return err
		}
		// A panel status change must name the delivery, or explicitly target a
		// non-review status. An old unversioned return can never reopen completed work.
		if p.ExpectedReviewRevision != nil || (fromPanel && changesReview && (oldStatus == "review" || directAccept || p.ExpectedStatus == nil)) {
			stale := fmt.Errorf("%w: 当前待验收交付已变化，请刷新后重新查看", ErrConflict)
			if oldStatus != "review" || p.ExpectedReviewRevision == nil {
				return stale
			}
			var delivery, acceptance string
			if err := tx.QueryRow(`SELECT `+reviewRevisionSQL+`, w.acceptance FROM work_items w WHERE w.id=?`, id).Scan(&delivery, &acceptance); err != nil {
				return err
			}
			if reviewRevision(delivery, acceptance) != *p.ExpectedReviewRevision {
				return stale
			}
			if *p.Status == "done" && p.Acceptance != nil && *p.Acceptance != acceptance {
				return fmt.Errorf("%w: 请先单独保存验收条件，再重新查看交付", ErrConflict)
			}
		}
		if p.ExpectedStatus != nil && oldStatus != *p.ExpectedStatus {
			return fmt.Errorf("%w: 工作状态已变化，请刷新后重新查看", ErrConflict)
		}
		set := []string{"updated_at=?"}
		args := []any{now}
		if p.Title != nil {
			set, args = append(set, "title=?"), append(args, strings.TrimSpace(*p.Title))
		}
		if p.Acceptance != nil {
			set, args = append(set, "acceptance=?"), append(args, *p.Acceptance)
		}
		if p.RepoID != nil {
			repo, err := canonicalRepo(tx, *p.RepoID)
			if err != nil {
				return err
			}
			set, args = append(set, "repo_id=?"), append(args, nullInt(repo))
			if repo != oldRepo {
				set = append(set, "merge_state=CASE WHEN needs_merge=1 THEN 'not_ready' ELSE 'none' END")
				if err := rememberTransferredMergeSource(ctx, tx, id); err != nil {
					return err
				}
				if _, err := tx.Exec(`DELETE FROM meta WHERE k IN (?,?)`, "merge_verified:"+id, "merge_pr:"+id); err != nil {
					return err
				}
				if _, err := tx.Exec(`UPDATE approvals SET status='expired',close_reason='repo_changed',closed_at=? WHERE work_item_id=? AND kind='merge' AND status IN ('pending','decided')`, now, id); err != nil {
					return err
				}
			}
		}
		if p.Branch != nil {
			branch := strings.TrimSpace(*p.Branch)
			set, args = append(set, "branch=?"), append(args, branch)
			if _, err := tx.Exec(`DELETE FROM meta WHERE k=? AND EXISTS (SELECT 1 FROM work_items WHERE id=? AND branch<>?)`,
				"merge_transferred_source:"+id, id, branch); err != nil {
				return err
			}
		}
		if p.Status != nil {
			set, args = append(set, "status=?"), append(args, *p.Status)
			if _, err := tx.Exec(`DELETE FROM meta WHERE k=?`, managementKey(id)); err != nil {
				return err
			}
		}
		args = append(args, id)
		if _, err := tx.Exec(`UPDATE work_items SET `+strings.Join(set, ",")+` WHERE id=?`, args...); err != nil {
			return err
		}
		if p.Status != nil && (oldStatus == "done" || oldStatus == "review" || oldStatus == "abandoned") && (*p.Status == "in_progress" || *p.Status == "todo" || *p.Status == "blocked") {
			for _, f := range []string{"stage", "next_owner"} {
				if _, err := tx.Exec(`INSERT INTO brief_entries(work_item_id,field,text,kind,source,at,created_at) VALUES(?,?,?,'user','reopened',?,?)`, id, f, "unknown", now, now); err != nil {
					return err
				}
			}
		}
		// 已放弃或已完成的工作项，结束其进行中的 run
		if p.Status != nil && (*p.Status == "abandoned" || *p.Status == "done") {
			outcome := "delivered"
			if *p.Status == "abandoned" {
				outcome = "abandoned"
			}
			if _, err := tx.Exec(`UPDATE runs SET ended_at=?, outcome=? WHERE work_item_id=? AND ended_at=''`, now, outcome, id); err != nil {
				return err
			}
		}
		if err := writeManagement(tx, id, now, p.Management); err != nil {
			return err
		}
		return store.Touch(tx, now, "work_item", id)
	})
	c.notify()
	return err
}

// AddDep 添加依赖并在写入前检测环。
func (c *Core) AddDep(ctx context.Context, upstream, downstream, cond string) error {
	if cond == "" {
		cond = "accepted"
	}
	if cond != "accepted" && cond != "merged" {
		return fmt.Errorf("%w: 条件只能是 accepted 或 merged", ErrBadRequest)
	}
	if upstream == downstream {
		return ErrCycle
	}
	now := c.St.NowTS()
	err := c.St.Tx(ctx, func(tx *sql.Tx) error {
		if !itemExists(tx, upstream) || !itemExists(tx, downstream) {
			return ErrNotFound
		}
		// downstream 能否到达 upstream？能则加边后成环
		if reachable(tx, downstream, upstream) {
			return ErrCycle
		}
		changed, err := tx.Exec(`INSERT INTO work_deps(upstream, downstream, cond) VALUES (?,?,?)
			ON CONFLICT(upstream, downstream) DO UPDATE SET cond=excluded.cond WHERE work_deps.cond<>excluded.cond`, upstream, downstream, cond)
		if err != nil {
			return err
		}
		if count, _ := changed.RowsAffected(); count > 0 {
			if _, err := tx.Exec(`UPDATE work_item_clocks SET dependencies_at=? WHERE work_item_id=?`, now, downstream); err != nil {
				return err
			}
		}
		return store.Touch(tx, now, "work_item", downstream)
	})
	c.notify()
	return err
}

func (c *Core) RemoveDep(ctx context.Context, upstream, downstream string) error {
	now := c.St.NowTS()
	err := c.St.Tx(ctx, func(tx *sql.Tx) error {
		changed, err := tx.Exec(`DELETE FROM work_deps WHERE upstream=? AND downstream=?`, upstream, downstream)
		if err != nil {
			return err
		}
		if count, _ := changed.RowsAffected(); count > 0 {
			if _, err := tx.Exec(`UPDATE work_item_clocks SET dependencies_at=? WHERE work_item_id=?`, now, downstream); err != nil {
				return err
			}
		}
		return store.Touch(tx, now, "work_item", downstream)
	})
	c.notify()
	return err
}

// reachable 判断从 from 沿依赖方向（上游→下游）能否到达 to。
func reachable(tx *sql.Tx, from, to string) bool {
	var n int
	tx.QueryRow(`WITH RECURSIVE r(id) AS (
		SELECT ? UNION SELECT d.downstream FROM work_deps d JOIN r ON d.upstream = r.id)
		SELECT COUNT(1) FROM r WHERE id = ?`, from, to).Scan(&n)
	return n > 0
}

// DepSatisfied 根据条件判断一个上游是否满足。已放弃的上游默认不满足。
func DepSatisfied(cond, upStatus, upMerge string) bool {
	switch upStatus {
	case "abandoned":
		return false
	}
	if cond == "merged" {
		return upMerge == "merged" || (upMerge == "none" && upStatus == "done")
	}
	return upStatus == "done"
}

// BindManual 人工把 session 绑定到工作项（最高优先级）。
func (c *Core) BindManual(ctx context.Context, sessionID int64, item string) error {
	now := c.St.NowTS()
	err := c.panelTx(ctx, func(tx *sql.Tx) error {
		var n int
		tx.QueryRow(`SELECT COUNT(1) FROM sessions WHERE id=?`, sessionID).Scan(&n)
		if n == 0 {
			return ErrNotFound
		}
		if err := bindRun(tx, sessionID, item, "manual", now, now); err != nil {
			return err
		}
		return store.Touch(tx, now, "session", "")
	})
	c.notify()
	return err
}

// UnbindTarget identifies the binding that the panel actually displayed. A session
// can move to another item (or start another run of the same item) before the
// request arrives, so the session ID alone is not a safe write target.
type UnbindTarget struct {
	RunID      int64
	WorkItemID string
}

// Unbind ends only the observed run. Identity checks and the write share one
// transaction with attribution changes; a stale panel cannot end a newer run.
func (c *Core) Unbind(ctx context.Context, sessionID int64, outcome string, target UnbindTarget) error {
	if target.RunID <= 0 || target.WorkItemID == "" {
		return fmt.Errorf("%w: 缺少当前绑定的运行身份，请刷新面板后重试", ErrConflict)
	}
	switch outcome {
	case "delivered", "failed", "abandoned", "handed_off", "":
	default:
		return fmt.Errorf("%w: 未知结果 %s", ErrBadRequest, outcome)
	}
	now := c.St.NowTS()
	err := c.panelTx(ctx, func(tx *sql.Tx) error {
		conflict := fmt.Errorf("%w: 会话绑定或运行已变化，请刷新后重新选择；未结束任何运行", ErrConflict)
		var count int
		var runID int64
		var item string
		if err := tx.QueryRow(`SELECT COUNT(*),COALESCE(MIN(id),0),COALESCE(MIN(work_item_id),'') FROM runs WHERE session_id=? AND ended_at=''`, sessionID).Scan(&count, &runID, &item); err != nil {
			return err
		}
		if count == 0 {
			// Repeating an acknowledged operation is harmless only while no newer
			// run has existed for this session, even if that newer run has ended.
			var ended int
			if err := tx.QueryRow(`SELECT COUNT(*) FROM runs r WHERE r.id=? AND r.session_id=? AND r.work_item_id=? AND r.ended_at<>'' AND NOT EXISTS (SELECT 1 FROM runs newer WHERE newer.session_id=r.session_id AND newer.id>r.id)`, target.RunID, sessionID, target.WorkItemID).Scan(&ended); err != nil {
				return err
			}
			if ended == 1 {
				return nil
			}
			return conflict
		}
		if count != 1 || runID != target.RunID || item != target.WorkItemID {
			return conflict
		}
		result, err := tx.Exec(`UPDATE runs SET ended_at=?, outcome=? WHERE id=? AND session_id=? AND work_item_id=? AND ended_at=''`, now, outcome, target.RunID, sessionID, target.WorkItemID)
		if err != nil {
			return err
		}
		if changed, err := result.RowsAffected(); err != nil {
			return err
		} else if changed != 1 {
			return conflict
		}
		return store.Touch(tx, now, "session", "")
	})
	c.notify()
	return err
}

// SetRunOutcome 人工为已结束但结果待定的 run 补记结果。
func (c *Core) SetRunOutcome(ctx context.Context, runID int64, outcome string) error {
	switch outcome {
	case "delivered", "failed", "abandoned", "handed_off":
	default:
		return fmt.Errorf("%w: 未知结果 %s", ErrBadRequest, outcome)
	}
	now := c.St.NowTS()
	err := c.panelTx(ctx, func(tx *sql.Tx) error {
		r, err := tx.Exec(`UPDATE runs SET outcome=? WHERE id=? AND ended_at<>'' AND outcome=''`, outcome, runID)
		if err != nil {
			return err
		}
		if n, err := r.RowsAffected(); err != nil {
			return err
		} else if n == 1 {
			return store.Touch(tx, now, "work_item", "")
		}
		var exists bool
		if err := tx.QueryRow(`SELECT EXISTS(SELECT 1 FROM runs WHERE id=?)`, runID).Scan(&exists); err != nil {
			return err
		}
		if !exists {
			return ErrNotFound
		}
		return fmt.Errorf("%w: 运行尚未结束或结果已补记，请刷新面板", ErrConflict)
	})
	c.notify()
	return err
}

func (c *Core) WorkItemExists(ctx context.Context, id string) bool {
	var n int
	c.St.R().QueryRowContext(ctx, `SELECT COUNT(1) FROM work_items WHERE id=?`, id).Scan(&n)
	return n > 0
}
