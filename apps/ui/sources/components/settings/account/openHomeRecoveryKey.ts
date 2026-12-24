import type { LegacyAuthCredentials } from '@/auth/storage/tokenStorage';
import {
    captureActiveServerAccountScopeCurrentness,
    getActiveServerAccountScope,
} from '@/sync/domains/scope/activeServerAccountScope';

import { createAccountSecurityActionClient } from './accountSecurityActionClient';
import { accountSecurityProjectionScopeKey, readAccountSecurityProjection } from './accountSecurityProjectionStore';
import { describeHomeRecoveryKey, discloseHomeRecoveryKey } from './useRecoveryKeyDisclosure';

/**
 * Opens this Account's recovery key where its reminder stands: the security page's own dialog, with the check that
 * page would ask for. `false` when the key cannot be opened here, so the caller leads to the page that says why.
 */
export async function openHomeRecoveryKey(credentials: LegacyAuthCredentials): Promise<boolean> {
    const scope = getActiveServerAccountScope();
    if (!scope) return false;
    const lifetime = captureActiveServerAccountScopeCurrentness();
    const client = createAccountSecurityActionClient();
    const projection = await readAccountSecurityProjection(
        accountSecurityProjectionScopeKey(scope.serverId, scope.accountId),
        signal => client.read(signal),
    ).catch(() => null);
    if (!lifetime.isCurrent()) return true;
    const { applicable, unlockEmail } = describeHomeRecoveryKey(projection, credentials);
    if (!applicable) return false;
    await discloseHomeRecoveryKey(credentials, unlockEmail);
    return true;
}
