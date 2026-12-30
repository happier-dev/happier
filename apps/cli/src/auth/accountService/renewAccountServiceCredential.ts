import { CredentialRequestRedirectError, fetchWithCredentialRedirectRefusal } from '@happier-dev/cli-common/homeTarget';
import {
  ACCOUNT_REFRESH_BOOTSTRAP_HTTP_PATH_V1,
  ACCOUNT_REFRESH_CREDENTIAL_HTTP_PATH_V1,
  AccountRefreshCredentialErrorV1Schema,
  AccountRefreshCredentialResponseV1Schema,
} from '@happier-dev/protocol/auth/refreshCredential';

import { readAccountIdFromToken, tokenExpiresSoon } from '@/cloud/decodeJwtPayload';
import { HomeClientCertificateUnavailableError } from '@/server/homeClientCertificateFiles';
import { withAbortTimeout } from '@/diagnostics/httpClient';
import type { CliAccountServiceRestrictedCredential } from './cliAccountServiceSession';

export type AccountServiceCredentialRenewal = Readonly<{
  kind: 'ready'; credential: CliAccountServiceRestrictedCredential;
}> | Readonly<{ kind: 'unavailable' }>
  | Readonly<{ kind: 'rejected' }>
  | Readonly<{ kind: 'cancelled' }>;

/** Refreshes only the selected Account Service's restricted present-user credential. */
export async function renewAccountServiceCredential(input: Readonly<{
  requestOrigin: string;
  credential: CliAccountServiceRestrictedCredential;
  signal?: AbortSignal;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}>): Promise<AccountServiceCredentialRenewal> {
  const { credential } = input;
  const ready = (next: CliAccountServiceRestrictedCredential) => ({ kind: 'ready' as const, credential: next });
  if (input.signal?.aborted) return { kind: 'cancelled' };
  if (credential.refreshCredential && !tokenExpiresSoon(credential.token)) return ready(credential);
  if (!credential.refreshCredential && !readAccountIdFromToken(credential.token)) return ready(credential);
  const path = credential.refreshCredential
    ? ACCOUNT_REFRESH_CREDENTIAL_HTTP_PATH_V1
    : ACCOUNT_REFRESH_BOOTSTRAP_HTTP_PATH_V1;
  try {
    const response = await withAbortTimeout(Math.min(input.timeoutMs ?? 5_000, 5_000), async (signal) => {
      const received = await fetchWithCredentialRedirectRefusal(`${input.requestOrigin.replace(/\/+$/u, '')}${path}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(!credential.refreshCredential ? { Authorization: `Bearer ${credential.token}` } : {}),
        },
        body: JSON.stringify(credential.refreshCredential
          ? { refreshCredential: credential.refreshCredential } : {}),
        signal,
      }, input.fetchImpl);
      return {
        ok: received.ok,
        status: received.status,
        data: received.ok || (received.status === 401 && credential.refreshCredential)
          ? await received.json().catch(() => null) : null,
      };
    }, input.signal);
    if (input.signal?.aborted) return { kind: 'cancelled' };
    if (!response.ok) {
      if (credential.refreshCredential && response.status === 401
        && AccountRefreshCredentialErrorV1Schema.safeParse(response.data).success) return { kind: 'rejected' };
      return credential.refreshCredential ? { kind: 'unavailable' } : ready(credential);
    }
    const parsed = AccountRefreshCredentialResponseV1Schema.safeParse(response.data);
    if (!parsed.success) return credential.refreshCredential
      ? { kind: 'unavailable' } : ready(credential);
    return ready({ ...credential, token: parsed.data.token, refreshCredential: parsed.data.refreshCredential });
  } catch (error) {
    if (error instanceof CredentialRequestRedirectError
      || (credential.refreshCredential && error instanceof HomeClientCertificateUnavailableError)) throw error;
    if (input.signal?.aborted) return { kind: 'cancelled' };
    return credential.refreshCredential ? { kind: 'unavailable' } : ready(credential);
  }
}
