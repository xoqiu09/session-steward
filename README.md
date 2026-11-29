# Session Steward · SS 小镇

> **项目状态**　小镇已完成，进入维护状态，今后不再新增功能，仍可[下载使用](https://github.com/xoqiu09/session-steward/releases/tag/v0.3.0-rc.17)。

**同时开着好几个 Claude Code 和 Codex？把它们放进一座小镇。**

每个项目是一栋房子，每个 Agent 会话是门口干活的小人；等你批准的事钉在广场告示栏上，做完的交付长成菜地里熟了的菜。你不用在十几个终端之间来回翻，抬头看一眼就知道：**谁在干什么、卡在哪、下一步该谁动手。**

[下载 App](https://github.com/xoqiu09/session-steward/releases/tag/v0.3.0-rc.17) · [先看演示](#先用演示数据看一眼) · [首次使用](docs/FIRST-USE.zh-CN.md) · [完整手册](docs/GUIDE.zh-CN.md) · [设计笔记](docs/DESIGN-NOTES.zh-CN.md) · [演示视频分镜](docs/DEMO-VIDEO.zh-CN.md) · [English](README.en.md) · MIT

![微缩庭园画风下的小镇全景。六栋房子代表虚构项目，另有一间居民小屋。中央广场上有告示栏、验收台和派活台。全部为合成数据。](docs/images/town.jpg)

> **v0.3.0-rc.17 公开试用版** · macOS 13+（Apple 芯片 / Intel）· 中文界面 · 数据只留在本机、无遥测、不需要账号。这是预发布，欢迎在 [Issues](https://github.com/xoqiu09/session-steward/issues) 告诉我哪里卡住了。
>
> 上图展示六个合成项目。[实际启动的演示](#先用演示数据看一眼)会显示三个虚构项目：示例-阅读站、示例-发布清单、示例-素材册。打开「示例-阅读站」，可以看到 Agent 已交付的任务正等你验收。接入自己的项目需要 Claude Code 或 Codex，运行演示无需安装它们。

[核对演示结果](docs/DEMO.zh-CN.md#会看到什么)。给素材册保存目录后，任务和验收状态应保持原样。

## 为什么做它

AI 编程已经从“一个助手陪你写”变成“好几个 Agent 同时在好几个项目里干活”。人反而成了瓶颈：哪个窗口在等你批权限？哪个说做完了其实没验证？哪个已经停了半小时没人管？

SS 不替你写代码，也不替你做决定。它只做一件事：**把多 Agent 并行工作的状态摆到一张地图上，把需要人的注意力的事情收拢到一处。**

## 它能做什么

| | |
| --- | --- |
| 🏘 **一张地图看全部** | 房子 = 项目，小人 = 会话（Claude 小姐 / ChatGPT 小姐），常一起开发的项目聚成村庄。房子位置固定，不会因为状态变化乱跑。 |
| 📌 **等你的事集中在告示栏** | 工具权限请求、Agent 的提问、等合并的分支都在广场和右侧队列里，直接允许、拒绝或回到原会话处理。 |
| 🥬 **“Agent 说做完了” ≠ 你点了头** | 交付会长成熟了的菜，“收菜”时逐个看交付了什么、在哪看、怎么验证。只有你能点“验收并完成”。会话停止、沉默都不算完成。 |
| 🏠 **进屋看懂一个项目** | 每个房间四个入口：项目概况、功能地图、当前推进、验证依据。Agent 回报的功能进度和你的验收分开记录。 |
| 🔔 **忘了的事会再提醒** | 菜单栏和顶部“灵动岛”提醒：交付 30 分钟没收、工作停在你手上、你在原会话里已经处理掉的事会自动收起。 |
| 🎨 **六种画风，七位居民** | 微缩庭园、柔和手绘、温暖夜景、清新绘本、经典小镇、AI 工作室；七位居民在路上散步、串门、陪你干活。纯本地，不调用模型。 |

![近景：Claude 小姐和 ChatGPT 小姐在各自的作坊门口干活，头顶标着“工作中 / 等你决定”，告示栏列出两件等你决定的事（合成数据）](docs/images/town-close.jpg)

## 多 Agent 协作

SS 的出发点就是多 Agent 并行：

- **多个 Agent、多个项目同屏。** 小镇通过 hooks 记录 Claude Code 和 Codex（桌面版或命令行版）的会话活动。Agent 可以主动登记任务、回报进展、交付结果。同一个项目里不同 Agent 各有一间作坊，工作在两者之间交接时，会有小推车载着工作编号从一间推到另一间。
- **派活台（本机 Codex）。** 在小镇广场的派活台把任务交给这台电脑上的 Codex：每件任务自动新建分支和独立 worktree，Codex 要执行的操作仍在面板里等你决定。详见 [派活台](#派活台本机-codex)。
- **按授权在后台推进（实验中，默认关闭）。** 你给某项工作划定目标、回合数和期限后，SS 可以在边界内把后续输入排队交给负责的 Codex，并做只读巡检；它不会替你批准工具权限，也不会把“Agent 说做完了”当成验收。设计与边界见 [本机编排说明](docs/orchestration/README.zh-CN.md)。
- **人只在需要时介入。** 所有“要你处理”的事情用同一套口径计数：正式请求、Agent 交给你的事、待验收交付、卡住的工作，不多打扰，也不漏掉。

![项目房间：右侧“功能地图”按用途分组，左侧 Claude 区和 Codex 区各自的工作台；项目与进度均为合成样例](docs/images/structure-room.jpg)

<details>
<summary>更多：项目简报、核心功能进度、结构整理</summary>

- **按项目看简报。** 每个项目显示阶段、一句话结论、卡点、下一步和该谁动手，而不是一长串会话。
- **看得到每个项目的核心功能。** Agent 按功能回报“已完成 / 开发中 / 未开始”和验证情况；鼠标移到房子上就能看到。这些是 Agent 自述，你验收过的才标“你已验收”。
- **结构资料和工作进度分开。** 房间目录由你或当前开发 Agent 整理，SS 不会自动读完所有源码。没有资料时显示“尚未整理”；保存目录不改变任务或验收。[项目结构整理说明](docs/project-structure.md)

![项目简报：按项目列出进展、卡点和下一步，右侧是需要你处理的请求（演示数据）](docs/images/brief.jpg)

</details>

## 画风与居民

点小镇左上角的 **“画风”** 打开场景菜单：先点一个预览，满意再点“使用并记住”；取消或按 Esc 恢复原样。没有选过时默认是微缩庭园。换画风不改变项目、工作或验收状态，选择只保存在当前 App／浏览器。

| 柔和手绘 | 温暖夜景 |
| --- | --- |
| ![柔和手绘画风的小镇全景（合成数据）](docs/images/town-storybook.jpg) | ![温暖夜景画风的小镇全景（合成数据）](docs/images/town-night.jpg) |

七位居民（大肥鱼、Claude、GPT/Codex、Gemini、GLM、Grok、Qwen）住在“七只的小屋”，会在花园散步、聚会、被摸摸头，也会沿路去项目里串门，点“去串门”镜头会跟着走。居民是生活伙伴，不算工作会话，也不会改变任何项目数据。画风细节见[场景说明](docs/town-scenes.zh-CN.md)。

![七位居民在小屋前聚会，左侧是居民面板（合成数据）](docs/images/residents.jpg)

## 三步装好

需要：macOS 13 或更新版本，以及 Claude Code 或 Codex（任一即可，桌面版和命令行版都行）。以下以 v0.3.0-rc.17 预发布为准；它在 Releases 页面里标为 Pre-release。

1. **下载。** 打开 [v0.3.0-rc.17 Release](https://github.com/xoqiu09/session-steward/releases/tag/v0.3.0-rc.17)，下载对应芯片的 `Session-Steward_v0.3.0-rc.17_macOS_arm64.app.zip`（Apple 芯片）或 `…_amd64.app.zip`（Intel）。解压后把 **Session Steward** 拖进“应用程序”。
2. **第一次打开。** 这个版本没有 Apple 签名和公证，macOS 会拦一下：
   - 在“应用程序”里**右键 Session Steward → 打开 → 打开**；
   - 如果没有“打开”按钮（较新的 macOS）：先双击一次，再到“系统设置 → 隐私与安全性”，在下方找到 Session Steward，点“仍要打开”。
   - 习惯用终端的话，也可以去掉下载时附带的“隔离”标记再双击打开（只对这个 App 生效，不改系统设置）：

     ```sh
     xattr -dr com.apple.quarantine "/Applications/Session Steward.app"
     ```

   为什么会被拦：签名和公证需要付费的 Apple 开发者账号。试用的人多起来后会补上，届时也会开放 App 内升级。
3. **按引导点“安装 hooks 并开始”。** 引导会先说明要改哪两个文件（`~/.claude/settings.json` 和 `~/.codex/hooks.json`），改之前会备份，只添加 Steward 自己的条目。用 Codex 的话，还要在 Codex 里信任新加的 hooks。

> 项目放在外置盘或“文稿”“桌面”等位置时，macOS 可能要求允许 steward 访问；每次升级换了程序签名后可能再问一次。没允许时面板底部会提示，到 系统设置 → 隐私与安全性 → 文件与文件夹 打开即可。

装好后新开一个 Claude Code 或 Codex 会话，让它干点活，小镇里就会出现房子和小人。刚装好时小镇是空的，这是正常的：数据来自你自己的会话，作者电脑上的项目目录不会随安装包提供。想先看看效果，见下面的[合成演示](#先用演示数据看一眼)。

<details>
<summary>想自己从源码打包 App</summary>

需要 `git`、Go 1.26.5 及以上，以及 Xcode 命令行工具（`xcode-select --install`）。首次编译需要联网下载 Go 依赖，依赖已缓存时可离线构建。前端已经构建好放在仓库里，不需要 Node。

如果已经克隆，进入实际的仓库根目录，直接运行 `sh scripts/build-app.sh`。首次克隆可按下面的步骤操作。

```sh
git clone https://github.com/xoqiu09/session-steward
cd session-steward
sh scripts/build-app.sh
```

产物在 `dist-app/Session Steward.app`。把它拖进“应用程序”，然后从上面第 2 步继续。
</details>

## 先用演示数据看一眼

装好 v0.3.0-rc.17 的 App 并完成第一次打开（上面第 2 步）后，不安装 hooks 也可以在终端直接运行：

```sh
"/Applications/Session Steward.app/Contents/MacOS/steward" demo
```

从源码运行需要 Go 1.26.5+。首次编译需要联网下载 Go 依赖，依赖已缓存时可离线构建。前端已构建并提交，不需要 Node。

```sh
go build -o bin/steward ./cmd/steward
bin/steward demo
```

运行演示不需要 Claude Code、Codex、Python、curl 或 Git。

它会选一个空闲的本机端口、创建全新的临时目录并打开浏览器。只有三个虚构项目：

- **示例-阅读站**：看完整的概况、用途分组、功能关系和等待查看的交付。
- **示例-发布清单**：看卡点、下一步和一个合成提问。
- **示例-素材册**：已有两项功能，目录尚未整理；按[首次使用](docs/FIRST-USE.zh-CN.md#练习整理示例素材册)导入样例，体验从空目录到可读房间。

演示复用原有结构与状态接口，但不读取真实会话、不安装 hooks、不调用模型、不启动真实 Agent，也不修改 `~/.steward`。进度和验证结果都是合成状态，操作只影响这份演示库。

按 Ctrl+C 停止。数据目录会打印在终端并保留给你复核；再次运行会创建另一份新演示。源码版可用 `bin/steward demo --no-open` 只启动服务。要查看小镇，保持演示运行，在另一终端执行提示中的命令。

如果用 v0.3.0-rc.17 App 执行 `demo --no-open`，请保持演示运行，把引号内的占位文字换成启动终端显示的“演示数据”目录，再在另一终端执行：

```sh
STEWARD_HOME='终端显示的演示数据目录' "/Applications/Session Steward.app/Contents/MacOS/steward" open
```

打开浏览器后点顶部“小镇”。自定义新目录、结束方式与旧脚本兼容说明见[演示说明](docs/DEMO.zh-CN.md)。

## 用起来

### 整理自己的第一个项目

1. 在一个允许修改的项目里新开 Claude Code 或 Codex 会话，给它一件小任务，确认对应项目和会话出现在小镇。
2. 进入房间，展开“整理项目”，点“给 Agent 的整理说明”，把生成的内容复制给**正在开发这个项目的同一个 Agent**。
3. 让它依据项目说明和已有功能登记，提出目标、用途分组、功能关系与依据。可以通过结构接口回报建议，也可以交给你导入预览；不确定的地方保留待核对。
4. 读概况、展开分组，试着沿关系讲清项目。保存只改变说明和分类，不改变任务或验收；手工修改后，Agent 不能直接覆盖。

具体步骤、可复制的补充要求、成功画面和空态排查见[首次使用](docs/FIRST-USE.zh-CN.md)。JSON 格式与接口见[项目结构资料](docs/project-structure.md)。

### 跑通第一个真实任务

1. 新开一个 Claude Code 或 Codex 会话，像平时一样给它任务。
2. 小镇会记录会话活动。开启回报提示时，hooks 会在会话开始时提示 Agent 登记任务。Agent 按提示回报后，你就能看到它写的进展和交付。
3. Agent 需要权限时，告示栏上会多一张卡片。在本机面板，支持面板审批的请求可以在右侧队列里允许或拒绝，其余按卡片提示去派活台或回到原会话处理。远程查看时，请回本机面板处理。
4. Agent 交付后，菜地里的菜会“熟了”。点“收菜”逐个打开交付，查看交付了什么、在哪看、怎么验证。符合要求就点“验收并完成”，需要补充就点“退回修改”。

更细的说明和常见问题见[使用手册](docs/GUIDE.zh-CN.md#先用一个真实任务验证价值)。

### 小镇

App 打开就是小镇的世界地图。

| 地图上的东西 | 意思 |
| --- | --- |
| 房子 | 一个项目。越大说明未完成的工作和最近的活动越多：小木屋 → 房子 → 工坊 → 大楼 |
| 村庄 | 最近常一起开发、互相有关的几个项目，围着一口井 |
| 野外的小屋 | 7 天没动静的项目 |
| 中央广场 | 全镇合计、验收台、告示栏（等你决定的事） |
| 工作小人 | 一个实际会话；手绘和微缩场景以 Claude 小姐／ChatGPT 小姐显示，保留 Agent 来源、编号和状态 |
| 七只的小屋 | 大肥鱼、Claude、GPT/Codex、Gemini、GLM、Grok、Qwen 的家；居民的生活不会增加工作会话或项目计数 |
| 熟了的菜 | 一个等你看的交付 |
| 红白路障 | 有受阻的工作 |
| 门口的“停着 N” | 有工作停在你手上：没做完、没人在推、30 分钟没动静，下一步该你 |
| 退件筐、小纸箱 | 最近失败的运行、正在进行的运行（默认隐藏，在“显示”里打开） |
| 灰色、云朵 | 很久没有新事件，不当作还在工作 |

常用操作：

- **场景**：预览、取消或保存整座小镇的画风；住处、项目、居民行为和工作状态继续沿用。
- **拖动和缩放**：拖动地图移动，滚轮缩放；“全景”看全部，“广场”回到中间。
- **点项目名牌**：镜头飞到那栋房子和门前的菜地，人还在世界里；点**片区名牌**（例如“xx 一带 · 7 个项目”）看整片。看完点“回到刚才的位置”。
- **鼠标移到房子上**：显示项目概况：几个 Agent 在做、核心功能已完成 / 开发中 / 未开始、Agent 建议的下一步。
- **点房子本身**或“进入工作室”：走进项目内部，工作台是工作项，墙上白板是等你决定的事，右侧按“项目概况 / 功能地图 / 当前推进 / 验证依据”阅读；展开“整理项目”可导入或修改该项目的目录。房间内“结构说明”展示所属项目；按 Esc 出来。
- **点小人**：打开会话详情，可以回到原来的会话接着干。
- **居民 7**：去七只的家，选一位摸摸头、叫她散步或回家休息，也可以叫大家来喝茶。她们沿花园小路活动，碰面时用本地预设台词交谈；可以拖到附近小路上。选一个项目点「去串门」，镜头会跟着她沿路到项目屋、进屋参观，再跟着返程回家；拖动或缩放地图可暂停跟随，随时能继续跟上，门口也会显示来访居民。「自己去串门」让她们轮流拜访附近项目。住处、位置、摸头次数、友谊和串门路线保存在当前浏览器，不接模型 API；来访不会修改项目、任务或工作会话。回放历史工作时不显示今天的居民生活。窄窗口中点「居民 7」进入花园，点「回到项目」恢复原来的项目分页。
- 点 **收菜 N** 逐个打开等你看的交付。点「更多」查看未满 7 天的交付最久等了多久，等满 30 分钟会标红。已等满 7 天的交付另行计数。
- **按 Agent 看**、**怎么看**（小镇里的完整说明）。
- **显示**：状态筛选、回放（看过去某一刻的小镇）、包裹和退件筐默认收起，要用时在这里打开，设置记在浏览器里。

房子的位置会记在浏览器里，刷新或重开 App 后还在原处；看过的动态不会重复飞过去。所有没归档的项目都会留在地图上，不想看到某个项目就在完整面板的“项目”里归档它，随时可以恢复。

### 灵动岛提醒

macOS App 可在屏幕菜单栏选择“文件 → 展开顶部提醒”（⌘4）开启原生提醒条；开关在每台 Mac 上分别保存。提醒条悬浮在刘海和菜单栏下方，收起或展开都不会占用摄像头区域。

| 提醒 | 什么时候出现 | 你可以 |
| --- | --- | --- |
| 等你决定 | Agent 要权限或在问你 | 去处理 |
| 你回来过 | 交付以后，你又回到交付的那个会话发了消息 | 已处理、退回修改、看看，或稍后（不点也行，它留在待验收里） |
| 停在你手上 | 工作没做完、没 Agent 在跑、30 分钟没动静，下一步该你或没写 | 看看 |
| 菜熟了 | 新交付；或熟了 30 分钟还没收（再提醒一次） | 收这一棵、开始收菜 |
| 已在原会话处理（回执） | 等你决定的事被你在 Claude / Codex 里处理掉了：回了提问或提醒、在终端里批了命令 | 不用做什么，10 秒后自己消失 |

“你回来过”只记你发消息的时间，不读也不存你说了什么；它不改变工作状态，只有你点“已处理”才算处理。打开页面时就已超时的，只在“收菜”旁标红，不会一打开就弹一串。

不用每件都回面板点：Agent 的提问、提醒和工具权限，你在原会话里回了话或在终端里批准后，会自动从“等你决定”里消失，灵动岛给一句“已在 Codex 里处理：……”。交付不一样，要你点“已处理”才算收下。除了灵动岛里的“已处理 / 退回修改”，批准和合并仍在面板的卡片里由你来点。

### 核心功能进度

Agent 按稳定的功能 ID 回报每项核心功能的实现和验证情况（说明会随 hooks 自动给到 Agent）。首页、工作项详情、房子悬停卡和项目内部都用这同一份清单。内容是 Agent 自述，不是独立校验；Agent 报“验证通过”不等于你验收，你在面板里确认过的才显示“你已验收”。没有回报的项目显示“还没登记核心功能”。格式和规则见 [docs/CORE-FEATURES.md](docs/CORE-FEATURES.md)。

先[安装 hooks](#三步装好)并确认本机 Steward 服务正在运行。下面以 Codex 为例，请使用当前会话的 ID，并确认它关联的工作项已归入要回报的项目。把占位内容换成当前会话 ID 和功能回报 JSON 文件的绝对路径。Claude Code 请用 `--provider claude`。

```sh
~/.steward/bin/steward-hook features --list --provider codex --session '当前会话ID'
~/.steward/bin/steward-hook features --file '/绝对路径/features.json' --provider codex --session '当前会话ID'
```

### 派活台（本机 Codex）

在这台电脑上把任务直接交给你自己的 Codex：打开 `/?view=dispatch`，或点小镇广场上的派活台桌子。先在“可派活的项目”里加入本机的 Git 项目；每件任务自动新建分支和独立 worktree，在同一条 Codex 会话里接着交代下一步、停止，或“回电脑接着做”（交给这台电脑的 Codex 桌面 App）。Codex 要执行的操作会在这里等你决定，“仅允许这一次”只对这一次有效。

- 只接受本机访问，手机和其他设备打不开。
- 需要本机有 `codex` 命令（自动查找，也可在 `~/.steward/config.json` 里用 `"codex"` 指定路径）；找不到时派活台显示不可用，其他功能照常。
- 派活台发起的工作在房子门口挂“派活 · N”。Agent 说做完了仍要你在小镇里验收。

### 合并审批

如果 Agent 在分支上干活，交付后会出现一张“合并审批”卡片。你在 GitHub 网页上合并以后，SS 要读到远端才会自动收起这张卡，卡片上会写明多久前核对过、结果是什么，可以点“立即核对”。分支已经被别的改动取代、不打算合并了，就点“不再合并”：只关掉这张卡，工作的处理状态不变。

### App 菜单

菜单栏的小房子图标显示“等你决定”的数量，有新的审批时会弹系统通知。菜单里可以打开小镇、工作室、每日十分钟或完整面板，开关“开机时启动”，安装或卸载 hooks，以及“退出并停止采集”。关掉窗口不会停止采集。

## 进阶（可选，默认关闭）

试用不需要这些，按需开启：

- **命令行版**：不想用 App 时，先运行 `go build -o bin/ ./cmd/...`。`bin/steward install` 默认给 Claude Code 和 Codex 都装 hooks。只装一边时用 `bin/steward install claude` 或 `bin/steward install codex`。装好后运行 `bin/steward service install` 启动服务，再用 `bin/steward open` 打开面板。仓库要放在一个长期不动的位置，不要放在“文稿”“桌面”“下载”里。已经装过命令行版再装 App 时，App 会问你“接管”还是“共用”。
- **放映角（直播展示）**：给 OBS 用的只读小镇页面，项目用固定主题小屋代替、不显示真实项目名，只允许本机访问。见[小镇直播展示](docs/town-live.zh-CN.md)。
- **多台电脑合成一座小镇**、**在手机上只读查看**：需要 Tailscale，见[使用手册](docs/GUIDE.zh-CN.md#在其他设备上查看小镇只读)。只在你的 tailnet 内转发，**不要**用 `tailscale funnel` 或公网代理暴露面板。

## 更新与卸载

- **更新**：试用版暂不提供 App 内升级（没有发布签名的更新清单）。有新版本时到 [Releases](https://github.com/xoqiu09/session-steward/releases) 下载新的 App，退出旧的，替换“应用程序”里的旧版再打开即可。数据在 `~/.steward`，不受影响。
- **卸载**：App 菜单选“卸载 hooks…”，移除 SS 自己的配置；原配置后来有其他工具修改时会保留那些修改。再“退出并停止采集”，把 App 拖进废纸篓。命令行版用 `bin/steward service uninstall && bin/steward uninstall`。
- 数据在 `~/.steward`，确定不要了再自己删除。

## 已知限制

- App 没有 Apple 签名和公证，第一次打开要手动放行；也不能在 App 里升级。
- 只支持 macOS，界面只有中文。
- 场景选择保存在当前 App／浏览器，不跨设备同步；目前是整镇换画风，尚不支持每个房间或每只角色分别设置背景。
- Agent 要按 hooks 给的说明登记和回报，项目简报和小镇才有内容；没有 Agent 在干活时小镇会比较空。
- 合并状态只认 Git 的证据：网络不好、读不到 GitHub 时，网页上的合并要等下次核对成功才会显示出来。
- 没装 tmux 时，“在面板里直接开托管会话”不可用，其他功能照常。

## 隐私与安全

- 只在本机运行，只监听回环地址，`Host` 不是回环地址的请求会被拒绝。没有遥测。
- 两个随机 token，权限 `0600`：一个给 hooks（只能访问 `/hook/*`），一个给面板（只能访问 `/api/*`，使用 HttpOnly、SameSite=Strict 的 cookie，写操作还要检查 Origin 和 `X-Steward`）。`steward open` 打印的登录链接含面板 token，不要发给别人。
- 事件记录保存脱敏后的元数据（事件类型、工具名、指纹、截断并遮蔽密钥的预览），不保存原始载荷或完整对话。托管终端退出时会在本机保存最后一段输出，并遮盖可识别的密钥。
- Git 远端核对、`ntfy_url`、`summary_command`、`remote_hosts`、多设备的 `hub` 以及主动使用的执行工具有各自的网络边界。远程查看是只读的，使用单独的 token。本机保存资料不代表 Claude / Codex 本身离线。

发现安全问题请按 [SECURITY.md](SECURITY.md) 私下报告，不要开公开 Issue。

## 反馈

试用时请照着[试用说明](docs/TRYOUT.zh-CN.md)走一遍，把卡住的地方和看不懂的地方记下来。问题和建议欢迎发到 [Issues](https://github.com/xoqiu09/session-steward/issues)，请附上：

- 版本：App 菜单“关于 Session Steward”，以及你用的 Claude Code / Codex 和版本；
- 从源码编译或打包时，请在仓库根目录运行 `git rev-parse HEAD`，附上完整提交号并注明是否有本地改动。直接用 `go build` 编译且未注入版本时，`bin/steward version` 会显示 `dev`。本地打包的 App 默认沿用打包配置中的发布版本号。
- 发生了什么、你期望的是什么；
- 截图。截图前确认里面没有不想公开的项目名或内容，**不要贴登录链接、token、`~/.steward` 下的文件或对话全文**。

## 开发

先准备 Go 1.26.5+。Go 测试需要能在本机监听 `127.0.0.1` 的端口。在 macOS 上，`make build` 还要用 Xcode 命令行工具构建通知助手。

前端构建和测试可用 Node.js 22.12.0 或更新的 22.x，与 CI 一致。首次执行 `make test` 或单独运行前端命令前，先执行 `(cd web && npm ci)` 安装依赖。

```sh
make build     # 在 web/ 里 npm ci && npm run build，再 go build（注入版本号）
make test      # go test -race ./... 和 web 下的 npm test
sh scripts/build-app.sh   # 打包 App 到 dist-app/
```

- 改 Go：`go test ./...`，改状态机或并发相关时再跑 `go test -race ./...`。
- 改前端：在 `web/` 里 `npm test` 和 `npm run build`，并提交重新构建的 `web/dist`。
- 发布：推送 `v*` 标签后，GitHub Actions 会构建 Apple 芯片和 Intel 两种 App 和命令行包，建一个草稿 Release，检查后手动发布。
- 新版本需要让源码、README、版本说明和安装包对应同一提交；`native/app/update-version.json` 的构建序号必须递增。
- 测试和演示只用合成数据；开发约定见 [AGENTS.md](AGENTS.md)。

目录：`cmd/steward`（服务与命令行）、`cmd/steward-hook`（hook 适配器）、`internal/`（核心状态机、存储、服务端、安装、通知、后台服务）、`web/`（React + Vite，小镇在 `web/src/town/`）、`native/app`（macOS App 外壳）、`native/macos`（通知助手）。

## 许可证

源代码采用 [MIT](LICENSE)。七位居民的立绘单独采用 CC BY-NC-SA 4.0，来自 CrossPet；本机非商业使用的素材、来源和原作者说明见 [角色立绘致谢](web/public/residents/ATTRIBUTION.md) 与 [素材许可](web/public/residents/LICENSE.md)，不随代码重新授予 MIT 许可。

## English

Session Steward is a Mac app for developers who run several Claude Code or Codex sessions at once. It brings questions, permission requests and work ready for review into one queue. Only you can mark the work as accepted.

I set the requirements and acceptance criteria and directed Claude Code and Codex during development. A few friends and I use the app to manage our coding sessions.

The screenshot shows six fictional projects. The demo starts with three. It contains no real user data and makes no model calls. An automated check compares task and acceptance records before and after someone saves a project outline.

In a separate prototype test on a fictional project, Codex completed two turns in the same session. After a service restart, it resumed the task and submitted its work for review.

The app is in maintenance mode. Its interface is in Chinese.

See the [full English guide](README.en.md).
