import { createHash } from 'node:crypto';
import { buildQualifiedConnectedAccountLocalSubjectId } from '@happier-dev/protocol/connect/qualified-connected-account-persistence';
import type { Prisma, UsageCounted, UsageCountedSource } from '@prisma/client';
import type {
    UsageAccountingCoverageReason, UsageAccountingMetadata, UsageAnalyticsContribution,
    UsageObservationCost, UsageObservationTokens,
} from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { joinedUsageContributions, usageContextOrder, type UsageContextOrder } from '@happier-dev/protocol/usage/usageJoinedContributions';
import { usagePricingTokenState } from '@happier-dev/protocol/usage/usagePricingPopulation';
import { readUsagePricingTokenCategories } from '@happier-dev/protocol/usage/usageTokenCategories';
import { readUsageMoney, usageMoneyToNumber, withUsageMoney } from '@happier-dev/protocol/usage/usageMoney';
import { nativeUsageCoverageKey } from '../nativeUsageSourceCoverage';
import { readUsageRetentionAffectedSinceMs, usageRetentionBoundaryScope } from '../usageRetentionBoundary';
import { usageRowRecordCount, type UsageSum } from '../usageSum';
import { projectScopedUsageContribution } from '../query/buildUsageResultProjection';
import type { createUsageCoverageEvidence } from '../query/projectUsageCoverageEvidence';
import { resolveUsageContributionSourceContext, type ScopedUsageContribution, type ScopedUsageEventRow } from '../query/resolveScopedUsageContributions';
import { isPublicEligibleUsageRow, readScopedUsageAccountingEvidence } from '../query/scopedUsageEventRow';

export const usageCountedSourceColumns = [
    'agentId', 'modelId', 'backendMode', 'projectKey', 'workspaceId', 'machineId', 'source', 'path',
    'execution', 'billingContext', 'costSource', 'currency', 'providerId', 'providerConnectionId',
    'providerAttribution', 'providerSource', 'connectedAccount', 'publicEligible', 'nativeSourceKey',
] as const;

export const usageCountedAmountColumns = [
    'inputTokens', 'outputTokens', 'reasoningTokens', 'cacheReadTokens', 'cacheWriteTokens', 'totalTokens',
    'measuredTokens', 'categoryInputTokens', 'categoryOutputTokens', 'categoryReasoningTokens',
    'categoryCacheReadTokens', 'categoryCacheWriteTokens', 'categoryTotalTokens', 'longCacheWriteTokens',
    'reportedPicoUsd', 'estimatedPicoUsd', 'invoicePicoUsd',
] as const;

type SourceColumn = typeof usageCountedSourceColumns[number];
type RowWithDescription = UsageCounted & { description: UsageCountedSource };
export type UsageCountedRow = UsageCounted & Pick<UsageCountedSource, SourceColumn | 'amountMask'>;
export type UsageCountedRowInput = Omit<Prisma.UsageCountedCreateManyInput, 'id' | 'sourceId'>
    & Pick<Prisma.UsageCountedSourceCreateManyInput, Exclude<SourceColumn, 'connectedAccount'>>
    & { connectedAccount?: NonNullable<UsageAnalyticsContribution['connectedAccount']>; pricingTokenState?: number };

export function flattenUsageCountedRow({ description, ...fact }: RowWithDescription): UsageCountedRow {
    const { id: _sourceId, accountId: _sourceAccount, identity: _identity, ...dimensions } = description;
    return { ...fact, ...dimensions };
}

export function usageCountedRowKey(row: Pick<UsageCountedRowInput, 'evidenceOrderId' | 'contributionId'>): string {
    return row.contributionId == null ? `w:${row.evidenceOrderId}` : `c:${row.contributionId}`;
}

export function usageCountedAmountMask(row: UsageCountedRowInput): number {
    let mask = (row.pricingTokenState ?? 0) << usageCountedAmountColumns.length;
    for (const [index, column] of usageCountedAmountColumns.entries()) {
        if (row[column] != null) mask |= 1 << index;
    }
    return mask;
}

export function usageCountedSourceIdentity(row: UsageCountedRowInput, amountMask: number): string {
    const values = usageCountedSourceColumns.map(column => {
        if (column !== 'connectedAccount') return row[column] ?? null;
        return row.connectedAccount ? buildQualifiedConnectedAccountLocalSubjectId(row.connectedAccount) : null;
    });
    return createHash('sha256').update(JSON.stringify([values, amountMask])).digest('hex');
}

type CoverageWitness = Parameters<ReturnType<typeof createUsageCoverageEvidence>['add']>[0]
    & { nativeSourceKey?: string };
type MoneyField = 'reportedUsd' | 'estimatedUsd' | 'invoiceUsd';

function toPicoUsd(cost: UsageObservationCost, field: MoneyField): bigint | null {
    const value = cost[field];
    if (value == null) return null;
    const { units, scale } = readUsageMoney(cost, field, value);
    if (scale <= 12) return units * 10n ** BigInt(12 - scale);
    const divisor = 10n ** BigInt(scale - 12);
    return (units + divisor / 2n) / divisor;
}

type RowDimensions = Pick<ScopedUsageEventRow, 'id' | 'observedAt' | 'createdAt' | 'sessionId' | 'turnId'
    | 'agentId' | 'modelId' | 'backendMode' | 'projectKey' | 'workspaceId' | 'machineId' | 'source'
    | 'metadata' | 'teamCredentialResourceId' | 'teamCredentialActorAccountId'
    | 'teamCredentialExternalApiKeyId' | 'teamCredentialSourceCredentialId'>;

function rowDimensions(scope: { accountId: string; conversationId: string }, row: RowDimensions): UsageCountedRowInput {
    return { ...scope, observedAt: row.observedAt, createdAt: row.createdAt, lastAt: row.observedAt,
        sessionId: row.sessionId, turnId: row.turnId, agentId: row.agentId, modelId: row.modelId, backendMode: row.backendMode,
        projectKey: row.projectKey, workspaceId: row.workspaceId, machineId: row.machineId, source: row.source,
        path: 'unknown', events: 0, contributions: 0, publicEligible: isPublicEligibleUsageRow(row) };
}

/** A coverage witness may have no contribution, for example a repeated checkpoint or retention boundary. */
export function toUsageCountedRow(scope: { accountId: string; conversationId: string },
    input: { contribution: ScopedUsageContribution; publicEligible?: boolean; modelChanges: number } | { evidence: ScopedUsageEventRow }): UsageCountedRowInput {
    if ('evidence' in input) {
        const { evidence } = input;
        const { accounting, subject } = readScopedUsageAccountingEvidence(evidence);
        const affectedSince = readUsageRetentionAffectedSinceMs(evidence);
        return { ...rowDimensions(scope, evidence), ...resolveUsageContributionSourceContext(evidence),
            status: accounting?.status, historyComplete: accounting?.historyComplete,
            asOfMs: accounting?.asOfMs == null ? null : BigInt(accounting.asOfMs),
            nativeSourceKey: subject ? nativeUsageCoverageKey(scope.accountId, subject) : null,
            records: usageRowRecordCount(evidence), evidenceOrderId: evidence.id,
            retentionBoundary: evidence.scope === usageRetentionBoundaryScope,
            affectedSinceMs: affectedSince === null ? null : BigInt(affectedSince) };
    }
    const { contribution } = input;
    const row = projectScopedUsageContribution(contribution) as UsageAnalyticsContribution & UsageContextOrder;
    const { tokens, tokenCategories, cost } = row;
    const joined = contribution[joinedUsageContributions];
    const contextOrder = row[usageContextOrder];
    return { ...rowDimensions(scope, contribution), contributionId: row.id, modelChanges: input.modelChanges,
        pricingTokenState: usagePricingTokenState(readUsagePricingTokenCategories(row), tokens),
        publicEligible: input.publicEligible ?? isPublicEligibleUsageRow(contribution),
        lastAt: new Date(joined?.lastAtMs ?? row.observedAtMs),
        contextCreatedAt: contextOrder && new Date(contextOrder.createdAtMs), contextOrderId: contextOrder?.id,
        path: row.sourceContext?.path ?? 'unknown', execution: row.sourceContext?.execution,
        providerId: row.providerId, providerConnectionId: row.providerConnectionId,
        providerAttribution: row.providerAttribution, providerSource: row.providerSource,
        connectedAccount: row.connectedAccount ?? undefined,
        inputTokens: tokens.input, outputTokens: tokens.output, reasoningTokens: tokens.reasoning,
        cacheReadTokens: tokens.cacheRead, cacheWriteTokens: tokens.cacheWrite, totalTokens: tokens.total,
        measuredTokens: tokens.measured?.total,
        categoryInputTokens: tokenCategories?.input, categoryOutputTokens: tokenCategories?.output,
        categoryReasoningTokens: tokenCategories?.reasoning, categoryCacheReadTokens: tokenCategories?.cacheRead,
        categoryCacheWriteTokens: tokenCategories?.cacheWrite, categoryTotalTokens: tokenCategories?.total,
        longCacheWriteTokens: tokenCategories?.longCacheWrite,
        reportedPicoUsd: toPicoUsd(cost, 'reportedUsd'), estimatedPicoUsd: toPicoUsd(cost, 'estimatedUsd'),
        invoicePicoUsd: toPicoUsd(cost, 'invoiceUsd'), costBreakdown: cost.breakdown,
        billingContext: cost.billingContext, costSource: cost.costSource, currency: cost.currency,
        reportedTotalId: cost.reportedTotalId, reportedTotalContributionIds: cost.reportedTotalContributionIds,
        contextUsedTokens: row.context?.usedTokens, contextWindowTokens: row.context?.windowTokens,
        events: row.eventCount ?? 0, contributions: joined?.count ?? 1, coverageReasons: contribution.coverageReasons && [...contribution.coverageReasons] };
}

export type UsageCountedContributionRow = Pick<UsageCountedRow, typeof usageCountedAmountColumns[number]
    | Exclude<SourceColumn, 'nativeSourceKey' | 'publicEligible'>
    | 'contributionId' | 'events' | 'contributions' | 'observedAt' | 'lastAt' | 'contextCreatedAt' | 'contextOrderId'
    | 'sessionId' | 'turnId' | 'costBreakdown' | 'reportedTotalId' | 'reportedTotalContributionIds'
    | 'contextUsedTokens' | 'contextWindowTokens'>;

function countedCost(row: UsageCountedContributionRow): UsageObservationCost {
    const exact = (units: bigint | null) => units === null ? undefined : { units, scale: 12 };
    const reportedUsd = exact(row.reportedPicoUsd);
    const estimatedUsd = exact(row.estimatedPicoUsd);
    const invoiceUsd = exact(row.invoicePicoUsd);
    return withUsageMoney({
        reportedUsd: reportedUsd === undefined ? null : usageMoneyToNumber(reportedUsd),
        estimatedUsd: estimatedUsd === undefined ? null : usageMoneyToNumber(estimatedUsd),
        invoiceUsd: invoiceUsd === undefined ? null : usageMoneyToNumber(invoiceUsd),
        currency: row.currency ?? 'USD',
        billingContext: (row.billingContext ?? undefined) as UsageObservationCost['billingContext'],
        costSource: (row.costSource ?? undefined) as UsageObservationCost['costSource'],
        breakdown: (row.costBreakdown ?? undefined) as UsageObservationCost['breakdown'],
        reportedTotalId: row.reportedTotalId ?? undefined,
        reportedTotalContributionIds: (row.reportedTotalContributionIds ?? undefined) as UsageObservationCost['reportedTotalContributionIds'],
    }, { reportedUsd, estimatedUsd, invoiceUsd });
}

/** Read the narrow accounting operands which the contribution and coverage projectors already accept. */
export function fromUsageCountedRow(row: UsageCountedRow): {
    contribution?: UsageAnalyticsContribution;
    evidence?: CoverageWitness;
    coverageReasons: readonly UsageAccountingCoverageReason[];
} {
    const coverageReasons = (row.coverageReasons ?? []) as UsageAccountingCoverageReason[];
    let evidence: CoverageWitness | undefined;
    if (row.records !== null || row.retentionBoundary) {
        const observedAt = row.evidenceAt ?? row.observedAt;
        const metadata = row.retentionBoundary ? { retentionAffectedSinceMs: row.affectedSinceMs === null ? null : Number(row.affectedSinceMs) }
            : row.records === null ? undefined : {
                usageSum: { role: 'replies', records: row.records, counted: row.records,
                    fromMs: observedAt.getTime(), newest: { key: row.evidenceOrderId ?? String(row.id), atMs: row.lastAt.getTime() } } satisfies UsageSum,
            };
        evidence = { id: row.evidenceOrderId ?? String(row.id), observedAt, createdAt: row.evidenceCreatedAt ?? row.createdAt,
            machineId: row.machineId, source: row.source, metadata, scope: row.retentionBoundary ? usageRetentionBoundaryScope : undefined,
            nativeSourceKey: row.nativeSourceKey ?? undefined,
            accountingEvidence: {
                subject: null,
                accounting: { path: row.path as UsageAccountingMetadata['path'], status: (row.status ?? undefined) as UsageAccountingMetadata['status'],
                    historyComplete: row.historyComplete ?? undefined, asOfMs: row.asOfMs === null ? undefined : Number(row.asOfMs) },
            },
        };
    }
    return { coverageReasons, evidence, contribution: fromUsageCountedContribution(row) };
}

export function fromUsageCountedContribution(row: UsageCountedContributionRow): UsageAnalyticsContribution | undefined {
    if (row.contributionId === null) return undefined;
    const tokens: UsageObservationTokens = { input: row.inputTokens, output: row.outputTokens, reasoning: row.reasoningTokens,
        cacheRead: row.cacheReadTokens, cacheWrite: row.cacheWriteTokens, total: row.totalTokens };
    const categories = { input: row.categoryInputTokens, output: row.categoryOutputTokens, reasoning: row.categoryReasoningTokens,
        cacheRead: row.categoryCacheReadTokens, cacheWrite: row.categoryCacheWriteTokens, total: row.categoryTotalTokens,
        longCacheWrite: row.longCacheWriteTokens ?? undefined };
    type SourceContext = NonNullable<UsageAnalyticsContribution['sourceContext']>;
    const sourceContext: SourceContext = { path: row.path as SourceContext['path'], execution: (row.execution ?? 'unknown') as SourceContext['execution'] };
    const contribution: UsageAnalyticsContribution & UsageContextOrder = {
        id: row.contributionId, observedAtMs: row.observedAt.getTime(), eventCount: row.events,
        sessionId: row.sessionId, turnId: row.turnId, agentId: row.agentId, modelId: row.modelId,
        backendMode: row.backendMode, projectKey: row.projectKey, workspaceId: row.workspaceId, machineId: row.machineId, source: row.source,
        providerId: row.providerId as UsageAnalyticsContribution['providerId'], providerConnectionId: row.providerConnectionId,
        providerAttribution: (row.providerAttribution ?? undefined) as UsageAnalyticsContribution['providerAttribution'],
        providerSource: (row.providerSource ?? undefined) as UsageAnalyticsContribution['providerSource'],
        connectedAccount: row.connectedAccount as UsageAnalyticsContribution['connectedAccount'],
        sourceContext, tokens: row.measuredTokens === null ? tokens : { ...tokens, measured: { total: row.measuredTokens, fromParts: true } },
        ...(Object.values(categories).some(value => value != null) ? { tokenCategories: categories } : {}),
        cost: countedCost(row), context: { usedTokens: row.contextUsedTokens, windowTokens: row.contextWindowTokens },
        ...(row.contextCreatedAt && row.contextOrderId !== null ? {
            [usageContextOrder]: { atMs: row.lastAt.getTime(), createdAtMs: row.contextCreatedAt.getTime(), id: row.contextOrderId },
        } : {}),
    };
    return row.contributions === 1 ? contribution : Object.assign(contribution, {
        [joinedUsageContributions]: { count: row.contributions, lastAtMs: row.lastAt.getTime(),
            turns: row.sessionId && row.turnId ? [{ sessionId: row.sessionId, turnId: row.turnId, executions: [sourceContext.execution] }] : [],
            withoutTurn: !row.sessionId || !row.turnId },
    });
}
