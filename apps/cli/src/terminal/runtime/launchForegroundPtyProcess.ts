import type { createPtyTerminalHostAdapter } from '@/integrations/pty';
import type { TerminalHostHandle } from '@/integrations/terminalHost/_types';
import { TerminalHostCreationError } from '@/integrations/terminalHost/errors';
import { logger } from '@/ui/logger';

import type { OwnedTerminalProcess, OwnedTerminalProcessIdentity } from './ownedTerminalProcess';
import { readProcessAncestry } from './processAncestry';
import { readTerminalClientProcessState, retireTerminalClientProcess } from './terminalClientCustody';
import type { TerminalSpawn } from './terminalLaunchSpec';

export async function launchForegroundPtyProcess(params: Readonly<{
  adapter: ReturnType<typeof createPtyTerminalHostAdapter>;
  handle: TerminalHostHandle;
  spawn: TerminalSpawn;
  cwd: string;
  terminalRootPid: number;
  processGroup: number;
  deadline: number;
  signal: AbortSignal;
  retireNativeClient?: (identity: OwnedTerminalProcessIdentity) => Promise<void>;
}>): Promise<Pick<OwnedTerminalProcess, 'whenExited'> & Readonly<{
  nativeClientProcess: OwnedTerminalProcessIdentity;
  terminate: () => Promise<Readonly<{ nativeExited: true }>>;
}>> {
  const { adapter, spawn, processGroup } = params;
  if (!process.stdin.isTTY || !process.stdout.isTTY || !spawn.awaitNativeSpawnReceipt || !spawn.launchSpecPath) {
    throw new Error('Foreground PTY launch requires a TTY and native startup reporting');
  }
  const isForeground = async () => (await readProcessAncestry()).isForegroundProcessGroup(process.pid, processGroup);
  if (!await isForeground()) throw new Error('The current terminal no longer belongs to the foreground job');
  params.signal.throwIfAborted();
  const handle = await adapter.createOrAttachHost({
    sessionName: params.handle.sessionName,
    workingDirectory: params.cwd,
    spawnArgv: spawn.spawnArgv,
    spawnEnv: spawn.spawnEnv,
    isolatedEnv: true,
  });
  const pty = adapter.processFor(handle);
  const receiptLifetime = new AbortController();
  const signal = AbortSignal.any([params.signal, receiptLifetime.signal]);
  let nativeClientProcess: OwnedTerminalProcessIdentity;
  try {
    adapter.attachForeground(handle, {
      input: process.stdin,
      output: process.stdout,
      // A runner started directly by Core has no shell job to return to.
      ...(params.terminalRootPid !== process.pid ? {
        job: { isForeground, suspend: () => { process.kill(-processGroup, 'SIGSTOP'); } },
      } : {}),
    });
    const receipt = await Promise.race([
      spawn.awaitNativeSpawnReceipt(params.deadline, undefined, signal),
      pty.whenExited.then(() => ({ status: 'failed' }) as const),
    ]);
    if (receipt.status !== 'spawned' || !receipt.nativeClientProcess) {
      throw new Error('The private PTY did not report the identity of its native client');
    }
    nativeClientProcess = receipt.nativeClientProcess;
  } catch (error) {
    const receipt = await spawn.awaitNativeSpawnReceipt(Date.now());
    const failures: unknown[] = [error];
    let launchDisposition: 'not_started' | 'stopped' | 'unconfirmed' = receipt.status === 'failed' ? 'not_started' : 'unconfirmed';
    if (receipt.status === 'spawned' && receipt.nativeClientProcess) {
      try {
        await retireTerminalClientProcess(receipt.nativeClientProcess);
        launchDisposition = 'stopped';
      } catch (stopError) {
        failures.push(stopError);
      }
    }
    try { await adapter.dispose(handle); } catch (disposeError) { failures.push(disposeError); }
    throw new TerminalHostCreationError(failures, {
      launchDisposition,
      cleanupIncomplete: launchDisposition === 'unconfirmed' || failures.length > 1,
    }, 'The private terminal did not finish starting');
  } finally {
    receiptLifetime.abort();
  }

  const whenExited = pty.whenExited.then(async ({ exitCode }) => {
    const nativeExited = await readTerminalClientProcessState(nativeClientProcess) === 'dead';
    return { code: exitCode, signal: null, nativeExited };
  }).finally(async () => {
    await adapter.dispose(handle);
    await spawn.cleanupUnreadArtifacts?.().catch((error: unknown) => {
      logger.warn('[terminal] Could not retire the private terminal startup receipt', { error });
    });
  });
  let termination: Promise<Readonly<{ nativeExited: true }>> | null = null;
  return {
    nativeClientProcess,
    whenExited,
    terminate: () => {
      termination ??= (params.retireNativeClient ?? retireTerminalClientProcess)(nativeClientProcess).then(async () => {
        await pty.terminate();
        return { nativeExited: true } as const;
      }).catch((error: unknown) => {
        termination = null;
        throw error;
      });
      return termination;
    },
  };
}
