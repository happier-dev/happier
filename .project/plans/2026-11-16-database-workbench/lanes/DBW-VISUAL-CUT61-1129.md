**Verdict — PARTIAL.** On the cut 61 production export, all eight owed items PASS: R188 click, Jira/Linear marks, Review id, Capture subtitle, Last seen, Queries tab at 386 px, Deployments title, and the app-call money label (`9e63322245b` is in cut 61 and shows on the page). R042, R048, R071 and R147 stay open on three live defects: the Connect Review omits the chosen name, "Test and connect" is not the primary, and a re-mounted Workbench rail fails with "Choose where this plugin runs." Four other new defects are listed below. No source changed and nothing was committed: each fix crosses a build-compiled or generated producer, or a host-owned controller, and needs its own lane.

Basis: stack `agent-qa-dbw-ui-compose-1126`, server on nl3, cut 61 `fdab4808bca`, export `index-2b23fca2aa8c6428724621403964f2d0.js`, Home `srv_LS41VXLeny45rit3HXlHj4deP32B7W01`. One headless Chromium tab for the Visual Owner. Frames: `.project/tmp/DBW-VISUAL-CUT61-1129/frames/`.

| # | Item | Verdict | Frames | Notes |
| --- | --- | --- | --- | --- |
| 1 | R188 click to its issue | PASS | `r188/telemetry2-{1440,390}-*`, `r188/issue2-{1440,390}-*` | Lands on "Error: controlled F15 application failure"; at 390 it pushes with "← PRs & Issues". |
| 2 | Jira and Linear marks | PASS | `marks/{jira,linear}-{1440,390}-{light,dark}` | Logo marks in ink in both themes, not J/L monograms. The Add a source menu is text-only by design (`triage/src/ui/shell/root.tsx:2109`). |
| 3 | Review id has no thousands separator | PASS | `roles/owner-review-{390,1440}-*` | `1201`. Stage → Review → Take back left no row behind. |
| 4 | Capture subtitle has no service hash | PASS | `queries/devservers2-{1440,390}-*`, `queries/open2-1440-settled-*` | "capture · DATABASE_URL / PostgreSQL · 127.0.0.1:33334"; the Insights rail reads "PostgreSQL · capture". |
| 5 | Last seen matches the latest occurrence | PASS | `r188/telemetry2-1440-*`, `r188/occ2-1440-*` | "Last seen Nov 28, 2026, 10:09 PM" = newest occurrence "Nov 28, 10:09:35 PM"; the issue says "yesterday". |
| 6 | Queries tab whole at 386 px | PASS | `queries/open2-1440-settled-*`, `queries/pushed2-390-*` | With a statement open, the ~386 px strip keeps Queries whole (728–780 in 347–780), and at 390 (322–374). Refinement: a clipped "…ients" fragment of Statements shows at the left edge. |
| 7 | Deployments title doesn't break mid-word | PASS | `r238/llm2-1440-*`, `r238/llm7d-1440-*`, `alldep/*` | "All deployments" is one line (115×20 px) on the LLM calls tab. |
| 8 | App-call money label | PASS | `r238/llm7d-1440{,-2}-{light,dark}` | Merge-base: `9e63322245b` in cut 61. The hero reads "$0.06 · Provider-reported cost"; no "reported by agents" anywhere on the 7 d page. |
| R042 | U5 Connect | OPEN | `u5/connect-*`, `u5/connect-filled-*`, `u5/review-{1440,390}-*`, `u5/submit-1440-*` | Review is "Connect this database?" with no name or Secret. Fix: `inputFields: [{ path: 'label', title: 'Connection name' }]` on the connect confirmation (`packages/protocol/src/actions/databaseActionMetadata.ts:52-55`), plus generated declaration copies. "Test and connect" renders as grey secondary like Cancel (`DatabaseConnection.tsx:82`). The review was cancelled, so no connection was created. |
| R048 | Rail selectors, tab visibility | OPEN | `rail/{db,ins}-1440-*`, `rail/ins-billing-1440-*`, `rail/db-after-1440-*` | Tab visibility passes; the Project rails choose independently (Insights billing_dev, Database capture). After one switch, the reopened rail shows "Choose where this plugin runs." under a picker reading "NLDW6-3-11-20 Auto" (`boundPluginSurfaceController.ts:1606-1609`, no Machine id, kind `selectionRequired`). `6e7645b985b` is already in cut 61. Session rail not exercised. |
| R071 | Theme, keyboard, cost | PARTIAL | `logs/queries-7.log`, `queries/focus-*` | Tab reaches Close and Inspect request (2 px ring) and then leaves the pane. Insights → Queries issued 4 HTTP reads. SQL still reads `select ? : : integer as id`; the shape is also the fingerprint (`packages/databases/src/statement.ts:10-27`). Large text not captured. |
| R147 | Narrow rails, keyboard | OPEN | `rail/ins-1000-*`, `rail/focus-1000-light` | The 1000 px overlay rail hits the same failure. Tab from the picker moves into the worktree header with no visible outline. |

## New findings

- **Exception count:** the issue says "~1 Events" beside "4 Requests affected", 4 retained occurrences and 4 failed `/checkout` in 7 d (`r188/occ2-*`, `marks/probe2-menu`, `r238/llm7d-1440` before the tab click). `refreshExceptionIssue` copies `group.count`, so the stored count did not follow last-seen. Owner: Telemetry issue record. Not diagnosed.
- **Jira empty state:** with no connected account, Jira says "Jira could not be read · The provider returned something this version cannot read" with Try again, where Linear says "No Linear scopes to add · Connect your Linear account" with Connect account (`marks/jira-*` vs `marks/linear-*`). Owner: Jira source listing; compare the regenerated result schemas in `5c3f0eed162`.
- **Telemetry mark:** "Happier exceptions" shows a "T" monogram on rows, the detail and Configured sources since the fixture Machine's source Telemetry update (0.0.0); before that it showed the Happier mark. Needs a check on a packaged install.
- **App-call empty state:** on 24 h with no calls the LLM tab says "Agents haven't reported a price for this period" and "Sessions you run on any machine show up here", above the footer "Your app's own model calls…" (`r238/llm2-1440-*`). Owner: Usage cost-facts empty copy for app sources.

## Checks

| Check | Verdict | Pointer |
| --- | --- | --- |
| SHA membership in cut 61 (`9e63322245b`, `0f1401bbd8c`, `5c3f0eed162`, `77c469b9cd6`, `8cf8027751a`, `6e7645b985b`) | all in; `954bfb7bfc7` (placeholder geometry) not in | `git merge-base --is-ancestor` |
| Stack restarts on cut 61 | 4 (11:51Z, 13:16Z queued, 14:47Z, 15:30Z); each LOADED with the same export | `logs/reload*.log`, `logs/job*.log` |
| Source edits / tests / commit | none | — |

## Residual risk

- The stack went down five times. Three times the session crash killed my session's scope; once the reload unit's default `KillMode=control-group` killed it. The last restart ran as a user systemd unit with `KillMode=process`. My 13:57Z board LOADED line was wrong (a `pgrep` self-match) and was corrected at 13:59Z.
- The `postBoardEntry.mjs` change in the shared tree drops RESULT as a board type (uncommitted, not mine). Lanes' reload scripts that post RESULT will be refused.
- Fixtures left in place for later visual lanes: PostgreSQL `dbw-qa-visual-r2-1128`, `billing_dev`, the Visual Owner's fixture daemon (pid 3497262) and its approved Telemetry update.
</content>
</invoke>
<invoke name="Bash">
<parameter name="command">cd /home/leeroy.guest/.happier-stack/workspace/0.3; P=.project/plans/2026-11-16-database-workbench/lanes/DBW-VISUAL-ACCEPT-R2-1128.md; git diff HEAD --stat -- $P; grep -n -E "^Cut 59 recapture" $P | head -2