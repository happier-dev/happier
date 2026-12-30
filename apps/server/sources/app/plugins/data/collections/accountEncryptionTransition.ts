import * as privacyKit from 'privacy-kit';
import type { Prisma } from "@prisma/client";
import { ACCOUNT_ENCRYPTION_MIGRATE_TRANSITION_COLLECTION_PAGE_MAX_ITEMS, type AccountEncryptionMigrateCollectionRowInventoryItem, type AccountEncryptionMigrateCollectionRowReplacement } from '@happier-dev/protocol/account/encryptionMigrate';
import { isPluginCollectionIdentityTagV1 } from "@happier-dev/protocol/crypto/accountScopedCipher";
import { buildPluginDomainAccountChangeEntityId } from '@happier-dev/protocol/changes/pluginDomain';
import { pluginJsonValuesEqual } from '@happier-dev/protocol/plugins/contributions/jsonSchemaValues';
import { type PluginCollectionContentEnvelopeV1, type PluginCollectionProjectionV1 } from '@happier-dev/protocol/plugins/data/collectionsV1';
import type { ResourceRecipientKeyEnvelopeInputV1 } from "@happier-dev/protocol/teams/resourceGrantAccessV1";
import type { VerifiedOtherResourceRecipientV1 } from "@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1";

import { resolveDbSqlDialect } from "@/config/databaseProvider";
import { readCollectionResourceRecipientCensusesBatchInTx, type CollectionResourceRecipientCensus } from './sharingAccessService';
import { CollectionSharingError } from './sharingResourceService';
import { publishCollectionSharingRowIdsChangedInTx } from './sharingStorage';
import { validateResourceAccountEncryptionMigrationKeysInTx } from '@/app/teams/resourceGrantAccess';
import { markAccountChanged } from "@/app/changes/markAccountChanged";
import { readAccountScopedTargetWritesRejectionInTx } from "@/app/encryption/accountScopedWritePolicy";
import type { Tx } from "@/storage/inTx";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import { getDbProviderFromEnv } from "@/storage/prisma";
import { storageSql } from "@/storage/storageSql";

import { PluginCollectionContractMaterializationError, readMaterializedPluginCollectionContract } from "./contracts";
import {
    advancePluginCollectionRevision,
    assertPluginCollectionStoredContentForAccountTransition,
    buildPluginCollectionIndexEntries,
    createPluginCollectionContractValidators,
    type PluginCollectionContractValidators,
    derivePluginCollectionRelationReplacement,
    PluginCollectionMutationOperationError,
    readPluginCollectionAccountScopedWrites,
} from "./mutation";
import { applyPluginCollectionUsageDeltaInTx, buildPluginCollectionUsageSnapshot, createPluginCollectionUsageDelta } from "./usageTotals";

const COLLECTION_TRANSITION_PAGE_SIZE =
    ACCOUNT_ENCRYPTION_MIGRATE_TRANSITION_COLLECTION_PAGE_MAX_ITEMS;

type CollectionIdentity = Readonly<{
    pluginId: string;
    collectionId: string;
    rowId: string;
}>;

export class PluginCollectionAccountEncryptionMigrationConflictError extends Error {
    constructor() {
        super("Collection account-encryption transition lost its row currentness precondition");
        this.name = "PluginCollectionAccountEncryptionMigrationConflictError";
    }
}

export type PluginCollectionAccountEncryptionMigrationResult =
    | Readonly<{ status: "applied" }>
    | Readonly<{ status: "migration_incomplete" }>
    | Readonly<{ status: "invalid_content" }>;

const pluginCollectionTransitionRowSelect = {
    id: true,
    pluginId: true,
    collectionId: true,
    rowId: true,
    revision: true,
    schemaVersion: true,
    contractId: true,
    contractDigest: true,
    contentEnvelope: true,
    deletedAt: true,
    _count: { select: { grants: true, keyEnvelopes: true } },
    contract: {
        select: {
            pluginId: true,
            collectionId: true,
            schemaVersion: true,
            contractDigest: true,
            normalizedSchema: true,
            indexes: true,
            relations: true,
            privacyProjection: true,
        },
    },
    projections: {
        select: {
            fieldId: true,
            typedEncodedValue: true,
            rowRevision: true,
        },
        orderBy: { fieldId: "asc" },
    },
} as const satisfies Prisma.PluginCollectionRowSelect;

type PersistedTransitionRow = Prisma.PluginCollectionRowGetPayload<{
    select: typeof pluginCollectionTransitionRowSelect;
}>;

type CollectionTransitionContract = ReturnType<typeof readMaterializedPluginCollectionContract>;

type ValidatedTransitionRow = Readonly<{
    persisted: PersistedTransitionRow;
    sourceEnvelope: PluginCollectionContentEnvelopeV1;
    contract: CollectionTransitionContract;
    projection: PluginCollectionProjectionV1;
    validators: PluginCollectionContractValidators;
}>;

function hasResourceKeysOrGrants(row: PersistedTransitionRow): boolean {
    return row._count.grants + row._count.keyEnvelopes > 0;
}

async function readTransitionResourcesBatchInTx(
    tx: Tx,
    accountId: string,
    rows: readonly PersistedTransitionRow[],
): Promise<ReadonlyMap<string, CollectionResourceRecipientCensus>> {
    const sharedRowIds = rows.filter(hasResourceKeysOrGrants).map((row) => row.id);
    if (sharedRowIds.length === 0) return new Map();
    return readCollectionResourceRecipientCensusesBatchInTx(tx, {
        ownerAccountId: accountId,
        rowDbIds: sharedRowIds,
    });
}

async function validResourceTargetInTx(
    params: Readonly<{
        tx: Tx;
        accountId: string;
        toMode: 'plain' | 'e2ee';
        ownerContentPublicKeyFingerprint?: string | null;
        targetRecipient?: VerifiedOtherResourceRecipientV1;
    }>,
    resource: CollectionResourceRecipientCensus | undefined,
    item: Readonly<{ targetEnvelope: PluginCollectionContentEnvelopeV1; recipientKeyEnvelopes?: readonly ResourceRecipientKeyEnvelopeInputV1[] }>,
): Promise<boolean> {
    if (!resource) return item.recipientKeyEnvelopes === undefined
        && !(item.targetEnvelope.t === 'encrypted' && item.targetEnvelope.k === 'collection');
    if (params.toMode === 'e2ee' && (item.targetEnvelope.t !== 'encrypted' || item.targetEnvelope.k !== 'collection')) return false;
    return validateResourceAccountEncryptionMigrationKeysInTx(params.tx, { ownerAccountId: params.accountId, toMode: params.toMode,
        ownerContentPublicKeyFingerprint: params.ownerContentPublicKeyFingerprint, targetRecipient: params.targetRecipient,
        recipients: resource.recipients,
        recipientKeyEnvelopes: item.recipientKeyEnvelopes });
}

function identityOf(row: CollectionIdentity): CollectionIdentity {
    return {
        pluginId: row.pluginId,
        collectionId: row.collectionId,
        rowId: row.rowId,
    };
}

function identityKey(row: CollectionIdentity): string {
    return `${row.pluginId}\u0000${row.collectionId}\u0000${row.rowId}`;
}

function assertCurrentCollectionContract(row: PersistedTransitionRow, contract: CollectionTransitionContract): void {
    if (
        row.pluginId !== contract.pluginId
        || row.collectionId !== contract.collectionId
        || row.schemaVersion !== contract.schemaVersion
        || row.contractDigest !== contract.contractDigest
        || row.projections.some((projection) => projection.rowRevision !== row.revision)
    ) {
        throw new PluginCollectionMutationOperationError("collection_contract_inconsistent");
    }
}

function validateLiveCollectionRow(
    row: PersistedTransitionRow,
    contract: CollectionTransitionContract,
    encryptionMode: "plain" | "e2ee",
    validators = createPluginCollectionContractValidators(contract),
): ValidatedTransitionRow {
    const stored = assertPluginCollectionStoredContentForAccountTransition({
        contract,
        validators,
        encryptionMode,
        rowId: row.rowId,
        contentEnvelope: row.contentEnvelope,
        projections: row.projections,
    });
    return { persisted: row, contract, sourceEnvelope: stored.content, projection: stored.projection, validators };
}

function afterIdentity(cursor: CollectionIdentity): {
    OR: Prisma.PluginCollectionRowWhereInput[];
} {
    return {
        OR: [
            { pluginId: { gt: cursor.pluginId } },
            {
                pluginId: cursor.pluginId,
                collectionId: { gt: cursor.collectionId },
            },
            {
                pluginId: cursor.pluginId,
                collectionId: cursor.collectionId,
                rowId: { gt: cursor.rowId },
            },
        ],
    };
}

type CollectionMigrationSource =
    | (ValidatedTransitionRow & Readonly<{ deleted: false }>)
    | Readonly<{
        persisted: PersistedTransitionRow;
        contract: CollectionTransitionContract;
        projection: PluginCollectionProjectionV1;
        sourceEnvelope: null;
        deleted: true;
    }>;

async function readCollectionMigrationSourceInTx(params: Readonly<{
    tx: Tx;
    accountId: string;
    sourceMode: "plain" | "e2ee";
}>): Promise<
    | Readonly<{ status: "complete"; byAddress: ReadonlyMap<string, CollectionMigrationSource> }>
    | Readonly<{ status: "invalid_content"; row: CollectionIdentity }>
> {
    const byAddress = new Map<string, CollectionMigrationSource>();
    const contracts = new Map<string, { contract: CollectionTransitionContract; validators: PluginCollectionContractValidators }>();
    let cursor: CollectionIdentity | undefined;
    for (;;) {
        const rows: PersistedTransitionRow[] = await params.tx.pluginCollectionRow.findMany({
            where: { accountId: params.accountId, ...(cursor ? afterIdentity(cursor) : {}) },
            orderBy: [{ pluginId: "asc" }, { collectionId: "asc" }, { rowId: "asc" }],
            take: COLLECTION_TRANSITION_PAGE_SIZE,
            select: pluginCollectionTransitionRowSelect,
        });
        for (const row of rows) {
            try {
                let resolved = contracts.get(row.contractId);
                if (!resolved) {
                    const contract = readMaterializedPluginCollectionContract(row.contract);
                    resolved = { contract, validators: createPluginCollectionContractValidators(contract) };
                    contracts.set(row.contractId, resolved);
                }
                const { contract, validators } = resolved;
                assertCurrentCollectionContract(row, contract);
                if (row.deletedAt === null) {
                    byAddress.set(identityKey(row), { ...validateLiveCollectionRow(row, contract, params.sourceMode, validators), deleted: false });
                } else {
                    if (row.contentEnvelope !== null || row.projections.length !== 0 || hasResourceKeysOrGrants(row)) {
                        return { status: "invalid_content", row: identityOf(row) };
                    }
                    byAddress.set(identityKey(row), { persisted: row, contract, projection: {}, sourceEnvelope: null, deleted: true });
                }
            } catch (error) {
                if (error instanceof PluginCollectionMutationOperationError || error instanceof PluginCollectionContractMaterializationError) {
                    return { status: "invalid_content", row: identityOf(row) };
                }
                throw error;
            }
        }
        if (rows.length < COLLECTION_TRANSITION_PAGE_SIZE) break;
        cursor = identityOf(rows[rows.length - 1]!);
    }
    return { status: "complete", byAddress };
}

async function readCollectionMigrationResourcesInTx(tx: Tx, accountId: string, rows: readonly PersistedTransitionRow[]) {
    try {
        return await readTransitionResourcesBatchInTx(tx, accountId, rows);
    } catch (error) {
        if (error instanceof CollectionSharingError) return null;
        throw error;
    }
}

export async function readPluginCollectionAccountEncryptionMigrationInventoryInTx(params: Readonly<{
    tx: Tx;
    accountId: string;
    sourceMode: "plain" | "e2ee";
}>): Promise<
    | Readonly<{ status: "complete"; items: AccountEncryptionMigrateCollectionRowInventoryItem[] }>
    | Readonly<{ status: "invalid_content"; row?: CollectionIdentity }>
> {
    const source = await readCollectionMigrationSourceInTx(params);
    if (source.status !== "complete") return source;
    const rows = [...source.byAddress.values()].filter(row => !row.deleted || isPluginCollectionIdentityTagV1(row.persisted.rowId, params.sourceMode));
    const resources = await readCollectionMigrationResourcesInTx(params.tx, params.accountId, rows.map(row => row.persisted));
    if (!resources) return { status: "invalid_content" };
    return {
        status: "complete",
        items: rows.map(row => {
            const resource = resources.get(row.persisted.id);
            return {
                ...identityOf(row.persisted),
                revision: row.persisted.revision,
                schemaVersion: row.persisted.schemaVersion,
                contractDigest: row.persisted.contractDigest,
                sourceEnvelope: row.sourceEnvelope,
                projection: row.projection,
                ...(resource ? { resource } : {}),
            };
        }),
    };
}

type CollectionMigrationApplyInput = Readonly<{
    tx: Tx;
    accountId: string;
    fromMode: "plain" | "e2ee";
    toMode: "plain" | "e2ee";
    items: readonly AccountEncryptionMigrateCollectionRowReplacement[];
    ownerContentPublicKeyFingerprint?: string | null;
    targetRecipient?: VerifiedOtherResourceRecipientV1;
}>;

/** Consumes the complete ordinary switch inventory under the Account coordinator's fence. */
export async function applyPluginCollectionAccountEncryptionMigrationInTx(
    params: CollectionMigrationApplyInput,
): Promise<PluginCollectionAccountEncryptionMigrationResult> {
    const source = await readCollectionMigrationSourceInTx({ ...params, sourceMode: params.fromMode });
    if (source.status !== "complete") return { status: "invalid_content" };
    const byRequestAddress = new Map(params.items.map(item => [identityKey(item), item]));
    if (byRequestAddress.size !== params.items.length) return { status: "migration_incomplete" };

    const updatedTags = new Map<string, string>();
    const originalTags = new Map<string, string>();
    const preservesTagIdentity = (sourceTag: string, targetTag: unknown): boolean => {
        if (typeof targetTag !== "string" || !isPluginCollectionIdentityTagV1(targetTag, params.toMode)) {
            return false;
        }
        if ((updatedTags.has(sourceTag) && updatedTags.get(sourceTag) !== targetTag)
            || (originalTags.has(targetTag) && originalTags.get(targetTag) !== sourceTag)) {
            return false;
        }
        updatedTags.set(sourceTag, targetTag);
        originalTags.set(targetTag, sourceTag);
        return true;
    };

    const liveRows: ValidatedTransitionRow[] = [];
    const tombstones: CollectionMigrationTombstone[] = [];
    const destinationAddresses = new Set<string>();
    const targets = new Map<string, CollectionMigrationTarget>();
    for (const [sourceAddress, row] of source.byAddress) {
        const item = byRequestAddress.get(sourceAddress);
        const relocatableAddress = isPluginCollectionIdentityTagV1(row.persisted.rowId, params.fromMode);
        if (row.deleted && !relocatableAddress) {
            if (item || destinationAddresses.has(sourceAddress)) return { status: "migration_incomplete" };
            destinationAddresses.add(sourceAddress);
            continue;
        }
        if (!item
            || item.expectedRevision !== row.persisted.revision
            || item.schemaVersion !== row.persisted.schemaVersion
            || item.contractDigest !== row.persisted.contractDigest) {
            return { status: "migration_incomplete" };
        }
        byRequestAddress.delete(sourceAddress);

        const targetRowId = item.targetRowId ?? row.persisted.rowId;
        const targetAddress = identityKey({ ...row.persisted, rowId: targetRowId });
        if (destinationAddresses.has(targetAddress)) return { status: "migration_incomplete" };
        if (relocatableAddress
            ? item.targetRowId === undefined || !preservesTagIdentity(row.persisted.rowId, targetRowId)
            : targetRowId !== row.persisted.rowId) {
            return { status: "invalid_content" };
        }
        destinationAddresses.add(targetAddress);

        if (row.deleted) {
            if (item.targetEnvelope !== null || item.recipientKeyEnvelopes !== undefined
                || (item.targetProjection !== undefined && Object.keys(item.targetProjection).length !== 0)) {
                return { status: "invalid_content" };
            }
            advancePluginCollectionRevision(row.persisted.revision);
            tombstones.push({ persisted: row.persisted, targetRowId });
            continue;
        }
        if (item.targetEnvelope === null) return { status: "invalid_content" };
        const targetProjection = item.targetProjection ?? row.projection;
        if (Object.keys(targetProjection).length !== Object.keys(row.projection).length) return { status: "invalid_content" };
        for (const [field, value] of Object.entries(row.projection)) {
            if (typeof value === "string" && isPluginCollectionIdentityTagV1(value, params.fromMode)) {
                if (item.targetProjection === undefined || !preservesTagIdentity(value, targetProjection[field])) {
                    return { status: "invalid_content" };
                }
            } else if (targetProjection[field] !== value) {
                return { status: "invalid_content" };
            }
        }
        try {
            const validated = assertPluginCollectionStoredContentForAccountTransition({
                contract: row.contract,
                validators: row.validators,
                encryptionMode: params.toMode,
                rowId: targetRowId,
                contentEnvelope: item.targetEnvelope,
                projections: Object.entries(targetProjection).map(([fieldId, value]) => ({
                    fieldId, typedEncodedValue: JSON.stringify(value),
                })),
            });
            targets.set(row.persisted.id, {
                rowId: targetRowId, envelope: validated.content, projection: validated.projection,
                recipientKeyEnvelopes: item.recipientKeyEnvelopes,
            });
            liveRows.push(row);
        } catch (error) {
            if (error instanceof PluginCollectionMutationOperationError) return { status: "invalid_content" };
            throw error;
        }
    }
    if (byRequestAddress.size !== 0) return { status: "migration_incomplete" };
    if (liveRows.length === 0 && tombstones.length === 0) return { status: "applied" };

    const resources = await readCollectionMigrationResourcesInTx(params.tx, params.accountId, liveRows.map(row => row.persisted));
    if (!resources) return { status: "invalid_content" };
    for (const row of liveRows) {
        const target = targets.get(row.persisted.id)!;
        if (!await validResourceTargetInTx(params, resources.get(row.persisted.id), {
            targetEnvelope: target.envelope,
            recipientKeyEnvelopes: target.recipientKeyEnvelopes,
        })) return { status: "invalid_content" };
    }

    const result = await writeCollectionMigrationInTx({
        ...params,
        rows: liveRows,
        targets,
        tombstones,
        occupiedAddresses: new Set(source.byAddress.keys()),
    });
    if (result.status === "applied") {
        // Retired edges are derived from prior row revisions; no relation reader serves them.
        await params.tx.pluginCollectionRelation.deleteMany({
            where: { accountId: params.accountId, deletedAt: { not: null } },
        });
    }
    return result;
}

/** Confirms that the exact request bound by the Account replay receipt still has its committed rows. */
export async function matchPluginCollectionAccountEncryptionMigrationPostStateInTx(params: Readonly<{
    tx: Tx;
    accountId: string;
    toMode: "plain" | "e2ee";
    items: readonly AccountEncryptionMigrateCollectionRowReplacement[];
}>): Promise<boolean> {
    const source = await readCollectionMigrationSourceInTx({ ...params, sourceMode: params.toMode });
    if (source.status !== "complete") return false;
    const targets = new Map(params.items.map(item => [identityKey({ ...item, rowId: item.targetRowId ?? item.rowId }), item]));
    if (targets.size !== params.items.length) return false;
    const wrapsByRowId = new Map<string, ReadonlyMap<string, ResourceRecipientKeyEnvelopeInputV1>>();
    for (const [address, row] of source.byAddress) {
        if (row.deleted && !isPluginCollectionIdentityTagV1(row.persisted.rowId, params.toMode)) continue;
        const item = targets.get(address);
        if (!item
            || row.persisted.revision !== item.expectedRevision + 1
            || row.persisted.schemaVersion !== item.schemaVersion
            || row.persisted.contractDigest !== item.contractDigest
            || !pluginJsonValuesEqual(item.targetEnvelope, row.sourceEnvelope)
            || row.persisted._count.keyEnvelopes !== (item.recipientKeyEnvelopes?.length ?? 0)
            || (item.targetProjection && !pluginJsonValuesEqual(item.targetProjection, row.projection))) {
            return false;
        }
        if (item.recipientKeyEnvelopes?.length) {
            const wraps = new Map(item.recipientKeyEnvelopes.map(wrap => [wrap.recipientAccountId, wrap]));
            if (wraps.size !== item.recipientKeyEnvelopes.length) return false;
            wrapsByRowId.set(row.persisted.id, wraps);
        }
        targets.delete(address);
    }
    if (targets.size !== 0) return false;
    for (const ids of portableQueryChunks({ values: [...wrapsByRowId.keys()], bindingsPerValue: 1 })) {
        const persistedWraps = await params.tx.pluginCollectionKeyEnvelope.findMany({
            where: { rowDbId: { in: [...ids] } },
            select: { rowDbId: true, recipientAccountId: true, recipientContentPublicKeyFingerprint: true, encryptedDataKey: true },
        });
        for (const wrap of persistedWraps) {
            const expected = wrapsByRowId.get(wrap.rowDbId)?.get(wrap.recipientAccountId);
            if (!expected || expected.recipientContentPublicKeyFingerprint !== wrap.recipientContentPublicKeyFingerprint
                || expected.encryptedDataKey !== privacyKit.encodeBase64(wrap.encryptedDataKey)) return false;
        }
    }
    return true;
}

type IndexedCollectionGroup = Readonly<{
    key: string;
    pluginId: string;
    collectionId: string;
    contractId: string;
    contractDigest: string;
    rows: readonly ValidatedTransitionRow[];
}>;

function groupRowsByCollection(rows: readonly ValidatedTransitionRow[]): readonly IndexedCollectionGroup[] {
    const groups = new Map<string, {
        pluginId: string;
        collectionId: string;
        contractId: string;
        contractDigest: string;
        rows: ValidatedTransitionRow[];
    }>();
    for (const row of rows) {
        const key = [
            row.persisted.pluginId,
            row.persisted.collectionId,
            row.persisted.contractId,
            row.persisted.contractDigest,
        ].join("\u0000");
        const group = groups.get(key);
        if (group) {
            group.rows.push(row);
            continue;
        }
        groups.set(key, {
            pluginId: row.persisted.pluginId,
            collectionId: row.persisted.collectionId,
            contractId: row.persisted.contractId,
            contractDigest: row.persisted.contractDigest,
            rows: [row],
        });
    }
    return [...groups.entries()]
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, group]) => ({ key, ...group }));
}

type CollectionMigrationTarget = Readonly<{
    rowId: string;
    envelope: PluginCollectionContentEnvelopeV1;
    projection: PluginCollectionProjectionV1;
    recipientKeyEnvelopes?: readonly ResourceRecipientKeyEnvelopeInputV1[];
}>;

type CollectionMigrationTombstone = Readonly<{ persisted: PersistedTransitionRow; targetRowId: string }>;

async function writeCollectionMigrationInTx(params: Readonly<{
    tx: Tx;
    accountId: string;
    toMode: "plain" | "e2ee";
    rows: readonly ValidatedTransitionRow[];
    targets: ReadonlyMap<string, CollectionMigrationTarget>;
    tombstones: readonly CollectionMigrationTombstone[];
    occupiedAddresses: ReadonlySet<string>;
}>): Promise<PluginCollectionAccountEncryptionMigrationResult> {
    if (await readAccountScopedTargetWritesRejectionInTx(params.tx, params.accountId, params.toMode,
        [...params.targets.values()].flatMap(target => readPluginCollectionAccountScopedWrites(target.envelope)))) {
        return { status: "invalid_content" };
    }

    const groups = groupRowsByCollection(params.rows);
    const maximumRevisionByCollection = new Map<string, number>();
    for (const row of params.rows) {
        const key = `${row.persisted.pluginId}\u0000${row.persisted.collectionId}`;
        maximumRevisionByCollection.set(
            key,
            Math.max(
                maximumRevisionByCollection.get(key) ?? 0,
                row.persisted.revision,
            ),
        );
    }
    const allIndexStates = await params.tx.pluginCollectionIndexState.findMany({
        where: { accountId: params.accountId },
        select: {
            id: true,
            pluginId: true,
            collectionId: true,
            contractId: true,
            contractDigest: true,
            buildState: true,
            indexId: true,
            indexedThroughRevision: true,
        },
    });
    const allSourceRelations: Array<{ id: string; sourceRowDbId: string; sourceRevision: number; relationId: string; targetRowId: string | null }> = [];
    for (const chunk of portableQueryChunks({
        values: [...new Set(params.rows.map((row) => row.persisted.id))],
        bindingsPerValue: 1,
        fixedBindings: 2,
    })) {
        allSourceRelations.push(...await params.tx.pluginCollectionRelation.findMany({
            where: {
                accountId: params.accountId,
                sourceRowDbId: { in: [...chunk] },
                deletedAt: null,
            },
            select: { id: true, sourceRowDbId: true, sourceRevision: true, relationId: true, targetRowId: true },
        }));
    }
    const relationsByRowId = new Map<string, typeof allSourceRelations>();
    for (const relation of allSourceRelations) {
        const revisions = relationsByRowId.get(relation.sourceRowDbId) ?? [];
        revisions.push(relation);
        relationsByRowId.set(relation.sourceRowDbId, revisions);
    }

    const statesByGroup = new Map<string, typeof allIndexStates>();
    for (const group of groups) {
        const states = allIndexStates.filter((state) => (
            state.pluginId === group.pluginId
            && state.collectionId === group.collectionId
            && state.contractId === group.contractId
            && state.contractDigest === group.contractDigest
        ));
        const expectedIndexIds = new Set(group.rows[0]!.contract.indexes.map((index) => index.id));
        if (
            states.length !== expectedIndexIds.size
            || states.some((state) => (
                state.buildState !== "ready"
                || state.indexedThroughRevision === null
                || !expectedIndexIds.has(state.indexId)
            ))
        ) {
            return { status: "invalid_content" };
        }
        const maximumRevision = maximumRevisionByCollection.get(
            `${group.pluginId}\u0000${group.collectionId}`,
        );
        if (maximumRevision === undefined) {
            throw new PluginCollectionAccountEncryptionMigrationConflictError();
        }
        if (states.some((state) => state.indexedThroughRevision !== maximumRevision)) {
            return { status: "invalid_content" };
        }
        statesByGroup.set(group.key, states);
    }

    for (const row of params.rows) {
        if ((relationsByRowId.get(row.persisted.id) ?? []).some((relation) => relation.sourceRevision !== row.persisted.revision)) {
            return { status: "invalid_content" };
        }
    }

    const replacedIndexEntries: { indexStateId: string; rowId: string; encodedSortKey: Uint8Array }[] = [];
    for (const group of groups) {
        const states = statesByGroup.get(group.key) ?? [];
        if (states.length === 0 || group.rows.length === 0) continue;
        const stateIds = states.map((state) => state.id);
        const groupRowIds = [...new Set(group.rows.map((row) => row.persisted.rowId))];
        const entries: Array<{ indexStateId: string; rowId: string; rowRevision: number; encodedSortKey: Uint8Array }> = [];
        const stateBudget = Math.max(1, Math.min(stateIds.length, 400));
        for (let stateOffset = 0; stateOffset < stateIds.length; stateOffset += stateBudget) {
            const stateChunk = stateIds.slice(stateOffset, stateOffset + stateBudget);
            for (const rowIdChunk of portableQueryChunks({
                values: groupRowIds,
                bindingsPerValue: 1,
                fixedBindings: stateChunk.length + 1,
            })) {
                entries.push(...await params.tx.pluginCollectionIndexEntry.findMany({
                    where: {
                        indexStateId: { in: stateChunk },
                        rowId: { in: [...rowIdChunk] },
                    },
                    select: { indexStateId: true, rowId: true, rowRevision: true, encodedSortKey: true },
                }));
            }
        }
        if (entries.length !== states.length * group.rows.length) {
            return { status: "invalid_content" };
        }
        const expectedEntryKeys = new Set<string>();
        // One pass over the group instead of a linear scan per entry: the
        // entry set is `states.length * group.rows.length`, so the scan made
        // verification quadratic in the number of rows an Account holds.
        const groupRowsByRowId = new Map<string, (typeof group.rows)[number]>();
        for (const state of states) {
            for (const row of group.rows) {
                expectedEntryKeys.add(`${state.id}\u0000${row.persisted.rowId}`);
            }
        }
        for (const row of group.rows) {
            if (!groupRowsByRowId.has(row.persisted.rowId)) {
                groupRowsByRowId.set(row.persisted.rowId, row);
            }
        }
        for (const entry of entries) {
            const expectedRow = groupRowsByRowId.get(entry.rowId);
            if (
                !expectedRow
                || entry.rowRevision !== expectedRow.persisted.revision
                || !expectedEntryKeys.delete(`${entry.indexStateId}\u0000${entry.rowId}`)
            ) {
                return { status: "invalid_content" };
            }
        }
        for (const entry of entries) {
            const row = groupRowsByRowId.get(entry.rowId)!;
            const target = params.targets.get(row.persisted.id)!;
            if (target.rowId !== row.persisted.rowId || !pluginJsonValuesEqual(row.projection, target.projection)) {
                replacedIndexEntries.push(entry);
            }
        }
        if (expectedEntryKeys.size !== 0) return { status: "invalid_content" };
    }

    // The first group that holds a row, resolved once. The row loop below used
    // to rescan every group's rows per row, which is the same quadratic shape
    // as the entry verification above.
    const firstGroupByRowDbId = new Map<string, (typeof groups)[number]>();
    for (const group of groups) {
        for (const candidate of group.rows) {
            if (!firstGroupByRowDbId.has(candidate.persisted.id)) {
                firstGroupByRowDbId.set(candidate.persisted.id, group);
            }
        }
    }

    const beforeUsage = buildPluginCollectionUsageSnapshot({
        rows: params.rows.map(row => row.persisted),
        indexEntries: replacedIndexEntries,
    });
    // Validate and prepare every participating row before writing so revision
    // overflow or missing targets abort cleanly without partial statements.
    const preparedRows = params.rows.map((row) => {
        const target = params.targets.get(row.persisted.id);
        if (!target) throw new PluginCollectionAccountEncryptionMigrationConflictError();
        const serializedContent = JSON.stringify(target.envelope);
        if (serializedContent === undefined) {
            throw new PluginCollectionAccountEncryptionMigrationConflictError();
        }
        // The transition advances each participating row exactly once through
        // the canonical Collection allocator. A row whose revision the
        // persisted column can no longer advance cannot be relocated, and the
        // whole activation transaction rolls back rather than overflowing.
        const nextRevision = advancePluginCollectionRevision(row.persisted.revision);
        return {
            row,
            target,
            id: row.persisted.id,
            rowId: row.persisted.rowId,
            hasNewDerivedValues: row.persisted.rowId !== target.rowId || !pluginJsonValuesEqual(row.projection, target.projection),
            oldRevision: row.persisted.revision,
            nextRevision,
            serializedContent,
            projectionCount: row.persisted.projections.length,
            relationCount: (relationsByRowId.get(row.persisted.id) ?? []).length,
            hasSharing: hasResourceKeysOrGrants(row.persisted),
        };
    });

    const changedRelationTargets: { id: string; targetRowId: string }[] = [];
    for (const item of preparedRows) {
        if (!item.hasNewDerivedValues || item.row.contract.relations.length === 0) continue;
        const { edges } = derivePluginCollectionRelationReplacement({
            contract: item.row.contract,
            changes: [{ rowDbId: item.id, rowId: item.target.rowId, revision: item.nextRevision, projection: item.target.projection }],
        });
        const existing = relationsByRowId.get(item.id) ?? [];
        const byRelation = new Map(existing.map(relation => [relation.relationId, relation]));
        if (edges.length !== existing.length || byRelation.size !== existing.length) return { status: "invalid_content" };
        for (const edge of edges) {
            const active = byRelation.get(edge.relation.id);
            if (!active || active.targetRowId !== item.row.projection[edge.relation.field]) return { status: "invalid_content" };
            if (edge.targetRowId !== active.targetRowId) {
                changedRelationTargets.push({ id: active.id, targetRowId: edge.targetRowId });
            }
        }
    }

    const newIndexEntries = preparedRows.flatMap(item => {
        if (!item.hasNewDerivedValues) return [];
        const group = firstGroupByRowDbId.get(item.id)!;
        return buildPluginCollectionIndexEntries({
            resolved: {
                contract: item.row.contract,
                contractId: item.row.persisted.contractId,
                encryptionMode: params.toMode,
                indexStates: statesByGroup.get(group.key) ?? [],
            },
            rowId: item.target.rowId,
            revision: item.nextRevision,
            projection: item.target.projection,
        });
    });
    const addressesToMove = [
        ...preparedRows.map(item => ({ persisted: item.row.persisted, targetRowId: item.target.rowId })),
        ...params.tombstones,
    ].filter(item => item.persisted.rowId !== item.targetRowId);

    if (preparedRows.length > 0 || params.tombstones.length > 0) {
        const { sql, identifier } = storageSql();
        const dialect = resolveDbSqlDialect(getDbProviderFromEnv(process.env, "postgres"));
        const jsonValueSql = (encoded: string) => dialect === "postgres"
            ? sql.sql`CAST(${encoded} AS jsonb)`
            : dialect === "mysql"
                ? sql.sql`CAST(${encoded} AS JSON)`
                : sql.sql`${encoded}`;
        const updatedAt = new Date();

        // 1. Batch PluginCollectionRow content + revision CAS updates.
        const idCol = identifier("id");
        const rowIdCol = identifier("rowId");
        const contentCol = identifier("contentEnvelope");
        const revisionCol = identifier("revision");
        const updatedAtCol = identifier("updatedAt");
        const accountIdCol = identifier("accountId");
        const deletedAtCol = identifier("deletedAt");
        // A final address can currently be occupied by another moving row. Vacate
        // only those addresses before the final setwise updates; all writes stay
        // under the Account fence and roll back together.
        const requiredAddresses = new Set(addressesToMove.map(item => identityKey({ ...item.persisted, rowId: item.targetRowId })));
        const unavailableAddresses = new Set([...params.occupiedAddresses, ...requiredAddresses]);
        const vacated = addressesToMove.flatMap(({ persisted }) => {
            if (!requiredAddresses.has(identityKey(persisted))) return [];
            let temporaryRowId = `~${persisted.id}`;
            let suffix = 0;
            while (unavailableAddresses.has(identityKey({ ...persisted, rowId: temporaryRowId }))) {
                temporaryRowId = `~${persisted.id}~${++suffix}`;
            }
            unavailableAddresses.add(identityKey({ ...persisted, rowId: temporaryRowId }));
            return [{ id: persisted.id, temporaryRowId, revision: persisted.revision }];
        });
        for (const chunk of portableQueryChunks({ values: vacated, bindingsPerValue: 4, fixedBindings: 1 })) {
            const addressCases = sql.join(chunk.map(item => sql.sql`WHEN ${item.id} THEN ${item.temporaryRowId}`), " ");
            const predicates = sql.join(
                chunk.map(item => sql.sql`(${idCol} = ${item.id} AND ${revisionCol} = ${item.revision})`), " OR ",
            );
            const updated = await params.tx.$executeRaw(sql.sql`
                UPDATE ${identifier("PluginCollectionRow")}
                SET ${rowIdCol} = CASE ${idCol} ${addressCases} ELSE ${rowIdCol} END
                WHERE ${accountIdCol} = ${params.accountId} AND (${predicates})
            `);
            if (updated !== chunk.length) throw new PluginCollectionAccountEncryptionMigrationConflictError();
        }

        for (const chunk of portableQueryChunks({ values: preparedRows, bindingsPerValue: 6, fixedBindings: 3 })) {
            const addressCases = sql.join(chunk.map(item => sql.sql`WHEN ${item.id} THEN ${item.target.rowId}`), " ");
            const contentCases = sql.join(
                chunk.map((item) => sql.sql`WHEN ${item.id} THEN ${jsonValueSql(item.serializedContent)}`),
                " ",
            );
            const rowPredicates = sql.join(
                chunk.map((item) => sql.sql`(${idCol} = ${item.id} AND ${revisionCol} = ${item.oldRevision})`),
                " OR ",
            );
            const updated = await params.tx.$executeRaw(sql.sql`
                UPDATE ${identifier("PluginCollectionRow")}
                SET ${contentCol} = CASE ${idCol} ${contentCases} ELSE ${contentCol} END,
                    ${rowIdCol} = CASE ${idCol} ${addressCases} ELSE ${rowIdCol} END,
                    ${revisionCol} = ${revisionCol} + 1,
                    ${updatedAtCol} = ${updatedAt}
                WHERE ${accountIdCol} = ${params.accountId}
                    AND ${deletedAtCol} IS NULL
                    AND (${rowPredicates})
            `);
            if (updated !== chunk.length) {
                throw new PluginCollectionAccountEncryptionMigrationConflictError();
            }
        }

        for (const chunk of portableQueryChunks({ values: params.tombstones, bindingsPerValue: 4, fixedBindings: 2 })) {
            const addressCases = sql.join(
                chunk.map(({ persisted, targetRowId }) => sql.sql`WHEN ${persisted.id} THEN ${targetRowId}`), " ",
            );
            const predicates = sql.join(
                chunk.map(({ persisted }) => sql.sql`(${idCol} = ${persisted.id} AND ${revisionCol} = ${persisted.revision})`), " OR ",
            );
            const updated = await params.tx.$executeRaw(sql.sql`
                UPDATE ${identifier("PluginCollectionRow")}
                SET ${rowIdCol} = CASE ${idCol} ${addressCases} ELSE ${rowIdCol} END,
                    ${revisionCol} = ${revisionCol} + 1,
                    ${updatedAtCol} = ${updatedAt}
                WHERE ${accountIdCol} = ${params.accountId} AND ${deletedAtCol} IS NOT NULL AND (${predicates})
            `);
            if (updated !== chunk.length) throw new PluginCollectionAccountEncryptionMigrationConflictError();
        }

        // 2. Batch PluginCollectionKeyEnvelope replacement for shared rows.
        const sharedRows = preparedRows.filter((item) => item.hasSharing);
        if (sharedRows.length > 0) {
            const sharedRowIds = sharedRows.map((item) => item.id);
            for (const idChunk of portableQueryChunks({ values: sharedRowIds, bindingsPerValue: 1, fixedBindings: 1 })) {
                await params.tx.pluginCollectionKeyEnvelope.deleteMany({
                    where: { rowDbId: { in: [...idChunk] } },
                });
            }
            const dedupedEnvelopes = new Map<string, {
                rowDbId: string;
                recipientAccountId: string;
                encryptedDataKey: Uint8Array<ArrayBuffer>;
                recipientContentPublicKeyFingerprint: string;
            }>();
            for (const item of sharedRows) {
                for (const envelope of item.target.recipientKeyEnvelopes ?? []) {
                    dedupedEnvelopes.set(`${item.id}\u0000${envelope.recipientAccountId}`, {
                        rowDbId: item.id,
                        recipientAccountId: envelope.recipientAccountId,
                        encryptedDataKey: privacyKit.decodeBase64(envelope.encryptedDataKey),
                        recipientContentPublicKeyFingerprint: envelope.recipientContentPublicKeyFingerprint,
                    });
                }
            }
            const envelopeRows = [...dedupedEnvelopes.values()];
            for (const envChunk of portableQueryChunks({ values: envelopeRows, bindingsPerValue: 4, fixedBindings: 1 })) {
                await params.tx.pluginCollectionKeyEnvelope.createMany({
                    data: [...envChunk],
                });
            }
        }

        // 3. Batch PluginCollectionProjection rowRevision CAS updates.
        const projectionRows = preparedRows.filter((item) => item.projectionCount > 0);
        if (projectionRows.length > 0) {
            const rowDbIdCol = identifier("rowDbId");
            const rowRevisionCol = identifier("rowRevision");
            for (const chunk of portableQueryChunks({ values: projectionRows, bindingsPerValue: 4, fixedBindings: 2 })) {
                const addressCases = sql.join(chunk.map(item => sql.sql`WHEN ${item.id} THEN ${item.target.rowId}`), " ");
                const expectedCount = chunk.reduce((sum, item) => sum + item.projectionCount, 0);
                const predicates = sql.join(
                    chunk.map((item) => sql.sql`(${rowDbIdCol} = ${item.id} AND ${rowRevisionCol} = ${item.oldRevision})`),
                    " OR ",
                );
                const updated = await params.tx.$executeRaw(sql.sql`
                    UPDATE ${identifier("PluginCollectionProjection")}
                    SET ${rowRevisionCol} = ${rowRevisionCol} + 1,
                        ${rowIdCol} = CASE ${rowDbIdCol} ${addressCases} ELSE ${rowIdCol} END,
                        ${updatedAtCol} = ${updatedAt}
                    WHERE ${predicates}
                `);
                if (updated !== expectedCount) {
                    throw new PluginCollectionAccountEncryptionMigrationConflictError();
                }
            }
        }

        const changedProjectionValues = preparedRows.flatMap(item => item.row.persisted.projections.flatMap(projected => {
            const value = item.target.projection[projected.fieldId];
            return value === item.row.projection[projected.fieldId]
                ? [] : [{ rowDbId: item.id, fieldId: projected.fieldId, value: JSON.stringify(value) }];
        }));
        for (const chunk of portableQueryChunks({ values: changedProjectionValues, bindingsPerValue: 5, fixedBindings: 0 })) {
            const rowDbIdCol = identifier("rowDbId");
            const fieldCol = identifier("fieldId");
            const valueCol = identifier("typedEncodedValue");
            const predicate = (item: (typeof chunk)[number]) =>
                sql.sql`(${rowDbIdCol} = ${item.rowDbId} AND ${fieldCol} = ${item.fieldId})`;
            const valueCases = sql.join(chunk.map(item => sql.sql`WHEN ${predicate(item)} THEN ${item.value}`), " ");
            const updated = await params.tx.$executeRaw(sql.sql`
                UPDATE ${identifier("PluginCollectionProjection")}
                SET ${valueCol} = CASE ${valueCases} ELSE ${valueCol} END
                WHERE ${sql.join(chunk.map(predicate), " OR ")}
            `);
            if (updated !== chunk.length) throw new PluginCollectionAccountEncryptionMigrationConflictError();
        }

        // 4. Batch PluginCollectionRelation sourceRevision CAS updates.
        const relationRows = preparedRows.filter((item) => item.relationCount > 0);
        if (relationRows.length > 0) {
            const sourceRowDbIdCol = identifier("sourceRowDbId");
            const sourceRevisionCol = identifier("sourceRevision");
            for (const chunk of portableQueryChunks({ values: relationRows, bindingsPerValue: 4, fixedBindings: 2 })) {
                const sourceRowIdCol = identifier("sourceRowId");
                const addressCases = sql.join(chunk.map(item => sql.sql`WHEN ${item.id} THEN ${item.target.rowId}`), " ");
                const expectedCount = chunk.reduce((sum, item) => sum + item.relationCount, 0);
                const predicates = sql.join(
                    chunk.map((item) => sql.sql`(${sourceRowDbIdCol} = ${item.id} AND ${sourceRevisionCol} = ${item.oldRevision})`),
                    " OR ",
                );
                const updated = await params.tx.$executeRaw(sql.sql`
                    UPDATE ${identifier("PluginCollectionRelation")}
                    SET ${sourceRevisionCol} = ${sourceRevisionCol} + 1,
                        ${sourceRowIdCol} = CASE ${sourceRowDbIdCol} ${addressCases} ELSE ${sourceRowIdCol} END,
                        ${updatedAtCol} = ${updatedAt}
                    WHERE ${deletedAtCol} IS NULL
                        AND (${predicates})
                `);
                if (updated !== expectedCount) {
                    throw new PluginCollectionAccountEncryptionMigrationConflictError();
                }
            }
        }

        for (const chunk of portableQueryChunks({ values: changedRelationTargets, bindingsPerValue: 3, fixedBindings: 0 })) {
            const targetCol = identifier("targetRowId");
            const targetCases = sql.join(chunk.map(item => sql.sql`WHEN ${item.id} THEN ${item.targetRowId}`), " ");
            const updated = await params.tx.$executeRaw(sql.sql`
                UPDATE ${identifier("PluginCollectionRelation")}
                SET ${targetCol} = CASE ${idCol} ${targetCases} ELSE ${targetCol} END
                WHERE ${idCol} IN (${sql.join(chunk.map(item => item.id))})
            `);
            if (updated !== chunk.length) throw new PluginCollectionAccountEncryptionMigrationConflictError();
        }

        // 5. Batch PluginCollectionIndexEntry rowRevision CAS updates across all index states.
        const indexEntryUpdates: Array<Readonly<{ indexStateId: string; rowId: string; oldRevision: number }>> = [];
        for (const item of preparedRows) {
            if (item.hasNewDerivedValues) continue;
            const owningGroup = firstGroupByRowDbId.get(item.id);
            if (!owningGroup) continue;
            for (const state of statesByGroup.get(owningGroup.key) ?? []) {
                indexEntryUpdates.push({
                    indexStateId: state.id,
                    rowId: item.rowId,
                    oldRevision: item.oldRevision,
                });
            }
        }
        if (indexEntryUpdates.length > 0) {
            const indexStateIdCol = identifier("indexStateId");
            const entryRowIdCol = identifier("rowId");
            const rowRevisionCol = identifier("rowRevision");
            for (const chunk of portableQueryChunks({ values: indexEntryUpdates, bindingsPerValue: 3, fixedBindings: 1 })) {
                const predicates = sql.join(
                    chunk.map((entry) => sql.sql`(${indexStateIdCol} = ${entry.indexStateId} AND ${entryRowIdCol} = ${entry.rowId} AND ${rowRevisionCol} = ${entry.oldRevision})`),
                    " OR ",
                );
                const updated = await params.tx.$executeRaw(sql.sql`
                    UPDATE ${identifier("PluginCollectionIndexEntry")}
                    SET ${rowRevisionCol} = ${rowRevisionCol} + 1
                    WHERE ${predicates}
                `);
                if (updated !== chunk.length) {
                    throw new PluginCollectionAccountEncryptionMigrationConflictError();
                }
            }
        }

        for (const chunk of portableQueryChunks({ values: replacedIndexEntries, bindingsPerValue: 2, fixedBindings: 0 })) {
            const removed = await params.tx.pluginCollectionIndexEntry.deleteMany({
                where: { OR: chunk.map(({ indexStateId, rowId }) => ({ indexStateId, rowId })) },
            });
            if (removed.count !== chunk.length) throw new PluginCollectionAccountEncryptionMigrationConflictError();
        }
        for (const chunk of portableQueryChunks({ values: newIndexEntries, bindingsPerValue: 4, fixedBindings: 0 })) {
            await params.tx.pluginCollectionIndexEntry.createMany({ data: [...chunk] });
        }
    }

    await applyPluginCollectionUsageDeltaInTx({
        tx: params.tx,
        accountId: params.accountId,
        delta: createPluginCollectionUsageDelta({
            before: beforeUsage,
            after: buildPluginCollectionUsageSnapshot({
                rows: preparedRows.map(item => ({
                    ...item.row.persisted,
                    rowId: item.target.rowId,
                    contentEnvelope: item.target.envelope,
                    projections: item.row.persisted.projections.map(projected => {
                        const value = item.target.projection[projected.fieldId];
                        return value === item.row.projection[projected.fieldId]
                            ? projected
                            : { fieldId: projected.fieldId, typedEncodedValue: JSON.stringify(value) };
                    }),
                })),
                indexEntries: newIndexEntries,
            }),
        }),
    });

    for (const group of groups) {
        const states = statesByGroup.get(group.key) ?? [];
        const currentMaximumRevision = maximumRevisionByCollection.get(
            `${group.pluginId}\u0000${group.collectionId}`,
        );
        if (currentMaximumRevision === undefined) {
            throw new PluginCollectionAccountEncryptionMigrationConflictError();
        }
        const revision = advancePluginCollectionRevision(currentMaximumRevision);
        if (states.length > 0) {
            let updatedReadiness = 0;
            for (const idChunk of portableQueryChunks({ values: states.map((state) => state.id), bindingsPerValue: 1, fixedBindings: 3 })) {
                const readiness = await params.tx.pluginCollectionIndexState.updateMany({
                    where: {
                        id: { in: [...idChunk] },
                        buildState: "ready",
                    },
                    data: { indexedThroughRevision: revision },
                });
                updatedReadiness += readiness.count;
            }
            if (updatedReadiness !== states.length) {
                throw new PluginCollectionAccountEncryptionMigrationConflictError();
            }
        }
    }

    // AccountChange identity is one plugin/collection entity, even when
    // retained rows span several compatible contracts. Keep one full reread
    // hint and choose its representative digest deterministically; the CLI
    // broker projects that collection-level hint to each active contract.
    const changesByCollection = new Map<string, {
        pluginId: string;
        collectionId: string;
        contractDigest: string;
        revision: number;
    }>();
    for (const row of [...params.rows, ...params.tombstones]) {
        const key = `${row.persisted.pluginId}\u0000${row.persisted.collectionId}`;
        const candidate = {
            pluginId: row.persisted.pluginId,
            collectionId: row.persisted.collectionId,
            contractDigest: row.persisted.contractDigest,
            revision: advancePluginCollectionRevision(row.persisted.revision),
        };
        const existing = changesByCollection.get(key);
        if (
            !existing
            || candidate.revision > existing.revision
            || (
                candidate.revision === existing.revision
                && candidate.contractDigest > existing.contractDigest
            )
        ) {
            changesByCollection.set(key, candidate);
        }
    }
    for (const change of [...changesByCollection.values()].sort((left, right) => (
        left.pluginId.localeCompare(right.pluginId)
        || left.collectionId.localeCompare(right.collectionId)
    ))) {
        const hint = {
            pluginDomain: "dataCollection" as const,
            pluginId: change.pluginId,
            collectionId: change.collectionId,
            contractDigest: change.contractDigest,
            revision: change.revision,
            full: true as const,
        };
        await markAccountChanged(params.tx, {
            accountId: params.accountId,
            kind: "pluginDomain",
            entityId: buildPluginDomainAccountChangeEntityId(hint),
            hint,
        });
    }
    const sharedRowIds = params.rows
        .filter((row) => hasResourceKeysOrGrants(row.persisted))
        .map((row) => row.persisted.id);
    if (sharedRowIds.length > 0) {
        await publishCollectionSharingRowIdsChangedInTx(params.tx, sharedRowIds);
    }
    return { status: "applied" };
}
