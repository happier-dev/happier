import { createHash, randomUUID } from 'node:crypto';
import { readDeploymentEnvironmentArtifactV1 } from '@happier-dev/deployments';
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1 } from '@happier-dev/protocol/artifacts/deploymentArtifactKindsV1';
import type { DeploymentEnvironmentInsightsV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import type { DeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/deployments/deploymentHeadersV1';
import { DeploymentEventsPublicKeyV1Schema } from '@happier-dev/protocol/deployments/deploymentTelemetryV1';
import { HostedAnalyticsFunnelReadInputV1Schema, HostedAnalyticsOverviewInputV1Schema } from '@happier-dev/protocol/deployments/telemetryAnalyticsV1';
import { resolveAnalyticsRetentionDays } from '@happier-dev/protocol/plugins/data/daemonDatabaseLimitsV1';
import { HAPPIER_CLOUD_PLANS_CATALOG_V1 } from '@happier-dev/protocol/plans/happierCloudPlansCatalog';
import type { ProjectSourceOwnerV1 } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { readAnalyticsOverview, createAnalyticsEventNormalizer, createAnalyticsIngressBudget, createClickHouseAnalyticsStore,
    parseAnalyticsIngestBatch, resolveDeploymentTelemetryFunnelsV1, selectFunnel,
    TELEMETRY_ANALYTICS_SCHEMAS_V1 as schemas } from '@happier-dev/plugins-telemetry/analytics';
import { requiresHappierCloudTerms } from '@/app/legal/termsAcceptance';
import { readHostedAnalyticsIngestConfiguration } from './hostedAnalyticsConfiguration';
import { admitHostedAnalyticsEventsInTx, formatUtcUsagePeriod, type HostedUsageBucketKey } from '@/app/plans/accountPlanEntitlement';
import { acquireAccountSessionOwnerMetadataFenceInTx } from '@/app/encryption/accountSessionOwnerMetadataFence';
import { releaseSettledHostedUsageBucketInTx, reserveHostedUsageBucketInTx } from '@/app/plans/hostedUsageBucket';
import { sourceFromRow, sourceOwner } from '@/app/projects/sources/projectSourceService';
import { db, getDbProviderFromEnv } from '@/storage/db';
import { inReadSnapshot, inTx, type Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { storageSql } from '@/storage/storageSql';
import { log } from '@/utils/logging/log';
import { canEditDeploymentEnvironmentData, type DeploymentAuthentication } from './deploymentAdmission';
import { lockDeploymentEnvironmentInTx } from './deploymentEnvironmentService';
import { readDeploymentDomainAnalyticsOrigins } from './deploymentReadService';
import { readPlainDeploymentContentsInTx } from './deploymentStoredContent';
import {
    createHostedAnalyticsPartitionReads,
    hostedAnalyticsInFlightPrefix,
    hostedAnalyticsIngestEpochKey,
    hostedAnalyticsPartition,
    hostedAnalyticsQuiescencePrefix,
} from './hostedAnalyticsPartitionReads';
import { admitHostedAnalyticsReadInTx } from './hostedAnalyticsReadAdmission';
import { readHostedAnalyticsInclusionInTx } from './hostedAnalyticsAdmission';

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

function submittedClaimValue(submission: string, owner?: ChargeOwner): string {
    return owner ? `${submission}:${owner.ownerKind}:${owner.ownerId}` : submission;
}

function readSubmittedClaim(value: string): { submission: string; owner?: ChargeOwner } {
    const encoded = /^(\d+:[a-f0-9-]{36}):(account|team):(.+)$/u.exec(value);
    if (!encoded) return { submission: value };
    const [, submission, kind, ownerId] = encoded;
    return { submission: submission!, owner: { ownerKind: kind === 'team' ? 'team' : 'account', ownerId: ownerId! } };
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

async function readSubmittedInserts(quiescencePrefix: string) {
    const submitted = await db.simpleCache.findMany({
        where: { key: { startsWith: quiescencePrefix } },
        select: { value: true },
    });
    return submitted.map(({ value }) => submittedInsert(value));
}

export type HostedAnalyticsEnvironmentScope = Readonly<{ projectSourceId: string; id: string }>;

/** Account retirement and Environment removal both consume admitted write custody before clearing a partition. */
function createHostedAnalyticsPartitionEraser(env: NodeJS.ProcessEnv) {
    const { url, visitorSaltSecret } = readHostedAnalyticsIngestConfiguration(env);
    const store = url ? createClickHouseAnalyticsStore({ url }) : undefined;
    return async (partition: string, markerKey?: string): Promise<boolean> => {
        const inflightPrefix = hostedAnalyticsInFlightPrefix(partition);
        const quiescencePrefix = hostedAnalyticsQuiescencePrefix(partition);
        const epochKey = hostedAnalyticsIngestEpochKey(partition);
        const submitted = await readSubmittedInserts(quiescencePrefix);
        if (store) {
            if (!await store.hasQuiescentInserts(submitted)) return false;
            await store.clear(partition);
        } else if (submitted.length || visitorSaltSecret || requiresHappierCloudTerms(env)) {
            return false;
        }
        await inTx(async tx => {
            await tx.simpleCache.deleteMany({
                where: {
                    OR: [
                        { key: { startsWith: inflightPrefix } },
                        { key: { startsWith: quiescencePrefix } },
                        { key: epochKey },
                        ...(markerKey ? [{ key: markerKey }] : []),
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
    if (!url && !visitorSaltSecret && !requiresHappierCloudTerms(env)) return;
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
        return await createHostedAnalyticsPartitionEraser(env)(marker.value, marker.key);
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
            await erasePartition(marker.value, marker.key);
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
    const normalizeEvents = createAnalyticsEventNormalizer({ visitorSaltSecret });

    function publishCommittedChange(environmentId: string): void {
        try { publishChange?.(environmentId); }
        catch { log({ module: 'hostedAnalytics', errorCode: 'hosted_analytics_watch_publish_failed' }); }
    }

    async function admitPublic(input: PublicRequest, options?: Readonly<{ readIngestEpoch?: boolean }>) {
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
            const partition = hostedAnalyticsPartition(source.data.id, environment.id);
            const observedEpoch = options?.readIngestEpoch
                ? (await tx.simpleCache.findUnique({
                    where: { key: hostedAnalyticsIngestEpochKey(partition) },
                    select: { value: true },
                }))?.value ?? null
                : null;
            return { admitted: true as const, owner: sourceOwner(source.data), environmentId: environment.id, partition, observedEpoch };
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
        const admission = await admitPublic(input, { readIngestEpoch: true });
        if (!admission.admitted) return admission.response;
        const response = await ingestAdmitted(
            input, admission.owner, admission.environmentId, admission.partition, admission.observedEpoch, store,
        );
        return { ...response, origin: input.origin };
    }

    async function ingestAdmitted(
        input: EventRequest, owner: ProjectSourceOwnerV1, environmentId: string, partition: string,
        observedEpoch: string | null,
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
        const prefix = hostedAnalyticsInFlightPrefix(partition);
        const quiescencePrefix = hostedAnalyticsQuiescencePrefix(partition);
        const epochKey = hostedAnalyticsIngestEpochKey(partition);
        const claims = uniqueEvents.map(event => ({
            event,
            key: `${prefix}event:${createHash('sha256').update(event.id).digest('hex')}`,
        }));

        let existing: ReadonlySet<string>;
        try {
            existing = await clickhouse.existingEventIds(partition, uniqueEvents.map(event => event.id));
        } catch {
            return storeUnavailable;
        }
        const duplicateKeys = claims.filter(claim => existing.has(claim.event.id)).map(claim => claim.key);
        const fresh = claims.filter(claim => !existing.has(claim.event.id));
        if (!fresh.length) {
            if (duplicateKeys.length) {
                try {
                    for (const keyChunk of portableQueryChunks({ values: duplicateKeys, bindingsPerValue: 1, fixedBindings: 1 })) {
                        await db.simpleCache.deleteMany({ where: { key: { in: [...keyChunk] } } });
                    }
                } catch {
                    log({ module: 'hostedAnalytics', errorCode: 'hosted_analytics_inflight_release_failed' });
                }
            }
            return { status: 200, body: { ok: true, accepted: 0 } };
        }

        const delta = fresh.length;
        const freshKeys = fresh.map(claim => claim.key);
        const queryId = randomUUID();
        const batchKey = `${quiescencePrefix}batch:${queryId}`;

        async function lockActivePartition(tx: Tx) {
            if (owner.kind === 'account') {
                // The Account fence orders personal writes before Account retirement on every replica.
                await acquireAccountSessionOwnerMetadataFenceInTx(tx, owner.accountId, 'content');
                const active = await tx.account.findUnique({ where: { id: owner.accountId }, select: { status: true } });
                if (active?.status !== 'active') return refuse(403, 'account_inactive');
            }
            await lockDeploymentEnvironmentInTx(tx, environmentId);
            const environment = await tx.deploymentEnvironment.findUnique({ where: { id: environmentId },
                select: { deletedAt: true } });
            if (!environment || environment.deletedAt) return refuse(404, 'deployment_unavailable');
            return undefined;
        }

        type ClaimOutcome =
            | Readonly<{ kind: 'admitted'; submission: string; writeBefore: number; prepaidClaims: ReadonlyMap<string, Readonly<{ key: string; value: string; createdAt: Date }>> }>
            | Readonly<{ kind: 'waiting'; waiting: ReadonlySet<string>; observedEpoch: string | null }>
            | Readonly<{ kind: 'refused'; response: ReturnType<typeof refuse> }>;

        const claimAndCharge = (expectedEpoch: string | null, quiescent?: ReadonlySet<string>): Promise<ClaimOutcome> => inTx(async tx => {
            const refusal = await lockActivePartition(tx);
            if (refusal) return { kind: 'refused', response: refusal } as const;

            const lookupKeys = [...freshKeys, epochKey];
            const previousRows: Array<{ key: string; value: string; createdAt: Date }> = [];
            for (const keyChunk of portableQueryChunks({ values: lookupKeys, bindingsPerValue: 1, fixedBindings: 1 })) {
                previousRows.push(...await tx.simpleCache.findMany({
                    where: { key: { in: [...keyChunk] } },
                    select: { key: true, value: true, createdAt: true },
                }));
            }
            let currentEpoch: string | null = null;
            const previousClaims: Array<{ key: string; value: string; createdAt: Date }> = [];
            for (const row of previousRows) {
                if (row.key === epochKey) currentEpoch = row.value;
                else previousClaims.push(row);
            }

            const waiting = new Set(previousClaims.flatMap(({ value }) =>
                quiescent?.has(value) ? [] : [value]));
            if (waiting.size) return { kind: 'waiting', waiting, observedEpoch: currentEpoch } as const;

            if (currentEpoch !== expectedEpoch) {
                return { kind: 'refused', response: storeUnavailable } as const;
            }

            // Keep each quiescent claim's owner and creation period across replays.
            const prepaidClaims = new Map(previousClaims.filter(({ value }) => quiescent?.has(value))
                .map(claim => [claim.key, claim] as const));
            const newChargeKeys = freshKeys.filter(claimKey => !prepaidClaims.has(claimKey));

            const attemptWriteBefore = Math.ceil((Date.now() + hostedInsertTimeoutMs) / 1000);
            const attemptSubmission = `${attemptWriteBefore}:${queryId}`;

            // The bucket atomically settles the delta for newly claimed events in the same commit that authorizes the insert.
            if (newChargeKeys.length) {
                const allowance = await admitHostedAnalyticsEventsInTx(tx, owner.kind === 'account' ? owner.accountId : owner,
                    0, newChargeKeys.length, env, now);
                if (!allowance.ok) {
                    return {
                        kind: 'refused',
                        response: refuse(allowance.error === 'hosted_analytics_events_limit' ? 429 : 503,
                            allowance.error, { limit: allowance.limit, current: allowance.current }),
                    } as const;
                }
                const limit = allowance.allowance.kind === 'unlimited' ? Infinity
                    : allowance.allowance.kind === 'limited' ? allowance.allowance.value : 0;
                const settled = await reserveHostedUsageBucketInTx(tx, {
                    ...key, delta: newChargeKeys.length, limit, now, settleImmediately: true,
                });
                if (!settled.ok) {
                    return {
                        kind: 'refused',
                        response: refuse(429, 'hosted_analytics_events_limit', { limit: settled.limit, current: settled.used }),
                    } as const;
                }
            }

            const newClaimValue = submittedClaimValue(attemptSubmission, key);
            const rowsToInsert = [
                ...newChargeKeys.map(claimKey => ({ key: claimKey, value: newClaimValue, createdAt: now })),
                { key: batchKey, value: attemptSubmission, createdAt: now },
                ...(currentEpoch === null ? [{ key: epochKey, value: queryId, createdAt: now }] : []),
            ];
            const inserted = await insertSimpleCacheIfAbsentInTx(tx, rowsToInsert);
            if (inserted !== rowsToInsert.length) {
                throw insertClaimSuperseded;
            }

            if (prepaidClaims.size) {
                const nextValueOf = (value: string) => submittedClaimValue(attemptSubmission, readSubmittedClaim(value).owner);
                const recoveredGroups = groupClaimKeys([...prepaidClaims.keys()], claimKey => nextValueOf(prepaidClaims.get(claimKey)!.value));
                let promotedCount = 0;
                for (const [value, claimKeys] of recoveredGroups) {
                    const previousGroups = groupClaimKeys(claimKeys, claimKey => prepaidClaims.get(claimKey)!.value);
                    const clauses = [...previousGroups].flatMap(([previous, keys]) =>
                        [...portableQueryChunks({ values: keys, bindingsPerValue: 1, fixedBindings: 4 })]
                            .map(chunk => ({ keys: chunk, value: previous })));
                    for (const batch of portableQueryChunks({ values: clauses,
                        bindingsPerValue: entry => entry.keys.length + 1, fixedBindings: 3 })) {
                        const promoted = await tx.simpleCache.updateMany({
                            where: { OR: batch.map(entry => ({ key: { in: [...entry.keys] }, value: entry.value })) },
                            data: { value },
                        });
                        promotedCount += promoted.count;
                    }
                }
                if (promotedCount !== prepaidClaims.size) {
                    throw insertClaimSuperseded;
                }
            }

            if (currentEpoch !== null) {
                await tx.simpleCache.update({
                    where: { key: epochKey },
                    data: { value: queryId },
                });
            }

            return { kind: 'admitted', submission: attemptSubmission, writeBefore: attemptWriteBefore, prepaidClaims } as const;
        }, usageTx).catch(error => {
            if (error === insertClaimSuperseded) return { kind: 'refused', response: storeUnavailable } as const;
            throw error;
        });

        let admission = await claimAndCharge(observedEpoch);
        if (admission.kind === 'waiting') {
            const waiting = admission.waiting;
            try {
                const submissions = new Set([...waiting].map(value => readSubmittedClaim(value).submission));
                if (!await clickhouse.hasQuiescentInserts([...submissions].map(submittedInsert))) return storeUnavailable;
            } catch {
                return storeUnavailable;
            }
            admission = await claimAndCharge(admission.observedEpoch, waiting);
        }
        if (admission.kind === 'refused') return admission.response;
        if (admission.kind !== 'admitted') return storeUnavailable;

        const { submission, writeBefore, prepaidClaims } = admission;
        const ownerOf = (claimKey: string): ChargeOwner | undefined => {
            const original = prepaidClaims.get(claimKey);
            return original ? readSubmittedClaim(original.value).owner : key;
        };
        const valueOf = (claimKey: string) => claimKey === batchKey ? submission : submittedClaimValue(submission, ownerOf(claimKey));
        const periodOf = (claimKey: string) => {
            const original = prepaidClaims.get(claimKey);
            return original ? formatUtcUsagePeriod(original.createdAt) : key.period;
        };
        const cleanupSubmissionKeys: string[] = [];
        try {
            const refund = async (chargeKeys: string[]) => {
                if (!chargeKeys.length) return;
                await inTx(async tx => {
                    await lockDeploymentEnvironmentInTx(tx, environmentId);
                    // A late completion may refund only claims it still owns.
                    for (const [value, claims] of groupClaimKeys(chargeKeys, valueOf)) {
                        const chargeOwner = readSubmittedClaim(value).owner;
                        if (!chargeOwner) {
                            // A pre-upgrade claim proves prepayment but carries no proof of who paid.
                            // Retain it until a row confirms, so a replay cannot charge again or refund someone else.
                            log({ module: 'hostedAnalytics', errorCode: 'hosted_analytics_prepaid_owner_unavailable' });
                            continue;
                        }
                        for (const [period, keys] of groupClaimKeys(claims, periodOf)) {
                            let releasedCount = 0;
                            for (const keyChunk of portableQueryChunks({ values: keys, bindingsPerValue: 1, fixedBindings: 2 })) {
                                const released = await tx.simpleCache.deleteMany({ where: { key: { in: [...keyChunk] }, value } });
                                releasedCount += released.count;
                            }
                            if (releasedCount) {
                                await releaseSettledHostedUsageBucketInTx(tx, { ...key, ...chargeOwner, period, delta: releasedCount, now });
                            }
                        }
                    }
                }, usageTx);
            };

            let accepted: number | undefined;
            let failure: unknown;
            let confirmed = 0;
            try {
                ({ accepted } = await clickhouse.ingest(partition, fresh.map(claim => claim.event), queryId, writeBefore));
                confirmed = accepted;
            } catch (error) {
                failure = error;
            }
            if (accepted === delta) {
                cleanupSubmissionKeys.push(...freshKeys, batchKey);
            } else {
                try {
                    // A failed or partial acknowledgement cannot identify which rows reached storage.
                    if (accepted === undefined && !await clickhouse.hasQuiescentInserts([{ queryId, writeBefore, failure }])) {
                        return storeUnavailable;
                    }
                    const written = await clickhouse.existingEventIds(partition, fresh.map(claim => claim.event.id));
                    confirmed = written.size;
                    cleanupSubmissionKeys.push(
                        ...fresh.filter(claim => written.has(claim.event.id)).map(claim => claim.key),
                        batchKey,
                    );
                    await refund(fresh.filter(claim => !written.has(claim.event.id)).map(claim => claim.key));
                } catch {
                    log({ module: 'hostedAnalytics', errorCode: 'hosted_analytics_usage_release_failed' });
                }
            }
            if (confirmed > 0) publishCommittedChange(environmentId);
            return accepted === undefined ? storeUnavailable : { status: 200, body: { ok: true, accepted } };
        } finally {
            try {
                const cleanupClauses: Array<Readonly<{ keys: readonly string[]; value?: string }>> = [];
                for (const [value, keys] of groupClaimKeys(cleanupSubmissionKeys, valueOf)) {
                    for (const chunk of portableQueryChunks({ values: keys, bindingsPerValue: 1, fixedBindings: 3 })) {
                        cleanupClauses.push({ keys: chunk, value });
                    }
                }
                for (const chunk of portableQueryChunks({ values: duplicateKeys, bindingsPerValue: 1, fixedBindings: 2 })) {
                    cleanupClauses.push({ keys: chunk });
                }
                // Cleanup is independent for each claim and only removes the value this attempt owned.
                for (const clauseBatch of portableQueryChunks({
                    values: cleanupClauses,
                    bindingsPerValue: entry => entry.keys.length + (entry.value === undefined ? 0 : 1),
                    fixedBindings: 2,
                })) {
                    await db.simpleCache.deleteMany({
                        where: {
                            OR: clauseBatch.map(entry => entry.value === undefined
                                ? { key: { in: [...entry.keys] } }
                                : { key: { in: [...entry.keys] }, value: entry.value }),
                        },
                    });
                }
            } catch {
                log({ module: 'hostedAnalytics', errorCode: 'hosted_analytics_inflight_release_failed' });
            }
        }
    }

    async function queryHostedAnalytics(actorAccountId: string, authentication: DeploymentAuthentication,
        operation: string, value: unknown, signal?: AbortSignal) {
        if (!store) return unavailable;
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
                const loaded = await admitHostedAnalyticsReadInTx(tx, actorAccountId, input, authentication, env);
                if (!loaded.ok) {
                    return { ok: false as const, response: refuse(loaded.status, loaded.code, loaded.detail) };
                }
                if (operation === 'deleteActor' && !loaded.admission.canManage && !canEditDeploymentEnvironmentData(loaded.admission, loaded.row)) {
                    return { ok: false as const, response: refuse(403, 'deployment_access_denied') };
                }
                const snapshotData = readInSnapshot ? await readInSnapshot(tx, input, loaded) : (undefined as S);
                return { ok: true as const, loaded, snapshotData };
            });
            if (!admitted.ok) return admitted.response;
            const { loaded, snapshotData } = admitted;
            const partition = hostedAnalyticsPartition(loaded.row.projectSourceId, loaded.row.id);
            return { status: 200, body: { ok: true, result: await execute({ ...input, partition }, loaded, snapshotData) } };
        }

        const run = <I extends Address>(
            schema: Schema<I>,
            execute: (input: I & { partition: string }, selected: LoadedEnvironment) => Promise<unknown>,
        ) => runWithSnapshot(schema, undefined, execute);

        try {
            switch (operation) {
                case 'overview': return await run(HostedAnalyticsOverviewInputV1Schema, window =>
                    readAnalyticsOverview(clickhouse, { ...window, signal }));
                case 'trend': return await run(schemas.trend.input, reads.trend);
                case 'webVitals': return await run(schemas.webVitals.hostedInput, input => clickhouse.queryWebVitals({ ...input, signal }));
                case 'referralChannels': return await run(schemas.referralChannels.hostedInput, input => clickhouse.queryReferralChannels({ ...input, signal }));
                case 'breakdown': return await run(schemas.breakdown.input, reads.breakdown);
                case 'retention': return await run(schemas.retention.input, reads.retention);
                case 'live': return await run(schemas.live.input, ({ partition }) => clickhouse.queryLive({ partition, until: Date.now() + 1 }));
                case 'names': return await run(schemas.names.input, input => clickhouse.listCatalog({ ...input, kind: 'names' }));
                case 'properties': return await run(schemas.properties.input, input => clickhouse.listCatalog({ ...input, kind: 'properties' }));
                case 'export': return await run(schemas.export.input, input => clickhouse.exportEvents(input));
                case 'deleteActor': return await run(schemas.deleteActor.input, async ({ partition, actorId, environmentId }) => {
                    const result = await clickhouse.deleteActor(partition, actorId);
                    if (result.deleted > 0) publishCommittedChange(environmentId);
                    return result;
                });
                case 'funnel': return await runWithSnapshot(
                    HostedAnalyticsFunnelReadInputV1Schema,
                    async (tx, input, loaded) => {
                        if (input.steps) return undefined;
                        if (authentication.authenticationAuthority === 'account_automation') {
                            throw new HostedAnalyticsQueryRefusal('data_view_rearm_required', 409);
                        }
                        const [content] = await readPlainDeploymentContentsInTx(tx, actorAccountId, [{
                            owner: loaded.admission.owner, reference: loaded.row, access: 'read',
                            expectedStoredKind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1, open: readDeploymentEnvironmentArtifactV1,
                        }]);
                        return content;
                    },
                    async (input, _loaded, storedContent) => {
                        if (input.steps) return { definition: null, ...await reads.funnel({ ...input, steps: input.steps }) };
                        if (!storedContent || !storedContent.ok) {
                            throw new HostedAnalyticsQueryRefusal(storedContent ? storedContent.error : 'deployment_content_unavailable');
                        }
                        if (!storedContent.content) throw new HostedAnalyticsQueryRefusal('deployment_content_unavailable');
                        const definition = storedContent.content.telemetryFunnel ?? null;
                        const funnels = resolveDeploymentTelemetryFunnelsV1(definition);
                        const active = selectFunnel(funnels, input.funnelId);
                        if (!active && input.funnelId !== undefined) throw new HostedAnalyticsQueryRefusal('funnel_not_found');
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

    async function admitInsightsPageInTx(tx: Tx, items: readonly DeploymentEnvironmentHeaderV1[]) {
        const partitions = new Map<string, string>();
        if (!store) return partitions;
        const byOwner = new Map<string, boolean>();
        for (const item of items) {
            // The inventory projection already redacts placement for link-only readers.
            if (item.telemetryPlacement !== 'hosted' || item.deletedAtMs !== undefined) continue;
            const owner = item.owner;
            const key = owner.kind === 'account' ? `account:${owner.accountId}` : `team:${owner.teamId}`;
            let included = byOwner.get(key);
            if (included === undefined) {
                included = (await readHostedAnalyticsInclusionInTx(tx, owner, env)).ok;
                byOwner.set(key, included);
            }
            if (included) partitions.set(item.id, hostedAnalyticsPartition(item.projectSourceId, item.id));
        }
        return partitions;
    }

    async function readInsightsPage(partitions: ReadonlyMap<string, string>) {
        const product = new Map<string, Extract<DeploymentEnvironmentInsightsV1['product'], { status: 'available' }>>();
        if (!store || partitions.size === 0) return product;
        try {
            const rows = await store.queryLivePartitionCounts([...partitions.values()], Date.now() + 1);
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

    return { preflightHostedAnalytics, ingestHostedAnalyticsEvents, queryHostedAnalytics, admitInsightsPageInTx, readInsightsPage };
}

class HostedAnalyticsQueryRefusal extends Error {
    constructor(readonly code: string, readonly status = 404) {
        super(code);
    }
}
