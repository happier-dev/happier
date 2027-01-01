import { AsyncLocalStorage } from 'node:async_hooks';
import { AxiosError, isAxiosError } from 'axios';

import { ACCOUNT_SETTINGS_REQUEST_TIMEOUT_MS } from '@/settings/accountSettings/accountSettingsRequestTimeout';
import { resolveConnectedServicesServerApiTimeoutMs } from './connectedServicesServerApiTimeout';
import { normalizeServerHttpBaseUrl } from './serverHttpBaseUrl';

type ServiceAnswer = Readonly<{ silent?: true }>;
type ScopedObservation = { silentUntil: number; serviceAnswer?: ServiceAnswer };
type Scope = {
  kind: 'command' | 'session-start';
  open: boolean;
  homes: Map<string, ScopedObservation>;
  readServiceAnswer?: (serverUrl: string) => ServiceAnswer | undefined;
};

const admission = new AsyncLocalStorage<Scope | null>();
let command: Scope | undefined;

function currentScope(): Scope | undefined {
  const scoped = admission.getStore();
  const current = scoped === undefined ? command : scoped;
  return current?.open ? current : undefined;
}

export async function withAdmissionHomeWait<T>(
  readServiceAnswer: NonNullable<Scope['readServiceAnswer']>, run: () => Promise<T>,
): Promise<T> {
  const scope: Scope = { kind: 'session-start', open: true, homes: new Map(), readServiceAnswer };
  try { return await admission.run(scope, run); }
  finally { scope.open = false; }
}

/** Shared probes and live Session reconnection keep their own waits during startup. */
export function withoutSessionStartHomeWaits<T>(run: () => T): T {
  return hasSessionStartHomeWaits() ? admission.run(null, run) : run();
}

export function waitOnceForSilentHomes(): () => void {
  const started: Scope = { kind: 'command', open: true, homes: new Map() };
  command = started;
  return () => {
    started.open = false;
    if (command === started) command = undefined;
  };
}

/** The typed Session command carries any still-current mark from transport setup through Agent open. */
export function beginSessionStartHomeWaits(): void {
  if (!command || currentScope() !== command) return;
  command.kind = 'session-start';
  const now = Date.now();
  for (const observation of command.homes.values()) {
    if (observation.silentUntil > now) observation.silentUntil = Infinity;
  }
}

export function endSessionStartHomeWaits(): void {
  if (command?.kind !== 'session-start') return;
  command.open = false;
  command = undefined;
}

export function hasSessionStartHomeWaits(): boolean {
  return currentScope()?.kind === 'session-start';
}

export function acceptAdmissionSilentHome(serverUrl: string): void {
  if (command?.kind === 'session-start') {
    command.homes.set(normalizeServerHttpBaseUrl(serverUrl), { silentUntil: Infinity });
  }
}

/** How long this read may wait for the Home's answer: never longer than the command's one wait. */
export function resolveHomeAnswerTimeoutMs(timeoutMs?: number): number | undefined {
  const scope = currentScope();
  if (!scope) return timeoutMs;
  const requested = scope.kind === 'session-start' ? timeoutMs || Infinity : timeoutMs ?? Infinity;
  return Math.min(requested, commandWaitMs());
}

export function recordSilentHome(serverUrl: string): void {
  observeCommandHomeWait(serverUrl)?.timedOut();
}

export function isSilentHome(serverUrl: string): boolean {
  const scope = currentScope();
  if (!scope) return false;
  const address = normalizeServerHttpBaseUrl(serverUrl);
  const serviceAnswer = scope.readServiceAnswer?.(address);
  const local = scope.homes.get(address);
  return serviceAnswer?.silent === true
    || (local !== undefined && local.silentUntil > Date.now() && local.serviceAnswer === serviceAnswer);
}

/** An HTTP reply also clears an inherited startup observation when background work obtained it. */
export function clearCommandHomeWait(serverUrl: string): void {
  const address = normalizeServerHttpBaseUrl(serverUrl);
  if (command?.kind === 'session-start') command.homes.delete(address);
  const scope = currentScope();
  if (scope?.kind === 'session-start') scope.homes.delete(address);
}

export function observeCommandHomeWait(serverUrl: string) {
  const scope = currentScope();
  if (!scope) return undefined;
  const address = normalizeServerHttpBaseUrl(serverUrl);
  const serviceAnswer = scope.readServiceAnswer?.(address);
  const existing = scope.homes.get(address);
  const observation = existing && existing.serviceAnswer === serviceAnswer ? existing : { silentUntil: 0, serviceAnswer };
  scope.homes.set(address, observation);
  return {
    answered: () => {
      if (scope.kind === 'session-start') scope.homes.delete(address);
    },
    timedOut: (waitedMs = commandWaitMs()) => {
      if (!scope.open || waitedMs < commandWaitMs()) return false;
      if (scope.kind === 'command') {
        scope.homes.set(address, { silentUntil: Date.now() + resolveConnectedServicesServerApiTimeoutMs() });
      } else if (scope.homes.get(address) === observation) {
        observation.silentUntil = Infinity;
      }
      return true;
    },
  };
}

/** Applies the command wait to an already bounded Home read. */
export async function readWithCommandHomeWait<T>(
  serverUrl: string,
  options: Readonly<{ timeoutMs?: number; signal?: AbortSignal }>,
  read: (timeoutMs?: number) => Promise<T>,
): Promise<T> {
  const observation = observeCommandHomeWait(serverUrl);
  if (!observation) return await read(options.timeoutMs);
  options.signal?.throwIfAborted();
  if (isSilentHome(serverUrl)) {
    throw new AxiosError('Home did not answer', hasSessionStartHomeWaits() ? AxiosError.ECONNREFUSED : AxiosError.ECONNABORTED);
  }
  const timeoutMs = resolveHomeAnswerTimeoutMs(options.timeoutMs || undefined);
  try {
    const response = await read(timeoutMs);
    observation.answered();
    return response;
  } catch (error) {
    if (isAxiosError(error) && error.response) observation.answered();
    if (!options.signal?.aborted && isAxiosError(error) && !error.response
      && (error.code === AxiosError.ECONNABORTED || error.code === AxiosError.ETIMEDOUT)) observation.timedOut(timeoutMs);
    throw error;
  }
}

/** Extends the wait to existing read-only POSTs only during startup. */
export function readWithSessionStartHomeWait<T>(
  serverUrl: string,
  options: Readonly<{ timeoutMs?: number; signal?: AbortSignal }>,
  read: (timeoutMs?: number) => Promise<T>,
): Promise<T> {
  return hasSessionStartHomeWaits() ? readWithCommandHomeWait(serverUrl, options, read) : read(options.timeoutMs);
}

function commandWaitMs(): number {
  return Math.min(ACCOUNT_SETTINGS_REQUEST_TIMEOUT_MS, resolveConnectedServicesServerApiTimeoutMs());
}
