import { areServerAccountScopesEqual } from '@/sync/domains/scope/serverAccountScope';
import { getActiveServerAccountScope } from '@/sync/domains/scope/activeServerAccountScope';
import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { normalizeSessionId } from '@/sync/domains/session/normalizeSessionId';
const EMPTY_SCOPED_KEYS: readonly string[] = Object.freeze([]);
import { useMemo } from 'react';
import { Platform } from 'react-native';
import type { ComposerRefV1 } from '@happier-dev/protocol/plugins/ui/composerRef';
import type { EntityDragScopeV1 } from '@happier-dev/protocol/plugins/ui';
import type { WorkspaceFileOpenInput } from '@happier-dev/protocol/actions/workspaceActionFamily';

import { useWorkspaceFileTransfers, type WorkspaceFileCachedContent, type WorkspaceFileDownloadAction } from '@/hooks/workspaces/transfers/useWorkspaceFileTransfers';
import { resolveWorkspaceFileDownloadSource } from '@/hooks/workspaces/transfers/workspaceFileDownloadSource';
import type { WorkspaceScopeBase } from '@/sync/domains/workspaces/workspaceScope';
import type { FileSuggestionScope } from '@/sync/domains/input/suggestionFile';
import { resolveMachineAbsolutePath } from '@/sync/domains/fileSystem/resolveMachineAbsolutePath';
import { resolveAbsolutePath } from '@/utils/path/pathUtils';
import { isAbsoluteLocalPath, normalizeLocalPathForComparison } from '@/utils/path/resolvePathRelativeToRoot';
import { buildWorkspaceFileLink } from '@/utils/url/sessionFileDeepLink';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { useEntityComposerMention } from '@/components/ui/treeDragDrop/useEntityComposerMention';
import { buildRepositoryFileDragItem } from '@/components/appShell/workspace/workspaceEntitySource';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { buildFileShareClipboardRequest, resolveFileShareActionScope, type FileShareClipboardIntent } from './fileShareClipboard';
import { desktopHostKind, desktopHostPlatform, invokeDesktopHost } from '@/utils/platform/desktopHost';
import { useThisComputerMachineId } from '@/components/machines/add/useMachineAddPaths';
import { resolveMachineControlTargetForSessionFromState } from '@/sync/domains/session/resolveMachineTargetForSessionFromState';
import { useStorage } from '@/sync/domains/state/storage';
import type { OriginalFileActions } from './fileMenus';
import { canOpenFileInDefaultApp } from '@/sync/runtime/files/saveFileBytes';
import { resolveFileViewerKind } from '@/scm/utils/filePresentation';
import { Modal } from '@/modal';
import { t } from '@/text';
import { writeClipboardStringFromUi } from '@/utils/ui/clipboard';

type FileShareCallback = () => void | Promise<void>;

async function reportFileShareFailure(run: () => Promise<void>): Promise<void> {
    try {
        await run();
    } catch (error) {
        const message = typeof error === 'string' ? error : error instanceof Error ? error.message : t('errors.operationFailed');
        Modal.alert(t('common.error'), message);
    }
}

export type WorkspaceFileShareActionsInput = Readonly<{
    workspaceScope: WorkspaceScopeBase | null;
    path: string;
    entryKind?: 'file' | 'directory';
    actionScope?: ServerAccountScope | null;
    linkInput?: WorkspaceFileOpenInput;
    homeDir?: string | null;
    machineReachable: boolean;
    unavailableReason: string;
    cachedContent?: WorkspaceFileCachedContent | null;
    readOpenedContent?: () => WorkspaceFileCachedContent | null;
    composer?: Readonly<{ scope: EntityDragScopeV1; ref: ComposerRefV1; workspace: FileSuggestionScope | null }> | null;
    onSaveAsArtifact?: FileShareCallback;
}>;

/** Supplies behaviour to the canonical file menu; platform and menu presentation stay separate. */
export function useWorkspaceFileShareActions(input: WorkspaceFileShareActionsInput) {
    const mention = useEntityComposerMention();
    const transfers = useWorkspaceFileTransfers({ workspaceScope: input.workspaceScope });
    const actionScope = resolveFileShareActionScope(input.actionScope, input.composer?.scope);
    const execution = useMountedActionExecution(actionScope, { retainInvocation: true });
    const expandedRoot = input.workspaceScope ? resolveAbsolutePath(input.workspaceScope.rootPath, input.homeDir ?? undefined) : null;
    const absolutePath = expandedRoot && isAbsoluteLocalPath(normalizeLocalPathForComparison(expandedRoot) ?? '')
        ? resolveMachineAbsolutePath({ rootPath: expandedRoot, requestPath: input.path, pathKind: 'workspace_entry' })
        : null;
    const copy = (intent: FileShareClipboardIntent) => reportFileShareFailure(async () => {
        if (!execution.isCurrent()) return;
        const request = buildFileShareClipboardRequest({ relativePath: input.path, absolutePath,
            link: intent.kind === 'link' && input.linkInput ? buildWorkspaceFileLink(input.linkInput) : null,
        }, intent);
        if (!request) throw new Error(t('common.unavailable'));
        const result = await writeClipboardStringFromUi(request.input.text, execution.execute);
        if (!execution.isCurrent()) return;
        if (!result.ok) throw new Error(result.error);
    });
    const workspaceSource = resolveWorkspaceFileDownloadSource({ workspaceScope: input.workspaceScope, asZip: false });
    const source = input.machineReachable && workspaceSource.kind === 'workspace' ? workspaceSource
        : resolveWorkspaceFileDownloadSource({ workspaceScope: input.workspaceScope, asZip: false, cachedContent: input.cachedContent });
    const runDownload = (action?: WorkspaceFileDownloadAction) => reportFileShareFailure(async () => {
        // What the person sees; a file its viewer never showed (still opening, too large) goes as it is on the computer.
        const content = input.readOpenedContent?.() ?? (source.kind === 'held' ? source.content : undefined);
        if (!input.machineReachable && (action === 'open' || !content)) throw new Error(input.unavailableReason);
        const result = await transfers.startDownload({ path: input.path, asZip: false,
            action,
            ...(content ? { cachedContent: content } : {}),
        });
        if (!result.ok && !result.canceled) throw new Error(result.error);
    });
    const download = input.readOpenedContent || source.kind !== 'unavailable' ? () => runDownload() : undefined;
    const openInDefaultApp = download && canOpenFileInDefaultApp(resolveFileViewerKind({ path: input.path }).mimeType)
        ? () => runDownload('open') : undefined;
    const target = input.linkInput?.target;
    const sessionId = workspaceSource.kind === 'workspace' && desktopHostKind() === 'tauri'
        && input.entryKind !== 'directory' && target?.kind === 'session'
        ? target.sessionId : null;
    const thisComputerMachineId = useThisComputerMachineId(undefined, sessionId !== null);
    const isLocalFile = thisComputerMachineId !== null && thisComputerMachineId === input.workspaceScope?.machineId;
    const serverId = input.workspaceScope?.serverId;
    const sessionWorkspaceScope = useMemo(() => {
        if (!isLocalFile || !sessionId || !serverId) {
            return { sessions: EMPTY_SCOPED_KEYS, sessionListRowsByServerId: EMPTY_SCOPED_KEYS, machineListByServerId: EMPTY_SCOPED_KEYS, machineListStatusByServerId: EMPTY_SCOPED_KEYS };
        }
        const homeKeys = [serverId, resolveServerProfileScopeIdForIdentifier(serverId)].filter(Boolean);
        return { sessions: [normalizeSessionId(sessionId)], sessionListRowsByServerId: homeKeys, machineListByServerId: homeKeys, machineListStatusByServerId: homeKeys };
    }, [isLocalFile, serverId, sessionId]);
    const sessionWorkspaceRoot = useStorage(state => {
        if (!isLocalFile || !sessionId || !serverId) return null;
        const session = resolveMachineControlTargetForSessionFromState(state, { sessionId, serverId });
        return session?.machineId === thisComputerMachineId ? session.basePath : null;
    }, sessionWorkspaceScope);
    const workspaceRoot = sessionWorkspaceRoot ? resolveAbsolutePath(sessionWorkspaceRoot, input.homeDir ?? undefined) : null;
    const originalFile = useMemo<OriginalFileActions | undefined>(() => {
        if (!workspaceRoot || !absolutePath) return undefined;
        const platform = desktopHostPlatform();
        const handoff = (action: 'open' | 'reveal') => reportFileShareFailure(
            () => invokeDesktopHost<void>('desktop_handoff_workspace_file', { workspaceRoot, filePath: absolutePath, action }),
        );
        return {
            open: () => handoff('open'),
            reveal: () => handoff('reveal'),
            revealTitleKey: platform === 'macos' ? 'files.pane.menu.showInFinder'
                : platform === 'windows' ? 'files.pane.menu.showInExplorer' : 'files.pane.menu.showInFileManager',
        };
    }, [workspaceRoot, absolutePath]);
    const workspace = input.workspaceScope;
    const mentionInComposer = actionScope && workspace ? () => reportFileShareFailure(async () => {
        if (!areServerAccountScopesEqual(actionScope, getActiveServerAccountScope())) return;
        await mention(buildRepositoryFileDragItem({ scope: { serverId: workspace.serverId, accountId: actionScope.accountId }, workspace,
            entryKind: input.entryKind ?? 'file',
            path: resolveMachineAbsolutePath({ rootPath: expandedRoot ?? workspace.rootPath, requestPath: input.path, pathKind: 'workspace_entry' }),
        }), input.path);
    }) : undefined;
    return {
        mentionInComposer, download, openInDefaultApp, originalFile, saveAsArtifact: input.onSaveAsArtifact,
        copyPath: actionScope ? (options?: Readonly<{ absolute?: boolean }>) => copy({ kind: 'path', absolute: options?.absolute }) : undefined,
        copyAbsolutePath: actionScope && absolutePath ? () => copy({ kind: 'path', absolute: true }) : undefined,
        copyLink: actionScope && input.linkInput ? () => copy({ kind: 'link' }) : undefined,
        shareFile: download && Platform.OS === 'android' ? () => runDownload('share') : undefined,
        busy: transfers.downloadState.status === 'downloading',
    };
}
