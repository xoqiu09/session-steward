import { isRemote, remoteReadOnlyMessage } from './access'
import { attentionSummary, summaryText } from './today/todayModel'
import { PauseStale, QuickClose, staleDeliveries } from './ui/QuickClose'
import { useEffect, useState } from 'react'
import type { Approval, MergePayload, MergeSyncStatus, Snapshot } from './types'
import { api } from './api'
import { AgentBadge, CopyButton, ErrorLine, useAction } from './bits'
import { field, sourceTag } from './brief'
import { BriefStamp } from './BriefStamp'
import { MergeGate } from './P1'
import { HistoryItems } from './HistoryItems'
import { attentionCount, periodicView, queueLanes, repoLabel, type AdviceGroup, type MergeGroup, type ReviewGroup } from './workbench'
import { ago, approvalRepo, approvalStatusLabel, approvalWorkItemId, itemSignal, itemStatusLabel, scopedAttention, sessionName } from './model'
import { shownNo } from './hub/ids'

function sessionOf(s: Snapshot, id: number | null) {
  return id == null ? undefined : (s.sessions ?? []).find((x) => x.id === id)
}
function repoName(s: Snapshot, id: number | null) {
  return repoLabel(s, id)
}

// 每条待处理都说明：目前做到哪、为什么现在要处理、处理后会怎样。
const WHY: Record<Approval['kind'], [string, string]> = {
  permission: ['Agent 正在等这条命令，处于暂停。', '允许只对本次请求生效；以“已确认继续”为准，送达不等于工具已执行成功。'],
  decision: ['Agent 明确提出了问题，等待你的回答。', '复制恢复命令回到该会话回答；已回答可点“已在原会话回答”记录，不需要回应可点“忽略这条提醒”。'],
  merge: ['分支等待合并批准。', '批准绑定当前源和目标提交，分支变化后作废；“已合并”只由 Git 确认。'],
  attention: ['最后一条回复以问句结尾（低置信）。', '不需要回应时忽略即可，不影响工作项状态。'],
}

function Context({ a, snap }: { a: Approval; snap: Snapshot }) {
  const s = sessionOf(snap, a.session_id)
  const item = (snap.work_items ?? []).find((w) => w.id === approvalWorkItemId(a, s))
  const own = item && s && item.brief?.by_session ? { ...item, brief: item.brief.by_session[String(s.id)] } : item
  const p = own && field(own, 'progress')
  const [why, usual] = WHY[a.kind]
  // 没有恢复命令（例如合成演示里的虚构会话）时，不提示去复制它。
  const after = a.kind === 'decision' && !s?.resume_command ? '回到原会话回答；已回答可点“已在原会话回答”记录，不需要回应可点“忽略这条提醒”。' : usual
  return <div className="q-context">
    {item && <div><b>目前：</b>{p ? <>{p.text} <span className={`src ${sourceTag(p).cls}`}>{sourceTag(p).mark} {sourceTag(p).label}</span> <small className="muted">{ago(p.at, snap.now)}</small></> : <span className="muted">暂无内容回报</span>}</div>}
    <div><b>为什么现在：</b>{why}</div>
    <div className="muted"><b>处理后：</b>{after}</div>
  </div>
}

function WorkName({ a, snap }: { a: Approval; snap: Snapshot }) {
  const s = sessionOf(snap, a.session_id)
  const itemId = approvalWorkItemId(a, s)
  const item = (snap.work_items ?? []).find((w) => w.id === itemId)
  const fallbackTitle = a.kind === 'permission' && s ? sessionName(snap, s).title : '工作内容待登记'
  return <div className="approval-work"><strong>{item?.title || fallbackTitle}</strong><small className="muted">{itemId || (a.kind === 'permission' ? '待关联工作项' : '任务归属未知')}{s ? ` · 会话 #${shownNo(s.id)}` : ''}</small></div>
}

function Section({ title, count, hint, children }: { title: string; count: number; hint?: string; children: React.ReactNode }) {
  if (!count) return null
  return (
    <section className="q-section">
      <h3>
        {title} <span className="count">{count}</span>
      </h3>
      {hint && <p className="hint">{hint}</p>}
      {children}
    </section>
  )
}

function Lifecycle({ a }: { a: Approval }) {
  // 分别显示 已批准 / 已送达 / 已确认继续执行
  const steps: [string, string][] = [
    ['已决定', a.decided_at],
    ['已送达', a.delivered_at],
    ['已确认继续', a.confirmed_at],
  ]
  return (
    <div className="lifecycle">
      {steps.map(([l, t]) => (
        <span key={l} className={t ? 'on' : ''}>{l}</span>
      ))}
    </div>
  )
}

export function PermissionCard({ a, snap }: { a: Approval; snap: Snapshot }) {
  const s = sessionOf(snap, a.session_id)
  const act = useAction()
  const left = a.deadline ? Math.max(0, Math.round((Date.parse(a.deadline) - Date.parse(snap.now)) / 60000)) : null
  const expired = !!a.deadline && Date.parse(a.deadline) <= Date.parse(snap.now)
  const dispatch = snap.dispatch?.find(d => d.work_item_id === (a.work_item_id || s?.work_item_id))
  const dispatchHref = `/?view=dispatch${dispatch ? `&task=${encodeURIComponent(dispatch.managed_id)}` : ''}`
  return (
    <div className="q-card">
      <div className="q-meta">
        {s && <AgentBadge provider={s.provider} client={s.client} />}
        <span className="muted">{repoName(snap, approvalRepo(snap, a))}</span>
        {s?.work_item_id && <span className="pill">{s.work_item_id}</span>}
        <span className="muted right">{ago(a.created_at, snap.now)}</span>
      </div>
      <WorkName a={a} snap={snap} />
      <Context a={a} snap={snap} />
      <pre className="preview">{a.preview || a.tool_name || '权限请求'}</pre>
      {isRemote() && a.status === 'pending' ? <p className="hint">{remoteReadOnlyMessage}</p> : expired ? <p className="hint">请求已过期，等待状态同步；请回原界面处理。</p> : a.tool_name === 'NativeCodexControl' && a.status === 'pending' ? (
        <div className="row"><span className="muted">请在派活台查看完整操作后决定。</span><a className="btn primary" href={dispatchHref}>去派活台查看并处理</a></div>
      ) : a.handleable ? (
        a.status === 'pending' ? (
          <div className="row">
            <button className="btn primary" disabled={isRemote() || act.busy} onClick={() => act.run(() => api.decide(a.id, a.fingerprint, 'allow'))}>允许本次</button>
            <button className="btn" disabled={isRemote() || act.busy} onClick={() => act.run(() => api.decide(a.id, a.fingerprint, 'deny'))}>拒绝</button>
            {left != null && <span className="muted">剩 {left} 分钟，超时后回到原界面审批</span>}
          </div>
        ) : (
          <Lifecycle a={a} />
        )
      ) : (
        <div className="row">
          <span className="pill warn">请回原界面处理</span>
          <span className="muted">这个请求没有经过可接管的 hook，只能在 Agent 界面里批准</span>
          <button disabled={isRemote()} className="btn small" onClick={() => act.run(() => api.dismiss(a, 'handled_elsewhere'))}>已在原会话处理</button>
        </div>
      )}
      {a.status === 'decided' && <p className="hint">面板已作出决定。其他 hook 的拒绝可能优先，以“已确认继续”为准。</p>}
      <ErrorLine msg={act.error} />
    </div>
  )
}

export function DecisionCard({ a, snap }: { a: Approval; snap: Snapshot }) {
  const s = sessionOf(snap, a.session_id)
  const act = useAction()
  const low = a.kind === 'attention'
  const item = (snap.work_items ?? []).find(w => w.id === a.work_item_id)
  const memory = !low && item?.completion_policy === 'auto_history'
  return (
    <div className={`q-card ${low ? 'low' : ''}`} aria-label={memory ? '记忆与偏好待确认' : undefined}>
      <div className="q-meta">
        {s && <AgentBadge provider={s.provider} client={s.client} />}
        <span className="muted">{memory ? '记忆与偏好 · 等你确认' : repoName(snap, approvalRepo(snap, a))}</span>
        {a.work_item_id && <span className="pill">{a.work_item_id}</span>}
        <span className="muted right">{ago(a.created_at, snap.now)}</span>
      </div>
      {memory ? <>
        <div className="approval-work"><strong>这次需要你决定什么</strong></div>
        <p className="q-text memory-question">{a.preview?.trim() || '尚未提供具体问题，请回原会话请 Agent 说明需要确认的内容。'}</p>
        <p className="hint">这是 Agent 提出的待确认内容。普通记忆整理会安静收进历史；请回原会话回答，这里不会直接保存或修改记忆。</p>
      </> : <>
        <WorkName a={a} snap={snap} />
        <Context a={a} snap={snap} />
        <p className="q-text">{a.preview}</p>
      </>}
      <div className="row">
        {s?.resume_command && <CopyButton text={s.resume_command} label="复制恢复命令" />}
        {s?.cwd && <CopyButton text={`cd ${JSON.stringify(s.cwd)}`} label="复制目录" />}
        <button disabled={isRemote()} className="btn small" onClick={() => act.run(() => api.dismiss(a, low ? 'ignored' : 'resolved'))}>{low ? '忽略' : memory ? '已在原会话处理' : '已在原会话回答'}</button>
        {!low && !memory && <button disabled={isRemote()} className="btn small" title="只收起这条提醒，不改工作状态" onClick={() => act.run(() => api.dismiss(a, 'ignored'))}>忽略这条提醒</button>}
      </div>
      <ErrorLine msg={act.error} />
    </div>
  )
}

export function MergeCard({ group, snap, onSelectItem, advice, compact = false }: { group: MergeGroup; snap: Snapshot; onSelectItem: (id: string) => void; advice: AdviceGroup[]; compact?: boolean }) {
  const a = group.primary
  const p = a.payload as unknown as MergePayload
  const item = (snap.work_items ?? []).find((w) => w.id === a.work_item_id)
  const act = useAction()
  return (
    <div className="q-card">
      {!compact && <div className="q-meta">
        <span className="pill">{a.work_item_id}</span>
        <strong className="ellipsis">{item?.title}</strong>
        <span className="muted right">{ago(a.created_at, snap.now)}</span>
      </div>}
      {!compact && <Context a={a} snap={snap} />}
      {compact && <p>请核对本次代码改动，再决定是否合入项目主分支{p.target_ref ? `（${p.target_ref}）` : ''}。</p>}
      {(!compact || group.workItemIds.length > 1) && <div className="merge-members"><strong>本次合并涉及 {group.workItemIds.length} 个工作项</strong>{group.workItemIds.map(id => {
        const w = snap.work_items?.find(w => w.id === id)
        return <button className="btn small" key={id} onClick={() => onSelectItem(id)}>{id} · {w?.title || '工作项'} · {w ? itemStatusLabel[w.status] : '状态待核实'}</button>
      })}<p className="hint">批准只针对下方同一源/目标提交；工作项分别验收。退回会将尚未验收的工作项退回执行中，已验收状态保留。</p></div>}
      {advice.length > 0 && <details><summary>相关进展与需你处理的回报 · {advice.reduce((n,g) => n+g.features.length+g.reported.length,0)} 条</summary>{advice.map(g => <AdvisoryCard key={g.id} group={g} snap={snap} onSelectItem={onSelectItem} />)}</details>}
      <details open={!compact} className="merge-candidate-details"><summary>{compact ? `查看合并信息${typeof p.ahead === 'number' ? ` · ${p.ahead} 个提交` : ''}` : '分支与提交信息'}</summary><div className="mono small">
        {p.source_ref} → {p.target_ref}
        <br />
        {p.ahead} 个提交 · {p.diffstat || '无改动统计'}
        <br />
        源 {p.source_head_sha?.slice(0, 10)} · 目标 {p.target_base_sha?.slice(0, 10)}
      </div></details>
      {group.stale && <p className="warn-line">这组候选已失效，需要先核对最新 {p.target_ref} 并重建候选再审批。</p>}
      {!group.valid && <p className="warn-line">候选信息不完整，等待执行方更新。</p>}
      {!isRemote() && <div className="row">
        {a.status === 'pending' ? (
          <>
            <button className="btn primary" disabled={isRemote() || act.busy || group.stale || !group.valid} onClick={() => act.run(() => api.approveMerge(a.id, p.source_head_sha, p.target_base_sha))}>批准合并</button>
            <button className="btn" disabled={isRemote() || act.busy} onClick={() => act.run(() => api.rejectMerge(a.id, 'rejected'))}>退回</button>
          </>
        ) : (
          <>
            <span className="pill ok">已批准</span>
            {!group.stale && group.valid && <CopyButton text={() => api.mergeInstruction(a.id).then((r) => r.text)} label={p.copied_at ? '再次复制合并指令' : '复制合并指令'} />}
            <span className="muted">{p.copied_at ? '已复制指令，等待 Git 确认合并' : '粘贴到任一会话执行'}</span>
            <button className="btn small" disabled={isRemote() || act.busy} onClick={() => act.run(() => api.rejectMerge(a.id, 'withdrawn'))}>撤回</button>
          </>
        )}
      </div>}
      {isRemote() && <p className="hint">{a.status === 'decided' ? '已批准。' : '待审批。'}{remoteReadOnlyMessage}</p>}
      {!compact && <MergeSyncLine a={a} target={p.target_ref} now={snap.now} />}
      {a.status === 'decided' && <MergeGate snap={snap} a={a} />}
      {compact && <p className="hint">这里只处理代码合并，工作验收单独记录。</p>}
      <ErrorLine msg={act.error} />
    </div>
  )
}

/** 挂了这么久还没合并，多半是已被别的改动取代，提示可以“不再合并”。 */
export const STALE_MERGE_DAYS = 3

/** 远端核对的结果：SS 只认 Git 证据，网页上合并后要等核对读到远端才会自动收起这张卡。 */
export function mergeSyncText(s: MergeSyncStatus | undefined, target: string, now: string): { text: string; warn: boolean } {
  if (!s || !s.checked_at) return { text: '还没有去远端核对过。在网页上合并后，核对读到远端才会自动收起这张卡。', warn: false }
  if (s.state === 'failed' || s.error) {
    const times = (s.failures ?? 0) > 1 ? `（连续 ${s.failures} 次）` : ''
    const ok = s.last_ok ? `上次成功是${ago(s.last_ok, now)}` : '还没有成功过'
    return { text: `远端核对失败${times}：${s.error || '原因不明'}。${ok}；如果已经在网页上合并，暂时还认不出来。`, warn: true }
  }
  if (s.state === 'missing') return { text: '找不到这个项目的目录，没法核对。', warn: true }
  if (s.state === 'local') return { text: `这个仓库没有配置远端，只看本地的 ${target || '目标分支'} 是否已经包含这组改动。`, warn: false }
  return { text: `${ago(s.checked_at, now)}核对过远端：${target || '目标分支'}里还没有这组改动。`, warn: false }
}

function MergeSyncLine({ a, target, now }: { a: Approval; target: string; now: string }) {
  const [status, setStatus] = useState<MergeSyncStatus | undefined>()
  const act = useAction()
  const load = () => api.mergeSync().then((all) => setStatus(all.find((s) => s.repo_id === a.repo_id))).catch(() => { /* 读不到核对状态时只显示默认说明 */ })
  useEffect(() => { load(); const t = window.setInterval(load, 60_000); return () => window.clearInterval(t) }, [a.repo_id]) // eslint-disable-line react-hooks/exhaustive-deps
  const line = mergeSyncText(status, target, now)
  const days = Math.floor((Date.parse(now) - Date.parse(a.created_at)) / 86_400_000)
  return (
    <div className="merge-sync">
      <p className={line.warn ? 'warn-line' : 'hint'}>{line.text}</p>
      {days >= STALE_MERGE_DAYS && <p className="hint">这组合并已经挂了 {days} 天。如果改动已经被别的提交取代，可以选“不再合并”：只关掉这张卡，工作项的状态和验收不变。</p>}
      {!isRemote() && <div className="row">
        <button className="btn small" disabled={act.busy} onClick={() => act.run(async () => { await api.scanMerges(); await load() })}>{act.busy ? '核对中…' : '立即核对'}</button>
        <button className="btn small" disabled={act.busy} onClick={() => { if (window.confirm('不再合并这组改动？只关掉这张合并卡，工作项的状态和验收不变；之后也不会再为它生成合并审批。')) act.run(() => api.dropMerge(a.id)) }}>不再合并</button>
      </div>}
      <ErrorLine msg={act.error} />
    </div>
  )
}

function AdvisoryCard({ group, snap, onSelectItem }: { group: AdviceGroup; snap: Snapshot; onSelectItem: (id: string) => void }) {
  const w = snap.work_items?.find(w => w.id === group.id)
  const count = group.reported.length + group.features.length
  return <div className="q-card advisory-group">
    <div className="q-meta"><span className="pill">{group.id}</span>{w && <span className="pill">{itemStatusLabel[w.status]}</span>}<span className="muted">{count} 条回报 · 计为 1 组</span></div>
    <strong>{w?.title || '工作回报'}</strong>
    <details open={count === 1}><summary>查看需要你处理的事项 · {count} 条</summary>
      {group.reported.map(h => <div className="advisory-entry" key={`report-${h.owner.entry_id}`}>
        <p><b>{h.session && <AgentBadge provider={h.session.provider} />} 会话 #{h.owner.session_id != null && shownNo(h.owner.session_id)}</b></p>
        {h.summary && <p>{h.summary.text}</p>}{h.blocker && <p className="warn-line">卡点：{h.blocker.text}</p>}<p>需要你：{h.next?.text || '回应这个卡点'}</p>
        <BriefStamp snap={snap} value={h.owner} />{h.session?.resume_command && <CopyButton text={h.session.resume_command} label="复制恢复命令" />}
      </div>)}
      {group.features.map(({feature:f,contribution:p}) => <div className="advisory-entry" key={`${f.repo_id}/${f.id}/${p.run_id}`}>
        <strong>{f.title}</strong><p><AgentBadge provider={p.provider} /> 会话 #{shownNo(p.session_id)}</p>{p.blocker && <p className="warn-line">卡点：{p.blocker}</p>}
        <p>需要你：{p.next || '回应此功能卡点'}</p><small className="muted">Agent 自述 · {ago(p.next_at || p.at,snap.now)}</small>
        {sessionOf(snap,p.session_id)?.resume_command && <CopyButton text={sessionOf(snap,p.session_id)!.resume_command} label="复制恢复命令" />}
      </div>)}
    </details>
    <div className="row wrap"><button className="btn small" onClick={() => onSelectItem(group.id)}>查看工作项与验收</button>{w && <QuickClose item={w} />}</div>
  </div>
}

function ReviewCard({ group, snap, onSelectItem }: { group: ReviewGroup; snap: Snapshot; onSelectItem: (id: string) => void }) {
  const w = group.item ?? snap.work_items?.find(w => w.id === group.id)
  return <div className="review-card">
    <div className="q-meta"><span className="pill">{group.id}</span><span className="muted">{w?.completion_policy === 'auto_history' ? '自动任务需要回应' : w?.status === 'review' ? '待验收' : 'Agent 请你审阅'}</span></div>
    <strong>{w?.title || '工作回报'}</strong>
    {group.advice && <details><summary>查看回报与来源 · {group.advice.reported.length + group.advice.features.length} 条</summary><AdvisoryCard group={group.advice} snap={snap} onSelectItem={onSelectItem} /></details>}
    <div className="row wrap"><button className="btn small" onClick={() => onSelectItem(group.id)}>{w?.completion_policy === 'auto_history' ? '查看问题与来源' : '查看交付与验收'}</button>{w && <QuickClose item={w} />}</div>
  </div>
}

export function Queue({ snap, onSelectItem, repoId = 'all', provider = 'all', reviewOpen = false, onReviewOpenChange }: { snap: Snapshot; onSelectItem: (id: string) => void; repoId?: number | 'all'; provider?: string; reviewOpen?: boolean; onReviewOpenChange?: (open: boolean) => void }) {
  const q = scopedAttention(snap, repoId, provider)
  const lanes = queueLanes(q, snap.now)
  const deliveries = lanes.review.filter(g => (g.item ?? snap.work_items?.find(w => w.id === g.id))?.status === 'review').length
  const summary = attentionSummary(snap)
  const recent = (snap.approvals ?? []).filter(a => a.status !== 'pending' && a.status !== 'decided').slice(0, 8)
  const byRepo = new Map<string, MergeGroup[]>()
  for (const g of lanes.merge) {
    const name = repoName(snap, g.primary.repo_id)
    byRepo.set(name, [...(byRepo.get(name) ?? []), g])
  }
  return <div className="queue">
    <div className="queue-counts" aria-label="分别统计审批与验收">
      <div className={lanes.counts.action ? 'has-actions' : ''}><strong>{lanes.counts.action}</strong><span>需审批／决定</span></div>
      <div><strong>{lanes.counts.review}</strong><span>待审阅／验收</span>{lanes.counts.review > 0 && <small>待验收交付 {deliveries} · Agent 交给你 {lanes.counts.review - deliveries}</small>}</div>
    </div>
    {repoId === 'all' && <p className="queue-total" title={summaryText(summary)}>合计要你处理 <b>{summary.total}</b> 件：{summaryText(summary)}。卡住的工作在“每日十分钟”。</p>}
    <p className="hint">“需审批／决定”是当前正式请求；“待审阅／验收”是交付或建议，不是故障数。每项工作只计一次，成功的例行整理收进历史。批准合并和验收交付分别记录。</p>
    <section className="action-queue" aria-label="需审批或决定的事项">
      {lanes.counts.action === 0 && <p className="empty-actions">当前没有需要你审批或决定的正式请求。</p>}
      <Section title="工具权限" count={lanes.permission.length} hint="本次请求有效；超时后回原生审批。">
        {lanes.permission.map(a => <PermissionCard key={a.id} a={a} snap={snap} />)}
      </Section>
      <Section title="需要决定" count={lanes.decision.length} hint="Agent 明确提出的问题，需要回原会话回应。">
        {lanes.decision.map(a => <DecisionCard key={a.id} a={a} snap={snap} />)}
      </Section>
      <Section title="合并审批" count={lanes.merge.length} hint="批准绑定当前源和目标提交；批准后仍需执行合并。">
        {[...byRepo.entries()].map(([name, groups]) => <div className="repo-block" key={name}><h4>{name}</h4>{groups.map(g => <MergeCard key={g.key} group={g} snap={snap} onSelectItem={onSelectItem} advice={[]} />)}</div>)}
      </Section>
    </section>
    <details className="review-queue" open={reviewOpen || undefined} onToggle={e => { if (e.currentTarget.open !== reviewOpen) onReviewOpenChange?.(e.currentTarget.open) }} aria-label="普通待审阅与验收">
      <summary>待审阅／验收 <span className="count">{lanes.counts.review} 项工作</span></summary>
      <p className="hint">交付与功能回报集中在这里。下一步写了“你”，不会自动变成工具审批；每个工作项只计一次。</p>
      <PauseStale items={staleDeliveries(lanes.review.flatMap(g => g.item ? [g.item] : []), snap.now)} />
      {lanes.review.length ? lanes.review.map(g => <ReviewCard key={g.id} group={g} snap={snap} onSelectItem={onSelectItem} />) : <p className="hint">当前没有待审阅交付。</p>}
    </details>
    {lanes.counts.tracking > 0 && <details className="followup-queue"><summary>执行进展与待跟进 <span className="count">{lanes.counts.tracking}</span></summary>
      <p className="hint">已经决定的请求、待执行合并和执行方卡点，不计入上方审批数字。</p>
      {lanes.followingPermission.map(a => <PermissionCard key={a.id} a={a} snap={snap} />)}
      {lanes.followingDecision.map(a => <DecisionCard key={a.id} a={a} snap={snap} />)}
      {lanes.followingMerge.map(g => <MergeCard key={g.key} group={g} snap={snap} onSelectItem={onSelectItem} advice={[]} />)}
      {lanes.blocked.map(w => <button key={w.id} className="q-line" onClick={() => onSelectItem(w.id)}><span className="pill">{w.id}</span><span>{w.title}<small className="block-reason">{itemSignal(snap, w).reason}</small></span></button>)}
    </details>}
    <HistoryItems snap={snap} items={periodicView(snap).history.filter(w => (repoId === 'all' || w.repo_id === repoId) && (provider === 'all' || w.agents.includes(provider)))} onSelect={onSelectItem} />
    {q.attention.length > 0 && <details className="low-confidence"><summary>可能需要关注 {q.attention.length} <span className="muted">（低置信，不计入审批）</span></summary>{q.attention.map(a => <DecisionCard key={a.id} a={a} snap={snap} />)}</details>}
    {recent.length > 0 && <details className="recent"><summary>最近处理 {recent.length}</summary>{recent.map(a => <div key={a.id} className="recent-line"><span className="pill muted">{approvalStatusLabel[a.status]}</span><span className="ellipsis">{a.preview || a.work_item_id}</span><span className="muted">{a.close_reason}</span></div>)}</details>}
  </div>
}

export function queueCount(snap: Snapshot, repoId: number | 'all' = 'all', provider = 'all') {
  const q = scopedAttention(snap, repoId, provider)
  return attentionCount(q)
}
