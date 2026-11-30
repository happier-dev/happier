# PARTIAL · Cut 65 visual pass: the four 64c fixes, R253, the Telemetry count and the Workbench perf UI pass; the brand mark still fails; R255 has two new Telemetry defects; two DBW defects fixed on HEAD

Basis: stack `agent-qa-dbw-ui-compose-1126` on nl3 at `:3016`. Cut 65 `db02594d1a0`, PREPARED server/daemon/ui `db02594d1a0e`, served export `index-2ce6a5a8fbb7be7fb8fa1c8cecd74430.js` (the PROVEN nl3 export). I used one headless tab signed in as the disposable E2EE Account `a2492907…`, with the identity `visual64c` daemon on nl3. Frames are in [`frames/`](../../../tmp/DBW-VISUAL-CUT65-1130/frames/) and contact sheets are named `sheet-*.png`.

| Row | Verdict | Evidence | Notes |
| --- | --- | --- | --- |
| `e0f518c1a65` Connect Review title | PASS | `connect/review-{1440,390}-{light,dark}` | The title appears once, then "Connection name: Billing analytics", with a filled **Connect database**. On phones it is a sheet with a close button. |
| `1f622bb2d67` working vs waiting | PASS | `activity/activity-1440-{light,dark}` | A real row-lock chain (`logs/lock-sessions.log`) shows "1 working · 2 waiting" beside Waiting rows. The rail's catalog read is no longer blocked. |
| `894a7604873` hold first, Cancel wraps | PASS | `activity/activity-390-{light,dark}` | Each line opens with "Blocking 1 other ·" and Cancel activity sits under the statement at 390. |
| `1f493c7a03e` R253 at 390, largest text | PASS | `sheet-mon-xxl.png`, `monitoring/monitoring-390-{light,dark}-xxl` | At Extra extra large, the line "Failing · Error rate 40% over 10 min, limit 30% · since 10:44 AM" is complete over two lines in both themes. 64d truncated it at "limi…". |
| R255 Services whole page | PASS | `services/fleet-{1440,390}-{light,dark}`, `sheet-fleet.png` | Clean frames with no menu or tooltip open. At 390, "Degraded ·" and "GET /checkout not passing" share one line, and the cause has a hanging indent. The 64c indented wrap is gone. |
| R255 Monitoring whole page | PASS, two P7 defects | `monitoring/monitoring-{1440,390}-{light,dark}`, `sheet-mon2.png` | Defects routed to DBW-P7-MONITORING: (a) "Response · 24 h" shows 40% for an error-rate check; (b) the check page reads "1 checks ago" and "1 checks in a row" (`monitoring/check-save-1440-light`). |
| R255 trace resize 1440 → 390 → 1440 | FAIL (Telemetry) | `trace/trace-1440-light-{a,b}`, `trace/trace-390-*`, `sheet-trace.png` | The same failed `GET /checkout` (500, 2.60 sec) and its Waterfall stay selected across the resize. Two defects: (1) when the page widens back to 1440, the view tabs stay folded as "Traces ⋯" (frame b) instead of the full strip (frame a); the owner is the Telemetry toolbar fit, a CollectionToolbar fold that is not re-measured on widening. (2) A full-width **Show older** sits under the open trace, outside the content column, which is the list's pager while a detail is open. Owner: DBW-P7-MONITORING. |
| Telemetry count `a202388c63d` | PASS | `issues/issue-1440-{light,dark}` | The issue shows "~12 Events · 12 Requests affected", matching the 12 retained occurrences (8 from the fixture plus 4 from my traffic run). On 61 it read "~1". |
| Telemetry brand mark `79c0bd802d3` | FAIL | `issues/triage-1440-light`, `issues/issue-1440-light` | "Happier exceptions" still shows the "T" monogram on the row and in the detail header. Telemetry was installed from source on the cut-65 daemon (path source, `devWatch`, `src/brand.png` present, manifest `brand.iconResourceId: 'brand-icon'`). The App never requests a brand asset. The cause sits under the CLI plugin resources owner (`resolveExecutablePluginRuntimeRegistry` / `resources.ts`, DBW-VISUAL-FIX-1129's fix); it is not diagnosed further here. |
| Rail, Find a table `e81caebf9c5` | PASS, one defect fixed | `rail/find-ord-1440-{light,dark}`, `rail/find-390-light`, `rail/find-none-1440-light` | The search narrows to "public / orders". Defect: a query with no match left the rail blank. Fixed in `8573522c628` (below). |
| Console typing and results (W10) | PASS | `console/results-{1440,390}-{light,dark}` | Three typed lines stay in the editor, Run returns three rows, and the column type subtitles read clearly. Accepted refinement: the "3 rows" footer sits close to the page's bottom edge. |
| Structure references → Data `77004978c75` | PASS | `structure/orders-structure-1440-{light,dark}`, `structure/after-ref-1440-light` | Pressing `public.customers (id)` opens customers Data. Refinement noted for P4: the reference row has no chevron or arrow, so it does not look pressable. |
| Workbench page after the split `8029c9b54e6` | PASS | `workbench/cold-{1s,3s,6s,11s}-1440-light`, `sheet-cold.png` | The app boot mark shows until about 3 s, then the rail and Console arrive complete. Nothing blanks or shifts. |
| Live Insights Queries `b848bf783cf` | PASS, Capture gap still open | `queries/queries-{1440,390}-*`, `queries/queries-later-1440-light` | The head follows live (10:35:29 → 10:36:01 with no reload). As at 64c, only `select ?::integer as id` lists; the request's two other statements never do (Capture owner, routed at 64c). |
| Activity table, 1440 (whole page) | FAIL on 65, fixed on HEAD | `activity/activity-1440-light` | "Running for" and "Waiting on" sat about 90 px right of their figures, because the header kept only the ⋯ slot while rows end in Cancel activity. The fix is at the shared owner (below). |

## Fixes on HEAD (judge on the next cut)

- `a7160d247f9` fix(plugin-ui): a table row reports the laid-out width of its own control, and the header keeps the widest such slot (`Collection.tsx`). RED `logs/d1-red.log` (+0, expected 96); GREEN: Collection suite 338/338 (`logs/d1-green.log`); DBW Insights suites 28/28; plugin-ui typecheck with 0 diagnostics.
- `8573522c628` fix(database-workbench): `WorkbenchRail.tsx` shows "No table matches “zzz”." as one quiet `EmptyState` row. RED `logs/d2-red.log`; GREEN: workbench surfaces 78/78 (`logs/d2-green.log`). The DBW package typecheck reported 0 diagnostics, then stopped on an unrelated protocol `BUILD_INPUTS_CHANGED` lease race (`logs/dbw-typecheck.log`).

## Fixture (retained)

- `.project/tmp/DBW-VISUAL-CUT65-1130/fixture/telemetry/FIXTURE.md` (built by the Sol lane DBW-VISUAL-CUT65-FIXTURE-1130). It contains Project Source **Billing** with Billing Preview and Billing Canary deployed on Machine `69386eab` (nl3), the collector role, exceptions on, the Monitoring check `checkout-error-rate` (I set the limit to 30% so it fails at 40%), Telemetry source-installed, and PRs & Issues **Happier exceptions**. Retirement steps are in that file.
- Stopped, not removed: the stack (database kept), the `visual64c` daemon, `dbw-visual-64c-pg` and the four Billing Compose containers on nl3 (`docker start` them, or redeploy, before reuse).
- Also retained: Account `a2492907…`, identity `visual64c`, nl3 container `dbw-visual-64c-pg` (I added a NOT VALID foreign key `orders_customer_id_fkey` for the references row) and Saved Secret connection **Billing reports**.

## Open, not fixed here

- Activity at 390 drops "Running for" and "Waiting on", so a Waiting row does not say what it waits on. This needs copy for a list byline. Owner: DBW-P4-INSIGHTS.
- Header art behind the Project tab strip (an ASCII colour pattern at the top right of every Project page) is an App shell decoration outside DBW. Noted only.

## Residual risk

- Neither fix has been seen live, because the cut 65 export predates them. The Collection slot grows on the first row layout, so on web the header titles can shift once, on arrival, as the first table row lays out. I accept that glitch because it is one shift and it settles.
- The nl3 sync refused twice with `apps/server/server: invalid symbolic link` (a transient stray symlink in the shared tree, absent when I checked). My second failing-traffic run did not reach nl3, so I changed the limit instead.
- R253 and R255 were judged with Chromium only. The Orca matrix was not rerun, because Orca passed on 64d and this pass judged layout.
