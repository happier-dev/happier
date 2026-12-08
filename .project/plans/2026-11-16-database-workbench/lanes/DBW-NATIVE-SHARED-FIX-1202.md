# DBW-NATIVE-SHARED-FIX-1202

**PARTIAL.** Defects 1 (Columns at 0 px) and 2 (Android activation keys) are fixed at their shared owners in `a34d97191fc`: RED → GREEN, and live on an embedded Android release client. Defect 3 (CodeMirror) is **BLOCKED**, with no source change:
- Ctrl+Enter needs a product ruling, because web has no run shortcut either.
- The Android Tab exit needs a native focus-order fix that has not been found yet.

iOS live checks did not run. This rig's iOS client could not finish pairing.

| Item | Verdict | Evidence |
|---|---|---|
| 1 Columns at 0 px (plugin-ui `Collection`) | **FIXED `a34d97191fc`**, live on Android | **Cause:** Yoga gives `flex: 1` a zero basis, while web CSS sizes it to content. So in a content-sized parent, a native `scroll="page"` Collection root and its page `ScrollView` measured 0 px.<br>**Fix:** on native only, both take `flexGrow 1 / flexShrink 1 / flexBasis 'auto'`. Web styles are untouched (`Platform.OS` gate), so web is pixel-identical by construction. They still fill a bounded parent.<br>**RED → GREEN:** new `Collection.native.test.tsx` case.<br>**Live:** Android phone, Structure of `native_probe` shows "Columns 2" (`id` integer · Primary key, `marker` text) as phone rows, above Indexes. [frame](../../../tmp/DBW-NATIVE-SHARED-FIX-1202/frames/a-structure2.png) |
| 2 Android Enter / Space / D-pad on `NavigationList`/`HappierListItem` | **FIXED `a34d97191fc`**, live on Android | **Cause:** React Native maps `tabIndex` to `focusable`, and only a focusable Android view carries the click that confirm keys fire. A roving `-1` therefore left every row except the tab stop reachable by Tab (through `accessible`) but inert.<br>**Fix:** at the shared press owner `HappierPressable`, the roving `tabIndex` stays on web, where the roving arrow keys live. On native a control leaves the keyboard only while disabled. No per-plugin handler.<br>**RED → GREEN:** `List.collectionSemantics.native.test.tsx`. `Overlay.android.test.tsx`'s old `[-1, 0]` expectation was updated to the new contract.<br>**Live:** hardware Tab reached the Console rail row; Enter opened it, and D-pad centre opened it again. [Enter](../../../tmp/DBW-NATIVE-SHARED-FIX-1202/frames/a-k-console-enter.png) · [D-pad](../../../tmp/DBW-NATIVE-SHARED-FIX-1202/frames/a-k-console-dpad.png) |
| 3a CodeMirror Ctrl/Cmd+Enter runs | **BLOCKED: product ruling** | "The same run command web uses" does not exist. On the web Console, Ctrl+Enter inserts a line (Monaco default), and DBW binds no run shortcut ([frame](../../../tmp/DBW-NATIVE-SHARED-FIX-1202/frames/web-ctrlenter.png)). Native already matches web. Making Ctrl/Cmd+Enter run means a new default shortcut on both platforms (the plugin Run Action as a keyboard command, as `workflow.run` is). That also changes web, against "keep web behaviour unchanged". Asked DBW ORCH. |
| 3b Tab leaves the native editor | **BLOCKED: native focus order** | **Web pattern:** Tab indents in Monaco; Escape blurs; the next Tab moves on.<br>**Native Android with fix 2:** Read, Write, Run and Explain all dump as `focusable=true clickable=true`. Tab out of the WebView still cycles Back → More → page ("Show Database", a page-wide focusable, clickable ViewGroup) → editor. Escape does nothing.<br>**Narrowed:** the handoff after the WebView never reaches the controls below it. Candidates are the page-wide focusable container and the WebView `takeFocus` search. Not fixed: there is no RN "focus next" primitive, and a hand-rolled one would be a second traversal path. |
| iOS live (Columns, keys, editor) | **NOT RUN** | The release client signed with only an application-identifier entitlement is refused by SpringBoard. The plain ad-hoc client launches, but pairing ends at "Couldn't finish" (Home logs the device as joined). FKA keyboard checks therefore did not run. |

Rig: Home `agent-qa-dbw-nsf-1202` on nl1 at cut 74 `0a2f06750d8`, over tailnet HTTPS `:45941`.
- Disposable E2EE Account `635b0681`.
- PG17 Saved Secret `native-nsf-pg`, connected through the web.
- Embedded release clients built with `APP_ENV=development` from cut 74 plus fixes 1–2, plus `f7e40ad6340`. That fix is needed to stay on a pushed place on a phone.

Tests:
- `plugin-ui` public typecheck: 0 diagnostics ([log](../../../tmp/DBW-NATIVE-SHARED-FIX-1202/plugin-ui-typecheck.log)).
- `plugin-ui` full suite: 2914/2923 passed. Of the 9 failures, `Overlay.android` was mine and is fixed. The other 8 are unattributed: `packageBoundary`, `sharedFamilyOwnership`, and the web-only `PageAnatomy`/`Surface`. `Collection.rnw` grid passed on rerun. My hunks are inert on web ([log](../../../tmp/DBW-NATIVE-SHARED-FIX-1202/plugin-ui-tests-fails.log)).
- `apps/ui` renderers (Item, lists/collection, workflow composer): 36 files, 180/180.

Retired: emulator, simulator, Argent, mac worktree, Account (delete 200, readback 401), browser, stack, serve `:45941`, PG container and fixture, private files ([cleanup](../../../tmp/DBW-NATIVE-SHARED-FIX-1202/cleanup.log)).

## Residual risk

- **Fix 2:** every enabled native `HappierPressable` that a caller gave a roving `-1` (tabs, segmented, radio menus, tree rows) is now Android-clickable by confirm keys. That matches the reachability it already had through `accessible`.
- **Fix 1:** applies to every native page-scrolling Collection. In a bounded parent it still fills. Only Android at phone width was observed live.
- **iOS:** not replayed for 1–3.
- **Secret exposure:** one expired single-use pairing link was echoed in my local tool output by a `simctl` error. It was not posted anywhere.
