import { buildCurrentAccountStoredContentCompatibilityHttpHeaders } from '@/api/clientCompatibility/cliClientCompatibility';
import axios from '@/api/client/credentialAxios';
import { HomeClientCertificateFailureReasonSchema, type HomeClientCertificateFailureReason } from '@happier-dev/protocol/diagnostics/doctorSnapshot';
import { AxiosHeaders } from 'axios';
import { z } from 'zod/mini';
import { readRetryLaterHints, type ReadinessProbeResult } from '@happier-dev/connection-supervisor';
import { CredentialRequestRedirectError } from '@happier-dev/cli-common/homeTarget';

import { isAuthenticationStatus, isHomeRefusalBody } from '@/api/client/httpStatusError';
import { isNativeHomeTlsErrorCode } from '@/api/client/tlsError';
import { configuration } from '@/configuration';
import { resolveLoopbackHttpUrl } from '@/api/client/loopbackUrl';
import { holdsSignedRequests, readSavedHttpHomeAnnouncedWait, readSavedHttpHomeIdentityIds, recordSavedHttpHomeAnswer } from '@/api/client/savedHttpHomeAnswer';
import { readServerHttpRuntimeHomeRecovery, resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { readRestrictedMachineCredentialScope } from '@/auth/restrictedMachineCredentialScope';
import { observeServerFeaturesSnapshot } from '@/features/serverFeaturesClient';
import { readTerminalAuthHomeIdentity, TerminalAuthEnrollmentVerificationError } from '@/auth/terminalAuthEnrollmentClient';
import { readProtectedHomeReadinessFailure } from './classifyTransportErrorToProbeResult';
import { fetchHomeConnectionObservation, hasConfiguredHomeCertificateForUrl } from '@/utils/proxy/resolveHomeTransportForUrl';
import { HomeClientCertificateUnavailableError } from '@/server/homeClientCertificateFiles';

function isHomeHttpRefusal(status: number): boolean {
  return status >= 400 && status < 500 && status !== 408 && status !== 429;
}

/** A Home that is down for a moment or limits its requests can name when to come back. */
function isHomeRetryLaterStatus(status: number | undefined): boolean {
  return status !== undefined && (status >= 500 || status === 429);
}

function refuseHomeReadiness(code: string, errorMessage: string, status?: number): ReadinessProbeResult {
  return {
    status: 'server_unreachable',
    errorMessage,
    failure: { code, retryable: false, ...(status === undefined ? {} : { status }) },
  };
}

export const HOME_IDENTITY_MISMATCH_FAILURE_CODE = 'home_identity_mismatch';

/** Retryable: the saved Home and sign-in are kept, and the connection returns when that Home answers again. */
function savedHomeMismatch(): ReadinessProbeResult {
  return {
    status: 'server_unreachable',
    errorMessage: 'A different Home is answering at the address of the saved Home.',
    failure: { code: HOME_IDENTITY_MISMATCH_FAILURE_CODE, retryable: true },
  };
}

/** Whatever answered at the plain http address is not a readable Home (a router, login page or other program). Retry it like any other outage. */
function savedHomeUnreachable(): ReadinessProbeResult {
  return { status: 'server_unreachable', errorMessage: 'The saved Home cannot be reached at its address.' };
}

/** A proxy or login page in front of the Home. Retry it like any other outage; it says nothing about the Home or the sign-in. */
function answeredByAnother(probe: string, status: number | string): ReadinessProbeResult {
  return { status: 'server_unreachable', errorMessage: `Something other than the Home answered the ${probe} probe with ${status}` };
}

function readHomeProbeFailure(
  error: unknown, serverUrl: string, homeReadinessRefusal: typeof refuseHomeReadiness = refuseHomeReadiness,
): ReadinessProbeResult {
  const protectedHomeFailure = readProtectedHomeReadinessFailure(error);
  if (protectedHomeFailure) return protectedHomeFailure;
  if (error instanceof CredentialRequestRedirectError || error instanceof TerminalAuthEnrollmentVerificationError) {
    return homeReadinessRefusal(error.code, error.message);
  }
  for (let cause: unknown = error; cause instanceof Error; cause = cause.cause) {
    if ('code' in cause && typeof cause.code === 'string' && isNativeHomeTlsErrorCode(cause.code, serverUrl.startsWith('https:'))) {
      return homeReadinessRefusal('home_tls_failed', 'The TLS connection to the Home could not be verified.');
    }
    if (cause === cause.cause) break;
  }
  return { status: 'server_unreachable', errorMessage: error instanceof Error ? error.message : String(error) };
}

export function createLoopbackHomeIdentityProbe(params: Readonly<{
  serverUrl: string;
  /** The one Home a connection record or restricted sign-in names. */
  expectedServerIdentityId?: string;
  /** Homes saved for a plain http address without a connection record. */
  savedServerIdentityIds?: readonly string[];
  signal?: AbortSignal;
}>): () => Promise<ReadinessProbeResult> {
  const serverUrl = resolveLoopbackHttpUrl(params.serverUrl).replace(/\/+$/, '');
  const expected = params.expectedServerIdentityId ? [params.expectedServerIdentityId] : params.savedServerIdentityIds ?? [];
  // Anything can take a saved plain http address for a while. Signed requests are held back there, so whatever else
  // answers is an outage. Elsewhere nothing holds them back, and another Home still ends the connection.
  // A running Session asks without naming the Home; the hold on its signed requests names it.
  const isHeld = holdsSignedRequests(serverUrl) || (!params.expectedServerIdentityId && expected.length > 0);
  const homeReadinessRefusal: typeof refuseHomeReadiness = isHeld ? savedHomeUnreachable : refuseHomeReadiness;
  let answeringIdentityId: string | undefined;

  const probe = async (): Promise<ReadinessProbeResult> => {
    try {
      params.signal?.throwIfAborted();
      const snapshot = await observeServerFeaturesSnapshot({
        serverUrl,
        projection: 'public',
        fetchImpl: fetchHomeConnectionObservation,
        readHomeRefusal: true,
        signal: params.signal,
      });
      params.signal?.throwIfAborted();

      if (snapshot.status === 'unsupported') {
        if (!snapshot.homeRefused) return answeredByAnother('identity', snapshot.reason === 'invalid_payload' ? 'a page' : 'a missing page');
        readTerminalAuthHomeIdentity(snapshot);
      }

      if (snapshot.status === 'error' && snapshot.transportCategory === 'tls_error') {
        return homeReadinessRefusal('home_tls_failed', 'The TLS connection to the Home could not be verified.');
      }
      if (snapshot.status === 'error' && snapshot.httpStatus === 400 && hasConfiguredHomeCertificateForUrl(serverUrl)) {
        // A Home never answers this read with 400. A gateway such as nginx does, after the handshake, for a certificate it refuses.
        throw new HomeClientCertificateUnavailableError('rejected');
      }
      if (snapshot.status === 'error' && snapshot.httpStatus !== undefined && isHomeHttpRefusal(snapshot.httpStatus)) {
        if (!snapshot.homeRefused) return answeredByAnother('identity', snapshot.httpStatus);
        return homeReadinessRefusal('home_readiness_refused', `Home identity probe returned ${snapshot.httpStatus}`, snapshot.httpStatus);
      }

      if (
        snapshot.status === 'error'
        && snapshot.reason === 'response_status'
        && isHomeRetryLaterStatus(snapshot.httpStatus)
      ) {
        return {
          status: 'retry_later',
          ...snapshot.retryLater,
          errorMessage: `Home identity probe returned ${snapshot.httpStatus}`,
        };
      }
      if (snapshot.status !== 'ready') {
        return {
          status: 'server_unreachable',
          errorMessage: snapshot.status === 'error' && snapshot.httpStatus
            ? `Home identity probe returned ${snapshot.httpStatus}`
            : `Home identity probe failed: ${snapshot.reason}`,
        };
      }
      if (expected.length > 0) {
        const observedIdentity = snapshot.features.capabilities.serverIdentity.serverIdentityId?.trim();
        // A Home can omit its identity while its database is busy, so that is not another Home.
        if (!observedIdentity) return savedHomeUnreachable();
        if (!expected.includes(observedIdentity)) {
          return isHeld ? savedHomeMismatch()
            : { status: 'auth_failed', errorMessage: 'Home identity did not match the expected profile' };
        }
        answeringIdentityId = observedIdentity;
      }
      return { status: 'ready' };
    } catch (error) {
      return readHomeProbeFailure(error, serverUrl, homeReadinessRefusal);
    }
  };
  if (!isHeld) return probe;
  return async () => {
    const waiting = readSavedHttpHomeAnnouncedWait(serverUrl);
    if (waiting) return waiting;
    const readiness = await probe();
    recordSavedHttpHomeAnswer(serverUrl, readiness.status === 'ready' ? answeringIdentityId : undefined, readiness);
    return readiness;
  };
}

export type InstalledAccountAuthRefusal = Readonly<{
  status: 'auth_failed';
  statusCode: 401;
  reasonCode: 'account_access_revoked';
}>;

export function isInstalledAccountAuthRefusal(probe: ReadinessProbeResult): probe is InstalledAccountAuthRefusal {
  return probe.status === 'auth_failed' && probe.statusCode === 401
    && 'reasonCode' in probe && probe.reasonCode === 'account_access_revoked';
}

const exactMachineResponse = z.object({ machine: z.object({ id: z.string() }) });

export function createLoopbackReadinessProbe(params: Readonly<{
  serverUrl?: string;
  token: string;
  expectedServerIdentityId?: string;
  signal?: AbortSignal;
}>): () => Promise<ReadinessProbeResult> {
  return async () => {
    const serverUrl = resolveLoopbackHttpUrl(params.serverUrl ?? resolveServerHttpBaseUrl()).replace(/\/+$/, '');
    const restrictedScope = readRestrictedMachineCredentialScope(params.token);
    if (restrictedScope === null || (restrictedScope && params.expectedServerIdentityId
      && restrictedScope.homeId !== params.expectedServerIdentityId)) {
      return { status: 'auth_failed', errorMessage: 'Restricted Machine credential does not match the expected Home' };
    }
    const expectedServerIdentityId = params.expectedServerIdentityId ?? restrictedScope?.homeId;
    const recovery = readServerHttpRuntimeHomeRecovery(serverUrl);
    if (recovery && expectedServerIdentityId && recovery.homeIdentityId !== expectedServerIdentityId) {
      return { status: 'auth_failed', errorMessage: 'Home identity did not match the expected profile' };
    }
    const identity = recovery ? await recovery.recover() : await createLoopbackHomeIdentityProbe({
      ...params, serverUrl, expectedServerIdentityId,
      savedServerIdentityIds: expectedServerIdentityId ? []
        : readSavedHttpHomeIdentityIds(configuration.activeServerId, serverUrl),
    })();
    if (identity.status !== 'ready') return identity;

    try {
      params.signal?.throwIfAborted();
      const path = restrictedScope ? `/v1/machines/${encodeURIComponent(restrictedScope.machineId)}` : '/v1/auth/ping';
      const authResponse = await axios.get(`${serverUrl}${path}`, {
        // The caller's signal owns cancellation; no phase-local cutoff that could
        // reject a healthy, loaded Home.
        signal: params.signal,
        validateStatus: () => true,
        headers: {
          ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(),
          Authorization: `Bearer ${params.token}`,
          ...(restrictedScope ? { Accept: 'application/json;happier-machine-projection=host-facts' } : {}),
        },
      });

      if (isHomeHttpRefusal(authResponse.status) && !isHomeRefusalBody(authResponse.data)) {
        return answeredByAnother('authenticated', authResponse.status);
      }

      if (!restrictedScope && authResponse.status === 401) {
        const refusal: InstalledAccountAuthRefusal = {
          status: 'auth_failed', statusCode: 401, reasonCode: 'account_access_revoked',
        };
        return { ...refusal, errorMessage: 'Authenticated probe returned 401' };
      }

      if (isAuthenticationStatus(authResponse.status)) {
        return {
          status: 'auth_failed',
          statusCode: authResponse.status,
          errorMessage: `Authenticated probe returned ${authResponse.status}`,
        };
      }

      if (isHomeRetryLaterStatus(authResponse.status)) {
        return {
          status: 'retry_later',
          ...readRetryLaterHints(AxiosHeaders.from(authResponse.headers as Parameters<typeof AxiosHeaders.from>[0])),
          errorMessage: `Authenticated probe returned ${authResponse.status}`,
        };
      }

      if (authResponse.status >= 400) {
        if (isHomeHttpRefusal(authResponse.status)) {
          return refuseHomeReadiness('home_readiness_refused', `Authenticated probe returned ${authResponse.status}`, authResponse.status);
        }
        return {
          status: 'server_unreachable',
          errorMessage: `Authenticated probe returned ${authResponse.status}`,
        };
      }

      if (restrictedScope) {
        const detail = exactMachineResponse.safeParse(authResponse.data);
        if (!detail.success || detail.data.machine.id !== restrictedScope.machineId) {
          return { status: 'auth_failed', errorMessage: 'Authenticated probe did not return this Restricted Machine' };
        }
      }

      return { status: 'ready' };
    } catch (error) {
      return readHomeProbeFailure(error, serverUrl);
    }
  };
}

/** The certificate reason behind a failed Home request. A gateway's 400 alone does not name it, so the Home is asked once. */
export async function readHomeCertificateFailure(
  failureOrStatus: unknown, serverUrl: string, signal?: AbortSignal,
): Promise<HomeClientCertificateFailureReason | undefined> {
  if (failureOrStatus instanceof HomeClientCertificateUnavailableError) return failureOrStatus.reason;
  const status = axios.isAxiosError(failureOrStatus) ? failureOrStatus.response?.status : failureOrStatus;
  if (status !== 400 || !hasConfiguredHomeCertificateForUrl(serverUrl)) return undefined;
  const readiness = await createLoopbackHomeIdentityProbe({ serverUrl, signal })();
  return readiness.status === 'server_unreachable' && readiness.failure?.code === 'client_certificate_unavailable'
    ? HomeClientCertificateFailureReasonSchema.safeParse(readiness.failure.reason).data : undefined;
}
