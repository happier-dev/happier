import { ACCOUNT_PUSH_REGISTRATIONS_CHANGE_ENTITY_ID } from '@happier-dev/protocol/sessions/follow/accountActivityDeliveryPresenceV1';
import { markAccountProjectionChanges } from '@/app/changes/markAccountChanged';
import type { Tx } from '@/storage/inTx';

export async function markAccountPushRegistrationsChanged(tx: Tx, accountIds: readonly string[]): Promise<void> {
    await markAccountProjectionChanges(tx, 'account', new Map([[ACCOUNT_PUSH_REGISTRATIONS_CHANGE_ENTITY_ID, accountIds]]));
}
