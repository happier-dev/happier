import { canonicalUsageModelPriceId } from '@happier-dev/protocol/usage/usageModelPriceCatalog';
import type { UsageContributionOrder } from '@happier-dev/protocol/usage/usageJoinedContributions';
import { UsageContributionJoin } from '../query/joinUsageContributions';
import { resolveScopedUsageContributionsSteps, type ScopedUsageEventRow } from '../query/resolveScopedUsageContributions';
import { toUsageCountedRow, type UsageCountedRowInput } from './usageCountedRow';

function coverageKey(row: UsageCountedRowInput, quarter: string): string {
    return JSON.stringify([quarter, row.source, row.path, row.execution, row.status, row.machineId, row.nativeSourceKey,
        row.historyComplete, row.sessionId, row.modelId, row.agentId, row.projectKey, row.workspaceId, row.backendMode,
        row.publicEligible]);
}

function witnessOrder(left: UsageCountedRowInput, right: UsageCountedRowInput): number {
    return Number(left.observedAt) - Number(right.observedAt) || Number(left.createdAt) - Number(right.createdAt)
        || (left.evidenceOrderId ?? '').localeCompare(right.evidenceOrderId ?? '');
}

export function* foldUsageConversation(scope: { accountId: string; conversationId: string },
    rows: readonly ScopedUsageEventRow[], ownedIds: ReadonlySet<string>,
    shouldYield: () => boolean): Generator<void, UsageCountedRowInput[], void> {
    const contextOrder = new Map<string, UsageContributionOrder>();
    const folded = yield* resolveScopedUsageContributionsSteps(rows, undefined, undefined, shouldYield, undefined, {
        reordered(row, position) {
            contextOrder.set(row.id, { id: position.id, atMs: position.observedAt.getTime(), createdAtMs: position.createdAt.getTime() });
        },
    });
    const references = new Set<string>();
    for (const contribution of folded.totalContributions) {
        const { reportedTotalId, reportedTotalContributionIds } = contribution.cost;
        if (reportedTotalId !== undefined) references.add(reportedTotalId);
        for (const id of reportedTotalContributionIds ?? []) references.add(id);
        if (shouldYield()) yield;
    }
    const join = new UsageContributionJoin([0], true);
    const result: UsageCountedRowInput[] = [];
    const boundaries = new Map<string, UsageCountedRowInput>();
    const coverage = new Map<string, UsageCountedRowInput>();
    const evidenceById = new Map<string, { key: string; publicEligible: boolean }>();
    for (const row of rows) {
        if (ownedIds.has(row.id)) {
            const evidence = toUsageCountedRow(scope, { evidence: row });
            if (evidence.retentionBoundary) {
                boundaries.set(row.id, evidence);
            } else {
                const key = coverageKey(evidence, join.quarterOf(row.observedAt.getTime()));
                evidenceById.set(row.id, { key, publicEligible: evidence.publicEligible });
                const previous = coverage.get(key);
                if (previous === undefined) {
                    coverage.set(key, evidence);
                } else {
                    const first = witnessOrder(evidence, previous) < 0 ? evidence : previous;
                    const last = Number(previous.lastAt) >= Number(evidence.lastAt) ? previous : evidence;
                    const asOfMs = previous.asOfMs == null || (evidence.asOfMs != null && evidence.asOfMs > previous.asOfMs)
                        ? evidence.asOfMs : previous.asOfMs;
                    coverage.set(key, { ...first, lastAt: last.lastAt, asOfMs,
                        records: (previous.records ?? 0) + (evidence.records ?? 0) });
                }
            }
        }
        if (shouldYield()) yield;
    }
    let previousModel: string | null = null;
    for (const row of folded.totalContributions) {
        if (ownedIds.has(row.originEventId ?? row.id)) {
            const model = canonicalUsageModelPriceId(row.modelId);
            const modelChanges = model && previousModel && model !== previousModel ? 1 : 0;
            if (model) previousModel = model;
            join.add(row, { id: row.id, atMs: row.observedAt.getTime(), createdAtMs: row.createdAt.getTime() },
                references.has(row.id) || boundaries.has(row.id), undefined, contextOrder.get(row.id), modelChanges);
        }
        if (shouldYield()) yield;
    }
    yield* join.drain(shouldYield, (contribution, modelChanges) => {
        const origin = evidenceById.get(contribution.id);
        const publicEligible = (origin ?? evidenceById.get(contribution.originEventId ?? contribution.id))?.publicEligible
            ?? boundaries.get(contribution.id)?.publicEligible;
        const stored = toUsageCountedRow(scope, { contribution, publicEligible, modelChanges });
        const boundary = boundaries.get(contribution.id);
        if (boundary) {
            boundaries.delete(contribution.id);
            result.push({ ...stored, retentionBoundary: true, affectedSinceMs: boundary.affectedSinceMs,
                records: boundary.records, status: boundary.status, asOfMs: boundary.asOfMs,
                historyComplete: boundary.historyComplete, nativeSourceKey: boundary.nativeSourceKey,
                evidenceOrderId: boundary.evidenceOrderId });
            return;
        }
        const witness = origin && coverage.get(origin.key);
        const key = witness && coverageKey({ ...stored, status: witness.status, nativeSourceKey: witness.nativeSourceKey,
            historyComplete: witness.historyComplete }, join.quarterOf(contribution.observedAt.getTime()));
        if (witness && key === origin?.key) {
            coverage.delete(origin.key);
            result.push({ ...stored, records: witness.records, asOfMs: witness.asOfMs, status: witness.status,
                historyComplete: witness.historyComplete, nativeSourceKey: witness.nativeSourceKey,
                evidenceAt: Number(witness.observedAt) === Number(stored.observedAt) ? null : witness.observedAt,
                evidenceCreatedAt: Number(witness.createdAt) === Number(stored.createdAt) ? null : witness.createdAt,
                evidenceOrderId: witness.evidenceOrderId });
        } else {
            result.push(stored);
        }
    });
    for (const witness of boundaries.values()) {
        result.push(witness);
        if (shouldYield()) yield;
    }
    for (const witness of coverage.values()) {
        result.push(witness);
        if (shouldYield()) yield;
    }
    return result;
}
