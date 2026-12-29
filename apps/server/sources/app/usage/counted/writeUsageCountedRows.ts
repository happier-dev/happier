import { setImmediate } from 'node:timers/promises';
import type { Prisma } from '@prisma/client';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { storageSql } from '@/storage/storageSql';
import {
    usageCountedAmountMask, usageCountedSourceColumns, usageCountedSourceIdentity, type UsageCountedRowInput,
} from './usageCountedRow';

const sourceColumns: ReadonlySet<string> = new Set(usageCountedSourceColumns);
const jsonColumns: ReadonlySet<string> = new Set([
    'connectedAccount', 'costBreakdown', 'reportedTotalContributionIds', 'coverageReasons',
]);

type EncodedUsageRows = { sources: string[]; facts: string[] };

export function* encodeUsageCountedRows(rows: readonly UsageCountedRowInput[], shouldYield: () => boolean): Generator<void, EncodedUsageRows, void> {
    const { dialect } = storageSql();
    // In the 38,079-row probe SQLite needed about 120 ms per 500-row insert.
    const rowsPerBatch = dialect === 'sqlite' ? 100 : 500;
    const descriptions = new Map<string, string>();
    const facts: string[] = [];
    let batch: string[] = [];
    for (const row of rows) {
        const amountMask = usageCountedAmountMask(row);
        const identity = usageCountedSourceIdentity(row, amountMask);
        const { pricingTokenState: _pricingTokenState, ...input } = row;
        input.retentionBoundary ??= false;
        input.modelChanges ??= 0;
        const fact: Record<string, unknown> = { identity };
        const description: Record<string, unknown> = { accountId: row.accountId, identity, amountMask };
        for (const [field, value] of Object.entries(input)) {
            const target = sourceColumns.has(field) ? description : fact;
            if (value instanceof Date) {
                if (dialect === 'sqlite') target[field] = value.getTime();
                else {
                    const iso = value.toISOString();
                    target[field] = dialect === 'mysql' ? iso.slice(0, -1).replace('T', ' ') : iso;
                }
            } else if (typeof value === 'bigint') target[field] = value.toString();
            else if (dialect === 'mysql' && typeof value === 'boolean') target[field] = Number(value);
            else target[field] = value;
        }
        if (!descriptions.has(identity)) descriptions.set(identity, JSON.stringify(description));
        batch.push(JSON.stringify(fact));
        if (batch.length === rowsPerBatch) {
            facts.push(`[${batch.join(',')}]`);
            batch = [];
        }
        if (shouldYield()) yield;
    }
    if (batch.length) facts.push(`[${batch.join(',')}]`);
    // Intern in the same order in every conversation's transaction.
    const sources: string[] = [];
    const identities = [...descriptions.keys()].sort();
    for (let offset = 0; offset < identities.length; offset += rowsPerBatch) {
        sources.push(`[${identities.slice(offset, offset + rowsPerBatch).map(identity => descriptions.get(identity)).join(',')}]`);
        if (shouldYield()) yield;
    }
    return { sources, facts };
}

export async function insertUsageCountedRows(tx: Prisma.TransactionClient, batches: EncodedUsageRows): Promise<void> {
    if (!batches.facts.length) return;
    const { sql, identifier, dialect } = storageSql();
    const source = identifier('UsageCountedSource');
    const fact = identifier('UsageCounted');
    const accountId = identifier('accountId');
    const identity = identifier('identity');
    const id = identifier('id');
    // Column names come from the provider's generated schema. Exact integers
    // travel as strings until the database casts to the column type.
    const sourceFields = Object.values(sql.UsageCountedSourceScalarFieldEnum).filter(field => field !== 'id');
    const sourceColumns = sql.join(sourceFields.map(identifier));
    const factFields = Object.values(sql.UsageCountedScalarFieldEnum).filter(field => field !== 'id');
    const factColumns = sql.join(factFields.map(identifier));
    if (dialect === 'postgres') {
        for (const batch of batches.sources) {
            // Lock each interned description until its referencing facts commit.
            await tx.$executeRaw(sql.sql`INSERT INTO ${source} (${sourceColumns})
                SELECT ${sourceColumns} FROM jsonb_populate_recordset(NULL::${source}, CAST(${batch} AS jsonb))
                ON CONFLICT (${accountId}, ${identity}) DO UPDATE SET ${identity} = EXCLUDED.${identity}`);
        }
        for (const batch of batches.facts) {
            await tx.$executeRaw(sql.sql`INSERT INTO ${fact} (${factColumns})
                SELECT ${sql.join(factFields.map(field => sql.sql`f.${identifier(field)}`))}
                FROM jsonb_array_elements(CAST(${batch} AS jsonb)) AS payload(value)
                JOIN ${source} AS d ON d.${accountId} = payload.value->>'accountId' AND d.${identity} = payload.value->>'identity'
                CROSS JOIN LATERAL jsonb_populate_record(NULL::${fact}, payload.value || jsonb_build_object('sourceId', d.${id})) AS f`);
        }
        return;
    }

    const read = (field: string) => {
        const path = sql.raw(`'$."${field}"'`);
        if (dialect === 'sqlite') return sql.sql`json_extract(payload.value, ${path})`;
        const value = sql.sql`JSON_EXTRACT(payload.value, ${path})`;
        const extracted = jsonColumns.has(field) ? value : sql.sql`JSON_UNQUOTE(${value})`;
        return sql.sql`CASE WHEN JSON_TYPE(${value}) = 'NULL' THEN NULL ELSE ${extracted} END`;
    };
    const payload = (batch: string) => dialect === 'sqlite' ? sql.sql`json_each(${batch}) AS payload`
        : sql.sql`JSON_TABLE(${batch}, '$[*]' COLUMNS (value JSON PATH '$')) AS payload`;
    const conflict = dialect === 'sqlite' ? sql.sql`ON CONFLICT (${accountId}, ${identity}) DO NOTHING`
        : sql.sql`ON DUPLICATE KEY UPDATE ${id} = ${source}.${id}`;
    const sourceValues = sql.join(sourceFields.map(read));
    for (const [index, batch] of batches.sources.entries()) {
        if (dialect === 'sqlite' && index > 0) await setImmediate();
        await tx.$executeRaw(sql.sql`INSERT INTO ${source} (${sourceColumns})
            SELECT ${sourceValues} FROM ${payload(batch)} WHERE TRUE ${conflict}`);
    }

    const factValues = sql.join(factFields.map(field => field === 'sourceId' ? sql.sql`d.${id}` : read(field)));
    const textKey = (field: string) => dialect === 'mysql' ? sql.sql`${read(field)} COLLATE utf8mb4_unicode_ci` : read(field);
    for (const [index, batch] of batches.facts.entries()) {
        if (dialect === 'sqlite' && index > 0) await setImmediate();
        await tx.$executeRaw(sql.sql`INSERT INTO ${fact} (${factColumns})
            SELECT ${factValues} FROM ${payload(batch)}
            JOIN ${source} AS d ON d.${accountId} = ${textKey('accountId')} AND d.${identity} = ${textKey('identity')}`);
    }
}

export async function pruneUsageCountedSources(tx: Prisma.TransactionClient, accountId: string, sourceIds: readonly number[]) {
    const { sql, identifier, dialect } = storageSql();
    const ids = [...new Set(sourceIds)].sort((a, b) => a - b);
    for (const chunk of portableQueryChunks({ values: ids, bindingsPerValue: 1, fixedBindings: 1 })) {
        if (dialect !== 'sqlite') {
            // Interning takes the same row lock. Read the fact references after
            // that writer has committed, before deciding a description is unused.
            const id = identifier('id');
            await tx.$queryRaw(sql.sql`SELECT ${id} FROM ${identifier('UsageCountedSource')}
                WHERE ${identifier('accountId')} = ${accountId} AND ${id} IN (${sql.join(chunk)}) ORDER BY ${id} FOR UPDATE`);
        }
        await tx.usageCountedSource.deleteMany({ where: { accountId, id: { in: [...chunk] }, rows: { none: {} } } });
    }
}
