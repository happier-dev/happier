import { usageAccountingProjectionKey } from '@/app/usage/query/usageAccountingProjectionKey';
import { TEAM_CREDENTIAL_ADMISSION_USAGE_SOURCE } from '@/app/usage/usageSourceClassifier';
import { z } from 'zod/mini';
import { resolveDbSqlDialect } from '@/config/databaseProvider';
import { getDbProviderFromEnv, prismaRuntime } from '@/storage/prisma';
import type { Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { resolveUsageBucketBounds } from '@happier-dev/protocol/usage/usageCalendar';
import { readUsageMoney, usageMoneyFromNumber, type ExactUsageMoney } from '@happier-dev/protocol/usage/usageMoney';
import {
    evaluateResourcesFromDatabaseInTx, evaluateTeamCredentialUsageLimits, measureTeamCredentialUsageLimit,
    parseMaximum, parseUsageLimitRows, selectApplicableTeamCredentialUsageLimits,
    type TeamCredentialUsageLimitEvaluation, type TeamCredentialUsageLimitEvent,
    type TeamCredentialUsageLimitInputRow, type TeamCredentialUsageLimitMeasurement,
    type TeamCredentialUsageLimitRow,
} from './teamCredentialUsageLimitEvaluation';

const kind = 'teamSpend';
const payloadSchema = z.strictObject({
    limitId: z.string(),
    actorAccountId: z.string(),
    recorded: z.number(),
    measurementUnavailable: z.boolean(),
});

type TeamCredentialUsageCounterValue = z.infer<typeof payloadSchema> & { recordedExactUsd?: ExactUsageMoney };

// The persisted shape stays strict and recorded stays a JSON number. Uppercase E
// distinguishes an exact scaled integer from the old JSON.stringify(Number) output.
const rawJson = (JSON as JSON & { rawJSON(value: string): object }).rawJSON;

function encodeTeamCredentialUsageCounter({ recordedExactUsd, ...value }: TeamCredentialUsageCounterValue): string {
    return JSON.stringify(recordedExactUsd === undefined ? value : {
        ...value, recorded: rawJson(`${recordedExactUsd.units}E-${recordedExactUsd.scale}`),
    });
}

function decodeTeamCredentialUsageCounter(payload: string): TeamCredentialUsageCounterValue {
    let recordedExactUsd: ExactUsageMoney | undefined;
    const value = payloadSchema.parse(JSON.parse(payload, (key, value: unknown, context?: { source?: string }) => {
        if (key === 'recorded' && typeof value === 'number' && context?.source) {
            // Usage scale is inherited from finite decimal operands and per-million rates.
            const exact = /^(-?(?:0|[1-9]\d*))E-(\d{1,3})$/u.exec(context.source);
            if (exact) recordedExactUsd = { units: BigInt(exact[1]!), scale: Number(exact[2]) };
        }
        return value;
    }));
    return recordedExactUsd === undefined ? value : { ...value, recordedExactUsd };
}
type TeamCredentialUsageCounterIdentity = Readonly<{
    resourceId: string;
    custodianAccountId: string;
    limitId: string;
    actorAccountId: string;
    bucketStartMs: number;
    bucketEndMs: number;
}>;

function teamCredentialUsageCounterKey(identity: TeamCredentialUsageCounterIdentity): string {
    return usageAccountingProjectionKey([kind, identity.custodianAccountId, identity.resourceId, identity.limitId, identity.actorAccountId, identity.bucketStartMs]);
}

async function readTeamCredentialUsageCountersInTx(tx: Tx,
    identities: readonly TeamCredentialUsageCounterIdentity[]): Promise<Map<string, TeamCredentialUsageCounterValue>> {
    if (identities.length === 0) return new Map();
    const uniqueKeys = [...new Set(identities.map((identity) => teamCredentialUsageCounterKey(identity)))];
    const result = new Map<string, TeamCredentialUsageCounterValue>();
    for (const chunk of portableQueryChunks({ values: uniqueKeys, bindingsPerValue: 1, fixedBindings: 2 })) {
        const rows = await tx.usageAccountingProjection.findMany({
            where: { recordKey: { in: [...chunk] }, kind },
            select: { recordKey: true, payload: true },
        });
        for (const row of rows) {
            if (row.payload !== 'null') {
                result.set(row.recordKey, decodeTeamCredentialUsageCounter(row.payload));
            }
        }
    }
    return result;
}

/** Serialize reconstruction with source corrections on the existing resource rows in deterministic id order. */
async function lockResourcesInTx(tx: Tx, resourceIds: readonly string[]): Promise<void> {
    const uniqueIds = [...new Set(resourceIds)].sort();
    if (uniqueIds.length === 0) return;
    const dialect = resolveDbSqlDialect(getDbProviderFromEnv(process.env, 'postgres'));
    // SQLite write transactions already hold BEGIN IMMEDIATE database-wide writer exclusion.
    if (dialect === 'sqlite') return;
    const table = prismaRuntime.raw(dialect === 'mysql' ? '`TeamCredentialResource`' : '"TeamCredentialResource"');
    const id = prismaRuntime.raw(dialect === 'mysql' ? '`id`' : '"id"');
    for (const chunk of portableQueryChunks({ values: uniqueIds, bindingsPerValue: 1, fixedBindings: 0 })) {
        await tx.$queryRaw(
            prismaRuntime.sql`SELECT ${id} FROM ${table} WHERE ${id} IN (${prismaRuntime.join(chunk.map((resourceId) => prismaRuntime.sql`${resourceId}`))}) ORDER BY ${id} ASC FOR UPDATE`,
        );
    }
}

/** Batch sorted accounting-row locks into chunked dialect-neutral upserts. */
async function lockTeamCredentialUsageCountersInTx(
    tx: Tx,
    identities: readonly TeamCredentialUsageCounterIdentity[],
): Promise<void> {
    if (identities.length === 0) return;
    const dialect = resolveDbSqlDialect(getDbProviderFromEnv(process.env, 'postgres'));
    const quote = (name: string) => prismaRuntime.raw(dialect === 'mysql' ? '`' + name + '`' : '"' + name + '"');
    const keepPayload = dialect === 'mysql'
        ? prismaRuntime.sql`ON DUPLICATE KEY UPDATE ${quote('validUntilMs')} = VALUES(${quote('validUntilMs')})`
        : prismaRuntime.sql`ON CONFLICT (${quote('recordKey')}) DO UPDATE SET ${quote('validUntilMs')} = excluded.${quote('validUntilMs')}`;
    for (const chunk of portableQueryChunks({ values: identities, bindingsPerValue: 9, fixedBindings: 0 })) {
        const tuples = chunk.map((identity) => prismaRuntime.sql`(${teamCredentialUsageCounterKey(identity)}, ${identity.custodianAccountId}, ${kind}, ${usageAccountingProjectionKey([identity.resourceId])}, ${usageAccountingProjectionKey([identity.limitId])}, ${BigInt(identity.bucketStartMs)}, ${BigInt(identity.bucketStartMs)}, ${BigInt(identity.bucketEndMs)}, ${'null'})`);
        await tx.$executeRaw(prismaRuntime.sql`
            INSERT INTO ${quote('UsageAccountingProjection')}
                (${quote('recordKey')}, ${quote('accountId')}, ${quote('kind')}, ${quote('itemKey')}, ${quote('subjectHash')},
                    ${quote('observedAtMs')}, ${quote('validFromMs')}, ${quote('validUntilMs')}, ${quote('payload')})
            VALUES ${prismaRuntime.join(tuples)}
            ${keepPayload}`);
    }
}

async function writeTeamCredentialUsageCountersInTx(
    tx: Tx,
    entries: readonly Readonly<{ identity: TeamCredentialUsageCounterIdentity; value: TeamCredentialUsageCounterValue }>[],
): Promise<void> {
    if (entries.length === 0) return;
    const dialect = resolveDbSqlDialect(getDbProviderFromEnv(process.env, 'postgres'));
    const quote = (name: string) => prismaRuntime.raw(dialect === 'mysql' ? '`' + name + '`' : '"' + name + '"');
    const updatePayload = dialect === 'mysql'
        ? prismaRuntime.sql`ON DUPLICATE KEY UPDATE ${quote('payload')} = VALUES(${quote('payload')})`
        : prismaRuntime.sql`ON CONFLICT (${quote('recordKey')}) DO UPDATE SET ${quote('payload')} = excluded.${quote('payload')}`;
    for (const chunk of portableQueryChunks({ values: entries, bindingsPerValue: 9, fixedBindings: 0 })) {
        const tuples = chunk.map(({ identity, value }) => prismaRuntime.sql`(${teamCredentialUsageCounterKey(identity)}, ${identity.custodianAccountId}, ${kind}, ${usageAccountingProjectionKey([identity.resourceId])}, ${usageAccountingProjectionKey([identity.limitId])}, ${BigInt(identity.bucketStartMs)}, ${BigInt(identity.bucketStartMs)}, ${BigInt(identity.bucketEndMs)}, ${encodeTeamCredentialUsageCounter(value)})`);
        await tx.$executeRaw(prismaRuntime.sql`
            INSERT INTO ${quote('UsageAccountingProjection')}
                (${quote('recordKey')}, ${quote('accountId')}, ${quote('kind')}, ${quote('itemKey')}, ${quote('subjectHash')},
                    ${quote('observedAtMs')}, ${quote('validFromMs')}, ${quote('validUntilMs')}, ${quote('payload')})
            VALUES ${prismaRuntime.join(tuples)}
            ${updatePayload}`);
    }
}

/** Only already-consumed counters need producer refresh; a first read reconstructs its own period. */
async function listTeamCredentialUsageCountersInTx(tx: Tx, input: Readonly<{ resourceIds: readonly string[]; accountIds: readonly string[]; observedRange: { startMs: number; endMs: number } }>) {
    const uniqueResourceIds = [...new Set(input.resourceIds)];
    const uniqueAccountIds = [...new Set(input.accountIds)];
    if (uniqueResourceIds.length === 0 || uniqueAccountIds.length === 0) return [];
    const itemKeys = uniqueResourceIds.map(resourceId => usageAccountingProjectionKey([resourceId]));
    const startMs = BigInt(input.observedRange.startMs);
    const endMs = BigInt(input.observedRange.endMs);
    const rows: Array<{ recordKey: string; observedAtMs: bigint; validUntilMs: bigint | null; payload: string }> = [];
    for (const accountChunk of portableQueryChunks({ values: uniqueAccountIds, bindingsPerValue: 1, fixedBindings: 6 })) {
        for (const itemChunk of portableQueryChunks({ values: itemKeys, bindingsPerValue: 1, fixedBindings: 5 + accountChunk.length })) {
            rows.push(...await tx.usageAccountingProjection.findMany({
                where: {
                    validUntilMs: { gt: startMs },
                    validFromMs: { lte: endMs },
                    accountId: { in: [...accountChunk] },
                    kind,
                    itemKey: { in: [...itemChunk] },
                },
                select: { recordKey: true, observedAtMs: true, validUntilMs: true, payload: true },
            }));
        }
    }
    return rows.flatMap(row => row.payload === 'null' ? [] : [{
        ...decodeTeamCredentialUsageCounter(row.payload),
        recordKey: row.recordKey,
        bucketStartMs: Number(row.observedAtMs),
        bucketEndMs: Number(row.validUntilMs),
    }]);
}

/** Batched deletion of usage-counter projections across one or more deleted limit ids. */
export async function deleteTeamCredentialUsageCountersForLimitsInTx(
    tx: Tx,
    accountId: string,
    limitIds: readonly string[],
): Promise<void> {
    const uniqueHashes = [...new Set(limitIds)].map(limitId => usageAccountingProjectionKey([limitId]));
    for (const hashes of portableQueryChunks({ values: uniqueHashes, bindingsPerValue: 1, fixedBindings: 4 })) {
        await tx.usageAccountingProjection.deleteMany({
            where: { accountId, kind, subjectHash: { in: [...hashes] } },
        });
    }
}

export async function deleteTeamCredentialUsageCountersInTx(tx: Tx, accountId: string, limitId: string): Promise<void> {
    await deleteTeamCredentialUsageCountersForLimitsInTx(tx, accountId, [limitId]);
}

export async function deleteTeamCredentialResourceUsageCountersInTx(tx: Tx, accountId: string, resourceId: string): Promise<void> {
    await tx.usageAccountingProjection.deleteMany({ where: {
        accountId, kind, itemKey: usageAccountingProjectionKey([resourceId]),
    } });
}

type CounterSnapshot = TeamCredentialUsageCounterIdentity & Readonly<{
    limit: TeamCredentialUsageLimitRow;
}>;

function counterSnapshot(limit: TeamCredentialUsageLimitRow, actorAccountId: string,
    custodianAccountId: string, now: Date): CounterSnapshot {
    const bounds = resolveUsageBucketBounds(limit.period, now.getTime(), 0);
    return { resourceId: limit.resourceId, limitId: limit.id,
        actorAccountId: limit.subjectKind === 'each_member' ? actorAccountId : '',
        bucketStartMs: bounds.bucketStartMs, bucketEndMs: bounds.bucketEndMs, limit, custodianAccountId };
}

/** Rebuild only at first consumption or a source mutation, using the existing accounting fold. */
async function reconstructCountersInTx(tx: Tx, snapshots: readonly CounterSnapshot[]) {
    const values = new Map<string, TeamCredentialUsageCounterValue>();
    if (snapshots.length === 0) return values;
    const toRequest = (snapshot: CounterSnapshot) => ({
        resultKey: teamCredentialUsageCounterKey(snapshot), resourceId: snapshot.resourceId,
        actorAccountId: snapshot.actorAccountId, now: new Date(snapshot.bucketStartMs),
        // Measurement is independent of the current maximum and enabled preference.
        limits: [{ ...snapshot.limit, maximum: '1' }], includeAllSubjects: true, includeDisabled: true,
    });
    const byEnd = new Map<number, CounterSnapshot[]>();
    let maxEndMs = -Infinity;
    for (const snapshot of snapshots) {
        if (snapshot.bucketEndMs > maxEndMs) maxEndMs = snapshot.bucketEndMs;
        const group = byEnd.get(snapshot.bucketEndMs) ?? [];
        group.push(snapshot);
        byEnd.set(snapshot.bucketEndMs, group);
    }
    let maxObservedAtMs = -Infinity;
    const sharedEvaluations = await evaluateResourcesFromDatabaseInTx(tx, {
        requests: snapshots.map(toRequest),
        now: new Date(maxEndMs - 1),
        sourceEndMs: maxEndMs - 1,
        onMaxObservedAtMs: (observed) => { maxObservedAtMs = observed; },
    });
    const pendingWrites: Array<Readonly<{ identity: CounterSnapshot; value: TeamCredentialUsageCounterValue }>> = [];
    for (const [endMs, group] of byEnd) {
        // When no fetched event falls at or after `endMs`, the shared replay up to
        // `maxEndMs - 1` contains the exact same rows as a per-period replay.
        const evaluations = maxObservedAtMs >= endMs
            ? await evaluateResourcesFromDatabaseInTx(tx, {
                requests: group.map(toRequest), now: new Date(endMs - 1), sourceEndMs: endMs - 1,
            })
            : sharedEvaluations;
        for (const snapshot of group) {
            const key = teamCredentialUsageCounterKey(snapshot);
            const result = evaluations.get(key);
            if (!result) throw new Error('Team spend reconstruction returned no measurement');
            const measurementUnavailable = !result.ok && 'unavailable' in result;
            const decision = 'applied' in result ? result.applied[0] : undefined;
            if (!decision && !measurementUnavailable) throw new Error('Team spend reconstruction returned no recorded value');
            const recorded = decision?.recorded ?? 0;
            const recordedExactUsd = snapshot.limit.metric === 'cost_usd'
                ? (decision ? readUsageMoney(decision, 'recorded', recorded) : usageMoneyFromNumber(0))
                : undefined;
            const value = { limitId: snapshot.limitId, actorAccountId: snapshot.actorAccountId, recorded, measurementUnavailable,
                ...(recordedExactUsd === undefined ? {} : { recordedExactUsd }) };
            pendingWrites.push({ identity: snapshot, value });
            values.set(key, value);
        }
    }
    pendingWrites.sort((left, right) =>
        teamCredentialUsageCounterKey(left.identity).localeCompare(teamCredentialUsageCounterKey(right.identity)));
    await writeTeamCredentialUsageCountersInTx(tx, pendingWrites);
    return values;
}

export async function evaluateTeamCredentialUsageCountersInTx(tx: Tx, input: Readonly<{
    resourceId: string;
    custodianAccountId: string;
    actorAccountId: string;
    limits: readonly TeamCredentialUsageLimitInputRow[];
    currentGroupIds: readonly string[];
    now: Date;
}>): Promise<TeamCredentialUsageLimitEvaluation> {
    const limits = parseUsageLimitRows(input.limits);
    const applicable = selectApplicableTeamCredentialUsageLimits({ ...input, limits });
    const snapshots = applicable.filter(limit => parseMaximum(limit.maximum) !== null)
        .map(limit => counterSnapshot(limit, input.actorAccountId, input.custodianAccountId, input.now));
    const values = await readTeamCredentialUsageCountersInTx(tx, snapshots);
    const needsReconstruction = (snapshot: CounterSnapshot) => {
        const value = values.get(teamCredentialUsageCounterKey(snapshot));
        return !value || (snapshot.limit.metric === 'cost_usd' && value.recordedExactUsd === undefined);
    };
    const missing = snapshots.filter(needsReconstruction)
        .sort((left, right) => teamCredentialUsageCounterKey(left).localeCompare(teamCredentialUsageCounterKey(right)));
    if (missing.length > 0) {
        await lockResourcesInTx(tx, [input.resourceId]);
        await lockTeamCredentialUsageCountersInTx(tx, missing);
        // A concurrent first reader may have reconstructed while this writer waited.
        const initialized = await readTeamCredentialUsageCountersInTx(tx, missing);
        for (const [key, value] of initialized) values.set(key, value);
        const reconstructed = await reconstructCountersInTx(tx,
            missing.filter(needsReconstruction));
        for (const [key, value] of reconstructed) values.set(key, value);
    }
    const measurements = new Map(snapshots.map(snapshot => {
        const value = values.get(teamCredentialUsageCounterKey(snapshot));
        if (!value) throw new Error('Team spend counter was not initialized');
        const recorded = value.recordedExactUsd ?? value.recorded;
        return [snapshot.limitId, { recorded, measurementUnavailable: value.measurementUnavailable }] as const;
    }));
    return evaluateTeamCredentialUsageLimits({ ...input, limits, events: [], measurements });
}

/**
 * Read-only projection for analytics and limit listings: reuses recorded
 * `teamSpend` period counters without writing, and falls back to database
 * evaluation strictly for limits whose current-period counter is absent.
 */
export async function projectTeamCredentialUsageCountersInTx(tx: Tx, input: Readonly<{
    resourceId: string;
    custodianAccountId: string;
    actorAccountId: string;
    limits: readonly TeamCredentialUsageLimitInputRow[];
    now: Date;
}>): Promise<TeamCredentialUsageLimitEvaluation> {
    if (input.limits.length === 0) return { ok: true, applied: [] };
    const limits = parseUsageLimitRows(input.limits);
    const snapshots = limits
        .filter((limit) => parseMaximum(limit.maximum) !== null)
        .map((limit) => counterSnapshot(limit, input.actorAccountId, input.custodianAccountId, input.now));
    const values = await readTeamCredentialUsageCountersInTx(tx, snapshots);
    const measurements = new Map<string, TeamCredentialUsageLimitMeasurement>();
    const missingSnapshots: CounterSnapshot[] = [];
    for (const snapshot of snapshots) {
        const value = values.get(teamCredentialUsageCounterKey(snapshot));
        if (value && (snapshot.limit.metric !== 'cost_usd' || value.recordedExactUsd !== undefined)) {
            measurements.set(snapshot.limitId, {
                recorded: value.recordedExactUsd ?? value.recorded,
                measurementUnavailable: value.measurementUnavailable,
            });
        } else {
            missingSnapshots.push(snapshot);
        }
    }
    if (missingSnapshots.length > 0) {
        const evaluations = await evaluateResourcesFromDatabaseInTx(tx, {
            requests: missingSnapshots.map((snapshot) => ({
                resultKey: snapshot.limitId,
                resourceId: snapshot.resourceId,
                actorAccountId: input.actorAccountId,
                limits: [{ ...snapshot.limit, maximum: '1' }],
                includeAllSubjects: true,
                includeDisabled: true,
            })),
            now: input.now,
        });
        for (const snapshot of missingSnapshots) {
            const result = evaluations.get(snapshot.limitId);
            if (!result) throw new Error(`Team credential usage limit was not projected: ${snapshot.limitId}`);
            const measurementUnavailable = !result.ok && 'unavailable' in result;
            const decision = 'applied' in result ? result.applied[0] : undefined;
            if (!decision && !measurementUnavailable) {
                throw new Error(`Team credential usage limit was not projected: ${snapshot.limitId}`);
            }
            measurements.set(snapshot.limitId, {
                recorded: decision ? readUsageMoney(decision, 'recorded', decision.recorded) : 0,
                measurementUnavailable,
            });
        }
    }
    return evaluateTeamCredentialUsageLimits({
        limits,
        events: [],
        measurements,
        actorAccountId: input.actorAccountId,
        includeAllSubjects: true,
        includeDisabled: true,
        now: input.now,
    });
}

/** Source corrections, terminal observations and deletions own their existing consumed projections. */
export async function refreshTeamCredentialUsageCountersInTx(tx: Tx, input: Readonly<{
    resourceIds?: readonly string[];
    sessionIds?: readonly string[];
    changedObservedAts: readonly Date[];
}>): Promise<void> {
    const affectedResourceIds = new Set(input.resourceIds);
    const observedRange = { startMs: Infinity, endMs: -Infinity };
    // A cumulative/native correction can affect other observations in its Session.
    // Fold all chunk extents before choosing which retained periods to reconstruct.
    const sessionIds = [...new Set(input.sessionIds)];
    // The null predicate binds no value. Reserve Prisma's LIMIT and OFFSET binds.
    for (const ids of portableQueryChunks({ values: sessionIds, bindingsPerValue: 1, fixedBindings: 2 })) {
        const rows = await tx.usageEvent.groupBy({
            by: ['teamCredentialResourceId'], _min: { observedAt: true }, _max: { observedAt: true },
            where: { sessionId: { in: [...ids] }, teamCredentialResourceId: { not: null } },
        });
        for (const row of rows) {
            if (row.teamCredentialResourceId) affectedResourceIds.add(row.teamCredentialResourceId);
            if (row._min.observedAt) observedRange.startMs = Math.min(observedRange.startMs, row._min.observedAt.getTime());
            if (row._max.observedAt) observedRange.endMs = Math.max(observedRange.endMs, row._max.observedAt.getTime());
        }
    }
    if (affectedResourceIds.size === 0) return;
    for (const date of input.changedObservedAts) {
        observedRange.startMs = Math.min(observedRange.startMs, date.getTime());
        observedRange.endMs = Math.max(observedRange.endMs, date.getTime());
    }
    const resourceIds = [...affectedResourceIds];
    await lockResourcesInTx(tx, resourceIds);
    const resources: Array<{
        id: string;
        custodianAccountId: string;
        usageLimits: TeamCredentialUsageLimitInputRow[];
    }> = [];
    for (const ids of portableQueryChunks({ values: resourceIds, bindingsPerValue: 1, fixedBindings: 2 })) {
        resources.push(...await tx.teamCredentialResource.findMany({
            where: { id: { in: [...ids] } },
            select: { id: true, custodianAccountId: true, usageLimits: true },
        }));
    }
    const rows = await listTeamCredentialUsageCountersInTx(tx, {
        resourceIds, accountIds: resources.map(resource => resource.custodianAccountId), observedRange,
    });
    if (rows.length === 0) return;
    const limits = new Map(resources.flatMap(resource => parseUsageLimitRows(resource.usageLimits)
        .map(limit => [limit.id, { limit, custodianAccountId: resource.custodianAccountId }] as const)));
    const snapshots = rows.flatMap(row => {
        const owner = limits.get(row.limitId);
        return owner ? [{ ...owner, resourceId: owner.limit.resourceId, limitId: row.limitId,
            actorAccountId: row.actorAccountId, bucketStartMs: row.bucketStartMs, bucketEndMs: row.bucketEndMs }] : [];
    }).sort((left, right) => teamCredentialUsageCounterKey(left).localeCompare(teamCredentialUsageCounterKey(right)));
    await lockTeamCredentialUsageCountersInTx(tx, snapshots);
    await reconstructCountersInTx(tx, snapshots);
}

/** Immutable admissions increment requests; they never replay Session usage history. */
export async function recordTeamCredentialAdmissionCountersInTx(tx: Tx, input: Readonly<{
    usageEventId: string;
    resourceId: string;
    actorAccountId: string;
    sessionId: string | null;
    turnId: string | null;
    observedAt: Date;
    deliveryMode: string;
    groupIds: readonly string[];
}>): Promise<void> {
    if (input.deliveryMode !== 'brokered' && input.deliveryMode !== 'external_api') return;
    const resource = await tx.teamCredentialResource.findUnique({
        where: { id: input.resourceId }, select: { custodianAccountId: true, usageLimits: true },
    });
    if (!resource) return;
    const limits = parseUsageLimitRows(resource.usageLimits);
    const event: TeamCredentialUsageLimitEvent = {
        id: input.usageEventId, observedAt: input.observedAt, resourceId: input.resourceId,
        actorAccountId: input.actorAccountId, requestCount: 1, totalTokens: null,
        tokens: { input: null, output: null, reasoning: null, cacheRead: null, cacheWrite: null, total: null },
        effectiveCostUsd: null, costMeasurementExpected: false, deliveryMode: input.deliveryMode,
        groupAdmissions: input.groupIds.map(groupId => ({ groupId, observedAtMs: input.observedAt.getTime() })),
        turnStartedAtMs: null,
    };
    const snapshots = limits.filter(limit => {
        if (limit.metric !== 'inference_requests') return false;
        const { recorded } = measureTeamCredentialUsageLimit({ limit, actorAccountId: input.actorAccountId,
            events: [event], now: input.observedAt });
        return typeof recorded === 'number' && recorded > 0;
    })
        .map(limit => counterSnapshot(limit, input.actorAccountId, resource.custodianAccountId, input.observedAt))
        .sort((left, right) => teamCredentialUsageCounterKey(left).localeCompare(teamCredentialUsageCounterKey(right)));
    // Producers use the same resource → counter lock order as source corrections.
    if (snapshots.length > 0) await lockResourcesInTx(tx, [input.resourceId]);
    await lockTeamCredentialUsageCountersInTx(tx, snapshots);
    const values = await readTeamCredentialUsageCountersInTx(tx, snapshots);
    const missing: CounterSnapshot[] = [];
    const incremented: Array<Readonly<{ identity: CounterSnapshot; value: TeamCredentialUsageCounterValue }>> = [];
    for (const snapshot of snapshots) {
        const value = values.get(teamCredentialUsageCounterKey(snapshot));
        if (value) incremented.push({ identity: snapshot, value: { ...value, recorded: value.recorded + 1 } });
        else missing.push(snapshot);
    }
    await writeTeamCredentialUsageCountersInTx(tx, incremented);
    await reconstructCountersInTx(tx, missing);

    if (!input.sessionId || !input.turnId) return;
    // A first Group attribution can make an already-recorded indivisible turn
    // count against that Group. Repeated attributions change only request count.
    const groupLimits = limits.filter(limit => limit.subjectKind === 'team_group'
        && limit.metric !== 'inference_requests' && input.groupIds.includes(limit.subjectId));
    if (groupLimits.length === 0) return;
    const nowMs = input.observedAt.getTime();
    const windows = groupLimits.map(limit => {
        const bounds = resolveUsageBucketBounds(limit.period, nowMs, 0);
        return {
            teamGroupId: limit.subjectId,
            startMs: Math.max(bounds.bucketStartMs, limit.createdAt.getTime()),
            endMs: bounds.bucketEndMs,
        };
    });
    const minStartMs = Math.min(...windows.map(window => window.startMs));
    const maxEndMs = Math.max(...windows.map(window => window.endMs));
    const observedAtByGroupId = new Map<string, number[]>();
    if (minStartMs < maxEndMs) {
        const groupIds = [...new Set(windows.map(window => window.teamGroupId))];
        const existingAttributions: Array<{ teamGroupId: string; usageEvent: { observedAt: Date } }> = [];
        for (const chunk of portableQueryChunks({ values: groupIds, bindingsPerValue: 1, fixedBindings: 11 })) {
            existingAttributions.push(...await tx.usageEventTeamCredentialGroupAttribution.findMany({
                where: {
                    teamGroupId: { in: [...chunk] },
                    usageEvent: {
                        id: { not: input.usageEventId }, sessionId: input.sessionId, turnId: input.turnId,
                        teamCredentialResourceId: input.resourceId, source: TEAM_CREDENTIAL_ADMISSION_USAGE_SOURCE,
                        credentialDeliveryMode: { in: ['brokered', 'external_api'] },
                        observedAt: { gte: new Date(minStartMs), lt: new Date(maxEndMs) },
                    },
                },
                select: { teamGroupId: true, usageEvent: { select: { observedAt: true } } },
            }));
        }
        for (const row of existingAttributions) {
            const timestamps = observedAtByGroupId.get(row.teamGroupId);
            const observedAtMs = row.usageEvent.observedAt.getTime();
            if (timestamps) timestamps.push(observedAtMs);
            else observedAtByGroupId.set(row.teamGroupId, [observedAtMs]);
        }
    }
    const missingPrevious = windows.some(window => {
        const timestamps = observedAtByGroupId.get(window.teamGroupId);
        return !timestamps?.some(observedAtMs => observedAtMs >= window.startMs && observedAtMs < window.endMs);
    });
    if (missingPrevious) {
        await refreshTeamCredentialUsageCountersInTx(tx, { resourceIds: [input.resourceId],
            // Each Group counter requires an admission within its own period.
            changedObservedAts: [input.observedAt],
        });
    }
}
