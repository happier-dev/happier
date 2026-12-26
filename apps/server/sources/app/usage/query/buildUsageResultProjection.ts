import type { UsageAccountingCoverageReason, UsageAnalyticsBreakdownDimension, UsageAnalyticsContribution, UsageAnalyticsCoverage, UsageAnalyticsQueryRequest, UsageAnalyticsQueryResponse, UsageObservationTokens } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { projectUsageAnalyticsCoverage } from '@happier-dev/protocol/usage/usageLeaderProjection';
import { projectUsageContributionTokenCategories } from '@happier-dev/protocol/usage/usageActivityProjectionFacts';
import { readUsageRequestAttribution } from "@happier-dev/protocol/usage/usageAnalyticsContracts";
import { isScopedUsageTurnDelta, readScopedUsageAccountingEvidence } from './scopedUsageEventRow';
import { resolveUsageContributionDimensionKey } from "@happier-dev/protocol/usage/usageCost";
import { joinedUsageContributions, readJoinedUsageContributions, usageContextOrder, type UsageContextOrder } from '@happier-dev/protocol/usage/usageJoinedContributions';
import { hasWholeUsageTokenCategories, resolveObservedUsageTokenCategories } from "@happier-dev/protocol/usage/usageTokenCategories";
import { ProviderConnectionIdSchema, ProviderContributionKeySchema } from "@happier-dev/protocol/providers/ids";

import { usageContributionEventCount, type ScopedUsageContribution } from "./resolveScopedUsageContributions";
import { resolveUsageContributionSourceContext } from "./resolveScopedUsageContributions";
import { projectUsageCoverageEvidence, type UsageCoverageEvidence } from './projectUsageCoverageEvidence';

type RankedCoverage = UsageAnalyticsCoverage["ranked"][number];
type UsageContributionProviderAttribution = Pick<UsageAnalyticsContribution,
    'providerId' | 'providerConnectionId' | 'providerAttribution' | 'providerSource' | 'connectedAccount'>;

/** Resolve the response's witnessed source without treating current runtime dimensions as attribution. */
export function resolveUsageContributionProviderAttribution(row: ScopedUsageContribution): UsageContributionProviderAttribution {
    const { accounting } = readScopedUsageAccountingEvidence(row);
    // A counter remainder has no witnessed model-source attribution.
    const metadata = row.modelId && accounting?.path === "runtime"
        && isScopedUsageTurnDelta(row)
        && row.metadata && typeof row.metadata === "object" ? row.metadata : null;
    const captured = isScopedUsageTurnDelta(row) && accounting?.path === "runtime"
        ? readUsageRequestAttribution(row.metadata) : null;
    const source = captured?.turnId === row.turnId ? captured.source : null;
    const providerId = !source && metadata ? Reflect.get(metadata, "providerId") : undefined;
    const connectionId = !source && metadata ? Reflect.get(metadata, "providerConnectionId") : undefined;
    const provider = typeof providerId === "string" ? ProviderContributionKeySchema.safeParse(providerId) : undefined;
    const connection = typeof connectionId === "string" ? ProviderConnectionIdSchema.safeParse(connectionId) : undefined;
    return {
        providerId: source?.kind === "provider" ? source.providerId : provider?.success ? provider.data : null,
        providerConnectionId: source?.kind === "provider" ? source.providerConnectionId : connection?.success ? connection.data : null,
        providerAttribution: source ? "known" : "unknown",
        providerSource: source?.kind ?? "unknown",
        connectedAccount: source?.kind === "native" ? source.connectedAccount : null,
    };
}

export interface UsageResultProjectionInput {
    contributions: readonly ScopedUsageContribution[];
    evidenceRows: Parameters<typeof projectUsageCoverageEvidence>[0];
    coverageEvidence?: UsageCoverageEvidence;
    coverageReasons: readonly UsageAccountingCoverageReason[];
    missingDimensions?: UsageAnalyticsBreakdownDimension[];
    request: UsageAnalyticsQueryRequest;
    ranked?: readonly RankedCoverage[];
    timelineTruncated?: boolean;
}

export function projectScopedUsageContribution(row: ScopedUsageContribution): UsageAnalyticsContribution {
    return projectScopedUsageContributionWithCategories(row,
        resolveObservedUsageTokenCategories(row.tokens, readScopedUsageAccountingEvidence(row).accounting));
}

function projectScopedUsageContributionWithCategories(row: ScopedUsageContribution,
    categories: UsageObservationTokens | null): UsageAnalyticsContribution {
    const joined = readJoinedUsageContributions(row);
    const contextOrder = (row as UsageContextOrder)[usageContextOrder];
    return {
        id: row.id, eventCount: usageContributionEventCount(row), context: { usedTokens: row.contextUsedTokens, windowTokens: row.contextWindowTokens },
        observedAtMs: row.observedAt.getTime(), sessionId: row.sessionId, turnId: row.turnId,
        agentId: row.agentId, modelId: row.modelId, backendMode: row.backendMode, machineId: row.machineId ?? null, projectKey: row.projectKey,
        ...resolveUsageContributionProviderAttribution(row),
        workspaceId: row.workspaceId, source: row.source, sourceContext: resolveUsageContributionSourceContext(row), tokens: row.tokens, cost: row.cost,
        ...(categories ? { tokenCategories: categories } : {}),
        ...(joined ? { [joinedUsageContributions]: joined } : {}),
        ...(contextOrder ? { [usageContextOrder]: contextOrder } : {}),
    };
}

function createUsageCoverageProjector(coverageReasons: readonly UsageAccountingCoverageReason[],
    reasons: ReadonlySet<UsageAccountingCoverageReason>, sourceRows: UsageAnalyticsCoverage['sources'],
    missingDimensions: UsageAnalyticsBreakdownDimension[], historyComplete: boolean) {
    return (request: UsageAnalyticsQueryRequest, selectedRanked: readonly RankedCoverage[], timelineTruncated: boolean): UsageAnalyticsCoverage => {
        const selectedReasons = new Set(coverageReasons);
        if (timelineTruncated) selectedReasons.add('ranked_truncation');
        if (reasons.has('unknown_token_categories')) selectedReasons.add('unknown_token_categories');
        if (selectedRanked.some(entry => !entry.complete)) selectedReasons.add('ranked_truncation');
        for (const reason of reasons) selectedReasons.add(reason);
        return projectUsageAnalyticsCoverage({ reasons: [...selectedReasons], sources: sourceRows, missingDimensions,
            range: { ...request.dateRange, complete: historyComplete }, ranked: [...selectedRanked] }, request);
    };
}

/** Reconstructible contribution coverage operands; source evidence stays with its owner. */
export interface UsageResultCoverageFacts {
    coverageReasons: UsageAccountingCoverageReason[];
    missingDimensions: UsageAnalyticsBreakdownDimension[];
    unknownTokenCategories: boolean;
}

function coverageDimensions(request: UsageAnalyticsQueryRequest): UsageAnalyticsBreakdownDimension[] {
    return [...new Set<UsageAnalyticsBreakdownDimension>(['model', 'machine', ...request.breakdowns ?? []])];
}

export function* projectUsageResultDimensions(rows: readonly ScopedUsageContribution[], request: UsageAnalyticsQueryRequest,
    ranked: ReadonlySet<UsageAnalyticsBreakdownDimension>,
    scope: ReadonlySet<UsageAnalyticsBreakdownDimension>,
    shouldYield?: () => boolean) {
    const coverage = new Set(coverageDimensions(request));
    const dimensions = [...new Set([...ranked, ...scope, ...coverage])].map(dimension => ({
        dimension,
        checkCoverage: coverage.has(dimension),
        keys: ranked.has(dimension) || scope.has(dimension) ? new Set<string>() : undefined,
        projectMachines: scope.has(dimension) && dimension === 'project' ? new Map<string, Set<string>>() : undefined,
    }));
    const missing = new Set<UsageAnalyticsBreakdownDimension>();
    let active = dimensions;
    for (const row of rows) {
        let coverageOnlyResolved = false;
        for (const state of active) {
            const { dimension, keys, projectMachines } = state;
            const resolved = resolveUsageContributionDimensionKey(row, dimension);
            if (state.checkCoverage && !resolved) {
                missing.add(dimension);
                state.checkCoverage = false;
                coverageOnlyResolved ||= !keys;
            }
            const key = resolved ?? 'unknown';
            keys?.add(key);
            if (projectMachines && row.projectKey && row.machineId) {
                let machines = projectMachines.get(key);
                if (!machines) projectMachines.set(key, machines = new Set());
                machines.add(row.machineId);
            }
        }
        if (coverageOnlyResolved) {
            active = active.filter(state => state.keys || state.checkCoverage);
            if (active.length === 0) break;
        }
        if (shouldYield?.()) yield;
    }

    const dimensionCounts = new Map<UsageAnalyticsBreakdownDimension, number>();
    const scopeKeys: NonNullable<UsageAnalyticsQueryResponse['scopeKeys']> = [];
    for (const { dimension, keys, projectMachines } of dimensions) {
        if (keys) dimensionCounts.set(dimension, keys.size);
        if (scope.has(dimension) && keys) scopeKeys.push({
            dimension, keys: [...keys], ...(projectMachines && {
                projectMachines: Array.from(projectMachines, ([key, ids]) => ({ key, machineIds: [...ids] })),
            }),
        });
        yield;
    }
    return { dimensionCounts, scopeKeys, missingDimensions: [...coverage].filter(dimension => missing.has(dimension)) };
}

function createUsageResultCoverageProjector(facts: UsageResultCoverageFacts, evidence: UsageCoverageEvidence,
    request: UsageAnalyticsQueryRequest) {
    const reasons = new Set(facts.coverageReasons);
    if (facts.unknownTokenCategories) reasons.add('unknown_token_categories');
    const missing = new Set(facts.missingDimensions);
    const missingDimensions = coverageDimensions(request).filter(dimension => missing.has(dimension));
    if (missing.has('model')) reasons.add('unattributed_model');
    for (const reason of evidence.reasons) reasons.add(reason);
    const sourceRows = evidence.sources;
    const historyComplete = sourceRows.length > 0
        && sourceRows.every(source => source.status === 'available' && source.historyComplete === true)
        && !['missing_baseline', 'counter_discontinuity', 'ambiguous_overlap', 'incomplete_history']
            .some(reason => reasons.has(reason as UsageAccountingCoverageReason));
    return createUsageCoverageProjector(facts.coverageReasons, reasons, sourceRows, missingDimensions, historyComplete);
}

type UsageResultProjection = {
    coverage: UsageAnalyticsCoverage;
    contributions: NonNullable<UsageAnalyticsQueryResponse["contributions"]>;
    tokenCategories?: UsageObservationTokens;
    projectCoverage: (request: UsageAnalyticsQueryRequest, ranked: readonly RankedCoverage[], timelineTruncated: boolean) => UsageAnalyticsCoverage;
};

export function buildUsageResultProjection(input: UsageResultProjectionInput): UsageResultProjection {
    const steps = buildUsageResultProjectionSteps(input, () => false);
    let next = steps.next();
    while (!next.done) next = steps.next();
    return next.value;
}

/** Projects selected canonical contributions; it never reconciles or admits observations. */
export function* buildUsageResultProjectionSteps(input: UsageResultProjectionInput,
    shouldYield: () => boolean): Generator<void, UsageResultProjection, void> {
    let unknownTokenCategories = false;
    const contributions: UsageResultProjection['contributions'] = [];
    for (const row of input.contributions) {
        const categories = resolveObservedUsageTokenCategories(row.tokens, readScopedUsageAccountingEvidence(row).accounting);
        if (!hasWholeUsageTokenCategories(categories)) unknownTokenCategories = true;
        contributions.push(projectScopedUsageContributionWithCategories(row, categories));
        if (shouldYield()) yield;
    }
    let missingDimensions = input.missingDimensions;
    if (!missingDimensions) {
        const dimensions = projectUsageResultDimensions(input.contributions, input.request, new Set(), new Set());
        let next = dimensions.next();
        while (!next.done) next = dimensions.next();
        missingDimensions = next.value.missingDimensions;
    }
    const coverageFacts: UsageResultCoverageFacts = {
        coverageReasons: [...new Set(input.coverageReasons)],
        missingDimensions,
        unknownTokenCategories,
    };
    const tokenCategories = projectUsageContributionTokenCategories(contributions);
    const ranked = [...input.ranked ?? []];
    const evidence = input.coverageEvidence ?? projectUsageCoverageEvidence(input.evidenceRows, input.request.dateRange);
    // Monetary facts and selection belong to the protocol pricing projection.
    const projectCoverage = createUsageResultCoverageProjector(coverageFacts, evidence, input.request);
    return {
        coverage: projectCoverage(input.request, ranked, input.timelineTruncated === true),
        projectCoverage,
        contributions,
        ...(tokenCategories ? { tokenCategories } : {}),
    };
}
