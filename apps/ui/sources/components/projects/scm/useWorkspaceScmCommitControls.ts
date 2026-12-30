import * as React from 'react';

import { sumChangedLines } from '@/components/sessions/sourceControl/status/statusSummary';
import { useFeatureEnabled } from '@/hooks/server/useFeatureEnabled';
import { useWorkspaceScmSnapshotController } from '@/hooks/workspaces/scm/useWorkspaceScmSnapshotController';
import { createWorkspaceCommitFolderMatcher } from '@/hooks/workspaces/scm/workspaceScmSnapshot';
import { evaluateScmOperationPreflight } from '@/scm/core/operationPolicy';
import { filterDirectoryLikeScmFileStatuses } from '@/scm/isDirectoryLikeScmFileStatus';
import { resolveCommitAdjacentPushActionState } from '@/scm/operations/commitAdjacentPushAction';
import { buildCommitSelectionPathHints } from '@/scm/operations/commitSelectionHints';
import { formatRemoteTargetForDisplay } from '@/scm/operations/remoteFeedback';
import { snapshotToScmStatusFiles } from '@/scm/scmStatusFiles';
import { addCommitSelectionRenameSources, isAtomicCommitStrategy, SCM_COMMIT_STRATEGIES, type ScmCommitStrategy } from '@/scm/settings/commitStrategy';
import type { ScmPushRejectPolicy } from '@/scm/settings/preferences';
import { useScmCommitMessageSuggestion } from '@/scm/operations/useScmCommitMessageSuggestion';
import { findWorkspaceRefByScope } from '@/sync/domains/workspaces/workspaceRefs';
import { workspaceAddressFromRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import { isManagedWorkspaceRefV2 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import {
    storage,
    useSetting,
    useWorkspaceScmCommitSelectionPatches,
    useWorkspaceScmCommitSelectionPaths,
    useWorkspaceScmInFlightOperation,
    useWorkspaceRefs,
} from '@/sync/domains/state/storage';
import type { WorkspaceScopeBase } from '@/sync/domains/workspaces/workspaceScope';
import { t } from '@/text';

import { executeWorkspaceScmCommit } from './executeWorkspaceScmCommit';
import { executeWorkspaceScmRemoteOperation } from './executeWorkspaceScmRemoteOperation';

/**
 * A checkout's manual commit and push, as one owner: the snapshot, the commit draft, the current
 * selection and the policy preflights, and the commit / commit-adjacent push effects through the
 * canonical workspace SCM executors. The Project Git pane and the Overview's Local changes widget
 * (plan 14 §2) both draw from it, so the two can never disagree about what Commit or Push would do.
 */
export function useWorkspaceScmCommitControls(scope: WorkspaceScopeBase, commitFolder?: string) {
    const [commitDraftMessage, setCommitDraftMessage] = React.useState('');
    const [localScmOperationBusy, setScmOperationBusy] = React.useState(false);
    const [scmOperationStatus, setScmOperationStatus] = React.useState<string | null>(null);
    const inFlightOperation = useWorkspaceScmInFlightOperation(scope);
    const scmOperationBusy = localScmOperationBusy || Boolean(inFlightOperation);
    const { snapshot, loading, error, refresh } = useWorkspaceScmSnapshotController(scope);
    const selectedPaths = useWorkspaceScmCommitSelectionPaths(scope);
    const selectedPatches = useWorkspaceScmCommitSelectionPatches(scope);
    const commitRequiresSelection = commitFolder !== undefined;
    const repositoryRoot = snapshot?.repo.rootPath;
    const includesCommitPath = React.useMemo(
        () => createWorkspaceCommitFolderMatcher(scope.rootPath, repositoryRoot, commitFolder),
        [scope.rootPath, repositoryRoot, commitFolder],
    );
    const commitSelectionPaths = React.useMemo(() => commitRequiresSelection ? selectedPaths.filter(includesCommitPath) : selectedPaths,
        [commitRequiresSelection, includesCommitPath, selectedPaths]);
    const commitSelectionPatches = React.useMemo(() => commitRequiresSelection
        ? selectedPatches.filter(patch => includesCommitPath(patch.path)) : selectedPatches,
    [commitRequiresSelection, includesCommitPath, selectedPatches]);
    const scmCommitStrategySetting = useSetting('scmCommitStrategy');
    const scmPushRejectPolicySetting = useSetting('scmPushRejectPolicy');
    const scmCommitStrategy: ScmCommitStrategy = React.useMemo(() => {
        if (commitRequiresSelection || typeof scmCommitStrategySetting !== 'string') return 'atomic';
        return SCM_COMMIT_STRATEGIES.includes(scmCommitStrategySetting as ScmCommitStrategy)
            ? (scmCommitStrategySetting as ScmCommitStrategy)
            : 'atomic';
    }, [commitRequiresSelection, scmCommitStrategySetting]);
    const stagedSelectionSummary = React.useMemo(() => {
        if (!snapshot || isAtomicCommitStrategy(scmCommitStrategy)) return null;
        const files = filterDirectoryLikeScmFileStatuses(snapshotToScmStatusFiles(snapshot).includedFiles);
        if (files.length === 0) return null;
        const lines = sumChangedLines(files);
        return { fileCount: files.length, linesAdded: lines.added, linesRemoved: lines.removed };
    }, [scmCommitStrategy, snapshot]);
    const normalizedPushRejectPolicy: ScmPushRejectPolicy = React.useMemo(() => {
        return scmPushRejectPolicySetting === 'auto_fetch'
            || scmPushRejectPolicySetting === 'prompt_fetch'
            || scmPushRejectPolicySetting === 'manual'
            ? scmPushRejectPolicySetting
            : 'manual';
    }, [scmPushRejectPolicySetting]);
    const scmWriteEnabled = useFeatureEnabled('scm.writeOperations');

    const commitSelectionPathHints = React.useMemo(() => {
        return buildCommitSelectionPathHints({
            commitSelectionPaths,
            commitSelectionPatches,
        });
    }, [commitSelectionPatches, commitSelectionPaths]);
    const workspaceRefs = useWorkspaceRefs();
    const workspaceRef = findWorkspaceRefByScope(workspaceRefs, scope);
    // Detached message-generation Runs currently execute only on Machine checkouts.
    const commitMessageHost = React.useMemo(() => workspaceRef && !isManagedWorkspaceRefV2(workspaceRef)
        ? { kind: 'workspace' as const, workspace: workspaceAddressFromRefV1(workspaceRef) }
        : null, [workspaceRef]);
    const suggestionContextKey = JSON.stringify([
        scope.serverId, scope.machineId, scope.rootPath, snapshot?.branch.headOid,
        commitSelectionPaths, commitSelectionPatches,
    ]);
    const commitMessageSuggestion = useScmCommitMessageSuggestion(commitMessageHost, commitSelectionPathHints, suggestionContextKey);

    const commitPreflight = React.useMemo(() => {
        return evaluateScmOperationPreflight({
            intent: 'commit',
            scmWriteEnabled,
            sessionPath: scope.rootPath,
            snapshot,
            commitStrategy: scmCommitStrategy,
            commitSelectionPaths: commitSelectionPathHints,
            commitRequiresSelection,
        });
    }, [commitRequiresSelection, commitSelectionPathHints, scmCommitStrategy, scmWriteEnabled, scope.rootPath, snapshot]);
    const pushPreflight = React.useMemo(() => {
        return evaluateScmOperationPreflight({
            intent: 'push',
            scmWriteEnabled,
            sessionPath: scope.rootPath,
            workspace: scope.workspace,
            snapshot,
            commitStrategy: scmCommitStrategy,
        });
    }, [scmCommitStrategy, scmWriteEnabled, scope.rootPath, scope.workspace, snapshot]);
    const commitAllowed = commitPreflight.allowed;
    const commitBlockedMessage = commitPreflight.allowed ? null : commitPreflight.message;
    const handleClearSelection = React.useCallback(() => {
        storage.getState().clearWorkspaceScmCommitSelectionPaths(scope);
        storage.getState().clearWorkspaceScmCommitSelectionPatches(scope);
    }, [scope]);

    const handleCommitFromMessage = React.useCallback((message: string) => {
        const trimmed = String(message ?? '').trim();
        if (!trimmed || (commitRequiresSelection && (error || !commitAllowed))) return;
        void executeWorkspaceScmCommit({
            scope,
            commitMessage: trimmed,
            scmCommitStrategy,
            commitSelectionPaths: addCommitSelectionRenameSources(commitSelectionPaths, commitSelectionPatches, snapshot),
            commitRequiresSelection,
            commitSelectionPatches: [...commitSelectionPatches],
            refreshScmData: refresh,
            setScmOperationBusy,
            setScmOperationStatus,
            tracking: null,
        });
    }, [commitAllowed, commitRequiresSelection, commitSelectionPatches, commitSelectionPaths, error, refresh, scmCommitStrategy, scope, snapshot]);

    const commitAdjacentPushState = React.useMemo(() => {
        return resolveCommitAdjacentPushActionState({
            snapshot,
            pushPreflight,
            scmWriteEnabled,
            sessionPath: scope.rootPath,
            scmOperationBusy,
            hasGlobalOperationInFlight: false,
            isLockedByOtherSession: false,
        });
    }, [pushPreflight, scmOperationBusy, scmWriteEnabled, scope.rootPath, snapshot]);

    const onCommitAdjacentPush = React.useCallback(() => {
        if (!commitAdjacentPushState.visible) return;
        // The push Action's own confirmation (the person's remote-confirmation preference) is the one ask.
        void executeWorkspaceScmRemoteOperation({
            kind: 'push',
            scope,
            scmSnapshot: snapshot,
            scmWriteEnabled,
            scmCommitStrategy,
            scmPushRejectPolicy: normalizedPushRejectPolicy,
            refreshScmData: refresh,
            setScmOperationBusy,
            setScmOperationStatus,
            tracking: null,
        });
    }, [
        commitAdjacentPushState,
        normalizedPushRejectPolicy,
        refresh,
        scmCommitStrategy,
        scmWriteEnabled,
        scope,
        snapshot,
    ]);

    const commitAdjacentPushAction = React.useMemo(() => {
        if (!commitAdjacentPushState.visible) return null;
        const displayTarget = formatRemoteTargetForDisplay(
            commitAdjacentPushState.target,
            t('files.detachedHead'),
        );
        return {
            label: t('files.commitAdjacentPush.accessibilityLabel', { target: displayTarget }),
            disabled: commitAdjacentPushState.disabled,
            busy: commitAdjacentPushState.busy,
            onPress: onCommitAdjacentPush,
        };
    }, [commitAdjacentPushState, onCommitAdjacentPush]);


    return {
        snapshot, loading, error, refresh,
        commitDraftMessage, setCommitDraftMessage, scmOperationBusy, scmOperationStatus,
        commitSelectionPaths, commitSelectionPatches, scmCommitStrategy, scmWriteEnabled, stagedSelectionSummary,
        commitAllowed, commitBlockedMessage, handleCommitFromMessage, commitAdjacentPushAction, includesCommitPath,
        handleClearSelection: isAtomicCommitStrategy(scmCommitStrategy) ? handleClearSelection : undefined,
        commitMessageGeneratorEnabled: commitMessageSuggestion.enabled,
        generateCommitMessageSuggestion: commitMessageSuggestion.generate,
        cancelCommitMessageSuggestion: commitMessageSuggestion.cancel,
        suggestionContextKey: commitMessageSuggestion.contextKey,
    };
}
