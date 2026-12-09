import { computeContentPublicKeyFingerprint } from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';
import {
    openPrivateLabelV1,
    sealPrivateLabelV1,
    type PrivateLabelStoredV1,
} from '@happier-dev/protocol/crypto/privateLabelV1';
import type { AccountEncryptionMigratePrivateLabelsDirectiveV1, AccountEncryptionMigratePrivateLabelSourceV1 } from '@happier-dev/protocol/account/encryptionMigrate';
import { pqcWriterActivationEnabled } from '@happier-dev/protocol/crypto/pqcWriterActivation';
import { sealAccountRecipientDataKey, type VerifiedOtherResourceRecipientV1 } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';

import { encodeBase64 } from '@/encryption/base64';
import { getRandomBytes } from '@/platform/cryptoRandom';
import type { Encryption } from '@/sync/encryption/encryption';
import {
    assertAccountEncryptionMigrationScopeCurrent,
    type AccountEncryptionMigrationScope,
} from '@/sync/domains/settings/scope/accountSettingsScope';

export type AccountEncryptionMigrationPrivateLabelCandidate = AccountEncryptionMigratePrivateLabelSourceV1;

function privateLabelBinding(
    candidate: AccountEncryptionMigrationPrivateLabelCandidate,
) {
    return { entity: candidate.entity, field: candidate.field, id: candidate.id } as const;
}

function migrationItem(
    candidate: AccountEncryptionMigrationPrivateLabelCandidate,
    label: PrivateLabelStoredV1,
): AccountEncryptionMigratePrivateLabelsDirectiveV1['items'][number] {
    if (candidate.entity === 'account_api_token') {
        return {
            entity: 'account_api_token',
            field: 'label',
            id: candidate.id,
            expectedLabel: candidate.label,
            label,
        };
    }
    if (candidate.entity === 'account_directory_home') {
        return {
            entity: 'account_directory_home',
            field: 'label',
            id: candidate.id,
            expectedLabel: candidate.label,
            label,
        };
    }
    return {
        entity: 'machine_pool',
        field: candidate.field,
        id: candidate.id,
        expectedLabel: candidate.label,
        label,
    };
}

function unavailable(): never {
    throw new Error('private_label_migration_unavailable');
}

async function openSourceLabel(
    params: Readonly<{
        candidate: AccountEncryptionMigrationPrivateLabelCandidate;
        fromMode: 'plain' | 'e2ee';
        sourceEncryption: Encryption | null;
        scope: AccountEncryptionMigrationScope;
    }>,
): Promise<string> {
    const binding = privateLabelBinding(params.candidate);
    if (params.candidate.label.content.t === 'plain') {
        const value = openPrivateLabelV1({ binding, label: params.candidate.label,
            readPolicy: { kind: 'account-owned', contentEncryptionMode: params.fromMode } });
        return value === null ? unavailable() : value;
    }
    if (!params.candidate.label.recipientEnvelope) {
        unavailable();
    }
    if (!params.sourceEncryption) unavailable();
    assertAccountEncryptionMigrationScopeCurrent(params.scope);
    const dataKey = await params.sourceEncryption.decryptEncryptionKey(
        params.candidate.label.recipientEnvelope.encryptedDataKey,
        { ...params.scope.scope, dataKeyPurpose: 'private-label', workClass: 'interactive' },
    );
    assertAccountEncryptionMigrationScopeCurrent(params.scope);
    if (!dataKey) unavailable();
    try {
        const value = openPrivateLabelV1({ binding, label: params.candidate.label, dataKey,
            readPolicy: { kind: 'account-owned', contentEncryptionMode: params.fromMode } });
        return value === null ? unavailable() : value;
    } finally {
        dataKey.fill(0);
    }
}

/**
 * Converts Account-owned reader projections with the explicit source and
 * target key material captured for one Account-mode transition.
 */
export async function buildAccountEncryptionPrivateLabelsDirective(
    params: Readonly<{
        accountId: string;
        fromMode: 'plain' | 'e2ee';
        toMode: 'plain' | 'e2ee';
        candidates: readonly AccountEncryptionMigrationPrivateLabelCandidate[];
        sourceEncryption: Encryption | null;
        targetEncryption: Encryption | null;
        targetAccountRecipient?: VerifiedOtherResourceRecipientV1;
        scope: AccountEncryptionMigrationScope;
    }>,
): Promise<AccountEncryptionMigratePrivateLabelsDirectiveV1 | undefined> {
    if (params.candidates.length === 0) return undefined;
    const items: AccountEncryptionMigratePrivateLabelsDirectiveV1['items'][number][] = [];
    for (const candidate of params.candidates) {
        assertAccountEncryptionMigrationScopeCurrent(params.scope);
        const binding = privateLabelBinding(candidate);
        const value = await openSourceLabel({
            candidate,
            fromMode: params.fromMode,
            sourceEncryption: params.sourceEncryption,
            scope: params.scope,
        });
        assertAccountEncryptionMigrationScopeCurrent(params.scope);
        if (params.toMode === 'plain') {
            items.push(migrationItem(candidate, sealPrivateLabelV1({ mode: 'plain', binding, value })));
            continue;
        }
        const dataKey = getRandomBytes(32);
        try {
            let envelope: PrivateLabelStoredV1['recipients'][number]['envelope'];
            if (pqcWriterActivationEnabled) {
                const target = params.targetAccountRecipient;
                const sealed = await sealAccountRecipientDataKey({
                    recipient: target?.recipientAccountId === params.accountId ? { kind: 'other', recipient: target }
                        : { kind: 'unavailable', reason: 'encryption_setup_required' },
                    purpose: 'private-label', dataKey, randomBytes: getRandomBytes,
                });
                // Private labels carry the Account address alongside the two-field envelope.
                envelope = { encryptedDataKey: sealed.encryptedDataKey,
                    recipientContentPublicKeyFingerprint: sealed.recipientContentPublicKeyFingerprint };
            } else {
                if (!params.targetEncryption) unavailable();
                const encryptedDataKey = await params.targetEncryption.encryptEncryptionKey(dataKey, { suite: 'legacy', purpose: 'private-label' });
                envelope = { encryptedDataKey: encodeBase64(encryptedDataKey, 'base64'),
                    recipientContentPublicKeyFingerprint: computeContentPublicKeyFingerprint(params.targetEncryption.contentDataKey) };
            }
            assertAccountEncryptionMigrationScopeCurrent(params.scope);
            items.push(migrationItem(candidate, sealPrivateLabelV1({
                mode: 'e2ee', binding, value, dataKey,
                recipients: [{ accountId: params.accountId, envelope }],
                randomBytes: getRandomBytes,
            })));
        } finally {
            dataKey.fill(0);
        }
    }
    return { items };
}
