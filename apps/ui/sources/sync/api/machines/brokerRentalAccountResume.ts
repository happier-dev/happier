import { MANAGED_LIST_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';

import { hasActiveTerminalRecoveryKey } from '@/auth/terminal/resolveProvisioningMaterial';
import { log } from '@/log';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { bindUiBrokerAccountCustody } from '@/sync/ops/connectedAccounts/connectedAccountBroker';

import { settleUiBrokerRentalEnrollment } from './brokerRentalAccountEnrollment';
import { createManagedMachineActionClient, ManagedMachineActionError } from './managedMachineActions';

/** The retained rows carry the original press, so a newly opened App needs only its ordinary Account sign-in. */
export async function resumeUiBrokerRentals(scope: ServerAccountScope, managedIds?: readonly string[]): Promise<void> {
    const account = await captureLazyActionAccountContext(scope.serverId, undefined, undefined, scope);
    try {
        const { serverIdentityId: homeId } = account;
        const broker = bindUiBrokerAccountCustody(account);
        if (!homeId || !broker?.pin.rentalReceiptPublicKey || !hasActiveTerminalRecoveryKey(account.credentials)) return;
        if (!managedIds) {
            const { machines } = await createManagedMachineActionClient({ request: account.request }).execute(
                MANAGED_LIST_ACTION_ID_V1, { homeId });
            managedIds = machines.flatMap(read => 'machine' in read && read.machine.brokerRentalPending
                && read.machine.custodianAccountId === scope.accountId ? [read.machine.id] : []);
        }
        await Promise.all(managedIds.map(async managedId => {
            try { await settleUiBrokerRentalEnrollment({ account, managedId }); }
            catch (error) {
                if (error instanceof ManagedMachineActionError && error.code === 'managed_not_found') return;
                // The normal creation view surfaces the typed refusal. An unattended wake must not print its request or receipt.
                log.log('Retained Broker rental enrollment could not continue');
            }
        }));
    } finally { account.dispose(); }
}
