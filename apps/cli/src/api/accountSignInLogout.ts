import { ACCOUNT_SIGN_INS_LOGOUT_HTTP_PATH_V1, AccountSignInsRevokeOutputSchema } from '@happier-dev/protocol/auth/accountSignIns';

import axios from '@/api/client/credentialAxios';
import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';

/** True only when the Home itself says it ended this sign-in. A refused token may belong to one that still lives there. */
export async function confirmAccountSignInLogout(token: string, signal?: AbortSignal): Promise<boolean> {
  try {
    const response = await axios.post<unknown>(`${resolveServerHttpBaseUrl()}${ACCOUNT_SIGN_INS_LOGOUT_HTTP_PATH_V1}`, {}, {
      headers: { Authorization: `Bearer ${token}` },
      ...(signal ? { signal } : {}),
      validateStatus: () => true,
    });
    return response.status === 200 && AccountSignInsRevokeOutputSchema.safeParse(response.data).success;
  } catch {
    return false;
  }
}
