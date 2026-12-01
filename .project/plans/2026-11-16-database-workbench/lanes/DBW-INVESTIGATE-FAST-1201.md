# DBW-INVESTIGATE-FAST-1201

**Verdict: source committed and focused tests passed. Matched cut 71 replay is blocked at Capture setup.** Commit `57bade1bf52` opens the selected finding as an editable Composer draft in one click with its evidence attached. `04dcd5d19225` proves the DBW review copy is no longer rendered. The running cut 71 overlay opened the fixture Worktree. `happier.telemetry/actions/capture/configure` returned `present_user_required` before either measured click. [Provisioning record](../../../tmp/DBW-INVESTIGATE-FAST-1201/provision.log)

| Check | Verdict | Evidence |
| --- | --- | --- |
| Review authority | Confirmed | P4 F8 requires an editable brief before Send. Approved design B places that review in the real Composer. `P4-insights-briefs-automations.md` and `.happier/design-lab/database-workbench/screens-agent.js:1–3,43–44`. |
| Click and preparation costs | RED → GREEN | Five direct-click cases failed at the missing host Action controls. The owner tests observe one brief build and one handoff per press, zero source reselections, zero extra finding-detail reads, and zero local review Markdown renders. Text, forge evidence, and exact Worktree placement travel in the same handoff. `red-routed.log`, `green-render-count-final.log`. |
| Affected surfaces | Passed | DBW Insights 30, Workbench surfaces 92, migration handoff 3. Deployment Telemetry Panel and Sheet 57. Session authoring, seeded draft, and Composer document 56. Logs under `.project/tmp/DBW-INVESTIGATE-FAST-1201/`. |
| Typecheck and commit gate | Passed for touched files | Test typecheck passed after correcting the test Button adapter. Package typecheck reported TS1360 at `src/manifest.ts:41` and TS2322 at `src/manifest.ts:135,139` in concurrent work, with no lane diagnostics. Both commits passed the private-index gate. `typecheck.log`, `typecheck-tests-final.log`, `commit.log`, `commit-render-count.log`. |
| Projection ownership | Derived from source | The DBW handoff invokes one `session.input.handoff`; its compose branch opens one `session.authoring.open`. DBW mounts no Composer host. The owner test verifies one invocation for either destination. The replay produced no per-send attribution. |
| Scope and publishing | Committed | Updated Actions and Projects documentation. This change uses the existing manifest and packaged artifact inventory. |
| Anonymous Describe census | Harness passed 2/2; replay blocked | Lane copies of `cdp-profiler.mjs`, `describe-census.mjs`, and `run-c12.mjs` capture one row per send and match ACKs within the same socket. The sanitizer keeps hashed Machine, JS positions, request kind and selection, hashed selected arguments, registry revision or digest, section demand/digest, offset, includeDigests, and reply status. Tests cover reused ACK IDs, unacknowledged sends and omission of tokens and contents. Expected paired paths are `raw/describe-before.jsonl` and `raw/describe-after.jsonl`. No replay rows were recorded. |

## Flow (c) counts

| Metric | R4 cut 70c before | Cut 71 before | Cut 71 after |
| --- | ---: | ---: | ---: |
| Clicks from selected finding to Composer | 2 | Unmeasured | Unmeasured |
| Click to brief ready | 490.6 ms | Unmeasured | Combined with open in source |
| Ask click to Composer visible | 1,548.5 ms | Unmeasured | Unmeasured |
| Home HTTP, Prepare / Ask | 0 / 37 | Unmeasured | Unmeasured |
| Browser WS RPC, Prepare / Ask | 1 / 32 | Unmeasured | Unmeasured |
| Describe sends / ACKs / daemon receives, Ask | 26 / 25 / 25 | Unmeasured | Unmeasured |
| React renders, Prepare / Ask | 349 / 10,122 | Unmeasured | Unmeasured |
| Longest task, Prepare / Ask | 0 / 523 ms | Unmeasured | Unmeasured |

R4 cut 70c is historical context. The 25 daemon receives and 26 browser sends lack arguments needed to classify repeats. [R4 raw counts](../../../tmp/DBW-PROFILE-CREATE-R4-1201/raw/)

**Mounted basis.** The lane QA stack on `nl1` served export `index-22f53bca19c53bdb814572446eead1ed.js` from `ad13cddeec44+overlay:2c26538619a7`, limited to the two owner files. Home `/health` returned 200. Plaintext recovery-key CLI login returned `account_mode_downgrade_unverified` during Machine registration. Automatic approval review rejected scripting browser terminal pairing. The canonical testkit's signed key challenge registered the exact Plain Account's Machine without an approval. The dedicated daemon ran with `KillMode=process`, and `projects.open` returned `opened`. Capture setup then returned `present_user_required` and the replay stopped before the first measurement. [Stack preparation](../../../tmp/DBW-INVESTIGATE-FAST-1201/stack-overlay.log) · [Daemon](../../../tmp/DBW-INVESTIGATE-FAST-1201/fixture-daemon.log) · [Provisioning](../../../tmp/DBW-INVESTIGATE-FAST-1201/provision.log)

**Retirement.** Account deletion returned HTTP 200 and profile readback returned 401. The owned daemon and stack stopped. The browser PID and CDP forward were absent on readback. The fixture PostgreSQL container and scratch Worktree were removed. [Retirement](../../../tmp/DBW-INVESTIGATE-FAST-1201/retirement.log)

The existing brief handoff serializer now accepts one abort-aware preparation. The change removes the intermediate brief state, the Prepare control, and its Markdown render. It adds cancellation checks around the now-asynchronous preparation and uses the existing Session Action for editable review. Delta is +0 production files, error codes, timers, or retries and −1 brief state, control, and rendered copy. The existing Session, Console, and Workflow choices are covered in the owner tests.

**Residual risk.** A present user must enable Capture on a disposable fixture before the matched cut 71 replay can verify the mounted editable draft and its evidence. App-wide renders, wall time and actual Describe identities remain unmeasured. P03-PLUGINS-FIX owns projection reads. P03 Composer / Session Spawn owns the blocking operation fetch and Session landing.
