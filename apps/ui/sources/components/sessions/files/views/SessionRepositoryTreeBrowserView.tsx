import * as React from 'react';
import { Platform, StyleSheet, View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';

import { WorkspaceRepositoryTreeBrowserView } from '@/components/projects/files/WorkspaceRepositoryTreeBrowserView';
import { hrefForDestinationRef } from '@/components/appShell/destinations/compactAppDestinationCatalog';
import { serializeSessionPaneUrlState } from '@/components/sessions/panes/url/sessionPaneUrlState';
import { useSessionMachineName } from '@/components/sessions/agents/presentation/useSessionMachineName';
import { describeSessionAccessWithdrawn, SessionAccessWithdrawnState } from '@/components/sessions/access/SessionAccessWithdrawnState';
import { useSessionMachineAccessRemoved } from '@/components/sessions/access/sessionMachineAccessRemoved';
import { useSessionMachineReachability } from '@/components/sessions/model/useSessionMachineReachability';
import { useSessionMachineDisplayIdentity } from '@/components/sessions/model/useSessionMachineTarget';
import { describeCheckoutUnreachable, useCheckoutReachability, type CheckoutMachineScope } from '@/components/workspaces/reachability/checkoutReachability';
import { useSessionFileUploadAvailability } from '@/components/sessions/files/useSessionFileUploadAvailability';
import { storage, useSessionDirectoryKind, useSessionProjectScmSnapshot, useSessionRepositoryTreeExpandedPaths, useSessionServerId, useSetting } from '@/sync/domains/state/storage';
import { useSessionSelector } from '@/sync/store/hooks';
import { t } from '@/text';
import { scmStatusSync } from '@/scm/scmStatusSync';
import { useScmSessionAutoRefresh } from '@/scm/refresh/useScmSessionAutoRefresh';
import { useRepositoryTreePaneChrome } from '@/components/workspaces/files/repositoryTree/useRepositoryTreePaneChrome';
import { useSessionWorkspaceTarget } from '@/hooks/session/useSessionWorkspaceTarget';
import { RepositoryTreeRootErrorState } from '@/components/workspaces/files/repositoryTree/RepositoryTreeRootErrorState';
import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { HAPPIER_TREE_ROW_METRICS as TREE_ROW_METRICS } from '@happier-dev/plugin-ui/presentation';
import { usePaneHeaderSlotContent, type PaneHeaderLine } from '@/components/appShell/panes/paneHeaderSlot';
import { selectScmChangedFileByPath } from '@/scm/scmStatusFiles';
import { RepositoryTreeCreateMenu } from '@/components/workspaces/files/repositoryTree/RepositoryTreeCreateMenu';
import type { FileMenuContext } from '@/components/workspaces/files/file/fileMenus';
import { applyFileDiscardAction } from '@/scm/operations/applyFileDiscardAction';
import { useFeatureEnabled } from '@/hooks/server/useFeatureEnabled';
import { useHappierTouchPrimaryPointer } from '@happier-dev/plugin-ui/environment';
import type { WorkspaceFileTarget } from '@happier-dev/protocol/actions/workspaceActionFamily';
import { useRepositoryTreeWorkingTreeNavigation } from '@/components/workspaces/files/useWorkspaceFileOpener';
import { useSessionGalleryOpener } from '@/components/sessions/panes/details/useSessionGalleryOpenActions';
import { retryableLazy } from '@/components/ui/performance/retryableLazy';
import { GallerySkeleton } from '@/components/workspaces/files/gallery/GallerySkeleton';
import { usePaneContentInsetPx } from '@/components/ui/lists/listPresentation';
import { useDeviceType } from '@/utils/platform/responsive';
import { ManagedWorkspaceFilesBoundary } from '@/components/workspaces/reachability/ManagedWorkspaceStoppedState';
import { useSessionWorkspaceStartScope } from '@/components/workspaces/reachability/ManagedWorkspaceStartScope';

const styles = StyleSheet.create({
    root: { flex: 1 },
    sessionFilesRoot: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingLeft: TREE_ROW_METRICS.basePaddingPx, paddingRight: 12 },
});

function SessionFilesRootHeading(props: Readonly<{ label: string }>) {
    const { theme } = useUnistyles();
    return (
        <View testID="repository-tree-session-files-root" accessibilityRole="header" style={[styles.sessionFilesRoot,
            { minHeight: useHappierTouchPrimaryPointer(Platform.OS) ? TREE_ROW_METRICS.minHeightPx.touch : TREE_ROW_METRICS.minHeightPx.precise }]}>
            <Icon name="folder" size={16} color={theme.colors.text.secondary} />
            <Text numberOfLines={1} style={[Typography.variant('label', 'semiBold'), { color: theme.colors.text.primary }]}>{props.label}</Text>
        </View>
    );
}

const ignoreUnavailableAction = () => {};
// Media loads when it is first chosen.
const SessionMediaGalleryView = retryableLazy(async () => ({
    default: (await import('@/components/workspaces/files/gallery/SessionMediaGalleryView')).SessionMediaGalleryView,
}));
function UnavailableSessionFiles(props: Readonly<{
    rootLabel: string;
    machineName: string | null;
    machineScope: CheckoutMachineScope | null;
    /** The person lost the Session's computer: nothing is waited for, and no listing is tried. */
    accessWithdrawn: boolean;
    paneHeaderLine: PaneHeaderLine | null;
}>) {
    // The + keeps its place; its rows give the pane's one reason (lab FB1o).
    const reachability = useCheckoutReachability(props.machineScope);
    const unavailableReason = props.accessWithdrawn ? describeSessionAccessWithdrawn(props.machineName) : reachability.unreachable
        ? describeCheckoutUnreachable(reachability)
        : t('files.pane.workspaceUnavailableReason');
    const action = React.useMemo(() => <RepositoryTreeCreateMenu createEnabled={false} uploadEnabled={false} isWeb={Platform.OS === 'web'}
        uploadDestinationLabel={props.rootLabel} unavailableReason={unavailableReason} onSelect={ignoreUnavailableAction} />,
        [props.rootLabel, unavailableReason]);
    usePaneHeaderSlotContent(React.useMemo(() => ({ action, line: props.paneHeaderLine }), [action, props.paneHeaderLine]));
    return <View style={styles.root}>{props.accessWithdrawn
        ? <SessionAccessWithdrawnState testID="session-files-access-withdrawn" machineName={props.machineName} />
        : <RepositoryTreeRootErrorState kind="unavailable" machineName={props.machineName} machineScope={props.machineScope} />}</View>;
}

export type SessionRepositoryTreeBrowserViewProps = Readonly<{
    sessionId: string;
    serverId?: string | null;
    onOpenFile: (fullPath: string) => void;
    onOpenFilePinned?: (fullPath: string) => void;
    density?: 'panel' | 'screen' | 'modal';
    searchQuery?: string;
    onSearchQueryChange?: (value: string) => void;
    showSearchBar?: boolean;
    onRequestClose?: () => void;
    revealRequest?: Readonly<{ path: string }>;
    selectedPath?: string | null;
}>;

/** Session is an authorization/navigation adapter, not a second filesystem browser. */
export const SessionRepositoryTreeBrowserView = React.memo((props: SessionRepositoryTreeBrowserViewProps) => {
    const scope = useSessionWorkspaceStartScope(props.sessionId, props.serverId);
    const machineName = useSessionMachineName(props.sessionId, scope?.serverId ?? props.serverId);
    return (
        <ManagedWorkspaceFilesBoundary scope={scope} workspaceName={machineName}>
            <SessionRepositoryTreeBrowserContent {...props} />
        </ManagedWorkspaceFilesBoundary>
    );
});

function SessionRepositoryTreeBrowserContent(props: SessionRepositoryTreeBrowserViewProps) {
    const { machineRpcTargetAvailable } = useSessionMachineReachability(props.sessionId, props.serverId);
    // A known folder keeps its place while its Machine is away; `effectsEnabled` says whether it can act.
    const target = useSessionWorkspaceTarget(props.sessionId, props.serverId, { includeOffline: true });
    const scope = React.useMemo(() => target ? { serverId: target.serverId, machineId: target.machineId, rootPath: target.rootPath } : null,
        [target?.serverId, target?.machineId, target?.rootPath]);
    const inferredServerId = useSessionServerId(props.sessionId, !scope && !props.serverId);
    const serverId = scope?.serverId ?? props.serverId ?? inferredServerId;
    const displayIdentity = useSessionMachineDisplayIdentity(scope ? '' : props.sessionId, serverId);
    // Attribution explains the wait; only the target owner may enable filesystem effects.
    const displayMachineScope = React.useMemo(() => serverId && displayIdentity.machineId && displayIdentity.basePath
        ? { serverId, machineId: displayIdentity.machineId } : null,
        [serverId, displayIdentity.machineId, displayIdentity.basePath]);
    const endedSession = useSessionSelector(props.sessionId, serverId, session => session?.active === false ? session : null);
    const accessWithdrawn = useSessionMachineAccessRemoved(endedSession, serverId);
    const expandedPaths = useSessionRepositoryTreeExpandedPaths(props.sessionId);
    const setExpandedPaths = React.useCallback((paths: string[]) => storage.getState().setSessionRepositoryTreeExpandedPaths(props.sessionId, paths), [props.sessionId]);
    const withoutFolder = useSessionDirectoryKind(props.sessionId, serverId) === 'managed';
    const rootLabel = withoutFolder ? t('session.folderless.sessionFiles') : t('files.projectRoot');
    const scmSnapshot = useSessionProjectScmSnapshot(props.sessionId, serverId);
    const machineName = useSessionMachineName(props.sessionId, serverId);
    const uploadAvailable = useSessionFileUploadAvailability(props.sessionId, serverId);
    const refreshScm = React.useCallback(() => scmStatusSync.invalidateFromUser(props.sessionId, serverId), [props.sessionId, serverId]);
    useScmSessionAutoRefresh({ sessionId: props.sessionId, serverId, intervalMs: 0,
        enabled: scope !== null && machineRpcTargetAvailable });
    const fileHref = React.useCallback((path: string) => hrefForDestinationRef([], {
        kind: 'sessionDetails', params: { id: props.sessionId, ...(serverId ? { serverId } : {}),
            ...serializeSessionPaneUrlState({ details: { kind: 'file', path } }) },
    }), [props.sessionId, serverId]);
    const repositoryFileTarget = React.useMemo<WorkspaceFileTarget | null>(() => serverId && !props.onRequestClose
        ? { kind: 'session', sessionId: props.sessionId, serverId } : null, [props.onRequestClose, props.sessionId, serverId]);
    const repositoryFileNavigation = useRepositoryTreeWorkingTreeNavigation(repositoryFileTarget);
    // The pane header's live line: where this Session works ("folder on machine"), then how many files changed (the Git pane's words).
    const rootPath = scope?.rootPath ?? (displayIdentity.basePath || null);
    // The same checkout reachability the page's notice says: out of reach, no change fact can arrive.
    const checkoutReachability = useCheckoutReachability(scope ?? displayMachineScope);
    const chrome = useRepositoryTreePaneChrome({ rootPath: withoutFolder ? null : rootPath, machineName, scmSnapshot,
        changesReadable: !checkoutReachability.unreachable });
    // A changed file's row menu ends with Discard all changes in this file, the Session's own discard (lab FB1k).
    const scmWriteEnabled = useFeatureEnabled('scm.writeOperations');
    const commitStrategy = useSetting('scmCommitStrategy');
    const buildFileMenuContext = React.useCallback((repositoryPath: string): Partial<FileMenuContext> => {
        if (!scmWriteEnabled || !scmSnapshot || scmSnapshot.capabilities?.writeDiscard !== true) return {};
        const file = selectScmChangedFileByPath(scmSnapshot, repositoryPath);
        if (!file) return {};
        return { changes: { discardAll: () => applyFileDiscardAction({ sessionId: props.sessionId, serverId: serverId ?? undefined,
            sessionPath: rootPath, file, snapshot: scmSnapshot, scmWriteEnabled, commitStrategy, surface: 'files' }) } };
    }, [commitStrategy, props.sessionId, rootPath, scmSnapshot, scmWriteEnabled, serverId]);

    // A folder's gallery opens big in Details beside the pane; a phone's Files tab is already the full-screen host,
    // so there the pane itself switches (lab pr974 SG2).
    const phone = useDeviceType() === 'phone';
    const paneInsetPx = usePaneContentInsetPx();
    const openSessionGallery = useSessionGalleryOpener({ sessionId: props.sessionId, serverId: serverId ?? null });
    const { onOpenFile } = props;
    const gallery = React.useMemo(() => {
        const folderTitle = (path: string) => path ? path.split('/').at(-1) ?? path : rootLabel;
        return {
            openFolder: phone ? null : (path: string, event?: unknown) => {
                openSessionGallery({ kind: 'gallery', path }, { title: folderTitle(path), event });
            },
            openFolderBeside: phone ? null : (path: string, event?: unknown) => {
                openSessionGallery({ kind: 'gallery', path }, { title: folderTitle(path), event, beside: true });
            },
            media: (
                <React.Suspense fallback={<GallerySkeleton insetPx={paneInsetPx} />}>
                    <SessionMediaGalleryView sessionId={props.sessionId} serverId={serverId ?? null} presentation="pane" onOpenFile={onOpenFile} />
                </React.Suspense>
            ),
            openMediaBeside: phone ? null : (event?: unknown) => {
                openSessionGallery({ kind: 'gallery', scope: 'session-media' }, { title: t('files.pane.gallery.media'), event, beside: true });
            },
            targetSession: serverId ? { sessionId: props.sessionId, serverId } : null,
        };
    }, [onOpenFile, openSessionGallery, paneInsetPx, phone, props.sessionId, rootLabel, serverId]);

    if (!scope || accessWithdrawn) return <UnavailableSessionFiles rootLabel={rootLabel} machineName={machineName}
        accessWithdrawn={accessWithdrawn} machineScope={displayMachineScope} paneHeaderLine={chrome.paneHeaderLine} />;
    return (
        <WorkspaceRepositoryTreeBrowserView
            {...props}
            scope={scope}
            fileHref={fileHref}
            repositoryFileNavigation={repositoryFileNavigation}
            buildFileMenuContext={buildFileMenuContext}
            contextKey={props.sessionId}
            effectsEnabled={machineRpcTargetAvailable}
            transferEffectsEnabled={uploadAvailable}
            scmSnapshot={scmSnapshot}
            onRefreshScm={refreshScm}
            expandedPaths={expandedPaths}
            onExpandedPathsChange={setExpandedPaths}
            rootLabel={rootLabel}
            rootHeading={withoutFolder ? <SessionFilesRootHeading label={rootLabel} /> : null}
            machineName={machineName}
            createMenuPlacement="paneHeader"
            paneHeaderLine={chrome.paneHeaderLine}
            scrollProps={chrome.scrollProps}
            scrollOverlay={chrome.scrollOverlay}
            gallery={gallery}
        />
    );
}
