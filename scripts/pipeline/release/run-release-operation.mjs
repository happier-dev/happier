import { execFileSync } from 'node:child_process';
import { appendFileSync, writeFileSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { awaitHostedRun, createGitHubCommand, dispatchAndAwaitRun } from '../deploy/dispatch-and-await-run.mjs';
import { createReleaseAppTokenProvider } from '../github/mint-release-app-token.mjs';
import { resolveAuthorizedReleaseSource } from '../github/resolve-authorized-release-source.mjs';
import { admitReleaseProduct } from './admit-release.mjs';
import { normalizeRollingBaseVersion, resolveRollingPublishVersion, validateExactRollingPublishVersion } from './lib/rolling-version-allocation.mjs';
import { formatPublicReleaseChannel, normalizePublicReleaseChannel, resolveEmbeddedPolicyForChannel, resolveUiWebBuildEnvForChannel, getPublicReleaseRingEntry } from './lib/public-release-rings.mjs';
import { getReleaseNode, getReleaseProduct } from './release-graph.mjs';
import { runRelease } from './release-runner.mjs';

export const runReleaseOperation = runRelease;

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
  const detail = JSON.parse(inputs.public_sdk_release_approval);
  if (detail.product && detail.product !== node.product) throw new Error('[release] node product does not match');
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
  return { ...request, node: node.id, channel: formatPublicReleaseChannel(channel),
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
  const waitOptions = { repository: request.repository, env, resolveCommand };
  const execute = async (node, args, onRun) => {
    const run = await dispatchAndAwaitRun('release.yml', projectNodeDispatch(node, args), {
      ...waitOptions, ref: request.controlRef, onRun,
    });
    return { sourceSha: request.sourceSha, version, run };
  };
  const reattach = async (node, run) => {
    await awaitHostedRun(run, waitOptions);
    const dir = await mkdtemp(join(tmpdir(), 'happier-release-node-'));
    try {
      await read(['run', 'download', String(run.id), '--repo', request.repository, '--name', 'release-node-identity', '--dir', dir]);
      const recorded = JSON.parse(await readFile(join(dir, 'request.json'), 'utf8'));
      if (recorded.node !== node.id || recorded.sourceSha !== request.sourceSha
          || recorded.version !== version || recorded.environment !== request.environment
          || recorded.controlSha !== run.controlSha || recorded.parentRunId !== request.resumeRunId) {
        throw new Error('[release] hosted node checkpoint does not match the admitted operation');
      }
      return { sourceSha: recorded.sourceSha, version: recorded.version };
    } finally {
      await rm(dir, { recursive: true, force: true }).catch((error) => console.error(`[release] temporary checkpoint cleanup: ${error.message}`));
    }
  };
  const results = await runRelease(admitted, {
    execute, previous, reattach,
    save: async (id, value) => {
      if (value.run) console.log(`[release] ${id}: ${value.run.url}`);
    },
  });
  return results;
}

function fromEnvironment(env) {
  const input = JSON.parse(env.RELEASE_PRODUCT_REQUEST ?? env.CLI_RELEASE_REQUEST);
  if (env.RELEASE_PRODUCT_REQUEST && (
    env.GITHUB_REPOSITORY !== 'happier-dev/happier' || env.WORKFLOW_REPOSITORY !== env.GITHUB_REPOSITORY
    || !['main', 'preview', 'dev', 'v0.3'].includes(env.GITHUB_REF_NAME)
    || !['release.yml', 'nightly-alpha.yml', 'promote-server.yml'].some((file) =>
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
      writeFileSync(env.CLI_REQUEST_FILE, JSON.stringify({ node, sourceSha, version, environment, controlSha, parentRunId }));
    }
    return;
  }
  const input = fromEnvironment(env);
  const result = await executeHostedProduct(input, env);
  console.log(JSON.stringify(result, null, 2));
  const product = input.product ?? 'cli';
  const verified = result[`${product}:verify`];
  if (verified) {
    output({
      version: verified.version,
      cli_build_run_id: result['cli:build']?.run?.id ?? '',
      cli_publication_run_id: result['cli:publish']?.run?.id ?? '',
      rolling: Boolean(result[`${product}:promote`]),
    });
  }
}


if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
