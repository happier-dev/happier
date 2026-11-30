# Five Monitoring rows verified on retained Cut 62 evidence

| Row | Verdict | Evidence |
| --- | --- | --- |
| R213 | Verified | On nl1 keyless Cut 62 `58f3bad16830`, the setup started with all three capabilities Off. Both reviewed saves returned domain success with `redeploy_required` and closed the sheet. Real SDK traffic drove Waiting for traffic → Receiving. Stopping the collector exposed Unavailable in Metrics. Restart recovered the same selected draft, and turning one capability off preserved the other choices. The confirmation owner suite passed 13/13. [Runtime](../../../tmp/DBW-P7-MONITORING-1129/keyless-entry-cut62.log) · [Mounted replay](../../../tmp/DBW-P7-MONITORING-1129/readiness-cut62-confirmed.log#L26) · [Capability readback](../../../tmp/DBW-P7-MONITORING-1129/readiness-cut62-confirmed.log#L416) · [Owner suite](../../../tmp/DBW-P7-MONITORING-1129/confirmation-owner-local.log) |
| R248 | Verified | At 1440 and 390 in light and dark, keyboard focus had a visible 2 px outline on the populated Services row and returned to the same row after Back. [Four focus observations](../../../tmp/DBW-P7-MONITORING-1129/visual-cut62-retry.log#L64) |
| Q075 | Verified | Both themes retained Requests = 1 through 1440 → 390 → 1440, with two phone facts. Selecting an Environment and returning restored the exact row at both widths. [Light and dark replay](../../../tmp/DBW-P7-MONITORING-1129/visual-cut62-retry.log#L57) |
| Q076 | Verified | At text scale 6 in both themes and widths, keyboard interaction exposed the full byline with p95 4,750 ms, Telemetry, the time window, the producer and partial coverage. Back restored focus. [Large-text and keyboard observations](../../../tmp/DBW-P7-MONITORING-1129/visual-cut62-retry.log#L66) |
| Q079 | Verified | Mounted COMPETITOR Cut 62 on nl1 processed real OTLP for 100 Environment identities, 1,000 series and 4,000 points across three collectors. One changed selected write moved Requests from 40 to 50 and produced one publication and one delivery. Hide Requests released the native watch, then an accepted selected write produced zero Requests publications or deliveries. The mounted Vitest case passed 1/1. [Population](../../../tmp/DBW-P7-MONITORING-1129/q079-cut62-resume.log#L622) · [Mounted counts](../../../tmp/DBW-P7-MONITORING-1129/q079-cut62-resume.log#L729) · [Release and terminal result](../../../tmp/DBW-P7-MONITORING-1129/q079-cut62-resume.log#L756) |
| R238 | Blocked | Cut 67 `b5c15069ebb` contains `292666bbbfc` and `e5db8d6bf55`. The offline argument dry-run and the two focused fixture checks passed. The inherited launcher constructs a present-user confirmation and automatically approves the fixture's deploy operations. Automatic review rejected the proposed launcher change to execute under automation authority. The carrying journey needs the authorized owner at the confirmation boundary and a launcher that covers all six legs and PROGRAM §9 on the same fixture. [Dry-run](../../../tmp/DBW-P7-MONITORING-R3-1130/arguments-offline.log) · [Prior boundary](DBW-R238-FIXTURE-1130.md) |
| R255 | Pending live replay | Cut 67 contains `fbbd67fe2cf`. The Telemetry owner recorded passing focused and package checks. The carrying replay needs to observe the selected trace and Waterfall across resize, fetch an older page from the list, and verify the metric-specific Result and singular Check text. [Fix and checks](DBW-TELEMETRY-FIX-1130.md) · [Cut 65 baseline](DBW-VISUAL-CUT65-1130.md) |

The first five verdicts reuse the passing runs recorded on HEAD in `987540f07d0`. The visual replay mounted `index-4411cb2a46d8e7bb6654fb033b98d961.js` from the nl1 keyless bed. [Prior lane](DBW-P7-MONITORING-1129.md) · [Visual runtime](../../../tmp/DBW-P7-MONITORING-1129/visual-cut62-retry.log#L26)

## Q079 per operation

| Operation | Mounted App and collector | Separate native collector run |
| --- | --- | --- |
| Role idle | | One assignment read per collector. Zero workload reads, admissions or publications. |
| Read selected projection | | With either 1 or 100 Environments, 5 series, 20 projected rows and 21 SQL statements. |
| Mount selected Requests | 30 mounted cells. The run counted 287 HTTP requests, 15 resource calls, 15 browser follow calls and nine selected collector subjects through the mounted portion. | One selected admission and workload read. Value 40. |
| Unrelated write | Zero selected publications. | Zero added reads, admissions or publications. |
| Changed selected write | One selected publication, one delivered invalidation, value 40 → 50. | One added read and publication. Zero added admissions. |
| Equal selected write | Zero selected publications. | Zero added reads, admissions or publications. |
| Hide Requests, then one accepted selected write | Zero active Requests watches, zero Requests publications and deliveries in the 1.5 s observation, one byline watch still active. | Zero added reads, admissions or publications after closing demand. |

[Mounted census](../../../tmp/DBW-P7-MONITORING-1129/q079-cut62-resume.log#L644) · [Native counts](../../../tmp/DBW-ACCEPT-QA-1127/telemetry/native-scale-r4.log#L2)

## Residual risk

Q079's Vitest result and private cleanup completed before an outer shell parse error. Some browser follow acknowledgments also reported `RPC_OUTCOME_UNKNOWN` and `invalid_encrypted_envelope`. The measured Requests watch release and delivery assertions passed. The window bounds the zero-delivery observation, and the native comparison supplies the separate idle and query-count evidence. [Raw mounted log](../../../tmp/DBW-P7-MONITORING-1129/q079-cut62-resume.log#L725)
