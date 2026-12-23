import { PluginAccountPluginIntentV1Schema } from '@happier-dev/protocol/plugins/availability/v1';
import { PLUGIN_COLLECTION_ROW_RECENCY_INDEX_V1 } from '@happier-dev/protocol/plugins/data/collectionQueryWireV1';
import type { Prisma } from '@prisma/client';
import { mergeResourceGrantArmPages } from '@/app/teams/resourceGrantAccess';
import { PluginCollectionContractReadResultV1Schema, PluginCollectionGetResultV1Schema, PluginCollectionQueryResultV1Schema, PluginCollectionRowV1Schema, PluginCollectionUiQueryTransportResultV1Schema, PLUGIN_COLLECTION_INDEX_SORT_KEY_MAX_BYTES_V1, assertPluginCollectionContentEnvelopeForModeV1, comparePluginCollectionIndexSortKeysV1, encodePluginCollectionIndexTuplePrefixV1, getPluginCollectionScalarKindV1, nextPluginCollectionIndexPrefixV1, resolvePluginCollectionContractReadPlanV1, validatePluginCollectionUiQueryResultV1, type NormalizedPluginAccountCollectionContractV1, type PluginCollectionContractAccessReadResultV1, type PluginCollectionContractReadRequestV1, type PluginCollectionContractReadResultV1, type PluginCollectionIndexScalarV1, type PluginCollectionGetRequestV1, type PluginCollectionGetResultV1, type PluginCollectionIndexScalarValueV1, type PluginCollectionQueryRequestV1, type PluginCollectionQueryResultV1, type PluginCollectionReadErrorCodeV1, type PluginCollectionRowV1, type PluginCollectionUiQueryTransportResultV1 } from '@happier-dev/protocol/plugins/data/collectionsV1';
import { PluginCollectionContractRefV1Schema, pluginCollectionContractKeyV1, type PluginCollectionContractRefV1 } from '@happier-dev/protocol/plugins/data/collectionContractRefV1';
import { PluginCollectionPresenceResultV1Schema, type PluginCollectionPresenceRequestV1, type PluginCollectionPresenceResultV1 } from '@happier-dev/protocol/plugins/data/collectionPresenceV1';
import { isCanonicalPluginCollectionIndexedInstantV1, validatePluginCollectionUiQueryParametersV1, type NormalizedPluginCollectionUiQueryDescriptorV1, type PluginCollectionUiQueryRequestV1 } from '@happier-dev/protocol/plugins/data/collectionUiQueryWireV1';
import { computeCanonicalDomainSeparatedDigest } from '@happier-dev/protocol/crypto/canonicalDigest';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { type PluginCollectionScalarKindV1 } from '@happier-dev/protocol/plugins/data/collectionContributionV1';
import { z } from "zod/mini";

import { deriveAccountEncryptionCurrentnessFromRow } from "@/app/encryption/accountContentKeyAdmission";
import { deriveAccountRecipientEnvelopeReadinessFromRow, type AccountRecipientEnvelopeReadiness } from "@/app/encryption/accountRecipientEnvelopeReadiness";
import { db } from "@/storage/db";
import { inReadSnapshot, type Tx } from "@/storage/inTx";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import { getActivePrismaRuntime, getDbProviderFromEnv } from "@/storage/prisma";
import { resolveDbSqlDialect } from "@/config/databaseProvider";
import { findExactMaterializedPluginCollectionContractTx, readMaterializedPluginCollectionContract } from "./contracts";
import { readCollectionRecipientKeysInTx } from "./sharingStorage";
import type { PluginCollectionSharingListRequestV1 } from '@happier-dev/protocol/plugins/data/collectionSharingV1';
import { readPluginCollectionIndexEntriesByRawOrdinalKey, readSharedPluginCollectionIndexEntriesByRawOrdinalKey } from "./rawOrdinalIndex";
import { diagnosePluginCollectionReadRefusal } from "./readRefusal";

const COLLECTION_CURSOR_VERSION = 1;
const UTF8_ENCODER = new TextEncoder();
const UTF8_DECODER = new TextDecoder();
const COLLECTION_CURSOR_FINGERPRINT_BYTES = 32;
const COLLECTION_CURSOR_KEY_LENGTH_OFFSET = 1 + COLLECTION_CURSOR_FINGERPRINT_BYTES;
const COLLECTION_CURSOR_HEADER_BYTES = COLLECTION_CURSOR_KEY_LENGTH_OFFSET + 2;
const COLLECTION_CURSOR_HEADER_BASE64_CHARS = Math.ceil(COLLECTION_CURSOR_HEADER_BYTES / 3) * 4;
// Native base64url row IDs and older cuid row IDs share this alphabet.
const COLLECTION_ROW_ID = /^[A-Za-z0-9_-]+$/u;

type QueryBounds = Readonly<{
    lower?: Uint8Array;
    upper?: Uint8Array;
    intervals?: readonly Readonly<{ lower?: Uint8Array; upper?: Uint8Array }>[];
    queryFingerprint: string;
    empty: boolean;
}>;

type AccountQueryCurrentness = Readonly<{
    encryptionMode: "plain" | "e2ee";
    changeCursor: number;
    recipient: Readonly<{
        account: Parameters<typeof parseCurrentAccount>[0];
        readiness: AccountRecipientEnvelopeReadiness;
    }>;
}>;

type CollectionReadPlan = ReturnType<typeof resolvePluginCollectionContractReadPlanV1>;

type CurrentCollectionQuery = Readonly<{
    account: AccountQueryCurrentness;
    writerContractRef: PluginCollectionContractRefV1;
    storageContractId: string;
    storageContract: NormalizedPluginAccountCollectionContractV1;
    contract: NormalizedPluginAccountCollectionContractV1;
    readPlan: NonNullable<CollectionReadPlan>;
}>;

const materializedReadPlans = new WeakMap<NormalizedPluginAccountCollectionContractV1,
    WeakMap<NormalizedPluginAccountCollectionContractV1, CollectionReadPlan>>();

function resolveMaterializedReadPlan(currentWriter: NormalizedPluginAccountCollectionContractV1,
    requested: NormalizedPluginAccountCollectionContractV1): CollectionReadPlan {
    if (currentWriter === requested) return resolvePluginCollectionContractReadPlanV1({ currentWriter, requested });
    const plans = materializedReadPlans.get(currentWriter)
        ?? new WeakMap<NormalizedPluginAccountCollectionContractV1, CollectionReadPlan>();
    const existing = plans.get(requested);
    if (existing !== undefined) return existing;
    // Both objects are the Data owner's prepared, immutable declarations.
    // Account admission and the current writer still come from this read's snapshot.
    const plan = resolvePluginCollectionContractReadPlanV1({ currentWriter, requested });
    plans.set(requested, plan);
    materializedReadPlans.set(currentWriter, plans);
    return plan;
}

type CollectionPageRow = Readonly<{
    rowId: string;
    revision: number;
    contentEnvelope: unknown;
    projections: readonly Readonly<{
        fieldId: string;
        typedEncodedValue: string;
        rowRevision: number;
    }>[];
}>;

type CollectionIndexPage = Readonly<{
    pageEntries: readonly Readonly<{
        encodedSortKey: Uint8Array;
        rowId: string;
        rowRevision: number;
    }>[];
    rowsById: ReadonlyMap<string, CollectionPageRow>;
    nextCursor?: string;
}>;

/**
 * The Account, admitted contract, index and row reads that make one query
 * result must share the same database snapshot.  Keep that boundary explicit
 * so neither the direct reader nor the static UI adapter can introduce an
 * independent cursor/read path.
 */
type CollectionQueryReadClient = Pick<Tx,
    "$queryRaw"
    | "account"
    | "pluginCollectionContract"
    | "pluginCollectionIndexState"
    | "pluginCollectionIndexEntry"
    | "pluginCollectionAbsenceEpoch"
    | "pluginCollectionRow"
>;

/**
 * One canonical Collection read failure at the authenticated server boundary.
 * Static UI queries are an adapter over this owner, rather than a second
 * query/error path.
 */
export class PluginCollectionReadOperationError extends Error {
    constructor(readonly code: PluginCollectionReadErrorCodeV1) {
        super(code);
        this.name = "PluginCollectionReadOperationError";
    }
}

export class PluginCollectionUiQueryOperationError extends PluginCollectionReadOperationError {
    constructor(readonly code: PluginCollectionReadErrorCodeV1) {
        super(code);
        this.name = "PluginCollectionUiQueryOperationError";
    }
}

function parseCurrentAccount(input: Readonly<{
    id: string;
    publicKey: string | null;
    encryptionMode: string | null;
    contentPublicKey: Uint8Array | null;
    contentPublicKeySig: Uint8Array | null;
    seq: number;
}>): AccountQueryCurrentness {
    const currentness = deriveAccountEncryptionCurrentnessFromRow(input);
    if (currentness.status !== "ready") {
        throw new PluginCollectionUiQueryOperationError("collection_content_mode_mismatch");
    }
    return {
        encryptionMode: currentness.currentness.encryptionMode,
        changeCursor: input.seq,
        recipient: { account: input, readiness: deriveAccountRecipientEnvelopeReadinessFromRow(input, currentness) },
    };
}

function scalarKindForContractField(
    contract: NormalizedPluginAccountCollectionContractV1,
    field: string,
): PluginCollectionScalarKindV1 {
    try {
        return getPluginCollectionScalarKindV1({ schema: contract.schema, field });
    } catch (error) {
        if (error instanceof PluginCollectionReadOperationError) throw error;
        throw new PluginCollectionUiQueryOperationError("collection_contract_inconsistent");
    }
}

function assertContentEnvelopeMode(value: unknown, encryptionMode: "plain" | "e2ee") {
    try {
        return assertPluginCollectionContentEnvelopeForModeV1(value, encryptionMode);
    } catch {
        throw new PluginCollectionUiQueryOperationError("collection_content_mode_mismatch");
    }
}

function resolveDescriptorValue(
    value: NormalizedPluginCollectionUiQueryDescriptorV1["prefix"][number],
    parameters: PluginCollectionUiQueryRequestV1["parameters"],
): null | boolean | string | number {
    if (value.kind === "literal") return value.value;
    const parameter = parameters[value.parameterId];
    if (parameter === undefined) {
        throw new PluginCollectionUiQueryOperationError("collection_query_invalid");
    }
    return parameter;
}

function encodeQueryPrefix(input: Readonly<{
    values: readonly PluginCollectionIndexScalarV1[];
}>): Uint8Array | undefined {
    if (input.values.length === 0) return undefined;
    try {
        return encodePluginCollectionIndexTuplePrefixV1({ fields: input.values });
    } catch (error) {
        if (error instanceof PluginCollectionReadOperationError) throw error;
        throw new PluginCollectionUiQueryOperationError("collection_contract_inconsistent");
    }
}

function buildQueryBounds(input: Readonly<{
    accountId: string;
    contract: NormalizedPluginAccountCollectionContractV1;
    descriptor: NormalizedPluginCollectionUiQueryDescriptorV1;
    request: PluginCollectionUiQueryRequestV1;
}>): QueryBounds {
    const index = input.contract.indexes.find((candidate) => candidate.id === input.descriptor.indexId);
    if (!index) {
        throw new PluginCollectionUiQueryOperationError("collection_contract_inconsistent");
    }
    try {
        validatePluginCollectionUiQueryParametersV1(input.descriptor, input.request.parameters);
    } catch {
        throw new PluginCollectionUiQueryOperationError("collection_query_invalid");
    }

    const prefix = input.descriptor.prefix.map((value, position) => ({
        kind: scalarKindForContractField(input.contract, index.fields[position]!.field),
        value: resolveDescriptorValue(value, input.request.parameters),
        direction: index.fields[position]!.direction,
    }) satisfies PluginCollectionIndexScalarV1);
    const rangeField = index.fields[prefix.length];
    const basePrefix = encodeQueryPrefix({ values: prefix });
    const lowerValuePrefix = input.descriptor.range?.lower && rangeField
        ? encodeQueryPrefix({
            values: [...prefix, {
                kind: scalarKindForContractField(input.contract, rangeField.field),
                value: resolveDescriptorValue(input.descriptor.range.lower, input.request.parameters),
                direction: rangeField.direction,
            }],
        })
        : undefined;
    const upperValuePrefix = input.descriptor.range?.upper && rangeField
        ? encodeQueryPrefix({
            values: [...prefix, {
                kind: scalarKindForContractField(input.contract, rangeField.field),
                value: resolveDescriptorValue(input.descriptor.range.upper, input.request.parameters),
                direction: rangeField.direction,
            }],
        })
        : undefined;
    const nextPrefix = (prefixValue: Uint8Array | undefined): Uint8Array | undefined => {
        if (prefixValue === undefined) return undefined;
        try {
            return nextPluginCollectionIndexPrefixV1(prefixValue) ?? undefined;
        } catch {
            throw new PluginCollectionUiQueryOperationError("collection_contract_inconsistent");
        }
    };
    const descendingRange = rangeField?.direction === "desc";
    const lower = descendingRange
        ? upperValuePrefix ?? basePrefix
        : lowerValuePrefix ?? basePrefix;
    const upper = descendingRange
        ? nextPrefix(lowerValuePrefix ?? basePrefix)
        : nextPrefix(upperValuePrefix ?? basePrefix);
    if (!input.descriptor.range) {
        // An equality-only prefix always uses the one contiguous encoded tuple
        // range, regardless of the next index field's declared direction.
        const equalityUpper = nextPrefix(basePrefix);
        const queryFingerprint = computeCanonicalDomainSeparatedDigest(
            "happier.plugin.collection-ui-query.cursor.v1",
            [
                input.accountId,
                input.contract.contractDigest,
                input.descriptor.indexId,
                input.descriptor.id,
                input.descriptor.order,
                basePrefix ?? new Uint8Array(),
                equalityUpper ?? new Uint8Array(),
            ],
        );
        return {
            ...(basePrefix !== undefined ? { lower: basePrefix } : {}),
            ...(equalityUpper !== undefined ? { upper: equalityUpper } : {}),
            queryFingerprint,
            empty: basePrefix !== undefined
                && equalityUpper !== undefined
                && comparePluginCollectionIndexSortKeysV1(basePrefix, equalityUpper) >= 0,
        };
    }
    const queryFingerprint = computeCanonicalDomainSeparatedDigest(
        "happier.plugin.collection-ui-query.cursor.v1",
        [
            input.accountId,
            input.contract.contractDigest,
            input.descriptor.indexId,
            input.descriptor.id,
            input.descriptor.order,
            lower ?? new Uint8Array(),
            upper ?? new Uint8Array(),
        ],
    );
    return {
        ...(lower !== undefined ? { lower } : {}),
        ...(upper !== undefined ? { upper } : {}),
        queryFingerprint,
        empty: lower !== undefined
            && upper !== undefined
            && comparePluginCollectionIndexSortKeysV1(lower, upper) >= 0,
    };
}

function encodeCursor(input: Readonly<{
    queryFingerprint: string;
    lastSortKey: Uint8Array;
}>): string {
    const fingerprint = decodeBase64(input.queryFingerprint, "base64url");
    if (
        encodeBase64(fingerprint, "base64url") !== input.queryFingerprint
        || fingerprint.byteLength !== COLLECTION_CURSOR_FINGERPRINT_BYTES
        || input.lastSortKey.byteLength === 0
        || input.lastSortKey.byteLength > PLUGIN_COLLECTION_INDEX_SORT_KEY_MAX_BYTES_V1
    ) {
        throw new Error("Collection cursor cannot encode an invalid canonical key.");
    }
    const cursor = new Uint8Array(COLLECTION_CURSOR_HEADER_BYTES + input.lastSortKey.byteLength);
    cursor[0] = COLLECTION_CURSOR_VERSION;
    cursor.set(fingerprint, 1);
    new DataView(cursor.buffer).setUint16(
        COLLECTION_CURSOR_KEY_LENGTH_OFFSET,
        input.lastSortKey.byteLength,
        false,
    );
    cursor.set(input.lastSortKey, COLLECTION_CURSOR_HEADER_BYTES);
    return encodeBase64(cursor, "base64url");
}

function decodeCursor(input: Readonly<{
    cursor: string;
    queryFingerprint: string;
}>): Uint8Array {
    try {
        const bytes = decodeBase64(input.cursor, "base64url");
        if (encodeBase64(bytes, "base64url") !== input.cursor) {
            throw new Error("Cursor is not canonical base64url.");
        }
        if (bytes.byteLength < COLLECTION_CURSOR_HEADER_BYTES || bytes[0] !== COLLECTION_CURSOR_VERSION) {
            throw new Error("Cursor envelope is invalid.");
        }
        const sortKeyLength = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint16(
            COLLECTION_CURSOR_KEY_LENGTH_OFFSET,
            false,
        );
        if (
            sortKeyLength === 0
            || sortKeyLength > PLUGIN_COLLECTION_INDEX_SORT_KEY_MAX_BYTES_V1
            || bytes.byteLength !== COLLECTION_CURSOR_HEADER_BYTES + sortKeyLength
        ) {
            throw new Error("Cursor key length is invalid.");
        }
        const fingerprint = encodeBase64(
            bytes.slice(1, 1 + COLLECTION_CURSOR_FINGERPRINT_BYTES),
            "base64url",
        );
        if (fingerprint !== input.queryFingerprint) {
            throw new Error("Cursor belongs to a different query.");
        }
        return bytes.slice(COLLECTION_CURSOR_HEADER_BYTES);
    } catch {
        throw new PluginCollectionUiQueryOperationError("collection_cursor_invalid");
    }
}

function decodeSharedIndexCursor(cursor: string, queryFingerprint: string): { encodedSortKey: Uint8Array; id: string } {
    let separator: number;
    try {
        // Both the envelope and the row ID can contain underscores. The existing
        // envelope length locates the separator without changing the wire format.
        const header = decodeBase64(cursor.slice(0, COLLECTION_CURSOR_HEADER_BASE64_CHARS), "base64url");
        const sortKeyLength = new DataView(header.buffer, header.byteOffset, header.byteLength)
            .getUint16(COLLECTION_CURSOR_KEY_LENGTH_OFFSET, false);
        separator = Math.ceil((COLLECTION_CURSOR_HEADER_BYTES + sortKeyLength) * 4 / 3);
    } catch {
        throw new PluginCollectionReadOperationError("collection_cursor_invalid");
    }
    const id = cursor.slice(separator + 1);
    if (cursor[separator] !== "_" || !COLLECTION_ROW_ID.test(id)) {
        throw new PluginCollectionReadOperationError("collection_cursor_invalid");
    }
    return { encodedSortKey: decodeCursor({ cursor: cursor.slice(0, separator), queryFingerprint }), id };
}

type RecencyQuery = Pick<PluginCollectionQueryRequestV1, 'prefix' | 'prefixes' | 'range' | 'cursor' | 'limit' | 'order'>;

type CollectionRecencyPosition = Readonly<{ id: string; rowId: string; revision: number; updatedAt: Date }>;
type CollectionRecencyRead = Readonly<{
    where: Prisma.PluginCollectionRowWhereInput;
    orderBy: Prisma.PluginCollectionRowOrderByWithRelationInput[];
    take: number;
}>;

/** Pages the Account or grant-authorized position set using existing server row metadata. */
async function readCollectionRecencyPageInTx<Row extends CollectionRecencyPosition>(input: Readonly<{
    readRows: (selection: CollectionRecencyRead) => Promise<Row[]>;
    scope: readonly Prisma.PluginCollectionRowWhereInput[];
    scopeIdentity: readonly string[];
    query: RecencyQuery;
}>) {
    const { query } = input;
    if (query.prefix.length || query.prefixes !== undefined || query.range !== undefined) {
        throw new PluginCollectionReadOperationError('collection_query_invalid');
    }
    const queryFingerprint = computeCanonicalDomainSeparatedDigest(
        'happier.plugin.collection-row-recency.cursor.v1', [...input.scopeIdentity, query.order]);
    const direction = query.order;
    let after: Prisma.PluginCollectionRowWhereInput = {};
    if (query.cursor) {
        try {
            const key = decodeCursor({ cursor: query.cursor, queryFingerprint });
            const position: unknown = JSON.parse(UTF8_DECODER.decode(key));
            if (!Array.isArray(position) || position.length !== 2) throw new Error('Invalid row recency position');
            const [time, id]: readonly unknown[] = position;
            if (typeof time !== 'number' || !Number.isSafeInteger(time) || typeof id !== 'string' || !COLLECTION_ROW_ID.test(id)) {
                throw new Error('Invalid row recency position');
            }
            const updatedAt = new Date(time);
            if (!Number.isFinite(updatedAt.getTime())) throw new Error('Invalid row recency time');
            after = {
                updatedAt: direction === 'desc' ? { lte: updatedAt } : { gte: updatedAt },
                OR: [
                    { updatedAt: direction === 'desc' ? { lt: updatedAt } : { gt: updatedAt } },
                    { updatedAt, id: direction === 'desc' ? { lt: id } : { gt: id } },
                ],
            };
        } catch {
            throw new PluginCollectionReadOperationError('collection_cursor_invalid');
        }
    }
    const take = query.limit + 1;
    const pages = await Promise.all(input.scope.map(scope => input.readRows({
        where: { AND: [scope, after] },
        orderBy: [{ updatedAt: direction }, { id: direction }],
        take,
    })));
    const merged = mergeResourceGrantArmPages(pages, (left, right) => {
        const time = left.updatedAt.getTime() - right.updatedAt.getTime();
        if (time) return direction === 'desc' ? -time : time;
        const id = left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
        return direction === 'desc' ? -id : id;
    }, take);
    const positions = merged.slice(0, query.limit);
    const last = positions.at(-1);
    return {
        rows: positions,
        positions: positions.map(({ id, rowId, revision }) => ({ id, rowId, rowRevision: revision })),
        nextCursor: merged.length > query.limit && last
            ? encodeCursor({ queryFingerprint, lastSortKey: UTF8_ENCODER.encode(JSON.stringify([last.updatedAt.getTime(), last.id])) })
            : null,
    };
}

/**
 * Intersects an opaque page position with the declared index interval. A
 * cursor fingerprint binds reuse to one query, but it is not a secret, so a
 * caller-supplied descending sort key must never replace that query's upper
 * bound and expand its result set.
 */
function entryWhereForPage(input: Readonly<{
    bounds: Pick<QueryBounds, "lower" | "upper">;
    lastSortKey?: Uint8Array;
    order: "asc" | "desc";
}>): Readonly<{ lower?: Uint8Array; upper?: Uint8Array; after?: Uint8Array }> {
    if (input.order === "asc") {
        return {
            ...(input.bounds.lower !== undefined ? { lower: input.bounds.lower } : {}),
            ...(input.bounds.upper !== undefined ? { upper: input.bounds.upper } : {}),
            ...(input.lastSortKey !== undefined ? { after: input.lastSortKey } : {}),
        };
    }
    const upper = input.lastSortKey === undefined
        ? input.bounds.upper
        : input.bounds.upper === undefined
            || comparePluginCollectionIndexSortKeysV1(input.lastSortKey, input.bounds.upper) < 0
            ? input.lastSortKey
            : input.bounds.upper;
    return {
        ...(input.bounds.lower !== undefined ? { lower: input.bounds.lower } : {}),
        ...(upper !== undefined ? { upper } : {}),
    };
}

/**
 * The direct and static UI readers have distinct bounds and materialization
 * contracts, but share this one transaction-scoped index/page executor. It
 * owns readiness, opaque cursor admission, raw ordinal paging, exact row
 * revision correspondence, and continuation construction.
 */
async function readCollectionIndexPageInTx(input: Readonly<{
    tx: CollectionQueryReadClient;
    accountId: string;
    current: CurrentCollectionQuery;
    indexId: string;
    bounds: QueryBounds;
    cursor?: string;
    order: "asc" | "desc";
    limit: number;
    projectedFields?: readonly string[];
    error(code: PluginCollectionReadErrorCodeV1): PluginCollectionReadOperationError;
}>): Promise<CollectionIndexPage> {
    const indexState = await input.tx.pluginCollectionIndexState.findFirst({
        where: {
            accountId: input.accountId,
            pluginId: input.current.storageContract.pluginId,
            collectionId: input.current.storageContract.collectionId,
            indexId: input.indexId,
            contractDigest: input.current.storageContract.contractDigest,
            buildState: "ready",
            indexedThroughRevision: { not: null },
        },
        select: { id: true, contractId: true },
    });
    if (!indexState || indexState.contractId !== input.current.storageContractId) {
        throw input.error("collection_index_not_ready");
    }

    const lastSortKey = input.cursor
        ? decodeCursor({ cursor: input.cursor, queryFingerprint: input.bounds.queryFingerprint })
        : undefined;
    const entryBounds = entryWhereForPage({
        bounds: input.bounds,
        lastSortKey,
        order: input.order,
    });
    const entries = input.bounds.empty
        ? []
        : await readPluginCollectionIndexEntriesByRawOrdinalKey({
            tx: input.tx,
            indexStateId: indexState.id,
            bounds: entryBounds,
            intervals: input.bounds.intervals,
            order: input.order,
            take: input.limit + 1,
        });
    if (entries === null) {
        throw input.error("collection_contract_inconsistent");
    }
    const pageEntries = entries.slice(0, input.limit);
    const rowWhere = {
        accountId: input.accountId,
        pluginId: input.current.storageContract.pluginId,
        collectionId: input.current.storageContract.collectionId,
        schemaVersion: input.current.storageContract.schemaVersion,
        contractDigest: input.current.storageContract.contractDigest,
        deletedAt: null,
        rowId: { in: pageEntries.map((entry) => entry.rowId) },
    };
    const rows: readonly CollectionPageRow[] = pageEntries.length === 0
        ? []
        : input.projectedFields === undefined
            ? await input.tx.pluginCollectionRow.findMany({
                where: rowWhere,
                select: {
                    rowId: true,
                    revision: true,
                    contentEnvelope: true,
                    projections: {
                        select: {
                            fieldId: true,
                            typedEncodedValue: true,
                            rowRevision: true,
                        },
                    },
                },
            })
            : await input.tx.pluginCollectionRow.findMany({
                where: rowWhere,
                select: {
                    rowId: true,
                    revision: true,
                    contentEnvelope: true,
                    projections: {
                        where: { fieldId: { in: [...input.projectedFields] } },
                        select: {
                            fieldId: true,
                            typedEncodedValue: true,
                            rowRevision: true,
                        },
                    },
                },
            });
    return {
        pageEntries,
        rowsById: new Map(rows.map((row) => [row.rowId, row])),
        ...(entries.length > input.limit && pageEntries.length > 0
            ? {
                nextCursor: encodeCursor({
                    queryFingerprint: input.bounds.queryFingerprint,
                    lastSortKey: pageEntries[pageEntries.length - 1]!.encodedSortKey,
                }),
            }
            : {}),
    };
}

function projectionValue(input: Readonly<{
    encoded: string;
    kind: PluginCollectionScalarKindV1;
}>): null | boolean | string | number {
    try {
        const value: unknown = JSON.parse(input.encoded);
        if (value === null) return null;
        if (input.kind === "boolean" && typeof value === "boolean") return value;
        if (input.kind === "finiteNumber" && typeof value === "number" && Number.isFinite(value)) return value;
        if (input.kind === "string" && typeof value === "string") return value;
        if (
            input.kind === "instant"
            && typeof value === "string"
            && isCanonicalPluginCollectionIndexedInstantV1(value)
        ) return value;
    } catch {
        // The typed branch below converts every malformed projection to one
        // fail-closed contract result without leaking any field value.
    }
    throw new PluginCollectionUiQueryOperationError("collection_contract_inconsistent");
}

type CollectionContractAdmissionRow = Parameters<typeof parseCurrentAccount>[0] & Readonly<{
    pluginId: string | null;
    desiredVersion: string | null;
    enabled: boolean | number | null;
    offlineUiHosting: string | null;
    writableCollectionsText: string | null;
    revision: bigint | number | null;
    readerRetained: boolean | number | bigint;
}>;

const COLLECTION_READ_CONTRACT_SELECT = {
    id: true,
    pluginId: true,
    collectionId: true,
    schemaVersion: true,
    contractDigest: true,
    normalizedSchema: true,
    indexes: true,
    relations: true,
    privacyProjection: true,
} as const;

type LoadedMaterializedContractRow = Prisma.PluginCollectionContractGetPayload<{
    select: typeof COLLECTION_READ_CONTRACT_SELECT;
}>;

/** Capture Accounts, their selected intent, and the exact retained-reader witness in one batched read. */
async function readCollectionContractAdmissions(
    database: CollectionQueryReadClient,
    accountIds: readonly string[],
    pluginId: string,
    reader: PluginCollectionContractRefV1,
): Promise<Map<string, CollectionContractAdmissionRow>> {
    const uniqueIds = [...new Set(accountIds)];
    const byAccountId = new Map<string, CollectionContractAdmissionRow>();
    if (uniqueIds.length === 0) return byAccountId;
    const prisma = getActivePrismaRuntime();
    const provider = resolveDbSqlDialect(getDbProviderFromEnv(process.env, "postgres"));
    const mysql = provider === "mysql";
    const quote = mysql ? "`" : '"';
    const identifier = (name: string) => prisma.raw(`${quote}${name}${quote}`);
    const contracts = prisma.sql`r.${identifier("collectionContracts")}`;
    // Select only the exact membership fact, independent of the retained catalog's size.
    const membership = provider === "postgres"
        ? prisma.sql`${contracts} @> ${JSON.stringify([reader])}::jsonb`
        : mysql
            ? prisma.sql`JSON_CONTAINS(${contracts}, ${JSON.stringify(reader)})`
            : prisma.sql`EXISTS (
                SELECT 1 FROM json_each(${contracts}) AS retained_ref
                WHERE json_extract(retained_ref.value, '$.pluginId') = ${reader.pluginId}
                    AND json_extract(retained_ref.value, '$.collectionId') = ${reader.collectionId}
                    AND json_extract(retained_ref.value, '$.schemaVersion') = ${reader.schemaVersion}
                    AND json_extract(retained_ref.value, '$.contractDigest') = ${reader.contractDigest}
            )`;
    for (const chunk of portableQueryChunks({ values: uniqueIds, bindingsPerValue: 1, fixedBindings: 8 })) {
        const accountFilter = chunk.length === 1
            ? prisma.sql`a.${identifier("id")} = ${chunk[0]}`
            : prisma.sql`a.${identifier("id")} IN (${prisma.join([...chunk])})`;
        const rows = await database.$queryRaw<CollectionContractAdmissionRow[]>(prisma.sql`
            SELECT a.${identifier("id")},
                a.${identifier("publicKey")}, a.${identifier("encryptionMode")},
                a.${identifier("contentPublicKey")}, a.${identifier("contentPublicKeySig")}, a.${identifier("seq")},
                i.${identifier("pluginId")}, i.${identifier("desiredVersion")}, i.${identifier("enabled")},
                i.${identifier("offlineUiHosting")}, i.${identifier("revision")},
                CAST(i.${identifier("writableCollections")} AS ${prisma.raw(mysql ? "CHAR" : "TEXT")})
                    AS ${identifier("writableCollectionsText")},
                CASE WHEN i.${identifier("desiredVersion")} IS NULL THEN TRUE ELSE EXISTS (
                    SELECT 1 FROM ${identifier("AccountPluginRelease")} r
                    WHERE r.${identifier("accountId")} = a.${identifier("id")}
                        AND r.${identifier("pluginId")} = i.${identifier("pluginId")} AND ${membership}
                ) END AS ${identifier("readerRetained")}
            FROM ${identifier("Account")} a
            LEFT JOIN ${identifier("AccountPluginIntent")} i
                ON i.${identifier("accountId")} = a.${identifier("id")} AND i.${identifier("pluginId")} = ${pluginId}
            WHERE ${accountFilter}
        `);
        for (const row of rows) byAccountId.set(row.id, row);
    }
    return byAccountId;
}

function contractRefIdentityKey(ref: PluginCollectionContractRefV1): string {
    return `${ref.pluginId}\u0000${ref.collectionId}\u0000${ref.schemaVersion}\u0000${ref.contractDigest}`;
}

function tryExtractWriterContractRef(
    account: CollectionContractAdmissionRow | undefined,
    collectionId: string,
): PluginCollectionContractRefV1 | null {
    if (!account || account.pluginId === null) return null;
    let writableCollections: unknown;
    try {
        writableCollections = JSON.parse(account.writableCollectionsText ?? "null");
    } catch {
        return null;
    }
    const parsedIntent = PluginAccountPluginIntentV1Schema.safeParse({
        pluginId: account.pluginId,
        desiredVersion: account.desiredVersion,
        enabled: account.enabled === true || account.enabled === 1,
        offlineUiHosting: account.offlineUiHosting,
        writableCollections,
        revision: account.revision?.toString(),
    });
    if (!parsedIntent.success || !parsedIntent.data.enabled) return null;
    return parsedIntent.data.writableCollections.find((candidate) => candidate.collectionId === collectionId) ?? null;
}

function resolveCurrentContractFromPreloaded(input: Readonly<{
    account: CollectionContractAdmissionRow | undefined;
    request: Readonly<{
        pluginId: string;
        collectionId: string;
        readerContext: PluginCollectionContractRefV1;
    }>;
    contractsByKey: ReadonlyMap<string, LoadedMaterializedContractRow>;
    parsedContractsById: Map<string, NormalizedPluginAccountCollectionContractV1>;
}>): CurrentCollectionQuery {
    const requestedRef = input.request.readerContext;
    const { account } = input;
    if (!account) throw diagnosePluginCollectionReadRefusal(
        new PluginCollectionUiQueryOperationError("collection_unavailable"), "account_missing", input.request);
    let currentAccount: AccountQueryCurrentness;
    try {
        currentAccount = parseCurrentAccount(account);
    } catch (error) {
        if (error instanceof PluginCollectionReadOperationError) {
            throw diagnosePluginCollectionReadRefusal(error, "account_content_mode_mismatch", input.request);
        }
        throw error;
    }

    if (account.pluginId === null) throw diagnosePluginCollectionReadRefusal(
        new PluginCollectionUiQueryOperationError("collection_unavailable"), "intent_missing", input.request);
    let writableCollections: unknown;
    try {
        writableCollections = JSON.parse(account.writableCollectionsText ?? "null");
    } catch {
        writableCollections = null;
    }
    const parsedIntent = PluginAccountPluginIntentV1Schema.safeParse({
        pluginId: account.pluginId,
        desiredVersion: account.desiredVersion,
        enabled: account.enabled === true || account.enabled === 1,
        offlineUiHosting: account.offlineUiHosting,
        writableCollections,
        revision: account.revision?.toString(),
    });
    if (!parsedIntent.success || !parsedIntent.data.enabled) {
        throw diagnosePluginCollectionReadRefusal(new PluginCollectionUiQueryOperationError("collection_unavailable"),
            "intent_invalid_or_disabled", input.request);
    }
    const writer = parsedIntent.data.writableCollections.find((candidate) => (
        candidate.collectionId === input.request.collectionId
    ));
    if (!writer) throw diagnosePluginCollectionReadRefusal(
        new PluginCollectionUiQueryOperationError("collection_unavailable"), "writer_not_selected", input.request);

    const readerScopeMatches = requestedRef.pluginId === input.request.pluginId
        && requestedRef.collectionId === input.request.collectionId;
    const sameRef = refsMatch(writer, requestedRef);
    const readerRetained = account.readerRetained === true || account.readerRetained === 1 || account.readerRetained === 1n;
    const persisted = input.contractsByKey.get(contractRefIdentityKey(writer));
    if (!persisted) throw diagnosePluginCollectionReadRefusal(
        new PluginCollectionUiQueryOperationError("collection_unavailable"), "writer_not_materialized", input.request, writer);
    const readCachedContract = (row: LoadedMaterializedContractRow): NormalizedPluginAccountCollectionContractV1 => {
        const existing = input.parsedContractsById.get(row.id);
        if (existing) return existing;
        const parsed = readMaterializedPluginCollectionContract(row);
        input.parsedContractsById.set(row.id, parsed);
        return parsed;
    };
    try {
        const currentWriter = readCachedContract(persisted);
        if (!readerScopeMatches) {
            throw diagnosePluginCollectionReadRefusal(new PluginCollectionReadOperationError("collection_unavailable"),
                "reader_scope_mismatch", input.request, writer);
        }
        if (!readerRetained) {
            throw diagnosePluginCollectionReadRefusal(new PluginCollectionReadOperationError("collection_unavailable"),
                "reader_release_not_retained", input.request, writer);
        }
        const requestedRow = sameRef ? persisted : input.contractsByKey.get(contractRefIdentityKey(requestedRef));
        if (!requestedRow) throw diagnosePluginCollectionReadRefusal(
            new PluginCollectionReadOperationError("collection_update_required"), "reader_not_materialized", input.request, writer);
        const requested = requestedRow === persisted
            ? currentWriter
            : readCachedContract(requestedRow);
        const readPlan = resolveMaterializedReadPlan(currentWriter, requested);
        if (!readPlan) throw diagnosePluginCollectionReadRefusal(
            new PluginCollectionReadOperationError("collection_update_required"), "reader_writer_incompatible", input.request, writer);
        return {
            account: currentAccount,
            writerContractRef: writer,
            storageContractId: persisted.id,
            storageContract: currentWriter,
            contract: requested,
            readPlan,
        };
    } catch (error) {
        if (error instanceof PluginCollectionReadOperationError) throw error;
        throw diagnosePluginCollectionReadRefusal(new PluginCollectionUiQueryOperationError("collection_contract_inconsistent"),
            "materialized_contract_invalid", input.request, writer);
    }
}

/**
 * Preload admission rows and materialized contracts for many row owners in fixed
 * SQL statements, while preserving per-owner lazy refusal order for callers.
 */
export async function prepareCurrentContractsForAccountsInTx(input: Readonly<{
    accountIds: readonly string[];
    request: Readonly<{
        pluginId: string;
        collectionId: string;
        readerContext: PluginCollectionContractRefV1;
    }>;
}>, database: CollectionQueryReadClient = db): Promise<(accountId: string, request?: Readonly<{
    pluginId: string;
    collectionId: string;
    readerContext: PluginCollectionContractRefV1;
}>) => CurrentCollectionQuery> {
    const requestedRef = input.request.readerContext;
    const admissionsByAccountId = await readCollectionContractAdmissions(
        database,
        input.accountIds,
        input.request.pluginId,
        requestedRef,
    );
    const readerScopeMatches = requestedRef.pluginId === input.request.pluginId
        && requestedRef.collectionId === input.request.collectionId;
    const neededRefsByKey = new Map<string, PluginCollectionContractRefV1>();
    for (const account of admissionsByAccountId.values()) {
        const writer = tryExtractWriterContractRef(account, input.request.collectionId);
        if (!writer) continue;
        neededRefsByKey.set(contractRefIdentityKey(writer), writer);
        const readerRetained = account.readerRetained === true || account.readerRetained === 1 || account.readerRetained === 1n;
        if (readerScopeMatches && readerRetained && !refsMatch(writer, requestedRef)) {
            neededRefsByKey.set(contractRefIdentityKey(requestedRef), requestedRef);
        }
    }
    const contractsByKey = new Map<string, LoadedMaterializedContractRow>();
    const neededRefs = [...neededRefsByKey.values()];
    if (neededRefs.length > 0) {
        for (const chunk of portableQueryChunks({ values: neededRefs, bindingsPerValue: 4, fixedBindings: 2 })) {
            const rows = await database.pluginCollectionContract.findMany({
                where: {
                    OR: chunk.map((ref) => ({
                        pluginId: ref.pluginId,
                        collectionId: ref.collectionId,
                        schemaVersion: ref.schemaVersion,
                        contractDigest: ref.contractDigest,
                    })),
                },
                select: COLLECTION_READ_CONTRACT_SELECT,
            });
            for (const row of rows) contractsByKey.set(contractRefIdentityKey(row), row);
        }
    }
    const parsedContractsById = new Map<string, NormalizedPluginAccountCollectionContractV1>();
    const resolvedByAccountId = new Map<string, CurrentCollectionQuery>();
    return (accountId, requestOverride) => {
        const cached = resolvedByAccountId.get(accountId);
        if (cached) return cached;
        const resolved = resolveCurrentContractFromPreloaded({
            account: admissionsByAccountId.get(accountId),
            request: requestOverride ?? input.request,
            contractsByKey,
            parsedContractsById,
        });
        resolvedByAccountId.set(accountId, resolved);
        return resolved;
    };
}

export async function resolveCurrentContract(input: Readonly<{
    accountId: string;
    request: Readonly<{
        pluginId: string;
        collectionId: string;
        readerContext: PluginCollectionContractRefV1;
    }>;
}>, database: CollectionQueryReadClient = db): Promise<CurrentCollectionQuery> {
    const resolve = await prepareCurrentContractsForAccountsInTx({
        accountIds: [input.accountId],
        request: input.request,
    }, database);
    return resolve(input.accountId, input.request);
}

function refsMatch(
    left: PluginCollectionContractRefV1,
    right: PluginCollectionContractRefV1,
): boolean {
    return left.pluginId === right.pluginId
        && left.collectionId === right.collectionId
        && left.schemaVersion === right.schemaVersion
        && left.contractDigest === right.contractDigest;
}

/**
 * Data's exact-ref projection for an already admitted Account release. The
 * release/intent rows grant the ref; immutable Data columns alone reconstruct
 * the contract. Neither a UI manifest nor a caller-supplied writer context can
 * substitute for that correspondence.
 */
export async function readCurrentPluginCollectionContract(input: Readonly<{
    accountId: string;
    request: PluginCollectionContractReadRequestV1;
}>): Promise<PluginCollectionContractReadResultV1 | PluginCollectionContractAccessReadResultV1> {
    const ref = PluginCollectionContractRefV1Schema.parse(input.request.ref);
    const snapshot = await inReadSnapshot(tx => resolveCurrentContract({
        accountId: input.accountId,
        request: { pluginId: ref.pluginId, collectionId: ref.collectionId, readerContext: ref },
    }, tx));
    // The caller holds this digest's immutable contract: admit, but do not re-deliver it.
    if (input.request.omitContract === true) return { access: snapshot.readPlan.access };
    return PluginCollectionContractReadResultV1Schema.parse({
        access: snapshot.readPlan.access,
        contract: snapshot.contract,
    });
}

/**
 * Content-free startup demand across retained contracts. This does not admit a
 * Collection reader or writer: activation must still use the normal owners.
 */
export async function readPluginCollectionPresence(input: Readonly<{
    accountId: string;
    request: PluginCollectionPresenceRequestV1;
}>): Promise<PluginCollectionPresenceResultV1> {
    const collections = [...new Map(input.request.collections.map(collection => (
        [pluginCollectionContractKeyV1(collection), collection] as const
    ))).values()];
    const snapshot = await inReadSnapshot(async tx => {
        const account = await tx.account.findUnique({ where: { id: input.accountId }, select: {
            id: true, publicKey: true, encryptionMode: true, contentPublicKey: true, contentPublicKeySig: true, seq: true,
        } });
        if (!account) throw new PluginCollectionReadOperationError("collection_unavailable");
        const current = parseCurrentAccount(account);
        if (collections.length === 0) return { result: { collections: [], changeCursor: current.changeCursor }, current };
        const prisma = getActivePrismaRuntime();
        const provider = resolveDbSqlDialect(getDbProviderFromEnv(process.env, "postgres"));
        const quote = provider === "mysql" ? "`" : '"';
        const identifier = (name: string) => prisma.raw(`${quote}${name}${quote}`);
        const pluginId = identifier("pluginId");
        const collectionId = identifier("collectionId");
        // The existing Data JSON-table pattern keeps bind count constant and
        // performs one indexed EXISTS per requested key, never a body census.
        const encoded = JSON.stringify(collections);
        const requested = provider === "mysql"
            ? prisma.sql`JSON_TABLE(${encoded}, '$[*]' COLUMNS (pluginId TEXT PATH '$.pluginId', collectionId TEXT PATH '$.collectionId'))`
            : provider === "sqlite"
                ? prisma.sql`(SELECT json_extract(value, '$.pluginId') AS ${pluginId}, json_extract(value, '$.collectionId') AS ${collectionId} FROM json_each(${encoded}))`
                : prisma.sql`jsonb_to_recordset(${encoded}::jsonb)`;
        const columns = provider === "postgres" ? prisma.sql`(${pluginId} text, ${collectionId} text)` : prisma.empty;
        const rows = await tx.$queryRaw<Array<{ pluginId: string; collectionId: string; present: number | bigint }>>(prisma.sql`
            SELECT requested.${pluginId}, requested.${collectionId}, CASE WHEN EXISTS (
                SELECT 1 FROM ${identifier("PluginCollectionRow")} AS presence_row
                WHERE presence_row.${identifier("accountId")} = ${input.accountId}
                    AND presence_row.${pluginId} = requested.${pluginId}
                    AND presence_row.${collectionId} = requested.${collectionId}
                    AND presence_row.${identifier("deletedAt")} IS NULL
            ) THEN 1 ELSE 0 END AS ${identifier("present")}
            FROM ${requested} AS requested${columns}
        `);
        const presenceByKey = new Map(rows.map(row => [pluginCollectionContractKeyV1(row), row.present === 1 || row.present === 1n]));
        return { current, result: PluginCollectionPresenceResultV1Schema.parse({
            collections: collections.map(collection => ({ ...collection, present: presenceByKey.get(pluginCollectionContractKeyV1(collection)) })),
            changeCursor: current.changeCursor,
        }) };
    });
    return snapshot.result;
}

function directIndexScalar(input: Readonly<{
    contract: NormalizedPluginAccountCollectionContractV1;
    field: string;
    direction: "asc" | "desc";
    value: PluginCollectionIndexScalarValueV1;
}>): PluginCollectionIndexScalarV1 {
    return {
        kind: scalarKindForContractField(input.contract, input.field),
        value: input.value,
        direction: input.direction,
    };
}

function encodeDirectQueryPrefix(input: Readonly<{
    fields: readonly PluginCollectionIndexScalarV1[];
}>): Uint8Array | undefined {
    if (input.fields.length === 0) return undefined;
    try {
        return encodePluginCollectionIndexTuplePrefixV1(input);
    } catch {
        throw new PluginCollectionReadOperationError("collection_query_invalid");
    }
}

function nextDirectQueryPrefix(value: Uint8Array | undefined): Uint8Array | undefined {
    if (value === undefined) return undefined;
    try {
        return nextPluginCollectionIndexPrefixV1(value) ?? undefined;
    } catch {
        throw new PluginCollectionReadOperationError("collection_contract_inconsistent");
    }
}

/**
 * Converts the only admitted generic index predicate into the same bounded
 * sort-key interval that the static UI adapter consumes. There is no
 * alternate predicate language or index-selection path.
 */
function buildDirectQueryBounds(input: Readonly<{
    accountId: string;
    contract: NormalizedPluginAccountCollectionContractV1;
    request: Pick<PluginCollectionQueryRequestV1, "indexId" | "prefix" | "prefixes" | "range" | "order">;
}>): QueryBounds {
    const index = input.contract.indexes.find((candidate) => candidate.id === input.request.indexId);
    if (!index || input.request.prefix.length > index.fields.length) {
        throw new PluginCollectionReadOperationError("collection_query_invalid");
    }
    if (input.request.prefixes !== undefined) {
        if (input.request.prefix.length > 0) throw new PluginCollectionReadOperationError("collection_query_invalid");
        const intervals = input.request.prefixes.map(prefix => buildDirectQueryBounds({
            ...input, request: { ...input.request, prefix, prefixes: undefined },
        })).filter(bounds => !bounds.empty).sort((left, right) => left.lower === undefined ? -1
            : right.lower === undefined ? 1 : comparePluginCollectionIndexSortKeysV1(left.lower, right.lower));
        const merged: Array<{ lower?: Uint8Array; upper?: Uint8Array }> = [];
        for (const interval of intervals) {
            const previous = merged[merged.length - 1];
            if (previous !== undefined && (previous.upper === undefined || interval.lower === undefined
                || comparePluginCollectionIndexSortKeysV1(interval.lower, previous.upper) <= 0)) {
                if (interval.upper === undefined || (previous.upper !== undefined
                    && comparePluginCollectionIndexSortKeysV1(interval.upper, previous.upper) > 0)) previous.upper = interval.upper;
            } else merged.push({ lower: interval.lower, upper: interval.upper });
        }
        return {
            intervals: merged,
            empty: merged.length === 0,
            queryFingerprint: computeCanonicalDomainSeparatedDigest("happier.plugin.collection-query-set.cursor.v1", [
                input.accountId, input.contract.pluginId, input.contract.collectionId, input.contract.contractDigest,
                input.request.indexId, input.request.order,
                ...merged.flatMap(interval => [interval.lower ?? new Uint8Array(), interval.upper ?? new Uint8Array()]),
            ]),
        };
    }
    const prefix = input.request.prefix.map((value, position) => {
        const field = index.fields[position];
        if (!field) throw new PluginCollectionReadOperationError("collection_query_invalid");
        return directIndexScalar({
            contract: input.contract,
            field: field.field,
            direction: field.direction,
            value,
        });
    });
    const rangeField = index.fields[prefix.length];
    if (input.request.range && !rangeField) {
        throw new PluginCollectionReadOperationError("collection_query_invalid");
    }

    const basePrefix = encodeDirectQueryPrefix({ fields: prefix });
    const boundPrefix = (value: PluginCollectionIndexScalarValueV1 | undefined): Uint8Array | undefined => {
        if (value === undefined || !rangeField) return undefined;
        return encodeDirectQueryPrefix({
            fields: [...prefix, directIndexScalar({
                contract: input.contract,
                field: rangeField.field,
                direction: rangeField.direction,
                value,
            })],
        });
    };
    const lowerValuePrefix = boundPrefix(input.request.range?.lower);
    const upperValuePrefix = boundPrefix(input.request.range?.upper);
    if (!input.request.range) {
        const upper = nextDirectQueryPrefix(basePrefix);
        return {
            ...(basePrefix !== undefined ? { lower: basePrefix } : {}),
            ...(upper !== undefined ? { upper } : {}),
            queryFingerprint: computeCanonicalDomainSeparatedDigest(
                "happier.plugin.collection-query.cursor.v1",
                [
                    input.accountId,
                    input.contract.pluginId,
                    input.contract.collectionId,
                    input.contract.contractDigest,
                    input.request.indexId,
                    input.request.order,
                    basePrefix ?? new Uint8Array(),
                    upper ?? new Uint8Array(),
                ],
            ),
            empty: basePrefix !== undefined
                && upper !== undefined
                && comparePluginCollectionIndexSortKeysV1(basePrefix, upper) >= 0,
        };
    }

    const descendingRange = rangeField?.direction === "desc";
    const lower = descendingRange
        ? upperValuePrefix ?? basePrefix
        : lowerValuePrefix ?? basePrefix;
    const upper = descendingRange
        ? nextDirectQueryPrefix(lowerValuePrefix ?? basePrefix)
        : nextDirectQueryPrefix(upperValuePrefix ?? basePrefix);
    return {
        ...(lower !== undefined ? { lower } : {}),
        ...(upper !== undefined ? { upper } : {}),
        queryFingerprint: computeCanonicalDomainSeparatedDigest(
            "happier.plugin.collection-query.cursor.v1",
            [
                input.accountId,
                input.contract.pluginId,
                input.contract.collectionId,
                input.contract.contractDigest,
                input.request.indexId,
                input.request.order,
                lower ?? new Uint8Array(),
                upper ?? new Uint8Array(),
            ],
        ),
        empty: lower !== undefined
            && upper !== undefined
            && comparePluginCollectionIndexSortKeysV1(lower, upper) >= 0,
    };
}

/** Shared pages use the same declared bounds as the Account reader. A physical
 * row id breaks a sort-key tie between two owners with the same logical row id. */
export async function readSharedCollectionIndexPageInTx(input: Readonly<{
    tx: Tx;
    actorAccountId: string;
    request: PluginCollectionSharingListRequestV1;
    query: NonNullable<PluginCollectionSharingListRequestV1["query"]>;
    candidates: readonly Prisma.PluginCollectionRowWhereInput[];
}>) {
    const { tx, actorAccountId, request, query } = input;
    const { pluginId, collectionId, readerContext, sharedWithTeamId } = request;
    if (readerContext.pluginId !== pluginId || readerContext.collectionId !== collectionId) {
        throw new PluginCollectionReadOperationError("collection_unavailable");
    }
    const stored = await findExactMaterializedPluginCollectionContractTx({ tx, ref: readerContext });
    if (!stored) throw new PluginCollectionReadOperationError("collection_update_required");
    const contract = readMaterializedPluginCollectionContract(stored);
    if (query.index === PLUGIN_COLLECTION_ROW_RECENCY_INDEX_V1) {
        const { positions, nextCursor } = await readCollectionRecencyPageInTx({
            readRows: selection => tx.pluginCollectionRow.findMany({
                ...selection,
                select: { id: true, rowId: true, revision: true, updatedAt: true },
            }),
            scope: input.candidates.map(arm => ({ pluginId, collectionId, AND: [arm] })),
            scopeIdentity: ['shared', actorAccountId, pluginId, collectionId, contract.contractDigest,
                sharedWithTeamId ?? '', request.projection ?? ''],
            query,
        });
        return { positions, nextCursor };
    }
    const bounds = buildDirectQueryBounds({
        accountId: actorAccountId, contract, request: { ...query, indexId: query.index },
    });
    const queryFingerprint = computeCanonicalDomainSeparatedDigest("happier.plugin.collection-shared-query.cursor.v1",
        [bounds.queryFingerprint, sharedWithTeamId ?? "", request.projection ?? ""]);
    const after = query.cursor ? decodeSharedIndexCursor(query.cursor, queryFingerprint) : undefined;
    const entries = bounds.empty ? [] : await readSharedPluginCollectionIndexEntriesByRawOrdinalKey({
        tx, actorAccountId, sharedWithTeamId, pluginId, collectionId, indexId: query.index,
        bounds, intervals: bounds.intervals, after, order: query.order, take: query.limit + 1,
    });
    if (!entries) throw new PluginCollectionReadOperationError("collection_contract_inconsistent");
    const positions = entries.slice(0, query.limit);
    const last = positions.at(-1);
    return {
        positions,
        nextCursor: entries.length > query.limit && last
            ? `${encodeCursor({ queryFingerprint, lastSortKey: last.encodedSortKey })}_${last.id}`
            : null,
    };
}

function readContentEnvelopeForCurrentMode(value: unknown, encryptionMode: "plain" | "e2ee") {
    try {
        return assertPluginCollectionContentEnvelopeForModeV1(value, encryptionMode);
    } catch {
        throw new PluginCollectionReadOperationError("collection_content_mode_mismatch");
    }
}

function readCollectionProjectionField(
    current: CurrentCollectionQuery,
    projections: ReadonlyMap<string, CollectionPageRow["projections"][number]>,
    revision: number,
    field: string,
    kind: PluginCollectionScalarKindV1,
): null | boolean | string | number {
    if (current.readPlan.absentProjectionFields?.has(field)) return null;
    const stored = projections.get(field);
    if (!stored || stored.rowRevision !== revision) {
        throw new PluginCollectionUiQueryOperationError("collection_index_not_ready");
    }
    return projectionValue({ encoded: stored.typedEncodedValue, kind });
}

export function materializeDirectCollectionRow(input: Readonly<{
    current: CurrentCollectionQuery;
    row: Readonly<{
        rowId: string;
        revision: number;
        contentEnvelope: unknown;
        projections: readonly Readonly<{
            fieldId: string;
            typedEncodedValue: string;
            rowRevision: number;
        }>[];
    }>;
}>): PluginCollectionRowV1 {
    const content = readContentEnvelopeForCurrentMode(
        input.row.contentEnvelope,
        input.current.account.encryptionMode,
    );
    const expectedFields = input.current.contract.serverReadable;
    const storedFieldCount = expectedFields.length - (input.current.readPlan.absentProjectionFields?.size ?? 0);
    const projections = new Map(input.row.projections.map((projection) => [projection.fieldId, projection]));
    if (input.row.projections.length !== storedFieldCount || projections.size !== storedFieldCount) {
        throw new PluginCollectionReadOperationError("collection_contract_inconsistent");
    }
    const projection: Record<string, null | boolean | string | number> = {};
    for (const field of expectedFields) {
        projection[field] = readCollectionProjectionField(input.current, projections, input.row.revision,
            field, scalarKindForContractField(input.current.contract, field));
    }
    try {
        return PluginCollectionRowV1Schema.parse({
            rowId: input.row.rowId,
            revision: input.row.revision,
            content,
            projection,
        });
    } catch {
        throw new PluginCollectionReadOperationError("collection_contract_inconsistent");
    }
}

/**
 * Canonical authenticated direct row reader. It resolves the Account-owned
 * current contract on every operation and never accepts caller contract,
 * Account, release, or raw database identity authority.
 */
export async function getPluginCollection(input: Readonly<{
    accountId: string;
    request: PluginCollectionGetRequestV1;
}>): Promise<PluginCollectionGetResultV1> {
    return await inReadSnapshot(tx => getPluginCollectionInTx(tx, input));
}

/** Sharing admission consumes this same snapshot reader after grant authorization. */
export async function getPluginCollectionInTx(tx: Tx, input: Readonly<{
    accountId: string; request: PluginCollectionGetRequestV1;
}>): Promise<PluginCollectionGetResultV1> {
        const current = await resolveCurrentContract(input, tx);
        const row = await tx.pluginCollectionRow.findFirst({
            where: {
                accountId: input.accountId,
                pluginId: current.storageContract.pluginId,
                collectionId: current.storageContract.collectionId,
                schemaVersion: current.storageContract.schemaVersion,
                contractDigest: current.storageContract.contractDigest,
                rowId: input.request.rowId,
                deletedAt: null,
            },
            select: {
                rowId: true,
                revision: true,
                contentEnvelope: true,
                projections: {
                    where: { fieldId: { in: [...current.contract.serverReadable] } },
                    select: {
                        fieldId: true,
                        typedEncodedValue: true,
                        rowRevision: true,
                    },
                },
            },
        });
        const absenceEpoch = await tx.pluginCollectionAbsenceEpoch.findUnique({
            where: { accountId_pluginId_collectionId: {
                accountId: input.accountId,
                pluginId: current.storageContract.pluginId,
                collectionId: current.storageContract.collectionId,
            } },
            select: { epoch: true },
        });
        const keys = row && current.account.encryptionMode === 'e2ee'
            ? await readCollectionRecipientKeysInTx(tx, { ownerAccountId: input.accountId, actorAccountId: input.accountId,
                pluginId: input.request.pluginId, collectionId: input.request.collectionId, rowIds: [row.rowId],
                recipient: current.account.recipient, recipientEnvelopeUse: 'ordinary_read' })
            : undefined;
        return {
            // Rows were admitted at the persisted-row boundary. Only the
            // separately stored scalar still needs admission here.
            row: row
                ? { ...materializeDirectCollectionRow({ current, row }), ...(keys?.has(row.rowId) ? { encryptedDataKey: keys.get(row.rowId)! } : {}) }
                : null,
            absenceEpoch: PluginCollectionGetResultV1Schema.shape.absenceEpoch.parse(absenceEpoch?.epoch ?? 0),
        } satisfies PluginCollectionGetResultV1;
}

/**
 * Canonical authenticated direct bounded-index reader. Static UI queries
 * remain a constrained adapter in this same module; they do not establish a
 * parallel cursor, index, or Account-currentness owner.
 */
export async function queryPluginCollection(input: Readonly<{
    accountId: string;
    request: PluginCollectionQueryRequestV1;
}>): Promise<PluginCollectionQueryResultV1> {
    const snapshot = await inReadSnapshot(async (tx) => {
        const current = await resolveCurrentContract(input, tx);
        const page = input.request.indexId === PLUGIN_COLLECTION_ROW_RECENCY_INDEX_V1
            ? await readOwnCollectionRecencyPageInTx(tx, input, current)
            : await readCollectionIndexPageInTx({
                tx,
                accountId: input.accountId,
                current,
                indexId: input.request.indexId,
                bounds: buildDirectQueryBounds({
                    accountId: input.accountId,
                    contract: current.contract,
                    request: input.request,
                }),
                cursor: input.request.cursor,
                order: input.request.order,
                limit: input.request.limit,
                projectedFields: current.contract.serverReadable,
                error: (code) => new PluginCollectionReadOperationError(code),
            });
        const keys = current.account.encryptionMode === 'e2ee'
            ? await readCollectionRecipientKeysInTx(tx, { ownerAccountId: input.accountId, actorAccountId: input.accountId,
                pluginId: input.request.pluginId, collectionId: input.request.collectionId, rowIds: page.pageEntries.map(entry => entry.rowId),
                recipient: current.account.recipient, recipientEnvelopeUse: 'ordinary_read' })
            : undefined;
        const resultRows = page.pageEntries.map((entry) => {
            const row = page.rowsById.get(entry.rowId);
            if (!row || row.revision !== entry.rowRevision) {
                throw new PluginCollectionReadOperationError("collection_index_not_ready");
            }
            return { ...materializeDirectCollectionRow({ current, row }), ...(keys?.has(row.rowId) ? { encryptedDataKey: keys.get(row.rowId)! } : {}) };
        });
        return {
            result: {
                rows: resultRows,
                ...(input.request.includeWriterContractRef ? { writerContractRef: current.writerContractRef } : {}),
                ...(page.nextCursor ? {
                    nextCursor: PluginCollectionQueryResultV1Schema.shape.nextCursor.parse(page.nextCursor),
                } : {}),
                // Rows and this cursor are read from this one transaction
                // snapshot. A later mutation remains observable to watch.
                changeCursor: PluginCollectionQueryResultV1Schema.shape.changeCursor.parse(current.account.changeCursor),
            } satisfies PluginCollectionQueryResultV1,
        };
    });
    return snapshot.result;
}

async function readOwnCollectionRecencyPageInTx(
    tx: Tx,
    input: Readonly<{ accountId: string; request: PluginCollectionQueryRequestV1 }>,
    current: CurrentCollectionQuery,
) {
    const scope = {
        accountId: input.accountId,
        pluginId: current.storageContract.pluginId,
        collectionId: current.storageContract.collectionId,
        schemaVersion: current.storageContract.schemaVersion,
        contractDigest: current.storageContract.contractDigest,
        deletedAt: null,
    };
    const page = await readCollectionRecencyPageInTx({
        readRows: selection => tx.pluginCollectionRow.findMany({
            ...selection,
            select: { id: true, rowId: true, revision: true, updatedAt: true, contentEnvelope: true,
                projections: { where: { fieldId: { in: [...current.contract.serverReadable] } },
                    select: { fieldId: true, typedEncodedValue: true, rowRevision: true } } },
        }),
        scope: [scope],
        scopeIdentity: ['own', scope.accountId, scope.pluginId, scope.collectionId, scope.contractDigest, current.contract.contractDigest],
        query: input.request,
    });
    return {
        pageEntries: page.positions,
        rowsById: new Map(page.rows.map(row => [row.rowId, row])),
        nextCursor: page.nextCursor,
    };
}

/**
 * Canonical server-side reader for one statically admitted UI query. It has no
 * dynamic predicate, release/artifact lookup, local cache, or caller-supplied
 * Account/contract/index authority.
 */
export async function queryPluginCollectionUiQuery(input: Readonly<{
    accountId: string;
    request: PluginCollectionUiQueryRequestV1;
}>): Promise<PluginCollectionUiQueryTransportResultV1> {
    return await inReadSnapshot(async (tx) => {
        const current = await resolveCurrentContract(input, tx);
        const descriptor = current.contract.uiQueries.find((candidate) => candidate.id === input.request.uiQueryId);
        if (!descriptor) throw new PluginCollectionUiQueryOperationError("collection_query_invalid");
        const bounds = buildQueryBounds({
            accountId: input.accountId,
            contract: current.contract,
            descriptor,
            request: input.request,
        });
        const serverReadableSet = new Set(current.contract.serverReadable);
        const serverReadableProjectedFields = descriptor.projectedFields.filter(
            (field) => serverReadableSet.has(field.field),
        );
        const hasPrivateProjectedFields = serverReadableProjectedFields.length < descriptor.projectedFields.length;
        const serverReadableFieldKinds = hasPrivateProjectedFields
            ? current.contract.serverReadable.map((field) => [field, scalarKindForContractField(current.contract, field)] as const)
            : undefined;
        const fields = hasPrivateProjectedFields
            ? current.contract.serverReadable
            : descriptor.projectedFields.map((field) => field.field);
        const page = await readCollectionIndexPageInTx({
            tx,
            accountId: input.accountId,
            current,
            indexId: descriptor.indexId,
            bounds,
            cursor: input.request.cursor,
            order: descriptor.order,
            limit: descriptor.pageSize,
            projectedFields: fields,
            error: (code) => new PluginCollectionUiQueryOperationError(code),
        });
        const keys = hasPrivateProjectedFields && current.account.encryptionMode === 'e2ee'
            ? await readCollectionRecipientKeysInTx(tx, { ownerAccountId: input.accountId, actorAccountId: input.accountId,
                pluginId: input.request.pluginId, collectionId: input.request.collectionId, rowIds: page.pageEntries.map(entry => entry.rowId),
                recipient: current.account.recipient, recipientEnvelopeUse: 'ordinary_read' })
            : undefined;
        const resultRows = page.pageEntries.map((entry) => {
            const row = page.rowsById.get(entry.rowId);
            if (!row || row.revision !== entry.rowRevision) {
                throw new PluginCollectionUiQueryOperationError("collection_index_not_ready");
            }
            const content = assertContentEnvelopeMode(row.contentEnvelope, current.account.encryptionMode);
            const projections = new Map(row.projections.map((projection) => [projection.fieldId, projection]));
            const projectedFields: Record<string, null | boolean | string | number> = {};
            for (const field of serverReadableProjectedFields) {
                projectedFields[field.field] = readCollectionProjectionField(current, projections, row.revision, field.field, field.kind);
            }
            return {
                context: {
                    collection: {
                        pluginId: current.contract.pluginId,
                        collectionId: current.contract.collectionId,
                    },
                    rowId: row.rowId,
                    revision: row.revision,
                },
                fields: projectedFields,
                ...(hasPrivateProjectedFields
                    ? {
                        logicalRow: {
                            content,
                            ...(keys?.has(row.rowId) ? { encryptedDataKey: keys.get(row.rowId)! } : {}),
                            projection: Object.fromEntries(serverReadableFieldKinds!.map(([field, kind]) => {
                                return [field, readCollectionProjectionField(current, projections, row.revision, field, kind)];
                            })),
                        },
                    }
                    : {}),
            };
        });
        const result = {
            rows: resultRows,
            ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}),
            // The static adapter consumes the direct reader's same snapshot
            // contract; it is not an independent cursor owner.
            changeCursor: current.account.changeCursor,
        };
        if (hasPrivateProjectedFields) return PluginCollectionUiQueryTransportResultV1Schema.parse(result);
        try {
            return validatePluginCollectionUiQueryResultV1(descriptor, result);
        } catch {
            throw new PluginCollectionUiQueryOperationError("collection_contract_inconsistent");
        }
    });
}
