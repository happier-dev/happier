**PARTIAL on PROVEN Cut 74 `0a2f06750d8` (nl1 `agent-qa-keyless-bed`).** Steps 1 and 2 passed, with one deviation: the deployed Agent Read ran in a second Session. Step 3 (Q020) passed except two checks: the Link grant alone did not admit the Guest, and the grant did not follow an Unlink then Link. Steps 4, 5 and 6 (R238, F7, Canary) were not run. The Claude relaunch also showed that the Codex run's "Set up Codex" block was an environment fault, not a product gate.

# DBW-FINAL-PROGRAM9-2

| Step | Verdict | Evidence |
| --- | --- | --- |
| Fixture | PASS | Five disposable Accounts (owner, manager, editor, non-editor, Guest) were created in the mounted UI and converted to E2EE through the mounted Account Security flow (HTTP 200 each). One ASK to O-DEPLOY returned `GRANTED`: broker-only F18 grant, policy Team `cmx5sd1rq00cpklm6h7gzym28`, Guest group `grp_90f4fee339604a5b8071`. One Chromium per Account on nl1, closed by recorded PID. |
| 1a Worktree, Capture | PASS | Mounted PostgreSQL Start, Structure, Explain/SELECT, two applied cell edits with native readback. Capture retained exactly 3 queries per request for 2 requests. |
| 1b Investigate to one Session | PASS | Finding trace opened the draft. The mounted Create session review preceded creation. One Session `cmx5tnpjx00n3klm623hauuqp` opened automatically with the brokered `muse-spark-1.3-contributor` model. No local agent was installed. |
| 1c Approved repair, Stats | PASS | The fixture-only Bash call was allowed once through the mounted footer. The native `GET /orders` retained one new query (down from 3). Stats returned `available` and the transcript verifier matched call `call_01a235b87b4e71cea8985d93c553b453`. |
| 1d Deployed Agent Read, write refusal | PASS in a second Session | Session `cmx5wz3st00q3klm6q2y9u77g`, deployed Team Environment. `statement.run` returned the exact sentinel (verifier matched result `cmx5x11bo00qwklm61kt860bu`). `edits.apply` returned `database_agent_access_read_only` (verifier matched `cmx5x23oq00rdklm65qfugixf`). PostgreSQL still held the sentinel. The first Session could not carry it: see finding F1. |
| 2a Team-owned PostgreSQL Create | PASS | Owner's Machine shared with the Team at Can use, mounted Deploy, Healthy in 45 s. No `deployment_preparation` refusal. |
| 2b Editor Apply | PASS | Owner chose the editor under Database access, then used the Console "Set up write login" control (D2 on the owner path). Editor Apply committed. Native readback `2|beta-edited-by-editor`. |
| 2c Non-editor refusal | PASS | Signed `edits.apply` as the non-editor returned `database_not_an_editor`, `effectAttempted:false`. Targets list showed `access.reason: database_not_an_editor`. Mounted frames: Console Write disabled with "Only this Environment's database editors can make changes." (D3 fixed). Frames: `.project/tmp/DBW-FINAL-PROGRAM9-2/frame-noneditor-row.png`, `frame-noneditor-console.png`. |
| 2d DBW ORCH check (a) | PASS, with a note | On a second Environment before any write login, the editor in Console Write got "Ask an Environment manager to set up database writes." The setup control is offered to the manager, not the editor. Frame `frame-editor-console-write.png`. The first Environment's write login was set up through the control by the owner (manager). |
| 3a First publication, Member Review | PASS | Deploy published `becf4fd`; the editor opened, reviewed and applied on the same Link with no `artifact_encryption_material_unavailable`. |
| 3b Link share sheet grant | PASS | Environment → Permissions → Link Share → Browse all Team Groups → DBW Guests at View. `PUT /v1/artifacts/<link>/access/grants` and `POST .../access/key-envelopes` returned 200. Sheet frame was not captured (screenshot timed out). |
| 3c Guest signed read | PASS with finding F2 | Returned the exact sentinel `fp92-sentinel-875e237850d2`, but only after a Project Source audience View (approved once in the mounted Inbox) and a Machine share to the Guest group. With the Link grant alone it refused `credential_scope_denied` (server phase `external_action.mint.root_binding.read_admission`), reproduced three times, and again after removing the audience. |
| 3d Guest typed write refusal | PASS | `database_not_an_editor`, `effectAttempted:false`; PostgreSQL unchanged. |
| 3e Sibling Link | PASS | Second Environment "Sibling" in the same Project: the owner read succeeded and the Guest refused `credential_scope_denied`. No Guest receipt read on the sibling. |
| 3f Grant after relink or Move | FAIL / NOT RUN | After Detach then Link on the same Machine, the new Link's share sheet no longer listed DBW Guests (F3). The redeploy on the new Link refused `secret_scope_grants_required`, so no Guest read was possible. Move was not run (one Machine only). |
| 4 R238 J2, J3 | NOT RUN [blocked] | Needs the Telemetry collector fixture and a Claude-hosted Workflow run. Next action: a fresh lane on `DBW-LEG-C-1201.md`. |
| 5 F7 Railway | NOT RUN [blocked] | Needs the QA Railway token and a trial project. No vendor resource was created. Next action: a fresh lane on `DBW-LEG-D-1201.md`. |
| 6 Canary | NOT RUN [blocked] | Same fresh LEG-C lane. |

## Findings (observed, none fixed by this lane)

- **F0 (environment, Codex block).** The Codex run's "Set up Codex" came from `systemd-run --user` giving the daemon a minimal PATH, so `~/.local/bin/codex` was not found. Passing `--setenv=PATH="$PATH"` made the picker list the brokered Muse models with no install. A brokered model still needs the Codex harness binary on the Machine; the composer offers no brokered path without it. Not a product defect.
- **F1 (product, owner: Team credential broker, `daemonProviderBrokerRuntime.ts`/`providerBrokerRequestHandler.ts`).** The Session pins `expectedResourceRevision`. Another lane's F18 membership change moved the resource revision 163 to 165 while the Session was idle. The next turn was refused `resource_changed` at carrier admission. The Session then showed only "Queued · Action required · 4 queued" and "Blocked · This may already have reached the agent", never the typed cause or a "reselect the model" step. Re-selecting the model in the composer chip did not unstick the turn. This is the typed-cause pass-through rule. Daemon log: `provider-broker-application ... carrier_admission refused resource_changed`.
- **F2 (product, owner: deployments read admission, `deploymentReadAuthorization.ts` / Link grant commit `6ca576d9f14`).** `loadDeploymentEnvironmentInTx` requires Project Source access, so the Link View grant alone cannot admit a Guest. The commit message says the sheet grants access "without editing Project Source audience". The ruling needs a decision: either the Link grant should admit the Environment read, or the sheet should say a Source audience is needed.
- **F3 (product, owner: Link lineage).** The share-sheet grant did not follow Unlink then Link. The Link-grant text says it covers "that Link and its successors"; a manual relink creates a new Link without the grant. Needs a ruling on whether manual relink is a successor.
- **F4 (observed, glitch).** On a seeded Investigate draft the first Send after the model pick was refused with `composer_submission_unavailable` (3 of 3 runs, also after a 2.5 s settle); the second Send opened the Create session review. Cause not isolated (`useNewSessionAttachmentsController.ts` presentation-refresh guard from `0a3cb63cba6`). The harness retries once. A human sees one "Couldn't start the session. Try again" alert.
- **F5 (cosmetic, carried).** After a successful editor Apply, the grid kept the old value until reopened.
- **F6 (self-inflicted, reverted).** I first seeded the sample table into another lane's PostgreSQL container on nl1 (a 16-hour-old deployment with a similar name). I dropped my own table and read back `items` absent; nothing else in that database was touched.

## Retirement

- Torn down by the `deployments.teardown` Action: both Environments (`environmentRemoved:true`). Project Source deleted. Both Sessions stopped and archived. Fixture daemon unit stopped; the two Session processes were ended by recorded PID. My two containers, three volumes and one network were removed by exact name. The harness fixture cleanup reported zero failures.
- O-DEPLOY's 10:00 UTC readback: Guest group and policy Team archived (zero disposable memberships left), F18 grant and membership absent (revision 165 to 166). All five Accounts were then erased in the mounted UI (each HTTP 200, `deleted`).
- The three browsers closed by recorded PID (nl1 `2494725`, `2760526`, `2817385` read back gone, profiles absent). The private nl1 root with the Account keys was removed, local key files were shredded, and the final inventory found zero owned containers, volumes, units, processes and fixture folders.

## Residual risk

R238, R255 and R058 have no Cut 74 evidence from this lane. The Q020 Guest path works only with a Project Source audience, and relink continuity is unproven. The same-Session deployed Agent leg was blocked by an external revision change, so the one-Session claim for step 1 is not met.

Lane: DBW-FINAL-PROGRAM9-2
