import { createHash, randomUUID } from 'node:crypto';
import { raceWithAbort } from '@happier-dev/cli-common/plugins/http';
import { readDeploymentEnvironmentArtifactV1 } from '@happier-dev/deployments';
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1 } from '@happier-dev/protocol/artifacts/deploymentArtifactKindsV1';
import type { DeploymentEnvironmentInsightsV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import type { DeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/deployments/deploymentHeadersV1';
import { DeploymentEventsPublicKeyV1Schema } from '@happier-dev/protocol/deployments/deploymentTelemetryV1';
import { ANALYTICS_INGEST_LIMITS_V1, HostedAnalyticsFunnelReadInputV1Schema, HostedAnalyticsOverviewInputV1Schema, type VersionComparisonInputV1, type VersionComparisonResultV1 } from '@happier-dev/protocol/deployments/telemetryAnalyticsV1';
import { resolveAnalyticsRetentionDays } from '@happier-dev/protocol/plugins/data/daemonDatabaseLimitsV1';
import { HAPPIER_CLOUD_PLANS_CATALOG_V1 } from '@happier-dev/protocol/plans/happierCloudPlansCatalog';
import type { ProjectSourceOwnerV1 } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { readAnalyticsOverview, createAnalyticsEventNormalizer, createAnalyticsIngressBudget, createClickHouseAnalyticsStore,
    parseAnalyticsIngestBatch, readVersionAnalytics, resolveDeploymentTelemetryFunnelsV1, selectFunnel,
    TELEMETRY_ANALYTICS_SCHEMAS_V1 as schemas, type FlagVersionComparisonInput, type FlagVersionComparisonResult } from '@happier-dev/plugins-telemetry/analytics';
import { requiresHappierCloudTerms } from '@/app/legal/termsAcceptance';
import { readHostedAnalyticsIngestConfiguration } from './hostedAnalyticsConfiguration';
import { readHostedAnalyticsEventsAllowanceInTx, formatUtcUsagePeriod, type HostedUsageBucketKey } from '@/app/plans/accountPlanEntitlement';
import { acquireAccountSessionOwnerMetadataFenceInTx, acquireAccountSessionOwnerMetadataFencesInTx } from '@/app/encryption/accountSessionOwnerMetadataFence';
import { readHostedUsageBucketInTx, releaseSettledHostedUsageBucketInTx, reserveHostedUsageBucketInTx } from '@/app/plans/hostedUsageBucket';
import { sourceFromRow, sourceOwner } from '@/app/projects/sources/projectSourceService';
import { db, getDbProviderFromEnv } from '@/storage/db';
import { inReadSnapshot, inTx, type Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { sqlTimestampParam, storageSql, storedDateTimestamp } from '@/storage/storageSql';
import { updateRowsFromValuesInTx } from '@/storage/updateRowsFromValues';
import { log } from '@/utils/logging/log';
import type { DeploymentAuthentication } from './deploymentAdmission';
import { lockDeploymentEnvironmentInTx } from './deploymentEnvironmentService';
import { readDeploymentDomainAnalyticsOrigins, readDeploymentVersionPublications } from './deploymentReadService';
import { readPlainDeploymentContentsInTx } from './deploymentStoredContent';
import {
    createHostedAnalyticsPartitionReads,
    hostedAnalyticsInFlightKeyRange,
    hostedAnalyticsInFlightPrefix,
    hostedAnalyticsPartition,
    hostedAnalyticsQuiescencePrefix,
} from './hostedAnalyticsPartitionReads';
import { admitHostedAnalyticsReadInTx } from './hostedAnalyticsReadAdmission';
import { hostedAnalyticsInclusionOwnerKey, readHostedAnalyticsInclusionsInTx } from './hostedAnalyticsAdmission';

type AdmittedVersionComparison<T> =
    | { kind: 'finished'; result: T }
    | { kind: 'pending'; cause: 'hosted_analytics_writes_pending' }
    | { kind: 'unavailable'; cause: 'hosted_analytics_not_configured' | 'analytics_store_unavailable' };

const unavailable = refuse(503, 'hosted_analytics_not_configured');
const storeUnavailable = refuse(503, 'analytics_store_unavailable');
const usageTx = { transactionClass: 'hostedAnalyticsUsage' } as const;
const hostedInsertTimeoutMs = 30_000;
const environmentErasurePrefix = 'hosted-analytics.environment-erasure.v1:';

function refuse(status: number, code: string, detail?: Readonly<Record<string, unknown>>) {
    return { status, body: { ok: false as const, code, ...detail } };
}

const insertClaimSuperseded = new Error('Hosted Analytics event claim superseded');

type ChargeOwner = Pick<HostedUsageBucketKey, 'ownerKind' | 'ownerId'>;

type ClaimRow = Readonly<{ key: string; value: string; createdAt: Date }>;
type EventClaim = ClaimRow & { eventId: string };
type AnalyticsStore = ReturnType<typeof createClickHouseAnalyticsStore>;

function submittedClaimValue(submission: string, owner: ChargeOwner | undefined, eventId: string): string {
    return owner ? `${submission}:${owner.ownerKind}:${owner.ownerId}:${JSON.stringify(eventId)}` : submission;
}

function readSubmittedClaim(value: string): { submission: string; owner?: ChargeOwner; eventId?: string } {
    const encoded = /^(\d+:[a-f0-9-]{36}):(account|team):(.+?)(?::(".*"))?$/su.exec(value);
    if (!encoded) return { submission: value };
    const [, submission, kind, ownerId, event] = encoded;
    const eventId: unknown = event === undefined ? undefined : JSON.parse(event);
    return {
        submission: submission!, owner: { ownerKind: kind === 'team' ? 'team' : 'account', ownerId: ownerId! },
        eventId: typeof eventId === 'string' ? eventId : undefined,
    };
}

function groupClaimKeys(keys: readonly string[], valueOf: (key: string) => string) {
    const groups = new Map<string, string[]>();
    for (const key of keys) {
        const value = valueOf(key);
        const group = groups.get(value);
        if (group) group.push(key);
        else groups.set(value, [key]);
    }
    return groups;
}

function submittedInsert(value: string) {
    const bounded = /^(\d+):([a-f0-9-]{36})$/u.exec(value);
    return bounded ? { queryId: bounded[2]!, writeBefore: Number(bounded[1]) } : { queryId: value };
}

async function deleteSubmittedClaims(groups: ReadonlyMap<string, string[]>, client: Pick<Tx, 'simpleCache'> = db): Promise<number> {
    const clauses = [...groups].flatMap(([value, keys]) =>
        [...portableQueryChunks({ values: keys, bindingsPerValue: 1, fixedBindings: 3 })]
            .map(chunk => ({ key: { in: [...chunk] }, value })));
    let deleted = 0;
    for (const batch of portableQueryChunks({
        values: clauses,
        bindingsPerValue: clause => clause.key.in.length + 1,
        fixedBindings: 2,
    })) {
        deleted += (await client.simpleCache.deleteMany({ where: { OR: [...batch] } })).count;
    }
    return deleted;
}

async function lockLiveAnalyticsEnvironmentInTx(tx: Tx, environmentId: string): Promise<boolean> {
    await lockDeploymentEnvironmentInTx(tx, environmentId);
    const environment = await tx.deploymentEnvironment.findUnique({ where: { id: environmentId }, select: { deletedAt: true } });
    return environment?.deletedAt === null;
}

async function settleSubmittedClaims(
    environmentId: string, refunded: readonly ClaimRow[], confirmed: readonly ClaimRow[], now: Date, reconcile = false,
): Promise<number> {
    if (!refunded.length && !confirmed.length) return 0;
    const refunds = new Map<string, { bucket: HostedUsageBucketKey; claims: ClaimRow[] }>();
    const accounts = new Set<string>();
    for (const row of [...refunded, ...confirmed]) {
        const { owner } = readSubmittedClaim(row.value);
        if (owner?.ownerKind === 'account') accounts.add(owner.ownerId);
    }
    for (const claim of refunded) {
        const { owner } = readSubmittedClaim(claim.value);
        if (!owner) {
            log({ module: 'hostedAnalytics', errorCode: 'hosted_analytics_prepaid_owner_unavailable' });
            continue;
        }
        const period = formatUtcUsagePeriod(claim.createdAt);
        const bucket: HostedUsageBucketKey = { ...owner, metric: 'analytics_events', period };
        const groupKey = JSON.stringify([owner.ownerKind, owner.ownerId, period]);
        const group = refunds.get(groupKey);
        if (group) group.claims.push(claim);
        else refunds.set(groupKey, { bucket, claims: [claim] });
    }
    const byValue = (rows: readonly ClaimRow[]) => {
        const values = new Map(rows.map(row => [row.key, row.value]));
        return groupClaimKeys([...values.keys()], key => values.get(key)!);
    };
    return inTx(async tx => {
        // An erasure retry can outlive a payer Account. Lock the surviving payers;
        // the refund updates an existing bucket and cannot recreate an erased one.
        await acquireAccountSessionOwnerMetadataFencesInTx(tx, [...accounts], 'content');
        if (reconcile) {
            // Environment erasure follows the tombstone. Its removed rows do not prove a failed insert.
            if (!await lockLiveAnalyticsEnvironmentInTx(tx, environmentId)) return 0;
        } else {
            await lockDeploymentEnvironmentInTx(tx, environmentId);
        }
        const confirmedCount = await deleteSubmittedClaims(byValue(confirmed), tx);
        for (const { bucket, claims } of refunds.values()) {
            // A replay can replace a claim after the store probe. Release only this submission's deletions.
            const delta = await deleteSubmittedClaims(byValue(claims), tx);
            if (delta) await releaseSettledHostedUsageBucketInTx(tx, { ...bucket, delta, now });
        }
        return confirmedCount;
    }, usageTx);
}

function addSubmittedEventClaim(
    submissions: Map<string, EventClaim[]>, submission: string, event: EventClaim,
): void {
    const claims = submissions.get(submission);
    if (claims) claims.push(event);
    else submissions.set(submission, [event]);
}

type ErasureClaimScope =
    | Readonly<{ kind: 'partition' }>
    | Readonly<{ kind: 'actor'; findStoredEvents(ids: readonly string[]): Promise<ReadonlySet<string>> }>;

async function observeSubmittedEventClaims(
    clickhouse: AnalyticsStore, partition: string, submissions: ReadonlyMap<string, EventClaim[]>,
    erasure?: ErasureClaimScope,
): Promise<{ refunded: ClaimRow[]; confirmed: ClaimRow[] }> {
    const refunded: ClaimRow[] = [];
    const confirmed: ClaimRow[] = [];
    type SubmittedEvents = { insert: ReturnType<typeof submittedInsert>; claims: EventClaim[] };
    const releaseFailed = () => log({ module: 'hostedAnalytics', errorCode: 'hosted_analytics_usage_release_failed' });
    const observeBatch = async (batch: readonly SubmittedEvents[]) => {
        if (!batch.length) return;
        try {
            // Partition erasure has checked admitted writes. Actor erasure only confirms
            // rows it sees in its own scope, so a missing row never proves a refund.
            const quiescent = erasure ? undefined : await clickhouse.quiescentInsertIds(batch.map(({ insert }) => insert), releaseFailed);
            const eligible = quiescent ? batch.filter(({ insert }) => quiescent.has(insert.queryId)) : batch;
            if (!eligible.length) return;
            const ids = eligible.flatMap(({ claims }) => claims.map(claim => claim.eventId));
            const written = erasure?.kind === 'actor'
                ? await erasure.findStoredEvents(ids) : await clickhouse.existingEventIds(partition, ids);
            if (erasure) {
                for (const { claims } of eligible) {
                    for (const claim of claims) {
                        if (written.has(claim.eventId)) confirmed.push(claim);
                        else if (erasure.kind === 'partition') refunded.push(claim);
                    }
                }
                return;
            }

            const withStoredEvents = eligible.filter(({ claims }) => claims.some(claim => written.has(claim.eventId)));
            // A stored row could predate an expired submission that never reached the store.
            // Keep the delayed submitter's right to refund its own duplicate charge until terminal proof.
            const terminal = withStoredEvents.length
                ? await clickhouse.quiescentInsertIds(withStoredEvents.map(({ insert }) => ({ queryId: insert.queryId })), releaseFailed)
                : undefined;
            for (const { insert, claims } of eligible) {
                const reachedStore = terminal?.has(insert.queryId);
                for (const claim of claims) {
                    if (!written.has(claim.eventId)) refunded.push(claim);
                    else if (reachedStore) confirmed.push(claim);
                }
            }
        } catch (error) {
            // A retry must still have the rows it needs to distinguish absence from a spent unit.
            if (erasure) throw error;
            releaseFailed();
        }
    };
    // Reuse the intake event count and ClickHouse's HTTP parameter budget. A single submission keeps its original lookup.
    let batch: SubmittedEvents[] = [];
    let eventCount = 0;
    let parameterBytes = 0;
    const { maxBytes, measureBytes } = clickhouse.eventIdLookupParameter;
    for (const [submission, claims] of submissions) {
        const bytes = measureBytes(claims.map(claim => claim.eventId));
        if (batch.length && (eventCount + claims.length > ANALYTICS_INGEST_LIMITS_V1.batchEvents
            || parameterBytes + bytes > maxBytes)) {
            await observeBatch(batch);
            batch = [];
            eventCount = 0;
            parameterBytes = 0;
        }
        batch.push({ insert: submittedInsert(submission), claims });
        eventCount += claims.length;
        parameterBytes += bytes;
    }
    await observeBatch(batch);
    return { refunded, confirmed };
}

async function settleAnalyticsClaimsBeforeErasing(
    clickhouse: AnalyticsStore, partition: string, environmentId: string, rows: readonly ClaimRow[], scope: ErasureClaimScope,
): Promise<void> {
    const submissions = new Map<string, EventClaim[]>();
    for (const row of rows) {
        const { submission, eventId } = readSubmittedClaim(row.value);
        if (eventId !== undefined) addSubmittedEventClaim(submissions, submission, { ...row, eventId });
    }
    const { refunded, confirmed } = await observeSubmittedEventClaims(clickhouse, partition, submissions, scope);
    await settleSubmittedClaims(environmentId, refunded, confirmed, new Date());
}

async function settleLimitedAnalyticsClaims(
    bucket: HostedUsageBucketKey, clickhouse: AnalyticsStore, now: Date,
    publishCommittedChange: (environmentId: string) => void,
): Promise<boolean> {
    const { sql, identifier, dialect } = storageSql();
    const cacheKey = identifier('key');
    const value = identifier('value');
    const createdAtColumn = identifier('createdAt');
    const { start, end } = hostedAnalyticsInFlightKeyRange;
    const monthStart = new Date(`${bucket.period}-01T00:00:00.000Z`);
    const monthEnd = new Date(Date.UTC(monthStart.getUTCFullYear(), monthStart.getUTCMonth() + 1, 1));
    // Keep these expressions and the literal key bounds in sync with the claim payer indexes.
    const keyRange = sql.sql`${cacheKey} >= ${sql.raw(`'${start}'`)} AND ${cacheKey} < ${sql.raw(`'${end}'`)}`;
    // Skip the deadline and the 36-character submission UUID. Older values end at the payer ID.
    let payer;
    if (dialect === 'postgres') {
        payer = sql.sql`split_part(substr(${value}, strpos(${value}, ':') + 38), ':"', 1)`;
    } else if (dialect === 'sqlite') {
        const tail = sql.sql`substr(${value}, instr(${value}, ':') + 38)`;
        payer = sql.sql`substr(${tail}, 1, instr(${tail} || ':"', ':"') - 1)`;
    } else {
        payer = identifier('hostedAnalyticsClaimPayer');
    }
    const rows = await db.$queryRaw<(Omit<ClaimRow, 'createdAt'> & {
        createdAt: Date | bigint | number | string;
    })[]>(sql.sql`
        SELECT ${cacheKey}, ${value}, ${createdAtColumn} FROM ${identifier('SimpleCache')}
        WHERE ${keyRange}
          AND ${payer} = ${`${bucket.ownerKind}:${bucket.ownerId}`}
          AND ${createdAtColumn} >= ${sqlTimestampParam(sql, dialect, monthStart)}
          AND ${createdAtColumn} < ${sqlTimestampParam(sql, dialect, monthEnd)}
    `);

    const scopes = new Map<string, { id: string; submissions: Map<string, EventClaim[]> }>();
    let sawCandidate = false;
    for (const row of rows) {
        if (!row.key.startsWith(start)) continue;
        const match = /^source:([^:]+):([^:]+):event:[a-f0-9]{64}$/u.exec(row.key.slice(start.length));
        if (!match) continue;
        const createdAt = new Date(storedDateTimestamp(row.createdAt));
        if (formatUtcUsagePeriod(createdAt) !== bucket.period) continue;
        const claim = readSubmittedClaim(row.value);
        if (claim.owner?.ownerKind !== bucket.ownerKind || claim.owner.ownerId !== bucket.ownerId) continue;
        sawCandidate = true;
        if (claim.eventId === undefined) continue;
        const [, sourceId, id] = match;
        const partition = hostedAnalyticsPartition(sourceId!, id!);
        let scope = scopes.get(partition);
        if (!scope) {
            scope = { id: id!, submissions: new Map() };
            scopes.set(partition, scope);
        }
        addSubmittedEventClaim(scope.submissions, claim.submission, { ...row, createdAt, eventId: claim.eventId });
    }
    for (const [partition, { id, submissions }] of scopes) {
        const { refunded, confirmed } = await observeSubmittedEventClaims(clickhouse, partition, submissions);
        const confirmedCount = await settleSubmittedClaims(id, refunded, confirmed, now, true);
        if (confirmedCount) publishCommittedChange(id);
    }
    return sawCandidate;
}

async function insertSimpleCacheIfAbsentInTx(
    tx: Tx,
    rows: readonly Readonly<{ key: string; value: string; createdAt: Date }>[],
): Promise<number> {
    if (!rows.length) return 0;
    const provider = getDbProviderFromEnv(process.env, 'postgres');
    if (provider === 'sqlite') {
        const { sql } = storageSql();
        let inserted = 0;
        for (const chunk of portableQueryChunks({ values: rows, bindingsPerValue: 4, fixedBindings: 1 })) {
            const tuples = chunk.map(row => sql.sql`(${row.key}, ${row.value}, ${row.createdAt}, ${row.createdAt})`);
            inserted += Number(await tx.$executeRaw(sql.sql`
                INSERT INTO "SimpleCache" ("key", "value", "createdAt", "updatedAt")
                VALUES ${sql.join(tuples)}
                ON CONFLICT ("key") DO NOTHING
            `));
        }
        return inserted;
    }
    let inserted = 0;
    for (const chunk of portableQueryChunks({ values: rows, bindingsPerValue: 3, fixedBindings: 1 })) {
        const result = await tx.simpleCache.createMany({
            data: chunk.map(row => ({ key: row.key, value: row.value, createdAt: row.createdAt })),
            skipDuplicates: true,
        });
        inserted += result.count;
    }
    return inserted;
}

export type HostedAnalyticsEnvironmentScope = Readonly<{
    projectSourceId: string;
    id: string;
    telemetryEventsEnabled: boolean;
    telemetryMachineId: string | null;
}>;

async function readAnalyticsErasureCustody(partition: string) {
    const inflightPrefix = hostedAnalyticsInFlightPrefix(partition);
    const quiescencePrefix = hostedAnalyticsQuiescencePrefix(partition);
    const pending = await db.simpleCache.findMany({
        where: { OR: [{ key: { startsWith: inflightPrefix } }, { key: { startsWith: quiescencePrefix } }] },
        select: { key: true, value: true, createdAt: true },
    });
    return {
        inflightPrefix,
        quiescencePrefix,
        claims: pending.filter(({ key }) => key.startsWith(inflightPrefix)),
        submissions: pending.filter(({ key }) => key.startsWith(quiescencePrefix)).map(({ value }) => submittedInsert(value)),
    };
}

/** Account retirement and Environment removal both consume admitted write custody before clearing a partition. */
function createHostedAnalyticsPartitionEraser(env: NodeJS.ProcessEnv) {
    const { url } = readHostedAnalyticsIngestConfiguration(env);
    const store = url ? createClickHouseAnalyticsStore({ url }) : undefined;
    return async (partition: string, environmentId: string, markerKey: string): Promise<boolean> => {
        if (!store) return false;
        const { inflightPrefix, quiescencePrefix, claims, submissions } = await readAnalyticsErasureCustody(partition);
        if (!await store.hasQuiescentInserts(submissions)) return false;
        await settleAnalyticsClaimsBeforeErasing(store, partition, environmentId, claims, { kind: 'partition' });
        await store.clear(partition);
        await inTx(async tx => {
            await tx.simpleCache.deleteMany({
                where: {
                    OR: [
                        { key: { startsWith: inflightPrefix } },
                        { key: { startsWith: quiescencePrefix } },
                        { key: markerKey },
                    ],
                },
            });
        }, usageTx);
        return true;
    };
}

/** Record the exact partition with the Environment tombstone; ClickHouse is touched after commit. */
export async function recordHostedAnalyticsEnvironmentErasureInTx(
    tx: Tx, environment: HostedAnalyticsEnvironmentScope, env: NodeJS.ProcessEnv,
): Promise<void> {
    const { url, visitorSaltSecret } = readHostedAnalyticsIngestConfiguration(env);
    // Events without a collector computer were kept by this Home, even if its store address is missing now.
    // Not covered while the address is missing: visits from before Events was turned off or a collector was chosen.
    const keptHere = environment.telemetryEventsEnabled && environment.telemetryMachineId === null;
    if (!keptHere && !url && !visitorSaltSecret && !requiresHappierCloudTerms(env)) return;
    const key = `${environmentErasurePrefix}${environment.id}`;
    await tx.simpleCache.upsert({
        where: { key },
        create: { key, value: hostedAnalyticsPartition(environment.projectSourceId, environment.id) },
        update: {},
    });
}

/** A committed tombstone closes admission; retries and the existing retention sweep finish the external delete. */
export async function finishHostedAnalyticsEnvironmentErasure(environmentId: string, env: NodeJS.ProcessEnv): Promise<boolean> {
    try {
        const marker = await inReadSnapshot(tx => tx.simpleCache.findUnique({
            where: { key: `${environmentErasurePrefix}${environmentId}` }, select: { key: true, value: true },
        }), { singleStatementRead: true });
        if (!marker) return true;
        return await createHostedAnalyticsPartitionEraser(env)(marker.value, environmentId, marker.key);
    } catch {
        log({ module: 'hostedAnalytics', errorCode: 'hosted_analytics_environment_erasure_retry_failed' });
        return false;
    }
}

export async function finishPendingHostedAnalyticsEnvironmentErasures(env: NodeJS.ProcessEnv): Promise<void> {
    const markers = await db.simpleCache.findMany({
        where: { key: { startsWith: environmentErasurePrefix } }, select: { key: true, value: true },
    });
    if (!markers.length) return;
    const erasePartition = createHostedAnalyticsPartitionEraser(env);
    for (const marker of markers) {
        try {
            await erasePartition(marker.value, marker.key.slice(environmentErasurePrefix.length), marker.key);
        } catch {
            log({ module: 'hostedAnalytics', errorCode: 'hosted_analytics_environment_erasure_retry_failed' });
        }
    }
}

type PublicRequest = Readonly<{
    authorization?: string;
    key?: string;
    origin?: string;
}>;
type EventRequest = PublicRequest & Readonly<{
    body: unknown;
    ip: string;
    userAgent?: string;
    batchId?: string;
    privacyOptOut: boolean;
}>;
type Address = Readonly<{ serverId: string; environmentId: string }>;
type Schema<I> = { safeParse(value: unknown): { success: true; data: I } | { success: false } };
type LoadedEnvironment = Extract<Awaited<ReturnType<typeof admitHostedAnalyticsReadInTx>>, { ok: true }>;

/** Owns hosted event admission, metering and the conversion from Environment authority to a storage partition. */
export function createHostedAnalyticsService(env: NodeJS.ProcessEnv, publishChange?: (environmentId: string) => void) {
    const { url, visitorSaltSecret, configured: ingestionConfigured } = readHostedAnalyticsIngestConfiguration(env);
    const happierCloud = requiresHappierCloudTerms(env);
    const retentionDays = happierCloud
        ? HAPPIER_CLOUD_PLANS_CATALOG_V1.analytics.pro.retentionDays
        : resolveAnalyticsRetentionDays(env.HAPPIER_ANALYTICS_RETENTION_DAYS);
    const store = url ? createClickHouseAnalyticsStore({
        url, retentionDays, ingestTimeoutMs: hostedInsertTimeoutMs,
    }) : undefined;
    const budget = createAnalyticsIngressBudget(env, { enforceMonthlyQuota: false });
    const normalizeEvents = createAnalyticsEventNormalizer({ visitorSaltSecret, recordBotVisits: true });

    function publishCommittedChange(environmentId: string): void {
        try { publishChange?.(environmentId); }
        catch { log({ module: 'hostedAnalytics', errorCode: 'hosted_analytics_watch_publish_failed' }); }
    }

    async function admitPublic(input: PublicRequest) {
        const supplied = input.authorization === undefined ? input.key : /^Bearer (\S+)$/iu.exec(input.authorization)?.[1];
        const key = DeploymentEventsPublicKeyV1Schema.safeParse(supplied);
        const invalidKey = { admitted: false as const, response: refuse(401, 'invalid_telemetry_token') };
        if (!key.success) return invalidKey;
        const hash = createHash('sha256').update(key.data).digest('hex');
        return inReadSnapshot(async tx => {
            const rows = await tx.deploymentEnvironment.findMany({
                where: { analyticsPublicKeyHash: hash, telemetryEventsEnabled: true, deletedAt: null },
                take: 2,
                select: { id: true, projectSource: true },
            });
            const environment = rows.length === 1 ? rows[0] : undefined;
            if (!environment) return invalidKey;
            if (input.origin !== undefined) {
                const { origins } = await readDeploymentDomainAnalyticsOrigins(tx, [environment.id]);
                const allowed = origins.get(environment.id);
                if (!allowed?.has(input.origin) && (await readDeploymentVersionPublications(tx, environment.id, input.origin)).length === 0) {
                    return { admitted: false as const, response: refuse(403, allowed?.size
                        ? 'origin_not_allowed' : 'analytics_origins_unverified') };
                }
            }
            const source = sourceFromRow(environment.projectSource);
            if (!source.success) return invalidKey;
            const partition = hostedAnalyticsPartition(source.data.id, environment.id);
            return { admitted: true as const, owner: sourceOwner(source.data), environmentId: environment.id, partition };
        });
    }

    async function preflightHostedAnalytics(input: PublicRequest) {
        if (!store || !ingestionConfigured) return unavailable;
        if (!input.origin) return refuse(403, 'origin_not_allowed');
        // Browsers omit Authorization credentials on preflight. The public key travels in the URL.
        const admission = await admitPublic(input);
        return admission.admitted ? { status: 204, origin: input.origin, body: undefined } : admission.response;
    }

    async function ingestHostedAnalyticsEvents(input: EventRequest) {
        if (!store || !ingestionConfigured) return unavailable;
        const admission = await admitPublic(input);
        if (!admission.admitted) return admission.response;
        const response = await ingestAdmitted(
            input, admission.owner, admission.environmentId, admission.partition, store,
        );
        return { ...response, origin: input.origin };
    }

    async function ingestAdmitted(
        input: EventRequest, owner: ProjectSourceOwnerV1, environmentId: string, partition: string,
        clickhouse: AnalyticsStore,
    ) {
        if (input.privacyOptOut) return { status: 200, body: { ok: true, accepted: 0, skipped: 'dnt' } };
        const batch = parseAnalyticsIngestBatch(input.body);
        if (!batch.ok) return refuse(batch.status, batch.code, { message: batch.message });
        const now = new Date();
        const limited = budget.consume(partition, batch.events.length, 0, now.getTime(),
            { publicNoOriginIp: input.origin === undefined ? input.ip : undefined });
        if (limited) return { ...refuse(429, limited.code, { message: limited.message }), retryAfter: limited.retryAfter };
        if (!batch.events.length) return { status: 200, body: { ok: true, accepted: 0 } };

        const nowMs = now.getTime();
        const normalized = normalizeEvents(batch.events, {
            now: nowMs, partition, ip: input.ip, browser: input.origin !== undefined, ua: input.userAgent, batchId: input.batchId,
        });
        const seenInBatch = new Set<string>();
        const uniqueEvents = normalized.filter(event => {
            if (seenInBatch.has(event.id)) return false;
            seenInBatch.add(event.id);
            return true;
        });
        const key: HostedUsageBucketKey = {
            ownerKind: owner.kind, ownerId: owner.kind === 'account' ? owner.accountId : owner.teamId,
            metric: 'analytics_events', period: formatUtcUsagePeriod(now),
        };
        const prefix = hostedAnalyticsInFlightPrefix(partition);
        const quiescencePrefix = hostedAnalyticsQuiescencePrefix(partition);
        const claims = uniqueEvents.map(event => ({
            event,
            key: `${prefix}event:${createHash('sha256').update(event.id).digest('hex')}`,
        }));

        async function cleanupStoredClaims(duplicateKeys: string[]) {
            try {
                const remaining = await db.simpleCache.findMany({
                    where: { key: { in: duplicateKeys } },
                    select: { key: true, value: true },
                });
                if (remaining.length) publishCommittedChange(environmentId);
                const values = new Map(remaining.map(({ key, value }) => [key, value]));
                const groups = groupClaimKeys([...values.keys()], key => values.get(key)!);
                const submitted = new Set([...groups.keys()].map(value => readSubmittedClaim(value).submission));
                // Only a terminal record for this query proves it reached ClickHouse. An expired
                // prepayment can still belong to a delayed request that has a refund to make.
                const inserts = [...submitted].map(value => ({ queryId: submittedInsert(value).queryId }));
                if (inserts.length && await clickhouse.hasQuiescentInserts(inserts)) {
                    await deleteSubmittedClaims(groups);
                }
            } catch {
                log({ module: 'hostedAnalytics', errorCode: 'hosted_analytics_inflight_release_failed' });
            }
        }

        let existing: ReadonlySet<string>;
        try {
            existing = await clickhouse.existingEventIds(partition, uniqueEvents.map(event => event.id));
        } catch {
            return storeUnavailable;
        }
        const duplicateKeys = claims.filter(claim => existing.has(claim.event.id)).map(claim => claim.key);
        let fresh = claims.filter(claim => !existing.has(claim.event.id));
        if (duplicateKeys.length) await cleanupStoredClaims(duplicateKeys);
        if (!fresh.length) return { status: 200, body: { ok: true, accepted: 0 } };

        const eventIds = new Map(fresh.map(claim => [claim.key, claim.event.id]));
        const queryId = randomUUID();
        const batchKey = `${quiescencePrefix}batch:${queryId}`;

        async function lockActivePartition(tx: Tx) {
            if (owner.kind === 'account') {
                // The Account fence orders personal writes before Account retirement on every replica.
                await acquireAccountSessionOwnerMetadataFenceInTx(tx, owner.accountId, 'content');
                const active = await tx.account.findUnique({ where: { id: owner.accountId }, select: { status: true } });
                if (active?.status !== 'active') return refuse(403, 'account_inactive');
            }
            if (!await lockLiveAnalyticsEnvironmentInTx(tx, environmentId)) return refuse(404, 'deployment_unavailable');
            return undefined;
        }

        type ClaimOutcome =
            | Readonly<{ kind: 'admitted'; submission: string; writeBefore: number; prepaidClaims: ReadonlyMap<string, ClaimRow> }>
            | Readonly<{ kind: 'waiting'; waiting: ReadonlySet<string> }>
            | Readonly<{ kind: 'refused'; response: ReturnType<typeof refuse> }>
            | Readonly<{ kind: 'limited'; delta: number; limit: number; response: ReturnType<typeof refuse> }>;

        const claimAndCharge = (quiescent?: ReadonlySet<string>, finalLimit = false): Promise<ClaimOutcome> => inTx(async tx => {
            const refusal = await lockActivePartition(tx);
            if (refusal) return { kind: 'refused', response: refusal } as const;

            const freshKeys = fresh.map(claim => claim.key);
            const previousClaims: ClaimRow[] = [];
            for (const keyChunk of portableQueryChunks({ values: freshKeys, bindingsPerValue: 1, fixedBindings: 1 })) {
                previousClaims.push(...await tx.simpleCache.findMany({
                    where: { key: { in: [...keyChunk] } },
                    select: { key: true, value: true, createdAt: true },
                }));
            }

            const waiting = new Set(previousClaims.flatMap(({ value }) =>
                quiescent?.has(value) ? [] : [value]));
            if (waiting.size) return { kind: 'waiting', waiting } as const;

            // Keep each quiescent claim's owner and creation period across replays.
            const prepaidClaims = new Map(previousClaims.filter(({ value }) => quiescent?.has(value))
                .map(claim => [claim.key, claim] as const));
            const newChargeKeys = freshKeys.filter(claimKey => !prepaidClaims.has(claimKey));

            const attemptWriteBefore = Math.ceil((Date.now() + hostedInsertTimeoutMs) / 1000);
            const attemptSubmission = `${attemptWriteBefore}:${queryId}`;

            // The bucket atomically settles the delta for newly claimed events in the same commit that authorizes the insert.
            if (newChargeKeys.length) {
                const allowance = await readHostedAnalyticsEventsAllowanceInTx(tx,
                    owner.kind === 'account' ? owner.accountId : owner, env, now);
                if (!allowance.ok) {
                    return {
                        kind: 'refused',
                        response: refuse(503, allowance.error, { limit: allowance.limit, current: allowance.current }),
                    } as const;
                }
                const limit = allowance.allowance.kind === 'unlimited' ? Infinity
                    : allowance.allowance.kind === 'limited' ? allowance.allowance.value : 0;
                const settled = await reserveHostedUsageBucketInTx(tx, {
                    ...key, delta: newChargeKeys.length, limit, now, settleImmediately: true,
                });
                if (!settled.ok) {
                    if (finalLimit) {
                        const refusedEvents = fresh.map(claim => claim.event).filter(event => event.versionContext?.some(context => context.kind === 'test'));
                        if (refusedEvents.length) {
                            const { recordHostedVersionAllowanceGapInTx } = await import('./deploymentVersionService');
                            await recordHostedVersionAllowanceGapInTx(tx, environmentId, refusedEvents);
                        }
                    }
                    return {
                        kind: 'limited',
                        delta: newChargeKeys.length,
                        limit: settled.limit,
                        response: refuse(429, 'hosted_analytics_events_limit', { limit: settled.limit, current: settled.used }),
                    } as const;
                }
            }

            const rowsToInsert = [
                ...newChargeKeys.map(claimKey => ({
                    key: claimKey,
                    value: submittedClaimValue(attemptSubmission, key, eventIds.get(claimKey)!),
                    createdAt: now,
                })),
                { key: batchKey, value: attemptSubmission, createdAt: now },
            ];
            const inserted = await insertSimpleCacheIfAbsentInTx(tx, rowsToInsert);
            if (inserted !== rowsToInsert.length) {
                throw insertClaimSuperseded;
            }

            if (prepaidClaims.size) {
                const promoted = await updateRowsFromValuesInTx(tx, {
                    table: 'SimpleCache',
                    rows: [...prepaidClaims.values()].map(({ key, value }) => ({
                        where: { key, value },
                        set: { value: submittedClaimValue(attemptSubmission, readSubmittedClaim(value).owner, eventIds.get(key)!) },
                    })),
                    updatedAt: new Date(),
                });
                if (!promoted) throw insertClaimSuperseded;
            }

            return { kind: 'admitted', submission: attemptSubmission, writeBefore: attemptWriteBefore, prepaidClaims } as const;
        }, usageTx).catch(error => {
            if (error === insertClaimSuperseded) return { kind: 'refused', response: storeUnavailable } as const;
            throw error;
        });

        let waiting: ReadonlySet<string> | undefined;
        let admission = await claimAndCharge();
        if (admission.kind === 'waiting') {
            waiting = admission.waiting;
            try {
                const submissions = new Set([...waiting].map(value => readSubmittedClaim(value).submission));
                if (!await clickhouse.hasQuiescentInserts([...submissions].map(submittedInsert))) return storeUnavailable;
            } catch {
                return storeUnavailable;
            }
            admission = await claimAndCharge(waiting);
        }
        if (admission.kind === 'limited') {
            let retryWithoutReduction = true;
            try {
                const sawCandidate = await settleLimitedAnalyticsClaims(key, clickhouse, now, publishCommittedChange);
                if (!sawCandidate) {
                    const bucket = await inReadSnapshot(tx => readHostedUsageBucketInTx(tx, key), { singleStatementRead: true });
                    retryWithoutReduction = bucket.reserved + bucket.settled + admission.delta <= admission.limit;
                }
            } catch {
                log({ module: 'hostedAnalytics', errorCode: 'hosted_analytics_usage_release_failed' });
            }
            // An overlapping sender can store an event and release its claim between lookup and admission.
            // Retry after removing duplicates, or once after settlement without a reduction.
            while (admission.kind === 'limited') {
                let stored: ReadonlySet<string>;
                try {
                    stored = await clickhouse.existingEventIds(partition, fresh.map(claim => claim.event.id));
                } catch {
                    return storeUnavailable;
                }
                const storedKeys = fresh.filter(claim => stored.has(claim.event.id)).map(claim => claim.key);
                if (!storedKeys.length) {
                    if (retryWithoutReduction) {
                        retryWithoutReduction = false;
                        admission = await claimAndCharge(waiting);
                        continue;
                    }
                    // Record lost test evidence only when deciding the final refusal under the Environment lock.
                    if (fresh.some(claim => claim.event.versionContext?.some(context => context.kind === 'test'))) {
                        admission = await claimAndCharge(waiting, true);
                    }
                    break;
                }
                await cleanupStoredClaims(storedKeys);
                fresh = fresh.filter(claim => !stored.has(claim.event.id));
                if (!fresh.length) return { status: 200, body: { ok: true, accepted: 0 } };

                // The next admission already sees any allowance released by the settlement above.
                retryWithoutReduction = false;
                admission = await claimAndCharge(waiting);
            }
            if (admission.kind === 'limited') return admission.response;
        }
        if (admission.kind === 'refused') return admission.response;
        if (admission.kind !== 'admitted') return storeUnavailable;

        const { submission, writeBefore, prepaidClaims } = admission;
        const valueOf = (claimKey: string) => {
            if (claimKey === batchKey) return submission;
            const original = prepaidClaims.get(claimKey);
            const owner = original ? readSubmittedClaim(original.value).owner : key;
            return submittedClaimValue(submission, owner, eventIds.get(claimKey)!);
        };
        const refund = (keys: readonly string[]) => settleSubmittedClaims(environmentId,
            keys.map(key => ({ key, value: valueOf(key), createdAt: prepaidClaims.get(key)?.createdAt ?? now })), [], now);
        const cleanupSubmissionKeys: string[] = [];
        let confirmed = 0;
        try {
            // An earlier attempt can store an event and drop its claim after the first lookup. This attempt now holds
            // every claim, so this lookup is exact: submit only what it doesn't find and take back the new charge for the rest.
            let stored: ReadonlySet<string> | undefined;
            try {
                stored = await clickhouse.existingEventIds(partition, fresh.map(claim => claim.event.id));
            } catch {
                // Nothing was submitted. New claims are returned below; recovered ones stay for a replay.
            }
            const unwritten = stored ? fresh.filter(claim => !stored.has(claim.event.id)) : [];
            const settledClaims = stored ? fresh.filter(claim => stored.has(claim.event.id)) : fresh;
            if (stored) {
                const recovered = settledClaims.filter(claim => prepaidClaims.has(claim.key));
                cleanupSubmissionKeys.push(...recovered.map(claim => claim.key));
                confirmed = recovered.length;
            }
            if (!unwritten.length) cleanupSubmissionKeys.push(batchKey);
            const refundKeys = settledClaims.filter(claim => !prepaidClaims.has(claim.key)).map(claim => claim.key);
            try {
                await refund(refundKeys);
            } catch {
                log({ module: 'hostedAnalytics', errorCode: 'hosted_analytics_usage_release_failed' });
                if (stored) {
                    // Settle proven duplicates before the distinct insert can make these claims appear written.
                    await refund(refundKeys).catch(() => {
                        log({ module: 'hostedAnalytics', errorCode: 'hosted_analytics_usage_release_failed' });
                    });
                }
            }
            if (!stored) return storeUnavailable;
            if (!unwritten.length) return { status: 200, body: { ok: true, accepted: 0 } };

            let accepted: number | undefined;
            let failure: unknown;
            try {
                ({ accepted } = await clickhouse.ingest(partition, unwritten.map(claim => claim.event), queryId, writeBefore));
                confirmed += accepted;
            } catch (error) {
                failure = error;
            }
            if (accepted === unwritten.length) {
                cleanupSubmissionKeys.push(...unwritten.map(claim => claim.key), batchKey);
            } else {
                try {
                    // A stored row confirms this attempt's charge. An absent row can be refunded only
                    // after the insert has finished, so check quiescence before looking up the rows.
                    const quiescent = accepted !== undefined || await clickhouse
                        .hasQuiescentInserts([{ queryId, writeBefore, failure }])
                        .catch(() => {
                            log({ module: 'hostedAnalytics', errorCode: 'hosted_analytics_usage_release_failed' });
                            return false;
                        });
                    const written = await clickhouse.existingEventIds(partition, unwritten.map(claim => claim.event.id));
                    confirmed += written.size;
                    cleanupSubmissionKeys.push(...unwritten.filter(claim => written.has(claim.event.id)).map(claim => claim.key));
                    if (!quiescent) return storeUnavailable;
                    cleanupSubmissionKeys.push(batchKey);
                    await refund(unwritten.filter(claim => !written.has(claim.event.id)).map(claim => claim.key));
                } catch {
                    log({ module: 'hostedAnalytics', errorCode: 'hosted_analytics_usage_release_failed' });
                }
            }
            return accepted === undefined ? storeUnavailable : { status: 200, body: { ok: true, accepted } };
        } finally {
            if (confirmed > 0) publishCommittedChange(environmentId);
            try {
                await deleteSubmittedClaims(groupClaimKeys(cleanupSubmissionKeys, valueOf));
            } catch {
                log({ module: 'hostedAnalytics', errorCode: 'hosted_analytics_inflight_release_failed' });
            }
        }
    }

    async function queryHostedAnalytics(actorAccountId: string, authentication: DeploymentAuthentication,
        operation: string, value: unknown, signal?: AbortSignal, admissionOnly?: true) {
        if (!store) return unavailable;
        if (admissionOnly && (operation === 'export' || operation === 'deleteActor')) return refuse(400, 'invalid_analytics_query');
        const clickhouse = store;
        const reads = createHostedAnalyticsPartitionReads(clickhouse, signal);

        async function runWithSnapshot<I extends Address, S>(
            schema: Schema<I>,
            readInSnapshot: ((tx: Tx, input: I, selected: LoadedEnvironment) => Promise<S>) | undefined,
            execute: (input: I & { partition: string }, selected: LoadedEnvironment, snapshotData: S) => Promise<unknown>,
        ) {
            const parsed = schema.safeParse(value);
            if (!parsed.success) return refuse(400, 'invalid_analytics_query');
            const input = parsed.data;
            const admitted = await inReadSnapshot(async tx => {
                const loaded = await admitHostedAnalyticsReadInTx(tx, actorAccountId, input, authentication, env,
                    operation === 'export' || operation === 'deleteActor');
                if (!loaded.ok) {
                    return { ok: false as const, response: refuse(loaded.status, loaded.code) };
                }
                if (operation === 'deleteActor' && !loaded.admission.canManage) {
                    return { ok: false as const, response: refuse(403, 'deployment_access_denied') };
                }
                const snapshotData = readInSnapshot ? await readInSnapshot(tx, input, loaded) : (undefined as S);
                return { ok: true as const, loaded, snapshotData };
            });
            if (!admitted.ok) return admitted.response;
            if (admissionOnly) return { status: 200, body: { ok: true, result: { admitted: true } } };
            const { loaded, snapshotData } = admitted;
            const partition = hostedAnalyticsPartition(loaded.row.projectSourceId, loaded.row.id);
            return { status: 200, body: { ok: true, result: await execute({ ...input, partition }, loaded, snapshotData) } };
        }

        const run = <I extends Address>(
            schema: Schema<I>,
            execute: (input: I & { partition: string }, selected: LoadedEnvironment) => Promise<unknown>,
        ) => runWithSnapshot(schema, undefined, execute);

        async function readFunnelDefinition(tx: Tx, loaded: LoadedEnvironment) {
            const [content] = await readPlainDeploymentContentsInTx(tx, actorAccountId, [{
                owner: loaded.admission.owner, reference: loaded.row, access: 'read',
                expectedStoredKind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1, open: readDeploymentEnvironmentArtifactV1,
            }]);
            return content;
        }

        try {
            switch (operation) {
                case 'overview': return await run(HostedAnalyticsOverviewInputV1Schema, window =>
                    readAnalyticsOverview(clickhouse, { ...window, signal }));
                case 'trend': return await run(schemas.trend.input, reads.trend);
                case 'botTraffic': return await run(schemas.botTraffic.hostedInput, async input => ({
                    source: 'script', ...await clickhouse.queryBotTraffic({ ...input, signal }),
                }));
                case 'webVitals': return await run(schemas.webVitals.hostedInput, input => clickhouse.queryWebVitals({ ...input, signal }));
                case 'referralChannels': return await run(schemas.referralChannels.hostedInput, input => clickhouse.queryReferralChannels({ ...input, signal }));
                case 'breakdown': return await run(schemas.breakdown.input, reads.breakdown);
                case 'retention': return await run(schemas.retention.input, reads.retention);
                case 'live': return await run(schemas.live.input, ({ partition }) => clickhouse.queryLive({ partition, until: Date.now() + 1, signal }));
                case 'names': return await run(schemas.names.input, input => clickhouse.listCatalog({ ...input, kind: 'names', signal }));
                case 'properties': return await run(schemas.properties.input, input => clickhouse.listCatalog({ ...input, kind: 'properties', signal }));
                case 'export': return await run(schemas.export.input, input => clickhouse.exportEvents({ ...input, signal }));
                case 'deleteActor': return await run(schemas.deleteActor.input, async ({ partition, actorId, environmentId }) => {
                    const result = await clickhouse.deleteActor(partition, actorId, async findStoredEvents => {
                        const claims = await db.simpleCache.findMany({
                            where: { key: { startsWith: hostedAnalyticsInFlightPrefix(partition) } },
                            select: { key: true, value: true, createdAt: true },
                        });
                        await settleAnalyticsClaimsBeforeErasing(clickhouse, partition, environmentId, claims, {
                            kind: 'actor', findStoredEvents,
                        });
                    });
                    if (result.deleted > 0) publishCommittedChange(environmentId);
                    return result;
                });
                case 'goalRate': return await run(schemas.goalRate.input, input =>
                    clickhouse.queryGoalRate({ ...input, readAt: Date.now(), signal }));
                case 'versionComparison': return await runWithSnapshot(
                    schemas.versionComparison.hostedInput,
                    async (tx, input, loaded) => {
                        if (input.detail?.kind !== 'way' || input.detail.steps !== undefined) return null;
                        const stored = await readFunnelDefinition(tx, loaded);
                        if (!stored?.ok || !stored.content) {
                            throw new HostedAnalyticsQueryRefusal(stored && !stored.ok ? stored.error : 'deployment_content_unavailable');
                        }
                        return stored.content.telemetryFunnel ?? null;
                    },
                    (input, _loaded, definition) => readVersionAnalytics(clickhouse, { ...input, readAt: Date.now(), signal },
                        definition, input.detail?.kind === 'way' ? input.detail.steps : undefined),
                );
                case 'funnel': return await runWithSnapshot(
                    HostedAnalyticsFunnelReadInputV1Schema,
                    async (tx, input, loaded) => {
                        if (input.steps) return undefined;
                        const storedContent = await readFunnelDefinition(tx, loaded);
                        if (!storedContent || !storedContent.ok) {
                            throw new HostedAnalyticsQueryRefusal(storedContent ? storedContent.error : 'deployment_content_unavailable');
                        }
                        if (!storedContent.content) throw new HostedAnalyticsQueryRefusal('deployment_content_unavailable');
                        const definition = storedContent.content.telemetryFunnel ?? null;
                        const funnels = resolveDeploymentTelemetryFunnelsV1(definition);
                        const active = selectFunnel(funnels, input.funnelId);
                        if (!active && input.funnelId !== undefined) throw new HostedAnalyticsQueryRefusal('funnel_not_found');
                        return { definition, funnels, active };
                    },
                    async (input, _loaded, selected) => {
                        if (input.steps) return { definition: null, ...await reads.funnel({ ...input, steps: input.steps }) };
                        if (!selected) throw new HostedAnalyticsQueryRefusal('deployment_content_unavailable');
                        const { definition, funnels, active } = selected;
                        return active
                            ? { definition, activeFunnelId: active.id, funnels, ...await reads.funnel({ ...input, steps: active.steps }) }
                            : { definition, funnels, steps: [] };
                    },
                );
                default: return refuse(400, 'invalid_analytics_query');
            }
        } catch (error) {
            if (error instanceof HostedAnalyticsQueryRefusal) return refuse(error.status, error.code);
            return storeUnavailable;
        }
    }

    function readAdmittedVersionComparison(projectSourceId: string, environmentId: string,
        input: FlagVersionComparisonInput, readAt: number, signal: AbortSignal): Promise<AdmittedVersionComparison<FlagVersionComparisonResult>>;
    function readAdmittedVersionComparison(projectSourceId: string, environmentId: string,
        input: VersionComparisonInputV1, readAt: number, signal: AbortSignal): Promise<AdmittedVersionComparison<VersionComparisonResultV1>>;
    async function readAdmittedVersionComparison(projectSourceId: string, environmentId: string,
        input: VersionComparisonInputV1 | FlagVersionComparisonInput, readAt: number, signal: AbortSignal):
        Promise<AdmittedVersionComparison<VersionComparisonResultV1 | FlagVersionComparisonResult>> {
        if (!store) return { kind: 'unavailable', cause: 'hosted_analytics_not_configured' } as const;
        const partition = hostedAnalyticsPartition(projectSourceId, environmentId);
        // A partial round uses the store's existing request budget for the entire snapshot, including queueing.
        const partial = 'state' in input && input.state === 'stopped';
        const readSignal = partial ? AbortSignal.any([signal, store.startReadDeadline()]) : signal;
        const read = async () => {
            // Join any claim admission already holding this Environment before sampling its pre-cutoff batches.
            const submissions = await inTx(async tx => {
                await lockDeploymentEnvironmentInTx(tx, environmentId);
                return await tx.simpleCache.findMany({
                    where: { key: { startsWith: hostedAnalyticsQuiescencePrefix(partition) },
                        createdAt: { lt: new Date(Math.min(input.evidenceEndsAt, readAt)) } },
                    select: { value: true },
                });
            }, { ...usageTx, signal: readSignal });
            // The synchronous insert can still be writing after its write-before limit. Use the store's proof.
            if (!await store.hasQuiescentInserts(submissions.map(({ value }) => submittedInsert(value)), partial ? readSignal : undefined)) {
                return { kind: 'pending', cause: 'hosted_analytics_writes_pending' } as const;
            }
            return { kind: 'finished' as const, result: await store.queryVersionComparison({ ...input, partition, readAt, signal: readSignal }) };
        };
        try {
            return await (partial ? raceWithAbort(read(), readSignal) : read());
        } catch {
            return { kind: 'unavailable', cause: 'analytics_store_unavailable' } as const;
        }
    }

    async function admitInsightsPageInTx(tx: Tx, items: readonly DeploymentEnvironmentHeaderV1[]) {
        const partitions = new Map<string, string>();
        if (!store) return partitions;
        const hostedItems = items.filter((item) => item.telemetryPlacement === 'hosted' && item.deletedAtMs === undefined);
        if (hostedItems.length === 0) return partitions;
        const inclusions = await readHostedAnalyticsInclusionsInTx(tx, hostedItems.map((item) => item.owner), env);
        for (const item of hostedItems) {
            if (inclusions.get(hostedAnalyticsInclusionOwnerKey(item.owner))?.ok) {
                partitions.set(item.id, hostedAnalyticsPartition(item.projectSourceId, item.id));
            }
        }
        return partitions;
    }

    async function readInsightsPage(partitions: ReadonlyMap<string, string>, signal: AbortSignal) {
        const product = new Map<string, Extract<DeploymentEnvironmentInsightsV1['product'], { status: 'available' }>>();
        if (!store || partitions.size === 0) return product;
        try {
            const rows = await store.queryLivePartitionCounts([...partitions.values()], Date.now() + 1, signal);
            const byPartition = new Map(rows.map(row => [row.partition, row]));
            for (const [id, partition] of partitions) {
                const count = byPartition.get(partition);
                product.set(id, { status: 'available', events: count?.events ?? 0, pageviews: count?.pageviews ?? 0 });
            }
        } catch {
            log({ module: 'hostedAnalytics', errorCode: 'hosted_analytics_insights_unavailable' });
        }
        return product;
    }

    return { preflightHostedAnalytics, ingestHostedAnalyticsEvents, queryHostedAnalytics, readAdmittedVersionComparison, admitInsightsPageInTx, readInsightsPage };
}

class HostedAnalyticsQueryRefusal extends Error {
    constructor(readonly code: string, readonly status = 404) {
        super(code);
    }
}
