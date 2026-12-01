# PARTIAL · Cut 69c lab side-by-side: 12 of 17 frame groups PASS, 2 PARTIAL; 3 defects FIXED at their owners (`b195e1e8993`, `816763bc435`; after-frames OWED on the next cut); 7 findings routed (Tables paging order, Monaco missing from the 69c export, Triage Regressed signal and phone title, Resolve confirmation, dead D2 copy, duplicate login names)

Basis: stack `agent-qa-dbw-ui-compose-1126`. I left the nl3 69b queue per P03 ORCH 02:25Z, because the 69b Profile 500 blocked browser sign-in. I reloaded onto PROVEN cut 69c `7bd05084131`, which carries every 69b DBW and Telemetry commit unchanged. PREPARED server/daemon/ui `7bd050841313`, export `index-d39215dc62a315d44e2af22d33db107d.js` at :3018 (`logs/job69c.log`). One headless tab ran as a systemd unit with KillMode=process. I signed in as the retained E2EE visual Account `a2492907…`, with the `visual64c` daemon. Data: the lab-shaped `billing` seed, a real four-session lock chain, a new `archive` schema of 144 monthly tables (for paging; left in the retained fixture), and the Billing Preview Compose app's failing `/checkout` exceptions. Lab: `.happier/design-lab/database-workbench/shots/`. Frames: [`frames/`](../../../tmp/DBW-VISUAL-CUT69B/frames/). Pairs (lab | live, or lab | cut 68 | 69c): [`pairs/`](../../../tmp/DBW-VISUAL-CUT69B/pairs/).

## Frames

| Frame (commit under judgement) | Verdict | Screenshots | Differences: defect / accepted refinement / outdated lab |
| --- | --- | --- | --- |
| D2 stopped dev server, 1440 (6abb089a6be) | PASS | `pairs/d2-stopped-1440-{light,dark}` | Glyph, "The dev server for this database is stopped", reassurance, and a filled Start, like dbFind-offline. Accepted refinement: there is no name. The named copy needs `display`, and `subPath.ts` encodes `display` for managed deployments only, so the named branch in `WorkbenchPage.tsx` is unreachable for the only target that can stop (finding F6). |
| D2 stopped, 390 | PASS | `pairs/d2-stopped-390-*` | Same state, centred, Start under the copy. |
| D2 Start → page reopens | FIXED `816763bc435`, after-frame OWED | `frames/d2/after-start-1440-light`, `frames/d2/unknown-details-1440-light` | Start started `capture`, and the page reopened by itself within 4 s. **Defect:** a modal "Unknown · Happier couldn't confirm whether this finished" (`action_outcome_unknown`) then covered the reopened page. `WorktreeServiceStart` used the dialog runner. It now follows the Services row's contract: inline outcome, and a lost acknowledgement settles when the service is seen running. |
| E1 Explain, 1440 (6abb089a6be, 0dc46fa97c9) | PASS | `pairs/explain-1440-*` | Seen in real page chrome: the step table runs from the editor's edge, all 5 steps show, and nothing is centred. The accepted refinements from cut 68 stand (ink bars, estimated cost, flat "└" depth). |
| E1 Explain, 390 | PASS | `pairs/explain-390-*` (lab · cut 68 · 69c) | All 5 steps, each with condition, rows and cost; cut 68 showed 2.5. Finding F2 is visible here: the editor has no highlighting. |
| Activity, 1440 / 390 (46cfc2dda5f) | PASS | `pairs/activity-1440-*`, `pairs/insights-390-*` | 2:16 / 2:14 / 0:02 sit under Running for; Waiting on is aligned. On a phone, Cancel activity sits under its row. |
| Statements + Statement detail, 1440 (f52ba751b0a renders) | PASS, no drift | `pairs/detail-1440-*` (lab · cut 68 · 69c) | Identical to cut 68: one lead (Open in Console), Prepare brief, Create workflow. |
| Statements, 390 (0dc46fa97c9 scope once) | PASS | `pairs/insights-390-*` | "Statements seen both times" appears once; Calls and Mean time sit 2-up. |
| Tables, `public`, 1440 / 390 | PASS, no drift | `pairs/tables-1440-*`, `pairs/tables-390-*` | Same as cut 68; no pager below 50 tables. |
| **Tables paging**, `archive` (144), 1440 / 390 (9a87eddf93a) | PARTIAL | `pairs/tables-1440-*`, `pairs/tables-pager-1440-*`, `pairs/tables-390-*` | Paging works: Previous is disabled on page 1, and page 2 has both. **Defect F1 (routed):** each page is an alphabetical slice (`events_2015_01`…`2019_02`) sorted by size inside the page, so "biggest first" is false across pages. Page 1 ends at 49 KB and page 2 starts at 254 KB. Owner: the PostgreSQL `stats.read` tables query in `packages/databases` pages `ORDER BY schemaname, relname` (likewise MySQL and SQLite). Accepted refinement: bare back/forward arrows, the one `CataloguePagination` owner the rail and Overview already use. |
| Phone rail root, 390 | FIXED `816763bc435`, after-frame OWED | `pairs/rail-root-390-*` (lab · cut 68 · 69c) | **Defect (regression from 9a87eddf93a):** the bar read "Database", where cut 68 and the lab show the database name. The rail leaves the name to the bar (`nameInChrome`), and the hidden Overview header that published it no longer mounted. The phone root now renders only its `PageHeader`, so there is still no stats read. |
| Telemetry Exceptions list, 1440 | PASS with routed gap | `pairs/exc-list-1440-*` | Real exception, row with mark, service and age. **F3 (Triage):** the source sends a primary `Regressed` status fact, but the Triage list draws no signal column (lab "● Regressed in v1.43"). |
| Telemetry Exception detail, 1440 | PASS composition | `pairs/exc-detail-1440-*`, `frames/exc/change-1440-light`, `frames/exc/resolve-pressed-1440-light` | What happened, Spread (figures + trend) and Fix pull request read well in both themes. **F4:** Resolve takes three presses (… → Change on Happier exceptions → Resolve), and its confirmation reads "Change this issue's status? / Change an exception issue". The copy is in `packages/protocol/src/actions/databaseActionMetadata.ts:209`; the lab draws Resolve beside Investigate. |
| Occurrences, 1440 | PASS (accepted) | `pairs/exc-occurrences-1440-*` | The list takes the narrow frame; the selected occurrence's stack and request open from a row. The lab's version · instance byline has no producer here: the fixture app sends no `service.version`. |
| Exceptions, 390 | PARTIAL, routed | `pairs/exc-390-*` | **F5 (Triage frame):** the title truncates to "Error: PaymentGatewayError…" and loses its message. The lab wraps the whole message. |
| **J2 Regressed badge** (R238 could not verify) | FIXED at root `b195e1e8993`, live OWED | `frames/exc/regressed-1440-*` | Live: Resolve, then a real recurrence, reopened the issue (~35 events). The page had **no** "Regressed" anywhere (DOM search: none). Root cause: `regressExceptionIssue` dropped the resolution, so the detail's "Came back after it was resolved in {version}, {when}" and the Resolved in tile could never render. The UI test fixture held a state the writer never produced. The collector runs the cut's daemon code, so live proof waits for the next cut. The list or header signal is F3. |
| V7 read-only login recovery, 1440 / 390 (DBW-RAILWAY-A5-1130 frames, cut 69b) | PASS with notes | `pairs/v7-1440-*` (lab dbEnv-readRole · recovery · picker), `pairs/v7-390-*` | One cause, Details for the codes, identity line, one primary "Use existing read-only login". The picker preselects the created login. Accepted refinements: no rail beside the state (a full-page `SurfaceState`), compact shared Button. **F7:** the picker lists 7 identical "railway read-only login · Other" secrets, one per failed attempt, so they can't be told apart. Unverified: whether "Back to setup options" scrolls clear of the phone tab bar. |

## Fixes (commit gate passed; trailer `Lane: DBW-VISUAL-CUT69B`)

| Commit | Owner | Test |
| --- | --- | --- |
| `b195e1e8993` fix(telemetry) | `exceptions/issueRecord.ts` keeps the resolution a regressed issue came back from | `issueWriter.test.ts` RED (`logs/regress-red.log`) → GREEN, plus exceptions + detail suites 32/32 (`logs/regress-green.log`). Telemetry typecheck: 0 diagnostics (`logs/telemetry-typecheck.log`) |
| `816763bc435` fix(database-workbench,ui) | `WorkbenchPage.tsx` phone root header; `WorktreeServiceStart.tsx` inline runner (control split out, new test) | Title RED (`logs/title-red.log`) → GREEN; DBW surface suites 147/147 (`logs/dbw-surface-tests.log`). Start RED (dialog shown, `logs/start-red.log`) → GREEN with ServiceRowView 52 and DBW host 5 (`logs/start-green.log`) |

Net mechanism delta: +0 checks, states, timers, retries and error codes. The regressed record keeps one existing optional field. The Start control reuses the Services row's runner mode.

## Routed findings (one ASK to DBW ORCH)

- **F1** Tables paging order: the `packages/databases` stats producer (DBW).
- **F2** The cut 69c export serves 404 for `/monaco/vs/*`: `loader.js`, `editor.main.js` and `workerMain.js` each return 404, so every Monaco editor shows the plain fallback textarea, with no highlighting or completions. Cut 68 had it. `apps/ui/public/monaco` is gitignored and copied at postinstall. Owner: the export build (Systemic / P03), not DBW.
- **F3 / F5** Triage list signal and phone detail title (the Triage owner).
- **F4** Resolve depth and confirmation copy (protocol action metadata, DBW).
- **F6** The named D2 copy is dead for worktree targets: drop it or pass the service title (DBW).
- **F7** Repeated read-only login attempts save identically named secrets (DBW Railway A5 owner).
- Seen once: the Start ack came back `action_outcome_unknown` although the service did start. The Services row tolerates this by contract.

## Residual risk

- The three fixes were not seen live: the export predates them, and the repo-dev Expo at :19364 went down (connection refused) before the after-frames. Judge on the next cut: the phone root bar name, Start with no dialog, and a regressed issue reading "Came back after it was resolved…" with its Resolved in tile.
- Stale captures: website/docs Console and Explain frames, and Exceptions detail.
- Retired: browser unit, `visual64c` daemon and stack stopped (`/health` 000); `dbw-visual-64c-pg` and both Billing Compose projects stopped, kept as the retained fixture.
- I did not edit R238 in COMPLETENESS (Lane C owns it); J2 evidence is above.
