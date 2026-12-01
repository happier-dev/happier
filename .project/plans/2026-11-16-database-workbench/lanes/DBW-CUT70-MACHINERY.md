**PARTIAL · DBW-CUT70-MACHINERY.** Cut 70 on nl3 reproduced the Insights Tables boundary error in native PostgreSQL. F1 corrected the boundary on the same 150-table fixture. The exclusive Cut 70 PostgreSQL Home and source daemon loaded successfully. Full machinery and mounted replay evidence is tracked below.

# Cut 70 machinery replay

| Item | Verdict | Evidence |
| --- | --- | --- |
| 1 · Ten operations | Native source evidence for operations 1–6. Composed replay incomplete. | Exact source drivers went 28/28 across PostgreSQL, MySQL and SQLite with the recreated R2 rows. Catalogue open and reads, structure, edits, Console read and PG write, and supported Insights Stats passed. The earlier smaller R3 fixtures lacked the R2 tables or columns. The exact R2 workspace and Account had been retired. The replacement reached one active Machine, and `projects.open` queued a present-user approval. Cut 70 cannot complete it through the mounted UI. [Native driver measurements](../../../tmp/DBW-CUT70-MACHINERY/native-operations-2.out) |
| 1 · Capture wire | Native source evidence | Exact Cut 70 PostgreSQL proxy, normalizer, capture runtime and daemon SQLite host retained 1,000 of 1,000 wire queries in both runs. The stable worker observed 1,638–1,666 SQLite calls and 468–476 quota PRAGMAs over 637–660 ms. R2 observed 6,035 calls and 4,020–4,034 quota PRAGMAs on its live fixture. [Trace](../../../tmp/DBW-CUT70-MACHINERY/native-capture-3.out) |
| 1 · Collector | Native source evidence | The same worker and HTTP receiver accepted 50 spans, 20 metrics and 50 logs. Three HTTP 200 responses with zero rejected records, 42 SQLite calls including 27 INSERTs and six quota PRAGMAs, 48 ms. This isolated receiver had no automation evaluator. Home stored-definition reads are unmeasured. [Trace](../../../tmp/DBW-CUT70-MACHINERY/native-capture-3.out) |
| 1 · SQLite connection | Native source evidence | One SQLite worker for five reads. The cold open took 9,472 ms. No new esbuild zombie was observed after close. [Census](../../../tmp/DBW-CUT70-MACHINERY/worker-probe.out) |
| 1 · Daemon soak | **30-minute light-load soak completed.** Mixed-operation replay incomplete. | The same Cut 70 daemon stayed up. From minute 8 through minute 30, RSS was 827,280–828,628 KiB, PSS 742,893–744,284 KiB and FDs 47–48. It ended with 47 FDs. Paired heap and resident readings below. [Samples](../../../tmp/DBW-CUT70-MACHINERY/soak-resident.out) · [Heap type census](../../../tmp/DBW-CUT70-MACHINERY/soak-heap-types.json) |
| 2 · Workbench cold open | Waiting for Cut 70c PROVEN on nl3 | CDP capture prepared with per-request phase tags, sanitized async frames and session-keyed equality hashes for request IDs. [Recipe](../../../tmp/DBW-CUT70-MACHINERY/mounted.mjs) |
| 3 · Monitoring, Link, Ask + Replay | Waiting for Cut 70c PROVEN on nl3 | Check detail, Link read, Check now and scoped approval replay are pending. The R3 script lacks a dedicated Ask + Replay case. The R2 recipe supplies that case and its comparison. |
| 4 · Exceptions, StatementDetail and Capture page 2 | Waiting for Cut 70c PROVEN on nl3 | Exceptions requires the populated collector, separate declaration/data bytes, a cold cache-disabled navigation to first Collection query and sanitized CPU/asset timing. [Recipe](../../../tmp/DBW-CUT70-MACHINERY/cold-exceptions.mjs) |
| 5 · Insights Tables page boundary | **Native reproduction and fix pass.** Mounted replay pending | One owner SELECT per extracted page. Cut 70 returned 16,384 → 245,760 bytes across pages 1 and 2. F1 `b559639c88d` returned 16,384 → 16,384 bytes. Cut 70c contains F1. [Native PostgreSQL trace](../../../tmp/DBW-CUT70-MACHINERY/f1-native.jsonl) |

## Basis

- Cut 70 `ea1359d9dd8` was PROVEN on nl3 at 06:50 UTC. Claimed #237 heavy Slot #1 at 06:52 UTC. #237 was clear to reload at 08:02 UTC because this lane uses `agent-qa-dbw-cut70-machinery` and its own fixture.
- Cut 70 export smoke returned HTTP 200 for Home and 404 for the Monaco and pdf.js static assets. The known textarea fallback is owned by P03-GATES. The 07:55 UTC board directive parked browser work after the `isDemoRuntimeInstalled` ReferenceError on Cut 70 and 70b.
- Original remote activation did not supply the PostgreSQL URL during provisioning. The fixture shares no retained data with another stack. It migrated through the selected Cut 70 server's migration owner. The lane then activated its exact source runtime against that PostgreSQL Home.
- Only disposable fixture compute and data were used. The P03 HOLD was observed. No paid or pooled credits were used.

## Paired memory snapshots

| Boundary | RSS before / after, KiB | PSS before / after, KiB | V8 used heap before / after, bytes |
| --- | ---: | ---: | ---: |
| Start | 691,072 / 2,294,448 | 606,919 / 2,210,005 | 400,689,176 / 333,326,384 |
| End | 828,308 / 2,506,892 | 743,876 / 2,422,462 | 346,618,680 / 333,732,608 |

Observed post-snapshot V8 heap growth was 406,224 bytes, with a 388,701-byte increase in snapshot node self size. The start snapshot itself raised RSS by 1,603,376 KiB before the daemon settled. The later samples show a resident plateau, and the small heap change supplies no basis to assign a DBW retaining owner. The R2 replay used 182 mixed operations and ended with ~143 MB more daemon RSS and ~5 MB more post-GC heap. The Cut 70 run used the same loaded daemon for both snapshots under light activity while the composed UI path was parked.

## Residual risk

The native wire and worker runs omit composed Home admission and lifecycle cost. The light-load soak does not establish a DBW retaining owner or cover the original mixed Workbench/Capture workload. No mounted result on Cut 70c is claimed while its nl3 proof is pending.
