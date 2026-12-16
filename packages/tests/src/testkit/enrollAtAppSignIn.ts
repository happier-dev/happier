import { ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1, AccountEncryptionCurrentnessResponseSchema } from '@happier-dev/protocol/account/encryptionMode';
import type { ProjectDaemonFixture } from './daemon/projectDaemon';
import { fetchJson } from './http';
import { waitFor } from './timing';

/** Signing in to the app is what makes an existing Account post-quantum. */
export async function enrollAtAppSignIn(baseUrl: string, person: Awaited<ReturnType<ProjectDaemonFixture['createAccount']>>) {
  await person.withPersonActionClient(() => waitFor(async () => {
    const response = await fetchJson<unknown>(`${baseUrl}${ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1}`,
      { headers: { Authorization: `Bearer ${person.auth.token}` } });
    return response.status === 200
      && AccountEncryptionCurrentnessResponseSchema.parse(response.data).signedXWingRecipient !== undefined;
  }, { context: 'post-quantum enrollment at sign-in', timeoutMs: 60_000 }), { surface: 'coreAction' });
}
