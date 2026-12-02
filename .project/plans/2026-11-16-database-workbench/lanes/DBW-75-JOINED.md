**R035 and Q081 PASS on Cut 75 bed `11fb7add1b5`, the whole §9 in the ORIGINAL Session. Q020 FAILS on two checks, each routed to O-DEPLOY by one ASK: a Link-only Guest cannot read, and the grant carries over Unlink then Link without a usable key. Move was not run. One disposable Account (owner) remains unerased because of a product bug O-DEPLOY is fixing (see Retirement).**

# DBW-75-JOINED

Bed: `agent-qa-keyless-bed` (nl1 :3021), server/daemon `11fb7add1b51b495b546fb1a8fdb103b1ad2bc0c` (selected-daemon bundle readback), UI `index-eb6fa166db1a394542be0f6204344877.js`. Carries `d1de73d84c3`, `681e46ce17c`, `10d2092d77d`, `090adf1118d`, `043a7091ef0`. F18 held at rev 169 (pinned in the Session model selection, no `resource_changed`).

| Row / step | Verdict | Evidence |
| --- | --- | --- |
| R035/Q081 Worktree, Capture, Investigate | PASS | Mounted PostgreSQL Start, Structure, Explain/SELECT, two applied cells with native readback; Capture retained 3 queries per request over 2 requests; Investigate opened one Session `cmx6d021v007lh1m6odirdisl` (brokered `muse-spark-1.3-contributor`) after the mounted Create session review. Log: nl1 root `worktree.log` (`.project/tmp/DBW-75-JOINED/`). |
| R035/Q081 approved repair, Stats | PASS | Fixture-only Bash allowed once in the mounted footer; native `GET /orders` retained delta 1 (previous 3); `stats.read` ok in the same Session. |
| R035/Q081 deployed Environment (Team-owned PostgreSQL) | PASS | Team `cmx65fvpx02lzklm69hdc2sd4` owns Environment `cmx6d8ss5008gh1m6yr44dqex`; first Create refused `This machine is not shared with this project's owner or Team`, so the Machine was shared with the Team at Can use in the mounted Machine Security sheet, then mounted Deploy settled Serving now (`becf4fd`, 46 s). |
| Chosen editor, owner write login | PASS | Owner chose the editor under Database access (readback `dataEditorMode:chosen`, editor `b377f5dc`); Console Write showed "Set up write login" and the control ran `deployments.bindings.set` (200). |
| Editor Apply | PASS | Editor browser: `Apply to Production` -> "1 change applied in one transaction"; native readback `2\|beta-edited-by-editor`. |
| Non-editor typed refusal | PASS (signed) | Signed `edits.apply` as non-editor: `database_not_an_editor`, `effectAttempted:false`, `actionHandlerInvocation:notStarted`. Mounted frames not captured in this run. |
| Deployed Agent Read, ORIGINAL Session | PASS | Session `cmx6d021v007lh1m6odirdisl` (same as Worktree/repair/Stats). `statement.run` accepted op `d9cc99c0`, `action.operations.get` state succeeded, transcript verifier matched the sentinel `fp75-sentinel-…` (call `call_01a237c24f59…`). |
| Agent typed write refusal, ORIGINAL Session | PASS | `edits.apply` returned `database_agent_access_read_only` (verifier matched, call `call_01a237c32f00…`); PostgreSQL still `1\|<sentinel>`, `2\|beta-edited-by-editor`. |
| Q020 pre-grant Guest | PASS (baseline) | Guest `statement.run` refused `access_denied` before the grant. The Team Machine share does not admit the Guest. |
| Q020 mounted Link View grant | PASS | Environment -> Permissions -> Share: DBW Guests at Can use on the Link (`/v1/artifacts/<link>/access/grants` + `key-envelopes` 200). |
| Q020 Guest read via Link grant ALONE | **FAIL** | Guest `statement.run` refuses `access_denied` at `dispatch.machine_selection` (client gate, `apps/cli/src/api/machine/originalAccountTarget.ts:38`; Guest's `GET /v1/machines/<host>` = 404). Mounted Guest page: "Couldn't open this environment" (`deployment_content_unavailable`), Deployments lists nothing. Environment `list`/`get` work as reader. Routed: board ASK to O-DEPLOY. |
| Q020 Guest cannot decrypt Environment (M1 negative) | PASS | Guest `GET /v1/artifacts/<env content artifact>` = 404; Link artifact = 200. |
| Q020 sibling invisibility | PASS | Second Environment `cmx6eismc00agh1m6s4jinn1q` in the same Project: Guest `environments.list` returns only the granted Environment, `.get` on the sibling refuses `deployment_unavailable`. |
| Q020 Guest typed write refusal | NOT REACHABLE | The Guest's `edits.apply` stops at the same client gate (`access_denied`, effectAttempted false), never at the typed `database_not_an_editor`. |
| Q020 grant after Unlink then Link | **FAIL** | Mounted Detach then Link: new Link `cmx6etds600alh1m6zfr5qst3`. Share sheet and grants endpoint still list DBW Guests (view), but Guest `GET /v1/artifacts/<successor>` = 409 `artifact_content_unavailable` and `environments.get` flips ok to `deployment_content_unavailable`. No Guest key envelope follows the migrated grant. ASK posted. |
| Q020 grant through Move | NOT RUN | Second owner Machine (`979b…`, daemon on the same host) refused `deployments.targets.link` with `machine_unavailable`. Stopped. Same grant-migration owner as the relink row. |

## Findings (observed)

- **G1 (product, Q020, owner O-DEPLOY / Machine admission seam).** Link-only Guest read dies at `resolveOriginalAccountMachineTarget` before Home's Link-carrier admission and the host `dataRole` fallback (043a7091ef0) can run. The mounted Guest page cannot open the Environment either (`deployment_content_unavailable`, by M1 design) and Deployments lists nothing, so no Guest surface reaches the Link's database.
- **G2 (product, Q020).** Relink migrates the grant row but not the Guest key envelope.
- **G3 (fixture note).** The Team Machine share (needed for Team-owned Create) does not admit the Guest: the pre-grant Guest read refused `access_denied`.
- **G4 (harness).** Prior-lane `prove-turn.mjs` (LEG-A) does not handle `accepted` operations; the LEG-A-2 implementation files do. First Create on a Team-owned Project refuses until the Machine is shared with the Team (mounted copy is explicit).
- Not captured: mounted non-editor frames (D3) and Guest share-sheet frames; the Production Environment was relinked for Q020 before they were taken. The signed refusals stand.

## Retirement

- Done and read back: both Environments torn down (`environmentRemoved:true`); Worktree Session stopped and archived (harness cleanup, zero failures); both fixture daemons stopped; my PostgreSQL container gone (`docker ps -a` count 0); my nl1 units 0; nl1 private root removed; both browsers closed by recorded PID (controller and nl1 `1330013`, `1427883` read back gone); four local keys shredded.
- O-DEPLOY RETIRED at 17:52Z: Guest group and Team archived, F18 membership absent, F18 rev 169 to 170.
- Accounts: manager `de81c090`, editor `b377f5dc`, non-editor `d03404da`, Guest `c8d38cd4` erased in the mounted UI (HTTP 200 `deleted`, profile read-back 401).
- **OPEN: owner `ed15bf87` not erased.** 409 `account_erasure_deployment_cleanup_required` (`source_sharing`, Project Source `cmx6d8sr2008fh1m6mhng4cqb`). Cause: Team archive happened while the Project Source still existed; O-DEPLOY confirmed the trap in `deploymentAccountPurge.ts:126-146` and is landing the fix (CLAIM 18:01Z). Resume trigger: the fix on a bed, then sign in with `.project/tmp/DBW-75-JOINED/owner.key` (mode 0600, kept only for this) and erase with read-back, then shred the key. The Account holds no F18 grant and no Team.

## Residual risk

Q020 stays failed until O-DEPLOY lands a Guest read route and key continuity; a replay needs a newer bed. R035/Q081 have one run on one bed (11fb7add1b5) with F18 unchanged; the Guest sign-in and Team Machine share differ from a pure Link-only user.

Lane: DBW-75-JOINED
