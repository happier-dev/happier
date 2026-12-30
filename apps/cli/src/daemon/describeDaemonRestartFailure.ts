import { formatShellArgv } from '@happier-dev/protocol/activity/shellCommand';

import { resolveInvokerName } from '@/cli/runtime/resolveInvokerName';

import type { RestartDaemonAndWaitFailure } from '@/daemon/restartDaemonAndWait';
import type { EphemeralResolvedServerSelection } from '@/server/serverSelection';

function formatDaemonRecoveryCommand(
  subcommand: 'start' | 'status',
  selection?: EphemeralResolvedServerSelection | string,
): string {
  const invoker = resolveInvokerName() ?? 'happier';
  if (!selection) return formatShellArgv([invoker, 'daemon', subcommand]);
  if (typeof selection === 'string') return formatShellArgv([invoker, '--server', selection, 'daemon', subcommand]);
  if (selection.homeTarget.authority === 'saved_profile') {
    return formatShellArgv([invoker, '--server', selection.activeServerId, 'daemon', subcommand]);
  }
  return formatShellArgv([
    invoker, '--server-url', selection.serverUrl,
    ...(selection.localServerUrl ? ['--local-server-url', selection.localServerUrl] : []),
    '--webapp-url', selection.webappUrl,
    'daemon', subcommand,
  ]);
}

/**
 * Human-readable rendering of a failed restart: what failed, what state the daemon is now in, and
 * what to run next. Its own module so that mocking the restart owner in a test does not also stub the wording.
 */
export function describeDaemonRestartFailure(
  failure: RestartDaemonAndWaitFailure,
  selection?: EphemeralResolvedServerSelection,
): Readonly<{
  failedStep: string;
  daemonState: string;
  nextStep: string;
  recoveryCommand: string;
}> {
  const failedStep = failure.failedPhase === 'stop'
    ? 'stopping the previous daemon'
    : failure.failedPhase === 'start'
      ? 'starting the replacement daemon'
      : 'restarting session runners';

  if (failure.daemonStatusAfterFailure === 'running') {
    const recoveryCommand = formatDaemonRecoveryCommand('status', selection);
    return {
      failedStep,
      daemonState: 'A daemon is running.',
      nextStep: `Confirm it is the one you expect with \`${recoveryCommand}\`.`,
      recoveryCommand,
    };
  }
  if (failure.daemonStatusAfterFailure === 'starting') {
    const recoveryCommand = formatDaemonRecoveryCommand('status', selection);
    return {
      failedStep,
      daemonState: 'A daemon start is still in progress.',
      nextStep: `Check whether it settles with \`${recoveryCommand}\`.`,
      recoveryCommand,
    };
  }
  return { failedStep, ...describeDaemonNotRunning(selection) };
}

export function describeDaemonNotRunning(selection?: EphemeralResolvedServerSelection | string): Readonly<{
  daemonState: string;
  nextStep: string;
  recoveryCommand: string;
}> {
  const recoveryCommand = formatDaemonRecoveryCommand('start', selection);
  return {
    daemonState: 'The daemon is not running: this machine has no daemon until one is started.',
    nextStep: `Start it again with \`${recoveryCommand}\`.`,
    recoveryCommand,
  };
}
