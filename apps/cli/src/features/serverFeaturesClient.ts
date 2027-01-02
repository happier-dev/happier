import { exchangeAfterHomeReconnect, isHomeReconnectInterruption, type HomeReadConnection } from '@/api/client/retryHomeOperation';
import { readSessionHostHomeFeatures } from './sessionHostHomeFeatures';
import { readRetryLaterHints, type RetryLaterHints } from '@happier-dev/connection-supervisor';
import { CredentialRequestRedirectError, fetchWithCredentialRedirectRefusal } from '@happier-dev/cli-common/homeTarget';
import { isPresentUserApprovalRefusal } from '@happier-dev/cli-common/homeEnrollment';
import type { FeaturesResponse as ServerFeatures } from '@happier-dev/protocol';
import { AsyncTtlCache } from '@happier-dev/protocol/common/asyncTtlCache';
import { armDeadlineTimer } from '@happier-dev/protocol/common/deadlineTimer';
import { FEATURES_RESPONSE_MAX_UTF8_BYTES_V1 } from '@happier-dev/protocol/features/payload/responseLimits';
import { normalizeServerIdentityIdCapability } from '@happier-dev/protocol/features/payload/capabilities/serverIdentityCapabilities';

import { normalizeBaseUrl, withAbortTimeout } from '../diagnostics/httpClient';
import { decodeBoundedJsonResponseBody, decodeBoundedResponseText, parseFeatureResponseJson, parseServerFeatures } from './serverFeaturesParse';
import { createHttpStatusError, isHomeGatewayPageStatus, isHomeRefusalBody, readHomeGatewayPageError, readServerRefusalCode } from '@/api/client/httpStatusError';
import { isNativeHomeTlsErrorCode } from '@/api/client/tlsError';
import { hasSessionStartHomeWaits, isSilentHome, observeCommandHomeWait, resolveHomeAnswerTimeoutMs, withoutSessionStartHomeWaits } from '@/api/client/silentHomeWait';
import { sessionSignInToken } from '@/api/client/sessionSignInToken';
import { fetchWithConfiguredHomeTransport, hasConfiguredHomeCertificateForUrl } from '@/utils/proxy/resolveHomeTransportForUrl';
import { HomeClientCertificateUnavailableError } from '@/server/homeClientCertificateFiles';
import { InvalidHomeProxyConfigurationError } from '@/utils/proxy/resolveProxyForUrl';

export type CliServerFeaturesSnapshot =
  | Readonly<{
      status: 'ready';
      features: ServerFeatures;
      /** Whether the descriptor-bearing projection was authenticated or public/advisory. */
      provenance?: 'authenticated' | 'public';
      /** The exact base URL used by the feature request. */
      observedServerUrl?: string;
    }>
  | Readonly<{ status: 'unsupported'; reason: 'endpoint_missing' | 'invalid_payload'; homeRefused?: true }>
  | Readonly<{
      status: 'error';
      reason: 'network' | 'timeout' | 'response_status';
      httpStatus?: number;
      homeGatewayPage?: true;
      presentUserApprovalRequired?: true;
      /** The Home itself answered so, and not something in front of it. Only with `readHomeRefusal`. */
      homeRefused?: true;
      homeRefusalCode?: string;
      transportCategory?: 'tls_error';
      /** When the server said how long it will be unavailable (Retry-After on a non-OK response). */
      retryLater?: RetryLaterHints;
    }>;

/** Why no Home identified itself. Only a Home that answered without its identity is too old. */
export function readMissingHomeIdentityCause(serverUrl: string, snapshot: CliServerFeaturesSnapshot): 'home_not_selected' | 'home_unreachable' | 'unsupported' {
  if (!serverUrl) return 'home_not_selected';
  return snapshot.status === 'error' ? 'home_unreachable' : 'unsupported';
}

export const OLDER_HOME_CODE = 'home_too_old';
export const OLDER_HOME_MESSAGE = 'This Home is older than this Happier. Update the Home first, then try again.';

/**
 * Every Home since 0.3 declares which stored Account content it accepts. One that names itself and declares nothing
 * is older and unsupported. An unreachable Home, an error or an unreadable answer says nothing about its age.
 */
export function isOlderHome(snapshot: CliServerFeaturesSnapshot): boolean {
  return snapshot.status === 'ready' && Boolean(readServerIdentityIdFromFeaturesSnapshot(snapshot))
    && snapshot.features.capabilities.accountStoredContentCompatibility === undefined;
}

/** Portable Home identity from an existing observation of the exact bound origin.
 * Undefined preserves retryable context custody; null is a ready older Home
 * without this capability, not permission to substitute a local profile id.
 */
export function readServerIdentityIdFromFeaturesSnapshot(snapshot: CliServerFeaturesSnapshot | null | undefined): string | null | undefined {
  return snapshot?.status === 'ready'
    ? normalizeServerIdentityIdCapability(snapshot.features.capabilities.serverIdentity?.serverIdentityId) ?? null
    : undefined;
}

/** The authenticated projection independently binds the Home for recipient verification. */
export function readAuthenticatedServerIdentityIdFromFeaturesSnapshot(snapshot: CliServerFeaturesSnapshot | null | undefined): string | null {
  return snapshot?.status === 'ready' && snapshot.provenance === 'authenticated'
    ? readServerIdentityIdFromFeaturesSnapshot(snapshot) ?? null
    : null;
}

export type FetchServerFeaturesSnapshotParams = Readonly<{
  serverUrl: string;
  /** Home credential requests the exact authenticated descriptor projection. */
  token?: string;
  /** Defaults to authenticated when a token is present, otherwise public. */
  projection?: 'authenticated' | 'public';
  /** Approval callers can consume the named 403 refusal within their pairing deadline. */
  readPresentUserApprovalRefusal?: true;
  /** Read the Home's own refusal. Daemon readiness also reads the gateway's missing-certificate challenge. */
  readHomeRefusal?: true | 'with_missing_client_certificate';
  /** Caller wait budget for shared public reads; request deadline for fresh authenticated observations. */
  timeoutMs?: number;
  signal?: AbortSignal;
  /** Certificate proof stays exact. URL-only discovery can follow same-origin redirects. */
  redirect?: 'error' | 'same-origin';
  /** Injectable system boundary for probes/tests. Custom transports are always observed fresh. */
  fetchImpl?: typeof fetch;
  resolveAuthorizationHeaders?: (request: Readonly<{
    method: 'GET';
    path: string;
  }>) => Readonly<Record<string, string>> | null;
}>;

const READY_TTL_MS = 10 * 60_000;
const TRANSIENT_TTL_MS = 5_000;
const RESPONSE_ERROR_TTL_MS = 30_000;
const UNSUPPORTED_TTL_MS = 60 * 60_000;

const publicCache = new AsyncTtlCache<CliServerFeaturesSnapshot>({
  successTtlMs: READY_TTL_MS,
  errorTtlMs: TRANSIENT_TTL_MS,
});
type RetainedPublicFeaturesEtag = Readonly<{
  etag: string;
  snapshot: Extract<CliServerFeaturesSnapshot, { status: 'ready' }>;
}>;
const publicEtags = new Map<string, RetainedPublicFeaturesEtag>();

function withRetryLater(hints: RetryLaterHints): Readonly<{ retryLater?: RetryLaterHints }> {
  return hints.retryAfterMs === undefined && hints.reason === undefined ? {} : { retryLater: hints };
}

function isEndpointMissing(status: number): boolean {
  return status === 404 || status === 405 || status === 501;
}

export function isServerFeaturesProbeRetryable(snapshot: CliServerFeaturesSnapshot): boolean {
  if (snapshot.status !== 'error') return false;
  if (snapshot.reason === 'network' || snapshot.reason === 'timeout') return true;
  return snapshot.reason === 'response_status' && snapshot.httpStatus !== undefined
    && (snapshot.httpStatus === 408 || snapshot.httpStatus === 429 || snapshot.httpStatus >= 500);
}

/** The failed probe as the connection error it was, for the owner that waits until the Home is back. */
export function readServerFeaturesProbeInterruption(snapshot: CliServerFeaturesSnapshot | undefined): Error | null {
  if (snapshot?.status !== 'error' || snapshot.transportCategory !== undefined) return null;
  const message = 'The Home did not answer what it supports.';
  if (snapshot.reason === 'response_status') {
    return snapshot.httpStatus === undefined ? null
      : createHttpStatusError(snapshot.httpStatus, message, undefined, snapshot.homeRefusalCode, snapshot.retryLater?.reason);
  }
  return Object.assign(new Error(message), { code: snapshot.reason === 'timeout' ? 'ETIMEDOUT' : 'ECONNREFUSED' });
}

export function readServerFeaturesAfterHomeReconnect(
  home: HomeReadConnection | undefined,
  signal: AbortSignal | undefined,
  read: () => Promise<CliServerFeaturesSnapshot>,
): Promise<CliServerFeaturesSnapshot> {
  return exchangeAfterHomeReconnect(home, signal, async () => {
    const snapshot = await read();
    const interruption = home && signal && readServerFeaturesProbeInterruption(snapshot);
    if (interruption && isHomeReconnectInterruption(interruption)) throw interruption;
    return snapshot;
  });
}

function ttlForSnapshot(snapshot: CliServerFeaturesSnapshot): number {
  if (snapshot.status === 'ready') return READY_TTL_MS;
  if (snapshot.status === 'unsupported') return UNSUPPORTED_TTL_MS;
  return snapshot.reason === 'response_status' ? RESPONSE_ERROR_TTL_MS : TRANSIENT_TTL_MS;
}

function retainReadyPublicSnapshot(key: string, snapshot: CliServerFeaturesSnapshot): CliServerFeaturesSnapshot {
  if (!isServerFeaturesProbeRetryable(snapshot)) return snapshot;
  const previous = publicCache.get(key);
  return previous?.kind === 'success' && previous.value.status === 'ready' ? previous.value : snapshot;
}

function writePublicSnapshot(key: string, snapshot: CliServerFeaturesSnapshot): CliServerFeaturesSnapshot {
  const retained = retainReadyPublicSnapshot(key, snapshot);
  publicCache.setSuccess(key, retained, { ttlMs: ttlForSnapshot(snapshot) });
  return retained;
}

async function requestServerFeaturesSnapshot(
  params: FetchServerFeaturesSnapshotParams,
  conditionalPublic?: Readonly<{ key: string; retained: RetainedPublicFeaturesEtag | undefined }>,
): Promise<CliServerFeaturesSnapshot> {
  const token = params.token?.trim();
  const projection = params.projection ?? (token ? 'authenticated' : 'public');
  const authenticatedPath = '/v1/features/authenticated';
  const publicPath = '/v1/features';
  const fetchImpl = params.fetchImpl ?? fetchWithConfiguredHomeTransport;
  const observedServerUrl = normalizeBaseUrl(params.serverUrl);
  params.signal?.throwIfAborted();
  if (isSilentHome(observedServerUrl)) {
    return { status: 'error', reason: hasSessionStartHomeWaits() ? 'network' : 'timeout' };
  }
  const timeoutMs = resolveHomeAnswerTimeoutMs(params.timeoutMs);
  const observation = observeCommandHomeWait(observedServerUrl);
  const observedFetch: typeof fetch = observation ? async (input, init) => {
    const response = await fetchImpl(input, init);
    observation.answered();
    return response;
  } : fetchImpl;

  try {
    return await withAbortTimeout<CliServerFeaturesSnapshot>(timeoutMs, async (signal) => {
      let provenance: 'authenticated' | 'public' = projection;
      const requestPath = projection === 'authenticated' ? authenticatedPath : publicPath;
      const authorizationHeaders = params.resolveAuthorizationHeaders?.({ method: 'GET', path: requestPath });
      if (params.resolveAuthorizationHeaders && !authorizationHeaders) {
        return { status: 'error', reason: 'response_status' };
      }
      const conditionalEtag = projection === 'public' ? conditionalPublic?.retained?.etag : undefined;
      const baseHeaders: Record<string, string> | undefined = authorizationHeaders
        // Signed headers carry a host-local Symbol beside their names; fetch refuses it.
        ? Object.fromEntries(Object.entries(authorizationHeaders))
        : token ? { Authorization: `Bearer ${await sessionSignInToken(token, () => `${observedServerUrl}${requestPath}`)}` } : undefined;
      const requestHeaders = conditionalEtag
        ? { ...(baseHeaders ?? {}), 'If-None-Match': conditionalEtag }
        : baseHeaders;
      let firstResponse: Response | undefined;
      const requestFetch: typeof fetch = params.readHomeRefusal === 'with_missing_client_certificate'
        && projection === 'public' && !token && !params.resolveAuthorizationHeaders
        && observedServerUrl.startsWith('https:')
        ? async (input, init) => {
          const response = await observedFetch(input, init);
          firstResponse ??= response;
          return response;
        }
        : observedFetch;
      let response = await fetchWithCredentialRedirectRefusal(`${observedServerUrl}${requestPath}`, {
        method: 'GET',
        redirect: params.redirect ?? 'manual',
        ...(requestHeaders ? { headers: requestHeaders } : {}),
        signal,
      }, requestFetch);

      if (projection === 'authenticated' && token && !params.resolveAuthorizationHeaders && isEndpointMissing(response.status)) {
        provenance = 'public';
        response = await fetchWithCredentialRedirectRefusal(`${observedServerUrl}${publicPath}`, {
          method: 'GET',
          redirect: params.redirect ?? 'manual',
          signal,
        }, observedFetch);
      }

      if (response.status === 304 && projection === 'public' && conditionalPublic?.retained) {
        const refreshedEtag = response.headers.get('etag')?.trim();
        if (refreshedEtag) {
          publicEtags.set(conditionalPublic.key, {
            etag: refreshedEtag,
            snapshot: conditionalPublic.retained.snapshot,
          });
        }
        return conditionalPublic.retained.snapshot;
      }

      if (!response.ok) {
        const readHomeRefusal = params.readHomeRefusal && response.status < 500;
        const refusalText = readHomeRefusal || isHomeGatewayPageStatus(response.status)
          || (params.readPresentUserApprovalRefusal && provenance === 'authenticated' && response.status === 403)
          ? await decodeBoundedResponseText(
            response.body, response.headers.get('content-length'), FEATURES_RESPONSE_MAX_UTF8_BYTES_V1,
          ).catch(() => null)
          : null;
        signal.throwIfAborted();
        // nginx uses a marked 400 instead of a TLS alert for a missing client certificate.
        // Only the first response identifies the declared Home route.
        if (response === firstResponse && response.status === 400
          && response.headers.get('content-type')?.startsWith('text/html')
          && refusalText?.includes('No required SSL certificate was sent')
          && !hasConfiguredHomeCertificateForUrl(observedServerUrl)) {
          throw new HomeClientCertificateUnavailableError('missing', response.status);
        }
        const refusal = parseFeatureResponseJson(refusalText);
        const homeRefused = readHomeRefusal && isHomeRefusalBody(refusal) ? { homeRefused: true as const } : {};
        const homeRefusalCode = readHomeRefusal ? readServerRefusalCode(refusal) : null;
        const homeGatewayPage = readHomeGatewayPageError(response.status, refusal);
        return isEndpointMissing(response.status)
          ? { status: 'unsupported', reason: 'endpoint_missing', ...homeRefused }
          : {
            status: 'error',
            reason: 'response_status',
            httpStatus: response.status,
            ...homeRefused,
            ...(homeRefusalCode ? { homeRefusalCode } : {}),
            ...(homeGatewayPage ? { homeGatewayPage: true as const } : {}),
            ...(isPresentUserApprovalRefusal(response.status, refusal) ? { presentUserApprovalRequired: true as const } : {}),
            ...withRetryLater(readRetryLaterHints(response.headers)),
          };
      }

      const body = await decodeBoundedJsonResponseBody(response.body, response.headers.get('content-length'), FEATURES_RESPONSE_MAX_UTF8_BYTES_V1);
      const parsed = body === null ? null : parseServerFeatures(body);
      signal.throwIfAborted();
      if (!parsed) return { status: 'unsupported', reason: 'invalid_payload', ...(params.readHomeRefusal && body !== null ? { homeRefused: true as const } : {}) };

      const ready: Extract<CliServerFeaturesSnapshot, { status: 'ready' }> = { status: 'ready', features: parsed, provenance, observedServerUrl };
      if (conditionalPublic && projection === 'public') {
        const responseEtag = response.headers.get('etag')?.trim();
        if (responseEtag) publicEtags.set(conditionalPublic.key, { etag: responseEtag, snapshot: ready });
        else publicEtags.delete(conditionalPublic.key);
      }
      return ready;
    }, params.signal);
  } catch (error) {
    if (params.signal?.aborted) params.signal.throwIfAborted();
    if (error instanceof CredentialRequestRedirectError) throw error;
    if (error instanceof HomeClientCertificateUnavailableError || error instanceof InvalidHomeProxyConfigurationError) throw error;
    const isTimeout = error instanceof Error && error.name === 'AbortError';
    if (isTimeout) observation?.timedOut(timeoutMs);
    const cause = error instanceof Error ? error.cause : undefined;
    const code = cause && typeof cause === 'object' && 'code' in cause ? cause.code
      : error && typeof error === 'object' && 'code' in error ? error.code : undefined;
    return { status: 'error', reason: isTimeout ? 'timeout' : 'network',
      ...(typeof code === 'string' && isNativeHomeTlsErrorCode(code, params.serverUrl.startsWith('https:'))
        ? { transportCategory: 'tls_error' as const } : {}) };
  }
}

async function readSharedPublicSnapshot(
  key: string,
  params: Pick<FetchServerFeaturesSnapshotParams, 'timeoutMs' | 'signal'>,
): Promise<CliServerFeaturesSnapshot> {
  params.signal?.throwIfAborted();
  const startup = hasSessionStartHomeWaits();
  if (startup && isSilentHome(key)) return retainReadyPublicSnapshot(key, { status: 'error', reason: 'network' });
  const waitBudgetMs = startup ? resolveHomeAnswerTimeoutMs(params.timeoutMs) : params.timeoutMs;
  const observation = startup ? observeCommandHomeWait(key) : undefined;
  const waitController = typeof waitBudgetMs === 'number' && Number.isFinite(waitBudgetMs) && waitBudgetMs > 0
    ? new AbortController()
    : undefined;
  const signal = waitController
    ? params.signal ? AbortSignal.any([params.signal, waitController.signal]) : waitController.signal
    : params.signal;
  const cancelDeadline = waitController && typeof waitBudgetMs === 'number'
    ? armDeadlineTimer(Date.now() + waitBudgetMs, () => waitController.abort(), { unref: true })
    : undefined;
  try {
    return await publicCache.runDedupe(key, async (context) => {
      const snapshot = await withoutSessionStartHomeWaits(() => requestServerFeaturesSnapshot(
        { serverUrl: key, signal: context.signal },
        { key, retained: publicEtags.get(key) },
      ));
      if (snapshot.status !== 'ready' && !isServerFeaturesProbeRetryable(snapshot)) {
        publicEtags.delete(key);
      }
      return context.isCurrent() ? writePublicSnapshot(key, snapshot) : snapshot;
    }, { signal });
  } catch (error) {
    if (params.signal?.aborted) params.signal.throwIfAborted();
    if (waitController?.signal.aborted) {
      if (observation?.timedOut(waitBudgetMs)) {
        return retainReadyPublicSnapshot(key, { status: 'error', reason: 'network' });
      }
      return { status: 'error', reason: 'timeout' };
    }
    throw error;
  } finally {
    cancelDeadline?.();
  }
}

/**
 * Reusable feature-snapshot read. Public observations share a process-local TTL cache and in-flight
 * request. Authenticated or request-signed observations remain fresh because their result depends
 * on credential authority that must never be retained as a cache key.
 */
export async function fetchServerFeaturesSnapshot(
  params: FetchServerFeaturesSnapshotParams,
): Promise<CliServerFeaturesSnapshot> {
  if (
    params.token?.trim()
    || params.resolveAuthorizationHeaders
    || params.fetchImpl
    || params.redirect
    || params.projection === 'authenticated'
  ) {
    return await requestServerFeaturesSnapshot(params);
  }

  params.signal?.throwIfAborted();
  const held = readSessionHostHomeFeatures(params.serverUrl);
  if (held) return held;
  const key = normalizeBaseUrl(params.serverUrl);
  const cached = publicCache.get(key);
  if (cached?.kind === 'success' && publicCache.isFresh(cached)) return cached.value;
  return await readSharedPublicSnapshot(key, params);
}

/** Force a fresh observation while updating the reusable public snapshot when applicable. */
export async function refreshServerFeaturesSnapshot(
  params: FetchServerFeaturesSnapshotParams,
): Promise<CliServerFeaturesSnapshot> {
  if (
    params.token?.trim()
    || params.resolveAuthorizationHeaders
    || params.fetchImpl
    || params.redirect
    || params.projection === 'authenticated'
  ) {
    return await requestServerFeaturesSnapshot(params);
  }

  const key = normalizeBaseUrl(params.serverUrl);
  return await readSharedPublicSnapshot(key, params);
}

/** Explicit fresh transactional observation for enrollment, authentication, and diagnostics. */
export async function observeServerFeaturesSnapshot(
  params: FetchServerFeaturesSnapshotParams,
): Promise<CliServerFeaturesSnapshot> {
  return await requestServerFeaturesSnapshot(params);
}

export function resetServerFeaturesClientForTests(): void {
  publicCache.clear();
  publicEtags.clear();
}
