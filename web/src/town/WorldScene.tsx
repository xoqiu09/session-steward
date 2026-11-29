import { hasOpenModal } from '../ui/modalLayers'
// 小镇世界：每个项目一个街区，中间是广场。远景只画街区名牌和计数，近景画小人、包裹和任务。只读。
import { useEffect, useId, useMemo, useRef, useState, type PointerEvent as RPointerEvent, type RefObject } from 'react'
import { STALE_REVIEW_MS } from '../workManagement'
import { onRoomRequest, takeRoomRequest, type RoomFocus, type RoomRequest } from './roomRequest'
import { IsoBox, IsoTile, iso, type Pt } from './iso'
import { attentionManaged } from '../workManagement'
import { characterStatusLabel, type BuildingView, type Highlight, type ParcelView, type TownModel } from './townModel'
import {
  Building, HOUSE_SHAPE, Character, liveCharacterName, liveCharacterStatus, DecisionBoard, boardHeight, DispatchTable, FailRack, Parcel, ReviewDesk, StatusPill, Tag, Tree,
  activate, buildingColors, charLook, characterPillName, charMatches, onReviewDesk, parcelMatches, parcelTitle,
  type BuildingShape, type Plot, type Selection,
} from './TownScene'
import {
  CELL_D, CELL_W, FAR_W, INNER_D, INNER_W, areaBox, cellBox, clampCamera, fitCamera, lerpCamera, loadWorldMemo, saveWorldMemo, stableLayout, tourStops, viewBoxOf, zoomAt,
  type Box, type Camera, type Cell, type District, type Tier, type WorldLayout, type WorldMemo,
} from './world'
import type { WorldPlan } from './clusters'
import { InteriorScene } from './InteriorScene'
import { TownGuide } from './TownGuide'
import { TownStructure } from './TownStructure'
import { Bush, Campfire, Fence, Flowers, Lakes, Mound, Pine, Pond, Reeds, Rock, Windmill, YARD_TINT, terrainOf, type Terrain } from './scenery'
import { cellsInView, gridOfView, lakeJoin, sceneryOf, terrainAtCell, tintBlob, type CellScenery } from './terrain'
import { separatePlates, type PlateBox } from './plates'
import { plazaCoreBoxes, treeHidesPlaza } from './plazaView'
import { statusChips, statusOf, sumStatus, type StatusCounts } from './status'
import { Field } from './field'
import { Cart, SHED_MAX, Track, Workshop, shedSeat, shedSpots, type ShedSpot } from './workshop'
import { harvestResult, ripeQueue } from './harvest'
import { AGENTS, agentChips, agentCounts, agentLegend, agentOf, mainAgent, sumAgents, type Agent } from './agents'
import type { Snapshot } from '../types'
import { OVERDUE_MS, autoMoment, canAutoFollow, deliveredAt, localMoment, waitedText, type TownMoment } from './moments'
import { useMoments } from './useMoments'
import { stalledItems, type StalledItem } from './stalled'
import { HouseCard } from './HouseCard'
import { houseInfo } from './houseInfo'
import { MomentCard } from './MomentCard'
import { identityKeys, projectIdentity } from './identity'
import { isRemote as remoteAccess } from '../access'
import { dispatchHref } from '../dispatch/dispatchModel'
import { api } from '../api'
import { ResidentsPanel, ResidentsVillage } from './ResidentVillage'
import { createResidentStore, type ResidentActor, type ResidentStore } from './residentLife'
import type { ResidentId } from './residents'
import { DISTRICT_FOOTPRINT } from './world'
import { ResidentClock } from './residentPresence'
import { ResidentRoomVisitors, ResidentWorldVisitors } from './ResidentVisits'
import { StoryClearing, StoryGrass, storyBlob } from './storybook'
import { WorldRoads, roadCells } from './roads'
import { useTownArt } from './appearance'
import { addPoint, cellOrigin, residentWorld } from './residentTrips'
import { ResidentFollow } from './ResidentFollow'

// 小镇里的浮动面板，面板本身和它的开关按钮都标上同一个名字，点在这些元素以外就收起。
type Popover = 'guide' | 'projects' | 'desk' | 'moments' | 'residents' | 'tools'
const POPOVER_ATTR = 'data-town-popover'

/** 每个街区的退件筐最多摆几个箱子，其余只计数。 */
const BIN_MAX = 2
/** 记住这个浏览器已经看过使用说明。 */
const GUIDE_SEEN = 'ss.town.guideSeen'
/** 告示栏最多钉几张卡片。 */
const BOARD_MAX = 4
/** 视野宽于此时只画村庄名牌（村里的项目合并成一块），中央和野外项目仍各一块。 */
const MAP_W = 3600
/** 视野里的空地多于这么多块时（拉得很远），只给世界范围内的空地画景物，外面只铺地面和地形色。 */
const SCENERY_MAX = 160
/** 地形色斑最多画这么多块。 */
const TINT_MAX = 900
/** 地形色：森林深一点、山坡偏黄、湖边偏青；草甸就是地面本色。 */
const LAND_TINT: Partial<Record<Terrain, string>> = { forest: '#c3d6a6', hill: '#e0dbb8', lake: '#cfe3c2' }

const hash = (s: string) => { let h = 0; for (const ch of s) h = (h * 31 + ch.charCodeAt(0)) | 0; return Math.abs(h) }

interface SceneProps {
  model: TownModel
  /** 派活台发起的工作项（只在本机视图里有）。 */
  dispatch?: { managed_id: string; work_item_id: string; status: string }[]
  /** 有它才在广场摆派活台、在房子门口挂牌子；参数是要直接打开的任务。 */
  onDispatch?: (task?: string) => void
  world: WorldLayout
  view: Box
  far: boolean
  selected: Selection | null
  highlight: Highlight | null
  onSelect: (s: Selection) => void
  changed?: ReadonlySet<string>
  offline?: boolean
  needsYou: (b: BuildingView) => boolean
  /** 停在你手上的工作，按房子分组（只有本机的）。 */
  stalled?: ReadonlyMap<string, StalledItem[]>
  /** 鼠标移到房子上 / 移开：外层据此显示项目概况卡。 */
  onHoverHouse?: (key: string | null, at?: { x: number; y: number }) => void
  /** “按 Agent 看”打开时：按 Agent 着色；focus 非空时只突出这个 Agent 的会话和项目。 */
  agents?: { focus: Agent | null } | null
  momentGlow?: string
  progressSparks?: ReadonlySet<string>
  /** 项目名牌、片区名牌的导航意图：只移动镜头，不进室内、不开详情。 */
  onNavigate?: (t: NavTarget) => void
  /** 刚按片区取景的片区：地图远景下也显示它每个成员的名牌，村名牌让位。 */
  focusArea?: string | null
  residents?: { store: ResidentStore; active: boolean; selected: ResidentId | null; onSelect: (id: ResidentId) => void; onEnter?: (projectId: string) => void; readOnly?: boolean }
  sceneRef?: RefObject<SVGSVGElement | null>
  /** 直播展示：只画房子、作坊、小人和项目名牌；不画告示栏、验收台、退件架、菜地、包裹、路障和各种待办计数。默认照常画。 */
  live?: boolean
  /** 直播展示的标签位置（由展示布局统一避让）：招牌按建筑键、小人标签按小人键，以及两者的放大倍数。 */
  liveDress?: LiveDress
}

export interface LiveDress { signK: number; signs: ReadonlyMap<string, Pt>; pillK: number; pills: ReadonlyMap<string, Pt>; readingKey?: string }

/** 手动导航的目标：项目按稳定项目键（来源设备 + 原始项目编号），片区按片区键。 */
export type NavTarget = { kind: 'project'; id: string } | { kind: 'area'; key: string }

/** 验收台在广场上的位置（广场右后方）。 */
const DESK = { gx: 5.0, gy: 1.2 }
/** 派活台在广场左侧空地，和右后方的验收台、前面的告示栏都隔开。 */
const DISPATCH = { gx: 0.8, gy: 4.2 }

/** 四档建筑：占地、墙色、高度、窗户层数。占满院子后排，远看也认得出大小差别。 */
export const TIERS: Record<Tier, { shape: BuildingShape; w: number; d: number }> = {
  0: { ...DISTRICT_FOOTPRINT[0], shape: { kind: 'cabin', name: '小木屋', h: 48, rise: 38, floors: 1, walls: { top: '#b48a5c', front: '#c99c6a', side: '#ad8152', edge: '#7a5636' } } },
  1: { ...DISTRICT_FOOTPRINT[1], shape: { ...HOUSE_SHAPE, h: 72, rise: 44, floors: 2 } },
  2: { ...DISTRICT_FOOTPRINT[2], shape: { kind: 'workshop', name: '工坊', h: 86, rise: 34, floors: 2, walls: { top: '#e9dcc4', front: '#efe1c8', side: '#dccaa8', edge: '#8f7350' } } },
  3: { ...DISTRICT_FOOTPRINT[3], shape: { kind: 'tower', name: '大楼', h: 196, rise: 30, floors: 5, walls: { top: '#e7e2d6', front: '#f1ece0', side: '#dcd4c3', edge: '#8d8270' } } },
}

export function districtPlot(d: District): Plot {
  const t = TIERS[d.tier]
  return { gx: d.ox + 0.8, gy: d.oy + 0.5, w: t.w, d: t.d, facing: 'x', ...buildingColors(d.b.repo?.id) }
}

export function WorldScene({ model, world, view, far, selected, highlight, onSelect, changed = new Set(), offline = false, needsYou, stalled, onHoverHouse, agents = null, momentGlow, progressSparks, onNavigate, focusArea = null, dispatch = [], onDispatch, residents, sceneRef, live = false, liveDress }: SceneProps) {
  const { illustrated, miniature } = useTownArt()
  const isSel = (kind: Selection['kind'], key: string) => selected?.kind === kind && selected.key === key
  const dim = (match: boolean) => (highlight && !match ? ' is-dim' : '')
  const flash = (key: string) => (changed.has(key) ? ' is-changed' : '')
  const { gx0, gy0, gx1, gy1 } = world.tiles
  const roads = useMemo(() => roadCells(world), [world])

  // 道路：每个街区右侧和前方各一条，贯穿整个世界。
  const cxs = new Set<number>(), cys = new Set<number>()
  for (let gx = gx0; gx < gx1; gx += CELL_W) cxs.add(Math.floor(gx / CELL_W))
  for (let gy = gy0; gy < gy1; gy += CELL_D) cys.add(Math.floor(gy / CELL_D))
  const used = new Set(['0,0', ...world.districts.map((d) => `${d.cell.cx},${d.cell.cy}`), ...world.villages.map((v) => `${v.square.cx},${v.square.cy}`), ...(world.residential ? [`${world.residential.cx},${world.residential.cy}`] : [])])
  // In the broadcast scene the residents share the hidden central plaza: draw its ground once.
  const sharedLivePlaza = live && world.residential?.cx === 0 && world.residential.cy === 0
  const streetCells: Cell[] = [{ cx: 0, cy: 0 }, ...world.districts.filter((d) => d.kind !== 'wild').map((d) => d.cell), ...world.villages.map((v) => v.square), ...(world.residential && !sharedLivePlaza ? [world.residential] : [])]
  // 地形：中央是草地；村庄和野外小屋按名字固定一种。
  const terrainAt = new Map<string, Terrain>([['0,0', 'meadow']])
  for (const v of world.villages) for (const c of v.cells) terrainAt.set(`${c.cx},${c.cy}`, terrainOf(v.key))
  for (const d of world.districts) if (!terrainAt.has(`${d.cell.cx},${d.cell.cy}`)) terrainAt.set(`${d.cell.cx},${d.cell.cy}`, d.kind === 'wild' ? terrainOf(d.key) : 'meadow')
  const tintOf = (c: Cell) => YARD_TINT[terrainAt.get(`${c.cx},${c.cy}`) ?? 'meadow']
  // 空地：视野里所有没有项目的格子都按地形长景物，拖到世界外面也是连着的山水，不是桌子边。
  // 紧挨项目的空地只放矮的花草石头，项目周围保持干净。
  const visible = cellsInView(view).filter((c) => !used.has(`${c.cx},${c.cy}`))
  const inWorld = (c: Cell) => cxs.has(c.cx) && cys.has(c.cy)
  const sceneryCells = visible.length > SCENERY_MAX ? visible.filter(inWorld) : visible
  const isNear = (c: Cell) => { for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) if (used.has(`${c.cx + dx},${c.cy + dy}`)) return true; return false }
  // 路经过的格子不放湖：湖让路，路线和居民存档不动；这些格子按“紧挨项目”只长矮花草。
  const lakeAt = (cx: number, cy: number) => !used.has(`${cx},${cy}`) && terrainAtCell(cx, cy) === 'lake' && !isNear({ cx, cy }) && !roads.has(`${cx},${cy}`)
  const landOf = (c: Cell) => sceneryOf(c, isNear(c) || roads.has(`${c.cx},${c.cy}`), { e: lakeAt(c.cx + 1, c.cy), s: lakeAt(c.cx, c.cy + 1), w: lakeAt(c.cx - 1, c.cy), n: lakeAt(c.cx, c.cy - 1) })
  const empty = sceneryCells.map((c) => ({ c, s: landOf(c) }))
  // 拉得很远时，世界外的空地只画湖（树太多太小，画了也看不清），拉远拉近山水的位置不变。
  if (sceneryCells !== visible) {
    const drawn = new Set(sceneryCells.map((c) => `${c.cx},${c.cy}`))
    for (const c of visible) if (!drawn.has(`${c.cx},${c.cy}`) && terrainAtCell(c.cx, c.cy) === 'lake') empty.push({ c, s: { ...landOf(c), props: [], mounds: [] } })
  }
  // 四格都是湖的交汇点补上水面。按视野内每个湖格的四个角去重，湖格刚出画面时也不露缝。
  const lakeJoins = new Map<string, [number, number][]>()
  for (const { c, s } of empty) {
    if (!s.pond) continue
    for (const cx of [c.cx, c.cx + 1]) for (const cy of [c.cy, c.cy + 1]) {
      if (lakeAt(cx - 1, cy - 1) && lakeAt(cx, cy - 1) && lakeAt(cx - 1, cy) && lakeAt(cx, cy)) lakeJoins.set(`${cx},${cy}`, lakeJoin(cx, cy))
    }
  }
  const ground = gridOfView(view)

  // 角色、包裹的位置，按街区分组：每个街区整体按前后顺序画，后面的不会盖住前面的。
  type Seat = { key: string; c: BuildingView['characters'][number]; plot: Plot; gx: number; gy: number }
  type Slot = { p: ParcelView; at: Pt; stale: boolean; moving: boolean }
  const seatsOf = new Map<string, Seat[]>()
  const slotsOf = new Map<string, Slot[]>()
  const shedsOf = new Map<string, { spot: ShedSpot; more: number }[]>()
  const seats: Seat[] = []
  const charPos = new Map<string, Pt>()
  const itemOwner = new Map<string, string>()
  for (const d of world.districts) {
    const plot = districtPlot(d)
    const mine: Seat[] = [], parcels: Slot[] = []
    // 每个 Agent 一间作坊，它的会话小人站在自己作坊门口（每间最多两个，其余计数）。
    const present = AGENTS.map((a) => a.key).filter((a) => d.b.characters.some((c) => agentOf(c.session) === a))
    const spots = shedSpots(present, d.ox, d.oy)
    shedsOf.set(d.key, spots.map((spot) => {
      // 门口站最需要你的那个：等你决定 > 出错 > 干活 > 其他
      const rank: Record<string, number> = { waiting: 0, error: 1, working: 2, stale: 3 }
      const mineAgent = d.b.characters.filter((c) => agentOf(c.session) === spot.agent).sort((a, b) => (rank[a.status] ?? 4) - (rank[b.status] ?? 4))
      mineAgent.slice(0, SHED_MAX).forEach((c, k) => {
        const [gx, gy] = shedSeat(spot, k)
        mine.push({ key: c.key, c, plot, gx, gy })
        charPos.set(c.key, iso(gx, gy))
        if (c.item) itemOwner.set(c.item.id, c.key)
        const stale = c.status === 'stale'
        for (const r of c.runs.filter((x) => x.phase === 'moving')) parcels.push({ p: r, at: iso(gx - 0.05, gy - 0.43, 12), stale, moving: !stale })
      })
      return { spot, more: Math.max(0, mineAgent.length - SHED_MAX) }
    }))
    d.b.parcels.filter((p) => p.phase === 'failed').slice(0, BIN_MAX).forEach((p, i) => {
      parcels.push({ p, at: iso(d.ox + 2.55 + i * 0.4, d.oy + 7.8, 9), stale: false, moving: false })
    })
    seatsOf.set(d.key, mine)
    slotsOf.set(d.key, parcels.sort((a, b) => a.p.run.id - b.p.run.id))
    seats.push(...mine)
  }
  // 空地和街区一起按前后顺序画：前面一格的树不会被后面的房子盖住。
  const emptyAt = new Map(empty.map((e) => [`__e${e.c.cx},${e.c.cy}`, e]))
  const depthOrder = [{ key: '__plaza', depth: 0, cx: 0 }, ...(world.residential && residents ? [{ key: '__residents', depth: world.residential.cx + world.residential.cy, cx: world.residential.cx }] : []), ...world.districts.map((d) => ({ key: d.key, depth: d.cell.cx + d.cell.cy, cx: d.cell.cx })),
    ...empty.map((e) => ({ key: `__e${e.c.cx},${e.c.cy}`, depth: e.c.cx + e.c.cy, cx: e.c.cx }))]
    .sort((a, b) => a.depth - b.depth || a.cx - b.cx)
  const byKey = new Map(world.districts.map((d) => [d.key, d]))
  const statusAt = new Map(world.districts.map((d) => [d.key, statusOf(d.b, model.pendingApprovals)]))
  const agentAt = new Map(world.districts.map((d) => [d.key, agentCounts(d.b)]))
  const focus = agents?.focus ?? null
  const fadeDistrict = (key: string) => (focus && agentAt.get(key)![focus] === 0 ? ' is-dim' : '')
  const fadeChar = (c: BuildingView['characters'][number]) => (focus && agentOf(c.session) !== focus ? ' is-dim' : '')

  const allParcels = model.buildings.flatMap((b) => b.parcels)
  // 与顶部“待验收”同口径：按待验收的工作项计（不是按运行包裹），验收台列表里的数字也对得上。
  const reviewTotal = model.reviewItems.length
  const failedTotal = allParcels.filter((p) => p.phase === 'failed').length
  const boardModel = { ...model, pendingApprovals: model.pendingApprovals.slice(0, BOARD_MAX) }
  const boardAt = iso(6.0, 8.0)
  const P = world.plaza
  // 画在广场之后的院子树不能挡告示栏和验收台。
  const plazaCore = plazaCoreBoxes(boardAt, boardHeight(BOARD_MAX), { gx: P.ox + DESK.gx, gy: P.oy + DESK.gy })
  const yardTreeClear = (d: District, gx: number, gy: number, k: number) => (d.cell.cx + d.cell.cy < 0 || (d.cell.cx + d.cell.cy === 0 && d.cell.cx <= 0)) || !treeHidesPlaza(iso(gx, gy), k, illustrated, plazaCore)
  // 远景名牌跟着视野放大，拉得再远也认得出项目名。
  const nowMs = Date.parse(model.now) || Date.now()
  const plateK = Math.min(2.4, Math.max(0.8, view.w / 2900))
  // 直播展示：招牌和小人标签按视野放大，镜头再远名字也读得清（约为画面短边的 2.6%）。
  const liveK = live ? Math.max(1, (0.026 * Math.min(view.w, view.h)) / 14) : 1
  const mapMode = view.w > MAP_W
  const onMap = far && mapMode
  // 远景名牌：先算内容和位置，再统一避让，相邻项目的名牌不互相压。
  const plazaStatus = { ...sumStatus([...statusAt.values()]), waiting: model.pendingApprovals.length }
  const plazaPlate = { at: iso(P.ox + INNER_W / 2, P.oy + INNER_D / 2, 110), k: plateK * 1.1, title: '中央广场', chips: agents ? agentChips(sumAgents([...agentAt.values()])) : plateChips(plazaStatus, failedTotal), note: agents ? '没有会话' : '今天很安静' }
  const villagePlates = world.villages.map((v) => {
    const members = world.districts.filter((d) => d.village === v.key)
    const st = sumStatus(members.map((d) => statusAt.get(d.key)!))
    const ag = sumAgents(members.map((d) => agentAt.get(d.key)!))
    return { v, members, ag, tone: toneOf(st, 'plaza'), k: plateK * 1.2, at: iso(v.square.cx * CELL_W + INNER_W / 2, v.square.cy * CELL_D + INNER_D / 2, villageLift(v.square, plateK)), sub: `${members.length} 个项目`,
      chips: agents ? withWaiting(agentChips(ag), st) : plateChips(st, 0), note: agents ? '村里没有会话' : '村里很安静' }
  })
  const districtPlates = world.districts.map((d) => {
    const st = statusAt.get(d.key)!
    const failed = d.b.parcels.filter((p) => p.phase === 'failed').length
    const open = d.b.items.filter((w) => w.status !== 'done' && w.status !== 'abandoned').length
    return { d, tone: toneOf(st, 'calm'), k: plateK * (d.kind === 'wild' ? 0.85 : 1), at: plateAt(d),
      chips: agents ? withWaiting(agentChips(agentAt.get(d.key)!), st) : plateChips(st, failed),
      note: agents ? '没有会话' : open ? `${open} 项未完成 · 没人在干活` : '安静' }
  })
  const plateBox = (key: string, p: { at: Pt; k: number; chips: Chip[]; note: string }, title: string, sub?: string, fixed = false): PlateBox =>
    ({ key, x: p.at[0], y: p.at[1] + 8 * p.k, w: plateWidth(title, sub, p.chips, p.note) * p.k, h: 46 * p.k, fixed })
  const plateLifts = separatePlates([
    plateBox('plaza', plazaPlate, plazaPlate.title, undefined, true),
    ...(onMap ? villagePlates.filter((p) => p.v.key !== focusArea).map((p) => plateBox(`v:${p.v.key}`, p, p.v.name, p.sub)) : []),
    // 地图模式下，村里的项目并进村名牌，不参与避让。
    ...districtPlates.filter(({ d }) => !(onMap && d.village && d.village !== focusArea)).map((p) => plateBox(`d:${p.d.key}`, p, p.d.b.name)),
  ])

  return (
    <svg ref={sceneRef} className={`town-svg is-world${far ? ' is-far' : ''}${far && mapMode ? ' is-map' : ''}${offline ? ' is-offline' : ''}`} viewBox={`${view.x} ${view.y} ${view.w} ${view.h}`}
      role="group" aria-label="工作小镇世界">
      <defs>
        <pattern id="world-grass" width={illustrated ? 240 : 60} height={illustrated ? 120 : 30} patternUnits="userSpaceOnUse">
          {illustrated ? <StoryGrass /> : <path d="M0 15 L30 0 L60 15 L30 30 Z" fill="none" stroke="#b9cba0" strokeWidth="0.8" />}
        </pattern>
      </defs>

      {/* 大地铺满视野（再加世界范围），没有桌子边；上面是成片的地形色 */}
      <IsoTile gx={Math.min(ground.gx0, gx0)} gy={Math.min(ground.gy0, gy0)} w={Math.max(ground.gx1, gx1) - Math.min(ground.gx0, gx0)} d={Math.max(ground.gy1, gy1) - Math.min(ground.gy0, gy0)} fill={miniature ? '#cbdcba' : illustrated ? '#bfcca4' : '#d7e2bf'} />
      {visible.length <= TINT_MAX && visible.map((c) => {
        const tint = LAND_TINT[terrainAtCell(c.cx, c.cy)]
        const ring = tintBlob(c).map(([gx,gy]) => iso(gx,gy))
        return tint ? illustrated ? <path key={`tn${c.cx},${c.cy}`} d={storyBlob(ring)} fill={tint} opacity=".4" aria-hidden="true" /> : <polygon key={`tn${c.cx},${c.cy}`} points={ring.map(p=>p.join(',')).join(' ')} fill={tint} opacity="0.75" aria-hidden /> : null
      })}
      <IsoTile gx={Math.min(ground.gx0, gx0)} gy={Math.min(ground.gy0, gy0)} w={Math.max(ground.gx1, gx1) - Math.min(ground.gx0, gx0)} d={Math.max(ground.gy1, gy1) - Math.min(ground.gy0, gy0)} fill="url(#world-grass)" />
      <Lakes shapes={empty.flatMap((e) => (e.s.pond ? [e.s.pond] : []))} joins={[...lakeJoins.values()]} />
      {/* 中央与村庄的庭院底色；下方路网另接通空格和野外项目。 */}
      {!illustrated && streetCells.map((c) => <IsoTile key={`st${c.cx},${c.cy}`} gx={c.cx * CELL_W - 1} gy={c.cy * CELL_D - 1} w={CELL_W + 0.1} d={CELL_D + 0.1} fill="#e6d9bd" />)}
      {streetCells.map((c) => illustrated ? <StoryClearing key={`yd${c.cx},${c.cy}`} gx={c.cx*CELL_W} gy={c.cy*CELL_D} w={INNER_W} d={INNER_D} fill={tintOf(c)} opacity={.32} /> : <IsoTile key={`yd${c.cx},${c.cy}`} gx={c.cx * CELL_W} gy={c.cy * CELL_D} w={INNER_W} d={INNER_D} fill={tintOf(c)} />)}
      {/* 野外小屋脚下的空地 */}
      {world.districts.filter((d) => d.kind === 'wild').map((d) => illustrated ? <StoryClearing key={`cl${d.key}`} gx={d.ox+.2} gy={d.oy+.1} w={INNER_W-.4} d={INNER_D-.6} fill={tintOf(d.cell)} /> : <IsoTile key={`cl${d.key}`} gx={d.ox + 0.2} gy={d.oy + 0.1} w={INNER_W - 0.4} d={INNER_D - 0.6} fill={tintOf(d.cell)} />)}
      {/* 与居民实际格边路线共用坐标，空格和野外也保持连通。 */}
      <WorldRoads world={world} />
      {/* 村口小广场：井和村名牌 */}
      {world.villages.map((v) => <VillageSquare key={v.key} cell={v.square} name={v.name} terrain={terrainOf(v.key)} />)}

      {depthOrder.map(({ key }) => {
        const e = emptyAt.get(key)
        if (e) return <g key={key}><EmptyLand s={e.s} /><g data-resident-ground={`${e.c.cx},${e.c.cy}`} /></g>
        if (key === '__residents' && residents && world.residential) return <ResidentsVillage key={key} cell={world.residential} {...residents} far={far} />
        if (key === '__plaza' && live) return null
        if (key === '__plaza') return (
          <g key="__plaza">
            {illustrated ? <StoryClearing gx={P.ox+.4} gy={P.oy+.4} w={INNER_W-.4} d={INNER_D-.4} fill="#e9dcc2" opacity={.7} /> : <IsoTile gx={P.ox + 0.4} gy={P.oy + 0.4} w={INNER_W - 0.4} d={INNER_D - 0.4} fill="#e9dcc2" stroke="#cdbb98" />}
            {/* 告示栏立在广场左前方、卡片多了会长高，验收台和退件架放到右边，不被它挡住 */}
            {!live && <ReviewDesk at={{ gx: P.ox + DESK.gx, gy: P.oy + DESK.gy }} count={reviewTotal} selected={isSel('review-desk', 'review-desk')} dimDesk={dim(highlight === 'review')} onSelect={onSelect} />}
            {/* 验收台上的箱子只是示意，数量看招牌 */}
            {!live && Array.from({ length: Math.min(5, reviewTotal) }, (_, i) => (
              <g key={`rd${i}`} className="town-near town-crate" aria-hidden><TownCrate at={iso(P.ox + DESK.gx + 0.8 + (i % 3) * 0.9, P.oy + DESK.gy + 0.55, 16 + Math.floor(i / 3) * 11)} fill="#d6b27a" tape="#5b6cd8" /></g>
            ))}
            {!live && <FailRack at={{ gx: P.ox + 7.4, gy: P.oy + 5.2 }} count={failedTotal} />}
            {onDispatch && <DispatchTable at={{ gx: P.ox + DISPATCH.gx, gy: P.oy + DISPATCH.gy }} count={dispatch.filter((m) => m.status !== 'desktop').length} onOpen={() => onDispatch()} />}
            {!live && <DecisionBoard place={{ x: boardAt[0], y: boardAt[1], anchor: 'bottom', scale: 1 }} model={boardModel} isSel={(k) => isSel('approval', k)} dimClass={dim(highlight === 'waiting')} onSelect={onSelect} />}
            {!live && model.pendingApprovals.length > BOARD_MAX && <Tag at={[boardAt[0], boardAt[1] + 16]} text={`另有 ${model.pendingApprovals.length - BOARD_MAX} 条在关注队列`} bg="#fffaf0" fg="#6b5a44" small />}
            <g data-resident-ground="0,0" />
          </g>
        )
        const d = byKey.get(key)!
        const plot = districtPlot(d)
        const failed = d.b.parcels.filter((p) => p.phase === 'failed').length
        const h = hash(d.key)
        const lead = agents ? mainAgent(agentAt.get(d.key)!) : null
        return (
          <g key={d.key} className={fadeDistrict(d.key) || undefined} data-live-reading={live && liveDress?.readingKey === d.key ? 'true' : undefined}>
            {lead && <AgentYard d={d} color={AGENTS.find((a) => a.key === lead)!.color} />}
            {yardTreeClear(d, d.ox + 8.6, d.oy + 0.4, 1.1) && (terrainAt.get(`${d.cell.cx},${d.cell.cy}`) === 'forest' || terrainAt.get(`${d.cell.cx},${d.cell.cy}`) === 'hill'
              ? <Pine at={iso(d.ox + 8.6, d.oy + 0.4)} k={0.9 + (h % 3) * 0.1} />
              : <Tree at={iso(d.ox + 8.6, d.oy + 0.4)} k={0.8 + (h % 3) * 0.1} />)}
            {terrainAt.get(`${d.cell.cx},${d.cell.cy}`) === 'hill' && <Rock gx={d.ox + 8.2} gy={d.oy + 4.4} k={1.2} />}
            <Flowers gx={d.ox + 0.2} gy={d.oy + 4.6} seed={h} />
            <Flowers gx={d.ox + 5.0} gy={d.oy + 8.0} seed={h >> 4} />
            {d.kind === 'wild' && <Campfire gx={d.ox + 7.2} gy={d.oy + 2.4} />}
            {d.kind === 'wild' && <Fence gx={d.ox + 0.3} gy={d.oy + INNER_D - 0.5} len={1.9} />}
            {d.kind === 'wild' && <Fence gx={d.ox + 4.6} gy={d.oy + INNER_D - 0.5} len={4.0} />}
            <g onPointerEnter={(e) => onHoverHouse?.(d.b.key, { x: e.clientX, y: e.clientY })} onPointerLeave={() => onHoverHouse?.(null)}
              onFocus={(e) => { const r = (e.target as Element).getBoundingClientRect(); onHoverHouse?.(d.b.key, { x: r.right, y: r.top }) }} onBlur={() => onHoverHouse?.(null)}>
              <Building plot={plot} shape={TIERS[d.tier].shape} b={d.b} selected={isSel('building', d.b.key)} dimClass={dim(false)} onSelect={() => onSelect({ kind: 'building', key: d.b.key })}
                {...(live ? { live, signScale: liveDress?.signK ?? liveK, signAt: liveDress?.signs.get(d.key) } : {})} />
            </g>
            {onDispatch && (() => {
              // 派活台发起的工作在门口挂个牌子，点了直接到那件任务（最近的一件）。
              const ids = new Set(d.b.items.map((w) => w.id))
              const sent = dispatch.filter((m) => ids.has(m.work_item_id))
              if (!sent.length) return null
              return <g className="town-obj" aria-label={`${d.b.name}：派活台发起的任务 ${sent.length} 件`} {...activate(() => onDispatch(sent[0].managed_id))}>
                <Tag at={iso(plot.gx + plot.w / 2 + 1.1, plot.gy + plot.d + 0.2, 26)} text={`派活 · ${sent.length}`} bg="#2b5fd9" fg="#fff" small />
              </g>
            })()}
            {/* 门口的菜地：一棵菜一个工作项，熟了 = 待你验收 */}
            {!live && <Field gx={d.ox + 5.5} gy={d.oy + 4.9} b={d.b} pending={model.pendingApprovals} now={nowMs}
              selectedKey={selected?.kind === 'item' ? selected.key : null} dimClass={dim(highlight === 'review')} onSelect={onSelect} />}
            {momentGlow === d.key && <ellipse className="town-moment-ring" cx={iso(d.ox + 7, d.oy + 6.4)[0]} cy={iso(d.ox + 7, d.oy + 6.4)[1]} rx="112" ry="49" fill="none" stroke="#e07b39" strokeWidth="5" aria-hidden />}
            {progressSparks?.has(d.key) && <text className="town-progress-spark" x={iso(d.ox + 7, d.oy + 6.4, 55)[0]} y={iso(d.ox + 7, d.oy + 6.4, 55)[1]} textAnchor="middle" fontSize="32" fill="#9a540d" aria-hidden>✦</text>}
            {!live && failed > 0 && (
              <g className={`town-failbox${dim(highlight === 'failed')}`}>
                <IsoBox gx={d.ox + 2.35} gy={d.oy + 7.45} w={1.0} d={0.7} h={9} top="#7a3a32" left="#a5483e" right="#8a3c33" />
                <Tag at={iso(d.ox + 2.85, d.oy + 7.8, 40)} text={`失败 ${failed}`} bg="#d2483d" fg="#fff" small />
              </g>
            )}
            {(() => {
              // 停在你手上：门口一块牌子，悬停能看到 Agent 留下的下一步，点了去最久没动的那件。
              const list = stalled?.get(d.b.key) ?? []
              if (!list.length) return null
              const tip = list.slice(0, 3).map((x) => `${x.item.id}：${x.reason}`).join('\n')
              return <g className="town-obj" aria-label={`${d.b.name}：停在你手上 ${list.length} 件`} {...activate(() => onSelect({ kind: 'item', key: list[0].item.id }))}>
                <title>{tip}</title>
                <Tag at={iso(d.ox + 1.3, d.oy + 5.9, 46)} text={`停着 ${list.length}`} bg="#7a4fd0" fg="#fff" small />
              </g>
            })()}
            {!live && statusAt.get(d.key)!.blocked > 0 && (
              <g className={`town-obj${dim(false)}`} {...activate(() => onSelect({ kind: 'building', key: d.b.key }))} aria-label={`${d.b.name}：受阻 ${statusAt.get(d.key)!.blocked} 项`}>
                <Roadblock gx={d.ox + 3.0} gy={d.oy + 6.6} />
                <Tag at={iso(d.ox + 3.4, d.oy + 6.6, 46)} text={`受阻 ${statusAt.get(d.key)!.blocked}`} bg="#d2483d" fg="#fff" small />
              </g>
            )}
            {/* 每个 Agent 的作坊，以及作坊之间交接、接力的小推车 */}
            {(() => {
              const sheds = shedsOf.get(d.key)!
              return (
                <g className={dim(false)}>
                  {sheds.length >= 2 && sheds.slice(1).map((x, i) => <Track key={x.spot.agent} a={sheds[i].spot} b={x.spot} />)}
                  {sheds.map((x) => <Workshop key={x.spot.agent} s={x.spot} more={x.more} />)}
                </g>
              )
            })()}
            {!live && slotsOf.get(d.key)!.map(({ p, at, stale, moving }) => (
              <Parcel key={p.key} at={at} p={p} stale={stale} moving={moving} selected={isSel('parcel', p.key)}
                dimClass={dim(highlight ? parcelMatches(p, highlight, stale) : true) + flash(p.key)} onSelect={() => onSelect({ kind: 'parcel', key: p.key })}
                label={<title>{parcelTitle(p, 40)}</title>} />
            ))}
            {seatsOf.get(d.key)!.map(({ key: k, c, gx, gy }) => (
              <Character key={k} at={iso(gx, gy)} c={c} selected={isSel('character', c.key)} live={live}
                dimClass={(fadeChar(c) || dim(highlight ? charMatches(c, highlight) : true)) + flash(c.key)} onSelect={() => onSelect({ kind: 'character', key: c.key })} />
            ))}
            {/* 小推车画在小人上面，不被挡住 */}
            {!live && (() => {
              const sheds = shedsOf.get(d.key)!
              const relays = model.relays.filter((r) => r.repoId === d.b.repo?.id)
              const at = (a: Agent) => sheds.find((x) => x.spot.agent === a)?.spot
              const shown = relays.find((r) => at(r.from) && at(r.to))
              if (!shown) return null
              const pair = relays.filter((r) => r.from === shown.from && r.to === shown.to).length
              return <g className={dim(false)}><Cart relay={shown} from={at(shown.from)!} to={at(shown.to)!} count={pair} onSelect={onSelect} /></g>
            })()}
            {/* 门前左角的树紧贴作坊门口：有 Agent 在场时不种，免得挡住工作小人。 */}
            {!shedsOf.get(d.key)?.length && yardTreeClear(d, d.ox + 0.15, d.oy + 8.1, 0.8) && <Tree at={iso(d.ox + 0.15, d.oy + 8.1)} k={0.6 + ((h >> 3) % 3) * 0.1} />}
            {agents && <AgentFlags gx={plot.gx - 0.3} gy={plot.gy + plot.d + 0.2} counts={agentAt.get(d.key)!} />}
            <g data-resident-ground={`${d.cell.cx},${d.cell.cy}`} /><g data-resident-door={d.id} />
          </g>
        )
      })}

      {!live && model.deps.map((dep) => {
        const a = charPos.get(itemOwner.get(dep.upstream) ?? ''), z = charPos.get(itemOwner.get(dep.downstream) ?? '')
        if (!a || !z) return null
        const mid: Pt = [(a[0] + z[0]) / 2, Math.max(a[1], z[1]) + 30]
        return (
          <g key={`${dep.upstream}-${dep.downstream}`} className={`town-dep town-near${dim(false)}`}>
            <path d={`M${a[0]},${a[1] + 2} Q${mid[0]},${mid[1] + 20} ${z[0]},${z[1] + 2}`} fill="none" stroke={dep.satisfied ? '#4f9d5d' : '#8a7a63'} strokeWidth="1.6" strokeDasharray="4 4" />
            <Tag at={[mid[0], mid[1] + 12]} text={`${dep.downstream} 等 ${dep.upstream}${dep.cond === 'accepted' ? '验收' : '合并'}`} bg="#fffaf0" fg="#6b5a44" small />
          </g>
        )
      })}

      {/* 近景标签层 */}
      <g className="town-near">
        {seats.map(({ c }) => {
          const at = (live && liveDress?.pills.get(c.key)) || charPos.get(c.key)!
          const { style, st } = charLook(c)
          const label = characterStatusLabel[c.status]
          return (
            <g key={`${c.key}-pill`} style={{ transform: `translate(${at[0]}px,${at[1]}px) scale(${1.22 * (live ? liveDress?.pillK ?? Math.max(1, liveK * 0.8) : 1)})` }}
              className={`town-obj town-move${fadeChar(c) || dim(highlight ? charMatches(c, highlight) : true)}`} aria-hidden onClick={() => onSelect({ kind: 'character', key: c.key })}>
              <StatusPill at={[0, 17]} name={live ? liveCharacterName(c) : characterPillName(c, illustrated)} status={live ? liveCharacterStatus(c) : offline && c.status === 'working' ? `断线前·${label}` : label} bg={st.bg} fg={st.fg} edge={style.body} />
            </g>
          )
        })}
      </g>

      {/* 远景名牌：拉远时代替招牌、小人和包裹。四种状态始终用同样的色点和顺序。 */}
      {!live && <g className="town-far">
        {villagePlates.map(({ v, members, ag, tone, k, at, sub, chips, note }) => {
          if (v.key === focusArea) return null
          return (
            <g key={`fv-${v.key}`} className={`town-map-only${onNavigate ? ' town-obj' : ''}${focus && ag[focus] === 0 ? ' is-dim' : ''}`}
              {...(onNavigate ? { ...activate(() => onNavigate({ kind: 'area', key: v.key })), 'aria-label': `看片区「${v.name}」的 ${members.length} 个项目` } : {})}>
              <FarPlate k={k} at={at} title={v.name} sub={sub} lift={plateLifts.get(`v:${v.key}`)} tone={tone} chips={chips} note={note} />
            </g>
          )
        })}
        {districtPlates.map(({ d, tone, k, at, chips, note }) => (
          <g key={`far-${d.key}`} className={`town-obj${d.village && d.village !== focusArea ? ' town-hide-on-map' : ''}${fadeDistrict(d.key)}`}
            {...(onNavigate ? activate(() => onNavigate({ kind: 'project', id: d.id })) : {})}
            aria-label={`${onNavigate ? '去门前花园：' : ''}${d.b.name}：${chips.length ? chips.map((c) => c.text).join('，') : note}`}>
            <FarPlate k={k} at={at} title={d.b.name} lift={plateLifts.get(`d:${d.key}`)} tone={tone} chips={chips} note={note} accent={buildingColors(d.b.repo?.id).accent} />
          </g>
        ))}
        {/* 广场名牌最后画：全镇合计，不被村庄名牌盖住 */}
        <FarPlate k={plazaPlate.k} at={plazaPlate.at} title={plazaPlate.title} tone="plaza" chips={plazaPlate.chips} note={plazaPlate.note} />
      </g>}
      {residents && <ResidentWorldVisitors store={residents.store} world={world} svgRef={sceneRef} far={far} selected={residents.selected} readOnly={residents.readOnly}
        onSelect={residents.onSelect} onEnter={(id) => residents.onEnter?.(id)} />}
    </svg>
  )
}

/** 一块空地上的景物：土丘在下，树、石头、花草按前后顺序摆在上面。湖在地面层统一画。 */
function EmptyLand({ s }: { s: CellScenery }) {
  return (
    <g aria-hidden>
      {s.mounds.map((m, i) => <Mound key={i} ring={m.ring} lift={m.lift} />)}
      {s.props.map((p, i) => {
        const at = iso(p.gx, p.gy)
        switch (p.kind) {
          case 'pine': return <Pine key={i} at={at} k={p.k} />
          case 'tree': return <Tree key={i} at={at} k={p.k} />
          case 'bush': return <Bush key={i} at={at} k={p.k} />
          case 'reeds': return <Reeds key={i} at={at} k={p.k} />
          case 'rock': return <Rock key={i} gx={p.gx - 0.3 * p.k} gy={p.gy - 0.25 * p.k} k={p.k} />
          default: return <Flowers key={i} gx={p.gx} gy={p.gy} seed={p.seed} />
        }
      })}
    </g>
  )
}

function VillageSquare({ cell, name, terrain }: { cell: Cell; name: string; terrain: Terrain }) {
  const ox = cell.cx * CELL_W, oy = cell.cy * CELL_D
  const sign = iso(ox + 4.5, oy + 3.2, 70)
  return (
    <g aria-label={`村口：${name}`}>
      <IsoTile gx={ox + 1.5} gy={oy + 1.2} w={6} d={5.6} fill="#eadfc6" stroke="#cdbb98" />
      {terrain === 'lake' && <Pond gx={ox + 0.3} gy={oy + 5.2} w={3.4} d={2.6} />}
      {terrain === 'hill' && <><Rock gx={ox + 0.6} gy={oy + 6.2} k={1.5} /><Rock gx={ox + 1.6} gy={oy + 7.0} /></>}
      {terrain === 'forest' && <><Pine at={iso(ox + 0.7, oy + 6.4)} k={1.1} /><Pine at={iso(ox + 1.6, oy + 7.4)} k={0.9} /></>}
      <Windmill gx={ox + 6.6} gy={oy + 0.6} />
      <Flowers gx={ox + 2.0} gy={oy + 1.6} seed={ox * 7 + oy} />
      {/* 井 */}
      <IsoBox gx={ox + 3.8} gy={oy + 3.4} w={1.4} d={1.4} h={14} top="#7d8a96" left="#a7b1bb" right="#8d98a3" />
      <IsoBox gx={ox + 4.2} gy={oy + 3.8} w={0.6} d={0.6} h={1} z={14} top="#4b7bb0" left="#4b7bb0" right="#3f6a98" />
      <line x1={iso(ox + 3.85, oy + 4.1)[0]} y1={iso(ox + 3.85, oy + 4.1)[1] - 14} x2={iso(ox + 3.85, oy + 4.1)[0]} y2={iso(ox + 3.85, oy + 4.1)[1] - 40} stroke="#6b4a2a" strokeWidth="2.5" />
      <line x1={iso(ox + 5.15, oy + 4.1)[0]} y1={iso(ox + 5.15, oy + 4.1)[1] - 14} x2={iso(ox + 5.15, oy + 4.1)[0]} y2={iso(ox + 5.15, oy + 4.1)[1] - 40} stroke="#6b4a2a" strokeWidth="2.5" />
      <polygon points={`${iso(ox + 3.6, oy + 4.1)[0]},${iso(ox + 3.6, oy + 4.1)[1] - 38} ${iso(ox + 4.5, oy + 4.1)[0]},${iso(ox + 4.5, oy + 4.1)[1] - 54} ${iso(ox + 5.4, oy + 4.1)[0]},${iso(ox + 5.4, oy + 4.1)[1] - 38}`} fill="#a6503a" stroke="#5a3a2a" />
      <g className="town-sign" transform={`translate(${sign[0]},${sign[1]})`}>
        <rect x={-(name.length * 15 + 28) / 2} y={-16} width={name.length * 15 + 28} height={30} rx="8" fill="#fffaf0" stroke="#8a6a3a" strokeWidth="2" />
        <text y="5" textAnchor="middle" fontSize="15" fontWeight="800" fill="#5a3a1c">{name}</text>
      </g>
    </g>
  )
}

function TownCrate({ at, fill, tape }: { at: Pt; fill: string; tape: string }) {
  const [x, y] = at
  const hw = 10, hh = 5, h = 11
  return (
    <g>
      <polygon points={`${x - hw},${y - hh} ${x},${y} ${x},${y - h} ${x - hw},${y - hh - h}`} fill={fill} stroke="rgba(60,30,10,.45)" />
      <polygon points={`${x + hw},${y - hh} ${x},${y} ${x},${y - h} ${x + hw},${y - hh - h}`} fill={fill} stroke="rgba(60,30,10,.45)" opacity="0.85" />
      <polygon points={`${x},${y - 2 * hh - h} ${x + hw},${y - hh - h} ${x},${y - h} ${x - hw},${y - hh - h}`} fill={fill} stroke="rgba(60,30,10,.45)" opacity="0.92" />
      <line x1={x - 5} y1={y - 18.5} x2={x + 5} y2={y - 13.5} stroke={tape} strokeWidth="2.2" />
    </g>
  )
}

/** 后面的村庄名牌抬高一些，免得和广场名牌叠在一起。 */
function villageLift(square: Cell, k: number) {
  const depth = square.cx + square.cy
  return depth < 0 ? 60 + 70 * k : 60
}

type Chip = { text: string; short?: string; dot: string }
type Tone = 'urgent' | 'blocked' | 'busy' | 'calm' | 'plaza'

function plateChips(st: StatusCounts, failed: number): Chip[] {
  return [...statusChips(st), ...(failed ? [{ text: `失败 ${failed}`, short: `失败 ${failed}`, dot: '#7a3a32' }] : [])]
}

/** 按 Agent 看时名牌列各 Agent 的会话数，等你决定仍然保留。 */
function withWaiting(chips: Chip[], st: StatusCounts): Chip[] {
  return st.waiting ? [...chips, ...statusChips({ ...st, working: 0, review: 0, blocked: 0 })] : chips
}

/** 院子描上主 Agent 的颜色。 */
function AgentYard({ d, color }: { d: District; color: string }) {
  return <IsoTile gx={d.ox + 0.15} gy={d.oy + 0.15} w={INNER_W - 0.3} d={INNER_D - 0.3} fill={color} opacity={0.14} className="town-agent-yard" />
}

/** 门口插小旗：每个在场的 Agent 一面，旗上写会话数。 */
function AgentFlags({ gx, gy, counts }: { gx: number; gy: number; counts: ReturnType<typeof agentCounts> }) {
  const present = AGENTS.filter((a) => counts[a.key] > 0)
  return (
    <g aria-hidden>
      {present.map((a, i) => {
        const [x, y] = iso(gx + i * 0.7, gy)
        return (
          <g key={a.key} transform={`translate(${x},${y})`}>
            <line x1="0" y1="0" x2="0" y2="-34" stroke="#6b4a2a" strokeWidth="2" />
            <path d="M0,-34 L22,-29 L0,-22 Z" fill={a.color} stroke="rgba(0,0,0,.25)" />
            <text x="8" y="-25.5" textAnchor="middle" fontSize="8" fontWeight="800" fill="#fff">{counts[a.key]}</text>
          </g>
        )
      })}
    </g>
  )
}

/** 名牌边框：等你决定 > 受阻 > 工作中 > 平常。 */
function toneOf(st: StatusCounts, rest: 'calm' | 'plaza'): Tone {
  return st.waiting ? 'urgent' : st.blocked ? 'blocked' : st.working ? 'busy' : rest
}

const PLATE_FILL: Record<Tone, string> = { urgent: '#fff4c2', blocked: '#fde8e4', busy: '#fffaf0', calm: '#fffaf0', plaza: '#eef0ff' }
const PLATE_EDGE: Record<Tone, string> = { urgent: '#e0a400', blocked: '#d2483d', busy: '#e3a23d', calm: '', plaza: '#5b6cd8' }

function plateMetrics(title: string, sub: string | undefined, chips: Chip[], note: string) {
  const name = title.length > 22 ? `${title.slice(0, 21)}…` : title
  const words = chips.length ? chips.map((c) => c.short ?? c.text) : [note]
  const widths = words.map((t) => measureText(t, 17) + (chips.length ? 26 : 8))
  const nameW = measureText(name, 22) + (sub ? measureText(sub, 15) + 10 : 0)
  return { name, words, widths, nameW, w: 28 + nameW + 12 + widths.reduce((n, x) => n + x + 6, 0) }
}
const plateWidth = (title: string, sub: string | undefined, chips: Chip[], note: string) => plateMetrics(title, sub, chips, note).w

/** 远景名牌：游戏里那种头顶名牌，一行写完：项目名 + 状态色点和数字，下面一个小尖角指着建筑。 */
function FarPlate({ at, title, sub, chips, note, tone, accent = '#8a7a63', k = 1, lift = 0 }: { at: Pt; title: string; sub?: string; chips: Chip[]; note: string; tone: Tone; accent?: string; k?: number; lift?: number }) {
  const { name, words, widths, nameW, w } = plateMetrics(title, sub, chips, note)
  let x = -w / 2 + 28 + nameW + 12
  return (
    <g transform={`translate(${at[0]},${at[1] - lift}) scale(${k})`}>
      <title>{`${title}${sub ? ` · ${sub}` : ''}：${chips.length ? chips.map((c) => c.text).join('，') : note}`}</title>
      {/* 为避让抬高时拉一根细线，仍然指得到自己的房子。 */}
      {lift > 0 && <line x1="0" y1="6" x2="0" y2={lift / k + 6} stroke={PLATE_EDGE[tone] || accent} strokeWidth="2" />}
      <path d="M-7,-2 L0,8 L7,-2 Z" fill={PLATE_EDGE[tone] || accent} />
      <rect x={-w / 2 + 2} y={-36} width={w} height={36} rx="10" fill="rgba(40,25,10,.22)" />
      <rect x={-w / 2} y={-38} width={w} height={36} rx="10" fill={PLATE_FILL[tone]} stroke={PLATE_EDGE[tone] || accent} strokeWidth={tone === 'calm' ? 2 : 3.5} />
      <rect x={-w / 2 + 9} y={-30} width={6} height={20} rx="3" fill={accent} />
      <text x={-w / 2 + 22} y="-13" fontSize="22" fontWeight="800" fill="#3a2a1c">{name}{sub && <tspan dx="8" fontSize="15" fontWeight="600" fill="#7a6a55">{sub}</tspan>}</text>
      {words.map((t, i) => {
        const cw = widths[i], x0 = x
        x += cw + 6
        return chips.length ? (
          <g key={t} transform={`translate(${x0},-32)`}>
            <rect width={cw} height={24} rx="12" fill="#fff" stroke={chips[i].dot} strokeWidth="1.5" />
            <circle cx="12" cy="12" r="5.5" fill={chips[i].dot} />
            <text x={cw / 2 + 8} y="18" textAnchor="middle" fontSize="17" fontWeight="700" fill="#3a2a1c">{t}</text>
          </g>
        ) : <text key={t} x={x0 + 4} y="-14" fontSize="17" fill="#8a7a63">{t}</text>
      })}
    </g>
  )
}

/** 粗略量字宽：中文一个字一格，英文数字半格多一点。 */
function measureText(t: string, size: number) {
  let n = 0
  for (const ch of t) n += /[\u0000-\u00ff]/.test(ch) ? 0.58 : 1
  return n * size
}

/** 项目名牌钉在屋顶正上方。 */
function plateAt(d: District): Pt {
  const t = TIERS[d.tier], p = districtPlot(d)
  return iso(p.gx + t.w / 2, p.gy + t.d / 2, t.shape.h + t.shape.rise + 26)
}

/** 路障：一项工作受阻时立在项目门口，红白条纹，远远就能看见。 */
function Roadblock({ gx, gy }: { gx: number; gy: number }) {
  const [x, y] = iso(gx, gy)
  return (
    <g aria-hidden transform={`translate(${x},${y})`}>
      <ellipse rx="20" ry="6" fill="rgba(40,25,10,.2)" />
      <rect x="-15" y="-20" width="3" height="20" fill="#6b4a2a" />
      <rect x="12" y="-20" width="3" height="20" fill="#6b4a2a" />
      <g transform="skewY(-26)">
        <rect x="-19" y="-24" width="38" height="9" rx="1.5" fill="#fff" stroke="#8a2a22" strokeWidth="1.2" />
        {[0, 1, 2, 3].map((i) => <path key={i} d={`M${-17 + i * 10},-15 l6,-9 h4 l-6,9 z`} fill="#d2483d" />)}
      </g>
      <circle className="town-blink" cx="-13.5" cy="-24" r="3" fill="#ff6a3d" />
    </g>
  )
}

// ---- 舞台：相机、拖动、缩放、小地图、巡游 ----

function attentionOf(d: District, needsYou: (b: BuildingView) => boolean) {
  return needsYou(d.b) || d.b.characters.some((c) => c.status === 'working') || d.b.parcels.some(onReviewDesk) || d.b.items.some((w) => w.status === 'blocked' || w.status === 'review')
}

/** 手动导航前的显示范围：设备范围、项目筛选、Agent 筛选、状态高亮。“回到刚才的位置”连同镜头一起恢复。 */
export interface ViewContext { scope: 'here' | 'all'; repoId: number | 'all'; provider: string; highlight: Highlight | null }

/** 第一次手动导航或自动跟随之前的完整位置；连续导航沿用它，返回或手动拖动缩放后清空。 */
interface NavBack { camera: Camera; context?: ViewContext; byAgent: boolean; agentFocus: Agent | null }

export function WorldStage(props: Omit<SceneProps, 'world' | 'view' | 'far' | 'onNavigate' | 'focusArea' | 'residents' | 'sceneRef'> & { kiosk?: boolean; rotateMs?: number; paused?: boolean; focusKey?: string; plan?: WorldPlan; replaying?: boolean; snapshot?: Snapshot; startWithResidents?: boolean
  /** 画的是本机快照还是全部设备的合并视图；切换时保持镜头，新动态从这一张重新起算。 */
  source?: 'here' | 'all'
  /** 本机设备名：合并视图里认出哪些项目是本机的。 */
  selfDevice?: string
  context?: ViewContext
  /** 恢复返回点里的显示范围；返回恢复不了的原因（例如设备视图已不可用）。 */
  onRestoreContext?: (c: ViewContext) => string[]
}) {
  const { model, needsYou, kiosk = false, rotateMs = 20_000, paused = false, focusKey, plan, source = 'here' } = props
  // 走进某栋建筑：显示它的室内；拖动、缩放、巡游都暂停。
  const [inside, setInside] = useState<string | null>(null)
  const [byAgent, setByAgent] = useState(false)
  const [agentFocus, setAgentFocus] = useState<Agent | null>(null)
  const [residentStore] = useState(() => createResidentStore())
  const residentSceneRef = useRef<SVGSVGElement>(null)
  const [residentSelected, setResidentSelected] = useState<ResidentId>('deepseek')
  const [residentFollow, setResidentFollow] = useState<ResidentId | null>(null)
  const [residentWatch, setResidentWatch] = useState<ResidentId | null>(null)
  const residentFrame = useRef<(actor: ResidentActor | null) => void>(() => {})
  const legend = useMemo(() => agentLegend(model.buildings), [model])
  // 收菜：开始时记下这一批熟了的菜，一棵一棵飞过去打开验收卡片；收下或退回后自动去下一棵。
  const [harvest, setHarvest] = useState<{ ids: string[]; index: number } | null>(null)
  // 使用说明：第一次来时按钮旁冒一个小提示，打开过一次就不再提示（只记在这个浏览器里）。
  // 浮动面板（怎么看、项目列表、验收台列表、新动态）同一时间只开一个；点面板和它的按钮以外的地方、按 Esc 都会收起。
  const [popover, setPopover] = useState<Popover | null>(() => props.startWithResidents && typeof window !== 'undefined' && window.innerWidth >= 760 ? 'residents' : null)
  const toolsTrigger = useRef<HTMLButtonElement>(null)
  const toolsId = useId()
  const toggle = (name: Popover) => (on: boolean) => setPopover((p) => (on ? name : p === name ? null : p))
  const guide = popover === 'guide', setGuide = toggle('guide')
  const projectsOpen = popover === 'projects', setProjectsOpen = toggle('projects')
  const deskOpen = popover === 'desk', setDeskOpen = toggle('desk')
  const showMoments = popover === 'moments', setShowMoments = toggle('moments')
  useEffect(() => {
    if (!popover) return
    const away = (e: PointerEvent) => { if (hasOpenModal()) return; if (!(e.target as Element | null)?.closest?.(`[${POPOVER_ATTR}="${popover}"]`)) setPopover(null) }
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape' && !hasOpenModal()) { e.stopImmediatePropagation(); setPopover(null); if (popover === 'tools') toolsTrigger.current?.focus({ preventScroll: true }) } }
    window.addEventListener('pointerdown', away, true)
    window.addEventListener('keydown', esc, true)
    return () => { window.removeEventListener('pointerdown', away, true); window.removeEventListener('keydown', esc, true) }
  }, [popover])
  const [structure, setStructure] = useState(false)
  const structureTrigger = useRef<HTMLButtonElement | null>(null)
  const [guideSeen, setGuideSeen] = useState(() => { try { return localStorage.getItem(GUIDE_SEEN) === '1' } catch { return true } })
  const openGuide = () => { releaseResident(); setGuide(true); setGuideSeen(true); try { localStorage.setItem(GUIDE_SEEN, '1') } catch { /* 隐私模式：下次再提示 */ } }
  const insideB = inside ? model.buildings.find((b) => b.key === inside) ?? null : null
  useEffect(() => {
    if (!inside) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !hasOpenModal()) { releaseResident(); setInside(null) } }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [inside])
  const enter = (key: string) => { releaseResident(); stop(); lastTouch.current = Date.now(); setArrived(null); setProjectsOpen(false); setInside(key) }
  // 右键菜单等从小镇外请求进入房间：等房子出现在地图上再进去，并展开指定区块。
  const [roomReq, setRoomReq] = useState<RoomRequest | null>(() => takeRoomRequest())
  const [roomFocus, setRoomFocus] = useState<{ key: string; focus?: RoomFocus; nonce: number } | null>(null)
  useEffect(() => onRoomRequest((r) => { takeRoomRequest(); setRoomReq(r) }), [])
  useEffect(() => {
    if (!roomReq) return
    const key = `repo-${roomReq.repoId}`
    if (!model.buildings.some((b) => b.key === key)) return
    enter(key)
    setRoomFocus({ key, focus: roomReq.focus, nonce: roomReq.nonce })
    setRoomReq(null)
  }, [roomReq, model]) // eslint-disable-line react-hooks/exhaustive-deps
  // 只有房子本体（和明确的“进入工作室”）才进室内；名牌、片区名牌走 navigate。
  // 验收台：只有一个项目在等就直接去它门口；几个项目在等时列出来挑；一件都没有时照旧打开关注队列。
  const openDesk = (s: Selection) => {
    const groups = deskProjects(world, isRemote)
    const all = groups.flatMap((g) => g.projects)
    if (!all.length) { props.onSelect(s); return }
    if (all.length === 1) { navigate({ kind: 'project', id: all[0].d.id }); return }
    setProjectsOpen(false); setDeskOpen(true)
  }
  const sceneSelect = (s: Selection) => { if (s.kind === 'building') enter(s.key); else if (s.kind === 'review-desk') openDesk(s); else props.onSelect(s) }
  // 位置按稳定项目键记住：状态、活动排名、设备顺序变化都不搬家，新项目往外追加。
  const selfName = props.selfDevice || props.snapshot?.devices?.find((d) => d.self)?.name || ''
  const memo = useRef<WorldMemo | null>(null)
  memo.current ??= loadWorldMemo()
  const world = useMemo(() => {
    const ids = identityKeys(model.buildings, selfName)
    return stableLayout(model.buildings, needsYou, plan, memo.current!, (b) => ids.get(b.key)!, true)
  }, [model, needsYou, plan, selfName])
  useEffect(() => { if (memo.current) saveWorldMemo(memo.current) }, [world])
  const residentContext = useMemo(() => residentWorld(world), [world])
  useEffect(() => { residentStore.setWorld(residentContext) }, [residentStore, residentContext])
  const isRemote = (d: District) => !!d.b.repo && projectIdentity(d.b.repo, selfName).device !== 'self'
  const box = useRef<HTMLDivElement>(null)
  const [aspect, setAspect] = useState(1.6)
  const [compact, setCompact] = useState(() => typeof window !== 'undefined' && window.innerWidth < 760)
  const compactTools = true
  const [cam, setCam] = useState<Camera | null>(null)
  const anim = useRef<number | null>(null)
  const lastTouch = useRef(0)
  const drag = useRef<{ x: number; y: number; cam: Camera; moved: boolean; id: number } | null>(null)
  const swallowClick = useRef(false)
  const [reducedMotion, setReducedMotion] = useState(() => !!globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches)
  const [moment, setMoment] = useState<TownMoment | null>(null)
  const [back, setBack] = useState<NavBack | null>(null)
  // 片区取景后让它的成员名牌显示；到达后的提示和“进入工作室”入口；导航说明（找不到目标、返回点作废等）。
  const [focusArea, setFocusArea] = useState<string | null>(null)
  const [arrived, setArrived] = useState<NavTarget | null>(null)
  const [navNote, setNavNote] = useState('')
  // 在灵动岛里收下或退回后，留一句回执，几秒后自己消失；在原会话处理掉的事留久一点（你可能正在 Agent 那边打字）。
  const [doneNote, setDoneNote] = useState('')
  const [doneMs, setDoneMs] = useState(4000)
  const [resolving, setResolving] = useState({ busy: false, error: '' })
  useEffect(() => {
    if (!doneNote) return
    const t = window.setTimeout(() => setDoneNote(''), doneMs)
    return () => window.clearTimeout(t)
  }, [doneNote, doneMs])
  const [sparks, setSparks] = useState<ReadonlySet<string>>(new Set())
  const lastFlight = useRef(-Infinity)
  const followUntil = useRef(0)
  useEffect(() => {
    const mq = window.matchMedia?.('(prefers-reduced-motion: reduce)')
    if (!mq) return
    const changed = () => setReducedMotion(mq.matches)
    mq.addEventListener('change', changed)
    return () => mq.removeEventListener('change', changed)
  }, [])

  useEffect(() => {
    const el = box.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => {
      const r = el.getBoundingClientRect()
      if (r.width <= 0 || r.height <= 0) return
      setAspect(r.width / r.height); setCompact(r.width < 760)
      if (r.width >= 1000) setPopover(p => p === 'tools' ? null : p)
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const fitAll = () => fitCamera(world.bounds, aspect, 1.02)
  const fitResidents = () => {
    if (!world.residential) return fitAll()
    const to = fitCamera(cellBox(world.residential.cx * CELL_W, world.residential.cy * CELL_D), aspect, 1.12)
    return { ...to, cx: to.cx - (compact ? 0 : to.w * 0.1), cy: to.cy + (compact ? to.w / aspect * 0.1 : 0) }
  }
  // 切换本机 / 全部设备时世界范围会变；还没手动移动过镜头也停在原处，不跟着新全景跳。
  const seenSource = useRef(source)
  const shownCam = useRef<Camera | null>(null)
  const camera = cam ?? (seenSource.current !== source && shownCam.current ? shownCam.current : props.startWithResidents ? fitResidents() : fitAll())
  useEffect(() => {
    if (seenSource.current === source) return
    setResidentFollow(null); setResidentWatch(null)
    seenSource.current = source
    if (!cam && shownCam.current) setCam(shownCam.current)
  }, [source])
  useEffect(() => { shownCam.current = camera })
  const stop = () => { if (anim.current != null) cancelAnimationFrame(anim.current); anim.current = null }
  const releaseResident = () => { setResidentFollow(null); stop() }
  const openStructure = (trigger: HTMLButtonElement) => {
    structureTrigger.current = compactTools && !insideB ? toolsTrigger.current : trigger
    releaseResident(); stop(); drag.current = null; setCam(camera); lastTouch.current = Date.now()
    setPopover(null); setStructure(true)
  }
  const closeStructure = () => { lastTouch.current = Date.now(); setStructure(false) }
  useEffect(() => {
    if (!structure) structureTrigger.current?.focus({ preventScroll: true })
  }, [structure])
  const flyTo = (to: Camera, ms = 900) => {
    stop()
    if (reducedMotion) { setCam(clampCamera(to, world.bounds)); return }
    const from = camera, t0 = performance.now()
    const step = (t: number) => {
      const k = Math.min(1, (t - t0) / ms)
      setCam(clampCamera(lerpCamera(from, to, k), world.bounds))
      anim.current = k < 1 ? requestAnimationFrame(step) : null
    }
    anim.current = requestAnimationFrame(step)
  }
  useEffect(() => stop, [])
  useEffect(() => {
    const visibility = () => { if (document.hidden) { stop(); setMoment(null); setShowMoments(false) } }
    document.addEventListener('visibilitychange', visibility)
    return () => document.removeEventListener('visibilitychange', visibility)
  }, [])

  // 选中某个会话时飞到它的街区。
  useEffect(() => {
    if (!focusKey || structure || residentFollow) return
    const d = world.districts.find((x) => x.b.characters.some((c) => c.key === focusKey))
    if (d) flyTo(fitCamera(cellBox(d.ox, d.oy), aspect, 1.15))
  }, [focusKey])

  // 桌面模式巡游：全景 → 各个需要注意的街区 → 全景；有人刚操作过、抽屉打开时暂停。
  const stops = useMemo(() => tourStops(world, (d) => attentionOf(d, needsYou), aspect), [world, aspect, needsYou])
  const ripe = useMemo(() => ripeQueue(world.districts.map((d) => d.b)).filter((r) => !props.snapshot || localMoment(props.snapshot, r.item.repo_id, r.item.id)), [world, props.snapshot])
  // 停在你手上（只算本机的），按房子分组给门口挂牌子；跟着快照和小镇时钟更新。
  const stalledByHouse = useMemo(() => {
    const out = new Map<string, StalledItem[]>()
    const s = props.snapshot
    if (!s || props.replaying) return out
    for (const x of stalledItems(s, Math.max(Date.parse(model.now) || 0, Date.now()))) {
      if (!localMoment(s, x.item.repo_id, x.item.id)) continue
      const key = `repo-${x.item.repo_id ?? 'none'}`
      out.set(key, [...(out.get(key) ?? []), x])
    }
    return out
  }, [props.snapshot, props.replaying, model.now])
  // 待验收常驻：最久的一棵已经等了多久（按交付时间算），超过 30 分钟变醒目。
  // 等满 7 天的交付单独计数，不再算进“最久等了”或标红。
  const waits = ripe.map((r) => (Date.parse(model.now) || Date.now()) - (Date.parse(deliveredAt(r.item)) || Date.now()))
  const freshWaits = waits.filter((w) => w < STALE_REVIEW_MS)
  const staleRipe = waits.length - freshWaits.length
  const oldestWait = freshWaits.length ? Math.max(0, ...freshWaits) : null
  const results = harvest ? harvest.ids.map((id) => harvestResult(id, model.buildings)) : []
  const goHarvest = (ids: string[], index: number) => {
    releaseResident()
    setHarvest({ ids, index })
    const id = ids[index]
    const d = world.districts.find((x) => x.b.items.some((w) => w.id === id))
    if (!d) return
    lastTouch.current = Date.now()
    // 验收卡片从右边滑出、盖住大半个画面：镜头对准这块菜地，让它落在左边露出来的那一条里。
    const [fx, fy] = iso(d.ox + 7, d.oy + 6.4)
    flyTo(clampCamera({ cx: fx + 1000 * 0.33, cy: fy - 20, w: 1000 }, world.bounds), 900)
    props.onSelect({ kind: 'item', key: id })
  }
  const startHarvest = () => { if (!ripe.length) return; setInside(null); goHarvest(ripe.map((r) => r.item.id), 0) }
  const remember = () => setBack((saved) => saved ?? { camera, context: props.context, byAgent, agentFocus })
  // 手动导航：立即飞（不进新动态的 3 秒归并），记下返回点，并按用户操作算 30 秒保护。只改镜头，不写任何东西。
  const navigate = (t: NavTarget) => {
    releaseResident()
    if (t.kind === 'project') {
      const d = world.districts.find((x) => x.id === t.id)
      if (!d) { setNavNote('这个项目不在当前显示范围：可能已归档、被筛选，或来源设备暂时不在。没有换去别的项目。'); return }
      stop(); lastTouch.current = Date.now(); remember()
      setMoment(null); setShowMoments(false); setProjectsOpen(false); setNavNote(''); setFocusArea(null); setArrived(t)
      flyTo(fitCamera(cellBox(d.ox, d.oy), aspect, 1.15))
      return
    }
    const v = world.villages.find((x) => x.key === t.key)
    const members = v ? world.districts.filter((d) => d.village === v.key) : []
    if (!v || !members.length) {
      const name = v?.name ?? world.emptyVillages.find((x) => x.key === t.key)?.name ?? '这个片区'
      setNavNote(`「${name}」现在没有可看的项目：成员都不在当前显示范围（已归档、被筛选，或来源设备不在）。`)
      return
    }
    stop(); lastTouch.current = Date.now(); remember()
    setMoment(null); setShowMoments(false); setProjectsOpen(false); setNavNote(''); setFocusArea(v.key); setArrived(t)
    // 框住全部成员；至少拉到远景宽度，名牌才画出来。比地图模式还宽时 focusArea 让成员名牌照常显示。
    const fit = fitCamera(areaBox(v.cells), aspect, 1.1)
    flyTo({ ...fit, w: Math.max(fit.w, FAR_W * 1.15) })
  }
  const goBack = () => {
    if (!back) return
    releaseResident()
    stop(); lastTouch.current = Date.now()
    setBack(null); setMoment(null); setArrived(null); setFocusArea(null)
    setByAgent(back.byAgent); setAgentFocus(back.agentFocus)
    const lost = back.context && props.onRestoreContext ? props.onRestoreContext(back.context) : []
    setNavNote(lost.length ? `镜头已回到刚才的位置，但${lost.join('；')}。` : '')
    flyTo(back.camera)
  }
  // 手动拖动、缩放后返回点作废，并说一声。
  const dropBack = () => { if (back) setNavNote('你手动移动了地图，“回到刚才的位置”已作废。'); setBack(null) }
  const leaveNav = () => { releaseResident(); dropBack(); setArrived(null); setFocusArea(null) }
  useEffect(() => {
    if (!navNote) return
    const t = window.setTimeout(() => setNavNote(''), 6000)
    return () => window.clearTimeout(t)
  }, [navNote])
  const visitMoment = (m: TownMoment) => {
    const d = world.districts.find((d) => d.key === m.buildingKey)
    if (!d) return
    releaseResident()
    remember()
    lastFlight.current = Date.now()
    followUntil.current = Date.now() + 20_000
    // 和收菜一样把目标放在卡片旁；整块院子（房子和菜地）一起取景。
    const target = fitCamera(cellBox(d.ox, d.oy), aspect, 1.18)
    flyTo(clampCamera(compact ? { ...target, cy: target.cy + target.w / aspect * 0.18 } : { ...target, cx: target.cx + target.w * 0.22 }, world.bounds))
    setMoment(m); setShowMoments(false)
  }
  const feed = useMoments(props.snapshot, (batch) => {
    if (!canAutoFollow({ now: Date.now(), lastTouch: lastTouch.current, lastFlight: lastFlight.current,
      paused: paused || popover === 'residents' || !!residentFollow, inside: !!inside, harvesting: !!harvest, replaying: !!props.replaying, guide: guide || structure, hidden: document.hidden, offline: !!props.offline, presenting: !!moment || showMoments })) return
    const first = batch.find((m) => autoMoment(m, feed.preferences) && world.districts.some((d) => d.key === m.buildingKey))
    if (first) visitMoment(first)
  }, (progress) => {
    if (!reducedMotion && !props.replaying && !inside && !guide && !structure) setSparks(new Set(progress.map((m) => m.buildingKey)))
  }, source, (handled) => {
    if (props.replaying) return
    setDoneMs(10_000)
    setDoneNote(handled.length === 1 ? handled[0].message : `${handled[0].message}，另有 ${handled.length - 1} 件也已在原会话处理`)
  })
  useEffect(() => {
    if (!sparks.size) return
    const timer = window.setTimeout(() => setSparks(new Set()), 2200)
    return () => window.clearTimeout(timer)
  }, [sparks])
  const inWorld = (m: TownMoment) => world.districts.some((d) => d.key === m.buildingKey)
  const queued = feed.queue.filter((m) => inWorld(m) && m.key !== moment?.key)
  const away = feed.away.filter(inWorld)
  const localAway = away.filter((m) => m.local)
  const remoteAway = away.filter((m) => !m.local)
  const awayText = (items: TownMoment[]) => {
    const counts = (kind: TownMoment['kind']) => items.filter(item => item.kind === kind).length
    return [[counts('ripe'), '棵菜熟了'], [counts('decision'), '件要你决定'], [counts('returned'), '件已回到会话推进']]
      .filter(([count]) => Number(count) > 0).map(([count, label]) => `${count} ${label}`).join('，') || `${items.length} 条新动态`
  }
  const awayFirst = localAway[0] ?? remoteAway[0]
  const visibleMoment = !inside && !paused && !guide && !structure && !harvest && !props.replaying ? moment : null
  useEffect(() => { if (moment && !feed.queue.some((m) => m.key === moment.key)) setMoment(null) }, [moment, feed.queue])
  useEffect(() => { setResolving({ busy: false, error: '' }) }, [moment?.key])
  useEffect(() => {
    if (!moment && !showMoments) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !hasOpenModal()) { setMoment(null); setShowMoments(false) } }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [moment, showMoments])
  const nextPending = (from: number, step: 1 | -1) => {
    if (!harvest) return -1
    for (let i = from + step; i >= 0 && i < harvest.ids.length; i += step) if (results[i] === 'pending') return i
    return -1
  }
  // 当前这棵收下或退回了：稍等一下，自动去下一棵还没收的。
  const current = harvest ? results[harvest.index] : undefined
  useEffect(() => {
    if (!harvest || structure || current === 'pending') return
    const t = window.setTimeout(() => {
      const n = nextPending(harvest.index, 1)
      if (n >= 0) goHarvest(harvest.ids, n)
    }, 900)
    return () => window.clearTimeout(t)
  }, [harvest?.index, current, structure])
  useEffect(() => {
    if (!harvest) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !inside && !hasOpenModal()) setHarvest(null) }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [harvest, inside])
  const [stopIndex, setStopIndex] = useState(0)
  const [tick, setTick] = useState(0)
  useEffect(() => {
    if (!kiosk || paused || residentFollow || inside || harvest || guide || structure || showMoments || popover === 'residents' || props.replaying || props.offline || document.hidden || stops.length < 2) return
    const resumeDelay = Math.max(0, followUntil.current - Date.now(), 30_000 - (Date.now() - lastTouch.current))
    const t = window.setTimeout(() => {
      // 刚拖过或缩放过：这一轮先不动，过一会儿再试。
      if (Date.now() - lastTouch.current < 30_000) { setTick((n) => n + 1); return }
      if (document.hidden) { setTick((n) => n + 1); return }
      setMoment(null)
      const next = (stopIndex + 1) % stops.length
      setStopIndex(next)
      flyTo(stops[next], 1400)
    }, moment ? resumeDelay : rotateMs)
    return () => window.clearTimeout(t)
  }, [kiosk, paused, residentFollow, inside, harvest, guide, structure, showMoments, popover, props.replaying, props.offline, moment, stops, stopIndex, rotateMs, tick])

  // 滚轮缩放：以光标为中心。
  useEffect(() => {
    const el = box.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      // 说明面板里滚轮是翻页，不缩放地图。
      if (structure || inside || (e.target as Element | null)?.closest?.('.town-guide, .town-world-ui, .town-harvest-bar')) return
      e.preventDefault()
      stop(); lastTouch.current = Date.now(); leaveNav()
      const r = el.getBoundingClientRect()
      setCam((c) => clampCamera(zoomAt(c ?? camera, Math.exp(e.deltaY * 0.0015), (e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height, aspect), world.bounds))
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  })

  // 悬停在房子上：在鼠标旁显示项目概况（几个 Agent 在做、核心功能、下一步）。拖地图、进室内时收起。
  const [hover, setHover] = useState<{ key: string; x: number; y: number } | null>(null)
  const hoverHouse = (key: string | null, at?: { x: number; y: number }) => {
    const r = box.current?.getBoundingClientRect()
    if (!key || !at || !r || drag.current?.moved) { setHover(null); return }
    setHover({ key, x: Math.min(at.x - r.left + 16, r.width - 300), y: Math.max(8, Math.min(at.y - r.top + 12, r.height - 260)) })
  }
  // 进房间时房子被卸载，收不到 pointerleave；这里清掉，回到世界时才不会留下一张失主的卡片。
  useEffect(() => { if (inside) setHover(null) }, [inside])
  const hoverB = hover && !inside ? model.buildings.find((b) => b.key === hover.key) ?? null : null
  const onPointerDown = (e: RPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || inside || structure) return
    drag.current = { x: e.clientX, y: e.clientY, cam: camera, moved: false, id: e.pointerId }
  }
  const onPointerMove = (e: RPointerEvent<HTMLDivElement>) => {
    const d = drag.current
    if (!d || d.id !== e.pointerId) return
    const dx = e.clientX - d.x, dy = e.clientY - d.y
    if (!d.moved && Math.hypot(dx, dy) < 5) return
    if (!d.moved) { d.moved = true; releaseResident(); stop(); dropBack(); setHover(null); box.current?.setPointerCapture(e.pointerId) }
    lastTouch.current = Date.now()
    const r = box.current!.getBoundingClientRect()
    const k = d.cam.w / r.width
    setCam(clampCamera({ cx: d.cam.cx - dx * k, cy: d.cam.cy - dy * k, w: d.cam.w }, world.bounds))
  }
  const onPointerUp = (e: RPointerEvent<HTMLDivElement>) => {
    const d = drag.current
    drag.current = null
    if (d?.moved) { swallowClick.current = true; box.current?.releasePointerCapture(e.pointerId) }
  }
  const zoomBy = (f: number) => { lastTouch.current = Date.now(); leaveNav(); flyTo(clampCamera(zoomAt(camera, f, 0.5, 0.5, aspect), world.bounds), 350) }
  const visitResidents = () => {
    if (!world.residential) return
    setInside(null); lastTouch.current = Date.now(); leaveNav()
    flyTo(fitResidents(), 650)
  }
  const selectResident = (id: ResidentId) => { setResidentSelected(id); setPopover('residents') }
  const enterResidentProject = (id: string) => { const d = world.districts.find((d) => d.id === id); if (d) { setPopover(null); enter(d.key) } }
  const locateResident = (id: ResidentId) => {
    const actor = residentStore.getSnapshot().actors[id]
    if (!actor.trip && !actor.wander) { visitResidents(); return }
    lastTouch.current = Date.now(); leaveNav(); setHarvest(null); setMoment(null); setShowMoments(false)
    setResidentSelected(id); setPopover(null); setResidentWatch(id); setResidentFollow(id)
  }
  // 订阅只发生在 ResidentFollow；每次生活推进用最新相机、房间与布局，避免动画自身触发跟随循环。
  residentFrame.current = (actor) => {
    if (!actor || !world.residential) { releaseResident(); setResidentWatch(null); return }
    if (!actor.trip && !actor.wander && !residentFollow) { setResidentWatch(null); return }
    if (!residentFollow || document.hidden || props.replaying || structure) return
    if (actor.trip?.phase === 'inside') {
      const destination = world.districts.find((d) => d.id === actor.trip!.projectId)
      if (destination) { stop(); setInside(destination.key) }
      return
    }
    if (inside) setInside(null)
    const point = actor.trip ?? actor.wander ?? addPoint(cellOrigin(world.residential), actor)
    const p = iso(point.x, point.y), w = 900, h = w / aspect
    let fx = .5, fy = .56
    if (popover === 'residents') {
      const rect = box.current?.getBoundingClientRect(), panel = box.current?.querySelector('.town-residents-panel')?.getBoundingClientRect()
      if (rect && panel) {
        if (panel.width > rect.width * .75) fy = .25
        else fx = Math.min(.85, .5 + (panel.right - rect.left) / rect.width / 2)
      } else { fx = compact ? .5 : .72; fy = compact ? .25 : .56 }
    }
    const target = clampCamera({ cx: p[0] - (fx - .5) * w, cy: p[1] - (fy - .5) * h, w }, world.bounds)
    if (Math.abs(camera.cx - target.cx) > 2 || Math.abs(camera.cy - target.cy) > 2 || Math.abs(camera.w - target.w) > 2) flyTo(target, 420)
    if (!actor.trip && !actor.wander) { setResidentFollow(null); setResidentWatch(null) }
  }
  useEffect(() => { if (props.replaying) { releaseResident(); setResidentWatch(null) } }, [props.replaying])

  const view = viewBoxOf(camera, aspect)
  const far = camera.w > FAR_W
  const arrivedAt = arrived?.kind === 'project'
    ? (() => { const d = world.districts.find((x) => x.id === arrived.id); return d ? { kind: 'project' as const, d } : null })()
    : arrived ? (() => { const v = world.villages.find((x) => x.key === arrived.key); return v ? { kind: 'area' as const, name: v.name, count: v.cells.length - 1 } : null })() : null
  const secondaryTools = <>
    <button type="button" onClick={() => { setPopover(null); lastTouch.current = Date.now(); leaveNav(); flyTo(fitCamera(cellBox(world.plaza.ox, world.plaza.oy), aspect, 1.1)) }} title="回到中央广场">广场</button>
    <span className="town-guide-anchor">
      <button type="button" {...{ [POPOVER_ATTR]: 'guide' }} aria-pressed={guide} className={guide ? 'is-on' : undefined} onClick={() => (guide ? setGuide(false) : openGuide())} title="小镇怎么看：地图上的东西、怎么操作、每天怎么用">怎么看</button>
      {!compactTools && !guideSeen && !guide && <span className="town-guide-bubble" role="note">第一次来？点这里看怎么用</span>}
    </span>
    <button type="button" aria-haspopup="dialog" aria-expanded={structure} onClick={e => openStructure(e.currentTarget)} title="查看 SS 自身的结构说明首版样本">结构说明</button>
    <button type="button" aria-pressed={byAgent} className={byAgent ? 'is-on' : undefined} onClick={() => { setByAgent(!byAgent); setAgentFocus(null) }} title="按会话来自哪个 Agent 着色">按 Agent 看</button>
    <button type="button" {...{ [POPOVER_ATTR]: 'projects' }} aria-expanded={projectsOpen} className={projectsOpen ? 'is-on' : undefined} onClick={() => setProjectsOpen(!projectsOpen)} title="按片区列出全部项目：点项目名去它的房子和门前花园">项目 {world.districts.length}</button>
    {!props.replaying && oldestWait != null && <span className={`town-basket-wait${oldestWait >= OVERDUE_MS ? ' is-overdue' : ''}`} role="status" title="从交付时算起，只统计未满 7 天的交付，等满 30 分钟变红">未满 7 天的交付，最久等了 {waitedText(oldestWait)}</span>}
    {!props.replaying && staleRipe > 0 && <span className="town-basket-wait is-stale" role="status">另有 {staleRipe} 件已等满 7 天</span>}
  </>
  return (
    <div className={`town-world${compactTools ? ' has-compact-tools' : ''}${moment ? ' has-moment' : ''}`} ref={box} onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp}
      onPointerDownCapture={() => { lastTouch.current = Date.now(); stop() }} onKeyDownCapture={() => { lastTouch.current = Date.now(); stop() }}
      onClickCapture={(e) => { if (swallowClick.current) { swallowClick.current = false; e.stopPropagation(); e.preventDefault() } }}>
      <div className="town-world-surface" inert={structure}>
      {/* 工作详情与抽屉暂停的是镜头；居民只由自己的“暂停散步”控制。 */}
      <ResidentClock store={residentStore} active={!props.replaying && !structure} />
      <div className="town-moment-status" role="status" aria-live="polite" aria-atomic="true">{visibleMoment?.message ?? ''}</div>
      {hoverB && hover && <HouseCard info={houseInfo(hoverB, props.snapshot?.features, props.snapshot?.structures?.find(s => s.repo_id === hoverB.repo?.id))} style={{ left: Math.max(8, hover.x), top: hover.y }} />}
      {insideB ? (
        <>
          <InteriorScene b={insideB} model={model} selected={props.selected} highlight={props.highlight} onSelect={props.onSelect} changed={props.changed} offline={props.offline}
            features={props.snapshot?.features ?? null} structure={props.snapshot?.structures?.find(s => s.repo_id === insideB.repo?.id)}
            writeable={!remoteAccess() && !props.replaying && !props.offline && !!insideB.repo && insideB.repo.id < 1_000_000_000}
            focus={roomFocus?.key === insideB.key ? roomFocus : null}
            residentVisitors={props.replaying ? undefined : <ResidentRoomVisitors store={residentStore} projectId={world.districts.find((d) => d.key === insideB.key)?.id ?? ''} />} />
          <div className="town-world-tools is-inside" onPointerDown={(e) => e.stopPropagation()}>
            <button type="button" onClick={() => { releaseResident(); setInside(null) }} title="回到世界（Esc）">← 回到世界</button>
            {!props.replaying && <button type="button" data-town-popover="residents" aria-expanded={popover === 'residents'} onClick={() => setPopover(popover === 'residents' ? null : 'residents')}>居民 7</button>}
            <button type="button" aria-haspopup="dialog" aria-expanded={structure} onClick={e => openStructure(e.currentTarget)} title={insideB ? "查看这个项目的目标、功能关系与验证依据" : "查看 SS 自身的结构说明首版样本"}>结构说明</button>
          </div>
          <p className="town-world-hint is-inside">{insideB.name} · 室内：工作台是工作项，点任何东西看详情</p>
          {guide && <div {...{ [POPOVER_ATTR]: 'guide' }} style={{ display: 'contents' }}><TownGuide onClose={() => setGuide(false)} follow={feed.preferences} onFollowChange={feed.savePreferences} /></div>}
        </>
      ) : (
        <>
      <WorldScene {...props} stalled={stalledByHouse} onHoverHouse={hoverHouse} onSelect={sceneSelect} onNavigate={navigate} focusArea={focusArea} world={world} view={view} far={far} agents={byAgent ? { focus: agentFocus } : null}
        sceneRef={residentSceneRef} residents={props.replaying ? undefined : { store: residentStore, active: !paused && !structure, selected: popover === 'residents' ? residentSelected : null, onSelect: selectResident, onEnter: enterResidentProject }}
        dispatch={source === 'here' ? props.snapshot?.dispatch ?? [] : []} onDispatch={remoteAccess() || props.snapshot?.dispatch_available === false ? undefined : (task) => window.location.assign(dispatchHref(task))}
        momentGlow={!reducedMotion && !props.replaying ? moment?.buildingKey : undefined} progressSparks={reducedMotion ? undefined : sparks} />
      <div className="town-world-tools" onPointerDown={(e) => e.stopPropagation()}>
        <button type="button" onClick={() => zoomBy(0.7)} aria-label="放大" title="放大（也可以滚动滚轮）">＋</button>
        <button type="button" onClick={() => zoomBy(1.4)} aria-label="缩小" title="缩小">－</button>
        <button type="button" onClick={() => { lastTouch.current = Date.now(); leaveNav(); flyTo(fitAll()) }} title="看全部街区">全景</button>
        {!props.replaying && <button type="button" data-town-popover="residents" aria-expanded={popover === 'residents'} className={popover === 'residents' ? 'is-on' : undefined}
          onClick={() => { const open = popover !== 'residents'; setPopover(open ? 'residents' : null); if (open && !residentFollow) visitResidents() }} title="七位常住居民：去她们家，摸摸头，看看今天的小事">居民 7</button>}
        {!props.replaying && <button type="button" className={`town-basket${ripe.length ? ' has-ripe' : ''}`} onClick={startHarvest} disabled={!ripe.length && !harvest}
          title={`${ripe.length ? `熟了 ${ripe.length} 棵：一棵一棵打开验收卡片，收下或退回` : '现在没有熟了的菜（没有待验收的工作项）'}。菜地只放待验收交付；Agent 交给你的事在工作面板的“待审阅／验收”，卡住的工作在“每日十分钟”。`}>收菜 {ripe.length}</button>}
        {compactTools ? <>
          <button ref={toolsTrigger} type="button" data-town-popover="tools" aria-expanded={popover === 'tools'} aria-controls={toolsId} onClick={() => setPopover(popover === 'tools' ? null : 'tools')}>更多</button>
          {popover === 'tools' && <div className="town-world-more-panel" data-town-popover="tools" role="group" aria-label="更多地图操作" id={toolsId}>{secondaryTools}</div>}
        </> : secondaryTools}
      </div>
      {projectsOpen && <div {...{ [POPOVER_ATTR]: 'projects' }} style={{ display: 'contents' }}><ProjectList world={world} isRemote={isRemote} onNavigate={navigate} onEnter={enter} /></div>}
      {deskOpen && <div {...{ [POPOVER_ATTR]: 'desk' }} style={{ display: 'contents' }}><DeskList groups={deskProjects(world, isRemote)} onNavigate={(t) => { setDeskOpen(false); navigate(t) }}
        onQueue={() => { setDeskOpen(false); props.onSelect({ kind: 'review-desk', key: 'review-desk' }) }} onClose={() => setDeskOpen(false)} /></div>}
      <div className="town-moments town-world-ui" {...{ [POPOVER_ATTR]: 'moments' }} onPointerDown={(e) => e.stopPropagation()}>
        {queued.length > 0 && <button type="button" aria-expanded={showMoments} onClick={() => setShowMoments(!showMoments)}>{queued.length} 处有新动态</button>}
        {showMoments && queued.length > 0 && <ol className="town-moment-list" aria-label="新动态，按优先级排列">
          {queued.map((m) => <li key={m.key}><button type="button" disabled={paused || !!harvest || !!props.replaying || guide} onClick={() => visitMoment(m)}>{m.message}{!m.local && <small>另一台电脑 · 仅查看</small>}</button></li>)}
        </ol>}
      </div>
      {away.length > 0 && <div className="town-away town-world-ui" role="status" onPointerDown={(e) => e.stopPropagation()}>
        <span>{localAway.length ? `你离开期间：${awayText(localAway)}` : '你离开期间有其他设备的新动态'}</span>
        {remoteAway.length > 0 && <span>另一台电脑：{awayText(remoteAway)}（请到那台电脑处理）</span>}
        <button type="button" disabled={paused || !!harvest || !!props.replaying || guide} onClick={() => { visitMoment(awayFirst); feed.dismissAway() }}>带我去看</button>
        <button type="button" onClick={feed.dismissAway}>知道了</button>
      </div>}
      {visibleMoment && <div className="town-moment-overlay town-world-ui">
        <MomentCard moment={visibleMoment} ripeCount={ripe.length} item={visibleMoment.itemId ? model.buildings.flatMap((b) => b.items).find((w) => w.id === visibleMoment.itemId) : undefined}
          onOpen={() => { setMoment(null); props.onSelect(visibleMoment.approvalId ? { kind: 'approval', key: visibleMoment.approvalId } : { kind: 'item', key: visibleMoment.itemId! }) }}
          onHarvest={() => { const ids = [visibleMoment.itemId!, ...ripe.map((r) => r.item.id).filter((id) => id !== visibleMoment.itemId)]; setMoment(null); goHarvest(ids, 0) }}
          onLater={() => setMoment(null)} onAcknowledge={() => { feed.acknowledge(visibleMoment.key); setMoment(null) }}
          busy={resolving.busy} error={resolving.error}
          onResolve={visibleMoment.itemId ? (status) => {
            const m = visibleMoment
            setResolving({ busy: true, error: '' })
            api.patchItem(m.itemId!, { status, expected_review_revision: m.reviewRevision }).then(() => {
              feed.acknowledge(m.key); setMoment(null); setResolving({ busy: false, error: '' })
              setDoneMs(4000); setDoneNote(status === 'done' ? `已收下 ${m.itemId}` : `已退回 ${m.itemId}，等 Agent 接着改`)
            }, (e) => setResolving({ busy: false, error: e instanceof Error ? e.message : '没有保存成功' }))
          } : undefined} />
      </div>}
      {doneNote && <div className="town-done-note town-world-ui" role="status">{doneNote}</div>}
      {(arrivedAt || navNote) && <div className="town-arrived town-world-ui" role="status" onPointerDown={(e) => e.stopPropagation()}>
        {navNote ? <span>{navNote}</span>
          : arrivedAt?.kind === 'project' ? <>
            <span>已到「{arrivedAt.d.b.name}」的房子和门前花园{isRemote(arrivedAt.d) ? ' · 另一台电脑，仅查看' : ''}</span>
            <button type="button" onClick={() => enter(arrivedAt.d.key)}>进入工作室</button>
          </> : arrivedAt ? <span>「{arrivedAt.name}」· {arrivedAt.count} 个项目：点名牌去它的门前花园</span> : null}
      </div>}
      {back && <button type="button" className="town-moment-return town-world-ui" disabled={paused || !!harvest || !!props.replaying || guide}
        onPointerDown={(e) => e.stopPropagation()} onClick={goBack}>回到刚才的位置</button>}
      {byAgent && (
        <div className="town-agent-legend" role="group" aria-label="按 Agent 筛选" onPointerDown={(e) => e.stopPropagation()}>
          <button type="button" aria-pressed={agentFocus == null} onClick={() => setAgentFocus(null)}>全部</button>
          {legend.map((a) => (
            <button key={a.key} type="button" aria-pressed={agentFocus === a.key} disabled={a.sessions === 0}
              onClick={() => setAgentFocus(agentFocus === a.key ? null : a.key)}>
              <i style={{ background: a.color }} />{a.label}<small>{a.sessions} 个会话 · {a.projects} 个项目</small>
            </button>
          ))}
        </div>
      )}
      <MiniMap world={world} view={view} needsYou={needsYou} pending={model.pendingApprovals} onJump={(p) => { lastTouch.current = Date.now(); leaveNav(); flyTo(clampCamera({ cx: p[0], cy: p[1], w: Math.min(camera.w, 1500) }, world.bounds), 600) }} />
      <p className="town-world-hint">拖动地图移动 · 滚轮缩放 · 拉远看全部项目</p>
      {guide && <div {...{ [POPOVER_ATTR]: 'guide' }} style={{ display: 'contents' }}><TownGuide onClose={() => setGuide(false)} follow={feed.preferences} onFollowChange={feed.savePreferences} /></div>}
      {harvest && !props.replaying && <HarvestBar ids={harvest.ids} index={harvest.index} results={results} model={model}
        onPrev={() => { const n = nextPending(harvest.index, -1); if (n >= 0) goHarvest(harvest.ids, n) }}
        onNext={() => { const n = nextPending(harvest.index, 1); if (n >= 0) goHarvest(harvest.ids, n) }}
        onReopen={() => goHarvest(harvest.ids, harvest.index)} onEnd={() => setHarvest(null)} />}
        </>
      )}
      {popover === 'residents' && !props.replaying && <ResidentsPanel store={residentStore} selected={residentSelected} onSelect={setResidentSelected} onClose={() => setPopover(null)} onVisit={visitResidents}
        destinations={residentContext?.destinations} onLocate={locateResident} following={residentFollow} onStopFollow={releaseResident} />}
      <ResidentFollow store={residentStore} id={residentWatch} following={residentFollow === residentWatch && !!residentFollow} active={!props.replaying && !structure}
        controls={popover !== 'residents'} onFrame={residentFrame} onFollow={locateResident} onStop={releaseResident} />
      </div>
      {structure && <TownStructure onClose={closeStructure} project={insideB ? { b: insideB, features: props.snapshot?.features ?? null, structure: props.snapshot?.structures?.find(s => s.repo_id === insideB.repo?.id) } : undefined} />}
    </div>
  )
}

export interface DeskGroup { device: string; remote: boolean; projects: { d: District; count: number }[] }

/** 验收台上等你的项目，按电脑分组：这台在前，其他电脑的只能看。每组内等得多的在前。 */
export function deskProjects(world: WorldLayout, isRemote: (d: District) => boolean): DeskGroup[] {
  const groups = new Map<string, DeskGroup>()
  for (const d of world.districts) {
    const count = d.b.items.filter((w) => w.status === 'review' && !attentionManaged(w)).length
    if (!count) continue
    const remote = isRemote(d)
    const device = remote ? d.b.repo?.device || '另一台电脑' : '这台电脑'
    if (!groups.has(device)) groups.set(device, { device, remote, projects: [] })
    groups.get(device)!.projects.push({ d, count })
  }
  const out = [...groups.values()].sort((a, b) => Number(a.remote) - Number(b.remote) || a.device.localeCompare(b.device))
  for (const g of out) g.projects.sort((a, b) => b.count - a.count || a.d.b.name.localeCompare(b.d.b.name))
  return out
}

/** 验收台列表：点项目去它的门口（房子和门前菜地），在那里看熟了的菜。 */
function DeskList({ groups, onNavigate, onQueue, onClose }: { groups: DeskGroup[]; onNavigate: (t: NavTarget) => void; onQueue: () => void; onClose: () => void }) {
  const local = groups.find((g) => !g.remote)
  return (
    <div className="town-projects town-desk-list town-world-ui" role="region" aria-label="验收台：等你验收的项目" onPointerDown={(e) => e.stopPropagation()}>
      <p className="town-projects-hint">点项目去它的门口，熟了的菜在门前菜地里。</p>
      {groups.map((g) => (
        <section key={g.device}>
          <h3>{g.device} · {g.projects.reduce((n, p) => n + p.count, 0)} 件{g.remote ? '（只能看，要到那台电脑上处理）' : ''}</h3>
          <ul>
            {g.projects.map(({ d, count }) => (
              <li key={d.key}>
                <button type="button" className="town-projects-name" onClick={() => onNavigate({ kind: 'project', id: d.id })} title="去它的房子和门前菜地">{d.b.name}</button>
                <span className="muted">{count} 件</span>
                <button type="button" onClick={() => onNavigate({ kind: 'project', id: d.id })} aria-label={`去门口：${d.b.name}`}>去门口</button>
              </li>
            ))}
          </ul>
        </section>
      ))}
      <div className="town-desk-list-foot">
        {local && <button type="button" onClick={onQueue}>在关注队列里看这台的全部</button>}
        <button type="button" onClick={onClose}>关闭</button>
      </div>
    </div>
  )
}

/** 项目列表：按片区列出全部项目。项目名 / “去花园”和名牌同一个导航入口；“工作室”才进室内。 */
function ProjectList({ world, isRemote, onNavigate, onEnter }: { world: WorldLayout; isRemote: (d: District) => boolean; onNavigate: (t: NavTarget) => void; onEnter: (key: string) => void }) {
  const groups = [
    { key: '', title: '中央广场一带', area: false, members: world.districts.filter((d) => d.kind === 'central') },
    ...world.villages.map((v) => ({ key: v.key, title: v.name, area: true, members: world.districts.filter((d) => d.village === v.key) })),
    { key: '', title: '野外', area: false, members: world.districts.filter((d) => d.kind === 'wild') },
  ].filter((g) => g.members.length)
  return (
    <div className="town-projects town-world-ui" role="region" aria-label="项目列表" onPointerDown={(e) => e.stopPropagation()}>
      <p className="town-projects-hint">点项目名去它的房子和门前花园；“工作室”走进项目内部。</p>
      {groups.map((g) => (
        <section key={`${g.title}-${g.key}`}>
          <h3>{g.area
            ? <button type="button" onClick={() => onNavigate({ kind: 'area', key: g.key })} title="把这一带的全部项目框进画面">{g.title} · {g.members.length} 个项目</button>
            : `${g.title} · ${g.members.length} 个项目`}</h3>
          <ul>
            {g.members.map((d) => (
              <li key={d.key}>
                <button type="button" className="town-projects-name" onClick={() => onNavigate({ kind: 'project', id: d.id })} title="去它的房子和门前花园">{d.b.name}</button>
                {isRemote(d) && <small>另一台电脑 · 仅查看</small>}
                <button type="button" onClick={() => onNavigate({ kind: 'project', id: d.id })} aria-label={`去花园：${d.b.name}`}>去花园</button>
                <button type="button" onClick={() => onEnter(d.key)} aria-label={`进入工作室：${d.b.name}`}>工作室</button>
              </li>
            ))}
          </ul>
        </section>
      ))}
      {world.emptyVillages.map((v) => <p key={v.key} className="town-projects-empty">「{v.name}」：当前显示范围里没有项目（可能已归档、被筛选，或来源设备不在）。</p>)}
    </div>
  )
}

/** 收菜进度条：第几棵、这棵是什么、已收几棵、退回几棵。收下 / 退回的按钮在验收卡片里。 */
function HarvestBar({ ids, index, results, model, onPrev, onNext, onReopen, onEnd }: {
  ids: string[]; index: number; results: ReturnType<typeof harvestResult>[]; model: TownModel; onPrev: () => void; onNext: () => void; onReopen: () => void; onEnd: () => void
}) {
  const item = model.buildings.flatMap((b) => b.items).find((w) => w.id === ids[index])
  const harvested = results.filter((r) => r === 'harvested').length
  const returned = results.filter((r) => r === 'returned').length
  const left = results.filter((r) => r === 'pending').length
  const now = results[index]
  return (
    <div className="town-harvest-bar" role="region" aria-label="收菜" onPointerDown={(e) => e.stopPropagation()}>
      <p className="town-harvest-title">
        <strong>收菜 {index + 1}/{ids.length}</strong>
        <span>已收 {harvested} · 退回 {returned} · 还剩 {left}</span>
      </p>
      {left === 0 ? <p className="town-harvest-now">这一批都看完了。收下的进了粮仓，退回的重新种下，Agent 会接着改。</p>
        : <p className="town-harvest-now">{now === 'harvested' ? '收下了 ✓ ' : now === 'returned' ? '退回重种 ↺ ' : ''}<code>{ids[index]}</code> {item?.title ?? '这项已不在地里'}</p>}
      <p className="town-harvest-hint">{remoteAccess()
        ? '可在这里查看结果，请回本机面板验收或退回修改。'
        : '在右侧交付卡片查看结果。符合要求就点“验收并完成”，需要补充就点“退回修改”。'}</p>
      <div className="town-harvest-actions">
        <button type="button" onClick={onPrev}>上一棵</button>
        <button type="button" onClick={onReopen}>重新打开卡片</button>
        <button type="button" onClick={onNext}>跳过，下一棵</button>
        <button type="button" onClick={onEnd}>结束收菜</button>
      </div>
    </div>
  )
}

function MiniMap({ world, view, needsYou, pending, onJump }: { world: WorldLayout; view: Box; needsYou: (b: BuildingView) => boolean; pending: TownModel['pendingApprovals']; onJump: (p: Pt) => void }) {
  const b = world.bounds, t = world.tiles
  const diamond = (ox: number, oy: number) => [iso(ox, oy), iso(ox + INNER_W, oy), iso(ox + INNER_W, oy + INNER_D), iso(ox, oy + INNER_D)].map((p) => p.join(',')).join(' ')
  return (
    <svg className="town-minimap" viewBox={`${b.x} ${b.y} ${b.w} ${b.h}`} aria-label="小地图：点一下跳过去"
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => {
        const r = (e.currentTarget as SVGSVGElement).getBoundingClientRect()
        const s = Math.min(r.width / b.w, r.height / b.h)
        const ox = (r.width - b.w * s) / 2, oy = (r.height - b.h * s) / 2
        onJump([b.x + (e.clientX - r.left - ox) / s, b.y + (e.clientY - r.top - oy) / s])
      }}>
      <polygon points={[iso(t.gx0, t.gy0), iso(t.gx1, t.gy0), iso(t.gx1, t.gy1), iso(t.gx0, t.gy1)].map((p) => p.join(',')).join(' ')} fill="#d7e2bf" />
      <polygon points={diamond(world.plaza.ox, world.plaza.oy)} fill="#5b6cd8" opacity="0.8" />
      {world.districts.map((d) => (
        <polygon key={d.key} points={diamond(d.ox, d.oy)} fill={needsYou(d.b) ? '#e0a400' : buildingColors(d.b.repo?.id).roof} opacity="0.9"
          stroke={statusOf(d.b, pending).blocked ? '#d2483d' : 'none'} strokeWidth={b.w / 70} />
      ))}
      <rect x={view.x} y={view.y} width={view.w} height={view.h} fill="none" stroke="#2d6cdf" strokeWidth={b.w / 90} />
    </svg>
  )
}
