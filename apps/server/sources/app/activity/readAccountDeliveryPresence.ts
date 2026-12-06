import { isActiveHomeAccountStatus } from '@happier-dev/protocol/home/governance';
import {
    NOTIFICATION_CHANNELS_ACCOUNT_KV_KEY_V1,
    openNotificationChannelCatalogContentV1,
} from '@happier-dev/protocol/account/settings/notificationChannelRecordV1';
import type { AccountActivityDeliveryPresenceV1 } from '@happier-dev/protocol/sessions/follow/accountActivityDeliveryPresenceV1';
import { readPersistedFollowDeliveryMutesV1 } from '@happier-dev/protocol/sessions/follow/sessionDeliveryMuteV1';
import { notificationChannelCatalogRowDomain } from '@/app/account/notifications/channelRows';
import { deriveAccountEncryptionCurrentnessFromRow } from '@/app/encryption/accountContentKeyAdmission';
import { readReservedAccountScopedKvRowWithModeInTx } from '@/app/kv/reservedAccountScopedKvRow';
import { inReadSnapshot } from '@/storage/inTx';

export async function readAccountDeliveryPresence(accountId: string): Promise<AccountActivityDeliveryPresenceV1 | null> {
    return await inReadSnapshot(async tx => {
        const account = await tx.account.findUnique({
            where: { id: accountId },
            select: {
                status: true,
                deliveryMutes: true,
                encryptionMode: true,
                publicKey: true,
                contentPublicKey: true,
                contentPublicKeySig: true,
            },
        });
        if (!account || !isActiveHomeAccountStatus(account.status)) return null;
        const currentness = deriveAccountEncryptionCurrentnessFromRow(account);
        const [personal, workflowEdge, registration, catalog] = await Promise.all([
            tx.accountSessionFollow.findFirst({ where: { accountId, sessionId: null }, select: { id: true } }),
            tx.sessionFollowEdge.findFirst({ where: { destinationSession: { accountId }, relation: 'follower', sourceWorkflowRunId: { not: null } },
                select: { sourceWorkflowRunId: true } }),
            tx.accountPushToken.findFirst({ where: { accountId }, select: { id: true } }),
            currentness.status === 'ready'
                ? readReservedAccountScopedKvRowWithModeInTx(tx, {
                    accountId,
                    mode: currentness.currentness.encryptionMode,
                    physicalKey: NOTIFICATION_CHANNELS_ACCOUNT_KV_KEY_V1,
                    domain: notificationChannelCatalogRowDomain,
                })
                : Promise.resolve({ status: 'account-inconsistent' as const }),
        ]);
        const channels = catalog.status === 'present' && catalog.envelope.t === 'plain'
            ? openNotificationChannelCatalogContentV1({ content: catalog.envelope, mode: 'plain', material: null }) : null;
        // A stored Unfollow is also an explicit policy. It must keep the
        // ordinary Workflow notification's Follow lookup on the live path.
        return {
            workflowReceivers: personal !== null || workflowEdge !== null,
            personalSources: personal !== null,
            pushTokens: registration !== null,
            // An absent row may still own legacy Settings data. Home cannot
            // determine membership of an E2EE or partial catalog.
            emptyNotificationChannelCatalogRevision: catalog.status === 'deleted' || catalog.status === 'present'
                && channels?.status === 'opened' && channels.record.channels.length === 0 ? catalog.revision : null,
            muteScopes: readPersistedFollowDeliveryMutesV1(account.deliveryMutes),
        };
    });
}
