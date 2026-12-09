import { fetchWithCredentialRedirectRefusal } from '@happier-dev/cli-common/homeTarget';
import { ACCOUNT_REFRESH_BOOTSTRAP_HTTP_PATH_V1, ACCOUNT_REFRESH_CREDENTIAL_HTTP_PATH_V1,
  AccountRefreshCredentialResponseV1Schema } from '@happier-dev/protocol/auth/refreshCredential';
import { configuration } from '@/configuration';
import { decodeJwtPayload, readAccountSignInIdFromToken } from '@/cloud/decodeJwtPayload';
import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { readStoredCredentialsForServerId, replaceStoredCredentialsForServerIdIfCurrent, type StoredCredentials } from '@/persistence';

const RENEW_BEFORE_EXPIRY_SECONDS = 5 * 60;

export function tokenExpiresSoon(token: string): boolean {
  const exp = decodeJwtPayload(token)?.exp;
  return typeof exp === 'number' && exp <= Math.floor(Date.now() / 1000) + RENEW_BEFORE_EXPIRY_SECONDS;
}

export async function renewStoredCredentialsForActiveHome(input: Readonly<{
  request?: (path: string, init: RequestInit) => Promise<Response>;
}> = {}): Promise<StoredCredentials | null> {
  const current = await readStoredCredentialsForServerId(configuration.activeServerId);
  if (!current) return null;
  const refreshCredential = current.refreshCredential;
  if (refreshCredential && !tokenExpiresSoon(current.token)) return current;
  if (!refreshCredential && current.encryption?.type === 'legacy') return current;
  if (!refreshCredential && !readAccountSignInIdFromToken(current.token)) return current;
  const request = input.request ?? ((path: string, init: RequestInit) =>
    fetchWithCredentialRedirectRefusal(`${resolveServerHttpBaseUrl()}${path}`, init,
      undefined, new Set(['authorization'])));
  const response = await request(refreshCredential ? ACCOUNT_REFRESH_CREDENTIAL_HTTP_PATH_V1
    : ACCOUNT_REFRESH_BOOTSTRAP_HTTP_PATH_V1, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json',
      ...(!refreshCredential ? { Authorization: `Bearer ${current.token}` } : {}) },
    body: JSON.stringify(refreshCredential ? { refreshCredential } : {}),
  }).catch(() => null);
  if (!response?.ok) return current;
  const parsed = AccountRefreshCredentialResponseV1Schema.safeParse(await response.json().catch(() => null));
  if (!parsed.success) return current;
  return await replaceStoredCredentialsForServerIdIfCurrent(configuration.activeServerId, current,
    { ...current, token: parsed.data.token, refreshCredential: parsed.data.refreshCredential });
}
