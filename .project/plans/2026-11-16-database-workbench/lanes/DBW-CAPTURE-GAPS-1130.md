**VERDICT · Reproduced the one-of-three Capture result at the recorder's approved write bound. Queries now shows that gap. Activity keeps the wait reason in its 390px row.**

Code commit `6992122a2fc`. One ASK posted to [DBW ORCH](../../2026-10-26-implementation/BOARD.md) for the next loaded visual pass.

### Capture

- **Observed on cuts 64c and 65.** The dev-server request sends two sequential parameterized PostgreSQL statements using extended protocol, then a simple aggregate. Queries retained the ID statement and the Traces surface showed 460 missed events. See the [64c report](DBW-VISUAL-FINAL-64C-1130.md#other-findings-routed-not-fixed) and [cut 65 frames](../../../tmp/DBW-VISUAL-CUT65-1130/frames/queries/).
- **Reproduced with native PostgreSQL 16.15.** Ran the fixture's three statement shapes with node-postgres through the local relay, wire parser, recorder, real SQLite persistence, and the admitted selected-database Queries Resource. Holding the first SQLite commit let all three SQL calls succeed. The store and Resource contained one ID query, and the Resource reported two missed observations with `store_busy`. With the write available, the same three calls produced three distinct Resource rows with zero gaps. This isolates the reproduced loss before persistence and rules out wire parsing, fingerprint grouping, paging and Resource filtering in this replay. [Run log](../../../tmp/DBW-CAPTURE-GAPS-1130/native-verified.log) · [recipe](../../../tmp/DBW-CAPTURE-GAPS-1130/run-native.sh) · [assertions](../../../tmp/DBW-CAPTURE-GAPS-1130/native-replay.mjs)
- **Approved bound.** The [P5 capture contract](../P5-local-capture.md#3-accepted-imperfections) permits one outstanding batch to bound recorder memory and keep PostgreSQL forwarding independent of storage. [Capture ingest](../../../../packages/plugins/telemetry/src/store/ingest.ts#L72) counts additional observations as `store_busy` until the write settles. A later observation can be retained. Discarded observations cannot be replayed from the count. The historical 460 was a Worktree-wide count of missed Capture observations, which can include wire and application events. Only the latest reason can be surfaced and the discarded rows carry no identifying record. The cause mix and the exact two events in the original cut cannot be recovered from the retained evidence.
- **Fix.** The all-retained Queries Resource now attaches the same owner-produced coverage carried by rolling snapshots. Its existing watch already signals a coverage change. Queries displays the Worktree-wide count and explains a latest `store_busy` gap while keeping retained rows and paging available. Local OTLP stays on its existing source identity and does not backfill selected-database attribution. The published Database Workbench guide explains the count and forwarding behavior. The Databases showcase describes the same feature.

### Activity at 390px

The shared Collection's compact byline starts with Activity's existing wait reason for waiting sessions. It shows the relation when the observation identifies it and uses the existing session/lock description otherwise. A waiting row retains any existing blocking count and SQL. The table continues to use its Waiting on field. A mounted 390px test verifies visible relation text, accessible row wording, and the waiting/idle counts while the catalog read is pending.

### Verification

- Telemetry Resource RED failed on missing coverage. GREEN passed 15/15 across Resource and wire-proxy suites, including loss-only invalidation with the same retained row. Telemetry and Workbench package typechecks reported zero diagnostics. Telemetry's changed module imported directly.
- Activity RED failed on all three wait cases. GREEN 104/104 across Insights and Workbench surfaces, including the complete, instrumentation-disabled and visibility-restricted waiter cases, manual refresh and the shared Connections metric. The mounted Queries test saw the gap and retained rows, then exercised the pushed row and cursor paging. Earlier local attempts failed on that test’s existing pushed-row assertion. The [final local run](../../../tmp/DBW-CAPTURE-GAPS-1130/ui-settled.log) passed the whole case.
- Docs content validation reported two stale generated pages for SDK API surface and plugin host Actions. The changed guide introduced no reported content error.

Net delta: +1 existing optional snapshot field populated, +1 Queries warning, +1 wait phrase in the compact byline using the existing reason. Zero new checks at capture admission, stores, budgets, timers, retries, reason codes or persisted fields.

### Residual verification

The cut 65 fixture is stopped. The changed Queries message and Activity byline need a loaded 390px browser pass on the next cut. The [64c](DBW-VISUAL-FINAL-64C-1130.md) and [65](DBW-VISUAL-CUT65-1130.md) Queries and Activity captures predate these fixes.
