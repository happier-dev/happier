# IMPLEMENTED_NOT_VERIFIED · E1 and D2 fixed at their owners and seen on the repo-dev Expo specimen; owed: live judgement on the next cut (real Explain page in page chrome, real stopped service with its Start)

Commit: see `git log --grep 'Lane: DBW-CUT68-UI-FIX'`. Frames: [`frames/`](../../../tmp/DBW-CUT68-UI-FIX/frames/). Pairs (lab or before | after): [`pairs/`](../../../tmp/DBW-CUT68-UI-FIX/pairs/). Logs: [`.project/tmp/DBW-CUT68-UI-FIX/`](../../../tmp/DBW-CUT68-UI-FIX/).

## What changed

| Defect | Owner and fix |
| --- | --- |
| E1 Explain centred in the 944 px page column | `ExplainResult.tsx`: the steps are now the lab's step table on the shared `Collection` (Step · Cost/Time in this step · Cost/Time · Rows), with the headline and lead bar as the Collection `header`. No `ScrollArea`, so no page column. The plan is flat, with the depth shown as the lab's "└" mark. A `parentKey` tree was tried and dropped because the Collection's phone list draws only the tree's owners (docs/collection-presentation.md), so 390 would have shown one step. No shared plugin-ui change for E1. |
| D2 "Something went wrong" + `database_target_unavailable` | The owner `worktreeTargets.ts` now throws a typed `database_service_stopped` when a service's launch environment is released. A cross-Account call is still refused first by `admittedScope`, with `database_target_unavailable`. `WorkbenchPage.tsx` (`LinkedWorkbenchPage`) renders `SurfaceState` with "{service} is stopped" and "{label} opens here again as soon as {service} runs", plus the host's Start. It reopens on its own through `useWorktreeTargetChanges` once the service runs. New optional host renderer `HostDatabaseWorkbench.renderWorktreeServiceStart` (plugin-ui, type only; CLAIM posted), implemented by `apps/ui/.../localServices/WorktreeServiceStart.tsx`. It finds the launcher target by id (the database's `serviceId` is the launcher target id) and starts it through `useLocalServiceEntryActions` → `localServices.launcher.start`, with the same admission, reviews and failure presentation as the Services row. The dev specimen gains `?review=service-stopped`. |

## Checks

| Check | Verdict | Evidence |
| --- | --- | --- |
| Owner RED → GREEN (`worktreeTargets.test.ts`, stopped refusal + cross-Account still unavailable) | PASS | RED on a HEAD copy, GREEN on current: `owner-redgreen.log` |
| Explain mounted RED → GREEN (`ExplainResult.test.tsx`, every step in one Collection, child marked) | PASS | `explain-redgreen.log` (HEAD copy 2 fail, current 3/3) |
| D2 mounted RED → GREEN (`workbenchSurfaces.test.tsx` "(D2)": sentence, no raw code or "Something went wrong", host Start, reopens on service change) | PASS | `d2-redgreen.log` (HEAD copy fails, current passes) |
| database-workbench full suite | PASS 333/334 | `dbw-tests.log`; the 1 failure was a 5 s timeout in `runtime.test.ts` under suite load; the file passes 6/6 alone |
| plugin-ui typecheck | PASS (exit 0) | `pui-typecheck.log` |
| database-workbench source + test typecheck | see `dbw-typecheck-local.log` | The routed `typecheck` twice failed in shared declaration preparation (`BUILD_INPUTS_CHANGED`), so not run that way |
| UI host tests (`pluginUiPrivatePresentationHost.databaseWorkbench`) | PASS | `ui-tests.log` |
| UI `pluginUiPrivatePresentationHost.dropdownFocus.web.dom` | 10 FAIL, unattributed | The same 10 fail with my host hunks removed (`ui-attrib.log`) |
| Live: Explain 1440/390 light/dark | SEEN (specimen in shell) | `pairs/explain-*`: 1440 = lab \| cut 68 \| after |
| Live: stopped state 1440/390 light/dark | SEEN without Start | `pairs/stopped-*`: the specimen has no launcher target, so the host draws no Start (by design: nothing offered when no target exists) |

## Side-by-side differences (after vs lab)

- Explain 1440: the table now runs from the editor's edge (the rows start 10 px in: the shared Collection table row inset, the same as the Run result grid). Defect closed: the 68 px column offset is gone. Accepted refinements: the share bars are ink, not orange (Insights' bars); the Cost/Time cell shows the step's own figure without the lab's "41.8 total" second line (a table draws one line); the depth uses the "└" mark without the lab's per-row indent of the bar column; the step's condition sits after its name, where the lab draws it on a second line.
- Explain 390: every step is listed, with the "└" mark, its condition and rows as the byline, and its figure on the right (lab explainp). Before, at most 2.5 steps were visible.
- Stopped 1440/390: glyph, "{service} is stopped", then one reassurance line, like the lab's offline state (dbFind-offline). The Start button sits under the copy when the host finds the launcher target; the specimen cannot show it.

## Residual risk

- Not yet seen live in real page chrome: the Explain table inside the host's Projects › Dev servers page, and D2 with a real stopped service and its Start (the QA stack and fixture are stopped; lanes do not restart them). Judge both on the next cut: `capture` deep link while stopped, then press Start, and the page should reopen.
- The Text view of Explain still scrolls in `ScrollArea`, so it keeps the page-column inset. It is rare and secondary; the fix would be a plugin-ui region scroll.
- Auto-reopen depends on `useWorktreeDatabaseTargetChanges`, which only counts services the viewer's own Account started. If another person starts the service, the viewer reopens it with a reload.
- Net mechanism delta: +1 error code (`database_service_stopped`: the typed cause the page and agents need; owner `worktreeTargets.ts`), +1 optional host renderer (Start through the existing Services Action), +1 specimen state; 0 checks, timers or retries added.
- Stale captures: the website and docs Console/Explain frames.

Model trial: Opus 5.5 (effort as launched); surface Database Workbench Console Explain + linked stopped-service state; review rounds: 0 so far (awaiting reviewer); usage limit: not hit.
