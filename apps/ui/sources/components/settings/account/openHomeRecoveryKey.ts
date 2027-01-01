import type { LegacyAuthCredentials } from '@/auth/storage/tokenStorage';
import {
    captureActiveServerAccountScopeCurrentness,
    getActiveServerAccountScope,
} from '@/sync/domains/scope/activeServerAccountScope';

import { createAccountSecurityActionClient } from './accountSecurityActionClient';
import { accountSecurityProjectionScopeKey, readAccountSecurityProjection } from './accountSecurityProjectionStore';
import { describeHomeRecoveryKey, discloseHomeRecoveryKey } from './useRecoveryKeyDisclosure';

/** The check that opens this Account's key here, from the Home's current answer; not applicable when that cannot be read. */
export async function readHomeRecoveryKeyCheck(credentials: LegacyAuthCredentials) {
    const scope = getActiveServerAccountScope();
    const client = createAccountSecurityActionClient();
    const projection = scope && await readAccountSecurityProjection(
        accountSecurityProjectionScopeKey(scope.serverId, scope.accountId),
        signal => client.read(signal),
    ).catch(() => null);
    return describeHomeRecoveryKey(projection, credentials);
}

/**
 * Opens this Account's recovery key where its reminder stands: the security page's own dialog, with the check that
 * page would ask for. `false` when the key cannot be opened here, so the caller leads to the page that says why.
 */
export async function openHomeRecoveryKey(credentials: LegacyAuthCredentials): Promise<boolean> {
    const lifetime = captureActiveServerAccountScopeCurrentness();
    const { applicable, unlockEmail } = await readHomeRecoveryKeyCheck(credentials);
    if (!lifetime.isCurrent()) return true;
    if (!applicable) return false;
    await discloseHomeRecoveryKey(credentials, unlockEmail);
    return true;
}
