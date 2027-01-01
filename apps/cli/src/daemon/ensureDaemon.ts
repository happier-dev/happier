import { readCliProcessArgs } from '@/cli/processArgs';
import { parseRuntimeContextPrefixArgs } from '@/utils/env/runtimeContextArgv';
import { logger } from '@/ui/logger';
import { warn } from '@happier-dev/cli-common/output';
export {
  applyDaemonAutostartEnvForInvocation,
  shouldAutoStartDaemonAfterAuth,
  shouldEnsureDaemonForInvocation,
} from '@/daemon/daemonAutostartPolicy';

import { inspectDaemonRunningStateAndCleanupStaleState } from '@/daemon/controlClient';
import { formatPublishedDaemonHomeRoute, readDaemonStartBlockedByHome } from '@/daemon/homeRouteStatus';
import { DaemonOwnershipConflictError } from '@/daemon/ownership/DaemonOwnershipConflictError';
import { evaluateCurrentDaemonOwner } from '@/daemon/ownership/evaluateCurrentDaemonOwner';
import { resolveDaemonTakeoverDecision } from '@/daemon/ownership/resolveDaemonTakeoverDecision';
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

type SessionServiceStart = Readonly<{
  ready: Promise<void>;
  starting: Promise<boolean>;
  start: () => void;
  onAgentOpened: () => void;
}>;
let pendingStart: SessionServiceStart | null = null;
let shownConflict = '';

/** One command asks early in the background and again before it needs the daemon: both wait for the same start. */
export function ensureDaemonRunningForSessionCommand(): Promise<void> {
  const service = startSessionService();
  service.start();
  return service.ready;
}

export function startSessionService(signal?: AbortSignal): SessionServiceStart {
  if (pendingStart) return pendingStart;
  let announce!: (starting: boolean) => void;
  const starting = new Promise<boolean>(resolve => { announce = resolve; });
  const demand = Promise.withResolvers<'required' | 'opened' | 'cancelled'>();
  const cancel = () => demand.resolve('cancelled');
  if (signal?.aborted) cancel();
  else signal?.addEventListener('abort', cancel, { once: true });
  const ready = startDaemonForSessionCommand(announce, demand.promise, signal).finally(() => {
    signal?.removeEventListener('abort', cancel);
    announce(false);
    pendingStart = null;
  });
  return pendingStart = {
    ready, starting,
    start: () => demand.resolve('required'),
    onAgentOpened: () => demand.resolve('opened'),
  };
}

async function startDaemonForSessionCommand(
  announce: (starting: boolean) => void,
  demand: Promise<'required' | 'opened' | 'cancelled'>,
  signal?: AbortSignal,
): Promise<void> {
  const ownership = await evaluateCurrentDaemonOwner();
  if (ownership.kind === 'compatible' && ownership.owner.status === 'running') {
    return;
  }
  const startupSource = resolveDaemonStartupSourceFromEnv(process.env);
  const takeoverDecision = resolveDaemonTakeoverDecision({
    ownership,
    startupSource,
    takeoverRequested: false,
    intent: 'session-autostart',
  });
  if (takeoverDecision.kind === 'conflict') {
    if (takeoverDecision.reason) {
      throw new DaemonOwnershipConflictError({ intent: 'session-autostart', ...takeoverDecision });
    }
    const message = renderDaemonOwnerConflict({
      intent: 'session-autostart',
      owner: takeoverDecision.owner,
    });
    const text = [message.title, ...message.lines].join('\n');
    if (text === shownConflict) return;
    shownConflict = text;
    console.log(warn(message.title));
    for (const line of message.lines) {
      console.log(`  ${line}`);
    }
    return;
  }

  if (isDaemonStartupSourceServiceManaged(startupSource) || startupSource === 'self-restart') {
    return;
  }

  const predecessorPid = takeoverDecision.kind === 'manual-owner-replace' ? takeoverDecision.owner.state.pid : undefined;
  let homeRoute: ReturnType<typeof readDaemonStartBlockedByHome>;
  const readStatus = async () => {
    const inspection = await inspectDaemonRunningStateAndCleanupStaleState();
    // The displaced daemon can still answer until the new daemon has stopped it.
    if (predecessorPid !== undefined && 'state' in inspection && inspection.state.pid === predecessorPid) {
      return 'not-running';
    }
    homeRoute = readDaemonStartBlockedByHome(inspection);
    return inspection.status;
  };
  const isAnyStartInProgress = async () => await readStatus() === 'starting';
  // Sign-in may have started the daemon already. A second start would only find it and end.
  const alreadyStarting = await isAnyStartInProgress();
  announce(true);
  const reason = await demand;
  if (reason === 'cancelled' || signal?.aborted) return;
  const daemonProcess = alreadyStarting ? null : await spawnDetachedDaemonStartSync();
  if (daemonProcess) {
    logger.debug('Starting Happier background service...');
    daemonProcess.unref();
  }
  if (reason === 'required' && (alreadyStarting || daemonProcess)) {
    const { shouldShowAgentStartupProgress } = await import('@/terminal/lent/lender');
    if (shouldShowAgentStartupProgress(parseRuntimeContextPrefixArgs(readCliProcessArgs()).args)) {
      process.stderr.write('Waiting for the Happier background service…\n');
    }
  }
  const isStillStarting = async () => (daemonProcess !== null && hasObservableDaemonStartProcessRunning(daemonProcess))
    || await isAnyStartInProgress();
  await waitForDaemonRunningWithinBudget({
    isRunning: async () => await readStatus() === 'running',
    shouldAbort: async () => signal?.aborted || homeRoute !== undefined || !await isStillStarting(),
    isStillStarting,
    onStillStarting: () => { logger.debug('Daemon is still starting; waiting for it'); },
    timeoutMs: readDaemonStartWaitTimeoutMs(),
    pollMs: readDaemonStartWaitPollMs(DEFAULT_SESSION_AUTOSTART_DAEMON_WAIT_POLL_MS),
  });
  if (homeRoute) console.log(warn(await formatPublishedDaemonHomeRoute(homeRoute)));
}
