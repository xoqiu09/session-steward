package core

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/xoqiu09/session-steward/internal/event"
	"github.com/xoqiu09/session-steward/internal/store"
)

// Decision 是面板对一次权限请求的单次决定。
type Decision struct {
	Behavior string `json:"behavior"` // allow | deny
	Message  string `json:"message,omitempty"`
}

var (
	ErrConflict  = errors.New("操作与当前状态冲突")
	ErrForbidden = errors.New("不允许的操作")
	ErrMismatch  = errors.New("请求内容与审批记录不一致")
)

type approvalRow struct {
	kind       string
	sessionID  int64
	workItem   string
	repoID     int64
	fp         string
	tool       string
	preview    string
	handleable bool
	payload    map[string]any
	deadline   string
}

func newID(prefix string) string {
	b := make([]byte, 8)
	rand.Read(b)
	return prefix + "_" + hex.EncodeToString(b)
}

func insertApproval(tx *sql.Tx, a approvalRow, now string) error {
	_, err := insertApprovalID(tx, a, now)
	return err
}

func insertApprovalID(tx *sql.Tx, a approvalRow, now string) (string, error) {
	id := newID(a.kind[:1])
	p, _ := json.Marshal(a.payload)
	if a.payload == nil {
		p = []byte("{}")
	}
	h := 0
	if a.handleable {
		h = 1
	}
	_, err := tx.Exec(`INSERT INTO approvals(id, kind, status, session_id, work_item_id, repo_id, fingerprint, tool_name, preview, handleable, payload, deadline, created_at)
		VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
		id, a.kind, "pending", nullInt(a.sessionID), nullStr(a.workItem), nullInt(a.repoID), a.fp, a.tool, a.preview, h, string(p), a.deadline, now)
	if err != nil {
		return "", err
	}
	return id, store.Touch(tx, now, "approval", id)
}

// upsertAttention 为同一会话和工作项合并重复的决策/提醒条目。
func upsertAttention(tx *sql.Tx, sid int64, kind, preview string, payload map[string]any, occurredAt, now string) error {
	item, err := itemForSessionAt(tx, sid, occurredAt)
	if err != nil {
		return err
	}
	answered, err := hasReplyAtOrAfter(tx, sid, item, occurredAt)
	if err != nil || answered {
		return err
	}
	payload["occurred_at"] = occurredAt
	id, previousAt, err := pendingQuestionFor(tx, sid, kind, item, false)
	if err != nil {
		return err
	}
	if id != "" {
		if occurredAt < previousAt {
			return nil
		}
		// Keep the card ID for notification links and deduplication.
		payload["question_id"] = newID("q")
		p, _ := json.Marshal(payload)
		_, err = tx.Exec(`UPDATE approvals SET work_item_id=?, preview=?, payload=?, created_at=? WHERE id=?`, nullStr(item), preview, string(p), now, id)
		if err == nil {
			err = store.Touch(tx, now, "approval", id)
		}
		return err
	}
	// 高置信求助只取代同一会话和工作项的较早提醒。
	if kind == "decision" {
		id, at, err := pendingQuestionFor(tx, sid, "attention", item, false)
		if err != nil {
			return err
		}
		if id != "" && at <= occurredAt {
			if _, err = tx.Exec(`UPDATE approvals SET status='cancelled', close_reason='superseded', closed_at=? WHERE id=?`, now, id); err != nil {
				return err
			}
		}
	}
	return insertApproval(tx, approvalRow{kind: kind, sessionID: sid, workItem: item, preview: preview, payload: payload}, now)
}

func pendingQuestionFor(tx *sql.Tx, sid int64, kind, item string, native bool) (string, string, error) {
	rows, err := tx.Query(`SELECT id, COALESCE(json_extract(payload,'$.occurred_at'),''), COALESCE(work_item_id,'') FROM approvals
		WHERE session_id=? AND kind=? AND status='pending' AND (work_item_id=? OR work_item_id IS NULL)
		AND (COALESCE(json_extract(payload,'$.source'),'')='native_user_input')=?`, sid, kind, item, native)
	if err != nil {
		return "", "", err
	}
	defer rows.Close()
	for rows.Next() {
		var id, at, owner string
		if err := rows.Scan(&id, &at, &owner); err != nil {
			return "", "", err
		}
		owner, at, err = questionOccurrence(tx, id, sid, owner, at)
		if err != nil {
			return "", "", err
		}
		if at != "" && owner == item {
			return id, at, nil
		}
	}
	return "", "", rows.Err()
}

type questionHistory interface {
	Query(string, ...any) (*sql.Rows, error)
	QueryRow(string, ...any) *sql.Row
}

func questionOccurrence(q questionHistory, id string, sid int64, item, at string) (string, string, error) {
	if at == "" {
		var err error
		at, err = legacyQuestionTime(q, id)
		if err != nil || at == "" {
			return "", "", err
		}
	}
	if item != "" {
		return item, at, nil
	}
	item, err := itemForSessionAt(q, sid, at)
	return item, at, err
}

func restoreQuestionWorkItems(q questionHistory, approvals []Approval) error {
	for i := range approvals {
		a := &approvals[i]
		if a.WorkItemID != nil || a.SessionID == nil || (a.Kind != "decision" && a.Kind != "attention") {
			continue
		}
		var details struct {
			OccurredAt string `json:"occurred_at"`
		}
		if err := json.Unmarshal(a.Payload, &details); err != nil {
			return err
		}
		item, _, err := questionOccurrence(q, a.ID, *a.SessionID, "", details.OccurredAt)
		if err != nil {
			return err
		}
		if item != "" {
			a.WorkItemID = &item
		}
	}
	return nil
}

func hasReplyAtOrAfter(tx *sql.Tx, sid int64, item, at string) (bool, error) {
	rows, err := tx.Query(`SELECT occurred_at FROM events WHERE session_id=? AND kind='prompt' AND occurred_at>=?`, sid, at)
	if err != nil {
		return false, err
	}
	defer rows.Close()
	for rows.Next() {
		var repliedAt string
		if err := rows.Scan(&repliedAt); err != nil {
			return false, err
		}
		replyItem, err := itemForSessionAt(tx, sid, repliedAt)
		if err != nil {
			return false, err
		}
		if replyItem == item {
			return true, nil
		}
	}
	return false, rows.Err()
}

// Legacy questions used the receipt time of the event that created or last updated the row.
// Recover the event time only when a single event agrees with the stored question.
func legacyQuestionTime(q questionHistory, id string) (string, error) {
	rows, err := q.Query(`SELECT e.occurred_at, e.body, a.kind, a.preview, a.tool_name, a.fingerprint, a.payload
		FROM approvals a JOIN events e ON e.session_id=a.session_id AND e.received_at=a.created_at
		WHERE a.id=? AND e.kind IN ('ask','stop','notify_input','tool_pre')`, id)
	if err != nil {
		return "", err
	}
	defer rows.Close()
	var matchedAt string
	for rows.Next() {
		var at, body, kind, preview, tool, fp, payload string
		if err := rows.Scan(&at, &body, &kind, &preview, &tool, &fp, &payload); err != nil {
			return "", err
		}
		var e event.Event
		var origin struct {
			Source    string              `json:"source"`
			Execution permissionExecution `json:"execution"`
		}
		if err := json.Unmarshal([]byte(body), &e); err != nil {
			return "", err
		}
		if err := json.Unmarshal([]byte(payload), &origin); err != nil {
			return "", err
		}
		var matches bool
		switch {
		case kind == "attention":
			matches = e.Kind == event.KindStop && e.EndsWithAsk && preview == nz(e.Text, "最后一条回复以问句结尾")
		case origin.Source == "native_user_input":
			matches = (e.Kind == event.KindToolPre || e.Kind == event.KindNotifyInput) && event.NativeInputTool(e.Source.Provider, e.ToolName) &&
				e.ToolName == tool && e.Fingerprint == fp && e.Preview == preview && origin.Execution.ToolUseID != "" &&
				e.ToolUseID == origin.Execution.ToolUseID && e.SubagentID == origin.Execution.SubagentID
		case e.Kind == event.KindAsk:
			matches = origin.Source == "steward-hook ask" && preview == nz(e.Text, "Agent 请求帮助")
		case e.Kind == event.KindNotifyInput:
			matches = !event.NativeInputTool(e.Source.Provider, e.ToolName) && origin.Source == e.Reason && preview == nz(e.Preview, "Agent 请求输入")
		}
		if matches {
			if matchedAt != "" {
				return "", nil
			}
			matchedAt = at
		}
	}
	return matchedAt, rows.Err()
}

func closeRepliedQuestions(tx *sql.Tx, sid int64, at, now string) error {
	item, err := itemForSessionAt(tx, sid, at)
	if err != nil {
		return err
	}
	rows, err := tx.Query(`SELECT id, COALESCE(work_item_id,''), COALESCE(json_extract(payload,'$.occurred_at'),'') FROM approvals
		WHERE session_id=? AND kind IN ('attention','decision') AND status='pending'
		AND (work_item_id=? OR work_item_id IS NULL)
		AND COALESCE(json_extract(payload,'$.occurred_at'),'') <= ?`, sid, item, at)
	if err != nil {
		return err
	}
	defer rows.Close()
	var answeredIDs []string
	for rows.Next() {
		var id, owner, askedAt string
		if err := rows.Scan(&id, &owner, &askedAt); err != nil {
			return err
		}
		owner, askedAt, err = questionOccurrence(tx, id, sid, owner, askedAt)
		if err != nil {
			return err
		}
		if askedAt != "" && askedAt <= at && owner == item {
			answeredIDs = append(answeredIDs, id)
		}
	}
	if err := rows.Err(); err != nil {
		return err
	}
	for _, id := range answeredIDs {
		if _, err := tx.Exec(`UPDATE approvals SET status='cancelled', close_reason='user_replied', closed_at=? WHERE id=?`, now, id); err != nil {
			return err
		}
	}
	return nil
}

// RequestPermission 由 hook 适配器同步调用：先落库事件，再创建可处理的审批并等待面板决定。
// 返回 ok=false 表示 Steward 不作决定，适配器应回到 Agent 原生审批流程。
func (c *Core) RequestPermission(ctx context.Context, e *event.Event, wait time.Duration) (id string, d Decision, ok bool, err error) {
	return c.RequestPermissionObserved(ctx, e, wait, nil)
}

// RequestPermissionObserved exposes the committed approval ID to a native adapter.
// The observer runs after the waiter is registered and outside database/Core locks.
func (c *Core) RequestPermissionObserved(ctx context.Context, e *event.Event, wait time.Duration, ready func(string)) (id string, d Decision, ok bool, err error) {
	if e.Kind != event.KindPermission {
		return "", d, false, errors.New("不是权限请求事件")
	}
	if event.NativeInputTool(e.Source.Provider, e.ToolName) {
		observed := *e
		observed.Kind, observed.Reason = event.KindNotifyInput, "native_user_input"
		_, err = c.Ingest(ctx, &observed)
		return "", d, false, err // old adapters also return to Claude's native UI
	}
	res, err := c.Ingest(ctx, e)
	if err != nil {
		return "", d, false, err
	}
	if res.Duplicate {
		return "", d, false, nil // 重试的同一请求不再等待，交回原生流程
	}
	deadline := c.St.Now().Add(wait)
	now := c.St.NowTS()
	ch := make(chan Decision, 1)
	err = c.St.Tx(ctx, func(tx *sql.Tx) error {
		execution, err := permissionExecutionFor(tx, res.SessionID, e)
		if err != nil {
			return err
		}
		// 同一 session 之前未处理的观察条目被这次可处理请求取代
		tx.Exec(`UPDATE approvals SET status='cancelled', close_reason='superseded', closed_at=? WHERE kind='permission' AND session_id=? AND handleable=0 AND status='pending'`, now, res.SessionID)
		id, err = insertApprovalID(tx, approvalRow{
			kind: "permission", sessionID: res.SessionID, fp: e.Fingerprint, tool: e.ToolName,
			preview: e.Preview, handleable: true, deadline: store.TS(deadline),
			payload: map[string]any{"event_id": e.EventID, "cwd": e.Cwd, "execution": execution},
		}, now)
		return err
	})
	if err != nil {
		return "", d, false, err
	}
	c.mu.Lock()
	c.waiters[id] = ch
	c.mu.Unlock()
	if ready != nil {
		ready(id)
	}
	c.notify()
	defer func() {
		c.mu.Lock()
		delete(c.waiters, id)
		c.mu.Unlock()
	}()

	timer := time.NewTimer(wait)
	defer timer.Stop()
	select {
	case dec := <-ch:
		if dec.Behavior == "" {
			return id, d, false, nil // 哨兵：已被取消（会话中断等）
		}
		return id, dec, true, nil
	case <-timer.C:
		c.closeApproval(context.Background(), id, "expired", "timeout")
	case <-ctx.Done():
		c.closeApproval(context.Background(), id, "expired", "adapter_disconnected")
	}
	return id, d, false, nil
}

// closeApproval 只关闭仍在 pending/decided 的条目。
func (c *Core) closeApproval(ctx context.Context, id, status, reason string) {
	now := c.St.NowTS()
	c.St.Tx(ctx, func(tx *sql.Tx) error {
		r, err := tx.Exec(`UPDATE approvals SET status=?, close_reason=?, closed_at=? WHERE id=? AND status IN ('pending','decided')`, status, reason, now, id)
		if err != nil {
			return err
		}
		if n, _ := r.RowsAffected(); n > 0 {
			return store.Touch(tx, now, "approval", id)
		}
		return nil
	})
	c.notify()
}

// Decide 处理面板上的决定。必须提供 approval id 与面板看到的指纹，二者都匹配且仍在等待中才生效。
func (c *Core) Decide(ctx context.Context, id, fingerprint string, d Decision) error {
	if d.Behavior != "allow" && d.Behavior != "deny" {
		return errors.New("behavior 只能是 allow 或 deny")
	}
	c.mu.Lock()
	ch, waiting := c.waiters[id]
	c.mu.Unlock()
	now := c.St.Now()
	err := c.panelTx(ctx, func(tx *sql.Tx) error {
		var status, fp, deadline, kind string
		var handleable int
		err := tx.QueryRow(`SELECT status, fingerprint, deadline, kind, handleable FROM approvals WHERE id=?`, id).
			Scan(&status, &fp, &deadline, &kind, &handleable)
		if errors.Is(err, sql.ErrNoRows) {
			return ErrNotFound
		}
		if err != nil {
			return err
		}
		if kind != "permission" || handleable == 0 {
			return errors.New("该请求只能回原界面处理")
		}
		if fp != fingerprint {
			return ErrMismatch
		}
		if status != "pending" {
			return ErrConflict
		}
		if deadline != "" && store.TS(now) > deadline {
			tx.Exec(`UPDATE approvals SET status='expired', close_reason='timeout', closed_at=? WHERE id=?`, store.TS(now), id)
			store.Touch(tx, store.TS(now), "approval", id)
			return ErrConflict
		}
		if !waiting {
			// 适配器已不在等待（例如服务重启后），这个决定无法送达
			tx.Exec(`UPDATE approvals SET status='expired', close_reason='no_waiter', closed_at=? WHERE id=?`, store.TS(now), id)
			store.Touch(tx, store.TS(now), "approval", id)
			return ErrConflict
		}
		if _, err := tx.Exec(`UPDATE approvals SET status='decided', decision=?, decided_at=? WHERE id=?`, d.Behavior, store.TS(now), id); err != nil {
			return err
		}
		return store.Touch(tx, store.TS(now), "approval", id)
	})
	c.notify()
	if err != nil {
		return err
	}
	select {
	case ch <- d:
	default:
	}
	return nil
}

// AckDelivered 由适配器在把决定写回 Agent 后调用。
func (c *Core) AckDelivered(ctx context.Context, id string) error {
	now := c.St.NowTS()
	err := c.St.Tx(ctx, func(tx *sql.Tx) error {
		r, err := tx.Exec(`UPDATE approvals SET status='delivered', delivered_at=? WHERE id=? AND status='decided'`, now, id)
		if err != nil {
			return err
		}
		if n, _ := r.RowsAffected(); n == 0 {
			return ErrConflict
		}
		if err := reconcileDeliveredPermission(tx, id, now); err != nil {
			return err
		}
		return store.Touch(tx, now, "approval", id)
	})
	c.notify()
	return err
}

// Dismiss 关闭决策/提醒/观察类条目（人工确认已处理或忽略）。
func (c *Core) Dismiss(ctx context.Context, id, reason, questionID string) error {
	now := c.St.NowTS()
	err := c.panelTx(ctx, func(tx *sql.Tx) error {
		// A card that has never been replaced uses its own ID. Older clients may omit it only in that case.
		r, err := tx.Exec(`UPDATE approvals SET status='cancelled', close_reason=?, closed_at=?
			WHERE id=? AND status='pending' AND (kind IN ('decision','attention') OR (kind='permission' AND handleable=0))
			AND (COALESCE(json_extract(payload,'$.question_id'),id)=?
				OR (?='' AND json_extract(payload,'$.question_id') IS NULL))`, nz(reason, "dismissed"), now, id, questionID, questionID)
		if err != nil {
			return err
		}
		if n, _ := r.RowsAffected(); n == 0 {
			return fmt.Errorf("%w: 提醒已更新或已处理，请刷新面板", ErrConflict)
		}
		return store.Touch(tx, now, "approval", id)
	})
	c.notify()
	return err
}

// openPermissionIDsBefore 返回该 session 上在 before 之前创建、仍待处理的可处理权限请求。
func openPermissionIDsBefore(tx *sql.Tx, sid int64, before string) []string {
	rows, err := tx.Query(`SELECT id FROM approvals WHERE kind='permission' AND session_id=? AND handleable=1 AND status='pending' AND created_at <= ?`, sid, before)
	if err != nil {
		return nil
	}
	defer rows.Close()
	var ids []string
	for rows.Next() {
		var id string
		rows.Scan(&id)
		ids = append(ids, id)
	}
	return ids
}

// openPermissionIDsByFingerprint 返回与指纹匹配、在 before 之前创建、仍待处理的可处理权限请求。
func openPermissionIDsByFingerprint(tx *sql.Tx, sid int64, fp, before string) []string {
	rows, err := tx.Query(`SELECT id FROM approvals WHERE kind='permission' AND session_id=? AND handleable=1 AND fingerprint=? AND status='pending' AND created_at <= ?`, sid, fp, before)
	if err != nil {
		return nil
	}
	defer rows.Close()
	var ids []string
	for rows.Next() {
		var id string
		rows.Scan(&id)
		ids = append(ids, id)
	}
	return ids
}

// wakeCancelled 用空决定唤醒等待中的适配器，让它们回到原生流程。
func (c *Core) wakeCancelled(ids []string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	for _, id := range ids {
		if ch, ok := c.waiters[id]; ok {
			select {
			case ch <- Decision{}:
			default:
			}
		}
	}
}
