import { homeAccountCredentialScope, TokenStorage } from '@/auth/storage/tokenStorage';
import { Modal } from '@/modal';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { listServerProfiles, resolveServerProfileScopeId } from '@/sync/domains/server/serverProfiles';
import { forgetStoredAccounts, type StoredAccounts } from '@/sync/domains/state/forgetStoredAccounts';
import { t } from '@/text';

async function signedInAccounts(): Promise<ServerAccountScope[]> {
    const signedIn = await Promise.all(listServerProfiles().map(async profile => {
        const serverId = resolveServerProfileScopeId(profile);
        const credentials = await TokenStorage.getCredentialsForServerUrl(profile.serverUrl, { serverId, storageReadFailure: 'surface' });
        return credentials ? homeAccountCredentialScope(serverId, credentials.token) : null;
    }));
    return signedIn.filter(scope => scope !== null);
}

/**
 * The device could not remove what it kept for Accounts the person has already left. Leaving stands; trying again
 * repeats only the removal on this device, and spares an Account that signed in since, for instance in another tab.
 */
export async function offerStoredAccountsRemovalAgain(accounts: StoredAccounts): Promise<void> {
    while (await Modal.confirm(t('settingsAccount.storedDataKeptTitle'), t('settingsAccount.storedDataKeptBody'), {
        confirmText: t('common.retry'), cancelText: t('common.close'),
    })) {
        try {
            await forgetStoredAccounts({ ...accounts, except: await signedInAccounts() });
            return;
        } catch (cause) {
            console.warn('[storage] What this device kept for the left Accounts could still not be removed.', cause);
        }
    }
}
