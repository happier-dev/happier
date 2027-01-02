import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

/** Carries one Home's build request from preparation to its Server launch. A smoke boot drops it. */
export const SOURCE_GUEST_PACKAGE_ENV = 'HAPPIER_STACK_SOURCE_GUEST_PACKAGE';
export const SOURCE_GUEST_PACKAGE_WORKER = fileURLToPath(import.meta.url);
const WORKER_ARG = '--build-source-guest-package';

/** Arguments after the worker's script path. */
export const sourceGuestPackageWorkerArgs = input => [WORKER_ARG, JSON.stringify(input)];

const GUEST_PACKAGE_METADATA_ENV = 'HAPPIER_FIRST_PARTY_REMOTE_CLI_PAYLOAD_METADATA';

/** Direct Homes preload the publisher without writing a launcher into their checkout. */
export function sourceGuestPackageLaunch({ cwd, env, homeEnvModule, args }) {
  const request = { cwd, args, env: Object.fromEntries([
    GUEST_PACKAGE_METADATA_ENV, 'HAPPIER_SOURCE_RUNTIME_ONE_SHOT', 'HAPPIER_SOURCE_RUNTIME_TRANSFORM_DIR',
  ].map(name => [name, env[name] ?? null])) };
  request.env.HAPPIER_SOURCE_RUNTIME_LOADED_FILES = null;
  const code = `await import(${JSON.stringify(import.meta.url)})
    .then(owner => owner.publishSourceGuestPackage({ homeEnvModule: ${JSON.stringify(homeEnvModule)} }))
    .catch(error => console.error('[guest-package] failed to start: ' + error.message));`;
  return { preload: `data:text/javascript,${encodeURIComponent(code)}`,
    env: { [SOURCE_GUEST_PACKAGE_ENV]: JSON.stringify(request), [GUEST_PACKAGE_METADATA_ENV]: 'null' } };
}

/**
 * Runs inside a started source Home, so a reload never waits for its guest-computer package.
 * The Home offers no package until this one, built from its own source tree, is complete;
 * guest setup refuses with `guest_payload_missing` until then.
 * Loads only Node built-ins here: the build and its tooling stay in the child.
 */
export function publishSourceGuestPackage({ homeEnvModule, env = process.env, logger = console }) {
  if (!env[SOURCE_GUEST_PACKAGE_ENV]) return;
  const { args, cwd, env: buildEnv } = JSON.parse(env[SOURCE_GUEST_PACKAGE_ENV]);
  delete env[SOURCE_GUEST_PACKAGE_ENV];
  const childEnv = { ...env };
  for (const [name, value] of Object.entries(buildEnv)) {
    if (value === null) delete childEnv[name];
    else childEnv[name] = value;
  }
  logger.log('[guest-package] building after start; guest setup is unavailable until it is ready');
  const child = spawn(process.execPath, args, { cwd, env: childEnv, stdio: ['ignore', 'ignore', 'inherit', 'ipc'], windowsHide: true });
  let result;
  child.on('message', message => { result = message; });
  child.once('error', error => logger.error(`[guest-package] failed to start: ${error.message}`));
  child.once('close', async code => {
    if (!result?.environment) {
      logger.error(`[guest-package] failed; reload this Stack to retry: ${result?.error ?? `build exited with code ${code}`}`);
      return;
    }
    try {
      for (const { phase, target, elapsedMs } of result.timings) logger.log(`[guest-package] phase=${phase} target=${target} elapsedMs=${elapsedMs}`);
      Object.assign(env, result.environment);
      // Requests read a frozen copy of the startup environment; replace it through its owner.
      const home = homeEnvModule ? await import(homeEnvModule) : null;
      const base = home?.readRuntimeHomeBaseEnv();
      if (base) home.freezeRuntimeHomeBaseEnv({ ...base, ...result.environment });
      if (result.payload) logger.log(`[guest-package] ready identity=${result.payload.identity} root=${result.payload.root}`);
    } catch (error) {
      logger.error(`[guest-package] failed to publish: ${error.message}`);
    }
  });
  // The build ends with this Server and never keeps it running.
  child.unref();
  child.channel?.unref();
}

async function runWorker(input) {
  const { buildSourceGuestPayload, sourceGuestPayloadEnvironment } = await import('./source_guest_payload.mjs');
  const timings = [];
  const cancellation = new AbortController();
  if (process.send) {
    process.once('disconnect', () => cancellation.abort(new Error('the Home stopped')));
    process.channel.unref();
    const { waitForServerReady } = await import('../utils/server/server.mjs');
    await waitForServerReady(`http://127.0.0.1:${process.env.PORT}`, { timeoutMs: Infinity, signal: cancellation.signal });
  }
  if (input.directStackBaseDir) {
    return await buildDirectGuestPackage(input, cancellation.signal, timing => timings.push(timing))
      .then(result => ({ ...result, timings }));
  }
  const payload = await buildSourceGuestPayload({ ...input, env: process.env, signal: cancellation.signal, onTiming: timing => timings.push(timing) });
  return { payload, timings, environment: sourceGuestPayloadEnvironment(payload) };
}

/** Capture only guest build inputs. The builder never compiles a moving seat checkout. */
async function buildDirectGuestPackage({ sourceRepoDir, directStackBaseDir }, signal, onTiming) {
  const { existsSync } = await import('node:fs');
  const { mkdir, mkdtemp, rm } = await import('node:fs/promises');
  const { join } = await import('node:path');
  const { captureSourceWebBuildInputs } = await import('./build_source_runtime.mjs');
  const { buildSourceGuestPayload, readSourceGuestPayloadTargets, SOURCE_GUEST_TOOL_INPUTS, sourceGuestPayloadEnvironment } = await import('./source_guest_payload.mjs');
  const { BuildInputDriftError, readBuildInputIdentity, withBuildInputDependencies, withSingleTrailingBuildPass } = await import('../../../../scripts/workspaces/buildInputConvergence.mjs');
  const { canResolveSourceRevisions, readSourceRevisionGit: git, resolveSourceCommit } = await import('./source_revision_selection.mjs');
  const { readSourceComponentBuildInputs, readWorkspaceBuildInputs } = await import('../utils/fs/workspaceBuildInputs.mjs');
  const env = process.env;
  const targets = readSourceGuestPayloadTargets(env);
  if (!targets) return { environment: { [GUEST_PACKAGE_METADATA_ENV]: env[GUEST_PACKAGE_METADATA_ENV] ?? 'null' } };

  // In the Stack's own cache: a Home that is stopped during the build leaves it behind, and stopping the Stack removes it.
  const cacheDir = join(directStackBaseDir, 'cache');
  await mkdir(cacheDir, { recursive: true });
  const scratchDir = await mkdtemp(join(cacheDir, 'guest-capture-'));
  try {
    return await withBuildInputDependencies({ sourceDir: sourceRepoDir, component: 'daemon', env, signal }, async (env, dependencies) => {
      const readToolFiles = () => readWorkspaceBuildInputs(sourceRepoDir, {
        includeRootInputs: false, sourceRoots: [], additionalInputPaths: SOURCE_GUEST_TOOL_INPUTS,
      });
      const hasGit = await canResolveSourceRevisions({ repoDir: sourceRepoDir, env });
      const readCommit = async () => hasGit ? (await resolveSourceCommit({ repoDir: sourceRepoDir })).revision : undefined;
      const listed = async args => (await git(sourceRepoDir, args)).toString().split('\0').filter(Boolean);
      const { captured, commit } = await withSingleTrailingBuildPass({ run: async trailing => {
        const revision = await readCommit();
        const captured = await captureSourceWebBuildInputs({ repoDir: sourceRepoDir, component: 'daemon',
          outputDir: join(scratchDir, trailing ? 'trailing-workspace' : 'workspace'), env, signal,
          readAdditionalInputFiles: readToolFiles });
        const capturedFiles = new Set(captured.files);
        const commit = revision ? { revision, overlayPaths: [
          ...(await listed(['diff', '--name-only', '--no-renames', '-z', revision, '--']))
            .filter(path => capturedFiles.has(path) || !existsSync(join(sourceRepoDir, path))),
          ...(await listed(['ls-files', '--others', '--exclude-standard', '-z'])).filter(path => capturedFiles.has(path)),
        ] } : undefined;
        const { files } = await readSourceComponentBuildInputs({ repoDir: sourceRepoDir, component: 'daemon' });
        const inputIdentity = await readBuildInputIdentity({ sourceDir: sourceRepoDir, files: [...files, ...readToolFiles()] });
        if (captured.inputIdentity !== inputIdentity || revision !== await readCommit()) {
          throw new BuildInputDriftError('[guest-package] the checkout changed during capture');
        }
        return { captured, commit };
      } });
      if (!SOURCE_GUEST_TOOL_INPUTS.every(path => existsSync(join(captured.repoDir, path)))) {
        throw new Error('[guest-package] the capture is missing its tool archives or their licenses');
      }
      const supportFingerprint = await readBuildInputIdentity({ sourceDir: captured.repoDir,
        files: captured.files.filter(path => SOURCE_GUEST_TOOL_INPUTS.some(root => path.startsWith(root + '/'))) });
      const sourceCapture = { revision: commit?.revision, inputIdentity: captured.inputIdentity, capturedAt: captured.capturedAt };
      const payload = await buildSourceGuestPayload({ repoDir: captured.repoDir, sourceRepoDir, targets,
        sourceCapture, commit, env, signal, onTiming,
        retention: { baseDir: join(directStackBaseDir, 'cache', 'direct-source'), supportFingerprint,
          installIdentity: dependencies.state.identity } });
      return { payload, environment: sourceGuestPayloadEnvironment(payload) };
    });
  } finally {
    await rm(scratchDir, { recursive: true, force: true });
  }
}

if (process.argv[2] === WORKER_ARG) {
  const publish = process.send ? result => process.send(result) : result => console.log(`HSTACK_GUEST_PAYLOAD ${JSON.stringify(result)}`);
  // The capture tooling imports this publisher. Finish evaluating it before
  // the worker loads that graph.
  void runWorker(JSON.parse(process.argv[3])).then(publish, error => {
    if (!process.send) throw error;
    console.error(error);
    if (process.connected) publish({ error: error.message });
    process.exitCode = 1;
  });
}
