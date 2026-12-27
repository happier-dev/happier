import { isAuthenticationStatus } from '@/api/client/httpStatusError';
import { buildCurrentAccountStoredContentCompatibilityHttpHeaders } from '@/api/clientCompatibility/cliClientCompatibility';
import { CredentialRequestRedirectError, fetchWithCredentialRedirectRefusal } from '@happier-dev/cli-common/homeTarget';
import { fetchWithConfiguredHomeTransport } from '@/utils/proxy/resolveHomeTransportForUrl';
import { isPresentUserApprovalRefusal } from '@happier-dev/cli-common/homeEnrollment';
import { SavedHttpHomeUnavailableError } from '@/api/client/savedHttpHomeAnswer';
import { createLoopbackReadinessProbe, HOME_IDENTITY_MISMATCH_FAILURE_CODE } from '@/api/connection/createLoopbackReadinessProbe';
import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { withAbortTimeout } from '@/diagnostics/httpClient';
import { observeServerFeaturesSnapshot } from '@/features/serverFeaturesClient';
import { HomeClientCertificateUnavailableError } from '@/server/homeClientCertificateFiles';
import { resolveCurrentCliHomeTarget } from '@/server/homeTarget';
import { InvalidHomeProxyConfigurationError } from '@/utils/proxy/resolveProxyForUrl';

import type { HomeEnrollmentCarrierFailure } from '@happier-dev/protocol/ssh/commandFailure';

import { readRestrictedMachineCredentialScope } from './restrictedMachineCredentialScope';
import {
  TerminalAuthEnrollmentVerificationError,
  verifyTerminalAuthEnrollmentRuntime,
  type TerminalAuthEnrollmentRuntime,
  type TerminalAuthEnrollmentVerificationErrorCode,
} from './terminalAuthEnrollmentClient';
import { acquireTerminalAuthEnrollmentRuntime } from './terminalAuthEnrollmentRuntime';

/**
 * Closed, content-free validation reasons. Nothing from a response body or an
 * error's text passes through: an unrecognized cause maps to a fixed value.
 */
export type StoredTokenValidationReason =
  | HomeEnrollmentCarrierFailure['reason']
  | TerminalAuthEnrollmentVerificationErrorCode
  | 'missing-token'
  | 'missing-server-url'
  | 'invalid-profile-response'
  | 'present_user_required'
  | 'not_authenticated'
  | 'http_error'
  | 'timeout'
  | 'request_error';

export type ActiveServerStoredTokenValidationResult = Readonly<
  /** `accountLabel`: a readable name for the validated account (username, else display name), never an email. */
  | { state: 'valid'; httpStatus: number; accountId: string; accountLabel?: string | null }
  | { state: 'invalid'; httpStatus: number; reasonCode: StoredTokenValidationReason }
  | { state: 'unknown'; httpStatus: number | null; reasonCode: StoredTokenValidationReason }
>;

type StoredAuthTokenValidationParams = Readonly<{
  token: string;
  baseUrl: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  signal?: AbortSignal;
}>;

function readTrimmedString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/** Username, else the display name, else null. The profile's email is never used as a label. */
function readAccountProfileLabel(body: unknown): string | null {
  const profile = (body ?? {}) as { username?: unknown; firstName?: unknown; lastName?: unknown };
  const username = readTrimmedString(profile.username);
  if (username) return username;
  const displayName = [readTrimmedString(profile.firstName), readTrimmedString(profile.lastName)]
    .filter(Boolean)
    .join(' ');
  return displayName || null;
}

function readRequestFailureReason(error: unknown): StoredTokenValidationReason {
  if (error instanceof SavedHttpHomeUnavailableError && error.readiness.status === 'server_unreachable'
    && error.readiness.failure?.code === HOME_IDENTITY_MISMATCH_FAILURE_CODE) return 'identity_mismatch';
  return error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError') ? 'timeout' : 'request_error';
}

async function readJsonBody(response: Response): Promise<unknown> {
  const text = await response.text();
  if (!text) {
    return null;
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

/** A Restricted computer may read neither the profile nor the authenticated features. Its own Machine proves its sign-in, as for its daemon. */
async function validateRestrictedMachineToken(
  params: StoredAuthTokenValidationParams,
): Promise<ActiveServerStoredTokenValidationResult> {
  const readiness = await withAbortTimeout(params.timeoutMs ?? 5_000,
    signal => createLoopbackReadinessProbe({ serverUrl: params.baseUrl, token: params.token, signal })(), params.signal);
  const accountId = readAccountIdFromToken(params.token);
  if (readiness.status === 'ready' && accountId) return { state: 'valid', httpStatus: 200, accountId, accountLabel: null };
  const httpStatus = 'statusCode' in readiness ? readiness.statusCode ?? null : null;
  return httpStatus !== null && readiness.status === 'auth_failed'
    ? { state: 'invalid', httpStatus, reasonCode: 'not_authenticated' }
    : { state: 'unknown', httpStatus, reasonCode: readiness.status === 'auth_failed' ? 'identity_mismatch' : 'request_error' };
}

export async function validateStoredAuthTokenAgainstServer(
  params: StoredAuthTokenValidationParams,
): Promise<ActiveServerStoredTokenValidationResult> {
  params.signal?.throwIfAborted();
  const trimmedToken = String(params.token ?? '').trim();
  if (!trimmedToken) {
    return { state: 'invalid', httpStatus: 401, reasonCode: 'missing-token' };
  }
  const baseUrl = String(params.baseUrl ?? '').trim().replace(/\/+$/, '');
  if (!baseUrl) {
    return { state: 'unknown', httpStatus: null, reasonCode: 'missing-server-url' };
  }
  const fetchImpl = params.fetchImpl ?? fetchWithConfiguredHomeTransport;
  try {
    if (readRestrictedMachineCredentialScope(trimmedToken) !== undefined) {
      return await validateRestrictedMachineToken({ ...params, token: trimmedToken, baseUrl });
    }
    // The body belongs to the same exchange, so its read stays inside this request's deadline.
    const { response, body } = await withAbortTimeout(
      params.timeoutMs ?? 5_000,
      async (requestSignal) => {
        const response = await fetchWithCredentialRedirectRefusal(`${baseUrl}/v1/account/profile?projection=self`, {
          method: 'GET',
          headers: {
            ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(),
            Authorization: `Bearer ${trimmedToken}`,
            'Content-Type': 'application/json',
          },
          signal: requestSignal,
        }, fetchImpl);
        return { response, body: await readJsonBody(response) };
      },
      params.signal,
    );

    if (response.ok) {
      const accountId = (body as { id?: unknown } | null)?.id;
      if (typeof accountId === 'string' && accountId.trim().length > 0) {
        return { state: 'valid', httpStatus: response.status, accountId, accountLabel: readAccountProfileLabel(body) };
      }
      return { state: 'unknown', httpStatus: response.status, reasonCode: 'invalid-profile-response' };
    }

    if (isAuthenticationStatus(response.status)) {
      return { state: 'invalid', httpStatus: response.status,
        reasonCode: isPresentUserApprovalRefusal(response.status, body) ? 'present_user_required' : 'not_authenticated' };
    }

    return { state: 'unknown', httpStatus: response.status, reasonCode: 'http_error' };
  } catch (error) {
    params.signal?.throwIfAborted();
    if (error instanceof CredentialRequestRedirectError) throw error;
    return {
      state: 'unknown',
      httpStatus: null,
      reasonCode: readRequestFailureReason(error),
    };
  }
}

export async function validateStoredAuthTokenAgainstActiveServer(
  token: string,
  signal?: AbortSignal,
  prepareToken?: (serverHttpBaseUrl: string) => Promise<string>,
): Promise<ActiveServerStoredTokenValidationResult> {
  signal?.throwIfAborted();
  const target = await resolveCurrentCliHomeTarget().catch(() => null);
  signal?.throwIfAborted();
  if (!target?.descriptor) {
    const baseUrl = resolveServerHttpBaseUrl();
    return validateStoredAuthTokenAgainstServer({
      token: prepareToken ? await prepareToken(baseUrl) : token,
      baseUrl,
      ...(signal ? { signal } : {}),
    });
  }

  let acquired: Awaited<ReturnType<typeof acquireTerminalAuthEnrollmentRuntime>>;
  try {
    acquired = await acquireTerminalAuthEnrollmentRuntime(target, target.preferredTransport, signal);
  } catch (error) {
    signal?.throwIfAborted();
    if (!(error instanceof HomeClientCertificateUnavailableError || error instanceof InvalidHomeProxyConfigurationError)) throw error;
    // The protected transport could not reach the Home to validate this sign-in.
    return { state: 'unknown', httpStatus: null, reasonCode: readRequestFailureReason(error) };
  }
  if (!acquired.ok) {
    // The carrier's typed refusal (for example `identity_mismatch`) is the cause.
    return { state: 'unknown', httpStatus: null, reasonCode: acquired.carrierFailure.reason };
  }
  const baseUrl = acquired.runtime.runtimeOrigin;
  try {
    if (prepareToken) token = await prepareToken(baseUrl);
    signal?.throwIfAborted();
    return await validateStoredAuthTokenOnEnrollmentRuntime(token, target, acquired.runtime, signal);
  } finally {
    await acquired.close().catch(() => undefined);
  }
}

async function validateStoredAuthTokenOnEnrollmentRuntime(
  token: string,
  target: NonNullable<Awaited<ReturnType<typeof resolveCurrentCliHomeTarget>>>,
  runtime: TerminalAuthEnrollmentRuntime,
  signal?: AbortSignal,
): Promise<ActiveServerStoredTokenValidationResult> {
  const baseUrl = runtime.runtimeOrigin;
  try {
    if (!token || readRestrictedMachineCredentialScope(token) !== undefined) {
      return await validateStoredAuthTokenAgainstServer({ token, baseUrl, ...(signal ? { signal } : {}) });
    }
    const snapshot = await observeServerFeaturesSnapshot({
      serverUrl: baseUrl,
      token,
      ...(signal ? { signal } : {}),
    });
    // Acquisition has already authenticated the carrier. Its 401 rejects the
    // stored bearer before the Home can return an authenticated descriptor.
    if (snapshot.status === 'error' && snapshot.reason === 'response_status' && snapshot.httpStatus === 401) {
      return { state: 'invalid', httpStatus: 401, reasonCode: 'not_authenticated' };
    }
    verifyTerminalAuthEnrollmentRuntime({
      target,
      runtime,
      snapshot,
    });
    return await validateStoredAuthTokenAgainstServer({
      token,
      baseUrl,
      ...(signal ? { signal } : {}),
    });
  } catch (error) {
    signal?.throwIfAborted();
    if (error instanceof CredentialRequestRedirectError) throw error;
    return {
      state: 'unknown',
      httpStatus: null,
      // A verification refusal carries its own typed code, such as `HOME_AUTHORITY_MISMATCH`.
      reasonCode: error instanceof TerminalAuthEnrollmentVerificationError ? error.code : readRequestFailureReason(error),
    };
  }
}
