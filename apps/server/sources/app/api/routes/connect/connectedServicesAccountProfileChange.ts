import { randomUUID } from "node:crypto";

import { isServerFeatureEnabledForRequest, readHomeEffectiveEnv } from "@/app/features/catalog/serverFeatureGate";
import { markAccountChanged, markAccountsChanged, type AccountChangePublication } from "@/app/changes/markAccountChanged";
import { buildUpdateAccountUpdate, eventRouter } from "@/app/events/eventRouter";
import { afterTx, inReadSnapshot, type Tx } from "@/storage/inTx";
import { buildAccountConnectedServicesProjection } from "../account/connectedServicesProjection";
import { readAccountCredentialSourceWakeRecipientsInTx, type AccountCredentialSourceChange } from "@/app/teams/teamChanges";
import type { QualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';
import type { QualifiedConnectedAccountServiceRef } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { buildConnectedServicesAccountChangeV1 } from '@happier-dev/protocol/changes';
import { logger } from '@/utils/logging/log';

export async function recordConnectedServiceAccountProfileChange(params: Readonly<{
    tx: Tx;
    accountId: string;
    service?: QualifiedConnectedAccountServiceRef;
    reason?: 'credential-create' | 'credential-replace' | 'credential-delete' | 'credential-health'
        | 'legacy-credential' | 'configuration' | 'group' | 'group-delete' | 'encryption-migration';
    connectedAccountSignIn?: QualifiedConnectedAccountRef;
    /** The source owner's observation; omitted means the Team-read source may have changed. */
    sourceChange?: AccountCredentialSourceChange;
}>): Promise<AccountChangePublication> {
    const sourceRecipients = await readAccountCredentialSourceWakeRecipientsInTx(params.tx, {
        accountId: params.accountId,
        service: params.service,
        change: params.sourceChange ?? 'source',
    });
    const cursor = await markAccountChanged(params.tx, {
        accountId: params.accountId,
        ...(params.connectedAccountSignIn ? { connectedAccountSignIn: params.connectedAccountSignIn } : {}),
        ...buildConnectedServicesAccountChangeV1(params.service, { sharedSource: sourceRecipients.length > 0 }),
    });
    // Team readers learn that a shared source changed without seeing the custodian's service identity.
    await markAccountsChanged(params.tx, {
        accountIds: sourceRecipients.filter(id => id !== params.accountId),
        ...buildConnectedServicesAccountChangeV1(undefined, { sharedSource: true }),
    });
    afterTx(params.tx, () => {
        logger.debug({ reason: params.reason ?? 'unspecified', serviceKind: params.service?.localId ?? null },
            'Connected service Account change committed');
        // Released 0.2 UI (ui-web-v0.2.23+) and CLI (cli-v0.2.22+) sockets without
        // Account Stored Content V3 consume `update-account` connectedServicesV2
        // (`docs/compatibility.md#connected-service-account-updates-unreleased-03`).
        // Remove this projection once 0.2 clients without V3 are retired.
        const committedCursor = cursor.resolveCursor();
        void (async () => {
            try {
                if (!await eventRouter.hasLegacyAccountProfileRecipients(params.accountId)) return;
                const projection = await inReadSnapshot(async (readTx) => {
                    const env = await readHomeEffectiveEnv({ tx: readTx });
                    return await buildAccountConnectedServicesProjection({
                        tx: readTx,
                        accountId: params.accountId,
                        includeGroups: isServerFeatureEnabledForRequest("connectedServices.accountGroups", env),
                        env,
                    });
                });
                const payload = buildUpdateAccountUpdate(
                    params.accountId,
                    projection,
                    committedCursor,
                    randomUUID(),
                );
                eventRouter.emitUpdate({
                    userId: params.accountId,
                    recipientFilter: { type: "legacy-account-profile" },
                    payload,
                });
            } catch (error) {
                logger.warn({ err: error, accountId: params.accountId },
                    'Failed to emit legacy connected service Account profile update');
            }
        })();
    });
    return cursor;
}
