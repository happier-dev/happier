import { ENCRYPTED_DATA_KEY_OTHER_TAG, readEncryptedDataKeyEnvelopeV1Tag } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';

import { readCurrentAccountResourceRecipientsInTx } from '@/app/encryption/accountContentKeyAdmission';
import { deriveAccountRecipientEnvelopeReadinessFromRow, type AccountRecipientEnvelopeReadinessRow } from '@/app/encryption/accountRecipientEnvelopeReadiness';
import { projectResourceRecipientEnvelope, type ResourceRecipientEnvelopeUse, type ResourceStoredRecipientEnvelope } from '@/app/teams/resourceGrantAccess';
import type { Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';

/** A stored Saved Secret selection is current only for its exact owner and revision. */
export async function areSavedSecretRevisionsCurrentInTx(
    tx: Tx,
    selected: readonly Readonly<{ ownerAccountId: string; resourceId: string; resourceRevision: number }>[],
): Promise<boolean> {
    const resourceIdsByOwner = new Map<string, Set<string>>();
    for (const { ownerAccountId, resourceId } of selected) {
        const resourceIds = resourceIdsByOwner.get(ownerAccountId) ?? new Set<string>();
        resourceIds.add(resourceId);
        resourceIdsByOwner.set(ownerAccountId, resourceIds);
    }
    const ownerQueries = [...resourceIdsByOwner].flatMap(([ownerAccountId, resourceIds]) =>
        portableQueryChunks({ values: [...resourceIds], bindingsPerValue: 1, fixedBindings: 2 }).map(ids => ({
            ownerAccountId, id: { in: [...ids] },
        })),
    );
    const rowsById = new Map<string, Readonly<{ ownerAccountId: string; revision: number }>>();
    for (const chunk of portableQueryChunks({ values: ownerQueries, bindingsPerValue: query => 1 + query.id.in.length, fixedBindings: 1 })) {
        const rows = await tx.savedSecretResource.findMany({
            where: { OR: [...chunk] },
            select: { id: true, ownerAccountId: true, revision: true },
        });
        for (const row of rows) rowsById.set(row.id, row);
    }
    return selected.every(({ resourceId, ownerAccountId, resourceRevision }) => {
        const row = rowsById.get(resourceId);
        return row?.ownerAccountId === ownerAccountId && row.revision === resourceRevision;
    });
}

export type EncryptedSavedSecretMaterialStatus =
    | 'ready'
    | 'preparing_encrypted_access'
    | 'recipient_mode_unsupported'
    | 'update_required';

/** Capture the reader binding once, over the Saved Secrets already admitted in this transaction. */
export async function captureSavedSecretRecipientCurrentnessInTx(
    tx: Tx,
    accountId: string,
    account: AccountRecipientEnvelopeReadinessRow | null,
    rows: readonly Readonly<{ encryptionMode: string; keyEnvelopes?: readonly ResourceStoredRecipientEnvelope[] }>[],
) {
    const readiness = account && rows.length ? deriveAccountRecipientEnvelopeReadinessFromRow(account) : null;
    const recipient = account?.encryptionMode === 'e2ee' && rows.some(row => {
        const envelope = row.keyEnvelopes?.[0];
        return row.encryptionMode === 'e2ee' && envelope
            && readEncryptedDataKeyEnvelopeV1Tag(envelope.encryptedDataKey) === ENCRYPTED_DATA_KEY_OTHER_TAG;
    }) ? (await readCurrentAccountResourceRecipientsInTx(tx, [accountId])).get(accountId) : undefined;
    const reader = account && { ...account, id: accountId };

    return function projectRecipientEnvelope(
        envelope: ResourceStoredRecipientEnvelope | null,
        use: ResourceRecipientEnvelopeUse = 'current_only',
    ): Readonly<{ status: EncryptedSavedSecretMaterialStatus; encryptedDataKey: Uint8Array<ArrayBuffer> | null }> {
        if (!reader || !readiness) return { status: 'update_required', encryptedDataKey: null };
        if (readiness.status === 'unavailable' && !recipient) {
            const status = readiness.reason === 'plain_account' ? 'recipient_mode_unsupported'
                : readiness.reason === 'encryption_setup_required' ? 'preparing_encrypted_access' : 'update_required';
            return { status, encryptedDataKey: null };
        }
        if (!envelope) return { status: 'preparing_encrypted_access', encryptedDataKey: null };
        if (readEncryptedDataKeyEnvelopeV1Tag(envelope.encryptedDataKey) === null) {
            return { status: 'update_required', encryptedDataKey: null };
        }
        const encryptedDataKey = projectResourceRecipientEnvelope(reader, envelope, readiness, recipient, use);
        return { status: encryptedDataKey ? 'ready' : 'preparing_encrypted_access', encryptedDataKey };
    };
}
