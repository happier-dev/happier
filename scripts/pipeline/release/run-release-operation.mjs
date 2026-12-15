import { execFile, execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFile, cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { awaitHostedRun, createGitHubCommand, dispatchAndAwaitRun, HostedRunFailedError } from '../deploy/dispatch-and-await-run.mjs';
import { createReleaseAppTokenProvider } from '../github/mint-release-app-token.mjs';
import { defaultDistTagForChannel } from '../npm/dist-tag.mjs';
import { allowlistReleaseBuildEnv, loadSecrets } from '../secrets/load-secrets.mjs';
import { projectReleaseStatus } from './project-release-status.mjs';
import { admitRelease } from './admit-release.mjs';
import { dispatchReleaseDeploy } from './release-deploy-node.mjs';
import { resolveRollingPublishVersion, validateExactRollingPublishVersion } from './lib/rolling-version-allocation.mjs';
import { getPublicReleaseRingEntry, normalizePublicReleaseChannel, resolveEmbeddedPolicyForChannel, resolveUiWebBuildEnvForChannel } from './lib/public-release-rings.mjs';
import { devIosNodeIds, npmCandidateNodes, npmProductsForNode, releaseNodeVersion, RELEASE_NODES, RELEASE_PRODUCT_MANIFESTS } from './release-graph.mjs';
import { createReleaseNodeExecutor, nodeArtifact, rollingProductsForVerification, runReleaseProcess } from './release-node.mjs';
import { runRelease } from './release-runner.mjs';
import { readHostedReleaseOperationStatus, readHostedReleaseResume, resolveReleaseResume } from './resolve-release-resume.mjs';
import { resolvePublishedCandidate } from './verify-release-candidate-identity.mjs';

import { prepareHostedRelease } from './prepare-hosted-release.mjs';
export { hostedReleaseRequestFromEnvironment } from './prepare-hosted-release.mjs';

const exec = promisify(execFile);
const operationPattern = /^rel_[\w-]{8,80}$/u;
const git = (root, ...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const readJson = async (file) => JSON.parse(await readFile(file, 'utf8'));
const operationPath = (operationId) => join(homedir(), '.happier', 'release-operations', operationId);

async function materialize(root, sha, directory, env, withGit) {
  if (withGit) {
    await runReleaseProcess('git', ['clone', '--shared', '--no-checkout', '--', root, directory], { cwd: root, env });
    await runReleaseProcess('git', ['switch', '--detach', sha], { cwd: directory, env });
    return;
  }
  await mkdir(directory, { recursive: false });
  const archive = `${directory}.tar`;
  git(root, 'archive', '--format=tar', `--output=${archive}`, sha);
  await runReleaseProcess('tar', ['-xf', archive, '-C', directory], { cwd: root, env });
}

function executor({ root, operationDir, admitted, env, secrets, artifactDir }) {
  let candidate;
  let candidateArchive;
  let control;
  let otaControl;
  const ring = normalizePublicReleaseChannel(admitted.environment);
  async function checkout({ name, sha, buildEnv, install, withGit }) {
    const directory = join(operationDir, `${name}-${randomUUID()}`);
    await materialize(root, sha, directory, buildEnv, withGit);
    await install?.(directory, buildEnv);
    return directory;
  }
  return createReleaseNodeExecutor({
    controlRoot: root, env, secrets, artifactDir,
    candidateRoot(buildEnv, { archive = false } = {}) {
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
          await runReleaseProcess('corepack', ['yarn', 'install', '--frozen-lockfile', '--ignore-engines', '--ignore-platform', '--non-interactive'], {
            cwd: directory,
            env: { ...env, YARN_PRODUCTION: 'false', HAPPIER_UI_VENDOR_WEB_ASSETS: '0',
              HAPPIER_EMBEDDED_POLICY_ENV: resolveEmbeddedPolicyForChannel(ring),
              ...resolveUiWebBuildEnvForChannel(ring, {}), EXPO_APP_SCHEME: getPublicReleaseRingEntry(ring).appScheme },
          });
        },
      });
      return candidate;
    },
    trustedRoot({ ota = false } = {}) {
      if (ota) {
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
      control ??= checkout({
        name: 'control', sha: admitted.controlSha, buildEnv: allowlistReleaseBuildEnv(env),
        install: (directory, env) => runReleaseProcess(process.execPath, ['scripts/pipeline/release/install-signing-dependencies.mjs'], {
          cwd: directory, env,
        }),
      });
      return control;
    },
  });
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
  const npmProducts = group[0].id === 'npm:publish' ? npmProductsForNode(group[0]) : undefined;
  return {
    placement, channel: request.environment, validation_profile: request.profile,
    authorized_promotion_source_sha: request.sourceSha, ci_run_id: String(request.ciRunId ?? ''),
    ...(request.ciWaiver && { waive_ci: 'true', override_reason: request.ciWaiver.reason }),
    hmaint_operation_id: request.operationId, workflow_control_sha: request.controlSha,
    nodes: JSON.stringify({ ids: ids.join(','), versions: Object.fromEntries([...new Set([
      ...nodeProducts(group), ...(npmProducts ?? []), ...Object.keys(deps).map((id) => id.split(':')[0]).filter((product) => Object.hasOwn(RELEASE_PRODUCT_MANIFESTS, product)),
    ])].map((product) => [product, releaseNodeVersion(request, `${product}:publish`)])),
      sourceBranch: request.sourceBranch, deps,
      npmProducts,
      desktopCliVersion: ids.includes('desktop:validate') ? out('cli:validate')?.version : undefined,
      devIosSubmit: group.find(({ id }) => id === 'mobile:dev-ios')?.devIosSubmit,
      storeSubmit: group.filter((node) => node.storeSubmit).map(({ id }) => id),
      rollingProducts: ids.includes('terminal:verify') ? rollingProductsForVerification(group.find(({ id }) => id === 'terminal:verify'), out, request) : undefined,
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

export function projectHostedReleaseStatus(status, outcome) {
  const { surfaces = [], run } = status ?? {};
  if (!surfaces.length && outcome !== 'success') return { fields: {}, summary: '' };
  const lookup = new Map(surfaces.map((surface) => [surface.id, surface]));
  function product(id) {
    const artifact = lookup.get(`${id}:verify`);
    const verified = lookup.get(`${id}:validate`) ?? artifact;
    const candidate = lookup.get(`${id}:publish`) ?? (id === 'cli' ? verified : artifact);
    const versioned = id === 'cli' ? verified : candidate;
    return {
      requested: Boolean(verified), verified: verified?.result === 'success',
      version: versioned?.result === 'success' ? versioned.identity.version : '',
      candidate_result: candidate?.result ?? 'skipped',
      rolling_result: lookup.get(`${id}:promote`)?.result ?? 'skipped',
    };
  }
  function surfaceOutcome(entries) {
    if (!entries.length || entries.every(({ result, identity }) => result === 'skipped' || identity?.skipped)) return 'skipped';
    if (entries.some(({ result }) => ['failed', 'failure', 'cancelled'].includes(result))) return 'failed';
    return entries.some(({ result }) => result === 'pending') ? 'pending' : 'success';
  }
  const mobile = surfaces.filter(({ id }) => id.startsWith('mobile:'));
  const desktop = surfaces.filter(({ id }) => id.startsWith('desktop:'));
  const cli = product('cli');
  const products = Object.fromEntries(Object.keys(RELEASE_PRODUCT_MANIFESTS).filter((id) => !['cli', 'desktop', 'mobile'].includes(id))
    .map((id) => [id.replace('-', '_'), product(id)]));
  const candidate = lookup.get('cli:publish');
  const rolling = lookup.get('cli:promote');
  const npm = lookup.get('npm:publish');
  const distribution = {
    deploy_server_requested: lookup.has('deploy:server'),
    deploy_server_result: surfaceOutcome(surfaces.filter(({ id }) => ['docker:hosted-server', 'deploy:ref-server', 'deploy:server', 'deploy:verify-server'].includes(id))),
    deploy_ui_result: surfaceOutcome(surfaces.filter(({ id }) => ['docker:hosted-ui', 'deploy:ref-ui', 'deploy:ui'].includes(id))),
    ...Object.fromEntries(['website', 'docs'].flatMap((component) => {
      const surface = lookup.get(`deploy:${component}`);
      return [
        [`deploy_${component}_requested`, Boolean(surface)],
        [`deploy_${component}_result`, surfaceOutcome(surface ? [surface] : [])],
      ];
    })),
    docker_requested: lookup.has('docker:publish'),
    docker_result: surfaceOutcome(surfaces.filter(({ id }) => id === 'docker:publish')),
    homebrew_requested: lookup.has('homebrew:publish') && !lookup.get('homebrew:publish').identity?.skipped,
    homebrew_result: surfaceOutcome(surfaces.filter(({ id }) => id === 'homebrew:publish')),
  };
  const fields = {
    distribution: JSON.stringify(distribution),
    apk_result: surfaceOutcome(mobile.filter(({ id }) => id.endsWith('-apk'))),
    mobile_result: surfaceOutcome(mobile.filter(({ required }) => required !== false)),
    desktop_result: surfaceOutcome(desktop),
    ui_result: surfaceOutcome([...mobile, ...desktop].filter(({ required }) => required)),
    requested: cli.requested,
    candidates_verified: [cli, ...Object.values(products)].every((entry) => !entry.requested || entry.verified),
    cli_complete: (!cli.requested || cli.verified) && (rolling?.result ?? 'success') === 'success',
    version: cli.version,
    candidate_result: cli.candidate_result,
    candidate_version: candidate?.result === 'success' ? candidate.identity.version : '',
    rolling_result: cli.rolling_result,
    products: JSON.stringify(products),
    npm_products: JSON.stringify(npm?.identity?.products ?? []),
    npm_requested: Boolean(npm),
    npm_result: npm?.result ?? 'skipped',
    npm_url: npm?.identity?.hostedRun?.url ?? '',
    npm_run_id: npm?.identity?.hostedRun?.id ?? '',
  };
  const lines = run?.ciWaiver ? ['- Exact-SHA CI evidence: **WAIVED**', `- Reason: ${run.ciWaiver.reason}`] : [];
  const hosted = surfaces.filter((surface) => surface.identity?.hostedRun?.url);
  if (fields.npm_result === 'pending' && fields.npm_url) lines.push(`npm pending ${fields.npm_url}`);
  for (const [url, group] of Map.groupBy(hosted, (surface) => surface.identity.hostedRun.url)) {
    const results = group.map(({ id, result }) => `${id} (${result})`).join(', ');
    lines.push(`- [Hosted run](${url}) — ${results}`);
  }
  return { fields, summary: lines.length ? lines.join('\n') + '\n' : '' };
}

export async function writeHostedReleaseStatus({ operationDir, env }) {
  const file = join(operationDir, 'release-status.json');
  const status = existsSync(file) ? await readJson(file) : undefined;
  const { fields, summary } = projectHostedReleaseStatus(status, env.GRAPH_OUTCOME);
  const output = Object.entries(fields).map(([key, value]) => `${key}=${value}\n`).join('');
  if (output) await appendFile(env.GITHUB_OUTPUT, output);
  if (summary) await appendFile(env.GITHUB_STEP_SUMMARY, summary);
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
    input = await prepareHostedRelease(input, { repoRoot, graph: hostedStatus, legacy });
    if (input.skip) {
      console.log(input.skip);
      if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, input.skip + '\n');
      if (input.decision) {
        const idle = projectReleaseStatus('nightly', {
          NIGHTLY_DECISION: input.decision, SOURCE_SHA: input.sourceSha,
          RELEASE_RUN: process.env.GITHUB_RUN_ID,
          RELEASE_RUN_URL: `https://github.com/${input.repository}/actions/runs/${process.env.GITHUB_RUN_ID}`,
          RELEASE_RUN_NAME: 'RELEASE — Dev',
        });
        if (operationDir) {
          await mkdir(operationDir, { recursive: true });
          await writeFile(join(operationDir, 'release-status.json'), JSON.stringify(idle, null, 2) + '\n');
        }
        if (input.decision === 'blocked_ci') throw new Error(input.skip);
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
    sourceSha: input.sourceSha, controlSha: hostedStatus?.run.controlSha ?? input.controlSha, ciRunId: input.ciRunId || undefined,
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
  const validateSource = mode === 'hosted' ? async ({ sourceSha, sourceBranch, profile, needs, reuse }) => {
    const run = await dispatchAndAwaitRun('release-source-validation.yml', {
      source_sha: sourceSha, source_branch: sourceBranch, validation_profile: profile,
      run_contracts: String(needs.contracts), run_mysql: String(Boolean(needs.mysql)),
      run_platform: String(Boolean(needs.platform)), run_trust_roots: String(Boolean(needs.trustRoots)),
      reuse_schtasks: String(reuse.self_host_schtasks === 'success'),
    }, { repository: input.repository, ref: input.workflowRef ?? 'dev', resolveCommand });
    console.log(`[release] Source validation ${run.url}`);
    return { validatedSourceSha: sourceSha, sourceContractsResult: needs.contracts ? 'success' : reuse.source_contracts_production,
      gates: { mysql: needs.mysql ? 'success' : reuse.mysql_result,
        platform: needs.platform ? 'success' : reuse.platform_result,
        trustRoots: needs.trustRoots ? 'success' : reuse.trust_roots_result } };
  } : undefined;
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
      { repository: request.repository, ref: input.workflowRef ?? 'dev', resolveCommand, onRun, detach });
  const readNodeResults = async (run, group, context) => {
    const results = await readResults(run, group, context);
    if (!results['server:promote']?.retryFreshRunner) return results;
    console.warn('[release] retrying server rolling promotion on a fresh runner after exit 75');
    const retry = await dispatchNodes(group, { ...context, admitted: { ...context.admitted, serverPromotionRetry: true } });
    return readResults(retry, group, context);
  };
  const result = await runRelease({
    mode, dryRun, operationDir: dir, resume, admittedNodeIds, requestedNodeIds: nodes?.flatMap((ids) => ids.split(',').map((id) => id.trim())),
    admit: async () => {
      admitted = admittedNodeIds ? input : await admitRelease({ ...input, resumeNpmProducts,
        verificationRisks: resume?.verificationRisks,
        resumeDockerProducts: resume?.observed['docker:publish']?.identity.products, resumeNodeIds: resume?.nodeIds, entry: mode, repoRoot, operationId, dryRun,
        ciRunId: input.ciRunId || resume?.ciRunId,
        sourceSha: input.sourceSha || resume?.sourceSha,
        controlSha: input.controlSha || resume?.controlSha || git(repoRoot, 'rev-parse', 'HEAD'),
      }, { validateSource });
      if (mode === 'hosted') admitted.run = {
        id: Number(process.env.GITHUB_RUN_ID), url: `https://github.com/${admitted.repository}/actions/runs/${process.env.GITHUB_RUN_ID}`,
        name: operationId, controlSha: admitted.controlSha,
        ...(admitted.ciWaiver ? { ciWaiver: admitted.ciWaiver } : { ciRunId: String(admitted.ciRunId) }),
      };
      return admitted;
    },
    prepare: async (request, selected) => {
      admitted = await resolveVersions({ ...request, dryRun }, repoRoot, nodeProducts(selected), {
        ...request.versions,
        ...request.resumeVersions,
        ...resumedVersions,
      });
      nodeExecutor = executor({ root: repoRoot, operationDir: dir, admitted, env: process.env, secrets,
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
      if (group[0].workflow === 'release-verify.yml') {
        const { overrides } = request.dispatch ?? {};
        const risks = request.verificationRisks ?? request.risks;
        const run = await dispatchAndAwaitRun(group[0].workflow, {
          channel: request.environment,
          validation_profile: request.profile,
          ...Object.fromEntries(group.map(({ id }) => {
            const product = id.split(':')[0];
            return [`candidate_${product.replace('-', '_')}_version`, out(`${product}:verify`).version];
          })),
          candidate_source_sha: request.sourceSha,
          source_binary_smoke_validated: String(Boolean(request.sourceBinarySmokeValidated)),
          risk_cli_upgrade: String(Boolean(risks?.cliUpgrade)),
          risk_session_continuity: String(Boolean(risks?.sessionContinuity)),
          risk_relay_upgrade: String(Boolean(risks?.relayUpgrade)),
          include_validation_suites: request.includeValidationSuites ?? overrides?.includeValidationSuiteIds.join(',') ?? '',
          waive_validation_suites: request.waiveValidationSuites ?? overrides?.waiveValidationSuiteIds.join(',') ?? '',
        }, { repository: request.repository, ref: input.workflowRef ?? 'dev', resolveCommand, onRun, detach: true });
        return awaitValidation(run, group, context);
      }
      if (group[0].workflow) return dispatchReleaseDeploy(group[0], context, { resolveCommand });
      const run = await dispatchNodes(group, context);
      return detach ? null : readNodeResults(run, group, context);
    },
    reattach: async (run, group, context) => {
      if (group[0].workflow === 'release-verify.yml') return awaitValidation(run, group, context);
      const settled = await awaitHostedRun(run, { repository: context.admitted.repository, resolveCommand });
      if (group[0].workflow) {
        return { [group[0].id]: { sourceSha: context.admitted.sourceSha, hostedRun: settled } };
      }
      return readNodeResults(run, group, context);
    },
  });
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
  if (selected.length === 0 || selected.length !== selectedIds.length || selected.some((node) => node.workflow || node.placement === 'coordinator')) {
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
  const publishesDocker = selected.some(({ id }) => id === 'docker:publish');
  const dockerProducts = publishesDocker ? Object.keys(versions) : [];
  if (publishesDocker && (dockerProducts.length === 0
    || dockerProducts.some((product) => !['server', 'cli'].includes(product)))) {
    throw new Error('[release] Docker publication requires selected binary products');
  }
  const products = [...new Set([...nodeProducts(selected), ...dockerProducts, ...npmProducts, ...nodeProducts(Object.keys(upstream).map((id) => ({ id })))])];
  const admitted = await admitRelease({
    ...input, entry: 'node', repoRoot, sourceBranch: context.sourceBranch, publishCliBinariesNeeded: products.includes('cli'),
  });
  if (products.some((product) => !versions[product])) {
    throw new Error('[release] hosted nodes require explicit versions for their selected products');
  }
  if (npmProducts.some((product) => product === 'cli' || product === 'stack') && !upstream['shared:windows-launcher']) {
    throw new Error('[release] npm node requires the exact Windows launcher run ID');
  }
  const resolved = await resolveVersions({ ...admitted, releaseMessage: context.releaseMessage,
    serverPromotionRetry: context.serverPromotionRetry === true,
    rollingProducts: context.rollingProducts,
    latestVersions: context.latestVersions,
    resetMain: context.resetMain,
    desktopCliVersion: context.desktopCliVersion, releaseNotesId: context.releaseNotesId,
    expoReleaseMessage: context.expoReleaseMessage,
    devIosSubmit: placement === 'dev-ios' && context.devIosSubmit === true,
    storeSubmit: selected.filter(({ id }) => context.storeSubmit?.includes(id)).map(({ id }) => id),
    workflowRef: process.env.GITHUB_REF_NAME,
  }, repoRoot, products, versions);
  const transfer = { ...resolved, ci: undefined, context: undefined, nodes: selectedIds, upstream };
  await writeFile(output, JSON.stringify(transfer));
  if (admitted.ciWaiver && process.env.GITHUB_STEP_SUMMARY) {
    await appendFile(process.env.GITHUB_STEP_SUMMARY, `- Exact-SHA CI evidence: **WAIVED**\n- Reason: ${admitted.ciWaiver.reason}\n`);
  }
  if (process.env.GITHUB_OUTPUT) {
    await appendFile(process.env.GITHUB_OUTPUT, `control_sha=${controlSha}\n`);
    if (selected.some(({ id }) => id.startsWith('desktop:finalize-')) && placement === 'darwin') {
      await appendFile(process.env.GITHUB_OUTPUT, 'desktop_darwin=true\n');
    }
    if (placement === 'linux-release-shared') {
      const allowSigningSecrets = !selected.some((node) => node.withholdSharedSigningSecrets);
      const branchWriter = selected.some(({ id }) => id === 'terminal:main' || id === 'terminal:sync-dev');
      await appendFile(process.env.GITHUB_OUTPUT, `shared_signing_secrets_allowed=${allowSigningSecrets}\nbranch_writer=${branchWriter}\n`);
    }
    const runner = selected.find((node) => node.runner)?.runner;
    if (runner) await appendFile(process.env.GITHUB_OUTPUT, `runner=${runner}\n`);
    if (placement === 'npm-oidc') await appendFile(process.env.GITHUB_OUTPUT,
      `version=${resolved.versions.cli ?? ''}\nstack_version=${resolved.versions.stack ?? ''}\nserver_version=${resolved.versions.server ?? ''}\n`
      + npmProducts.map((product) => `publish_${product}=true\n`).join('')
      + `tag=${defaultDistTagForChannel(admitted.environment)}\npromotion_source_ref=${resolved.promotionSourceRef}\nlauncher_run=${upstream['shared:windows-launcher'] ?? ''}\n`);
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
