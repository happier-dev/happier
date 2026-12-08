# DBW-75-NATIVE-IOS

**PARTIAL.** The iOS "Couldn't finish" pairing is explained and cleared: it was the simulator rig, not the product. On cut 75 `cf5603ecf20` (plus the lane's commits as an overlay) Columns, Unicode and large text were read on iOS and Android, and one real DBW defect was found and fixed (Console run bar at large text). Native Ctrl/Cmd+Enter and Android Escape-leaves-the-editor are **not** proven on a device.

Clients: embedded release builds from a mac-host worktree, `APP_ENV=development`, against a fresh E2EE Home `agent-qa-dbw-75-ios` on nl1 at cut 75 (Design security cleared 13:20Z). Fixtures: PostgreSQL `native-75-pg` (Saved Secret, web-connected), SQLite `native.sqlite`, tables `native_probe`, `slow_probe`, `unicode_probe`.

| Row | Verdict | Evidence |
|---|---|---|
| iOS pairing "Couldn't finish" | **EXPLAINED: rig signing, no product change** | The plain ad-hoc client has no `application-identifier`, so every keychain call fails with `-34018 Client has neither application-identifier nor keychain-access-groups entitlement`; the phone cannot store the credential and the scanner shows its generic retry card (`connect.pairingUnfinishedTitle`). DBW-FINAL-NATIVE's note that "the keychain works without it" is refuted. With the entitlements embedded in the Mach-O (`-sectcreate __TEXT __entitlements`, ad-hoc signature that carries none) the errors disappear, SpringBoard launches it, and pairing completes: welcome → "Home, Connected". [recipe](../../../tmp/DBW-75-NATIVE-IOS/mac-build-ios-ent.sh) · [paired](../../../tmp/DBW-75-NATIVE-IOS/frames/i-w4.png) |
| Columns after `a34d97191fc` | **PASS iOS and Android** | iOS PostgreSQL `native_probe` Structure: "Columns 2", `id` integer · Primary key, `marker` text, above Indexes. Android: the same Columns section. [iOS](../../../tmp/DBW-75-NATIVE-IOS/frames/i-cols2.png) |
| Large text | **PARTIAL: one DBW defect fixed `5d22bb9c352`; one core defect routed** | iOS `accessibility-extra-extra-extra-large`: the rail and rows scale (table names truncate with an ellipsis). The Console bar put Read/Write and Run on one row: Run was clipped at the edge and Explain was off screen ([frame](../../../tmp/DBW-75-NATIVE-IOS/frames/i-large4.png)). Fix: the bar wraps (`Row wrap`). RED → GREEN: `workbenchSurfaces.test.tsx` "lets the Console run bar wrap…", full file 112/112. Not re-run on a device after the fix. Core, not DBW: on the project page at that size the sticky checkout chip overlaps the Databases header and Connect row ([frame](../../../tmp/DBW-75-NATIVE-IOS/frames/i-large1.png)). |
| Unicode fidelity | **PASS (sampled)** | iOS Data grid and row details, Android Data grid: CJK, Korean, Hebrew, Arabic, Devanagari, ZWJ family emoji, rainbow flag, combining accent display intact. The row-details field is a single line (40 repeats are cut at the edge, not wrapped). [iOS details](../../../tmp/DBW-75-NATIVE-IOS/frames/i-uni2.png) · [Android grid](../../../tmp/DBW-75-NATIVE-IOS/frames/a-uni3.png) |
| First-open reconnect (P03-BIG-FLEET) | **NOT DECIDED** | The first-open polls read the accessibility tree, which omits off-screen rows, so they could not see the Databases list below the fold (the list was present once scrolled). Cold relaunch of the iOS app to the database row, scrolling each poll: **11 s**. The first open immediately after pairing was not measured with scrolling. Both platforms showed "Connecting to this machine" on that first open. |
| Ctrl/Cmd+Enter runs the statement (P03 interim default, DBW-registered) | **web PASS; native NOT proven** | Committed `f104fc91fdb`: command `database.console.run`, curated default `Mod+Enter`, registered by the mounted Run control (it presses the same host button), forwarded by the editor channel, reusing the Run Action. RED → GREEN: `commands.databaseConsole.test.ts`, `MountedPluginActionControls.shortcut.test.tsx` (web) plus a native-platform probe that the embedded editor is offered `Enter\|meta=true` (passed; not kept). Live web: Ctrl+Enter returned `72 · web_ctrlenter`, "1 row". Native device: Argent's `keyboard` tool has no modifier parameter, so iOS only received plain Enter (a newline); the Android key injections (`keycombination`, emulator `event send`) were inconclusive. |
| Native editor: Tab indents, Escape leaves (P03 ruling) | **Tab PASS on Android; Escape NOT achieved** | Committed `7ccb59a8afc` (CodeMirror keymap: Tab/Shift+Tab indent unless read only, Escape blurs). RED → GREEN in the real bridge (`CodeMirrorWebViewSurface.keyboard.integration.test.tsx`, jsdom). Android device: Tab indents the line. Escape followed by four more Tabs kept indenting, so the editor still owns the keys: blurring the DOM does not move the Android native focus. Leaving needs a native focus handoff at the WebView host (not found without a second traversal path). |
| Hardware keyboard navigation (iOS) | **NOT RUN** | Full Keyboard Access could not be enabled from the CLI (`defaults write` had no visible effect: three Tabs moved no focus). |
| Android rows still open on a carrying build | **Columns, Unicode, Tab PASS; Ctrl+Enter and Escape above; large text not re-run** | |

## Routed

- P03-BIG-FLEET: re-measure first open right after pairing, scrolling each poll (instructions above).
- UI SYSTEM / native focus: the Android Escape handoff and the checkout-chip overlap at the largest text size.
- Not DBW: Argent has no modifier keys, so Cmd+Enter on iOS needs another injector.

## Validation

- `apps/ui`: `commands.databaseConsole.test.ts` and `MountedPluginActionControls.shortcut.test.tsx` pass. A wide run over `sources/keyboard`, plugin surfaces, code editor and text showed failures in files this lane did not touch (`PluginSurfaceHost.test.tsx` 120/238, `i18n.integrity` and `teamsTranslations` for existing keys, `commands.media` zoomOut); not attributed.
- `database-workbench`: `workbenchSurfaces.test.tsx` 112/112.
- CodeMirror: `CodeMirrorWebViewSurface.keyboard.integration.test.tsx` 3/3.
- Not run: package typechecks (the commit gate's rolling HEAD typecheck was kicked for each commit).

## Net mechanism delta

+1 keyboard command, +1 map from the Run Action to it, +1 contributed-Action id on a mounted control, +3 CodeMirror keys, +1 `wrap`; each traces to a named requirement above. Nothing removed.

## Retirement

Emulator, simulator (deleted), Argent servers, mac worktree, Home stack stopped, tailnet serve `:45975` off, PG container and fixture, two disposable Accounts (delete 200, readback 401), browser units. [cleanup](../../../tmp/DBW-75-NATIVE-IOS/cleanup.log)

## Residual risk

- The first run of this lane's native keyboard code ran only in jsdom and on web; a device defect in delivery may remain.
- `NativeEditor` Escape is bound but does not release on Android; the binding is harmless but does not deliver the ruled behaviour.
- The cleanup left the stack definition `agent-qa-dbw-75-ios` in place (stopped).
