import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

/** Carries one Home's build request from preparation to its Server launch. A smoke boot drops it. */
export const SOURCE_GUEST_PACKAGE_ENV = 'HAPPIER_STACK_SOURCE_GUEST_PACKAGE';
export const SOURCE_GUEST_PACKAGE_WORKER = fileURLToPath(import.meta.url);
const WORKER_ARG = '--build-source-guest-package';

/** Arguments after the worker's script path. */
export const sourceGuestPackageWorkerArgs = input => [WORKER_ARG, JSON.stringify(input)];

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
    if (!result?.payload) {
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
      logger.log(`[guest-package] ready identity=${result.payload.identity} root=${result.payload.root}`);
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
  const payload = await buildSourceGuestPayload({ ...input, env: process.env, signal: cancellation.signal, onTiming: timing => timings.push(timing) });
  return { payload, timings, environment: sourceGuestPayloadEnvironment(payload) };
}

if (process.argv[2] === WORKER_ARG) {
  const publish = process.send ? result => process.send(result) : result => console.log(`HSTACK_GUEST_PAYLOAD ${JSON.stringify(result)}`);
  try { publish(await runWorker(JSON.parse(process.argv[3]))); }
  catch (error) {
    if (!process.send) throw error;
    console.error(error);
    if (process.connected) publish({ error: error.message });
    process.exitCode = 1;
  }
}
