import * as privacyKit from 'privacy-kit';
import type { Prisma } from "@prisma/client";
import { ACCOUNT_ENCRYPTION_MIGRATE_TRANSITION_COLLECTION_PAGE_MAX_ITEMS, type AccountEncryptionMigrateCollectionStageItem } from '@happier-dev/protocol/account/encryptionMigrate';
import { buildPluginDomainAccountChangeEntityId } from '@happier-dev/protocol/changes/pluginDomain';
import { pluginJsonValuesEqual } from '@happier-dev/protocol/plugins/contributions/jsonSchemaValues';
import { type PluginCollectionContentEnvelopeV1 } from '@happier-dev/protocol/plugins/data/collectionsV1';
import type { VerifiedOtherResourceRecipientV1 } from "@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1";
import type { PluginCollectionSharingCensusResponseV1 } from '@happier-dev/protocol/plugins/data/collectionSharingV1';

import { resolveDbSqlDialect } from "@/config/databaseProvider";
import { readCollectionResourceRecipientCensusesBatchInTx, type CollectionResourceRecipientCensus } from './sharingAccessService';
import { publishCollectionSharingRowIdsChangedInTx } from './sharingStorage';
import { validateResourceAccountEncryptionMigrationKeysInTx } from '@/app/teams/resourceGrantAccess';
import { markAccountChanged } from "@/app/changes/markAccountChanged";
import { readAccountScopedTargetWritesRejectionInTx } from "@/app/encryption/accountScopedWritePolicy";
import type { Tx } from "@/storage/inTx";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import { getActivePrismaRuntime, getDbProviderFromEnv } from "@/storage/prisma";
import { storageSql } from "@/storage/storageSql";

import { readMaterializedPluginCollectionContract } from "./contracts";
import {
    advancePluginCollectionRevision,
    assertPluginCollectionStoredContentForAccountTransition,
    PluginCollectionMutationOperationError,
    readPluginCollectionAccountScopedWrites,
} from "./mutation";
import { applyPluginCollectionUsageDeltaInTx, buildPluginCollectionUsageSnapshot, createPluginCollectionUsageDelta } from "./usageTotals";

const COLLECTION_TRANSITION_PAGE_SIZE =
    ACCOUNT_ENCRYPTION_MIGRATE_TRANSITION_COLLECTION_PAGE_MAX_ITEMS;
const textEncoder = new TextEncoder();

type CollectionIdentity = Readonly<{
    pluginId: string;
    collectionId: string;
    rowId: string;
}>;

export type PluginCollectionAccountEncryptionTransitionRow = Readonly<
    CollectionIdentity & {
        revision: number;
        sourceEnvelope: PluginCollectionContentEnvelopeV1;
        resource?: Omit<PluginCollectionSharingCensusResponseV1, 'pluginId' | 'collectionId' | 'rowId'>;
        schemaVersion: number;
        contractDigest: string;
    }
>;

export type PluginCollectionAccountEncryptionTransitionCensus =
    | Readonly<{
        status: "complete";
        items: readonly PluginCollectionAccountEncryptionTransitionRow[];
        rowCount: number;
        sourceContentBytes: bigint;
        nextCursor?: CollectionIdentity;
    }>
    | Readonly<{
        status: "invalid_content";
        row: CollectionIdentity;
    }>
    | Readonly<{
        status: "identity_relocation_unsupported";
        row: CollectionIdentity;
    }>;

/**
 * Structural seam for the Protocol Collection directive. The Account
 * coordinator owns request parsing, stages, aggregate limits, confirmation,
 * and final mode activation; this adapter only consumes its closed exact
 * inventory inside that coordinator's fenced transaction.
 */
export type PluginCollectionAccountEncryptionTransitionDirective =
    | Readonly<{ action: "assert_empty" }>
    | Readonly<{
        action: "migrate";
        items: readonly AccountEncryptionMigrateCollectionStageItem[];
    }>;

export class PluginCollectionAccountEncryptionTransitionConflictError extends Error {
    constructor() {
        super("Collection account-encryption transition lost its row currentness precondition");
        this.name = "PluginCollectionAccountEncryptionTransitionConflictError";
    }
}

export type PluginCollectionAccountEncryptionTransitionResult =
    | Readonly<{ status: "applied" }>
    | Readonly<{ status: "migration_incomplete" }>
    | Readonly<{ status: "invalid_content" }>
    | Readonly<{ status: "identity_relocation_unsupported" }>;

/**
 * These values are supplied by the Account transition owner after its
 * measured aggregate/capacity decision. Collection deliberately has no
 * fallback ceiling and cannot apply an unbounded activation.
 */
export type PluginCollectionAccountEncryptionTransitionLimits = Readonly<{
    participantLimit: number;
    encodedByteLimit: bigint;
}>;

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

type ValidatedTransitionRow = Readonly<{
    persisted: PersistedTransitionRow;
    sourceEnvelope: PluginCollectionContentEnvelopeV1;
    contract: ReturnType<typeof readMaterializedPluginCollectionContract>;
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
    item: AccountEncryptionMigrateCollectionStageItem,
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

function contentBytes(content: PluginCollectionContentEnvelopeV1): bigint {
    return BigInt(textEncoder.encode(JSON.stringify(content)).byteLength);
}

/**
 * The Collection owner defines the exact encoded-byte measurement used by the
 * Account transition capacity record. Keeping it here prevents the Account
 * coordinator from growing a second envelope-serialization rule.
 */
export function measurePluginCollectionAccountEncryptionTransitionContentBytes(
    content: PluginCollectionContentEnvelopeV1,
): bigint {
    return contentBytes(content);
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

async function readValidatedTransitionPageInTx(params: Readonly<{
    tx: Tx;
    accountId: string;
    sourceMode: "plain" | "e2ee";
    cursor?: CollectionIdentity;
}>): Promise<
    | Readonly<{
        status: "complete";
        rows: readonly ValidatedTransitionRow[];
        nextCursor?: CollectionIdentity;
    }>
    | Readonly<{ status: "invalid_content"; row: CollectionIdentity }>
    | Readonly<{ status: "identity_relocation_unsupported"; row: CollectionIdentity }>
> {
    const residualTombstone = await params.tx.pluginCollectionRow.findFirst({
        where: {
            accountId: params.accountId,
            deletedAt: { not: null },
            contentEnvelope: { not: getActivePrismaRuntime().JsonNull },
        },
        orderBy: [
            { pluginId: "asc" },
            { collectionId: "asc" },
            { rowId: "asc" },
        ],
        select: {
            pluginId: true,
            collectionId: true,
            rowId: true,
            contentEnvelope: true,
        },
    });
    if (residualTombstone) {
        return { status: "invalid_content", row: identityOf(residualTombstone) };
    }

    const page = await params.tx.pluginCollectionRow.findMany({
        where: {
            accountId: params.accountId,
            deletedAt: null,
            ...(params.cursor ? afterIdentity(params.cursor) : {}),
        },
        orderBy: [
            { pluginId: "asc" },
            { collectionId: "asc" },
            { rowId: "asc" },
        ],
        take: COLLECTION_TRANSITION_PAGE_SIZE + 1,
        select: pluginCollectionTransitionRowSelect,
    });
    const currentPage = page.slice(0, COLLECTION_TRANSITION_PAGE_SIZE);
    const rows: ValidatedTransitionRow[] = [];
    for (const row of currentPage) {
        const identity = identityOf(row);
        try {
            const contract = readMaterializedPluginCollectionContract(row.contract);
            if (
                row.pluginId !== contract.pluginId
                || row.collectionId !== contract.collectionId
                || row.schemaVersion !== contract.schemaVersion
                || row.contractDigest !== contract.contractDigest
                || row.projections.some((projection) => projection.rowRevision !== row.revision)
            ) {
                return { status: "invalid_content", row: identity };
            }
            // A live row of a collection that declares mode-derived identity
            // cannot survive the transition. Its address and its indexed
            // identity values are derived from the Account's encryption mode,
            // and the platform holds neither the Account key material nor the
            // plugin's private components, so it cannot compute where the row
            // would have to move. Refusing here — before the capacity ceiling
            // and before any writer — is the only outcome that keeps the row
            // reachable at the address its own plugin can still derive.
            if (contract.identityFields.length > 0) {
                return { status: "identity_relocation_unsupported", row: identity };
            }
            const stored = assertPluginCollectionStoredContentForAccountTransition({
                contract,
                encryptionMode: params.sourceMode,
                rowId: row.rowId,
                contentEnvelope: row.contentEnvelope,
                projections: row.projections,
            });
            rows.push({
                persisted: row,
                sourceEnvelope: stored.content,
                contract,
            });
        } catch (error) {
            if (error instanceof PluginCollectionMutationOperationError) {
                return { status: "invalid_content", row: identity };
            }
            return { status: "invalid_content", row: identity };
        }
    }
    const last = currentPage.at(-1);
    return {
        status: "complete",
        rows,
        ...(page.length > COLLECTION_TRANSITION_PAGE_SIZE && last
            ? { nextCursor: identityOf(last) }
            : {}),
    };
}

async function loadBoundedValidatedTransitionRowsInTx(params: Readonly<{
    tx: Tx;
    accountId: string;
    sourceMode: "plain" | "e2ee";
    limits: PluginCollectionAccountEncryptionTransitionLimits;
}>): Promise<
    | Readonly<{ status: "complete"; rows: readonly ValidatedTransitionRow[] }>
    | Readonly<{ status: "migration_incomplete" }>
    | Readonly<{ status: "invalid_content"; row: CollectionIdentity }>
    | Readonly<{ status: "identity_relocation_unsupported"; row: CollectionIdentity }>
> {
    const rows: ValidatedTransitionRow[] = [];
    let sourceContentBytes = 0n;
    let cursor: CollectionIdentity | undefined;
    for (;;) {
        const page = await readValidatedTransitionPageInTx({ ...params, ...(cursor ? { cursor } : {}) });
        if (page.status === "invalid_content") return page;
        if (page.status === "identity_relocation_unsupported") return page;
        for (const row of page.rows) {
            rows.push(row);
            sourceContentBytes += contentBytes(row.sourceEnvelope);
            if (
                rows.length > params.limits.participantLimit
                || sourceContentBytes > params.limits.encodedByteLimit
            ) {
                return { status: "migration_incomplete" };
            }
        }
        if (!page.nextCursor) break;
        cursor = page.nextCursor;
    }
    return { status: "complete", rows };
}

/**
 * Read-only exact live-row census for the Account-owned transition prepare
 * path. It exposes at most one fixed 500-row keyset page. The Account owner
 * accumulates/persists aggregate measurements and decides capacity; this
 * domain never creates an unbounded inventory or a fallback limit.
 */
export async function inspectPluginCollectionAccountEncryptionTransitionInTx(
    params: Readonly<{
        tx: Tx;
        accountId: string;
        sourceMode: "plain" | "e2ee";
        cursor?: CollectionIdentity;
    }>,
): Promise<PluginCollectionAccountEncryptionTransitionCensus> {
    const loaded = await readValidatedTransitionPageInTx(params);
    if (loaded.status === "invalid_content") return loaded;
    if (loaded.status === "identity_relocation_unsupported") return loaded;
    const resourcesByRowId = await readTransitionResourcesBatchInTx(
        params.tx,
        params.accountId,
        loaded.rows.map((row) => row.persisted),
    );
    const items = loaded.rows.map((row) => {
        const resource = resourcesByRowId.get(row.persisted.id);
        return {
            ...identityOf(row.persisted),
            ...(resource ? { resource } : {}),
            revision: row.persisted.revision,
            sourceEnvelope: row.sourceEnvelope,
            schemaVersion: row.persisted.schemaVersion,
            contractDigest: row.persisted.contractDigest,
        };
    });
    return {
        status: "complete",
        items,
        rowCount: items.length,
        sourceContentBytes: items.reduce(
            (total, row) => total + contentBytes(row.sourceEnvelope),
            0n,
        ),
        ...(loaded.nextCursor ? { nextCursor: loaded.nextCursor } : {}),
    };
}

export type PluginCollectionAccountEncryptionTransitionStageValidationResult =
    | Readonly<{
        status: "validated";
        items: readonly Readonly<{
            item: AccountEncryptionMigrateCollectionStageItem;
            sourceEncodedBytes: bigint;
            targetEncodedBytes: bigint;
        }>[];
    }>
    | Readonly<{ status: "migration_incomplete" }>
    | Readonly<{ status: "invalid_content" }>
    | Readonly<{ status: "identity_relocation_unsupported" }>;

/**
 * Validates a bounded candidate stage through the existing Collection
 * envelope/contract owner without writing row content. The Account coordinator
 * still owns the transition record and aggregate stage state; this adapter
 * merely canonicalizes the exact facts it is allowed to persist for a later
 * all-row CAS activation.
 */
export async function validatePluginCollectionAccountEncryptionTransitionStageInTx(
    params: Readonly<{
        tx: Tx;
        accountId: string;
        fromMode: "plain" | "e2ee";
        toMode: "plain" | "e2ee";
        ownerContentPublicKeyFingerprint?: string | null;
        targetRecipient?: VerifiedOtherResourceRecipientV1;
        limits: PluginCollectionAccountEncryptionTransitionLimits;
        items: readonly AccountEncryptionMigrateCollectionStageItem[];
    }>,
): Promise<PluginCollectionAccountEncryptionTransitionStageValidationResult> {
    if (
        !Number.isSafeInteger(params.limits.participantLimit)
        || params.limits.participantLimit < 0
        || params.limits.encodedByteLimit < 0n
        || params.items.length > params.limits.participantLimit
    ) {
        return { status: "invalid_content" };
    }
    const loaded = await loadBoundedValidatedTransitionRowsInTx({
        tx: params.tx,
        accountId: params.accountId,
        sourceMode: params.fromMode,
        limits: params.limits,
    });
    if (loaded.status === "invalid_content") return { status: "invalid_content" };
    if (loaded.status === "identity_relocation_unsupported") {
        return { status: "identity_relocation_unsupported" };
    }
    if (loaded.status === "migration_incomplete") {
        return { status: "migration_incomplete" };
    }

    const requestedByIdentity = new Map(
        params.items.map((item) => [identityKey(item), item] as const),
    );
    if (requestedByIdentity.size !== params.items.length) {
        return { status: "migration_incomplete" };
    }

    const requestedRows = loaded.rows.filter((row) => requestedByIdentity.has(identityKey(row.persisted)));
    const resourcesByRowId = await readTransitionResourcesBatchInTx(
        params.tx,
        params.accountId,
        requestedRows.map((row) => row.persisted),
    );
    const validated: Array<Readonly<{
        item: AccountEncryptionMigrateCollectionStageItem;
        sourceEncodedBytes: bigint;
        targetEncodedBytes: bigint;
    }>> = [];
    let targetEncodedBytes = 0n;
    for (const row of requestedRows) {
        const requested = requestedByIdentity.get(identityKey(row.persisted))!;
        if (
            requested.expectedRevision !== row.persisted.revision
            || requested.schemaVersion !== row.persisted.schemaVersion
            || requested.contractDigest !== row.persisted.contractDigest
            || !pluginJsonValuesEqual(requested.sourceEnvelope, row.sourceEnvelope)
        ) {
            return { status: "migration_incomplete" };
        }
        try {
            if (!await validResourceTargetInTx(params, resourcesByRowId.get(row.persisted.id), requested)) return { status: "invalid_content" };
            const target = assertPluginCollectionStoredContentForAccountTransition({
                contract: row.contract,
                encryptionMode: params.toMode,
                rowId: row.persisted.rowId,
                contentEnvelope: requested.targetEnvelope,
                projections: row.persisted.projections,
            });
            const targetBytes = contentBytes(target.content)
                + (requested.recipientKeyEnvelopes ? BigInt(textEncoder.encode(JSON.stringify(requested.recipientKeyEnvelopes)).byteLength) : 0n);
            targetEncodedBytes += targetBytes;
            if (targetEncodedBytes > params.limits.encodedByteLimit) {
                return { status: "migration_incomplete" };
            }
            validated.push({
                item: {
                    pluginId: row.persisted.pluginId,
                    collectionId: row.persisted.collectionId,
                    rowId: row.persisted.rowId,
                    expectedRevision: row.persisted.revision,
                    sourceEnvelope: row.sourceEnvelope,
                    targetEnvelope: target.content,
                    ...(requested.recipientKeyEnvelopes ? { recipientKeyEnvelopes: requested.recipientKeyEnvelopes } : {}),
                    schemaVersion: row.persisted.schemaVersion,
                    contractDigest: row.persisted.contractDigest,
                },
                sourceEncodedBytes: contentBytes(row.sourceEnvelope),
                targetEncodedBytes: targetBytes,
            });
        } catch (error) {
            if (error instanceof PluginCollectionMutationOperationError) {
                return { status: "invalid_content" };
            }
            return { status: "invalid_content" };
        }
    }
    if (validated.length !== params.items.length) {
        return { status: "migration_incomplete" };
    }
    if (await readAccountScopedTargetWritesRejectionInTx(params.tx, params.accountId, params.toMode,
        validated.flatMap(({ item }) => readPluginCollectionAccountScopedWrites(item.targetEnvelope)))) {
        return { status: "invalid_content" };
    }
    return { status: "validated", items: validated };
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

/**
 * Applies a fully staged Collection directive inside the existing Account
 * coordinator transaction. The caller must already hold the Account-first
 * fence and pass its authoritative source mode; this adapter deliberately
 * owns neither a route nor transition lifecycle/activation authority.
 */
export async function applyPluginCollectionAccountEncryptionTransitionInTx(
    params: Readonly<{
        tx: Tx;
        accountId: string;
        fromMode: "plain" | "e2ee";
        toMode: "plain" | "e2ee";
        ownerContentPublicKeyFingerprint?: string | null;
        targetRecipient?: VerifiedOtherResourceRecipientV1;
        limits: PluginCollectionAccountEncryptionTransitionLimits;
        directive: PluginCollectionAccountEncryptionTransitionDirective;
    }>,
): Promise<PluginCollectionAccountEncryptionTransitionResult> {
    if (
        !Number.isSafeInteger(params.limits.participantLimit)
        || params.limits.participantLimit < 0
        || params.limits.encodedByteLimit < 0n
    ) {
        return { status: "invalid_content" };
    }
    const loaded = await loadBoundedValidatedTransitionRowsInTx({
        tx: params.tx,
        accountId: params.accountId,
        sourceMode: params.fromMode,
        limits: params.limits,
    });
    if (loaded.status === "invalid_content") return { status: "invalid_content" };
    if (loaded.status === "identity_relocation_unsupported") {
        return { status: "identity_relocation_unsupported" };
    }
    if (loaded.status === "migration_incomplete") {
        return { status: "migration_incomplete" };
    }
    if (params.directive.action === "assert_empty") {
        return loaded.rows.length === 0
            ? { status: "applied" }
            : { status: "migration_incomplete" };
    }

    const targetsByIdentity = new Map(
        params.directive.items.map((item) => [identityKey(item), item] as const),
    );
    if (
        targetsByIdentity.size !== params.directive.items.length
        || targetsByIdentity.size !== loaded.rows.length
        || params.directive.items.length > params.limits.participantLimit
    ) {
        return { status: "migration_incomplete" };
    }

    let targetContentBytes = 0n;

    const resourcesByRowId = await readTransitionResourcesBatchInTx(
        params.tx,
        params.accountId,
        loaded.rows.map((row) => row.persisted),
    );
    const targetContentByRowId = new Map<string, PluginCollectionContentEnvelopeV1>();
    for (const row of loaded.rows) {
        const item = targetsByIdentity.get(identityKey(row.persisted));
        if (!item) return { status: "migration_incomplete" };
        if (
            item.expectedRevision !== row.persisted.revision
            || item.schemaVersion !== row.persisted.schemaVersion
            || item.contractDigest !== row.persisted.contractDigest
            || !pluginJsonValuesEqual(item.sourceEnvelope, row.sourceEnvelope)
        ) {
            return { status: "migration_incomplete" };
        }
        try {
            if (!await validResourceTargetInTx(params, resourcesByRowId.get(row.persisted.id), item)) return { status: "invalid_content" };
            const target = assertPluginCollectionStoredContentForAccountTransition({
                contract: row.contract,
                encryptionMode: params.toMode,
                rowId: row.persisted.rowId,
                contentEnvelope: item.targetEnvelope,
                projections: row.persisted.projections,
            });
            targetContentBytes += contentBytes(target.content)
                + (item.recipientKeyEnvelopes ? BigInt(textEncoder.encode(JSON.stringify(item.recipientKeyEnvelopes)).byteLength) : 0n);
            if (targetContentBytes > params.limits.encodedByteLimit) {
                return { status: "migration_incomplete" };
            }
            targetContentByRowId.set(row.persisted.id, target.content);
        } catch (error) {
            if (error instanceof PluginCollectionMutationOperationError) {
                return { status: "invalid_content" };
            }
            return { status: "invalid_content" };
        }
    }
    if (await readAccountScopedTargetWritesRejectionInTx(params.tx, params.accountId, params.toMode,
        [...targetContentByRowId.values()].flatMap(readPluginCollectionAccountScopedWrites))) {
        return { status: "invalid_content" };
    }

    const groups = groupRowsByCollection(loaded.rows);
    const maximumRevisionByCollection = new Map<string, number>();
    for (const row of loaded.rows) {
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
    const allSourceRelations: Array<{ sourceRowDbId: string; sourceRevision: number }> = [];
    for (const chunk of portableQueryChunks({
        values: [...new Set(loaded.rows.map((row) => row.persisted.id))],
        bindingsPerValue: 1,
        fixedBindings: 2,
    })) {
        allSourceRelations.push(...await params.tx.pluginCollectionRelation.findMany({
            where: {
                accountId: params.accountId,
                sourceRowDbId: { in: [...chunk] },
                deletedAt: null,
            },
            select: { sourceRowDbId: true, sourceRevision: true },
        }));
    }
    const relationsByRowId = new Map<string, number[]>();
    for (const relation of allSourceRelations) {
        const revisions = relationsByRowId.get(relation.sourceRowDbId) ?? [];
        revisions.push(relation.sourceRevision);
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
            throw new PluginCollectionAccountEncryptionTransitionConflictError();
        }
        if (states.some((state) => state.indexedThroughRevision !== maximumRevision)) {
            return { status: "invalid_content" };
        }
        statesByGroup.set(group.key, states);
    }

    for (const row of loaded.rows) {
        if ((relationsByRowId.get(row.persisted.id) ?? []).some((revision) => revision !== row.persisted.revision)) {
            return { status: "invalid_content" };
        }
    }

    for (const group of groups) {
        const states = statesByGroup.get(group.key) ?? [];
        if (states.length === 0 || group.rows.length === 0) continue;
        const stateIds = states.map((state) => state.id);
        const groupRowIds = [...new Set(group.rows.map((row) => row.persisted.rowId))];
        const entries: Array<{ indexStateId: string; rowId: string; rowRevision: number }> = [];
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
                    select: { indexStateId: true, rowId: true, rowRevision: true },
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

    const beforeUsage = buildPluginCollectionUsageSnapshot({ rows: loaded.rows.map(row => row.persisted) });
    // Validate and prepare every participating row before writing so revision
    // overflow or missing targets abort cleanly without partial statements.
    const preparedRows = loaded.rows.map((row) => {
        const target = targetContentByRowId.get(row.persisted.id);
        if (!target) throw new PluginCollectionAccountEncryptionTransitionConflictError();
        const serializedContent = JSON.stringify(target);
        if (serializedContent === undefined) {
            throw new PluginCollectionAccountEncryptionTransitionConflictError();
        }
        // The transition advances each participating row exactly once through
        // the canonical Collection allocator. A row whose revision the
        // persisted column can no longer advance cannot be relocated, and the
        // whole activation transaction rolls back rather than overflowing.
        const nextRevision = advancePluginCollectionRevision(row.persisted.revision);
        return {
            row,
            id: row.persisted.id,
            rowId: row.persisted.rowId,
            oldRevision: row.persisted.revision,
            nextRevision,
            serializedContent,
            projectionCount: row.persisted.projections.length,
            relationCount: (relationsByRowId.get(row.persisted.id) ?? []).length,
            hasSharing: hasResourceKeysOrGrants(row.persisted),
        };
    });

    if (preparedRows.length > 0) {
        const { sql, identifier } = storageSql();
        const dialect = resolveDbSqlDialect(getDbProviderFromEnv(process.env, "postgres"));
        const jsonValueSql = (encoded: string) => dialect === "postgres"
            ? sql.sql`CAST(${encoded} AS jsonb)`
            : dialect === "mysql"
                ? sql.sql`CAST(${encoded} AS JSON)`
                : sql.sql`${encoded}`;
        const updatedAt = new Date();

        // 1. Batch PluginCollectionRow content + revision CAS updates.
        const rowIdCol = identifier("id");
        const contentCol = identifier("contentEnvelope");
        const revisionCol = identifier("revision");
        const updatedAtCol = identifier("updatedAt");
        const accountIdCol = identifier("accountId");
        const deletedAtCol = identifier("deletedAt");
        for (const chunk of portableQueryChunks({ values: preparedRows, bindingsPerValue: 4, fixedBindings: 3 })) {
            const contentCases = sql.join(
                chunk.map((item) => sql.sql`WHEN ${item.id} THEN ${jsonValueSql(item.serializedContent)}`),
                " ",
            );
            const rowPredicates = sql.join(
                chunk.map((item) => sql.sql`(${rowIdCol} = ${item.id} AND ${revisionCol} = ${item.oldRevision})`),
                " OR ",
            );
            const updated = await params.tx.$executeRaw(sql.sql`
                UPDATE ${identifier("PluginCollectionRow")}
                SET ${contentCol} = CASE ${rowIdCol} ${contentCases} ELSE ${contentCol} END,
                    ${revisionCol} = ${revisionCol} + 1,
                    ${updatedAtCol} = ${updatedAt}
                WHERE ${accountIdCol} = ${params.accountId}
                    AND ${deletedAtCol} IS NULL
                    AND (${rowPredicates})
            `);
            if (updated !== chunk.length) {
                throw new PluginCollectionAccountEncryptionTransitionConflictError();
            }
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
                const targetItem = targetsByIdentity.get(identityKey(item.row.persisted));
                for (const envelope of targetItem?.recipientKeyEnvelopes ?? []) {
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
            for (const chunk of portableQueryChunks({ values: projectionRows, bindingsPerValue: 2, fixedBindings: 2 })) {
                const expectedCount = chunk.reduce((sum, item) => sum + item.projectionCount, 0);
                const predicates = sql.join(
                    chunk.map((item) => sql.sql`(${rowDbIdCol} = ${item.id} AND ${rowRevisionCol} = ${item.oldRevision})`),
                    " OR ",
                );
                const updated = await params.tx.$executeRaw(sql.sql`
                    UPDATE ${identifier("PluginCollectionProjection")}
                    SET ${rowRevisionCol} = ${rowRevisionCol} + 1,
                        ${updatedAtCol} = ${updatedAt}
                    WHERE ${predicates}
                `);
                if (updated !== expectedCount) {
                    throw new PluginCollectionAccountEncryptionTransitionConflictError();
                }
            }
        }

        // 4. Batch PluginCollectionRelation sourceRevision CAS updates.
        const relationRows = preparedRows.filter((item) => item.relationCount > 0);
        if (relationRows.length > 0) {
            const sourceRowDbIdCol = identifier("sourceRowDbId");
            const sourceRevisionCol = identifier("sourceRevision");
            for (const chunk of portableQueryChunks({ values: relationRows, bindingsPerValue: 2, fixedBindings: 2 })) {
                const expectedCount = chunk.reduce((sum, item) => sum + item.relationCount, 0);
                const predicates = sql.join(
                    chunk.map((item) => sql.sql`(${sourceRowDbIdCol} = ${item.id} AND ${sourceRevisionCol} = ${item.oldRevision})`),
                    " OR ",
                );
                const updated = await params.tx.$executeRaw(sql.sql`
                    UPDATE ${identifier("PluginCollectionRelation")}
                    SET ${sourceRevisionCol} = ${sourceRevisionCol} + 1,
                        ${updatedAtCol} = ${updatedAt}
                    WHERE ${deletedAtCol} IS NULL
                        AND (${predicates})
                `);
                if (updated !== expectedCount) {
                    throw new PluginCollectionAccountEncryptionTransitionConflictError();
                }
            }
        }

        // 5. Batch PluginCollectionIndexEntry rowRevision CAS updates across all index states.
        const indexEntryUpdates: Array<Readonly<{ indexStateId: string; rowId: string; oldRevision: number }>> = [];
        for (const item of preparedRows) {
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
                    throw new PluginCollectionAccountEncryptionTransitionConflictError();
                }
            }
        }
    }

    await applyPluginCollectionUsageDeltaInTx({
        tx: params.tx,
        accountId: params.accountId,
        delta: createPluginCollectionUsageDelta({
            before: beforeUsage,
            after: buildPluginCollectionUsageSnapshot({ rows: loaded.rows.map(row => ({
                ...row.persisted,
                contentEnvelope: targetContentByRowId.get(row.persisted.id),
            })) }),
        }),
    });

    for (const group of groups) {
        const states = statesByGroup.get(group.key) ?? [];
        const currentMaximumRevision = maximumRevisionByCollection.get(
            `${group.pluginId}\u0000${group.collectionId}`,
        );
        if (currentMaximumRevision === undefined) {
            throw new PluginCollectionAccountEncryptionTransitionConflictError();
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
                throw new PluginCollectionAccountEncryptionTransitionConflictError();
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
    for (const row of loaded.rows) {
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
    const sharedRowIds = loaded.rows
        .filter((row) => hasResourceKeysOrGrants(row.persisted))
        .map((row) => row.persisted.id);
    if (sharedRowIds.length > 0) {
        await publishCollectionSharingRowIdsChangedInTx(params.tx, sharedRowIds);
    }
    return { status: "applied" };
}
