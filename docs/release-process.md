# Release process

Releases flow from development to stable:

- `dev` is the integration branch where changes land first (default branch; can be unstable).
- `preview` is retired and receives no updates. Its branch, identities, and retained release plumbing remain for a possible future return.
- `main` is the stable/production release branch.
- `deploy/**` branches are managed by automation for deployments (do not push to these manually).

Source-suite reuse is additive metadata in the existing CI lane summary: the successful suite must match the exact source SHA, validation profile, and embedded policy. Shared source validation consumes that proof and runs each missing selected policy once before publishers consume its result. A standalone publisher without admitted proof runs its source contracts even when `--run-contracts=false`. `HAPPIER_RELEASE_SOURCE_CONTRACTS_RESULT=success` is the trusted same-host/reusable-workflow admission result, not a cryptographic proof token; only controlled callers project the validator’s result, and manual dispatch exposes no proof override. Local candidate batches pass the result to later products only after the first immutable publisher succeeds for that same fixed source and channel. Source Binary Smoke currently proves preview policy only; production and missing/mismatched evidence retain Binary Smoke. Signed candidate checks, artifact verification, and publication approvals remain required.

Development control-only reuse is decided by the existing source-CI classifier.
When the immediate parent's canonical successful push CI carries an actual
release-contract suite attestation for the selected profile and policy, a child
changing only `.github/workflows/release-channel.yml` or flat
`scripts/release/*.test.mjs` files may reuse the unchanged pipeline tests.
Shared source validation reruns all release contract tests and the pipeline
workflow dependency-install contract before reporting success for that policy.
Other workflows, runtime source, manifests, dependencies, notes/version changes,
missing Git history, and missing or expired evidence retain the full suite.
This does not waive child CI or reuse Binary Smoke. Prior release runs' inline
jobs have no matching suite attestation and are not accepted as proof.
Candidate resume still requires verified immutable candidates; start a fresh
release operation when there are none. No maintainer-tool change is required.

## Release-only source checks

Known hotfix availability glitch: a hung admission snapshot install holds the
release concurrency group until cancelled (or the hosted job deadline expires).
Cancel the hung workflow run and redispatch the release to recover.

The `hotfix` profile uses this same planner and hosted release workflow for a
stable release. Prepare it through `hmaint` with `--release-profile hotfix`
and `--hotfix-base-ref <last-stable-component-tag>`. The target analyzer checks
that immutable tag against the canonical latest stable baseline, derives the
union of affected products and validation seams, and admits additional explicit
products or UI artifact modes without removing required scope. Desktop-only
changes select desktop artifacts without web or OTA publication. On 0.3, the
existing component owner also selects public SDKs, plugins, and Runner artifacts;
this stable profile does not select the standalone alpha channel. Supply
`--source-sha <prepared-candidate-sha>` for the source built from stable plus the
chosen fixes. The existing promotion owner publishes that exact candidate;
unreleased development changes are not selected implicitly. The candidate must
contain the canonical CI trigger and production evidence producer. A prepared
`hotfix/**` push can supply that exact-SHA evidence. The hotfix leaves `dev`/`v0.3`
untouched; integrate fixes or version notes there separately when needed, without
repeating fixes already present. Prepared intent is replayed unchanged; if hosted
analysis requires more artifacts, `HOTFIX_SCOPE_CHANGED` requires preparation
again.

Hotfix push-CI lane selection diffs against the canonical latest stable release
source, preserving all unreleased hotfix work even after fixes merge into dev.

Hotfix source admission requires successful canonical CI for the exact source
SHA and applicable source policy. Every `hotfix/**` push produces stable
production release-contracts proof; admission refuses missing contracts rather
than rerunning them. Other push lanes follow the affected-path classifier.
Required MySQL, platform-service, and trust-root suites run once in source
validation when that exact CI run has no matching proof. Artifact signature/hash
checks and selected distributed binary smoke checks still run. Native store and APK work starts after source
admission and candidate preparation alongside web/OTA publication, and final
release status waits for each requested artifact.

Mobile selection uses each platform's latest successful production native-build
source, verified through the existing source-bound release-status and job owner.
The fingerprint owner installs independent source snapshots and compares actual
production fingerprints and fixed runtimes. Equal native inputs and runtime select
OTA; changed native inputs require a runtime bump and a store build, and a runtime
bump also requires a store build. Missing retained evidence or required historical
source tooling refuses with `HOTFIX_NATIVE_BASELINE_UNAVAILABLE`; restore the
readable source-bound build evidence or tooling before preparing again. A
`ui-mobile-v*` APK tag does not prove a store build. Per-diff native runtime CI
remains required and does not substitute for the last completed build baseline.

Development CI selects Windows schtasks self-host E2E, native packaged CLI builds
and runtime smoke for every published target (including Linux ARM64), and local
Android/iOS native compilation when their owning source paths change. The existing
`tests.yml` workflow also selects all three checks nightly. Selection belongs to
`resolve-source-validation-plan.mjs`, consumed by `ci_plan`; selected failures or
skips fail the CI verdict. Explicit reusable release-verification inputs retain
their existing scope.

The mobile checks compile Android Debug and an unsigned iOS simulator app through
the canonical preview profile and native patch hooks; signing, store credentials,
and distribution checks remain with release automation. Scheduled checks use the
line's development branch (`dev` for 0.2, `v0.3` for 0.3). GitHub runs schedules
only when the workflow is present on the repository's default branch, so landing
these edits on another branch alone does not activate its nightly schedule.

## Contributing flow (recommended)

1. Create a feature branch from `dev`.
2. Open a pull request targeting `dev`.
3. After review, changes are merged into `dev`.

Notes:

- Maintainers may push directly to `dev` when needed (depending on branch rules).
- External contributors should assume **PRs must target `dev`**, not `main`.

## Development releases

The dev cron runs the top-level `release.yml`; `nightly-dev.yml` no longer
executes releases. GitHub activates schedules only from the default branch.
`release.yml` admits scheduled events as dev only, then uses
`release-channel-plan.yml` and `release-channel.yml` for planning and execution.
Standard manual releases remain private-conductor (`hmaint`) operations. Manual
dev requests use `release.yml` on the trusted `dev` ref with `channel=dev` and
only the existing release actor admission. They need no confirmation, operation,
or release-notes fields. Production fields, deployment selections, policy overrides,
and non-default validation profiles are refused for dev. Retired preview stays inactive.

For a fresh manual dev request, omit `source_ref` and `ci_run_id` to select the
newest certified dev ancestor, or supply an exact 40-character `source_ref` SHA
and its canonical successful dev push `ci_run_id`. `resume_run_id` reuses verified
candidates from a terminal dev run through the canonical resume resolver, including
historical nightly origins and new scheduled or manual `release.yml` dev origins.
The resumed source wins over moving branch HEAD; an explicitly supplied source
must match it. Supply the original source CI run ID if it is no longer in the
recent canonical CI history. Manual dev uses the same fixed product and side-effect
policy as scheduled dev; it cannot select production, deploy, promote branches,
submit to production stores, or publish latest tags.

A schedule selects the newest completed successful canonical `tests.yml` push
run on `dev`, and requires its source SHA to be an ancestor of current dev HEAD.
It can publish that certified ancestor while newer changes await CI; it never
substitutes uncertified HEAD. Shared source validation checks the selected exact
SHA with the existing nightly source policy (`stable`), while signed-candidate
verification uses `integrated`. These profiles serve different evidence stages.

If no eligible CI exists, the run reports waiting and starts no publication. If
the required rolling tags already identify the certified source, the schedule
reports no-op when HEAD is that source, or waiting when HEAD has newer uncertified
changes. Missing or older rolling publications can be repaired from the certified
source; the scheduler refuses a non-forward rolling-tag move.

Unsigned candidates may prepare alongside source validation. Signing and
publication still require successful source proof, and each product promotes
only after its own applicable verification. A failed sibling remains visible in
the channel status without blocking an independently verified product. Scheduled
dev retains its dev binaries, mobile/desktop distribution, npm `dev` and Docker
publication; it does not promote release/deploy branches, select production
stores, or mark component candidates GitHub Latest.

## Release flow (maintainers)

### Public contract, private operation, and human go-ahead

The public, versioned release contract is machine-readable:

```bash
node scripts/pipeline/run.mjs release-contract
```

It names the canonical versioned release targets, executable validation suites,
and three profiles:

- `integrated` and `stable` expose the same eligible automatic suite catalog.
  The registry selects inexpensive artifact/binary facts for applicable
  products and selects heavy upgrade scenarios only when the actual diff
  changes their seam: daemon/update continuity, session/restart ownership, or
  relay persistence/startup. Candidate existence alone does not select every
  heavy scenario.
- `stable` additionally selects the full source-check profile and requires the
  private release agent to review preview candidate equivalence when promoting
  an existing preview and any available preview observations,
  breaking changes, reachable version-skew directions, persistence, and
  accidental lockstep requirements.
- `deep` is manual comprehensive source certification. The manual `deep`
  profile in `tests-dispatch.yml` fans out every non-mutating in-repository
  lane: extended databases, stress, WSREPL, mobile device E2E, cross-OS
  service/self-host checks, local daemon/session continuity, installer/binary
  smoke, and Docker release-asset compatibility. It does not publish, deploy,
  promote, submit to stores, or run credentialed live-provider scenarios.
  Those provider scenarios remain an explicit custom/provider-contract run,
  and native/store publication remains owned by release automation. `deep` is
  never a normal-release dispatch.

The workflow derives source-check depth from the selected public profile; a
caller cannot select a second checks profile. MySQL, cross-platform service,
and installer/updater trust-root gates are selected by the affected diff rather
than every server, CLI, preview, or stable candidate.

An explicit maintainer may refine the heavy upgrade/continuity suite selection
or waive exact-SHA source certification with a bounded reason. That source
waiver also skips the source-only MySQL and platform-service gates; the workflow
reports the evidence as `WAIVED`, never `PASS`. Candidate identity, artifact
integrity, binary smoke, signing/notarization, release authorization, and
installer/updater trust-root checks remain hard contracts on this shipping line.

Waivers are deliberately narrow and recorded in the terminal release status:

| Approval | May bypass | Never bypasses |
| --- | --- | --- |
| `waive_ci` with a reason, for stable releases that omit CLI, run on GitHub | exact-SHA source CI plus source-only MySQL and platform-service checks | trust-root checks, candidate identity, signing, artifact verification, binary smoke, or publication authorization |
| `waive_validation_suites` with a reason | selected risk-based suites such as installer, continuity, or Docker compatibility checks | `artifact-verify` and `binary-smoke` |
| guarded branch reset | fast-forward-only branch topology | release admission, candidate verification, or publication checks |
| Qualified V4 activation approval | only the separately named irreversible activation | ordinary release approval or any other validation |

Do not translate “test-only failure” into a blanket waiver. First identify the
incorrect test or harness at its owner; use a bounded waiver only when the human
explicitly accepts the missing evidence for this exact candidate.

The slow test lane contains two pinned server-v0.2.1 regressions for pending
queue and first-prompt behavior. They are exact tests, not a general
compatibility verdict. The release agent selects them when the actual diff can
affect those seams and reports precisely what they prove.
Broader installer, platform, provider, mobile, and historical-version checks
remain risk-selected deep certification. No suite name emits a general
compatibility verdict.

The root `release_preflight` runner admits repository, workflow ref,
workflow-control SHA, actor and exact source once. Scheduled dev and approved
standard releases then consume the same channel planning and execution owners.
The channel's `plan` runner
resolves resume evidence, plans the candidate, projects its release notes,
admits shared validation evidence and computes deploy intent. Reusable
descendants inherit the admitted root's GitHub-owned caller identity; direct
dispatches retain their own ref and actor admission.

The contract is public so callers can select and verify the right evidence;
the operating procedure is private. Resolve it for an absolute checkout with:

```bash
hmaint release bootstrap --repo <absolute checkout> --json
```

Use the returned private skill rather than copying a private release policy
into this repository. A human go-ahead is required before any non-dry release
dispatch. One approval covers the reviewed source, notes, versions, profile,
scope, materialization and ordinary publication. Materializing unchanged
approved inputs does not require another approval. Qualified V4 activation is
not implemented or offered in this release line; historical callers requesting
it are refused. The go-ahead must name the selected profile and the exact SHA of the
candidate whose evidence was reviewed. Do not substitute a branch name or a
moving channel pointer for the exact SHA.

Run private release authority on the configured macOS host, where Keychain and
native release prerequisites live. An agent already operating on that host may
invoke the provisioned `hmaint` executable directly even when the repository
path is a mounted VM workspace. An agent operating inside the managed Linux VM
must keep source work in the VM and use the configured Stack `mac-host`
execution/broker path; credentials must never be copied into the VM. Confirm
the transport with `yarn ghops auth status` and confirm repository identity with
real paths and exact Git SHAs—similarly named host and VM checkouts are not
interchangeable.

On the Mac host, use
`/Users/leeroy/Documents/Development/happier/maintainers-tools/bin/hmaint`
directly and prove that exact wrapper with
`/Users/leeroy/Documents/Development/happier/maintainers-tools/bin/hmaint --help`;
there is intentionally no required `hmaint --version` command. Do not resolve a
different copy from `PATH`, invoke the maintainer CLI's internal JavaScript
entry point, or install a second conductor inside the VM. This 0.2 checkout
does not contain `hstack-exec`. From the managed Linux VM, first enter an
existing configured 0.3 checkout and invoke its launcher there, not from a 0.2
working directory. The launcher projects the invocation directory remotely;
its optional `--cwd` selects only a directory within the synchronized 0.3
checkout, not a different release repository:

```bash
cd <absolute-0.3-checkout>
./apps/stack/bin/hstack-exec --target=mac-host -- \
  /Users/leeroy/Documents/Development/happier/maintainers-tools/bin/hmaint release bootstrap \
  --repo <macOS-mounted-absolute-checkout> --json
```

The launcher's owning checkout and `hmaint --repo` target are independent.
`--repo` names an independently verified Git root available to the conductor.
The existing synchronized source mirror can supply that root; a separately
maintained product checkout on the Mac is unnecessary. Keep authoritative source
work in its owning checkout and verify the synchronized path rather than
inferring a translation from a VM path.
If the launcher, configured `mac-host`, Mac wrapper, or synchronized target Git root
cannot be proved, fail closed; do not translate paths by inspection or fall back
to a VM-local conductor.

For preview/production, the public `happier.release-dispatch-plan.v3` dry-run
response includes
`hostedDispatch`: the repository, workflow, control ref, and complete string
inputs for the approved source/control SHAs, operation/attempt, modes, profile,
policy, and approvals. The private conductor submits that transport directly;
local `gh` dispatch uses the same serialization. Planning needs no GitHub token,
including when explicit source/control SHAs and a CI run ID are supplied. Hosted
admission still checks trusted workflow refs, the approved control/source SHAs,
and the release actor before privileged work.

Approved-packet runs negotiate `approved-release-packet-v1` through the public
release contract. The packet has kind `happier.approved-release-packet.v1`, the
analyzed `baseSha`, `releaseId`, the complete approved canonical changelog in
`notes.content`, an exact component `versions` map, and the reviewed public
dispatch-plan v3 in `intent`. The public materializer owns the approved child;
the final planner replays and compares the complete approved intent before
private admission and dispatch, including nondefault policy and SDK approvals.
Packets start at `attempt_1` without a resume origin. Existing failed-run resume
preserves that grant and changes only the origin, next attempt, current control
SHA and CI binding through the existing resume checks.
Materialization refuses a `preview` source: production promotes that already
validated candidate through its prepared operation and never writes a new
notes/version child onto `preview`.
`run --operation-id <id>` remains available for an already prepared operation.

The `v0.3` control ref is admitted by workflow code but cannot publish yet.
Before enabling publication, the release owner must first add a `v0.3` branch
ruleset matching `dev`, then add `v0.3` to the `release-shared` environment's
deployment branch policy. Preserve that order so an unprotected control ref
never gains access to the release environment.

Before changelog/version materialization, the release agent runs
`node scripts/pipeline/run.mjs release-analyze ...` over the actual source
range and completes the semantic compatibility review while inspecting that
same diff for notes and version recommendations. After commit/push, only an
unexpected runtime-reachable delta invalidates the affected analysis.

Run `hmaint release run --repo <absolute checkout> --packet <absolute JSON path>`
with the approved packet. The public materialization owner writes the approved
canonical notes and exact component versions and commits only those paths.
The private conductor pushes the child, waits for its exact-SHA canonical CI,
then admits once and dispatches. The final plan must preserve the approved
scope; another dev merge does not
require another editorial or version pass or a second ordinary publication
approval. Unexpected runtime-reachable or scope changes require a refreshed
decision. Dependency, script, native-content, runtime-version and generated
runtime input changes still receive full source CI.

The release-control speed follow-up adds a narrow exception in the existing
`tests.yml` CI planner: a push changing only canonical notes and supported
materializer JSON version fields can select note projection checks and child
packaging instead of broad runtime suites. The classifier compares JSON content,
not just filenames. It proves that the previous
push SHA is an ancestor with successful canonical full-source CI, downloads and
validates that run's lane summary, and validates the final commit's canonical
note projections plus the projection contract suite and build-smoke packaging.
The new completed run and
summary identify the final child SHA; a parent run ID is never accepted as child
evidence. Missing, expired or insufficient baseline evidence selects full source
CI with an explicit diagnostic. An earlier metadata-only run is not a full-source
baseline, so repeated editorial pushes can fall back to full CI. This follow-up
must be integrated before relying on the shortcut; it changes no waiver policy.

### Targeted bug-fix releases (release-control follow-up)

Choose scope deliberately from `release-analyze` over the actual range, including
its shared-package and packaged dependency impacts. Use the existing
`deploy_targets` input to bound both deployment and artifact publication. The
follow-up removes independent change-flag fanout that previously built excluded
products; `force_deploy` remains limited to selected products. Resume preserves
the saved scope and candidate identities. This is an explicit selection, not an
automatic folder-only scope inference.

| Fix scope | Existing release inputs | Retained work |
| --- | --- | --- |
| UI web and compatible OTA | `deploy_targets=ui`, `ui_expo_action=ota`, `ui_desktop_mode=none` | UI web and matching-runtime OTA; excluded CLI/server, desktop and stores keep their versions/assets |
| CLI | `deploy_targets=cli` | CLI npm, signed platform binaries and selected dev-box image; excluded UI/server/stack stay unchanged |
| Server | `deploy_targets=server` (add `server_runner` when publishing the runner package) | Selected server runtime/deployment and relay image; runner npm only when selected |

Materialize only selected component versions, preserving publication's existing
version checks. Include every affected product required by a shared dependency
or compatibility change. Native dependencies/configuration/runtime-version
changes need new native binaries; OTA cannot repair those changes or reach an
incompatible installed runtime. An all-product release remains all-product.

On development nightlies, local Android builds with `fingerprint_mode:
if-changed` compare against the matching platform/profile baseline on
`ui-mobile-dev`. A missing baseline requires one native build. Trusted workflow
control owns the build helper even when the candidate predates that helper.
Android publishes its baseline after APK publication in a separate trusted job.
Local iOS fingerprint skipping and baseline publication are disabled: a successful
waited upload does not confirm App Store Connect processing, and the existing
TestFlight reconciliation request carries no fingerprint metadata or originating
artifact ID. Local iOS builds ignore any earlier upload-era baseline. Candidate
build jobs have read-only repository contents permission. APK asset pruning
preserves other platform baselines.
An unchanged native build returns a successful skip result: OTA can still publish,
APK signing and TestFlight reconciliation have no new artifact to process.
Issue snapshots run alongside candidate preparation; issue advancement still
waits for the snapshot and verified promotion.

Development OTA compatibility uses `scripts/pipeline/expo/project-fingerprint.mjs`
for both native pipeline builds and credential-free OTA preparation. It runs the
installed Expo fingerprint tool with the resolved EAS profile environment and
without dotenv or EAS environment acquisition. The UI fingerprint configuration
sorts autolinking object keys and excludes publicdev release versions/build counters;
native dependency and configuration changes still change the runtime. Existing dev
binaries retain their baked runtime: install the next nightly binary after this fix.
Preview and production native store builds and OTA now share the fixed
`happierExpoRuntimeVersion` from `apps/ui/package.json`, resolved by
`scripts/pipeline/expo/mobile-release-environments.mjs` (including APK profiles).
Stable OTA publication also targets the installed 0.2.25 Play AAB, App Store IPA,
and GitHub APK fingerprint runtimes associated with the `0.2.14-native` compatibility
family. A bumped native runtime targets its new family; it never sends incompatible
JavaScript to those older binaries. The target list lives in
`scripts/pipeline/expo/mobile-release-environments.mjs`. Remove a legacy runtime
only after EAS shows no launches on it following a new store build. Explicit
`ota-update.mjs --runtime-version <id>` still targets only that runtime.
Source CI compares canonical production iOS and Android fingerprints of the latest stable
release and the current source, from independent dependency installations, and refuses a
native change without a fixed runtime bump (`NATIVE_RUNTIME_BUMP_REQUIRED`). The stable
release is the baseline on every push, so a superseded run cannot hide a change, and one
bump covers every native change until the next stable release. Once the runtime differs
from stable, there is nothing left to compare. Both sources use the current fingerprint
normalization so release labels and counters do not require a store build. A fixed
runtime change itself requires a store build so that binaries can receive that runtime.
The bump comparison excludes files sourced only from the app-config require graph
(Expo’s `expoConfigPlugins` reason), while retaining resolved Expo config, native
directories, autolinking, external native assets and build inputs. Runtime hashes
used for OTA and native builds keep their existing normalization unchanged.

### Early preparation (release-control follow-up)

Exact-source credential-free OTA exports and unsigned Tauri desktop builds can
start once their source/product admission is satisfied, alongside unrelated
software builds. The existing workflows expose preparation and consumption
phases and reuse their existing named artifacts within the same workflow run.
Consumers validate source, environment and version metadata before using those
bytes. Signing/notarization, updater signatures, checksums and publication retain
their existing admission and verification boundaries. Credential-bearing native
iOS/Android build/submission jobs remain behind those boundaries. This is a
preparation scheduling change, not a measured release-time guarantee, and is
available only after the follow-up workflow controls are integrated.

`node scripts/pipeline/run.mjs release --release-profile integrated` is the
normal preview path; preview and dev default to `integrated`, while production
defaults to `stable`. `stable` remains a normal dispatch only after its
additional manual evidence is complete. `deep` is deliberately rejected by the
normal dispatcher.

The profile contract describes self-hosted independent upgrade evidence; it
does not require a fleet wait, global cutover, or synchronized deployment.

### Preparing a pinned candidate (release-control follow-up)

The follow-up conductor implementation accepts
`hmaint release prepare --source-sha <full-40-character-sha>` alongside the
existing prepare options. Omitting it selects the current source-branch tip.
The selected commit must exist in the target repository and be reachable from
the source branch. Later merges do not replace the saved candidate: revalidation,
exact-SHA CI evidence (or the existing explicit waiver), promotion and resume
continue using that SHA. Including newer work requires a new prepare operation.
This source selection is separate from workflow-control authorization.

Promotion fast-forwards the target branch to the candidate itself. A target
already ahead of, or divergent from, that candidate still fails the existing
fast-forward guard. Synchronizing a published candidate back into development
is different: it preserves newer dev commits when dev already contains the
candidate, but still rejects divergent history. Only this synchronization caller
opts in; preview/main destinations remain exact. Candidate binding and immutable
publication keep their exact-equality checks before channel promotion.

Normal release issue snapshots intersect the open stage queue with correction
references in the exact candidate's cumulative commit ancestry. Use a
`Refs`, `Fixes`, `Closes` or `Resolves` line naming the issue in correction
commits identifying the complete correction; older references remain eligible
after branch promotion. Missing references and issues with newer reference-bearing
work on canonical dev stay queued with an explicit provenance diagnostic.
Candidates outside canonical dev ancestry fail closed. The active channel
workflow snapshots the eligible source/dev and historical preview queues for
the selected candidate.

### Active release flow: dev → stable

Preview is retired in the canonical release-ring catalog. New release plans, dispatches, and publishers omit or refuse it; combined preview/production publication is unavailable while retired. The alpha channel on 0.3 is unchanged.

Prepare and approve the exact development candidate through the existing private conductor, then publish production with `confirm=release dev to main` (or its existing guarded reset form). On 0.3 that historical phrase selects `v0.3`; on 0.2 it selects `dev`. The source review, selected validation, publication approvals, and post-publication verification still apply. Stable completion advances proven source/dev and historical preview issue snapshots directly to `stage:stable`.

npm `next` stays frozen at its last preview version; do not repoint it to `dev`. Use the managed dev installer for current dev builds. Starting with the next stable publication, Docker `:preview` follows the stable publisher as an additional tag on the same image, without a second build. Other preview artifacts and hosted deploy branches remain frozen.

The sections below preserve the previous preview topology and recovery context. Their preview publication instructions are inactive while the catalog marks preview retired; they are not an exception to release admission. A final notice-bearing preview release or pinned mobile OTA requires a separate release-owner decision because ordinary retirement admission refuses preview. Local source changes do not establish that either has shipped.

### Historical preview release (dev → preview)

When you want to publish/deploy a new preview build:

1. Run **RELEASE — Publish (preview + production)** with:
   - `environment=preview`
   - `confirm=release dev to preview`
2. The workflow runs the configured checks against already materialized release-note/version source.
3. Deploy/publish steps use that exact admitted SHA, then the workflow promotes `dev` → `preview` only after every selected product has succeeded.
4. After post-promotion verification, the workflow advances its pre-promotion snapshots of open `stage:source` and `stage:dev` issues to `stage:preview`.

### Historical production release (preview → main)

When you want to ship what’s currently in `preview` to production:

1. Run **RELEASE — Publish (preview + production)** with:
   - `environment=production`
   - `confirm=release preview to main`
2. The workflow deploys/publishes from the exact admitted preview SHA, then promotes `preview` → `main` only after every selected product has succeeded (fast-forward by default; guarded reset is available).
3. After post-promotion verification, the workflow advances its pre-promotion snapshot of `stage:preview` issues to `stage:stable`.

Notes:

- Urgent path (avoid preview): `confirm=release dev to main` (or `reset main from dev`). Because that candidate comes from `dev`, it advances proven snapshotted source/dev and historical preview corrections to stable. Unproven corrections remain queued.

### Historical combined preview and production release (dev → both)

Preview publication and the `preview-and-production` target are retired. New
plans and dispatches reject both targets; `release.yml` no longer includes
preview planning, preparation, promotion, or combined issue bookkeeping.
Use the active dev → stable flow above for new releases. Production may still
promote an explicitly approved historical preview source.

Historical workflow and artifact identities remain recognized by the canonical
resume resolver; retaining them does not restore preview publication or combined
dispatch. The active channel workflow owns issue snapshots and advancement,
including historical preview corrections proven present in a stable candidate.

### Release status and recovery

New scheduled and manual dev runs write `happier-release-status-dev`. Combined historical
operations use `happier-release-status-preview` and
`happier-release-status-production`; existing single-channel standard operations
retain `happier-release-status`. The canonical
`scripts/pipeline/release/resolve-release-resume.mjs` owns origin, channel, source
and artifact admission. It recognizes historical `nightly-dev.yml` origins and
their unscoped status/artifact names explicitly; that compatibility does not
restore the old workflow or permit arbitrary origins.

Use GitHub's failed-job rerun when workflow control is unchanged. For a standard
operation whose control changes, resume its prior run through `hmaint`; each
channel reads its own terminal status artifact and reuses only verified work for
that channel. The conductor commands below apply to standard operations, not a
manual dev release. For dev recovery after a control correction, dispatch
`release.yml` on `dev` with `channel=dev` and `resume_run_id=<terminal-dev-run-id>`.
This uses the same canonical resume resolver, actor guard and fixed dev policy;
no dev confirmation or operation ID is required.

Successful native flows remain reusable when the candidate source differs from
the origin run's workflow-control SHA. Candidate-bound status must match the
authorized source and operation, and the exact origin run's channel-specific
native jobs and required build steps must have succeeded. A control correction
alone does not invalidate that evidence or require rebuilding and resubmitting.

Desktop recovery prefers that channel's unexpired finalized updater artifacts,
bound to the exact origin run and SHA-256 archive digest. Restoring them does not
rebuild, re-sign, or re-notarize their payloads. Missing finalized platforms use
admitted unsigned candidates where available, otherwise build normally. The
trusted recovery control still prepares the publication envelope, verifies all
updater signatures, and runs the applicable desktop-setup gate before production
publication. Full release callers forward the canonical resolver's admitted
artifact maps and original run number. Historical nightly artifact names are
translated only by the canonical resume resolver, not by a second release path.
For dev recovery, dispatch `release.yml` on `dev` with `channel=dev` and
`resume_run_id=<terminal-dev-run-id>` (optionally its `ci_run_id`). Standard
recovery continues through `hmaint` as described below.

For graph-backed releases, the operation checkpoint records mobile and desktop
node results and their hosted run IDs. Resume the release when one of those
phases needs another attempt. The original build result supplies the identity for
TestFlight reconciliation. A successful submission is separate from public store
availability. Historical origins still use source-bound artifact and job evidence
when the resolver recognizes it.

For a same-SHA transient failure, retain successful jobs and rerun only the
failed jobs and their dependents:

```bash
gh run rerun <run-id> --repo happier-dev/happier --failed
```

For a standard release's control/test-only correction, wait until the origin run is terminal and
then resume the existing conductor operation. Prefer the completed origin with
the richest individually verified candidate and downstream evidence; the most
recent run can be a worse origin when it failed during admission before
re-verifying candidates.

```bash
hmaint release resume \
  --repo <absolute-checkout> \
  --operation-id <operation-id> \
  --origin-run-id <completed-origin-run-id> \
  --confirm "resume <operation-id> from run <completed-origin-run-id>" \
  --json
```

Resume is valid only when source, package/build inputs, signing inputs, and
immutable candidate bytes are unchanged. A candidate-reachable change requires
a new prepared release. Never dispatch the privileged release workflow
directly as a substitute for the conductor.

Issue availability uses `stage:source` → `stage:dev` → `stage:stable`, as documented in `docs/issue-triage.md`. `stage:preview` remains recognized as historical evidence. Stable releases snapshot source/dev and historical preview queues, then use the existing candidate ancestry proof before advancement. Retirement alone never moves a label. Failed channels, dry runs, and standalone surface retries establish no new availability. Reconciliation re-reads each issue and preserves unrelated labels; it never comments or closes issues.

Deploy branches typically include `deploy/<env>/ui`, `deploy/<env>/server`, `deploy/<env>/website`, and `deploy/<env>/docs` (depending on what changed and which options you select).

Release/deploy-ref promotion requests both Contents and Workflows write permission from
the release app: moving a branch to a source commit can change `.github/workflows`
even when the deployed component itself is unchanged. Asset-only publishing
tokens retain their narrower scope.

`website` and `docs` are independent release targets. Either may be selected
without the other, and each has its own change decision, deploy job, status
surface, and recovery evidence. Their publication remains independent within
the selected active channel.

Each immutable product consumes its own artifact and applicable upgrade
verification before promoting its rolling release. A failed sibling does not
hold a verified product's promotion or an unrelated deployment. Products that
consume CLI or server artifacts still wait for those inputs, and required
platforms remain a single product's verification cohort. The channel summary
retains every selected failure or pending result; one published product does
not make the selected release complete. Resume reuses completed products
through the existing resolver. Issue availability advances only after the
whole required channel outcome is verified.
Selected web deployment also waits for its own candidate's signature and source
identity verification before promoting the UI deploy branch.

Channel branches move last: a failed selected publication or deployment prevents
`main`/`preview` promotion without rolling back successful sibling products.
Immutable and rolling component releases explicitly suppress GitHub Latest during
publication. After production channel promotion, the workflow marks the selected
immutable component candidates Latest; GitHub has one repository-wide Latest pointer. Preview
prereleases remain ineligible. Terminal status records channel and Latest failures
separately while preserving each product's published, pending, or failed outcome.
These workflow changes apply to the next release dispatch; they do not alter
already-published releases.
A configured Homebrew tap is a selected CLI distribution: it waits for the CLI
verifier and rolling publication, contributes its own status, and must finish
before the channel branch moves. An unconfigured tap remains unselected.

A verified resume origin with no built immutable candidates restarts builds under
the same prepared operation, with one message from the resume resolver. Origins
with candidates continue reusing those candidates.

Linux Tauri jobs acquire prerequisites through
`.github/actions/install-tauri-linux-dependencies`. Bundled WebKit downloads the
exact content-addressed SDK release asset and verifies its SHA-256 before
extraction, installation and the existing ABI/runtime validation. There is no
cache fallback or source compilation in a release finalizer. System runtime and
packaging dependencies remain installed on every job.

Before the first release using this path, enable GitHub release immutability for
the repository and explicitly run `build-webkit-sdk.yml` on its approved control
ref. That separate workflow builds and validates Ubuntu 22.04 x86_64 once per
recipe (builder workflow, dependency action, source build script and runtime
validator), uploads the archive and checksum to a draft, then publishes it. An
existing version is never overwritten. Run it again only when those inputs
change; a missing asset fails visibly and requires publishing that exact SDK.
GitHub's [immutable releases](https://docs.github.com/en/repositories/releasing-projects-on-github/managing-releases-in-a-repository)
lock published assets and tags. Enabling this repository setting and publishing
the initial SDK are operator prerequisites, not actions performed by source CI.

### Release scheduling and dependency caches

The dev iOS build and submit run in a separate release graph through the
hosted iOS and shared Linux placements. The coordinator records the child run
URL and releases the dev channel without waiting for iOS. The TestFlight
follow-up uses the original IPA build number and app version.

Dev desktop delivery is optional. Its graph surfaces show failures and identify
the affected runs. The coordinator waits for desktop phases that started, and
a desktop failure leaves required dev publications eligible for verification.
Resume the exact operation to recover unfinished desktop nodes.

Unsigned desktop candidate preparation begins after exact-source validation.
Signing and publication continue to use that admitted source.

Hosted server and UI images build from verified immutable candidates. Public
Docker publication waits for CLI rolling promotion when the release selects
CLI. When the release also deploys the server, the hosted server image finishes
first so the two publishers write shared registry tags in order.

Dependency caches retain Yarn package downloads, keyed by runner OS, `yarn.lock`
and Yarn configuration. Workspace version bumps do not invalidate this cache;
the frozen dependency install still runs on a cache hit.

### Release authority and binary integrity

On the next release dispatch, the server binary builder exports and precompresses
the channel-specific embedded UI once, then stages that same output into every
target archive. Both Darwin archives are signed, notarized and verified
concurrently on one macOS signing runner. The job waits for both results before
uploading either signed handoff; either failure prevents publication.

Trusted server and CLI publication, and candidate verification, reuse the
isolated signing dependency installer. Candidate builds retain their full build
dependencies and no publication credentials. Source identity, notarization
evidence and Minisign verification remain required before publication.

Hosted workflows pin operating-system image versions, including runner labels
provided by matrices, expressions, and output mappings. Image upgrades are
deliberate workflow changes; run
`node --test scripts/release/workflow_runner_images.contract.test.mjs` to check
that floating runner labels have not returned.

The default privileged conductor dispatches the hosted workflow, but the
semantic release phases remain script-owned. `release-analyze` performs
changed-seam planning and `release-validate` runs selected evidence. GitHub YAML
supplies triggers, permissions, runners, credentials, OIDC, matrices, and job
wiring.

CLI, HStack, server runtime, and UI web releases run the same graph from an
owner-controlled Mac or the GitHub coordinator. From a clean, pushed control
checkout with the release Keychain bundle and Developer ID identity installed,
run:

```bash
node scripts/pipeline/run.mjs release --run local --channel dev --source-sha <sha> --ci-run-id <id>
```

Local production and hotfix execution takes a hmaint-approved intent.
A release started on the Mac can publish Docker images and the
configured Homebrew formula through GitHub nodes. Server and UI web deployments
dispatch the protected deploy workflow with the image digests issued by the
Docker node. Selected website and docs deployments dispatch their respective
promotion workflows on GitHub, where the Cloudflare credentials live. Dev
releases publish development artifacts without deploying. A dev Docker failure
appears in release status and leaves rolling verification eligible on either
host. Each deploy runs independently, so a server rollout refusal leaves a
selected UI deployment eligible to proceed. A CI-waived stable release runs on
GitHub, where source validation supplies the release contract
evidence the waiver does not cover.
Hotfix releases require exact-SHA CI.
Use `--dry-run` with that intent to build unsigned candidates. Windows, Linux
ARM64 PTY, and npm work are dispatched to hosted placement jobs. Dev reports
the npm run URL when publication continues after the CLI is usable. Stable
branch promotion, GitHub Latest, and stable issue labels wait for npm.

For a local dev release, `--deploy-targets ui` includes web, mobile and desktop
when no UI phase options are supplied. To release only web, add
`--ui-expo-action none --desktop-mode none`. For a local dev OTA-only release, use
`--deploy-targets ui --ui-expo-action ota --desktop-mode none`. For desktop-only
publication, use `--deploy-targets ui --ui-expo-action none --desktop-mode build_and_publish`.
Local OTA and desktop operations can use an approved hotfix intent with web
publication excluded. The release graph publishes shared release-notes assets
for production UI releases. Run production native builds through the hosted
coordinator so its checkpoint records successful build and submission for
hotfix baseline selection.

Resume a local dev release with `release --resume <operation>`. To resume specific nodes,
pass their IDs from the operation status, for example `--nodes npm:publish`. The runner
also completes their unfinished prerequisites and keeps the remaining nodes in the checkpoint.
The operation checkpoint is saved at
`~/.happier/release-operations/<operation>/release-status.json`.
It records hosted runs by ID so resume can reattach, and a published immutable
candidate is verified before it is reused. For a hosted release, the coordinator
reads the graph operation checkpoint from the original release run.

The release graph passes verified product versions to Docker and Homebrew.
The hosted channel uses the recorded graph outcomes for its final verification,
promotion, issue updates and release status.
CLI and HStack share one Windows launcher build, also used for their npm packages.
The npm node publishes the selected CLI, Stack, and server-runner packages through GitHub OIDC.

Immutable candidate verification reads metadata and asset IDs through the shared
transfer helper, with three attempts by default for transport or parse failures.
HTTP 403 and 404 fail immediately. Retries replace partial asset files and retain
the existing before/after release snapshot and source identity checks.

A successful `npm publish` completes tarball publication without registry/CDN
readback. Resume still checks existing-version integrity and repairs a stale
dist-tag when authorized. A failed publish still checks whether its exact tarball
landed before reporting failure.

When a hosted run fails, use native failed-job rerun if workflow code and
candidate bytes are unchanged. If workflow control changed, resume the failed
standard operation through `hmaint release resume`; a new attempt reuses exact published
immutable candidates from the prior run, including candidates whose verification
failed. Reuse skips rebuilding and signing;
the candidate verification jobs still run before promotion. Any
release-output-affecting source change requires new release outputs.

For standard operations, use this decision table instead of restarting the full graph:

| Evidence | Recovery |
| --- | --- |
| Same control SHA; transient runner, download, read-only API, or safely recoverable external failure | `gh run rerun <run-id> --failed` |
| Corrected workflow control, tests, or validation; unchanged candidate bytes; terminal origin with verified candidates | `hmaint release resume` from the richest valid origin |
| Published immutable candidate; verification failed; unchanged candidate bytes | `hmaint release resume` binds the published version and re-verifies existing bytes without rebuilding |
| Legacy status omitted the published candidate version | Resume resolves a unique public product/channel release whose lightweight tag points to the exact authorized source SHA; missing or ambiguous identity fails closed |
| Changed source, package/build dependency, signing input, or immutable candidate bytes | Prepare a fresh release |
| Ambiguous publication mutation | Inspect the canonical remote state, then use the owning recovery-aware job; never blind-retry |

Independent jobs should be allowed to finish so one attempt exposes every
reachable failure. Publication and trust-dependent jobs still remain gated by
their real prerequisites: a consumer cannot be tested before its candidate
exists. Poll long builds, notarization, store submission, and publication every
5–20 minutes and use step-level progress plus the owning timeout; duration alone
is not failure evidence.

For a corrected non-secret Linux lane, follow the exact manual-dispatch,
exact-SHA binding, runner-pool, and failed-job rerun recipes in
`.agents/skills/happier-ci-stabilize/SKILL.md`. Focused dispatch remains
diagnostic evidence and does not replace the final canonical exact-SHA CI
required by release policy.

### npm trusted-publishing identity

npm [validates the calling workflow identity](https://docs.npmjs.com/trusted-publishers/)
for an OIDC publication through a reusable workflow. Every npm package published by this release graph
must therefore trust `release.yml` in `happier-dev/happier` for scheduled dev and
standard operations, with the `release-shared` GitHub environment. Reusable
`release-channel.yml` and `release-npm.yml` do not replace that top-level caller.
Changing a workflow display name or adding another reusable call does not change
the npm caller identity. Historical combined run
status remains resumable after the old wrapper is retired. Registry-side trusted
publisher configuration must be verified by the release owner before publishing;
local workflow tests do not verify npm's configuration. Register the workflow filename
without `.github/workflows/`. Publishing uses only trusted publishing: the publish
jobs inject no npm token and set no `registry-url` (setup-node would export a
placeholder token). The packages' npm setting "Require two-factor authentication
and disallow tokens" keeps it that way; do not add a long-lived `NPM_TOKEN` fallback.
`ENEEDAUTH` in all npm publisher jobs while the release actor and OIDC steps are
otherwise healthy usually means the top-level caller is absent or mismatched in
npm's trusted-publisher configuration. Verify the package/version in the npm
registry after publication rather than relying only on the workflow badge.

The scheduled `dev` release uses that same top-level `release.yml` identity. It
promotes the verified CLI candidate first, then calls
`release-npm.yml` with `channel=dev`, `npm_tag=dev`, and the exact candidate SHA and
version. This publishes `@happier-dev/cli@dev`; stable uses `latest`, while retired
preview's `next` stays frozen. The reusable workflow retains `release-shared`,
OIDC and provenance permissions through each call hop. Environment reachability
and npm's package-level trusted-publisher configuration are separate prerequisites.

For CLI, stack, server-runtime, and UI-web binary releases:

1. The hosted workflow binds the authorized source commit once.
2. It creates or resumes the version-tagged Release as a draft, uploads missing
   assets, and remotely verifies every asset's bytes before publishing the draft.
   Failed uploads or audits leave the draft private for retry. Existing public
   immutable releases are verified without adding assets or changing visibility;
   missing or different assets fail. Tags and existing bytes are never moved or
   clobbered.
3. It downloads that Release and verifies the complete checksummed and signed
   asset set.
4. A separate promotion step projects those exact bytes into the rolling
   Release, downloads them again, and checks byte equality, checksums, and the
   minisign signature.
5. Promotion creates or reuses one SHA-qualified staging draft, uploads the
   complete unversioned rolling asset set, and audits that draft by Release id.
   Older staging drafts for the same rolling tag are removed.
6. If a predecessor exists, promotion preserves it under one bounded backup tag,
   moves the audited staging Release onto the real rolling tag, requires the
   publication acknowledgement to name that same audited Release id, and then
   removes staging and backup refs. It does not download the complete bytes a
   third time after that acknowledgement. Recovery restores
   the predecessor when an interrupted attempt left only the backup visible.

The immutable version-tagged Release remains available throughout. Re-running
the same promotion reuses and re-audits the same-SHA staging draft or recognizes
an already exact rolling Release; it does not create a second publication owner
or blindly append assets to a partial rolling Release.

Immutable publication audits and all rolling-promotion asset downloads share
the read-retry owner in `scripts/pipeline/github/lib/release-asset-transfer.mjs`.
They reuse the existing transfer budget: `HAPPIER_PIPELINE_GH_RELEASE_UPLOAD_RETRIES`
(three attempts), `HAPPIER_PIPELINE_GH_RELEASE_UPLOAD_RETRY_DELAY_MS` (2,000 ms),
and `HAPPIER_PIPELINE_GH_RELEASE_TRANSFER_TIMEOUT_MS` (ten minutes per command).
The legacy `UPLOAD` names already govern publication audit reads as well as
uploads. A failed read restarts with a truncated or clobbered local destination;
retry warnings retain the original error. Transient transport failures and
`gh`'s `unexpected end of JSON input` are retryable reads, not evidence that an
artifact is corrupt. Authorization failures and other permanent errors stop
immediately. Byte, checksum, and signature verification remain outside retries,
and a read retry never repeats a publication mutation.

### Desktop macOS build tooling

Repository desktop builds use the shared UI tooling adapter
`apps/ui/scripts/tauriActoolEnvironment.mjs`: the release pipeline's build/bundle
commands, `hstack build --tauri`, and UI `tauri:build:*` scripts all consume it.
It temporarily wraps the resolved Xcode `actool` executable to reopen stdin on
`/dev/null`, preserving arguments, environment, exit status, and layered icons.
The native Node Tauri CLI otherwise closes inherited stdin at exec, which can
leave Apple's persistent `ibtoold` helper failing on later invocations too.
The adapter warns when active and removes its private executable directory when
the command settles; it does not restart shared Apple helpers or set private
Apple process-registry options. Raw third-party `tauri` invocations are unchanged.
Remove the adapter and its callers once the pinned CLI includes
[the upstream captured-command stdin fix](https://github.com/tauri-apps/tauri/pull/15991),
then verify a real layered-icon bundle with a fresh macOS build worker.

### Production mobile store publication (development follow-up)

New Play Store AABs built from this source include only `armeabi-v7a` and
`arm64-v8a`. They cannot be installed from Play on x86 Chromebooks or emulators.
Direct-download release APKs remain arm64-only; local development profiles keep
their existing architecture selection. This changes future builds, not binaries
already published to Play.

This follow-up is source-level release automation, not evidence that an existing
App Store or Google Play version is public. Use these controls only after the
store-publication changes are integrated into the trusted workflow checkout.
Production native publication uses the existing mobile release workflow and
approved source; preview/dev distribution keeps its existing TestFlight and
Android internal-track behavior.

Store copy comes from the canonical v2 release-note projection of
`apps/ui/CHANGELOG.md`. Publication requires `appStore.whatsNew` for iOS (at most
4,000 characters) and `playStore.whatsNew` for Android (at most 500 characters).
The bundle must match the release id, exact source SHA, and UI marketing version
of the submitted binary. Missing copy or a mismatched binding fails publication;
recovery cannot substitute notes from the moving control checkout.

On iOS, EAS submission uploads the binary to App Store Connect; it does not
submit the production version for App Review. The follow-up resolves the exact
processed build, creates or reuses its App Store version, applies the approved
What’s New text on every existing version localization, and submits App Review with `AFTER_APPROVAL` and no phased
release. Existing TestFlight groups and Beta App Review are separate optional
distribution steps; no TestFlight group is required for production publication.
[Expo's submission guide](https://docs.expo.dev/submit/ios/) distinguishes the
upload from App Review, and [Apple's release options](https://developer.apple.com/help/app-store-connect/manage-your-apps-availability/select-an-app-store-version-release-option)
describe automatic publication after approval.

Android local AAB builds and every Android store submission use
`scripts/pipeline/expo/verify-android-page-size.mjs` before artifact publication
or upload. It checks every arm64-v8a and x86_64 ELF LOAD segment in all bundle
modules and the APK alignment requested by `BundleConfig.pb`. Uncompressed
libraries require `PAGE_ALIGNMENT_16K` or higher; AAB ZIP offsets themselves are
not APK offsets. A failure lists the offending libraries and requires a native
rebuild, not a store-only retry. See [Android's page-size guidance](https://developer.android.com/guide/practices/page-sizes).
Nonproduction cloud submissions resolve latest to an immutable store-build ID;
a pending build must finish before verification and submission can proceed.
Prerelease Android verification failures return failure without suppressing a
requested iOS submission; the Android upload is skipped.
The Sherpa JNI CMake owner passes both max-page-size and common-page-size 16384
to the linker; changing the NDK alone does not repair already built libraries.

On Android, the submit owner validates the Play API credential and the bound
notes before upload. For production, the Play Publisher owner uploads the exact
verified AAB directly through [bundles.upload](https://developers.google.com/android-publisher/api-ref/rest/v3/edits.bundles/upload)
and commits its approved localized notes and
`status=completed` together, without a staged `userFraction` or country targeting.
The track update contains only the new release, superseding the previous completed
release; publication-only recovery preserves existing localized notes on the target
release. Prerelease tracks continue using EAS with `--no-wait`. Google defines the full-rollout policy in the
[tracks API](https://developers.google.com/android-publisher/api-ref/rest/v3/edits.tracks).
An accepted edit still reports public availability as unverified: Google review
and [managed publishing](https://support.google.com/googleplay/android-developer/answer/9859654?hl=en)
can delay availability. Inspect Play Console before claiming that users can
install that version.

#### One-time maintainer setup

1. Add `GOOGLE_PLAY_SERVICE_ACCOUNT_JSON` to the repository's `release-shared`
   GitHub environment. Its value is the complete service-account JSON key for
   the existing EAS Android submit account; reuse that account rather than
   creating a second publisher identity. A Firebase `google-services.json` is
   client configuration and cannot authenticate the Play Publisher API.
2. Enable the Google Play Android Developer API in that account's Google Cloud
   project. Follow [Google's API setup](https://developers.google.com/android-publisher/getting_started).
3. In Play Console → Users and permissions, grant the service account access to
   the production Happier app with **View app information (read-only)** and
   **Release to production, exclude devices, and use Play App Signing**. Existing
   grants may already suffice; check them against [Google's permission definitions](https://support.google.com/googleplay/android-developer/answer/9844686?hl=en).
4. Check managed publishing in Play Console's Publishing overview. For
   automatic go-live after approval, turn managed publishing off; when it is
   enabled, a maintainer must publish the approved changes there.
5. Reuse the existing App Store Connect issuer/key configuration and
   `APPLE_API_PRIVATE_KEY`. Confirm that key can edit the production version and
   submit App Review, and complete the app's required metadata and agreements in
   App Store Connect. This follow-up introduces no new Apple secret.

Do not put credential values in logs, release notes, or support reports. A
missing Play secret fails with `missing_play_credential` and a nonzero exit
before binary submission; it does not silently leave a successful production
release at draft. A failed publication after upload is recovered separately
from binary submission.

#### Retry publication of an uploaded binary

Use `build-ui-mobile-local.yml` with `action=retry_store_publication`,
`environment=production`, and `platform=ios` or `android`. Set `source_ref` to the
binary's exact 40-character source SHA and `release_notes_id` to its approved
release id. Set the matching production profile (`profile=auto` selects it).

For iOS, pass `retry_testflight_eas_build_id` for the exact EAS build, or pass
both `retry_testflight_build_number` and `retry_testflight_app_version` for a
local IPA. An EAS submission id is not an EAS build id. For Android, pass
`retry_store_version_code` and `retry_testflight_app_version` for the exact
uploaded AAB. The workflow reads the canonical notes from the candidate source
and calls `scripts/pipeline/expo/store-publish.mjs`; it performs no native build
or binary resubmission.

Keep `retry_android_store_submit` for its existing purpose: resubmitting a
retained AAB when the binary upload itself needs recovery. Once the exact
binary is uploaded, use `retry_store_publication` for notes, review, or rollout
recovery. Do not use native rebuilds or binary resubmission to repair a
publication-only failure.

The retry writes `store-publication-status.json` and adds the observation to the
workflow summary. iOS reports `uploaded`, `processing`, `waiting_for_review`,
`in_review`, `pending_release`, `published`, `rejected`, or `action_required`,
together with the observed App Store state and exact build/version identities
when available. `waiting_for_review` proves review submission, not public
availability; `published` means App Store Connect reports the version ready for
sale/distribution. Processing waits reuse
`APP_STORE_CONNECT_PRODUCTION_PROCESSING_TIMEOUT_SECONDS` (default 3,600 seconds).
An unprocessed build when the wait ends, rejection, or required intervention
fails the retry so it can be recovered visibly.

Apple review-readiness failures report `status=failed`, `code=asc_review_not_ready`,
the HTTP status, and associated validation errors with resource ids, error codes,
and attribute pointers. Correct the named metadata and retry publication; partial
localization updates are reused without rebuilding or uploading the binary.

Android reports `publication_submitted` or `publication_already_submitted` with
`releaseStatus=completed` and `publicAvailability=unverified`. A successful
workflow badge or reconciliation dispatch alone never proves public store
availability.

### Best-effort TestFlight distribution

The native iOS build/submission and App Store processing/group attachment are
separate phases. After the signed build is submitted, the mobile workflow writes
its exact EAS build id or local IPA build identity and dispatches reconciliation
from the current trusted control checkout. Preview/dev use
`retry_testflight_distribution`; the production follow-up uses
`retry_store_publication` with the approved release-note identity, even when no
external TestFlight groups are configured. Release promotion therefore does not
hold a runner or the whole release open while Apple processes a build.

The reconciliation run validates the source ref, environment, profile, app id,
and build identity before querying App Store Connect. A skipped fingerprint build
is an explicit no-op. A failed reconciliation remains visible and can be retried
with the same recovery action; it must not trigger another native build or cause
already verified product candidates to be rebuilt.

A successful dispatch proves only that reconciliation was requested, not that
Apple processed or distributed the build. Attachment errors remain failures in
the follow-up run: a relationship 404 is reconciled against the current build
and app groups, and an absent group is not silently treated as success. Recover
an uploaded local IPA with its build number and app version; an EAS submission
id is not an EAS build id.

If a rolling upload is interrupted after immutable publication, resume the
original operation on either host. For example, to finish server promotion:

```bash
node scripts/pipeline/run.mjs release --resume <operation> --nodes server:promote
```

Omit `--nodes` to finish all remaining nodes, or select `cli:promote`,
`stack:promote`, `server:promote`, or `ui-web:promote` from the saved plan.
On the Mac, use the saved operation checkpoint and supply the original approved
intent for production. On GitHub, re-run the failed jobs of the original
release run, or dispatch `release.yml` again with `resume_run_id` set to that
run's ID; the coordinator loads the original request and checkpoint and resumes
the remaining nodes.

The runner verifies and reuses the saved immutable version. It reattaches to any
running jobs by their recorded IDs and reruns the unfinished promotion from
existing bytes. Rolling publication still requires a forward version.

## Deploy branches → production infrastructure

Development change, pending operator switch: the release graph publishes
hosted images in CI before advancing the deploy ref with the existing
compare-and-swap operation. The publisher builds from the admitted candidate
and returns the digest map as the `hosted_images` input to `deploy.yml`,
mapping each service to
`ghcr.io/happier-dev/relay-server:<server-version>-<channel>-<source-sha>@sha256:<digest>`
for both API and worker, and `ghcr.io/happier-dev/webapp:<ui-version>-<channel>-<source-sha>@sha256:<digest>` for UI.
Channel tags remain convenient aliases; deployment consumes the digest-pinned
output. API and worker use the same public relay image with full/Postgres runtime
env; UI uses the generic webapp stage, published to both GHCR and
`happierdev/webapp` on Docker Hub. The server image build uses the graph’s exact runtime version and checks that
the immutable release target matches the candidate SHA.

After a changed deploy ref, or when `force_deploy` is selected, promotion updates
Dokploy's `dockerImage` plus documented runtime env and requests deployment, API before worker. It refuses
applications still configured with a Git source. Deploy-ref pushes and the
legacy webhook CLI no longer trigger server/UI builds. API and worker deployments
are sequential: each waits for Swarm convergence on the requested image and every
replica's container health check before the next deployment starts. A paused or
rolled-back update fails the deploy run. The existing deploy job timeout bounds
a rollout that remains pending; there is no separate retry budget.

Rollout observation uses Dokploy v0.30.10's `docker.getConfig` (service, task and
container inspect) and `docker.getServiceContainersByAppName`, including the
application's remote `serverId`. The existing API key must have `docker.read`.
Every selected server application needs a replicated service with at least one
replica, a configured health interval or update monitor for observation cadence,
and a readable, passing container health check. Missing permissions or a container
on a Swarm node the Dokploy API cannot inspect fails visibly; configure that read
path before retrying. These checks confirm API and worker containers; the public
API revision check remains a separate loaded-endpoint observation. UI deployment
still confirms trigger acceptance. Inspect Dokploy before retrying or rolling back
a partially successful deployment.

Configure `DOKPLOY_API_URL` (the instance origin), secret `DOKPLOY_API_KEY`, and
`DOKPLOY_<PRODUCTION|PREVIEW>_<API|WORKER|UI>_APPLICATION_ID` variables in
`release-shared` for promotion, and in `production` / `preview` for manual
deployment. Retain `CF_WEBHOOK_DEPLOY_CLIENT_ID` and
`CF_WEBHOOK_DEPLOY_CLIENT_SECRET` when the API is behind Cloudflare Access.
For each target environment, the application variables are
`DOKPLOY_PRODUCTION_API_APPLICATION_ID`, `DOKPLOY_PRODUCTION_WORKER_APPLICATION_ID`,
`DOKPLOY_PRODUCTION_UI_APPLICATION_ID`, or the corresponding
`DOKPLOY_PREVIEW_API_APPLICATION_ID`, `DOKPLOY_PREVIEW_WORKER_APPLICATION_ID`,
`DOKPLOY_PREVIEW_UI_APPLICATION_ID`. Both promotion and manual UI deployment need
the matching `HAPPIER_PRODUCTION_SERVER_URL` / `HAPPIER_PREVIEW_SERVER_URL`
variable in their selected GitHub environment; an absent production URL fails
deployment instead of selecting the preview API.
The API key needs application read, service update, deployment and `docker.read` permissions.
Public UI build variables belong in the publisher's `release-shared` environment:
`POSTHOG_API_KEY`, `POSTHOG_HOST` and `SENTRY_DSN`.
Store builds use the platform public keys `EXPO_PUBLIC_REVENUE_CAT_APPLE` and
`EXPO_PUBLIC_REVENUE_CAT_GOOGLE` from the EAS environment. The store observer
starts after the signed-in server offers store purchases. Server reconciliation
uses `REVENUECAT_SECRET_KEY` and authenticates webhook requests against
`REVENUECAT_WEBHOOK_AUTH`.
`POSTHOG_API_KEY` reaches production (store) app builds only; a dev or preview
build identity (`internaldev`, `internalpreview`, `publicdev`, `preview`) sends no
analytics unless `EXPO_PUBLIC_POSTHOG_KEY_<IDENTITY>` (for example
`EXPO_PUBLIC_POSTHOG_KEY_PREVIEW`) is set for its build (`apps/ui/app.config.js`).
The builds that run in GitHub Actions take the public app keys from two repository variables:
`POSTHOG_API_KEY` (the PostHog project key) and `SENTRY_DSN` (the crash-report address). The
desktop, local-runner mobile and over-the-air update builds pass them to the pipeline, which fills
the `EXPO_PUBLIC_*` names the app reads; the website and docs builds pass the PostHog key as
`VITE_POSTHOG_KEY` and `NEXT_PUBLIC_POSTHOG_KEY`. A production desktop, local mobile or update
build there fails before compiling when either is missing or malformed. Cloud mobile builds take
both from the Expo `production` environment instead.
`HAPPIER_PRODUCTION_SERVER_URL` / `HAPPIER_PREVIEW_SERVER_URL` configure the UI
at runtime through `DOKPLOY_UI_SERVER_URL`, which the adapter writes as
`HAPPIER_WEBAPP_SERVER_URL`. Self-hosters set that container env directly.

Before enabling this path, disable Dokploy Git auto-deployment for each selected
application and switch its source to **Docker**, with registry `ghcr.io` and the
publisher's exact image. Preserve its environment, domains, networks, health
checks and mounts. Configure GHCR pull credentials in Dokploy if packages are
private; CI never rewrites those credentials. Keep API routing on port 3005 and
UI routing on 8080. Preserve migration ownership: the designated API runs
migrations; workers use `RUN_MIGRATIONS=0`.

Coordinate this operator switch with landing the workflow changes. Release server/UI
promotion dispatches `deploy.yml` on `deploy/<environment>/<component>`, passing
the publisher's exact `hosted_images` map, and waits for that run's conclusion.
Only that deploy job reads environment-scoped Dokploy credentials. This keeps the
production branch policy (`deploy/production/*`) intact even when release control
runs from `dev`. The release App token needs Actions write permission to dispatch
and observe the deploy run; secrets are not copied to `release-shared`.

Direct pushes to server/UI deploy refs no longer start deployment. Resuming a
failed promotion redeploys the exact map even if the ref already advanced; the
same image can be deployed again. A manual recovery can also dispatch `deploy.yml`
on the corresponding deploy ref with an explicit image map. Production fails
when Dokploy is unconfigured; preview with no applications skips with a notice
through the same adapter. The replaced webhook path is not an automatic fallback.
Cancelling release control may leave its already dispatched deploy running;
operators can inspect or cancel the linked deploy run in GitHub Actions.

The adapter sets API/worker env `HAPPIER_SERVER_FLAVOR=full`,
`HAPPIER_DB_PROVIDER=postgres`, `HAPPIER_SERVER_UI_REQUIRED=0`,
`HAPPIER_SERVER_UI_DIR=` (empty), `HAPPIER_SOCKET_ADAPTER=redis-streams`, and
`SERVER_ROLE=api` or `worker`. It retains the existing `DATABASE_URL`, `REDIS_URL`,
`RUN_MIGRATIONS` and all other operator env. Set API `RUN_MIGRATIONS=1` and worker
`RUN_MIGRATIONS=0` during the one-time source switch. No hosted-only image exists.

For redeployment or rollback, use **DEPLOY — Deploy Branch** with the matching
environment/component and an explicit `hosted_images` JSON map copied from the
desired prior publication. This does not move deploy refs or reverse database
migrations. Verify the running image digests, API health/version, worker queue
processing and UI before accepting the rollout.

Docs and website stay on Cloudflare by owner decision (2026-11-03), outside this
API/worker/UI change. Existing legacy deploy-branch hooks remain separate. For those hooks,
`DEPLOY_WEBHOOK_URL` is the base URL and `HAPPIER_DOCS_DEPLOY_WEBHOOKS` /
`HAPPIER_WEBSITE_DEPLOY_WEBHOOKS` are newline-separated IDs or full URLs.

Repository variables used for exact hosted-server completion proof:

- `HAPPIER_SERVER_API_PREVIEW_VERSION_URL`
- `HAPPIER_SERVER_API_PRODUCTION_VERSION_URL`

Each value must be the public `https://.../v1/version` endpoint for that
environment. A selected server deployment fails release verification unless
the endpoint reports the approved release `source_sha`; deploy-request acceptance alone
is not deployment completion.

If you only need to move branches (no deploy/publish):

- Use **PROMOTE — Branch (fast-forward or reset)** to move `source` → `target` in a safe, explicit way.

## Why fast-forward?

Fast-forwarding is the safest “no merge commit” promotion:

- It never rewrites history.
- It fails if branches diverged (so you can decide what to do next).

The reset option exists for rare cases where you intentionally want `target` to match `source` exactly.

## Database migrations (server)

For the server, database migrations should be automated as part of the deployment runtime:

- For a single unmanaged container, the default entrypoint may run `prisma migrate deploy` before server startup.
- For health-managed or multi-replica deployments, run `run-server --migrate-only` once in an explicit platform pre-deploy operation. Start API and worker replicas with `RUN_MIGRATIONS=0` only after that operation succeeds.
- When an application platform cannot run and await a blocking pre-deploy operation, designate exactly one API service as the migration owner and set `RUN_MIGRATIONS=0` on workers and all other replicas. Protect that owner with start-first rollout, rollback on failure, and sufficient health-check startup grace; webhook acceptance alone does not prove migration or deployment completion.
- Do not rely on API and worker startup races as migration ownership. Prisma's database lock serializes contenders, but it cannot preserve the winning migration when an orchestrator terminates that container for missing its startup-health window.
- Avoid running migrations at image build-time (Dockerfile), since migrations require a live DB connection.

### Weekly non-publishing build validation

`release-build-dry-run.yml` runs every Monday at 04:17 UTC and supports manual
dispatch from `dev`. It resolves the current `dev` SHA once and uses it for all
builds. The schedule must also be installed on the repository default branch.

The reusable Docker build workflow runs actual multi-platform
builds with `--no-push`, without registry authentication or Sentry mutation.
Relay and dev-box images consume the existing verified dev release artifacts;
the webapp image builds current source and exercises dependency acquisition.
Weekly builds do not restore the GHA Docker layer cache. `--dry-run` remains a
command preview and is not build validation.

Desktop reuses `build-tauri.yml` with `preparation_only: true` and
`publish_release: false`; it stops before signing and publication. The workflow
passes no secrets. CLI archives and runtime smoke use the same native build
recipe as source CI, covering Linux x64/arm64, macOS Intel/Apple Silicon and
Windows x64. Desktop retains its existing hosted runner matrix. The mobile workflow uses
the self-hosted `xcode-27` label for iOS; this weekly workflow does not reserve
that runner. Build jobs do not deploy or create releases.

EAS Android and iOS are not covered yet. The existing reusable mobile workflow
requires Expo authentication, uses `release-shared`, and supplies signing/store
credentials even for `build_only`. A credential-isolated, non-incrementing EAS
build path is required before adding it to this secret-free weekly workflow.
The existing source-CI native compile checks continue to cover unsigned native
compilation; they are not a substitute for an EAS local build.
