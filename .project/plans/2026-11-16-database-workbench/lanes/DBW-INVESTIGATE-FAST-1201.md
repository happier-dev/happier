# DBW-INVESTIGATE-FAST-1201

**Verdict.** DBW-INVESTIGATE-FAST-2-1201 reproduced the two-click baseline and verified that one click opens an editable Composer draft with the finding evidence attached after `57bade1bf52` and `04dcd5d19225`. Describe sends fell from 26 to 24 and app-wide renders from 10,077 to 9,434 across the finding flow. Home HTTP rose from 18 to 38 and the longest task grew from 474 to 590 ms.

## Matched mounted replay

| Arm | Loaded server, daemon and UI | Web entry |
| --- | --- | --- |
| Before | `88308db93ebcde8ea008c0ff5b3171f8377b38ea`, exact parent of `57bade1bf52` | `index-e6cbf9f140210fb8076eefd40d3298d2.js` |
| After | `b8aec9febe02a21122f05f83c9caefc0f336c425`, HEAD when the retry was pinned | `index-ab37d4ff92b97595dd1c3d2ee77d1b81.js` |

Both runs used this lane's QA stack and Chromium on nl1, one tab at 1440 × 950, and a fresh Plain Account, registered Machine, Worktree and fixture PostgreSQL container per arm. The signed-in Account pressed **Turn on capture** and confirmed it in the mounted UI in both arms. Capture read back enabled without a separate approval artifact. The same six synthetic orders requests produced the 72-call finding. Both drafts accepted an edit and retained the mounted evidence chip. The replay stopped before Send and used no Team Muse grant or model credits. [Fixture and click evidence](../../../tmp/DBW-INVESTIGATE-FAST-1201/fast2-pair-validated.jsonl)

| Finding flow | Before Prepare (C1) | Before Ask (C2) | After Ask (C2) |
| --- | ---: | ---: | ---: |
| Clicks | 1 | 1 | 1 |
| HTTP total / Home API | 3 / 0 | 20 / 18 | 41 / 38 |
| Browser WS RPC / brief builds | 1 / 1 | 31 / 0 | 30 / 1 |
| Describe sends / successful ACKs | 0 / 0 | 26 / 26 | 24 / 24 |
| App-wide React renders | 302 | 9,775 | 9,434 |
| Long tasks / total / longest | 0 / 0 / 0 ms | 8 / 1,233 / 474 ms | 6 / 1,086 / 590 ms |
| Click to window milestone | 395.9 ms to brief ready | 1,412.6 ms to Composer visible | 1,651.1 ms to Composer visible |

The observed first finding click to visible Composer was **2,824.4 → 1,651.2 ms**. The baseline interval includes the harness's deliberate 1,000 ms settle between Prepare and Ask. The individual Ask measurement therefore gives a separate view of the handoff itself. The Queries control (C0) took two clicks in both arms, with 6 HTTP (5 Home), 3 WS RPC and 0 Describe each. It had 9,672 → 9,676 renders and 5 → 4 long tasks. The optional Inspect request control wasn't visible in either arm. [Before replay](../../../tmp/DBW-INVESTIGATE-FAST-1201/fast2-before-replay.log) · [After replay](../../../tmp/DBW-INVESTIGATE-FAST-1201/fast2-after-replay.log)

All 50 Describe rows were section reads with attributed browser caller frames and successful ACKs. Within each arm the full recorded request identity was unique for every send. The persisted files passed a field and value allowlist and contain no request or response content, tokens, raw Machine identifiers or absolute caller URLs. The HMAC key was retired with the fixtures. [Before census](../../../tmp/DBW-INVESTIGATE-FAST-1201/raw/describe-before.jsonl) · [After census](../../../tmp/DBW-INVESTIGATE-FAST-1201/raw/describe-after.jsonl)

The first pinned HEAD, `892f11028d4`, failed while bundling a generated Protocol import for the removed terminal compatibility module. The retry included `d93bbdb680b`, which removed the stale import. Both fix commits passed `git merge-base --is-ancestor` against the after revision. Cut 72 was still awaiting proof at selection. The baseline count run completed its windows, then the harness looked for the fallback evidence label instead of the named attachment and timed out. The same mounted draft was verified and edited using the Composer attachment chip. The after arm used that corrected locator. [Before load](../../../tmp/DBW-INVESTIGATE-FAST-1201/fast2-before-plain.log) · [Failed build](../../../tmp/DBW-INVESTIGATE-FAST-1201/fast2-after-stack.log) · [After load](../../../tmp/DBW-INVESTIGATE-FAST-1201/fast2-after-retry-stack.log) · [Ancestor checks](../../../tmp/DBW-INVESTIGATE-FAST-1201/fast2-revisions.log)

**Retirement.** Account deletion returned HTTP 200 and profile readback returned 401 for both measured Accounts and the initial E2EE setup Account. Browser PIDs and CDP forwards were absent, both fixture daemons stopped, and the fixture service, PostgreSQL and scratch Worktree were removed. The baseline's direct service-stop attempt returned `invalid_arguments`; stopping its fixture daemon released the listener. The owned QA stack stopped and archived with zero Worktrees. [Before retirement](../../../tmp/DBW-INVESTIGATE-FAST-1201/fast2-before-retirement.log) · [After retirement](../../../tmp/DBW-INVESTIGATE-FAST-1201/fast2-after-retirement.log) · [Stack archive](../../../tmp/DBW-INVESTIGATE-FAST-1201/fast2-stack-archive.log)

## Original source lane and cut 71 attempt

Commit `57bade1bf52` opens the selected finding as an editable Composer draft in one click with its evidence attached. `04dcd5d19225` proves the DBW review copy is no longer rendered. The earlier cut 71 overlay opened the fixture Worktree. `happier.telemetry/actions/capture/configure` returned `present_user_required` before either measured click. [Provisioning record](../../../tmp/DBW-INVESTIGATE-FAST-1201/provision.log)

| Check | Verdict | Evidence |
| --- | --- | --- |
| Review authority | Confirmed | P4 F8 requires an editable brief before Send. Approved design B places that review in the real Composer. `P4-insights-briefs-automations.md` and `.happier/design-lab/database-workbench/screens-agent.js:1–3,43–44`. |
| Click and preparation costs | RED → GREEN | Five direct-click cases failed at the missing host Action controls. The owner tests observe one brief build and one handoff per press, zero source reselections, zero extra finding-detail reads, and zero local review Markdown renders. Text, forge evidence, and exact Worktree placement travel in the same handoff. `red-routed.log`, `green-render-count-final.log`. |
| Affected surfaces | Passed | DBW Insights 30, Workbench surfaces 92, migration handoff 3. Deployment Telemetry Panel and Sheet 57. Session authoring, seeded draft, and Composer document 56. Logs under `.project/tmp/DBW-INVESTIGATE-FAST-1201/`. |
| Typecheck and commit gate | Passed for touched files | Test typecheck passed after correcting the test Button adapter. Package typecheck reported TS1360 at `src/manifest.ts:41` and TS2322 at `src/manifest.ts:135,139` in concurrent work, with no lane diagnostics. Both commits passed the private-index gate. `typecheck.log`, `typecheck-tests-final.log`, `commit.log`, `commit-render-count.log`. |
| Projection ownership | Derived from source | The DBW handoff invokes one `session.input.handoff`; its compose branch opens one `session.authoring.open`. DBW mounts no Composer host. The owner test verifies one invocation for either destination. The replay produced no per-send attribution. |
| Scope and publishing | Committed | Updated Actions and Projects documentation. This change uses the existing manifest and packaged artifact inventory. |
| Anonymous Describe census | Harness passed 2/2 | Lane copies of `cdp-profiler.mjs`, `describe-census.mjs`, and `run-c12.mjs` capture one row per send and match ACKs within the same socket. Tests cover reused ACK IDs, unacknowledged sends and omission of tokens and contents. The earlier cut 71 overlay yielded no replay rows. |

### Historical flow (c) counts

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

**Measurement limit.** This is one replay per full revision. The after revision also contains Composer opening and production export changes, including `8c279db1c21` and `e1591a78a8d`. App-wide load and wall time cannot be attributed to the DBW fix alone. P03-PLUGINS-FIX owns the remaining projection reads. P03 Composer / Session Spawn owns the blocking operation fetch and Session landing.
