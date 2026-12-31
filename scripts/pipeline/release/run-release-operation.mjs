import { execFileSync } from 'node:child_process';
import { appendFileSync, writeFileSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isDeepStrictEqual } from 'node:util';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { awaitHostedRun, createGitHubCommand, dispatchAndAwaitRun, HostedRunFailedError, rerunFailedHostedJobs } from '../deploy/dispatch-and-await-run.mjs';
import { createReleaseAppTokenProvider } from '../github/mint-release-app-token.mjs';
import { resolveAuthorizedReleaseSource } from '../github/resolve-authorized-release-source.mjs';
import { admitReleaseProduct } from './admit-release.mjs';
import { normalizeRollingBaseVersion, resolveRollingPublishVersion, validateExactRollingPublishVersion } from './lib/rolling-version-allocation.mjs';
import { formatPublicReleaseChannel, normalizePublicReleaseChannel, resolveEmbeddedPolicyForChannel, resolveUiWebBuildEnvForChannel, getPublicReleaseRingEntry } from './lib/public-release-rings.mjs';
import { getReleaseNode, getReleaseProduct, planGraph, RELEASE_NODES } from './release-graph.mjs';
import { projectDeliveryGraphInputs, projectDeployNodeRequest } from './release-deploy-node.mjs';
import { admitNpmGraphResult, projectNpmGraphInputs } from './release-npm-node.mjs';
import { runRelease } from './release-runner.mjs';

export const runReleaseOperation = runRelease;
export { admitNpmGraphResult, projectNpmGraphInputs };

const modePrefix = 'cli-graph/'; // Existing internal node-mode input and checkpoint format.
const workflow = '.github/workflows/release.yml';
const releaseApp = 'happier-release-bot[bot]';
const shaPattern = /^[a-f0-9]{40}$/u;
const runIdPattern = /^[1-9][0-9]*$/u;

export function projectNodeDispatch(node, request) {
  const { controlSha, sourceSha, parentRunId, ...detail } = request;
  return {
    deploy_targets: modePrefix + node.id,
    hmaint_operation_id: String(parentRunId),
    hmaint_attempt_id: request.version,
    workflow_control_sha: controlSha,
    authorized_promotion_source_sha: sourceSha,
    public_sdk_release_approval: JSON.stringify(detail),
    dry_run: false,
    force_deploy: false,
    ui_expo_action: 'none',
    desktop_mode: 'none',
  };
}

export function admitNodeDispatch(inputs, env) {
  const repository = 'happier-dev/happier';
  if (env.GITHUB_REPOSITORY !== repository || env.WORKFLOW_REPOSITORY !== repository
      || !['dev', 'main', 'preview', 'v0.3'].some((branch) => env.WORKFLOW_REF === `${repository}/${workflow}@refs/heads/${branch}`)
      || env.GITHUB_EVENT_NAME !== 'workflow_dispatch' || env.GITHUB_ACTOR !== releaseApp
      || env.GITHUB_TRIGGERING_ACTOR !== releaseApp) {
    throw new Error('[release] CLI node dispatch requires trusted control and the release App actor');
  }
  if (!inputs.deploy_targets?.startsWith(modePrefix) || !runIdPattern.test(inputs.hmaint_operation_id)
      || !shaPattern.test(env.CONTROL_SHA) || inputs.workflow_control_sha !== env.CONTROL_SHA) {
    throw new Error('[release] CLI node dispatch control or operation identity does not match');
  }
  const node = getReleaseNode(inputs.deploy_targets.slice(modePrefix.length));
  if (node.localOnly) throw new Error('[release] node requires local placement');
  const detail = JSON.parse(inputs.public_sdk_release_approval);
  if (detail.product && detail.product !== node.product) throw new Error('[release] node product does not match');
  if ((detail.rehearsal || node.rehearsalOnly) && !planGraph({ ...detail, selected: true, product: node.product }).includes(node)) {
    throw new Error('[release] node is outside the admitted rehearsal graph');
  }
  if (node.product === 'npm') {
    if (!detail.npm || detail.npm.authorizedSha !== inputs.authorized_promotion_source_sha
        || !shaPattern.test(detail.npm.authorizedSha) || detail.npm.channel !== detail.environment
        || inputs.hmaint_attempt_id !== 'packages' || detail.version !== 'packages') {
      throw new Error('[release] npm node requires its admitted source, channel and operation');
    }
    return { ...detail, node: node.id, binaryProduct: false, sourceSha: detail.npm.authorizedSha,
      controlSha: env.CONTROL_SHA, parentRunId: inputs.hmaint_operation_id };
  }
  if (node.delivery) {
    if (!detail.delivery || !shaPattern.test(inputs.authorized_promotion_source_sha)
        || inputs.hmaint_attempt_id !== 'deploy' || detail.version !== 'deploy') {
      throw new Error('[release] delivery node requires its admitted source and operation');
    }
    return { ...detail, node: node.id, binaryProduct: false, sourceSha: inputs.authorized_promotion_source_sha,
      controlSha: env.CONTROL_SHA, parentRunId: inputs.hmaint_operation_id };
  }
  const buildRunId = detail.dependencies?.[`${node.product}:build`]?.run?.id;
  if (node.phase === 'publish' && node.product !== 'cli' && !runIdPattern.test(buildRunId)) {
    throw new Error('[release] publication requires the exact native build run');
  }
  const request = admitReleaseProduct({
    ...detail, product: node.product, selected: true, dryRun: false, controlSha: env.CONTROL_SHA,
    sourceSha: inputs.authorized_promotion_source_sha, parentRunId: inputs.hmaint_operation_id, repository,
  });
  if (inputs.hmaint_attempt_id !== request.version) throw new Error('[release] CLI node version does not match');
  const channel = normalizePublicReleaseChannel(request.environment);
  validateExactRollingPublishVersion({
    productId: request.product, channel,
    baseVersion: request.baseVersion, version: request.version,
  });
  if (node.phase === 'promote' && (request.verifiedImmutable?.sourceSha !== request.sourceSha
      || request.verifiedImmutable.version !== request.version)) {
    throw new Error('[release] promotion requires the verified immutable result');
  }
  return { ...request, node: node.id, binaryProduct: true, channel: formatPublicReleaseChannel(channel),
    embeddedPolicy: resolveEmbeddedPolicyForChannel(channel),
    ...((node.product === 'ui-web' || node.product === 'server') && { webEnv: resolveUiWebBuildEnvForChannel(channel, {}), appScheme: getPublicReleaseRingEntry(channel).appScheme }),
  };
}

function output(values) {
  appendFileSync(process.env.GITHUB_OUTPUT, Object.entries(values).map(([name, value]) => `${name}=${value}\n`).join(''));
}

function resumeRun(repository, raw) {
  return { id: raw.id, url: `https://github.com/${repository}/actions/runs/${raw.id}` };
}

async function listPriorNodes(command, request) {
  if (!request.resumeRunId) return [];
  const { repository, resumeRunId, controlRef } = request;
  if (!runIdPattern.test(resumeRunId)) throw new Error('[release] invalid resume run ID');
  const endpoint = `repos/${repository}/actions/workflows/release.yml/runs`;
  const raw = await command(['api', '--paginate', '--slurp', '--method', 'GET', endpoint,
    '-f', 'event=workflow_dispatch', '-f', `actor=${releaseApp}`, '-f', `branch=${controlRef}`, '-f', 'per_page=100']);
  return JSON.parse(raw).flatMap(({ workflow_runs }) => workflow_runs)
    .filter((run) => run.display_title?.startsWith(`RELEASE node (${resumeRunId}, `)
      && run.repository?.full_name === repository && run.head_repository?.full_name === repository
      && run.path === workflow && run.event === 'workflow_dispatch' && run.actor?.login === releaseApp);
}

export async function executeHostedProduct(input, env = process.env) {
  const product = input.product ?? 'cli';
  const config = getReleaseProduct(product);
  const request = admitReleaseProduct({ ...input, product });
  if (!request.selected || request.dryRun) return runRelease(request, {});
  const root = process.cwd();
  const channel = normalizePublicReleaseChannel(request.environment);
  await resolveAuthorizedReleaseSource({ repoRoot: root, remoteUrl: 'origin', sourceRef: request.sourceSha });
  const baseVersion = JSON.parse(execFileSync('git', ['show', `${request.sourceSha}:${config.manifest}`], { encoding: 'utf8' })).version;
  if (typeof baseVersion !== 'string' || normalizeRollingBaseVersion(baseVersion) !== baseVersion) {
    throw new Error(`[release] ${product} source requires an exact base version`);
  }
  const read = createGitHubCommand(env);
  const token = createReleaseAppTokenProvider(request.repository, () => env, 'hosted');
  const resolveCommand = async () => createGitHubCommand({ ...env, GH_TOKEN: await token() });
  const priorNodes = await listPriorNodes(read, request);
  const previous = {};
  let interruptedVersion;
  for (const run of priorNodes) {
    const [, id, sha, version] = /^RELEASE node \(\d+, cli-graph\/([a-z-]+:[a-z-]+), ([a-f0-9]{40}), ([0-9A-Za-z.-]+)\)$/u.exec(run.display_title) ?? [];
    if (!id?.startsWith(`${product}:`) || sha !== request.sourceSha || previous[id]) continue;
    if (run.status === 'completed' && run.conclusion !== 'success') continue;
    if (request.resumeVersion && request.resumeVersion !== version) continue;
    if (interruptedVersion && interruptedVersion !== version) continue;
    interruptedVersion = version;
    previous[id] = { run: { ...resumeRun(request.repository, run), controlSha: run.head_sha } };
  }
  const exactCandidateFields = [request.candidateRunId, request.candidateSourceSha, request.candidateVersion];
  const historicalRequested = product === 'cli' && exactCandidateFields.some(Boolean);
  if (historicalRequested && (!runIdPattern.test(request.candidateRunId) || !request.candidateVersion
      || request.candidateSourceSha !== request.sourceSha || request.resumeVersion)) {
    throw new Error('[release] historical CLI candidate requires matching run, version and source');
  }
  let historicalCandidate;
  if (historicalRequested) {
    const { main } = await import('./verify-github-candidate-run.mjs');
    const result = await main([
      '--repository', request.repository, '--run-id', request.candidateRunId,
      '--expected-workflow-path', '.github/workflows/publish-cli-binaries.yml',
      '--channel', formatPublicReleaseChannel(channel), '--expected-head-sha', request.sourceSha,
      '--artifact-name', `cli-candidate-native-${formatPublicReleaseChannel(channel)}-${request.candidateVersion}-${request.sourceSha}`,
    ], { ...env, GITHUB_TOKEN: env.GITHUB_TOKEN || env.GH_TOKEN });
    historicalCandidate = { runId: request.candidateRunId, version: request.candidateVersion, artifactId: result.artifactId };
  }
  const exactVersion = request.resumeVersion || historicalCandidate?.version || interruptedVersion;
  const { version } = exactVersion ? { version: exactVersion } : await resolveRollingPublishVersion({
    repoRoot: root, productId: request.product, channel, baseVersion, env,
    ...(product === 'ui-web' && { publishSurface: 'github' }),
  });
  const admitted = { ...request, version, baseVersion, historicalCandidate, channel: formatPublicReleaseChannel(channel),
    embeddedPolicy: resolveEmbeddedPolicyForChannel(channel) };
  if (exactVersion) validateExactRollingPublishVersion({ productId: request.product, channel, baseVersion, version });
  if (request.resumeVersion) {
    admitted.existingImmutable = true;
    if (request.resumeVerified) admitted.verifiedImmutable = { sourceSha: request.sourceSha, version };
  }
  return runHostedGraph(admitted, { env, read, resolveCommand, previous });
}

function npmPublicationIdentity(npm) {
  if (!npm) return undefined;
  const { launcherRunId, sourceContractsResult, promotionSourceRef, approvePublicSdkRelease, publicSdkApproval, ...identity } = npm;
  return identity;
}

async function runHostedGraph(request, { env, read, resolveCommand, previous }) {
  const { version } = request;
  const waitOptions = { repository: request.repository, env, resolveCommand, retryRunnerAcquisition: true };
  const recover = async (node, run, resumed, { failed = false, delivery = request.delivery } = {}) => {
    const dir = await mkdtemp(join(tmpdir(), 'happier-release-node-'));
    try {
      if (resumed) {
        await read(['run', 'download', String(run.id), '--repo', request.repository, '--name', 'release-node-identity', '--dir', dir]);
        const recorded = JSON.parse(await readFile(join(dir, 'request.json'), 'utf8'));
        if (recorded.node !== node.id || recorded.sourceSha !== request.sourceSha
            || recorded.version !== version || recorded.environment !== request.environment
            || recorded.controlSha !== run.controlSha || recorded.parentRunId !== request.resumeRunId
            || (recorded.rehearsal ?? false) !== (request.rehearsal === true)
            || !isDeepStrictEqual(npmPublicationIdentity(recorded.npm), npmPublicationIdentity(request.npm))
            || !isDeepStrictEqual(recorded.delivery, delivery)) {
          throw new Error('[release] hosted node checkpoint does not match the admitted operation');
        }
      }
      const result = { sourceSha: request.sourceSha, version };
      if (node.product === 'npm') {
        await read(['run', 'download', String(run.id), '--repo', request.repository, '--name', 'release-npm-results', '--dir', dir]);
        const npm = JSON.parse(await readFile(join(dir, 'npm.json'), 'utf8'));
        result.npm = failed ? npm : admitNpmGraphResult(request.npm, npm);
      }
      if (node.delivery && node.phase === 'image') {
        await read(['run', 'download', String(run.id), '--repo', request.repository, '--name', 'release-deploy-images', '--dir', dir]);
        result.images = JSON.parse(await readFile(join(dir, 'images.json'), 'utf8'));
      }
      return result;
    } finally {
      await rm(dir, { recursive: true, force: true }).catch((error) => console.error(`[release] temporary checkpoint cleanup: ${error.message}`));
    }
  };
  const retainNpmResults = async (node, error, resumed) => {
    if (node.product === 'npm' && error instanceof HostedRunFailedError) {
      try {
        error.npm = (await recover(node, error.run, resumed, { failed: true })).npm;
      } catch (artifactError) {
        console.error(`[release] npm result recovery: ${artifactError.message}`);
      }
    }
    throw error;
  };
  const deliveryFor = (node, args) => node.delivery && node.phase === 'deploy' && args.delivery.component
    ? { ...args.delivery, ...projectDeployNodeRequest(node, args) }
    : args.delivery;
  const execute = async (node, args, onRun) => {
    const delivery = deliveryFor(node, args);
    const run = await dispatchAndAwaitRun('release.yml', projectNodeDispatch(node, { ...args, delivery }), {
      ...waitOptions, ref: request.controlRef, onRun,
    }).catch((error) => retainNpmResults(node, error, false));
    if (node.product !== 'npm' && node.phase !== 'image') return { sourceSha: request.sourceSha, version, run };
    return { ...await recover(node, run, false), run };
  };
  const reattach = async (node, run, args, dependencies) => {
    await awaitHostedRun(run, waitOptions).catch((error) => retainNpmResults(node, error, true));
    return recover(node, run, true, { delivery: deliveryFor(node, { ...args, dependencies }) });
  };
  return runRelease(request, {
    execute, previous, reattach,
    save: async (id, value) => {
      if (value.run) console.log(`[release] ${id}: ${value.run.url}`);
    },
  });
}

/** False only when the run's own results name no published package; without results the outcome is unknown. */
async function mayHavePublishedNpm(read, repository, run) {
  const dir = await mkdtemp(join(tmpdir(), 'happier-release-npm-'));
  try {
    await read(['run', 'download', String(run.id), '--repo', repository, '--name', 'release-npm-results', '--dir', dir]);
    const results = JSON.parse(await readFile(join(dir, 'npm.json'), 'utf8'));
    return Object.entries(results).some(([name, value]) => name.endsWith('_result') && value === 'success')
      || JSON.parse(results.plugins_json || '[]').some(({ result }) => result === 'success');
  } catch {
    return true;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export async function executeHostedNpm(input, env) {
  if (input.dryRun) return {};
  const npm = projectNpmGraphInputs(input, input.targets);
  if (!npm) return {};
  if (input.sourceSha !== input.plannedSourceSha || !shaPattern.test(input.controlSha)) {
    throw new Error('[release] npm graph requires the admitted source and workflow control');
  }
  const request = { product: 'npm', environment: input.environment, sourceSha: input.sourceSha,
    controlSha: input.controlSha, controlRef: input.controlRef, repository: input.repository,
    parentRunId: input.parentRunId, resumeRunId: input.resumeRunId, npm, selected: true, version: 'packages' };
  const read = createGitHubCommand(env);
  const token = createReleaseAppTokenProvider(request.repository, () => env, 'hosted');
  const resolveCommand = async () => createGitHubCommand({ ...env, GH_TOKEN: await token() });
  // Historical same-run npm has no graph checkpoint. Its completion comes from release status.
  const priorRuns = (await listPriorNodes(read, request)).filter((run) =>
    run.display_title === `RELEASE node (${request.resumeRunId}, cli-graph/npm:publish, ${request.sourceSha}, packages)`);
  const prior = priorRuns.find((run) => run.status !== 'completed' || run.conclusion === 'success');
  const previous = {};
  if (prior) {
    previous['npm:publish'] = { run: { ...resumeRun(request.repository, prior), controlSha: prior.head_sha } };
  } else {
    for (const broken of priorRuns) {
      if (!await mayHavePublishedNpm(read, request.repository, broken)) continue;
      // Its packed files and versions are what npm already has. A fresh run would pack again and publish a second version.
      const run = await rerunFailedHostedJobs({ ...resumeRun(request.repository, broken), attempt: broken.run_attempt },
        { repository: request.repository, resolveCommand });
      previous['npm:publish'] = { run: { ...run, controlSha: broken.head_sha } };
      break;
    }
  }
  return runHostedGraph(request, { env, read, resolveCommand, previous });
}

export async function executeHostedDelivery(input, env) {
  if (!input.selected || input.dryRun) return;
  if (!shaPattern.test(input.sourceSha) || !shaPattern.test(input.controlSha)) {
    throw new Error('[release] delivery requires the admitted source and workflow control');
  }
  const delivery = projectDeliveryGraphInputs(input);
  const request = { product: input.product, environment: input.environment, sourceSha: input.sourceSha,
    controlSha: input.controlSha, controlRef: input.controlRef, repository: input.repository,
    parentRunId: input.parentRunId, resumeRunId: input.resumeRunId, delivery,
    rehearsal: input.rehearsal, selected: true, version: 'deploy' };
  const read = createGitHubCommand(env);
  const token = createReleaseAppTokenProvider(request.repository, () => env, 'hosted');
  const resolveCommand = async () => createGitHubCommand({ ...env, GH_TOKEN: await token() });
  const priorNodes = await listPriorNodes(read, request);
  const previous = {};
  for (const node of RELEASE_NODES.filter(({ product }) => product === request.product)) {
    const prior = priorNodes.find((run) =>
      run.display_title === `RELEASE node (${request.resumeRunId}, cli-graph/${node.id}, ${request.sourceSha}, deploy)`
      && (run.status !== 'completed' || run.conclusion === 'success'));
    if (prior) previous[node.id] = { run: { ...resumeRun(request.repository, prior), controlSha: prior.head_sha } };
  }
  return runHostedGraph(request, { env, read, resolveCommand, previous });
}

function fromEnvironment(env) {
  const input = JSON.parse(env.RELEASE_PRODUCT_REQUEST ?? env.CLI_RELEASE_REQUEST);
  if (env.RELEASE_PRODUCT_REQUEST && (
    env.GITHUB_REPOSITORY !== 'happier-dev/happier' || env.WORKFLOW_REPOSITORY !== env.GITHUB_REPOSITORY
    || !['main', 'preview', 'dev', 'v0.3'].includes(env.GITHUB_REF_NAME)
    || !['release.yml', 'promote-server.yml', ...(input.product === 'hosted-ui' ? ['promote-ui.yml'] : [])].some((file) =>
      env.GITHUB_WORKFLOW_REF === `${env.GITHUB_REPOSITORY}/.github/workflows/${file}@${env.GITHUB_REF}`)
  )) throw new Error('[release] release product requires trusted workflow control');
  if (input.entry === 'server-promotion' && env.GITHUB_WORKFLOW_REF !==
      `${env.GITHUB_REPOSITORY}/.github/workflows/promote-server.yml@${env.GITHUB_REF}`) {
    throw new Error('[release] server promotion evidence requires the standalone promotion workflow');
  }
  return {
    ...input,
    sourceSha: input.plannedSourceSha, controlSha: env.CONTROL_SHA, repository: env.GITHUB_REPOSITORY,
    controlRef: env.GITHUB_REF_NAME, parentRunId: env.GITHUB_RUN_ID,
  };
}

export async function main(argv = process.argv.slice(2), env = process.env) {
  if (argv[0] === '--admit-node') {
    const request = admitNodeDispatch(JSON.parse(env.CLI_WORKFLOW_INPUTS), env);
    output({ request: JSON.stringify(request), node: request.node });
    if (env.CLI_REQUEST_FILE) {
      const { node, sourceSha, version, environment, controlSha, parentRunId } = request;
      writeFileSync(env.CLI_REQUEST_FILE, JSON.stringify({
        node, sourceSha, version, environment, controlSha, parentRunId,
        rehearsal: request.rehearsal === true, npm: request.npm, delivery: request.delivery,
      }));
    }
    return;
  }
  const input = fromEnvironment(env);
  if (input.product === 'npm') {
    const result = await executeHostedNpm(input, env).catch((error) => {
      if (error.npm) output({ npm: JSON.stringify(error.npm) });
      throw error;
    });
    output({ npm: JSON.stringify(result['npm:publish']?.npm ?? {}) });
    return;
  }
  if (RELEASE_NODES.some(({ product, delivery }) => product === input.product && delivery)) {
    await executeHostedDelivery(input, env);
    return;
  }
  const result = await executeHostedProduct(input, env);
  console.log(JSON.stringify(result, null, 2));
  const product = input.product ?? 'cli';
  const verified = result[`${product}:verify`];
  if (verified) {
    output({
      version: verified.version,
      build_run_id: result[`${product}:build`]?.run?.id ?? '',
      cli_build_run_id: result['cli:build']?.run?.id ?? '',
      cli_publication_run_id: result['cli:publish']?.run?.id ?? '',
      rolling: Boolean(result[`${product}:promote`]),
    });
  }
}


if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
