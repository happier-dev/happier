import { scmComparisonSourceSupportsCommitPlan, type ScmComparison } from '@happier-dev/protocol/scm/comparison';
import type { ScmComparisonCaptureInput } from '@happier-dev/protocol/scm/diffSummary';
import { addCommitSelectionRenameSources, isAtomicCommitStrategy, normalizeCommitSelectionPaths, type ScmCommitStrategy } from '@/scm/settings/commitStrategy';
import type { ScmCommitSelectionPatch, ScmWorkingSnapshot } from '@/sync/domains/state/storageTypes';

import {
    getPreferredChangedFilesViewMode,
    isChangedFilesViewModeAvailable,
    type ChangedFilesViewMode,
    type ChangedFilesViewModeAvailability,
} from '@/scm/scmAttribution';
import {
    resolveSessionScmReviewComparisonLabel,
    type SessionScmReviewComparison,
} from '@/components/sessions/panes/details/sessionDetailsTabBuilders';
import { t } from '@/text';

export function describeCapturedInventoryUnavailable(inventory: ScmComparison['inventory']): string {
    return inventory.unavailableCode === 'turn_checkpoint_unavailable' ? t('files.checkpointUnavailable')
        : inventory.reasons.join(' · ') || t('hunkReview.noticeUnavailable');
}

/**
 * What the Files view draws for a comparison. The comparison (from the link or the scope picker) is
 * the one decision; the changed-files data mode is derived from it, never chosen beside it.
 * `captured`: exact machine-owned evidence, independent of the current checkout.
 */
export type FilesComparisonPresentation =
    | Readonly<{ kind: 'changedFiles'; mode: ChangedFilesViewMode }>
    | Readonly<{ kind: 'captured' }>
    | Readonly<{ kind: 'unsupported' }>;

type Availability = Pick<
    ChangedFilesViewModeAvailability,
    'showTurnViewToggle' | 'showTurnAgentReportedViewToggle' | 'showTurnCheckpointViewToggle' | 'showSessionViewToggle'
>;

export function resolveFilesComparisonPresentation(
    comparison: SessionScmReviewComparison | null,
    availability: Availability,
): FilesComparisonPresentation {
    if (!comparison) return { kind: 'changedFiles', mode: getPreferredChangedFilesViewMode(availability) };
    if (comparison.comparisonId) return { kind: 'captured' };
    switch (comparison.kind) {
        case 'workingTree': return comparison.area && comparison.area !== 'both'
            ? { kind: 'captured' } : { kind: 'changedFiles', mode: 'repository' };
        case 'session': return { kind: 'captured' };
        case 'turnCheckpoint':
            return comparison.turnId || comparison.checkpointReceiptId ? { kind: 'captured' } : { kind: 'unsupported' };
        case 'branch':
        case 'commit':
        case 'revisionRange':
        case 'pullRequest':
            return { kind: 'captured' };
    }
}

/** A data mode named as the comparison it shows (a link without a comparison still shows one). */
export type SelectedCommitReview = Readonly<{
    kind: 'workingTree';
    area: 'included';
    commitSelection?: ScmComparisonCaptureInput['commitSelection'];
}>;

/** The visible Selected list and the commit publisher use the same path and partial-file operands. */
export function describeSelectedCommitReview(
    strategy: ScmCommitStrategy,
    paths: readonly string[],
    patches: readonly ScmCommitSelectionPatch[],
    snapshot: ScmWorkingSnapshot | null,
): SelectedCommitReview {
    return { kind: 'workingTree', area: 'included',
        ...(isAtomicCommitStrategy(strategy) ? {
            commitSelection: { paths: normalizeCommitSelectionPaths(addCommitSelectionRenameSources(paths, patches, snapshot)), patches: [...patches] },
        } : {}) };
}

export function describeChangedFilesModeAsComparison(
    mode: ChangedFilesViewMode,
    latestTurnId: string | null,
): SessionScmReviewComparison | null {
    switch (mode) {
        case 'repository':
            return { kind: 'workingTree' };
        case 'selected':
            return { kind: 'workingTree', area: 'included' };
        case 'session':
            return { kind: 'session' };
        case 'turn':
            return latestTurnId ? { kind: 'turnCheckpoint', turnId: latestTurnId } : null;
        case 'turn_agent_reported':
            return latestTurnId ? { kind: 'turnCheckpoint', turnId: latestTurnId, evidence: 'agent_reported' } : null;
        case 'turn_checkpoint':
            return latestTurnId ? { kind: 'turnCheckpoint', turnId: latestTurnId, evidence: 'checkpoint' } : null;
    }
}

function sourceKey(comparison: SessionScmReviewComparison): string {
    switch (comparison.kind) {
        case 'workingTree':
            return comparison.area && comparison.area !== 'both' ? `workingTree:${comparison.area}` : comparison.kind;
        case 'session':
            return comparison.kind;
        case 'turnCheckpoint':
            if (comparison.checkpointReceiptId) return JSON.stringify(['turnCheckpoint', comparison.turnId ?? null, comparison.checkpointReceiptId, comparison.evidence ?? null]);
            return comparison.evidence ? `turnCheckpoint:${comparison.turnId}:${comparison.evidence}` : `turnCheckpoint:${comparison.turnId}`;
        case 'branch':
            return `branch:${comparison.head}:${comparison.base}`;
        case 'commit':
            return comparison.parent ? `commit:${comparison.commit}:${comparison.parent}` : `commit:${comparison.commit}`;
        case 'revisionRange': return JSON.stringify(['revisionRange', comparison.baseOid, comparison.headOid]);
        case 'pullRequest': return JSON.stringify(['pullRequest', comparison.locator]);
    }
}

export function scmComparisonKey(comparison: SessionScmReviewComparison): string {
    const key = comparison.comparisonId ? `${sourceKey(comparison)}:${comparison.comparisonId}` : sourceKey(comparison);
    return comparison.savedResult ? JSON.stringify([key, comparison.savedResult.cwd, comparison.savedResult.resultId]) : key;
}

export type FilesComparisonScopeOption = Readonly<{
    comparison: SessionScmReviewComparison | null;
    /** Admitted by the current workspace adapter, separately from Machine access. */
    evidenceSessionId?: string;
    /** An unselected source opens its existing admission UI, not a fabricated comparison. */
    sourceKind: SessionScmReviewComparison['kind'];
    /** Pending changes can be explained and committed; every other scope can only be explained. */
    group: 'explainAndCommit' | 'explainOnly';
    label: string;
    subtitle: string;
    fileCount: number | null;
}>;

/** The scope name a person reads, for the picker and the header. */
export function resolveFilesComparisonLabel(comparison: SessionScmReviewComparison, latestTurnId: string | null): string {
    if (comparison.kind !== 'turnCheckpoint') return resolveSessionScmReviewComparisonLabel(comparison);
    const base = comparison.turnId === latestTurnId ? t('scmComparison.scope.latestTurn') : t('scmComparison.scope.turn');
    if (comparison.evidence === 'agent_reported') return `${base} · ${t('files.toolbar.agentReportedTurnView')}`;
    if (comparison.evidence === 'checkpoint') return `${base} · ${t('files.toolbar.checkpointTurnView')}`;
    return base;
}

/**
 * All six comparison sources, plus the captured comparison already shown. Unselected refs are
 * admission intents, not pretend evidence. Turn evidence variants use the existing availability owner.
 */
export function listFilesComparisonScopeOptions(
    availability: Availability,
    latestTurnId: string | null,
    current?: SessionScmReviewComparison | null,
    counts: Readonly<{ pendingFileCount?: number; sessionFileCount?: number; latestTurnFileCount?: number; currentFileCount?: number }> = {},
): FilesComparisonScopeOption[] {
    const comparisons: SessionScmReviewComparison[] = [{ kind: 'workingTree' }, { kind: 'session' }];
    const offer = (mode: ChangedFilesViewMode) => isChangedFilesViewModeAvailable({ ...availability, mode });
    if (latestTurnId) {
        comparisons.push({ kind: 'turnCheckpoint', turnId: latestTurnId });
        if (offer('turn_agent_reported')) comparisons.push({ kind: 'turnCheckpoint', turnId: latestTurnId, evidence: 'agent_reported' });
        if (offer('turn_checkpoint')) comparisons.push({ kind: 'turnCheckpoint', turnId: latestTurnId, evidence: 'checkpoint' });
    }
    const savedPending = current && scmComparisonSourceSupportsCommitPlan(current) && Boolean(current.comparisonId);
    if (current) {
        // The picker has one slot per turn/evidence kind; retain that slot's exact saved receipt.
        const currentIndex = comparisons.findIndex(candidate => candidate.kind === 'turnCheckpoint' && current.kind === 'turnCheckpoint'
            ? candidate.turnId === current.turnId && candidate.evidence === current.evidence
            : sourceKey(candidate) === sourceKey(current));
        // Saved pending changes stand beside the live ones, which keep changing.
        if (savedPending) comparisons.splice(1, 0, current);
        else if (currentIndex >= 0) comparisons[currentIndex] = current;
        else comparisons.push(current);
    }
    const options: FilesComparisonScopeOption[] = comparisons.map((comparison) => {
        const saved = savedPending && comparison === current;
        const fileCount = current && scmComparisonKey(comparison) === scmComparisonKey(current) && counts.currentFileCount !== undefined
            ? counts.currentFileCount
            : saved ? null : comparison.kind === 'workingTree' ? counts.pendingFileCount ?? null
                : comparison.kind === 'session' ? counts.sessionFileCount ?? null
                    : comparison.kind === 'turnCheckpoint' && comparison.turnId === latestTurnId && !comparison.evidence ? counts.latestTurnFileCount ?? null : null;
        const description = saved ? t('scmComparison.scopePicker.savedPendingDescription') : comparison.kind === 'workingTree' ? t('scmComparison.scopePicker.pendingDescription')
            : comparison.kind === 'session' ? t('scmComparison.scopePicker.sessionDescription')
                : comparison.kind === 'turnCheckpoint' ? comparison.evidence === 'agent_reported' ? t('files.agentReportedTurnDescription')
                    : comparison.evidence === 'checkpoint' ? t('scmComparison.scopePicker.turnFolderDescription') : t('scmComparison.scopePicker.turnDescription')
                    : comparison.kind === 'branch' || comparison.kind === 'revisionRange' ? t('scmComparison.scopePicker.branchDescription')
                        : comparison.kind === 'commit' ? t('scmComparison.scopePicker.commitDescription')
                            : t('scmComparison.scopePicker.pullRequestDescription');
        return {
            comparison,
            sourceKind: comparison.kind,
            group: scmComparisonSourceSupportsCommitPlan(comparison) ? 'explainAndCommit' as const : 'explainOnly' as const,
            label: saved ? t('scmComparison.scopePicker.savedPending') : resolveFilesComparisonLabel(comparison, latestTurnId),
            subtitle: fileCount === null ? description : `${description} · ${t('scmComparison.fileCount', { count: fileCount })}`,
            fileCount,
        };
    });
    if (!latestTurnId && current?.kind !== 'turnCheckpoint') options.push({ comparison: null, sourceKind: 'turnCheckpoint', group: 'explainOnly',
        label: t('scmComparison.scope.turn'), subtitle: t('scmComparison.scopePicker.unavailable'), fileCount: null });
    for (const kind of ['branch', 'commit', 'pullRequest'] as const) {
        const label = kind === 'branch' ? t('scmComparison.scopePicker.branchChoice') : kind === 'commit'
            ? t('scmComparison.scopePicker.commitChoice') : t('scmComparison.scopePicker.pullRequestChoice');
        const subtitle = kind === 'branch' ? t('scmComparison.scopePicker.branchDescription') : kind === 'commit'
            ? t('scmComparison.scopePicker.commitDescription') : t('scmComparison.scopePicker.pullRequestDescription');
        options.push({ comparison: null, sourceKind: kind, group: 'explainOnly', label, subtitle, fileCount: null });
    }
    return options;
}

export function filesComparisonScopeOptionKey(option: Pick<FilesComparisonScopeOption, 'comparison' | 'sourceKind' | 'evidenceSessionId'>): string {
    const key = option.comparison ? scmComparisonKey(option.comparison) : option.sourceKind;
    return option.evidenceSessionId ? JSON.stringify([option.evidenceSessionId, key]) : key;
}
