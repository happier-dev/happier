import { createHash, randomUUID } from 'node:crypto';
import { readDeploymentEnvironmentArtifactV1 } from '@happier-dev/deployments';
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1 } from '@happier-dev/protocol/artifacts/deploymentArtifactKindsV1';
import { DeploymentEventsPublicKeyV1Schema } from '@happier-dev/protocol/deployments/deploymentTelemetryV1';
import { HostedAnalyticsFunnelReadInputV1Schema } from '@happier-dev/protocol/deployments/telemetryAnalyticsV1';
import { resolveAnalyticsRetentionDays } from '@happier-dev/protocol/plugins/data/daemonDatabaseLimitsV1';
import { HAPPIER_CLOUD_PLANS_CATALOG_V1 } from '@happier-dev/protocol/plans/happierCloudPlansCatalog';
import type { ProjectSourceOwnerV1 } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { createAnalyticsEventNormalizer, createAnalyticsIngressBudget, createClickHouseAnalyticsStore,
    parseAnalyticsIngestBatch, resolveDeploymentTelemetryFunnelsV1, selectFunnel,
    TELEMETRY_ANALYTICS_SCHEMAS_V1 as schemas } from '@happier-dev/plugins-telemetry/analytics';
import { requiresHappierCloudTerms } from '@/app/legal/termsAcceptance';
import { admitHostedAnalyticsEventsInTx, formatUtcUsagePeriod, type HostedUsageBucketKey } from '@/app/plans/accountPlanEntitlement';
import { acquireAccountSessionOwnerMetadataFenceInTx } from '@/app/encryption/accountSessionOwnerMetadataFence';
import { resolveLimitTable } from '@/app/plans/accountLimits';
import { releaseSettledHostedUsageBucketInTx, reserveHostedUsageBucketInTx } from '@/app/plans/hostedUsageBucket';
import { sourceFromRow, sourceOwner } from '@/app/projects/sources/projectSourceService';
import { inReadSnapshot, inTx, type Tx } from '@/storage/inTx';
import { log } from '@/utils/logging/log';
import { canEditDeploymentEnvironmentData, type DeploymentAuthentication } from './deploymentAdmission';
import { loadDeploymentEnvironmentForReadInTx, lockDeploymentEnvironmentInTx } from './deploymentEnvironmentService';
import { readDeploymentDomainAnalyticsOrigins } from './deploymentReadService';
import { readPlainDeploymentContentsInTx } from './deploymentStoredContent';

const unavailable = refuse(503, 'hosted_analytics_not_configured');
const storeUnavailable = refuse(503, 'analytics_store_unavailable');
const usageTx = { transactionClass: 'hostedAnalyticsUsage' } as const;
const hostedInsertTimeoutMs = 30_000;
const environmentErasurePrefix = 'hosted-analytics.environment-erasure.v1:';

function refuse(status: number, code: string, detail?: Readonly<Record<string, unknown>>) {
    return { status, body: { ok: false as const, code, ...detail } };
}

function hostedPartition(owner: ProjectSourceOwnerV1, sourceCreatorAccountId: string, environmentId: string) {
    // Team Sources retain their creator Account as the storage namespace. Team membership never changes it.
    const accountId = owner.kind === 'account' ? owner.accountId : sourceCreatorAccountId;
    return `hosted:${accountId}:${environmentId}`;
}

const inFlightPrefix = (accountId: string, environmentId?: string) =>
    `hosted-analytics.inflight.v1:${accountId}:${environmentId ? `${environmentId}:` : ''}`;

const preparedInsertPrefix = 'prepared:';
const insertClaimSuperseded = new Error('Hosted Analytics event claim superseded');

async function revokePreparedInsertsAndReadSubmitted(prefix: string) {
    return inTx(async tx => {
        const key = { startsWith: prefix };
        // Retirement already closed admission. Deleting a prepared claim prevents its promotion to a write.
        await tx.simpleCache.deleteMany({ where: { key, value: { startsWith: preparedInsertPrefix } } });
        const submitted = await tx.simpleCache.findMany({ where: { key }, select: { value: true } });
        return submitted.map(({ value }) => {
            const bounded = /^(\d+):([a-f0-9-]{36})$/u.exec(value);
            return bounded ? { queryId: bounded[2]!, writeBefore: Number(bounded[1]) } : { queryId: value };
        });
    }, usageTx);
}

/** Account retirement and Environment removal consume this admitted-write custody before external erasure. */
export async function eraseHostedAnalyticsForAccount(accountId: string, env: NodeJS.ProcessEnv): Promise<boolean> {
    const submitted = await revokePreparedInsertsAndReadSubmitted(inFlightPrefix(accountId));
    const url = env.HAPPIER_HOSTED_ANALYTICS_CLICKHOUSE_URL?.trim();
    if (!url) return submitted.length === 0 && !requiresHappierCloudTerms(env);
    const clickhouse = createClickHouseAnalyticsStore({ url });
    if (!await clickhouse.hasQuiescentInserts(submitted)) return false;
    await clickhouse.clearAccount(accountId);
    await inTx(tx => tx.simpleCache.deleteMany({ where: { key: { startsWith: inFlightPrefix(accountId) } } }), usageTx);
    return true;
}

/** Record the exact partition with the Environment tombstone; ClickHouse is touched after commit. */
export async function recordHostedAnalyticsEnvironmentErasureInTx(tx: Tx, input: Readonly<{
    environmentId: string; source: ProjectSourceOwnerV1; sourceCreatorAccountId: string;
}>, env: NodeJS.ProcessEnv): Promise<void> {
    const url = env.HAPPIER_HOSTED_ANALYTICS_CLICKHOUSE_URL?.trim();
    if (!url && !requiresHappierCloudTerms(env)) return;
    await tx.simpleCache.create({ data: {
        key: `${environmentErasurePrefix}${input.environmentId}`,
        value: hostedPartition(input.source, input.sourceCreatorAccountId, input.environmentId),
    } });
}

/** A committed tombstone closes admission; retries and the existing retention sweep finish the external delete. */
export async function finishHostedAnalyticsEnvironmentErasure(environmentId: string, env: NodeJS.ProcessEnv): Promise<boolean> {
    try {
        const marker = await inReadSnapshot(tx => tx.simpleCache.findUnique({
            where: { key: `${environmentErasurePrefix}${environmentId}` }, select: { key: true, value: true },
        }), { singleStatementRead: true });
        if (!marker) return true;
        const inFlightPrefixForPartition = `hosted-analytics.inflight.v1:${marker.value.slice('hosted:'.length)}:`;
        const submitted = await revokePreparedInsertsAndReadSubmitted(inFlightPrefixForPartition);
        const url = env.HAPPIER_HOSTED_ANALYTICS_CLICKHOUSE_URL?.trim();
        if (url) {
            const clickhouse = createClickHouseAnalyticsStore({ url });
            if (!await clickhouse.hasQuiescentInserts(submitted)) return false;
            await clickhouse.clear(marker.value);
        } else if (submitted.length || requiresHappierCloudTerms(env)) {
            return false;
        }
        await inTx(async tx => {
            await tx.simpleCache.deleteMany({ where: { key: { startsWith: inFlightPrefixForPartition } } });
            await tx.simpleCache.deleteMany({ where: { key: marker.key } });
        }, usageTx);
        return true;
    } catch {
        log({ module: 'hostedAnalytics', errorCode: 'hosted_analytics_environment_erasure_retry_failed' });
        return false;
    }
}

export async function finishPendingHostedAnalyticsEnvironmentErasures(env: NodeJS.ProcessEnv): Promise<void> {
    const markers = await inReadSnapshot(tx => tx.simpleCache.findMany({
        where: { key: { startsWith: environmentErasurePrefix } }, select: { key: true },
    }));
    for (const marker of markers) {
        await finishHostedAnalyticsEnvironmentErasure(marker.key.slice(environmentErasurePrefix.length), env);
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
type LoadedEnvironment = Extract<Awaited<ReturnType<typeof loadDeploymentEnvironmentForReadInTx>>, { ok: true }>;

/** Owns hosted event admission, metering and the conversion from Environment authority to a storage partition. */
export function createHostedAnalyticsService(env: NodeJS.ProcessEnv) {
    const url = env.HAPPIER_HOSTED_ANALYTICS_CLICKHOUSE_URL?.trim();
    const table = resolveLimitTable(env);
    const retentionDays = table.ok && table.plans.size > 0
        ? HAPPIER_CLOUD_PLANS_CATALOG_V1.analytics.pro.retentionDays
        : resolveAnalyticsRetentionDays(env.HAPPIER_ANALYTICS_RETENTION_DAYS);
    const store = url ? createClickHouseAnalyticsStore({
        url, retentionDays, ingestTimeoutMs: hostedInsertTimeoutMs,
    }) : undefined;
    const budget = createAnalyticsIngressBudget(env, { enforceMonthlyQuota: false });
    const visitorSaltSecret = env.HAPPIER_ANALYTICS_VISITOR_SALT_SECRET?.trim() || undefined;
    const ingestionConfigured = visitorSaltSecret !== undefined || !requiresHappierCloudTerms(env);
    const normalizeEvents = createAnalyticsEventNormalizer({ visitorSaltSecret });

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
                partitionAccountId: owner.kind === 'account' ? owner.accountId : source.data.createdByAccountId,
                environmentId: environment.id,
                partition: hostedPartition(owner, source.data.createdByAccountId, environment.id) };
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
        const response = await ingestAdmitted(input, admission.owner, admission.accountId,
            admission.partitionAccountId, admission.environmentId, admission.partition, store);
        return { ...response, origin: input.origin };
    }

    async function ingestAdmitted(
        input: EventRequest, owner: ProjectSourceOwnerV1, accountId: string, partitionAccountId: string,
        environmentId: string, partition: string,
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
        const key: HostedUsageBucketKey = {
            ownerKind: owner.kind, ownerId: owner.kind === 'account' ? owner.accountId : owner.teamId,
            metric: 'analytics_events', period: formatUtcUsagePeriod(now),
        };
        const queryId = randomUUID();
        const prefix = inFlightPrefix(partitionAccountId, environmentId);
        const prepared = `${preparedInsertPrefix}${queryId}`;
        const claims = uniqueEvents.map(event => ({
            event,
            key: `${prefix}event:${createHash('sha256').update(event.id).digest('hex')}`,
        }));
        const claimKeys = claims.map(claim => claim.key);
        const unavailableClaim = await inTx(async tx => {
            // The Account fence orders this admission before retirement on every replica.
            await acquireAccountSessionOwnerMetadataFenceInTx(tx, partitionAccountId, 'content');
            const active = await tx.account.findUnique({ where: { id: partitionAccountId }, select: { status: true } });
            if (active?.status !== 'active') return refuse(403, 'account_inactive');
            await lockDeploymentEnvironmentInTx(tx, environmentId);
            const environment = await tx.deploymentEnvironment.findUnique({ where: { id: environmentId },
                select: { deletedAt: true } });
            if (!environment || environment.deletedAt) return refuse(404, 'deployment_unavailable');
            const submitted = await tx.simpleCache.findFirst({
                where: { key: { in: claimKeys }, NOT: { value: { startsWith: preparedInsertPrefix } } },
                select: { key: true },
            });
            if (submitted) return storeUnavailable;
            // A retry can take over a prepared claim. Only the owner that promotes it can charge or insert.
            await tx.simpleCache.deleteMany({
                where: { key: { in: claimKeys }, value: { startsWith: preparedInsertPrefix } },
            });
            await tx.simpleCache.createMany({ data: claimKeys.map(key => ({ key, value: prepared })) });
            return undefined;
        }, usageTx);
        if (unavailableClaim) return unavailableClaim;

        let submitted: string | undefined;
        let writeCompleted = false;
        try {
            let existing: ReadonlySet<string>;
            try {
                existing = await clickhouse.existingEventIds(partition, uniqueEvents.map(event => event.id));
            } catch {
                return storeUnavailable;
            }
            const fresh = claims.filter(claim => !existing.has(claim.event.id));
            if (!fresh.length) return { status: 200, body: { ok: true, accepted: 0 } };
            const delta = fresh.length;
            const freshKeys = fresh.map(claim => claim.key);
            const writeBefore = Math.ceil((Date.now() + hostedInsertTimeoutMs) / 1000);
            const submission = `${writeBefore}:${queryId}`;
            const charged = await inTx(async tx => {
                await lockDeploymentEnvironmentInTx(tx, environmentId);
                // The bucket atomically settles the delta in the same commit that authorizes the insert.
                const allowance = await admitHostedAnalyticsEventsInTx(tx, owner.kind === 'account' ? owner.accountId : owner,
                    0, delta, env, now);
                if (!allowance.ok) {
                    return refuse(allowance.error === 'hosted_analytics_events_limit' ? 429 : 503,
                        allowance.error, { limit: allowance.limit, current: allowance.current });
                }
                const limit = allowance.allowance.kind === 'unlimited' ? Infinity
                    : allowance.allowance.kind === 'limited' ? allowance.allowance.value : 0;
                const settled = await reserveHostedUsageBucketInTx(tx, {
                    ...key, accountId, delta, limit, now, settleImmediately: true,
                });
                if (!settled.ok) return refuse(429, 'hosted_analytics_events_limit', { limit: settled.limit, current: settled.used });
                const promoted = await tx.simpleCache.updateMany({
                    where: { key: { in: freshKeys }, value: prepared }, data: { value: submission },
                });
                if (promoted.count !== freshKeys.length) throw insertClaimSuperseded;
                return undefined;
            }, usageTx).catch(error => {
                if (error === insertClaimSuperseded) return storeUnavailable;
                throw error;
            });
            if (charged) return charged;
            submitted = submission;

            let accepted: number;
            try {
                ({ accepted } = await clickhouse.ingest(partition, fresh.map(claim => claim.event), queryId, writeBefore));
                writeCompleted = true;
            } catch {
                try {
                    await inTx(async tx => {
                        await releaseSettledHostedUsageBucketInTx(tx, { ...key, accountId, delta, now });
                        // Allow another attempt after refund while retaining the uncertain query for erasure.
                        const released = await tx.simpleCache.deleteMany({ where: { key: { in: freshKeys }, value: submission } });
                        if (released.count) {
                            await tx.simpleCache.create({ data: { key: `${prefix}${queryId}`, value: submission } });
                        }
                    }, usageTx);
                } catch {
                    log({ module: 'hostedAnalytics', errorCode: 'hosted_analytics_usage_release_failed' });
                }
                return storeUnavailable;
            }
            if (accepted < delta) {
                try {
                    await inTx(tx => releaseSettledHostedUsageBucketInTx(tx, { ...key, accountId, delta: delta - accepted, now }), usageTx);
                } catch {
                    log({ module: 'hostedAnalytics', errorCode: 'hosted_analytics_usage_release_failed' });
                }
            }
            return { status: 200, body: { ok: true, accepted } };
        } finally {
            try {
                await inTx(tx => tx.simpleCache.deleteMany({
                    where: { key: { in: claimKeys }, value: { in: writeCompleted && submitted ? [prepared, submitted] : [prepared] } },
                }), usageTx);
            } catch {
                log({ module: 'hostedAnalytics', errorCode: 'hosted_analytics_inflight_release_failed' });
            }
        }
    }

    async function queryHostedAnalytics(actorAccountId: string, authentication: DeploymentAuthentication,
        operation: string, value: unknown, signal?: AbortSignal) {
        if (!store) return unavailable;
        const clickhouse = store;

        async function runWithSnapshot<I extends Address, S>(
            schema: Schema<I>,
            readInSnapshot: ((tx: Tx, input: I, selected: LoadedEnvironment) => Promise<S>) | undefined,
            execute: (input: I & { partition: string }, selected: LoadedEnvironment, snapshotData: S) => Promise<unknown>,
        ) {
            const parsed = schema.safeParse(value);
            if (!parsed.success) return refuse(400, 'invalid_analytics_query');
            const input = parsed.data;
            const admitted = await inReadSnapshot(async tx => {
                const loaded = await loadDeploymentEnvironmentForReadInTx(
                    tx, actorAccountId, input.serverId, input.environmentId, authentication,
                );
                if (!loaded.ok) {
                    return { ok: false as const, response: refuse(loaded.error === 'deployment_access_denied' ? 403 : 404, loaded.error) };
                }
                if (loaded.row.deletedAt !== null) {
                    return { ok: false as const, response: refuse(404, 'deployment_unavailable') };
                }
                // The owner's plan (Account or Team pool) decides read eligibility through the same admission as ingest,
                // asked for one event against an empty month. Preserve configuration and owner refusals.
                const { owner } = loaded.admission;
                const included = await admitHostedAnalyticsEventsInTx(tx,
                    owner.kind === 'account' ? owner.accountId : owner, 0, 1, env, new Date());
                if (!included.ok) {
                    return { ok: false as const, response: included.error === 'hosted_analytics_events_limit' && included.limit === 0
                        ? refuse(403, 'hosted_analytics_not_included')
                        : refuse(included.error === 'hosted_analytics_events_limit' ? 429 : 503, included.error,
                            { limit: included.limit, current: included.current }) };
                }
                if (operation === 'deleteActor' && !loaded.admission.canManage && !canEditDeploymentEnvironmentData(loaded.admission, loaded.row)) {
                    return { ok: false as const, response: refuse(403, 'deployment_access_denied') };
                }
                const snapshotData = readInSnapshot ? await readInSnapshot(tx, input, loaded) : (undefined as S);
                return { ok: true as const, loaded, snapshotData };
            });
            if (!admitted.ok) return admitted.response;
            const { loaded, snapshotData } = admitted;
            const partition = hostedPartition(loaded.admission.owner, loaded.admission.source.createdByAccountId, loaded.row.id);
            return { status: 200, body: { ok: true, result: await execute({ ...input, partition }, loaded, snapshotData) } };
        }

        const run = <I extends Address>(
            schema: Schema<I>,
            execute: (input: I & { partition: string }, selected: LoadedEnvironment) => Promise<unknown>,
        ) => runWithSnapshot(schema, undefined, execute);

        try {
            switch (operation) {
                case 'trend': return await run(schemas.trend.input, input => clickhouse.queryTrend({ ...input, signal }));
                case 'breakdown': return await run(schemas.breakdown.input, input => clickhouse.queryBreakdown({ ...input, signal }));
                case 'retention': return await run(schemas.retention.input, input => clickhouse.queryRetention({ ...input, signal }));
                case 'live': return await run(schemas.live.input, ({ partition }) => clickhouse.queryLive({ partition, until: Date.now() + 1 }));
                case 'names': return await run(schemas.names.input, input => clickhouse.listCatalog({ ...input, kind: 'names' }));
                case 'properties': return await run(schemas.properties.input, input => clickhouse.listCatalog({ ...input, kind: 'properties' }));
                case 'export': return await run(schemas.export.input, input => clickhouse.exportEvents(input));
                case 'deleteActor': return await run(schemas.deleteActor.input, ({ partition, actorId }) => clickhouse.deleteActor(partition, actorId));
                case 'funnel': return await runWithSnapshot(
                    HostedAnalyticsFunnelReadInputV1Schema,
                    async (tx, input, loaded) => {
                        if (input.steps) return undefined;
                        const [content] = await readPlainDeploymentContentsInTx(tx, actorAccountId, [{
                            owner: loaded.admission.owner, reference: loaded.row, access: 'read',
                            expectedStoredKind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1, open: readDeploymentEnvironmentArtifactV1,
                        }]);
                        return content;
                    },
                    async (input, _loaded, storedContent) => {
                        if (input.steps) return { definition: null, ...await clickhouse.queryFunnel({ ...input, steps: input.steps, signal }) };
                        if (!storedContent || !storedContent.ok) {
                            throw new HostedAnalyticsQueryRefusal(storedContent ? storedContent.error : 'deployment_content_unavailable');
                        }
                        if (!storedContent.content) throw new HostedAnalyticsQueryRefusal('deployment_content_unavailable');
                        const definition = storedContent.content.telemetryFunnel ?? null;
                        const funnels = resolveDeploymentTelemetryFunnelsV1(definition);
                        const active = selectFunnel(funnels, input.funnelId);
                        if (!active && input.funnelId !== undefined) throw new HostedAnalyticsQueryRefusal('funnel_not_found');
                        return active
                            ? { definition, activeFunnelId: active.id, funnels, ...await clickhouse.queryFunnel({ ...input, steps: active.steps, signal }) }
                            : { definition, funnels, steps: [] };
                    },
                );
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
