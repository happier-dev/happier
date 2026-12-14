import { execFile, execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFile, cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { awaitHostedRun, createGitHubCommand, dispatchAndAwaitRun } from '../deploy/dispatch-and-await-run.mjs';
import { createReleaseAppTokenProvider } from '../github/mint-release-app-token.mjs';
import { defaultDistTagForChannel } from '../npm/dist-tag.mjs';
import { allowlistReleaseBuildEnv, loadSecrets } from '../secrets/load-secrets.mjs';
import { admitRelease } from './admit-release.mjs';
import { resolveRollingPublishVersion, validateExactRollingPublishVersion } from './lib/rolling-version-allocation.mjs';
import { normalizePublicReleaseChannel } from './lib/public-release-rings.mjs';
import { RELEASE_NODES } from './release-graph.mjs';
import { createReleaseNodeExecutor, nodeArtifact, runReleaseProcess } from './release-node.mjs';
import { runRelease } from './release-runner.mjs';
import { readHostedReleaseOperationStatus, resolveReleaseResume } from './resolve-release-resume.mjs';
import { resolvePublishedCandidate } from './verify-release-candidate-identity.mjs';

const exec = promisify(execFile);
const operationPattern = /^rel_[\w-]{8,80}$/u;
const git = (root, ...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const readJson = async (file) => JSON.parse(await readFile(file, 'utf8'));
const operationPath = (operationId) => join(homedir(), '.happier', 'release-operations', operationId);

async function materialize(root, sha, directory, env) {
  await mkdir(directory, { recursive: false });
  const archive = `${directory}.tar`;
  git(root, 'archive', '--format=tar', `--output=${archive}`, sha);
  await runReleaseProcess('tar', ['-xf', archive, '-C', directory], { cwd: root, env });
}

function executor({ root, operationDir, admitted, env, secrets, artifactDir }) {
  let candidate;
  let control;
  return createReleaseNodeExecutor({
    controlRoot: root, env, secrets, artifactDir,
    candidateRoot(buildEnv) {
      candidate ??= (async () => {
        const directory = join(operationDir, `candidate-${randomUUID()}`);
        await materialize(root, admitted.sourceSha, directory, buildEnv);
        if (process.platform !== 'win32') {
          await runReleaseProcess('corepack', ['yarn', 'install', '--frozen-lockfile', '--ignore-engines', '--ignore-platform', '--non-interactive'], {
            cwd: directory,
            env: { ...buildEnv, YARN_PRODUCTION: 'false', HAPPIER_UI_VENDOR_WEB_ASSETS: '0' },
          });
        }
        return directory;
      })();
      return candidate;
    },
    trustedRoot() {
      control ??= (async () => {
        const directory = join(operationDir, `control-${randomUUID()}`);
        const buildEnv = allowlistReleaseBuildEnv(env);
        await materialize(root, admitted.controlSha, directory, buildEnv);
        await runReleaseProcess(process.execPath, ['scripts/pipeline/release/install-signing-dependencies.mjs'], { cwd: directory, env: buildEnv });
        return directory;
      })();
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

async function resolveVersions(input, root) {
  const baseVersion = JSON.parse(git(root, 'show', `${input.sourceSha}:apps/cli/package.json`)).version;
  const channel = normalizePublicReleaseChannel(input.environment);
  const version = input.cliVersion
    ? validateExactRollingPublishVersion({ productId: 'cli', channel, baseVersion, version: input.cliVersion })
    : (await resolveRollingPublishVersion({ repoRoot: root, productId: 'cli', channel, baseVersion,
      dryRun: input.dryRun, env: process.env })).version;
  return { ...input, baseVersion, cliVersion: version };
}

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
  const deps = Object.fromEntries(group.flatMap(({ deps }) => deps).filter((id) => !ids.includes(id) && !RELEASE_NODES.find((node) => node.id === id)?.workflow)
    .flatMap((id) => out(id)?.hostedRun ? [[id, out(id).hostedRun.id]] : []));
  const placement = group[0].placement;
  return {
    placement, channel: request.environment, validation_profile: request.profile,
    authorized_promotion_source_sha: request.sourceSha, ci_run_id: String(request.ciRunId),
    hmaint_operation_id: request.operationId, workflow_control_sha: request.controlSha,
    nodes: JSON.stringify({ ids: ids.join(','), version: request.cliVersion, sourceBranch: request.sourceBranch, deps,
      releaseMessage: group.some((node) => node.needsReleaseNotes) ? request.releaseMessage : undefined,
      sourceContractsResult: request.sourceContractsResult }),
  };
}

export async function runReleaseOperation(input, { repoRoot, mode, dryRun = false, resumeOperation, operationDir, nodes }) {
  let hostedStatus = null;
  if (mode === 'hosted') {
    const { repository, environment: channel } = input;
    const rerun = { id: Number(process.env.GITHUB_RUN_ID), attempt: Number(process.env.GITHUB_RUN_ATTEMPT) };
    if (rerun.attempt > 1) {
      hostedStatus = await readHostedReleaseOperationStatus({ repository, channel, runId: rerun.id, rerun });
    }
    if (!hostedStatus && input.resumeRunId) {
      hostedStatus = await readHostedReleaseOperationStatus({ repository, channel, runId: input.resumeRunId });
    }
  }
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
  const resumedVersion = status?.surfaces.find((surface) => surface.id === 'cli:publish')?.identity?.version;
  let admitted;
  const token = createReleaseAppTokenProvider(input.repository,
    () => mode === 'local' ? localSecrets(input.environment).env : process.env, mode);
  const writeEnv = async () => ({ ...allowlistReleaseBuildEnv(process.env), GH_TOKEN: await token() });
  const resolveCommand = async () => createGitHubCommand(await writeEnv());
  const secrets = async () => {
    const bundle = localSecrets(admitted.environment);
    const ghToken = await token();
    return {
      env: { ...bundle.env, GH_REPO: admitted.repository, GH_TOKEN: ghToken, GITHUB_TOKEN: ghToken },
      secretValues: [...bundle.secretValues, ghToken],
    };
  };
  let nodeExecutor;
  const readResults = async (run, group, { admitted: request }) => {
    const results = group[0].id === 'npm:publish' || group[0].workflow
      ? [[group[0].id, { version: request.cliVersion, sourceSha: request.sourceSha }]]
      : await downloadArtifacts({ repository: request.repository, runId: run.id, ids: group.map(({ id }) => id), operationDir: dir, env: await writeEnv() });
    return Object.fromEntries(results.map(([id, identity]) => [id, { ...identity, hostedRun: run }]));
  };
  const result = await runRelease({
    mode, dryRun, operationDir: dir, resume, requestedNodeIds: nodes?.flatMap((ids) => ids.split(',').map((id) => id.trim())),
    admit: async () => {
      admitted = await admitRelease({ ...input, entry: mode, repoRoot, operationId, dryRun,
        ciRunId: input.ciRunId || resume?.ciRunId,
        sourceSha: input.sourceSha || resume?.sourceSha,
        controlSha: input.controlSha || resume?.controlSha || git(repoRoot, 'rev-parse', 'HEAD'),
      });
      if (mode === 'hosted') admitted.run = {
        id: Number(process.env.GITHUB_RUN_ID), url: `https://github.com/${admitted.repository}/actions/runs/${process.env.GITHUB_RUN_ID}`,
        name: operationId, ...(admitted.ci && { controlSha: admitted.controlSha, ciRunId: String(admitted.ciRunId) }),
      };
      if (admitted.ci === null) return admitted;
      admitted = await resolveVersions({ ...admitted, dryRun, cliVersion: resumedVersion || input.cliVersion }, repoRoot);
      nodeExecutor = executor({ root: repoRoot, operationDir: dir, admitted, env: process.env, secrets,
        artifactDir: (id) => hostedArtifactDirectory(dir, id),
      });
      console.log(`[release] ${operationId} control=${admitted.controlSha} source=${admitted.sourceSha} status=${statusPath}`);
      return admitted;
    },
    execute: (node, context) => nodeExecutor.execute(node, context),
    inspectCandidate: (request) => resolvePublishedCandidate({
      product: 'cli', repository: request.repository, channel: request.environment, version: request.cliVersion, sourceSha: request.sourceSha,
    }, { GITHUB_TOKEN: process.env.GH_TOKEN || process.env.GITHUB_TOKEN || execFileSync('gh', ['auth', 'token'], { encoding: 'utf8' }).trim() }),
    dispatch: async (group, { admitted: request, out, onRun, detach }) => {
      if (group[0].workflow === 'release-verify.yml') {
        const { overrides } = request.dispatch ?? {};
        const run = await dispatchAndAwaitRun(group[0].workflow, {
          channel: request.environment,
          validation_profile: request.profile,
          candidate_cli_version: out('cli:verify').version,
          candidate_source_sha: request.sourceSha,
          source_binary_smoke_validated: String(Boolean(request.sourceBinarySmokeValidated)),
          risk_cli_upgrade: String(Boolean(request.risks?.cliUpgrade)),
          risk_session_continuity: String(Boolean(request.risks?.sessionContinuity)),
          risk_relay_upgrade: String(Boolean(request.risks?.relayUpgrade)),
          include_validation_suites: request.includeValidationSuites ?? overrides?.includeValidationSuiteIds.join(',') ?? '',
          waive_validation_suites: request.waiveValidationSuites ?? overrides?.waiveValidationSuiteIds.join(',') ?? '',
        }, { repository: request.repository, ref: input.workflowRef ?? 'dev', resolveCommand, onRun });
        return readResults(run, group, { admitted: request });
      }
      const run = await dispatchAndAwaitRun('release.yml', projectHostedReleaseNodeInputs(group, request, out),
        { repository: request.repository, ref: input.workflowRef ?? 'dev', resolveCommand, onRun, detach });
      return detach ? null : readResults(run, group, { admitted: request });
    },
    reattach: async (run, group, context) => {
      await awaitHostedRun(run, { repository: context.admitted.repository, resolveCommand });
      return readResults(run, group, context);
    },
  });
  const pending = result.surfaces.find(({ id, result: state }) => id === 'npm:publish' && state === 'pending');
  if (pending?.identity.hostedRun) console.log(`npm pending ${pending.identity.hostedRun.url}`);
  if (dryRun) for (const { id } of result.surfaces) console.log(`[release] dry-run ${id}`);
  return result;
}

export async function admitHostedNodes(input, { repoRoot, output }) {
  const { placement, nodes, operationId, controlSha, context } = input;
  if (!operationPattern.test(operationId) || !/^[0-9a-f]{40}$/u.test(controlSha)) {
    throw new Error('[release] hosted node control SHA or operation ID mismatch');
  }
  const selectedIds = nodes.split(',');
  if (!context.version || !context.deps || typeof context.deps !== 'object') {
    throw new Error('[release] hosted nodes require an explicit release version and artifact dependencies');
  }
  const selected = RELEASE_NODES.filter((node) => selectedIds.includes(node.id) && node.placement === placement);
  if (selected.length === 0 || selected.length !== selectedIds.length || selected.some((node) => node.workflow || node.id === 'terminal:main' || node.id === 'terminal:latest')) {
    throw new Error('[release] unknown or misplaced release node');
  }
  const admitted = await admitRelease({ ...input, entry: 'node', repoRoot, sourceBranch: context.sourceBranch });
  const resolved = await resolveVersions({ ...admitted, cliVersion: context.version, releaseMessage: context.releaseMessage,
    sourceContractsResult: context.sourceContractsResult,
  }, repoRoot);
  if (placement === 'npm-oidc' && (!Number.isSafeInteger(context.deps['shared:windows-launcher']) || context.deps['shared:windows-launcher'] < 1)) {
    throw new Error('[release] npm node requires the exact Windows launcher run ID');
  }
  // Only requested IDs and their direct artifact dependencies cross this boundary.
  const dependencies = new Set(selected.flatMap((node) => node.deps));
  const upstream = Object.fromEntries(Object.entries(context.deps).filter(([id, runId]) => dependencies.has(id) && Number.isSafeInteger(runId) && runId > 0));
  const transfer = { ...resolved, ci: undefined, context: undefined, nodes: selectedIds, upstream };
  await writeFile(output, JSON.stringify(transfer));
  if (process.env.GITHUB_OUTPUT) {
    await appendFile(process.env.GITHUB_OUTPUT, `control_sha=${controlSha}\n`);
    if (placement === 'npm-oidc') await appendFile(process.env.GITHUB_OUTPUT,
      `version=${resolved.cliVersion}\ntag=${defaultDistTagForChannel(admitted.environment)}\npromotion_source_ref=${resolved.promotionSourceRef}\nlauncher_run=${upstream['shared:windows-launcher']}\n`);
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
  const nodes = RELEASE_NODES.filter(({ id }) => ids.includes(id));
  const env = { ...process.env, GH_REPO: request.repository };
  const runGroups = Map.groupBy(Object.entries(request.upstream), ([, runId]) => runId);
  const transfers = await Promise.all([...runGroups].map(([runId, inputs]) => downloadArtifacts({
    repository: request.repository, runId, ids: inputs.map(([id]) => id), operationDir: dir, env,
  })));
  const available = new Map(transfers.flat());
  for (const [id, result] of available) {
    if (result.sourceSha !== request.sourceSha || result.version !== request.cliVersion) {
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
      const result = await execute(node, { admitted: request });
      available.set(node.id, result);
      remaining.delete(node);
    }));
  }
}
