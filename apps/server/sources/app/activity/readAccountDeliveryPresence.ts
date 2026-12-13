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
import { storageSql } from '@/storage/storageSql';

function toSqlExistsBoolean(value: unknown): boolean {
    if (typeof value === 'boolean') return value;
    if (typeof value === 'number') return value !== 0;
    if (typeof value === 'bigint') return value !== 0n;
    throw new Error(`Unexpected SQL EXISTS boolean value: ${typeof value}`);
}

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
        const { sql, identifier } = storageSql();
        const presenceRows = await tx.$queryRaw<Array<{
            hasPersonal: unknown;
            hasWorkflowEdge: unknown;
            hasPushToken: unknown;
        }>>(sql.sql`SELECT
            EXISTS (
                SELECT 1 FROM ${identifier('AccountSessionFollow')}
                WHERE ${identifier('accountId')} = ${accountId}
                  AND ${identifier('sessionId')} IS NULL
            ) AS ${identifier('hasPersonal')},
            EXISTS (
                SELECT 1 FROM ${identifier('SessionFollowEdge')} e
                INNER JOIN ${identifier('Session')} s ON s.${identifier('id')} = e.${identifier('destinationSessionId')}
                WHERE s.${identifier('accountId')} = ${accountId}
                  AND e.${identifier('relation')} = ${'follower'}
                  AND e.${identifier('sourceWorkflowRunId')} IS NOT NULL
            ) AS ${identifier('hasWorkflowEdge')},
            EXISTS (
                SELECT 1 FROM ${identifier('AccountPushToken')}
                WHERE ${identifier('accountId')} = ${accountId}
            ) AS ${identifier('hasPushToken')}`);
        const presence = presenceRows[0];
        if (!presence) throw new Error('Account delivery presence probe returned no row');
        const hasPersonal = toSqlExistsBoolean(presence.hasPersonal);
        const hasWorkflowEdge = toSqlExistsBoolean(presence.hasWorkflowEdge);
        const hasPushToken = toSqlExistsBoolean(presence.hasPushToken);
        const catalog = currentness.status === 'ready'
            ? await readReservedAccountScopedKvRowWithModeInTx(tx, {
                accountId,
                mode: currentness.currentness.encryptionMode,
                physicalKey: NOTIFICATION_CHANNELS_ACCOUNT_KV_KEY_V1,
                domain: notificationChannelCatalogRowDomain,
            })
            : ({ status: 'account-inconsistent' as const });
        const channels = catalog.status === 'present' && catalog.envelope.t === 'plain'
            ? openNotificationChannelCatalogContentV1({ content: catalog.envelope, mode: 'plain', material: null }) : null;
        // A stored Unfollow is also an explicit policy. It must keep the
        // ordinary Workflow notification's Follow lookup on the live path.
        return {
            workflowReceivers: hasPersonal || hasWorkflowEdge,
            personalSources: hasPersonal,
            pushTokens: hasPushToken,
            // An absent row may still own legacy Settings data. Home cannot
            // determine membership of an E2EE or partial catalog.
            emptyNotificationChannelCatalogRevision: catalog.status === 'deleted' || catalog.status === 'present'
                && channels?.status === 'opened' && channels.record.channels.length === 0 ? catalog.revision : null,
            muteScopes: readPersistedFollowDeliveryMutesV1(account.deliveryMutes),
        };
    });
}
