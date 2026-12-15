# Nightly recovery and work preservation

## Choose the cheapest safe recovery

| Evidence | Recovery | Why |
|---|---|---|
| Same workflow SHA; transient runner, download, read-only API, or external failure; failed job is safe to retry | Native failed-job rerun | Retains successful jobs and retries only failures/dependents |
| New workflow-control/test/validation fix; origin run is terminal; immutable candidates were individually verified; candidate/source bytes are unchanged | Dispatch nightly with `resume_run_id=<origin-run-id>` from the corrected control SHA | Reuses expensive builds/signing while re-verifying identity and rerunning downstream gates |
| Product source, packaging inputs, build scripts, dependencies, signing inputs, or candidate bytes changed | Fresh nightly | Old artifacts no longer prove the new source |
| Ambiguous mutation failure (for example HTTP failure after release PATCH/upload) | Reconcile observed remote state, then use the owning recovery-aware rerun | Blind retry could duplicate or overwrite publication |
| Origin run is still active or lacks its terminal status artifact | Wait | Resume trust intentionally requires completed evidence |

Successful sibling candidates are reusable evidence, not disposable intermediate work. Preserve them unless source, packaging, dependency, signing, or candidate bytes changed.

For an explicitly authorized 0.2 public nightly dispatch, inputs are defined by `.github/workflows/nightly-dev.yml`. First check for an active scheduled or manual run already serving the same recovery; do not queue duplicate publication work. A prepared preview/production conductor operation must instead use its recorded recovery command.

A manual 0.2 nightly requires the successful candidate-source CI run ID, including on resume:

```bash
gh workflow run nightly-dev.yml \
  --repo happier-dev/happier \
  --ref dev \
  -f source_ref=<candidate-source-sha> \
  -f ci_run_id=<successful-candidate-source-ci-run-id> \
  -f resume_run_id=<completed-origin-run-id>
```

Do not dispatch merely because this command is documented. Confirm current repository instructions, release authority, exact control SHA, origin run, and source identity first.

On resume, the resolver binds the preserved **candidate source SHA** from the origin, while `--ref` selects current **workflow control bytes**. Therefore `ci_run_id` must prove that candidate source, not a newer control-only fix. CI for the newer control change is separate evidence; passing its run ID as candidate evidence fails exact-SHA admission. A fresh nightly instead binds CI to the new source. After dispatch, bind the returned run ID and verify both identities and skipped build/sign jobs before claiming reuse.

## Resume invariants

The resolver verifies the origin workflow and channel, the `cli-release-operation-dev` checkpoint, and the exact candidate source and verification evidence. Historical runs supply their original status artifact and job evidence. A resumed run still performs actor/source trust gates and exact artifact verification. Skipped build/sign jobs show candidate reuse.

A control-only fix may change workflow/test code while reusing immutable candidates only when the workflow explicitly separates trusted current control bytes from the preserved candidate source. Never execute a new control flag using an old candidate checkout that cannot support it.

Desktop recovery reuses unexpired `tauri-candidate-*` artifacts from that same original candidate-producing nightly. The resolver admits exact artifact IDs and SHA-256 digests; each finalizer verifies the archive digest before the existing source/channel/version/platform and file-hash checks. Missing or expired platforms alone rebuild. All available candidates skip unsigned builds, but trusted current-control finalizers still run. Desktop versions retain the original run number.

Keep using that original run ID for later control-fixed retries. A resumed run records its desktop origin in the existing status identity and cannot itself become a desktop resume origin. This does not merge artifacts across runs: a later new-control retry can rebuild platforms that were missing in the original run; a same-control native failed-job rerun retains successful new sibling builds. Legacy original runs without this identity field remain admissible, subject to the existing manifest checks. Docker and mobile reuse are not provided by this desktop path.

### Desktop-only public dev recovery

Resume the original nightly through the unified release operation and select the
failed desktop nodes. Bind the run to the original candidate source SHA and
its exact CI proof. Check the coordinator status and the desktop updater assets
at the `ui-desktop-dev` rolling reference after completion.

## Monitoring

- Use step-level status to distinguish queueing, dependency installation, compilation, notarization, store processing, publication, and cleanup.
- Poll long operations every 5-20 minutes. Avoid repeated 30-second reads.
- A GitHub API timeout while polling is a monitoring failure, not a workflow failure.
- Do not cancel notarization, native builds, store submission, or a release mutation solely because duration is unusual.
- Compare a suspected hang with the same step's successful baseline and configured job timeout. Obtain terminal logs before changing code when live logs are unavailable.
- Cancel a superseded run only when it is already unable to satisfy the requested outcome and it blocks a corrected run; preserve useful candidate/status evidence required for resume.

## Retry boundaries

- Retry bounded read-only operations such as status lookup, artifact download, and permission lookup for transient network errors, `408`, `429`, and `5xx` responses.
- Treat authentication/authorization failures, invalid inputs, and stable not-found responses as configuration or contract failures, not transient success candidates.
- A failed publication, upload, tag update, release PATCH, or store relationship write may have succeeded remotely. Observe and reconcile the canonical remote state before retrying.
- Retry a mutation automatically only when the owning operation is proven idempotent or its reconciliation path makes the next attempt safe. Never wrap ambiguous mutations in a generic retry loop.

## Terminal proof

For a nightly, verify all applicable evidence:

- exact run SHA and attempt;
- immutable versions for CLI, HStack, server, and UI web;
- grouped immutable-candidate verifier;
- required release-validation suites;
- rolling promotions;
- desktop/mobile/Docker jobs requested by the profile;
- `terminal:verify` in the coordinator summary and `cli-release-operation-dev` checkpoint;
- `happier-release-status-dev` for the public verdict and `cli-release-operation-dev` for full node results. An idle nightly reports its CI or already-current decision in the public artifact;
- immutable and rolling tags resolving to the expected source SHA.

Report best-effort side-lane failure separately even when the workflow is terminal-green.

A surface projected as `published` or `accepted` is not sufficient proof when publishers were skipped, `identity.verified` is false, or promoted-reference verification failed. Verify the actual release artifacts and tag/source identity; do not promote a status projection into a successful parent-nightly result.
