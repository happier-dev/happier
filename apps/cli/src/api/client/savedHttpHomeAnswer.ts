import type { ReadinessProbeResult } from '@happier-dev/connection-supervisor';

import { configuration } from '@/configuration';
import { readSavedHttpHomeIdentityId, readSettingsSync } from '@/persistence';
import { normalizeServerHttpBaseUrl, resolveActiveHomeHttpBaseUrl } from './serverHttpBaseUrl';

/** Origins whose saved Home answered on the current connection, or that have no saved Home to compare. */
const answered = new Set<string>();
const comparing = new Map<string, Promise<ReadinessProbeResult>>();

/** Reads like a refused connection for the caller: nothing signed was sent. */
export class SavedHttpHomeUnavailableError extends Error {
  readonly name = 'SavedHttpHomeUnavailableError';
  readonly code = 'ECONNREFUSED';
  readonly retryable = true;

  constructor(readonly readiness: Exclude<ReadinessProbeResult, { status: 'ready' }>) {
    super(readiness.errorMessage ?? 'The saved Home cannot be reached at its address.');
  }
}

function readOrigin(url: string): string {
  return new URL(normalizeServerHttpBaseUrl(url)).origin;
}

/** Every comparison settles this answer, so a reconnect probe closes or reopens the way for all signed requests. */
export function recordSavedHttpHomeAnswer(serverUrl: string, readiness: ReadinessProbeResult): void {
  if (readiness.status === 'ready') answered.add(readOrigin(serverUrl));
  else answered.delete(readOrigin(serverUrl));
}

/** A lost connection may come back to another machine, so the next signed request asks again. */
export function forgetSavedHttpHomeAnswer(serverUrl: string): void {
  answered.delete(readOrigin(serverUrl));
}

function hasOrigin(urls: readonly (string | undefined)[], origin: string): boolean {
  return urls.some(url => {
    try {
      return Boolean(url) && readOrigin(url!) === origin;
    } catch {
      return false;
    }
  });
}

/** The saved profile whose sign-in a request to this origin carries: the active one, else one saved under either address. */
function findSavedHttpHomeProfileId(origin: string): string | undefined {
  if (hasOrigin([resolveActiveHomeHttpBaseUrl(), configuration.serverUrl, configuration.apiServerUrl], origin)) return configuration.activeServerId;
  return Object.entries(readSavedServers())
    .find(([, profile]) => hasOrigin([profile.serverUrl, profile.localServerUrl], origin))?.[0];
}

/** A first run has no settings file, so there is no other saved Home yet. */
function readSavedServers(): NonNullable<ReturnType<typeof readSettingsSync>['servers']> {
  try {
    return readSettingsSync().servers ?? {};
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw error;
  }
}

/**
 * Holds a signed request, socket or renewal to a saved plain http Home until that Home has answered once on this
 * connection, and refuses it when something else answers. Requests that arrive together share one comparison.
 */
export async function assertSavedHttpHomeAnswering(
  requestUrl: string,
  options: Readonly<{ signal?: AbortSignal; timeoutMs?: number }> = {},
): Promise<void> {
  if (!/^http:/iu.test(requestUrl)) return;
  const origin = readOrigin(requestUrl);
  if (answered.has(origin)) return;
  const serverId = findSavedHttpHomeProfileId(origin);
  if (!serverId || !readSavedHttpHomeIdentityId(serverId, origin)) {
    answered.add(origin);
    return;
  }
  let comparison = comparing.get(origin);
  if (!comparison) {
    comparison = import('@/api/connection/createLoopbackReadinessProbe')
      .then(({ probeSavedHttpHome }) => probeSavedHttpHome({ serverId, serverUrl: origin }))
      .finally(() => { comparing.delete(origin); });
    comparing.set(origin, comparison);
  }
  const readiness = await withinCallerBudget(comparison, options);
  if (readiness.status !== 'ready') throw new SavedHttpHomeUnavailableError(readiness);
}

/** The caller's own cancellation and deadline end its wait; the shared comparison goes on for the others. */
async function withinCallerBudget<T>(
  shared: Promise<T>, options: Readonly<{ signal?: AbortSignal; timeoutMs?: number }>,
): Promise<T> {
  const signals = [...(options.signal ? [options.signal] : []), ...(options.timeoutMs ? [AbortSignal.timeout(options.timeoutMs)] : [])];
  if (signals.length === 0) return await shared;
  const budget = AbortSignal.any(signals);
  budget.throwIfAborted();
  let stop = () => {};
  try {
    return await Promise.race([shared, new Promise<never>((_resolve, reject) => {
      stop = () => reject(budget.reason);
      budget.addEventListener('abort', stop, { once: true });
    })]);
  } finally {
    budget.removeEventListener('abort', stop);
  }
}
