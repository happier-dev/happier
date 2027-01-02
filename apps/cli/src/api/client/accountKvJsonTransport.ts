import { deriveCliX25519PublicKey } from '@/api/encryption/native25519';
import { createResourceDataKeyRead, type ResourceDataKeyHistory } from '@/api/encryption/resourceDataKeyRead';
import axios from '@/api/client/credentialAxios';
import { z } from 'zod/mini';
import { answerReader } from '@happier-dev/protocol/json/storedReadSchema';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { EXTERNAL_ACTION_HTTP_PROOF_HEADERS_V1 } from '@happier-dev/protocol/actions/externalActionHttpTransportV1';
import { admitAccountWritePolicy, createAccountScopedCryptoMaterialSnapshotV1, type AccountScopedPredecessorHistorySource } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { computeAccountEncryptionMigrateKeyFingerprintV1, convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1, isRotatedAccountContentRootV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { AccountKvReadUnavailableError, createAccountKvCipher, openAccountKvJsonRow } from '@happier-dev/protocol/crypto/accountKvCipher';
import type { ScmReviewedMarksJsonTransport } from '@happier-dev/protocol/scm';
import type { AccountJsonKvCollectionPort } from '@happier-dev/protocol/todos/todoActionOperationsV1';
import type { AccountEncryptionIdentity } from '@happier-dev/sync-client';
import { PAIRING_CONTENT_RELINK_REQUIRED_MESSAGE } from '@happier-dev/protocol/crypto/pairingProvisioning';
import { isMachineCliSignIn, readAccountE2eeCustody, type StoredCredentials } from '@/persistence';
import { resolveAccountProofKeys } from '@/auth/accountProofKeys';
import { resolveCliAccountScopedCryptoMaterial } from '@/auth/accountScopedCryptoMaterial';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { createSessionDataKeyCipher } from '@/api/encryption';
import { clearRecoverySelectedResealHistory, type RecoverySelectedResealHistory } from '@happier-dev/protocol/auth/recoveryHistoryV1';
import { peekObservedAccountEncryptionCurrentness, readAccountEncryptionCurrentnessForRead } from './accountEncryptionCurrentnessObservation';
import { fetchAccountEncryptionCurrentness, isAccountEncryptionCurrentnessRouteAbsent } from './accountEncryptionCurrentness';
import { readAccountEncryptionModeOnce } from './accountEncryptionMode';
import { resolveServerHttpBaseUrl } from './serverHttpBaseUrl';
import { classifyServerEndpointError, isNetworkConnectionErrorCode, readNormalizedConnectionErrorCode } from './classifyServerEndpointError';
import { createAuthenticationHttpStatusError, createHttpStatusError, isAuthenticationStatus, readHttpStatus } from './httpStatusError';
import { buildCurrentAccountStoredContentCompatibilityHttpHeaders } from '@/api/clientCompatibility/cliClientCompatibility';
import { resolveConnectedServicesServerApiTimeoutMs } from './connectedServicesServerApiTimeout';

export type AccountKvAuthorizationRequest = Readonly<{ method: 'GET' | 'POST'; path: string; body?: unknown }>;
export type CliAccountKvJsonTransportParams = Readonly<{
  credentials: StoredCredentials; key: string; serverBaseUrl?: string; signal?: AbortSignal; shouldContinue?: () => boolean;
  /** Storage already admitted with this Account's bearer for the same invocation's read. */
  readStorage?: Awaited<ReturnType<typeof resolveCliAccountContentStorageContext>>;
  /** Borrow this invocation's history, or pass null for current-only custody. */
  readHistory?: AccountScopedPredecessorHistorySource | null;
  resolveAuthorizationHeaders: (request: AccountKvAuthorizationRequest) =>
    Readonly<Record<string, string>> | null | Promise<Readonly<Record<string, string>> | null>;
}>;
export class AccountKvJsonTransportError extends Error {
  constructor(readonly code: string, message: string, readonly status?: number, cause?: Error) {
    super(message, { cause: cause ?? createActionExecuteFailureError({ ok: false, errorCode: code, error: message }) });
  }
}
function accountKvHttpFailure(response: Readonly<{ status: number; data: unknown }>, message: string): Error {
  return isAuthenticationStatus(response.status)
    ? createAuthenticationHttpStatusError(response.status, message, response.data)
    : new AccountKvJsonTransportError('account_kv_unavailable', message, response.status);
}

/** Identity reads may borrow; sealing and final authority use fresh admission by default. */
export async function resolveCliAccountContentStorageContext(params: Readonly<{
  credentials: StoredCredentials; serverBaseUrl?: string; signal?: AbortSignal; shouldContinue?: () => boolean;
  authorizationHeaders?: Readonly<Record<string, string>>;
  usage?: 'identity' | 'fresh-authority';
  predecessor?: 'read' | 'exclude';
  includeContentRoot?: true;
  request?: Parameters<typeof fetchAccountEncryptionCurrentness>[0]['request'];
}>) {
  const serverBaseUrl = (params.serverBaseUrl ?? resolveServerHttpBaseUrl()).replace(/\/+$/, '');
  const readCurrentness = params.usage === 'identity' ? readAccountEncryptionCurrentnessForRead : fetchAccountEncryptionCurrentness;
  const currentness = await readCurrentness({ token: params.credentials.token, credentials: params.credentials,
    serverBaseUrl,
    ...(params.authorizationHeaders ? { authorizationHeaders: params.authorizationHeaders } : {}),
    ...(params.request ? { request: params.request } : {}),
    ...(params.signal ? { signal: params.signal } : {}) });
  const admitted = await resolveCliAccountContentStorageForIdentity({ ...params, currentness,
    predecessorHistoryHome: { serverBaseUrl, authorizationHeaders: params.authorizationHeaders } });
  return { ...admitted, settingsVersion: currentness.settingsVersion, currentness };
}

/** The signed recovery history this sign-in may borrow, or null where it has none; reads lease it once per operation. */
export async function readCliAccountPredecessorHistory(
  params: Omit<Parameters<typeof resolveCliAccountContentStorageContext>[0], 'predecessor'> & Readonly<{
    /** The Account identity this operation already admitted; the history then needs no second currentness read. */
    admittedCurrentness?: AccountEncryptionIdentity;
    /** A page can still present rows that open with current custody while the history endpoint is unavailable. */
    allowUnavailableHistory?: boolean;
  }>,
): Promise<RecoverySelectedResealHistory | null> {
  const { admittedCurrentness, allowUnavailableHistory, ...read } = params;
  if (!readRecoveryHistoryLocator(read.credentials.encryption)) return null;
  const settleUnavailableHistory = (error: unknown): null => {
    if (!allowUnavailableHistory) throw error;
    read.signal?.throwIfAborted();
    const { kind } = classifyServerEndpointError(error, { allowMessageHeuristics: false });
    if (kind === 'network' || kind === 'timeout' || kind === 'server_error') return null;
    throw error;
  };
  const storage = await (admittedCurrentness
    ? resolveCliAccountContentStorageForIdentity({ ...read, currentness: admittedCurrentness, predecessor: 'read',
      predecessorHistoryHome: { serverBaseUrl: read.serverBaseUrl ?? resolveServerHttpBaseUrl(),
        authorizationHeaders: read.authorizationHeaders } })
    : resolveCliAccountContentStorageContext({ ...read, predecessor: 'read', usage: read.usage ?? 'identity' })
  ).catch(error => {
    // Custody that doesn't match this Account has no history to borrow.
    if (error instanceof AccountKvJsonTransportError && error.code === 'account_storage_currentness_unavailable') return null;
    if (read.usage === 'fresh-authority') return settleUnavailableHistory(error);
    if (allowUnavailableHistory && admittedCurrentness) read.signal?.throwIfAborted();
    throw error;
  });
  return await storage?.readPredecessorHistory?.().catch(settleUnavailableHistory) ?? null;
}

/**
 * Runs an operation with its lazy recovery-history lease: nothing is read until a record current custody
 * cannot open asks for it, at most one read happens, and the lease ends with the operation.
 */
export async function withCliReadRecoveryHistory<T>(
  params: Parameters<typeof readCliAccountPredecessorHistory>[0] & Readonly<{
    /** Resolve the operation's Home authorization only if a record needs history. */
    resolveAuthorizationHeaders?: () => Readonly<Record<string, string>> | null | Promise<Readonly<Record<string, string>> | null>;
  }>,
  use: (history: ResourceDataKeyHistory) => Promise<T>,
): Promise<T> {
  const { resolveAuthorizationHeaders, ...read } = params;
  const history = createResourceDataKeyRead(async () => {
    const authorizationHeaders = resolveAuthorizationHeaders ? await resolveAuthorizationHeaders() : read.authorizationHeaders;
    if (authorizationHeaders === null) return null;
    return await readCliAccountPredecessorHistory({ ...read, authorizationHeaders });
  });
  try {
    return await use(history);
  } finally {
    history.dispose();
  }
}

/** Pet and Session Organization shipped on Homes that expose the released mode route only. */
export async function resolveCliAccountContentStorageWithPredecessorHome(params: Readonly<{
  token: string;
  credentials?: StoredCredentials;
  serverBaseUrl: string;
  signal?: AbortSignal;
  timeoutMs?: number;
  request?: Parameters<typeof fetchAccountEncryptionCurrentness>[0]['request'];
  requestMode?: Parameters<typeof readAccountEncryptionModeOnce>[0]['request'];
  authorizationHeaders?: Readonly<Record<string, string>>;
  admittedCurrentness?: AccountEncryptionIdentity;
}>) {
  const serverBaseUrl = params.serverBaseUrl.replace(/\/+$/, '');
  const credentials = params.credentials?.token === params.token ? params.credentials : undefined;
  const currentness = params.admittedCurrentness ?? await fetchAccountEncryptionCurrentness({ ...params, credentials, serverBaseUrl }).catch(error => {
    if (params.authorizationHeaders || params.signal?.aborted || !isAccountEncryptionCurrentnessRouteAbsent(error)) throw error;
    return null;
  });
  if (currentness) {
    if (credentials?.encryption) return await resolveCliAccountContentStorageForIdentity({ ...params, credentials, currentness,
      predecessorHistoryHome: { serverBaseUrl, authorizationHeaders: params.authorizationHeaders } });
    return { mode: currentness.mode, material: null, readPredecessorHistory: undefined,
      admittedWritePolicy: admitAccountWritePolicy({ mode: currentness.mode, accountScopedWriteV2At: currentness.accountScopedWriteV2At ?? null }) };
  }
  const observed = await readAccountEncryptionModeOnce({
    credentials: credentials ?? { token: params.token },
    usage: 'fresh-authority',
    request: params.requestMode ?? (async () => await axios.get(`${serverBaseUrl}/v1/account/encryption`, {
      headers: { ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(), Authorization: `Bearer ${params.token}` },
      timeout: params.timeoutMs ?? resolveConnectedServicesServerApiTimeoutMs(), signal: params.signal, validateStatus: () => true,
    })),
  });
  params.signal?.throwIfAborted();
  if (observed.kind !== 'resolved') {
    const message = 'Account mode is unavailable';
    throw new AccountKvJsonTransportError('account_storage_currentness_unavailable', message, undefined,
      observed.kind === 'http_error' ? createHttpStatusError(observed.status, message, undefined, observed.refusalCode ?? null) : undefined);
  }
  const { mode } = observed;
  const admittedWritePolicy = admitAccountWritePolicy({ mode, accountScopedWriteV2At: null });
  if (mode === 'plain' || !credentials?.encryption) return { mode, material: null, admittedWritePolicy, readPredecessorHistory: undefined };
  const crypto = resolveCliAccountScopedCryptoMaterial(credentials, 'exclude');
  if (crypto.type === 'contentRoot' || (crypto.type === 'dataKey' && crypto.predecessorReadOnly)
    || readAccountE2eeCustody(credentials) !== 'active') {
    throw new AccountKvJsonTransportError('account_storage_currentness_unavailable', 'Predecessor Account encryption material is unavailable');
  }
  const { contentRoot: _contentRoot, ...material } = crypto;
  return { mode, material, admittedWritePolicy, readPredecessorHistory: undefined };
}

function readRecoveryHistoryLocator(encryption: StoredCredentials['encryption']) {
  return encryption && encryption.type !== 'dataKey' ? encryption.recoveryLocator : undefined;
}

/**
 * Only this invocation's ordinary Home bearer can request the Account's signed history. That includes a request this
 * computer admitted for its own person and gave its keys; a Session's own process never requests it.
 */
function makePredecessorHistoryReader(input: Readonly<{
  credentials: StoredCredentials; serverBaseUrl: string; signal?: AbortSignal; shouldContinue?: () => boolean;
  authorizationHeaders?: Readonly<Record<string, string>>; signingKeyFingerprint: string | null | undefined;
  contentRoot: Uint8Array; rotatedContentKeyFingerprint: string;
}>): ((signal?: AbortSignal) => Promise<RecoverySelectedResealHistory>) | undefined {
  const { token, encryption, credentialProvenance, requesterSessionCredentialScope } = input.credentials;
  const { signingKeyFingerprint } = input;
  const accountId = readAccountIdFromToken(token);
  if (!accountId || !encryption || !signingKeyFingerprint
    || credentialProvenance === 'api_token' || requesterSessionCredentialScope?.requesterSession) return undefined;
  const locator = readRecoveryHistoryLocator(encryption);
  if (!locator) return undefined;
  const authorizationHeaders = input.authorizationHeaders ?? { Authorization: `Bearer ${token}` };
  // The host carries requester metadata on Symbols alongside the HTTP proof.
  const headers = new Headers(Object.entries(authorizationHeaders));
  if (headers.get('authorization') !== `Bearer ${token}` || EXTERNAL_ACTION_HTTP_PROOF_HEADERS_V1.some(name => headers.has(name))) {
    return undefined;
  }
  const requireCurrent = (signal?: AbortSignal) => {
    if (signal?.aborted || input.shouldContinue?.() === false) {
      throw new AccountKvJsonTransportError('account_kv_scope_retired', 'The captured Account storage scope retired');
    }
  };
  return async (signal = input.signal) => {
    requireCurrent(signal);
    const [{ readAuthenticatedHomeServerIdentityId },
      { readCliAccountRecoveryResealHistory }] = await Promise.all([
      import('@/features/authenticatedHomeServerIdentity'), import('@/auth/readCliAccountRecoveryContentHistory'),
    ]);
    const homeId = await readAuthenticatedHomeServerIdentityId({ serverUrl: input.serverBaseUrl,
      resolveAuthorizationHeaders: () => authorizationHeaders, signal });
    requireCurrent(signal);
    if (!homeId) throw new AccountKvJsonTransportError('account_kv_unavailable', 'Account recovery history read failed');
    const history = await readCliAccountRecoveryResealHistory({ homeId, accountId, locator,
      contentRoot: input.contentRoot, signingKeyFingerprint,
      rotatedContentKeyFingerprint: input.rotatedContentKeyFingerprint,
      ...(encryption.type === 'legacy' ? { recoverySecret: encryption.secret } : {}),
      read: async (path, body) => {
        requireCurrent(signal);
        const response = await axios.post(`${input.serverBaseUrl}${path}`, body, {
          headers: authorizationHeaders, signal, validateStatus: () => true,
          timeout: resolveConnectedServicesServerApiTimeoutMs(),
        });
        requireCurrent(signal);
        if (response.status !== 200) throw accountKvHttpFailure(response, 'Account recovery history read failed');
        return response.data;
      },
    });
    try { requireCurrent(signal); }
    catch (error) {
      clearRecoverySelectedResealHistory(history);
      throw error;
    }
    if (!history) throw new AccountKvJsonTransportError('account_kv_unavailable', 'Account recovery history read failed');
    return history;
  };
}

/**
 * A plain Account's Home names no replaced key, so only the keys kept from before the change to plain can prove one.
 * Undefined when they come from before a replacement: those keys open the older content directly.
 */
async function readKeptKeysPredecessorHistory(params: Parameters<typeof resolveCliAccountContentStorageForIdentity>[0]) {
  const { encryption } = params.credentials;
  const locator = readRecoveryHistoryLocator(encryption);
  const { contentRoot } = resolveAccountProofKeys(params.credentials, 'historical');
  if (!params.predecessorHistoryHome || !locator || !contentRoot) return undefined;
  const { deriveAccountXWingDraft11PublicKey } = await import('@happier-dev/protocol/crypto/xWingDraft11');
  return makePredecessorHistoryReader({ ...params, ...params.predecessorHistoryHome,
    serverBaseUrl: params.predecessorHistoryHome.serverBaseUrl.replace(/\/+$/, ''), contentRoot,
    signingKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(locator),
    rotatedContentKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(await deriveAccountXWingDraft11PublicKey(contentRoot)) });
}

/** Prove key custody against the Account identity already admitted by the operation. */
export async function resolveCliAccountContentStorageForIdentity(params: Readonly<{
  currentness: AccountEncryptionIdentity; credentials: StoredCredentials; signal?: AbortSignal; shouldContinue?: () => boolean;
  predecessor?: 'read' | 'exclude';
  includeContentRoot?: true;
  predecessorHistoryHome?: Readonly<{ serverBaseUrl: string; authorizationHeaders?: Readonly<Record<string, string>> }>;
}>) {
  const { currentness } = params;
  const requireCurrent = () => {
    if (params.signal?.aborted || params.shouldContinue?.() === false) {
      throw new AccountKvJsonTransportError('account_kv_scope_retired', 'The captured Account storage scope retired');
    }
  };
  requireCurrent();
  const recipientReadiness = { recipientEnvelopeReadiness: currentness.recipientEnvelopeReadiness };
  const unavailableHistory = { readPredecessorHistory: undefined };
  const writePolicy = { accountScopedWriteV2At: currentness.accountScopedWriteV2At ?? null };
  const admittedWritePolicy = admitAccountWritePolicy({ mode: currentness.mode, ...writePolicy });
  if (currentness.mode === 'plain') {
    const readPredecessorHistory = params.predecessor === 'read' ? await readKeptKeysPredecessorHistory(params) : undefined;
    requireCurrent();
    return { mode: 'plain' as const, material: null, admittedWritePolicy, ...recipientReadiness, readPredecessorHistory };
  }
  const encryption = params.credentials.encryption;
  const crypto = (() => {
    try {
      return resolveCliAccountScopedCryptoMaterial(params.credentials, params.predecessor ?? 'exclude');
    } catch {
      throw new AccountKvJsonTransportError('account_storage_currentness_unavailable', 'Account encryption material is invalid');
    }
  })();
  if (!encryption || !crypto) {
    const message = !encryption && isMachineCliSignIn(params.credentials)
      ? PAIRING_CONTENT_RELINK_REQUIRED_MESSAGE
      : 'Account encryption material is unavailable';
    throw new AccountKvJsonTransportError('account_storage_currentness_unavailable', message);
  }
  const { contentRoot: candidateRoot, ...material } = crypto;
  const activeContentRoot = readAccountE2eeCustody(params.credentials) === 'active' ? candidateRoot : undefined;
  const contentRoot = admittedWritePolicy.writeRule === 'current' ? activeContentRoot : undefined;
  if (currentness.rotatedContentKeyFingerprint) {
    const matches = contentRoot && await isRotatedAccountContentRootV1(contentRoot, currentness.rotatedContentKeyFingerprint);
    requireCurrent();
    if (!contentRoot || !matches) throw new AccountKvJsonTransportError('account_storage_currentness_unavailable', 'Current Account content root is unavailable');
    const admittedMaterial = material.type === 'dataKey' && material.predecessorReadOnly
      ? { ...material, contentRoot } : { type: 'contentRoot' as const, contentRoot };
    const historyHome = params.predecessorHistoryHome;
    const readPredecessorHistory = historyHome && makePredecessorHistoryReader({ ...params, ...historyHome,
      serverBaseUrl: historyHome.serverBaseUrl.replace(/\/+$/, ''), contentRoot, signingKeyFingerprint: currentness.signingKeyFingerprint,
      rotatedContentKeyFingerprint: currentness.rotatedContentKeyFingerprint });
    return { mode: 'e2ee' as const, encryption, material: admittedMaterial, writePolicy, admittedWritePolicy,
      ...recipientReadiness, readPredecessorHistory };
  }
  if (material.type === 'contentRoot' || encryption.type === 'rotatedContent') {
    throw new AccountKvJsonTransportError('account_storage_currentness_unavailable', 'Rotated Account identity is unavailable');
  }
  const snapshot = (() => {
    try {
      return createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee', material,
        ...(encryption.type === 'dataKey' ? { dataKeyPublicKey: encryption.publicKey } : {}) }, deriveCliX25519PublicKey);
    } catch {
      throw new AccountKvJsonTransportError('account_storage_currentness_unavailable', 'Account encryption material is invalid');
    }
  })();
  if (convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(snapshot.contentPublicKeyFingerprint) !== currentness.contentKeyFingerprint) {
    throw new AccountKvJsonTransportError('account_storage_currentness_unavailable', 'Account content-key fingerprint mismatch');
  }
  const admittedContentRoot = params.includeContentRoot ? activeContentRoot : contentRoot;
  return { mode: 'e2ee' as const, encryption,
    material: admittedContentRoot ? { ...material, contentRoot: admittedContentRoot } : material, writePolicy, admittedWritePolicy,
    ...recipientReadiness, ...unavailableHistory };
}

export function createCliAccountKvCipher(
  admitted: Awaited<ReturnType<typeof resolveCliAccountContentStorageContext>>,
  readHistory: AccountScopedPredecessorHistorySource | null | undefined = admitted.readPredecessorHistory,
) {
  return createAccountKvCipher({ mode: admitted.mode, material: admitted.material,
    writePolicy: admitted.admittedWritePolicy,
    readPredecessorHistory: readHistory ?? undefined,
    dataKeyCipher: createSessionDataKeyCipher,
  });
}

const storedItem = z.object({ key: z.string(), value: z.string(), version: z.number().check(z.int(), z.nonnegative()) });
const storedItemPage = z.object({ items: z.array(storedItem) });
const mutationResponseAnswer = answerReader(z.discriminatedUnion('success', [
  z.strictObject({ success: z.literal(true), results: z.array(z.strictObject({ key: z.string(), version: z.number().check(z.int(), z.nonnegative()) })) }),
  z.strictObject({ success: z.literal(false), errors: z.array(z.strictObject({ key: z.string(), error: z.literal('version-mismatch'),
    version: z.number().check(z.int(), z.minimum(-1)), value: z.nullable(z.string()) })) }),
]));

/** Account mode/fingerprint admission and opaque JSON/CAS, shared by CLI domain operations. */
export function createCliAccountKvJsonTransport(params: CliAccountKvJsonTransportParams): ScmReviewedMarksJsonTransport {
  const collection = createCliAccountKvJsonCollectionTransport(params);
  return {
    read: () => collection.read(params.key),
    compareAndSet: async (value, version) => {
      const result = await collection.mutate([{ key: params.key, value, version }]);
      if (result.success) {
        const row = result.results.find(row => row.key === params.key);
        if (!row) throw new AccountKvJsonTransportError('account_kv_unavailable', 'Account KV mutation omitted its result');
        return { success: true, version: row.version };
      }
      const row = result.errors.find(row => row.key === params.key);
      if (!row) throw new AccountKvJsonTransportError('account_kv_unavailable', 'Account KV mutation omitted its conflict');
      return { success: false, value: row.value, version: row.version, ...(row.value === null ? { tombstone: true as const } : {}) };
    },
  };
}

/** The same raw Account namespace and mode admission, including atomic multi-key intents. */
export function createCliAccountKvJsonCollectionTransport(params: Omit<CliAccountKvJsonTransportParams, 'key'>): AccountJsonKvCollectionPort & Readonly<{
  openRow: (row: Readonly<{ key: string; value: string | null; version: number }>) => ReturnType<typeof openAccountKvJsonRow>;
}> {
  const base = (params.serverBaseUrl ?? resolveServerHttpBaseUrl()).replace(/\/+$/, '');
  const check = () => {
    if (params.signal?.aborted || params.shouldContinue?.() === false) throw new AccountKvJsonTransportError('account_kv_scope_retired', 'The captured Account KV scope retired');
  };
  const headers = async (request: AccountKvAuthorizationRequest) => {
    check();
    const value = await params.resolveAuthorizationHeaders(request);
    check();
    if (!value) throw new AccountKvJsonTransportError('not_authenticated', 'Account authorization is unavailable');
    return { ...value, ...buildCurrentAccountStoredContentCompatibilityHttpHeaders() };
  };
  const context = async (usage: 'identity' | 'fresh-authority') => {
    return resolveCliAccountContentStorageContext({ credentials: params.credentials, serverBaseUrl: base,
      authorizationHeaders: await headers({ method: 'GET', path: '/v1/account/encryption/currentness' }),
      signal: params.signal, shouldContinue: params.shouldContinue, usage });
  };
  type Context = Awaited<ReturnType<typeof context>>;
  const mutateEncoded = async (mutations: readonly { key: string; value: string; version: number }[]) => {
    const body = { mutations };
    const response = await axios.post(`${base}/v1/kv`, body,
      { headers: await headers({ method: 'POST', path: '/v1/kv', body }), validateStatus: () => true, ...(params.signal ? { signal: params.signal } : {}) });
    check();
    if (response.status !== 200 && response.status !== 409) throw accountKvHttpFailure(response, 'Account KV mutation failed');
    return mutationResponseAnswer.parse(response.data);
  };
  const openRow = (row: { key: string; value: string | null; version: number }, admitted: Context) => openAccountKvJsonRow({
    row, cipher: createCliAccountKvCipher(admitted, params.readHistory), requireCurrent: check,
  });
  let rowAdmission: Promise<Context> | undefined;
  return {
    openRow: async row => { check(); return openRow(row, await (rowAdmission ??= context('identity'))); },
    read: async key => {
      check();
      const admission = params.readStorage ?? context('identity');
      const path = `/v1/kv/${encodeURIComponent(key)}`;
      const responseRead = headers({ method: 'GET', path }).then(authorizationHeaders =>
        axios.get(`${base}${path}`, { headers: authorizationHeaders, validateStatus: () => true,
          ...(params.signal ? { signal: params.signal } : {}) }));
      // The Home authorizes the opaque read separately. Admit identity before
      // considering its response, including a missing row or transport failure.
      void responseRead.catch(() => {});
      const admitted = await admission;
      const response = await responseRead.catch((error: unknown) => {
        if (readHttpStatus(error) === null && isNetworkConnectionErrorCode(readNormalizedConnectionErrorCode(error))) {
          throw new AccountKvReadUnavailableError();
        }
        throw error;
      });
      check();
      if (response.status === 404) return { value: null, version: -1 };
      if (response.status >= 500 && response.status < 600) throw new AccountKvReadUnavailableError();
      if (response.status !== 200) throw accountKvHttpFailure(response, 'Account KV read failed');
      const item = storedItem.parse(response.data);
      if (item.key !== key) throw new AccountKvJsonTransportError('account_kv_unavailable', 'Account KV read returned another key');
      return await openRow(item, admitted);
    },
    list: async prefix => {
      check(); const admitted = await context('identity');
      const rows: { key: string; value: unknown; version: number }[] = [];
      const seen = new Set<string>();
      let afterKey: string | undefined;
      for (;;) {
        // The HTTP KV owner admits at most 1,000 records per page, not per Account.
        const query = new URLSearchParams({ prefix, limit: '1000', ...(afterKey ? { afterKey } : {}) });
        const path = `/v1/kv?${query}`;
        const response = await axios.get(`${base}${path}`, { headers: await headers({ method: 'GET', path }), validateStatus: () => true,
          ...(params.signal ? { signal: params.signal } : {}) });
        check();
        if (response.status !== 200) throw accountKvHttpFailure(response, 'Account KV list failed');
        const page = storedItemPage.parse(response.data).items;
        for (const row of page) {
          if (!row.key.startsWith(prefix) || seen.has(row.key)) throw new AccountKvJsonTransportError('account_kv_unavailable', 'Account KV list returned invalid membership');
          seen.add(row.key);
          const opened = await openRow(row, admitted);
          if (!opened.tombstone) rows.push({ key: row.key, ...opened });
        }
        if (page.length < 1000) return rows;
        afterKey = page[page.length - 1]!.key;
      }
    },
    mutate: async mutations => {
      check();
      // A held encrypted identity seals without asking again: once the mode or key changed, the Home refuses the row.
      // Readable content cannot be taken back, so without that held identity the Home is asked before it leaves.
      const held = peekObservedAccountEncryptionCurrentness({ token: params.credentials.token, serverBaseUrl: base });
      let admitted = await context(held?.mode === 'e2ee' ? 'identity' : 'fresh-authority');
      // The held identity can go away before it is used; an older answer must not turn this write readable.
      if (held?.mode === 'e2ee' && admitted.mode !== 'e2ee') admitted = await context('fresh-authority');
      const codec = createCliAccountKvCipher(admitted);
      const result = await mutateEncoded(await Promise.all(mutations.map(async row => ({ key: row.key, value: await codec.seal(row.value), version: row.version }))));
      if (result.success) {
        return result;
      }
      if (result.errors.length === 0) throw new AccountKvJsonTransportError('account_kv_unavailable', 'Account KV mutation omitted its conflict');
      return { success: false, errors: await Promise.all(result.errors.map(async row => ({ key: row.key, ...await openRow(row, admitted) }))) };
    },
  };
}
