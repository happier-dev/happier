# DBW-UI-FIX-71-1201

**VERIFIED in focused source and renderer tests.** Both Cut 71 fixes are committed. After-frames and the loaded keyboard walk go to the next visual pass.

| Row | Verdict | Evidence |
| --- | --- | --- |
| R255 · F-E | **VERIFIED** · `ec0c91d0dff` | Detail renderer RED exposed `33.3%` for the empty check window. GREEN passed all 33 check detail, list, and widget tests. The saved `no_traffic` reason drives the existing no-data chart head. The four-hour sample remains in history, and Routes retains its separate window. |
| Q047 · Rail | **VERIFIED** · `2b9c9ee3e74` | Grouped React Native Web fixture RED exposed five Tab stops. GREEN passed 30 NavigationList, List focus, and collection semantics tests. The selected row is the entry stop, and arrows move through row and disclosure controls without activating them. Workbench surfaces passed 93 tests, and the private host renderer passed 6. |

`ServiceCheckKeyFlowSection` owns the check chart heads and consumes the saved check result through `ServiceCheckDetail`. The change adds one presentation decision shared by the two request-based heads. Routes still displays its own historical retrieval window. No telemetry values are recomputed.

`WorkbenchRailList` enables shared `NavigationList` traversal in the Workbench page and Session rail. The compound list adapter supplies mounted rows to the existing collection keyboard and Tab-stop rules. Schema groups retain their own mounting and disclosure controls. The change adds one shared adapter file and one opt-in. The grouped fixture went from five row stops to one. No new read, timer, retry, or error state is involved. Keyboard behavior is documented in `docs/collection-presentation.md`. The shared bundled manifest was left to its owning lane.

Evidence is in `.project/tmp/DBW-UI-FIX-71-1201/`. Both commits passed the private-index gate. `plugin-ui` passed public typecheck with zero diagnostics and its compiled build. The Workbench public typecheck reported TS2719 at `src/insights/findings.ts:184` on the moving checkout. The `serviceCheckPresentation` adjacent suite passed 39 of 41 tests and failed two assertions in the existing settings and definition inventory paths. The standalone Node entry probe stopped at React Native's Flow syntax. The focused renderer runs loaded the affected paths. Two App touched-file typecheck attempts stopped at workspace publication admission before the compiler ran.

**Residual risk** · On the next loaded web cut, capture the same 10-minute no-traffic check with an older failing sample and confirm the no-data head, retained trend, and Routes value. Tab into and out of the populated rail on the page and in the Session, move across groups with arrows, and activate a row with Enter. Capture the compact and wide layouts in both themes. No fixture was started for this lane.
