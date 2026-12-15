# SourcePet 合并 P0：Tauri 浮窗与 s0 Electron 桌面能力对照

核对日期：2026-12-15。比较对象：SourcePet `87dafde` 的 `desktop/main/app.ts`、`desktop/main/lifecycle.ts`、`desktop/main/desktop-residency.ts`、`native/macos/desktop-window.mm`，以及 Happier `6db54ade4` 的 `apps/ui/src-tauri/src/pet_overlay*`、`window_chrome.rs`、`menu_bar.rs`、`apps/ui/sources/components/pets/**`。本文件是能力与缺口核对，不代表已完成实机验收。

## 1. 逐项能力对照

| 能力 | SourcePet (Electron) | Happier (Tauri) 当前实现 | 结论 / 需要补齐 |
| --- | --- | --- | --- |
| 透明无边框窗 | `frame:false`、`transparent:true`、`resizable:false`、`hasShadow:false`、`skipTaskbar:true`、`acceptFirstMouse:true`、`enableLargerThanScreen:true` | `build_pet_overlay_window_spec`：`transparent:true`、`visible:false`、`decorations:false`、`resizable:false`、`skip_taskbar:true`、背景 `Color(0,0,0,0)`；`ensure_pet_overlay_window` 设 `visible_on_all_workspaces(true)`、macOS `accept_first_mouse(true)` + `acceptsMouseMovedEvents`；未设 `hasShadow`/`enableLargerThanScreen` 等价项 | **部分覆盖**：补 macOS 无阴影与跨屏尺寸能力核对；验证透明窗口在 Windows/macOS 的点击与阴影行为。 |
| 单浮窗所有权 | Electron 单一 `petWindow`；设置独立窗口；右键/托盘管理 | Rust 固定 label `pet_overlay`、单 route `/desktop/pet-overlay?desktopPetOverlayWindow=1`，已存在则复用；主 webview 同步状态、overlay webview 执行拖拽；命令按 caller window label 校验 | **已有且更严格**：保持单浮窗；不得新增第二个浮窗或第二个托盘。 |
| 拖动与位置持久化 | 主进程 `pet:drag-start/move/end` 记录窗口 origin，保存 `x/y` 到配置；展开胶囊时使用折叠前 origin；允许拖出屏幕/菜单栏上方 | Rust 拖拽会话按 pointerId 校验 active pointer，支持 momentum（16ms tick、摩擦 0.88、最大 900ms、速度上限 1600 px/s），位置以锚点偏移持久化到 `window-state/pet-overlay-position.json`，包含 `monitorId`；拖拽时切到目标显示器并夹回 bounds；`reset_position` 清理偏移文件 | **已有，行为需扩展核对**：s0 允许部分拖出屏幕/跨工作区，Happier `normalize_pet_overlay_drag_offset` 把窗口夹在显示器内；需决定并测试“部分可见保持”与展开/收起时 origin 不跳动。 |
| 多屏定位 | `screen.getAllDisplays()` 工作区；启动/恢复/显示器变化时 `clampPosition`/`visiblePosition`（仅完全不可见时恢复，部分可见保留）；`conversation-position` 选最近工作区并在桌宠上下半区选择胶囊展开方向 | `resolve_pet_overlay_available_monitor_rects` 读取 `available_monitors`（回退 app），`resolve_pet_overlay_monitor_for_position` 按中心点/偏好 monitorId/最近距离选屏；placement 支持四锚点；`window_lifecycle` 优先 overlay current monitor → main current → primary；**未发现显示器增删/分辨率变化事件监听**，也未见多屏缩放独立测试覆盖完整 | **部分覆盖，需补齐**：增加显示器拓扑变化监听并重新同步/恢复位置；把 s0 的 visiblePosition 部分可见策略与上层测试移植或明确采用 Happier 策略；保留负坐标/不同 scale factor 测试。 |
| macOS 桌面驻留 | `native/macos/desktop-window.mm` 给真实 NSWindow 设置 `Stationary | CanJoinAllSpaces | FullScreenAuxiliary`，清除 Managed/Transient/MoveToActiveSpace/FullScreenPrimary/FullScreenNone；Node 侧校验窗口句柄属于本进程，测试断言 collectionBehavior 与 level | `ensure_pet_overlay_window` 调 `set_visible_on_all_workspaces(true)`（`CanJoinAllSpaces` 类能力），未设置 Stationary/FullScreenAuxiliary/清除冲突 collectionBehavior，无 `normalLevel` 检查；`policy.alwaysOnTop` 固定 true | **缺口**：在 Rust/macOS 实现等价 NSWindow collection behavior（可借用 objc2-app-kit 已在 pet_overlay 中使用），并验证 Show Desktop/全屏空间/窗口层级符合 s0 验收；Windows 无桌面驻留概念。 |
| 焦点与置顶 | 生产窗 `alwaysOnTop`（测试环境关闭）；`showInactive()`，不主动 `focus`；macOS `acceptFirstMouse`；自动化审计瞬时 show/focus/topmost | `always_on_top` 由 policy 传入（当前 policy 固定 true）；`window.show()` 显示浮窗；`desktop_pet_overlay_show_main_window` 显式 `unminimize/show/set_focus` 主窗口。没有 `focusable(false)`/`showInactive` 等价设置；现有 Rust/UI 测试未审计瞬时 focus/topmost | **需验证/补齐**：浮窗显示不得抢主窗口焦点；补隐藏启动器/瞬时 show/focus/topmost 审计；明确 `alwaysOnTop` 与桌面驻留层级语义，禁止要求权限或置顶异常。 |
| 透明区域点击穿透 | Electron 默认整窗 `setIgnoreMouseEvents(true,{forward:true})`，渲染层按交互区调用 `pet:mouse-through` 切换，透明区域穿透、宠物/胶囊接收点击 | 仅 `policy.inputLocked` → `set_ignore_cursor_events(true)`；前端当前只发送固定 `inputLocked`（`useDesktopPetOverlaySync`），未发现按元素/透明区域切换穿透；窗口缩到 mascot 或 expanded measured bounds，但扩展窗空白透明区仍会接收鼠标 | **缺口**：移植 s0 的指针穿透/命中测试（Tauri 侧可做窗口形状/动态 click-through 或在 Rust 根据元素 metrics 切换），保证透明区不挡桌面点击、面板可操作；保持单浮窗。 |
| 胶囊/会话面板展示 | Electron 单窗口内嵌 ConversationPanel：来源色 tint 透明/模糊、九项动画、胶囊背景透明度、等待黄点、完成未读绿点、堆叠先展开后打开、Esc/点击桌宠收起、按上下半区选择展开方向、紧凑滚动列表、打开失败保留并重试、加载/空/错误状态 | React `DesktopPetOverlayRoute` + `DesktopPetOverlayTray`/`PetCompanionActivityTray`：状态优先级、滚动、hover 展开快捷回复、dismiss、open、measured layout 动态扩窗/缩窗、透明背景；状态来自托管会话 `buildPetCompanionActivityModel`；已有 reduced motion、sprite 播放 | **已有基础，需扩展**：来源颜色/透明度/未读绿点/等待标识/Esc 收起/堆叠先展开后打开/打开失败不清未读待移植；与 Happier 现有 tray 合并成一套，不新增第二个组件路径。 |
| 主窗口关闭后继续 | Electron 主窗口关闭销毁 `settingsWindow` 不影响 `petWindow`，托盘/桌宠继续；show 桌宠/打开设置菜单可恢复 | `window_chrome` 主窗口 CloseRequested 被拦截并 `hide()`（`resolve_desktop_window_close_strategy(MAIN_WINDOW_LABEL) == Hide`），进程与 webview 保持；overlay 是独立 webview；menu-bar 登录启动模式无主窗口时会释放 web UI 并停止 native mouse polling | **基本覆盖**：主窗口隐藏时主 webview 存活、overlay runtime 继续同步；需补回归测试验证隐藏主窗口后浮窗显示/拖拽/点击返回；menu-bar 无主窗口模式需定义浮窗是否可用/如何由托盘恢复。 |
| 完全退出 | `before-quit` 清理 tray/lifecycle listeners/timers；`app.quit()` | `shutdown::handle_exit_requested` 统一处理退出 handoff/menu-bar；`exit` 时 Tauri 销毁所有窗口；`stop_native_mouse_polling` 在 menu-bar 释放 web UI 时停轮询；需核对退出时 overlay 鼠标轮询线程、拖拽/momentum 状态是否清理 | **基本覆盖，需回归**：验证完全退出停止浮窗、托盘、轮询与定时器，重启恢复位置；不引入第二托盘/通知。 |
| 电源/锁屏/显示器变化生命周期 | Electron `powerMonitor` suspend/resume/lock-screen/unlock-screen 与 `screen` display-* 事件；pause 停读取/隐藏胶囊，resume 重建通知基线并恢复位置；dispose 移除监听 | Tauri 侧未见 pet_overlay 对 suspend/lock/display 事件的处理；Happier 现有 UI runtime 有 `runtimeActive`/`useReducedMotionPreference`，但无 s0 的挂起暂停外部读取与恢复基线 | **缺口中项**：后续外部监控与浮窗生命周期统一接入 suspend/lock/resume/display 事件；测试通过注入事件，不弹原生对话框/通知。 |
| 隐藏自动化与测试启动器 | SOURCEPET_DATA_ROOT 隔离、hiddenAutomation 关闭 Dock/置顶/焦点/托盘通知、审计瞬时事件 | Happier 有自己的测试环境（Vitest/router/tauri mock）和 desktop e2e 机制；未发现 pet overlay 的 Tauri 隐藏启动器与瞬时 focus/topmost 审计 | **需补齐**：为浮窗与设置管理补隔离数据目录、隐藏窗口启动器与事件审计；自动化期间禁止真实托盘/Dock/原生对话框/系统通知。 |

## 2. 可复用与不可直接搬运的部分

- **可直接复用/保留**：Happier Tauri 单浮窗窗口生命周期、命令 caller 校验、拖拽 pointer/momentum 校验、measured layout 扩缩窗、React sprite/动画与 reduced motion、transparent document background、Rust placement 纯函数测试、主窗口 hide-on-close 与退出链、托盘/menu-bar 单实例机制。
- **需要移植或 Rust 补齐**：
  1. macOS `NSWindowCollectionBehavior` 桌面驻留（Stationary / CanJoinAllSpaces / FullScreenAuxiliary）与层级验证；Windows/macOS 兼容处理。
  2. 多屏显示器变化监听与位置恢复/部分可见规则对齐。
  3. 透明区域点击穿透/命中测试与焦点不抢占（`showInactive` 等价行为或平台 API）。
  4. 电源/锁屏/恢复生命周期事件进入浮窗和外部读取器。
  5. 胶囊展示规则（来源色、透明度、未读/等待点、Esc/收起、上下展开）与现有活动模型合并。
  6. 隐藏自动化启动器、隔离数据根与瞬时 show/focus/topmost 审计。
- **不迁移**：Electron 主进程整体、Electron 打包链、双托管理念、把外部 Hook 执行改成 Happier 原生执行链。

## 3. 建议的下一步验证顺序（P1a/P3）

1. 先写最小 Rust/TS 规则测试：点击穿透判定、显示器变化恢复、焦点/显示审计、collection behavior 包装、s0 部分可见/展开 origin 规则与 Happier clamped placement 的差异。
2. 在现有 Tauri 浮窗上接入透明区穿透与显示不抢焦点，跑 `cargo test`（`apps/ui/src-tauri`）与 UI `PetsSettingsScreen`/`DesktopPetOverlayRoute` Vitest 用例。
3. 扩展设置/管理入口与本地宠物/外观设置（P1a），再接外部监控（P1b），最后用隔离数据目录做隐藏启动验收。
