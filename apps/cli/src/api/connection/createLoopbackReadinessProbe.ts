import { buildCurrentAccountStoredContentCompatibilityHttpHeaders } from '@/api/clientCompatibility/cliClientCompatibility';
import axios from '@/api/client/credentialAxios';
import { AxiosHeaders } from 'axios';
import { z } from 'zod/mini';
import { readRetryLaterHints, type ReadinessProbeResult } from '@happier-dev/connection-supervisor';
import { CredentialRequestRedirectError } from '@happier-dev/cli-common/homeTarget';

import { isAuthenticationStatus } from '@/api/client/httpStatusError';
import { isNativeHomeTlsErrorCode } from '@/api/client/tlsError';
import { configuration } from '@/configuration';
import { resolveLoopbackHttpUrl } from '@/api/client/loopbackUrl';
import { readSavedHttpHomeIdentityIds, recordSavedHttpHomeAnswer } from '@/api/client/savedHttpHomeAnswer';
import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { readRestrictedMachineCredentialScope } from '@/auth/restrictedMachineCredentialScope';
import { observeServerFeaturesSnapshot } from '@/features/serverFeaturesClient';
import { readTerminalAuthHomeIdentity, TerminalAuthEnrollmentVerificationError } from '@/auth/terminalAuthEnrollmentClient';
import { readProtectedHomeReadinessFailure } from './classifyTransportErrorToProbeResult';
import { fetchWithRecheckedHomeTransport } from '@/utils/proxy/resolveHomeTransportForUrl';

function isHomeHttpRefusal(status: number): boolean {
  return status >= 400 && status < 500 && status !== 408 && status !== 429;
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

/** Whatever answered is not a readable Home (a router, login page or proxy). Retry it like any other outage. */
function savedHomeUnreachable(): ReadinessProbeResult {
  return { status: 'server_unreachable', errorMessage: 'The saved Home cannot be reached at its address.' };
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
  expectedServerIdentityId?: string;
  /** Homes saved for a plain http address. Another Home there is a mismatch, anything else an outage; both retry. */
  savedServerIdentityIds?: readonly string[];
  signal?: AbortSignal;
}>): () => Promise<ReadinessProbeResult> {
  const serverUrl = resolveLoopbackHttpUrl(params.serverUrl).replace(/\/+$/, '');
  const saved = params.savedServerIdentityIds ?? [];
  const homeReadinessRefusal: typeof refuseHomeReadiness = saved.length > 0 ? savedHomeUnreachable : refuseHomeReadiness;
  let answeringIdentityId: string | undefined;

  const probe = async (): Promise<ReadinessProbeResult> => {
    try {
      params.signal?.throwIfAborted();
      const snapshot = await observeServerFeaturesSnapshot({
        serverUrl,
        projection: 'public',
        fetchImpl: fetchWithRecheckedHomeTransport,
        signal: params.signal,
      });
      params.signal?.throwIfAborted();

      if (snapshot.status === 'unsupported') readTerminalAuthHomeIdentity(snapshot);

      if (snapshot.status === 'error' && snapshot.transportCategory === 'tls_error') {
        return homeReadinessRefusal('home_tls_failed', 'The TLS connection to the Home could not be verified.');
      }
      if (snapshot.status === 'error' && snapshot.httpStatus !== undefined && isHomeHttpRefusal(snapshot.httpStatus)) {
        return homeReadinessRefusal('home_readiness_refused', `Home identity probe returned ${snapshot.httpStatus}`, snapshot.httpStatus);
      }

      if (
        snapshot.status === 'error'
        && snapshot.reason === 'response_status'
        && (snapshot.httpStatus ?? 0) >= 500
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
      if (params.expectedServerIdentityId) {
        const observedIdentity = snapshot.features.capabilities.serverIdentity.serverIdentityId?.trim() ?? '';
        if (observedIdentity !== params.expectedServerIdentityId) {
          return {
            status: 'auth_failed',
            errorMessage: 'Home identity did not match the expected profile',
          };
        }
      }
      if (saved.length > 0) {
        const observedIdentity = snapshot.features.capabilities.serverIdentity.serverIdentityId?.trim();
        // A Home can omit its identity while its database is busy, so that is not another Home.
        if (!observedIdentity) return savedHomeUnreachable();
        if (!saved.includes(observedIdentity)) return savedHomeMismatch();
        answeringIdentityId = observedIdentity;
      }
      return { status: 'ready' };
    } catch (error) {
      return readHomeProbeFailure(error, serverUrl, homeReadinessRefusal);
    }
  };
  if (saved.length === 0) return probe;
  return async () => {
    const readiness = await probe();
    recordSavedHttpHomeAnswer(serverUrl, readiness, answeringIdentityId);
    return readiness;
  };
}

/** Asks who answers at a saved plain http address before a sign-in is sent there; ready when no Home is saved for it. */
export async function probeSavedHttpHome(params: Readonly<{
  serverId: string;
  serverUrl: string;
  signal?: AbortSignal;
}>): Promise<ReadinessProbeResult> {
  const savedServerIdentityIds = readSavedHttpHomeIdentityIds(params.serverId, params.serverUrl);
  return savedServerIdentityIds.length > 0
    ? await createLoopbackHomeIdentityProbe({ serverUrl: params.serverUrl, savedServerIdentityIds, signal: params.signal })()
    : { status: 'ready' };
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
    const identity = await createLoopbackHomeIdentityProbe({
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

      if (authResponse.status >= 500) {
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
