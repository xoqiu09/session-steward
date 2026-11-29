package core

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strconv"
	"strings"

	"github.com/xoqiu09/session-steward/internal/store"
)

const archivePrefix = "repo_archive:"

// Archiving is a reversible display preference. It never changes files, Git,
// work-item acceptance, or the event ledger; old binaries can still open the DB.
type ProjectInfo struct {
	Repo
	ArchivedAt         string `json:"archived_at"`
	TrashedAt          string `json:"trashed_at,omitempty"`
	TrashedFromArchive bool   `json:"trashed_from_archive,omitempty"`
	OpenItems          int    `json:"open_items"`
	Sessions           int    `json:"sessions"`
	Running            int    `json:"running"`
	Pending            int    `json:"pending"`
	// Features、HasStructure 用来判断“可能是误登记的目录”：一项功能、一份结构资料都没有。
	Features     int  `json:"features"`
	HasStructure bool `json:"has_structure"`
}

func (c *Core) Projects(ctx context.Context) ([]ProjectInfo, error) {
	tx, err := c.St.R().BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	rows, err := tx.QueryContext(ctx, `SELECT r.id,r.name,r.common_dir,r.is_git,r.target_ref,COALESCE(m.v,''),
	 (SELECT COUNT(*) FROM work_items w WHERE w.repo_id=r.id AND w.status NOT IN ('done','abandoned')),
	 (SELECT COUNT(*) FROM sessions s WHERE s.repo_id=r.id),
	 (SELECT COUNT(*) FROM sessions s WHERE s.repo_id=r.id AND s.data_source='live' AND s.state IN ('running','waiting_permission')),
	 (SELECT COUNT(*) FROM approvals a LEFT JOIN sessions s ON s.id=a.session_id
	  LEFT JOIN work_items w ON w.id=COALESCE(NULLIF(a.work_item_id,''),
	   CASE WHEN a.kind NOT IN ('decision','attention') THEN
	    (SELECT work_item_id FROM runs WHERE session_id=s.id AND ended_at='' ORDER BY id DESC LIMIT 1) END)
	  WHERE a.status='pending' AND COALESCE(a.repo_id,w.repo_id,
	   CASE WHEN a.kind NOT IN ('decision','attention') THEN s.repo_id END)=r.id), COALESCE(t.v,''),
	 (SELECT COUNT(*) FROM project_features f WHERE f.repo_id=r.id),
	 EXISTS(SELECT 1 FROM meta s WHERE s.k='project_structure:'||r.id)
	 FROM repos r LEFT JOIN meta m ON m.k='repo_archive:'||r.id
	 LEFT JOIN meta t ON t.k='repo_trash:'||r.id
	 WHERE r.id NOT IN (SELECT repo_id FROM repo_aliases) ORDER BY r.name,r.id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []ProjectInfo{}
	for rows.Next() {
		var p ProjectInfo
		var raw string
		if err := rows.Scan(&p.ID, &p.Name, &p.CommonDir, &p.IsGit, &p.TargetRef, &p.ArchivedAt, &p.OpenItems, &p.Sessions, &p.Running, &p.Pending, &raw, &p.Features, &p.HasStructure); err != nil {
			return nil, err
		}
		if raw != "" {
			var info projectTrash
			if json.Unmarshal([]byte(raw), &info) == nil && info.At != "" {
				p.TrashedAt, p.TrashedFromArchive = info.At, info.ArchivedAt != ""
			} else {
				p.TrashedAt = "unknown"
			}
		}
		out = append(out, p)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	rows.Close()
	legacyCounts, err := legacyQuestionProjectCounts(tx)
	if err != nil {
		return nil, err
	}
	activity, err := repoActivities(tx)
	if err != nil {
		return nil, err
	}
	now := c.St.Now()
	for i := range out {
		out[i].Pending += legacyCounts[out[i].ID]
		a := activity[out[i].ID]
		out[i].Activity, out[i].LastActivityAt = a.tier(now), a.Last
	}
	return out, nil
}

func legacyQuestionProjectCounts(tx *sql.Tx) (map[int64]int, error) {
	rows, err := tx.Query(`SELECT id,session_id,COALESCE(json_extract(payload,'$.occurred_at'),'')
		FROM approvals WHERE status='pending' AND kind IN ('decision','attention')
		AND session_id IS NOT NULL AND NULLIF(work_item_id,'') IS NULL AND repo_id IS NULL`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	counts := map[int64]int{}
	for rows.Next() {
		var id, at string
		var sid int64
		if err := rows.Scan(&id, &sid, &at); err != nil {
			return nil, err
		}
		item, askedAt, err := questionOccurrence(tx, id, sid, "", at)
		if err != nil {
			return nil, err
		}
		if askedAt == "" {
			continue
		}
		var repo sql.NullInt64
		if item != "" {
			err = tx.QueryRow(`SELECT repo_id FROM work_items WHERE id=?`, item).Scan(&repo)
		} else {
			// A session-only question can count for a project when the original
			// event confirms the same directory as the session's recorded location.
			err = tx.QueryRow(`SELECT CASE WHEN COUNT(*)=1 AND MIN(json_extract(e.body,'$.cwd'))=s.cwd
				AND s.cwd<>'' THEN s.repo_id END
				FROM sessions s JOIN events e ON e.session_id=s.id
				WHERE s.id=? AND e.occurred_at=? AND e.received_at=(SELECT created_at FROM approvals WHERE id=?)
				AND e.kind IN ('ask','stop','notify_input','tool_pre')`, sid, askedAt, id).Scan(&repo)
		}
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return nil, err
		}
		if repo.Valid {
			counts[repo.Int64]++
		}
	}
	return counts, rows.Err()
}

func (c *Core) ArchiveProjects(ctx context.Context, ids []int64, archived bool) error {
	if len(ids) == 0 || len(ids) > 200 {
		return fmt.Errorf("%w: 请选择 1 至 200 个项目", ErrBadRequest)
	}
	now := c.St.NowTS()
	err := c.St.Tx(ctx, func(tx *sql.Tx) error {
		canonical := map[int64]bool{}
		for _, id := range ids {
			if id <= 0 {
				return ErrBadRequest
			}
			id, err := canonicalRepo(tx, id)
			if err != nil {
				return err
			}
			var exists int
			if err = tx.QueryRow(`SELECT 1 FROM repos WHERE id=?`, id).Scan(&exists); errors.Is(err, sql.ErrNoRows) {
				return ErrNotFound
			} else if err != nil {
				return err
			}
			canonical[id] = true
			if raw, err := projectMeta(tx, trashPrefix+strconv.FormatInt(id, 10)); err != nil {
				return err
			} else if raw != "" {
				return fmt.Errorf("%w: 项目在回收站，请先恢复", ErrConflict)
			}
		}
		for id := range canonical {
			key := archivePrefix + strconv.FormatInt(id, 10)
			if archived {
				if _, err := tx.Exec(`INSERT INTO meta(k,v) VALUES(?,?) ON CONFLICT(k) DO NOTHING`, key, now); err != nil {
					return err
				}
			} else if _, err := tx.Exec(`DELETE FROM meta WHERE k=?`, key); err != nil {
				return err
			}
			if err := store.Touch(tx, now, "project", strconv.FormatInt(id, 10)); err != nil {
				return err
			}
		}
		return nil
	})
	if err == nil {
		c.notify()
	}
	return err
}

func archivedProjects(tx *sql.Tx) (map[int64]bool, error) {
	rows, err := tx.Query(`SELECT k FROM meta WHERE (k LIKE 'repo_archive:%' OR k LIKE 'repo_trash:%') AND v<>''`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[int64]bool{}
	for rows.Next() {
		var key string
		if err := rows.Scan(&key); err != nil {
			return nil, err
		}
		id, err := strconv.ParseInt(strings.TrimPrefix(strings.TrimPrefix(key, archivePrefix), trashPrefix), 10, 64)
		if err == nil {
			out[id] = true
		}
	}
	return out, rows.Err()
}

func keepRows[T any](rows []T, keep func(T) bool) []T {
	out := rows[:0]
	for _, row := range rows {
		if keep(row) {
			out = append(out, row)
		}
	}
	return out
}

// All live views, menu counts and hub exports use the same projection. Historical
// APIs and the underlying records stay intact; restoration immediately reveals them.
func projectVisibility(tx *sql.Tx, s *Snapshot) error {
	hidden, err := archivedProjects(tx)
	if err != nil || len(hidden) == 0 {
		return err
	}
	s.ArchivedProjects = len(hidden)
	trash, err := trashedProjectIDs(tx)
	if err != nil {
		return err
	}
	s.TrashedProjects = len(trash)
	s.ArchivedProjects -= s.TrashedProjects
	items, sessions := map[string]bool{}, map[int64]bool{}
	repoHidden := func(id *int64) bool { return id != nil && hidden[*id] }
	for _, w := range s.WorkItems {
		if repoHidden(w.RepoID) {
			items[w.ID] = true
		}
	}
	for _, x := range s.Sessions {
		if repoHidden(x.RepoID) || items[x.WorkItemID] {
			sessions[x.ID] = true
		}
	}
	s.Repos = keepRows(s.Repos, func(r Repo) bool { return !hidden[r.ID] })
	s.WorkItems = keepRows(s.WorkItems, func(w WorkItem) bool { return !items[w.ID] })
	s.Sessions = keepRows(s.Sessions, func(x Session) bool { return !sessions[x.ID] })
	s.Runs = keepRows(s.Runs, func(r Run) bool { return !items[r.WorkItemID] && !sessions[r.SessionID] })
	s.Approvals = keepRows(s.Approvals, func(a Approval) bool {
		return !repoHidden(a.RepoID) && (a.WorkItemID == nil || !items[*a.WorkItemID]) && (a.SessionID == nil || !sessions[*a.SessionID])
	})
	s.Deps = keepRows(s.Deps, func(d Dep) bool { return !items[d.Upstream] && !items[d.Downstream] })
	s.Attributions = keepRows(s.Attributions, func(a Attribution) bool { return !sessions[a.SessionID] && !items[a.WorkItemID] })
	s.Features = keepRows(s.Features, func(f ProjectFeature) bool { return !hidden[f.RepoID] })
	s.Structures = keepRows(s.Structures, func(p ProjectStructure) bool { return !hidden[p.RepoID] })
	s.Managed = keepRows(s.Managed, func(m ManagedSession) bool { return !hidden[m.RepoID] && !items[m.WorkItemID] })
	s.MergeJobs = keepRows(s.MergeJobs, func(m MergeJob) bool { return !hidden[m.RepoID] && !items[m.WorkItemID] })
	s.SessionUsage = keepRows(s.SessionUsage, func(u SessionUsage) bool { return !sessions[u.SessionID] })
	s.ItemUsage = keepRows(s.ItemUsage, func(u ItemUsage) bool { return !items[u.WorkItemID] })
	s.Handoffs = keepRows(s.Handoffs, func(h Handoff) bool { return !items[h.WorkItemID] })
	s.CheckedRepos = keepRows(s.CheckedRepos, func(id int64) bool { return !hidden[id] })
	s.SummaryRepos = keepRows(s.SummaryRepos, func(id int64) bool { return !hidden[id] })
	return nil
}
