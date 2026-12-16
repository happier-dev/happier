import { buildCurrentAccountStoredContentCompatibilityHttpHeaders } from '@/api/clientCompatibility/cliClientCompatibility';
import axios from '@/api/client/credentialAxios';
import { AxiosHeaders } from 'axios';
import { z } from 'zod/mini';
import { readRetryLaterHints, type ReadinessProbeResult } from '@happier-dev/connection-supervisor';

import { isAuthenticationStatus } from '@/api/client/httpStatusError';
import { resolveLoopbackHttpUrl } from '@/api/client/loopbackUrl';
import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { readRestrictedMachineCredentialScope } from '@/auth/restrictedMachineCredentialScope';
import { observeServerFeaturesSnapshot } from '@/features/serverFeaturesClient';
import { readTerminalAuthHomeIdentity, TerminalAuthEnrollmentVerificationError } from '@/auth/terminalAuthEnrollmentClient';

export function createLoopbackHomeIdentityProbe(params: Readonly<{
  serverUrl: string;
  expectedServerIdentityId?: string;
  signal?: AbortSignal;
}>): () => Promise<ReadinessProbeResult> {
  const serverUrl = resolveLoopbackHttpUrl(params.serverUrl).replace(/\/+$/, '');

  return async () => {
    try {
      params.signal?.throwIfAborted();
      const snapshot = await observeServerFeaturesSnapshot({
        serverUrl,
        projection: 'public',
        signal: params.signal,
      });
      params.signal?.throwIfAborted();

      if (snapshot.status === 'unsupported') readTerminalAuthHomeIdentity(snapshot);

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
      return { status: 'ready' };
    } catch (error) {
      if (error instanceof TerminalAuthEnrollmentVerificationError) {
        return {
          status: 'server_unreachable',
          errorMessage: error.message,
          failure: { code: error.code, retryable: false },
        };
      }
      return {
        status: 'server_unreachable',
        errorMessage: error instanceof Error ? error.message : String(error),
      };
    }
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
    const identity = await createLoopbackHomeIdentityProbe({
      ...params, serverUrl, expectedServerIdentityId: params.expectedServerIdentityId ?? restrictedScope?.homeId,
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
      return {
        status: 'server_unreachable',
        errorMessage: error instanceof Error ? error.message : String(error),
      };
    }
  };
}
