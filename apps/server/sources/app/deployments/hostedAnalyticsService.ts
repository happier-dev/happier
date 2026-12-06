import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod/mini';
import { readDeploymentEnvironmentArtifactV1 } from '@happier-dev/deployments';
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1 } from '@happier-dev/protocol/artifacts/deploymentArtifactKindsV1';
import { DeploymentEventsPublicKeyV1Schema, DeploymentTelemetryFunnelStepsV1Schema } from '@happier-dev/protocol/deployments/deploymentTelemetryV1';
import { resolveAnalyticsRetentionDays } from '@happier-dev/protocol/plugins/data/daemonDatabaseLimitsV1';
import { HAPPIER_CLOUD_PLANS_CATALOG_V1 } from '@happier-dev/protocol/plans/happierCloudPlansCatalog';
import type { ProjectSourceOwnerV1 } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { createAnalyticsEventNormalizer, createAnalyticsIngressBudget, createClickHouseAnalyticsStore,
    parseAnalyticsIngestBatch, resolveDeploymentTelemetryFunnelsV1, selectFunnel,
    TELEMETRY_ANALYTICS_SCHEMAS_V1 as schemas } from '@happier-dev/plugins-telemetry/analytics';
import { admitHostedAnalyticsEventsInTx, formatUtcUsagePeriod, type HostedUsageBucketKey } from '@/app/plans/accountPlanEntitlement';
import { resolveLimitTable } from '@/app/plans/accountLimits';
import { releaseHostedUsageBucketInTx, reserveHostedUsageBucketInTx,
    settleHostedUsageBucketInTx } from '@/app/plans/hostedUsageBucket';
import { sourceFromRow, sourceOwner } from '@/app/projects/sources/projectSourceService';
import { inReadSnapshot, inTx } from '@/storage/inTx';
import { getRedisClient } from '@/storage/redis/redis';
import { log } from '@/utils/logging/log';
import { canEditDeploymentEnvironmentData, type DeploymentAuthentication } from './deploymentAdmission';
import { loadDeploymentEnvironmentForReadInTx } from './deploymentEnvironmentService';
import { readDeploymentDomainAnalyticsOrigins } from './deploymentReadService';
import { readPlainDeploymentContentsInTx } from './deploymentStoredContent';

const unavailable = refuse(503, 'hosted_analytics_not_configured');
const storeUnavailable = refuse(503, 'analytics_store_unavailable');
const lockUnavailable = refuse(503, 'hosted_analytics_lock_unavailable');
const usageTx = { isolationLevel: 'Serializable', transactionClass: 'hostedAnalyticsUsage' } as const;
const REDIS_INFLIGHT_TTL_MS = 15_000;
const REDIS_INFLIGHT_WAIT_MS = 25;
const REDIS_INFLIGHT_MAX_WAIT_MS = 2_000;
const REDIS_RELEASE_LOCK_SCRIPT =
    "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end";

export type HostedAnalyticsRedisLockClient = Readonly<{
    set(key: string, value: string, pxMode: 'PX', ttlMs: number, nxMode: 'NX'): Promise<string | null>;
    eval(script: string, numKeys: number, key: string, value: string): Promise<unknown>;
}>;

function refuse(status: number, code: string, detail?: Readonly<Record<string, unknown>>) {
    return { status, body: { ok: false as const, code, ...detail } };
}

function hostedPartition(owner: ProjectSourceOwnerV1, sourceCreatorAccountId: string, environmentId: string) {
    // Team Sources retain their creator Account as the storage namespace. Team membership never changes it.
    const accountId = owner.kind === 'account' ? owner.accountId : sourceCreatorAccountId;
    return `hosted:${accountId}:${environmentId}`;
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
type LoadedEnvironment = Extract<Awaited<ReturnType<typeof loadDeploymentEnvironmentForReadInTx>>, { ok: true }>;

const funnelOperands = z.looseObject({ steps: z.optional(DeploymentTelemetryFunnelStepsV1Schema) });
type FunnelInput = Pick<
    ReturnType<typeof schemas.funnelRead.input.parse>,
    'serverId' | 'environmentId' | 'since' | 'until' | 'filters' | 'funnelId'
> & {
    steps?: z.output<typeof DeploymentTelemetryFunnelStepsV1Schema>;
};
const funnelInput: Schema<FunnelInput> = {
    safeParse(value: unknown) {
        const operands = funnelOperands.safeParse(value);
        if (!operands.success) return { success: false };
        const { steps, ...window } = operands.data;
        const parsed = schemas.funnelRead.input.safeParse(window);
        return parsed.success && !(steps && parsed.data.funnelId)
            ? { success: true, data: { ...parsed.data, steps } }
            : { success: false };
    },
};

/** Owns hosted event admission, metering and the conversion from Environment authority to a storage partition. */
export function createHostedAnalyticsService(
    env: NodeJS.ProcessEnv,
    options?: Readonly<{ redis?: HostedAnalyticsRedisLockClient }>,
) {
    const url = env.HAPPIER_HOSTED_ANALYTICS_CLICKHOUSE_URL?.trim();
    const table = resolveLimitTable(env);
    const retentionDays = table.ok && table.plans.size > 0
        ? HAPPIER_CLOUD_PLANS_CATALOG_V1.analytics.pro.retentionDays
        : resolveAnalyticsRetentionDays(env.HAPPIER_ANALYTICS_RETENTION_DAYS);
    const store = url ? createClickHouseAnalyticsStore({
        url, retentionDays,
    }) : undefined;
    const budget = createAnalyticsIngressBudget(env, { enforceMonthlyQuota: false });
    const visitorSaltSecret = env.HAPPIER_ANALYTICS_VISITOR_SALT_SECRET?.trim()
        || env.HANDY_MASTER_SECRET?.trim()
        || undefined;
    const normalizeEvents = createAnalyticsEventNormalizer({ visitorSaltSecret });
    const inFlightEvents = new Map<string, Promise<void>>();
    const redisLockClient: HostedAnalyticsRedisLockClient | undefined = options?.redis
        ?? (env.REDIS_URL?.trim() ? getRedisClient() : undefined);

    async function releaseCrossReplicaLocks(lockKeys: readonly string[], token: string): Promise<void> {
        if (!redisLockClient || !lockKeys.length) return;
        await Promise.all(lockKeys.map(lockKey =>
            redisLockClient.eval(REDIS_RELEASE_LOCK_SCRIPT, 1, lockKey, token).catch(() => {}),
        ));
    }

    async function acquireCrossReplicaLocks(
        keys: readonly string[],
    ): Promise<{ ok: true; locks: string[]; token: string } | { ok: false }> {
        if (!redisLockClient || !keys.length) return { ok: true, locks: [], token: '' };
        const token = randomUUID();
        const lockKeys = [...keys].sort().map(k => `hosted:analytics:inflight:${k}`);
        const acquired: string[] = [];
        const deadline = Date.now() + REDIS_INFLIGHT_MAX_WAIT_MS;
        try {
            for (const lockKey of lockKeys) {
                let locked = false;
                for (;;) {
                    const ok = await redisLockClient.set(lockKey, token, 'PX', REDIS_INFLIGHT_TTL_MS, 'NX');
                    if (ok !== null) {
                        acquired.push(lockKey);
                        locked = true;
                        break;
                    }
                    if (Date.now() >= deadline) break;
                    await new Promise<void>(resolve => setTimeout(resolve, REDIS_INFLIGHT_WAIT_MS));
                }
                if (!locked) {
                    await releaseCrossReplicaLocks(acquired, token);
                    return { ok: false };
                }
            }
            return { ok: true, locks: acquired, token };
        } catch {
            await releaseCrossReplicaLocks(acquired, token);
            return { ok: false };
        }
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
                if (!allowed?.has(input.origin)) {
                    return { admitted: false as const, response: refuse(403, allowed?.size
                        ? 'origin_not_allowed' : 'analytics_origins_unverified') };
                }
            }
            const source = sourceFromRow(environment.projectSource);
            if (!source.success) return invalidKey;
            const owner = sourceOwner(source.data);
            return { admitted: true as const, owner, accountId: source.data.createdByAccountId,
                partition: hostedPartition(owner, source.data.createdByAccountId, environment.id) };
        });
    }

    async function preflightHostedAnalytics(input: PublicRequest) {
        if (!store) return unavailable;
        if (!input.origin) return refuse(403, 'origin_not_allowed');
        // Browsers omit Authorization credentials on preflight. The public key travels in the URL.
        const admission = await admitPublic(input);
        return admission.admitted ? { status: 204, origin: input.origin, body: undefined } : admission.response;
    }

    async function ingestHostedAnalyticsEvents(input: EventRequest) {
        if (!store) return unavailable;
        const admission = await admitPublic(input);
        if (!admission.admitted) return admission.response;
        const response = await ingestAdmitted(input, admission.owner, admission.accountId, admission.partition, store);
        return { ...response, origin: input.origin };
    }

    async function ingestAdmitted(
        input: EventRequest, owner: ProjectSourceOwnerV1, accountId: string, partition: string,
        clickhouse: ReturnType<typeof createClickHouseAnalyticsStore>,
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
        const inflightKeys = uniqueEvents.map(event => `${partition}\0${event.id}`);
        // Serialize concurrent requests sharing any (partition, eventId) so only one charges HostedUsageBucket.
        for (;;) {
            const pending = inflightKeys.map(k => inFlightEvents.get(k)).filter((p): p is Promise<void> => p !== undefined);
            if (!pending.length) break;
            await Promise.all(pending);
        }
        let releaseInFlight!: () => void;
        const gate = new Promise<void>(resolve => { releaseInFlight = resolve; });
        for (const k of inflightKeys) inFlightEvents.set(k, gate);
        let crossReplicaLock: { locks: string[]; token: string } | undefined;
        try {
            const lock = await acquireCrossReplicaLocks(inflightKeys);
            if (!lock.ok) return lockUnavailable;
            crossReplicaLock = lock;
            let existing: ReadonlySet<string>;
            try {
                existing = await clickhouse.existingEventIds(partition, uniqueEvents.map(event => event.id));
            } catch {
                return storeUnavailable;
            }
            const events = uniqueEvents.filter(event => !existing.has(event.id));
            if (!events.length) return { status: 200, body: { ok: true, accepted: 0 } };
            const delta = events.length;
            const key: HostedUsageBucketKey = {
                ownerKind: owner.kind, ownerId: owner.kind === 'account' ? owner.accountId : owner.teamId,
                metric: 'analytics_events', period: formatUtcUsagePeriod(now),
            };
            const reservation = await inTx(async tx => {
                // The plan admits a batch against the entitlement. The bucket decides remaining monthly capacity.
                const allowance = await admitHostedAnalyticsEventsInTx(tx, owner.kind === 'account' ? owner.accountId : owner,
                    0, delta, env, now);
                if (!allowance.ok) {
                    return refuse(allowance.error === 'hosted_analytics_events_limit' ? 429 : 503,
                        allowance.error, { limit: allowance.limit, current: allowance.current });
                }
                const limit = allowance.allowance.kind === 'unlimited' ? Infinity
                    : allowance.allowance.kind === 'limited' ? allowance.allowance.value : 0;
                const reserved = await reserveHostedUsageBucketInTx(tx, { ...key, accountId, delta, limit, now });
                return reserved.ok ? undefined : refuse(429, 'hosted_analytics_events_limit', { limit: reserved.limit, current: reserved.used });
            }, usageTx);
            if (reservation) return reservation;

            const settlement = { ...key, accountId, now, reservedDelta: delta };
            let accepted: number;
            try {
                ({ accepted } = await clickhouse.ingest(partition, events));
            } catch {
                try {
                    await inTx(tx => releaseHostedUsageBucketInTx(tx, settlement), usageTx);
                } catch {
                    log({ module: 'hostedAnalytics', errorCode: 'hosted_analytics_usage_release_failed' });
                }
                return storeUnavailable;
            }
            // ClickHouse already persisted the events: retry transient settlement errors and NEVER release
            // the reservation after a durable write (reserved units remain counted against monthly capacity).
            let settled = false;
            for (let attempt = 0; attempt < 3; attempt++) {
                try {
                    await inTx(tx => settleHostedUsageBucketInTx(tx, { ...settlement, settledDelta: accepted }), usageTx);
                    settled = true;
                    break;
                } catch {
                    // Retry transient serialization / DB errors before surfacing 503.
                }
            }
            if (!settled) {
                log({ module: 'hostedAnalytics', errorCode: 'hosted_analytics_usage_settlement_failed' });
                return refuse(503, 'hosted_analytics_usage_settlement_failed');
            }
            return { status: 200, body: { ok: true, accepted } };
        } finally {
            if (crossReplicaLock?.locks.length) {
                await releaseCrossReplicaLocks(crossReplicaLock.locks, crossReplicaLock.token);
            }
            for (const k of inflightKeys) inFlightEvents.delete(k);
            releaseInFlight();
        }
    }

    async function queryHostedAnalytics(actorAccountId: string, authentication: DeploymentAuthentication,
        operation: string, value: unknown) {
        if (!store) return unavailable;
        const clickhouse = store;

        async function run<I extends Address>(
            schema: Schema<I>,
            execute: (input: I & { partition: string }, selected: LoadedEnvironment) => Promise<unknown>,
        ) {
            const parsed = schema.safeParse(value);
            if (!parsed.success) return refuse(400, 'invalid_analytics_query');
            const input = parsed.data;
            const loaded = await inReadSnapshot(tx => loadDeploymentEnvironmentForReadInTx(
                tx, actorAccountId, input.serverId, input.environmentId, authentication,
            ));
            if (!loaded.ok) return refuse(loaded.error === 'deployment_access_denied' ? 403 : 404, loaded.error);
            if (loaded.row.deletedAt !== null) return refuse(404, 'deployment_unavailable');
            // The owner's plan (Account or Team pool) decides whether Hosted Analytics is part of it at all: the same
            // admission ingest uses, asked for one event against an empty month, refuses only a zero allowance.
            const { owner } = loaded.admission;
            const included = await inReadSnapshot(tx => admitHostedAnalyticsEventsInTx(tx,
                owner.kind === 'account' ? owner.accountId : owner, 0, 1, env, new Date()));
            if (!included.ok && included.error === 'hosted_analytics_events_limit' && included.limit === 0) {
                return refuse(403, 'hosted_analytics_not_included');
            }
            if (operation === 'deleteActor' && !loaded.admission.canManage && !canEditDeploymentEnvironmentData(loaded.admission, loaded.row)) {
                return refuse(403, 'deployment_access_denied');
            }
            const partition = hostedPartition(loaded.admission.owner, loaded.admission.source.createdByAccountId, loaded.row.id);
            return { status: 200, body: { ok: true, result: await execute({ ...input, partition }, loaded) } };
        }

        try {
            switch (operation) {
                case 'trend': return await run(schemas.trend.input, input => clickhouse.queryTrend(input));
                case 'breakdown': return await run(schemas.breakdown.input, input => clickhouse.queryBreakdown(input));
                case 'retention': return await run(schemas.retention.input, input => clickhouse.queryRetention(input));
                case 'live': return await run(schemas.live.input, ({ partition }) => clickhouse.queryLive({ partition, until: Date.now() + 1 }));
                case 'names': return await run(schemas.names.input, input => clickhouse.listCatalog({ ...input, kind: 'names' }));
                case 'properties': return await run(schemas.properties.input, input => clickhouse.listCatalog({ ...input, kind: 'properties' }));
                case 'export': return await run(schemas.export.input, input => clickhouse.exportEvents(input));
                case 'deleteActor': return await run(schemas.deleteActor.input, ({ partition, actorId }) => clickhouse.deleteActor(partition, actorId));
                case 'funnel': return await run(funnelInput, async (input, loaded) => {
                    if (input.steps) return { definition: null, ...await clickhouse.queryFunnel({ ...input, steps: input.steps }) };
                    const [content] = await inReadSnapshot(tx => readPlainDeploymentContentsInTx(tx, actorAccountId, [{
                        owner: loaded.admission.owner, reference: loaded.row, access: 'read',
                        expectedStoredKind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1, open: readDeploymentEnvironmentArtifactV1,
                    }]));
                    if (!content.ok) throw new HostedAnalyticsQueryRefusal(content.error);
                    if (!content.content) throw new HostedAnalyticsQueryRefusal('deployment_content_unavailable');
                    const definition = content.content.telemetryFunnel ?? null;
                    const funnels = resolveDeploymentTelemetryFunnelsV1(definition);
                    const active = selectFunnel(funnels, input.funnelId);
                    if (!active && input.funnelId !== undefined) throw new HostedAnalyticsQueryRefusal('funnel_not_found');
                    return active
                        ? { definition, activeFunnelId: active.id, funnels, ...await clickhouse.queryFunnel({ ...input, steps: active.steps }) }
                        : { definition, funnels, steps: [] };
                });
                default: return refuse(400, 'invalid_analytics_query');
            }
        } catch (error) {
            if (error instanceof HostedAnalyticsQueryRefusal) return refuse(404, error.code);
            return storeUnavailable;
        }
    }

    return { preflightHostedAnalytics, ingestHostedAnalyticsEvents, queryHostedAnalytics };
}

class HostedAnalyticsQueryRefusal extends Error {
    constructor(readonly code: string) {
        super(code);
    }
}
