# DBW-CUT72-NATIVE-2

**PARTIAL.** Exact Cut 72b `3538d50c0eb` embedded clients (iOS simulator Release, Android release APK) reached Workbench on a fresh E2EE Home and read PostgreSQL tables, Data and Android Structure. Native Console Run, Explain and Data Refresh do nothing on both platforms: no result, no typed error, no daemon dispatch. The same web Run succeeds. So checks 1–3 fail on native, the cause is not yet attributed to an owner, and no source fix was made.

| Check | Verdict | Evidence |
|---|---|---|
| Build | DONE | The mac-host detached worktree at `3538d50c0eb` was fetched from `origin` with a frozen install and no Metro. iOS `main.jsbundle` SHA-256 `dd0fb8d2…3f69`; APK SHA-256 `7fd60cd1…49f1` (bundle 114,741,532 B). [prepare](../../../tmp/DBW-CUT72-NATIVE-2/mac-prepare.log) · [iOS](../../../tmp/DBW-CUT72-NATIVE-2/mac-build-ios-signed.log) · [Android](../../../tmp/DBW-CUT72-NATIVE-2/mac-build-android.log) |
| Home + fixture (web) | DONE | nl1 Home `agent-qa-dbw-cut72-native-2` on the 72b PREPARED identities, served over private HTTPS `:45935` with export `index-a486c3d0…`. The E2EE Account was paired to the nl1 daemon through the mounted Accept. Through the mounted web: Project mounted, Saved Secret `native-cut72b-pg` entered via CDP without being printed, PostgreSQL connected, SQLite `native.sqlite` opened, `slow_probe` holds 200k rows. Web Structure and web Console SELECT passed. [home](../../../tmp/DBW-CUT72-NATIVE-2/home-start2.log) · [fixture](../../../tmp/DBW-CUT72-NATIVE-2/fixture.log) · [web PG Structure](../../../tmp/DBW-CUT72-NATIVE-2/web-pg-structure.png) · [web Console](../../../tmp/DBW-CUT72-NATIVE-2/web-console-select.png) |
| 1 Console SELECT native readback | FAIL (iOS + Android) | Both editors accepted `select id, marker from native_probe where id = 72;`. Run left the pane unchanged, and the daemon log shows no dispatch. Web Run produced `daemon.actions.external.dispatch` and the row. [iOS](../../../tmp/DBW-CUT72-NATIVE-2/frames/ios-console-select.png) · [Android](../../../tmp/DBW-CUT72-NATIVE-2/frames/android-console-select.png) · [Android Explain](../../../tmp/DBW-CUT72-NATIVE-2/frames/android-console-explain.png) |
| 2 typed Cancel of `pg_sleep` | NOT REACHED | Blocked by check 1: Run never enters running, so Stop never appears. |
| 3 DB stop → typed unavailable → Try again | FAIL / NOT REACHED | The container was confirmed `Exited`. Android Data Refresh kept the stale row `72 · native-cut72b-pg` with no unavailable state and no daemon read. The database was restarted afterwards. [stopped](../../../tmp/DBW-CUT72-NATIVE-2/frames/android-db-stopped-refresh.png) · [daemon RPCs](../../../tmp/DBW-CUT72-NATIVE-2/daemon-rpcs-db-stop.log) |
| 4 hardware Tab / arrows | PARTIAL | Android hardware Tab moved a visible focus ring through the session-list chrome. Six Tabs did not reach the Workbench pane. DPAD/Enter activated chrome (it opened the composer). The iOS HID uses the host's FR layout, so typing needed the pasteboard; iOS Tab traversal was not run. [Tab](../../../tmp/DBW-CUT72-NATIVE-2/frames/android-key-tab6.png) |
| 5 Android PG Structure | PARTIAL, no typed error | "Structure could not be read" did not recur. Structure renders Indexes (`native_probe_pkey`), but the Columns section that web shows (`id integer · Primary key`, `marker text`) is absent. [Android](../../../tmp/DBW-CUT72-NATIVE-2/frames/android-pg-structure.png) · [web](../../../tmp/DBW-CUT72-NATIVE-2/web-pg-structure.png) |

## Findings (unattributed, no source change)

- **F1: native plugin-surface presses are inert.** Run, Explain (Action.Control) and Data Refresh produce no daemon RPC on either platform. The silent-return candidates are `MountedPluginActionControls` → `pluginSurfaceActionControls.press` (several early returns) and the plugin `console.ts` `prepare` returning `null` (empty statements, `running`, `closed`). Either needs JS-level observation before anyone changes a reader: a Metro-attached debug build plus `argent debugger-*`, or a host diagnostic. The cut-71 Android lane saw Run go busy, so this may be a 71→72b regression.
- **F2: first open after pairing or boot sticks on "Loading plugin content".** This happened 3 times across both platforms (Android panel, iOS Workbench page twice). No artifact download reached the daemon. A cold app relaunch cleared it each time. Suspect `944fb38c1f7` (presented-only Account declaration acquisition, `layoutPresented` gate), which is unverified.
- **F3: Android Structure omits Columns** (see check 5).
- QA build notes, not product bugs: the embedded iOS app needs `CODE_SIGN_IDENTITY=-` with simulator entitlements (otherwise keychain `-34018`) and `ENTRY_FILE` set to the `/private/tmp` path. On Android, Gradle needs `-Xmx8g` and the `libworklets.so` staging path. The web "Add your phone" link uses the `happier-internaldev:` scheme, which the internalpreview app does not register. The lane rewrote the scheme to deep-link.

## Retirement

See the board ASK; the cleanup log is [cleanup](../../../tmp/DBW-CUT72-NATIVE-2/cleanup.log).

## Residual risk

The owner of F1 is unknown and the next lane must start diagnose-first. F2 is intermittent and has no cause. Desktop, physical phones and shipped drivers remain release checks.
