import {
    SAVED_DATABASE_QUERY_COLLECTION_ID_V1,
    SAVED_DATABASE_QUERY_EXECUTABLE_SUPERSEDED_FIELD_V1,
    SAVED_DATABASE_QUERY_READ_ACTION_V1,
    SavedDatabaseQueryRefV1Schema,
    type SavedDatabaseQueryRefV1,
} from '@happier-dev/database-protocol/v1';
import type { Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';

type SavedQueryAddress = Pick<SavedDatabaseQueryRefV1, 'ownerAccountId' | 'rowId'>;
export const hostedSavedQueryPublicationKey = 'consentedAfterSourceEdit';

function addressKey({ ownerAccountId, rowId }: SavedQueryAddress) {
    return JSON.stringify([ownerAccountId, rowId]);
}

async function readSupersededSavedQueriesInTx(tx: Tx, addresses: readonly SavedQueryAddress[]) {
    const results = new Set<string>();
    const unique = [...new Map(addresses.map(address => [addressKey(address), address])).values()];
    for (const chunk of portableQueryChunks({ values: unique, bindingsPerValue: 2, fixedBindings: 4 })) {
        const rows = await tx.pluginCollectionProjection.findMany({
            where: {
                pluginId: SAVED_DATABASE_QUERY_READ_ACTION_V1.pluginId,
                collectionId: SAVED_DATABASE_QUERY_COLLECTION_ID_V1,
                fieldId: SAVED_DATABASE_QUERY_EXECUTABLE_SUPERSEDED_FIELD_V1,
                typedEncodedValue: 'true',
                OR: chunk.map(({ ownerAccountId, rowId }) => ({ accountId: ownerAccountId, rowId })),
            },
            select: { accountId: true, rowId: true },
        });
        for (const { accountId: ownerAccountId, rowId } of rows) results.add(addressKey({ ownerAccountId, rowId }));
    }
    return results;
}

/** An explicit publication can consent to an already-historical executable. */
export async function readHostedSavedQueryConsentMetadataInTx(tx: Tx, address: SavedQueryAddress) {
    const superseded = await readSupersededSavedQueriesInTx(tx, [address]);
    return superseded.has(addressKey(address)) ? { [hostedSavedQueryPublicationKey]: true } : {};
}

function readUnsettledSavedQueryAddress(sourceRef: unknown): SavedQueryAddress | undefined {
    if (!sourceRef || typeof sourceRef !== 'object' || !('kind' in sourceRef)
        || sourceRef.kind !== 'saved_database_query'
        || (hostedSavedQueryPublicationKey in sourceRef && sourceRef[hostedSavedQueryPublicationKey] === true)
        || !('ownerAccountId' in sourceRef) || !('rowId' in sourceRef) || !('revision' in sourceRef)) return;
    const { ownerAccountId, rowId, revision } = sourceRef;
    const parsed = SavedDatabaseQueryRefV1Schema.safeParse({ ownerAccountId, rowId, revision });
    return parsed.success ? parsed.data : undefined;
}

/** Settle query edits before admitting another run against the affected hosted revision. */
export async function invalidateHostedSavedQueryEditsInTx(tx: Tx, views: readonly Readonly<{
    id: string;
    revision: number;
    sourceKind: string;
    sourceRef: unknown;
    invalidatedAt: Date | null;
}>[]) {
    const candidates = views.flatMap(({ id, revision, sourceKind, sourceRef, invalidatedAt }) => {
        if (sourceKind !== 'database_query' || invalidatedAt) return [];
        const address = readUnsettledSavedQueryAddress(sourceRef);
        return address ? [{ id, revision, address }] : [];
    });
    const superseded = await readSupersededSavedQueriesInTx(tx, candidates.map(({ address }) => address));
    const changed = candidates.filter(({ address }) => superseded.has(addressKey(address)));
    const invalidatedAt = new Date();
    for (const chunk of portableQueryChunks({ values: changed, bindingsPerValue: 2, fixedBindings: 1 })) {
        await tx.dataView.updateMany({
            where: { invalidatedAt: null, OR: chunk.map(({ id, revision }) => ({ id, revision })) },
            data: { invalidatedAt },
        });
    }
    return new Set(changed.map(({ id }) => id));
}
