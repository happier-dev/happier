import { readCurrentAccountResourceRecipientsInTx } from '@/app/encryption/accountContentKeyAdmission';
import { ENCRYPTED_DATA_KEY_OTHER_TAG } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import * as privacyKit from 'privacy-kit';
import type { Prisma } from '@prisma/client';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import type { Tx } from '@/storage/inTx';
import { resolveEffectiveAccountEncryptionModeFromAccountRow } from '@/app/encryption/accountEncryptionMode';
import { projectResourceGrantRows, resourceGrantCallerTeams, resolveResourceGrantAccessFromFacts, withoutRefusedTeamGrants, resolveResourceGrantAudienceInTx, resolveResourceGrantAudienceFromFacts,
    projectResourceRecipientEnvelope, type ResourceGrantAccessFacts, type ResourceGrantStorageAdapter,
    type ResourceRecipientEnvelopeStorageAdapter, type ResourceRecipientEnvelopeUse } from '@/app/teams/resourceGrantAccess';
import { resourceGrantCredentialRelationsSelect } from '@/app/teams/resourceGrantRelationsSelect';
import { findSignInTeamId, readRefusedTeamCredentialsInTx, type SessionAccessAuthentication, type TeamCredentialRefusal } from '@/app/session/access/sessionAccessAuthentication';
import type { ResourceRecipientKeyEnvelopeInputV1 } from '@happier-dev/protocol/teams/resourceGrantAccessV1';
import { RECIPIENT_READINESS_SELECT } from '@/app/session/encryption/sessionDataKeyRecipientProjection';
import { deriveAccountRecipientEnvelopeReadinessFromRow, type AccountRecipientEnvelopeReadiness, type AccountRecipientEnvelopeReadinessRow } from '@/app/encryption/accountRecipientEnvelopeReadiness';
import { markAccountsChanged } from '@/app/changes/markAccountChanged';
import { buildPluginDomainAccountChangeEntityId, type PluginDomainDataCollectionChangeHint } from '@happier-dev/protocol/changes/pluginDomain';
import { PLUGIN_COLLECTION_CHANGE_MAX_ROW_IDS_V1 } from '@happier-dev/protocol/plugins/data/collectionLimitsV1';

export function collectionAccessFactsSelect(actorAccountId?: string) {
    return { id: true, accountId: true, account: { select: { encryptionMode: true } },
        grants: resourceGrantCredentialRelationsSelect(actorAccountId) } as const;
}
async function readFactsBatch(tx: Tx, rowDbIds: readonly string[], actorAccountId?: string) {
    return tx.pluginCollectionRow.findMany({ where: { id: { in: [...rowDbIds] }, deletedAt: null }, select: collectionAccessFactsSelect(actorAccountId) });
}
export function collectionGrantFacts(row: Awaited<ReturnType<typeof readFactsBatch>>[number]): ResourceGrantAccessFacts {
    const mode = resolveEffectiveAccountEncryptionModeFromAccountRow(row.account);
    return { ownerAccountId: row.accountId, encryptionMode: mode.status === 'ready' ? mode.mode : null,
        ...projectResourceGrantRows(row.grants) };
}
type CollectionGrantRow = Parameters<typeof collectionGrantFacts>[0];

/**
 * The caller's access to loaded rows, with their credential qualified once for all of them. A Team that
 * refuses it opens nothing to them; server work without a request credential keeps what a Team shares.
 */
export async function admitCollectionRowsInTx(tx: Tx, rows: readonly CollectionGrantRow[], actorAccountId: string, authentication?: SessionAccessAuthentication) {
    return admitCollectionRows(actorAccountId, authentication && await readRefusedTeamCredentialsInTx(tx, { accountId: actorAccountId, authentication,
        teams: rows.filter(row => row.accountId !== actorAccountId).flatMap(row => resourceGrantCallerTeams(row.grants, actorAccountId)) }));
}

/** The same decision for a list that already knows which Teams refuse the caller. */
export function admitCollectionRows(actorAccountId: string, refused: ReadonlyMap<string, TeamCredentialRefusal> | undefined) {
    const accessWithout = (row: CollectionGrantRow, withheld: typeof refused) => resolveResourceGrantAccessFromFacts(collectionGrantFacts(
        withheld?.size ? { ...row, grants: withoutRefusedTeamGrants(row.grants, withheld) } : row), actorAccountId);
    return {
        accessTo: (row: CollectionGrantRow) => accessWithout(row, refused),
        signInTeamIdFor: (row: CollectionGrantRow) => findSignInTeamId(refused, withheld => accessWithout(row, withheld)),
    };
}
export const collectionGrantStorageAdapter: ResourceGrantStorageAdapter = {
    async readAccessFactsBatchInTx(tx, rowDbIds, actorAccountId) {
        const facts = new Map<string, ResourceGrantAccessFacts>();
        for (const ids of portableQueryChunks({ values: [...new Set(rowDbIds)], bindingsPerValue: 1,
            fixedBindings: actorAccountId === undefined ? 0 : 3 })) {
            for (const row of await readFactsBatch(tx, ids, actorAccountId)) facts.set(row.id, collectionGrantFacts(row));
        }
        return facts;
    },
    async readAccessFactsInTx(tx, rowDbId, actorAccountId) {
        return (await collectionGrantStorageAdapter.readAccessFactsBatchInTx(tx, [rowDbId], actorAccountId)).get(rowDbId) ?? null;
    },
};
export async function resolveCollectionAudienceInTx(tx: Tx, rowDbId: string) {
    return resolveResourceGrantAudienceInTx(tx, collectionGrantStorageAdapter, rowDbId);
}

/** Entry admission reads only the sharing facts of rows this writer can change. */
export async function readCollectionSharingAudienceInTx(tx: Tx, where: Prisma.PluginCollectionRowWhereInput) {
    const audiences = await readCollectionSharingAudiencesInTx(tx, where);
    return [...new Set([...audiences.values()].flat())];
}

/** Projects each plugin's own audience from a set read for independent writers. */
export async function readCollectionSharingAudiencesInTx(tx: Tx, where: Prisma.PluginCollectionRowWhereInput) {
    const rows = await tx.pluginCollectionRow.findMany({ where: { AND: [where,
        { grants: { some: {} } }] },
        select: { ...collectionAccessFactsSelect(), pluginId: true } });
    const audiences = new Map<string, Set<string>>();
    for (const row of rows) {
        const audience = audiences.get(row.pluginId) ?? new Set<string>();
        for (const accountId of resolveResourceGrantAudienceFromFacts(collectionGrantFacts(row))) audience.add(accountId);
        audiences.set(row.pluginId, audience);
    }
    return new Map([...audiences].map(([pluginId, audience]) => [pluginId, [...audience]]));
}

function collectionSharingPublishSelect() {
    return {
        ...collectionAccessFactsSelect(),
        pluginId: true,
        collectionId: true,
        rowId: true,
        contractDigest: true,
        revision: true,
    } as const;
}

type CollectionSharingPublishRow = Awaited<ReturnType<typeof readCollectionSharingPublishRowInTx>>;

async function readCollectionSharingPublishRowInTx(tx: Tx, rowDbId: string) {
    return tx.pluginCollectionRow.findUnique({
        where: { id: rowDbId },
        select: collectionSharingPublishSelect(),
    });
}

async function publishLoadedCollectionSharingRowChangedInTx(
    tx: Tx,
    row: NonNullable<CollectionSharingPublishRow>,
    additionalAccountIds: readonly string[] = [],
    options?: Readonly<{ ownerAlreadyPublished: boolean }>,
) {
    const audience = resolveResourceGrantAudienceFromFacts(collectionGrantFacts(row));
    const hint = { pluginDomain: 'dataCollection' as const, pluginId: row.pluginId, collectionId: row.collectionId,
        contractDigest: row.contractDigest, revision: row.revision, rowIds: [row.rowId] };
    const recipients = [...new Set([...audience, ...additionalAccountIds])]
        .filter(accountId => !options?.ownerAlreadyPublished || accountId !== row.accountId);
    await markAccountsChanged(tx, { kind: 'pluginDomain', accountIds: recipients,
        entityId: buildPluginDomainAccountChangeEntityId(hint), hint });
}

/** Grant, body and recipient changes publish the same content-free row identity. */
export async function publishCollectionSharingChangedInTx(tx: Tx, rowDbId: string, additionalAccountIds: readonly string[] = [],
    options?: Readonly<{ ownerAlreadyPublished: boolean }>) {
    const row = await readCollectionSharingPublishRowInTx(tx, rowDbId);
    if (!row) return;
    await publishLoadedCollectionSharingRowChangedInTx(tx, row, additionalAccountIds, options);
}

async function publishLoadedCollectionSharingRowsChangedInTx(
    tx: Tx,
    rows: readonly NonNullable<CollectionSharingPublishRow>[],
    options?: Readonly<{ ownerAlreadyPublished: boolean }>,
): Promise<void> {
    if (rows.length === 0) return;
    if (rows.length === 1) {
        await publishLoadedCollectionSharingRowChangedInTx(tx, rows[0]!, [], options);
        return;
    }

    type RecipientCollectionAccumulator = {
        pluginId: string;
        collectionId: string;
        contractDigest: string;
        revision: number;
        rowIds: Set<string>;
        full: boolean;
    };

    const byRecipientAndCollection = new Map<string, Map<string, RecipientCollectionAccumulator>>();
    for (const row of rows) {
        const audience = resolveResourceGrantAudienceFromFacts(collectionGrantFacts(row));
        const recipients = options?.ownerAlreadyPublished
            ? audience.filter((accountId) => accountId !== row.accountId)
            : audience;
        if (recipients.length === 0) continue;
        const collectionKey = `${row.pluginId}\u0001${row.collectionId}\u0001${row.contractDigest}`;
        for (const accountId of recipients) {
            let perAccount = byRecipientAndCollection.get(accountId);
            if (!perAccount) {
                perAccount = new Map();
                byRecipientAndCollection.set(accountId, perAccount);
            }
            let entry = perAccount.get(collectionKey);
            if (!entry) {
                entry = {
                    pluginId: row.pluginId,
                    collectionId: row.collectionId,
                    contractDigest: row.contractDigest,
                    revision: row.revision,
                    rowIds: new Set<string>(),
                    full: false,
                };
                perAccount.set(collectionKey, entry);
            } else if (row.revision > entry.revision) {
                entry.revision = row.revision;
            }
            if (!entry.full) {
                entry.rowIds.add(row.rowId);
                if (entry.rowIds.size > PLUGIN_COLLECTION_CHANGE_MAX_ROW_IDS_V1) {
                    entry.full = true;
                    entry.rowIds.clear();
                }
            }
        }
    }

    if (byRecipientAndCollection.size === 0) return;

    // Group recipients who share the exact same coalesced hint so markAccountsChanged runs once per unique publication.
    const groupedPublications = new Map<string, {
        entityId: string;
        hint: PluginDomainDataCollectionChangeHint;
        accountIds: string[];
    }>();
    for (const [accountId, collections] of byRecipientAndCollection) {
        for (const entry of collections.values()) {
            const sortedRowIds = entry.full ? null : [...entry.rowIds].sort();
            const hint: PluginDomainDataCollectionChangeHint = entry.full
                ? {
                    pluginDomain: 'dataCollection',
                    pluginId: entry.pluginId,
                    collectionId: entry.collectionId,
                    contractDigest: entry.contractDigest,
                    revision: entry.revision,
                    full: true,
                }
                : {
                    pluginDomain: 'dataCollection',
                    pluginId: entry.pluginId,
                    collectionId: entry.collectionId,
                    contractDigest: entry.contractDigest,
                    revision: entry.revision,
                    rowIds: sortedRowIds!,
                };
            const entityId = buildPluginDomainAccountChangeEntityId(hint);
            const groupKey = `${entityId}\u0001${entry.contractDigest}\u0001${entry.revision}\u0001${entry.full ? 'full' : sortedRowIds!.join('\u0002')}`;
            const existing = groupedPublications.get(groupKey);
            if (existing) {
                existing.accountIds.push(accountId);
            } else {
                groupedPublications.set(groupKey, { entityId, hint, accountIds: [accountId] });
            }
        }
    }

    for (const publication of groupedPublications.values()) {
        await markAccountsChanged(tx, {
            kind: 'pluginDomain',
            accountIds: publication.accountIds,
            entityId: publication.entityId,
            hint: publication.hint,
        });
    }
}

/** Batch-loads sharing publication metadata across many row DB ids in one chunked SELECT. */
export async function publishCollectionSharingRowIdsChangedInTx(
    tx: Tx,
    rowDbIds: readonly string[],
    options?: Readonly<{ ownerAlreadyPublished: boolean }>,
): Promise<void> {
    const uniqueIds = [...new Set(rowDbIds)];
    if (uniqueIds.length === 0) return;
    if (uniqueIds.length === 1) {
        await publishCollectionSharingChangedInTx(tx, uniqueIds[0]!, [], options);
        return;
    }
    const select = collectionSharingPublishSelect();
    const loadedById = new Map<string, NonNullable<CollectionSharingPublishRow>>();
    for (const chunk of portableQueryChunks({ values: uniqueIds, bindingsPerValue: 1, fixedBindings: 2 })) {
        const rows = await tx.pluginCollectionRow.findMany({
            where: { id: { in: [...chunk] } },
            select,
        });
        for (const row of rows) loadedById.set(row.id, row);
    }
    const orderedRows: NonNullable<CollectionSharingPublishRow>[] = [];
    for (const rowDbId of uniqueIds) {
        const row = loadedById.get(rowDbId);
        if (row) orderedRows.push(row);
    }
    await publishLoadedCollectionSharingRowsChangedInTx(tx, orderedRows, options);
}

/** One metadata read per changed batch; private, unshared rows produce no audience work. */
export async function publishCollectionSharingRowsChangedInTx(tx: Tx, input: Readonly<{
    accountId: string; pluginId: string; collectionId: string; rowIds?: readonly string[];
}>) {
    if (input.rowIds?.length === 0) return;
    const select = collectionSharingPublishSelect();
    const rows: NonNullable<CollectionSharingPublishRow>[] = [];
    if (input.rowIds) {
        for (const chunk of portableQueryChunks({
            values: [...new Set(input.rowIds)],
            bindingsPerValue: 1,
            fixedBindings: 6,
        })) {
            const loaded = await tx.pluginCollectionRow.findMany({
                where: {
                    accountId: input.accountId,
                    pluginId: input.pluginId,
                    collectionId: input.collectionId,
                    rowId: { in: [...chunk] },
                    grants: { some: {} },
                },
                select,
            });
            rows.push(...loaded);
        }
    } else {
        const loaded = await tx.pluginCollectionRow.findMany({
            where: {
                accountId: input.accountId,
                pluginId: input.pluginId,
                collectionId: input.collectionId,
                grants: { some: {} },
            },
            select,
        });
        rows.push(...loaded);
    }
    await publishLoadedCollectionSharingRowsChangedInTx(tx, rows, { ownerAlreadyPublished: true });
}

/** A logical deletion ends the audience and its keys in the same transaction. */
export async function endCollectionSharingInTx(tx: Tx, rowDbIds: readonly string[]) {
    if (!rowDbIds.length) return;
    const select = collectionSharingPublishSelect();
    const rows: NonNullable<CollectionSharingPublishRow>[] = [];
    for (const chunk of portableQueryChunks({
        values: [...new Set(rowDbIds)],
        bindingsPerValue: 1,
        fixedBindings: 4,
    })) {
        const loaded = await tx.pluginCollectionRow.findMany({
            where: {
                id: { in: [...chunk] },
                OR: [
                    { grants: { some: {} } },
                    { keyEnvelopes: { some: {} } },
                ],
            },
            select,
        });
        rows.push(...loaded);
    }
    if (!rows.length) return;
    await publishLoadedCollectionSharingRowsChangedInTx(tx, rows, { ownerAlreadyPublished: true });
    for (const chunk of portableQueryChunks({
        values: rows.map(row => row.id),
        bindingsPerValue: 1,
        fixedBindings: 1,
    })) {
        const where = { rowDbId: { in: [...chunk] } };
        await tx.pluginCollectionGrant.deleteMany({ where });
        await tx.pluginCollectionKeyEnvelope.deleteMany({ where });
    }
}
export const collectionRecipientEnvelopeStorageAdapter: ResourceRecipientEnvelopeStorageAdapter<ResourceRecipientKeyEnvelopeInputV1> = {
    ...collectionGrantStorageAdapter,
    async writeRecipientEnvelopeInTx(tx, rowDbId, envelope) {
        const data = { encryptedDataKey: privacyKit.decodeBase64(envelope.encryptedDataKey),
            recipientContentPublicKeyFingerprint: envelope.recipientContentPublicKeyFingerprint };
        const identity = { rowDbId, recipientAccountId: envelope.recipientAccountId };
        await tx.pluginCollectionKeyEnvelope.upsert({ where: { rowDbId_recipientAccountId: identity },
            create: { ...identity, ...data }, update: data });
    },
    async publishRecipientsChangedInTx(tx, rowDbId, accountIds) {
        if (accountIds.length) await publishCollectionSharingChangedInTx(tx, rowDbId);
    },
};

/** One bounded lookup supplies the selected recipient wraps for a Collection page. */
export async function readCollectionRecipientKeysInTx(tx: Tx, input: Readonly<{
    ownerAccountId: string; actorAccountId: string; pluginId: string; collectionId: string; rowIds: readonly string[];
    recipient?: Readonly<{ account: AccountRecipientEnvelopeReadinessRow; readiness: AccountRecipientEnvelopeReadiness }>;
    recipientEnvelopeUse?: ResourceRecipientEnvelopeUse;
}>) {
    if (!input.rowIds.length) return new Map<string, string>();
    const uniqueRowIds = [...new Set(input.rowIds)];
    const envelopes: Array<{
        encryptedDataKey: Uint8Array;
        recipientContentPublicKeyFingerprint: string;
        row: { rowId: string };
    }> = [];
    for (const chunk of portableQueryChunks({ values: uniqueRowIds, bindingsPerValue: 1, fixedBindings: 5 })) {
        envelopes.push(...await tx.pluginCollectionKeyEnvelope.findMany({
            where: {
                recipientAccountId: input.actorAccountId,
                row: {
                    accountId: input.ownerAccountId,
                    pluginId: input.pluginId,
                    collectionId: input.collectionId,
                    rowId: { in: [...chunk] },
                },
            },
            select: {
                encryptedDataKey: true,
                recipientContentPublicKeyFingerprint: true,
                row: { select: { rowId: true } },
            },
        }));
    }
    if (!envelopes.length) return new Map<string, string>();
    const account = input.recipient?.account ?? await tx.account.findUnique({
        where: { id: input.actorAccountId }, select: RECIPIENT_READINESS_SELECT,
    });
    if (!account) return new Map<string, string>();
    const readiness = input.recipient?.readiness ?? deriveAccountRecipientEnvelopeReadinessFromRow(account);
    const currentRecipient = envelopes.some(envelope => envelope.encryptedDataKey[0] === ENCRYPTED_DATA_KEY_OTHER_TAG)
        ? (await readCurrentAccountResourceRecipientsInTx(tx, [input.actorAccountId])).get(input.actorAccountId) : undefined;
    return new Map(envelopes.flatMap(envelope => {
        const key = projectResourceRecipientEnvelope(account, envelope, readiness, currentRecipient, input.recipientEnvelopeUse);
        return key ? [[envelope.row.rowId, privacyKit.encodeBase64(key)] as const] : [];
    }));
}
