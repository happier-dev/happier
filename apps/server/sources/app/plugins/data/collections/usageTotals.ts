import { encodePluginCollectionIndexTuplePrefixV1, getPluginCollectionScalarKindV1, type NormalizedPluginAccountCollectionContractV1 } from '@happier-dev/protocol/plugins/data/collectionsV1';
import { pluginJsonValuesEqual } from '@happier-dev/protocol/plugins/contributions/jsonSchemaValues';
import type { Prisma } from '@prisma/client';
import type { Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { storageSql } from '@/storage/storageSql';
import { readMaterializedPluginCollectionContract } from './contracts';
import { measurePluginCollectionStoredRowEncodedBytes, PluginCollectionQuotaCensusInconsistencyError } from './storedRowUsage';
import type { PluginCollectionAccountUsage, PluginCollectionPersistedContractForQuota, PluginCollectionUsage, PluginCollectionPrefixQuotaPolicy } from './quota';

export interface PluginCollectionUsageSnapshot {
    readonly rows: readonly Readonly<{ pluginId: string; collectionId: string; rowId: string; contractId: string; encodedBytes: number }>[];
    readonly indexEntries: readonly Readonly<{ indexStateId: string; encodedSortKey: Uint8Array }>[];
}

export interface PluginCollectionDeclaredQuotaPrefix {
    readonly indexId: string;
    readonly prefix: readonly unknown[];
    readonly maxRows: number;
    readonly encodedPrefix: Uint8Array;
    readonly key: string;
}

export interface PluginCollectionUsageDelta {
    readonly rows: bigint;
    readonly encodedBytes: bigint;
    readonly collections: ReadonlyMap<string, Readonly<{ pluginId: string; collectionId: string; rows: bigint; encodedBytes: bigint }>>;
    readonly contracts: ReadonlyMap<string, bigint>;
    readonly before: PluginCollectionUsageSnapshot;
    readonly after: PluginCollectionUsageSnapshot;
}

export interface PluginCollectionIndexUsageTransition {
    readonly id: string;
    readonly pluginId: string;
    readonly collectionId: string;
    readonly indexId: string;
    readonly contractId: string;
    readonly contractDigest: string;
    readonly buildState: string;
    readonly indexedThroughRevision: number | null;
    readonly beforePrefixCounts: Readonly<Record<string, number>>;
    readonly afterPrefixCounts: Readonly<Record<string, number>>;
    readonly changed: boolean;
}

function collectionKey(pluginId: string, collectionId: string): string {
    return `${pluginId}\u0000${collectionId}`;
}

function hex(bytes: Uint8Array): string {
    return Buffer.from(bytes).toString('hex');
}

function startsWith(bytes: Uint8Array, prefix: Uint8Array): boolean {
    return prefix.length <= bytes.length && prefix.every((value, position) => bytes[position] === value);
}

function number(value: bigint): number {
    const result = Number(value);
    if (!Number.isSafeInteger(result)) throw new PluginCollectionQuotaCensusInconsistencyError('Collection usage is not safely representable.');
    return result;
}

/** The immutable contract owns prefix encoding; readers and delta writers share these keys. */
export function resolvePluginCollectionDeclaredQuotaPrefixes(input: Readonly<{ contract: Pick<NormalizedPluginAccountCollectionContractV1, 'quota' | 'schema' | 'indexes'> }>): readonly PluginCollectionDeclaredQuotaPrefix[] {
    return (input.contract.quota?.maxRowsByIndexPrefix ?? []).map(quota => {
        const index = input.contract.indexes.find(index => index.id === quota.indexId);
        if (!index || quota.prefix.length > index.fields.length) {
            throw new PluginCollectionQuotaCensusInconsistencyError('Collection prefix quota exceeds its index.');
        }
        let encodedPrefix: Uint8Array;
        try {
            encodedPrefix = encodePluginCollectionIndexTuplePrefixV1({ fields: quota.prefix.map((value, position) => {
                const field = index.fields[position]!;
                return { kind: getPluginCollectionScalarKindV1({ schema: input.contract.schema, field: field.field }), value, direction: field.direction };
            }) });
        } catch {
            throw new PluginCollectionQuotaCensusInconsistencyError('Collection prefix quota is inconsistent with its immutable contract.');
        }
        return { ...quota, encodedPrefix, key: hex(encodedPrefix) };
    });
}

export function readPluginCollectionQuotaPrefixCount(counts: unknown, key: string): number {
    if (counts === null || typeof counts !== 'object' || Array.isArray(counts)) {
        throw new PluginCollectionQuotaCensusInconsistencyError('Collection prefix quota counts are inconsistent.');
    }
    const value = (counts as Record<string, unknown>)[key] ?? 0;
    if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
        throw new PluginCollectionQuotaCensusInconsistencyError('Collection prefix quota count is not safely representable.');
    }
    return value;
}

export function buildPluginCollectionUsageSnapshot(input: Readonly<{
    rows: readonly Readonly<{ pluginId: string; collectionId: string; rowId: string; contractId: string; contentEnvelope: unknown; projections: readonly Readonly<{ fieldId: string; typedEncodedValue: string }>[] }>[];
    indexEntries?: PluginCollectionUsageSnapshot['indexEntries'];
}>): PluginCollectionUsageSnapshot {
    return { rows: input.rows.map(row => ({ pluginId: row.pluginId, collectionId: row.collectionId, rowId: row.rowId,
        contractId: row.contractId, encodedBytes: measurePluginCollectionStoredRowEncodedBytes(row) })), indexEntries: input.indexEntries ?? [] };
}

/** Combine disjoint row groups; the mutation owner captures each identity only once before effects. */
export function mergePluginCollectionUsageSnapshots(...snapshots: readonly PluginCollectionUsageSnapshot[]): PluginCollectionUsageSnapshot {
    const rows = new Map<string, PluginCollectionUsageSnapshot['rows'][number]>();
    const entries = new Map<string, PluginCollectionUsageSnapshot['indexEntries'][number]>();
    for (const snapshot of snapshots) {
        for (const row of snapshot.rows) {
            const key = `${collectionKey(row.pluginId, row.collectionId)}\u0000${row.rowId}`;
            if (!rows.has(key)) rows.set(key, row);
        }
        for (const entry of snapshot.indexEntries) {
            const key = `${entry.indexStateId}\u0000${hex(entry.encodedSortKey)}`;
            if (!entries.has(key)) entries.set(key, entry);
        }
    }
    return { rows: [...rows.values()], indexEntries: [...entries.values()] };
}

export async function capturePluginCollectionUsageInTx(input: Readonly<{
    tx: Tx; accountId: string; collections: readonly Readonly<{
        pluginId: string; collectionId: string; rowIds: readonly string[];
        /** Omitted for an all-state lifecycle snapshot; an empty list captures no entries. */
        indexStateIds?: readonly string[];
    }>[];
}>): Promise<PluginCollectionUsageSnapshot> {
    const collections = input.collections.filter(group => group.rowIds.length > 0);
    if (collections.length === 0) return { rows: [], indexEntries: [] };
    const rowChunks = collections.flatMap(group => {
        const uniqueRowIds = [...new Set(group.rowIds)];
        return portableQueryChunks({ values: uniqueRowIds, bindingsPerValue: 1, fixedBindings: 6 }).map(rowIdChunk => ({
            pluginId: group.pluginId,
            collectionId: group.collectionId,
            rowIds: [...rowIdChunk],
        }));
    });
    const readRowBatch = (batch: typeof rowChunks) => input.tx.pluginCollectionRow.findMany({
        where: {
            accountId: input.accountId,
            deletedAt: null,
            OR: batch.map(group => ({
                pluginId: group.pluginId,
                collectionId: group.collectionId,
                rowId: { in: group.rowIds },
            })),
        },
        select: { pluginId: true, collectionId: true, rowId: true, contractId: true, contentEnvelope: true,
            projections: { select: { fieldId: true, typedEncodedValue: true } } },
    });
    const rows: Awaited<ReturnType<typeof readRowBatch>> = [];
    for (const batch of portableQueryChunks({
        values: rowChunks,
        bindingsPerValue: group => group.rowIds.length + 2,
        fixedBindings: 4,
    })) {
        rows.push(...await readRowBatch([...batch]));
    }
    const entryCollections = collections.filter(group => group.indexStateIds === undefined || group.indexStateIds.length > 0);
    const entryChunks = entryCollections.flatMap(group => {
        const uniqueRowIds = [...new Set(group.rowIds)];
        const uniqueStateIds = group.indexStateIds === undefined ? undefined : [...new Set(group.indexStateIds)];
        const stateChunks = uniqueStateIds === undefined
            ? [undefined]
            : portableQueryChunks({ values: uniqueStateIds, bindingsPerValue: 1, fixedBindings: 8 });
        return stateChunks.flatMap(stateChunk => {
            const stateBindings = stateChunk ? stateChunk.length : 0;
            return portableQueryChunks({
                values: uniqueRowIds,
                bindingsPerValue: 1,
                fixedBindings: 8 + stateBindings,
            }).map(rowIdChunk => ({
                pluginId: group.pluginId,
                collectionId: group.collectionId,
                rowIds: [...rowIdChunk],
                indexStateIds: stateChunk ? [...stateChunk] : undefined,
            }));
        });
    });
    const indexEntries: Array<{ indexStateId: string; encodedSortKey: Uint8Array }> = [];
    for (const batch of portableQueryChunks({
        values: entryChunks,
        bindingsPerValue: group => group.rowIds.length + (group.indexStateIds?.length ?? 0) + 3,
        fixedBindings: 4,
    })) {
        indexEntries.push(...await input.tx.pluginCollectionIndexEntry.findMany({
            where: {
                OR: batch.map(group => ({
                    rowId: { in: group.rowIds },
                    ...(group.indexStateIds === undefined ? {} : { indexStateId: { in: group.indexStateIds } }),
                    indexState: { accountId: input.accountId, pluginId: group.pluginId, collectionId: group.collectionId },
                })),
            },
            select: { indexStateId: true, encodedSortKey: true },
        }));
    }
    return buildPluginCollectionUsageSnapshot({ rows, indexEntries });
}

export async function transferPluginCollectionUsageContractInTx(input: Readonly<{
    tx: Tx; accountId: string; fromContractId: string; toContractId: string; rows: number;
}>): Promise<void> {
    if (input.rows === 0 || input.fromContractId === input.toContractId) return;
    for (const [contractId, delta] of [[input.fromContractId, -input.rows], [input.toContractId, input.rows]] as const) {
        await input.tx.pluginCollectionContractUsage.upsert({
            where: { accountId_contractId: { accountId: input.accountId, contractId } },
            create: { accountId: input.accountId, contractId, rows: BigInt(delta) },
            update: { rows: { increment: BigInt(delta) } },
        });
    }
}

export function createPluginCollectionUsageDelta(input: Readonly<{
    before: PluginCollectionUsageSnapshot; after: PluginCollectionUsageSnapshot;
}>): PluginCollectionUsageDelta {
    const collections = new Map<string, { pluginId: string; collectionId: string; rows: bigint; encodedBytes: bigint }>();
    const contracts = new Map<string, bigint>();
    let rows = 0n;
    let encodedBytes = 0n;
    for (const [snapshot, sign] of [[input.before, -1n], [input.after, 1n]] as const) {
        for (const row of snapshot.rows) {
            const key = collectionKey(row.pluginId, row.collectionId);
            const collection = collections.get(key) ?? { pluginId: row.pluginId, collectionId: row.collectionId, rows: 0n, encodedBytes: 0n };
            collection.rows += sign;
            collection.encodedBytes += sign * BigInt(row.encodedBytes);
            collections.set(key, collection);
            contracts.set(row.contractId, (contracts.get(row.contractId) ?? 0n) + sign);
            rows += sign;
            encodedBytes += sign * BigInt(row.encodedBytes);
        }
    }
    return { rows, encodedBytes, collections, contracts, before: input.before, after: input.after };
}

function rowMapsForSnapshot(snapshot: PluginCollectionUsageSnapshot): ReadonlyMap<string, ReadonlyMap<string, number>> {
    const maps = new Map<string, Map<string, number>>();
    for (const row of snapshot.rows) {
        const key = collectionKey(row.pluginId, row.collectionId);
        const map = maps.get(key) ?? new Map<string, number>();
        map.set(row.rowId, row.encodedBytes);
        maps.set(key, map);
    }
    return maps;
}

/** Derives the exact after facts from one retained baseline and canonical writes. */
export function derivePluginCollectionMutationUsage(input: Readonly<{
    before: PluginCollectionAccountUsage; delta: PluginCollectionUsageDelta;
}>): Pick<PluginCollectionAccountUsage, 'rows' | 'encodedBytes' | 'collections'> {
    const rowMaps = rowMapsForSnapshot(input.delta.after);
    const collections = new Map<string, PluginCollectionUsage>();
    for (const [key, usage] of input.before.collections) {
        collections.set(key, { ...usage, rowEncodedBytesByRowId: rowMaps.get(key) ?? new Map() });
    }
    for (const [key, delta] of input.delta.collections) {
        const before = input.before.collections.get(key);
        collections.set(key, { rows: number(BigInt(before?.rows ?? 0) + delta.rows),
            encodedBytes: number(BigInt(before?.encodedBytes ?? 0) + delta.encodedBytes),
            rowEncodedBytesByRowId: rowMaps.get(key) ?? new Map() });
    }
    return { rows: number(BigInt(input.before.rows) + input.delta.rows),
        encodedBytes: number(BigInt(input.before.encodedBytes) + input.delta.encodedBytes), collections };
}

/** Loads each needed state once, before any counter write, and computes exact prefix transitions. */
export async function readPluginCollectionIndexUsageTransitionInTx(input: Readonly<{
    tx: Tx; accountId: string; delta: PluginCollectionUsageDelta; policies?: readonly PluginCollectionPrefixQuotaPolicy[];
}>): Promise<readonly PluginCollectionIndexUsageTransition[]> {
    const beforeByStateId = new Map<string, Uint8Array[]>();
    const afterByStateId = new Map<string, Uint8Array[]>();
    const stateIdSet = new Set<string>();
    for (const entry of input.delta.before.indexEntries) {
        const sid = entry.indexStateId;
        stateIdSet.add(sid);
        let list = beforeByStateId.get(sid);
        if (!list) {
            list = [];
            beforeByStateId.set(sid, list);
        }
        list.push(entry.encodedSortKey);
    }
    for (const entry of input.delta.after.indexEntries) {
        const sid = entry.indexStateId;
        stateIdSet.add(sid);
        let list = afterByStateId.get(sid);
        if (!list) {
            list = [];
            afterByStateId.set(sid, list);
        }
        list.push(entry.encodedSortKey);
    }
    const stateIds = [...stateIdSet];
    const policies = (input.policies ?? []).filter(policy => (policy.quota?.maxRowsByIndexPrefix?.length ?? 0) > 0);
    if (stateIds.length === 0 && policies.length === 0) return [];
    const queryStates = (where: Prisma.PluginCollectionIndexStateWhereInput) =>
        input.tx.pluginCollectionIndexState.findMany({ where, include: { contract: true } });
    const stateById = new Map<string, Awaited<ReturnType<typeof queryStates>>[number]>();
    const policyClauses: Prisma.PluginCollectionIndexStateWhereInput[] = policies.flatMap(policy => {
        const indexIds: string[] = [...new Set<string>(policy.quota!.maxRowsByIndexPrefix!.map((prefix: { indexId: string }) => prefix.indexId))];
        return [...portableQueryChunks({ values: indexIds, bindingsPerValue: 1, fixedBindings: 4 })].map(indexIdChunk => ({
            pluginId: policy.pluginId,
            collectionId: policy.collectionId,
            contractDigest: policy.contractDigest,
            indexId: { in: [...indexIdChunk] },
        }));
    });
    const idChunks = [...portableQueryChunks({ values: stateIds, bindingsPerValue: 1, fixedBindings: 2 })];
    if (idChunks.length === 1 && policyClauses.length === 0) {
        for (const row of await queryStates({ accountId: input.accountId, id: { in: [...idChunks[0]!] } })) {
            stateById.set(row.id, row);
        }
    } else if (idChunks.length <= 1 && policyClauses.length <= 16) {
        const rows = await queryStates({
            accountId: input.accountId,
            OR: [
                ...(idChunks.length === 1 ? [{ id: { in: [...idChunks[0]!] } }] : []),
                ...policyClauses,
            ],
        });
        for (const row of rows) stateById.set(row.id, row);
    } else {
        for (const chunk of idChunks) {
            for (const row of await queryStates({ accountId: input.accountId, id: { in: [...chunk] } })) {
                stateById.set(row.id, row);
            }
        }
        for (const clause of policyClauses) {
            for (const row of await queryStates({ accountId: input.accountId, ...clause })) {
                stateById.set(row.id, row);
            }
        }
    }
    const states = [...stateById.values()];
    const prefixesByContractId = new Map<string, readonly PluginCollectionDeclaredQuotaPrefix[]>();
    return states.map(state => {
        let contractPrefixes = prefixesByContractId.get(state.contractId);
        if (!contractPrefixes) {
            contractPrefixes = resolvePluginCollectionDeclaredQuotaPrefixes({ contract: readMaterializedPluginCollectionContract(state.contract) });
            prefixesByContractId.set(state.contractId, contractPrefixes);
        }
        const prefixes = contractPrefixes.filter(prefix => prefix.indexId === state.indexId);
        const beforeKeys = beforeByStateId.get(state.id);
        const afterKeys = afterByStateId.get(state.id);
        const beforePrefixCounts: Record<string, number> = {};
        const afterPrefixCounts: Record<string, number> = {};
        let changed = false;
        for (const prefix of prefixes) {
            let delta = 0;
            if (beforeKeys) for (const encodedSortKey of beforeKeys) if (startsWith(encodedSortKey, prefix.encodedPrefix)) delta -= 1;
            if (afterKeys) for (const encodedSortKey of afterKeys) if (startsWith(encodedSortKey, prefix.encodedPrefix)) delta += 1;
            beforePrefixCounts[prefix.key] = readPluginCollectionQuotaPrefixCount(state.quotaPrefixCounts, prefix.key);
            afterPrefixCounts[prefix.key] = beforePrefixCounts[prefix.key]! + delta;
            changed ||= delta !== 0;
        }
        return { id: state.id, pluginId: state.pluginId, collectionId: state.collectionId, indexId: state.indexId,
            contractId: state.contractId, contractDigest: state.contractDigest, buildState: state.buildState,
            indexedThroughRevision: state.indexedThroughRevision, beforePrefixCounts, afterPrefixCounts, changed };
    });
}

async function updatePluginCollectionIndexQuotaPrefixCountsBatchInTx(
    tx: Tx,
    updates: readonly Readonly<{ id: string; quotaPrefixCounts: Readonly<Record<string, number>> }>[],
): Promise<void> {
    if (updates.length === 0) return;
    const deduplicated = new Map<string, Readonly<Record<string, number>>>();
    for (const item of updates) deduplicated.set(item.id, item.quotaPrefixCounts);
    const entries = [...deduplicated.entries()];
    const rawTx = tx as Partial<Pick<Tx, "$executeRaw">>;
    if (entries.length === 1 || typeof rawTx.$executeRaw !== "function") {
        for (const [id, quotaPrefixCounts] of entries) {
            await tx.pluginCollectionIndexState.update({
                where: { id },
                data: { quotaPrefixCounts: { ...quotaPrefixCounts } },
            });
        }
        return;
    }
    const { sql, identifier, dialect } = storageSql();
    const table = identifier("PluginCollectionIndexState");
    const idCol = identifier("id");
    const countsCol = identifier("quotaPrefixCounts");
    const updatedAtCol = identifier("updatedAt");
    const now = new Date();
    const updatedAtSql = dialect === "postgres"
        ? sql.sql`CAST(${now.toISOString()} AS TIMESTAMP)`
        : dialect === "sqlite"
            ? sql.sql`${now.getTime()}`
            : sql.sql`${now}`;
    const encodeJsonSql = (encoded: string) => dialect === "postgres"
        ? sql.sql`CAST(${encoded} AS jsonb)`
        : dialect === "mysql"
            ? sql.sql`CAST(${encoded} AS JSON)`
            : sql.sql`${encoded}`;
    for (const chunk of portableQueryChunks({ values: entries, bindingsPerValue: 3, fixedBindings: 2 })) {
        const countCases = sql.join(
            chunk.map(([id, quotaPrefixCounts]) => sql.sql`WHEN ${id} THEN ${encodeJsonSql(JSON.stringify(quotaPrefixCounts))}`),
            " ",
        );
        const idList = sql.join(chunk.map(([id]) => sql.sql`${id}`));
        await rawTx.$executeRaw(sql.sql`
            UPDATE ${table}
            SET ${countsCol} = CASE ${idCol} ${countCases} ELSE ${countsCol} END,
                ${updatedAtCol} = ${updatedAtSql}
            WHERE ${idCol} IN (${idList})
        `);
    }
}

/** Caller holds the existing Account fence; rows, indexes, and these totals commit together. */
export async function applyPluginCollectionUsageDeltaInTx(input: Readonly<{
    tx: Tx; accountId: string; delta: PluginCollectionUsageDelta; indexUsage?: readonly PluginCollectionIndexUsageTransition[];
}>): Promise<void> {
    const { rows, encodedBytes, collections, contracts } = input.delta;
    const indexUsage = input.indexUsage ?? await readPluginCollectionIndexUsageTransitionInTx(input);
    if (rows !== 0n || encodedBytes !== 0n) await input.tx.account.update({
        where: { id: input.accountId },
        data: { pluginCollectionRows: { increment: rows }, pluginCollectionEncodedBytes: { increment: encodedBytes } },
        // Deploy also calls this writer before later Account columns exist.
        select: { id: true },
    });
    const rawTx = input.tx as Partial<Pick<Tx, "$executeRaw">>;
    const nonZeroCollections = [...collections.values()].filter((value) => value.rows !== 0n || value.encodedBytes !== 0n);
    if (nonZeroCollections.length > 1 && typeof rawTx.$executeRaw === "function") {
        const existingKeys = new Set<string>();
        for (const chunk of portableQueryChunks({ values: nonZeroCollections, bindingsPerValue: 2, fixedBindings: 2 })) {
            const existing = await input.tx.pluginCollectionUsage.findMany({
                where: {
                    accountId: input.accountId,
                    OR: chunk.map((item) => ({ pluginId: item.pluginId, collectionId: item.collectionId })),
                },
                select: { pluginId: true, collectionId: true },
            });
            for (const row of existing) existingKeys.add(`${row.pluginId}\u0000${row.collectionId}`);
        }
        const toCreate: typeof nonZeroCollections = [];
        const toUpdate: typeof nonZeroCollections = [];
        for (const item of nonZeroCollections) {
            if (existingKeys.has(`${item.pluginId}\u0000${item.collectionId}`)) toUpdate.push(item);
            else toCreate.push(item);
        }
        if (toCreate.length > 0) {
            for (const chunk of portableQueryChunks({ values: toCreate, bindingsPerValue: 5 })) {
                await input.tx.pluginCollectionUsage.createMany({
                    data: chunk.map((item) => ({
                        accountId: input.accountId,
                        pluginId: item.pluginId,
                        collectionId: item.collectionId,
                        rows: item.rows,
                        encodedBytes: item.encodedBytes,
                    })),
                });
            }
        }
        if (toUpdate.length === 1) {
            const item = toUpdate[0]!;
            await input.tx.pluginCollectionUsage.update({
                where: { accountId_pluginId_collectionId: { accountId: input.accountId, pluginId: item.pluginId, collectionId: item.collectionId } },
                data: { rows: { increment: item.rows }, encodedBytes: { increment: item.encodedBytes } },
            });
        } else if (toUpdate.length > 1) {
            const { sql, identifier } = storageSql();
            const table = identifier("PluginCollectionUsage");
            const accountIdCol = identifier("accountId");
            const pluginIdCol = identifier("pluginId");
            const collectionIdCol = identifier("collectionId");
            const rowsCol = identifier("rows");
            const bytesCol = identifier("encodedBytes");
            for (const chunk of portableQueryChunks({ values: toUpdate, bindingsPerValue: 8, fixedBindings: 2 })) {
                const rowCases = sql.join(
                    chunk.map((item) => sql.sql`WHEN (${pluginIdCol} = ${item.pluginId} AND ${collectionIdCol} = ${item.collectionId}) THEN ${item.rows}`),
                    " ",
                );
                const byteCases = sql.join(
                    chunk.map((item) => sql.sql`WHEN (${pluginIdCol} = ${item.pluginId} AND ${collectionIdCol} = ${item.collectionId}) THEN ${item.encodedBytes}`),
                    " ",
                );
                const predicates = sql.join(
                    chunk.map((item) => sql.sql`(${pluginIdCol} = ${item.pluginId} AND ${collectionIdCol} = ${item.collectionId})`),
                    " OR ",
                );
                await rawTx.$executeRaw(sql.sql`
                    UPDATE ${table}
                    SET ${rowsCol} = ${rowsCol} + CASE ${rowCases} ELSE 0 END,
                        ${bytesCol} = ${bytesCol} + CASE ${byteCases} ELSE 0 END
                    WHERE ${accountIdCol} = ${input.accountId} AND (${predicates})
                `);
            }
        }
    } else {
        for (const value of nonZeroCollections) {
            const identity = { accountId: input.accountId, pluginId: value.pluginId, collectionId: value.collectionId };
            await input.tx.pluginCollectionUsage.upsert({
                where: { accountId_pluginId_collectionId: identity },
                create: { ...identity, rows: value.rows, encodedBytes: value.encodedBytes },
                update: { rows: { increment: value.rows }, encodedBytes: { increment: value.encodedBytes } },
            });
        }
    }

    const nonZeroContracts = [...contracts.entries()].filter(([, delta]) => delta !== 0n);
    if (nonZeroContracts.length > 1 && typeof rawTx.$executeRaw === "function") {
        const existingContractIds = new Set<string>();
        for (const chunk of portableQueryChunks({ values: nonZeroContracts.map(([id]) => id), bindingsPerValue: 1, fixedBindings: 2 })) {
            const existing = await input.tx.pluginCollectionContractUsage.findMany({
                where: { accountId: input.accountId, contractId: { in: [...chunk] } },
                select: { contractId: true },
            });
            for (const row of existing) existingContractIds.add(row.contractId);
        }
        const toCreate: Array<readonly [string, bigint]> = [];
        const toUpdate: Array<readonly [string, bigint]> = [];
        for (const entry of nonZeroContracts) {
            if (existingContractIds.has(entry[0])) toUpdate.push(entry);
            else toCreate.push(entry);
        }
        if (toCreate.length > 0) {
            for (const chunk of portableQueryChunks({ values: toCreate, bindingsPerValue: 3 })) {
                await input.tx.pluginCollectionContractUsage.createMany({
                    data: chunk.map(([contractId, delta]) => ({ accountId: input.accountId, contractId, rows: delta })),
                });
            }
        }
        if (toUpdate.length === 1) {
            const [contractId, delta] = toUpdate[0]!;
            await input.tx.pluginCollectionContractUsage.update({
                where: { accountId_contractId: { accountId: input.accountId, contractId } },
                data: { rows: { increment: delta } },
            });
        } else if (toUpdate.length > 1) {
            const { sql, identifier } = storageSql();
            const table = identifier("PluginCollectionContractUsage");
            const accountIdCol = identifier("accountId");
            const contractIdCol = identifier("contractId");
            const rowsCol = identifier("rows");
            for (const chunk of portableQueryChunks({ values: toUpdate, bindingsPerValue: 3, fixedBindings: 2 })) {
                const rowCases = sql.join(
                    chunk.map(([contractId, delta]) => sql.sql`WHEN ${contractId} THEN ${delta}`),
                    " ",
                );
                const idList = sql.join(chunk.map(([contractId]) => sql.sql`${contractId}`));
                await rawTx.$executeRaw(sql.sql`
                    UPDATE ${table}
                    SET ${rowsCol} = ${rowsCol} + CASE ${contractIdCol} ${rowCases} ELSE 0 END
                    WHERE ${accountIdCol} = ${input.accountId} AND ${contractIdCol} IN (${idList})
                `);
            }
        }
    } else {
        for (const [contractId, delta] of nonZeroContracts) {
            const identity = { accountId: input.accountId, contractId };
            await input.tx.pluginCollectionContractUsage.upsert({
                where: { accountId_contractId: identity },
                create: { ...identity, rows: delta },
                update: { rows: { increment: delta } },
            });
        }
    }
    await updatePluginCollectionIndexQuotaPrefixCountsBatchInTx(
        input.tx,
        indexUsage
            .filter(state => state.changed)
            .map(state => ({ id: state.id, quotaPrefixCounts: { ...state.afterPrefixCounts } })),
    );
}

/** Reads aggregate facts plus only the changed rows needed by monotonic per-row checks. */
export async function readPluginCollectionMutationUsageInTx(input: Readonly<{
    tx: Tx; accountId: string; changedRows: PluginCollectionUsageSnapshot;
}>): Promise<PluginCollectionAccountUsage> {
    const account = await input.tx.account.findUniqueOrThrow({
        where: { id: input.accountId },
        select: { pluginCollectionRows: true, pluginCollectionEncodedBytes: true },
    });
    const stored = await input.tx.pluginCollectionUsage.findMany({
        where: { accountId: input.accountId },
        select: { pluginId: true, collectionId: true, rows: true, encodedBytes: true },
    });
    const membership = await input.tx.pluginCollectionContractUsage.findMany({
        where: { accountId: input.accountId, rows: { gt: 0n } },
        select: { contractId: true, contract: true },
    });
    const rowMaps = rowMapsForSnapshot(input.changedRows);
    const collections = new Map<string, PluginCollectionUsage>(stored.map(value => {
        const key = collectionKey(value.pluginId, value.collectionId);
        return [key, { rows: number(value.rows), encodedBytes: number(value.encodedBytes), rowEncodedBytesByRowId: rowMaps.get(key) ?? new Map() }];
    }));
    const contracts = new Map<string, PluginCollectionPersistedContractForQuota>(membership.map(value => [value.contractId, value.contract]));
    return { rows: number(account.pluginCollectionRows), encodedBytes: number(account.pluginCollectionEncodedBytes), collections, contracts };
}

type PluginCollectionIndexUsageScope = Readonly<{
    tx: Tx; accountId: string; indexStateIds: readonly string[];
}>;

async function readIndexUsageSummariesInTx(input: PluginCollectionIndexUsageScope) {
    if (input.indexStateIds.length === 0) return [];
    const readStatesChunk = (ids: readonly string[]) => input.tx.pluginCollectionIndexState.findMany({
        where: { accountId: input.accountId, id: { in: [...ids] } },
        include: { contract: true },
    });
    const states: Awaited<ReturnType<typeof readStatesChunk>> = [];
    for (const idChunk of portableQueryChunks({ values: [...new Set(input.indexStateIds)], bindingsPerValue: 1, fixedBindings: 2 })) {
        states.push(...await readStatesChunk(idChunk));
    }
    const prefixesByContractId = new Map<string, readonly PluginCollectionDeclaredQuotaPrefix[]>();
    return states.map(state => {
        let contractPrefixes = prefixesByContractId.get(state.contractId);
        if (!contractPrefixes) {
            contractPrefixes = resolvePluginCollectionDeclaredQuotaPrefixes({ contract: readMaterializedPluginCollectionContract(state.contract) });
            prefixesByContractId.set(state.contractId, contractPrefixes);
        }
        const prefixes = contractPrefixes.filter(prefix => prefix.indexId === state.indexId);
        const counts: Record<string, number> = Object.fromEntries(prefixes.map(prefix => [prefix.key, 0]));
        return { id: state.id, previousCounts: state.quotaPrefixCounts, prefixes, counts };
    });
}

async function publishIndexUsageSummariesBatchInTx(
    tx: Tx,
    summaries: readonly Awaited<ReturnType<typeof readIndexUsageSummariesInTx>>[number][],
): Promise<void> {
    await updatePluginCollectionIndexQuotaPrefixCountsBatchInTx(
        tx,
        summaries
            .filter(summary => !pluginJsonValuesEqual(summary.previousCounts, summary.counts))
            .map(summary => ({ id: summary.id, quotaPrefixCounts: summary.counts })),
    );
}

/** The caller has cleared every entry in these states; no readback is needed. */
export async function resetPluginCollectionIndexUsageInTx(input: PluginCollectionIndexUsageScope): Promise<void> {
    await publishIndexUsageSummariesBatchInTx(input.tx, await readIndexUsageSummariesInTx(input));
}

/** One-shot rebuild only: replace declared-prefix summaries from actual stored entries. */
export async function refreshPluginCollectionIndexUsageInTx(input: PluginCollectionIndexUsageScope): Promise<void> {
    const summaries = await readIndexUsageSummariesInTx(input);
    const summaryById = new Map<string, (typeof summaries)[number]>();
    const activeStateIds: string[] = [];
    for (const summary of summaries) {
        if (summary.prefixes.length > 0) {
            summaryById.set(summary.id, summary);
            activeStateIds.push(summary.id);
        }
    }
    for (const ids of portableQueryChunks({ values: activeStateIds, bindingsPerValue: 1, fixedBindings: 2 })) {
        const entries = await input.tx.pluginCollectionIndexEntry.findMany({
            where: { indexStateId: { in: [...ids] } },
            select: { indexStateId: true, encodedSortKey: true },
        });
        for (const entry of entries) {
            const summary = summaryById.get(entry.indexStateId);
            if (!summary) continue;
            for (const prefix of summary.prefixes) {
                if (startsWith(entry.encodedSortKey, prefix.encodedPrefix)) summary.counts[prefix.key]! += 1;
            }
        }
    }
    await publishIndexUsageSummariesBatchInTx(input.tx, summaries);
}

/** Explicit one-shot repair, also used during deployment; never called on a mutation arrival. */
export async function backfillPluginCollectionUsageTotalsInTx(input: Readonly<{ tx: Tx; accountId: string }>): Promise<void> {
    const rows = await input.tx.pluginCollectionRow.findMany({ where: { accountId: input.accountId, deletedAt: null },
        select: { pluginId: true, collectionId: true, rowId: true, contractId: true, contentEnvelope: true,
            projections: { select: { fieldId: true, typedEncodedValue: true } } } });
    await input.tx.pluginCollectionUsage.deleteMany({ where: { accountId: input.accountId } });
    await input.tx.pluginCollectionContractUsage.deleteMany({ where: { accountId: input.accountId } });
    await input.tx.account.update({
        where: { id: input.accountId },
        data: { pluginCollectionRows: 0n, pluginCollectionEncodedBytes: 0n },
        // The current client can describe Account columns that deploy has yet to add.
        select: { id: true },
    });
    await applyPluginCollectionUsageDeltaInTx({ ...input, delta: createPluginCollectionUsageDelta({
        before: { rows: [], indexEntries: [] }, after: buildPluginCollectionUsageSnapshot({ rows }),
    }) });
    const states = await input.tx.pluginCollectionIndexState.findMany({ where: { accountId: input.accountId }, select: { id: true } });
    await refreshPluginCollectionIndexUsageInTx({ ...input, indexStateIds: states.map(state => state.id) });
}
