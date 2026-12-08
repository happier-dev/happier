**PARTIAL.** On PROVEN Cut 72b, R035 passed mounted Worktree PostgreSQL, native cell readback, Capture, and reviewed Investigate Send with a durable operation and one committed Session. The joined repair, Stats and deployed Agent proof remain open. R4 flow (c) passed its one-click draft and count replay.

# DBW-CUT72-LEG-A

| Row | Verdict | Evidence |
|---|---|---|
| R035 · Worktree PostgreSQL and Capture | Passed on Cut 72b | Mounted Start, sentinel, Structure, Explain, SELECT and two Review/Apply cell edits passed. Native PostgreSQL confirmed both edits. Capture retained two exact requests with three repeated queries apiece. [Mounted replay](../../../tmp/DBW-CUT72-LEG-A/replay-recovery.log#L17) · [Capture census](../../../tmp/DBW-CUT72-LEG-A/replay-recovery.log#L36) |
| R035 · Investigate Send, launch and review | Passed on the Services trace path | The mounted Create session review preceded one committed Session. Signed operation readback ties request `new-session-attempt-d5155f76-6545-40bb-b3b8-4f071ecd9a4b` and operation `4e74620c-ecd3-4b61-83e2-d9733d3434b9` to `cmx57swyq00hg2wm6svj93vxr`. The two submit responses shared the request ID. The owner derives creation key `manual:<attemptId>`. [Mounted review and receipt](../../../tmp/DBW-CUT72-LEG-A/replay-recovery.log#L59) · [Signed terminal receipt](../../../tmp/DBW-CUT72-LEG-A/operation-readback.log#L3) |
| R035 · Workbench automatic Session open | Open | Services trace Send recovered through the exact Session link. The Workbench finder retry timed out on the Services route before sending from Workbench. Auto-open in the cut requires attached forge evidence and an exact placement with directory. Services trace supplies an empty placement seed. [Workbench retry](../../../tmp/DBW-CUT72-LEG-A/replay-finding.log#L50) |
| R035 · Distinct tool review and 3→1 repair | Partial | The exact committed Session exposed a distinct Bash request `call_01a233884336769d86afe0ae08824804`. The lane pressed mounted Cancel for an out-of-scope command. The first observer then failed on an outdated footer selector. The retry used current controls and ended with no pending repair permission or fixture edit. Its transcript contained a tool call outside the DBW Action family and no Stats Action. Affirmative exact-tool approval and 3→1 readback remain open. [Mounted tool decision](../../../tmp/DBW-CUT72-LEG-A/mounted-tool-review.log) · [Repair retry](../../../tmp/DBW-CUT72-LEG-A/replay-finding.log#L79) |
| R035 · Stats and deployed authority in the same Session | Open | The joined run stopped at repair. An independent brokered Session reached an own-server PostgreSQL environment configured for Agent Read. The archive contained a matching read Action ID and a tool result. Typed PostgreSQL success and sentinel readback were unverified. The runner stopped before the write. [Independent follow-through](../../../tmp/DBW-CUT72-LEG-A/replay-deployed.log#L14) · [Sanitized transcript](../../../tmp/DBW-CUT72-LEG-A/agent-event-shape.log) |
| R4 · Flow (c) | Passed | C0 and C2 measured on the production export. C2 opened an editable draft with attached finding evidence in one click. [Validated counts](../../../tmp/DBW-CUT72-LEG-A/r4-validated.jsonl) · [Mounted replay](../../../tmp/DBW-CUT72-LEG-A/r4-mounted.log) |

## Loaded basis

Systemic declared `3538d50c0ebf33146d4c720ba27c2ae310380de5` PROVEN on nl1 at 21:07 UTC after UI SYSTEM’s 21:06 Session-open smoke. Live checks used `agent-qa-keyless-bed` on nl1, server build `a61095a99cc45289`, bed daemon selection `802301974d489fd7`, and the signing fixture’s daemon from the same Cut 72b bundle. The browser loaded `index-a486c3d005a795c4da2b6fecc2c06b81.js`. The functional replay used a disposable E2EE Account and a broker-only F18 Muse entitlement with zero paid or pooled credits. [Board proof](../../2026-10-26-implementation/BOARD.md) · [Cut ancestry](../../../tmp/DBW-CUT72-LEG-A/commit-ancestry.log) · [Mounted identity](../../../tmp/DBW-CUT72-LEG-A/replay-recovery.log#L5)

The auto-open predicate is at `apps/ui/sources/sync/ops/actions/sessionAuthoringOpenAction.ts:106` at the cut. The Services trace seed is at `apps/ui/sources/components/projects/deployments/useDeploymentTelemetryBrief.ts:35`. The Workbench finding builds an exact Worktree seed in `packages/plugins/database-workbench/src/ui/surface/insights/FindingBrief.tsx:123`. The Workbench Send result is still live evidence owed.

## R4 flow (c)

Mounted at 1440 × 950 on the nl1 production export with a disposable Plain Account, matching the R4 fixture. Six workload requests produced the 72-call finding. One click opened an editable draft with attached finding evidence. The count window stopped at the draft and its settle, before Send.

| Window | Clicks | HTTP total / Home | WS RPCs | Brief builds | Describe sent / ACK | React renders | Long tasks / max |
|---|---:|---:|---:|---:|---:|---:|---:|
| Cut 72b C0 · Capture Queries and detail | 2 | 6 / 5 | 3 | 0 | 0 / 0 | 9,677 | 4 / 225 ms |
| Original C1 + C2 · finding to draft | 2 | 23 / 18 | 32 | 1 | 26 / 26 | 10,077 | 8 / 474 ms |
| Cut 72b C2 · finding to draft | 1 | 41 / 38 | 30 | 1 | 24 / 24 | 9,203 | 7 / 589 ms |

Cut 72b recorded 1,603.1 ms from first click to visible Composer. The original observation was 2,824.4 ms with a deliberate one-second interstage settle. Treat the request counts as observed and the timing as two single runs. Home API traffic increased by 20 requests. All 24 Describe requests were distinct and attributed to the same finding window. The optional Inspect Request link was absent in C0, consistent with the earlier fixture. See `.project/tmp/DBW-CUT72-LEG-A/r4-validated.jsonl`, `r4-mounted.log` and the [R4 baseline](DBW-INVESTIGATE-FAST-1201.md).

## Retirement

O-DEPLOY verified the exact F18 member grant and membership absent before erasure. Both lane Accounts returned HTTP 200 on delete and 401 on signed profile readback. The owned Sessions stopped and archived. The deployed Environment was torn down. nl1 readback found eight recorded process IDs, four private paths, five named containers and three Compose container inventories absent. All three local browser forwards were closed. The separate R4 listener and database were removed, and its census key was erased. The shared keyless bed remains available. [O-DEPLOY retirement](../../2026-10-26-implementation/BOARD.md) · [E2EE erasure](../../../tmp/DBW-CUT72-LEG-A/e2ee-retirement.log) · [R4 retirement](../../../tmp/DBW-CUT72-LEG-A/r4-retirement-readback.log) · [Final inventory](../../../tmp/DBW-CUT72-LEG-A/retirement-inventory.log)

## Residual risk

The Cut 62 joined result remains the historical R035 evidence. The carrying cut still needs one mounted Workbench finding Send that opens its committed Session automatically, a separately approved exact repair with 3→1 native readback, and matched Stats and deployed read/refusal results in that same Session. The Services trace seed and one unmatched broker result establish where this replay stopped. Production source stayed untouched, so validation consisted of the mounted and signed live checks above.
