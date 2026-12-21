import {
    TEAM_CREDENTIAL_USAGE_LIMIT_DECIMAL_PLACES_V1,
    TeamCredentialUsageLimitMetricV1Schema,
    TeamCredentialUsageLimitV1Schema,
    type TeamCredentialUsageLimitV1,
    TeamCredentialUsageLimitPeriodV1Schema,
    TeamCredentialUsageLimitSubjectKindV1Schema,
    type TeamCredentialUsageLimitMetricV1,
    type TeamCredentialUsageLimitPeriodV1,
    type TeamCredentialUsageLimitSubjectKindV1,
} from '@happier-dev/protocol/teams';
import { resolveUsageBucketBounds as resolveBucketBounds } from '@happier-dev/protocol/usage/usageCalendar';
import { resolveUsageMeasuredTokens } from '@happier-dev/protocol/usage/usageAggregation';
import { createUsageMoneyAccumulator, readUsageMoney, remainingUsageCostUsd, usageMoneyFromNumber, usageMoneyToNumber,
    withUsageMoney, type ExactUsageMoney } from '@happier-dev/protocol/usage/usageMoney';
import type { UsageObservationTokens } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { resolveScopedUsageContributions } from '@/app/usage/query/resolveScopedUsageContributions';
import {
    createScopedUsageEvidenceRowNormalizer,
    SCOPED_USAGE_EVENT_DB_ROW_SELECT,
    toScopedUsageEventRowWithEvidence,
    type ScopedUsageEventDbRow,
} from '@/app/usage/query/scopedUsageEventRow';
import { resolveUsageCostBasis } from '@happier-dev/protocol/usage/usageCostFacts';
import { resolveEffectiveUsageCostUsd } from '@/app/usage/query/resolveUsageCostMode';
import { TEAM_CREDENTIAL_ADMISSION_USAGE_SOURCE } from '@/app/usage/usageSourceClassifier';
import {
    isEffectiveTeamGroupMembership,
} from '@/app/teams/groups/effectiveGroupMembership';
import type { Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';

export const TEAM_CREDENTIAL_USAGE_LIMIT_SELECT = {
    id: true,
    resourceId: true,
    subjectKind: true,
    subjectId: true,
    period: true,
    metric: true,
    maximum: true,
    enabled: true,
    createdAt: true,
} as const;

export type TeamCredentialUsageLimitRow = Readonly<{
    id: string;
    resourceId: string;
    subjectKind: TeamCredentialUsageLimitSubjectKindV1;
    subjectId: string;
    period: TeamCredentialUsageLimitPeriodV1;
    metric: TeamCredentialUsageLimitMetricV1;
    maximum: string;
    enabled: boolean;
    createdAt: Date;
}>;

export type TeamCredentialUsageLimitInputRow = Readonly<
    Omit<TeamCredentialUsageLimitRow, 'subjectKind' | 'period' | 'metric'> & {
        subjectKind: string;
        period: string;
        metric: string;
    }
>;

export type TeamCredentialUsageLimitEvent = Readonly<{
    id: string;
    observedAt: Date;
    resourceId: string | null;
    actorAccountId: string | null;
    requestCount: number;
    totalTokens: number | null;
    tokens: UsageObservationTokens;
    effectiveCostUsd: number | null;
    costMeasurementExpected: boolean;
    deliveryMode: string | null;
    groupAdmissions: readonly Readonly<{ groupId: string; observedAtMs: number }>[];
    /** Canonical SessionTurn start, used so a newly-created token/cost limit
     * never charges an indivisible turn that was already active. */
    turnStartedAtMs: number | null;
}>;

export type TeamCredentialUsageLimitDecision = Readonly<{
    limitId: string;
    metric: TeamCredentialUsageLimitMetricV1;
    recorded: number;
    maximum: number;
    resetsAt: Date;
}>;

export function projectTeamCredentialUsageLimitV1(
    row: TeamCredentialUsageLimitRow,
    decision: TeamCredentialUsageLimitDecision,
): TeamCredentialUsageLimitV1 {
    const { units, scale } = readUsageMoney(decision, 'recorded', decision.recorded);
    const digits = units.toString().padStart(scale + 1, '0');
    const decimalAt = digits.length - scale;
    // The public limit and maximum share an eight-place decimal. Truncation
    // preserves which side of a representable maximum the observation is on.
    const fraction = digits.slice(decimalAt, decimalAt + TEAM_CREDENTIAL_USAGE_LIMIT_DECIMAL_PLACES_V1).replace(/0+$/u, '');
    const recorded = fraction ? `${digits.slice(0, decimalAt)}.${fraction}` : digits.slice(0, decimalAt);
    return {
        id: row.id, subjectKind: row.subjectKind, subjectId: row.subjectId, period: row.period,
        metric: row.metric, maximum: row.maximum, enabled: row.enabled,
        currentWindow: { recorded, resetsAtUtc: decision.resetsAt.toISOString() },
    };
}

export type TeamCredentialUsageLimitEvaluation = Readonly<
    | { ok: true; applied: readonly TeamCredentialUsageLimitDecision[] }
    | { ok: false; denied: TeamCredentialUsageLimitDecision; applied: readonly TeamCredentialUsageLimitDecision[] }
    | {
        ok: false;
        unavailable: { limitId: string; metric: 'cost_usd'; reason: 'cost_limit_unavailable' };
    }
>;

const retainedMaximumDecimal = new RegExp(
    `^\\d+(?:\\.\\d{1,${TEAM_CREDENTIAL_USAGE_LIMIT_DECIMAL_PLACES_V1}})?$`, 'u',
);

export function parseMaximum(value: string): number | null {
    if (!retainedMaximumDecimal.test(value)) return null;
    const number = Number(value);
    return Number.isFinite(number) && number > 0 ? number : null;
}

function periodToGranularity(period: TeamCredentialUsageLimitPeriodV1): 'day' | 'week' | 'month' {
    return period;
}

function isEventInLimitScope(
    event: TeamCredentialUsageLimitEvent,
    limit: TeamCredentialUsageLimitRow,
    actorAccountId: string,
    windowStartMs: number,
    windowEndMs: number,
): boolean {
    if (event.resourceId !== limit.resourceId) return false;
    if (event.deliveryMode !== 'brokered' && event.deliveryMode !== 'external_api') return false;
    if (limit.subjectKind === 'resource') return true;
    if (limit.subjectKind === 'each_member') return event.actorAccountId === actorAccountId;
    if (limit.subjectKind === 'team_member') return event.actorAccountId === limit.subjectId;
    return event.groupAdmissions.some((admission) => (
        admission.groupId === limit.subjectId
        && admission.observedAtMs >= windowStartMs
        && admission.observedAtMs < windowEndMs
    ));
}

function readMetric(event: TeamCredentialUsageLimitEvent, metric: TeamCredentialUsageLimitMetricV1): number | null {
    if (metric === 'inference_requests') return event.requestCount;
    if (metric === 'total_tokens') return resolveUsageMeasuredTokens({ ...event.tokens, total: event.totalTokens }).total;
    return event.effectiveCostUsd;
}

function compositeKey2(a: string, b: string): string {
    return `${a.length}:${a}|${b}`;
}

function compositeKey3(a: string, b: string, c: string): string {
    return `${a.length}:${a}|${b.length}:${b}|${c}`;
}

function buildExternalAdmissionCorrelationKey(row: Readonly<{
    teamCredentialResourceId?: string | null;
    teamCredentialActorAccountId?: string | null;
    teamCredentialExternalApiKeyId?: string | null;
    externalKey?: string | null;
}>): string | null {
    if (
        !row.teamCredentialResourceId
        || !row.teamCredentialActorAccountId
        || !row.teamCredentialExternalApiKeyId
        || !row.externalKey
    ) return null;
    return `${row.teamCredentialResourceId.length}:${row.teamCredentialResourceId}|${row.teamCredentialActorAccountId.length}:${row.teamCredentialActorAccountId}|${row.teamCredentialExternalApiKeyId.length}:${row.teamCredentialExternalApiKeyId}|${row.externalKey}`;
}

export type TeamCredentialUsageLimitMeasurement = Readonly<{ recorded: number | ExactUsageMoney; measurementUnavailable: boolean }>;

function measureTeamCredentialUsageLimitWithBounds(input: Readonly<{
    limit: TeamCredentialUsageLimitRow;
    events: readonly TeamCredentialUsageLimitEvent[];
    actorAccountId: string;
    bounds: ReturnType<typeof resolveBucketBounds>;
}>): TeamCredentialUsageLimitMeasurement {
    const limit = input.limit;
    const limitCreatedAtMs = limit.createdAt.getTime();
    const startMs = Math.max(input.bounds.bucketStartMs, limitCreatedAtMs);
    const endMs = input.bounds.bucketEndMs;
    const cost = limit.metric === 'cost_usd' ? createUsageMoneyAccumulator(usageMoneyFromNumber(0)) : undefined;
    let recorded = 0;
    let measurementUnavailable = false;
    for (const event of input.events) {
        if (!isEventInLimitScope(event, limit, input.actorAccountId, startMs, endMs)) continue;
        const observedAt = event.observedAt.getTime();
        if (observedAt < startMs || observedAt >= endMs) continue;
        if (
            limit.metric !== 'inference_requests'
            && event.turnStartedAtMs !== null
            && event.turnStartedAtMs < limitCreatedAtMs
        ) continue;
        const value = readMetric(event, limit.metric);
        if (value === null) {
            if (limit.metric === 'cost_usd' && event.costMeasurementExpected) measurementUnavailable = true;
            continue;
        }
        if (!Number.isFinite(value) || value < 0) continue;
        if (cost) cost.add(readUsageMoney(event, 'effectiveCostUsd', value));
        else recorded += value;
    }
    return { recorded: cost?.value() ?? recorded, measurementUnavailable };
}

export function measureTeamCredentialUsageLimit(input: Readonly<{
    limit: TeamCredentialUsageLimitRow;
    events: readonly TeamCredentialUsageLimitEvent[];
    actorAccountId: string;
    now: Date;
}>): TeamCredentialUsageLimitMeasurement {
    const bounds = resolveBucketBounds(periodToGranularity(input.limit.period), input.now.getTime(), 0);
    return measureTeamCredentialUsageLimitWithBounds({
        limit: input.limit,
        events: input.events,
        actorAccountId: input.actorAccountId,
        bounds,
    });
}

export function selectApplicableTeamCredentialUsageLimits(input: Readonly<{
    limits: readonly TeamCredentialUsageLimitRow[];
    actorAccountId: string;
    currentGroupIds?: readonly string[];
    includeAllSubjects?: boolean;
    includeDisabled?: boolean;
}>): readonly TeamCredentialUsageLimitRow[] {
    const currentGroupIds = new Set(input.currentGroupIds ?? []);
    return input.limits.filter((limit) => (input.includeDisabled || limit.enabled) && (
        input.includeAllSubjects || (
            (limit.subjectKind !== 'team_member' || limit.subjectId === input.actorAccountId)
            && (limit.subjectKind !== 'team_group' || currentGroupIds.has(limit.subjectId))
        )
    ));
}

/**
 * Evaluates all matching ceilings from immutable UsageEvent facts. This is a
 * pure owner-level primitive so admission and resource analytics cannot drift.
 */
export function evaluateTeamCredentialUsageLimits(input: Readonly<{
    limits: readonly TeamCredentialUsageLimitRow[];
    events: readonly TeamCredentialUsageLimitEvent[];
    measurements?: ReadonlyMap<string, TeamCredentialUsageLimitMeasurement>;
    actorAccountId: string;
    currentGroupIds?: readonly string[];
    includeAllSubjects?: boolean;
    includeDisabled?: boolean;
    now: Date;
}>): TeamCredentialUsageLimitEvaluation {
    const applicable = selectApplicableTeamCredentialUsageLimits(input);
    const applied: TeamCredentialUsageLimitDecision[] = [];
    const denied: TeamCredentialUsageLimitDecision[] = [];
    const unavailable: { limitId: string; metric: 'cost_usd'; reason: 'cost_limit_unavailable' }[] = [];
    const nowMs = input.now.getTime();
    let dayBounds: ReturnType<typeof resolveBucketBounds> | undefined;
    let weekBounds: ReturnType<typeof resolveBucketBounds> | undefined;
    let monthBounds: ReturnType<typeof resolveBucketBounds> | undefined;
    const getBounds = (period: TeamCredentialUsageLimitPeriodV1) => {
        if (period === 'day') return dayBounds ??= resolveBucketBounds('day', nowMs, 0);
        if (period === 'week') return weekBounds ??= resolveBucketBounds('week', nowMs, 0);
        return monthBounds ??= resolveBucketBounds('month', nowMs, 0);
    };
    for (const limit of applicable) {
        const maximum = parseMaximum(limit.maximum);
        if (maximum === null) {
            denied.push({
                limitId: limit.id,
                metric: limit.metric,
                recorded: Number.POSITIVE_INFINITY,
                maximum: 0,
                resetsAt: input.now,
            });
            continue;
        }
        const bounds = getBounds(limit.period);
        const { recorded, measurementUnavailable } = input.measurements?.get(limit.id)
            ?? measureTeamCredentialUsageLimitWithBounds({ limit, events: input.events, actorAccountId: input.actorAccountId, bounds });
        if (measurementUnavailable && limit.metric === 'cost_usd') {
            unavailable.push({ limitId: limit.id, metric: 'cost_usd', reason: 'cost_limit_unavailable' });
            continue;
        }
        const exactRecorded = typeof recorded === 'number' ? undefined : recorded;
        const exhausted = typeof recorded === 'number' ? recorded >= maximum : remainingUsageCostUsd(maximum, recorded).units <= 0n;
        const display = typeof recorded === 'number' ? recorded : usageMoneyToNumber(recorded);
        const decision = withUsageMoney({ limitId: limit.id, metric: limit.metric, recorded: display,
            maximum, resetsAt: new Date(bounds.bucketEndMs) }, { recorded: exactRecorded });
        applied.push(decision);
        if (exhausted) denied.push(decision);
    }
    if (unavailable.length > 0) return { ok: false, unavailable: unavailable[0]! };
    if (denied.length > 0) {
        const effectiveDenial = denied.reduce((latest, candidate) => (
            candidate.resetsAt.getTime() >= latest.resetsAt.getTime() ? candidate : latest
        ));
        return { ok: false, denied: effectiveDenial, applied };
    }
    return { ok: true, applied };
}

export function canonicalUsageLimitMaximum(value: string, metric: TeamCredentialUsageLimitMetricV1): string | null {
    const trimmed = value.trim();
    if (!TeamCredentialUsageLimitV1Schema.shape.maximum.safeParse(trimmed).success) return null;
    if (metric !== 'cost_usd' && !/^\d+$/u.test(trimmed)) return null;
    const parsed = Number(trimmed);
    if (!Number.isSafeInteger(parsed) && metric !== 'cost_usd') return null;
    if (!Number.isFinite(parsed) || parsed <= 0) return null;
    return trimmed;
}

let cachedValidLimitEnums: Readonly<{
    subjectKinds: ReadonlySet<string>;
    periods: ReadonlySet<string>;
    metrics: ReadonlySet<string>;
}> | undefined;

function getValidLimitEnums() {
    return cachedValidLimitEnums ??= {
        subjectKinds: new Set<string>(TeamCredentialUsageLimitSubjectKindV1Schema.options),
        periods: new Set<string>(TeamCredentialUsageLimitPeriodV1Schema.options),
        metrics: new Set<string>(TeamCredentialUsageLimitMetricV1Schema.options),
    };
}

export function parseUsageLimitRows(
    limits: readonly TeamCredentialUsageLimitInputRow[],
): TeamCredentialUsageLimitRow[] {
    const { subjectKinds, periods, metrics } = getValidLimitEnums();
    return limits.map((limit) => {
        if (!subjectKinds.has(limit.subjectKind) || !periods.has(limit.period) || !metrics.has(limit.metric)) {
            throw new Error(`invalid Team credential usage limit row: ${limit.id}`);
        }
        return {
            ...limit,
            subjectKind: limit.subjectKind as TeamCredentialUsageLimitSubjectKindV1,
            period: limit.period as TeamCredentialUsageLimitPeriodV1,
            metric: limit.metric as TeamCredentialUsageLimitMetricV1,
        };
    });
}

export type TeamCredentialUsageDatabaseEvaluationRequest = Readonly<{
    resourceId: string;
    resultKey?: string;
    now?: Date;
    actorAccountId: string;
    limits: readonly TeamCredentialUsageLimitInputRow[];
    includeAllSubjects?: boolean;
    includeDisabled?: boolean;
    currentGroupIds?: readonly string[];
}>;

export async function evaluateResourcesFromDatabaseInTx(
    tx: Tx,
    input: Readonly<{
        requests: readonly TeamCredentialUsageDatabaseEvaluationRequest[];
        now: Date;
        sourceEndMs?: number;
        onMaxObservedAtMs?: (maxObservedAtMs: number) => void;
    }>,
): Promise<Map<string, TeamCredentialUsageLimitEvaluation>> {
    const results = new Map<string, TeamCredentialUsageLimitEvaluation>();
    const requests = input.requests.map((request) => ({
        ...request,
        limits: parseUsageLimitRows(request.limits),
    }));
    for (const request of requests) {
        if (request.limits.length === 0) results.set(request.resultKey ?? request.resourceId, { ok: true, applied: [] });
    }
    const requestsWithLimits = requests.filter((request) => request.limits.length > 0);
    if (requestsWithLimits.length === 0) return results;

    const earliestStartByResourceId = new Map<string, number>();
    for (const request of requestsWithLimits) {
        const earliest = Math.min(...request.limits.map((limit) => {
            const bounds = resolveBucketBounds(periodToGranularity(limit.period), (request.now ?? input.now).getTime(), 0);
            return Math.max(bounds.bucketStartMs, limit.createdAt.getTime());
        }));
        earliestStartByResourceId.set(request.resourceId,
            Math.min(earliest, earliestStartByResourceId.get(request.resourceId) ?? Infinity));
    }
    const earliestStartMs = Math.min(...earliestStartByResourceId.values());
    const resourceIds = [...earliestStartByResourceId.keys()];
    const sourceEnd = input.sourceEndMs === undefined ? input.now : new Date(input.sourceEndMs);
    // Read each set within its SQL bind budget. Prisma includes LIMIT and OFFSET
    // in addition to the timestamp predicates.
    const resourceRowsById = new Map<string, ScopedUsageEventDbRow>();
    for (const ids of portableQueryChunks({ values: resourceIds, bindingsPerValue: 1, fixedBindings: 4 })) {
        const candidates = await tx.usageEvent.findMany({
            where: { teamCredentialResourceId: { in: [...ids] },
                observedAt: { gte: new Date(earliestStartMs), lte: sourceEnd } },
            select: SCOPED_USAGE_EVENT_DB_ROW_SELECT,
        });
        for (const row of candidates) {
            if (row.teamCredentialResourceId !== null
                && row.observedAt.getTime() >= (earliestStartByResourceId.get(row.teamCredentialResourceId) ?? Infinity)) {
                resourceRowsById.set(row.id, row);
            }
        }
    }
    const resourceRows = [...resourceRowsById.values()];
    const needsGroupAttributions = requestsWithLimits.some((request) =>
        request.limits.some((limit) => limit.subjectKind === 'team_group'));
    const needsNonRequestMetrics = requestsWithLimits.some((request) =>
        request.limits.some((limit) => limit.metric !== 'inference_requests'));
    const needsSessionReplay = needsNonRequestMetrics
        || resourceRows.some((row) => row.isCumulative || row.source !== TEAM_CREDENTIAL_ADMISSION_USAGE_SOURCE);
    const sessionIds = needsSessionReplay
        ? [...new Set(resourceRows.flatMap((row) => row.sessionId ? [row.sessionId] : []))]
        : [];
    const replayRowsById = new Map(resourceRowsById);
    const groupRows: Array<{ usageEventId: string; teamGroupId: string }> = [];
    await Promise.all([
        (async () => {
            for (const ids of portableQueryChunks({ values: sessionIds, bindingsPerValue: 1, fixedBindings: 3 })) {
                const rows = await tx.usageEvent.findMany({
                    where: { sessionId: { in: [...ids] }, observedAt: { lte: sourceEnd } },
                    select: SCOPED_USAGE_EVENT_DB_ROW_SELECT,
                });
                for (const row of rows) replayRowsById.set(row.id, row);
            }
        })(),
        (async () => {
            if (!needsGroupAttributions) return;
            for (const ids of portableQueryChunks({
                values: [...resourceRowsById.keys()], bindingsPerValue: 1, fixedBindings: 2,
            })) {
                groupRows.push(...await tx.usageEventTeamCredentialGroupAttribution.findMany({
                    where: { usageEventId: { in: [...ids] } },
                    select: { usageEventId: true, teamGroupId: true },
                }));
            }
        })(),
    ]);
    if (input.onMaxObservedAtMs) {
        let maxObservedAtMs = -Infinity;
        for (const row of replayRowsById.values()) {
            const observedAtMs = row.observedAt.getTime();
            if (observedAtMs > maxObservedAtMs) maxObservedAtMs = observedAtMs;
        }
        input.onMaxObservedAtMs(maxObservedAtMs);
    }
    const groupAdmissionsByEventId = new Map<string, Map<string, number>>();
    for (const row of groupRows) {
        const usageEvent = resourceRowsById.get(row.usageEventId);
        if (
            !usageEvent
            || usageEvent.source !== TEAM_CREDENTIAL_ADMISSION_USAGE_SOURCE
            || (usageEvent.credentialDeliveryMode !== 'brokered' && usageEvent.credentialDeliveryMode !== 'external_api')
        ) continue;
        const admissions = groupAdmissionsByEventId.get(row.usageEventId) ?? new Map<string, number>();
        admissions.set(row.teamGroupId, usageEvent.observedAt.getTime());
        groupAdmissionsByEventId.set(row.usageEventId, admissions);
    }
    const groupAdmissionsByTurn = new Map<string, Map<string, Set<number>>>();
    const groupAdmissionsByExternalCorrelation = new Map<string, Map<string, Set<number>>>();
    for (const row of resourceRows) {
        const eventAdmissions = groupAdmissionsByEventId.get(row.id);
        if (!eventAdmissions) continue;
        if (row.sessionId && row.turnId && row.teamCredentialResourceId) {
            const key = compositeKey3(row.sessionId, row.turnId, row.teamCredentialResourceId);
            const turnAdmissions = groupAdmissionsByTurn.get(key) ?? new Map<string, Set<number>>();
            for (const [groupId, observedAtMs] of eventAdmissions) {
                const observedAtValues = turnAdmissions.get(groupId) ?? new Set<number>();
                observedAtValues.add(observedAtMs);
                turnAdmissions.set(groupId, observedAtValues);
            }
            groupAdmissionsByTurn.set(key, turnAdmissions);
        }
        const externalCorrelationKey = buildExternalAdmissionCorrelationKey(row);
        if (!externalCorrelationKey) continue;
        const externalAdmissions = groupAdmissionsByExternalCorrelation.get(externalCorrelationKey)
            ?? new Map<string, Set<number>>();
        for (const [groupId, observedAtMs] of eventAdmissions) {
            const observedAtValues = externalAdmissions.get(groupId) ?? new Set<number>();
            observedAtValues.add(observedAtMs);
            externalAdmissions.set(groupId, observedAtValues);
        }
        groupAdmissionsByExternalCorrelation.set(externalCorrelationKey, externalAdmissions);
    }
    const normalizeEvidence = createScopedUsageEvidenceRowNormalizer();
    const { bucketAttributions } = resolveScopedUsageContributions(
        [...replayRowsById.values()].map((row) => toScopedUsageEventRowWithEvidence(row, normalizeEvidence(row))),
    );
    const turnStartedAtByKey = new Map<string, number>();
    if (needsNonRequestMetrics) {
        const turnReferenceMap = new Map<string, { sessionId: string; turnId: string }>();
        for (const row of bucketAttributions) {
            if (row.sessionId && row.turnId) {
                const key = compositeKey2(row.sessionId, row.turnId);
                if (!turnReferenceMap.has(key)) turnReferenceMap.set(key, { sessionId: row.sessionId, turnId: row.turnId });
            }
        }
        const turnReferences = [...turnReferenceMap.values()];
        for (const references of portableQueryChunks({ values: turnReferences, bindingsPerValue: 2, fixedBindings: 2 })) {
            const turns = await tx.sessionTurn.findMany({
                where: { OR: [...references] },
                select: { sessionId: true, turnId: true, startedAt: true },
            });
            for (const turn of turns) {
                turnStartedAtByKey.set(compositeKey2(turn.sessionId, turn.turnId), Number(turn.startedAt));
            }
        }
    }
    const events: TeamCredentialUsageLimitEvent[] = [];
    const eventsByResourceId = new Map<string, TeamCredentialUsageLimitEvent[]>();
    for (const row of bucketAttributions) {
        const turnAdmissions = row.sessionId && row.turnId && row.teamCredentialResourceId
            ? groupAdmissionsByTurn.get(compositeKey3(row.sessionId, row.turnId, row.teamCredentialResourceId))
            : undefined;
        const externalKey = buildExternalAdmissionCorrelationKey(row);
        const externalAdmissions = externalKey ? groupAdmissionsByExternalCorrelation.get(externalKey) : undefined;
        let groupAdmissionsList: Readonly<{ groupId: string; observedAtMs: number }>[] = [];
        let groupAdmissions: Map<string, { groupId: string; observedAtMs: number }> | undefined;
        for (const id of row.contributingEventIds) {
            const direct = groupAdmissionsByEventId.get(id);
            if (!direct) continue;
            groupAdmissions ??= new Map();
            for (const [groupId, observedAtMs] of direct) {
                groupAdmissions.set(`${groupId.length}:${groupId}|${observedAtMs}`, { groupId, observedAtMs });
            }
        }
        if (turnAdmissions) {
            groupAdmissions ??= new Map();
            for (const [groupId, observedAtValues] of turnAdmissions) {
                for (const observedAtMs of observedAtValues) {
                    groupAdmissions.set(`${groupId.length}:${groupId}|${observedAtMs}`, { groupId, observedAtMs });
                }
            }
        }
        if (externalAdmissions) {
            groupAdmissions ??= new Map();
            for (const [groupId, observedAtValues] of externalAdmissions) {
                for (const observedAtMs of observedAtValues) {
                    groupAdmissions.set(`${groupId.length}:${groupId}|${observedAtMs}`, { groupId, observedAtMs });
                }
            }
        }
        if (groupAdmissions) groupAdmissionsList = [...groupAdmissions.values()];
        const selectedCost = row.cost.costSource === 'none' ? null : resolveUsageCostBasis(row.cost, 'auto');
        const effectiveCostUsd = selectedCost?.amountUsd ?? (row.cost.costSource === 'none'
            ? null : resolveEffectiveUsageCostUsd(row.cost, 'auto'));
        const event = withUsageMoney<TeamCredentialUsageLimitEvent>({
            id: row.id,
            observedAt: row.observedAt,
            resourceId: row.teamCredentialResourceId ?? null,
            actorAccountId: row.teamCredentialActorAccountId ?? null,
            requestCount: row.requestCount ?? 0,
            totalTokens: row.tokens.total,
            tokens: row.tokens,
            effectiveCostUsd,
            costMeasurementExpected: row.source !== TEAM_CREDENTIAL_ADMISSION_USAGE_SOURCE,
            deliveryMode: row.credentialDeliveryMode ?? null,
            groupAdmissions: groupAdmissionsList,
            turnStartedAtMs: row.sessionId && row.turnId
                ? turnStartedAtByKey.get(compositeKey2(row.sessionId, row.turnId)) ?? null
                : null,
        }, { effectiveCostUsd: selectedCost ? readUsageMoney(selectedCost, 'amountUsd', selectedCost.amountUsd) : undefined });
        events.push(event);
        if (event.resourceId !== null) {
            let bucket = eventsByResourceId.get(event.resourceId);
            if (!bucket) {
                bucket = [];
                eventsByResourceId.set(event.resourceId, bucket);
            }
            bucket.push(event);
        }
    }
    for (const request of requestsWithLimits) {
        const scopedToResource = request.limits.every((limit) => limit.resourceId === request.resourceId);
        results.set(request.resultKey ?? request.resourceId, evaluateTeamCredentialUsageLimits({
            limits: request.limits,
            events: scopedToResource ? (eventsByResourceId.get(request.resourceId) ?? []) : events,
            actorAccountId: request.actorAccountId,
            currentGroupIds: request.currentGroupIds,
            includeAllSubjects: request.includeAllSubjects,
            includeDisabled: request.includeDisabled,
            now: request.now ?? input.now,
        }));
    }
    return results;
}

export async function loadTeamCredentialUsageAdmissionRequestsInTx(
    tx: Tx,
    input: Readonly<{ resourceIds: readonly string[]; actorAccountId: string; now?: Date }>,
) {
    const resourceIds = [...new Set(input.resourceIds)];
    const budgetGroupIdsByResourceId = new Map<string, readonly string[]>();
    if (resourceIds.length === 0) return { requests: [], budgetGroupIdsByResourceId };
    const [resources, limitRows] = await Promise.all([
        (async () => {
            const rows: Array<{ id: string; teamId: string; custodianAccountId: string }> = [];
            for (const ids of portableQueryChunks({ values: resourceIds, bindingsPerValue: 1, fixedBindings: 2 })) {
                rows.push(...await tx.teamCredentialResource.findMany({
                    where: { id: { in: [...ids] } },
                    select: { id: true, teamId: true, custodianAccountId: true },
                }));
            }
            return rows;
        })(),
        (async () => {
            const rows: TeamCredentialUsageLimitInputRow[] = [];
            for (const ids of portableQueryChunks({ values: resourceIds, bindingsPerValue: 1, fixedBindings: 3 })) {
                rows.push(...await tx.teamCredentialUsageLimit.findMany({
                    where: { resourceId: { in: [...ids] }, enabled: true },
                    select: TEAM_CREDENTIAL_USAGE_LIMIT_SELECT,
                    orderBy: { createdAt: 'asc' },
                }));
            }
            rows.sort((left, right) => left.createdAt.getTime() - right.createdAt.getTime());
            return rows;
        })(),
    ]);
    const resourceById = new Map(resources.map((resource) => [resource.id, resource]));
    const limitsByResourceId = new Map<string, typeof limitRows>();
    for (const limit of limitRows) {
        const limits = limitsByResourceId.get(limit.resourceId) ?? [];
        limits.push(limit);
        limitsByResourceId.set(limit.resourceId, limits);
    }
    const groupLimitedTeamIds = [...new Set(limitRows.flatMap((limit) => {
        if (limit.subjectKind !== 'team_group') return [];
        const resource = resourceById.get(limit.resourceId);
        return resource ? [resource.teamId] : [];
    }))];
    const readMembershipChunk = (ids: readonly string[]) => tx.teamMembership.findMany({
        where: { teamId: { in: [...ids] }, accountId: input.actorAccountId },
        select: {
            teamId: true,
            status: true,
            account: { select: { status: true } },
            team: { select: { archivedAt: true } },
            groupMemberships: {
                select: { group: { select: { id: true, archivedAt: true } } },
            },
        },
    });
    const membershipRows: Awaited<ReturnType<typeof readMembershipChunk>> = [];
    for (const ids of portableQueryChunks({ values: groupLimitedTeamIds, bindingsPerValue: 1, fixedBindings: 3 })) {
        membershipRows.push(...await readMembershipChunk(ids));
    }
    const currentGroupIdsByTeamId = new Map(membershipRows.map((membership) => [
        membership.teamId,
        membership.groupMemberships
            .filter(({ group }) => isEffectiveTeamGroupMembership({
                accountStatus: membership.account.status,
                membershipStatus: membership.status,
                teamArchivedAt: membership.team.archivedAt,
                groupArchivedAt: group.archivedAt,
            }))
            .map(({ group }) => group.id)
            .sort(),
    ]));
    const requests = resources.map((resource) => ({
        resourceId: resource.id,
        custodianAccountId: resource.custodianAccountId,
        actorAccountId: input.actorAccountId,
        limits: limitsByResourceId.get(resource.id) ?? [],
        currentGroupIds: currentGroupIdsByTeamId.get(resource.teamId) ?? [],
    }));
    for (const request of requests) {
        const currentGroupIdSet = new Set(request.currentGroupIds);
        const budgetGroupIds = [...new Set(request.limits.flatMap((limit) => (
            limit.subjectKind === 'team_group' && currentGroupIdSet.has(limit.subjectId)
                ? [limit.subjectId]
                : []
        )))].sort();
        budgetGroupIdsByResourceId.set(request.resourceId, budgetGroupIds);
    }
    return { requests, budgetGroupIdsByResourceId };
}
