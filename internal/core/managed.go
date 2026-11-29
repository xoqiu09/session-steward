package core

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/xoqiu09/session-steward/internal/event"
	"github.com/xoqiu09/session-steward/internal/gitx"
	"github.com/xoqiu09/session-steward/internal/store"
	"github.com/xoqiu09/session-steward/internal/tmux"
)

// Terminal 抽象托管会话使用的终端复用器（tmux），测试可替换。
type Terminal interface {
	Start(ctx context.Context, name, dir string, env, argv []string) error
	List(ctx context.Context, prefix string) (map[string]tmux.Pane, error)
	Capture(ctx context.Context, name string, lines int) (string, error)
	SendText(ctx context.Context, name, text string) error
	SendKey(ctx context.Context, name, key string) error
	Kill(ctx context.Context, name string) error
}

const managedPrefix = "steward-"

// 托管会话状态。exited/stopped/failed 都不代表工作项完成。
var managedTransitions = map[string][]string{
	"running":  {"starting"},
	"exited":   {"starting", "running"},
	"stopped":  {"starting", "running"},
	"failed":   {"starting"},
	"archived": {"exited", "stopped", "failed"},
}

type ManagedSession struct {
	ID         string `json:"id"`
	RepoID     int64  `json:"repo_id"`
	Agent      string `json:"agent"`
	Title      string `json:"title"`
	WorkItemID string `json:"work_item_id"`
	Worktree   string `json:"worktree"`
	Branch     string `json:"branch"`
	BaseSHA    string `json:"base_sha"`
	TmuxName   string `json:"tmux_name"`
	State      string `json:"state"`
	ExitCode   *int   `json:"exit_code"`
	Error      string `json:"error"`
	SessionID  *int64 `json:"session_id"`
	Takeover   bool   `json:"takeover"`
	CreatedAt  string `json:"created_at"`
	UpdatedAt  string `json:"updated_at"`
}

type LaunchInput struct {
	RepoID int64  `json:"repo_id"`
	Agent  string `json:"agent"`
	Title  string `json:"title"`
}

// AgentSpec 是面板可启动的 Agent。Hooks=false 的 Agent 不发 Steward 事件，只有托管终端画面。
type AgentSpec struct {
	Argv      []string `json:"-"`
	Provider  string   `json:"provider"`
	Hooks     bool     `json:"hooks"`
	PromptArg bool     `json:"prompt_arg"`
}

// AgentInfo 是快照里给面板的 Agent 描述（不含命令）。
type AgentInfo struct {
	Name     string `json:"name"`
	Provider string `json:"provider"`
	Hooks    bool   `json:"hooks"`
}

// AgentNames 返回可从面板启动的 Agent（命令只来自服务配置，面板不能提交命令）。
func (c *Core) AgentNames() []string {
	out := make([]string, 0, len(c.Agents))
	for k := range c.Agents {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}

func (c *Core) AgentInfos() []AgentInfo {
	out := []AgentInfo{}
	for _, n := range c.AgentNames() {
		a := c.Agents[n]
		out = append(out, AgentInfo{Name: n, Provider: nz(a.Provider, n), Hooks: a.Hooks})
	}
	return out
}

func shortID() string {
	b := make([]byte, 4)
	rand.Read(b)
	return hex.EncodeToString(b)
}

func gitWrite(ctx context.Context, dir string, args ...string) (string, error) {
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "git", append([]string{"-C", dir}, args...)...)
	cmd.Env = append(cmd.Environ(), "GIT_TERMINAL_PROMPT=0")
	// git 被取消后，其钩子子进程可能仍占用输出管道；限定等待，避免服务退出被拖住
	cmd.WaitDelay = time.Second
	var out, errb bytes.Buffer
	cmd.Stdout, cmd.Stderr = &out, &errb
	if err := cmd.Run(); err != nil {
		msg := strings.TrimSpace(errb.String())
		if msg == "" {
			msg = err.Error()
		}
		return "", errors.New(msg)
	}
	return strings.TrimSpace(out.String()), nil
}

func (c *Core) worktreeDir(commonDir, repoName, id string) string {
	if c.WorktreeRoot != "" {
		return filepath.Join(c.WorktreeRoot, repoName+"-"+id)
	}
	// 默认与仓库放在同一卷：<仓库所在目录>/<仓库名>.steward-worktrees/<id>
	base := filepath.Dir(commonDir)
	if filepath.Base(commonDir) != ".git" {
		base = commonDir
	}
	return filepath.Join(filepath.Dir(base), filepath.Base(base)+".steward-worktrees", id)
}

// LaunchManaged 在新 worktree/分支中用 tmux 启动 Agent，并在同一事务里登记工作项与托管会话。
func (c *Core) LaunchManaged(ctx context.Context, in LaunchInput) (*ManagedSession, error) {
	return c.launch(ctx, in, launchOpts{})
}

// launchOpts 供交接复用：沿用已有工作项、从指定提交建分支、给 Agent 传入首条提示。
// native=true 时是派活台的 Codex app-server 任务：同样新建分支和 worktree，但不起 tmux，进程由派活台管理。
type launchOpts struct {
	item    string
	baseSHA string
	prompt  string
	native  bool
	inTx    func(tx *sql.Tx, m *ManagedSession, now string) error
}

func (c *Core) launch(ctx context.Context, in LaunchInput, o launchOpts) (*ManagedSession, error) {
	var argv []string
	if o.native {
		in.Agent, argv = "codex", []string{"codex", "app-server"}
	} else {
		if c.ManagedUnavailable != "" {
			return nil, fmt.Errorf("%w: %s", ErrBadRequest, c.ManagedUnavailable)
		}
		if c.Term == nil {
			return nil, fmt.Errorf("%w: 本机未找到 tmux，无法启动托管会话", ErrBadRequest)
		}
		spec, ok := c.Agents[in.Agent]
		if !ok || len(spec.Argv) == 0 {
			return nil, fmt.Errorf("%w: 未配置的 Agent %q", ErrBadRequest, in.Agent)
		}
		argv = append([]string{}, spec.Argv...)
		if o.prompt != "" && spec.PromptArg {
			argv = append(argv, o.prompt)
		}
	}
	title := clip(in.Title)
	if title == "" || utf8.RuneCountInString(title) > 200 {
		return nil, fmt.Errorf("%w: 任务标题为空或过长", ErrBadRequest)
	}
	var common, name, target string
	var isGit bool
	err := c.St.R().QueryRowContext(ctx, `SELECT common_dir,name,is_git,target_ref FROM repos WHERE id=?`, in.RepoID).Scan(&common, &name, &isGit, &target)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	if !isGit {
		return nil, fmt.Errorf("%w: 托管会话需要 Git 项目（用 worktree 隔离）", ErrBadRequest)
	}
	if _, err := os.Stat(common); err != nil {
		return nil, fmt.Errorf("%w: 仓库目录不可用", ErrBadRequest)
	}
	id := shortID()
	dir := c.worktreeDir(common, name, id)
	branch := "steward/" + id

	c.launchMu.Lock()
	base := o.baseSHA
	if base == "" {
		ref := "refs/heads/" + strings.TrimPrefix(target, "refs/heads/")
		base, err = gitWrite(ctx, common, "show-ref", "--verify", "--hash", "--", ref)
		if err != nil {
			// --verify uses the same exit code for a missing ref and a failed lookup.
			_, lookupErr := gitx.Run(ctx, common, "show-ref", "--exists", ref)
			var exitErr *exec.ExitError
			if errors.As(lookupErr, &exitErr) {
				switch exitErr.ExitCode() {
				case 2:
					err = fmt.Errorf("找不到目标分支 %q，请核对项目配置", target)
				case 1:
					err = lookupErr
				}
			}
		}
	}
	if err == nil {
		err = os.MkdirAll(filepath.Dir(dir), 0o755)
	}
	if err == nil {
		_, err = gitWrite(ctx, common, "--git-dir="+common, "worktree", "add", "-b", branch, dir, base)
	}
	c.launchMu.Unlock()
	if err != nil {
		return nil, fmt.Errorf("%w: 创建 worktree 失败：%v", ErrBadRequest, err)
	}
	if real, e := filepath.EvalSymlinks(dir); e == nil {
		dir = real
	}
	now := c.St.NowTS()
	m := &ManagedSession{ID: id, RepoID: in.RepoID, Agent: in.Agent, Title: title, Worktree: dir, Branch: branch, BaseSHA: base, TmuxName: managedPrefix + id, State: "starting", CreatedAt: now, UpdatedAt: now}
	runner, nativeStatus := "tmux", ""
	if o.native {
		m.TmuxName, m.State, runner, nativeStatus = "", "running", "codex_app", "ready"
	}
	err = c.St.Tx(ctx, func(tx *sql.Tx) error {
		item := o.item
		if item == "" {
			var err error
			if item, err = autoItemID(tx, autoRepo{id: in.RepoID, name: name, common: common, git: true}); err != nil {
				return err
			}
			if _, err = tx.Exec(`INSERT INTO work_items(id,repo_id,title,status,branch,needs_merge,merge_state,created_at,updated_at) VALUES(?,?,?,'todo',?,1,'not_ready',?,?)`, item, in.RepoID, title, branch, now, now); err != nil {
				return err
			}
		}
		m.WorkItemID = item
		cmd, _ := json.Marshal(argv)
		if _, err := tx.Exec(`INSERT INTO managed_sessions(id,repo_id,agent,command,title,work_item_id,worktree,branch,base_sha,tmux_name,state,created_at,updated_at,runner,native_status) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
			id, in.RepoID, in.Agent, string(cmd), title, item, dir, branch, base, m.TmuxName, m.State, now, now, runner, nativeStatus); err != nil {
			return err
		}
		if err := managedAudit(tx, id, "launch", in.Agent+" @ "+branch, now); err != nil {
			return err
		}
		if o.inTx != nil {
			if err := o.inTx(tx, m, now); err != nil {
				return err
			}
		}
		if err := store.Touch(tx, now, "work_item", item); err != nil {
			return err
		}
		return store.Touch(tx, now, "managed", id)
	})
	if err != nil {
		gitWrite(context.Background(), common, "--git-dir="+common, "worktree", "remove", "--force", dir)
		gitWrite(context.Background(), common, "--git-dir="+common, "branch", "-D", branch)
		return nil, err
	}
	if o.native {
		c.notify()
		return m, nil
	}
	env := append([]string{"STEWARD_HOME=" + c.StewardHome, "STEWARD_MANAGED_ID=" + id}, c.ManagedEnv...)
	if err := c.Term.Start(ctx, m.TmuxName, dir, env, argv); err != nil {
		c.setManagedState(context.Background(), id, "failed", nil, err.Error(), "")
		m.State, m.Error = "failed", err.Error()
		return m, nil
	}
	c.setManagedState(ctx, id, "running", nil, "", "")
	m.State = "running"
	return m, nil
}

func managedAudit(tx *sql.Tx, id, action, detail, now string) error {
	_, err := tx.Exec(`INSERT INTO managed_audit(managed_id,action,detail,actor,at) VALUES(?,?,?,'panel',?)`, id, action, detail, now)
	return err
}

// setManagedState 只按允许的来源状态迁移；返回是否实际发生迁移。
func (c *Core) setManagedState(ctx context.Context, id, to string, code *int, msg, audit string) (bool, error) {
	from := managedTransitions[to]
	if len(from) == 0 {
		return false, fmt.Errorf("%w: 未知状态 %s", ErrBadRequest, to)
	}
	now := c.St.NowTS()
	changed := false
	err := c.St.Tx(ctx, func(tx *sql.Tx) error {
		q := `UPDATE managed_sessions SET state=?, exit_code=COALESCE(?,exit_code), error=CASE WHEN ?<>'' THEN ? ELSE error END, takeover=CASE WHEN ? IN ('running') THEN takeover ELSE 0 END, updated_at=? WHERE id=? AND state IN (` + strings.TrimSuffix(strings.Repeat("?,", len(from)), ",") + `)`
		args := []any{to, code, msg, msg, to, now, id}
		for _, f := range from {
			args = append(args, f)
		}
		res, err := tx.Exec(q, args...)
		if err != nil {
			return err
		}
		n, _ := res.RowsAffected()
		if n == 0 {
			return nil
		}
		changed = true
		if audit != "" {
			if err := managedAudit(tx, id, audit, msg, now); err != nil {
				return err
			}
		}
		return store.Touch(tx, now, "managed", id)
	})
	if changed {
		c.notify()
	}
	return changed, err
}

func (c *Core) managed(ctx context.Context, id string) (*ManagedSession, error) {
	var m ManagedSession
	var code, sid sql.NullInt64
	err := c.St.R().QueryRowContext(ctx, `SELECT id,repo_id,agent,title,work_item_id,worktree,branch,base_sha,tmux_name,state,exit_code,error,session_id,takeover,created_at,updated_at FROM managed_sessions WHERE id=? AND runner='tmux'`, id).
		Scan(&m.ID, &m.RepoID, &m.Agent, &m.Title, &m.WorkItemID, &m.Worktree, &m.Branch, &m.BaseSHA, &m.TmuxName, &m.State, &code, &m.Error, &sid, &m.Takeover, &m.CreatedAt, &m.UpdatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	if code.Valid {
		v := int(code.Int64)
		m.ExitCode = &v
	}
	if sid.Valid {
		v := sid.Int64
		m.SessionID = &v
	}
	return &m, err
}

// StopManaged 结束 tmux 会话。停止不等于工作项完成，工作项状态不变。
func (c *Core) StopManaged(ctx context.Context, id string) error {
	m, err := c.managed(ctx, id)
	if err != nil {
		return err
	}
	if m.State != "running" && m.State != "starting" {
		return fmt.Errorf("%w: 会话当前为 %s，无需停止", ErrConflict, m.State)
	}
	if err := c.Term.Kill(ctx, m.TmuxName); err != nil {
		return err
	}
	_, err = c.setManagedState(ctx, id, "stopped", nil, "", "stop")
	return err
}

type ArchivePreview struct {
	Dirty    []string `json:"dirty"`
	Revision string   `json:"revision"`
}

func archivePreview(ctx context.Context, m *ManagedSession) (ArchivePreview, error) {
	status, err := gitWrite(ctx, m.Worktree, "status", "--porcelain=v2", "-z", "--no-renames", "--untracked-files=all", "--ignored", "--ignore-submodules=none")
	if err != nil {
		return ArchivePreview{}, err
	}
	preview := ArchivePreview{Dirty: []string{}}
	digest := sha256.New()
	fmt.Fprintf(digest, "%s\x00%s\x00", m.ID, status)
	var paths []string
	listed := make(map[string]bool)
	for record := range strings.SplitSeq(strings.TrimSuffix(status, "\x00"), "\x00") {
		if record == "" {
			continue
		}
		// Porcelain v2 includes staged object IDs and separates paths with NUL.
		columns, label := 2, "??"
		switch record[0] {
		case '!':
			label = "!!"
		case '1':
			columns = 9
		case 'u':
			columns = 11
		}
		fields := strings.SplitN(record, " ", columns)
		if len(fields) != columns {
			return ArchivePreview{}, fmt.Errorf("无法读取改动记录 %q", record)
		}
		if columns > 2 {
			label = strings.ReplaceAll(fields[1], ".", " ")
		}
		path := fields[columns-1]
		preview.Dirty = append(preview.Dirty, fmt.Sprintf("%s %q", label, path))
		paths = append(paths, path)
		listed[path] = true
	}
	tracked, err := gitWrite(ctx, m.Worktree, "ls-files", "-v", "-z")
	if err != nil {
		return ArchivePreview{}, err
	}
	for record := range strings.SplitSeq(tracked, "\x00") {
		// Lowercase means assume-unchanged. S/s means skip-worktree.
		if len(record) < 3 || (record[0] != 'S' && (record[0] < 'a' || record[0] > 'z')) {
			continue
		}
		path := record[2:]
		if listed[path] {
			continue
		}
		if _, err := os.Lstat(filepath.Join(m.Worktree, path)); errors.Is(err, os.ErrNotExist) && (record[0] == 'S' || record[0] == 's') {
			continue // Sparse checkouts normally omit skip-worktree files.
		} else if err != nil && !errors.Is(err, os.ErrNotExist) {
			return ArchivePreview{}, err
		}
		preview.Dirty = append(preview.Dirty, fmt.Sprintf("需核对 %q", path))
		paths = append(paths, path)
		listed[path] = true
		fmt.Fprintf(digest, "%s\x00", record)
	}
	for _, path := range paths {
		root := filepath.Join(m.Worktree, path)
		if err := filepath.WalkDir(root, func(file string, entry fs.DirEntry, err error) error {
			if file == root && errors.Is(err, os.ErrNotExist) {
				fmt.Fprintln(digest, "missing")
				return nil
			}
			if err != nil {
				return err
			}
			info, err := entry.Info()
			if err != nil {
				return err
			}
			fmt.Fprintf(digest, "%q %o\n", file, info.Mode())
			switch {
			case info.IsDir():
				return nil
			case info.Mode()&os.ModeSymlink != 0:
				target, err := os.Readlink(file)
				fmt.Fprintf(digest, "%q\n", target)
				return err
			case info.Mode().IsRegular():
				f, err := os.Open(file)
				if err != nil {
					return err
				}
				defer f.Close()
				content := sha256.New()
				if _, err := io.Copy(content, f); err != nil {
					return err
				}
				digest.Write(content.Sum(nil))
				return nil
			default:
				return fmt.Errorf("无法核对文件 %q", file)
			}
		}); err != nil {
			return ArchivePreview{}, err
		}
	}
	preview.Revision = hex.EncodeToString(digest.Sum(nil))
	return preview, nil
}

// ArchiveManaged 将 worktree 移到旁边的归档目录。有改动时需确认当前预览版本。
func (c *Core) ArchiveManaged(ctx context.Context, id string, force bool, revision string) (ArchivePreview, error) {
	m, err := c.managed(ctx, id)
	if err != nil {
		return ArchivePreview{}, err
	}
	if m.State == "running" || m.State == "starting" {
		return ArchivePreview{}, fmt.Errorf("%w: 请先停止会话再归档", ErrConflict)
	}
	if m.State == "archived" {
		return ArchivePreview{}, fmt.Errorf("%w: 已归档", ErrConflict)
	}
	var common string
	if err := c.St.R().QueryRowContext(ctx, `SELECT common_dir FROM repos WHERE id=?`, m.RepoID).Scan(&common); err != nil {
		return ArchivePreview{}, err
	}
	archiveDir := m.Worktree + ".archived"
	archived := filepath.Join(archiveDir, filepath.Base(m.Worktree))
	detail := "retained worktree: " + archived
	if _, statErr := os.Stat(m.Worktree); statErr == nil {
		preview, err := archivePreview(ctx, m)
		if err != nil {
			return ArchivePreview{}, fmt.Errorf("检查改动失败：%w", err)
		}
		if force && revision != preview.Revision {
			return preview, fmt.Errorf("%w: 目录改动已更新，请核对后重新确认", ErrConflict)
		}
		if len(preview.Dirty) > 0 && !force {
			return preview, fmt.Errorf("%w: worktree 有 %d 处未提交改动，确认后才能移除", ErrConflict, len(preview.Dirty))
		}
		// A save can still arrive after the preview. Move the worktree intact,
		// including its Git index, so that late writes remain recoverable.
		if err := os.Mkdir(archiveDir, 0o700); err != nil {
			return ArchivePreview{}, fmt.Errorf("创建归档目录失败：%w", err)
		}
		if _, err := gitWrite(ctx, common, "--git-dir="+common, "worktree", "move", "--", m.Worktree, archived); err != nil {
			_ = os.Remove(archiveDir) // Only removes the empty container if the move did not happen.
			return ArchivePreview{}, fmt.Errorf("移动 worktree 到 %q 失败：%w", archived, err)
		}
	} else if errors.Is(statErr, os.ErrNotExist) {
		if _, err := os.Stat(archived); errors.Is(err, os.ErrNotExist) {
			detail = "worktree already absent"
			gitWrite(ctx, common, "--git-dir="+common, "worktree", "prune")
		} else if err != nil {
			return ArchivePreview{}, fmt.Errorf("检查归档目录失败：%w", err)
		}
	} else {
		return ArchivePreview{}, fmt.Errorf("检查 worktree 失败：%w", statErr)
	}
	changed, err := c.setManagedState(ctx, id, "archived", nil, "", "")
	if err == nil && changed {
		err = c.St.Tx(ctx, func(tx *sql.Tx) error { return managedAudit(tx, id, "archive", detail, c.St.NowTS()) })
	}
	return ArchivePreview{}, err
}

// SetTakeover 显式切换“接管输入”，每次切换都写审计。
func (c *Core) SetTakeover(ctx context.Context, id string, on bool) error {
	now := c.St.NowTS()
	v, action := 0, "takeover_off"
	if on {
		v, action = 1, "takeover_on"
	}
	err := c.St.Tx(ctx, func(tx *sql.Tx) error {
		res, err := tx.Exec(`UPDATE managed_sessions SET takeover=?, updated_at=? WHERE id=? AND runner='tmux' AND (state='running' OR ?=0)`, v, now, id, v)
		if err != nil {
			return err
		}
		if n, _ := res.RowsAffected(); n == 0 {
			return fmt.Errorf("%w: 会话不存在或未运行", ErrConflict)
		}
		if err := managedAudit(tx, id, action, "", now); err != nil {
			return err
		}
		return store.Touch(tx, now, "managed", id)
	})
	if err == nil {
		c.notify()
	}
	return err
}

var allowedKeys = map[string]bool{"Enter": true, "Escape": true, "C-c": true, "Tab": true, "BSpace": true, "Up": true, "Down": true, "Left": true, "Right": true}

// SendManagedInput 只在接管开启时把输入写入终端；审计只记录长度/按键，不保存输入正文。
func (c *Core) SendManagedInput(ctx context.Context, id, text, key string) error {
	if text != "" && key != "" {
		return fmt.Errorf("%w: text 与 key 只能二选一", ErrBadRequest)
	}
	if key != "" && !allowedKeys[key] {
		return fmt.Errorf("%w: 不支持的按键", ErrBadRequest)
	}
	if text == "" && key == "" {
		return fmt.Errorf("%w: 输入为空", ErrBadRequest)
	}
	if len(text) > 4096 {
		return fmt.Errorf("%w: 输入过长", ErrBadRequest)
	}
	m, err := c.managed(ctx, id)
	if err != nil {
		return err
	}
	if m.State != "running" || !m.Takeover {
		return fmt.Errorf("%w: 终端默认只读，请先开启“接管输入”", ErrConflict)
	}
	detail := "key " + key
	if text != "" {
		detail = fmt.Sprintf("text %d chars", utf8.RuneCountInString(text))
	}
	if err := c.St.Tx(ctx, func(tx *sql.Tx) error { return managedAudit(tx, id, "input", detail, c.St.NowTS()) }); err != nil {
		return err
	}
	if text != "" {
		return c.Term.SendText(ctx, m.TmuxName, text)
	}
	return c.Term.SendKey(ctx, m.TmuxName, key)
}

// lastScreenMax 限制保存的最后画面大小（保留末尾）。
const lastScreenMax = 64 << 10

func redactLastScreen(text string) string {
	lines := strings.Split(text, "\n")
	for i, line := range lines {
		lines[i] = event.Redact(line)
	}
	return strings.Join(lines, "\n")
}

// saveLastScreen 在结束 tmux 会话前保存最后画面。tmux 会话已不存在时没有可保存的内容，不算错误。
func (c *Core) saveLastScreen(ctx context.Context, id, name string) error {
	text, err := c.Term.Capture(ctx, name, 300)
	if err != nil {
		if errors.Is(err, tmux.ErrNoSession) {
			return nil
		}
		return err
	}
	text = redactLastScreen(text)
	if len(text) > lastScreenMax {
		cut := len(text) - lastScreenMax
		for cut < len(text) && !utf8.RuneStart(text[cut]) {
			cut++
		}
		text = text[cut:]
	}
	now := c.St.NowTS()
	return c.St.Tx(ctx, func(tx *sql.Tx) error {
		_, err := tx.Exec(`INSERT INTO managed_screens(managed_id,text,captured_at) VALUES(?,?,?)
			ON CONFLICT(managed_id) DO UPDATE SET text=excluded.text, captured_at=excluded.captured_at`, id, text, now)
		return err
	})
}

// CaptureManaged 读取终端当前画面。已退出的会话返回退出时保存的最后画面。
func (c *Core) CaptureManaged(ctx context.Context, id string) (string, *ManagedSession, error) {
	m, err := c.managed(ctx, id)
	if err != nil {
		return "", nil, err
	}
	if m.State == "archived" || m.State == "failed" || m.State == "stopped" {
		return "", m, nil
	}
	if m.State == "exited" {
		var text string
		err := c.St.R().QueryRowContext(ctx, `SELECT text FROM managed_screens WHERE managed_id=?`, id).Scan(&text)
		if err == nil {
			return redactLastScreen(text), m, nil
		}
		if !errors.Is(err, sql.ErrNoRows) {
			return "", m, err
		}
	}
	text, err := c.Term.Capture(ctx, m.TmuxName, 300)
	if errors.Is(err, tmux.ErrNoSession) {
		return "", m, nil
	}
	return text, m, err
}

// ReconcileManaged 用 tmux 实际状态更新托管会话：服务重启后仍在运行的会话照常接上，
// 已退出的记录退出码，tmux 会话消失的记为已退出（原因写明）。
func (c *Core) ReconcileManaged(ctx context.Context) error {
	if c.Term == nil {
		return nil
	}
	rows, err := c.St.R().QueryContext(ctx, `SELECT id,tmux_name,state,updated_at FROM managed_sessions WHERE runner='tmux' AND state IN ('starting','running')`)
	if err != nil {
		return err
	}
	type row struct{ id, name, state, at string }
	var live []row
	for rows.Next() {
		var r row
		if err := rows.Scan(&r.id, &r.name, &r.state, &r.at); err != nil {
			rows.Close()
			return err
		}
		live = append(live, r)
	}
	rows.Close()
	if len(live) == 0 {
		return nil
	}
	panes, err := c.Term.List(ctx, managedPrefix)
	if err != nil {
		return err
	}
	grace := store.TS(c.St.Now().Add(-10 * time.Second))
	for _, r := range live {
		p, ok := panes[r.name]
		switch {
		case !ok && r.at > grace:
			// 刚启动或刚变更：tmux 服务器可能仍在启动，list 会短暂看不到，不据此判定消失
		case !ok:
			// 列表可能因 tmux 服务器瞬时不可用而为空；逐个确认后才判定消失
			if _, err := c.Term.Capture(ctx, r.name, 1); !errors.Is(err, tmux.ErrNoSession) {
				continue
			}
			c.setManagedState(ctx, r.id, "exited", nil, "tmux 会话已不存在（可能被手动结束或电脑重启）", "")
		case p.Dead:
			// 先保存最后画面再结束 tmux 会话，否则 Agent 崩溃时的输出在 Kill 后就看不到了。
			// 保存失败时本轮不改状态、不 Kill，下一轮对账重试。
			if err := c.saveLastScreen(ctx, r.id, r.name); err != nil {
				continue
			}
			var code *int
			msg := "进程已结束；当前 tmux 未提供退出码"
			if p.HasExitCode {
				v := p.ExitCode
				code, msg = &v, ""
				if v != 0 {
					msg = fmt.Sprintf("进程以退出码 %d 结束", v)
				}
			}
			c.setManagedState(ctx, r.id, "exited", code, msg, "")
			c.Term.Kill(ctx, r.name) // 画面已保存，退出码已记录
		case r.state == "starting":
			c.setManagedState(ctx, r.id, "running", nil, "", "")
		}
	}
	return nil
}

// attachManaged 把落在托管 worktree 里的 hooks 会话关联到该托管会话的工作项（自动 begin）。
// 已有其他归属的会话保持原样。
func attachManaged(tx *sql.Tx, sid int64, l *locInfo, at, now string) error {
	if l == nil || l.worktree == "" {
		return nil
	}
	var id, item string
	err := tx.QueryRow(`SELECT id,work_item_id FROM managed_sessions WHERE worktree=? AND state IN ('starting','running') ORDER BY created_at DESC LIMIT 1`, l.worktree).Scan(&id, &item)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	var open int
	if err := tx.QueryRow(`SELECT COUNT(1) FROM runs WHERE session_id=? AND ended_at=''`, sid).Scan(&open); err != nil {
		return err
	}
	if open == 0 {
		if err := bindRun(tx, sid, item, "managed", at, now); err != nil {
			return err
		}
	}
	res, err := tx.Exec(`UPDATE managed_sessions SET session_id=?, updated_at=? WHERE id=? AND session_id IS NULL`, sid, now, id)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n > 0 {
		return store.Touch(tx, now, "managed", id)
	}
	return nil
}

func (c *Core) readManaged(tx *sql.Tx) ([]ManagedSession, error) {
	rows, err := tx.Query(`SELECT id,repo_id,agent,title,work_item_id,worktree,branch,base_sha,tmux_name,state,exit_code,error,session_id,takeover,created_at,updated_at FROM managed_sessions
		WHERE runner='tmux' AND (state<>'archived' OR updated_at > ?) ORDER BY created_at DESC LIMIT 200`, store.TS(c.St.Now().Add(-24*time.Hour)))
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []ManagedSession
	for rows.Next() {
		var m ManagedSession
		var code, sid sql.NullInt64
		if err := rows.Scan(&m.ID, &m.RepoID, &m.Agent, &m.Title, &m.WorkItemID, &m.Worktree, &m.Branch, &m.BaseSHA, &m.TmuxName, &m.State, &code, &m.Error, &sid, &m.Takeover, &m.CreatedAt, &m.UpdatedAt); err != nil {
			return nil, err
		}
		if code.Valid {
			v := int(code.Int64)
			m.ExitCode = &v
		}
		if sid.Valid {
			v := sid.Int64
			m.SessionID = &v
		}
		out = append(out, m)
	}
	return out, rows.Err()
}

type ManagedAuditEntry struct {
	Action string `json:"action"`
	Detail string `json:"detail"`
	Actor  string `json:"actor"`
	At     string `json:"at"`
	Device string `json:"device,omitempty"`
}

func (c *Core) ManagedAudit(ctx context.Context, id string) ([]ManagedAuditEntry, error) {
	rows, err := c.St.R().QueryContext(ctx, `SELECT action,detail,actor,at FROM managed_audit WHERE managed_id=? ORDER BY id DESC LIMIT 100`, id)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []ManagedAuditEntry{}
	for rows.Next() {
		var a ManagedAuditEntry
		if err := rows.Scan(&a.Action, &a.Detail, &a.Actor, &a.At); err != nil {
			return nil, err
		}
		out = append(out, a)
	}
	return out, rows.Err()
}
