import { createHash } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { resolveBundledAgentIdFromContributionIdentity } from '@happier-dev/agents/runtime/identity/routing';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import type { UsageNativeSourceCoverage } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { USAGE_ACCOUNTING_ACCOUNT_CHANGE_ENTITY_ID_V1 } from '@happier-dev/protocol/changes';
import { markAccountChanged } from '@/app/changes/markAccountChanged';
import { isPrismaUniqueConstraintError } from '@/storage/db';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { prismaRuntime } from '@/storage/prisma';
import { TransactionReplayRequiredError, type Tx } from '@/storage/inTx';
import { sessionEvidenceSql } from './query/sessionEvidenceSql';

export const nativeUsageCoverageKind = 'native_coverage';
export type NativeUsageCoverageSource = Pick<UsageNativeSourceCoverage, 'machineId' | 'agent' | 'sourceRootKey'>;

function hash(key: readonly string[]): string {
    return createHash('sha256').update(JSON.stringify(key)).digest('hex');
}

function nativeUsageCoveragePrefix(accountId: string): string[] {
    return [nativeUsageCoverageKind, accountId];
}

type CoverageSourceParts<T> = { machineId: T; agent: { pluginId: T; localId: T }; sourceRootKey: T };

export function nativeUsageCoverageSourceParts<T>(source: CoverageSourceParts<T>): T[] {
    return [source.machineId, source.agent.pluginId, source.agent.localId, source.sourceRootKey];
}

export function nativeUsageCoverageKey(accountId: string, source: NativeUsageCoverageSource): string {
    return hash([...nativeUsageCoveragePrefix(accountId), ...nativeUsageCoverageSourceParts(source)]);
}

/** Packed PostgreSQL capture uses the writer's tuple and hashes distinct sources in SQL. */
export function nativeUsageCoverageSourceSql(metadata: Prisma.Sql): Prisma.Sql {
    const { sql, join } = prismaRuntime;
    const subject = sql`(${metadata}) -> 'accountingSubject'`;
    const parts = nativeUsageCoverageSourceParts({
        machineId: sql`(${subject}) ->> 'machineId'`,
        agent: { pluginId: sql`(${subject}) #>> '{agent,pluginId}'`, localId: sql`(${subject}) #>> '{agent,localId}'` },
        sourceRootKey: sql`(${subject}) ->> 'sourceRootKey'`,
    });
    return sql`CASE WHEN (${metadata}) #>> '{usageAccounting,path}' = 'native'
        THEN ARRAY[${join(parts)}] END`;
}

export function nativeUsageCoverageKeySql(accountId: string, source: Prisma.Sql): Prisma.Sql {
    // PostgreSQL array_to_json emits compact JSON string arrays, as JSON.stringify does above.
    return prismaRuntime.sql`encode(sha256(convert_to(
        array_to_json(CAST(${nativeUsageCoveragePrefix(accountId)} AS text[]) || (${source}))::text, 'UTF8')), 'hex')`;
}

/** An allowed source that is not read to its end. Its fact names the Machine and Agent, because it may have no row that does. */
export type PartialNativeUsageSource = Readonly<{ machineId: string; agentId: string }>;

const partialPayloadPrefix = 'partial:';

function coveragePayload(fact: UsageNativeSourceCoverage): string {
    if (fact.status !== 'partial') return fact.status;
    const agentId = resolveBundledAgentIdFromContributionIdentity(fact.agent) ?? buildQualifiedPluginContributionKey(fact.agent);
    return partialPayloadPrefix + JSON.stringify({ machineId: fact.machineId, agentId } satisfies PartialNativeUsageSource);
}

/** Selects the facts below. They describe a current gap, so their age says nothing. */
export const partialNativeUsageWhere = { kind: nativeUsageCoverageKind, payload: { startsWith: partialPayloadPrefix } } satisfies Prisma.UsageAccountingProjectionWhereInput;

/** Reads what coveragePayload wrote. */
export function decodePartialNativeUsageSource(payload: string): PartialNativeUsageSource {
    return JSON.parse(payload.slice(partialPayloadPrefix.length)) as PartialNativeUsageSource;
}

/** The packed PostgreSQL capture reads the same facts as readPartialNativeUsageSources, inside its one statement. */
export function partialNativeUsagePayloadsSql(accountId: string): Prisma.Sql {
    const { sql } = prismaRuntime;
    const isPartial = sql`starts_with(p."payload", ${partialPayloadPrefix}::text)`;
    return sql`SELECT p."payload" FROM "UsageAccountingProjection" p
        WHERE p."accountId" = ${accountId} AND p."kind" = ${nativeUsageCoverageKind} AND ${isPartial}
            AND EXISTS (SELECT 1 FROM "Machine" m WHERE m."accountId" = p."accountId"
                AND m."revokedAt" IS NULL AND m."replacedByMachineId" IS NULL
                AND m."id" = CASE WHEN ${isPartial}
                    THEN CAST(substr(p."payload", ${partialPayloadPrefix.length + 1}::int) AS jsonb) ->> 'machineId' END)`;
}

/** The Account's allowed sources on current Machines that still miss usage. */
export async function readPartialNativeUsageSources(tx: Tx, accountId: string): Promise<PartialNativeUsageSource[]> {
    const facts = await tx.usageAccountingProjection.findMany({
        where: { accountId, ...partialNativeUsageWhere }, select: { payload: true },
    });
    if (!facts.length) return [];
    const sources = facts.map(({ payload }) => decodePartialNativeUsageSource(payload));
    const machines = await tx.machine.findMany({ select: { id: true },
        where: { accountId, revokedAt: null, replacedByMachineId: null, id: { in: [...new Set(sources.map(source => source.machineId))] } } });
    const current = new Set(machines.map(machine => machine.id));
    return sources.filter(source => current.has(source.machineId));
}

export function isSameNativeUsageCoverageSource(left: NativeUsageCoverageSource, right: NativeUsageCoverageSource): boolean {
    return left.machineId === right.machineId && left.agent.pluginId === right.agent.pluginId
        && left.agent.localId === right.agent.localId && left.sourceRootKey === right.sourceRootKey;
}

export function readNativeUsageCoverageSequence(metadata: unknown): number | undefined {
    if (!metadata || typeof metadata !== 'object') return undefined;
    const sequence = Reflect.get(metadata, 'nativeCoverageSequence');
    return typeof sequence === 'number' && Number.isSafeInteger(sequence) && sequence > 0 ? sequence : undefined;
}

export function recordUsageAccountingChange(tx: Tx, accountId: string) {
    return markAccountChanged(tx, { accountId, kind: 'account', entityId: USAGE_ACCOUNTING_ACCOUNT_CHANGE_ENTITY_ID_V1 });
}

/** Once a producer starts a new capture, no earlier completion may survive its newer row or fact. */
export async function saveNativeUsageSourceCoverage(tx: Tx, accountId: string, fact: UsageNativeSourceCoverage): Promise<boolean> {
    const recordKey = nativeUsageCoverageKey(accountId, fact);
    const previous = await tx.usageAccountingProjection.findUnique({ where: { recordKey }, select: { validFromMs: true, payload: true } });
    const sequence = BigInt(fact.sequence);
    const wasPartial = previous?.payload.startsWith(partialPayloadPrefix) === true;
    // A retry can finish the same frontier after a terminal batch refused a suffix, and a stop ends it.
    if (previous && (previous.validFromMs > sequence
        || previous.validFromMs === sequence && (!wasPartial || fact.status === 'partial'))) return false;
    // Receipt time governs retention. The source's logical clock is the
    // point's effective version, independent of delivery or Activity time.
    const now = BigInt(Date.now());
    // The stop stays as a fact, so a late batch cannot bring its warning back. Rows read to their end stay complete.
    const payload = fact.status === 'stopped' && previous?.payload === 'complete' ? 'complete' : coveragePayload(fact);
    if (previous) {
        const updated = await tx.usageAccountingProjection.updateMany({
            where: { recordKey, validFromMs: previous.validFromMs, payload: previous.payload },
            data: { validFromMs: sequence, payload, observedAtMs: now },
        });
        if (!updated.count) throw new TransactionReplayRequiredError('native-coverage-overlap');
        return previous.payload !== payload;
    }
    // A projection may have expired while old traffic was in flight. A newer
    // retained row still prevents old traffic from recreating it.
    const { column, text, json, type } = sessionEvidenceSql();
    const { sql, raw } = prismaRuntime;
    const metadata = column('metadata');
    const stampedSequence = raw(`CASE WHEN ${type(json(metadata, 'nativeCoverageSequence'))} IN ('number', 'integer')
        THEN CAST(${text(metadata, 'nativeCoverageSequence')} AS DECIMAL(20, 0)) END`);
    const newerRows = await tx.$queryRaw<{ id: string }[]>(sql`
        SELECT ${raw(column('id'))} FROM ${raw(column('UsageEvent'))}
        WHERE ${raw(column('accountId'))} = ${accountId}
          AND ${raw(column('machineId'))} = ${fact.machineId}
          AND ${raw(text(metadata, 'captureOrigin'))} = 'native'
          AND ${raw(text(metadata, 'accountingSubject', 'sourceRootKey'))} = ${fact.sourceRootKey}
          AND ${raw(text(metadata, 'accountingSubject', 'agent', 'pluginId'))} = ${fact.agent.pluginId}
          AND ${raw(text(metadata, 'accountingSubject', 'agent', 'localId'))} = ${fact.agent.localId}
          AND ${stampedSequence} > ${sequence}
        LIMIT 1`);
    if (newerRows.length) return false;

    try {
        await tx.usageAccountingProjection.create({ data: {
            recordKey, accountId, kind: nativeUsageCoverageKind,
            subjectHash: hash([fact.machineId]), itemKey: hash([fact.machineId, fact.sourceRootKey]),
            validFromMs: sequence, payload, observedAtMs: now,
        } });
    } catch (error) {
        if (isPrismaUniqueConstraintError(error)) throw new TransactionReplayRequiredError('native-coverage-overlap');
        throw error;
    }
    return true;
}

/** New rows from old collectors carry no sequence, so only a later fact can settle their history. */
export async function invalidateNativeUsageSourceCoverage(tx: Tx, accountId: string,
    sources: Iterable<NativeUsageCoverageSource>): Promise<void> {
    const keys = [...new Set(Array.from(sources, source => nativeUsageCoverageKey(accountId, source)))];
    for (const chunk of portableQueryChunks({ values: keys, bindingsPerValue: 1, fixedBindings: 2 })) {
        await tx.usageAccountingProjection.updateMany({
            where: { recordKey: { in: [...chunk] }, payload: { not: 'invalidated' } },
            // An unsequenced legacy row is newer than the fact we are invalidating.
            // A retry of that fact cannot promote this marker at the same sequence.
            data: { payload: 'invalidated' },
        });
    }
}

export async function deleteNativeUsageSourceCoverage(tx: Tx, accountId: string, machineId: string,
    sourceRootKey: string): Promise<boolean> {
    const result = await tx.usageAccountingProjection.deleteMany({ where: { accountId, kind: nativeUsageCoverageKind,
        itemKey: hash([machineId, sourceRootKey]),
    } });
    return result.count > 0;
}

export async function readCompleteNativeUsageCoverageKeys(tx: Tx, accountId: string,
    representedKeys: ReadonlySet<string>): Promise<Set<string>> {
    const completeKeys = new Set<string>();
    for (const keys of portableQueryChunks({ values: [...representedKeys], bindingsPerValue: 1, fixedBindings: 5 })) {
        const rows = await tx.usageAccountingProjection.findMany({
            where: { accountId, kind: nativeUsageCoverageKind, payload: 'complete', recordKey: { in: [...keys] } },
            select: { recordKey: true },
        });
        for (const row of rows) completeKeys.add(row.recordKey);
    }
    return completeKeys;
}
