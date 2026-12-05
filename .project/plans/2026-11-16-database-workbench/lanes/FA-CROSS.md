**PARTIAL. Documentation fixes landed. PROGRAM §9 is verified on Cut 75. Two signed Session parity gaps and a demand/push gap are routed. Lane 8 Analytics owns ingress-limit provenance.**

**Publication follow-up.** At `287beca7661` plus concurrent edits, four generated pages had foreign-only failures. The fifth, Host Actions, had inherited drift and one new DBW field. The `12:16 UTC` [board ASK](../../2026-10-26-implementation/BOARD.md) supplies the canonical regeneration command to FIN ORCH and the SDK export refusal to Providers ORCH. O-DEPLOY's F16 producer `428f34acae6` was already in the commit gate when the generated patch reached it. O-DEPLOY published the patch in `9c26da55162`, a separate commit. Its committed receipts Action block matches the canonical render. The same-commit requirement was missed. FIN ORCH acknowledged the remaining publication work and is waiting for the Providers Set 9 export fix.

| Generated page under `apps/docs/content/docs/` | Change that made it stale |
| --- | --- |
| `plugins/manifest/availability.mdx` | SDK `capability-matrix.json` gained `decideCanvasEditProposal` (Design `bc0aeb8a307`, `6350bdb53c8`) and `reportAutomationReplyDelivered` (managed webhook delivery `a1ca435ef79`). Both services appear in the fresh render. |
| `self-hosting/env.mdx` | Server config registry changed Session retention (live `retentionServerConfig.ts` extends plans/cloud retention `3c985c7f1fd`), instance heartbeat opt-in (`serverRuntimeEntries.ts`, `5409a0376f4`), named worker roles (registry `96ca19687ef`, Growth consumer `ddc526d39d9`) and Voice Packs (`billingServerConfig.ts`, `f73bc50705a`). Already stale at `d5ad280069d`. |
| `plugins/bundled.mdx` | CLI indexed declarations added Document previews, SEO/DataForSEO and Social (`d8127be49c6`, `216b40b4ca0`, projections `2dbf679dab1`, `479c9e8d377`), and updated 1Password (`a8c64e06b26`, projection `5d415a0817f`). Already stale at `d5ad280069d`. The DBW Capture Retry manifest change `2f640d413ad` preserves all four Telemetry publication inputs: ID, display name, description and contribution families. |
| `plugins/api/surface.mdx` | The current Agents SDK export refusal is from the uncommitted `isMultiplexerTerminalHost` direct re-export of `@happier-dev/agents` in `packages/plugin-sdk/src/agents/runtime/index.public.ts:441`. The renderer requires local exports. The previous `d5ad280069d` run already found stale SDK documentation. |
| `plugins/api/host-actions.mdx` | The built-in Action catalog already drifted at `d5ad280069d`. Fresh foreign differences include Always-On Git deploy and monitoring (`96ca19687ef`, `97795d48533`), hosted webhooks (`a1ca435ef79`) and Native Analytics operands (`deploymentActionsV1.ts`). The only DBW wave delta is F16 `deployments.receipts.list.orderBy` from `packages/protocol/src/deployments/deploymentActionsV1.ts:783`. Canonical writer succeeded, and the complete generated receipts block matches the live page. Only its one-line delta goes with the producer. |

| ID | Area and source | Class | Evidence and disposition |
| --- | --- | --- | --- |
| C1 | Database results and approvals · `apps/docs/content/docs/extras/database-workbench.mdx` · `apps/website/src/r11/data/databases.js` | defect | Public copy promised Home could never read results and overstated universal Action/MCP access. D13, R17 and Account mode determine access, approval and relay readability. Fixed in `000a988ac0d`. |
| C2 | Collector retention and product claims · `apps/docs/content/docs/extras/telemetry.mdx` · `apps/website/src/r11/data/telemetry.js` | defect | Account issue summaries survive collector unavailability. Coverage, matching and sampling determine which requests are shown. Claims of every request and universal Action access exceeded current behavior. Fixed in `000a988ac0d`, `92594a3dbe5`. |
| C3 | Production log copy · `packages/plugins/telemetry/src/otlp/normalization.ts:141–145,263–283` · `apps/website/src/r11/data/deployments.js` | defect | OTLP uses the shared best-effort redactor. The website advertised masked logs without that qualification. Fixed in `d83cd711216`, `3c7252133a6`. The later 11:48 UTC correction makes `deployments.logs.read` the presentation authority for the redactor and log marker. FA-P5P6 owns that runtime comparison and any alignment. Public copy describes collector behavior on the observed source. |
| C4 | Move and Share again · `apps/cli/src/session/actions/cliActionDeps/artifacts.ts:126` | parity | Ask, declared for agent and MCP. Signed Owner Session grant returns 401 `invalid_token` / `verification_purpose` at Artifact HTTP auth. Mounted person re-share passed on `379de3054e4`. P03-PLUGINS-FIX owns the signed fix and chosen/unchosen verification. [Q020 replay](DBW-Q020-MOVE-RESHARE-1204.md) |
| C5 | Contribution detail · `packages/plugins/database-workbench/src/insights/findings.ts:251–266,283–297` | split-brain | Insight source detail and brief rederive identical admission, contribution selection and detail execution. DBW ORCH's 11:44 UTC ruling assigns the single producer and requester proof to FA-P3P4. |
| C6 | Capture Configure Retry · `packages/plugins/telemetry/src/actions.ts:43–57` · `LocalServiceCaptureView.tsx:234` | overbuilt | Retry input is ignored by the preference write. Selected-view Retry and reviewed service restart supply recovery. FA-P5P6 owns removing the inert wire operand under the 11:45 UTC ruling. |
| C7 | Product Analytics ingress · `packages/plugins/telemetry/src/analytics/ingressBudget.ts:7–16` | gap | Public collector protection has authored contracts and boundary tests. Evidence does not derive all current default values. Lane 8 Analytics owns the numbers and recovery, per 11:48 UTC ruling. |
| C8 | Environment Console Open · `openWorkbench.ts:170` · `openWorkbenchPage.ts:7–27` | parity | Link-only Action open chooses the global Machine-qualified Workbench, where the normal Machine GET is 404. The person opens the selected Environment destination. FA-P1P2 captured the destination-owner RED and already routed it to P03-PLUGINS-FIX / DBW ORCH. [RED](../../../tmp/FA-P1P2/environment-open-red.log) |
| C9 | Environment read demand and peer push · `pluginSurfaceExecutionOrigin.ts:66` · `mount.ts:121` · `runtime.ts:65–80` | perf | FA-P1P2's mounted owner/Guest case observed zero watches and standalone finite Run. Uncached reads reopen a connection. Same-target peer invalidation is absent on that signed placement. P1 M1/M7 and P2 F3/F4 need the carrying transport or an explicit amendment, already with DBW ORCH / P03-PLUGINS-FIX. [Mounted evidence](../../../tmp/FA-P1P2/host-green.log) |

## PROGRAM cross-cutting and §9

- **Authority and Actions.** R1–R3, R10, R13–R17 and D13: Protocol owns the database/telemetry Action identities and policy metadata. `packages/databases/src/access.ts` owns database role decisions. `apps/cli/src/deployments/targets/createDeploymentDatabasesInvocationServicesForHost.ts` carries the signed caller to the database owner. The UI presents typed access and admission results. Deployed telemetry admits by Environment under D39, while exact worktree SQL evidence carries its database scope. Pending approvals use the ordinary Artifact owner in the Account's encryption mode. Guest Move uses the ordinary Link grant owner on the destination Link. C4 is its outstanding agent path. C8 records the separate Link-only Console navigation refusal.
- **Producer and demand.** R4–R7, R18–R20: worktree mount attaches the selected Resources and carried reads. Signed Environment placement has the C9 gap. Native engine APIs and the result-envelope owner serve the same requests from UI or agent. R21–R27: the local Workspace role starts capture, the separate Telemetry role places deployed collection, and P6 reuses the P5 receiver/store/retention. The source and measured counts for demand, search and recovery are below. Independent perf gates in TRACKING remain tracked by their holders.
- **Extensibility and settings.** R8 uses AE registration, stable subject and occurrence identity. P7 health uses existing Workflow checks and triggers. P8 columns use declared contributions and Collection bindings. Source and result schemas are exposed through Plugin SDK and Plugin UI. `happier.database/activityRefreshIntervalMs`, `collectionColumnPreferencesV1`, `deploymentDefaultsV1` and `usageModelPriceOverridesV1` are deliberate Account preferences with scoped subscriptions. Editor draft/history, grid widths and Last Look are device-local. Findings dismissals belong to the finding record. [Author surface and settings evidence](DBW-PARITY-1130.md#settings-and-author-contract)
- **U0 and joined §9.** Case R035/Q081 on Cut 75, UI `index-eb6fa166db1a394542be0f6204344877.js`, server/daemon `11fb7add1b51b495b546fb1a8fdb103b1ad2bc0c`: Happier Start → discover local PostgreSQL → browse/explain → apply and read back 2 edits → Capture 3 queries per request for 2 requests → approved repair → same Session Stats and native delta 1 → Team Environment agent read and typed write refusal in that Session. Chosen editor applied and read back. Non-editor returned `database_not_an_editor`, `effectAttempted:false`. Cut 74 separately captured the non-editor UI. Q020 Move's mounted selected/unselected Guest proof is on `379de3054e4`. [Joined](DBW-75-JOINED.md) · [Cut 74](DBW-FINAL-PROGRAM9-2.md) · [Move](DBW-Q020-MOVE-RESHARE-1204.md)
- **Release.** §9 names real Neon and Supabase tenants and native phone builds. This lane made no new claims about those targets or paid services. PUBLIC provider placement and cross-platform proof remain with the named release/QA owners. No loaded app was reloaded for these content changes.

## UI control → Action → approval → agent reachability

The 24 groups and 195 intents use the reviewed DBW control baseline. The additional rows cover later Guest Move and shared widget controls plus the adjacent Product Analytics controls that use the same Telemetry package. `DB`, `T` and `MS` expand to `happier.database/actions/`, `happier.telemetry/actions/` and `happier.machine.services/actions/`. A slash joining built-in suffixes expands after the last common dot. The Action table below resolves each ID to its agent default and declaration. `Ask` is the action default. User settings, access-policy floors, admitted subjects and exact answering clients apply at invocation. Unpublished UI selection, focus, previews, draft staging and clipboard are presentation. Agents supply the corresponding input or read the underlying value. [Existing mounted control evidence](DBW-PARITY-1130.md#operation-inventory)

| Surface | Count | User operation → Action ID |
| --- | ---: | --- |
| Checkout database list and connect | 7 | Discover and retry targets → `DB targets/list`. Inspect a discovered target → `DB describe`. Pick an exact checkout database file, submit a manual path → `DB describe` with the contained SQLite path, then `DB ui/open`. Connect Saved Secret → `DB targets/connect`. Forget association → `DB targets/forget`. |
| Workbench entry and navigation | 6 | Open via the checkout, Environment Console or a root/deep location → `DB ui/open` (Environment Link-only route owed in C8). Choose target, select Overview/Data/Structure/Console/Insights mode, open relation, go Back, find the current mount → `DB targets/list`, `DB ui/navigate`, and `ui.current_context.read` as applicable. The root/deep-link and Back handlers are client navigation through the same opener/location. |
| Schema and table rail | 5 | Expand schema, page schemas, page tables, find a table, retry directory → `DB schemas/list` and `DB relations/list`, with exact schema or search text and cursor inputs. |
| Grid query | 6 | Refresh, sort, next rows, previous rows → `DB rows/read`. Add filter (button or Enter), remove filter token → `DB ui/navigate` with the addressed mode, relation and typed filter, and `DB rows/read` for results. |
| Grid detail | 7 | Open loaded row, inspect large cell, expand its value, copy value, follow outgoing reference, open inbound referencing rows, return along the reference trail → `DB rows/read`, `DB cell/read`, or `DB ui/navigate` with the selected relation and key filter. The trail, copy and loaded-row selection are local. |
| Grid presentation and edit preparation | 10 | Select cell/rows, clear selection, resize column → the grid presents `DB rows/read` output. New row, duplicate row, edit cell (including F2 and Enter), stage NULL/default, stage delete, undo/take back, discard → typed changes for `DB edits/apply`. |
| Review and Apply | 4 | Review, close review, reload conflicting value, apply reviewed batch → `DB rows/read` and `DB edits/apply`. Review presentation, original value and person-confirmation remain tied to the admitted Apply. The agent submits its own batch. |
| Export | 5 | Export loaded rows, export selected rows, choose CSV/JSON, copy serialized bytes, save file → `DB rows/export`, then `files.save` for an agent. The person saves through `DB rows/export-download` with the answering device chooser. |
| Structure | 5 | Read or retry columns/keys/indexes, copy view definition → `DB structure/read`. Open a reference → `DB ui/navigate`. Ask for migration → `session.input.handoff`. |
| Console execution | 7 | Run statement, run selection, Explain, Analyze → `DB statement/run`, `DB statement/explain` with exact SQL, bindings and access mode. Stop → `action.operations.cancel` for an admitted receipt or the UI's exact issued request cancellation. Copy plan, reveal error → the same typed result. |
| Console editing | 7 | Type/select SQL, accept completion/snippet, edit parameters, choose read/write mode, open history, recall entry, clear history → `DB ui/draft/read` for addressed draft/history, `DB ui/history/clear` for confirmed clearing, and the statement Actions for SQL, parameters and mode. Agent changes its own request inputs. |
| Database access | 5 | Read Access sheet, choose agent level, choose editing audience or principal, save, open Action settings recovery → `DB access/read`, `DB access/set`, `deployments.data.page`, `deployments.environments.update`, and `settings.get` / `settings.set` for preferences. |
| Environment database operation | 10 | Preview and create read login, attach one, set writer credential/binding, run backup, read history, verify backup, restore, change destination, prune backups → `DB read-access/create`, `DB read-access/attach`, `secrets.create`, `deployments.bindings.set`, `deployments.backups.run`, `deployments.backups.history`, `deployments.backups.verify`, `deployments.backups.restore`, `deployments.backups.configure`, and `deployments.backups.prune`. |
| Environment database management | 13 | Read/refresh management, instantiate Store database, provision/link managed database, manage linked data, open provider console, share privately, connect to app, review Move, start reviewed Move, unlink, delete, view Variables, open Restore drill draft → `deployments.data.page` / `deployments.data.size`, `deployments.templates.instantiate`, `deployments.targets.link`, `deployments.observation.get`, `links.openExternal`, `deployments.environments.update`, `deployments.bindings.set`, `machines.services.list`, `workflow.definition.create` then `workflow.run.start`, `deployments.teardown` with the selected provider removal, `deployments.environments.get`, and `workflow.starters.resolve` with the restore-drill key. |
| Insights statistics and Activity | 12 | Open Statements, Activity, Tables or selected statement, refresh/retry, sort, inspect lock blocker/waiter, compare Last Look, open index advice, enable stats, ask for stats or instrumentation setup, cancel selected activity → `DB stats/read` (tab, selection, and indexAdvice operands), `DB stats/enable`, `session.input.handoff`, and `DB activity/cancel`. Cancel targets the exact observed activity. |
| Insights findings | 7 | List findings, open finding, read contributing source, dismiss finding, build evidence, send to Session, configure automation → `DB insights/findings/list`, `DB insights/findings/read`, `DB insights/sources/read`, `DB insights/findings/dismiss`, `DB insights/brief/build`, `session.input.handoff`, and `workflow.trigger.list/add/update/remove/run_now` as applicable. |
| Worktree Capture lifecycle | 5 | Read status, turn on, retry, turn off, clear → `T capture/status`, `T capture/configure`, `T capture/clear`. Restart as part of enable also invokes `localServices.actions.restartManaged` for the chosen eligible service. |
| Worktree Capture evidence | 12 | Open Endpoints, show endpoint traces, open Traces, open Logs, open Queries/live head, select service/severity/window, Show older, open trace/waterfall, read related logs, open SQL span, read retained log body, retry → `T capture/endpoints/list`, `T capture/traces/list`, `T capture/logs/list`, `T capture/queries/list`, `T capture/trace/get`, `T capture/query/get` with selected operands or cursor. App trace uses `evidence: application`. Log body uses `kind: log`. Database evidence retains P3 target admission. |
| Dev servers | 13 | List, refresh, start, stop, restart, forget, terminate detected process, open Preview, copy URL, open terminal output, read logs, clear launch history, read selected operation → `localServices.inventory.list/refresh`, `localServices.launcher.start`, `localServices.actions.stopManaged/restartManaged/forget/terminateDetected/openPreview/copyUrl`, `session.terminals.open`, `machines.services.logs.read`, `localServices.launcher.history.clear`, and `action.operations.get`. |
| Environment Telemetry setup | 9 | Open Settings, add Telemetry, assign collector, move collector, turn off, rotate transport, change sampling, deploy setup, clear Capture → `deployments.data.page`, `session.input.handoff`, `machines.roles.set`, `deployments.environments.telemetry.set`, `deployments.deploy`, and `T capture/clear`. |
| Environment Telemetry evidence | 11 | Select tab, select service/version, choose window, filter route/model, open endpoint, open request, Show older, read LLM calls, read costs, read Metrics, retry → selected `T capture/endpoints/list`, `T capture/traces/list`, `T capture/trace/get`, `T capture/logs/list`, `T capture/query/get`, `T capture/costs/read`, and `T capture/metrics/read` with `view: overview` where applicable. |
| Regression and exceptions | 9 | Compare, schedule, open exception, read occurrences, open occurrence request, open related logs, change issue status, refresh issues, investigate → `T capture/regressions/compare`, `T capture/regressions/schedule`, `T capture/exceptions/occurrences/read`, `T capture/trace/get`, `T capture/logs/list`, `T capture/exceptions/issues/transition`, `T capture/exceptions/issues/refresh`, and `session.input.handoff`. |
| Saved checks and Monitoring | 13 | Open add-check editor, choose kind/measure, save, edit, delete, choose Monitoring list/grid, open check, Show older results, Check now, cancel Check now, retry, investigate, automate → `MS health/open-setup`, `MS health/setup`, `MS health/remove`, `MS health/results`, `T health/key-flow` for Key flow/Spend and the registered producer for other kinds, Workflow trigger Actions for saved configuration, `action.operations.cancel` where a receipt is issued, and `session.input.handoff`. |
| Deliberate preferences | 7 | Read, change or reset Activity cadence → `plugins.settings.get/set/reset`. Change Services column choice, save model price, reset model price, refresh catalog → `settings.set/reset` and `usage.prices.refresh`. |
| Guest Move review and recovery | later | Read source/destination grants → `artifact.access.grants.list`. Select Guest rows and confirm Move → `workflow.run.start`, then `workflow.run.wait`. Re-share only the selected destination grants and retry the failed or unfinished row → `artifact.access.grants.set` (agent carrier C4). Remove a grant from the Link share sheet → `artifact.access.grants.remove`. |
| Telemetry widgets and shared dashboard controls | later | Discover or add App vitals, Metric and Slowest routes → `widgets.catalog.list`, `widgets.item.add`. Refresh, remove, move, rename, resize, frame or change inputs → `widgets.item.refresh`, `widgets.item.remove`, `widgets.item.move`, `widgets.item.rename`, `widgets.item.size.set`, `widgets.item.frame.set`, `widgets.item.inputs.get/set/reset`. Pin and group on a shared dashboard → `widgets.group.create/add/ungroup/set`, `widgets.group.inputs.set`, `widgets.area.layout.create/rename/delete/reorder/reset/undo`, subject to the addressed layout. Window, scope and outcome use `T capture/metrics/read`, `T capture/endpoints/list`, `T events/trend` or `T funnel/read` by widget. |
| Product Analytics on the shared Telemetry plugin | adjacent | Select Environment, date, service/page/event filters, Sources and comparison → `T events/trend`, `T events/names/list`, `T events/properties/list`, `T events/breakdown`. Live, retention and funnel views → `T events/live`, `T events/retention`, `T funnel/read`. Save or delete a named funnel → `T funnel/set`. Web Vitals and Referrals reads → `T events/web-vitals`, `T events/referral-channels`. Export and delete-actor are published adjacent Actions (`T events/export`, `T events/delete-actor`). Mounting a control for those effects was outside DBW. |

- `DB statement/run` is Direct for read and Ask for write. `DB statement/explain` is Direct for plan-only and read Analyze, Ask for write Analyze. `DB read-access/create` is Direct for preview and Ask for creation. `T capture/configure` is Ask when enabling and Direct when disabling. `MS health/heartbeat/manage` is Direct for status and Ask for rotation or revocation. D13's “asks first” is an access floor, and stricter per-Action settings still apply under the no-approval database profile.
- Addressed mount Actions (`DB ui/open`, `ui/navigate`, `ui/draft/read`, `ui/history/clear`, `MS health/open-setup`) need a live answering client. The signed Session can call the registered Action. `DB rows/export-download` is person-only. Agent `DB rows/export` returns the bytes and `files.save` saves them. Native file chooser and answering-device clipboard are person-device effects, with exact path, bytes and finite retained reads available to agents. Database Activity does not offer Terminate. Its Cancel is distinct from Dev servers' Terminate detected.
- `T exceptions/list-instances-v1`, `exceptions/scan-v1` and `exceptions/get-v1` expose retained Account evidence; `T capture/exceptions/occurrences/read` requests retained collector detail. Deployment Move uses start → terminal wait → grant on the destination runtime Link. C4 and C8 are observed failures despite exposed declarations. The focused suites call registered Actions. Declaration availability alone does not establish a loaded signed pass for every row.

## Duplication sweep

Slopo configuration targets `ollama/unclemusclez/jina-embeddings-v2-base-code`. On this controller `slopo` exited 127 and local Ollama refused the connection. DBW ORCH accepted the manual owner sweep at 11:48 UTC. Scope covered the DBW packages, SDK/Protocol, UI, CLI, deployments and server with identifiers, wire Actions, tables, subscriptions, owners and adjacent analogous surfaces. [Slopo attempt](../../../tmp/FA-CROSS/slopo.log)

| Facts checked across owners | Disposition |
| --- | --- |
| Action IDs, legacy generic `deployments.data.query`, wire schemas, permission defaults, provider routing | Protocol declaration → SDK/DB protocol → manifests/admission → typed clients. No active legacy generic database-query path found. Database agent policy is canonical in access. Artifact, machine and Deployment authorization own different grants. Retained provider adapters expose connection placement as their own role. |
| Native row/console/paging/edit, parser, result failures, catalogue, size | `packages/databases` owns shared SQL intent and envelope. Tested PostgreSQL, MySQL and SQLite branches use engine SQL and native driver types. Shared receipts/operation results use one Action contract. Selected MySQL estimate SQL and decoder share one projection. |
| Local/deployed ingress, retained raw evidence, issue lifecycle and event transport | One receiver, ingestion serialization and retention. Partitions and app-vs-wire correlation distinguish source. Triage stores Account issue lifecycle plus summary. Collector stores raw occurrences. AE supplies armed source routing and delivery identity. Hosted SQLite/ClickHouse analytics engines implement a separate storage contract through one AnalyticsStore. |
| Workbench editor, rails, projections, collection and widget controls | Active editor commit cadence is the shared editor's; Console flushes it. Resource demand behind each rail/read is selected and cancellable. Navigation and filters use the addressed owner. Collection and Widget actions are shared host surfaces. The selected insight detail duplicate is C5. |
| Cross-owned items with a red | P5/P6 collector capability-only input previously selected the wrong Project default. Current `resolveTelemetryCollectorSelectionV1` retains an existing assignment before first-time preselection. O-DEPLOY holds the capability-only follow-up with FA-P5P6’s selector RED. C4, C6, C8 and C9 stay with their existing owners. |

## Mechanism audit

The source inventory covers the DBW plugin, Telemetry plugin, engines and database-protocol, with shared settings, Action/SDK and UI host owners traced for their consumed policies. Literal searches returned 279 candidate locations and 123 numeric/bound matches, with overlap. Integer formatting, CSS footprint calculations, SQL presence checks, prepared-parameter counts and query statistics match the searches without adding runtime limits. [Candidate sites](../../../tmp/FA-CROSS/mechanism-candidates.txt) · [Bounds](../../../tmp/FA-CROSS/mechanism-bounds.txt) · [Timers and constants](../../../tmp/FA-CROSS/mechanism-constants.txt)

| Owner and mechanism | Boundary, reason and outcome |
| --- | --- |
| Workbench rail · `WorkbenchRail.tsx:442` | One 250 ms search debounce. Recorded 14 → 1 RPC/SQL on 14 keystrokes, superseded search cancelled, 100.6 → 3.0 ms invocation work. Selected paging stays immediate. [Measured lane](DBW-PERF-R3-FIX-1201.md) |
| Activity · `apps/ui/sources/hooks/databases/activityController.ts` · shared `PresentedAutoRefresh` | D21 sets 5,000 ms default, person-configurable and zero for manual refresh. Int32 maximum is the platform timer boundary. Only an online presented panel schedules. Collapse retires the demand. Selected Cancel uses actual statement custody. |
| Console, data and Workbench UI | Shared editor cadence commits the draft once; Console uses the same flush on Run/detach. Mounted resource leases/watch and held pages scope cache to demand (R4/R5). `targetIdentity.ts` keys cached target operands to placement. Last Look is a device-local user baseline. Submitted batch/receipt retains the exact reviewed Apply. Grid 20/40-character thresholds and quick preview shape presentation. Selected full reads/export retain bytes. |
| Engine connections and estimates | Connection lifetime, cancellation and configured query timeout belong to driver/operation. No connection pool, auto retry or competing deadline in DBW. MySQL's statement-local `lock_wait_timeout=1` is the native minimum, after a real metadata-lock stall. A locked selected table remains available without fabricated estimates. `LIMIT 1` existence/key probes answer a boolean or choose the requested latest row. [Native evidence](DBW-REVIEW-A-FIXES-1130.md) |
| Page and response sizing · `resultEnvelope.ts` · engine operations / stats · SDK/Protocol contracts | Action envelope enforces encoded response bytes and supplies continuations. Engine and stats queries use requested rows+1 or offset/lookahead for `hasMore` and measured query demand. One-row/cell/statement detail fetches the addressed item. Read-only and engine capability gates follow managed credentials/native support. No second UI byte limit on database results. |
| OTLP ingest · `otlp/{types,receiver}.ts` · `store/ingest.ts` | P6 M6 uses 64 MiB request memory bound on both compressed and decoded bytes. Storage accepts one authenticated writer. Nonblocking wire relay buffers at most one next batch under the same byte bound. Overflow is visible coverage loss. Collector 503/507 describe transient/storage failure and next batch reattempts. Status keeps the observed gap. No local autonomous retry schedule. |
| Capture store · `store/{capture,writeRows,worktrees,costs,metrics}.ts` | R21/R23 use policy-retained data and Host per-statement byte/row allocation. Writes and affected-row deletes are chunked. UI/store readers cursor-page bounded host results, and group/fan-out reads advance by ordered identities. Oversize stored projections expose truncation. Metric bucket count addresses a requested time window and uses prewindow baseline. Local cost catalog is demand-loaded and refreshed by its owner. |
| Exceptions and findings · `exceptions/{actions,issueWriter}.ts` · `telemetry/{databaseFindings,productionFindingObserver}.ts` | Issue list/occurrence and replay walk retained pages. Occurrence list uses 25 per demand, with older pages preserved; 7-day × 2-hour trend is 84 of the Host's 100-bucket limit. Exact issue state is serialized. Revision conflict gets one re-read/recompute around a competing write, keeping typed persistent conflict. Account-row snapshot is scoped to the current observer. Armed findings use stable AE occurrence identity and checkpointing to prevent double delivery. Host-limited pages advance after settlement or push wake. `retryAt` is null. Data for unopened details and stacks stays on the collector. |
| Resource timing and widgets | Telemetry request default 24h and widget/health/key-flow ranges bound displayed evidence, without imposing storage retention. Widget layout footprints bound rows visible in the card. Source reads page or drill down. Monitoring start/cadence, timeout and one-shot scheduled regression use the shared saved-check and Workflow owners (P7). Zero new DBW interval. |
| Feature, admission and availability gates | R22/R27 workspace Capture and deployed Telemetry placement, exact listen token + Home admission, P3 subject policy, engine/Stats/dialect availability, Exceptions/Metrics opt-in and installed targeted contributions. Authenticated requests and present-user approvals use their existing owner; UI renders typed availability. Selected read and next request are recovery, with Replay of original approval context. |
| Adjacent Native Analytics · `analytics/{ingressBudget,sqliteStore,clickhouseStore}.ts` | Hosted SQL owns hosted metering. Self-host quotas and rate windows enforce public-ingress memory/disk/CPU boundaries. 429 exposes retry timing. Per-IP state is LRU-capped. Client/browser library cache header is 1h for its public static payload. User query pagination/events export preserve retained data. Live feed's 6 recent events, limit+offset and 1-row lookahead belong to the Analytics view contract. Numeric defaults at C7 need Lane 8's evidence. Admission commit `17e13cdb7c6` records the abuse contract. The hosted benchmark considers distinct tenant caps. [Hosted benchmark](../../2026-12-02-native-analytics/HOSTED-CLICKHOUSE-BENCHMARK.md) |

## Validation and residuals

- Current source Action owner tests passed 13 Workbench and 9 Telemetry. The source loader resolved 161 declaration entries from actual manifests and the built-in policy owner. Website JS syntax passed and the bundled Databases, Telemetry and Deployments modules imported with 14, 10 and 9 sections. Both pre/post docs checks report the same five generated reference failures: plugin availability, server configuration, bundled plugins, SDK API surface generator and host Actions. No DBW content violations were reported. [Workbench](../../../tmp/FA-CROSS/workbench-actions.log) · [Telemetry](../../../tmp/FA-CROSS/telemetry-actions.log) · [Docs check](../../../tmp/FA-CROSS/docs-content.log)
- **Net mechanism delta** +0 / −0 timers, limits, retries, states, gates or error codes from this lane. Content-only changes needed no runtime RED → GREEN. C4 and C8 stay with Actions transport. C5 and C6 have designated source owners. C7 needs Lane 8’s evidence and C9 still needs transport validation or a ruling. The log policy comparison is with FA-P5P6. The audit wave did not rerun every Action in a loaded signed Session. Slopo remained unrun and the manual sweep was accepted. No QA bed reload, generated source changes, or whole-app typecheck was used.

<details>
<summary>Exact Action IDs, agent approval defaults, declared reachability and placement</summary>

| Action ID | Agent approval default | Agent declared | MCP declared | Execution placement |
| --- | --- | --- | --- | --- |
| `happier.database/actions/rows/export` | Direct | true | true | daemon |
| `happier.database/actions/rows/export-download` | Person only | false | false | daemon |
| `happier.database/actions/targets/list` | Direct | true | true | daemon |
| `happier.database/actions/targets/connect` | Ask | true | true | daemon |
| `happier.database/actions/targets/forget` | Ask | true | true | daemon |
| `happier.database/actions/describe` | Direct | true | true | daemon |
| `happier.database/actions/schemas/list` | Direct | true | true | daemon |
| `happier.database/actions/relations/list` | Direct | true | true | daemon |
| `happier.database/actions/structure/read` | Direct | true | true | daemon |
| `happier.database/actions/rows/read` | Direct | true | true | daemon |
| `happier.database/actions/cell/read` | Direct | true | true | daemon |
| `happier.database/actions/statement/run` | By input | true | true | daemon |
| `happier.database/actions/statement/explain` | By input | true | true | daemon |
| `happier.database/actions/edits/apply` | Ask | true | true | daemon |
| `happier.database/actions/stats/read` | Direct | true | true | daemon |
| `happier.database/actions/activity/cancel` | Ask | true | true | daemon |
| `happier.database/actions/stats/enable` | Ask | true | true | daemon |
| `happier.database/actions/insights/findings/list` | Direct | true | true | daemon |
| `happier.database/actions/insights/findings/read` | Direct | true | true | daemon |
| `happier.database/actions/insights/sources/read` | Direct | true | false | daemon |
| `happier.database/actions/insights/findings/dismiss` | Ask | true | false | daemon |
| `happier.database/actions/insights/brief/build` | Direct | true | true | daemon |
| `happier.database/actions/access/read` | Direct | true | true | daemon |
| `happier.database/actions/access/set` | Ask | true | true | daemon |
| `happier.database/actions/read-access/attach` | Ask | true | true | daemon |
| `happier.database/actions/read-access/create` | By input | true | true | daemon |
| `happier.database/actions/ui/open` | Direct | true | true | client |
| `happier.database/actions/ui/navigate` | Direct | true | true | client |
| `happier.database/actions/ui/draft/read` | Direct | true | true | client |
| `happier.database/actions/ui/history/clear` | Ask | true | true | client |
| `happier.database/actions/insights/observation/setup` | Direct | true | true | daemon |
| `happier.telemetry/actions/capture/costs/read` | Direct | true | true | daemon |
| `happier.telemetry/actions/capture/status` | Direct | true | true | daemon |
| `happier.telemetry/actions/capture/queries/list` | Direct | true | true | daemon |
| `happier.telemetry/actions/capture/query/get` | Direct | true | true | daemon |
| `happier.telemetry/actions/capture/traces/list` | Direct | true | true | daemon |
| `happier.telemetry/actions/capture/trace/get` | Direct | true | true | daemon |
| `happier.telemetry/actions/capture/logs/list` | Direct | true | true | daemon |
| `happier.telemetry/actions/capture/endpoints/list` | Direct | true | true | daemon |
| `happier.telemetry/actions/capture/clear` | Ask | true | true | daemon |
| `happier.telemetry/actions/capture/configure` | By input | true | true | daemon |
| `happier.telemetry/actions/events/web-vitals` | Direct | true | true | daemon |
| `happier.telemetry/actions/events/referral-channels` | Direct | true | true | daemon |
| `happier.telemetry/actions/events/names/list` | Direct | true | true | daemon |
| `happier.telemetry/actions/events/properties/list` | Direct | true | true | daemon |
| `happier.telemetry/actions/events/trend` | Direct | true | true | daemon |
| `happier.telemetry/actions/events/breakdown` | Direct | true | true | daemon |
| `happier.telemetry/actions/events/retention` | Direct | true | true | daemon |
| `happier.telemetry/actions/events/live` | Direct | true | true | daemon |
| `happier.telemetry/actions/events/export` | Direct | true | true | daemon |
| `happier.telemetry/actions/events/delete-actor` | Ask | true | true | daemon |
| `happier.telemetry/actions/funnel/read` | Direct | true | true | daemon |
| `happier.telemetry/actions/funnel/set` | Ask | true | true | daemon |
| `happier.telemetry/actions/health/key-flow` | Direct | true | true | daemon |
| `happier.telemetry/actions/capture/metrics/read` | Direct | true | true | daemon |
| `happier.telemetry/actions/capture/regressions/compare` | Direct | true | true | daemon |
| `happier.telemetry/actions/capture/regressions/schedule` | Direct | true | true | daemon |
| `happier.telemetry/actions/capture/exceptions/occurrences/read` | Direct | true | true | daemon |
| `happier.telemetry/actions/capture/exceptions/issues/transition` | Ask | true | true | daemon |
| `happier.telemetry/actions/capture/exceptions/issues/refresh` | Ask | true | true | daemon |
| `happier.telemetry/actions/exceptions/list-instances-v1` | Direct | true | true | account |
| `happier.telemetry/actions/exceptions/scan-v1` | Direct | true | true | account |
| `happier.telemetry/actions/exceptions/get-v1` | Direct | true | true | account |
| `happier.telemetry/actions/automation/setup-issue-transition-v1` | Direct | true | true | daemon |
| `happier.telemetry/actions/production-finding-observed/setup` | Direct | true | true | daemon |
| `happier.machine.services/actions/health/uptime-kuma` | Direct | true | true | daemon |
| `happier.machine.services/actions/health/uptime-kuma/receive` | Person only | false | false | daemon |
| `happier.machine.services/actions/health/gatus` | Direct | true | true | daemon |
| `happier.machine.services/actions/health/gatus/receive` | Person only | false | false | daemon |
| `happier.machine.services/actions/health/kinds` | Direct | true | true | daemon |
| `happier.machine.services/actions/health/source` | Direct | true | true | daemon |
| `happier.machine.services/actions/health/results` | Direct | true | true | account |
| `happier.machine.services/actions/health/remove` | Ask | true | true | daemon |
| `happier.machine.services/actions/health/http` | Direct | true | true | daemon |
| `happier.machine.services/actions/health/certificate` | Direct | true | true | daemon |
| `happier.machine.services/actions/health/tcp` | Direct | true | true | daemon |
| `happier.machine.services/actions/health/dns` | Direct | true | true | daemon |
| `happier.machine.services/actions/health/heartbeat` | Direct | true | true | daemon |
| `happier.machine.services/actions/health/open-setup` | Direct | true | false | client |
| `happier.machine.services/actions/health/setup` | Direct | true | true | daemon |
| `happier.machine.services/actions/health/heartbeat/manage` | By input | true | true | daemon |
| `ui.current_context.read` | Direct | true | true | Built-in |
| `files.save` | Direct | true | true | Built-in |
| `session.input.handoff` | Direct | true | true | Built-in |
| `action.operations.cancel` | Ask | true | true | Built-in |
| `action.operations.get` | Direct | true | true | Built-in |
| `settings.get` | Direct | true | true | Built-in |
| `settings.set` | Ask | true | true | Built-in |
| `settings.reset` | Ask | true | true | Built-in |
| `plugins.settings.get` | Direct | true | true | Built-in |
| `plugins.settings.set` | Ask | true | true | Built-in |
| `plugins.settings.reset` | Ask | true | true | Built-in |
| `deployments.data.page` | Direct | true | true | Built-in |
| `deployments.data.size` | Direct | true | true | Built-in |
| `deployments.environments.get` | Direct | true | true | Built-in |
| `deployments.environments.update` | Ask | true | true | Built-in |
| `secrets.create` | Ask | true | true | Built-in |
| `deployments.bindings.set` | Ask | true | true | Built-in |
| `deployments.backups.run` | Ask | true | true | Built-in |
| `deployments.backups.history` | Direct | true | true | Built-in |
| `deployments.backups.verify` | Direct | true | true | Built-in |
| `deployments.backups.restore` | Ask | true | true | Built-in |
| `deployments.backups.configure` | Ask | true | true | Built-in |
| `deployments.backups.prune` | Ask | true | true | Built-in |
| `deployments.templates.instantiate` | Ask | true | true | Built-in |
| `deployments.targets.link` | Ask | true | true | Built-in |
| `deployments.observation.get` | Direct | true | true | Built-in |
| `links.openExternal` | Ask | true | true | Built-in |
| `machines.services.list` | Direct | true | true | Built-in |
| `workflow.definition.create` | Direct | true | true | Built-in |
| `workflow.definition.update` | Direct | true | true | Built-in |
| `workflow.run.start` | Direct | true | true | Built-in |
| `workflow.run.wait` | Direct | true | true | Built-in |
| `artifact.access.grants.list` | Direct | true | true | Built-in |
| `artifact.access.grants.set` | Ask | true | true | Built-in |
| `artifact.access.grants.remove` | Ask | true | true | Built-in |
| `deployments.teardown` | Ask | true | true | Built-in |
| `workflow.starters.resolve` | Direct | true | true | Built-in |
| `workflow.trigger.list` | Direct | true | true | Built-in |
| `workflow.trigger.add` | Ask | true | true | Built-in |
| `workflow.trigger.update` | Ask | true | true | Built-in |
| `workflow.trigger.remove` | Ask | true | true | Built-in |
| `workflow.trigger.run_now` | Ask | true | true | Built-in |
| `localServices.inventory.list` | Direct | true | true | Built-in |
| `localServices.inventory.refresh` | Direct | true | true | Built-in |
| `localServices.launcher.start` | Ask | true | true | Built-in |
| `localServices.actions.stopManaged` | Ask | true | true | Built-in |
| `localServices.actions.restartManaged` | Ask | true | true | Built-in |
| `localServices.actions.forget` | Direct | true | true | Built-in |
| `localServices.actions.terminateDetected` | Ask | true | true | Built-in |
| `localServices.actions.openPreview` | Direct | true | true | Built-in |
| `localServices.actions.copyUrl` | Direct | true | true | Built-in |
| `session.terminals.open` | Direct | true | true | Built-in |
| `machines.services.logs.read` | Direct | true | true | Built-in |
| `localServices.launcher.history.clear` | Direct | true | true | Built-in |
| `machines.roles.set` | Ask | true | true | Built-in |
| `deployments.environments.telemetry.set` | Ask | true | true | Built-in |
| `deployments.deploy` | Ask | true | true | Built-in |
| `usage.prices.refresh` | Direct | true | true | Built-in |
| `widgets.item.add` | Ask | true | true | Built-in |
| `widgets.item.remove` | Ask | true | true | Built-in |
| `widgets.item.move` | Ask | true | true | Built-in |
| `widgets.item.rename` | Ask | true | true | Built-in |
| `widgets.item.size.set` | Ask | true | true | Built-in |
| `widgets.item.frame.set` | Ask | true | true | Built-in |
| `widgets.item.inputs.get` | Direct | true | true | Built-in |
| `widgets.item.inputs.set` | Ask | true | true | Built-in |
| `widgets.item.inputs.reset` | Ask | true | true | Built-in |
| `widgets.item.refresh` | Direct | true | true | Built-in |
| `widgets.group.create` | Ask | true | true | Built-in |
| `widgets.group.add` | Ask | true | true | Built-in |
| `widgets.group.ungroup` | Ask | true | true | Built-in |
| `widgets.group.set` | Ask | true | true | Built-in |
| `widgets.group.inputs.set` | Ask | true | true | Built-in |
| `widgets.area.layout.create` | Ask | true | true | Built-in |
| `widgets.area.layout.rename` | Ask | true | true | Built-in |
| `widgets.area.layout.delete` | Ask | true | true | Built-in |
| `widgets.area.layout.reorder` | Ask | true | true | Built-in |
| `widgets.area.layout.reset` | Ask | true | true | Built-in |
| `widgets.area.layout.undo` | Ask | true | true | Built-in |
| `widgets.catalog.list` | Direct | true | true | Built-in |

</details>
