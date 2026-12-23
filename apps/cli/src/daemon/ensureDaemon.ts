import { logger } from '@/ui/logger';
import { warn } from '@happier-dev/cli-common/output';
export {
  applyDaemonAutostartEnvForInvocation,
  shouldAutoStartDaemonAfterAuth,
  shouldEnsureDaemonForInvocation,
} from '@/daemon/daemonAutostartPolicy';

import {
  inspectDaemonRunningStateAndCleanupStaleState,
  isDaemonRunningCurrentlyInstalledHappyVersion,
} from '@/daemon/controlClient';
import { evaluateCurrentDaemonOwner } from '@/daemon/ownership/evaluateCurrentDaemonOwner';
import { renderDaemonOwnerConflict } from '@/daemon/ownership/renderDaemonOwnerConflict';
import {
  isDaemonStartupSourceServiceManaged,
  resolveDaemonStartupSourceFromEnv,
} from '@/daemon/ownership/daemonOwnershipMetadata';
import { spawnDetachedDaemonStartSync } from '@/daemon/runtime/spawnDetachedDaemonStartSync';
import {
  DEFAULT_SESSION_AUTOSTART_DAEMON_WAIT_POLL_MS,
  readDaemonStartWaitPollMs,
  readDaemonStartWaitTimeoutMs,
} from '@/daemon/startupWaitDefaults';
import {
  hasObservableDaemonStartProcessRunning,
  waitForDaemonRunningWithinBudget,
} from '@/daemon/waitForDaemonRunningWithinBudget';

export async function ensureDaemonRunningForSessionCommand(): Promise<void> {
  const ownership = await evaluateCurrentDaemonOwner();
  if (ownership.kind === 'compatible' && ownership.owner.status === 'running') {
    return;
  }
  if (ownership.kind === 'conflict') {
    const message = renderDaemonOwnerConflict({
      intent: 'session-autostart',
      owner: ownership.owner,
    });
    console.log(warn(message.title));
    for (const line of message.lines) {
      console.log(`  ${line}`);
    }
    return;
  }

  const startupSource = resolveDaemonStartupSourceFromEnv(process.env);
  if (isDaemonStartupSourceServiceManaged(startupSource) || startupSource === 'self-restart') {
    return;
  }

  if (await isDaemonRunningCurrentlyInstalledHappyVersion()) return;

  const isAnyStartInProgress = async () => (await inspectDaemonRunningStateAndCleanupStaleState()).status === 'starting';
  // Sign-in may have started the daemon already. A second start would only find it and end.
  const daemonProcess = await isAnyStartInProgress() ? null : await spawnDetachedDaemonStartSync();
  if (daemonProcess) {
    logger.debug('Starting Happier background service...');
    daemonProcess.unref();
  }
  const isStillStarting = async () => (daemonProcess !== null && hasObservableDaemonStartProcessRunning(daemonProcess))
    || await isAnyStartInProgress();
  await waitForDaemonRunningWithinBudget({
    isRunning: isDaemonRunningCurrentlyInstalledHappyVersion,
    shouldAbort: async () => !await isStillStarting(),
    isStillStarting,
    onStillStarting: () => { logger.debug('Daemon is still starting; waiting for it'); },
    timeoutMs: readDaemonStartWaitTimeoutMs(),
    pollMs: readDaemonStartWaitPollMs(DEFAULT_SESSION_AUTOSTART_DAEMON_WAIT_POLL_MS),
  });
}
