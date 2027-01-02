import { isDeepStrictEqual } from 'node:util';
import type { ReadinessProbeResult } from '@happier-dev/connection-supervisor';

import { configuration } from '@/configuration';
import { readVerifiedHomeCarrierUpstream } from '@/utils/proxy/homeCarrierAdmission';
import { readSavedHttpHomeIdentityId, readSettingsSync, readStoredCredentialsForServerId } from '@/persistence';
import { isPublishedIrohOrigin, normalizeServerHttpBaseUrl, resolveActiveHomeHttpBaseUrl } from './serverHttpBaseUrl';
import { clearCommandHomeWait, hasSessionStartHomeWaits, isSilentHome, observeCommandHomeWait, resolveHomeAnswerTimeoutMs, withAdmissionHomeWait, withoutSessionStartHomeWaits } from './silentHomeWait';

/** `descriptorIdentityId`: the Home this entry's descriptor names. It counts for this entry's own sign-in and for no other entry. */
type SavedEntry = Readonly<{ serverId: string; identityId: string | null; descriptorIdentityId: string | null }>;

/** The current connection's identity and the last completed probe's HTTP observation. */
type HomeAnswer = { identityId?: string | null; silent?: true };
const answered = new Map<string, HomeAnswer>();

/** A reply invalidates older unfinished probes, even if they time out later. */
export function recordSavedHomeHttpResponse(requestUrl: string): void {
  const target = readAddress(requestUrl);
  let address = new URL(target).origin;
  for (const candidate of answered.keys()) {
    if (candidate.length > address.length && (target === candidate || target.startsWith(`${candidate}/`))) address = candidate;
  }
  const saved = savedAddresses.get(new URL(target).origin);
  if (saved) {
    const savedAddress = findHomeAddress(target, saved);
    if (savedAddress.length > address.length) address = savedAddress;
  }
  const entry = answered.get(address);
  if (entry) answered.set(address, { identityId: entry.identityId });
  clearCommandHomeWait(address);
}

function getOrCreateHomeAnswer(address: string): HomeAnswer {
  const entry = answered.get(address) ?? {};
  answered.set(address, entry);
  return entry;
}

export function captureSavedHomeProbe(serverUrl: string): (() => void) | undefined {
  if (hasSessionStartHomeWaits()) return undefined;
  const address = readAddress(serverUrl);
  const entry = getOrCreateHomeAnswer(address);
  return () => { if (answered.get(address) === entry) entry.silent = true; };
}

/** Last completed observation of this address by the service's existing probe. */
export function readObservedSilentHome(serverUrl: string): string | undefined {
  const address = readAddress(serverUrl);
  return answered.get(address)?.silent === true ? address : undefined;
}

export async function runWithAdmissionHomeWait<T>(serverUrl: string, run: () => Promise<T>) {
  const address = readAddress(serverUrl);
  getOrCreateHomeAnswer(address);
  return await withAdmissionHomeWait(url => url === address ? answered.get(url) : undefined, async () => {
    const result = await run();
    return { result, silentHome: isSilentHome(address) ? address : undefined };
  });
}
/** For each origin, the entries saved for every Home address on it, read once per connection. */
const savedAddresses = new Map<string, ReadonlyMap<string, readonly SavedEntry[]>>();
type Comparison = Readonly<{ result: Promise<ReadinessProbeResult>; startedAt: number; controller: AbortController }>;
const comparing = new Map<string, Comparison>();
export const HOME_STAYED_SILENT = { status: 'server_unreachable', errorMessage: 'Home identity probe failed: timeout' } as const satisfies ReadinessProbeResult;
type RetryLater = Extract<ReadinessProbeResult, { status: 'retry_later' }>;
/** Until when a Home asked not to be asked again. A lost connection does not end this wait. */
const announcedWaits = new Map<string, Readonly<{ readiness: RetryLater; until: number }>>();

/** Reads like a refused connection for the caller: nothing signed was sent. */
export class SavedHttpHomeUnavailableError extends Error {
  readonly name = 'SavedHttpHomeUnavailableError';
  readonly code = 'ECONNREFUSED';
  readonly retryable = true;

  constructor(readonly readiness: Exclude<ReadinessProbeResult, { status: 'ready' }>) {
    super(readiness.errorMessage ?? 'The saved Home cannot be reached at its address.');
  }
}

/** A Home can be mounted under a path, so its address is the origin with that path. */
function readAddress(url: string): string {
  const target = new URL(normalizeServerHttpBaseUrl(url));
  const upstream = readVerifiedHomeCarrierUpstream(target.origin);
  // A plain HTTP bridge holds the answer for its actual Home address, where the upstream socket can forget it.
  const { origin, pathname } = upstream?.startsWith('http:') && !isPublishedIrohOrigin(target.origin)
    ? new URL(upstream) : target;
  return `${origin}${pathname.replace(/\/+$/u, '')}`;
}

/** Every comparison settles this answer, so a reconnect probe closes or reopens the way for all signed requests. */
export function recordSavedHttpHomeAnswer(serverUrl: string, answeringIdentityId: string | undefined, readiness?: ReadinessProbeResult): void {
  const address = readAddress(serverUrl);
  if (readiness?.status === 'retry_later' && readiness.retryAfterMs) {
    announcedWaits.set(address, { readiness, until: Date.now() + readiness.retryAfterMs });
  } else announcedWaits.delete(address);
  if (answeringIdentityId) answered.set(address, { identityId: answeringIdentityId });
  else forgetSavedHttpHomeAnswer(serverUrl);
}

/** The Home's own refusal with the rest of its wait, so signed requests and reconnects do not each ask a busy Home again. */
export function readSavedHttpHomeAnnouncedWait(serverUrl: string): RetryLater | undefined {
  const wait = announcedWaits.get(readAddress(serverUrl));
  const retryAfterMs = wait ? wait.until - Date.now() : 0;
  return wait && retryAfterMs > 0 ? { ...wait.readiness, retryAfterMs } : undefined;
}

/** The person signs in to the Home that just identified itself at this address, so nothing saved is compared there on this connection. */
export function acceptSignInHome(serverUrl: string): void {
  answered.set(readAddress(serverUrl), { identityId: null });
}

/** A lost connection may come back to another machine, so the next signed request asks again. */
export function forgetSavedHttpHomeAnswer(serverUrl: string): void {
  const address = readAddress(serverUrl);
  const entry = answered.get(address);
  if (entry) delete entry.identityId;
  savedAddresses.delete(new URL(address).origin);
}

/**
 * A pooled connection to this origin closed, so every Home address on it is asked again. A person who signs in there can
 * take longer than an idle connection lives, so their Home stays accepted.
 */
export function forgetSavedHttpHomeAnswersAtOrigin(requestUrl: string): void {
  const { origin } = new URL(readAddress(requestUrl));
  for (const [address, entry] of answered) {
    if (entry.identityId !== null && new URL(address).origin === origin) delete entry.identityId;
  }
  savedAddresses.delete(origin);
}

function readAddresses(urls: readonly (string | undefined)[]): string[] {
  return urls.flatMap(url => {
    try {
      return url ? [readAddress(url)] : [];
    } catch {
      return [];
    }
  });
}

function readActiveAddresses(): string[] {
  return readAddresses([resolveActiveHomeHttpBaseUrl(), configuration.serverUrl, configuration.apiServerUrl]);
}

/** The entries saved for each Home address on this origin, under either of their addresses. One Home can have several names. */
function readSavedAddresses(origin: string): ReadonlyMap<string, readonly SavedEntry[]> {
  const cached = savedAddresses.get(origin);
  if (cached) return cached;
  const servers = readSavedServers();
  const serverIds = new Map<string, Set<string>>();
  for (const [serverId, addresses] of [[configuration.activeServerId, readActiveAddresses()] as const,
    ...Object.entries(servers).map(([id, profile]) => [id, readAddresses([profile.serverUrl, profile.localServerUrl])] as const)]) {
    for (const address of addresses) {
      if (new URL(address).origin === origin) serverIds.set(address, (serverIds.get(address) ?? new Set<string>()).add(serverId));
    }
  }
  return new Map([...serverIds].map(([address, ids]) => [address, [...ids].map(serverId => ({ serverId,
    identityId: readSavedHttpHomeIdentityId(serverId, address),
    descriptorIdentityId: isPublishedIrohOrigin(address) ? null : servers[serverId]?.homeConnectionDescriptor?.homeServerIdentityId ?? null }))]));
}

/** The Home address a request goes to: the longest saved one that contains it, else its origin. */
function findHomeAddress(requestUrl: string, saved: ReadonlyMap<string, readonly SavedEntry[]>): string {
  const target = readAddress(requestUrl);
  return [...saved.keys()].filter(address => target === address || target.startsWith(`${address}/`))
    .sort((a, b) => b.length - a.length)[0] ?? new URL(target).origin;
}

/** Resolve the same address for the identity comparison and for HTTP requests sent after it. */
function resolveSavedHomeRequest(requestUrl: string) {
  const origin = new URL(readAddress(requestUrl)).origin;
  const saved = readSavedAddresses(origin);
  savedAddresses.set(origin, saved);
  return { address: findHomeAddress(requestUrl, saved), saved };
}

export function resolveSavedHomeRequestAddress(requestUrl: string): string {
  return resolveSavedHomeRequest(requestUrl).address;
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
  const address = readAddress(serverUrl);
  const entries = readSavedAddresses(new URL(address).origin).get(address) ?? [];
  return entries.some(entry => entry.serverId === serverId && entry.descriptorIdentityId) ? [] : selectIdentityIds(entries, serverId);
}

/** Whether `assertSavedHttpHomeAnswering` compares the active entry's Home here, so nothing signed goes out while another one answers. */
export function holdsSignedRequests(serverUrl: string): boolean {
  if (!/^http:/iu.test(serverUrl) || isPublishedIrohOrigin(serverUrl)
    || readVerifiedHomeCarrierUpstream(serverUrl)?.startsWith('https:')) return false;
  const address = readAddress(serverUrl);
  const { origin } = new URL(address);
  const entries = readSavedAddresses(origin).get(address) ?? [];
  return selectIdentityIds(entries, configuration.activeServerId).length > 0;
}

type SignIn = Readonly<{ serverId?: string; token?: string | null }>;

/** Entries that expect different Homes at one address are told apart by the sign-in itself. */
async function selectIdentityIdsForSignIn(address: string, entries: readonly SavedEntry[], signIn: SignIn): Promise<readonly string[]> {
  const expected = entries.map(entry => selectIdentityIds(entries, entry.serverId));
  if (expected.every(identityIds => isDeepStrictEqual(identityIds, expected[0]))) return expected[0] ?? [];
  if (signIn.serverId) return selectIdentityIds(entries, signIn.serverId);
  for (const { serverId } of signIn.token ? entries : []) {
    const stored = await readStoredCredentialsForServerId(serverId).catch(() => null);
    if (stored?.token === signIn.token) return selectIdentityIds(entries, serverId);
  }
  return selectIdentityIds(entries, readActiveAddresses().includes(address) ? configuration.activeServerId : undefined);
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
  const upstream = readVerifiedHomeCarrierUpstream(requestUrl);
  if (upstream?.startsWith('https:')) return;
  const { address, saved } = resolveSavedHomeRequest(requestUrl);
  if (hasSessionStartHomeWaits() && isSilentHome(address)) throw new SavedHttpHomeUnavailableError(HOME_STAYED_SILENT);
  if (answered.get(address)?.identityId === null) return;
  const entries = saved.get(address) ?? [];
  const identityIds = await selectIdentityIdsForSignIn(address, entries, options);
  if (identityIds.length === 0) return;
  const answering = answered.get(address)?.identityId;
  if (answering && identityIds.includes(answering)) return;
  options.signal?.throwIfAborted();
  if (isSilentHome(address)) throw new SavedHttpHomeUnavailableError(HOME_STAYED_SILENT);
  const key = [address, ...identityIds].join('\0');
  let comparison = comparing.get(key);
  if (!comparison) {
    const controller = new AbortController();
    // Probe on the same route as the signed request, including the bridge's upstream connection.
    const serverUrl = upstream ? new URL(requestUrl).origin : address;
    const result = withoutSessionStartHomeWaits(async () => {
      const { createLoopbackHomeIdentityProbe } = await import('@/api/connection/createLoopbackReadinessProbe');
      return await createLoopbackHomeIdentityProbe({ serverUrl, savedServerIdentityIds: identityIds, signal: controller.signal })();
    })
      .finally(() => { if (comparing.get(key)?.result === result) comparing.delete(key); });
    comparison = { result, startedAt: Date.now(), controller };
    comparing.set(key, comparison);
  }
  const timeoutMs = resolveHomeAnswerTimeoutMs(options.timeoutMs);
  const observation = observeCommandHomeWait(address);
  const readiness = await withinCallerBudget(comparison, { signal: options.signal, timeoutMs });
  if (readiness === HOME_STAYED_SILENT) observation?.timedOut(timeoutMs);
  if (readiness.status !== 'ready') throw new SavedHttpHomeUnavailableError(readiness);
}

/** A command that ends must not stay open for a Home that accepted the connection and never answered. */
export function endSavedHttpHomeComparisons(): void {
  for (const { controller } of comparing.values()) controller.abort();
  comparing.clear();
}

/**
 * The caller's own cancellation and deadline end its wait; the shared comparison goes on for the others. The deadline
 * counts from the start of the comparison, so a Home already silent for that long doesn't cost each request another wait.
 */
async function withinCallerBudget(
  { result, startedAt }: Comparison, { signal, timeoutMs }: Readonly<{ signal?: AbortSignal; timeoutMs?: number }>,
): Promise<ReadinessProbeResult> {
  signal?.throwIfAborted();
  if (!signal && !timeoutMs) return await result;
  let deadline: ReturnType<typeof setTimeout> | undefined;
  let stop = () => {};
  try {
    return await Promise.race([result, new Promise<ReadinessProbeResult>((resolve, reject) => {
      stop = () => reject(signal?.reason);
      signal?.addEventListener('abort', stop, { once: true });
      if (timeoutMs) deadline = setTimeout(() => resolve(HOME_STAYED_SILENT),
        Math.max(0, startedAt + timeoutMs - Date.now()));
    })]);
  } finally {
    clearTimeout(deadline);
    signal?.removeEventListener('abort', stop);
  }
}
