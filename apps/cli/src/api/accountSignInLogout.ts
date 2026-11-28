import { ACCOUNT_SIGN_INS_LOGOUT_HTTP_PATH_V1, AccountSignInsRevokeOutputSchema } from '@happier-dev/protocol/auth/accountSignIns';

import axios from '@/api/client/credentialAxios';
import { readServerRefusalCode } from '@/api/client/httpStatusError';
import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';

export async function confirmAccountSignInLogout(token: string, signal?: AbortSignal): Promise<boolean> {
  try {
    const response = await axios.post<unknown>(`${resolveServerHttpBaseUrl()}${ACCOUNT_SIGN_INS_LOGOUT_HTTP_PATH_V1}`, {}, {
      headers: { Authorization: `Bearer ${token}` },
      ...(signal ? { signal } : {}),
      validateStatus: () => true,
    });
    if (response.status === 401) return readServerRefusalCode(response.data) === 'invalid_token';
    return response.status === 200 && AccountSignInsRevokeOutputSchema.safeParse(response.data).success;
  } catch {
    return false;
  }
}
