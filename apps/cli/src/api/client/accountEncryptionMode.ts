import { AsyncLocalStorage } from 'node:async_hooks';
import { readServerRefusalCode } from './httpStatusError';
import { classifyServerEndpointError } from './classifyServerEndpointError';
import { AccountEncryptionModeResponseSchema } from '@happier-dev/protocol/account/encryptionMode';
import { fetchAccountEncryptionCurrentness } from './accountEncryptionCurrentness';
import { readAccountEncryptionCurrentnessForRead, readObservedAccountEncryptionCurrentness } from './accountEncryptionCurrentnessObservation';
import { admitCliReportedAccountMode, type AccountModeRequestCredential } from './accountModeAdmission';
import { normalizeServerHttpBaseUrl } from './serverHttpBaseUrl';
import { isAccountModeDowngradeUnverifiedError } from '@happier-dev/sync-client/account/accountEncryptionCurrentnessObservation';

type AccountEncryptionMode = 'plain' | 'e2ee';
type AccountEncryptionModeReadUsage = Readonly<{
  refresh?: boolean;
  usage?: 'identity' | 'fresh-authority';
}>;

function requiresFreshAccountEncryptionMode(options: AccountEncryptionModeReadUsage, defaultUsage: 'identity' | 'fresh-authority'): boolean {
  return options.refresh === true || (options.usage ?? defaultUsage) === 'fresh-authority';
}

export async function readAccountEncryptionModeFromCurrentness(
  scope: Parameters<typeof fetchAccountEncryptionCurrentness>[0],
  options: AccountEncryptionModeReadUsage = {},
): Promise<AccountEncryptionMode> {
  const read = requiresFreshAccountEncryptionMode(options, 'identity')
    ? fetchAccountEncryptionCurrentness : readAccountEncryptionCurrentnessForRead;
  return (await read(scope)).mode;
}

export type AccountEncryptionModeReadResult =
  | Readonly<{ kind: 'resolved'; mode: AccountEncryptionMode }>
  | Readonly<{ kind: 'http_error'; status: number; refusalCode?: string }>
  | Readonly<{ kind: 'invalid_response'; status: number }>;

type ScopedAccountEncryptionModeEntry =
  | Readonly<{ status: 'resolved'; mode: AccountEncryptionMode }>
  | Readonly<{ status: 'pending'; promise: Promise<AccountEncryptionModeReadResult> }>;

export type ScopedAccountEncryptionModeCache = Map<string, ScopedAccountEncryptionModeEntry>;

const scopedAccountEncryptionModeCacheStorage = new AsyncLocalStorage<ScopedAccountEncryptionModeCache>();

export function createScopedAccountEncryptionModeCache(): ScopedAccountEncryptionModeCache {
  return new Map();
}

export function runWithScopedAccountEncryptionModeCache<T>(
  cache: ScopedAccountEncryptionModeCache,
  run: () => T,
): T {
  return scopedAccountEncryptionModeCacheStorage.run(cache, run);
}

function scopedCacheKey(scope: Readonly<{ token: string; serverBaseUrl: string }>): string {
  return `${normalizeServerHttpBaseUrl(scope.serverBaseUrl)}\0${scope.token}`;
}

export async function readAccountEncryptionModeOnce(input: Readonly<{
  request: () => Promise<Readonly<{ status: number; data: unknown }>>;
  /** The credential that made `request`; its custody admits a reported plain. */
  credentials: AccountModeRequestCredential;
  scope?: Readonly<{ token: string; serverBaseUrl: string; signal?: AbortSignal }>;
}> & AccountEncryptionModeReadUsage): Promise<AccountEncryptionModeReadResult> {
  const fresh = requiresFreshAccountEncryptionMode(input, 'fresh-authority');
  const observed = !fresh && input.scope ? readObservedAccountEncryptionCurrentness(input.scope) : null;
  if (observed) {
    try { return { kind: 'resolved', mode: (await observed).mode }; }
    catch (error) {
      // Currentness availability is not persisted Account mode. Read that
      // authority directly when its observation transport is unavailable; this
      // neither publishes an identity nor grants currentness. Refusals and
      // retired/aborted custody still fail closed with their original cause.
      const failure = classifyServerEndpointError(error);
      if (input.scope?.signal?.aborted || (failure.statusCode !== 404
        && failure.kind !== 'network' && failure.kind !== 'timeout' && failure.kind !== 'server_error')) throw error;
    }
  }
  const scopedCache = input.scope ? scopedAccountEncryptionModeCacheStorage.getStore() : undefined;
  const cacheKey = scopedCache && input.scope ? scopedCacheKey(input.scope) : undefined;
  // This route names only the mode; the person's statement comes with the currentness read.
  const admitMode = async (mode: AccountEncryptionMode): Promise<AccountEncryptionMode> => {
    const { credentials, scope } = input;
    try {
      return await admitCliReportedAccountMode(mode, credentials);
    } catch (error) {
      if (!scope || !isAccountModeDowngradeUnverifiedError(error)) throw error;
      return (await fetchAccountEncryptionCurrentness({ ...scope,
        ...('encryption' in credentials ? { credentials } : {}) }).catch(() => { throw error; })).mode;
    }
  };
  const admitResolved = async (result: AccountEncryptionModeReadResult): Promise<AccountEncryptionModeReadResult> => (
    result.kind === 'resolved'
      ? { kind: 'resolved', mode: await admitMode(result.mode) }
      : result
  );
  if (!fresh && scopedCache && cacheKey) {
    const cached = scopedCache.get(cacheKey);
    if (cached?.status === 'resolved') {
      return { kind: 'resolved', mode: await admitMode(cached.mode) };
    }
    if (cached?.status === 'pending') {
      const signal = input.scope?.signal;
      if (signal) {
        if (signal.aborted) throw signal.reason ?? new DOMException('Aborted', 'AbortError');
        const awaited = await new Promise<AccountEncryptionModeReadResult>((resolve, reject) => {
          const onAbort = () => reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
          signal.addEventListener('abort', onAbort, { once: true });
          cached.promise.then(
            value => { signal.removeEventListener('abort', onAbort); resolve(value); },
            error => { signal.removeEventListener('abort', onAbort); reject(error); },
          );
        });
        return await admitResolved(awaited);
      }
      return await admitResolved(await cached.promise);
    }
  }
  const executeRead = async (): Promise<AccountEncryptionModeReadResult> => {
    const response = await input.request();
    if (response.status < 200 || response.status >= 300) {
      const refusalCode = readServerRefusalCode(response.data);
      return { kind: 'http_error', status: response.status, ...(refusalCode ? { refusalCode } : {}) };
    }
    const parsed = AccountEncryptionModeResponseSchema.safeParse(response.data);
    return parsed.success
      ? { kind: 'resolved', mode: await admitMode(parsed.data.mode) }
      : { kind: 'invalid_response', status: response.status };
  };
  if (!scopedCache || !cacheKey) return await executeRead();
  if (fresh) {
    const result = await executeRead();
    if (result.kind === 'resolved') scopedCache.set(cacheKey, { status: 'resolved', mode: result.mode });
    return result;
  }
  const promise = executeRead();
  const entry: ScopedAccountEncryptionModeEntry = { status: 'pending', promise };
  scopedCache.set(cacheKey, entry);
  try {
    const result = await promise;
    if (result.kind === 'resolved') {
      if (scopedCache.get(cacheKey) === entry) scopedCache.set(cacheKey, { status: 'resolved', mode: result.mode });
    } else if (scopedCache.get(cacheKey) === entry) {
      scopedCache.delete(cacheKey);
    }
    return result;
  } catch (error) {
    if (scopedCache.get(cacheKey) === entry) scopedCache.delete(cacheKey);
    throw error;
  }
}
