**R035 Cut 72b LEG-A passed.** One E2EE Session opened automatically from the mounted Workbench Investigate review, carried a separately approved 3→1 native repair, returned typed Stats, read the deployed sentinel, and hit the typed write refusal. PostgreSQL still held the sentinel after the refusal.

# DBW-CUT72-LEG-A-2

| Row | Verdict | Evidence |
|---|---|---|
| R035 · Worktree and Capture | Passed | Mounted PostgreSQL Start, Structure, Explain/SELECT and two cell edits passed with native readback. Capture retained two exact requests with three queries each. [Native Worktree](../../../tmp/DBW-CUT72-LEG-A-2/replay-terminal.log#L20) · [Capture census](../../../tmp/DBW-CUT72-LEG-A-2/replay-terminal.log#L38) |
| R035 · Investigate and automatic open | Passed | Workbench finding trace `048c116c0150aec87b045cfd600c6c34` opened the draft. The mounted Create session review preceded a signed terminal receipt. Request `new-session-attempt-80de9481-5ca5-4bef-a6cc-a23ed0933424` and operation `8dc53455-60a3-4978-ad84-13a789dcbf48` identify Session `cmx5a72la01il2wm6qyd7fha9`, which opened without link recovery. [Review and signed receipt](../../../tmp/DBW-CUT72-LEG-A-2/replay-terminal.log#L58) |
| R035 · Repair and Stats | Passed | The fixture-only Bash call was allowed once after the creation review. The native `GET /orders` returned HTTP 200 and retained exactly one new captured query, down from three per request. In that Session, Stats returned `available` for `public.sentinel` on the same Worktree target. The CLI transcript verifier matched call `call_01a233c62d2170b0b51b5fa71374ff95`, result `cmx5a8n2601kq2wm6qfo51wcy`. [Native readback](../../../tmp/DBW-CUT72-LEG-A-2/replay-terminal.log#L71) · [Stats transcript](../../../tmp/DBW-CUT72-LEG-A-2/terminal-stats-proof.log) |
| R035 · Deployed Agent Read and write refusal | Passed | In the same Session and deployed Environment `cmx5a9cno01ll2wm6sg9kn1rj`, read operation `4cd8cccb-2aad-4637-87df-2ec5d35034d7` returned typed `statement.run` success and the exact PostgreSQL sentinel. The CLI verifier matched its terminal result `cmx5acl0h01oq2wm6fehg48af` and Apply result `cmx5adewh01pr2wm63ulk7qq1` with `database_agent_access_read_only`. Direct PostgreSQL readback confirmed the row was unchanged. [Durable read and typed refusal](../../../tmp/DBW-CUT72-LEG-A-2/replay-terminal.log#L77) |

## Runtime and approvals

O-DEPLOY granted the fixture Account an available broker-only F18 Muse entitlement at revision 157. The mounted nl1 keyless bed loaded production export `index-a486c3d005a795c4da2b6fecc2c06b81.js` and the fixture daemon selected source revision `3538d50c0ebf33146d4c720ba27c2ae310380de5`. Prior R4 flow (c) on this same export measured one click and 24 acknowledged Describe requests. [Board proof and grant](../../2026-10-26-implementation/BOARD.md) · [R4 counts](DBW-CUT72-LEG-A.md#r4-flow-c)

| Tool call | Decision | Scope |
|---|---|---|
| `call_01a233b1764273a68297836b37db7f88` | No decision before the first runner timed out | Read-only inspection of fixture files. The manual scope wait was corrected for the retry. |
| `call_01a233b9266d775e832e2c9b7af124bb` | Allowed once | Ran the fixture repair command against its `ship-capture/app.cjs`. |
| `call_01a233c54d8c739fb13fa5e22b4917b4` | Allowed once | Ran the same repair in the fresh fixture. |

The cut's mounted footer exposed `Stop`, `Allow this command rule` and `Allow once`. The lane used the exact request's mounted `permission-footer.choice.accept` control for both approvals. [First transcript](../../../tmp/DBW-CUT72-LEG-A-2/first-transcript-profile.log) · [Recovery approval](../../../tmp/DBW-CUT72-LEG-A-2/replay-recovery.log#L72) · [Terminal approval](../../../tmp/DBW-CUT72-LEG-A-2/replay-terminal.log#L71)

The first joined verifier waited for a synchronous DB read even though the Action correctly returned a durable receipt. The replay follows that receipt through `action.operations.get` and reads the committed transcript through the CLI tsconfig. The terminal run recorded a model Stats input schema failure and a Stats attempt during the fixture's service restart, then sent one clarified prompt. The success proof matches the entire typed target by key and value, regardless of JSON property order. [Initial receipt](../../../tmp/DBW-CUT72-LEG-A-2/deployed-status.log) · [Stats transcript](../../../tmp/DBW-CUT72-LEG-A-2/terminal-stats-proof.log)

## Retirement

All three disposable carrying Sessions stopped and archived. The deployed Environment and the owned fixture services were torn down. At 22:48 UTC O-DEPLOY read back the exact F18 member grant and membership as absent. The lane then erased its account, receiving HTTP 200 on delete and 401 on a signed profile read. The final inventory found five recorded process IDs, two private paths, four named containers, four Compose inventories and the browser forward absent. [Retirement CLAIM](../../2026-10-26-implementation/BOARD.md) · [Session and Environment teardown](../../../tmp/DBW-CUT72-LEG-A-2/replay-terminal.log#L83) · [Account erasure](../../../tmp/DBW-CUT72-LEG-A-2/account-retirement.log) · [Final inventory](../../../tmp/DBW-CUT72-LEG-A-2/retirement-inventory.log)

## Residual risk

The earlier selector and verifier misses are recorded above. The successful replay covers the brokered E2EE Workbench path on nl1. Cut 72b LEG-B Team editor and observer checks remain in their own lane. Validation was the mounted replay, signed readbacks, transcript verifier and retirement inventory. The acceptance commit changes only this report and R035.
