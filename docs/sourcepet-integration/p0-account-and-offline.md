# SourcePet 合并 P0：账户、功能开关、设备覆盖与离线/登出边界

核对日期：2026-12-15。基于 Happier fork `6db54ade4` 与 SourcePet `87dafde` 的实现与测试阅读，未修改登录凭据或读取真实账户数据。

## 1. Happier 当前机制（证据）

### 功能开关

- `packages/protocol/src/features/catalog.ts`：`pets.companion`（宠物展示与本地包选择）和 `pets.sync`（账户宠物库同步）都是 `representation: 'server'`、`defaultFailMode: 'fail_closed'`、无依赖。
- 服务端 `apps/server/sources/app/features/petsFeature...` 默认启用 `pets.companion`，可被环境变量/构建策略关闭；`pets.sync` 默认关闭，需服务端启用。账户宠物路由同时受 `pets.companion` 限制（`accountPetLibraryRoutes.ts`）。
- UI `useFeatureDecision` / `useFeatureEnabled` 通过 `useServerFeaturesRuntimeSnapshot` 取服务端 features：
  - `loading` 时决策为 `null`（UI 视作未启用）；
  - 请求失败 `error` → `unknown`（视作未启用）；
  - 端点缺失/非法 → `unsupported`（视作未启用）；
  - 只有服务端明确返回 enabled 且本地开关/build policy 允许才是 `enabled`。
- 本地功能开关 registry：`pets.companion` 默认开启，可在设备设置关闭；`pets.sync` 不作为本地设置 toggle。
- UI 默认账户设置 `petsEnabled: false`；`petsDesktopOverlayDefaultEnabled: true`（但受 `pets.companion` 与 `petsEnabled` 门控）；账户库导入/选择需 `pets.sync`（`PetsSettingsScreen` 的 `syncEnabled` 判断）。

结论：**当前 Happier 宠物能力依赖登录后的服务端 features 成功返回**。无服务端、登录前、服务端 features 加载中或请求失败时，宠物设置页显示「禁用」，overlay runtime 与 app-shell companion 都不会展示。

### 设备覆盖

- 账户同步设置（`accountPetSettingDefinitions.ts`）：`petsEnabled`、`petsSelectedPetRef`、`petsDesktopOverlayDefaultEnabled`、`petsDesktopOverlayDefaultVisibilityMode`。
- 本机设置（`localSettingDefinitions.ts`）：
  - `petsEnabledOverride`: `inherit | enabled | disabled`（`resolveSelectedPetPackage`：本地覆盖优先于账户值）。
  - `petsSelectedPetOverride`: `inherit | detectedCodexHome | happierManagedLocal`（本地仅支持内置兜底或 `happierManagedLocal`；`detectedCodexHome` 当前直接落到 `unknown_pet_source` → 内置兜底，不直接选原目录）。
  - `petsCompanionSizeScale`: 75%–150%，步进 5%，设备级。
  - `desktopPetOverlayEnabledOverride`、`desktopPetOverlayVisibilityModeOverride`、`desktopPetOverlayAnchor`、`desktopPetOverlayOffset`、`desktopPetOverlayLocked`。
- `resolveDesktopPetOverlayPolicy` 必须同时满足 `pets.companion` enabled、`petsEnabled`（含 override）和 overlay enabled；当前固定 `alwaysOnTop: true`，`inputLocked` 取本地锁设置。
- `localPetSourcesBySourceKey` 以 `sourceKey` 保存本机管理的宠物元数据（含 `daemonTarget: { machineId, serverId }`，不存路径/字节），账户宠物投影经 `petsScope` 按 server/account scope 隔离；测试覆盖跨 scope 不串数据。

### 登出与账户切换

- `AuthContext.logout()`：
  1. `clearPersistence()` 清除持久化 MMKV 内容（保留 `brandHeroSeenAt`、`hasCompletedAuthOnce`、`primaryModifierConfirmationBypassAcknowledged` 三个设备引导标记后重写本地设置默认值）；
  2. `TokenStorage.removeCredentials()`；
  3. `stopConcurrentSessionCacheSync()`；
  4. `syncLogout()` → `syncSwitchServer(null)` + `retireAccountDataForEveryHome()`；
  5. 清空内存 credentials/authenticated 状态。
- `sync` 在清空账户 scope 时调用 `clearPetsScope()`，将 `petsScope` 与 `accountPetsById` 置空（`sync.ts:1898`），因此**当前活跃账户宠物投影在登出/切换后不展示**。
- 账户设置/会话缓存按 scope 隔离，`retireAccountDataForEveryHome` 清空保持的 account id、会话组织与会话/机器缓存列表。
- 仍然存在的边界：
  - `clearPetsScope` 不清 `_accountPetsByScopeKey`（按 scope 的内存缓存）和 `localPetSourcesBySourceKey`（设备本地宠物来源）；
  - `AuthContext` 注释明确指出 `localSettings` Zustand 内存切片在登出后仍保留（虽然磁盘被重置为默认值），所以 `petsEnabledOverride` / `petsSelectedPetOverride` / overlay override 等本机设置同进程登出后仍在内存；
  - `localPetSourcesBySourceKey` 的 `daemonTarget` 含 `machineId/serverId`，登出后内存来源仍在，需要在新本地桌宠/外部监控实现中明确作用域与清理策略，避免跨账户展示；
  - `AuthContext.accountChange.test.tsx` 等已有账户切换测试覆盖会话/组织缓存，但宠物本地覆盖与外部监控数据尚无专门登出回归。

## 2. SourcePet 当前机制（基线）

- 无账户/登录/服务端概念；桌宠、来源、外部事件、通知和本机配置完全本地。
- 数据目录：macOS `~/Library/Application Support/SourcePet Desktop`，Windows `%APPDATA%/SourcePet Desktop`。
- 配置：`desktop-preferences.json`（主题、尺寸/位置、胶囊透明度、动画倍速、monitor/launch 等）、`sources.json`（来源与配置，版本 1）；会话与通知账本独立，不由配置迁移重置。
- 外部来源只读监控、Hook/插件、本机宠物目录与预览都不依赖网络登录。

## 3. 合并目标与落地方案（P1 实现时必须保持）

| 状态 | 目标行为 | Happier 需要补齐/修改的落点 |
| --- | --- | --- |
| 无登录 | 可在客户端内管理/启用本机桌宠；运行本机外部来源监控；查看本地会话胶囊；不要求云端账户或服务端 features。 | `/settings/pets` 或本地设置入口在未认证应用壳可进入；拆分「本地桌宠/外部监控」的启用决策与账户 `pets.companion` 决策；overlay runtime / app-shell companion 的挂载不能只依赖 `AuthenticatedAppShellRuntimes`；本地配置存储不依赖账户 scope。 |
| 断网（已登录但 features 不可达） | 仅使用本地来源（本机宠物素材、本机外部监控/配置）；账户宠物库/同步不可用时安全降级，不显示远端账户残留；不把网络失败当作禁用本地功能或任务成功。 | `useFeatureDecision` 的 loading/error 不再阻断本地桌宠；`useSelectedPetPackage` / `resolveDesktopPetOverlayPolicy` 对本地来源提供独立路径；账户同步字段继续 fail-closed 但不影响本地使用；离线状态显式展示。 |
| 主窗口关闭 | 主客户端隐藏到托盘/后台运行；桌面浮窗继续显示并响应任务/点击返回；托盘/菜单可重新打开主窗口和桌宠管理。 | 复用 Happier `window_chrome` 主窗口隐藏策略与 `tray.rs`/`menu_bar.rs`；`DesktopPetOverlayRuntimeMount` 不能随主窗口隐藏而停止（WebView 保持存活）；点击浮窗 `show_main_window` 唤起并定位会话；确保不新增第二托盘/浮窗。 |
| 完全退出 | 停止托盘、浮窗、外部监控轮询/定时器/Hook 桥接（外部 Hook 进程独立）；重启恢复设备偏好、宠物选择、位置和已读/跟踪状态（按本地存储）。 | 复用 Happier shutdown/menu-bar 退出链；Rust 侧释放/隐藏 overlay 并停止 native mouse polling（已有 `stop_native_mouse_polling`）；本地监控停止并清理监听器；配置/进度落本地。 |

### 账户 vs 本机边界

- **本机数据（不上传）**：宠物素材/目录路径、外部来源配置、Hook 元数据/会话事件、已读/手动结束状态、通知账本、诊断设置、迁移进度、旧 s0 数据导入副本（只读源文件保留）。
- **账户数据（仅在显式选择同步时上传）**：Happier 现有账户宠物库引用/元数据（`pets.sync` 显式启用且用户点击导入账户时）；账户偏好。本地宠物默认仅本机，除非用户主动「导入到账户」。
- **登出/切换账户**：
  - 清空活跃账户宠物库投影、账户会话/机器展示（沿用现有 `clearPetsScope` / `retireAccountDataForEveryHome` / 会话缓存清理）；
  - 停止订阅/同步账户宠物与会话；
  - 本地桌宠可用，但外部来源会话展示需与来源数据隔离：外部事件/会话属于本机来源，不随账户切换变化；不得把上一账户的托管会话 ID/标题/未读状态带入新账户；
  - 本机宠物来源列表、设备 override 是否跨登出保留需明确区分「设备偏好」与「账户偏好」：设备偏好可保留（符合 s0 重启保留），但账户选择/同步引用不得残留显示；若实现中无法在不泄漏的前提下保留，则以清空并测试为准。
- **服务端关闭 `pets.companion`**：保留 Happier 对「账户宠物/同步」的限制；本机 s0 风格的桌宠与外部监控作为独立本地功能仍可用（符合本计划“保留 s0 无需云端登录即可使用的本地桌宠和外部监控”）。若后续需要管理员统一禁用本机桌宠，需新增明确设备策略，不能默默把本地功能绑到服务器开关。
- **`pets.sync` 关闭**：继续隐藏/禁用账户库导入与选择；本机宠物（内置/目录/管理副本）可用且不自动上传。

## 4. 验收检查点（后续实现与 P3 回归）

1. 无登录启动：设置 → 桌宠可启用/选宠/调速/隐藏/恢复；重启保留；桌面浮窗按本地策略显示。
2. 已登录但断网/服务端 features 超时：本机宠物和外部监控继续工作；不显示空活跃账户库崩溃/不进入无限 loading；不伪造终态。
3. 账户 A 登出 → 账户 B 登录：不显示 A 的账户宠物库、会话/机器缓存与通知状态；本机外部来源仍只归属本机。
4. 主窗口关闭后浮窗仍响应并点击回到主窗口；完全退出后浮窗/托盘/监控轮询停止。
5. 本机素材、来源配置和外部会话信息不出现在账户同步载荷、诊断导出和发布产物。
