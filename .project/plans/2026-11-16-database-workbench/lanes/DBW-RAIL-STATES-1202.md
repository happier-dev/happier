DONE — D2 fixed: a database the page cannot reach (stopped dev server, refused connection, any catalogue-read failure) keeps its rail beside the state; the state fills only the content pane. Commit: see `git log --grep "Lane: DBW-RAIL-STATES-1202"`.
After-frames OWED on the next cut (real page in its shell, 1440 + 390, light + dark, both states). Specimen frames below are not acceptance frames.

Model trial: Opus 5.5, medium effort; surface: Database Workbench page, unreachable-database states; review rounds until accepted: 0 so far (awaiting reviewer); usage limit: not hit.

## Shape

- Inventory: the database's identity (name, engine and origin from the page address), its own pages (Overview, Console, Insights), the state, and its recovery (Start, Try again).
- Hierarchy: the state and its recovery are the glance tier, in the content pane. The rail is the scan tier and stays mounted, with one Tab stop.
- Owners: `ListDetailLayout` with the Workbench split, now one `WORKBENCH_SPLIT` constant for both layouts. The rail uses `NavigationList rovingFocus`, `WorkbenchPlaces` (extracted from `WorkbenchRailList`, so both rails share it) and `DatabaseIdentityLines` (extracted from `DatabaseIdentity`). The state is the unchanged `SurfaceState` or `CatalogueReadFailure`.
- Address: a rail press writes the page address through `replaceWorkbenchPageLocation`, extracted from `hostClient.navigate`, which is now its only encoder. The state stays, nothing is re-described, and the chosen place opens once the database answers.

## Checks

| Check | Verdict | Evidence |
| --- | --- | --- |
| New renderer test: rail mounted and navigable beside the unavailable and stopped states (2 cases) | RED, then GREEN | `.project/tmp/DBW-RAIL-STATES-1202/logs/red.log`, `green.log` |
| DBW `src/ui` (includes the Session rail tab, which shares `DatabaseIdentity` and `WorkbenchRailList`) | 215/215 | `logs/ui-suite.log`; after the final edit, `src/ui/surface` 159/159 in `logs/surface-suite.log` |
| DBW typecheck, source and tests | clean | `logs/typecheck.log`, `logs/typecheck-tests.log` |
| Specimen render, repo-dev Expo `/dev/database-workbench?review=target-unavailable` and `?review=service-stopped` | rendered | `.project/tmp/DBW-RAIL-STATES-1202/frames/*.png` |

## Lab comparison (dbFind/offline vs specimen, 1440)

- Matches the lab: the rail stays beside the state with identity (mark, name, facts line) and Overview, Console and Insights, with nothing selected at the root. The state is centred in the content pane.
- Accepted refinement, truthfulness: no Find a table, schemas or access word. Each needs the database, and there is no last-known catalogue store, so building one would be new machinery.
- Accepted refinement: no hairline between the rail and the content, the same as the reachable page (shared `ListDetailLayout`).
- Not changed: the state's vertical position (the lab has it in the upper third) and its copy. The `SurfaceState` owner and commits 88275aae3cc, 6abb089a6be and e646bc05cc9 own them. The lab variant is "Machine offline", a different typed state.
- Phone (390): shows the state (`stackedPane="detail"`), because the rail's places would only open the same state. The lab has no phone offline frame.
- One copy change: the unavailable state's database-name `note` is now shown only when the rail is not beside it (phone, file preview). On a wide page the rail names the database, so the note repeated it.
- Specimen gap: the stopped specimen has no host Start (`renderWorktreeServiceStart` is not in the specimen host). The live page has it, and the test covers it.

Net mechanism delta: +0 checks, timers, error codes or states. There is +1 inline translation key (`plugins.database.rail.unnamed`, "This database", used when a worktree address has no display name) and +1 specimen review state (`target-unavailable`). The `navigate` address encoding was moved into a shared function, not duplicated.

## Residual risk

- After-frames are OWED on the next cut, on the real page in its shell: both states at 1440 and 390, light and dark, plus a live Tab walk over the rail.
- Session rail tab (`DatabaseRailTab`): not changed. It keeps its own unavailable handling and is the only surface with a database picker. "Switch to another database" from the page means the host's way back, which was not exercised.
- Read setup (`read_role_setup_required`) still takes the whole page, deliberately: it is a page-sized flow.
- A rail press while the host cannot move the address is swallowed and the page stays put. This is visible and recoverable.
- Stale captures: website/docs captures of the unavailable or stopped Workbench page, if any exist, now differ.
