import { lstat, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import { StopSessionResultSchema } from '@happier-dev/protocol/sessionStop';

import { observePidLiveness } from '../utils/proc/pids.mjs';
import { pingDaemon, requestDaemonSessionDrain } from '../utils/stack/daemonControlClient.mjs';
import { withStackDaemonLifecycleLock } from '../utils/stack/daemon_lifecycle_lock.mjs';
import { recordStackRuntimeDaemonDesiredState } from '../utils/stack/runtime_daemon_state.mjs';

export async function retireDaemonIdentity({ cliHomeDir, internalServerUrl, stackName, env, identity, runtimePath,
  startIdentity, stopIdentity }) {
  const scope = { cliHomeDir, internalServerUrl, stackName };
  const failure = (error, details) => ({ ok: false, retired: false, error, ...details });
  const drain = () => withStackDaemonLifecycleLock(scope, async () => {
    const control = await pingDaemon({ ...scope, env, timeoutMs: null });
    if (!control.ok) return failure('daemon_control_unavailable', { reason: control.reason });

    let result;
    try {
      result = await requestDaemonSessionDrain(control);
    } catch (error) {
      if (error instanceof SyntaxError) return failure('product_result_missing');
      return failure('daemon_control_failed', {
        ...(Number.isInteger(error?.status) ? { httpStatus: error.status } : {}),
        ...(typeof error?.cause?.code === 'string' ? { reason: error.cause.code } : {}),
      });
    }
    if (result?.status !== 'stopping' && result?.status !== 'session_cleanup_incomplete') {
      return failure('product_result_missing');
    }
    if (!Array.isArray(result.sessionResults)) return failure('product_result_missing');
    if (!result.sessionResults.every(entry =>
      typeof entry?.sessionId === 'string' && StopSessionResultSchema.safeParse(entry.result).success)) {
      return failure('product_result_missing');
    }
    const { sessionResults } = result;
    if (result.status === 'session_cleanup_incomplete') {
      return failure(result.status, { sessionResults });
    }
    await recordStackRuntimeDaemonDesiredState(runtimePath, 'stopped', { cliIdentity: identity });
    // The daemon joins its Session host and that host's custody process before it exits.
    while (observePidLiveness(control.pid).status === 'alive') await delay(100);
    // A later start can recreate these downloads and caches.
    const mutagenVersions = join('mutagen', 'versions');
    for (const name of ['tools', 'cache', mutagenVersions]) {
      const path = join(cliHomeDir, name);
      try {
        // A linked Mutagen root may contain another identity's installed binaries.
        if (name === mutagenVersions && !(await lstat(dirname(path))).isDirectory()) continue;
        await rm(path, { recursive: true, force: true });
      } catch (error) {
        if (error.code !== 'ENOENT') {
          console.warn(`[stack] ${identity} is retired, but its ${name} folder remains: ${error.message}`);
        }
      }
    }
    return { ok: true, retired: true, sessionResults, status: 'Session cleanup complete. Daemon exited.' };
  });

  let outcome = await drain();
  if (outcome.error === 'daemon_control_unavailable'
    && ['missing_state', 'daemon_not_running'].includes(outcome.reason)) {
    const started = await startIdentity();
    if (started.ok === false) return { ...started, retired: false };
    outcome = await drain();
    if (!outcome.ok && started.started === true) {
      try {
        await stopIdentity();
      } catch {
        // Preserve the drain refusal and expose the existing recovery command.
        return { ...outcome, stopCmd: `hstack stack daemon ${stackName || 'main'} stop --identity=${identity}` };
      }
    }
  }
  return outcome;
}
