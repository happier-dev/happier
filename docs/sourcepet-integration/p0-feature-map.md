# SourcePet 合并 P0：功能对照表

基线：SourcePet `87dafde`（0.5.7）与 Happier fork `6db54ade4`。证据来自 `tests/core`、`tests/desktop`、`docs/source-capabilities.md`、根 `docs/design/` 与两边实现代码。状态含义：

- **上游已有**：Happier 现有实现可直接承接，只做接入或验证。
- **需扩展**：上游有同类所有者，需要增加 s0 能力或合并两套语义。
- **需移植**：Happier 没有对应本机能力，从 s0 只读迁移到 Happier 的包/模块。

## 1. 功能域对照

| 功能域 | s0 证据（测试与实现） | Happier 现状（路径） | 处置 | macOS / Windows 差异 |
| --- | --- | --- | --- | --- |
| Codex v2 宠物素材与包格式 | `packages/bridge`/`desktop/main/pet-library.ts`；`tests/core/pet-library.test.ts`；`docs/verification/pet-decode-0.4.1.md` | `packages/protocol` / `apps/cli/src/pets/validation` / `discovery`；V1 atlas 8×9、1536×1872、webp/png、size/path 校验 | **上游已有** | 文件路径与符号链接检查按平台实现；现有测试覆盖 POSIX 链接隔离。 |
| 本机宠物目录选择、刷新、预览与切换 | `desktop/renderer/PetLibrary.tsx`、`desktop/main/app.ts` (`pet:pet-directory`, preview decoder)；`tests/desktop/app.spec.ts`、`l4.spec.ts` | `PetsSettingsScreen` / `DevicePetSelector` / `apps/cli/src/pets` 仅有标准 Codex 根发现与 daemon 导入，无任意目录选择、无原图预览解码、无取消/应用预览流程 | **需扩展**：增加本机目录选择、刷新、预览（保留原文件）、应用/切换；标准 Codex 根发现继续复用 | 目录对话框 API 跨平台；预览解码放在隔离无 preload 视图/沙箱，macOS/Windows 同样约束。 |
| 移除设备列表不删除原素材 | `desktop/main/app.ts` 只清除列表/配置，不写用户目录；L4 验收记录 | `handleForgetLocalPetPackage` 移除 Happier 管理的本机副本与发现缓存；Codex 原始目录只移出列表 | **需扩展**：明确区分 detected 原目录与 managed 导入副本；移出列表不删除用户原目录/原素材 | 跨平台一致。 |
| 宠物设置入口与分区 | 旧设置窗口 `desktop/renderer/main.tsx`；右键菜单/托盘 | `apps/ui/sources/components/settings/pets/PetsSettingsScreen.tsx` 与 `/settings/pets` 路由，设置项已有 | **需扩展**：设置侧栏直达；桌宠右键管理入口唤起同一页并定位分区；隐藏/显示快捷操作保留 | Tauri 平台菜单/托盘；Windows 无 Dock 与 macOS 菜单差异。 |
| 启用、隐藏、恢复与主窗口关系 | `desktop/main/app.ts` (`pet:hide`, tray 显示桌宠)；`tests/desktop/app.spec.ts` | `PetsSettingsScreen` 的 `petsEnabled` / device override + `DesktopPetOverlaySettingsSection`（device override/visibility mode/tuck）；主窗口关闭隐藏到托盘 | **需扩展**：区分「应用内显示」与「桌面常驻」；隐藏不停止任务且主客户端可重新打开；无登录时可用 | macOS 主窗口关闭隐藏；Windows/Linux 关闭隐藏由 `window_chrome` 策略控制；不能产生双托盘/双浮窗/双通知。 |
| 尺寸与百分比换算 | `packages/core/playback.ts` `frameSize`（80–224 像素，192:208 比例）；`tests/core/playback.test.ts`；`tests/desktop/animation-settings.spec.ts` | `petCompanionSizeScale.ts` 75%–150% 步进 5%，`petCompanionDisplayMetrics.ts` 基准宽 92px（内窗口 116px）；`DesktopPetOverlayRoute` 应用尺寸 | **需扩展**：定义旧像素宽到 Happier 百分比的确定性换算并保留首启外观，避免迁移突然缩放；预览/浮窗/应用内一致 | 跨平台一致；显示器缩放在 Tauri 逻辑像素处理。 |
| 主题与胶囊透明度 | `packages/core/theme.ts`、`capsule-preferences.test.ts`、`tests/desktop/theme.spec.ts` | `resolveTheme`/主题系统已有；`DesktopPetOverlayRoute` 使用主题 token，但无胶囊背景透明度设置（`capsuleOpacity`） | **需扩展**：增加浅色/深色/跟随系统映射到 Happier 主题、胶囊背景 0–100% 透明且文字保持不透明 | 跨平台一致。 |
| 九种动画独立调速与预览 | `packages/core/animation-settings.ts`、`playback.ts`、`desktop/renderer/AnimationSettings.tsx`；`animation-controls/animation-settings/playback-speeds/playback/thinking-animation` 测试 | `PetSprite` / `resolvePetAnimationTimeline` / `petAnimationPlaybackConfig` 有基础播放、reduced motion；无九项独立速度设置与动作预览 | **需扩展**：九种 atlas 行各自 0.25–3 倍速、独立默认、业务别名映射、三轮动作回 idle、reduced motion 停帧；预览三轮停止 | 跨平台一致；无头 webview 可测。 |
| 会话状态模型、事件归并、乱序与去重 | `packages/core/index.ts`、`store.ts`、`transitions.ts`、`store-durability.test.ts`、`transitions.test.ts`、`running-conversations.test.ts` | Happier 自身 session/engine 状态；`components/pets/activity` 从托管会话派生 idle/running/waiting/failed/review 与 tray | **需扩展/复用**：托管会话以 Happier 原生事件为准；外部来源事件经统一展示层映射到同一 PetCompanionActivityModel，按机器/来源/原生会话/run 去重；禁止按标题合并 | 跨平台；来源客户端差异在适配器。 |
| 已读、未读绿点、存档过滤、手动结束跟踪 | `tests/core/conversations/transitions/notification/experience`；`docs/design/L3多会话体验.md` | Happier 有 unread/inbox/archive 语义与 session.open；宠物 tray 有 dismiss/expiry，没有 s0 的完成未读绿点、手动结束跟踪、存档过滤 | **需扩展**：完成未读保持到成功打开；打开失败不标记已读；手动结束/归档只隐藏展示不改源任务；同一 run 新终态重新未读 | 跨平台一致。 |
| 外部来源只读适配器（Codex Hooks、Claude Desktop Code/CLI、Cowork 插件、OpenCode v1/v2） | `adapters/**`、`packages/bridge/**`；`tests/core/claude-*`、`codex-archives`、`cowork-plugin`、`opencode-*`、`health.test.ts`、`hook-metadata.test.ts`、`source-classification.test.ts`、`permission-resolution.test.ts` | Happier 有各 provider 的原生执行/审批/会话，但无「外部只读监控」模块；`apps/cli/src/pets` 只处理素材 | **需移植**：在 `apps/cli/src` 独立监控模块移植只读适配器与事件归并；不改 Happier 原生执行链；保留来源发现、健康检查、别名、启动设置、手动结束 | Claude Desktop Code registry 重连仅 macOS；Windows 用 Hooks。OpenCode Desktop 只读状态服务/调试桥仅 macOS（s0 标注 `openCodeBridgeSupported=darwin`），Windows 用 v1/v2 插件。Codex/Claude 的 Windows Hook 命令用 PowerShell/cmd 安全编码与长度检查。 |
| Hook/插件导出与兼容 | `adapters/generate-hooks.py`、`cowork-plugin.ts`、`build-cowork-plugin.py`、`opencode/source-pet.mjs`；`hook-metadata.test.ts`、`cowork-plugin.test.ts` | Happier 无 s0 Hook 导出/迁移路径 | **需移植**：导出/合并已有配置，保留用户配置；旧 Hook 路径兼容或提供可回退迁移；Cowork 插件保持 exec-form、含本机路径 | macOS POSIX shell quoting；Windows `commandWindows` 编码 PowerShell，禁止 cmd 插值，Claude/Cowork exec form 保留参数。Windows 打包 Hook 有平台专用跳过测试。 |
| 外部事件 inbox、原子发布、租约与隔离 | `packages/bridge/import-inbox.ts`、`cli.ts`、`private-file.ts`；`import-inbox.test.ts`、`import-isolation.test.ts`、`import-worker-lifecycle.test.ts`、`private-file.test.ts`、`process.test.ts`、`hook-metadata.test.ts` | 无对应；Happier 有本机 daemon/RPC 体系 | **需移植**：只读外部目录、每批 256、游标恢复、坏文件/符号链接保留、发布成功再删、eventId 去重；Hook 租约串行分配；窗口隐藏，不采集正文 | 跨进程锁与私有权限避免 POSIX 专用实现；Windows 路径与文件替换需平台测试；现有私有文件测试在 Windows 跳过部分用例。 |
| 运行中元数据与 Hook 合并（Claude/Codex/OpenCode） | `claude-desktop-live.ts`、`claude-desktop-sessions.ts`、`runtime-session-views.ts`、`opencode-live.ts`、`opencode-debug.ts`、`codex-archives.ts`；对应核心/桌面测试 | Happier 托管会话状态独立；无外部只读元数据合并 | **需移植**：只读元数据 API（PID/status/title/archived/read receipt 等白名单），不读正文/凭据/peer key；Hook 事实权威、元数据只作展示投影；缺失终态标待确认不伪造成功/取消 | Claude registry/POSIX PID 检查仅 macOS；Codex SQLite schema 版本兼容读取、只读快照；OpenCode debug port 文件 macOS；Windows 元数据 transport 只传布尔 interrupt 标志。 |
| 状态呈现与待确认/健康 | `monitoring.ts` `presentation()`、`health.ts`、`source-viewed.ts`；`monitoring/health/source-viewed/status-confidence` 测试 | Happier 有 provider 运行时状态；无外部来源 `unconfirmed`/手动结束/目录错误语义 | **需移植/扩展**：`staleAfterSeconds` 30–86400、未来时钟 >60s、目录失败立即待确认、恢复靠新鲜事件、认证状态不冒充活动；终态保留真实结果 | 跨平台一致。 |
| 提醒偏好、去重账本与系统通知 | `notification-preferences.ts`、`notifications.ts`、`desktop/main/notification-delivery.ts`；`notifications.test.ts`、`notification-delivery.test.ts`、`desktop l3/app` 测试 | Happier 有账户/设备通知、push、桌面通知与权限检查；默认行为不一定与 s0 相同 | **需扩展**：保留外部提醒偏好（默认关闭系统通知；分别控制需操作/终态；标题隐私开关）；终态键 `source+session+run+kind`、等待绑定 sequence；先持久保留再发送；基线不补历史；失败不重试；不把投递失败变任务失败 | macOS/Windows 原生通知能力不同；自动化测试使用注入/替身，不弹真实通知。 |
| 跳转能力验证与降级 | `packages/core/launch-types.ts`、`desktop/main/app.ts`；`launch.test.ts`、`desktop l3/l4` 测试、`docs/contracts` | Happier `session.open`/`useNavigateToSession` 打开托管会话；无外部应用路径指纹/逐会话确认/仅应用降级 | **需要移植/扩展**：只接受选定绝对应用路径；应用指纹+适配器绑定；Codex 仅 `codex://threads/<UUID>` 且逐会话核对；其它来源降级打开应用并标明；更新/切换配置撤销证明；打开失败不清未读；停止跟踪不取消任务 | macOS `.app` Info.plist/bundle 身份校验；Windows `.exe` 类型与指纹；CLI 路径不得冒充 Desktop 应用。 |
| 配置校验、版本迁移、备份与恢复 | `packages/core/configuration.ts`、`desktop-preferences.json`/`sources.json` v1；`configuration-store.test.ts`、`configuration.test.ts` | Happier settings 持久化/账户同步，无 s0 文件级配置迁移、备份、隔离损坏原件 | **需移植**：只读导入旧配置/偏好/已读；按版本记录迁移进度、幂等；无效/未来版本保留原文件只读；本机有限备份与显式恢复；不触碰 sessions/通知账本 | 私有文件权限/符号链接按平台；Windows 无 POSIX mode/uid；测试有平台跳过项。 |
| 诊断脱敏 | `packages/core/diagnostics.ts`、`desktop/renderer/MaintenanceSettings.tsx`；`diagnostics.test.ts`、`desktop l3/l4` | Happier 有诊断/日志设施，无 s0 白名单 JSON 与随机盐匿名导出 | **需移植**：应用/平台版本、适配器与能力、固定错误码、匿名化 ID、状态计数；每次随机盐；预览/导出同一内容；不含标题/别名/路径/正文/凭据/原始异常；不进入账户同步或发布产物 | macOS/Windows 平台字段；文件保存对话框可取消。 |
| 多屏与窗口位置 | `desktop/main/lifecycle.ts` (`clampPosition`, `visiblePosition`)、`conversation-position.ts`；`lifecycle.test.ts`、`conversation-position.test.ts` | `pet_overlay/placement.rs`、`window_lifecycle.rs` 支持全部/可用显示器、缩放、锚点、拖拽偏移持久化、park offscreen、measured layout；`desktopPetOverlayGeometry.ts` | **上游已有，需核对扩展**：与 s0 规则对比（s0 允许拖出屏幕部分可见；Happier 夹回显示器边界；s0 胶囊靠近半区向外展开，Happier 自适应 measured placement）；保留主窗口关闭后浮窗继续、重启位置恢复 | Tauri 跨平台 monitor API；GPU 缩放因子；s0 多屏逻辑有测试，物理多屏插拔待验收。 |
| 透明、拖动、鼠标穿透与焦点 | `desktop/main/app.ts`（`setIgnoreMouseEvents`, drag-start/move/end, `showInactive`）；`tests/desktop/drag-regressions.spec.ts`、`hidden-windows.spec.ts` | Tauri 窗口全透明、无装饰、skipTaskbar、alwaysOnTop、visible_on_all_workspaces；拖拽与惯性（`pet_overlay.rs`）；`inputLocked` 切换忽略鼠标；macOS `accept_first_mouse` + native mouse polling；main window hide on close | **需扩展**：透明区域点击穿透（Happier 目前仅整窗锁定，需对照 s0 逐区域点击穿透/转发）、无焦点抢占、隐藏测试审计、主窗口隐藏后浮窗继续 | macOS 桌面驻留用原生 `NSWindowCollectionBehavior`（stationary/allSpaces/fullScreenAuxiliary/normalLevel）无对应 Rust 实现；Tauri `always_on_top=true` 与 s0 桌面驻留「非置顶」语义不同，需移植/适配 Rust。Windows 无双托盘/双通知。 |
| 显示/电源生命周期 | `desktop/main/lifecycle.ts`、`focus-watch.ts`；`lifecycle.test.ts`、`focus-watch.test.ts` | Happier 有 `shutdown`/`menu_bar`/`single_instance`/`autostart`，但 pet_overlay 无 suspend/lock 暂停与 resume 重读/恢复基线 | **需移植/扩展**：挂起/锁屏暂停轮询与外部读取，恢复建立基线不补弹；显示器变化重新校正位置；退出清理监听器/定时器；前端运行不可见时停止动画 | macOS/Windows 事件来源由 Rust/系统 API 获取；测试注入生命周期事件，不等于硬件锁屏实测。 |
| 托盘/单实例/退出与后台 | `desktop/main/app.ts` tray、`app.on('second-instance')`、exit 清理 | Happier 有原生 tray、menu bar 模式、正在使用的 `tray.rs`/`menu_bar.rs`/`shutdown.rs`；`pet_overlay` 在 menu-bar mode 释放 webview 时停止鼠标轮询 | **上游已有并扩展**：不能新增第二个托盘；桌宠隐藏/显示并入现有 tray 菜单；主窗口关闭不退出、完全退出停止浮窗与监控 | macOS menu bar/Dock 与应用菜单；Windows tray/无 Dock；Linux 原生 tray。 |
| 桌宠应用内/桌面浮窗展示合成 | `desktop/renderer/ConversationPanel.tsx`、`Sprite.tsx`、`style.css`；`conversation-panel.spec.ts`、`conversation-flow.spec.ts`、`theme.spec.ts` | `DesktopPetOverlayRoute`/`DesktopPetOverlayTray`/`PetCompanionActivityTray` 有会话气泡、状态优先级、滚动、快捷回复、收起；无来源颜色（s0 来源色）、完成未读绿点、等待黄点标记、Esc 收起、按半区展开、source tint 透明叠层 | **需扩展**：将现有会话气泡与 s0 胶囊合为一套；保留来源颜色、堆叠先展开后打开、Esc/点击桌宠收起、等待标识、完成未读绿点；单浮窗 | 跨平台一致；透明/模糊渲染遵循 Happier token。 |
| 应用内宠物（web/mobile shell） | 无（s0 仅桌面） | `PetAppShellCompanionMount` 已有 web/native app-shell 宠物、拖拽、位置、reduced motion | **上游已有**：可选功能，桌宠隐藏时不停止任务；与桌面浮窗避免同时重复渲染由 Happier 现有规则承接 | 移动端手势/安全区为 Happier 自有。 |
| 外部监控与托管会话统一展示层 | s0 仅外部；Happier 仅托管 | `components/pets/activity` 当前读 Happier Session；需统一模型含外部只读会话 | **需扩展**：机器、来源、原生会话、运行标识去重；托管用原生事件；切换 Agent 保留同一逻辑会话；外部只读不接入共享时间线正文 | 机器/daemon 连接跨平台；来源适配器按平台能力。 |
| 旧数据只读导入与迁移进度 | s0 持久化 `desktop-preferences.json`、`sources.json`、`sessions.json`（状态）、`notifications.json`、`config-backups` | Happier 无旧 s0 数据导入 | **需移植/新增**：只读导入旧偏好/来源/已读；按版本记录进度；保留原文件/素材；重复导入幂等不重复建项；旧 Hook 路径兼容/回退 | macOS `~/Library/Application Support/SourcePet Desktop`；Windows `%APPDATA%/SourcePet Desktop`；路径差异需隔离测试。 |
| 性能与分发 | `scripts/measure-desktop.mjs`、L4 基线；打包脚本 | Happier 自有构建、更新、打包体系 | **上游已有**：不复制 s0 打包链；沿用 Happier 打包/签名/更新约束；仅必要时做性能回归 | macOS ZIP/DMG、Windows 安装 EXE；签名/公证/Release 不在本轮范围。 |
| 任务交接（P2） | 无（s0 仅任务展示） | `apps/cli/src/session/agentTransition`、`session/replay`、`AgentTransitionHandedOverContextModal` | **需扩展**：验证 Claude→Codex→OpenCode→Claude 现有行为；补 Konvoy 目标/约束/下一步/决策/未决问题与工作区事实，沿用原生恢复/预算机制 | 后述在 P2 落实。 |

## 2. 测试文件覆盖索引

### `tests/core`（按域归并，确保每项有去向）

| 域 | 源测试文件 | 对应方向 |
| --- | --- | --- |
| 动画与胶囊偏好 | `animation-controls`, `animation-settings`, `capsule-preferences`, `playback`, `playback-speeds`, `thinking-animation`（desktop） | 扩展 Happier 设置/播放/预览 |
| 主题 | `theme` | 映射 Happier 主题系统 |
| 事件/状态/存储 | `store`, `store-durability`, `transitions`, `running-conversations`, `health`, `permission-resolution`, `monitoring`, `runtime-session-views`, `source-viewed` | 移植/映射统一展示层 |
| 会话体验与已读 | `conversation-experience`, `experience`, `title`, `source-classification`, `claude-cowork-sessions`, `codex-archives` | 移植 s0 规则；托管沿用 Happier |
| 通知 | `notifications`, `notification-delivery` | 扩展外部提醒账本与隐私默认值 |
| 跳转与启动 | `launch`, `focus-watch`, `process` | 移植能力验证与焦点观察 |
| 配置/诊断/私有文件 | `config`, `configuration-store`, `configuration`, `diagnostics`, `private-file` | 移植配置仓库、脱敏诊断 |
| 外部来源桥接 | `claude-desktop-live`, `claude-desktop-sessions`, `cowork-plugin`, `opencode-debug`, `opencode-live`, `hook-metadata`, `import-inbox`, `import-isolation`, `import-worker-lifecycle` | 移植只读适配器与 inbox |
| 本机宠物与桌面生命周期 | `pet-library`, `desktop-residency`, `mac-agent-package`, `conversation-position`, `lifecycle` | 扩展宠物库与 Tauri/Rust 生命周期 |

### `tests/desktop`

| 源测试 | 覆盖能力 | 对应方向 |
| --- | --- | --- |
| `app.spec.ts` | 隔离启动、bridge 事件、来源持久化、隐藏窗口审计 | 作为 s0 回归基线；Happier 需新隔离启动/隐藏测试 |
| `animation-settings.spec.ts` | 九项独立调速、重启保留 | 设置/播放扩展 |
| `conversation-panel.spec.ts` / `conversation-flow.spec.ts` | 胶囊展开/打开/失败保留/Esc/键盘/滚动/透明度/来源颜色/未读绿点/等待黄点/上下展开/拖动穿透 | 浮窗与 tray 扩展 |
| `drag-regressions.spec.ts` / `renderer-races.spec.ts` | 拖拽失败恢复、坐标去重、竞态 | Tauri 拖拽/窗口状态与持久化核对 |
| `theme.spec.ts` | 深浅色/跟随系统、透明度与重启 | 主题与透明度扩展 |
| `desktop-residency.spec.ts` | macOS 桌面驻留非置顶、多屏保持展开 | Rust 原生行为移植/验证 |
| `hidden-windows.spec.ts` | 自动化窗口隐藏、瞬时 show/focus/topmost 审计 | 统一隐藏测试启动器 |
| `l3.spec.ts` | 四来源隔离、提醒拒绝、跳转、诊断、配置恢复、素材预览、挂起恢复 | 分模块移植与验收 |
| `l4.spec.ts` | 配置损坏保留/恢复、预览取消/应用、显示器/锁定/休眠 | 配置迁移、生命周期扩展 |
| `monitoring.spec.ts` / `claude-desktop-live.spec.ts` / `real-source.spec.ts` | 状态待确认、手动结束、真实来源目录回归、Claude 运行中投影 | 外部监控移植与真实证据回放 |

## 3. 关键复用边界

1. **不搬运 s0 的 Electron 主进程整体**：Happier 由 Tauri + CLI daemon 承担；仅移植纯 TypeScript 规则/Rust 所需窗口能力，避免双托盘、双浮窗、双通知。
2. **宠物素材与包校验优先复用 Happier**：Happier 的 `validatePetPackage`/discovery/protocol 已是更严格所有者；只补本机任意目录读取、预览与 s0 配置。
3. **外部来源监控是独立只读模块**：不把 s0 Hook 变成 Happier 原生执行路径；托管任务状态永远由 Happier 原生执行事件决定。
4. **设置存储保持两边语义**：Happier 账户同步字段与设备本地字段分开；s0 本地配置通过显式导入进入，不隐式上传账户。
5. **平台差异按能力探测**：Claude Desktop 运行中重连、OpenCode Desktop 调试桥等 macOS 专属能力，Windows 保留 Hooks/插件路径并如实标注降级。
