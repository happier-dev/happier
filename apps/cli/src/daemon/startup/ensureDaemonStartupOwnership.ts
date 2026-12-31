import type { DaemonState } from '@/api/types';
import { logger } from '@/ui/logger';
import { forceStopKnownDaemonPid, stopDaemon } from '@/daemon/controlClient';
import { isDaemonStartupSourceServiceManaged } from '@/daemon/ownership/daemonOwnershipMetadata';
import { evaluateCurrentDaemonOwner } from '@/daemon/ownership/evaluateCurrentDaemonOwner';
import { DaemonOwnershipConflictError } from '@/daemon/ownership/DaemonOwnershipConflictError';
import {
  evaluateDaemonStartupServiceConflict,
  renderDaemonInstalledServiceConflict,
} from '@/daemon/ownership/daemonServiceInventory';
import {
  buildDaemonTakeoverNotice,
  readStartingServiceTargetModeFromEnv,
  resolveDaemonTakeoverDecision,
} from '@/daemon/ownership/resolveDaemonTakeoverDecision';
import { resolveDaemonOwnershipConflictExitCode } from '@/daemon/ownership/resolveDaemonOwnershipConflictExitCode';

function exitAfterFlushingOwnershipDiagnostic(
  exitCode: number,
  exitProcess: (code: number) => never,
): Readonly<{ action: 'exit' }> {
  logger.flushSync();
  exitProcess(exitCode);
  return { action: 'exit' };
}

export async function ensureDaemonStartupOwnership(
  params: Readonly<{
    takeoverRequested: boolean;
    startupSource: DaemonState['startupSource'];
    runtimeId: string;
  }>,
  exitProcess: (code: number) => never = (code) => process.exit(code),
): Promise<Readonly<{ action: 'continue'; predecessorPid?: number }> | Readonly<{ action: 'exit' }>> {
  const startupSource = params.startupSource ?? 'unknown';
  const ownership = await evaluateCurrentDaemonOwner();
  const takeoverDecision = resolveDaemonTakeoverDecision({
    ownership,
    takeoverRequested: params.takeoverRequested,
    startupSource,
    serviceTargetMode: readStartingServiceTargetModeFromEnv(process.env),
  });
  if (takeoverDecision.kind === 'conflict') {
    const error = new DaemonOwnershipConflictError({
      intent: 'daemon-start',
      owner: takeoverDecision.owner,
      reason: takeoverDecision.reason,
    });
    logger.warn('[DAEMON RUN] Relay ownership conflict prevented daemon startup', {
      title: error.title,
      lines: error.lines,
    });
    if (takeoverDecision.reason) process.stderr.write(`${error.message}\n`);
    return exitAfterFlushingOwnershipDiagnostic(resolveDaemonOwnershipConflictExitCode(startupSource), exitProcess);
  }

  const startupServiceConflict = isDaemonStartupSourceServiceManaged(startupSource) || startupSource === 'self-restart'
    ? ({ kind: 'none' } as const)
    : await (async () => {
      const { resolveDaemonServiceCliRuntimeFromEnv } = await import('@/daemon/service/cli');
      return await evaluateDaemonStartupServiceConflict({
        startupSource,
        runtime: resolveDaemonServiceCliRuntimeFromEnv({ processEnv: process.env }),
      });
    })();
  if (startupServiceConflict.kind === 'installed-background-service-conflict') {
    const message = renderDaemonInstalledServiceConflict({
      action: 'daemon-start-sync',
      services: startupServiceConflict.services,
    });
    logger.warn('[DAEMON RUN] Installed background service prevented manual daemon startup', {
      title: message.title,
      lines: message.lines,
      services: startupServiceConflict.services,
    });
    process.stderr.write(`${message.title}\n`);
    process.stderr.write(`${message.lines.map((line) => `  ${line.trimStart()}`).join('\n')}\n`);
    return exitAfterFlushingOwnershipDiagnostic(1, exitProcess);
  }

  if (takeoverDecision.kind === 'default-following-owner-yield') {
    logger.warn('[DAEMON RUN] This server has its own background service; stopping the default background service daemon serving it', {
      runtimeId: params.runtimeId,
      ownerServiceLabel: takeoverDecision.owner.state.serviceLabel,
    });
    await stopDaemon();
    return { action: 'continue' };
  }

  if (takeoverDecision.kind === 'manual-owner-takeover' || takeoverDecision.kind === 'manual-owner-replace') {
    const takeoverNotice = buildDaemonTakeoverNotice({ action: 'start-sync' });
    logger.warn(
      takeoverDecision.kind === 'manual-owner-takeover'
        ? '[DAEMON RUN] Relay takeover requested; replacing the current manual relay runtime'
        : '[DAEMON RUN] Replacing the current stale manual relay runtime before startup',
      {
        runtimeId: params.runtimeId,
        ownerCliVersion: takeoverDecision.owner.state.startedWithCliVersion,
        ownerReleaseChannel: takeoverDecision.owner.state.startedWithPublicReleaseChannel,
        title: takeoverNotice.title,
        lines: takeoverNotice.lines,
      },
    );
    await stopDaemon();
    if (takeoverDecision.owner.source === 'process') {
      await forceStopKnownDaemonPid(takeoverDecision.owner.state.pid);
    }
  } else if (startupSource === 'self-restart' && ownership.kind === 'compatible' && ownership.owner.status === 'running') {
    return { action: 'continue', predecessorPid: ownership.owner.state.pid };
  }

  return { action: 'continue' };
}
