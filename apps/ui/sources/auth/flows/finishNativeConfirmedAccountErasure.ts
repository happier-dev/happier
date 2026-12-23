import { TokenStorage } from '@/auth/storage/tokenStorage';
import { removeRunnerCreatorCustodyForAccount } from '@/sync/domains/ephemeralRunner/runnerCreatorDraftRemoval';
import { forgetPluginAccountAvailabilityArtifacts } from '@/sync/domains/plugins/availability/projection';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { forgetStoredAccounts, storedHomeIds } from '@/sync/domains/state/forgetStoredAccounts';
import { forgetLastSignInMethod } from '@/sync/domains/state/onboardingUiState';
import { getStorage } from '@/sync/domains/state/storageStore';

export async function finishNativeConfirmedAccountErasure(scope: ServerAccountScope, serverUrl: string): Promise<void> {
    try {
        await removeRunnerCreatorCustodyForAccount(scope);
        forgetPluginAccountAvailabilityArtifacts(scope);
        const removed = await TokenStorage.removeCredentialsForServerUrl(serverUrl, {
            serverId: scope.serverId,
            confirmedErasureAccountId: scope.accountId,
        });
        if (removed) {
            await forgetStoredAccounts({ homeIds: storedHomeIds(scope.serverId), accountId: scope.accountId });
            forgetLastSignInMethod();
            getStorage().getState().clearSessionArchiveOperations(scope.serverId);
            await TokenStorage.forgetNativeConfirmedAccountErasure(scope);
        }
    } catch (cause) {
        // The credential owner will exclude the erased Account while cleanup remains pending.
        const code = cause && typeof cause === 'object' && 'code' in cause && typeof cause.code === 'string'
            ? cause.code : 'account_erasure_cleanup_failed';
        console.warn('[auth] Native Account erasure cleanup remains pending', code);
    }
}
