import type { PluginCollectionSharingAddressV1, PluginCollectionSharingCensusResponseV1 } from '@happier-dev/protocol/plugins/data/collectionSharingV1';
import type { ResourceAccessRecipientCensusV1 } from '@happier-dev/protocol/teams/resourceGrantAccessV1';
import { isResourceRecipientEnvelopeOwedV1 } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';

import { readAccountResourceRecipientAdmissionsInTx } from '@/app/encryption/accountContentKeyAdmission';
import { RECIPIENT_READINESS_SELECT } from '@/app/session/encryption/sessionDataKeyRecipientProjection';
import {
    projectCurrentResourceRecipientEnvelope,
    projectResourceCensusAccount,
    projectResourceRecipientCensus,
    projectResourceRecipientCensusRow,
    projectResourceRecipientEnvelope,
    resolveResourceGrantAccessFromFacts,
    resolveResourceGrantAudienceFromFacts,
    type ResourceGrantAccess,
    type ResourceStoredRecipientEnvelope,
} from '@/app/teams/resourceGrantAccess';
import type { Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';

import { collectionGrantStorageAdapter } from './sharingStorage';

type CollectionRecipientAudience = Readonly<{
    access: ResourceGrantAccess;
    accountIds: readonly string[];
}>;
type CollectionRecipientAudienceResult =
    | Readonly<{ ok: true; value: CollectionRecipientAudience }>
    | Readonly<{ ok: false; error: 'collection_unavailable' }>;

type CensusAccount = ReturnType<typeof projectResourceCensusAccount>;
type CensusEnvelope = ResourceStoredRecipientEnvelope & Readonly<{ recipientAccountId: string }>;
type CollectionCensusFacts = Readonly<{
    access: ResourceGrantAccess;
    accounts: readonly CensusAccount[];
    envelopes: readonly CensusEnvelope[];
    ownerEnvelope: CensusEnvelope | undefined;
    callerDataEncryptionKey: Uint8Array | null;
}>;

export async function readCollectionRecipientAudiencesInTx(tx: Tx, actorAccountId: string, rowDbIds: readonly string[]) {
    const facts = await collectionGrantStorageAdapter.readAccessFactsBatchInTx(tx, rowDbIds);
    const results = new Map<string, CollectionRecipientAudienceResult>();
    for (const rowDbId of rowDbIds) {
        const row = facts.get(rowDbId);
        const access = row && resolveResourceGrantAccessFromFacts(row, actorAccountId);
        results.set(rowDbId, row && access?.encryptionMode
            ? { ok: true, value: { access, accountIds: resolveResourceGrantAudienceFromFacts(row) } }
            : { ok: false, error: 'collection_unavailable' });
    }
    return results;
}

/** All Collection census consumers share one capture of current Account admissions and stored wraps. */
export async function captureCollectionRecipientCensusesInTx(
    tx: Tx,
    actorAccountId: string,
    audiences: ReadonlyMap<string, CollectionRecipientAudience>,
) {
    const captured = new Map<string, CollectionCensusFacts>();
    if (audiences.size === 0) return captured;
    const accountIds = [...new Set([...audiences.values()].flatMap(value => value.accountIds))].sort();
    const admissions = await readAccountResourceRecipientAdmissionsInTx(tx, accountIds);
    const accountsById = new Map<string, CensusAccount>();
    for (const ids of portableQueryChunks({ values: accountIds, bindingsPerValue: 1, fixedBindings: 2 })) {
        const accounts = await tx.account.findMany({ where: { id: { in: [...ids] } }, select: RECIPIENT_READINESS_SELECT });
        for (const account of accounts) accountsById.set(account.id, projectResourceCensusAccount(account, admissions.get(account.id)));
    }
    const envelopesByRow = new Map<string, CensusEnvelope[]>();
    for (const ids of portableQueryChunks({ values: [...audiences.keys()], bindingsPerValue: 1, fixedBindings: 1 })) {
        const envelopes = await tx.pluginCollectionKeyEnvelope.findMany({ where: { rowDbId: { in: [...ids] } }, select: {
            rowDbId: true, recipientAccountId: true, encryptedDataKey: true, recipientContentPublicKeyFingerprint: true,
        } });
        for (const envelope of envelopes) {
            const rowEnvelopes = envelopesByRow.get(envelope.rowDbId);
            if (rowEnvelopes) rowEnvelopes.push(envelope);
            else envelopesByRow.set(envelope.rowDbId, [envelope]);
        }
    }

    for (const [rowDbId, { access, accountIds }] of audiences) {
        const envelopes = envelopesByRow.get(rowDbId) ?? [];
        const ownerEnvelope = envelopes.find(envelope => envelope.recipientAccountId === access.ownerAccountId);
        const callerEnvelope = envelopes.find(envelope => envelope.recipientAccountId === actorAccountId);
        const caller = accountsById.get(actorAccountId);
        captured.set(rowDbId, { access, ownerEnvelope, envelopes,
            accounts: [...new Set(accountIds)].sort().flatMap(id => accountsById.get(id) ?? []),
            callerDataEncryptionKey: caller && callerEnvelope
                ? projectResourceRecipientEnvelope(caller.account, callerEnvelope, caller.readiness, caller.currentRecipient)
                : null });
    }
    return captured;
}

type CollectionRecipientCensusResult =
    | Readonly<{ ok: true; value: ResourceAccessRecipientCensusV1 }>
    | Readonly<{ ok: false; error: 'collection_content_unavailable' }>;

export function projectCollectionRecipientCensus(facts: CollectionCensusFacts): CollectionRecipientCensusResult {
    const { access, accounts, ownerEnvelope, envelopes, callerDataEncryptionKey } = facts;
    const ownerDataEncryptionKey = ownerEnvelope?.encryptedDataKey ?? new Uint8Array();
    if (access.encryptionMode === 'e2ee' && !ownerEnvelope && access.level === 'owner') {
        return { ok: true, value: { ownerAccountId: access.ownerAccountId, access: access.level, encryptionMode: 'e2ee',
            dataEncryptionKey: null, callerDataEncryptionKey: null,
            recipients: accounts.map(recipient => projectResourceRecipientCensusRow({ ...recipient, access, ownerDataEncryptionKey })) } };
    }
    const result = projectResourceRecipientCensus({ access, accounts, ownerDataEncryptionKey, callerDataEncryptionKey, envelopes });
    return result.ok ? result : { ok: false, error: 'collection_content_unavailable' };
}

export type CollectionRecipientRepairTarget = Readonly<{
    rowDbId: string;
    address: PluginCollectionSharingAddressV1;
}>;

/** Select work from the admitted encrypted page in a separate read snapshot. */
export async function readOwedCollectionRecipientCensusesInTx(
    tx: Tx,
    actorAccountId: string,
    targets: readonly CollectionRecipientRepairTarget[],
): Promise<PluginCollectionSharingCensusResponseV1[]> {
    const results = await readCollectionRecipientAudiencesInTx(tx, actorAccountId, targets.map(target => target.rowDbId));
    const audiences = new Map<string, CollectionRecipientAudience>();
    for (const { rowDbId, address } of targets) {
        const admitted = results.get(rowDbId);
        if (!admitted?.ok) continue;
        const { access } = admitted.value;
        if (access.level !== 'view' && access.encryptionMode === 'e2ee' && access.ownerAccountId === address.ownerAccountId) {
            audiences.set(rowDbId, admitted.value);
        }
    }
    const captured = await captureCollectionRecipientCensusesInTx(tx, actorAccountId, audiences);
    const owed: PluginCollectionSharingCensusResponseV1[] = [];
    for (const { rowDbId, address } of targets) {
        const facts = captured.get(rowDbId);
        if (!facts?.ownerEnvelope || (facts.access.level !== 'owner' && !facts.callerDataEncryptionKey)) continue;
        const envelopes = new Map(facts.envelopes.map(envelope => [envelope.recipientAccountId, envelope]));
        const accounts = facts.accounts.filter(({ account, readiness, currentRecipient }) => {
            if (!currentRecipient || account.id === address.ownerAccountId) return false;
            const envelope = envelopes.get(account.id);
            return isResourceRecipientEnvelopeOwedV1({
                contentKey: readiness, signedXWingRecipient: currentRecipient.signedXWingRecipient,
                contentPublicKeyFingerprint: currentRecipient.recipient.bindingFingerprint,
                recipientContentPublicKeyFingerprint: envelope?.recipientContentPublicKeyFingerprint ?? null,
                encryptedDataKey: envelope
                    ? projectCurrentResourceRecipientEnvelope(account, envelope, readiness, currentRecipient)
                    : null,
            });
        });
        if (accounts.length === 0) continue;
        const projected = projectCollectionRecipientCensus({ ...facts, accounts });
        if (projected.ok) owed.push({ ...address, ...projected.value });
    }
    return owed;
}
