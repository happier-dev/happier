import { logger } from '@/ui/logger';
import type { StartedByArg } from '@/cli/readStartedByArg';

import { isDaemonRunningCurrentlyInstalledHappyVersion } from '@/daemon/controlClient';
import { evaluateCurrentDaemonOwner } from '@/daemon/ownership/evaluateCurrentDaemonOwner';
import { renderDaemonOwnerConflict } from '@/daemon/ownership/renderDaemonOwnerConflict';
import { evaluateDaemonStartupServiceConflict, renderDaemonInstalledServiceConflict } from '@/daemon/ownership/daemonServiceInventory';
import {
  isDaemonStartupSourceServiceManaged,
  resolveDaemonStartupSourceFromEnv,
} from '@/daemon/ownership/daemonOwnershipMetadata';
import { resolveDaemonServiceCliRuntimeFromEnv } from '@/daemon/service/cli';
import { spawnDetachedDaemonStartSync } from '@/daemon/runtime/spawnDetachedDaemonStartSync';
import {
  DEFAULT_SESSION_AUTOSTART_DAEMON_WAIT_POLL_MS,
  readDaemonStartWaitPollMs,
  readDaemonStartWaitTimeoutMs,
} from '@/daemon/startupWaitDefaults';

export function shouldAutoStartDaemonAfterAuth(
  params: Readonly<{
    env: NodeJS.ProcessEnv;
    isDaemonProcess: boolean;
    startedBy: 'daemon' | 'terminal';
    callerIntent?: 'standalone' | 'setup-managed';
  }>,
): boolean {
  if (params.callerIntent === 'setup-managed') return false;
  if (params.isDaemonProcess) return false;
  if (params.startedBy === 'daemon') return false;
  const raw = (params.env.HAPPIER_SESSION_AUTOSTART_DAEMON ?? '').toString().trim().toLowerCase();
  return raw === '1' || raw === 'true' || raw === 'yes' || raw === 'y';
}

export function applyDaemonAutostartEnvForSession(params: Readonly<{
  startedBy: StartedByArg;
  env: NodeJS.ProcessEnv;
  autostartInInteractiveTerminal?: boolean;
}>): void {
  const { startedBy } = params;
  const current = (params.env.HAPPIER_SESSION_AUTOSTART_DAEMON ?? '').toString().trim();
  if (!current && params.autostartInInteractiveTerminal === false
    && startedBy.value !== 'daemon' && !(startedBy.present && startedBy.value === null)
    && process.stdin.isTTY && process.stdout.isTTY) {
    params.env.HAPPIER_SESSION_AUTOSTART_DAEMON = '0';
  }
  if (startedBy.value === 'daemon') return;
  if ((params.env.HAPPIER_SESSION_AUTOSTART_DAEMON ?? '').toString().trim().length > 0) return;
  params.env.HAPPIER_SESSION_AUTOSTART_DAEMON = '1';
}

function emitSessionAutostartNoticeLine(line: string): void {
  if (logger.isConsoleMuted?.() === true) {
    logger.infoFile?.(line);
    return;
  }
  console.log(line);
}

export async function ensureDaemonRunningForSessionCommand(): Promise<void> {
  const ownership = await evaluateCurrentDaemonOwner();
  if (ownership.kind === 'compatible') {
    return;
  }
  if (ownership.kind === 'conflict') {
    const message = renderDaemonOwnerConflict({
      intent: 'session-autostart',
      owner: ownership.owner,
    });
    emitSessionAutostartNoticeLine(message.title);
    for (const line of message.lines) {
      emitSessionAutostartNoticeLine(`  ${line}`);
    }
    return;
  }

  const startupSource = resolveDaemonStartupSourceFromEnv(process.env);
  if (isDaemonStartupSourceServiceManaged(startupSource) || startupSource === 'self-restart') {
    return;
  }

  try {
    const runtime = resolveDaemonServiceCliRuntimeFromEnv();
    const startupServiceConflict = await evaluateDaemonStartupServiceConflict({
      startupSource,
      runtime,
    });
    if (startupServiceConflict.kind === 'installed-background-service-conflict') {
      const message = renderDaemonInstalledServiceConflict({
        action: 'session-autostart',
        services: startupServiceConflict.services,
      });
      emitSessionAutostartNoticeLine(message.title);
      for (const line of message.lines) {
        emitSessionAutostartNoticeLine(line.startsWith('  ') ? line : `  ${line}`);
      }
      return;
    }
  } catch {
    // best-effort
  }

  if (!(await isDaemonRunningCurrentlyInstalledHappyVersion())) {
    logger.debug('Starting Happier background service...');
    const daemonProcess = await spawnDetachedDaemonStartSync();
    daemonProcess.unref();

    const timeoutMs = readDaemonStartWaitTimeoutMs();
    const pollMs = readDaemonStartWaitPollMs(DEFAULT_SESSION_AUTOSTART_DAEMON_WAIT_POLL_MS);
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, pollMs));
      if (await isDaemonRunningCurrentlyInstalledHappyVersion()) {
        return;
      }
    }
    logger.debug(`Daemon did not report ready within ${timeoutMs}ms; continuing`);
  }
}
