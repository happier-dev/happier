import type { ReadinessProbeResult } from '@happier-dev/connection-supervisor';

import { configuration } from '@/configuration';
import { readSavedHttpHomeIdentityId, readSettingsSync, readStoredCredentialsForServerId } from '@/persistence';
import { isPublishedIrohOrigin, normalizeServerHttpBaseUrl, resolveActiveHomeHttpBaseUrl } from './serverHttpBaseUrl';

/** `descriptorIdentityId`: the Home this entry's descriptor names. It counts for this entry's own sign-in and for no other entry. */
type SavedEntry = Readonly<{ serverId: string; identityId: string | null; descriptorIdentityId: string | null }>;

/** Who answered each origin on the current connection; null when no Home is saved to compare, or the person signs in there. */
const answered = new Map<string, string | null>();
/** The entries saved for each origin, read once per connection. */
const savedEntries = new Map<string, readonly SavedEntry[]>();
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
export function recordSavedHttpHomeAnswer(serverUrl: string, readiness: ReadinessProbeResult, identityId?: string): void {
  if (readiness.status === 'ready') answered.set(readOrigin(serverUrl), identityId ?? null);
  else forgetSavedHttpHomeAnswer(serverUrl);
}

/** A lost connection may come back to another machine, so the next signed request asks again. */
export function forgetSavedHttpHomeAnswer(serverUrl: string): void {
  const origin = readOrigin(serverUrl);
  answered.delete(origin);
  savedEntries.delete(origin);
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

function isActiveOrigin(origin: string): boolean {
  return hasOrigin([resolveActiveHomeHttpBaseUrl(), configuration.serverUrl, configuration.apiServerUrl], origin);
}

/** Every entry saved for this origin under either address. One Home can be saved under several names. */
function readSavedEntries(origin: string): readonly SavedEntry[] {
  const servers = readSavedServers();
  const serverIds = new Set(isActiveOrigin(origin) ? [configuration.activeServerId] : []);
  for (const [serverId, profile] of Object.entries(servers)) {
    if (hasOrigin([profile.serverUrl, profile.localServerUrl], origin)) serverIds.add(serverId);
  }
  return [...serverIds].map(serverId => ({ serverId, identityId: readSavedHttpHomeIdentityId(serverId, origin),
    descriptorIdentityId: isPublishedIrohOrigin(origin) ? null : servers[serverId]?.homeConnectionDescriptor?.homeServerIdentityId ?? null }));
}

/** The entry's own Home if it has one; otherwise any Home that another entry saved for the same address. */
function selectIdentityIds(entries: readonly SavedEntry[], serverId: string | undefined): readonly string[] {
  const own = entries.find(entry => entry.serverId === serverId);
  const ownIdentityId = own?.identityId ?? own?.descriptorIdentityId;
  if (ownIdentityId) return [ownIdentityId];
  return [...new Set(entries.flatMap(entry => entry.identityId ?? []))];
}

/**
 * The Homes that may receive this entry's sign-in at this address; empty when there is nothing to compare. The daemon
 * and its probes compare a descriptor's Home themselves, so an entry with a descriptor has nothing here.
 */
export function readSavedHttpHomeIdentityIds(serverId: string, serverUrl: string): readonly string[] {
  if (!/^http:/iu.test(serverUrl)) return [];
  const own = readSavedHttpHomeIdentityId(serverId, serverUrl);
  if (own) return [own];
  const entries = readSavedEntries(readOrigin(serverUrl));
  return entries.some(entry => entry.serverId === serverId && entry.descriptorIdentityId) ? [] : selectIdentityIds(entries, serverId);
}

type SignIn = Readonly<{ serverId?: string; token?: string | null }>;

/** Entries that expect different Homes at one address are told apart by the sign-in itself. */
async function selectIdentityIdsForSignIn(origin: string, entries: readonly SavedEntry[], signIn: SignIn): Promise<readonly string[]> {
  if (entries.length === 1) return selectIdentityIds(entries, entries[0]!.serverId);
  const identityIds = selectIdentityIds(entries, undefined);
  if (identityIds.length < 2 && !entries.some(entry => entry.descriptorIdentityId)) return identityIds;
  if (signIn.serverId) return selectIdentityIds(entries, signIn.serverId);
  for (const { serverId } of signIn.token ? entries : []) {
    const stored = await readStoredCredentialsForServerId(serverId).catch(() => null);
    if (stored?.token === signIn.token) return selectIdentityIds(entries, serverId);
  }
  return selectIdentityIds(entries, isActiveOrigin(origin) ? configuration.activeServerId : undefined);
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
  options: Readonly<{ signal?: AbortSignal; timeoutMs?: number }> & SignIn = {},
): Promise<void> {
  if (!/^http:/iu.test(requestUrl)) return;
  const origin = readOrigin(requestUrl);
  if (answered.get(origin) === null) return;
  const entries = savedEntries.get(origin) ?? readSavedEntries(origin);
  savedEntries.set(origin, entries);
  const identityIds = await selectIdentityIdsForSignIn(origin, entries, options);
  if (identityIds.length === 0) {
    // Another entry here may still have a Home to compare.
    if (entries.every(entry => !entry.identityId && !entry.descriptorIdentityId)) answered.set(origin, null);
    return;
  }
  const answering = answered.get(origin);
  if (answering === null || (answering && identityIds.includes(answering))) return;
  const key = [origin, ...identityIds].join('\0');
  let comparison = comparing.get(key);
  if (!comparison) {
    comparison = import('@/api/connection/createLoopbackReadinessProbe')
      .then(({ createLoopbackHomeIdentityProbe }) => createLoopbackHomeIdentityProbe({ serverUrl: origin, savedServerIdentityIds: identityIds })())
      .finally(() => { comparing.delete(key); });
    comparing.set(key, comparison);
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
