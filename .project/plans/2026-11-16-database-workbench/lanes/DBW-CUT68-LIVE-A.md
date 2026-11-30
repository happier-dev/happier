# DBW-CUT68-LIVE-A

**PARTIAL.** Row 1 is closed by the committed Capture replay. Rows 2–5 are blocked on lane-stack activation. The PostgreSQL replacement passed health and web boot with the requested Cut 68 export, then the placed-host migration preflight refused its database configuration. The lane stack never had loaded identities. The after-counts and functional observations below remain open.

| Brief row | Verdict | Evidence |
| --- | --- | --- |
| 1 · R161, R171, R179 | **VERIFIED by DBW-CAPTURE-LIVE-1130.** No duplicate replay required. | `c2f7d985659` closes all three on the nl1 production export. The raw replay confirms Show older 26 → 52 → 78, three statements, real overflow at 390, and Clear followed by a later statement. The lane verified the retained request and all 16 populated frames. [Closure](DBW-CAPTURE-LIVE-1130.md) · [Raw replay](../../../tmp/DBW-CAPTURE-LIVE-1130/fixed-joined.log#L17) |
| 2 · Machinery | **BLOCKED.** | The lane reached publication reuse and smoke, then the Home failed activation. The 1,000-query Capture census, zero-automation OTLP census, and SQLite worker lifecycle measurements need the loaded daemon. [Reload](../../../tmp/DBW-CUT68-LIVE-A/reload-pg.log#L1436) |
| 3 · UI and marked idle | **BLOCKED.** | The baseline CDP driver and marked idle window were prepared. There was no running lane stack for the single tab or correlated listener. The idle driver passed `node --check`. [Idle driver](../../../tmp/DBW-CUT68-LIVE-A/run-spa-mon-idle.mjs) · [Stack state](../../../tmp/DBW-CUT68-LIVE-A/after-pg.json) |
| 4 · Canary and normalized SQL | **BLOCKED.** | `efb0ad3d382` is carried. Add check → Save → one-sample Monitoring and `?::integer` in Capture and Statements await the loaded browser replay. [Prior Canary evidence](DBW-LAB-LOGIC-FIX-1130.md) |
| 5 · R058 / A5 | **BLOCKED.** | Cut 68 carries `6584d8817901`. `6322a1e7898` is on HEAD outside Cut 68. The revision-conflict recovery, same-role binding, and truthful copy await a carrying live run. [Owner RED and GREEN](DBW-READROLE-RECOVERY-1130.md) |

## Before → after

| Baseline measure | Before | Cut 68 after |
| --- | --- | --- |
| Capture ingest, 1,000 native queries | 6,035 SQLite statements, 4,020–4,034 quota PRAGMAs | Unmeasured |
| OTLP, 50 spans / 20 metrics / 50 logs, zero automations | 914 SQLite statements, 140 Home PostgreSQL statements, 8 stored-definition reads | Unmeasured |
| SQLite workers and post-close zombies | One worker per connection open, including separate write opens. +61 esbuild zombies over 61 SQLite cycles in the source-mode soak | Unmeasured |
| Console typing, 94 characters | 15,492 renders, 100 commits | Unmeasured |
| Workbench cold open | 2 read-batch, 2 exec-auth, 3,025 ms wall | Unmeasured |
| Activity cold chain | 2 HTTP + 1 WS RPC, depth 3, 1,331 ms wall | Unmeasured |
| Apply one cell | 8 HTTP + 5 WS RPC, depth 9, 6,262 ms wall | Unmeasured |
| StatementDetail / Explain composite | 20,335 renders, 35 commits for the measured baseline window | Unmeasured |
| 60 s idle, Workbench closed | 6,052 inventory watches, 3,029 previews, 330,576 renders, 32,950,970 bytes, 5 long tasks with 177 ms max | Unmeasured |

[Machinery baseline](DBW-LIVE-PROFILE-MACHINERY-1130.md) · [UI baseline](DBW-LIVE-PROFILE-UI-1130.md) · [Idle CDP](../../../tmp/DBW-LIVE-PROFILE-UI-1130/raw/12b-idle-60s-workbench-closed-clean.json)

## Activation and retirement

- The HOLD grep found the 16:28Z LIFT as the latest nl3 disk ruling. The host probe found 32,985,440,256 bytes free and 173 GiB available memory before reload. The first systemd unit failed to find Mutagen. The retry inherited PATH and reached the active SQLite producer lease. I stopped only the lane reload unit before trying the already-published PostgreSQL Home variant against a separate database in the lane-owned native fixture. [First reload](../../../tmp/DBW-CUT68-LIVE-A/reload.log) · [SQLite queue](../../../tmp/DBW-CUT68-LIVE-A/reload-r2.log) · [Second host probe](../../../tmp/DBW-CUT68-LIVE-A/pg-host-probe.log)
- The PostgreSQL unit used `KillMode=process`, requested `d0ffd683124e798cecb3fb16a1586b45f086e8d1`, and the smoke server served `index-c9c1946c39a0b0bb4abfa860f5bb2e3c.js`. The later terminal result was `NOT_READY`. The placed-host resolver keeps the database URL in the server host's environment. The fresh reload needs a supported host-local database authority or the SQLite producer to finish. [Web smoke](../../../tmp/DBW-CUT68-LIVE-A/reload-pg.log#L1320) · [Preflight refusal](../../../tmp/DBW-CUT68-LIVE-A/reload-pg.log#L1436) · [Stack owner](../../../../apps/stack/scripts/utils/dev_targets/server_environment.mjs#L98)
- FIN released #333 at 19:25Z and P03-RESOURCE-FIX armed the paired FIN profile at 19:26Z. The Workbench driver records `dbw-cut68-workbench-closed-start` and `dbw-cut68-workbench-closed-end` in UTC and renderer time, with the RPC, render, byte and long-task census in the same window. No marks were emitted. [Board](../../2026-10-26-implementation/BOARD.md) · [Marked driver](../../../tmp/DBW-CUT68-LIVE-A/run-spa-mon-idle.mjs)
- Systemic renewed the nl3 disk HOLD at 19:29Z. A new lane reload needs the HOLD lifted first.
- No QA Account or tab was created. Both lane reload units are inactive. The owned container, fixture directory and controller database credential were removed. The lane's Stack registration is retained and stopped. [Retirement](../../../tmp/DBW-CUT68-LIVE-A/retirement.log)

**Residual risk.** The server and web smoke reached the requested bytes without proving the loaded Home or daemon. Rows 2–5 need the owned stack READY with selected and loaded identities, a signed single-tab fixture, and a quiet marked idle window. A5's F1 refinement also needs a build carrying `6322a1e7898`. No product defect was established by the blocked Workbench journeys, so this lane has no product RED → GREEN result.
