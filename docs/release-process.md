# Release process

This page describes an explicitly authorized release operation only. Its immutable source/output identities and publication checks must not be imported into feature implementation, review, or QA: those validate the current moving source and existing development stack without creating or installing a separate release representation.

Releases flow from development to stable:

- `dev` is the integration branch where changes land first (default branch; can be unstable).
- `preview` is retired and receives no updates. Its branch, identities, and retained release plumbing remain for a possible future return.
- `main` is the stable/production release branch.
- `deploy/**` branches are managed by automation for deployments (do not push to these manually).

0.3 (`v0.3`) carries its own copy of this pipeline. [Release port ledger](release-port-ledger.md) records what 0.3 did with each 0.2 `dev` pipeline fix; CI reports 0.2 commits that have no row there on every `v0.3` push, without failing the build.

Source-suite reuse is additive metadata in the existing CI lane summary: the successful suite must match the exact source SHA, validation profile, and embedded policy. Shared source validation consumes that proof and runs each missing selected policy once before publishers consume its result. A standalone publisher without admitted proof runs its source contracts even when `--run-contracts=false`. `HAPPIER_RELEASE_SOURCE_CONTRACTS_RESULT=success` is the trusted same-host/reusable-workflow admission result, not a cryptographic proof token; only controlled callers project the validator’s result, and manual dispatch exposes no proof override. Local candidate batches pass the result to later products only after the first immutable publisher succeeds for that same fixed source and channel. Source Binary Smoke currently proves stable production policy; missing or mismatched profile/policy evidence retains Binary Smoke. Signed candidate checks, artifact verification, and publication approvals remain required.

For a child changing only `.github/workflows/release-channel.yml` or flat
`scripts/release/*.test.mjs` files, shared source validation can reuse its
immediate parent's successful canonical push-CI contract attestation for the
matching profile and policy. The trusted control classifier reads candidate
ancestry as data; the child still runs all release workflow contracts and the
pnpm dependency-install workflow contract before reporting success. Changed
runtime source, other workflows, unavailable history or evidence, and mismatched
attestations retain the full suite. This shortcut neither waives child CI nor
reuses Binary Smoke.


An abandoned or cancelled selected installer smoke leaves the CI attestation
incomplete. Check the job annotations. If GitHub could not assign a runner,
rerun failed jobs for the same commit once capacity returns.

## Desktop setup validation (0.3 development)

The production desktop build runs the `desktop-setup` release-validation suite
on its finalized Linux bundle before publication. The registry owns selection,
the CLI source and the suite timeout; release verification profiles do not run
it again. Other channels report a skip because automatic upgrade validation
uses the published stable predecessor. The suite validates fresh installation
and predecessor upgrade through the bundled hsetup, with signed CLI assets,
pairing, a running systemd service and relay-routed Machine reachability.
Shallow validation checkouts fetch missing exact predecessor tags from the
selected release repository before comparing setup contracts.
See [the harness prerequisites and command](../scripts/release/release-assets-e2e/README.md#desktop-setup-03-development).

## Release-only source checks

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

The shared dev release workflow publishes the promoted CLI candidate to npm with the same `-dev.N`
version used by the GitHub release and the explicit `dev` dist-tag. The admitted npm graph node publishes stable packages with `latest`. Preview `next` stays frozen while retired.

## Opt-in plugin packages (0.3 development source)

`scripts/plugins/publishable.mjs` owns selection of repository plugin packages
with `happier.bundled === false`. CLI bundling exclusion and the release
registry consume that selection. Each discovered package has its own
`plugin:<directory-name>` release target and `plugin-<directory-name>-v` baseline
tag prefix. Only changes under its own package directory propose a release;
Plugin SDK changes do not fan out to plugin releases. Opt-in plugins that are
not UI build inputs do not belong to `ui_dependencies`.

Select an individual plugin target for a plugin-only release, or include the
changed plugins in the normal all-changed dispatch. The generic npm plugin
matrix runs after the Plugin SDK pair job. It reuses rolling npm version
allocation and temporary package metadata rewriting, leaving source versions
as placeholders. As with public SDK version inputs, production supplies an
approved exact version per selected plugin through the `plugin_versions` JSON
map. The public dispatch carries it as `pluginVersions` in
`public_sdk_release_approval`; the local release CLI accepts `--plugin-versions`.
Production consumes that approved version map. Dev allocates rolling versions; preview publication remains retired. Missing production versions
fail before packing, rather than reusing the placeholder. Plugin outcomes are optional component entries in the release
status projection, with version and integrity evidence for published packages.

The release pack resolves the exact `@happier-dev/plugin-sdk` runtime dependency
from this run's successful SDK publication, otherwise from the channel's npm
dist-tag. Missing channel SDK publication fails clearly. The pack host uses the
canonical generated toolchain compatibility bindings for that SDK; publication
does not bypass the packer's exact-version check. The normal `packLocalPlugin`
path produces the archive, followed by temporary-host installation to check
manifest admission and `engines.happier`, before `publish-tarball.mjs` publishes
with provenance. Production and dev use `latest` and `dev`; the retired preview `next` remains frozen, under the public SDK approval policy. There is no post-publish
live smoke in this pipeline.

Publication prerequisites remain real: a plugin requiring `>=0.3.0-0` cannot be
admitted by the current `0.2.10` source host, and a `happier.*` id is admitted from npm only when the resolved package
name is in the `@happier-dev/` scope. Other npm packages remain rejected, and
registry packages cannot replace a bundled plugin id. Local archive installation is not proof of
registry namespace eligibility. Asciinema's package is currently an uncommitted
consumer, not evidence of an npm release.

## Contributing flow (recommended)

1. Create a feature branch from `dev`.
2. Open a pull request targeting `dev`.
3. After review, changes are merged into `dev`.

Notes:

- Maintainers may push directly to `dev` when needed (depending on branch rules).
- External contributors should assume **PRs must target `dev`**, not `main`.

## Development releases (0.3 development source)

The dev cron and manual dev requests enter through top-level `release.yml` and
consume the shared channel planner and executor. `nightly-dev.yml` is retired.
GitHub activates schedules only from the default branch; landing this on
`v0.3` alone does not activate the schedule or grant environment access.

Manual dev requests select the existing `environment=dev` option on
`refs/heads/dev` and release the dispatched commit (`github.sha`). They use the
existing actor/ref admission; no channel or source-ref input is added. They do not require hmaint operation, attempt,
confirmation or release-note fields. Standard and production dispatches remain
hmaint-only. Dev refuses production/deployment choices, SDK approvals, validation
waivers and other policy overrides. It retains exact-source CI admission and the
performance lane. A supplied `ci_run_id` must be the successful canonical
`tests.yml` dev push run for that dispatched SHA. An empty `ci_run_id` resolves
the same exact-SHA evidence automatically; missing proof reports
`blocked_ci` before preparation or publication. Automatic dev selection retains
the 0.3 HEAD binding: it waits for exact-SHA certification rather than selecting
an older certified ancestor. Scheduled and manual dev candidates must move every
resolved rolling tag forward, refusing backward or diverged candidates. Manual
dev still republishes when every tag already equals the source, to repair a
partial publication. Resume retains the admitted origin source.

Unsigned preparation can overlap source proof. Signing and publication consume
successful source proof; mobile publication also waits for candidate verification.
The channel status records independently verified products beside failed siblings,
including runner, mobile and desktop. Dev retains npm `dev`, Docker and Iroh
selection, binary promotions and development distribution without selecting
production stores or moving release/deploy branches. UI-web rolling versions use
the same published-version allocator as the binary products, so changing the
calling workflow cannot move versions backwards through a lower workflow run number.

Manual recovery uses `release.yml` with `environment=dev` and
`resume_run_id=<terminal-dev-run-id>`. The canonical resume resolver admits the
origin, channel, exact candidate SHA and artifact digest. New dev runs use
`happier-release-status-dev`; historical nightly origins and their legacy artifact
names are translated by that owner, without accepting arbitrary workflow origins.
The dispatched dev commit must agree with the resumed source; a new dispatch
after dev advances cannot resume that older candidate. Failed-job rerun remains
appropriate when workflow control has not changed.

### Standalone alpha on `v0.3`

`nightly-alpha.yml` accepts a dispatch on `v0.3` and passes the exact admitted
source, candidate versions, and verification results to the hosted release
graph. Alpha yields to an active manual or scheduled release coordinator.
An exact SHA with a successful alpha run and matching CLI, HStack, server,
Runner, and web rolling tags exits before candidate admission. A resume
consumes the admitted origin and can finish interrupted graph nodes.

The alpha graph publishes those five rolling releases, the CLI npm `alpha`
dist-tag, and the rolling relay, dev-box, and SQLite helper images. Its
terminal artifact is `happier-release-status-alpha`. Native and stable
publication remain on their respective release entries. The protected
`release-shared` environment must allow the `v0.3` coordinator and the
`release.yml` nodes. npm uses `release.yml` as its top-level publisher.

The release owner runs the hosted alpha check after the exact source passes
D412 migration consolidation. Dispatch canonical `tests.yml` on `v0.3`
with `select_jobs_explicitly=true` and `run_release_contracts=true`. Pass the
successful exact-SHA run ID to `nightly-alpha.yml` as `ci_run_id`. If
`v0.3` advances before dispatch, obtain CI for the new SHA. Resume with
`resume_run_id` and CI for the admitted origin SHA.

The alpha rehearsal uses a fresh `nightly-alpha.yml` dispatch with
`rehearsal=true` and `workflow_control_sha` set to the reviewed `v0.3` commit.
It requires the same source admission and exact-SHA CI. The run summary links
the unsigned CLI, HStack, server, Runner, and web builds and the Docker webapp,
SQLite helper, and voice bridge build. Release verification and finalization
are skipped. The Docker relay, dev-box, and Homebrew builders still require
published artifacts. Collect the job timings and remove the rehearsal's
artifacts and caches after the run.

For an iOS and macOS desktop alpha build rehearsal on a Mac, check out the
exact `v0.3` commit with a clean worktree and successful manual `tests.yml`
evidence. Run the native build nodes with:

```bash
node scripts/pipeline/run.mjs release --run local --channel alpha --dry-run \
  --source-sha "$source_sha" --ci-run-id "$ci_run_id" --products ios,desktop
```

The local command uses a disposable checkout, reports admission and build
times, and removes its candidate outputs. The iOS producer uses frozen EAS
credentials and local build numbering. Desktop compiles and packs the unsigned
candidate for the Mac's architecture.

The dev and production workflows still call the shared channel planner and
scheduler. Desktop continues through `build-tauri.yml`, `publish-ui-release.yml`,
and `publish-github-release.yml`. Operator promotion, protected deployments,
WebKit SDK builds, weekly Docker build validation, and manual TestFlight
recovery keep their existing entries.

Hosted CLI, server runtime, HStack, Runner, and self-hosted web releases use
`scripts/pipeline/release/release-graph.mjs` for build, immutable publication,
verification, and rolling promotion. Each selected product carries the admitted
source SHA, version, and native build run through the graph. Binary products
consume the signed Mutagen acquisition result. Web publication uses the existing
GitHub rolling allocator and attempts source-map upload from the exact published
input. The shared Sentry uploader reports zero maps or upload errors separately
from the publication result.

The native build placements receive the admitted source as an archive. Signing
and publication run trusted workflow code in `release-shared`. Runner and the
other binary products verify signed checksums and manifest provenance before
rolling promotion. A resume with already verified immutable bytes skips the
build and consumes the recorded version. Shared validation still governs each
product's applicable release journeys. A product can progress when an
unrelated product fails.

GitHub source CI reruns use a concurrency group tied to the original run ID.
New pushes can still replace waiting first attempts in the branch group.

## Release flow (maintainers)

Run the private conductor on the configured macOS authority. The canonical
wrapper in this environment is
`/Users/leeroy/Documents/Development/happier/maintainers-tools/bin/hmaint`;
invoke it directly and prove it with
`/Users/leeroy/Documents/Development/happier/maintainers-tools/bin/hmaint --help`.
From the managed Linux VM, keep source work in the authoritative VM checkout
and route the same wrapper through an existing configured 0.3 checkout:

```bash
cd <absolute-0.3-checkout>
./apps/stack/bin/hstack-exec --allow-target --target=mac-host -- \
  /Users/leeroy/Documents/Development/happier/maintainers-tools/bin/hmaint \
  release bootstrap --repo <absolute-macOS-checkout> --json
```

Invoke the launcher from the intended repository-relative working directory;
it projects that directory remotely and does not accept a launcher-level
`--cwd` option. If the launcher, configured `mac-host` target, wrapper, or
synchronized target Git root cannot be proved, fail closed. Do not guess another
checkout, copy credentials into the VM, install a VM-local conductor, or use a
personal GitHub login.

A release dispatched with `--source-sha <full-40-character-sha>` stays pinned to
that candidate. The source branch may gain later commits; the channel preflight
admits the candidate once, through
`scripts/pipeline/github/resolve-authorized-release-source.mjs`, when it is still
reachable from the source branch, and planning, validation, promotion and resume
keep using that SHA. Promotion fast-forwards the target branch to the candidate
itself, and a target that is ahead of or divergent from it still fails. Only the
post-release synchronization back into the development line opts in to keeping
newer development commits that already contain the candidate; it still rejects
divergent history.

### Active release flow: dev → stable

Preview is retired in the canonical release-ring catalog. New release plans, dispatches, and publishers omit or refuse it; combined preview/production publication is unavailable while retired. Standalone alpha remains available on `v0.3` through the hosted release graph.

Prepare and approve the exact development candidate through the existing private conductor, then publish production with `confirm=release dev to main` (or its existing guarded reset form). On 0.3 that historical phrase selects `v0.3`; on 0.2 it selects `dev`. The source review, selected validation, publication approvals, and post-publication verification still apply. Stable completion advances proven source/dev and historical preview issue snapshots directly to `stage:stable`.

npm `next` stays frozen at its last preview version; do not repoint it to `dev`. Use the managed dev installer for current dev builds. Starting with the next stable publication, Docker `:preview` follows the stable publisher as an additional tag on the same image, without a second build. Other preview artifacts and hosted deploy branches remain frozen.

The sections below preserve the previous preview topology and recovery context. Their preview publication instructions are inactive while the catalog marks preview retired; they are not an exception to release admission. A final notice-bearing preview release or pinned mobile OTA requires a separate release-owner decision because ordinary retirement admission refuses preview. Local source changes do not establish that either has shipped.

### Historical preview release (v0.3 → preview)

The 0.3 development source and hosted workflow-control ref are `v0.3`.
Historical confirmation phrases such as `release dev to preview` name the
promotion intent; they select `v0.3` on this line. Production promotion from
preview still selects `preview`. The local checkout may be detached.

When you want to publish/deploy a new preview build:

1. Resolve the private maintainer procedure with
   `hmaint release bootstrap --repo <absolute checkout> --json`.
2. Inspect the complete proposed release range once, before materialization.
   The release agent derives the public notes, component-version proposal,
   affected compatibility directions, migration/rollback implications, and
   risk-selected validation plan from that same diff. Run the affected
   source/contract evidence before committing release inputs.
3. Approve the proposed notes, versions, compatibility assessment, validation
   selection, and ordinary publication scope once. That grant covers materialization
   and dispatch while those approved inputs remain unchanged. For a changed public SDK surface, this is also the one
   editorial/version approval point that consumes the generated comparison;
   release dispatch carries that reviewed decision for the exact source it
   materializes. Required heavy checks are justified by an affected seam;
   optional or borderline deep certification is offered separately.
4. Run `hmaint release run --repo <absolute checkout> --packet <absolute JSON path>`
   with the approved packet. The public materialization owner writes the approved
   canonical notes and exact component versions and commits only those paths;
   the private conductor pushes that child and waits for its canonical CI run.
   The post-commit check confirms that the analyzed source remains applicable
   and that no unexpected runtime-reachable delta entered; it does not repeat
   the whole semantic review.
5. Under that same approval, the conductor admits the completed child once and dispatches **RELEASE — Publish
   (preview + production)** for that exact SHA. The workflow validates the
   candidate, proves the already-completed same-repository canonical CI for that
   exact SHA instead of rerunning the general matrix, and deploys/publishes the
   verified immutable outputs. It promotes `dev` → `preview` only after every
   selected product has succeeded.
6. After post-promotion verification, the workflow advances its pre-promotion
   snapshots of open `stage:source` and `stage:dev` issues to `stage:preview`.

### Historical production release (preview → main)

When you want to ship what’s currently in `preview` to production:

1. Prepare the already-validated preview candidate through `hmaint`, including
   stable-only compatibility review and preview-equivalence evidence.
2. After explicit approval of the preview source, the workflow deploys/publishes
   the verified immutable outputs, then promotes `preview` → `main` only after
   every selected product has succeeded.
3. After post-promotion verification, the workflow advances its pre-promotion
   snapshot of `stage:preview` issues to `stage:stable`.

Notes:

- Urgent path (avoid preview): `confirm=release dev to main` (or `reset main
  from dev`). Because that candidate comes from `dev`, it advances only
  snapshotted `stage:source` and `stage:dev` issues to `stage:stable`; it does
  not claim that unrelated preview-only corrections were included.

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

Dev origins use `happier-release-status-dev`. Graph-backed alpha origins use
`happier-release-status-alpha`. The resume resolver also reads historical alpha
status artifacts. Existing single-channel standard origins
retain `happier-release-status`. Historical combined origins used
`happier-release-status-preview` and `happier-release-status-production`.
Exact per-channel resume facts are admitted by the canonical resume resolver.

Shared source validation uses that same owner to consume completed source platform,
MySQL, and trust-root gates from the exact origin's successful jobs and decisive
steps. The status projection carries those results through later resumes.
Shared dev and alpha execution consumes the same source-gate proof, bound to
the admitted origin workflow, channel and exact candidate source.
Missing, ambiguous, or unsuccessful evidence retains the selected gate. Current
exact-SHA CI and source-contract admission still run; neither source policy nor
Binary Smoke success is inferred from a source SHA or a skipped job.

Immutable product verification can consume the origin's verified exact version
when the origin completed full immutable verification and its saved validation
profile and included/waived suites match the current request. Standard releases
and dev/alpha channels carry that context in the existing status artifact.
Identity/archive-only sibling recovery after a failed verification does not
prove that policy's suites passed. Historical origins
without the context, changed policy, and failed or unverified products retain
verification. The internal reuse input is unavailable to manual verification
dispatches. Mutable rolling references and deployments always receive fresh
final verification.

Issue availability uses `stage:source` → `stage:dev` → `stage:stable`, as documented in `docs/issue-triage.md`. `stage:preview` remains recognized as historical evidence. Stable releases snapshot source/dev and historical preview queues, then use the existing candidate ancestry proof before advancement. Retirement alone never moves a label. Failed channels, dry runs, and standalone surface retries establish no new availability. Reconciliation re-reads each issue and preserves unrelated labels; it never comments or closes issues.

Pinned issue snapshots check correction references in the exact candidate's
cumulative ancestry, including references older than the target branch tip.
References must identify the current complete correction. Missing references
and issues with newer reference-bearing work on canonical dev stay queued with
an explicit provenance diagnostic. Candidates outside canonical dev ancestry
fail closed. A manually applied stage label does not substitute for candidate
inclusion proof. Current-dev nightlies retain their whole-queue contract.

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

### Performance regression evidence (development)

The development pipeline uses existing test jobs for proven deterministic count
contracts. Scenario comparisons run nightly on `dev`, on PRs with
the `performance` label or hot-path changes, and alongside releases. The
scenario jobs run alongside source validation and publication, outside the
publication dependency chain. Their results are informational.

Collect the same target-owned report locally:

```bash
node scripts/pipeline/run.mjs perf-validate --baseline-ref <immutable-release-tag> \
  --candidate-ref <candidate-sha> --out .happier/qa/perf/release --repeats 5 --release
```

Omit `--candidate-ref` to measure current source; `--dry-run` only describes the
work. The runner owns its isolated deterministic environment and writes the
comparison and profiles under `--out`; it never uses a shared development
database. PRs reuse JSON from a successful same-repository `dev`/`main` push
performance run at the exact PR base SHA. They never execute artifact content.
Without that exact artifact, collection remains head-only and comparison is
explicitly unavailable: there is no latest-artifact fallback or base rebuild.
Push runs publish standalone head results for this reuse. Scheduled/release
workflows compare the nearest ancestral versioned release tag. Same-host timing
comparisons use paired, interleaved runs with at least five repeats; historical
artifact timings are nonpaired and do not produce same-host timing ratios.

Only contracts that fail on a deliberate regression and pass ten unchanged
runs may gate through the existing test jobs. Scenario comparisons do not yet
have that evidence, so their counts, timing, heap and bundle measurements are
informational and never block a PR or release. Setup failure is `INCOMPLETE`
evidence, never a successful measurement. Each local run writes one
`comparison.json` and `comparison.md`; CI appends that same Markdown to the job
summary and uploads the full profiles. Keep stable measurements before
proposing new gates. No acknowledgement or sign-off is required. The private
maintainer conductor retains release dispatch authority. Collection overhead
remains unmeasured. Publication does not wait for the performance job, but the
overall workflow and maintainer status can finish later if that job takes longer
than publication. No successful hosted run is implied by this development wiring.

Normal `hmaint release promote`/`resume` dispatch reaches the hosted performance
job through the existing release workflow; `hmaint release status` exposes that
workflow's URL for its job summary and artifacts. No separate manual performance
stage is needed. For optional local collection, the development maintainer CLI
also exposes `hmaint release perf-validate --repo <path>` with the same baseline,
candidate, output and repeat flags. This adapter invokes the target runner in
release mode; it is not an automatic local lifecycle hook. The short PR profile runs
warm startup and streaming scenarios; nightly/release runs use the full set.
Neither local nor hosted timing/heap reports introduce an approval requirement.

### Public release contract and approval boundary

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
SHA and stable production release-contract proof; it refuses missing contract
evidence instead of rerunning contracts. Risk-selected MySQL, platform-service,
and trust-root checks run once in shared source validation when admitted CI does
not already prove them. Artifact signature/hash checks and selected distributed
binary smoke checks still run. Native store and APK work starts after source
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


Read the versioned, machine-readable release contract before preparing a
release:

```bash
node scripts/pipeline/run.mjs release-contract
```

This is the public repository seam. General release readiness, approval, and
dispatch authority is maintainer-owned; obtain its private bootstrap contract
from an absolute checkout path with
`hmaint release bootstrap --repo <absolute checkout> --json`.

On the configured Mac host, invoke
`/Users/leeroy/Documents/Development/happier/maintainers-tools/bin/hmaint`
directly and prove that exact wrapper with
`/Users/leeroy/Documents/Development/happier/maintainers-tools/bin/hmaint --help`;
there is intentionally no required `hmaint --version` command. Do not resolve
a different copy from `PATH`, invoke its internal JavaScript entry point, or
install a second conductor in the VM. From the managed Linux VM, first enter
the configured 0.3 checkout that owns the launcher, then route the Mac command
through its execution target. Invoking this launcher while still in a 0.2
checkout fails its repository boundary. The launcher projects the invocation
directory remotely; its optional `--cwd` selects only a directory within the
synchronized 0.3 checkout, not a different release repository:

```bash
cd <absolute-0.3-checkout>
./apps/stack/bin/hstack-exec --allow-target --target=mac-host -- \
  /Users/leeroy/Documents/Development/happier/maintainers-tools/bin/hmaint release bootstrap \
  --repo <macOS-mounted-absolute-checkout> --json
```

The launcher's owning checkout and `hmaint --repo` target are independent.
`--repo` names an independently verified Git root available to the conductor.
The existing synchronized source mirror can supply that root; a separately
maintained product checkout on the Mac is unnecessary. Keep authoritative source
work in its owning checkout and verify the synchronized path rather than
inferring a translation from a VM path. If the launcher, configured `mac-host`, Mac wrapper, or target path cannot be proved,
fail closed; do not substitute a VM-local conductor or copy credentials into
the VM.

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

For preview, the analyzed range starts at the currently promoted `preview`
source; for production it starts at the current `main` source. This prevents
an already validated preview change from repeatedly selecting heavy evidence
on every later preview merely because it has not reached stable yet.

Its `schemaVersion: 1` response describes the canonical versioned targets and
validation suites, plus the public release profiles. Before materialization, run the
script-owned diff classifier against the exact proposed source range:

```bash
node scripts/pipeline/run.mjs release-analyze \
  --base <released-baseline> --head <proposed-source> \
  --channel <dev|preview|stable> \
  --profile integrated \
  --has-cli-candidate <true|false> \
  --has-server-candidate <true|false> \
  --has-published-relay-predecessor <true|false>
```

`integrated` and `stable` expose the same eligible automatic suite catalog;
the registry selects heavy evidence from changed release seams rather than
merely from the existence of a versioned candidate:

- Every selected CLI/server candidate: immutable artifact verification and
  the applicable basic binary smoke.
- CLI/daemon lifecycle, replacement, updater, service ownership, persisted
  daemon state, or child-session survival: released-CLI -> exact-candidate CLI
  upgrade continuity.
- Session/runtime ownership, restart recovery, transcript/state persistence,
  or daemon-relay reconnection: candidate session continuity.
- Database schema/migrations, persistence, relay image/runtime dependencies,
  startup, authentication persistence, encryption storage, or upgrade
  behavior: the named Docker relay-upgrade scenario when a supported published
  predecessor exists.
- Dialect-sensitive schema/query/transaction changes: the focused MySQL
  contract.
- Installer, updater, service, process/path, filesystem, or native packaging
  changes: the affected platform/service evidence.
- Signing/updater/notarization trust changes: the trust-root evidence named by
  the preparation packet.

Unrelated UI, documentation, notes-only, or internally compatible changes do
not pay these heavy costs merely because release propagation produced a server
or CLI version. Unnecessary checks are skipped automatically with a reason.
An explicit maintainer may refine the heavy suite selection or waive supported
evidence with a bounded reason; the workflow records that evidence as `WAIVED`,
never `PASS`. The exact boundaries are:

| Override | May waive | Does not waive |
| --- | --- | --- |
| `waive_ci` with a reason | exact-SHA source CI plus source-only MySQL and platform-service checks | trust-root checks, candidate identity, signing, artifact verification, binary smoke, or publication authorization |
| `waive_validation_suites` with a reason | target-registered risk suites other than the two hard suites | `artifact-verify` and `binary-smoke` |

When `plugin_sdk` or `sdk` publication is selected, exact-SHA CI cannot be
waived at all. The external SDK authentication-readiness waiver is a separate
named admission fact and does not waive release validation. Candidate identity,
artifact integrity, signatures, authorization, and irreversible-data admission
remain hard target contracts rather than release checkboxes.

The public API comparator supplies mechanical facts; it does not choose SemVer
or create a second approval workflow. The maintainer reviews those facts during
the existing editorial/version pass. Later publication code rechecks the exact
packed bytes and consumes that decision only for the source/candidate bound by
the release operation.

The final materialized commit normally has a successful canonical `CI — Tests`
run on its source branch. Release admission verifies that exact run and does
not replay the broad CI matrix unless an explicit maintainer waives it with a
recorded reason. Release-specific artifact,
upgrade, platform, database, and trust-root gates remain selected independently
from the changed seams.

For a notes/version-only child, the automatic CI selector compares content
against an ancestor with successful canonical source gates and a matching lane
summary. Only canonical notes and supported materializer JSON version fields
qualify; dependency, script, native-content, runtime-version and unexpected
generated-input changes retain ordinary source gates. The child validates notes
projections and builds its own versioned artifacts. Missing or insufficient
baseline evidence selects source gates; an earlier metadata child cannot serve
as a full-source baseline. Release admission still consumes the final child's
successful exact-SHA run.

`stable` additionally selects the full source-check profile and requires the
private release agent to review the actual stable diff, preview equivalence
when promoting an existing preview, any available preview observations,
breaking changes, reachable version-skew directions,
persistence, and accidental lockstep requirements. `deep` is manual-only: it
owns broader cross-OS, provider, mobile, installer, and comprehensive
certification. It dispatches no generic compatibility or upgrade verdict.

The workflow derives source-check depth from this public profile; callers do
not select a second `checks_profile`. Integrated preview releases use the fast
source gate plus risk-selected exact-candidate evidence. Stable promotion
reuses evidence for the byte-identical preview candidate, adds the
previous-stable semantic review, and runs new heavy evidence only when a
post-preview change invalidated or expanded the earlier selection. `deep`
remains explicit manual certification rather than a routine release tax.

The contract is preparation-only. It does not select a candidate, publish,
deploy, migrate a database, wait for a fleet, or cut over a self-hosted relay.
Run individual suites through `release-validate --suite ...` with their
suite-specific sources; `release-validate --profile <id> --dry-run` only prints
the profile's dispatchable suite IDs.

Preparation alone does not authorize publication. The single release approval
covers the reviewed source, notes, versions, profile, scope and ordinary dispatch;
materializing those approved inputs does not require a second approval.
Changed scope or unexpected source changes require a refreshed decision.
The private conductor owns hosted dispatch. A Qualified V4 activation is
an irreversible migration and requires its own explicit approval; the ordinary
branch-promotion confirmation does not authorize it. The workflow resolves and
records the release source SHA before it publishes or promotes release outputs;
operators must review that SHA and the selected profile evidence, not infer
identity from a moving branch name.

### Iroh transport release admission

Every release that ships an Iroh carrier admits its build prerequisites before
producing it, rather than depending on what a build image happens to contain.

- **Browser (WASM) carrier.** `build-ui-web-bundle.mjs` compiles the Rust
  endpoint for `wasm32-unknown-unknown` and generates the `wasm-bindgen`
  boundary while producing the web output. The UI-web publisher installs the
  pinned Rust toolchain, that target, and the `wasm-bindgen` CLI matching the
  locked crate before the bundle build runs. These are the same pins the
  Chromium real-transport lane proves the carrier with.
- **Mobile carriers.** Gradle's `preBuild` task and the iOS prebuild plugin
  (`apps/ui/plugins/withIosRustFrameworks.js`, which runs each linked package's
  `scripts/build-rust-ios.sh`; CocoaPods skips `prepare_command` for the local
  `:path` pods Expo autolinks) call `cargo` directly, so no pipeline step wraps them. The
  channel is pinned by `packages/iroh-native/rust-toolchain.toml`, and the EAS
  `eas-build-pre-install` hook
  (`packages/iroh-native/scripts/ensure-rust-toolchain.mjs`) installs rustup when
  the image has none and adds the platform's cross-compilation targets. Cloud
  and local EAS builds run the same lifecycle, so one hook serves the EAS images
  and the GitHub-hosted runners the local mode builds on. A build whose
  `HAPPIER_INSTALL_SCOPE` excludes `iroh-native` compiles no Rust and is skipped.
- **Version parity.** `packages/iroh-native/scripts/verify-iroh-lock-parity.mjs`
  proves the pinned `iroh` and `iroh-relay` crate version, registry source, and
  checksum match across the native and Tauri lockfiles, and that the stock
  relay Docker build installs that exact locked relay version. The
  release plan runs it whenever the `iroh_transport` or `iroh_relay` component
  changes. It is a property of the source being released and never implies
  republishing the relay image; relay publication remains its own decision.
- **Licence evidence.** `packages/iroh-native/scripts/generate-native-release-evidence.mjs`
  is the one evidence owner for the workspace's locked Cargo graph. It emits a
  CycloneDX SBOM plus `THIRD-PARTY-NOTICES.txt` carrying the licence and NOTICE
  texts each package actually distributes — not only names and SPDX expressions
  — and states how many packages distribute no text at all. The native CLI and
  server carriers stage it into their packaged Iroh root; the browser carrier
  stages the same bytes into `vendor/iroh/`, where the existing exact-set asset
  verifier checks the staged files and records per-file digests, so a web output
  cannot be published without it.
- **Relay image evidence.** The existing Docker publisher requests BuildKit
  SBOM and provenance attestations, captures the immutable pushed digest, then
  inspects that exact index for Linux AMD64 and Linux ARM64 with immutable
  platform digests. Predicate annotations are not a release acceptance gate.
  This is image-content evidence; it is distinct from
  the Cargo-graph CycloneDX files packaged with native and browser carriers.
- **Performance evidence.** The reusable test workflow exposes
  `run_workspace_sync_performance` for an explicit manual or release evidence
  run. It enables the existing 1 GiB direct-and-relay fixture and records its
  measurements without inventing an acceptance threshold. Ordinary pull
  requests do not enable this mode.

### Local execution and phase recovery

Hosted workflows pin operating-system image versions, including runner labels
provided by matrices, expressions, and output mappings. Image upgrades are
deliberate workflow changes; run
`node --test scripts/release/workflow_runner_images.contract.test.mjs` to check
that floating runner labels have not returned.

GitHub Actions supplies hosted runner matrices, protected environments,
permissions, and secret delivery; release decisions and phase behavior remain
in repository scripts. The immutable-candidate spine can be executed locally
without dispatching a GitHub workflow:

```bash
node scripts/pipeline/run.mjs release-local-candidates \
  --channel preview \
  --source-sha <exact-sha> \
  --repository happier-dev/happier \
  --candidates cli=<version>,server=<version> \
  --dry-run
```

Use `--phase publish-immutable`, `verify`, or `promote-rolling` to resume at a
specific phase. Non-dry execution requires the exact confirmation phrase shown
by command help. It calls the same immutable publishers, candidate verifier,
and rolling promoter as hosted workflows; it is not a parallel publication
implementation. Native/platform-specific artifact preparation must run on a
host capable of producing that artifact. npm, Docker, hosted deploy, Expo, and
Tauri surfaces likewise retain direct `run.mjs` commands, so their semantic
operations are callable without GitHub even though GitHub remains the normal
official-release privilege boundary.

OTA publication makes one EAS update attempt. A failed command reports an
unknown publication outcome; inspect EAS before resuming the release so an
accepted update with a lost response is not blindly published again.

Immutable version publication creates or resumes a draft, uploads missing
assets, and verifies every remote asset's bytes before publishing the draft.
Failed uploads or audits leave the draft private for retry. An existing public
immutable release is audited without adding assets or changing visibility;
missing or different assets fail. Rolling promotion follows successful immutable
publication and verification.

Immutable candidate verification, publication audits, and rolling-promotion
asset downloads share the read-retry owner in
`scripts/pipeline/github/lib/release-asset-transfer.mjs`. Candidate verification
uses three attempts by default for metadata and asset reads, replacing partial
files before retry and retaining immutable release snapshot checks. HTTP 403
and 404 fail immediately.
Publication retains its existing `HAPPIER_PIPELINE_GH_RELEASE_UPLOAD_RETRIES`
(three attempts), `HAPPIER_PIPELINE_GH_RELEASE_UPLOAD_RETRY_DELAY_MS` (2,000 ms),
and `HAPPIER_PIPELINE_GH_RELEASE_TRANSFER_TIMEOUT_MS` (ten minutes per command).
The legacy `UPLOAD` names also govern publication audit reads. Promotion retains
its existing `HAPPIER_PIPELINE_GH_ASSET_READ_ATTEMPTS` (four attempts),
`HAPPIER_PIPELINE_GH_ASSET_READ_RETRY_DELAY_MS` (2,000 ms), and
`HAPPIER_PIPELINE_GH_ASSET_READ_MAX_RETRY_DELAY_MS` (8,000 ms) capped exponential
backoff, with ten minutes per download command. This policy covers immutable,
staged, and published downloads. Staged asset reads keep their temporary-file
rename boundary; bulk release downloads clobber incomplete local files.
Retries log their original error and apply only to transient read failures,
including `gh`'s `unexpected end of JSON input`, never to authorization failures
or integrity checks. A read retry never repeats a publication mutation.

A successful `npm publish` completes tarball publication without waiting for
registry/CDN readback. Resume still checks the existing version’s integrity
and repairs an existing version’s dist-tag when authorized; a failed publish
still checks whether its exact tarball landed before reporting failure.

For hosted failures, first rerun failed jobs when no workflow/control change is
needed. When control code changed but candidate bytes did not, a new release
attempt reuses the exact published immutable candidates from the named completed
origin run, including candidates whose verification failed. Reuse skips rebuilding
and signing; the candidate verification jobs still run before promotion. Release-output-affecting byte changes require new release outputs. One failed sibling product does not invalidate independently
verified immutable candidates from successful products.

Use the narrowest safe recovery:

| Evidence | Recovery |
| --- | --- |
| Same control SHA; transient runner, download, read-only API, or safely recoverable external failure | `gh run rerun <run-id> --repo happier-dev/happier --failed` |
| Corrected workflow control, tests, or validation; unchanged candidate bytes; terminal origin with verified candidates | `hmaint release resume` from the richest valid origin |
| Published immutable candidate; verification failed; unchanged candidate bytes | `hmaint release resume` binds the published version and re-verifies the existing bytes without rebuilding |
| Changed source, package/build dependency, signing input, or immutable candidate bytes | Prepare a fresh release |
| Ambiguous publication mutation | Inspect canonical remote state, then use the owning recovery-aware job; never blind-retry |

The richest valid origin is the completed run with the most individually
verified candidates and downstream evidence, not necessarily the newest run.
Use the exact confirmation token supplied by the conductor:

```bash
hmaint release resume \
  --repo <absolute-checkout> \
  --operation-id <operation-id> \
  --origin-run-id <completed-origin-run-id> \
  --confirm "resume <operation-id> from run <completed-origin-run-id>" \
  --json
```

Let independent jobs finish so one attempt exposes every reachable failure.
Consumers that require a real signed artifact or external store state still
remain behind that prerequisite. Poll builds, notarization, store submission,
and publication every 5–20 minutes; elapsed time alone is not failure evidence.

Use the existing manual test dispatcher. Only GitHub's free hosted runners and
the owner's own machines may run workflows.

```bash
gh workflow run tests-dispatch.yml \
  --repo happier-dev/happier \
  --ref dev \
  -f profile=custom \
  -f custom_checks=release_contracts
```

This is corrected-SHA diagnostic evidence; canonical exact-SHA CI remains the
final release source gate.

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
Android internal-track behavior and configured EAS release statuses.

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

### Build-only iOS rehearsal

On the Mac, use a disposable source checkout and the existing native producer:

```bash
node scripts/pipeline/run.mjs ui-mobile-release --environment dev --profile publicdev \
  --action native --platform ios --native-build-mode local --rehearsal --secrets-source env
```

Supply the Expo build token and use existing signing credentials. Rehearsal uses
local versioning with auto-increment disabled, freezes credential configuration,
and disables Apple capability sync and Sentry uploads. It restores the
checkout's EAS configuration when the build ends. If a target is missing usable
signing credentials, the Expo project owner configures them before a retry.

### Best-effort TestFlight distribution

The native iOS build/submission and App Store processing/group attachment are
separate phases. After the signed build is submitted, the mobile workflow hands
its exact EAS build id or local IPA build identity to reconciliation from the
current trusted control checkout. Preview/dev use
`retry_testflight_distribution`; the production follow-up uses
`retry_store_publication` with the approved release-note identity, even when no
external TestFlight groups are configured. The parent release therefore does
not hold a runner or block required promotions while Apple processes the build.

The reconciliation action validates source, environment, profile, app, and
build identity before querying App Store Connect. A skipped fingerprint build
is an explicit no-op. Unchanged Android release builds can reuse their published
profile-specific native fingerprint. iOS skip remains disabled: no successful
submission baseline is written, and local submission returns after upload without
waiting for Apple processing. An unsigned candidate never advances a published baseline. Retry only that reconciliation action after an Apple
processing or group-attachment failure; do not start a second native build.

Reconciliation waits for the exact build to report `VALID` and fails on
`FAILED` or `INVALID`. App Store Connect can expose a valid build before
its group attachment endpoint accepts it. The distribution command reconciles
attachment state and retries a transient attachment failure within the same
processing deadline. With waiting disabled, it requires a valid build and
attempts immediate reconciliation without sleeping.

A successful dispatch proves only that reconciliation was requested, not that
Apple processed or distributed the build. Attachment errors remain failures in
the follow-up run: a relationship 404 is reconciled against the current build
and app groups, and an absent group is not silently treated as success. Recover
an uploaded local IPA with its build number and app version; an EAS submission
id is not an EAS build id.

Self-hosted relays upgrade independently. The release contract never holds a
fleet at a barrier, coordinates a migration, or declares a global cutover. A
specific released migration can still have its own documented operator
procedure; that procedure remains the owner of its external writer/drain facts.

### Docker, deployment and Homebrew

The admitted release graph dispatches Docker publication, server and UI hosted
images, Docs, Website, and the Homebrew formula as independent arms. Server and
UI builds record the registry digests from the exact image publication. The
protected deployment consumes those digests, updates the canonical deploy ref
through the existing Git lease, and observes the exact `deploy.yml` run on that
ref. Deployment credentials remain in the target environment. Docs and Website
keep their existing protected Cloudflare promotion workflows. The Homebrew tap
uses the verified CLI version after its rolling release is ready.

### npm trusted-publishing identity

The release channel dispatches the admitted `npm:publish` graph node to
`.github/workflows/release.yml` through the release App. CLI, HStack and relay-server
publish with npm trusted publishing in the `release-shared` environment. Configure
`release.yml` as the trusted publisher workflow filename for those three packages.
They publish tarballs for the exact authorized candidate versions. The npm node
reports the resulting versions and integrities in the existing release status.

The SDK, Plugin SDK/UI pair, plugins and Channels Protocol retain their existing
token-backed publication and approval rules. Plugins use the same-run Plugin SDK
version when the pair is selected and the channel's published SDK version for a
plugin-only release.

GitHub's top-level caller determines the npm OIDC identity. An `ENEEDAUTH` failure
on any of the three trusted packages calls for checking its registered workflow
and environment. Verify the exact version and intended dist-tag in the registry
after publication. [npm trusted publishing](https://docs.npmjs.com/trusted-publishers/)

### Desktop artifact isolation and recovery

The development desktop workflow scopes candidate, finalized, and publication
artifact names by environment, so concurrent channel calls cannot select or
merge each other's bytes. Nightly desktop recovery also accepts historical
unscoped candidates from its single-channel predecessor. Both name shapes use
the same origin admission and exact-environment materialization checks; candidates
explicitly named for preview or production are rejected by nightly recovery.

Standard release recovery admits only the requested UI channel's scoped desktop
artifacts from the exact terminal origin and source. It prefers unexpired
finalized updater archives, verifies their admitted SHA-256 archive digest, and
restores the same payloads and signatures without rebuilding, re-signing, or
re-notarizing. Missing finalized platforms reuse admitted unsigned candidates or
build normally. Full release callers forward the canonical resolver's artifact
maps, source identity, and original run number. Trusted preparation regenerates
the publication envelope and verifies every updater signature before publishing.

When only desktop publication remains, an authorized maintainer can dispatch
`build-tauri.yml` from corrected `dev` control with `source_ref` set to the exact
approved candidate, `resume_run_id` set to its terminal original run, and
`release_notes_id` set to the approved notes. For a release origin, also set
`resume_workflow=release.yml` for either single-channel or combined releases, and
`resume_operation_id` to the exact conductor operation. `environment` selects
the channel's status and artifacts; the canonical resolver still verifies the
operation, source, run, and archive digests. It selects the channel-scoped status
for combined origins and the unscoped status for single-channel or nightly
origins; ambiguous status topology or a missing channel fails admission.
All available finalized platforms
skip builds, signing, and notarization. This desktop-only recovery does not run
mobile flows or change the failed parent operation's status.

### Native compatibility and OTA targets

For the 0.3 signed OTA rollout, `apps/ui/appVariantConfig.cjs` resolves the fixed
runtime from the selected source's `happierExpoRuntimeVersion`, App variant, and
Expo project linkage. Native builds and OTA release commands use that calculation.

Official production and internal preview builds use the `-ota-v1` runtime and
embed the update verifier, including APK builds. `production-preview` uses the
production App identity and signed runtime on the `preview` Expo channel. The
standalone public preview release ring is retired. Alpha uses the `-alpha` runtime
from the selected source manifest. Public and internal Dev use per-platform native
fingerprints for native builds and OTA updates.

Qualify the signed native build before publishing OTA updates to those official
channels. The approved local release operator publishes from the Mac with the
existing signing bundle. Each signed update targets the official source runtime.
The deployed 0.2.25 Play AAB, App Store IPA and GitHub APK use their own
`0.2.14-native` runtime. Installed binaries keep the runtime embedded at build
time. Hosted alpha resolves the exact source's manifest as data and publishes the
prepared update from trusted workflow control.

Source CI compares canonical production iOS and Android fingerprints using independent
base/head dependency installations and the current normalization on both sources.
Native runtime comparison uses each source’s effective official production runtime.
Store baselines predating the App runtime resolver use their manifest runtime.
The base is the one CI selects checks against: the last push that passed, the pull request
base, or the latest stable release on a hotfix branch. A superseded run therefore cannot
hide a native change. Before any push has passed, CI compares with the previous push.
The bump comparison excludes files sourced only from the app-config require graph
(Expo’s `expoConfigPlugins` reason), while retaining resolved Expo config, native
directories, autolinking, external native assets and build inputs. Runtime hashes
used for OTA and native builds keep their existing normalization unchanged.
A native fingerprint change without a fixed runtime bump fails with
`NATIVE_RUNTIME_BUMP_REQUIRED`. Release labels and build counters are excluded from
native compatibility. Unchanged native inputs and runtime require OTA only; changing
the fixed runtime itself requires a store build so that binaries can receive it.

### Mobile and OTA current-origin recovery

Standard release recovery can retain accepted OTA, native iOS/Android, and APK
flows from exact-source successful jobs and their decisive successful steps.
The admitted status binds the approved candidate source and conductor operation;
job evidence binds the exact origin run, workflow control SHA, and channel. A
different workflow control SHA from the candidate does not discard completed
flows when those bindings and successful steps match.
The canonical status projection records the original Expo action; completion is
reused only for that same action. Missing historical mode or ambiguous job evidence
keeps the flow enabled. Saved status also carries the original web, Expo, and
desktop request; historical origins without that complete intent use the new
explicit dispatch inputs. Partial native recovery builds only the missing platform.
These accepted workflow outcomes do not prove public App Store or Play availability.

The `full` Expo action includes OTA, native store submission, and dedicated APK
publication. Android source builds retain their profile-qualified AAB and APK
artifacts without release-write credentials. A separate trusted-control job
signs and publishes the APK using the admitted source and embedded app version;
a successful build alone is not APK publication evidence. Retained-AAB retry
admits the original source, environment, and profile before submitting the same
artifact from a dependency-free project-identity workspace, without rebuilding.

Accepted successful downstream deployments and non-SDK npm/Docker publication
can be reused on resume. Rolling assets additionally require the origin's
verification and fresh final verification of the current exact release refs.
Retained CLI, stack, server, and Runner verification authenticates the exact
immutable manifest with the existing release-signature owner and requires the
rolling manifest to contain the same authenticated bytes. Its original build
and publication identities may belong to a completed failed or cancelled
aggregate; fresh products and external CLI build candidates keep their existing
run-success requirements. UI-web has no `latest.json` provenance producer and
continues through its existing signed-bundle and exact-ref verification path.
Public SDK publishers still produce their individual integrity evidence and
cannot be skipped through generic npm completion.

### Release scheduling and dependency caches

Standard desktop finalization may overlap candidate verification;
desktop publication and rolling promotion wait for both. The dev iOS build runs
as its own `BUILD — UI Mobile` run, started once the candidates verify. It
reports its own result and does not hold the dev release or delay the next one.
Dev desktop delivery is optional: unavailable or failed desktop candidates remain
visible as not delivered with a recovery hint, while required publications and
post-promotion verification still determine release success. Desktop runs
separately after CLI verification, using the admitted source SHA and CLI version. Dispatch is reported as pending delivery, never as publication.
Rerun the separate BUILD — Desktop workflow after a runner shortage, or resume
the exact-source release. Other channels retain their desktop rules.
Unsigned candidate preparation may overlap source validation; signing,
candidate verification and publication retain their source-validation gates.
Docker publication consumes verified immutable candidates independently of their
rolling channel promotions.

Dependency caches retain the pnpm store, keyed by runner OS/architecture,
`pnpm-lock.yaml`, workspace/configuration files and patches. Workspace version
bumps do not invalidate this cache; the frozen install still runs on a cache hit.
Dev pushes and scheduled source CI seed the store. Packaged CLI checks can also
reuse the exact pinned Node tool and its installation marker. Android source CI
and hosted Android release builds share Gradle module and wrapper downloads.
Only completed builds seed the Android cache. iOS source CI and hosted release
builds use the same CocoaPods downloads key. Desktop no longer transfers a
compiled Cargo target cache between runs.

### Server runtime build and signing

On the next release dispatch, the server binary builder exports and precompresses
the channel-specific embedded UI once in `prepare_ui`. Every native target
builder downloads the same source/version-bound UI artifact and passes it through
`--ui-web-dist` when staging its archive. Both Darwin archives are signed, notarized and verified
concurrently on one macOS signing runner. The job waits for both results before
uploading either signed handoff; either failure prevents publication.

Trusted server and CLI publication, and candidate verification, reuse the
isolated signing dependency installer. Candidate builds retain their full build
dependencies and no publication credentials. Source identity, notarization
evidence and Minisign verification remain required before publication.

### Building and resuming the CLI release

The CLI release graph builds the exact admitted source on the five native
targets. It signs and notarizes the two Darwin leaves, publishes the immutable
version, and verifies the signed candidate before the channel can promote its
rolling tag. The existing channel verification profile still decides which
compatibility suites run before promotion. Source admission still requires
the migration consolidation check and publication still requires Qualified V4
payload approval where applicable.

Native CLI release smoke loads the emitted daemon service response schema
through the packaged `happier` executable. It checks representative responses
for MCP preparation, MCP close and Voice authority snapshot. Each target runs
the check in its native build job, and signed Darwin payloads run it again
after signing. Immutable verification repeats it for the target it can execute.

The `release.yml` node dispatch is internal to the release App. It uses the
exact control SHA and candidate version from the coordinator. Resume through
the ordinary release entry using `resume_run_id` for the original operation.
The coordinator reattaches to the origin's matching node runs and keeps the
exact candidate version. If the origin proved the immutable candidate under
the requested verification profile, resume can proceed to rolling promotion
without repeating those nodes.

If a single job in an admitted hosted release node is cancelled before a
runner or step starts, the coordinator checks the GitHub runner acquisition
annotation. When confirmed, it requeues that job once with the release App
and follows attempt two of the same run. Other failures remain visible in
the hosted run.

The historical `candidate_run_id`, `candidate_version`, and
`candidate_source_sha` inputs still identify previously admitted signed CLI
candidate bundles in supported channels. The coordinator fetches the exact
historical run and immutable artifact ID. Publication verifies that envelope
with the trusted control public key before using the existing archives.

Deploy branches typically include `deploy/<env>/ui`, `deploy/<env>/server`, `deploy/<env>/website`, and `deploy/<env>/docs` (depending on what changed and which options you select).

Release/deploy-ref promotion requests both Contents and Workflows write permission from
the release app: moving a branch to a source commit can change `.github/workflows`
even when the deployed component itself is unchanged. Asset-only publishing
tokens retain their narrower scope.

### Weekly non-publishing build validation

Dispatch `release-build-dry-run.yml` manually from `v0.3`. The workflow resolves
the current `v0.3` SHA once and builds it. The `v0.3` definition declares a Monday
04:17 UTC schedule. GitHub reads schedules from the default branch, and `dev`
currently registers this workflow for manual dispatch only.

The `v0.3` workflow builds the webapp, SQLite backup helper and voice realtime
bridge for Linux x64 and ARM64 from the selected source. It calls the Docker
publisher with `build_only: true` and `--no-push`, keeping build output and
QEMU and Buildx caches on the runner. Relay and dev-box are outside the weekly
selection because they require exact published server and CLI artifacts. The
publisher's `--dry-run` flag previews commands.

The workflow covers these Docker images. Packaged CLI archives and runtime
smoke on every native target run separately in `tests.yml`
(`pre-release-packaged-cli`).

## Deploy branches → production infrastructure

### Hosted API, worker and UI: exact published images

Server and UI promotion deploy exact published images, not host builds. Before
advancing the deploy ref, `promote-server.yml` / `promote-ui.yml` call
`publish-docker.yml` with `hosted_services` (`api,worker` or `ui`). The publisher
builds from that exact candidate and returns `hosted_images`, mapping each
service to
`ghcr.io/happier-dev/relay-server:<server-version>-<channel>-<source-sha>@sha256:<digest>`
for both API and worker, and
`ghcr.io/happier-dev/webapp:<ui-version>-<channel>-<source-sha>@sha256:<digest>`
for UI. Channel tags remain convenient aliases; deployment consumes the
digest-pinned output. API and worker use the same public relay image with
full/Postgres runtime env; UI uses the generic `webapp` stage, published to GHCR
and `happierdev/webapp`. Server promotion requires the exact server artifact
version, supplied by runtime publication or the `server_version` input; the
immutable server release tag must resolve to the hosted image's candidate SHA.
The trusted workflow-control checkout owns the Dockerfiles; the candidate stays
the build context.

Deploy ref promotion uses the exact candidate SHA and a Git lease on the observed
ref. A concurrent change refuses the promotion. After an ambiguous push, the
promoter reads the exact ref to settle the result. Docs promotion uses the SHA
returned by this same operation in its job summary.

Server and UI promotion then dispatch `deploy.yml` on
`deploy/<environment>/<component>` with the publisher's exact `hosted_images`
map. The dispatcher issues the deployment request once and waits for the run ID
returned by GitHub. A transient lookup failure retries lookup of that run, using
GitHub's retry timing when provided.
Only that deploy job reads environment-scoped Dokploy credentials, so the
production branch policy (`deploy/production/*`) holds even when release control
runs from a development branch. The release App token needs Actions write
permission to dispatch and observe the deploy run.

The deploy job (`scripts/pipeline/deploy/deploy-hosted-images.mjs`) updates
Dokploy's `dockerImage` plus documented runtime env and requests deployment, API
before worker. It refuses applications still configured with a Git source. API and worker deployments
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
Production fails when Dokploy is unconfigured; preview with no applications
skips with a notice. Direct pushes to server/UI deploy refs and the webhook CLI
no longer deploy server or UI; the webhook path is not a fallback.

Configure in the `production` / `preview` GitHub environments: `DOKPLOY_API_URL`
(instance origin), secret `DOKPLOY_API_KEY` (application read, update, deploy
and `docker.read` permissions), `DOKPLOY_<PRODUCTION|PREVIEW>_<API|WORKER|UI>_APPLICATION_ID`, and
`HAPPIER_PRODUCTION_SERVER_URL` / `HAPPIER_PREVIEW_SERVER_URL` (written to the UI
as `HAPPIER_WEBAPP_SERVER_URL`; an absent production URL fails instead of
selecting the preview API). Keep `CF_WEBHOOK_DEPLOY_CLIENT_ID` /
`CF_WEBHOOK_DEPLOY_CLIENT_SECRET` when the API is behind Cloudflare Access.
Store and desktop app builds take the PostHog key from `EXPO_PUBLIC_POSTHOG_KEY`
only for the production build identity; a dev or preview identity (`internaldev`,
`internalpreview`, `publicdev`, `preview`) sends no analytics unless
`EXPO_PUBLIC_POSTHOG_KEY_<IDENTITY>` (for example `EXPO_PUBLIC_POSTHOG_KEY_PREVIEW`)
is set for its build (`apps/ui/app.config.js`).
The builds that run in GitHub Actions take the public app keys from two repository variables:
`POSTHOG_API_KEY` (the PostHog project key) and `SENTRY_DSN` (the crash-report address). The
desktop, local-runner mobile and over-the-air update builds pass them to the pipeline, which fills
the `EXPO_PUBLIC_*` names the app reads; the website and docs builds pass the PostHog key as
`VITE_POSTHOG_KEY` and `NEXT_PUBLIC_POSTHOG_KEY`. A production desktop, local mobile or update
build there fails before compiling when either is missing or malformed. Cloud mobile builds take
both from the Expo `production` environment instead.

The webapp image is generic and bakes no analytics or Sentry keys. The hosted UI
gets them at container start from Dokploy application env:
`HAPPIER_WEBAPP_POSTHOG_KEY`, `HAPPIER_WEBAPP_POSTHOG_HOST`,
`HAPPIER_WEBAPP_SENTRY_DSN`, `HAPPIER_WEBAPP_SENTRY_ENVIRONMENT`
(`docker/webapp-runtime.sh` publishes them in the web runtime config; the UI
prefers them over build-time values). Set them once on the Dokploy UI
application; the adapter preserves operator env.

Before enabling this path, disable Dokploy Git auto-deployment for each selected
application and switch its source to **Docker** (registry `ghcr.io`). Preserve
its environment, domains, networks, health checks and mounts; configure GHCR pull
credentials if packages are private. Keep API routing on port 3005 and UI routing
on 8080. The adapter sets API/worker env `HAPPIER_SERVER_FLAVOR=full`,
`HAPPIER_DB_PROVIDER=postgres`, `HAPPIER_SERVER_UI_REQUIRED=0`,
`HAPPIER_SERVER_UI_DIR=` (empty), `HAPPIER_SOCKET_ADAPTER=redis-streams`, and
`SERVER_ROLE=api` or `worker`, inside a marked block that replaces only itself.
It retains `DATABASE_URL`, `REDIS_URL`, `RUN_MIGRATIONS` and all other operator
env: the designated API runs migrations (`RUN_MIGRATIONS=1`), workers use
`RUN_MIGRATIONS=0`.

Resuming a failed promotion redeploys the exact map even if the ref already
advanced. For redeployment or rollback, run **DEPLOY — Deploy Branch** on the
matching deploy ref with an explicit `hosted_images` JSON map copied from the
desired prior publication. This does not move deploy refs or reverse database
migrations. Cancelling release control may leave its dispatched deploy running;
inspect or cancel the linked deploy run in GitHub Actions.

### Website, docs and CLI deploy hooks

Pushes to `deploy/<env>/<website|docs>` trigger the **DEPLOY — Deploy Branch** workflow's webhook path:

- Trigger: pushes to `deploy/<env>/<component>` (or a manual workflow dispatch).
- Action: sends `POST` requests to one or more configured deploy webhook URLs for that component.
- Auth: adds Cloudflare Access service-token headers (`CF-Access-Client-Id` / `CF-Access-Client-Secret`).

Configuration (recommended as GitHub *Environment* secrets/vars for `production` / `preview`):

- `CF_WEBHOOK_DEPLOY_CLIENT_ID`, `CF_WEBHOOK_DEPLOY_CLIENT_SECRET`
- `DEPLOY_WEBHOOK_URL`: base URL (e.g. `https://ci.leecloud.ch/api/deploy/`)
- Newline-separated webhook URL lists:
  - `HAPPIER_WEBSITE_DEPLOY_WEBHOOKS`
  - `HAPPIER_DOCS_DEPLOY_WEBHOOKS`
  - `HAPPIER_CLI_DEPLOY_WEBHOOKS`

Repository variables used for exact hosted-server completion proof:

- `HAPPIER_SERVER_API_PREVIEW_VERSION_URL`
- `HAPPIER_SERVER_API_PRODUCTION_VERSION_URL`

Each value must be the public `https://.../v1/version` endpoint for that
environment. A selected server deployment fails release verification unless
the endpoint reports the approved release `source_sha`; webhook acceptance alone
is not deployment completion.

The `HAPPIER_*_DEPLOY_WEBHOOKS` values can be either:
- webhook IDs (recommended), which will be called as `${DEPLOY_WEBHOOK_URL}/{id}`
- full `https://…` URLs (supported for backwards compatibility)

If you only need to move branches (no deploy/publish):

- Use **PROMOTE — Branch (fast-forward or reset)** to move `source` → `target` in a safe, explicit way.

## Why fast-forward?

Fast-forwarding is the safest “no merge commit” promotion:

- It never rewrites history.
- It fails if branches diverged (so you can decide what to do next).

The reset option exists for rare cases where you intentionally want `target` to match `source` exactly.

## Database migrations (server)

For the server, database migrations should be automated as part of the deployment runtime:

- For a single unmanaged container, the default entrypoint may run the provider's migration deploy command before server startup.
- For health-managed or multi-replica deployments, run `run-server --migrate-only` once in an explicit, blocking platform pre-deploy operation. Start API and worker replicas with `RUN_MIGRATIONS=0` only after it succeeds.
- When a platform cannot run and await a blocking pre-deploy operation, designate exactly one API service as the migration owner and set `RUN_MIGRATIONS=0` on workers and all other replicas. Protect that owner with start-first rollout, rollback on failure, and sufficient health-check startup grace; webhook acceptance alone does not prove migration or deployment completion.
- Do not rely on API and worker startup races as migration ownership. Prisma's database lock serializes contenders, but it cannot preserve the winning migration when an orchestrator terminates that container.
- Avoid running migrations at image build-time (Dockerfile), since migrations require a live DB connection.

### Irreversible Qualified Connected Accounts V4 activation

`20260725100000_activate_qualified_connected_accounts_v4` is an explicit
no-rollback boundary for old server binaries. Before its first promotion into
each deployed server environment:

1. Release validation must confirm the exact migration exists in the
   PostgreSQL, MySQL, and SQLite migration trees and that their final schemas
   agree.
2. Refresh and record the current `../0.2` predecessor `HEAD`, dirty
   state, schema, readers, and writers. The supported predecessor cannot create
   rows under the activated schema or read novel rows with nullable legacy
   identity.
3. Start a maintenance window in the hosting control plane. Stop or scale to
   zero **every existing API and worker server instance that can write the
   target database**, then verify that no old server process or container
   remains. Removing API traffic alone is insufficient because the worker also
   writes database state.
4. A release approver must verify backup and restore readiness, attest that all
   old API and worker writers are stopped and will remain stopped if migration
   fails, and explicitly accept that old-server rollback is prohibited after
   activation.
5. Use the unified release confirmation, or the direct server-promotion
   `qualified_v4_activation_approval` checkbox. The promotion workflow records
   the named migration and acknowledgement in its job summary before changing
   a release or deploy branch.
6. Keep the maintenance window in force while the candidate API and worker
   deployments start. Do not end it until the activation migration has a
   successful `finished_at` entry in Prisma's `_prisma_migrations` table and
   the current-version API and worker instances are ready.

The current hosted deployment path is not itself a quiescence mechanism. A
deploy-branch push calls independent API and worker deployment webhooks, API
first, and each new container runs `prisma migrate deploy` in its entrypoint
before starting its server role. Normal rolling replacement can therefore
leave predecessor API or worker writers alive while the first candidate
container migrates. Prisma's migration lock serializes migration runners; it
does not stop application writes. Complete step 3 before dispatching the
promotion rather than relying on the rollout or entrypoint to drain writers.

If migration, build, or candidate startup fails, stop the candidate deployment
or restart loop and keep both old server roles stopped. Do not restart the
predecessor image or retry the normal rolling deployment. Preserve the
database, inspect its schema and Prisma migration record, and obtain an
approved provider-specific recovery procedure before any manual DDL or
`prisma migrate resolve` action.

The release admission check rejects a PostgreSQL/MySQL/SQLite split-brain and
any candidate that removes the activation from an already-activated
environment. After the deployed baseline contains the migration, the check
does not require recurring approval; Prisma's existing `_prisma_migrations`
history remains the sole applied-state record. Do not add a runtime feature
flag, product setting, or second migration ledger for this boundary.

### Account lifecycle activation (development)

`20260905220000_add_team_home_governance` activates `Account.status` and
contracts the old Account-disable RepeatKey namespace. It is independently a
no-old-server boundary: a status-unaware server can re-admit inactive Accounts
even if Qualified Connected Accounts V4 is absent. Before first deployment,
refresh immutable server artifact/deploy provenance and the current `../0.2`
Account readers/writers, verify provider migration parity/backfill, stop every
old API and worker instance sharing the database, and keep them stopped through
migration and status-aware startup. Teams feature disablement does not relax
this Account authentication boundary, and no client update floor follows.

The managed installer shares the existing irreversible-migration admission and
rollback path for both boundaries. In current development source, SQLite
migration admission inspects the existing schema and finished migration ledger
before migration writes. The managed installer's forward-recovery capability is
required when an irreversible migration is pending on an existing database,
including a legacy schema without a ledger. A fresh database can bootstrap
directly. A completed irreversible migration remains subject to checksum
verification during deployment. Stack server startup lacks the updater's
recovery contract. Migrate existing data through the updated managed Personal
Home installer with all other server processes stopped. Shared-DB QA consumers set
`HAPPIER_SQLITE_AUTO_MIGRATE=0` and `HAPPIER_STACK_MIGRATE_MODE=skip` after the
database owner has migrated it. Do not manually declare
`HAPPIER_UPDATER_FORWARD_RECOVERY_CAPABILITY` to bypass admission.
On candidate failure the updater queries
the candidate migration executable against the existing migration ledger and
refuses previous-runtime restoration if any included boundary is applied or
cannot be determined. Recovery remains with the existing updater owner; there
is no shadow disable marker, dual writer, or extra activation ledger.

The V4-specific hosted promotion approval above is not Account-status activation
certification. The release owner must verify this lifecycle boundary against the
actual deployment before dispatch. Docker, runner, and manual deployment
operators must enforce quiescence themselves. Old binaries have no new startup
refusal mechanism: manually starting one against the activated database is
unsupported and unsafe. After failure, preserve the database/recovery artifacts,
keep old server roles stopped, and use an approved forward recovery with a
status-aware server rather than restarting the predecessor.

### MySQL Voice conversation grant-provenance rollout

`20260729102000_add_voice_conversation_grant_provenance` has a MySQL-only
non-atomic rollout boundary. MySQL commits the column `ALTER TABLE` before the
following compatibility trigger is installed. An old API or worker that
deletes a Voice lease in that interval can permanently erase the only exact
grant provenance. Prisma's migration lock does not stop those application
writes.

Before the migration is first applied to each server environment that uses
MySQL:

1. Start a maintenance window in the hosting control plane. Stop or scale to
   zero every old API and worker instance that can write the target database,
   and verify that no old process or container remains. Keep all old writers
   stopped for the complete migration window.
2. Using the exact target database and migration identity, record:

   ```sql
   SELECT CURRENT_USER(), @@GLOBAL.log_bin, @@GLOBAL.log_bin_trust_function_creators;
   SHOW GRANTS FOR CURRENT_USER;
   ```

   The identity must have `ALTER`, `UPDATE`, and `TRIGGER` authority for the
   target schema. When binary logging is enabled, either
   `log_bin_trust_function_creators` must be `ON` for trigger creation or the
   migration identity's equivalent trigger-creation authority must already
   have been proven against a disposable clone with the same MySQL version,
   variables, and grants. A schema-scoped `TRIGGER` grant alone is not
   sufficient when that server policy still rejects `CREATE TRIGGER`.
3. Confirm that the account named by `CURRENT_USER()` will remain valid while
   `VoiceSessionLease_preserve_conversation_grant` exists. The trigger runs
   with its definer's authority; do not remove or invalidate that account
   before a later migration removes or safely replaces the adapter.
4. Only after steps 1–3, start the deployment or direct migration through the
   hosting provider's maintenance-window procedure. If containers normally
   migrate on startup, keep the old deployment stopped before starting the
   first candidate container. Admit that one migration invocation with:

   ```text
   HAPPIER_DB_MIGRATION_APPROVAL=20260729102000_add_voice_conversation_grant_provenance
   ```

   The exact value is an operator attestation to the external drain and
   definer-lifetime checks above; it is not database evidence that writers
   stopped. The canonical MySQL migration command refuses the pending
   migration without it.
5. Keep the maintenance window in force until the migration has a successful
   `finished_at` entry in `_prisma_migrations`, the trigger exists in
   `INFORMATION_SCHEMA.TRIGGERS` with the expected definer, and current-version
   API and worker instances are ready.

Before Prisma runs, the canonical MySQL migration command checks the live
database's migration ledger, effective schema/table grants visible to
`SHOW GRANTS`, and the binary-logging/trusted-creator policy. It refuses the
unsafe binary-log policy before the first `ALTER` unless the migration identity
has provable global `SUPER` authority. After Prisma returns, it verifies the
finished migration record and exact trigger shape/definer before the server can
start. The same preflight and postflight cover every pending MySQL migration in
the current tree that installs a trigger, including the Session Follow,
provisioned-identity, and Workflow Run invariants. Those later migrations do not
require the Voice maintenance-window approval above; the command derives their
required table-scoped `TRIGGER` authority directly from the pending migration
set.

If migration or startup fails, keep old writers stopped. Do not restart an old
API or worker against a schema where the columns may exist without the trigger.
Preserve the database, correct the target privilege/configuration failure, and
use an approved provider-specific recovery procedure before retrying DDL or
running `prisma migrate resolve`.

The repository does not enforce this transition with a GitHub promotion gate:
the release workflow has no trusted mapping from an environment to its live
database provider or applied Prisma state. Migration-file presence in a Git
ref does not prove that a previous deployment applied the migration
successfully. The SQL observations above prove trigger prerequisites, not the
absence of external writers. The hosting or self-host operator owns the
external drain fact and must complete this procedure before container
entrypoints or direct `migrate:mysql:deploy` invocations apply the migration.
The required exact-migration environment value records that external
attestation but does not prove it; a database marker likewise cannot prove
that external writers are actually drained.
