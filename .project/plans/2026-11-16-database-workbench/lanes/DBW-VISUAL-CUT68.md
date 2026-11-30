# PARTIAL · Cut 68 lab side-by-side: 9 of 11 scene groups accepted; Explain partial (centred page column, routed) and D2 open (generic error on a stopped service); 2 fixes committed (`46cfc2dda5f`, `0dc46fa97c9`)

Basis: stack `agent-qa-dbw-ui-compose-1126` on nl3, PROVEN cut 68 `d0ffd683124`, PREPARED server/daemon/ui `d0ffd683124e`, served export `index-c9c1946c39a0b0bb4abfa860f5bb2e3c.js` at :3010. One headless tab (systemd unit, KillMode=process), signed in as the E2EE visual Account `a2492907…`, `visual64c` daemon on Machine `69386eab`. The data is the retained lab-shaped `billing` seed with a real four-session lock chain (`lockchain.sh`) and fresh Billing telemetry. After-frames for my two fixes come from the repo-dev Expo (hot-reloaded from this checkout) in the same tab, against the same server and Account. Lab: `.happier/design-lab/database-workbench/shots/`. Frames: [`frames/`](../../../tmp/DBW-VISUAL-CUT68/frames/). Pairs (lab | cut 68 [| after]): [`pairs/`](../../../tmp/DBW-VISUAL-CUT68/pairs/).

## Scenes

| Scene (commit under judgement) | Lab frame | Pair | Verdict | Differences: defect / accepted refinement / outdated lab |
| --- | --- | --- | --- | --- |
| Open and connect (858d7718bd2 D1) | dbFind-overview | `open-1440-{light,dark}` | ACCEPTED | `public` opens first; Overview reads "Tables 11". **D2 (defect, still open, P2):** the deep link to the stopped `capture` service shows "Something went wrong" plus `database_target_unavailable`, with no sentence and no Start action. |
| Find a table, no match (8573522c628) | dbRail-picker | `find-none-1440-*` | ACCEPTED | "No table matches “zzz”." holds at 1440 and 390. |
| Data grid sizing and phone rows (dff1935638c D3/D4) | dbBrowse-grid, gridp | `grid-1440-*`, `p390-*` | ACCEPTED | 8 columns fit at 1440, where cut 67 showed 5. Phone rows are titled `INV-2026-000001` with status · currency · amount. Accepted refinement: rows are about 42 px, where the lab's are 34. That is the shared Collection table density. |
| Structure references (dff1935638c) | dbBrowse-structure, structurep | `structure-1440-*`, `p390-*` | ACCEPTED | References are buttons named "Open customers rows" and "Open subscriptions rows". The lab's on-delete line has no producer. |
| Explain as steps (dff1935638c D5) | dbConsole-explain, explainp | `explain-1440-*` (lab, cut 68, after), `p390-*` | **PARTIAL** | Steps, share bars, the Plan \| Text choice and Copy plan all render live on real PostgreSQL. **Fixed (`0dc46fa97c9`):** the plan sat under a half-height editor, so 2.5 of 5 steps showed at 1440 and none at 390. The answer now takes two thirds of the pane, at rest too, so Run never moves: 4.5 steps at 1440, 2.5 at 390. **E1 (defect, routed):** at 1440 the plan is centred in the host's 944 px page column, 68 px in from the editor and run bar. The cause is `ExplainResult`'s `ScrollArea`: plugin-ui applies the page column to any vertical scroll area. The specimen has no page chrome, so it hid this. Owner choice: draw the steps as the lab's Step \| Time in this step \| Time \| Rows table (a Collection with `parentKey`), or add a region scroll to plugin-ui `ScrollArea`. Accepted refinements: ink share bars (Insights' bars), an estimated cost headline (the Console has no Analyze), and no finding sentence (no producer). |
| Statement detail actions (dff1935638c D8) | dbInsights-detail | `detail-1440-*` | ACCEPTED | One lead (Open in Console), then Prepare brief, then Create workflow as plain text. The Explain hint appears only beside Open in Console. Minor: "Check for index suggestions" sits on its own line, 14 px in from the action row's edge (plain button padding). |
| Tables and indexes schema select (858d7718bd2 D6) | dbInsights-health | `tables-1440-*` | ACCEPTED | One field select, defaulting to `public`. |
| Activity: alignment (a7160d247f9) and phone elapsed time (858d7718bd2 D7) | dbInsights-activity, activityp | `activity-1440-*` (lab, cut 68, after), `p390-*` | ACCEPTED after fix | **Fixed (`46cfc2dda5f`, plugin-ui):** rows without "Cancel activity" ran into the control's slot, so the idle-in-a-transaction holder's 2:38 stood under "Waiting on". Every table row now keeps the widest control's slot, and 5:34 and 0:01 now sit under "Running for". Phone rows show 4:37 / 4:35 / 0:02. Accepted refinement: on a phone, Cancel activity sits under its row (ui-craft phone rule). |
| Insights summary on phone (D9) | dbInsights-statementsp | `p390-b-*` | ACCEPTED after fix | Calls and Mean time now sit 2-up, with the costliest statement below. **Fixed (`0dc46fa97c9`):** "Statements seen both times" appeared twice; it is now said once. |
| Capture (D10, D11) | dbCapture-logs | `frames/capture/logs-1440-*` | ACCEPTED | Logs says "No log lines in this window" (`efb0ad3d382`). Shapes now read `select ?::integer as id`. |
| Services and Monitoring, R253/R255 | p7Surfaces-monitoring, p7Flows-detail(p) | `mon-1440-*`, `p390-b-*` | ACCEPTED | A fresh failing check reads "1 failing", and the check page shows history, Failing for, Error rate and Routes. R255: `GET /checkout` (500, 2.60 sec) stays open 1440 → 390 → 1440, and widening restores all six tabs. |

## Fixes (commit gate passed)

| Commit | What | Test |
| --- | --- | --- |
| `46cfc2dda5f` fix(plugin-ui) | A table row without its own control holds the widest measured control slot (`tableAccessorySlotPx`), so its figures stay under their titles. | New mounted test in `Collection.rnw.test.tsx`. RED observed in the shared tree before the source change (`logs/coll-red.log`), then GREEN: Collection + columns 346/346 (`logs/coll-green.log`). plugin-ui typecheck: 0 diagnostics (`logs/pui-typecheck.log`). |
| `0dc46fa97c9` fix(database-workbench) | Console result pane `flexGrow: 2`; the summary scope is said once. | Styling and copy only. Insights, Console mount and ExplainResult suites 37/37 (`logs/dbw-tests.log`). Seen live on the Expo (`frames/after/`). |

Net mechanism delta: +0 checks, states, timers, retries and error codes; +1 stage field (the slot width already measured by `a7160d247f9`); +1 test.

## Residual risk

- The two fixes are live on the hot-reloaded Expo only. Judge `after/` again on the next cut's export.
- E1 (centred Explain column) and D2 (stopped-service deep link) are open and routed to DBW ORCH. Also, the Activity holder (idle in a transaction) has no Stop, while the lab shows one: cancel cannot end an idle transaction, and terminate is a product decision.
- Captures are stale: the Database Workbench website and docs frames for Console, Explain and Activity.
- Retired: the stack is stopped (`/health` no longer answers). It built no runtime of its own: the server and daemon adopted repo-dev's cut 68 bundles, and the web is the shared export, so there was nothing of mine to remove. nl3 had 40 GB free afterwards. The `visual64c` daemon, `dbw-visual-64c-pg`, the four Billing Compose containers and the `capture` dev server are stopped. They are kept because the fixture is retained.
