import { isLegacyHomeAccountToken } from '@/auth/context/credentialAuthority';
import { resolveScopedAccountEncryption, resolveSessionContentReader } from '@/sync/encryption/scopedAccountEncryption';
import { throwIfAborted } from '@/utils/runtime/abortSignals';

import type { LazyActionAccountContext } from './actionAccountContext';

/** The Home gives a Run's own kept mode and key envelope only to a person's own sign-in. */
export function canBorrowRetainedRunKeys(account: Pick<LazyActionAccountContext, 'credentialAuthorityKind' | 'credentials' | 'prepareRequest'>): boolean {
    return account.credentialAuthorityKind === 'account' && !isLegacyHomeAccountToken(account.credentials.token) && !account.prepareRequest;
}

/** Opens the Account's own envelope of a Run's key, also with the keys this device kept as history. */
export async function createWorkflowRunDataKeyOpener(account: LazyActionAccountContext, signal?: AbortSignal) {
    account.assertCurrent();
    throwIfAborted(signal);
    const encryption = await resolveScopedAccountEncryption({ serverId: account.serverId, serverUrl: account.endpointUrl,
        credentials: account.credentials });
    account.assertCurrent();
    throwIfAborted(signal);
    const reader = resolveSessionContentReader(encryption, account.serverId);
    if (!reader) return null;
    return async (envelope: string) => {
        const key = await reader.decryptEncryptionKey(envelope, { accountId: account.accountId, serverId: account.serverId,
            dataKeyPurpose: 'workflow-run', workClass: 'interactive', signal, shouldContinue: account.accountLifetime.isCurrent });
        account.assertCurrent();
        throwIfAborted(signal);
        return key;
    };
}
