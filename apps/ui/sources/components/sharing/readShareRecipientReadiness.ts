import type { AccountRecipientEnvelopeReadiness } from '@happier-dev/protocol/account/encryptionMode';

import { readScopedAccountEncryptionMode } from '@/components/settings/account/useAccountEncryptionMode';
import { getUserProfile } from '@/sync/api/social/apiFriends';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { serverFetch } from '@/sync/http/client';
import { runWithServerRequestAuthorityForServerAccountScope } from '@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope';

/**
 * Whether these people could open something this Account encrypts: the Home's own answer per person, asked side by side.
 * Null for an Account that doesn't encrypt, where nobody is asked about. Undefined for somebody the Home says nothing of.
 */
export async function readShareRecipientReadiness(scope: ServerAccountScope, accountIds: readonly string[], signal: AbortSignal):
    Promise<readonly PromiseSettledResult<AccountRecipientEnvelopeReadiness | undefined>[] | null> {
    if (await readScopedAccountEncryptionMode(scope, signal) !== 'e2ee') return null;
    return await runWithServerRequestAuthorityForServerAccountScope({ scope, signal, activeRequest: serverFetch },
        async authority => await Promise.allSettled(accountIds.map(async accountId =>
            (await getUserProfile(authority.context.credentials ?? { token: authority.context.token }, accountId, { request: authority.request, retry: 'none' }))
                ?.recipientEnvelopeReadiness)));
}
