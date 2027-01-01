import * as React from 'react';

import { useAppPaneScope } from '@/components/appShell/panes/hooks/useAppPaneScope';
import { seedAndOpenProjectDraft } from '../activation/projectOpenDraftSeed';
import { useNavigateToProjectOpen } from '../activation/projectOpenPresentation';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { useWorkspaceFilePaneNavigation } from '@/components/workspaces/files/useWorkspaceFilePaneNavigation';
import type { WorkspaceRefV1 } from '@/sync/domains/workspaces/workspaceRefModel';
import { t } from '@/text';
import { deferOnWeb } from '@/utils/platform/deferOnWeb';
import { createProjectCommitDetailsTab } from './projectDetailsTabBuilders';
import { useWorkspaceFileOpener } from '@/components/workspaces/files/useWorkspaceFileOpener';
import { useScmReviewTabState } from '@/components/sessions/files/comparison/useSessionScmReviewTabState';

export function useProjectSurfaceActions(params: Readonly<{
    scopeId: string;
    workspaceRef: WorkspaceRefV1;
    activeRootPath: string;
    onRevealInFilesTreeNavigate?: () => void;
    onOpenChangesNavigate?: () => void;
}>) {
    const pane = useAppPaneScope(params.scopeId, () => null);
    const { open: openWorkspaceFile } = useWorkspaceFileOpener();
    const { setPersistedReviewTabState } = useScmReviewTabState(JSON.stringify([
        params.workspaceRef.serverId, params.workspaceRef.machineId, params.activeRootPath,
    ]), pane);
    const navigateToOpen = useNavigateToProjectOpen();

    const openFile = React.useCallback((path: string, rootPath?: string, intent?: 'pinned') => {
        void openWorkspaceFile({ kind: 'project', workspaceRefId: params.workspaceRef.id, serverId: params.workspaceRef.serverId,
            machineId: params.workspaceRef.machineId, rootPath: params.activeRootPath, path }, { rootPath, intent });
    }, [openWorkspaceFile, params.activeRootPath, params.workspaceRef.id, params.workspaceRef.machineId, params.workspaceRef.serverId]);
    const openFileInDetails = React.useCallback((path: string, rootPath?: string) => openFile(path, rootPath), [openFile]);
    const openFileInDetailsPinned = React.useCallback((path: string, rootPath?: string) => openFile(path, rootPath, 'pinned'), [openFile]);

    const openReviewAllChanges = React.useCallback(() => {
        deferOnWeb(() => {
            setPersistedReviewTabState({ projectChangesMode: 'review' });
            pane.openRight({ tabId: 'git' });
            pane.setRightTab('git');
            params.onOpenChangesNavigate?.();
        });
    }, [pane, params.onOpenChangesNavigate, setPersistedReviewTabState]);

    const openStashDetails = React.useCallback(() => {
        deferOnWeb(() => {
            pane.openDetailsTab(
                {
                    key: 'scmStash',
                    kind: 'scmStash',
                    title: t('files.stash.detailsTitle'),
                    resource: { kind: 'scmStash' },
                },
                { intent: 'pinned' },
            );
        });
    }, [pane]);

    const openCreateWorktreeFlow = React.useCallback(() => {
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime?.isCurrent() || lifetime.scope.serverId !== params.workspaceRef.serverId) return;
        fireAndForget(seedAndOpenProjectDraft({ lifetime, selection: { serverId: params.workspaceRef.serverId,
            machineId: params.workspaceRef.machineId, source: { kind: 'folder', path: params.activeRootPath },
            materialization: { kind: 'worktree', checkout: { kind: 'git_worktree', displayName: '', baseRef: null } } },
            navigate: navigateToOpen }), { tag: 'Project.openCreateWorktree' });
    }, [navigateToOpen, params.activeRootPath, params.workspaceRef.machineId, params.workspaceRef.serverId]);

    const openCommitInDetails = React.useCallback((sha: string) => {
        const tab = createProjectCommitDetailsTab(sha);
        if (!tab) return;
        deferOnWeb(() => {
            pane.openDetailsTab(tab);
        });
    }, [pane]);

    const navigateFilesPane = React.useCallback((tabId: 'files' | 'git') => {
        if (tabId === 'files') params.onRevealInFilesTreeNavigate?.();
        else params.onOpenChangesNavigate?.();
    }, [params.onRevealInFilesTreeNavigate, params.onOpenChangesNavigate]);
    const { revealInFilesTree, openChanges: openGitChanges } = useWorkspaceFilePaneNavigation(params.scopeId, navigateFilesPane);
    const openChanges = React.useCallback(() => {
        setPersistedReviewTabState({ projectChangesMode: 'git' });
        openGitChanges();
    }, [openGitChanges, setPersistedReviewTabState]);

    return {
        openFileInDetails,
        openFileInDetailsPinned,
        openReviewAllChanges,
        openStashDetails,
        openCreateWorktreeFlow,
        openCommitInDetails,
        revealInFilesTree,
        openChanges,
    };
}
