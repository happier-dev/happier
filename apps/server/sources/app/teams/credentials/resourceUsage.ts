import { admitResponse } from '@/app/api/utils/enableSchemaValidation';
import { decodeSessionStoredContent, withSessionContentSelect } from '@/storage/sessionMachineStoredContent';
import { createHash } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import {
    TeamCredentialUsageQueryResultV1Schema,
    canReadTeamCredentialUsageBreakdownV1,
    decodeTeamKeysetCursorV1,
    encodeTeamKeysetCursorV1,
    readTeamKeysetTextV1,
} from '@happier-dev/protocol/teams';
import type {
    TeamCredentialUsageBreakdownDimensionV1,
    TeamCredentialUsageQueryInputV1,
    TeamCredentialUsageQueryResultV1,
} from '@happier-dev/protocol/teams';
import type { PrivateLabelReadV1 } from '@happier-dev/protocol/crypto/privateLabelV1';
import { inReadSnapshot, type Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { resolveAccountDisplayLabelV1 } from '@/app/account/profile/accountDisplayProfile';
import type { TeamOperationAuthenticationContext } from '../actorContext';
import { SESSION_ACCESS_SESSION_BATCH_SIZE } from '@/app/session/access/sessionAccess';
import { authorizeTeamCredentialUsageSubjectInTx } from './resourceUsageSubject';
import { readRetainedTeamCredentialResourceIdsInTx } from './resourceActivity';
import { resolveScopedUsageContributionsSteps, type ScopedUsageContribution, type ScopedUsageEventRow } from '@/app/usage/query/resolveScopedUsageContributions';
import { projectScopedUsageContribution } from '@/app/usage/query/buildUsageResultProjection';
import { captureUsageModelPriceCatalog, resolveCapturedUsageModelPriceCatalog } from '@/app/usage/usageModelPriceCatalog';
import {
    createScopedUsageEventRowNormalizer,
    SCOPED_USAGE_EVENT_DB_ROW_SELECT,
    type ScopedUsageEventDbRow,
} from '@/app/usage/query/scopedUsageEventRow';
import { assertUsageReaderOpen, completeUsageAnalyticsProjection } from '@/app/usage/query/projectUsageAnalyticsDemands';
import { readUsageCursorPages } from '@/app/usage/query/readUsageCursorPages';
import { inUsageAnalyticsSlices } from '@/app/usage/query/usageAnalyticsSlices';
import { resolveUsageBucketBounds as resolveBucketBounds } from '@happier-dev/protocol/usage/usageCalendar';
import { projectTeamCredentialUsageLimitV1, projectTeamCredentialUsageLimitsInTx } from './teamCredentialUsageLimits';
import { parseUsageLimitRows, TEAM_CREDENTIAL_USAGE_LIMIT_SELECT } from './teamCredentialUsageLimitEvaluation';
import { resolveEffectiveSessionAccessWhere } from '@/app/session/access/sessionAccessWhere';
import { isSessionTranscriptShareable, SESSION_TRANSCRIPT_PUBLICATION_SELECT } from '@/app/session/sessionTranscriptPublicationPolicy';
import { resolveEffectiveTeamGroupIdsForAccountInTx } from '../groups/effectiveGroupMembership';
import { classifyTeamCredentialUsageObservationSource } from '@/app/usage/usageSourceClassifier';
import {
    aggregateUsageContributionCosts,
    aggregateUsageCostPartitionsSteps,
    compareUsageMeasurementsDescending,
    resolveUsageContributionCosts,
    resolveUsageMeasuredTokens,
    usageCostAggregationBasis,
    type AggregatedUsageCost,
} from '@happier-dev/protocol/usage/usageAggregation';
import { projectUsageContributionTotalsSteps } from '@happier-dev/protocol/usage/usageActivityProjectionFacts';
import { resolveUsageCostBasis, serializeUsageCostBasis, type UsageCostMode } from '@happier-dev/protocol/usage/usageCostFacts';
import { createUsageModelCostEstimator, priceUsageObservation } from '@happier-dev/protocol/usage/usageCostProjection';
import { readUsagePricingTokenCategories } from '@happier-dev/protocol/usage/usageTokenCategories';
import {
    projectTeamCredentialExternalApiKeyLabelForRecipient,
    projectTeamCredentialResourceDisplayNameForRecipient,
} from './privateLabels';

const UNAVAILABLE_SESSION_KEY = 'unavailable_session';
const UNAVAILABLE_WORKER_MACHINE_KEY = 'unavailable_worker_machine';

function breakdownKey(
    row: ScopedUsageEventRow,
    dimension: TeamCredentialUsageBreakdownDimensionV1,
    visibility: Readonly<{ manager: boolean; readableSessionIds: ReadonlySet<string> }>,
): string | null {
    if (dimension === 'member') return row.teamCredentialActorAccountId ?? null;
    if (dimension === 'external_api_key') return row.teamCredentialExternalApiKeyId ?? null;
    if (dimension === 'model') return row.modelId;
    if (dimension === 'session') {
        return row.sessionId && visibility.readableSessionIds.has(row.sessionId)
            ? row.sessionId
            : UNAVAILABLE_SESSION_KEY;
    }
    if (dimension === 'source_member') return row.teamCredentialSourceCredentialId ?? null;
    if (dimension === 'worker_machine') {
        if (visibility.manager) return row.machineId ?? null;
        return row.sessionId && visibility.readableSessionIds.has(row.sessionId)
            ? row.machineId ?? null
            : UNAVAILABLE_WORKER_MACHINE_KEY;
    }
    if (dimension === 'broker_machine') return row.brokerMachineId ?? null;
    return row.credentialDeliveryMode ?? null;
}

function* aggregate(rows: readonly ScopedUsageContribution[], costMode: UsageCostMode, shouldYield: () => boolean,
    resolvedCosts = resolveUsageContributionCosts(rows, costMode)) {
    const aggregatedCost = resolvedCosts.length > 0
        ? yield* aggregateUsageCostPartitionsSteps(resolvedCosts, costMode, shouldYield)
        : aggregateUsageContributionCosts(rows, costMode);
    const ids = new Set<string>();
    let requestCount = 0;
    function* tokenOperands() {
        for (const row of rows) {
            for (const id of row.contributingEventIds) ids.add(id);
            requestCount += row.requestCount ?? 0;
            yield { tokens: row.tokens, eventCount: row.contributingEventIds.length };
        }
    }
    const { tokens, cost } = yield* projectUsageContributionTotalsSteps(tokenOperands(),
        serializeUsageCostBasis(aggregatedCost, costMode), shouldYield);
    return {
        eventCount: ids.size,
        requestCount,
        tokens,
        cost,
    };
}

function* priceTeamUsageContributions(catalog: ReturnType<typeof resolveCapturedUsageModelPriceCatalog>,
    rows: readonly ScopedUsageContribution[], costMode: UsageCostMode, shouldYield: () => boolean) {
    const estimateCost = createUsageModelCostEstimator(catalog);
    const priced: ScopedUsageContribution[] = [];
    for (const row of rows) {
        const categories = readUsagePricingTokenCategories(projectScopedUsageContribution(row));
        const { cost } = priceUsageObservation(row.cost, row.modelId, categories, catalog, {},
            costMode, estimateCost(row.modelId, categories));
        priced.push({ ...row, cost });
        if (shouldYield()) yield;
    }
    return priced;
}

function encodeCoveragePart(value: string | null | undefined): string {
    if (value === undefined) return 'u';
    if (value === null) return 'n';
    return `s${value.length}:${value}`;
}

function externalCoverageKey(row: ScopedUsageEventRow): string {
    // Distinguish absent (undefined), stored null, and arbitrary strings without JSON.stringify churn.
    return `${encodeCoveragePart(row.externalKey)}|${encodeCoveragePart(row.teamCredentialExternalApiKeyId)}|${encodeCoveragePart(row.teamCredentialActorAccountId)}`;
}

function agentCoverageKey(row: ScopedUsageEventRow): string {
    return `${encodeCoveragePart(row.sessionId)}|${encodeCoveragePart(row.turnId)}|${encodeCoveragePart(row.teamCredentialResourceId)}|${encodeCoveragePart(row.teamCredentialActorAccountId)}`;
}

function externalTerminalMeasurement(row: ScopedUsageEventRow): 'reported' | 'unavailable' {
    const metadata = row.metadata;
    if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return 'unavailable';
    return Reflect.get(metadata, 'measurement') === 'reported' ? 'reported' : 'unavailable';
}

/**
 * `directUsePossible` is the reader-scoped delivery fact: the resource (or, for
 * a member reading their own use, that member) currently may receive direct
 * material or has already received it. Usage rows cannot answer that — an
 * empty or brokered-only period says nothing about use outside Happier — so the
 * caller derives it from the resource audience and retained delivery history.
 */
export function projectTeamCredentialUsageCoverage(
    rows: readonly ScopedUsageEventRow[],
    input: Readonly<{ directUsePossible: boolean; pricedEventIds: ReadonlySet<string> }>,
) {
    const result = projectTeamCredentialUsageCoverageSteps(rows, input, () => false).next();
    if (!result.done) throw new Error('Synchronous usage coverage yielded');
    return result.value;
}

function* projectTeamCredentialUsageCoverageSteps(
    rows: readonly ScopedUsageEventRow[],
    input: Readonly<{ directUsePossible: boolean; pricedEventIds: ReadonlySet<string> }>,
    shouldYield: () => boolean,
) {
    const admissions: ScopedUsageEventRow[] = [];
    const externalCoverage = new Map<string, { tokenCovered: boolean; priced: boolean }>();
    const agentCoverage = new Map<string, { tokenCovered: boolean; priced: boolean }>();
    let directRecordedUseOnly = input.directUsePossible;
    let agentObservationCount = 0;
    let externalTerminalObservationCount = 0;
    let tokenObservationCount = 0;
    let pricedObservationCount = 0;
    for (const row of rows) {
        if (shouldYield()) yield;
        directRecordedUseOnly ||= row.credentialDeliveryMode === 'direct';
        const kind = classifyTeamCredentialUsageObservationSource(row.source);
        if (kind === 'request_admission') {
            admissions.push(row);
            continue;
        }
        const priced = input.pricedEventIds.has(row.id);
        if (priced) pricedObservationCount += 1;
        if (kind === 'external_terminal') {
            externalTerminalObservationCount += 1;
            const tokenCovered = externalTerminalMeasurement(row) === 'reported';
            if (tokenCovered) tokenObservationCount += 1;
            const key = externalCoverageKey(row);
            const existing = externalCoverage.get(key);
            // Token coverage uses the first report. Any matching price covers cost.
            if (existing) existing.priced ||= priced;
            else externalCoverage.set(key, { tokenCovered, priced });
        } else {
            agentObservationCount += 1;
            // An Agent may report only a cost or its context; that measures no tokens.
            const tokenCovered = resolveUsageMeasuredTokens(row.tokens).total !== null;
            if (tokenCovered) tokenObservationCount += 1;
            if (row.sessionId !== null && row.turnId !== null) {
                const key = agentCoverageKey(row);
                const existing = agentCoverage.get(key);
                agentCoverage.set(key, { tokenCovered: tokenCovered || existing?.tokenCovered === true,
                    priced: priced || existing?.priced === true });
            }
        }
    }

    let requestAdmissionCount = 0;
    let unobservedExternalRequestCount = 0;
    let uncoveredAdmissionCount = 0;
    let uncoveredCostAdmissionCount = 0;
    for (const admission of admissions) {
        if (shouldYield()) yield;
        const count = admission.requestCount ?? 0;
        requestAdmissionCount += count;
        if (admission.credentialDeliveryMode === 'external_api') {
            const observation = externalCoverage.get(externalCoverageKey(admission));
            if (!observation) unobservedExternalRequestCount += count;
            if (!observation?.tokenCovered) uncoveredAdmissionCount += count;
            if (!observation?.priced) uncoveredCostAdmissionCount += count;
        } else {
            const observation = admission.sessionId !== null && admission.turnId !== null
                ? agentCoverage.get(agentCoverageKey(admission))
                : undefined;
            if (!observation?.tokenCovered) uncoveredAdmissionCount += count;
            if (!observation?.priced) uncoveredCostAdmissionCount += count;
        }
    }
    const tokenCoverage = tokenObservationCount === 0
        ? 'unavailable' as const
        : directRecordedUseOnly || uncoveredAdmissionCount > 0
            ? 'partial' as const
            : 'complete' as const;
    const costCoverage = pricedObservationCount === 0
        ? 'unavailable' as const
        : directRecordedUseOnly
            || uncoveredCostAdmissionCount > 0
            || pricedObservationCount < agentObservationCount + externalTerminalObservationCount
            ? 'partial' as const
            : 'complete' as const;

    return {
        requestAdmissionCount,
        agentObservationCount,
        externalTerminalObservationCount,
        directRecordedUseOnly,
        requestCountCoverage: directRecordedUseOnly ? 'brokered_only' as const : 'complete' as const,
        tokenCoverage,
        costCoverage,
        unobservedExternalRequestCount,
    };
}

function* buildSeries(
    rows: readonly ScopedUsageContribution[],
    granularity: TeamCredentialUsageQueryInputV1['granularity'],
    costMode: UsageCostMode,
    shouldYield: () => boolean,
) {
    const buckets = new Map<number, { bucketEndMs: number; rows: ScopedUsageContribution[] }>();
    for (const row of rows) {
        const bounds = resolveBucketBounds(granularity, row.observedAt.getTime(), 0);
        let bucket = buckets.get(bounds.bucketStartMs);
        if (!bucket) {
            bucket = { bucketEndMs: bounds.bucketEndMs, rows: [] };
            buckets.set(bounds.bucketStartMs, bucket);
        }
        bucket.rows.push(row);
        if (shouldYield()) yield;
    }
    const series = [];
    for (const [bucketStartMs, bucket] of [...buckets.entries()].sort(([left], [right]) => left - right)) {
        series.push({ bucketStartMs, bucketEndMs: bucket.bucketEndMs, totals: yield* aggregate(bucket.rows, costMode, shouldYield) });
    }
    return series;
}

function* rankBreakdown(rows: readonly ScopedUsageContribution[], dimension: TeamCredentialUsageBreakdownDimensionV1,
    visibility: Parameters<typeof breakdownKey>[2], costMode: UsageCostMode, shouldYield: () => boolean) {
    const groups = new Map<string, ScopedUsageContribution[]>();
    for (const row of rows) {
        const key = breakdownKey(row, dimension, visibility) ?? 'unknown';
        const group = groups.get(key);
        if (group) group.push(row);
        else groups.set(key, [row]);
        if (shouldYield()) yield;
    }
    const ranked = [];
    for (const [key, group] of groups) {
        const totals = yield* aggregate(group, costMode, shouldYield);
        ranked.push({ key, totals, measuredTokens: resolveUsageMeasuredTokens(totals.tokens).total });
    }
    return ranked.sort((left, right) => compareUsageMeasurementsDescending(left.measuredTokens, right.measuredTokens)
        || right.totals.requestCount - left.totals.requestCount
        || left.key.localeCompare(right.key)).map(({ key, totals }) => ({ key, totals }));
}

/**
 * The query a breakdown cursor is bound to, at a fixed width.
 *
 * The codec only ever compares this value for equality, so a digest binds the
 * cursor to exactly the same query the literal identity did. Width matters:
 * both the query identity and its breakdown anchor must fit the shared codec
 * without limiting the resource or model identities returned in the page.
 */
function usageBreakdownCursorQueryKey(input: TeamCredentialUsageQueryInputV1): string {
    return createHash('sha256').update(JSON.stringify([
        'team-credential-usage-breakdown:v2', input.resourceId ?? input.subject, input.startMs, input.endMs,
        input.granularity, input.costMode, input.breakdown ?? null,
    ]), 'utf8').digest('base64url');
}

function usageBreakdownCursorAnchor(key: string): string {
    return createHash('sha256').update(key, 'utf8').digest('base64url');
}

/**
 * Resolves display-safe labels for exactly the slices the viewer is already
 * authorized to see. Labels never widen authorization: member names come from
 * the Account display owner and external-key labels from their recipient-only
 * private-label projection — never digests, source internals, or unreadable Sessions.
 */
async function resolveBreakdownLabelsInTx(
    tx: Tx,
    input: Readonly<{
        dimension: TeamCredentialUsageBreakdownDimensionV1;
        keys: readonly string[];
        resourceId?: string;
        recipientAccountId: string;
    }>,
): Promise<ReadonlyMap<string, string | PrivateLabelReadV1>> {
    const keys = [...new Set(input.keys)];
    if (keys.length === 0) return new Map();
    if (input.dimension === 'session' && keys.includes(UNAVAILABLE_SESSION_KEY)) {
        return new Map([[UNAVAILABLE_SESSION_KEY, 'Unavailable session']]);
    }
    if (input.dimension === 'worker_machine' && keys.includes(UNAVAILABLE_WORKER_MACHINE_KEY)) {
        return new Map([[UNAVAILABLE_WORKER_MACHINE_KEY, 'Unavailable machine']]);
    }
    if (input.dimension === 'member') {
        const accounts: Array<{ id: string; name: string | null; username: string | null }> = [];
        for (const chunk of portableQueryChunks({ values: keys, bindingsPerValue: 1 })) {
            accounts.push(...await tx.account.findMany({
                where: { id: { in: [...chunk] } },
                select: { id: true, name: true, username: true },
            }));
        }
        return new Map(accounts.flatMap((account) => {
            const displayName = resolveAccountDisplayLabelV1(account);
            return displayName ? [[account.id, displayName] as const] : [];
        }));
    }
    if (input.dimension === 'external_api_key') {
        const keys_: Array<{ id: string; label: string }> = [];
        for (const chunk of portableQueryChunks({ values: keys, bindingsPerValue: 1, fixedBindings: 1 })) {
            keys_.push(...await tx.teamCredentialExternalApiKey.findMany({
                where: { id: { in: [...chunk] }, resourceId: input.resourceId },
                select: { id: true, label: true },
            }));
        }
        return new Map(keys_.flatMap((key) => {
            const label = projectTeamCredentialExternalApiKeyLabelForRecipient({
                serialized: key.label,
                recipientAccountId: input.recipientAccountId,
            });
            return label === null ? [] : [[key.id, label] as const];
        }));
    }
    return new Map();
}

type TeamCredentialUsageFailure = { ok: false; error: 'not_found_or_not_visible' | 'forbidden' | 'invalid_resource_input' | 'team_seat_required'
    | 'team_authentication_required' | 'team_authentication_policy_unavailable' | 'cost_limit_unavailable' };

function readCredentialUsagePages(tx: Tx, where: Prisma.UsageEventWhereInput, isReaderClosed?: () => boolean) {
    return readUsageCursorPages<ScopedUsageEventDbRow>((cursor, take) => tx.usageEvent.findMany({
        where: cursor ? { AND: [where, {
            observedAt: { gte: cursor.observedAt },
            OR: [
                { observedAt: { gt: cursor.observedAt } },
                { observedAt: cursor.observedAt, createdAt: { gt: cursor.createdAt } },
                { observedAt: cursor.observedAt, createdAt: cursor.createdAt, id: { gt: cursor.id } },
            ],
        }] } : where,
        select: SCOPED_USAGE_EVENT_DB_ROW_SELECT,
        orderBy: [{ observedAt: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
        take,
    }), isReaderClosed);
}

export async function queryTeamCredentialUsage(
    accountId: string,
    input: TeamCredentialUsageQueryInputV1,
    authentication: TeamOperationAuthenticationContext,
    isReaderClosed?: () => boolean,
): Promise<TeamCredentialUsageQueryResultV1 | TeamCredentialUsageFailure> {
    assertUsageReaderOpen(isReaderClosed);
    const project = <T>(steps: (shouldYield: () => boolean) => Generator<void, T, void>) =>
        completeUsageAnalyticsProjection(inUsageAnalyticsSlices(steps), isReaderClosed);
    const snapshot = await inReadSnapshot(async (tx) => {
        assertUsageReaderOpen(isReaderClosed);
        const auth = await authorizeTeamCredentialUsageSubjectInTx(tx, accountId, input, authentication);
        if (!auth.ok) return auth;
        const resourceIds = auth.resourceIds === null ? null : new Set(auth.resourceIds);
        const inSubject = (id: ScopedUsageEventRow['teamCredentialResourceId']) => id != null
            && (resourceIds === null || resourceIds.has(id));
        // Read sessionless events through the resource index. The Session
        // relation below already provides each session-bound event in range
        // and its earlier history for cumulative accounting.
        const scopes: Array<{ in: string[] } | { not: null }> = [];
        if (auth.resourceIds === null) scopes.push({ not: null });
        else {
            // These IDs also select readable Sessions below. Reuse the Session
            // access owner's bind budget, which reserves room for its predicate;
            // Prisma cannot auto-batch that predicate's negation filters.
            for (let index = 0; index < auth.resourceIds.length; index += SESSION_ACCESS_SESSION_BATCH_SIZE) {
                scopes.push({ in: auth.resourceIds.slice(index, index + SESSION_ACCESS_SESSION_BATCH_SIZE) });
            }
        }
        const resourceWheres = scopes.map(scope => ({
            teamCredentialResourceId: scope,
            observedAt: { gte: new Date(input.startMs), lte: new Date(input.endMs) },
            ...(auth.manager ? {} : { teamCredentialActorAccountId: accountId }),
        } satisfies Prisma.UsageEventWhereInput));
        // The fold owns replay order. Retain the read order for coverage and
        // normalize a row only once when several resource scopes reach it.
        const normalize = createScopedUsageEventRowNormalizer();
        const corridor = new Map<string, ScopedUsageEventRow>();
        const read = async (where: Prisma.UsageEventWhereInput) => {
            for await (const page of readCredentialUsagePages(tx, where, isReaderClosed)) {
                for (const row of page) if (!corridor.has(row.id)) corridor.set(row.id, normalize(row));
            }
        };
        for (const where of resourceWheres) {
            await read({ ...where, sessionId: null });
        }
        // Relational Session selection keeps the parameter set independent of
        // the number of Sessions. Its own read has no competing range OR arm.
        for (const resourceWhere of resourceWheres) {
            await read({ session: { usageEvents: { some: resourceWhere } }, observedAt: { lte: new Date(input.endMs) } });
        }
        const inRange = (row: Pick<ScopedUsageEventRow,
            'teamCredentialResourceId' | 'observedAt' | 'teamCredentialActorAccountId'>) => inSubject(row.teamCredentialResourceId)
            && row.observedAt.getTime() >= input.startMs && row.observedAt.getTime() <= input.endMs
            && (auth.manager || row.teamCredentialActorAccountId === accountId);
        const scopedRows = [...corridor.values()];
        corridor.clear();
        const rows = scopedRows.filter(inRange);
        const { bucketAttributions } = await project(shouldYield => resolveScopedUsageContributionsSteps(
            scopedRows, undefined, undefined, shouldYield,
        ));
        const costMode = input.costMode;
        const selected = bucketAttributions.filter(inRange);
        const catalog = selected.length === 0 ? null
            : resolveCapturedUsageModelPriceCatalog(await captureUsageModelPriceCatalog(tx));
        const totalContributions = catalog === null ? selected
            : await project(shouldYield => priceTeamUsageContributions(catalog, selected, costMode, shouldYield));
        // Source-member and broker-Machine identities are administration
        // knowledge. Normal resource detail hides the broker from members, so
        // usage cannot become a side channel that reveals it.
        const authorizedBreakdown = input.breakdown !== undefined && canReadTeamCredentialUsageBreakdownV1(input.breakdown, auth.manager)
            ? input.breakdown
            : undefined;
        // A Home aggregate includes every use. Only resources whose audience
        // is known to the viewer can contribute identifiable breakdown rows.
        let breakdownContributions = totalContributions;
        if (authorizedBreakdown && input.subject?.kind === 'home') {
            const ids = [...new Set(totalContributions.flatMap(row =>
                row.teamCredentialResourceId == null ? [] : [row.teamCredentialResourceId]))];
            const visible = new Set<string>();
            for (const chunk of portableQueryChunks({ values: ids, bindingsPerValue: 1, fixedBindings: 2 })) {
                const resources = await tx.teamCredentialResource.findMany({
                    where: { id: { in: [...chunk] }, OR: [
                        { teamId: { not: null } },
                        { custodianAccountId: accountId },
                        { accountGrants: { some: { accountId } } },
                    ] },
                    select: { id: true },
                });
                for (const { id } of resources) visible.add(id);
                const remaining = chunk.filter(id => !visible.has(id));
                if (remaining.length > 0) {
                    const retainedTeamIds = await readRetainedTeamCredentialResourceIdsInTx(tx, { resourceIds: remaining });
                    for (const id of retainedTeamIds) visible.add(id);
                }
            }
            breakdownContributions = totalContributions.filter(row =>
                row.teamCredentialResourceId != null && visible.has(row.teamCredentialResourceId));
        }
        const needsReadableSessions = authorizedBreakdown === 'session'
            || (authorizedBreakdown === 'worker_machine' && !auth.manager);
        const readableSessionIds = new Set<string>();
        if (needsReadableSessions) {
            const sessionResourceIds = new Set<string>();
            let hasCandidateSession = false;
            for (const row of breakdownContributions) {
                if (!row.sessionId) continue;
                hasCandidateSession = true;
                if (row.teamCredentialResourceId) sessionResourceIds.add(row.teamCredentialResourceId);
            }
            if (hasCandidateSession) {
                const access = await resolveEffectiveSessionAccessWhere({
                    mode: 'effective_access_v1', tx, accountId, capability: 'readTranscript',
                    authentication: {
                        env: authentication.env ?? process.env,
                        authority: authentication.authenticationAuthority,
                        authenticationEvidence: authentication.authenticationEvidence,
                    },
                });
                const sessionResourceWheres = auth.resourceIds !== null
                    && sessionResourceIds.size > 0
                    && sessionResourceIds.size < auth.resourceIds.length
                    ? (() => {
                        const activeIds = [...sessionResourceIds];
                        const narrowed: Prisma.UsageEventWhereInput[] = [];
                        for (let index = 0; index < activeIds.length; index += SESSION_ACCESS_SESSION_BATCH_SIZE) {
                            narrowed.push({
                                teamCredentialResourceId: { in: activeIds.slice(index, index + SESSION_ACCESS_SESSION_BATCH_SIZE) },
                                observedAt: { gte: new Date(input.startMs), lte: new Date(input.endMs) },
                                ...(auth.manager ? {} : { teamCredentialActorAccountId: accountId }),
                            });
                        }
                        return narrowed;
                    })()
                    : resourceWheres;
                const readable = [];
                for (const resourceWhere of sessionResourceWheres) {
                    readable.push(...await tx.session.findMany({
                        where: { AND: [{ usageEvents: { some: resourceWhere } }, access.where] },
                        select: withSessionContentSelect({ id: true, ...SESSION_TRANSCRIPT_PUBLICATION_SELECT }),
                    }).then(decodeSessionStoredContent));
                }
                for (const session of readable) {
                    // The portable database predicate is deliberately broader than
                    // publication admission; retain its canonical runtime guard.
                    if (session.accountId === accountId || isSessionTranscriptShareable(session)) readableSessionIds.add(session.id);
                }
            }
        }
        const rankedBreakdown = authorizedBreakdown
            ? await project(shouldYield => rankBreakdown(breakdownContributions, authorizedBreakdown,
                { manager: auth.manager, readableSessionIds }, costMode, shouldYield))
            : undefined;
        const cursorQueryKey = usageBreakdownCursorQueryKey(input);
        const decodedCursor = input.cursor ? decodeTeamKeysetCursorV1(input.cursor, cursorQueryKey) : null;
        const afterAnchor = decodedCursor?.status === 'ok' ? readTeamKeysetTextV1(decodedCursor.parts[0]) : null;
        if (input.cursor && (decodedCursor?.status !== 'ok' || afterAnchor === null)) {
            return { ok: false as const, error: 'invalid_resource_input' as const };
        }
        const pageStart = afterAnchor === null || !rankedBreakdown
            ? 0
            : rankedBreakdown.findIndex((entry) => usageBreakdownCursorAnchor(entry.key) === afterAnchor) + 1;
        if (afterAnchor !== null && (!rankedBreakdown || pageStart === 0)) {
            return { ok: false as const, error: 'invalid_resource_input' as const };
        }
        const grouped = rankedBreakdown?.slice(pageStart, pageStart + 50);
        const lastBreakdown = grouped?.[grouped.length - 1];
        const nextCursor = rankedBreakdown && pageStart + 50 < rankedBreakdown.length && lastBreakdown
            ? encodeTeamKeysetCursorV1({ queryKey: cursorQueryKey, parts: [usageBreakdownCursorAnchor(lastBreakdown.key)] })
            : null;
        const breakdownLabels = grouped && authorizedBreakdown
            ? await resolveBreakdownLabelsInTx(tx, {
                dimension: authorizedBreakdown,
                keys: grouped.map((entry) => entry.key),
                resourceId: input.resourceId,
                recipientAccountId: accountId,
            })
            : null;
        const resourceId = input.resourceId;
        const serializedLimits = resourceId === undefined ? [] : await (async () => {
            const limits = await tx.teamCredentialUsageLimit.findMany({
                where: { resourceId, ...(auth.manager ? {} : { enabled: true }) },
                select: TEAM_CREDENTIAL_USAGE_LIMIT_SELECT,
                orderBy: { createdAt: 'asc' },
            });
            const visibleLimits = auth.manager ? limits : await (async () => {
                const groupIds = auth.resource.teamId === null ? new Set<string>() : new Set(await resolveEffectiveTeamGroupIdsForAccountInTx(tx, {
                    teamId: auth.resource.teamId,
                    accountId,
                }));
                return limits.filter((limit) => limit.subjectKind === 'resource'
                    || limit.subjectKind === 'each_member'
                    || (limit.subjectKind === 'team_member' && limit.subjectId === accountId)
                    || (limit.subjectKind === 'team_group' && groupIds.has(limit.subjectId)));
            })();
            const typedVisibleLimits = parseUsageLimitRows(visibleLimits);
            const limitEvaluation = await projectTeamCredentialUsageLimitsInTx(tx, {
                resourceId,
                custodianAccountId: auth.resource?.custodianAccountId,
                actorAccountId: accountId,
                limits: typedVisibleLimits,
            });
            if (!limitEvaluation.ok && 'unavailable' in limitEvaluation) {
                return { ok: false as const, error: 'cost_limit_unavailable' as const };
            }
            const limitDecisions = new Map(limitEvaluation.applied.map((decision) => [decision.limitId, decision]));
            return typedVisibleLimits.map((limit) => {
                const decision = limitDecisions.get(limit.id);
                if (!decision) throw new Error(`Team credential usage limit was not projected: ${limit.id}`);
                return projectTeamCredentialUsageLimitV1(limit, decision);
            });
        })();
        if (!Array.isArray(serializedLimits)) return serializedLimits;
        const resourceDisplayName = auth.resource === null ? null
            : projectTeamCredentialResourceDisplayNameForRecipient({
                serialized: auth.resource.displayName,
                recipientAccountId: accountId,
            });
        return {
            ok: true as const,
            rows, totalContributions, directUsePossible: auth.directUsePossible,
            resourceDisplayName,
            breakdown: grouped?.map((entry) => {
                const label = breakdownLabels?.get(entry.key);
                return label === undefined
                    ? entry
                    : typeof label === 'string'
                        ? { ...entry, label }
                        : { ...entry, privateLabel: label };
            }),
            nextCursor,
            limits: serializedLimits,
        };
    });
    if (!snapshot.ok) return snapshot;
    const { rows, totalContributions, directUsePossible, resourceDisplayName, breakdown, nextCursor, limits } = snapshot;
    const { costMode } = input;
    // The remaining projections use only captured evidence. Release the read
    // connection before calculating the overall totals, coverage and series.
    const { totals, pricedEventIds } = await project(function* (shouldYield) {
        const resolvedCosts = resolveUsageContributionCosts(totalContributions, costMode);
        const totals = yield* aggregate(totalContributions, costMode, shouldYield, resolvedCosts);
        const pricedEventIds = new Set<string>();
        for (const [index, cost] of resolvedCosts.entries()) {
            if ((cost as AggregatedUsageCost)[usageCostAggregationBasis]?.covered || resolveUsageCostBasis(cost, costMode)) {
                for (const id of totalContributions[index]!.contributingEventIds) pricedEventIds.add(id);
            }
            if (shouldYield()) yield;
        }
        return { totals, pricedEventIds };
    });
    const coverage = await project(shouldYield => projectTeamCredentialUsageCoverageSteps(rows, {
        directUsePossible,
        pricedEventIds,
    }, shouldYield));
    return admitResponse(TeamCredentialUsageQueryResultV1Schema, {
        v: 1 as const,
        ...(resourceDisplayName === null ? {} : { resourceDisplayName }),
        totals,
        coverage,
        series: await project(shouldYield => buildSeries(totalContributions, input.granularity, costMode, shouldYield)),
        breakdown,
        nextCursor,
        limits,
    });
}
