import type { ScmOperationState, ScmWorkingSnapshot } from '@/sync/domains/state/storageTypes';
import type { WorkspaceScopeBase } from '@/sync/domains/workspaces/workspaceScope';
import { scmUiBackendRegistry } from '@/scm/registry/scmUiBackendRegistry';
import type { ScmCommitStrategy } from '@/scm/settings/commitStrategy';
import { isAtomicCommitStrategy } from '@/scm/settings/commitStrategy';
import {
    evaluateScmRemoteMutationPolicy,
    scmPathMatchesScopePath,
    type ScmRemoteMutationReason,
    type ScmRemotePolicy,
} from '@happier-dev/protocol/scm';
import { mapUiSnapshotToRemotePolicySnapshot } from '@/scm/core/snapshotMappers';
import { t } from '@/text';

export type ScmOperationIntent =
    | 'fetch'
    | 'pull'
    | 'push'
    | 'commit'
    | 'revert'
    | 'discard'
    | 'stage'
    | 'unstage'
    | 'line_selection'
    | 'branch_merge'
    | 'branch_rebase'
    | 'branch_operation_continue'
    | 'branch_operation_abort';

export type ScmOperationBlockReason =
    | 'write_disabled'
    | 'missing_session_path'
    | 'not_repository'
    | 'feature_unsupported'
    | 'conflicts_present'
    | 'included_changes_required'
    | 'clean_worktree_required'
    | 'upstream_required'
    | 'detached_head'
    | 'branch_behind_remote'
    | 'source_ref_required'
    | 'source_ref_current_branch'
    | 'branch_operation_in_progress'
    | 'branch_operation_not_in_progress';

export type ScmOperationPreflightResult =
    | { allowed: true }
    | { allowed: false; reason: ScmOperationBlockReason; message: string };

export function evaluateScmOperationPreflight(input: {
    intent: ScmOperationIntent;
    scmWriteEnabled: boolean;
    sessionPath: string | null;
    snapshot: ScmWorkingSnapshot | null | undefined;
    commitStrategy?: ScmCommitStrategy;
    commitSelectionPaths?: string[] | null;
    commitRequiresSelection?: boolean;
    sourceRef?: string | null;
    operation?: ScmOperationState['kind'] | null;
    remotePolicy?: ScmRemotePolicy;
    workspace?: WorkspaceScopeBase['workspace'];
}): ScmOperationPreflightResult {
    const {
        intent,
        scmWriteEnabled,
        sessionPath,
        snapshot,
        commitStrategy = 'git_staging',
        commitSelectionPaths,
        sourceRef,
        operation,
    } = input;

    if (!sessionPath) {
        return blocked('missing_session_path', t('files.sourceControlOperations.preflightReasons.missingSessionPath'));
    }

    if (!scmWriteEnabled) {
        return blocked('write_disabled', t('files.sourceControlOperations.preflightReasons.writeDisabled'));
    }

    if (!snapshot?.repo.isRepo) {
        return blocked('not_repository', t('files.sourceControlOperations.preflightReasons.notRepository'));
    }

    const policy = scmUiBackendRegistry.getPluginForSnapshot(snapshot).mapCapabilitiesToUiPolicy(snapshot);
    if (!supportsOperation(snapshot, intent)) {
        return blocked('feature_unsupported', t('files.sourceControlOperations.preflightReasons.backendUnsupported'));
    }

    if (isAtomicCommitStrategy(commitStrategy) && (intent === 'stage' || intent === 'unstage')) {
        return blocked('feature_unsupported', t('files.sourceControlOperations.preflightReasons.atomicStagingDisabled'));
    }
    if (
        isAtomicCommitStrategy(commitStrategy)
        && intent === 'line_selection'
        && snapshot.capabilities?.writeCommitLineSelection !== true
    ) {
        return blocked('feature_unsupported', t('files.sourceControlOperations.preflightReasons.lineSelectionUnsupported'));
    }

    if (requiresConflictFree(intent) && snapshot.hasConflicts) {
        return blocked('conflicts_present', t('files.sourceControlOperations.preflightReasons.conflictsPresent'));
    }

    if (intent === 'commit') {
        if (isAtomicCommitStrategy(commitStrategy)) {
            const hasSelection = hasSelectedPendingChanges(snapshot, commitSelectionPaths);
            if (hasSelection === false || (hasSelection === null && input.commitRequiresSelection)) {
                return blocked('included_changes_required', t('files.sourceControlOperations.preflightReasons.noSelectedChanges'));
            }
            if (hasSelection === null && !hasAnyPendingChanges(snapshot)) {
                return blocked('included_changes_required', t('files.sourceControlOperations.preflightReasons.noPendingChanges'));
            }
        } else if (policy.changeSetModel === 'index') {
            if (snapshot.totals.includedFiles === 0) {
                return blocked('included_changes_required', t('files.sourceControlOperations.preflightReasons.includeChanges'));
            }
        } else if (!hasAnyPendingChanges(snapshot)) {
            return blocked('included_changes_required', t('files.sourceControlOperations.preflightReasons.noPendingChanges'));
        }
    }

    if (intent === 'revert') {
        if (!isCleanWorktree(snapshot)) {
            return blocked('clean_worktree_required', t('files.sourceControlOperations.preflightReasons.cleanWorktreeRequired'));
        }
    }

    if (intent === 'push' || intent === 'pull') {
        const inferredTarget = scmUiBackendRegistry.getPluginForSnapshot(snapshot).inferRemoteTarget(snapshot);
        const hasInferredTarget = policy.changeSetModel === 'working-copy' && Boolean(inferredTarget.branch);
        const remotePolicyResult = evaluateScmRemoteMutationPolicy({
            kind: intent,
            snapshot: mapUiSnapshotToRemotePolicySnapshot(snapshot),
            hasExplicitTarget: hasInferredTarget,
            policy: {
                // A managed Project's source is admitted by the Push Action.
                requireUpstreamWhenNoExplicitTarget: intent !== 'push' || !input.workspace
                    || input.remotePolicy?.pushMode === 'force_with_lease',
                requireActiveHead: policy.changeSetModel === 'working-copy',
                blockPushOnConflicts: true,
                blockPushWhenBehind: policy.changeSetModel === 'index' && input.remotePolicy?.pushMode !== 'force_with_lease',
                // Policy-aware backends own the dirty-worktree refusal and recovery choices.
                requireCleanPull: snapshot.capabilities?.writeRemotePolicies !== true,
            },
        });
        if (!remotePolicyResult.ok) {
            return blockFromRemotePolicyReason(remotePolicyResult.reason);
        }
    }

    if (intent === 'branch_merge' || intent === 'branch_rebase') {
        const normalizedSourceRef = sourceRef?.trim() ?? '';
        if (!normalizedSourceRef) {
            return blocked('source_ref_required', t('files.sourceControlOperations.preflightReasons.sourceRefRequired'));
        }
        if (snapshot.branch.detached || !snapshot.branch.head) {
            return blocked('detached_head', t('files.sourceControlOperations.preflightReasons.detachedHead'));
        }
        if (isCurrentBranchSource(snapshot.branch.head, normalizedSourceRef)) {
            return blocked('source_ref_current_branch', t('files.sourceControlOperations.preflightReasons.sourceRefCurrentBranch'));
        }
        if (snapshot.operationState) {
            return blocked('branch_operation_in_progress', t('files.sourceControlOperations.preflightReasons.branchOperationInProgress'));
        }
        if (!isCleanWorktree(snapshot)) {
            return blocked('clean_worktree_required', t('files.sourceControlOperations.preflightReasons.cleanWorktreeRequired'));
        }
    }

    if (intent === 'branch_operation_continue' || intent === 'branch_operation_abort') {
        const operationState = snapshot.operationState ?? null;
        if (!operationState || (operation && operationState.kind !== operation)) {
            return blocked('branch_operation_not_in_progress', t('files.sourceControlOperations.preflightReasons.branchOperationNotInProgress'));
        }
        if (intent === 'branch_operation_continue' && operationState.canContinue !== true) {
            return blocked('branch_operation_not_in_progress', t('files.sourceControlOperations.preflightReasons.cannotContinue'));
        }
        if (intent === 'branch_operation_abort' && operationState.canAbort !== true) {
            return blocked('branch_operation_not_in_progress', t('files.sourceControlOperations.preflightReasons.cannotAbort'));
        }
    }

    if ((intent === 'revert') && snapshot.branch.detached) {
        return blocked('detached_head', t('files.sourceControlOperations.preflightReasons.detachedHead'));
    }

    return { allowed: true };
}

function requiresConflictFree(intent: ScmOperationIntent): boolean {
    return intent === 'commit'
        || intent === 'pull'
        || intent === 'push'
        || intent === 'revert'
        || intent === 'branch_merge'
        || intent === 'branch_rebase';
}

function isCleanWorktree(snapshot: ScmWorkingSnapshot): boolean {
    return (
        snapshot.totals.includedFiles === 0 &&
        snapshot.totals.pendingFiles === 0 &&
        snapshot.totals.untrackedFiles === 0 &&
        !snapshot.hasConflicts
    );
}

function hasAnyPendingChanges(snapshot: ScmWorkingSnapshot): boolean {
    return (
        snapshot.totals.includedFiles > 0
        || snapshot.totals.pendingFiles > 0
        || snapshot.totals.untrackedFiles > 0
    );
}

function hasSelectedPendingChanges(
    snapshot: ScmWorkingSnapshot,
    selectedPaths: string[] | null | undefined
): boolean | null {
    if (!selectedPaths || selectedPaths.length === 0) {
        return null;
    }

    const selectedScopes = selectedPaths
        .filter((value) => value.length > 0);
    if (selectedScopes.length === 0) {
        return null;
    }

    return snapshot.entries.some((entry) =>
        selectedScopes.some((scopePath) =>
            scmPathMatchesScopePath({ changedPath: entry.path, scopePath }),
        )
        && (entry.hasPendingDelta || entry.hasIncludedDelta),
    );
}

function supportsOperation(snapshot: ScmWorkingSnapshot, intent: ScmOperationIntent): boolean {
    const capabilities = snapshot.capabilities;
    if (!capabilities) {
        return false;
    }
    switch (intent) {
        case 'fetch':
            return capabilities.writeRemoteFetch;
        case 'pull':
            return capabilities.writeRemotePull;
        case 'push':
            return capabilities.writeRemotePush;
        case 'commit':
            return capabilities.writeCommit;
        case 'revert':
            return capabilities.writeBackout;
        case 'discard':
            return capabilities.writeDiscard === true;
        case 'stage':
            return capabilities.writeInclude;
        case 'unstage':
            return capabilities.writeExclude;
        case 'line_selection':
            return capabilities.writeCommitLineSelection || capabilities.writeInclude || capabilities.writeExclude;
        case 'branch_merge':
            return capabilities.writeBranchMerge === true;
        case 'branch_rebase':
            return capabilities.writeBranchRebase === true;
        case 'branch_operation_continue':
        case 'branch_operation_abort':
            return capabilities.writeBranchOperationControl === true;
        default:
            return true;
    }
}

function isCurrentBranchSource(currentBranch: string, sourceRef: string): boolean {
    return (
        sourceRef === currentBranch
        || sourceRef === `refs/heads/${currentBranch}`
        || sourceRef === `heads/${currentBranch}`
    );
}

function blocked(reason: ScmOperationBlockReason, message: string): ScmOperationPreflightResult {
    return { allowed: false, reason, message };
}

function blockFromRemotePolicyReason(reason: ScmRemoteMutationReason): ScmOperationPreflightResult {
    switch (reason) {
        case 'conflicts_present':
            return blocked('conflicts_present', t('files.sourceControlOperations.preflightReasons.conflictsPresent'));
        case 'upstream_required':
            return blocked('upstream_required', t('files.sourceControlOperations.preflightReasons.upstreamRequired'));
        case 'detached_head':
            return blocked('detached_head', t('files.sourceControlOperations.preflightReasons.detachedHead'));
        case 'branch_behind_remote':
            return blocked('branch_behind_remote', t('files.sourceControlOperations.preflightReasons.branchBehindRemote'));
        case 'clean_worktree_required':
            return blocked('clean_worktree_required', t('files.sourceControlOperations.preflightReasons.cleanWorktreeRequired'));
        default:
            return blocked('feature_unsupported', t('files.sourceControlOperations.preflightReasons.backendUnsupported'));
    }
}
