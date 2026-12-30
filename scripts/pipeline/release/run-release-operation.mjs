import { execFile, execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFile, cp, mkdir, mkdtemp, readFile, readdir, readlink, realpath, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import { awaitHostedRun, createGitHubCommand, dispatchAndAwaitRun, HostedRunFailedError, readHostedRun } from '../deploy/dispatch-and-await-run.mjs';
import { createReleaseAppTokenProvider } from '../github/mint-release-app-token.mjs';
import { hasAdditionalReleaseValidationSuites, resolveReleaseValidationPlan } from '../release-validation/resolve-validation-plan.mjs';
import { defaultDistTagForChannel } from '../npm/dist-tag.mjs';
import { allowlistReleaseBuildEnv, loadSecrets } from '../secrets/load-secrets.mjs';
import { SOURCE_CI_ADMISSION_SURFACE, projectPublicReleaseStatus, renderHostedReleaseSummary, summarizeReleaseStatus } from './summarize-release-status.mjs';
import { admitRelease } from './admit-release.mjs';
import { dispatchReleaseDeploy } from './release-deploy-node.mjs';
import { resolveRollingPublishVersion, validateExactRollingPublishVersion } from './lib/rolling-version-allocation.mjs';
import { getPublicReleaseRingEntry, normalizePublicReleaseChannel, resolveEmbeddedPolicyForChannel, resolveUiWebBuildEnvForChannel } from './lib/public-release-rings.mjs';
import { canBuildBeforeSourceValidation, devIosNodeIds, isPublicDockerNode, npmCandidateNodes, npmProductsForNode, releaseNodeVersion, releaseValidationPlanInputs, RELEASE_NODES, RELEASE_PRODUCT_MANIFESTS, SOURCE_BINARY_SMOKE_NODE_ID } from './release-graph.mjs';
import { createReleaseNodeExecutor, nodeArtifact, runReleaseProcess } from './release-node.mjs';
import { signingDependencyProfile } from './install-signing-dependencies.mjs';
import { runRelease } from './release-runner.mjs';
import { readHostedReleaseOperationStatus, readHostedReleaseResume, resolveReleaseResume } from './resolve-release-resume.mjs';
import { resolvePublishedCandidate } from './verify-release-candidate-identity.mjs';

import { nativeBuildCacheDigest } from '../expo/native-build-cache-inputs.mjs';
import { parseTestflightBuildRequest } from '../expo/testflight-build-request.mjs';
import { hostedReleaseIdentityFromEnvironment, prepareHostedRelease } from './prepare-hosted-release.mjs';
export { hostedReleaseRequestFromEnvironment } from './prepare-hosted-release.mjs';

const exec = promisify(execFile);
const operationPattern = /^rel_[\w-]{8,80}$/u;
const git = (root, ...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const readJson = async (file) => JSON.parse(await readFile(file, 'utf8'));
const operationPath = (operationId) => join(homedir(), '.happier', 'release-operations', operationId);

// Every run makes its own source checkouts, about 15 GB each once installed. Nothing reads them afterwards.
const checkoutPattern = /^(?:candidate|control|ota-control|docker-source)-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}(?:\.tar)?$/u;
async function removeCheckouts(operationDir) {
  try {
    for (const name of await readdir(operationDir)) {
      if (checkoutPattern.test(name)) await rm(join(operationDir, name), { recursive: true, force: true });
    }
  } catch (error) {
    console.warn(`[release] checkout cleanup: ${error.message}`);
  }
}

function hasCommit(root, sha) {
  try {
    git(root, 'cat-file', '-e', `${sha}^{commit}`);
    return true;
  } catch (error) {
    if (error.status !== 128) throw error;
    return false;
  }
}

export async function materialize(root, sha, directory, env, withGit) {
  const fetchCommit = (cwd, shallow = git(cwd, 'rev-parse', '--is-shallow-repository') === 'true') =>
    runReleaseProcess('git', ['fetch', '--no-tags', ...(shallow ? ['--depth=1'] : []), 'origin', sha], { cwd, env });
  const windowsSnapshot = process.platform === 'win32' && !withGit;
  const needsGit = withGit || windowsSnapshot;
  const partialControl = needsGit && git(root, 'config', '--type=bool', '--default=false', '--get', 'remote.origin.promisor') === 'true';
  if (!partialControl && !hasCommit(root, sha)) await fetchCommit(root);
  if (needsGit) {
    if (partialControl) {
      // A shared clone cannot retrieve missing blobs promised by its control checkout.
      // Fetch the complete exact source tree so EAS can clone the candidate over file://.
      const origin = git(root, 'remote', 'get-url', 'origin');
      await runReleaseProcess('git', ['init', '--quiet', directory], { cwd: root, env });
      await runReleaseProcess('git', ['remote', 'add', 'origin', origin], { cwd: directory, env });
      await fetchCommit(directory, true);
    } else {
      await runReleaseProcess('git', ['clone', '--shared', '--no-checkout', '--', root, directory], { cwd: root, env });
      // Git uses a transport clone for shallow sources, which can omit FETCH_HEAD.
      if (!hasCommit(directory, sha)) await fetchCommit(directory);
    }
    // Git for Windows can materialize symlink blobs as files without symlink privileges.
    const config = windowsSnapshot ? ['-c', 'core.symlinks=false', '-c', 'core.autocrlf=false'] : [];
    await runReleaseProcess('git', [...config, 'switch', '--detach', sha], { cwd: directory, env });
    if (windowsSnapshot) await rm(join(directory, '.git'), { recursive: true, force: true });
    return;
  }
  await mkdir(directory, { recursive: false });
  const archive = `${directory}.tar`;
  git(root, 'archive', '--format=tar', `--output=${archive}`, sha);
  await runReleaseProcess('tar', ['-xf', `../${basename(archive)}`], { cwd: directory, env });
}

async function relativizeCandidateLinks(directory) {
  // Yarn's POSIX links are relative, but install hooks (such as the UI peer-link hook) can create absolute links.
  const roots = [resolve(directory), await realpath(directory)];
  for (const entry of await readdir(directory, { recursive: true, withFileTypes: true })) {
    if (!entry.isSymbolicLink()) continue;
    const link = join(entry.parentPath, entry.name);
    const target = await readlink(link);
    if (!isAbsolute(target)) continue;
    const absolute = resolve(target);
    const root = roots.find((path) => absolute === path || absolute.startsWith(path + sep));
    if (root === undefined) continue;
    const sibling = join(directory, relative(root, absolute));
    await unlink(link);
    await symlink(relative(dirname(link), sibling) || '.', link);
  }
}

function executor({ root, operationDir, admitted, env, secrets, artifactDir, readAppKeys, local = false }) {
  let candidate;
  let candidateArchive;
  const controls = new Map();
  let otaControl;
  const ring = normalizePublicReleaseChannel(admitted.environment);
  async function checkout({ name, sha, buildEnv, install, withGit }) {
    const directory = join(operationDir, `${name}-${randomUUID()}`);
    await materialize(root, sha, directory, buildEnv, withGit);
    await install?.(directory, buildEnv);
    return directory;
  }
  function candidateRoot(buildEnv, { archive = false } = {}) {
    if (archive) {
      candidateArchive ??= checkout({
        name: 'docker-source', sha: admitted.sourceSha, buildEnv, withGit: false,
      });
      return candidateArchive;
    }
    candidate ??= checkout({
      name: 'candidate', sha: admitted.sourceSha, buildEnv, withGit: true,
      install: async (directory, env) => {
        if (process.platform === 'win32' && !admitted.versions.desktop) return;
        await runReleaseProcess('corepack', ['yarn', 'install', '--frozen-lockfile', '--ignore-engines', '--ignore-platform', '--non-interactive', '--prefer-offline'], {
          cwd: directory,
          env: { ...env, YARN_PRODUCTION: 'false', HAPPIER_UI_VENDOR_WEB_ASSETS: '0',
            HAPPIER_EMBEDDED_POLICY_ENV: resolveEmbeddedPolicyForChannel(ring),
            ...resolveUiWebBuildEnvForChannel(ring, {}), EXPO_APP_SCHEME: getPublicReleaseRingEntry(ring).appScheme },
        });
        if (local) await relativizeCandidateLinks(directory);
      },
    });
    return candidate;
  }
  const nodes = createReleaseNodeExecutor({
    controlRoot: root, env, secrets, artifactDir, readAppKeys, candidateRoot,
    trustedRoot(nodeId) {
      if (nodeId === 'mobile:publish-ota') {
        otaControl ??= checkout({
          name: 'ota-control', sha: admitted.controlSha, buildEnv: allowlistReleaseBuildEnv(env), withGit: true,
          install: (directory, env) => runReleaseProcess('bash', ['scripts/ci/yarn-install-with-retry.sh',
            '--frozen-lockfile', '--ignore-engines', '--non-interactive'], {
            cwd: directory,
            env: { ...env, HAPPIER_INSTALL_SCOPE: 'ui,protocol,release-runtime', HAPPIER_UI_VENDOR_WEB_ASSETS: '0',
              YARN_PRODUCTION: 'false', npm_config_production: 'false' },
          }),
        });
        return otaControl;
      }
      const profile = signingDependencyProfile(nodeId);
      if (!controls.has(profile)) {
        controls.set(profile, checkout({
          name: 'control', sha: admitted.controlSha, buildEnv: allowlistReleaseBuildEnv(env),
          install: profile && ((directory, env) => runReleaseProcess(process.execPath, [
            'scripts/pipeline/release/install-signing-dependencies.mjs', profile,
          ], { cwd: directory, env })),
        }));
      }
      return controls.get(profile);
    },
  });
  if (!local) return nodes;
  return {
    ...nodes,
    async execute(node, context) {
      const buildEnv = allowlistReleaseBuildEnv(env);
      let directory;
      let copy;
      const candidate = (options) => copy ??= (async () => {
        const base = await candidateRoot(buildEnv, options);
        directory = resolve(operationDir, `candidate-${randomUUID()}`);
        // Local candidate execution is on macOS. Clone on APFS and preserve the relocated symlinks.
        await runReleaseProcess('cp', ['-Rc', resolve(base), directory], { env: buildEnv });
        return directory;
      })();
      try {
        return await nodes.execute(node, { ...context, candidate });
      } finally {
        if (directory) {
          await rm(directory, { recursive: true, force: true }).catch((error) => console.warn(`[release] candidate cleanup: ${error.message}`));
        }
      }
    },
  };
}

async function readLocalProductionAppKeys(repository, env) {
  const missing = ['POSTHOG_API_KEY', 'SENTRY_DSN'].filter((name) => !env[name]?.trim());
  if (missing.length === 0) return {};

  const values = {};
  await Promise.all(missing.map(async (name) => {
    try {
      // Use the operator's gh login, as for the other local release reads.
      const { stdout } = await exec('gh', ['api', `repos/${repository}/actions/variables/${name}`], { env });
      const { value } = JSON.parse(stdout);
      if (typeof value === 'string' && value.trim()) values[name] = value.trim();
    } catch {
      // Leave the variable unset so the app-key guard can report the missing input.
    }
  }));
  return { values, source: `GitHub repository variables for ${repository} via gh api` };
}

function localSecrets(environment) {
  return loadSecrets({
    baseEnv: allowlistReleaseBuildEnv(process.env), secretsSource: 'keychain',
    keychainService: 'happier/pipeline', deployEnvironment: environment,
  });
}

async function resolveVersions(input, root, products, suppliedVersions = {}) {
  const versions = {};
  const baseVersions = {};
  const channel = normalizePublicReleaseChannel(input.environment);
  await Promise.all(products.map(async (product) => {
    const baseVersion = JSON.parse(git(root, 'show', `${input.sourceSha}:${RELEASE_PRODUCT_MANIFESTS[product]}`)).version;
    const explicitVersion = suppliedVersions[product];
    baseVersions[product] = baseVersion;
    if (product === 'mobile') {
      if (explicitVersion && explicitVersion !== baseVersion) throw new Error('[release] mobile version must match admitted source');
      versions[product] = baseVersion;
      return;
    }
    const productId = product === 'desktop' ? 'ui-desktop' : product;
    versions[product] = explicitVersion
      ? validateExactRollingPublishVersion({ productId, channel, baseVersion, version: explicitVersion })
      : (await resolveRollingPublishVersion({ repoRoot: root, productId, channel, baseVersion,
        dryRun: input.dryRun, env: process.env })).version;
  }));
  return { ...input, versions, baseVersions };
}

const nodeProducts = (nodes) => Object.keys(RELEASE_PRODUCT_MANIFESTS)
  .filter((product) => nodes.some(({ id, products }) => id.startsWith(`${product}:`) || products?.includes(product)));

function hostedArtifactDirectory(operationDir, id) {
  return join(operationDir, 'artifacts', nodeArtifact(id));
}

async function downloadArtifacts({ repository, runId, ids, operationDir, env }) {
  const staging = await mkdtemp(join(operationDir, 'download-'));
  try {
    await exec('gh', ['run', 'download', String(runId), '--repo', repository, '--name', 'release-node-results', '--dir', staging], { env });
    return await Promise.all(ids.map(async (id) => {
      const dir = hostedArtifactDirectory(operationDir, id);
      await cp(join(staging, nodeArtifact(id)), dir, { recursive: true });
      return [id, await readJson(join(dir, 'node-result.json'))];
    }));
  } finally {
    await rm(staging, { recursive: true, force: true }).catch((error) => console.warn(`[release] download cleanup: ${error.message}`));
  }
}

export function projectHostedReleaseNodeInputs(group, request, out) {
  const ids = group.map(({ id }) => id);
  const artifacts = group.flatMap(({ id, deps }) => id === 'terminal:issues' ? ['issues:snapshot']
    : ['docker', 'deploy', 'homebrew', 'terminal'].includes(id.split(':')[0]) ? []
      : deps.filter((dep) => dep !== 'issues:snapshot'));
  const deps = Object.fromEntries(artifacts.filter((id) => !ids.includes(id) && !RELEASE_NODES.find((node) => node.id === id)?.workflow)
    .flatMap((id) => out(id)?.hostedRun ? [[id, out(id).hostedRun.id]] : []));
  const placement = group[0].placement;
  // The local dev submit already uploaded the IPA. TestFlight needs only its build identity.
  const iosSubmit = request.environment === 'dev' && ids.includes('mobile:testflight') ? out('mobile:submit-ios') : undefined;
  const localIosBuild = iosSubmit && !iosSubmit.hostedRun
    ? iosSubmit.skipped ? { skipped: true } : iosSubmit.storeBuild
    : undefined;
  const npmProducts = group[0].id === 'npm:publish' ? npmProductsForNode(group[0]) : undefined;
  return {
    placement, channel: request.environment, validation_profile: request.profile,
    authorized_promotion_source_sha: request.sourceSha, ci_run_id: String(request.ciRunId ?? ''),
    ...(request.ciWaiver && { waive_ci: 'true', override_reason: request.ciWaiver.reason }),
    hmaint_operation_id: request.operationId, workflow_control_sha: request.controlSha,
    nodes: JSON.stringify({ ids: ids.join(','), versions: Object.fromEntries([...new Set([
      ...nodeProducts(group), ...(npmProducts ?? []), ...Object.keys(deps).map((id) => id.split(':')[0]).filter((product) => Object.hasOwn(RELEASE_PRODUCT_MANIFESTS, product)),
    ])].map((product) => [product, releaseNodeVersion(request, `${product}:publish`)])),
      sourceBranch: request.sourceBranch, deps, localIosBuild,
      npmProducts,
      desktopCliVersion: ids.includes('desktop:validate') ? out('cli:validate')?.version : undefined,
      devIosSubmit: group.find(({ id }) => id === 'mobile:dev-ios')?.devIosSubmit,
      storeSubmit: group.filter((node) => node.storeSubmit).map(({ id }) => id),
      latestVersions: ids.includes('terminal:latest') ? Object.fromEntries(Object.keys(RELEASE_PRODUCT_MANIFESTS)
        .map((product) => [product, out(`${product}:validate`)?.version])) : undefined,
      resetMain: ids.includes('terminal:main') ? request.dispatch?.mode.endsWith('_reset') : undefined,
      releaseNotesId: request.releaseNotesId,
      expoReleaseMessage: group.some((node) => node.needsReleaseNotes) ? request.expoReleaseMessage : undefined,
      serverPromotionRetry: request.serverPromotionRetry,
      releaseMessage: group.some((node) => node.needsReleaseNotes) ? request.releaseMessage : undefined,
      sourceContractsResult: request.sourceContractsResult, trustRootsResult: request.trustRootsResult }),
  };
}

// Mirrors release.yml's run-name, which GitHub does not expose to the job.
export function hostedRunIdentity(request, env) {
  const id = Number(env.GITHUB_RUN_ID);
  const placement = request.placement ?? (request.inputs?.nodes ? request.inputs.placement : undefined);
  const name = placement
    ? `RELEASE node (${request.operationId ?? request.inputs.hmaint_operation_id}, ${placement})`
    : request.inputs?.hmaint_operation_id
    ? `RELEASE — Publish (${request.inputs.hmaint_operation_id}, ${request.inputs.hmaint_attempt_id})`
    : `RELEASE — Publish (${request.environment === 'dev' ? 'dev' : 'manual'})`;
  return { id, url: `https://github.com/${request.repository}/actions/runs/${id}`, name };
}

async function writePublicReleaseStatus(operationDir, status) {
  const dir = join(operationDir, 'public');
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'release-status.json'), JSON.stringify(projectPublicReleaseStatus(status), null, 2) + '\n');
}

function hostedAdmissionStatus(request, env, id, result) {
  return summarizeReleaseStatus({
    operationId: request.operationId || undefined,
    run: hostedRunIdentity(request, env),
    channel: request.environment,
    sourceSha: request.sourceSha,
    requestedSurfaces: [{ id, required: true, evidence: 'verified' }],
    surfaces: [{ id, result, identity: { sourceSha: request.sourceSha, verified: result === 'success',
      ...(request.ciRunId && { ciRunId: request.ciRunId }) } }],
  });
}

export async function writeHostedReleaseStatus({ operationDir, env }) {
  const request = env.INPUTS && hostedReleaseIdentityFromEnvironment(env);
  const file = join(operationDir, 'release-status.json');
  if (existsSync(file)) {
    const status = await readJson(file);
    if (request) status.run.name = hostedRunIdentity(request, env).name;
    if (!request?.dryRun) await writePublicReleaseStatus(operationDir, status);
    const summary = renderHostedReleaseSummary(status);
    if (summary) await appendFile(env.GITHUB_STEP_SUMMARY, summary);
  } else if (request && !request.dryRun && !existsSync(join(operationDir, 'public', 'release-status.json'))) {
    // Admission may fail before the runner can checkpoint. A bound hmaint
    // request still has enough identity to report that failure.
    if (operationPattern.test(request.operationId ?? '') && /^[0-9a-f]{40}$/u.test(request.sourceSha ?? '') && request.environment) {
      await writePublicReleaseStatus(operationDir, hostedAdmissionStatus(request, env, SOURCE_CI_ADMISSION_SURFACE, 'failed'));
    }
  }
}

export function applyLegacyResume(input, legacy) {
  const ui = legacy.resumeInputs?.deployUi;
  const completedUi = legacy.completed.deployUi;
  const dispatch = input.dispatch;
  if (dispatch && ui?.expoAction !== undefined && ui.expoAction !== 'none'
      && dispatch.uiExpoAction !== 'none' && ui.expoAction !== dispatch.uiExpoAction) {
    throw new Error('[release] cannot combine the resumed and requested Expo actions');
  }
  const deployTargets = [...new Set([...(dispatch?.deployTargets ?? []),
    ...['Server', 'Ui', 'Website', 'Docs'].filter((key) => legacy.requested[`deploy${key}`]).map((key) => key.toLowerCase()),
  ])];
  return { ...input,
    sourceSha: legacy.sourceSha, risks: legacy.verificationRisks,
    ...(dispatch && { dispatch: { ...dispatch, deployTargets,
      uiExpoAction: ui?.expoAction && ui.expoAction !== 'none' ? ui.expoAction : dispatch.uiExpoAction,
      desktopMode: ui?.desktopMode && ui.desktopMode !== 'none' ? ui.desktopMode : dispatch.desktopMode,
      publishUiWeb: dispatch.publishUiWeb || ui?.deployWeb,
    } }),
    resumeVersions: Object.fromEntries(Object.entries(legacy.versions).filter(([, version]) => Boolean(version))),
    resumeRollingComplete: { cli: legacy.completed.cliRolling, stack: legacy.completed.stackRolling,
      server: legacy.completed.serverRolling, 'ui-web': legacy.completed.uiWebRolling,
      'ui-desktop': input.environment === 'dev' && legacy.completed.uiDesktop },
    resumeNpmProducts: Object.keys(npmCandidateNodes).filter((id) =>
      legacy.resumeInputs?.npm[`publish${id[0].toUpperCase()}${id.slice(1)}`]),
    resumeNpmComplete: legacy.completed.npm,
    uiCompleted: { ...legacy.uiCompleted, ...(input.environment === 'dev' && legacy.completed.uiMobile
      && { ota: true, apk: true, nativeIos: true }),
      desktop: legacy.completed.uiDesktop || completedUi && ui?.desktopMode !== 'none' },
    bumpPlan: {
      resume_cli_requested: Boolean(legacy.versions.cli),
      resume_server_requested: Boolean(legacy.versions.server),
      resume_deploy_ui_web_requested: ui?.deployWeb === true,
      deploy_ui_resume_complete: completedUi && ui?.deployWeb === true,
      ...Object.fromEntries([
        ['docker', 'docker'], ['deploy_server', 'deployServer'],
        ['deploy_docs', 'deployDocs'], ['deploy_website', 'deployWebsite'],
      ].flatMap(([node, fact]) => [
        [`resume_${node}_requested`, legacy.requested[fact]],
        [`resume_${node}_complete`, legacy.completed[fact]],
      ])),
    },
  };
}

export async function runReleaseOperation(input, {
  repoRoot, mode, dryRun = false, resumeOperation, operationDir, nodes, admittedNodeIds,
}) {
  let hostedStatus = null;
  let legacy;
  let devPlanningRefs;
  if (mode === 'hosted') {
    const { repository, environment: channel } = input;
    const rerun = { id: Number(process.env.GITHUB_RUN_ID), attempt: Number(process.env.GITHUB_RUN_ATTEMPT) };
    if (rerun.attempt > 1) {
      hostedStatus = await readHostedReleaseOperationStatus({ repository, channel, runId: rerun.id, rerun });
    }
    if (!hostedStatus && !admittedNodeIds && input.resumeRunId) {
      ({ graph: hostedStatus = null, legacy } = await readHostedReleaseResume({
        repository, channel, runId: input.resumeRunId, sourceSha: input.sourceSha, operationId: input.operationId,
      }));
    }
  }
  if (mode === 'hosted' && input.inputs) {
    ({ devPlanningRefs, ...input } = await prepareHostedRelease(input, { repoRoot, graph: hostedStatus, legacy }));
    if (input.skip) {
      console.log(input.skip);
      if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, input.skip + '\n');
      if (input.decision && operationDir) {
        await writePublicReleaseStatus(operationDir, hostedAdmissionStatus(input, process.env,
          'rolling_release_current', 'success'));
      }
      return;
    }
    dryRun = input.dryRun;
  }
  if (legacy) input = applyLegacyResume(input, legacy);
  const operationId = resumeOperation || input.operationId || hostedStatus?.operationId
    || (mode === 'hosted' ? `rel_hosted_${process.env.GITHUB_RUN_ID}` : `rel_${randomUUID()}`);
  if (!operationPattern.test(operationId)) throw new Error('[release] invalid operation ID');
  const dir = operationDir ?? operationPath(operationId);
  const statusPath = join(dir, 'release-status.json');
  const status = resumeOperation ? await readJson(statusPath) : hostedStatus;
  if (status === null && existsSync(statusPath)) throw new Error(`[release] operation ${operationId} already exists; use --resume`);
  const resume = status && resolveReleaseResume({ operationOrigin: true, status, expected: {
    operationId, repository: input.repository, channel: input.environment,
    sourceSha: input.sourceSha, ciRunId: input.ciRunId || undefined,
  } });
  const resumedVersions = Object.fromEntries((status?.surfaces ?? [])
    .filter(({ id, identity }) => id.includes(':') && Object.hasOwn(RELEASE_PRODUCT_MANIFESTS, id.split(':')[0]) && identity?.version)
    .map(({ id, identity }) => [id.split(':')[0], identity.version]));
  const resumeNpmProducts = status
    ? status.surfaces.find(({ id }) => id === 'npm:publish')?.identity?.products
    : input.resumeNpmProducts;
  let admitted;
  const token = createReleaseAppTokenProvider(input.repository,
    () => mode === 'local' ? localSecrets(input.environment).env : process.env, mode);
  const writeEnv = async () => ({ ...allowlistReleaseBuildEnv(process.env), GH_TOKEN: await token() });
  const resolveCommand = async () => createGitHubCommand(await writeEnv());
  const hostedRunnerRetry = {};
  const ciRunnerRetry = { resolveRerunCommand: resolveCommand, ciSummary: true };
  const dispatchSourceValidation = async ({ sourceSha, sourceBranch, profile, needs, reuse, onRun }) => {
    const inputs = {
      source_sha: sourceSha, source_branch: sourceBranch, validation_profile: profile,
      run_contracts: String(Boolean(needs.contracts)), run_mysql: String(Boolean(needs.mysql)),
      run_platform: String(Boolean(needs.platform)), run_trust_roots: String(Boolean(needs.trustRoots)),
      reuse_schtasks: String(reuse.self_host_schtasks === 'success'),
      run_binary_smoke: String(Boolean(needs.binarySmoke)),
    };
    const run = await dispatchAndAwaitRun('release-source-validation.yml', inputs, {
      repository: input.repository, ref: input.workflowRef ?? 'dev', resolveCommand, onRun, detach: true,
      // Ordered as in release-source-validation.yml's run-name.
      reuse: { actor: 'happier-release-bot[bot]', title: `RELEASE source validation ${Object.values(inputs).join(' ')}` },
    });
    console.log(`[release] Source validation ${run.url}`);
    return async () => {
      await awaitHostedRun(run, { repository: input.repository, resolveCommand, runnerRetry: ciRunnerRetry });
      return { hostedRun: run, validatedSourceSha: sourceSha, sourceContractsResult: needs.contracts ? 'success' : reuse.source_contracts_production,
        gates: { mysql: needs.mysql ? 'success' : reuse.mysql_result,
          platform: needs.platform ? 'success' : reuse.platform_result,
          trustRoots: needs.trustRoots ? 'success' : reuse.trust_roots_result } };
    };
  };
  const secrets = async () => {
    const bundle = localSecrets(admitted.environment);
    const ghToken = await token();
    return {
      env: { ...bundle.env, GH_REPO: admitted.repository, GH_TOKEN: ghToken, GITHUB_TOKEN: ghToken },
      secretValues: [...bundle.secretValues, ghToken],
    };
  };
  let nodeExecutor;
  const awaitValidation = async (run, group, { admitted: request }) => {
    let runFailure;
    try {
      await awaitHostedRun(run, { repository: request.repository, resolveCommand });
    } catch (error) {
      if (!(error instanceof HostedRunFailedError) || error.conclusion !== 'failure') throw error;
      runFailure = error;
    }
    const staging = await mkdtemp(join(dir, 'validation-'));
    try {
      const verdicts = await (async () => {
        await exec('gh', ['run', 'download', String(run.id), '--repo', request.repository, '--name', 'release-validation-results', '--dir', staging], { env: await writeEnv() });
        return readJson(join(staging, 'release-validation-results.json'));
      })().catch((error) => { throw runFailure ?? error; });
      return Object.fromEntries(group.map(({ id }) => [id, {
        version: releaseNodeVersion(request, id), sourceSha: request.sourceSha, hostedRun: run,
        verified: verdicts[id.split(':')[0].replace('-', '_')] === true,
      }]));
    } finally {
      await rm(staging, { recursive: true, force: true }).catch((error) => console.warn(`[release] validation cleanup: ${error.message}`));
    }
  };
  const readResults = async (run, group, { admitted: request }) => {
    const node = group[0];
    const results = node.id === 'npm:publish'
      ? [[node.id, { sourceSha: request.sourceSha }]]
      : await downloadArtifacts({ repository: request.repository, runId: run.id, ids: group.map(({ id }) => id), operationDir: dir, env: await writeEnv() });
    return Object.fromEntries(results.map(([id, identity]) => [id, { ...identity, hostedRun: run }]));
  };
  const dispatchNodes = (group, { admitted: request, out, onRun, detach }) =>
    dispatchAndAwaitRun('release.yml', projectHostedReleaseNodeInputs(group, request, out),
      { repository: request.repository, ref: input.workflowRef ?? 'dev', resolveCommand, onRun, detach, runnerRetry: hostedRunnerRetry });
  const sourceSmokeResult = (request, hostedRun) => ({
    [SOURCE_BINARY_SMOKE_NODE_ID]: { sourceSha: request.sourceSha, ...(hostedRun && { hostedRun }) },
  });
  const readNodeResults = async (run, group, context) => {
    const results = await readResults(run, group, context);
    if (!results['server:promote']?.retryFreshRunner) return results;
    console.warn('[release] retrying server rolling promotion on a fresh runner after exit 75');
    const retry = await dispatchNodes(group, { ...context, admitted: { ...context.admitted, serverPromotionRetry: true } });
    return readResults(retry, group, context);
  };
  // A killed run leaves its checkouts behind for the resume to remove.
  const ownsCheckouts = mode === 'local' && !dryRun;
  if (ownsCheckouts && existsSync(dir)) await removeCheckouts(dir);
  const result = await runRelease({
    mode, dryRun, operationDir: dir, resume, admittedNodeIds, requestedNodeIds: nodes?.flatMap((ids) => ids.split(',').map((id) => id.trim())),
    admit: async () => {
      admitted = admittedNodeIds ? input : await admitRelease({ ...input, resumeNpmProducts,
        verificationRisks: resume?.verificationRisks,
        resumeDockerProducts: resume?.observed['docker:publish']?.identity.products, resumeNodeIds: resume?.nodeIds, entry: mode, repoRoot, operationId, dryRun,
        ciRunId: input.ciRunId || resume?.ciRunId,
        sourceSha: input.sourceSha || resume?.sourceSha,
        // A local release always runs the checked-out control, so a resume can carry its correction.
        controlSha: input.controlSha || (mode === 'hosted' && resume?.controlSha) || git(repoRoot, 'rev-parse', 'HEAD'),
      }, {
        dispatchSourceValidation, deferSourceEvidence: true, devPlanningRefs,
        canonicalCiRunnerRetry: ciRunnerRetry,
      });
      if (mode === 'hosted') {
        const identity = hostedRunIdentity(input, process.env);
        // Manual and nightly checkpoints use a synthetic operation ID, which
        // does not appear in the GitHub display title.
        admitted.run = { ...identity, name: input.operationId ? identity.name : operationId, controlSha: admitted.controlSha,
          ...(admitted.ciWaiver ? { ciWaiver: admitted.ciWaiver } : { ciRunId: String(admitted.ciRunId) }) };
        const overrides = admitted.dispatch?.overrides;
        if (overrides?.waiveValidationSuiteIds.length && process.env.GITHUB_STEP_SUMMARY) {
          await appendFile(process.env.GITHUB_STEP_SUMMARY, `- Validation suites waived: ${overrides.waiveValidationSuiteIds.join(', ')}\n- Reason: ${overrides.reason}\n`);
        }
      }
      return admitted;
    },
    prepare: async (request, selected, { hasHostedBuild }) => {
      admitted = await resolveVersions({ ...request, dryRun }, repoRoot, nodeProducts(selected), {
        ...request.versions,
        ...request.resumeVersions,
        ...resumedVersions,
      });
      // Refuse missing dispatch authority before any unsigned build begins.
      if (hasHostedBuild) await token();
      let appKeys;
      const readAppKeys = mode === 'local' && admitted.environment === 'production'
        ? () => appKeys ??= readLocalProductionAppKeys(admitted.repository, process.env)
        : undefined;
      nodeExecutor = executor({ root: repoRoot, operationDir: dir, admitted, env: process.env, secrets, readAppKeys, local: mode === 'local',
        artifactDir: (id) => hostedArtifactDirectory(dir, id),
      });
      console.log(`[release] ${operationId} control=${admitted.controlSha} source=${admitted.sourceSha} status=${statusPath}`);
      return admitted;
    },
    execute: (node, context) => nodeExecutor.execute(node, context),
    inspectCandidate: (request, product) => resolvePublishedCandidate({
      product, repository: request.repository, channel: request.environment,
      version: releaseNodeVersion(request, `${product}:publish`), sourceSha: request.sourceSha,
    }, { GITHUB_TOKEN: process.env.GH_TOKEN || process.env.GITHUB_TOKEN || execFileSync('gh', ['auth', 'token'], { encoding: 'utf8' }).trim() }),
    dispatch: async (group, context) => {
      const { admitted: request, out, onRun, detach } = context;
      if (group[0].id === SOURCE_BINARY_SMOKE_NODE_ID) {
        if (request.sourceBinarySmokeValidated) return sourceSmokeResult(request);
        const awaitSourceSmoke = await dispatchSourceValidation({
          sourceSha: request.sourceSha, sourceBranch: request.sourceBranch, profile: 'stable',
          needs: { binarySmoke: true }, reuse: {}, onRun,
        });
        const { hostedRun } = await awaitSourceSmoke();
        return sourceSmokeResult(request, hostedRun);
      }
      if (group[0].workflow === 'release-verify.yml') {
        const products = group.map(({ id }) => id.split(':')[0]);
        const validationInputs = releaseValidationPlanInputs(request, products);
        const sourceBinarySmokeValidated = Boolean(request.sourceBinarySmokeValidated || out(SOURCE_BINARY_SMOKE_NODE_ID));
        const plan = resolveReleaseValidationPlan({
          ...validationInputs, sourceBinarySmokeValidated,
        });
        if (!hasAdditionalReleaseValidationSuites(plan)) {
          return Object.fromEntries(group.map(({ id }, index) => {
            const { version, sourceSha } = out(`${products[index]}:verify`);
            return [id, { version, sourceSha, verified: true }];
          }));
        }
        const run = await dispatchAndAwaitRun(group[0].workflow, {
          channel: request.environment,
          validation_profile: request.profile,
          ...Object.fromEntries(group.map(({ id }) => {
            const product = id.split(':')[0];
            return [`candidate_${product.replace('-', '_')}_version`, out(`${product}:verify`).version];
          })),
          candidate_source_sha: request.sourceSha,
          source_binary_smoke_validated: String(sourceBinarySmokeValidated),
          risk_cli_upgrade: String(validationInputs.risks.cliUpgrade),
          risk_session_continuity: String(validationInputs.risks.sessionContinuity),
          risk_relay_upgrade: String(validationInputs.risks.relayUpgrade),
          include_validation_suites: validationInputs.includeSuiteIds.join(','),
          waive_validation_suites: validationInputs.waiveSuiteIds.join(','),
        }, { repository: request.repository, ref: input.workflowRef ?? 'dev', resolveCommand, onRun, detach: true });
        return awaitValidation(run, group, context);
      }
      if (group[0].workflow) return dispatchReleaseDeploy(group[0], context, { resolveCommand });
      const run = await dispatchNodes(group, context);
      return detach ? null : readNodeResults(run, group, context);
    },
    inspectHostedRun: async (run, { repository }) => readHostedRun(run, { repository, command: await resolveCommand() }),
    reattach: async (run, group, context) => {
      if (group[0].id === SOURCE_BINARY_SMOKE_NODE_ID) {
        await awaitHostedRun(run, { repository: context.admitted.repository, resolveCommand });
        return sourceSmokeResult(context.admitted, run);
      }
      if (group[0].workflow === 'release-verify.yml') return awaitValidation(run, group, context);
      const settled = await awaitHostedRun(run, {
        repository: context.admitted.repository, resolveCommand,
        runnerRetry: group[0].workflow ? undefined : hostedRunnerRetry,
      });
      if (group[0].workflow) {
        return { [group[0].id]: { sourceSha: context.admitted.sourceSha, hostedRun: settled } };
      }
      return readNodeResults(run, group, context);
    },
  }).finally(() => ownsCheckouts && removeCheckouts(dir));
  const pending = result.surfaces.find(({ id, result: state }) => id === 'npm:publish' && state === 'pending');
  if (pending?.identity.hostedRun) console.log(`npm pending ${pending.identity.hostedRun.url}`);
  if (dryRun) for (const { id } of result.surfaces) console.log(`[release] dry-run ${id}`);
  return result;
}

export function hostedNodeRequestFromEnvironment(env) {
  const inputs = JSON.parse(env.INPUTS);
  const { ids, ...context } = JSON.parse(inputs.nodes);
  return {
    repository: env.GITHUB_REPOSITORY, operationId: inputs.hmaint_operation_id,
    environment: inputs.channel, profile: inputs.validation_profile, ciRunId: inputs.ci_run_id,
    sourceChecksWaived: inputs.waive_ci === true || inputs.waive_ci === 'true', overrideReason: inputs.override_reason,
    sourceSha: inputs.authorized_promotion_source_sha, controlSha: inputs.workflow_control_sha,
    placement: inputs.placement, nodes: ids, context,
  };
}

export async function admitHostedNodes(input, { repoRoot, output }) {
  const { placement, nodes, operationId, controlSha, context } = input;
  if (!operationPattern.test(operationId) || !/^[0-9a-f]{40}$/u.test(controlSha)) {
    throw new Error('[release] hosted node control SHA or operation ID mismatch');
  }
  const selectedIds = nodes.split(',');
  if (!context.deps || typeof context.deps !== 'object') {
    throw new Error('[release] hosted nodes require explicit artifact dependencies');
  }
  const selected = RELEASE_NODES.filter((node) => selectedIds.includes(node.id) && node.placement === placement);
  if (selected.length === 0 || selected.length !== selectedIds.length || selected.some((node) => node.workflow)) {
    throw new Error('[release] unknown or misplaced release node');
  }
  if (placement === 'dev-ios' && input.environment !== 'dev') throw new Error('[release] the detached iOS coordinator is dev-only');
  // The graph supplies exact versions for this placement's products and upstream artifacts.
  const versions = context.versions ?? { cli: context.version };
  const npmProducts = placement === 'npm-oidc' ? (context.npmProducts ?? ['cli']) : [];
  if (placement === 'npm-oidc' && (npmProducts.length === 0 || npmProducts.some((product) => !['cli', 'stack', 'server'].includes(product)))) {
    throw new Error('[release] npm node requires selected candidate products');
  }
  const dependencies = new Set(selected.flatMap((node) => node.deps));
  const upstream = Object.fromEntries(Object.entries(context.deps).filter(([id, runId]) => dependencies.has(id) && Number.isSafeInteger(runId) && runId > 0));
  const localIosBuild = input.environment === 'dev' && selectedIds.includes('mobile:testflight')
    && context.localIosBuild !== undefined && !Object.keys(upstream).length
    ? parseTestflightBuildRequest(context.localIosBuild)
    : undefined;
  const dockerNode = selected.find(isPublicDockerNode);
  const dockerProducts = dockerNode?.products ?? (dockerNode ? Object.keys(versions) : []);
  if (dockerNode && (dockerProducts.length === 0 || Object.keys(versions).length !== dockerProducts.length
    || dockerProducts.some((product) => !['server', 'cli'].includes(product) || !versions[product]))) {
    throw new Error('[release] Docker publication requires selected binary products');
  }
  const products = [...new Set([...nodeProducts(selected), ...dockerProducts, ...npmProducts, ...nodeProducts(Object.keys(upstream).map((id) => ({ id })))])];
  const admitted = await admitRelease({
    ...input, entry: 'node', repoRoot, sourceBranch: context.sourceBranch, publishCliBinariesNeeded: products.includes('cli'),
  }, { unsignedBuildOnly: selected.every(canBuildBeforeSourceValidation) });
  if (products.some((product) => !versions[product])) {
    throw new Error('[release] hosted nodes require explicit versions for their selected products');
  }
  if (npmProducts.some((product) => product === 'cli' || product === 'stack') && !upstream['shared:windows-launcher']) {
    throw new Error('[release] npm node requires the exact Windows launcher run ID');
  }
  const resolved = await resolveVersions({ ...admitted, releaseMessage: context.releaseMessage,
    serverPromotionRetry: context.serverPromotionRetry === true,
    latestVersions: context.latestVersions,
    resetMain: context.resetMain,
    desktopCliVersion: context.desktopCliVersion, releaseNotesId: context.releaseNotesId,
    expoReleaseMessage: context.expoReleaseMessage,
    devIosSubmit: placement === 'dev-ios' && context.devIosSubmit === true,
    storeSubmit: selected.filter(({ id }) => context.storeSubmit?.includes(id)).map(({ id }) => id),
    workflowRef: process.env.GITHUB_REF_NAME,
  }, repoRoot, products, versions);
  const transfer = { ...resolved, ci: undefined, context: undefined, nodes: selectedIds, upstream, localIosBuild };
  await writeFile(output, JSON.stringify(transfer));
  if (admitted.ciWaiver && process.env.GITHUB_STEP_SUMMARY) {
    await appendFile(process.env.GITHUB_STEP_SUMMARY, `- Exact-SHA CI evidence: **WAIVED**\n- Reason: ${admitted.ciWaiver.reason}\n`);
  }
  if (process.env.GITHUB_OUTPUT) {
    await appendFile(process.env.GITHUB_OUTPUT, `control_sha=${controlSha}\nauthorized_sha=${admitted.sourceSha}\n`);
    const has = (id) => selected.some((node) => node.id === id);
    const desktopDarwin = placement === 'darwin' && selected.some(({ id }) => id.startsWith('desktop:finalize-'));
    const installsApp = desktopDarwin || selected.some(({ id }) => id.startsWith('mobile:') && placement !== 'dev-ios');
    const placementCredentials = {
      desktop_darwin: desktopDarwin,
      // The detached iOS coordinator dispatches hosted workers. Only those workers install dependencies.
      needs_yarn: installsApp || selected.some(({ id }) => signingDependencyProfile(id)),
      // The signing tools install in seconds from the registry; unpacking every download takes over a minute.
      restore_yarn: installsApp,
      docker_hub: Boolean(dockerNode) || has('docker:hosted-ui'),
      shared_signing_secrets_allowed: placement === 'linux-release-shared' && !selected.some((node) => node.withholdSharedSigningSecrets),
      sentry_source_maps: has('ui-web:publish') || has('mobile:publish-ota'),
      expo: selected.some(({ id }) => id.startsWith('mobile:')),
      google_play: admitted.environment === 'production' && (has('mobile:submit-android') || resolved.storeSubmit.includes('mobile:build-android')),
      apple_store: has('mobile:submit-ios') || placement === 'mobile-reconcile',
      cross_repo_app: placement === 'dev-ios' || has('homebrew:publish') || has('release-notes:publish'),
    };
    await appendFile(process.env.GITHUB_OUTPUT, Object.entries(placementCredentials)
      .map(([name, allowed]) => `${name}=${allowed}\n`).join(''));
    if (placement === 'mobile-android' || placement === 'mobile-ios') {
      // Admission already has the source tree. The worker needs only its cache digest before the build.
      const digest = nativeBuildCacheDigest(repoRoot, admitted.sourceSha, placement.slice('mobile-'.length));
      await appendFile(process.env.GITHUB_OUTPUT, `digest=${digest}\n`);
    }
    if (placement === 'npm-oidc') await appendFile(process.env.GITHUB_OUTPUT,
      `version=${resolved.versions.cli ?? ''}\nstack_version=${resolved.versions.stack ?? ''}\nserver_version=${resolved.versions.server ?? ''}\n`
      + npmProducts.map((product) => `publish_${product}=true\n`).join('')
      + `tag=${defaultDistTagForChannel(admitted.environment)}\nlauncher_run=${upstream['shared:windows-launcher'] ?? ''}\n`);
  }
}

export async function runHostedNodes({ repoRoot, requestFile, operationDir }) {
  const request = await readJson(requestFile);
  if (request.controlSha !== git(repoRoot, 'rev-parse', 'HEAD')) {
    throw new Error('[release] node executor must consume the admitted selection at its exact control SHA');
  }
  const dir = resolve(operationDir ?? join(tmpdir(), request.operationId));
  await mkdir(dir, { recursive: true });
  const ids = request.nodes;
  if (ids.length === 1 && ids[0] === 'mobile:dev-ios') {
    await runReleaseOperation(request, { repoRoot, mode: 'hosted', operationDir: dir,
      admittedNodeIds: devIosNodeIds(request.devIosSubmit) });
    const output = join(dir, 'results', nodeArtifact(ids[0]));
    await mkdir(output, { recursive: true });
    await writeFile(join(output, 'node-result.json'), JSON.stringify({
      sourceSha: request.sourceSha, version: releaseNodeVersion(request, ids[0]),
    }));
    return;
  }
  const nodes = RELEASE_NODES.filter(({ id }) => ids.includes(id)).map((node) => ({
    ...node, storeSubmit: request.storeSubmit?.includes(node.id),
  }));
  const env = { ...process.env, GH_REPO: request.repository };
  const runGroups = Map.groupBy(Object.entries(request.upstream), ([, runId]) => runId);
  const transfers = await Promise.all([...runGroups].map(([runId, inputs]) => downloadArtifacts({
    repository: request.repository, runId, ids: inputs.map(([id]) => id), operationDir: dir, env,
  })));
  const available = new Map(transfers.flat());
  for (const [id, result] of available) {
    const version = releaseNodeVersion(request, id);
    if (result.sourceSha !== request.sourceSha || (version && result.version !== version)) {
      throw new Error(`[release] ${id} artifact belongs to another release candidate`);
    }
  }
  const { execute, buildCliTargets } = executor({ root: repoRoot, operationDir: dir, admitted: request, env,
    secrets: async () => ({ env: { ...env, GITHUB_TOKEN: env.GH_TOKEN }, secretValues: [] }),
    artifactDir: (id) => ids.includes(id) ? join(dir, 'results', nodeArtifact(id)) : hostedArtifactDirectory(dir, id),
  });
  const remaining = new Set(nodes);
  while (remaining.size) {
    const ready = [...remaining].filter((node) => node.deps.every((id) => available.has(id) || !request.upstream[id] && !ids.includes(id)));
    if (!ready.length) throw new Error('[release] hosted node group has unsatisfied dependencies');
    const builds = ready.filter((node) => node.target);
    if (builds.length) {
      const result = await buildCliTargets(builds, { admitted: request });
      for (const node of builds) {
        available.set(node.id, result);
        remaining.delete(node);
      }
    }
    await Promise.all(ready.filter((node) => !node.target).map(async (node) => {
      const result = await execute(node, { admitted: request, out: (id) => available.get(id) });
      available.set(node.id, result);
      remaining.delete(node);
    }));
  }
}
