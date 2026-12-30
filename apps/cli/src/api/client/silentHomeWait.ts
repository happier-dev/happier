import { AxiosError, isAxiosError } from 'axios';

import { ACCOUNT_SETTINGS_REQUEST_TIMEOUT_MS } from '@/settings/accountSettings/accountSettingsRequestTimeout';
import { resolveConnectedServicesServerApiTimeoutMs } from './connectedServicesServerApiTimeout';
import { normalizeServerHttpBaseUrl } from './serverHttpBaseUrl';

/**
 * A Home can accept the connection and never answer. A command somebody typed waits for that once: what it asks the
 * same address afterwards gets the same answer at once. The daemon and Sessions keep their own waits.
 */
let command: Map<string, number> | undefined;

export function waitOnceForSilentHomes(): () => void {
  const started = command = new Map();
  return () => { if (command === started) command = undefined; };
}

/** How long this read may wait for the Home's answer: never longer than the command's one wait. */
export function resolveHomeAnswerTimeoutMs(timeoutMs?: number): number | undefined {
  return command ? Math.min(timeoutMs ?? Infinity, commandWaitMs()) : timeoutMs;
}

/** Counts only after the command's whole wait. It ends by itself, so a command that keeps running asks again. */
export function recordSilentHome(serverUrl: string, waitedMs: number | undefined = commandWaitMs()): void {
  if (waitedMs >= commandWaitMs()) command?.set(normalizeServerHttpBaseUrl(serverUrl), Date.now() + resolveConnectedServicesServerApiTimeoutMs());
}

export function isSilentHome(serverUrl: string): boolean {
  return (command?.get(normalizeServerHttpBaseUrl(serverUrl)) ?? 0) > Date.now();
}

/** Applies the existing command wait to an HTTP read, including POST routes whose only effect is reading. */
export async function readWithCommandHomeWait<T>(
  serverUrl: string,
  options: Readonly<{ timeoutMs?: number; signal?: AbortSignal }>,
  read: (timeoutMs?: number) => Promise<T>,
): Promise<T> {
  const activeCommand = command;
  if (!activeCommand) return await read(options.timeoutMs);
  options.signal?.throwIfAborted();
  if (isSilentHome(serverUrl)) throw new AxiosError('Home did not answer', AxiosError.ECONNABORTED);
  const timeoutMs = resolveHomeAnswerTimeoutMs(options.timeoutMs || undefined);
  try {
    return await read(timeoutMs);
  } catch (error) {
    if (command === activeCommand && !options.signal?.aborted && isAxiosError(error) && !error.response
      && (error.code === AxiosError.ECONNABORTED || error.code === AxiosError.ETIMEDOUT)) {
      recordSilentHome(serverUrl, timeoutMs);
    }
    throw error;
  }
}

function commandWaitMs(): number {
  return Math.min(ACCOUNT_SETTINGS_REQUEST_TIMEOUT_MS, resolveConnectedServicesServerApiTimeoutMs());
}
