import { randomUUID } from "node:crypto";

import { isServerFeatureEnabledForRequest, readHomeEffectiveEnv } from "@/app/features/catalog/serverFeatureGate";
import { markAccountChanged, markAccountsChanged, type AccountChangePublication } from "@/app/changes/markAccountChanged";
import { buildUpdateAccountUpdate, eventRouter } from "@/app/events/eventRouter";
import { afterTx, type Tx } from "@/storage/inTx";
import { buildAccountConnectedServicesProjection } from "../account/connectedServicesProjection";
import { readAccountCredentialSourceWakeRecipientsInTx, type AccountCredentialSourceChange } from "@/app/teams/teamChanges";
import type { QualifiedConnectedAccountServiceRef } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { buildConnectedServicesAccountChangeV1 } from '@happier-dev/protocol/changes';
import { logger } from '@/utils/logging/log';

export async function recordConnectedServiceAccountProfileChange(params: Readonly<{
    tx: Tx;
    accountId: string;
    service?: QualifiedConnectedAccountServiceRef;
    reason?: 'credential-create' | 'credential-replace' | 'credential-delete' | 'credential-health'
        | 'legacy-credential' | 'configuration' | 'group' | 'group-delete' | 'encryption-migration';
    /** The source owner's observation; omitted means the Team-read source may have changed. */
    sourceChange?: AccountCredentialSourceChange;
}>): Promise<AccountChangePublication> {
    const env = await readHomeEffectiveEnv({ tx: params.tx });
    const projection = await buildAccountConnectedServicesProjection({
        tx: params.tx,
        accountId: params.accountId,
        includeGroups: isServerFeatureEnabledForRequest("connectedServices.accountGroups", env),
        env,
    });
    const sourceRecipients = await readAccountCredentialSourceWakeRecipientsInTx(params.tx, {
        accountId: params.accountId,
        service: params.service,
        change: params.sourceChange ?? 'source',
    });
    const cursor = await markAccountChanged(params.tx, {
        accountId: params.accountId,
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
        const payload = buildUpdateAccountUpdate(
            params.accountId,
            projection,
            cursor.resolveCursor(),
            randomUUID(),
        );
        eventRouter.emitUpdate({
            userId: params.accountId,
            recipientFilter: { type: "user-machine-scoped-only" },
            payload,
        });
        eventRouter.emitUpdate({
            userId: params.accountId,
            recipientFilter: { type: "user-scoped-only" },
            payload,
        });
    });
    return cursor;
}
