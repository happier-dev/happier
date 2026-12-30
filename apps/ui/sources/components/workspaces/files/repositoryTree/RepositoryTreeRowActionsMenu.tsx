import * as React from 'react';
import { Platform, View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';

import { ItemRowActions } from '@/components/ui/lists/ItemRowActions';
import type { ItemAction } from '@/components/ui/lists/itemActions';
import { MENU_ROW_METRICS } from '@/components/ui/lists/itemDensityMetrics';
import { t } from '@/text';
import { toTestIdSafeValue } from '@/utils/ui/toTestIdSafeValue';
import { desktopHostKind } from '@/utils/platform/desktopHost';
import { useDeviceType } from '@/utils/platform/responsive';
import type { FilesystemBrowserRowActionsControl } from '@/components/ui/filesystemBrowser/FilesystemBrowserRow';
import { useWorkspaceOpenActions } from '@/components/appShell/workspace/useWorkspaceOpenActions';
import { resolveFileMenuItems, type FileMenuContext } from '@/components/workspaces/files/file/fileMenus';
import { useWorkspaceFileShareActions, type WorkspaceFileShareActionsInput } from '@/components/workspaces/files/file/useWorkspaceFileShareActions';
import type { WorkspaceFileTarget } from '@happier-dev/protocol/actions/workspaceActionFamily';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { artifactViewRoute } from '@/components/artifacts/artifactBrowserModel';
import { useOpenSaveFileAsArtifactDialog } from '@/components/workspaces/files/file/SaveFileAsArtifactDialog';
import { areServerAccountScopesEqual } from '@/sync/domains/scope/serverAccountScope';
import { artifactPublicationWorkspaceFromScope } from '@/sync/ops/actions/artifactWorkspaceSource';
import { getActiveServerAccountScope } from '@/sync/domains/scope/activeServerAccountScope';
import { resolveWorkspaceRefByScope } from '@/sync/domains/workspaces/workspaceRefs';
import { readProjectWorkspaceRefs } from '@/sync/store/domains/projectAccountRows';
import { getStorage } from '@/sync/domains/state/storage';

/** What a tree row's Share items act on: the canonical share owner runs them for the row's own path. */
export type RepositoryTreeRowShareTarget = Readonly<{
    workspaceScope: WorkspaceShareScope;
    actionScope: WorkspaceFileShareActionsInput['actionScope'];
    /** Where a Happier link to the file opens (its Session or Project); no target, no Copy Happier link. */
    linkTarget?: WorkspaceFileTarget | null;
    /** The composer Attach to message adds the file to (the Session's own); none, no Attach. */
    composer?: WorkspaceFileShareActionsInput['composer'];
}>;
type WorkspaceShareScope = WorkspaceFileShareActionsInput['workspaceScope'];

export type RepositoryTreeRowActionMenuItemId =
    | 'repository-tree-menuitem-rename'
    | 'repository-tree-menuitem-delete'
    | 'repository-tree-menuitem-download'
    | 'repository-tree-menuitem-zip'
    | 'repository-tree-menuitem-copy-path'
    | 'repository-tree-menuitem-new-folder'
    | 'repository-tree-menuitem-upload';

type RepositoryTreeRowActionItem = Omit<ItemAction, 'onPress'>;

/** One glyph per item of the shared file menu (lab FB1k); an item without one keeps the file mark. */
const FILE_MENU_ITEM_ICONS: Readonly<Record<string, ItemAction['icon']>> = {
    open: 'eye',
    openBeside: 'square-split-horizontal',
    openAsGallery: 'squares-four',
    openWithBlame: 'clock-counter-clockwise',
    copyPath: 'copy',
    copyLink: 'link',
    mentionInComposer: 'at',
    saveAsArtifact: 'file-arrow-up',
    download: 'download',
    shareFile: 'share-network',
    rename: 'pencil-simple',
    openInDefaultApp: 'arrow-square-out',
    revealInFileManager: 'folder-open',
    restoreBeforeTurn: 'clock-counter-clockwise',
    discard: 'arrow-arc-left',
};

/** The drawn … (session tabs lab F1), and the room its anchor keeps on touch. */
const ROW_MENU_TRIGGER_PX = 24;
const HIDDEN_TRIGGER_STYLE = { width: ROW_MENU_TRIGGER_PX, height: ROW_MENU_TRIGGER_PX, opacity: 0 } as const;
// Touch rows open the menu from a long press and draw no …; the menu still hangs from its place, because a box
// without a size can't be placed and the menu would stay invisible.
const renderNoTrigger = () => <View aria-hidden pointerEvents="none" collapsable={false} style={HIDDEN_TRIGGER_STYLE} />;

export function RepositoryTreeRowActionsMenu(props: Readonly<{
    path: string;
    rowPath?: string;
    omitPathMutation?: boolean;
    href?: string | null;
    kind: 'file' | 'directory';
    disableWriteActions: boolean;
    downloadActionsEnabled: boolean;
    fileMenuContext?: Partial<FileMenuContext>;
    share?: RepositoryTreeRowShareTarget | null;
    onSelect: (itemId: RepositoryTreeRowActionMenuItemId) => void;
    /**
     * A folder's own creation actions (lab p-code ACTIONS): a new folder or uploaded files land inside it.
     * Offered only by hosts that own those effects.
     */
    folderCreation?: Readonly<{ newFolder: boolean; upload: boolean }> | null;
    /** The tree row's reveal: open from a long press, and no … drawn under a finger. */
    control?: FilesystemBrowserRowActionsControl;
}>) {
    const { theme } = useUnistyles();
    const phone = useDeviceType() === 'phone';
    const workspaceOpen = useWorkspaceOpenActions(props.kind === 'file' ? props.href ?? null : null);
    const machineReachable = props.fileMenuContext?.machineReachable ?? !props.disableWriteActions;
    const unavailableReason = props.fileMenuContext?.unavailableReason ?? t('errors.daemonUnavailableBody');
    const file = props.kind === 'file';
    const router = useRouter();
    // A file and a folder open the same Save as Artifact… the File page does; a folder publishes as one HTML
    // Artifact (V-OP-01) and names the page it opens with.
    const actionScope = props.share?.actionScope ?? null;
    const workspaceScope = props.share?.workspaceScope ?? null;
    const linkTarget = props.share?.linkTarget ?? null;
    const openSaveFileAsArtifactDialog = useOpenSaveFileAsArtifactDialog();
    const saveAsArtifact = React.useMemo(() => {
        const publicationWorkspace = workspaceScope && artifactPublicationWorkspaceFromScope(workspaceScope);
        if (!actionScope || !publicationWorkspace) return undefined;
        return () => {
            if (!areServerAccountScopesEqual(actionScope, getActiveServerAccountScope())) return;
            const sourceSessionId = linkTarget?.kind === 'session' ? linkTarget.sessionId : null;
            const project = resolveWorkspaceRefByScope(readProjectWorkspaceRefs(getStorage().getState()), workspaceScope);
            openSaveFileAsArtifactDialog({
                source: { scope: actionScope, sourceSessionId, filePath: props.path,
                    ...(file ? {} : { entrypoint: 'index.html' }),
                    sourceWorkspace: sourceSessionId ? null : publicationWorkspace,
                    sourceProject: project.kind === 'resolved' ? project.ref : null },
                sourceFacts: props.path,
                onOpenArtifact: (artifactId: string) => {
                    if (areServerAccountScopesEqual(actionScope, getActiveServerAccountScope())) router.push(artifactViewRoute(artifactId) as never);
                },
            });
        };
    }, [actionScope, file, linkTarget, openSaveFileAsArtifactDialog, props.path, router, workspaceScope]);
    // The File page's share owner, for this row's path: Copy path / Happier link, Attach and Open in go through it.
    const share = useWorkspaceFileShareActions({
        workspaceScope: props.share?.workspaceScope ?? null,
        path: props.path,
        entryKind: props.kind,
        actionScope: props.share?.actionScope ?? null,
        linkInput: file && props.share?.linkTarget ? { target: props.share.linkTarget, path: props.path } : undefined,
        machineReachable,
        unavailableReason,
        composer: props.share?.composer ?? null,
    });
    const sharedContext = React.useMemo<FileMenuContext>(() => ({
        ...props.fileMenuContext,
        machineReachable,
        unavailableReason,
        hasCachedContent: props.fileMenuContext?.hasCachedContent ?? false,
        platform: props.fileMenuContext?.platform ?? (Platform.OS === 'ios' || Platform.OS === 'android' ? Platform.OS : desktopHostKind() === 'tauri' ? 'tauri' : 'web'),
        isDirectory: props.kind === 'directory',
        copyPath: props.fileMenuContext?.copyPath ?? (share.copyPath ? () => share.copyPath?.()
            : () => props.onSelect('repository-tree-menuitem-copy-path')),
        copyLink: props.fileMenuContext?.copyLink ?? share.copyLink,
        mentionInComposer: props.fileMenuContext?.mentionInComposer ?? share.mentionInComposer,
        openInDefaultApp: props.fileMenuContext?.openInDefaultApp ?? (file ? share.openInDefaultApp : undefined),
        originalFile: share.originalFile,
        saveAsArtifact: props.fileMenuContext?.saveAsArtifact ?? saveAsArtifact,
        shareFile: props.fileMenuContext?.shareFile ?? (file ? share.shareFile : undefined),
        rename: props.omitPathMutation ? undefined
            : props.fileMenuContext?.rename ?? (() => props.onSelect('repository-tree-menuitem-rename')),
        download: props.fileMenuContext?.download ?? (props.kind === 'file' && props.downloadActionsEnabled ? () => props.onSelect('repository-tree-menuitem-download') : undefined),
        openBeside: props.fileMenuContext?.openBeside ?? (workspaceOpen.items.some(item => item.id === 'workspace.open.right')
            ? () => { workspaceOpen.open('splitRight'); } : undefined),
    }), [file, machineReachable, saveAsArtifact, props.downloadActionsEnabled, props.fileMenuContext, props.kind, props.omitPathMutation, props.onSelect, share.mentionInComposer,
        share.copyLink, share.copyPath, share.openInDefaultApp, share.originalFile, share.shareFile, unavailableReason, workspaceOpen]);
    const sharedItems = React.useMemo(() => resolveFileMenuItems(sharedContext, 'treeRow'), [sharedContext]);
    const sharedActions = React.useMemo(() => sharedItems.map(item => ({
        id: `repository-tree-menuitem-${item.id === 'copyPath' ? 'copy-path' : item.id}`,
        title: item.title ?? t(item.titleKey),
        icon: FILE_MENU_ITEM_ICONS[item.id] ?? 'file',
        disabled: item.state !== 'enabled',
        subtitle: item.state === 'enabled' ? undefined : item.state.disabledReason,
        destructive: item.destructive,
        onPress: () => item.run(),
    } satisfies ItemAction)), [sharedItems]);

    const items = React.useMemo<RepositoryTreeRowActionItem[]>(() => {
        // Delete is last and reads as destructive (lab p-code ACTIONS); it still asks first.
        const deleteItem: RepositoryTreeRowActionItem = {
            id: 'repository-tree-menuitem-delete',
            title: t('files.repositoryTree.actions.deleteEllipsis'),
            icon: 'trash',
            destructive: true,
            disabled: props.disableWriteActions,
        };

        if (props.kind === 'file') {
            return [
                ...(props.downloadActionsEnabled
                    ? ([
                        {
                            id: 'repository-tree-menuitem-zip',
                            title: t('files.repositoryTree.actions.downloadAsZip'),
                            icon: 'download',
                            color: theme.colors.text.secondary,
                        },
                    ] satisfies RepositoryTreeRowActionItem[])
                    : []),
                ...(props.omitPathMutation ? [] : [deleteItem]),
            ];
        }

        return [
            ...(props.downloadActionsEnabled
                ? ([
                    {
                        id: 'repository-tree-menuitem-zip',
                        title: t('files.repositoryTree.actions.downloadAsZip'),
                        icon: 'download',
                        color: theme.colors.text.secondary,
                    },
                ] satisfies RepositoryTreeRowActionItem[])
                : []),
            ...(props.folderCreation?.newFolder ? [{
                id: 'repository-tree-menuitem-new-folder',
                title: t('files.repositoryTree.actions.newFolderEllipsis'),
                icon: 'folder-plus',
                color: theme.colors.text.secondary,
                disabled: props.disableWriteActions,
            } satisfies RepositoryTreeRowActionItem] : []),
            ...(props.folderCreation?.upload ? [{
                id: 'repository-tree-menuitem-upload',
                title: t('files.repositoryTree.actions.uploadFilesEllipsis'),
                icon: 'upload',
                color: theme.colors.text.secondary,
            } satisfies RepositoryTreeRowActionItem] : []),
            ...(props.omitPathMutation ? [] : [deleteItem]),
        ];
    }, [props.disableWriteActions, props.downloadActionsEnabled, props.folderCreation?.newFolder, props.folderCreation?.upload, props.kind, props.omitPathMutation, theme.colors.text.secondary]);

    const rowPath = props.rowPath ?? props.path;
    const menuTitle = rowPath.split('/').filter(Boolean).at(-1) ?? rowPath;
    // Lab FB1k: open first (under the file's name), then share, the row's own file operations, and Discard
    // last and red, each run of rows set apart by a quiet rule.
    const rowActions = React.useMemo<ItemAction[]>(() => {
        const inGroup = (id: string, title = '') => (action: ItemAction): ItemAction => ({ ...action, group: { id, title } });
        // The phone sheet's own title names the file, so its first run carries no second label.
        const openTitle = phone ? '' : menuTitle;
        return [
            ...sharedActions.filter((_, index) => sharedItems[index].group === 'open').map(inGroup('open', openTitle)),
            ...workspaceOpen.items.filter(item => item.id !== 'workspace.open.right' || !sharedItems.some(shared => shared.id === 'openBeside'))
                .map(item => inGroup('open', openTitle)({ id: item.id, title: item.title, icon: item.icon, onPress: () => { workspaceOpen.select(item.id); } })),
            ...sharedActions.filter((_, index) => sharedItems[index].group !== 'open' && sharedItems[index].group !== 'change').map(inGroup('share')),
            ...items.filter(item => !item.destructive).map(item => inGroup('file')({ ...item, onPress: () => props.onSelect(item.id as RepositoryTreeRowActionMenuItemId) })),
            ...sharedActions.filter((_, index) => sharedItems[index].group === 'change').map(inGroup('change')),
            // Delete closes the menu, set apart with the other changes that drop work; a phone sheet says what it removes.
            ...items.filter(item => item.destructive).map(item => inGroup('change')({
                ...item,
                ...(phone ? { subtitle: t(file ? 'files.repositoryTree.actions.deleteFileConsequence' : 'files.repositoryTree.actions.deleteFolderConsequence') } : {}),
                onPress: () => props.onSelect(item.id as RepositoryTreeRowActionMenuItemId),
            })),
        ];
    }, [file, items, menuTitle, phone, props.onSelect, sharedActions, sharedItems, workspaceOpen]);

    // Room for the whole menu (its title row, every item, each group's hairline spacing), so no item is cut at the
    // menu's foot on a desktop window (lab FB1k); the popover still shrinks to a shorter window and scrolls.
    const menuGroupCount = new Set(rowActions.map(action => action.group?.id)).size;
    const menuContentHeightPx = (rowActions.length + 1) * MENU_ROW_METRICS.minHeightPx
        + menuGroupCount * 2 * MENU_ROW_METRICS.groupSeparatorSpacingPx;
    const folder = rowPath.split('/').filter(Boolean).slice(0, -1).join('/');
    const phoneSheet = React.useMemo(() => (folder ? { subtitle: folder } : {}), [folder]);
    const safePath = React.useMemo(() => toTestIdSafeValue(rowPath), [rowPath]);
    const triggerId = `repository-tree-row-menu-${safePath}`;

    return (
        <ItemRowActions
            title={menuTitle}
            // Lab FB1k: open first, then share, the row's own file operations, and Discard last and red.
            actions={rowActions}
            overflowTriggerTestID={triggerId}
            compactThreshold={Number.POSITIVE_INFINITY}
            overflowMaxHeightCap={menuContentHeightPx}
            // Phone (lab FB1kp): the same items in the bottom sheet over a scrim, named by the row's file and folder.
            overflowPhoneSheet={phoneSheet}
            compactActionIds={[]}
            iconSize={14}
            // Tree rows are 28 px (session tabs lab F1): the ⋯ is drawn at 24 and its press frame grows
            // vertically to the platform floor, so it never makes the row taller.
            actionControlSizePx={ROW_MENU_TRIGGER_PX}
            gap={0}
            overflowOpen={props.control?.open}
            onOverflowOpenChange={props.control?.onOpenChange}
            renderOverflowTrigger={props.control?.triggerHidden ? renderNoTrigger : undefined}
        />
    );
}
