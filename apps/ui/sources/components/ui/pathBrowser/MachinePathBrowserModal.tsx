import * as React from 'react';
import { Platform, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { Modal, type CustomModalInjectedProps } from '@/modal';
import { useModalCardChrome } from '@/modal/components/card/useModalCardChrome';
import { FilesystemBrowser } from '@/components/ui/filesystemBrowser/FilesystemBrowser';
import type { FilesystemBrowserNode } from '@/components/ui/filesystemBrowser/filesystemBrowserTypes';
import { isFilesystemErrorRetryable, resolveFilesystemErrorReason } from '@/components/ui/filesystemBrowser/filesystemErrorReason';
import { useFilesystemTreeKeyboard } from '@/components/ui/filesystemBrowser/useFilesystemTreeKeyboard';
import type { VirtualizedListRef } from '@/components/ui/lists/virtualized/virtualizedListTypes';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { shadowLevelStyle } from '@/shadowElevation';
import { useLazyDirectoryTree } from '@/hooks/ui/filesystem/useLazyDirectoryTree';
import type { LazyDirectoryTreeLoadResult } from '@/hooks/ui/filesystem/lazyDirectoryTreeTypes';
import {
    clearCachedMachineFileBrowserEntries,
    clearCachedMachineFileBrowserRoots,
    getCachedMachineFileBrowserDirectoryMetadata,
    getCachedMachineFileBrowserEntries,
    getCachedMachineFileBrowserRoots,
    listMachineFileBrowserDirectoryEntries,
    listMachineFileBrowserRoots,
    warmMachineFileBrowserDirectoryCache,
    warmMachineFileBrowserRoots,
} from '@/sync/domains/input/machineFileBrowser';
import { workspaceCreateDirectory } from '@/sync/ops/workspaceFileSystem';
import { useWorkspaceFileQuery } from '@/sync/domains/workspaces/files/useWorkspaceFileQuery';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { t } from '@/text';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import type { ItemAction } from '@/components/ui/lists/itemActions';
import { FilesystemBrowserToolbarChrome, type FilesystemBrowserToolbarAction } from '@/components/ui/filesystemBrowser/FilesystemBrowserToolbarChrome';

import { PATH_BROWSER_CONFIRM_TEST_ID, PATH_BROWSER_CREATE_FOLDER_TEST_ID, PATH_BROWSER_MODAL_TEST_ID, PATH_BROWSER_ROOT_ERROR_TEST_ID } from './pathBrowserTestIds';
import { MachinePathBrowserListRow } from './MachinePathBrowserListRow';
import {
    PATH_BROWSER_MODAL_MIN_BODY_HEIGHT_PX,
    PATH_BROWSER_MODAL_WIDTH_PX,
    PathBrowserModalFooter,
} from './PathBrowserModalFooter';
import { ManagedWorkspacePreparation, type ManagedWorkspacePreparationRequest, type PreparedManagedWorkspace } from './ManagedWorkspacePreparation';
import { Icon, type IconName } from '@/components/ui/icons/Icon';
import { motionTokens } from '@/components/ui/motion/motionTokens';
import { useMachineListForServerSelection, useServerScopedMachine, useWorkspaceRefs } from '@/sync/store/hooks';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import type { Machine } from '@/sync/domains/state/storageTypes';
import type { WorkspaceRefV1 } from '@/sync/domains/workspaces/workspaceRefModel';
import { formatPathRelativeToHome } from '@/utils/sessions/formatPathRelativeToHome';
import { isAtRoot, splitInputIntoDirectoryAndLeaf } from '@/utils/path/browseSegments';
import { resolveAbsolutePath } from '@/utils/path/pathUtils';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import { isManagedWorkspaceRefV2, type ManagedWorkspaceLocatorV2 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { normalizeWorkspaceRootPathV1 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import { useCurrentUiContextCommandBridge } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import { useTypedFolder } from './useTypedFolder';
import { useMachinePathBrowserCommands } from './useMachinePathBrowserCommands';
import { SessionMachineField } from '@/components/sessions/new/placement/SessionPlacementChips';
import { normalizeAbsoluteLocalPath, normalizeLocalPathForComparison, resolvePathRelativeToRoot } from '@/utils/path/resolvePathRelativeToRoot';
import { useManagedMachineName } from '@/components/approvals/approvalReferenceReading';

export type MachinePathBrowserModalProps = CustomModalInjectedProps & Readonly<{
    currentUiContextCommandScope?: string;
    callerContext?: ActionExecutorContext;
    machineId: string;
    workspace?: ManagedWorkspaceLocatorV2;
    /** A workspace with no access yet: the chooser prepares it first, then browses what it settles to. */
    prepare?: ManagedWorkspacePreparationRequest;
    /** The prepared workspace, returned with the picked folder. */
    onPrepared?: (workspace: ManagedWorkspaceLocatorV2) => void;
    serverId?: string | null;
    rootDirectoryPath?: string;
    title?: string;
    initialPath?: string | null;
    includeFiles?: boolean;
    selectionMode?: 'directory' | 'file';
    /** The caller takes the Machine back with the path, so the header offers the Home's other Machines. */
    allowMachineChange?: boolean;
    /** The Machines that choice offers; absent: all of the Home's. */
    machineIds?: readonly string[];
    /** When provided, folders that already match a Project on the browsed machine/workspace show "Already a project · Open". */
    onOpenExistingProject?: (workspaceRef: WorkspaceRefV1) => void;
    /** The picked path and the Machine it lives on (the one browsed when it was picked). */
    onResolve: (path: string | null, machineId?: string) => void;
}>;

export type MachinePathBrowserViewProps = Readonly<{
    currentUiContextCommandScope?: string;
    callerContext?: ActionExecutorContext;
    machineId: string;
    workspace?: ManagedWorkspaceLocatorV2;
    serverId?: string | null;
    /**
     * When set, the browser is scoped to this absolute directory and will not list machine roots.
     */
    rootDirectoryPath?: string | null;
    title?: string;
    initialPath?: string | null;
    includeFiles?: boolean;
    selectionMode?: 'directory' | 'file';
    /**
     * - `modal`: publishes its title band, header action and footer as the shared modal card chrome.
     * - `popover`: renders only the browser body (assumes the parent popover provides the surface).
     */
    variant?: 'modal' | 'popover';
    /**
     * - `confirm`: selection is applied via the footer confirm button.
     * - `immediate`: selecting a compatible node applies selection immediately.
     */
    interaction?: 'confirm' | 'immediate';
    /**
     * Used by popover renderers to cap the view height.
     */
    maxHeight?: number;
    /** Injected by `CustomModal`: the `modal` variant publishes its card chrome through it. */
    setChrome?: CustomModalInjectedProps['setChrome'];
    /** Set when the caller takes another Machine: the header's Machine becomes a chooser. */
    onMachineChange?: (machineId: string) => void;
    /** The Machines that choice offers; absent: all of the Home's. */
    machineIds?: readonly string[];
    /** When provided, folders that already match a Project on the browsed machine/workspace show "Already a project · Open". */
    onOpenExistingProject?: (workspaceRef: WorkspaceRefV1) => void;
    /** Invoked if a reused managed workspace attachment fails its root listing with target/power unavailability. */
    onReusedAttachmentUnavailable?: () => void;
    onPickPath: (path: string) => void;
    onRequestClose?: () => void;
}>;

/**
 * Matches saved Project checkouts from the Projects list owner (`useWorkspaceRefs`) to browsed paths on the
 * current machine or managed workspace (Owner Decision 5a: "Already a project · Open").
 */
export function findExistingProjectsByNormalizedPath(params: Readonly<{
    workspaceRefs: readonly WorkspaceRefV1[];
    serverId?: string | null;
    machineId: string;
    workspace?: ManagedWorkspaceLocatorV2;
}>): ReadonlyMap<string, WorkspaceRefV1> {
    const matches = new Map<string, WorkspaceRefV1>();
    const targetServerId = params.workspace?.serverId ?? params.serverId ?? null;
    for (const ref of params.workspaceRefs) {
        if (params.workspace) {
            if (!isManagedWorkspaceRefV2(ref)) continue;
            if (!areServerProfileIdentifiersEquivalent(ref.serverId, params.workspace.serverId)) continue;
            if (ref.managedId !== params.workspace.managedId) continue;
        } else {
            if (isManagedWorkspaceRefV2(ref)) continue;
            if (ref.machineId !== params.machineId) continue;
            if (!targetServerId || !areServerProfileIdentifiersEquivalent(ref.serverId, targetServerId)) continue;
        }
        const key = normalizeWorkspaceRootPathV1(ref.rootPath);
        if (key && !matches.has(key)) {
            matches.set(key, ref);
        }
    }
    return matches;
}

const styles = StyleSheet.create((theme) => ({
    body: {
        flex: 1,
        minHeight: 0,
    },
    headerActionButton: {
        padding: theme.space.s2,
    },
    contextMenu: {
        width: 220,
        borderRadius: 12,
        overflow: 'hidden',
        backgroundColor: theme.colors.surface.base,
        borderWidth: 1,
        borderColor: theme.colors.border.default,
        ...shadowLevelStyle(theme.colors.shadowLevels[5]),
    },
}));

function normalizeAbsolutePath(path: string | null | undefined): string | null {
    const value = path ?? '';
    if (!value) return null;
    if (value.startsWith('/')) return value.replace(/\/+$/g, '') || '/';
    if (/^[A-Za-z]:[\\/]/.test(value)) {
        return value.replace(/[\\/]+$/g, '') + (/[A-Za-z]:$/.test(value) ? '\\' : '');
    }
    return null;
}

function joinMachinePath(parentDirectoryPath: string, child: string): string {
    if (!child) return parentDirectoryPath;

    const normalizedAbsolute = normalizeAbsolutePath(child);
    if (normalizedAbsolute) return normalizedAbsolute;

    const leadingTrimmedChild = child.replace(/^[\\/]+/g, '');
    const isWindows = /^[A-Za-z]:[\\/]/.test(parentDirectoryPath) || parentDirectoryPath.includes('\\');
    if (isWindows) {
        const parentIsDriveRoot = /^[A-Za-z]:[\\/]?$/.test(parentDirectoryPath);
        if (parentIsDriveRoot) {
            const root = parentDirectoryPath.endsWith('\\') || parentDirectoryPath.endsWith('/')
                ? parentDirectoryPath
                : `${parentDirectoryPath}\\`;
            return normalizeAbsolutePath(`${root}${leadingTrimmedChild}`) ?? `${root}${leadingTrimmedChild}`;
        }
        const base = parentDirectoryPath.replace(/[\\/]+$/g, '');
        return normalizeAbsolutePath(`${base}\\${leadingTrimmedChild}`) ?? `${base}\\${leadingTrimmedChild}`;
    }

    if (parentDirectoryPath === '/') {
        return normalizeAbsolutePath(`/${leadingTrimmedChild}`) ?? `/${leadingTrimmedChild}`;
    }
    const base = parentDirectoryPath.replace(/\/+$/g, '');
    return normalizeAbsolutePath(`${base}/${leadingTrimmedChild}`) ?? `${base}/${leadingTrimmedChild}`;
}

function buildInitialExpandedPaths(path: string | null): string[] {
    if (!path) return [];
    if (path.startsWith('/')) {
        const segments = path.split('/').filter(Boolean);
        const out: string[] = ['/'];
        let current = '';
        for (let index = 0; index < segments.length; index += 1) {
            current = `${current}/${segments[index]}`;
            out.push(current || '/');
        }
        return out;
    }
    const driveMatch = /^([A-Za-z]:)[\\/](.*)$/.exec(path);
    if (!driveMatch) return [];
    const root = `${driveMatch[1]}\\`;
    const segments = driveMatch[2].split(/[\\/]+/).filter(Boolean);
    const out: string[] = [root];
    let current = root.replace(/[\\/]$/, '');
    for (let index = 0; index < segments.length; index += 1) {
        current = `${current}\\${segments[index]}`;
        out.push(current);
    }
    return out;
}

function buildInitialExpandedPathsWithinRoot(rootDirectoryPath: string, initialPath: string | null): string[] {
    const root = normalizeAbsolutePath(rootDirectoryPath) ?? null;
    if (!root) return [];
    if (!initialPath) return [];
    const relative = resolvePathRelativeToRoot({ path: initialPath, root, preservePathSpelling: true });
    if (relative === null || relative === '.') return [];

    const out: string[] = [];
    let current = root;
    for (const segment of relative.split('/')) {
        current = joinMachinePath(current, segment);
        out.push(current);
    }
    return out;
}

function typedPathKey(path: string): string {
    return normalizeLocalPathForComparison(path, { preserveWhitespace: true }) ?? path;
}

/**
 * A typed or pasted absolute path: the folder to list and the start of the name to keep in it
 * (`/var/tmp/pro` → `/var/tmp`, `pro`; `/var/tmp/` → `/var/tmp`, ``). Null for a name search.
 */
function readTypedMachinePath(query: string): Readonly<{ directory: string; prefix: string }> | null {
    const raw = query.trim();
    if (!raw.startsWith('/') && !/^[A-Za-z]:[\\/]/.test(raw)) return null;
    const platform = raw.startsWith('/') ? 'unix' : 'windows';
    const { dir, leaf } = splitInputIntoDirectoryAndLeaf(raw, platform);
    const directory = isAtRoot(dir, platform) ? dir : normalizeAbsolutePath(dir);
    return directory ? { directory, prefix: leaf } : null;
}

function buildInitialSelectionCandidates(path: string | null): string[] {
    return buildInitialExpandedPaths(path).slice().reverse();
}

function getPathBrowserDisplayName(path: string): string {
    const trimmed = String(path ?? '').trim();
    if (!trimmed) return '';
    const segments = trimmed.split(/[\\/]+/).filter(Boolean);
    return segments.at(-1) ?? trimmed;
}

function buildInitialPathPreviewEntries(params: Readonly<{
    directoryPath: string;
    initialExpandedPaths: readonly string[];
}>): Array<{
    name: string;
    path: string;
    type: 'directory';
    source: 'preview';
}> | null {
    const rootPath = params.initialExpandedPaths[0] ?? null;
    if (!rootPath) return null;
    const previewPath = params.directoryPath === ''
        ? rootPath
        : params.directoryPath === rootPath
            ? params.initialExpandedPaths[1] ?? null
            : null;
    if (!previewPath) return null;

    return [{
        name: getPathBrowserDisplayName(previewPath),
        path: previewPath,
        type: 'directory' as const,
        source: 'preview' as const,
    }];
}

function toRootEntries(machineId: string, serverId?: string | null) {
    return (getCachedMachineFileBrowserRoots({ machineId, serverId }) ?? []).map((root) => ({
        name: root.label,
        path: root.path,
        type: 'directory' as const,
    }));
}

export function MachinePathBrowserView(props: MachinePathBrowserViewProps): React.ReactElement {
    const { theme } = useUnistyles();
    const CommandBridge = useCurrentUiContextCommandBridge();
    const folderCaller = React.useMemo(() => new AbortController(), [props.machineId, props.serverId]);
    const browserListRef = React.useRef<VirtualizedListRef | null>(null);
    const lastScrolledSelectionRef = React.useRef<string | null>(null);
    const shouldAutoScrollInitialSelectionRef = React.useRef(false);
    const workspace = props.workspace;
    const rootInput = workspace?.rootPath ?? props.rootDirectoryPath ?? null;
    const rootDirectoryPath = React.useMemo(() => normalizeAbsolutePath(rootInput) ?? '', [rootInput]);
    const usesRootsListing = !workspace && rootDirectoryPath === '';
    const [searchSession, setSearchSession] = React.useState<{
        query: string;
        scopeKey: string;
        startingDirectory: string;
        expandedForQuery?: ReadonlySet<string>;
    } | null>(null);
    // A workspace chooser picks a folder to work in, so its dot-folders stay out of the way (remote workspaces lab).
    const [showHidden, setShowHidden] = React.useState(() => !workspace);
    const [treeRead, setTreeRead] = React.useState(() => ({ nonce: 0, callerContext: props.callerContext }));
    const [queryRead, setQueryRead] = React.useState(() => ({ nonce: 0, callerContext: props.callerContext }));
    const machineHomeDir = useServerScopedMachine(props.serverId, props.machineId)?.metadata?.homeDir ?? undefined;
    const initialPath = React.useMemo(
        () => normalizeAbsolutePath(resolveAbsolutePath(props.initialPath ?? '', workspace ? undefined : machineHomeDir)),
        [machineHomeDir, props.initialPath, workspace],
    );
    const includeFiles = props.includeFiles === true || props.selectionMode === 'file';
    const selectionMode = props.selectionMode ?? 'directory';
    const variant = props.variant ?? 'modal';
    const interaction = props.interaction ?? 'confirm';
    // A modal browser always renders inside the shared card: its title band, actions and footer are the
    // card chrome (`useModalCardChrome`), never a header of its own.
    const useCardChrome = variant === 'modal';
    const enableContextMenu = !workspace && variant === 'modal';
    const initialExpandedPaths = React.useMemo(() => (
        usesRootsListing
            ? buildInitialExpandedPaths(initialPath)
            : workspace
                ? [rootDirectoryPath, ...buildInitialExpandedPathsWithinRoot(rootDirectoryPath, initialPath)]
                : buildInitialExpandedPathsWithinRoot(rootDirectoryPath, initialPath)
    ), [initialPath, rootDirectoryPath, usesRootsListing, workspace]);
    // A workspace tree is drawn under its root path as its one root row, open, as a Machine's roots are.
    const workspaceRootEntries = React.useMemo(() => (workspace && rootDirectoryPath !== '' ? [{
        name: rootDirectoryPath, path: rootDirectoryPath, type: 'directory' as const, source: 'remote' as const,
    }] : null), [rootDirectoryPath, workspace]);
    const initialSelectionCandidates = React.useMemo(() => initialExpandedPaths.slice().reverse(), [initialExpandedPaths]);
    const [pickedPath, setSelectedPath] = React.useState<string | null>(null);
    /** The search the folder was picked under: a later search shows other rows, so Use waits for a pick among them. */
    const [pickedUnderQuery, setPickedUnderQuery] = React.useState('');
    const [expandedPaths, setExpandedPaths] = React.useState<string[]>(() => initialExpandedPaths);
    const shouldAutoSelectInitialPathRef = React.useRef(true);
    const [isCreatingFolder, setIsCreatingFolder] = React.useState(false);
    React.useEffect(() => {
        setIsCreatingFolder(false);
        return () => folderCaller.abort();
    }, [folderCaller]);
    const contextMenuAnchorRef = React.useRef<View | null>(null);
    const [contextMenuAnchorsByPath] = React.useState(() => ({ current: new Map<string, View>() }));
    const trackContextMenuAnchor = React.useCallback((path: string, anchor: View | null) => {
        if (anchor) contextMenuAnchorsByPath.current.set(path, anchor);
        else contextMenuAnchorsByPath.current.delete(path);
    }, []);
    const [contextMenuDirectoryPath, setContextMenuDirectoryPath] = React.useState<string | null>(null);
    const inlineLayoutStyle = React.useMemo(() => {
        const maxHeight = typeof props.maxHeight === 'number' && Number.isFinite(props.maxHeight)
            ? Math.max(240, props.maxHeight)
            : undefined;
        return {
            width: '100%',
            maxHeight,
        } as const;
    }, [props.maxHeight]);

    const onReusedAttachmentUnavailable = props.onReusedAttachmentUnavailable;
    const getCachedEntries = React.useCallback((directoryPath: string) => {
        if (workspace && directoryPath === '') return workspaceRootEntries;
        if (!workspace && usesRootsListing) {
            const previewEntries = buildInitialPathPreviewEntries({
                directoryPath,
                initialExpandedPaths,
            });
            if (previewEntries) {
                return previewEntries;
            }
            if (directoryPath === '') {
                return toRootEntries(props.machineId, props.serverId);
            }
        }
        return getCachedMachineFileBrowserEntries({
            machineId: props.machineId,
            workspace,
            serverId: props.serverId,
            directoryPath,
            includeFiles,
        })?.map((entry) => ({
            name: entry.name,
            path: entry.path,
            type: entry.type,
            sizeBytes: entry.sizeBytes,
            modifiedMs: entry.modifiedMs,
            source: 'remote' as const,
        })) ?? null;
    }, [includeFiles, initialExpandedPaths, props.machineId, props.serverId, usesRootsListing, workspace, workspaceRootEntries]);

    const getCachedDirectoryMetadata = React.useCallback((directoryPath: string) => {
        if (workspace && directoryPath === '') return workspaceRootEntries ? { truncated: false } : null;
        if (!workspace && usesRootsListing && directoryPath === '') {
            return { truncated: false };
        }
        return getCachedMachineFileBrowserDirectoryMetadata({
            machineId: props.machineId,
            workspace,
            serverId: props.serverId,
            directoryPath,
            includeFiles,
        });
    }, [includeFiles, props.machineId, props.serverId, usesRootsListing, workspace, workspaceRootEntries]);

    const loadDirectoryEntries = React.useCallback(async (directoryPath: string, signal: AbortSignal, callerContext?: ActionExecutorContext): Promise<LazyDirectoryTreeLoadResult> => {
        if (workspaceRootEntries && directoryPath === '') return { ok: true, entries: workspaceRootEntries };
        if (usesRootsListing && directoryPath === '') {
            const result = await listMachineFileBrowserRoots({ machineId: props.machineId, serverId: props.serverId, signal, callerContext });
            if (!result.ok) return result;
            return {
                ok: true,
                entries: result.roots.map((root) => ({
                    name: root.label,
                    path: root.path,
                    type: 'directory' as const,
                    source: 'remote' as const,
                })),
            };
        }
        const result = await listMachineFileBrowserDirectoryEntries({
            machineId: props.machineId,
            workspace,
            directoryPath,
            includeFiles,
            serverId: props.serverId,
            signal,
            callerContext,
        });
        if (!result.ok) {
            const refusalCode = result.errorCode ?? result.error;
            if (
                workspace
                && directoryPath === rootDirectoryPath
                && onReusedAttachmentUnavailable
                && (refusalCode === 'target_unavailable' || refusalCode === 'managed_power_required')
            ) {
                clearCachedMachineFileBrowserEntries({ machineId: props.machineId, workspace, serverId: props.serverId });
                onReusedAttachmentUnavailable();
            }
            return result;
        }
        return {
            ok: true,
            entries: result.entries.map((entry) => ({
                name: entry.name,
                path: entry.path,
                type: entry.type,
                sizeBytes: entry.sizeBytes,
                modifiedMs: entry.modifiedMs,
                source: 'remote' as const,
            })),
            truncated: result.truncated,
        };
    }, [includeFiles, onReusedAttachmentUnavailable, props.machineId, props.serverId, rootDirectoryPath, usesRootsListing, workspace, workspaceRootEntries]);

    const warmDirectoryEntries = React.useCallback(async (directoryPath: string, signal: AbortSignal, callerContext?: ActionExecutorContext): Promise<LazyDirectoryTreeLoadResult> => {
        if (workspaceRootEntries && directoryPath === '') return { ok: true, entries: workspaceRootEntries };
        if (usesRootsListing && directoryPath === '') {
            const result = await warmMachineFileBrowserRoots({ machineId: props.machineId, serverId: props.serverId, signal, callerContext });
            if (!result.ok) return result;
            return {
                ok: true,
                entries: result.roots.map((root) => ({
                    name: root.label,
                    path: root.path,
                    type: 'directory' as const,
                    source: 'remote' as const,
                })),
            };
        }
        const result = await warmMachineFileBrowserDirectoryCache({
            machineId: props.machineId,
            workspace,
            directoryPath,
            includeFiles,
            serverId: props.serverId,
            signal,
            callerContext,
        });
        if (!result.ok) return result;
        return {
            ok: true,
            entries: result.entries.map((entry) => ({
                name: entry.name,
                path: entry.path,
                type: entry.type,
                sizeBytes: entry.sizeBytes,
                modifiedMs: entry.modifiedMs,
                source: 'remote' as const,
            })),
            truncated: result.truncated,
        };
    }, [includeFiles, props.machineId, props.serverId, usesRootsListing, workspace, workspaceRootEntries]);

    const activeServer = useActiveServerSnapshot(props.serverId == null);
    const deepSearchServerId = props.serverId ?? activeServer.serverId;
    const treeScopeKey = JSON.stringify([props.machineId, deepSearchServerId, workspace?.controller.installationId,
        workspace?.managedId, includeFiles, rootDirectoryPath]);
    const currentSearch = searchSession?.scopeKey === treeScopeKey ? searchSession : null;
    const searchQuery = currentSearch?.query ?? '';
    React.useEffect(() => {
        setSearchSession(previous => previous?.scopeKey === treeScopeKey ? previous : null);
    }, [treeScopeKey]);
    const {
        nodes: rawNodes,
        rootLoaded,
        rootLoading,
        rootError,
        retryRoot,
        retryDirectory,
        toggleDirectory,
    } = useLazyDirectoryTree<ActionExecutorContext>({
        scopeKey: treeScopeKey,
        enabled: true,
        rootDirectoryPath: usesRootsListing || workspaceRootEntries ? '' : rootDirectoryPath,
        expandedPaths,
        onExpandedPathsChange: setExpandedPaths,
        reloadToken: treeRead.nonce,
        loadContext: treeRead.callerContext,
        getCachedEntries,
        getCachedDirectoryMetadata,
        loadDirectoryEntries,
        warmDirectoryEntries,
        warmChildDirectoriesLimit: 2,
    });

    // Warm managed workspace reopen paints cached entries immediately while revalidating the
    // workspace root in the background once (cold opens already load via expandedPaths).
    const revalidatedWorkspaceRootRef = React.useRef<string | null>(null);
    React.useEffect(() => {
        if (!workspace || !workspaceRootEntries || rootDirectoryPath === '') return;
        if (revalidatedWorkspaceRootRef.current === treeScopeKey) return;
        revalidatedWorkspaceRootRef.current = treeScopeKey;
        if (getCachedMachineFileBrowserEntries({
            machineId: props.machineId,
            workspace,
            serverId: props.serverId,
            directoryPath: rootDirectoryPath,
            includeFiles,
        }) !== null) {
            void retryDirectory(rootDirectoryPath, treeRead.callerContext);
        }
    }, [includeFiles, props.machineId, props.serverId, retryDirectory, rootDirectoryPath, treeRead.callerContext, treeScopeKey, workspace, workspaceRootEntries]);

    const typedPath = React.useMemo(() => {
        // `~/…` is the form this picker shows a chosen folder in, so it reads that form too.
        const parsed = readTypedMachinePath(resolveAbsolutePath(searchQuery.trim(), machineHomeDir));
        if (!parsed || !rootDirectoryPath) return parsed;
        const directory = normalizeAbsoluteLocalPath(parsed.directory.replace(/\\/g, '/'));
        const relative = resolvePathRelativeToRoot({ path: directory, root: rootDirectoryPath, preservePathSpelling: true });
        if (relative === null) return null;
        return { ...parsed, directory: relative === '.' ? rootDirectoryPath
            : relative.split('/').reduce(joinMachinePath, rootDirectoryPath) };
    }, [machineHomeDir, rootDirectoryPath, searchQuery]);
    const typedTarget = typedPath ? (typedPath.prefix ? joinMachinePath(typedPath.directory, typedPath.prefix) : typedPath.directory) : null;
    // A typed path is the choice: while it is not there, nothing else (the open root) stands in for it.
    const canPickLoadedRoot = workspace && typedTarget === null && rootLoaded && !rootError && selectionMode === 'directory'
        && (!initialPath || initialPath === rootDirectoryPath);
    const selectedPath = pickedPath ?? (canPickLoadedRoot ? rootDirectoryPath : null);
    // The selection is shown once: beside the confirm button when there is one, else under the title.
    let selectedPathLabel: string | null = null;
    if (selectedPath) {
        selectedPathLabel = selectionMode === 'file' && rootDirectoryPath
            ? resolvePathRelativeToRoot({ path: selectedPath, root: rootDirectoryPath, preservePathSpelling: true })
            : formatPathRelativeToHome(selectedPath, workspace ? undefined : machineHomeDir);
    }
    const headerSelectedPathLabel = interaction === 'confirm' ? null : selectedPathLabel;

    const nodesByPath = React.useMemo(() => {
        return new Map(rawNodes.map((node) => [node.path, node] as const));
    }, [rawNodes]);

    const hiddenStateByPath = React.useMemo(() => new Map<string, boolean>(), []);
    const isHiddenByAncestors = React.useCallback((node: FilesystemBrowserNode): boolean => {
        const cached = hiddenStateByPath.get(node.path);
        if (typeof cached === 'boolean') return cached;

        const compute = () => {
            if (node.type === 'file' || node.type === 'directory') {
                if (node.name.startsWith('.')) return true;
            }
            const parentPath = node.parentDirectoryPath;
            if (!parentPath) return false;
            const parent = nodesByPath.get(parentPath);
            if (!parent) return false;
            return isHiddenByAncestors(parent);
        };

        const next = compute();
        hiddenStateByPath.set(node.path, next);
        return next;
    }, [hiddenStateByPath, nodesByPath]);

    const deepSearchRootDirectoryPath = rootDirectoryPath || currentSearch?.startingDirectory || '';
    const deepSearchEnabled = !workspace && typedPath === null && deepSearchRootDirectoryPath !== '' && searchQuery.trim().length > 0;
    const typedDirectoryKey = typedPath ? typedPathKey(typedPath.directory) : null;
    const typedTargetKey = typedTarget === null ? null : typedPathKey(typedTarget);
    const typedEntriesByPath = React.useMemo(() => {
        const entries = new Map<string, FilesystemBrowserNode>();
        if (typedDirectoryKey !== null) {
            for (const node of rawNodes) {
                if (node.type === 'directory' || node.type === 'file') entries.set(typedPathKey(node.path), node);
            }
        }
        return entries;
    }, [rawNodes, typedDirectoryKey]);
    const typedListedTarget = typedTargetKey === null ? undefined : typedEntriesByPath.get(typedTargetKey);
    // A typed name in a folder whose listing is capped may sit past the first page: ask the Machine for
    // that name among the folder's children instead of filtering the capped page (QA-BREADTH Q11).
    const typedLookupDirectory = !workspace && typedPath?.prefix && typedDirectoryKey !== null
        ? rawNodes.find(node => node.type === 'info' && node.infoKind === 'truncated'
            && node.parentDirectoryPath && typedPathKey(node.parentDirectoryPath) === typedDirectoryKey)?.parentDirectoryPath ?? null
        : null;
    // The typed folder itself, when no listing on the way shows it (a folder above it lists only its first entries, or
    // it is not there at all): the Machine reads that one folder, so a path that exists is usable at any depth.
    const typedWay = React.useMemo(() => new Set(typedPath ? buildInitialExpandedPaths(typedPath.directory).map(typedPathKey) : []), [typedPath]);
    const typedWayLoading = rootLoading || rawNodes.some((node) => node.isLoadingChildren === true && typedWay.has(typedPathKey(node.path)));
    const typedFolder = useTypedFolder({
        path: selectionMode === 'directory' && typedTarget !== null && !typedWayLoading && !typedListedTarget ? typedTarget : null,
        load: loadDirectoryEntries, read: queryRead,
    });
    const enableRowLongPressContextMenu = enableContextMenu && Platform.OS !== 'web';

    const { machineIds } = props;
    const offeredMachines = useMachineListForServerSelection(machineIds ? deepSearchServerId ?? null : null, React.useCallback(
        (machines: readonly Machine[]) => machineIds && machines.filter(machine => machineIds.includes(machine.id)), [machineIds]));
    // The attached workspace's own name (the Project header chip's owner); null while it resolves.
    const managedName = useManagedMachineName(workspace ? deepSearchServerId ?? null : null, workspace?.managedId ?? null);
    const queryRootDirectoryPath = typedLookupDirectory ?? deepSearchRootDirectoryPath;
    const deepSearchScope = React.useMemo(() => ({
        machineId: props.machineId, serverId: deepSearchServerId, rootPath: queryRootDirectoryPath,
    }), [props.machineId, deepSearchServerId, queryRootDirectoryPath]);
    const { binding: deepSearchAccountLifetime } = useServerCredentialAccountScopeBinding(deepSearchServerId);
    const deepSearch = useWorkspaceFileQuery({
        scope: deepSearchScope, query: typedLookupDirectory !== null ? typedPath?.prefix ?? '' : searchQuery,
        ...(typedLookupDirectory !== null ? { maxDepth: 1 } : {}),
        enabled: (deepSearchEnabled || typedLookupDirectory !== null) && deepSearchAccountLifetime?.isCurrent() === true, mode: 'glob',
        accountLifetime: deepSearchAccountLifetime ?? undefined,
        includeHidden: showHidden, resultType: selectionMode === 'file' ? 'file' : 'folder',
        reloadToken: queryRead.nonce,
        callerContext: queryRead.callerContext,
    });
    const deepSearchLoading = deepSearch.isSearching;
    const deepSearchError = deepSearch.error
        ? deepSearch.error.errorCode === 'root_not_found' ? t('errors.workspaceFolderMissing')
            : deepSearch.error.errorCode === 'path_not_allowed' ? t('errors.permissionDenied')
            : deepSearch.error.errorCode === 'target_unavailable' || deepSearch.error.errorCode === 'update_required' ? t('errors.daemonUnavailableBody')
                : t('errors.searchFailed')
        : null;
    const deepSearchNodes = React.useMemo((): FilesystemBrowserNode[] => deepSearch.items.map((item) => {
        const relative = item.fullPath.replace(/\/+$/, '');
        return {
            type: item.fileType === 'file' ? 'file' : 'directory',
            path: joinMachinePath(queryRootDirectoryPath, relative),
            name: item.fileType === 'file' ? relative : item.fileName.replace(/\/+$/, ''),
            depth: 0, isExpanded: false, isLoadingChildren: false,
            parentDirectoryPath: queryRootDirectoryPath, source: 'remote',
        };
    }), [deepSearch.items, queryRootDirectoryPath]);
    // The typed folder's children the Machine found by name, placed in the tree under that folder.
    const typedLookupNodes = React.useMemo((): FilesystemBrowserNode[] => {
        if (!typedLookupDirectory || !typedPath || typedDirectoryKey === null) return [];
        const prefix = typedPath.prefix.toLowerCase();
        const depth = (typedEntriesByPath.get(typedDirectoryKey)?.depth ?? 0) + 1;
        return deepSearchNodes.filter((node) => !node.name.includes('/') && node.name.toLowerCase().startsWith(prefix)
            && !typedEntriesByPath.has(typedPathKey(node.path))).map((node) => ({ ...node, depth }));
    }, [deepSearchNodes, typedDirectoryKey, typedEntriesByPath, typedLookupDirectory, typedPath]);

    // The typed folder the Machine read, under the deepest folder shown on the way; `path/` opens it to what is in it.
    const typedFolderNodes = React.useMemo((): FilesystemBrowserNode[] => {
        if (!typedFolder?.ok || !typedPath || !typedTarget) return [];
        const depth = rawNodes.filter((node) => typedWay.has(typedPathKey(node.path))).length;
        const isExpanded = typedPath.prefix === '';
        const row = { isLoadingChildren: false, source: 'remote' as const };
        return [
            { ...row, type: 'directory', path: typedTarget, name: getPathBrowserDisplayName(typedTarget), depth, isExpanded, parentDirectoryPath: typedPath.directory },
            ...(isExpanded ? typedFolder.entries : []).filter((entry) => showHidden || !entry.name.startsWith('.'))
                .map((entry): FilesystemBrowserNode => ({ ...entry, ...row, depth: depth + 1, isExpanded: false, parentDirectoryPath: typedTarget })),
        ];
    }, [rawNodes, showHidden, typedFolder, typedPath, typedTarget, typedWay]);

    const nodes = React.useMemo(() => {
        if (deepSearchEnabled) {
            return deepSearchNodes;
        }
        const q = searchQuery.trim().toLowerCase();
        const base = showHidden
            ? rawNodes
            : rawNodes.filter((node) => {
                if (node.type === 'file' || node.type === 'directory') {
                    return !isHiddenByAncestors(node);
                }
                if (node.parentDirectoryPath) {
                    const parent = nodesByPath.get(node.parentDirectoryPath);
                    return parent ? !isHiddenByAncestors(parent) : true;
                }
                return true;
            });

        if (!q) return base;
        if (typedPath) {
            // The way to the typed folder, then its children whose names start as typed.
            const prefix = typedPath.prefix.toLowerCase();
            const typedNodes = base.filter((node) => {
                const parentKey = node.parentDirectoryPath ? typedPathKey(node.parentDirectoryPath) : null;
                return node.type === 'file' || node.type === 'directory'
                    ? typedWay.has(typedPathKey(node.path)) || (parentKey === typedDirectoryKey && node.name.toLowerCase().startsWith(prefix))
                    : parentKey !== null && typedWay.has(parentKey);
            });
            const found = [...typedFolderNodes, ...typedLookupNodes.filter((node) => !typedFolderNodes.some((typed) => typedPathKey(typed.path) === typedPathKey(node.path)))];
            return found.length > 0 ? [...typedNodes, ...found] : typedNodes;
        }

        const keep = new Set<string>();
        const addChain = (node: FilesystemBrowserNode) => {
            let current: FilesystemBrowserNode | undefined = node;
            while (current) {
                keep.add(current.path);
                if (!current.parentDirectoryPath) break;
                current = nodesByPath.get(current.parentDirectoryPath);
            }
        };

        for (const node of base) {
            if (node.type !== 'file' && node.type !== 'directory') continue;
            if (node.name.toLowerCase().includes(q)) {
                addChain(node);
            }
        }

        return base.filter((node) => {
            if (node.type === 'file' || node.type === 'directory') {
                return keep.has(node.path);
            }
            if (node.parentDirectoryPath) {
                return keep.has(node.parentDirectoryPath);
            }
            return false;
        });
    }, [deepSearchEnabled, deepSearchNodes, isHiddenByAncestors, nodesByPath, rawNodes, searchQuery, showHidden, typedDirectoryKey, typedFolderNodes, typedLookupNodes, typedPath, typedWay]);

    const windowsSearch = typedPath && /^[A-Za-z]:[\\/]/.test(typedPath.directory) ? currentSearch : null;
    const windowsNodes = windowsSearch ? rawNodes : null;
    // Windows paths use the spelling returned by each listing. Reveal each ancestor once per query.
    React.useEffect(() => {
        if (!typedPath) return;
        const way = windowsNodes
            ? windowsNodes.filter(node => node.type === 'directory' && typedWay.has(typedPathKey(node.path))).map(node => node.path)
            : usesRootsListing
                ? buildInitialExpandedPaths(typedPath.directory)
                : buildInitialExpandedPathsWithinRoot(rootDirectoryPath, typedPath.directory);
        const expandedWay = workspace ? [rootDirectoryPath, ...way] : way;
        const newPaths = windowsSearch ? expandedWay.filter(path => !windowsSearch.expandedForQuery?.has(path)) : expandedWay;
        if (newPaths.length === 0) return;
        if (windowsSearch) {
            setSearchSession(previous => previous === windowsSearch ? {
                ...previous, expandedForQuery: new Set([...(previous.expandedForQuery ?? []), ...newPaths]),
            } : previous);
        }
        setExpandedPaths(current => newPaths.every(path => current.includes(path)) ? current : [...new Set([...current, ...newPaths])]);
    }, [rootDirectoryPath, typedPath, typedWay, usesRootsListing, windowsNodes, windowsSearch, workspace]);
    const typedTargetNode = typedListedTarget ?? typedLookupNodes.find((node) => typedPathKey(node.path) === typedTargetKey)
        ?? typedFolderNodes.find((node) => typedPathKey(node.path) === typedTargetKey);
    const typedPickPath = typedTargetNode?.source !== 'preview' && typedTargetNode?.type === selectionMode ? typedTargetNode.path : null;
    React.useEffect(() => {
        if (!typedTarget) return;
        // Until the typed path is there, nothing is chosen: Use never takes the folder that was chosen before it.
        shouldAutoSelectInitialPathRef.current = false;
        setSelectedPath(typedPickPath);
    }, [typedTarget, typedPickPath]);
    // While rows still match what is typed, the path is half typed, not wrong.
    const typedFolderError = typedFolder?.ok === false && !deepSearchLoading
        && !nodes.some((node) => node.type !== 'info' && node.parentDirectoryPath
            && typedPathKey(node.parentDirectoryPath) === typedDirectoryKey) ? typedFolder.error : null;
    const showSearchStatus = (deepSearchEnabled || typedLookupDirectory !== null) && nodes.length > 0;
    const searchStatusError = showSearchStatus && !deepSearchLoading ? deepSearchError : null;

    const refresh = React.useCallback((callerContext?: ActionExecutorContext) => {
        if (!workspace) {
            clearCachedMachineFileBrowserRoots({ machineId: props.machineId, serverId: props.serverId });
        }
        clearCachedMachineFileBrowserEntries({ machineId: props.machineId, workspace, serverId: props.serverId });
        setTreeRead(previous => ({ nonce: previous.nonce + 1, callerContext }));
        setQueryRead(previous => ({ nonce: previous.nonce + 1, callerContext }));
    }, [props.machineId, props.serverId, workspace]);

    const collapseAll = React.useCallback(() => {
        setExpandedPaths([]);
    }, []);

    const canClearSearch = searchQuery.trim().length > 0;
    const filterSelected = showHidden !== true;

    React.useEffect(() => {
        shouldAutoSelectInitialPathRef.current = true;
        shouldAutoScrollInitialSelectionRef.current = initialSelectionCandidates.length > 0;
        setSelectedPath(null);
        setExpandedPaths(initialExpandedPaths);
        lastScrolledSelectionRef.current = null;
    }, [initialExpandedPaths, initialSelectionCandidates.length, treeScopeKey, usesRootsListing]);

    React.useEffect(() => {
        if (!shouldAutoSelectInitialPathRef.current) return;
        if (initialSelectionCandidates.length === 0) {
            shouldAutoSelectInitialPathRef.current = false;
            setSelectedPath(null);
            return;
        }

        const nodesByPath = new Map(
            nodes
                .filter((node) => node.type === 'directory')
                .map((node) => [node.path, node] as const),
        );
        const visibleCandidates = initialSelectionCandidates.filter((candidate) => nodesByPath.has(candidate));
        const resolvedVisibleCandidates = visibleCandidates.filter((candidate) => nodesByPath.get(candidate)?.source !== 'preview');
        if (resolvedVisibleCandidates.length === 0) {
            return;
        }
        const deepestVisibleCandidate = resolvedVisibleCandidates[0] ?? null;
        if (!deepestVisibleCandidate) return;

        if (deepestVisibleCandidate === initialSelectionCandidates[0]) {
            setSelectedPath(deepestVisibleCandidate);
            shouldAutoSelectInitialPathRef.current = false;
            return;
        }

        const deepestVisibleNode = nodesByPath.get(deepestVisibleCandidate);
        if (deepestVisibleNode?.isLoadingChildren) {
            return;
        }

        const rootCandidate = initialSelectionCandidates[initialSelectionCandidates.length - 1] ?? null;
        if (deepestVisibleCandidate === rootCandidate && initialSelectionCandidates.length > 1) {
            setSelectedPath(null);
            shouldAutoSelectInitialPathRef.current = false;
            return;
        }

        setSelectedPath(deepestVisibleCandidate);
        shouldAutoSelectInitialPathRef.current = false;
    }, [initialSelectionCandidates, nodes]);

    const selectedNodeIndex = React.useMemo(() => {
        if (!selectedPath) return -1;
        const indexByPath = new Map<string, number>();
        for (let index = 0; index < nodes.length; index += 1) {
            const node = nodes[index];
            if (node?.type === 'directory') {
                indexByPath.set(node.path, index);
            }
        }
        return indexByPath.get(selectedPath) ?? -1;
    }, [nodes, selectedPath]);

    const scrollSelectedPathIntoView = React.useCallback((index: number) => {
        if (index < 0) return;
        browserListRef.current?.scrollToIndex({
            index,
            animated: Platform.OS !== 'web',
            viewPosition: 0.35,
        });
    }, []);

    const handleScrollToIndexFailed = React.useCallback((info: { index: number; averageItemLength: number }) => {
        const averageItemLength = Number.isFinite(info.averageItemLength) && info.averageItemLength > 0
            ? info.averageItemLength
            : 56;
        browserListRef.current?.scrollToOffset({
            offset: Math.max(0, averageItemLength * info.index),
            animated: false,
        });
        setTimeout(() => {
            scrollSelectedPathIntoView(info.index);
        }, 0);
    }, [scrollSelectedPathIntoView]);

    React.useEffect(() => {
        if (!selectedPath) {
            lastScrolledSelectionRef.current = null;
            return;
        }
        if (!shouldAutoScrollInitialSelectionRef.current) return;
        if (selectedNodeIndex < 0) return;
        if (lastScrolledSelectionRef.current === selectedPath) return;

        scrollSelectedPathIntoView(selectedNodeIndex);
        lastScrolledSelectionRef.current = selectedPath;
        shouldAutoScrollInitialSelectionRef.current = false;
    }, [scrollSelectedPathIntoView, selectedNodeIndex, selectedPath]);

    const workspaceRefs = useWorkspaceRefs();
    const existingProjectsByPath = React.useMemo(() => {
        if (!props.onOpenExistingProject) return null;
        return findExistingProjectsByNormalizedPath({
            workspaceRefs,
            serverId: deepSearchServerId ?? props.serverId,
            machineId: props.machineId,
            workspace,
        });
    }, [deepSearchServerId, props.machineId, props.onOpenExistingProject, props.serverId, workspace, workspaceRefs]);

    const selectedExistingProject = React.useMemo(() => {
        if (!selectedPath || !existingProjectsByPath) return null;
        const key = normalizeWorkspaceRootPathV1(selectedPath);
        return key ? existingProjectsByPath.get(key) ?? null : null;
    }, [existingProjectsByPath, selectedPath]);

    const handleClose = React.useCallback(() => {
        props.onRequestClose?.();
    }, [props.onRequestClose]);

    const effectiveError = deepSearchEnabled ? deepSearchError : rootError;
    const activeQuery = searchQuery.trim();
    const pickedBeforeSearch = (deepSearchEnabled || (workspace && typedPath === null && activeQuery !== ''))
        && pickedUnderQuery !== activeQuery;
    const footerPathLabel = pickedBeforeSearch ? null : selectedPathLabel;
    const confirmablePath = pickedBeforeSearch || effectiveError ? null : selectedPath;
    const handleConfirm = React.useCallback(() => {
        if (interaction !== 'confirm') return;
        if (!confirmablePath) return;
        if (selectedExistingProject && props.onOpenExistingProject) {
            props.onOpenExistingProject(selectedExistingProject);
            return;
        }
        props.onPickPath(confirmablePath);
    }, [confirmablePath, interaction, props.onOpenExistingProject, props.onPickPath, selectedExistingProject]);

    const selectedDirectoryPath = React.useMemo(() => {
        if (!selectedPath) return null;
        const node = nodesByPath.get(selectedPath);
        if (node?.type !== 'directory') return null;
        return node ? node.path : null;
    }, [nodesByPath, selectedPath]);

    const closeContextMenu = React.useCallback(() => {
        setContextMenuDirectoryPath(null);
        contextMenuAnchorRef.current = null;
    }, []);

    const displayedQuery = deepSearchEnabled ? deepSearch.resultQuery ?? '' : searchQuery.trim();
    const openContextMenu = React.useCallback((directoryPath: string, anchorNode: View | null) => {
        if (!directoryPath) return;
        if (selectionMode !== 'file') {
            setSelectedPath(directoryPath);
            setPickedUnderQuery(displayedQuery);
        }
        contextMenuAnchorRef.current = anchorNode;
        setContextMenuDirectoryPath(directoryPath);
    }, [displayedQuery, selectionMode]);

    const selectPath = React.useCallback((path: string) => {
        shouldAutoSelectInitialPathRef.current = false;
        shouldAutoScrollInitialSelectionRef.current = false;
        setSelectedPath(path);
        setPickedUnderQuery(displayedQuery);
    }, [displayedQuery]);

    const pickPathImmediately = React.useCallback((path: string) => {
        shouldAutoSelectInitialPathRef.current = false;
        shouldAutoScrollInitialSelectionRef.current = false;
        props.onPickPath(path);
    }, [props.onPickPath]);

    const toggleDirectoryPath = React.useCallback((path: string, callerContext?: ActionExecutorContext) => {
        setTreeRead(previous => ({ ...previous, callerContext }));
        // A folder found by a search opens to everything in it: the search goes on as that folder's path.
        if (searchQuery.trim() !== '' && nodes.some((node) => node.type === 'directory' && node.path === path && !node.isExpanded)) {
            setSearchSession(previous => previous && {
                ...previous, query: /[\\/]$/.test(path) ? path : path + '/', expandedForQuery: undefined,
            });
            return;
        }
        void toggleDirectory(path, callerContext);
    }, [nodes, searchQuery, toggleDirectory]);

    const revealTreeIndex = React.useCallback((index: number) => {
        browserListRef.current?.scrollToIndex({ index, animated: false });
    }, []);
    const treeKeyboard = useFilesystemTreeKeyboard(nodes, revealTreeIndex);

    const browserRetryRoot = React.useCallback((callerContext?: ActionExecutorContext) => {
        if (deepSearchEnabled) {
            setQueryRead(previous => ({ nonce: previous.nonce + 1, callerContext }));
            return;
        }
        return retryRoot(callerContext);
    }, [deepSearchEnabled, retryRoot]);

    const browserStyle = React.useMemo(() => ({ flex: 1, minHeight: 0 }), []);
    const browserContentContainerStyle = React.useMemo(
        () => ({ paddingVertical: variant === 'modal' ? 16 : 0 }),
        [variant],
    );
    const createFolderInDirectory = React.useCallback(async (directoryPath: string, callerContext?: ActionExecutorContext) => {
        if (!enableContextMenu) return;
        if (!directoryPath) return;
        if (isCreatingFolder) return;
        let confirmingContext = callerContext;
        const raw = await Modal.prompt(
            t('files.createFolderPromptTitle'),
            directoryPath,
            { placeholder: t('promptLibrary.folderPlaceholder'),
                ...(props.currentUiContextCommandScope === undefined ? {} : {
                    commandBridge: CommandBridge,
                    onConfirmContext: (context: ActionExecutorContext) => { confirmingContext = context; },
                }) },
        );
        if (typeof raw !== 'string') return;
        if (folderCaller.signal.aborted) return;
        const trimmed = raw.trim();
        if (!trimmed) return;

        const nextDirectoryPath = joinMachinePath(directoryPath, trimmed);

        try {
            setIsCreatingFolder(true);
            const res = await workspaceCreateDirectory({
                machineId: props.machineId,
                serverId: props.serverId,
                rootPath: directoryPath,
            }, nextDirectoryPath, { signal: folderCaller.signal, callerContext: confirmingContext });
            if (folderCaller.signal.aborted) return;
            if (!res.success) {
                Modal.alert(t('common.error'), res.error || t('files.createFolderFailed'), undefined,
                    props.currentUiContextCommandScope === undefined ? undefined : { commandBridge: CommandBridge });
                return;
            }

            setExpandedPaths((prev) => prev.includes(directoryPath) ? prev : [...prev, directoryPath]);
            clearCachedMachineFileBrowserEntries({ machineId: props.machineId, directoryPath, serverId: props.serverId });
            clearCachedMachineFileBrowserEntries({ machineId: props.machineId, directoryPath: nextDirectoryPath, serverId: props.serverId });
            void retryDirectory(directoryPath, confirmingContext);

            if (selectionMode === 'directory') {
                shouldAutoSelectInitialPathRef.current = false;
                shouldAutoScrollInitialSelectionRef.current = true;
                lastScrolledSelectionRef.current = null;
                setSelectedPath(nextDirectoryPath);
                setPickedUnderQuery(searchQuery.trim());
            }
            closeContextMenu();
        } catch (error) {
            if (folderCaller.signal.aborted) return;
            Modal.alert(t('common.error'), error instanceof Error ? error.message : t('files.createFolderFailed'), undefined,
                props.currentUiContextCommandScope === undefined ? undefined : { commandBridge: CommandBridge });
        } finally {
            if (!folderCaller.signal.aborted) setIsCreatingFolder(false);
        }
    }, [closeContextMenu, enableContextMenu, folderCaller, isCreatingFolder, props.machineId, props.serverId, retryDirectory, searchQuery, selectionMode,
        props.currentUiContextCommandScope, CommandBridge]);

    const confirmDisabled = !confirmablePath;
    const canCreateFolder = Boolean(selectedDirectoryPath) && !isCreatingFolder && enableContextMenu;
    const canCollapse = expandedPaths.length > 0;
    const toggleHidden = React.useCallback((callerContext?: ActionExecutorContext) => {
        setQueryRead(previous => ({ ...previous, callerContext }));
        setShowHidden(previous => !previous);
    }, []);
    const search = React.useCallback((value: string, callerContext?: ActionExecutorContext) => {
        setTreeRead(previous => ({ ...previous, callerContext }));
        setQueryRead(previous => ({ ...previous, callerContext }));
        const selected = selectedPath ? nodesByPath.get(selectedPath) : undefined;
        const selectedDirectory = selected?.type === 'directory' ? selected.path : selected?.parentDirectoryPath ?? '';
        setSearchSession(previous => value === '' ? null : {
            query: value,
            scopeKey: treeScopeKey,
            startingDirectory: previous?.scopeKey === treeScopeKey && previous.query.trim() !== ''
                ? previous.startingDirectory : selectedDirectory,
        });
    }, [nodesByPath, selectedPath, treeScopeKey]);
    const invokeBrowserCommand = useMachinePathBrowserCommands({
        scope: props.currentUiContextCommandScope, nodes, selectedPath, searchQuery, showHidden, selectionMode, interaction, modal: useCardChrome,
        canConfirm: interaction === 'confirm' && !confirmDisabled, canCreateFolder, canClearSearch,
        canCollapse, contextMenuDirectoryPath,
        rootError: deepSearchEnabled ? deepSearch.error?.errorCode ?? null : rootError,
        searchError: typedFolderError !== null || searchStatusError !== null,
        onSelectPath: selectPath, onPickPathImmediately: pickPathImmediately, onToggleDirectory: toggleDirectoryPath,
        onOpenContextMenu: path => openContextMenu(path, props.currentUiContextCommandScope === undefined
            ? contextMenuAnchorRef.current : contextMenuAnchorsByPath.current.get(path) ?? null),
        onCloseContextMenu: closeContextMenu,
        onSearch: search, onToggleHidden: toggleHidden, onRefresh: refresh, onCollapseAll: collapseAll,
        onConfirm: handleConfirm, onClose: props.onRequestClose ? handleClose : undefined,
        onCreateFolder: context => { if (selectedDirectoryPath) void createFolderInDirectory(selectedDirectoryPath, context); },
        onContextCreateFolder: context => {
            const directoryPath = contextMenuDirectoryPath;
            if (!directoryPath) return;
            closeContextMenu();
            void createFolderInDirectory(directoryPath, context);
        },
        onRetryRoot: browserRetryRoot, onRetryDirectory: retryDirectory, onRetrySearch: context => {
            setQueryRead(previous => ({ nonce: previous.nonce + (typedFolderError === null ? 0 : 1), callerContext: context }));
            if (typedFolderError === null) deepSearch.retry();
        },
    });
    const activatePath = React.useCallback((path: string) => invokeBrowserCommand('activate', { path }), [invokeBrowserCommand]);
    const disclosePath = React.useCallback((path: string) => invokeBrowserCommand('disclosure', { path }), [invokeBrowserCommand]);
    const retryPath = React.useCallback((path: string) => invokeBrowserCommand('retryDirectory', { path }), [invokeBrowserCommand]);
    const requestContextMenu = React.useCallback((path: string, anchor: View | null) => {
        contextMenuAnchorRef.current = anchor;
        invokeBrowserCommand('contextMenu', { path });
    }, [invokeBrowserCommand]);
    const renderBrowserRow = React.useCallback(({ node, showDivider }: { node: FilesystemBrowserNode; showDivider: boolean }) => {
        const normalizedPath = existingProjectsByPath && node.type === 'directory'
            ? normalizeWorkspaceRootPathV1(node.path)
            : null;
        const existingProject = normalizedPath && existingProjectsByPath
            ? existingProjectsByPath.get(normalizedPath) ?? null
            : null;
        return (
            <MachinePathBrowserListRow node={node} showDivider={showDivider}
                selected={selectedPath === node.path && node.type === selectionMode}
                existingProject={existingProject}
                onOpenExistingProject={props.onOpenExistingProject}
                enableContextMenu={enableContextMenu} enableRowLongPressContextMenu={enableRowLongPressContextMenu}
                onToggleDirectory={disclosePath} onOpenContextMenu={requestContextMenu} onRetryDirectory={retryPath}
                onContextMenuAnchorChange={props.currentUiContextCommandScope === undefined ? undefined : trackContextMenuAnchor}
                onActivatePath={activatePath} getTreeRowProps={treeKeyboard.getRowProps} treeActivePath={treeKeyboard.activePath} />
        );
    }, [existingProjectsByPath, props.onOpenExistingProject, selectedPath, selectionMode, enableContextMenu, enableRowLongPressContextMenu, disclosePath, requestContextMenu,
        retryPath, activatePath, treeKeyboard.getRowProps, treeKeyboard.activePath, props.currentUiContextCommandScope, trackContextMenuAnchor]);

    const chromeActions = React.useMemo(() => {
        if (!useCardChrome) return null;
        // Where the folder lives is the first fact: the Machine being browsed sits on the title's row, at its
        // trailing end beside the folder action, so it takes no line of its own (the shared header moves both
        // beneath the title on a phone).
        return (
            <>
            {/* New Session's Machine picker as a chip; a browser that cannot move Machines only names it. */}
            <SessionMachineField presentation="chip" testID={`${PATH_BROWSER_MODAL_TEST_ID}.machine`}
                serverId={deepSearchServerId ?? ''} machineId={props.machineId} title={t('newSession.pathPicker.machine')}
                {...(workspace ? { managedName } : {})}
                {...(offeredMachines ? { machines: offeredMachines } : {})}
                {...(props.onMachineChange ? { onSelectMachine: (machine: Readonly<{ id: string }>) => props.onMachineChange?.(machine.id) } : {})} />
            {/* A workspace's tree cannot make folders here, so it offers no New folder control. */}
            {workspace ? null : <HappierPressable
                testID={PATH_BROWSER_CREATE_FOLDER_TEST_ID}
                onPress={() => invokeBrowserCommand('createFolder')}
                disabled={!canCreateFolder}
                style={({ pressed }) => ([
                    styles.headerActionButton,
                    { opacity: (!selectedDirectoryPath || isCreatingFolder) ? 0.4 : (pressed ? motionTokens.press.opacity : 1) },
                ])}
                accessibilityRole="button"
                accessibilityLabel={t('files.createFolderA11y')}
            >
                <Icon name="folder" size={16} color={theme.colors.chrome.header.foreground} />
            </HappierPressable>}
            </>
        );
    }, [invokeBrowserCommand, canCreateFolder, isCreatingFolder, props.machineId, props.onMachineChange, offeredMachines, deepSearchServerId, selectedDirectoryPath, styles.headerActionButton, theme.colors.chrome.header.foreground, useCardChrome, workspace, managedName]);

    const chromeFooter = React.useMemo(() => {
        if (!useCardChrome || interaction !== 'confirm') return null;
        return (
            <PathBrowserModalFooter label={footerPathLabel}>
                <RoundButton title={t('common.cancel')} size="normal" display="inverted" onPress={() => invokeBrowserCommand('close')} />
                <RoundButton
                    testID={PATH_BROWSER_CONFIRM_TEST_ID}
                    title={selectedExistingProject ? t('common.open') : t('common.use')}
                    size="normal"
                    onPress={() => invokeBrowserCommand('confirm')}
                    disabled={confirmDisabled}
                />
            </PathBrowserModalFooter>
        );
    }, [
        interaction,
        selectedExistingProject,
        footerPathLabel,
        useCardChrome,
        invokeBrowserCommand,
        confirmDisabled,
    ]);

    const chromeSetter = useCardChrome ? props.setChrome : undefined;
    const chrome = React.useMemo(() => ({
        kind: 'card' as const,
        title: props.title ?? (selectionMode === 'file'
            ? t('browserPresence.interaction.chooseFile')
            : t('newSession.pathPicker.enterPathTitle')),
        subtitle: headerSelectedPathLabel ?? undefined,
        testID: PATH_BROWSER_MODAL_TEST_ID,
        actions: chromeActions,
        footer: chromeFooter,
        scrollHost: 'body' as const,
        dimensions: {
            width: PATH_BROWSER_MODAL_WIDTH_PX,
            maxHeightRatio: 0.96,
            size: 'lg' as const,
            viewportMargin: { horizontal: 12, vertical: 12 } as const,
        },
    }), [chromeActions, chromeFooter, headerSelectedPathLabel, props.title, selectionMode]);

    useModalCardChrome(chromeSetter, chrome);

    type ToolbarActionId = 'path-browser-filter' | 'path-browser-refresh';

    type ToolbarActionConfig = Readonly<{
        id: ToolbarActionId;
        priority: number;
        order: number;
        icon: React.ReactNode;
        menuIcon: IconName;
        accessibilityLabel: string;
        disabled?: boolean;
        selected?: boolean;
        onPress: () => void;
    }>;

    const toolbarActions = React.useMemo<ToolbarActionConfig[]>(() => {
        // A workspace chooser only finds a folder: search alone, no file-browser tools (remote workspaces lab).
        if (workspace) return [];
        const actions: ToolbarActionConfig[] = [
            {
                id: 'path-browser-filter',
                priority: 1,
                order: 0,
                icon: (
                    <Icon
                        name="funnel-simple"
                        size={16}
                        color={filterSelected ? theme.colors.text.link : theme.colors.text.secondary}
                    />
                ),
                menuIcon: 'funnel-simple',
                accessibilityLabel: t('files.toolbar.hiddenFiles'),
                selected: filterSelected,
                onPress: () => invokeBrowserCommand('hidden'),
            },
            {
                id: 'path-browser-refresh',
                priority: 0,
                order: 1,
                icon: <Icon name="arrows-clockwise" size={16} color={theme.colors.text.secondary} />,
                menuIcon: 'arrow-clockwise',
                accessibilityLabel: t('common.refresh'),
                onPress: () => invokeBrowserCommand('refresh'),
            },
        ];
        // Clearing the query is the search field's own control; the `clearSearch` command keeps its keyboard path.
        return actions;
    }, [filterSelected, invokeBrowserCommand, theme.colors.text.link, theme.colors.text.secondary, workspace]);

    const buildOverflowItems = React.useCallback((hiddenActions: readonly FilesystemBrowserToolbarAction[]) => {
        if (workspace) return [];
        const items: ItemAction[] = [
            {
                id: 'path-browser-collapse-all',
                title: t('files.repositoryCollapseAll'),
                icon: 'arrows-in',
                disabled: !canCollapse,
                onPress: () => invokeBrowserCommand('collapseAll'),
            },
            {
                id: 'path-browser-create-folder',
                title: t('files.createFolderA11y'),
                icon: 'folder',
                disabled: !canCreateFolder,
                onPress: () => invokeBrowserCommand('createFolder'),
            },
        ];

        if (props.onRequestClose) {
            items.push({
                id: 'path-browser-close',
                title: t('common.close'),
                icon: 'x',
                onPress: () => invokeBrowserCommand('close'),
            });
        }

        for (const hiddenAction of hiddenActions) {
            items.push({
                id: hiddenAction.id,
                title: hiddenAction.accessibilityLabel,
                icon: hiddenAction.menuIcon,
                disabled: hiddenAction.disabled,
                onPress: hiddenAction.onPress,
            });
        }

        return items;
    }, [invokeBrowserCommand, canCollapse, canCreateFolder, props.onRequestClose, workspace]);

        return (
            <View
                style={[
                    variant !== 'modal' ? inlineLayoutStyle : null,
                    { flex: 1, minHeight: variant === 'modal' ? PATH_BROWSER_MODAL_MIN_BODY_HEIGHT_PX : 0 },
                ]}
            >
            <View style={styles.body}>
                <FilesystemBrowserToolbarChrome
                    currentUiContextCommandScope={props.currentUiContextCommandScope}
                    testID="path-browser-toolbar"
                    searchTestID="path-browser-search"
                    searchPlaceholder={workspace && managedName ? t('files.pane.serverFolderSearch', { workspace: managedName })
                        : t('files.searchPlaceholder')}
                    searchValue={searchQuery}
                    onSearchValueChange={value => invokeBrowserCommand('search', { value })}
                    actions={toolbarActions}
                    buildOverflowItems={buildOverflowItems}
                    overflowTriggerTestID="path-browser-more"
                />

                {showSearchStatus ? (
                    deepSearchLoading ? <SurfaceStateCard size="line" kind="loading" title={t('files.searching')} />
                        : searchStatusError ? <SurfaceStateCard testID="path-browser-search-error" size="line" kind="unavailable"
                            title={searchStatusError} action={{ label: t('common.retry'), onPress: async () => { await invokeBrowserCommand('retrySearch'); } }} />
                        : deepSearch.hasMore ? <SurfaceStateCard testID="path-browser-search-incomplete" size="line" kind="empty"
                            title={t('externalSessions.browseContentStopped')} /> : null
                ) : null}
                {typedFolderError !== null ? <SurfaceStateCard testID="path-browser-typed-error" size="line" kind="unavailable"
                    title={typedFolderError === 'ENOENT' || typedFolderError === 'ENOTDIR' ? t('selectionList.pathNotFound')
                        : resolveFilesystemErrorReason(typedFolderError) ?? t('files.pane.rootErrorTitleUnnamed')}
                    action={typedFolderError !== 'ENOENT' && typedFolderError !== 'ENOTDIR' && isFilesystemErrorRetryable(typedFolderError)
                        ? { label: t('common.retry'), onPress: async () => { await invokeBrowserCommand('retrySearch'); } } : undefined} /> : null}
                <FilesystemBrowser
                    nodes={nodes}
                    treeRole
                    errorTestID={PATH_BROWSER_ROOT_ERROR_TEST_ID}
                    listHeaderTestID={PATH_BROWSER_ROOT_ERROR_TEST_ID}
                    rootLoading={deepSearchEnabled ? deepSearchLoading : rootLoading}
                    rootError={deepSearchEnabled ? deepSearch.error?.errorCode ?? null : rootError}
                    rootErrorReason={deepSearchEnabled ? deepSearchError : undefined}
                    retryRoot={async () => { await invokeBrowserCommand('retryRoot'); }}
                    loadingLabel={t('common.loading')}
                    loadingLabelCentered={t('common.loading')}
                    inlineRetryLabel={t('common.retry')}
                    emptyLabel={deepSearchEnabled && deepSearch.hasMore ? t('externalSessions.browseContentStopped') : t('newSession.pathPicker.emptySuggested')}
                    emptyTestID={deepSearchEnabled && deepSearch.hasMore ? 'path-browser-search-incomplete' : undefined}
                    style={browserStyle}
                    contentContainerStyle={browserContentContainerStyle}
                    listRef={browserListRef}
                    onScrollToIndexFailed={handleScrollToIndexFailed}
                    renderRow={renderBrowserRow}
                    // The virtualized list redraws its rows only when its data or extraData change: the row
                    // renderer changes with the picked folder and the keyboard's active row, so a pick shows at once.
                    extraData={renderBrowserRow}
                />
                <DropdownMenu
                    open={enableContextMenu && contextMenuDirectoryPath != null}
                    onOpenChange={(next) => {
                        if (!next) invokeBrowserCommand('closeContextMenu');
                    }}
                    trigger={null}
                    popoverAnchorRef={contextMenuAnchorRef as React.RefObject<any>}
                    popoverPortalWebTarget="body"
                    placement="bottom"
                    gap={6}
                    matchTriggerWidth={false}
                    overlayStyle={styles.contextMenu as any}
                    resultsPaddingBottom={0}
                    rowKind="item"
                    itemRowProps={{ density: 'compact' }}
                    allowEmptySelection={true}
                    closeOnSelect={false}
                    items={[{
                        id: 'create-folder',
                        title: t('files.createFolderA11y'),
                        icon: <Icon name="folder" size={16} color={theme.colors.text.primary} />,
                    }]}
                    onSelect={(itemId) => {
                        if (itemId !== 'create-folder') return;
                        invokeBrowserCommand('contextCreateFolder');
                    }}
                />
            </View>

        </View>
    );
}

export function MachinePathBrowserModal(props: MachinePathBrowserModalProps): React.ReactElement {
    // The Machine being browsed; it changes only for a caller that takes the Machine back.
    const [selectedMachineId, setMachineId] = React.useState(props.machineId);
    const [prepared, setPrepared] = React.useState<Readonly<{ workspace: ManagedWorkspaceLocatorV2; reused: boolean }> | null>(null);
    const [forceAcquire, setForceAcquire] = React.useState(false);
    const onPrepared = props.onPrepared;
    const handlePrepared = React.useCallback((workspace: PreparedManagedWorkspace, meta?: Readonly<{ reused?: boolean }>) => {
        const locator: ManagedWorkspaceLocatorV2 = { v: 2, kind: 'managed', ...workspace };
        onPrepared?.(locator);
        setPrepared({ workspace: locator, reused: meta?.reused === true });
    }, [onPrepared]);
    const handleReusedAttachmentUnavailable = React.useCallback(() => {
        setPrepared(null);
        setForceAcquire(true);
    }, []);
    const workspace = props.workspace ?? prepared?.workspace ?? undefined;
    const machineId = workspace?.controller.machineId ?? selectedMachineId;
    const handlePickPath = React.useCallback((path: string) => {
        props.onResolve(path, machineId);
        props.onClose();
    }, [machineId, props.onClose, props.onResolve]);

    const handleRequestClose = React.useCallback(() => {
        props.onResolve(null);
        props.onClose();
    }, [props.onClose, props.onResolve]);

    const onOpenExistingProjectProp = props.onOpenExistingProject;
    const handleOpenExistingProject = React.useMemo(
        () =>
            onOpenExistingProjectProp
                ? (workspaceRef: WorkspaceRefV1) => {
                      props.onResolve(null);
                      props.onClose();
                      onOpenExistingProjectProp(workspaceRef);
                  }
                : undefined,
        [onOpenExistingProjectProp, props.onClose, props.onResolve],
    );

    if (props.prepare && !workspace) {
        return <ManagedWorkspacePreparation request={props.prepare} title={props.title ?? t('files.pane.serverFolderTitle')}
            setChrome={props.setChrome} forceAcquire={forceAcquire} onPrepared={handlePrepared} onCancel={handleRequestClose} />;
    }
    return (
        <MachinePathBrowserView
            // Another Machine is another tree: its listing, selection and search start over.
            key={machineId}
            currentUiContextCommandScope={props.currentUiContextCommandScope}
            callerContext={props.callerContext}
            machineId={machineId}
            workspace={workspace}
            onMachineChange={!workspace && props.allowMachineChange ? setMachineId : undefined}
            machineIds={props.machineIds}
            onOpenExistingProject={handleOpenExistingProject}
            onReusedAttachmentUnavailable={props.prepare && prepared?.reused && !forceAcquire ? handleReusedAttachmentUnavailable : undefined}
            serverId={workspace?.serverId ?? props.serverId}
            rootDirectoryPath={props.rootDirectoryPath}
            title={props.title}
            initialPath={props.initialPath}
            includeFiles={props.includeFiles}
            selectionMode={props.selectionMode}
            variant="modal"
            interaction="confirm"
            setChrome={props.setChrome}
            onPickPath={handlePickPath}
            onRequestClose={handleRequestClose}
        />
    );
}
