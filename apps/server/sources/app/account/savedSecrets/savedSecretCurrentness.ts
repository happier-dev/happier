import { ENCRYPTED_DATA_KEY_OTHER_TAG, readEncryptedDataKeyEnvelopeV1Tag } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';

import { readCurrentAccountResourceRecipientsInTx } from '@/app/encryption/accountContentKeyAdmission';
import { deriveAccountRecipientEnvelopeReadinessFromRow, type AccountRecipientEnvelopeReadinessRow } from '@/app/encryption/accountRecipientEnvelopeReadiness';
import { projectResourceRecipientEnvelope, type ResourceStoredRecipientEnvelope } from '@/app/teams/resourceGrantAccess';
import type { Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';

/** A stored Saved Secret selection is current only for its exact owner and revision. */
export async function areSavedSecretRevisionsCurrentInTx(
    tx: Tx,
    ownerAccountId: string,
    selected: readonly Readonly<{ resourceId: string; resourceRevision: number }>[],
): Promise<boolean> {
    const revisions = new Map<string, number>();
    const resourceIds = [...new Set(selected.map(resource => resource.resourceId))];
    for (const chunk of portableQueryChunks({ values: resourceIds, bindingsPerValue: 1, fixedBindings: 1 })) {
        const resources = await tx.savedSecretResource.findMany({
            where: { ownerAccountId, id: { in: [...chunk] } },
            select: { id: true, revision: true },
        });
        for (const resource of resources) revisions.set(resource.id, resource.revision);
    }
    return selected.every(resource => revisions.get(resource.resourceId) === resource.resourceRevision);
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
        const encryptedDataKey = projectResourceRecipientEnvelope(reader, envelope, readiness, recipient);
        return { status: encryptedDataKey ? 'ready' : 'preparing_encrypted_access', encryptedDataKey };
    };
}
