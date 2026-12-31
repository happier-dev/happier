# Release process

Releases flow from development to stable:

- `dev` is the integration branch where changes land first (default branch; can be unstable).
- `preview` is retired and receives no updates. Its branch, identities, and retained release plumbing remain for a possible future return.
- `main` is the stable/production release branch.
- `deploy/**` branches are managed by automation for deployments (do not push to these manually).

## One runner on two hosts

`scripts/pipeline/run.mjs release` admits the operation, runs the single release
graph in `scripts/pipeline/release/release-graph.mjs`, and checkpoints its
observations to `release-status.json`.

| Host | Entry | Execution |
| --- | --- | --- |
| Maintainer Mac | `hmaint release run --repo <checkout> --packet <packet> --run local` | Runs eligible builds, signing, publication and promotion on the Mac. Dispatches the other placements to GitHub. |
| GitHub Actions | Approved `hmaint` dispatch, manual Dev dispatch or the `release.yml` schedule | One coordinator runs the same graph with `--run hosted`. Each node-mode run receives its exact source, CI evidence, operation, node selection and artifact bindings. |

The local control checkout must be clean and match the admitted, pushed control
SHA. Build and install phases receive allowlisted environment variables. The
Mac obtains signing and publishing secrets from its existing Keychain bundle and
uses its installed Developer ID. Trusted signing dependencies install separately
from candidate dependencies.

Windows, Linux ARM64 PTY, npm, Docker, protected infrastructure deploys and
production native builds requiring a store baseline stay on GitHub. Deployment
credentials stay in their protected environments. The GitHub coordinator links
the hosted runs from the checkpoint. A node-mode job in `release-shared`
admits the request and runs it on the same runner. Secret-free build jobs and
the npm reusable workflow receive admission from a separate job. Node results
are uploaded under the hosted run ID.

## Release-only source checks

The coordinator verifies the exact source's canonical `tests.yml` push run and
lane summary before signing or publication. Nightly selects the newest commit
in dev history with completed, successful push CI. It skips if that commit
cannot advance the rolling release. Ordinary dev push CI can reuse unaffected lanes from the
nearest first-parent dev ancestor whose canonical run executed those lanes successfully.
`ci-lane-summary` records the baseline SHA and run ID and distinguishes executed
lanes from direct inheritance. Dev release admission verifies the ancestor's
evidence and the complete Git range. If evidence is unavailable, re-run **all
jobs** on the exact-SHA push run for full ordinary coverage.

An abandoned selected job leaves the attestation incomplete. The release
coordinator awaiting a release node or pending exact-source CI can rerun one
job on the first attempt when GitHub confirms that no hosted runner was
acquired and no steps ran. For CI, the summary runs again as a dependent
of that job and the coordinator verifies the resulting attestation. When
there is no waiting coordinator, check the job annotations and rerun the
affected job on the same push run after capacity recovers.

Ordinary dev pushes run selected packaged CLI checks on Linux and Windows.
The release graph executes the signed Darwin archives before publication,
including x64 via Rosetta. CLI-only hotfix CI also runs the x64 archive on
an Intel Mac. Dev source CI runs the unsigned iOS simulator compile when
iOS or shared native inputs change. The release device build and macOS
installer smoke cover different paths.

Successful dev push jobs seed the shared Yarn downloads on Linux and the
native download caches for the platforms they compile. Release jobs
restore those caches before running their own installs or builds.

Preview, production and hotfix admission require fresh ordinary lane evidence.
Release notes and version materialization runs full ordinary CI unless the
existing metadata-child check proves a fully tested base and the child passes
versioned build smoke. Hotfix CI selects against the stable tag and always runs
typecheck, fast Core E2E, UI E2E smoke, and Release Contracts. Hotfix admission
requires all four to succeed on the candidate SHA.

Source-suite reuse requires a successful attestation for the exact SHA, profile
and embedded policy. When required evidence is missing, the Mac and GitHub
coordinators dispatch the applicable checks through `release-source-validation.yml`
and log its run URL at dispatch. Unsigned builds can run while those checks are
pending. Signing, publication, rolling promotion, deploys and the issue snapshot
wait for successful validation. A failed gate lets started builds settle and
fails the operation with the validation cause.

A hotfix or a dev release pinned to an explicit SHA and CI run can start unsigned
builds while that canonical run is queued or in progress. The coordinator
verifies the completed run and its exact-source lane summary, then dispatches
any required checks that CI did not cover. Hotfix source contracts must come
from canonical CI. Stable promotion from dev still requires completed successful
CI at admission. Nightly selection still waits for an in-flight dev run before
choosing the exact source. Missing or already-failed CI is refused at admission.

GitHub can supply missing selected MySQL, cross-platform service and trust-root
proof. Candidate verification still selects the applicable distributed smoke,
upgrade and integrity checks.

Prepare a stable hotfix with `--release-profile hotfix`,
`--hotfix-base-ref <last-stable-component-tag>` and
`--source-sha <prepared-candidate-sha>`. Use a candidate built from stable and
the chosen fixes. Canonical CI on that exact `hotfix/**` push can certify the
candidate. The analyzer compares it against the immutable stable baseline,
identifies affected products and validates the UI and store scope. If it reports
`HOTFIX_SCOPE_CHANGED`, prepare the revised scope and obtain approval for it.
The hotfix promotes the approved source to `main` and leaves `dev` alone.

A hotfix branched from a stable tag starts with that tag's `tests.yml` and
classifier. Until the first stable release cut after `ab97c017900`, bring over
the `run_release_contracts` workflow hunk in `978e372c39b` and its matching
contract-test change in `dc0a12962c4` from `hotfix/rel-dryrun-cli-1215`.
If the stable tag predates the hotfix CI minimum, also bring over the matching
source-CI changes from `dev` before pushing the prepared candidate.

On GitHub, a separate read-only hotfix analysis job compares the candidate
and native baselines before the coordinator starts the graph. That job has no
release environment and receives only the read-only workflow token. The
coordinator uses its result for the approved source SHA and base tag. If the
comparison fails, inspect the analysis job and use **Re-run failed jobs** after
correcting the cause. A hotfix cancelled during that job has dispatched nothing
and has no checkpoint to resume, so start a new attempt instead of resuming it.

Native scope compares production fingerprints and runtimes with each platform's
latest proven store-build source. Equal native inputs and runtime allow OTA.
A runtime change requires a store build, and changed native inputs require a
runtime bump. If the baseline is unavailable, restore the readable source-bound
evidence or tooling before preparing again.

## Contributing flow (recommended)

1. Create a feature branch from `dev`.
2. Open a pull request targeting `dev`.
3. After review, changes are merged into `dev`.

Notes:

- Maintainers may push directly to `dev` when needed (depending on branch rules).
- External contributors should assume **PRs must target `dev`**, not `main`.

## Development releases

The cron in `release.yml` and manual `channel=dev` dispatches both run the
GitHub coordinator on trusted `dev` control. For manual Dev you can supply
`source_ref=<exact-dev-SHA>` and `ci_run_id=<canonical-push-run>`. Standard
release inputs and overrides are reserved for the approved release path.

The schedule selects the newest completed successful canonical dev push CI
whose source is on dev. That source may be an ancestor of current HEAD. A run
with no certified source waits, and the schedule reports when the certified
source is already current. Dev admission on both hosts refuses to resume or
publish an older source that would rewind a rolling tag. A manual request can
repair the current publication.

From the Mac, use
`node scripts/pipeline/run.mjs release --run local --channel dev --source-sha <sha> --ci-run-id <id>`.
The hosted Dev source gate uses the existing stable source policy and candidate
verification uses `integrated`. Dev retains binary, mobile, desktop and Docker
distribution. When the npm dispatch is accepted, the coordinator can finish
with `npm pending <url>`. Dev does not change `main`, production deploy refs,
production store publications or GitHub Latest.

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

The GitHub coordinator binds workflow control and actor before running shared
admission. Local stable admission binds the approved `hmaint` intent. Both
paths pass the exact source, product and deploy facts to the graph, which owns
selection and ordering.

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

For standard production releases, the public `happier.release-dispatch-plan.v3` dry-run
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
| UI web and compatible OTA | `deploy_targets=ui`, `ui_expo_action=ota`, `desktop_mode=none` | UI web and matching-runtime OTA; excluded CLI/server, desktop and stores keep their versions/assets |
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
Issue snapshots can run alongside remaining candidate preparation after source
validation passes. Issue advancement waits for the snapshot and verified promotion.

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

### Active release flow from dev to stable

Prepare and release through `hmaint`. Choose the Mac runner with `--run local`
when its signing and build prerequisites are available, or use the existing
hosted dispatch. Each product starts as soon as its graph inputs are ready.
The coordinator snapshots eligible issues before publication and audits the
promoted rolling references against the approved source. Each verified product
can become usable while another product or npm is still running.

Stable and hotfix completion wait for successful npm publication when npm is
selected, all required artifact publications and deploys, and the rolling
audit. Then `main` can move, the exact immutable releases can be marked GitHub
Latest, and issue availability can advance. GitHub has one repository-wide
Latest pointer. Ordinary stable releases sync from `main` back to `dev` when
enabled. Hotfix leaves that step out.

### Release status and recovery

Resume an operation on the host that started it, either the release Mac or GitHub Actions.

Local operations write `~/.happier/release-operations/<operation-id>/release-status.json`.
GitHub uploads the same checkpoint as `cli-release-operation-<channel>` and
lists the linked placement runs in the coordinator summary. The checkpoint
records the selected nodes, completed results, and accepted hosted run IDs.
The coordinator also publishes the v1 verdict for `hmaint` as
`happier-release-status` for production and `happier-release-status-dev` for
dev. The public artifact carries the whole operation's verdict and a bounded
set of surface results. A nightly is triggered by the schedule or by
dispatching `release.yml` on `dev` with `channel=dev` and no `source_ref`,
`ci_run_id`, or `resume_run_id`. A nightly that finds the release already current
writes only its public verdict. Resume reads the checkpoint when available.

- On the same Mac, use `release --run local --resume <operation-id>` with
  the original request bindings. Use `--nodes` to target nodes in a saved operation.
  To pick up a control fix, check out the corrected dev commit first. The source stays the same.
- On GitHub with unchanged workflow control, rerun failed jobs. The coordinator
  can reuse its checkpoint even when the previous attempt was cancelled.
- For a control correction, use `hmaint release resume` with the original
  operation and the terminal origin run ID. For Dev, dispatch `release.yml`
  on `dev` with `channel=dev` and `resume_run_id=<origin-run-id>`. Supply the
  original CI run ID when it cannot be inferred. The source must still match.
- Historical hosted runs use their existing status artifact and job evidence
  through the canonical resume resolver. An origin without reusable evidence
  requires a fresh attempt.

Resume re-verifies exact-source CI and source checks before starting unfinished
trusted nodes. It can reattach to a recorded hosted run while it is active and
reuse its verified result after success. If the hosted run has already ended
without success, the unfinished node runs under the resumed attempt's control.
Resume also reuses verified immutable candidates, completed deploys and completed
native submissions. Source, signing inputs or candidate bytes that change require
a new approved release.

Issue availability follows `stage:source` → `stage:dev` → `stage:stable`.
Historical `stage:preview` remains recognized. Snapshots identify eligible
issues through correction references in the exact source ancestry.
Snapshot and label failures appear in the operation status and publication
continues. Label advancement needs a successful snapshot. Dev advances
issues only when its admitted source is the dev head. Reconciliation preserves
unrelated labels and never comments or closes issues.

### Release scheduling and dependency caches

The hosted dev coordinator delegates iOS build and submit to a child release
and records its run URL. The Mac coordinator builds iOS and submits the IPA
in the parent operation when submission is selected. The build can start while
the issue snapshot runs. Submission waits for the snapshot attempt. Other dev products can
complete while iOS is running. On both hosts, TestFlight runs independently
using the original IPA build number and app version.

Dev desktop delivery is optional. Its graph surfaces show failures and identify
the affected runs. The coordinator waits for desktop phases that started, and
a desktop failure leaves required dev publications eligible for verification.
Resume the exact operation to recover unfinished desktop nodes.

Unsigned desktop candidates can build while exact-source validation runs.
Signing and publication use the verified source and the same candidate version.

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

Selected dev iOS builds use the release Mac's Xcode, Fastlane and
CocoaPods. The build uses the release Keychain bundle's `EXPO_TOKEN` and
the existing EAS signing credentials. iOS submission also uses the bundle's
App Store Connect API key. TestFlight stays on GitHub with
the submitted build identity.

To build Android APKs on the release Mac, export `JAVA_HOME` for JDK 17
and `ANDROID_HOME` or `ANDROID_SDK_ROOT` for the installed Android SDK and NDK.
The runner dispatches APK builds to GitHub when either toolchain setting
is missing. A build already dispatched before a resume stays on its original
runner.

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
evidence the waiver does not cover. When source validation is needed, the
coordinator looks for a successful or active release-bot run on the trusted
control branch with the same source SHA, source branch, profile and check
inputs. The release log links the run it uses.
When the release needs source binary smoke and exact CI did not run it, one
shared source-validation run starts alongside candidate builds. CLI and server
promotion still require both source smoke and verification of their own signed
candidate. Other candidate suites keep their product-specific requirements.
Hotfix releases require exact-SHA CI. The hotfix push workflow compares the
pushed commit with the latest stable release and runs the affected lanes plus
the four required hotfix checks above.
Use `--dry-run` with that intent to build unsigned candidates. Windows, Linux
ARM64 PTY, and npm work are dispatched to hosted placement jobs. Dev reports
the npm run URL when publication continues after the CLI is usable. Stable
branch promotion, GitHub Latest, and stable issue labels wait for npm.

For a local dev release, `--deploy-targets ui` includes web, mobile and desktop
when no UI phase options are supplied. To release only web, add
`--ui-expo-action none --desktop-mode none`. Web release builds pass a private
source-map archive to the trusted publisher for Sentry. The public web archive
contains the bundles with their debug IDs. OTA release exports also generate
source maps. Failed Sentry uploads emit a warning and publication can proceed.
For a local dev OTA-only release, use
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
It records hosted runs by ID so resume can find their outcome, and a published immutable
candidate is verified before it is reused. For a hosted release, the coordinator
reads the graph operation checkpoint from the original release run. If that
run recorded only a failed source admission, retrying the same bound operation
starts a fresh attempt. Hosted dry runs keep the build checkpoint and job summary
without publishing a maintainer release verdict.

The release graph passes verified product versions to Docker and Homebrew.
The release coordinator verifies promoted rolling tags and release targets
with its read-only GitHub token. The graph uses that result for main promotion,
issue updates and release status.
CLI and HStack share one Windows launcher build, also used for their npm packages.
The npm node publishes the selected CLI, Stack, and server-runner packages through GitHub OIDC.

Immutable candidate verification reads metadata and asset IDs through the shared
transfer helper, with three attempts by default for transport or parse failures.
HTTP 403 and 404 fail immediately. Retries replace partial asset files and retain
the existing before/after release snapshot and source identity checks.

A successful `npm publish` completes tarball publication without registry/CDN
readback. On resume, an existing tarball must match both the expected integrity
and dist-tag. Trusted publishing authorization applies to publication, so a
mismatched dist-tag requires operator action. A failed publish still checks
whether its exact tarball landed before reporting failure.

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
standard operations, with the `release-shared` GitHub environment. The reusable
`release-npm.yml` executes under that top-level caller.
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

The scheduled `dev` release uses that same top-level `release.yml` identity. The graph dispatches npm when its selected immutable candidates are verified,
in parallel with eligible rolling publication. The node-mode job calls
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
App Store text names only Happier and Apple products. Reword any third-party product name in `appStore.whatsNew`.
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

For iOS, resume the original release operation at `mobile:publish-app-store`.
It uses the uploaded binary's recorded identity and the approved release notes.
For an Android binary already in Google Play, run
`scripts/pipeline/expo/store-publish.mjs` from the exact candidate checkout with
`--platform android`, the uploaded `--android-version-code`, and the bound
`--release-notes-json`, `--release-id`, `--source-sha`, and `--app-version`.
To retry a failed upload, resume the original `mobile:submit-ios` or
`mobile:submit-android` node with its retained build artifact.

The publication node records the observed store state. iOS reports `uploaded`, `processing`, `waiting_for_review`,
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
separate phases. The release graph records the submitted build identity and
dispatches `mobile:testflight` separately. Production also dispatches
`mobile:publish-app-store` with the approved release-note identity, even when no
external TestFlight groups are configured. Resume the failed reconciliation node
from the original operation to retry processing or group attachment.

For a historical TestFlight build outside the graph, use
`build-ui-mobile-local.yml` with `action=retry_testflight_distribution`. Supply
the exact EAS build ID and source ref, or both the existing App Store Connect
build number and app version. An EAS submission ID identifies a submission.

A successful dispatch proves only that reconciliation was requested, not that
Apple processed or distributed the build. Attachment errors remain failures in
the follow-up run. Distribution requires Apple to report the build as `VALID`.
After a relationship 404, reconciliation checks the exact build and group again.
If Apple still reports processing or the relationship remains unavailable, it
uses the remaining configured processing time. A missing group fails immediately. Recover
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

The runner verifies and reuses the saved immutable version. The resume rules
above apply to recorded hosted promotion runs. Unfinished promotions use the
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
`VITE_POSTHOG_KEY` and `NEXT_PUBLIC_POSTHOG_KEY`. On the local Mac, the release runner uses the
operator's `gh` login to read any missing app keys from those same repository variables once per
operation. Production desktop, native mobile and OTA builds in the release graph require both
valid keys before compilation on either host. Cloud mobile builds take both from the Expo
`production` environment instead.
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

The release graph deploys docs and website as Cloudflare Workers through the
promotion workflows. Their deploy refs record the promoted revision.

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

### On-demand CI

Use `tests-dispatch.yml` for full CI suites. For the 0.3 journey and unit suites,
dispatch it on `v0.3` with `profile=custom` and
`custom_checks=e2e_core,e2e_core_slow,ui_e2e,daemon_e2e,ui,cli,server,stack,plugin_workspaces`.
The scheduled 0.3 alpha dispatch (`nightly-alpha.yml` on `dev`) is paused until alpha runs
through the release graph; dispatch `nightly-alpha.yml` on `v0.3` directly meanwhile.

### Manual non-publishing build validation

Dispatch `release-build-dry-run.yml` from `dev`. The workflow resolves the
current `dev` SHA once and uses it for all builds.

The reusable Docker build workflow runs actual multi-platform
builds with `--no-push`, without registry authentication or Sentry mutation.
Relay and dev-box images consume the existing verified dev release artifacts;
the webapp image builds current source and exercises dependency acquisition.
These builds do not restore the GHA Docker layer cache. `--dry-run` remains a
command preview and is not build validation.

Desktop runs the unsigned candidate builds in `build-tauri.yml` using read-only
permissions and no secrets. CLI archives and runtime smoke use the same native build
recipe as source CI, covering Linux x64/arm64, macOS Intel/Apple Silicon and
Windows x64. Desktop retains its existing hosted runner matrix. The mobile workflow uses
the self-hosted `xcode-27` label for iOS; this manual workflow does not reserve
that runner. Build jobs do not deploy or create releases.

EAS Android and iOS are not covered yet. The existing reusable mobile workflow
requires Expo authentication, uses `release-shared`, and supplies signing/store
credentials even for `build_only`. A credential-isolated, non-incrementing EAS
build path is required before adding it to this secret-free manual workflow.
The existing source-CI native compile checks continue to cover unsigned native
compilation; they are not a substitute for an EAS local build.
