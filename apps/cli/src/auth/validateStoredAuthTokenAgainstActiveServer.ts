import { CLI_HOME_UNREACHABLE_MESSAGE, readHomeTransportFailure } from '@/api/client/homeTransportFailureMessage';
import { isAuthenticationStatus } from '@/api/client/httpStatusError';
import { buildCurrentAccountStoredContentCompatibilityHttpHeaders } from '@/api/clientCompatibility/cliClientCompatibility';
import { CredentialRequestRedirectError, fetchWithCredentialRedirectRefusal, type ResolvedHomeTarget } from '@happier-dev/cli-common/homeTarget';
import { fetchWithConfiguredHomeTransport, readConfiguredHomeGatewayRefusal } from '@/utils/proxy/resolveHomeTransportForUrl';
import { isPresentUserApprovalRefusal } from '@happier-dev/cli-common/homeEnrollment';
import { SavedHttpHomeUnavailableError } from '@/api/client/savedHttpHomeAnswer';
import { createLoopbackReadinessProbe, HOME_IDENTITY_MISMATCH_FAILURE_CODE } from '@/api/connection/createLoopbackReadinessProbe';
import { readProtectedHomeReadinessFailure } from '@/api/connection/classifyTransportErrorToProbeResult';
import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { isStoredSignInBearerRefusal, StoredSignInRenewalRefused, StoredSignInRenewalUnavailable } from './refreshStoredCredentials';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { withAbortTimeout } from '@/diagnostics/httpClient';
import { observeServerFeaturesSnapshot } from '@/features/serverFeaturesClient';
import { resolveCurrentCliHomeTargetWithProfile } from '@/server/homeTarget';

import type { HomeEnrollmentCarrierFailure } from '@happier-dev/protocol/ssh/commandFailure';

import { readRestrictedMachineCredentialScope } from './readRestrictedMachineCredentialScope';
import {
  TerminalAuthEnrollmentVerificationError,
  verifyKeptStoredHomeSignIn,
  verifyTerminalAuthEnrollmentRuntime,
  type TerminalAuthEnrollmentVerificationErrorCode,
} from './terminalAuthEnrollmentClient';
import { acquireTerminalAuthEnrollmentRuntime, type AcquiredTerminalAuthEnrollmentRuntime } from './terminalAuthEnrollmentRuntime';

/**
 * Closed, content-free validation reasons. Nothing from a response body or an
 * error's text passes through: an unrecognized cause maps to a fixed value.
 */
export type StoredTokenValidationReason =
  | StoredSignInRenewalRefused['code']
  | HomeEnrollmentCarrierFailure['reason']
  | NonNullable<ReturnType<typeof readProtectedHomeReadinessFailure>>['failure']['code']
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
  | { state: 'valid'; httpStatus: number; accountId: string; accountLabel?: string | null; keptApplicationUrl?: string }
  | { state: 'invalid'; httpStatus: number; reasonCode: StoredTokenValidationReason; bearerRefused?: true }
  | { state: 'unknown'; httpStatus: number | null; reasonCode: StoredTokenValidationReason; connectionFailureMessage?: string }
>;

type StoredAuthTokenValidationParams = Readonly<{
  token: string;
  baseUrl: string;
  fetchImpl?: typeof fetch;
  detectBearerRefusal?: boolean;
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

function readProtectedHomeValidationFailure(error: unknown) {
  const readiness = readProtectedHomeReadinessFailure(error);
  if (!readiness) return undefined;
  return { state: 'unknown' as const, httpStatus: readiness.failure.status ?? null, reasonCode: readiness.failure.code };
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
  if (httpStatus !== null && readiness.status === 'auth_failed') {
    return { state: 'invalid', httpStatus, reasonCode: 'not_authenticated' };
  }
  const connectionFailureMessage = readiness.status === 'server_unreachable'
    && (readiness.failure?.code === 'home_tls_failed' || readiness.errorMessage === CLI_HOME_UNREACHABLE_MESSAGE)
    ? readiness.errorMessage : undefined;
  return {
    state: 'unknown', httpStatus, reasonCode: readiness.status === 'auth_failed' ? 'identity_mismatch' : 'request_error',
    ...(connectionFailureMessage ? { connectionFailureMessage } : {}),
  };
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
        reasonCode: isPresentUserApprovalRefusal(response.status, body) ? 'present_user_required' : 'not_authenticated',
        ...(params.detectBearerRefusal && isStoredSignInBearerRefusal(response.status, body) ? { bearerRefused: true } : {}),
      };
    }

    return { state: 'unknown', httpStatus: response.status, reasonCode: 'http_error' };
  } catch (error) {
    params.signal?.throwIfAborted();
    if (error instanceof CredentialRequestRedirectError) throw error;
    const failure = readHomeTransportFailure(error, baseUrl);
    return readProtectedHomeValidationFailure(error) ?? {
      state: 'unknown', httpStatus: null,
      reasonCode: readRequestFailureReason(failure?.kind === 'saved' ? failure.error : error),
      ...(failure && failure.kind !== 'saved' ? { connectionFailureMessage: failure.message } : {}),
    };
  }
}

export async function validateStoredAuthTokenAgainstActiveServer(
  token: string,
  signal?: AbortSignal,
  prepareToken?: (serverHttpBaseUrl: string) => Promise<string>,
  recoverToken?: (serverHttpBaseUrl: string, refusedToken: string) => Promise<string | undefined>,
): Promise<ActiveServerStoredTokenValidationResult> {
  signal?.throwIfAborted();
  const selection = await resolveCurrentCliHomeTargetWithProfile().catch(() => null);
  signal?.throwIfAborted();
  const validate = async (baseUrl: string, check: (token: string, detectBearerRefusal: boolean) => Promise<ActiveServerStoredTokenValidationResult>) => {
    const prepared = prepareToken ? await prepareToken(baseUrl) : token;
    const result = await check(prepared, Boolean(recoverToken));
    if (result.state !== 'invalid' || !result.bearerRefused || !recoverToken) return result;
    try {
      const next = await recoverToken(baseUrl, prepared);
      signal?.throwIfAborted();
      return next ? await check(next, false) : result;
    } catch (error) {
      signal?.throwIfAborted();
      if (error instanceof StoredSignInRenewalRefused) return { ...result, reasonCode: error.code } as const;
      if (error instanceof StoredSignInRenewalUnavailable) {
        return { state: 'unknown', httpStatus: null, reasonCode: 'request_error' } as const;
      }
      throw error;
    }
  };
  const target = selection?.target;
  if (!selection || !target?.descriptor) {
    const baseUrl = resolveServerHttpBaseUrl();
    return validate(baseUrl, (token, detectBearerRefusal) => validateStoredAuthTokenAgainstServer({
      token, baseUrl, detectBearerRefusal, ...(signal ? { signal } : {}),
    }));
  }

  let acquired: Awaited<ReturnType<typeof acquireTerminalAuthEnrollmentRuntime>>;
  try {
    acquired = await acquireTerminalAuthEnrollmentRuntime({ ...selection, credentialUse: 'stored_home_sign_in' }, target.preferredTransport, signal);
  } catch (error) {
    signal?.throwIfAborted();
    const failure = readProtectedHomeValidationFailure(error);
    if (!failure) throw error;
    return failure;
  }
  if (!acquired.ok) {
    // The carrier's typed refusal (for example `identity_mismatch`) is the cause.
    return readProtectedHomeValidationFailure(acquired.error)
      ?? { state: 'unknown', httpStatus: null, reasonCode: acquired.carrierFailure.reason };
  }
  const baseUrl = acquired.runtime.runtimeOrigin;
  try {
    const validation = await validate(baseUrl, (token, detectBearerRefusal) =>
      validateStoredAuthTokenOnRuntime(token, target, acquired, detectBearerRefusal, signal));
    return acquired.keptStoredSignIn && validation.state === 'valid' ? { ...validation, keptApplicationUrl: baseUrl } : validation;
  } finally {
    await acquired.close().catch(() => undefined);
  }
}

async function validateStoredAuthTokenOnRuntime(
  token: string,
  target: ResolvedHomeTarget,
  acquired: Extract<AcquiredTerminalAuthEnrollmentRuntime, { ok: true }>,
  detectBearerRefusal: boolean,
  signal?: AbortSignal,
): Promise<ActiveServerStoredTokenValidationResult> {
  const { runtime, keptStoredSignIn } = acquired;
  const baseUrl = runtime.runtimeOrigin;
  try {
    if (!token || readRestrictedMachineCredentialScope(token) !== undefined) {
      return await validateStoredAuthTokenAgainstServer({ token, baseUrl, ...(signal ? { signal } : {}) });
    }
    const snapshot = await observeServerFeaturesSnapshot({
      serverUrl: baseUrl,
      token,
      readHomeRefusal: true,
      redirect: runtime.featuresRedirect,
      ...(signal ? { signal } : {}),
    });
    if (snapshot.status === 'error' && snapshot.httpStatus !== undefined) {
      if (snapshot.homeRefused && snapshot.httpStatus === 401) {
        return { state: 'invalid', httpStatus: 401, reasonCode: 'not_authenticated',
          ...(detectBearerRefusal && isStoredSignInBearerRefusal(401, { error: snapshot.homeRefusalCode })
            ? { bearerRefused: true } : {}),
        };
      }
      if (!snapshot.homeRefused) {
        const gatewayFailure = readProtectedHomeValidationFailure(readConfiguredHomeGatewayRefusal(baseUrl, snapshot.httpStatus));
        if (gatewayFailure) return gatewayFailure;
      }
    }
    if (keptStoredSignIn) verifyKeptStoredHomeSignIn({ target, snapshot });
    else verifyTerminalAuthEnrollmentRuntime({ target, runtime, snapshot });
    return await validateStoredAuthTokenAgainstServer({
      token,
      baseUrl, detectBearerRefusal,
      ...(signal ? { signal } : {}),
    });
  } catch (error) {
    signal?.throwIfAborted();
    if (error instanceof CredentialRequestRedirectError) throw error;
    if (error instanceof TerminalAuthEnrollmentVerificationError) {
      return { state: 'unknown', httpStatus: error.status ?? null, reasonCode: error.code };
    }
    return readProtectedHomeValidationFailure(error)
      ?? { state: 'unknown', httpStatus: null, reasonCode: readRequestFailureReason(error) };
  }
}
