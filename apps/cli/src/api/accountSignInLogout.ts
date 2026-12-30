import { ACCOUNT_SIGN_INS_LOGOUT_HTTP_PATH_V1, AccountSignInsRevokeOutputSchema } from '@happier-dev/protocol/auth/accountSignIns';

import axios from '@/api/client/credentialAxios';
import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';

/** True only when the Home itself says it ended this sign-in. A refused token may belong to one that still lives there. */
export async function confirmAccountSignInLogout(
  token: string,
  signal?: AbortSignal,
  request?: (path: string, init?: RequestInit) => Promise<Response>,
): Promise<boolean> {
  const headers = { Authorization: `Bearer ${token}` };
  try {
    if (request) {
      const response = await request(ACCOUNT_SIGN_INS_LOGOUT_HTTP_PATH_V1, { method: 'POST', headers, signal });
      if (response.status !== 200) {
        await response.body?.cancel();
        return false;
      }
      return AccountSignInsRevokeOutputSchema.safeParse(await response.json()).success;
    }
    const response = await axios.post<unknown>(`${resolveServerHttpBaseUrl()}${ACCOUNT_SIGN_INS_LOGOUT_HTTP_PATH_V1}`, {}, {
      headers,
      ...(signal ? { signal } : {}),
      validateStatus: () => true,
    });
    return response.status === 200 && AccountSignInsRevokeOutputSchema.safeParse(response.data).success;
  } catch {
    return false;
  }
}
