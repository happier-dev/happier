import { randomBytes } from "node:crypto";

import type { Tx } from "@/storage/inTx";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import { getDbProviderFromEnv, type DbProvider } from "@/storage/prisma";
import type { NormalizedPluginAccountCollectionContractV1, PluginCollectionProjectionV1 } from '@happier-dev/protocol/plugins/data/collectionsV1';

import {
    advancePluginCollectionRevision,
    buildPluginCollectionIndexEntries,
    buildPluginCollectionIndexValues,
    materializePluginCollectionRelationReplacementInTx,
    PluginCollectionMutationOperationError,
    type PluginCollectionIndexValue,
    type PluginCollectionPreparedRelationReplacement,
    type ResolvedWritableCollection,
} from "./mutation";
import {
    applyPluginCollectionUsageDeltaInTx,
    buildPluginCollectionUsageSnapshot,
    createPluginCollectionUsageDelta,
    type PluginCollectionUsageSnapshot,
} from "./usageTotals";

type CandidatePromotionContract = Readonly<{
    contractId: string;
    schemaVersion: number;
    contractDigest: string;
}>;

type CandidatePromotionRowUpdateInput = Readonly<{
    tx: Pick<Tx, "$executeRawUnsafe">;
    provider: DbProvider;
    accountId: string;
    source: CandidatePromotionContract;
    target: CandidatePromotionContract;
    candidateIdentity: string;
    rowCount: number;
    sqlitePromotionTime?: bigint;
}>;

type CandidatePromotionMaterializedRow = Readonly<{
    id: string;
    rowId: string;
    expectedRevision: number;
    contentEnvelope: unknown;
    projections: readonly Readonly<{
        fieldId: string;
        typedEncodedValue: string;
    }>[];
    indexValues: readonly PluginCollectionIndexValue[];
}>;

type CandidatePromotionMaterializationInput = Readonly<{
    tx: Tx;
    accountId: string;
    source: CandidatePromotionContract;
    target: CandidatePromotionContract;
    candidateIdentity: string;
    resolved: ResolvedWritableCollection;
    rows: readonly CandidatePromotionMaterializedRow[];
    relations: PluginCollectionPreparedRelationReplacement;
    maximumBatchRows: number;
    beforeUsage: PluginCollectionUsageSnapshot;
}>;

/**
 * The Account fence holds the stage set admitted by preflight. Join its unique
 * binding directly to each exact source revision instead of sending the
 * admitted envelope bytes back to the database in separate updates.
 */
export async function applyCandidatePromotionRowUpdatesSetwiseInTx(
    input: CandidatePromotionRowUpdateInput,
): Promise<boolean> {
    const mysql = input.provider === "mysql";
    const quote = (name: string) => mysql ? `\`${name}\`` : `"${name}"`;
    const row = (name: string) => `r.${quote(name)}`;
    const stage = (name: string) => `s.${quote(name)}`;
    const destination = (name: string) => mysql ? row(name) : quote(name);
    const positional = input.provider === "postgres" || input.provider === "pglite";
    let position = 0;
    const parameter = () => positional ? `$${++position}` : "?";
    const rows = `${quote("PluginCollectionRow")} AS r`;
    const stages = `${quote("PluginCollectionCandidatePreparationStage")} AS s`;
    const sourceRow = `${row("id")} = ${stage("sourceRowDbId")}`;
    // The SQLite adapter binds Prisma DateTime values as integer epoch milliseconds.
    const sqlitePromotionTime = input.provider === "sqlite"
        ? input.sqlitePromotionTime ?? BigInt(Date.now())
        : undefined;
    const updatedAt = sqlitePromotionTime === undefined ? "CURRENT_TIMESTAMP" : parameter();
    const assignments = `
        ${destination("schemaVersion")} = ${stage("targetSchemaVersion")},
        ${destination("revision")} = ${row("revision")} + 1,
        ${destination("contractId")} = ${stage("targetContractId")},
        ${destination("contractDigest")} = ${stage("targetContractDigest")},
        ${destination("contentEnvelope")} = ${stage("targetContentEnvelope")},
        ${destination("updatedAt")} = ${updatedAt}
    `;
    const update = mysql
        ? `UPDATE ${rows} INNER JOIN ${stages} ON ${sourceRow} SET ${assignments}`
        : `UPDATE ${rows} SET ${assignments} FROM ${stages}`;
    const affectedRows = await input.tx.$executeRawUnsafe(`
        ${update}
        WHERE ${stage("accountId")} = ${parameter()}
            AND ${stage("candidateIdentity")} = ${parameter()}
            AND ${stage("targetContractId")} = ${parameter()}
            AND ${stage("targetSchemaVersion")} = ${parameter()}
            AND ${stage("targetContractDigest")} = ${parameter()}
            AND ${row("contractId")} = ${parameter()}
            AND ${row("schemaVersion")} = ${parameter()}
            AND ${row("contractDigest")} = ${parameter()}
            AND ${row("deletedAt")} IS NULL
            AND ${row("accountId")} = ${stage("accountId")}
            AND ${row("rowId")} = ${stage("rowId")}
            AND ${row("revision")} = ${stage("sourceRevision")}
            ${mysql ? "" : `AND ${sourceRow}`}
    `, ...(sqlitePromotionTime === undefined ? [] : [sqlitePromotionTime]), input.accountId, input.candidateIdentity, input.target.contractId, input.target.schemaVersion, input.target.contractDigest,
    input.source.contractId, input.source.schemaVersion, input.source.contractDigest);
    return affectedRows === input.rowCount;
}

/**
 * A layout change writes one small row per field and index of every stored row.
 * Building those through createMany cost several times what the database needed
 * to store them, so they go in as plain multi-row inserts, one form for every provider.
 */
async function insertPromotedRowsInTx(input: Readonly<{
    tx: Pick<Tx, "$executeRawUnsafe">;
    provider: DbProvider;
    table: "PluginCollectionProjection" | "PluginCollectionIndexEntry";
    columns: readonly string[];
    rows: readonly (readonly unknown[])[];
    /** Set by the database where Prisma would otherwise maintain it. */
    currentTimestampColumn?: string;
}>): Promise<void> {
    const quote = (name: string) => input.provider === "mysql" ? `\`${name}\`` : `"${name}"`;
    const columns = ["id", ...input.columns, ...(input.currentTimestampColumn ? [input.currentTimestampColumn] : [])];
    for (const chunk of portableQueryChunks({ values: input.rows, bindingsPerValue: input.columns.length + 1 })) {
        let position = 0;
        const placeholder = () => input.provider === "postgres" || input.provider === "pglite" ? `$${++position}` : "?";
        const values = chunk.map(row => `(${[...Array.from({ length: row.length + 1 }, placeholder),
            ...(input.currentTimestampColumn ? ["CURRENT_TIMESTAMP"] : [])].join(", ")})`);
        await input.tx.$executeRawUnsafe(
            `INSERT INTO ${quote(input.table)} (${columns.map(quote).join(", ")}) VALUES ${values.join(", ")}`,
            // As long as the cuid Prisma would generate: MySQL's id columns hold exactly 25 characters.
            ...chunk.flatMap(row => [`c${randomBytes(12).toString("hex")}`, ...row]),
        );
    }
}

function encodeProjectionValue(value: unknown): string {
    const encoded = JSON.stringify(value);
    if (encoded === undefined) {
        throw new TypeError("Candidate promotion projection values must be JSON serializable.");
    }
    return encoded;
}

type CandidatePromotionUnmaterializedRow = Readonly<{
    id: string;
    rowId: string;
    expectedRevision: number;
    contentEnvelope: unknown;
    projection: PluginCollectionProjectionV1;
}>;

/**
 * Validates every byte that the setwise materializer will later write without
 * requiring target index-state ids. The caller runs this before the first
 * promotion write, then preserves these exact values through materialization.
 */
export function prepareCandidatePromotionMaterializedRows(input: Readonly<{
    contract: NormalizedPluginAccountCollectionContractV1;
    rows: readonly CandidatePromotionUnmaterializedRow[];
}>): readonly CandidatePromotionMaterializedRow[] {
    if (new Set(input.rows.map((row) => row.id)).size !== input.rows.length) {
        throw new Error("Candidate promotion row ids must be unique.");
    }
    return input.rows.map((row) => ({
        id: row.id,
        rowId: row.rowId,
        expectedRevision: row.expectedRevision,
        contentEnvelope: row.contentEnvelope,
        projections: input.contract.serverReadable.map((fieldId) => ({
            fieldId,
            typedEncodedValue: encodeProjectionValue(row.projection[fieldId]),
        })),
        indexValues: buildPluginCollectionIndexValues({
            contract: input.contract,
            rowId: row.rowId,
            projection: row.projection,
        }),
    }));
}

/**
 * The single Data-owned materialization primitive for a fully validated
 * candidate set. Availability owns the enclosing transaction and intent CAS;
 * this function never selects or publishes a release.
 */
export async function materializeCandidatePromotionSetwiseInTx(
    input: CandidatePromotionMaterializationInput,
): Promise<boolean> {
    const sourceRowIds = input.rows.map((row) => row.id);
    // One allocation per promoted row, through the canonical Collection
    // allocator, so the row and every derived witness carry the same next
    // revision and an exhausted row refuses promotion instead of overflowing.
    const nextRevisionByRowDbId = new Map(input.rows.map((row) => (
        [row.id, advancePluginCollectionRevision(row.expectedRevision)] as const
    )));
    const nextRevisionFor = (rowDbId: string): number => {
        const revision = nextRevisionByRowDbId.get(rowDbId);
        if (revision === undefined) {
            throw new PluginCollectionMutationOperationError("collection_contract_inconsistent");
        }
        return revision;
    };
    const projections = input.rows.flatMap((row) => (
        row.projections.map((projection) => ({
            rowDbId: row.id,
            accountId: input.accountId,
            pluginId: input.resolved.contract.pluginId,
            collectionId: input.resolved.contract.collectionId,
            rowId: row.rowId,
            fieldId: projection.fieldId,
            typedEncodedValue: projection.typedEncodedValue,
            rowRevision: nextRevisionFor(row.id),
        }))
    ));
    const indexEntries = input.rows.flatMap((row) => (
        buildPluginCollectionIndexEntries({
            resolved: input.resolved,
            rowId: row.rowId,
            revision: nextRevisionFor(row.id),
            projection: null,
            values: row.indexValues,
        })
    ));
    const provider = getDbProviderFromEnv(process.env, "postgres");

    // All relation/index/projection/content validation happened before target
    // derived-state setup. This only applies the prepared relation plan.
    await materializePluginCollectionRelationReplacementInTx({
        tx: input.tx,
        accountId: input.accountId,
        contract: input.resolved.contract,
        prepared: input.relations,
        maximumBatchRows: input.maximumBatchRows,
    });
    const sqlitePromotionTime = provider === "sqlite" ? BigInt(Date.now()) : undefined;
    const applied = await applyCandidatePromotionRowUpdatesSetwiseInTx({
        tx: input.tx,
        provider,
        accountId: input.accountId,
        source: input.source,
        target: input.target,
        candidateIdentity: input.candidateIdentity,
        rowCount: input.rows.length,
        sqlitePromotionTime,
    });
    if (!applied) return false;
    for (const chunk of portableQueryChunks({ values: sourceRowIds, bindingsPerValue: 1 })) {
        await input.tx.pluginCollectionProjection.deleteMany({
            where: { rowDbId: { in: [...chunk] } },
        });
    }
    await insertPromotedRowsInTx({
        tx: input.tx, provider, table: "PluginCollectionProjection",
        currentTimestampColumn: sqlitePromotionTime === undefined ? "updatedAt" : undefined,
        columns: ["rowDbId", "accountId", "pluginId", "collectionId", "rowId", "fieldId", "typedEncodedValue", "rowRevision",
            ...(sqlitePromotionTime === undefined ? [] : ["updatedAt"])],
        rows: projections.map(row => [row.rowDbId, row.accountId, row.pluginId, row.collectionId, row.rowId, row.fieldId,
            row.typedEncodedValue, row.rowRevision, ...(sqlitePromotionTime === undefined ? [] : [sqlitePromotionTime])]),
    });
    await insertPromotedRowsInTx({
        tx: input.tx, provider, table: "PluginCollectionIndexEntry",
        columns: ["indexStateId", "encodedSortKey", "rowId", "rowRevision"],
        rows: indexEntries.map(row => [row.indexStateId, Buffer.from(row.encodedSortKey), row.rowId, row.rowRevision]),
    });
    await applyPluginCollectionUsageDeltaInTx({
        tx: input.tx,
        accountId: input.accountId,
        delta: createPluginCollectionUsageDelta({
            before: input.beforeUsage,
            after: buildPluginCollectionUsageSnapshot({
                rows: input.rows.map(row => ({
                    pluginId: input.resolved.contract.pluginId,
                    collectionId: input.resolved.contract.collectionId,
                    rowId: row.rowId,
                    contractId: input.target.contractId,
                    contentEnvelope: row.contentEnvelope,
                    projections: row.projections,
                })),
            }),
        }),
        indexUsage: [],
    });
    return true;
}
