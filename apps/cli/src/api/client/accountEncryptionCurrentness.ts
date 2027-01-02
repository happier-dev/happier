import { createHash } from 'node:crypto';
import axios from '@/api/client/credentialAxios';
import { CredentialRequestRedirectError } from '@happier-dev/cli-common/homeTarget';
import { isPresentUserApprovalRefusal } from '@happier-dev/cli-common/homeEnrollment';
import {
  ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1,
  ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1,
  accountEncryptionCurrentnessAnswer,
  AccountEncryptionCurrentnessErrorResponseSchema,
} from '@happier-dev/protocol/account/encryptionMode';
import type { AccountEncryptionCurrentnessResponse, AccountEncryptionCurrentnessErrorResponse } from '@happier-dev/protocol/account/encryptionMode';

import { buildCurrentAccountStoredContentCompatibilityHttpHeaders } from '@/api/clientCompatibility/cliClientCompatibility';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { fetchServerFeaturesSnapshot, isOlderHome, OLDER_HOME_CODE, OLDER_HOME_MESSAGE } from '@/features/serverFeaturesClient';
import { configuration } from '@/configuration';
import { readStoredCredentials, type AccountE2eeCustodyHolder } from '@/persistence';
import { ConfiguredHomeGatewayRefusal } from '@/server/homeClientCertificateFiles';
import { resolveServerProfileHomeIdentityId } from '@/server/serverProfiles';
import { resolveConnectedServicesServerApiTimeoutMs } from './connectedServicesServerApiTimeout';
import { createHttpStatusError, readHomeGatewayPageError, readServerRefusalCode } from './httpStatusError';
import { SignedHomeAuthorizationHttpError } from './homeAuthorizationHttpFailure';
import { resolveServerHttpBaseUrl } from './serverHttpBaseUrl';
import { carryServerRetryAfter, classifyServerEndpointError } from './classifyServerEndpointError';
import { readWithCommandHomeWait } from './silentHomeWait';
import { admitCliReportedAccountMode, reactivateKeptAccountKeys } from './accountModeAdmission';
import { invalidateAccountEncryptionCurrentnessAttempt, observeFreshAccountEncryptionCurrentnessInAttempt } from './accountEncryptionCurrentnessAttempt';
import { requestOriginHeaders } from './requestOrigin';
import type { RequestOriginDeclaration } from '@happier-dev/protocol/telemetryRequestOrigin';
import { ExternalActionHttpErrorSchema, projectExternalActionHttpFailureV1 } from '@happier-dev/protocol/actions/externalActionHttpError';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';

const CURRENTNESS_ORIGIN = {
  owner: 'account-encryption', purpose: 'read-currentness',
  callSite: 'api/client/accountEncryptionCurrentness.ts#fetchAccountEncryptionCurrentnessFromServer',
} satisfies RequestOriginDeclaration;

export class AccountEncryptionCurrentnessUnavailableError extends Error {
  readonly code = 'account_encryption_currentness_unavailable' as const;
  readonly presentUserApprovalRequired?: true;

  constructor(
    message = 'Account encryption currentness is unavailable',
    readonly recipientEnvelopeReadiness?: AccountEncryptionCurrentnessErrorResponse['recipientEnvelopeReadiness'],
    options?: ErrorOptions & Readonly<{ presentUserApprovalRequired?: true; refusal?: ActionExecuteFailure }>,
  ) {
    // Keep the observation phase and original transport cause together.
    // A failed read does not establish that the Home is offline.
    super(message, options);
    this.name = 'AccountEncryptionCurrentnessUnavailableError';
    if (options?.presentUserApprovalRequired) this.presentUserApprovalRequired = true;
    // Home's typed refusal is the read's result: Action executors return it unchanged.
    if (options?.refusal) Object.assign(this, options.refusal);
  }
}

/** A failed Home observation does not establish missing or mismatched Account material. */
export function isRetryableAccountEncryptionCurrentnessError(error: unknown): boolean {
  return error instanceof AccountEncryptionCurrentnessUnavailableError
    && classifyServerEndpointError(error).retryable;
}

export function isAccountEncryptionCurrentnessRouteAbsent(error: unknown): boolean {
  return error instanceof AccountEncryptionCurrentnessUnavailableError
    && classifyServerEndpointError(error, { featureAbsentStatusCodes: [404] }).kind === 'unsupported';
}

type AccountEncryptionCurrentnessRead = Readonly<{
  token: string;
  /** The in-hand credential behind `token`; without it custody is read for the bearer. */
  credentials?: AccountE2eeCustodyHolder;
  authorizationHeaders?: Readonly<Record<string, string>>;
  requestOrigin?: RequestOriginDeclaration;
  /** Provisioning checks readiness without binding retained historical material. */
  allowCredentialRecovery?: boolean;
  request?: () => Promise<Readonly<{ status: number; data: unknown }>>;
  serverBaseUrl?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}>;

export async function fetchAccountEncryptionCurrentness(params: AccountEncryptionCurrentnessRead): Promise<AccountEncryptionCurrentnessResponse> {
  // Writes and seals: exact witnesses include the Account-wide cursor. Identity
  // observations cannot supply it: a claim advances that cursor before its
  // socket wake. Read-only consumers use `readAccountEncryptionCurrentnessForRead`.
  return await fetchAccountEncryptionCurrentnessFromServer(params);
}

type AccountEncryptionCurrentnessPath =
  | typeof ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1
  | typeof ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1;

type AccountEncryptionCurrentnessHttpResponse = Readonly<{
  status: number;
  data: unknown;
  headers?: unknown;
}>;

type ConditionalCurrentnessCacheEntry = Readonly<{
  etag: string;
  value: AccountEncryptionCurrentnessResponse;
}>;

type InFlightCurrentnessEntry = {
  promise: Promise<AccountEncryptionCurrentnessResponse>;
  controller: AbortController;
  waiters: number;
};

const conditionalCurrentnessCache = new Map<string, ConditionalCurrentnessCacheEntry>();
const inFlightCurrentnessReads = new Map<string, InFlightCurrentnessEntry>();

export function resetAccountEncryptionCurrentnessHttpCacheForTests(): void {
  conditionalCurrentnessCache.clear();
  inFlightCurrentnessReads.clear();
}

function hashCurrentnessToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

function resolveCurrentnessCacheKey(
  serverBaseUrl: string,
  bearerToken: string,
  path: AccountEncryptionCurrentnessPath,
): string {
  return `${serverBaseUrl}\0${hashCurrentnessToken(bearerToken)}\0${path}`;
}

export function readPlainBearerToken(headers: Readonly<Record<string, string>>): string | null {
  let authorization: string | null = null;
  for (const [key, value] of Object.entries(headers)) {
    const lower = key.toLowerCase();
    if (lower === 'authorization') {
      authorization = value;
      continue;
    }
    if (
      lower !== 'accept'
      && lower !== 'content-type'
      && lower !== 'x-happier-account-stored-content-compatibility'
    ) {
      return null;
    }
  }
  if (!authorization) return null;
  const match = /^Bearer\s+(\S+)$/i.exec(authorization.trim());
  return match?.[1] ?? null;
}

function readEtagHeader(headers: unknown): string | null {
  if (!headers || typeof headers !== 'object') return null;
  const record = headers as Record<string, unknown>;
  const raw = record.etag ?? record.ETag;
  if (typeof raw === 'string' && raw.trim().length > 0) return raw.trim();
  if (Array.isArray(raw) && typeof raw[0] === 'string' && raw[0].trim().length > 0) return raw[0].trim();
  return null;
}

function awaitWithAbortSignal<T>(
  entry: { promise: Promise<T>; controller: AbortController; waiters: number },
  signal?: AbortSignal,
): Promise<T> {
  if (!signal) {
    entry.waiters += 1;
    return entry.promise.finally(() => {
      entry.waiters = Math.max(0, entry.waiters - 1);
    });
  }
  if (signal.aborted) {
    return Promise.reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
  }
  entry.waiters += 1;
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const finish = () => {
      if (settled) return false;
      settled = true;
      signal.removeEventListener('abort', onAbort);
      entry.waiters = Math.max(0, entry.waiters - 1);
      return true;
    };
    const onAbort = () => {
      if (!finish()) return;
      if (entry.waiters === 0) entry.controller.abort(signal.reason);
      reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    entry.promise.then(
      value => { if (finish()) resolve(value); },
      error => { if (finish()) reject(error); },
    );
  });
}

/** The observation's initial/unknown/reconnect read; never consult its own pending fact. */
export async function fetchAccountEncryptionCurrentnessFromServer(params: AccountEncryptionCurrentnessRead): Promise<AccountEncryptionCurrentnessResponse> {
  const serverBaseUrl = (params.serverBaseUrl ?? resolveServerHttpBaseUrl())
    .replace(/\/+$/, '');
  const canCoalesce = !params.request && !params.authorizationHeaders && params.timeoutMs === undefined;
  const attemptKey = {
    token: params.token,
    authorizationHeaders: params.authorizationHeaders,
    serverBaseUrl,
    allowCredentialRecovery: params.allowCredentialRecovery,
  };
  const admit = async (parsed: AccountEncryptionCurrentnessResponse) => {
    await admitCliReportedAccountMode(parsed.mode, params.credentials ?? { token: params.token },
      { token: params.token, serverBaseUrl, encryptionOffStatement: parsed.encryptionOffStatement });
    if (params.credentials?.accountE2eeCustody === 'historical') await reactivateKeptAccountKeys(parsed, params.token);
    observeFreshAccountEncryptionCurrentnessInAttempt(attemptKey, parsed);
    return parsed;
  };
  try {
    if (canCoalesce) {
      params.signal?.throwIfAborted();
      const key = `${serverBaseUrl}\0${hashCurrentnessToken(params.token)}\0${params.allowCredentialRecovery === false ? '0' : '1'}`;
      let entry = inFlightCurrentnessReads.get(key);
      if (!entry || entry.controller.signal.aborted) {
        const controller = new AbortController();
        const promise = fetchAccountEncryptionCurrentnessFromServerUncoalesced({
          token: params.token,
          allowCredentialRecovery: params.allowCredentialRecovery,
          requestOrigin: params.requestOrigin,
          serverBaseUrl,
          signal: controller.signal,
        }).finally(() => {
          if (inFlightCurrentnessReads.get(key) === entry) {
            inFlightCurrentnessReads.delete(key);
          }
        });
        entry = { promise, controller, waiters: 0 };
        inFlightCurrentnessReads.set(key, entry);
      }
      return await admit(structuredClone(await awaitWithAbortSignal(entry, params.signal)));
    }
    return await admit(await fetchAccountEncryptionCurrentnessFromServerUncoalesced({ ...params, serverBaseUrl }));
  } catch (error) {
    invalidateAccountEncryptionCurrentnessAttempt(attemptKey);
    throw error;
  }
}

type ConditionalCurrentnessRequestResult =
  | Readonly<{ kind: 'cached'; value: AccountEncryptionCurrentnessResponse }>
  | Readonly<{
    kind: 'response';
    response: AccountEncryptionCurrentnessHttpResponse;
    cacheKey: string | null;
    sendUnconditional: () => Promise<AccountEncryptionCurrentnessHttpResponse>;
  }>;

async function performConditionalCurrentnessGet(params: Readonly<{
  serverBaseUrl: string;
  path: AccountEncryptionCurrentnessPath;
  headers: Readonly<Record<string, string>>;
  request?: () => Promise<AccountEncryptionCurrentnessHttpResponse>;
  timeoutMs?: number;
  signal?: AbortSignal;
  cacheBearerToken: string | null;
  beforeRequest?: () => void;
}>): Promise<ConditionalCurrentnessRequestResult> {
  const cacheKey = params.cacheBearerToken
    ? resolveCurrentnessCacheKey(params.serverBaseUrl, params.cacheBearerToken, params.path)
    : null;
  const cached = cacheKey ? conditionalCurrentnessCache.get(cacheKey) : undefined;
  const send = async (ifNoneMatch?: string): Promise<AccountEncryptionCurrentnessHttpResponse> => {
    if (params.request) return await params.request();
    return await readWithCommandHomeWait(params.serverBaseUrl, params, timeout => {
      params.beforeRequest?.();
      return axios.get(`${params.serverBaseUrl}${params.path}`, {
        headers: ifNoneMatch ? { ...params.headers, 'If-None-Match': ifNoneMatch } : params.headers,
        ...(timeout !== undefined ? { timeout } : {}),
        validateStatus: () => true,
        ...(params.signal ? { signal: params.signal } : {}),
      });
    });
  };
  let response: AccountEncryptionCurrentnessHttpResponse;
  try {
    response = await send(cached?.etag);
    if (response.status === 304) {
      if (cached && cacheKey && conditionalCurrentnessCache.get(cacheKey)?.etag === cached.etag) {
        const refreshedEtag = readEtagHeader(response.headers);
        if (refreshedEtag && refreshedEtag !== cached.etag) {
          conditionalCurrentnessCache.set(cacheKey, { etag: refreshedEtag, value: cached.value });
        }
        return { kind: 'cached', value: structuredClone(cached.value) };
      }
      if (cached && cacheKey) {
        conditionalCurrentnessCache.delete(cacheKey);
        response = await send(undefined);
      }
    }
  } catch (error) {
    if (error instanceof CredentialRequestRedirectError || error instanceof SignedHomeAuthorizationHttpError
        || error instanceof ConfiguredHomeGatewayRefusal) throw error;
    if (params.signal?.aborted) throw error;
    const { readHomeTransportFailure } = await import('./homeTransportFailureMessage');
    const failure = readHomeTransportFailure(error, params.serverBaseUrl);
    throw new AccountEncryptionCurrentnessUnavailableError(failure?.message, undefined, { cause: error });
  }
  if (cacheKey && (response.status === 400 || response.status === 401 || response.status === 403 || response.status === 404)) {
    conditionalCurrentnessCache.delete(cacheKey);
  }
  return { kind: 'response', response, cacheKey, sendUnconditional: () => send(undefined) };
}

async function parseAndCacheCurrentnessResponse(
  response: AccountEncryptionCurrentnessHttpResponse,
  cacheKey: string | null,
  home: Readonly<{ serverBaseUrl: string; bearerToken: string | null; signal?: AbortSignal }>,
): Promise<AccountEncryptionCurrentnessResponse> {
  if (cacheKey && (response.status === 400 || response.status === 401 || response.status === 403 || response.status === 404)) {
    conditionalCurrentnessCache.delete(cacheKey);
  }
  let parsed: AccountEncryptionCurrentnessResponse;
  try {
    parsed = parseAccountEncryptionCurrentnessResponse(response);
  } catch (error) {
    if (cacheKey && response.status === 200) {
      conditionalCurrentnessCache.delete(cacheKey);
    }
    if (response.status !== 404 || !(error instanceof AccountEncryptionCurrentnessUnavailableError)) throw error;

    // Route-bound credentials cannot be reused for a feature read. Observe the public projection in that case.
    const snapshot = await fetchServerFeaturesSnapshot({
      serverUrl: home.serverBaseUrl,
      ...(home.bearerToken ? { token: home.bearerToken } : {}),
      ...(home.signal ? { signal: home.signal } : {}),
    }).catch(() => null);
    home.signal?.throwIfAborted();
    if (!snapshot || !isOlderHome(snapshot)) throw error;

    // The underlying 404 still drives predecessor fallbacks such as ordinary transcript reads.
    throw new AccountEncryptionCurrentnessUnavailableError(OLDER_HOME_MESSAGE, undefined, {
      cause: error.cause,
      refusal: { ok: false, errorCode: OLDER_HOME_CODE, error: OLDER_HOME_MESSAGE, effectAttempted: false },
    });
  }
  if (cacheKey) {
    const etag = readEtagHeader(response.headers);
    if (etag) {
      conditionalCurrentnessCache.set(cacheKey, { etag, value: structuredClone(parsed) });
    } else {
      conditionalCurrentnessCache.delete(cacheKey);
    }
  }
  return parsed;
}

/** Canonical conditional-GET reader for `/v1/account/encryption/currentness?recipient=seal`. */
export async function fetchAccountSealEncryptionCurrentness(params: Readonly<{
  token?: string;
  authorizationHeaders?: Readonly<Record<string, string>>;
  serverBaseUrl?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  beforeRequest?: () => void;
}>): Promise<AccountEncryptionCurrentnessResponse> {
  const serverBaseUrl = (params.serverBaseUrl ?? resolveServerHttpBaseUrl()).replace(/\/+$/, '');
  const headers: Readonly<Record<string, string>> = params.authorizationHeaders
    ?? { Authorization: `Bearer ${params.token ?? ''}` };
  const cacheBearerToken = params.authorizationHeaders
    ? readPlainBearerToken(params.authorizationHeaders)
    : (params.token && params.token.trim().length > 0 ? params.token : null);
  const result = await performConditionalCurrentnessGet({
    serverBaseUrl,
    path: ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1,
    headers,
    timeoutMs: params.timeoutMs,
    signal: params.signal,
    cacheBearerToken,
    beforeRequest: params.beforeRequest,
  });
  if (result.kind === 'cached') {
    return result.value;
  }
  try {
    return await parseAndCacheCurrentnessResponse(result.response, result.cacheKey, {
      serverBaseUrl, bearerToken: cacheBearerToken, signal: params.signal,
    });
  } catch (error) {
    if (params.beforeRequest && error instanceof AccountEncryptionCurrentnessUnavailableError && error.cause instanceof Error) {
      carryServerRetryAfter(error.cause, { headers: result.response.headers });
    }
    throw error;
  }
}

async function fetchAccountEncryptionCurrentnessFromServerUncoalesced(
  params: AccountEncryptionCurrentnessRead & Readonly<{ serverBaseUrl: string }>,
): Promise<AccountEncryptionCurrentnessResponse> {
  const { serverBaseUrl } = params;
  const headers: Readonly<Record<string, string>> = {
    ...(params.authorizationHeaders ?? {
      ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(),
      Authorization: `Bearer ${params.token}`,
    }),
    ...requestOriginHeaders(params.requestOrigin ?? CURRENTNESS_ORIGIN),
  };
  const cacheBearerToken = !params.request
    ? (params.authorizationHeaders
      ? readPlainBearerToken(params.authorizationHeaders)
      : (params.token.trim().length > 0 ? params.token : null))
    : null;
  const first = await performConditionalCurrentnessGet({
    serverBaseUrl,
    path: ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1,
    headers,
    request: params.request,
    timeoutMs: params.timeoutMs ?? resolveConnectedServicesServerApiTimeoutMs(),
    signal: params.signal,
    cacheBearerToken,
  });
  if (first.kind === 'cached') {
    return first.value;
  }
  let response = first.response;
  const legacyReadiness = response.status === 400
    ? AccountEncryptionCurrentnessErrorResponseSchema.safeParse(response.data)
    : null;
  const suppliedAuthorization = params.authorizationHeaders
    ? Object.entries(params.authorizationHeaders).find(([key]) => key.toLowerCase() === 'authorization')?.[1]
    : null;
  if (
    params.allowCredentialRecovery !== false
    && legacyReadiness?.success
    && legacyReadiness.data.recipientEnvelopeReadiness.reason === 'encryption_setup_required'
    && (!params.authorizationHeaders || suppliedAuthorization === `Bearer ${params.token}`)
  ) {
    const stored = await readStoredCredentials().catch(() => null);
    const expectedAccountId = readAccountIdFromToken(params.token);
    if (
      stored?.token === params.token
      && stored.credentialProvenance === 'stored_session'
      && stored.encryption?.type === 'legacy'
      && expectedAccountId
    ) {
      try {
        const snapshot = await fetchServerFeaturesSnapshot({
          serverUrl: serverBaseUrl,
          token: params.token,
          ...(params.signal ? { signal: params.signal } : {}),
        });
        // The Home this computer saved with its sign-in counts before the one the address now names.
        const serverIdentityId = await resolveServerProfileHomeIdentityId(configuration.activeServerId)
          ?? (snapshot.status === 'ready' ? snapshot.features.capabilities.serverIdentity.serverIdentityId?.trim() : null);
        if (serverIdentityId) {
          const { authenticateExistingAccountWithLegacySecret } = await import('@/cli/commands/auth/nativeEmail');
          // The Home's expectedAccountId branch requires an already-bound key;
          // this existing-Account proof repairs the missing binding, then we
          // compare its issued Account with the stored bearer's subject.
          const repairedToken = await authenticateExistingAccountWithLegacySecret({
            secret: stored.encryption.secret,
            serverApiUrl: serverBaseUrl,
            serverIdentityId,
            ...(params.signal ? { signal: params.signal } : {}),
          });
          if (readAccountIdFromToken(repairedToken) !== expectedAccountId) {
            throw new Error('Recovered Account does not match the stored bearer');
          }
          response = await first.sendUnconditional();
        }
      } catch (error) {
        if (error instanceof CredentialRequestRedirectError) throw error;
        params.signal?.throwIfAborted();
        // Preserve the original typed recovery result when proof cannot be completed.
      }
    }
  }
  return await parseAndCacheCurrentnessResponse(response, first.cacheKey, {
    serverBaseUrl, bearerToken: cacheBearerToken, signal: params.signal,
  });
}

/** Decode the Home response for readers that already carry write admission and their own transport. */
export function parseAccountEncryptionCurrentnessResponse(response: Readonly<{ status: number; data: unknown }>): AccountEncryptionCurrentnessResponse {
  if (response.status !== 200) {
    const parsedError = response.status === 400
      ? AccountEncryptionCurrentnessErrorResponseSchema.safeParse(response.data)
      : null;
    const message = `Account encryption currentness is unavailable (${response.status})`;
    const refusal = response.status === 401 || response.status === 403
      ? ExternalActionHttpErrorSchema.safeParse(response.data) : null;
    throw new AccountEncryptionCurrentnessUnavailableError(
      message,
      parsedError?.success ? parsedError.data.recipientEnvelopeReadiness : undefined,
      // `validateStatus` suppresses Axios' own rejection, so carry the status
      // on the canonical minimal Axios-like error the status policies read.
      { cause: readHomeGatewayPageError(response.status, response.data) ?? createHttpStatusError(response.status, message, undefined, readServerRefusalCode(response.data)),
        ...(isPresentUserApprovalRefusal(response.status, response.data) ? { presentUserApprovalRequired: true as const } : {}),
        ...(refusal?.success ? { refusal: { effectAttempted: false, ...projectExternalActionHttpFailureV1(refusal.data) } } : {}) },
    );
  }
  const parsed = accountEncryptionCurrentnessAnswer.safeParse(
    response.data,
  );
  if (!parsed.success) {
    throw new AccountEncryptionCurrentnessUnavailableError(
      'Account encryption currentness response is invalid',
    );
  }
  return parsed.data;
}
