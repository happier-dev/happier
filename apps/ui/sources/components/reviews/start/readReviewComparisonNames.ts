import { ReviewStartInputSchema } from '@happier-dev/protocol/reviews/reviewStart';
import { SCM_PULL_REQUEST_REVIEW_SCOPE_INPUT_KEY } from '@happier-dev/protocol/reviews/scmPullRequestScope';
import { ScmStatusSnapshotResponseSchema } from '@happier-dev/protocol/scm';

import { mapProtocolSnapshotToUiSnapshot } from '@/scm/core/snapshotMappers';
import { selectScmChangedFileCount, selectScmChangedPaths } from '@/scm/scmStatusFiles';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { scmReviewComparisonMatchesSource, type ScmReviewComparisonSelector } from '@/sync/domains/scm/diffSummary/selection';
import { machineScmStatusSnapshot } from '@/sync/ops/scm/machineScm';
import { captureScmComparisonForSession } from '@/sync/ops/scmDiffSummary/generate';
import { createScmDiffSummaryResultOperations } from '@/sync/ops/scmDiffSummary/results';
import { normalizeLocalPathForComparison } from '@/utils/path/resolvePathRelativeToRoot';

export type ReviewStartComparison = Readonly<{
    cwd: string;
    comparison: ScmReviewComparisonSelector;
    comparisonId?: string | null;
}>;

export function isReviewWorkingTreeDraft(input: Readonly<Record<string, unknown>>): boolean {
    const { scope, changeType, base } = ReviewStartInputSchema.shape;
    return scope.safeParse(input.scope).data === 'changes' && changeType.safeParse(input.changeType).data === 'uncommitted'
        && base.safeParse(input.base).data?.kind === 'none'
        && input.comparisonId === undefined && input.scmReviewScope === undefined && input.headRef === undefined
        && input[SCM_PULL_REQUEST_REVIEW_SCOPE_INPUT_KEY] === undefined
        && (!Array.isArray(input.selectedPaths) || input.selectedPaths.length === 0)
        && (!Array.isArray(input.selectedFiles) || input.selectedFiles.length === 0);
}

export async function readReviewComparisonNames({ account, machineId, rootPath, comparison, sessionId, signal }: Readonly<{
    account: ServerAccountScopeLifetime;
    machineId: string;
    rootPath: string;
    comparison: ReviewStartComparison;
    sessionId: string | null;
    signal: AbortSignal;
}>): Promise<readonly string[]> {
    const { scope } = account;
    const selector = comparison.comparison;
    const savedResult = selector.savedResult;
    const cwd = savedResult?.cwd ?? comparison.cwd;
    const expectedRoot = normalizeLocalPathForComparison(rootPath);
    if (!expectedRoot || normalizeLocalPathForComparison(cwd) !== expectedRoot) return [];
    const host = sessionId ? { sessionId } : { machineId };
    let id = comparison.comparisonId ?? selector.comparisonId;
    if (!id && savedResult) {
        const reader = createScmDiffSummaryResultOperations({ ...host, ...scope, signal, shouldContinue: account.isCurrent });
        const response = await reader.read(savedResult);
        if (!response.success || !response.result.output.comparison) return [];
        const captured = response.result.output.comparison;
        if (!scmReviewComparisonMatchesSource(selector, captured.source, captured)) return [];
        id = captured.id;
    }
    if (id) {
        const files = new Set<string>();
        let cursor = 0;
        for (;;) {
            // With a pinned ID and an index projection this existing Action only reads retained evidence.
            const response = await captureScmComparisonForSession({ ...host, serverId: scope.serverId, scope, signal,
                input: { cwd, comparisonId: id, projection: { kind: 'index', cursor } } });
            if (!response.success || signal.aborted) return [];
            const captured = response.comparison;
            if (captured.id !== id || captured.inventory.state !== 'complete'
                || normalizeLocalPathForComparison(captured.repository.rootPath) !== expectedRoot
                || !scmReviewComparisonMatchesSource(selector, captured.source, captured)) return [];
            for (const file of captured.inventory.files) files.add(file.path);
            const next = response.page?.nextCursor;
            if (next == null) return !response.page || files.size === response.page.totalFiles ? [...files].sort() : [];
            if (next <= cursor) return [];
            cursor = next;
        }
    }

    if (selector.kind !== 'workingTree' || (selector.area !== undefined && selector.area !== 'both')) return [];
    const result = ScmStatusSnapshotResponseSchema.safeParse(await machineScmStatusSnapshot(machineId, { cwd }, { ...scope, signal }));
    const raw = result.data?.success ? result.data.snapshot : undefined;
    if (!raw?.repo.isRepo || raw.detail === 'summary' || normalizeLocalPathForComparison(raw.repo.rootPath ?? '') !== expectedRoot) return [];
    const snapshot = mapProtocolSnapshotToUiSnapshot(raw, cwd);
    const paths = selectScmChangedPaths(snapshot);
    return paths.length === selectScmChangedFileCount(snapshot) ? [...new Set(paths)].sort() : [];
}
