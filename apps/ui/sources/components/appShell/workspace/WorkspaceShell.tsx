import { ActionApprovalRequestCreatedResultAnswerSchema } from '@happier-dev/protocol/actions/actionApprovalRequestCreatedResultV1';
import * as React from 'react';
import { retryableLazy } from '@/components/ui/performance/retryableLazy';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { hrefForDestinationRef, readWorkspacePluginAppPageAddress, type CompactAppDestination, type DestinationRef } from '@/components/appShell/destinations/compactAppDestinationCatalog';
import type { DestinationNavigation } from './destinationInstanceContext';
import { DETAILS_TAB_STRIP_METRICS as M } from '@/components/appShell/panes/details/header/detailsTabHeaderMetrics';
import { SplitCanvasHost, type SplitCanvasRetainedLeafContent } from '@/components/appShell/splitCanvas/components/SplitCanvasHost';
import { canSplitCanvasAtDefaultRatio } from '@/components/appShell/splitCanvas/model/splitCanvasReducer';
import type { SplitCanvasAction, SplitCanvasDirection, SplitCanvasLeafNode } from '@/components/appShell/splitCanvas/model/splitCanvasTypes';
import { useWorkspaceRefs, useActiveServerAccountScope, useLocalSetting } from '@/sync/domains/state/storage';
import { DEFAULT_EDITOR_MIN_PX } from '@/components/ui/panels/paneBreakpoints';
import { useEntityDragDropRuntime } from '@/components/ui/treeDragDrop/entityDragDropHooks';
import { executeWorkspaceEntityDrop, resolveWorkspaceEntityDrop, WORKSPACE_ENTITY_KINDS } from './workspaceEntityDrop';
import { describePaneDropDestination, presentPaneDropAdmission } from '@/components/appShell/splitCanvas/presentation/paneDropPresentation';
import { createWorkspaceDropScene, readWorkspaceTabTitle } from './workspaceDropScene';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { randomUUID } from '@/platform/randomUUID';
import { t } from '@/text';
import { captureActiveServerAccountScopeCurrentness } from '@/sync/domains/scope/activeServerAccountScope';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { toTestIdSafeValue } from '@/utils/ui/toTestIdSafeValue';
import { DestinationBodyLoading } from './DestinationBodyLoading';
import { DestinationInstanceHost } from './DestinationInstanceHost';
import { PageAtmosphereStage } from '@/components/atmosphere/PageAtmosphereStage';
import { useOptionalWorkspaceNavigation, useWorkspacePresentationVisibility, type WorkspaceNavigationContextValue } from './WorkspaceNavigationContext';
import { hideBackgroundWorkspacePreviews, selectWorkspaceVisibleGroup, type WorkspaceGroup } from './workspaceState';
import { createWorkspaceSplit, WORKSPACE_VIEW_MINIMUM } from './workspaceSplit';
import { WorkspaceGroupTabs } from './titleBar/WorkspaceGroupTabs';
import { executeWorkspaceUiAction } from './workspaceActionRuntime';
import { resolveWorkspaceTopRowGroupIds, WorkspaceBarGeometryContext } from './titleBar/workspaceBarGeometry';
// The body selector shares Expo's already-loaded context, not a second lazy graph.
import { WorkspaceDestinationBody as DestinationBody } from './WorkspaceDestinationBody';
import { mountedTabHoldsUnsavedWork } from '@/utils/navigation/runGuardedNavigation';
import { readRetainedSessionLayerKeepCount, selectUnmountedHiddenSessionLayers } from '@/sync/engine/sessions/sessionTranscriptRetention';
import { useAppShellContentPane } from '@/components/navigation/shell/appShellContentPane';
import { HorizontalSafeAreaProvider, ScreenSafeAreaFrame, useHorizontalSafeArea, useHorizontalSafeAreaContentPadding } from '@/components/navigation/safeArea/HorizontalSafeArea';

const SessionBody = retryableLazy(async () => ({
    default: (await import('@/components/sessions/shell/SessionDestinationBody')).SessionDestinationBody,
}));
const SessionDetailsBody = retryableLazy(async () => ({
    default: (await import('@/components/sessions/shell/SessionDetailsDestinationBody')).SessionDetailsDestinationBody,
}));
const renderSession = () => <SessionBody />;
const renderSessionDetails = () => <SessionDetailsBody />;
const EDITOR_WORKSPACE_MINIMUM = { ...WORKSPACE_VIEW_MINIMUM, width: DEFAULT_EDITOR_MIN_PX };
type GroupPayload = Readonly<{ groupId: string }>;

const styles = StyleSheet.create(() => ({
    group: { minWidth: 0, minHeight: 0 },
    // A pane below the top row carries its tabs on the title bar's own material: the rail continued into the
    // split, transparent over the window atmosphere and flush to the divider, so the gutter shows no second surface.
    strip: {
        flexDirection: 'row', alignItems: 'center', minHeight: M.heightPx,
        paddingLeft: M.paddingStartPx, paddingRight: M.paddingEndPx,
    },
    body: { flex: 1, minWidth: 0, minHeight: 0 },
}));

function splitTab(workspace: WorkspaceNavigationContextValue, input: Readonly<{
    groupId: string;
    tabId: string;
    direction: SplitCanvasDirection;
    availableSizePx?: number;
    minimumExistingSizePx?: number;
}>) {
    if (input.availableSizePx === undefined || input.minimumExistingSizePx === undefined) return;
    const action = createWorkspaceSplit(workspace.state, { groupId: input.groupId, tabId: input.tabId, direction: input.direction,
        availableSizePx: input.availableSizePx, minimumExistingSizePx: input.minimumExistingSizePx, createId: randomUUID });
    if (action) workspace.dispatch(action);
}

/** The shell consumes workspace state; the canvas remains the geometry and keyboard owner. */
export function WorkspaceShell(props: Readonly<{ catalog: readonly CompactAppDestination[]; presentation?: 'destination' }>): React.ReactNode {
    const workspace = useOptionalWorkspaceNavigation();
    if (!workspace?.active) return null;
    const active = !workspace.overlayActive && !workspace.inputPending;
    const catalog = workspace.inputPending ? workspace.catalog ?? props.catalog : props.catalog;
    return <PluginSurfaceFocusEligibilityProvider active={active} presentationActive currentUiContextActive={active}>
        <WorkspaceCanvas workspace={workspace} catalog={catalog} presentation={props.presentation} />
    </PluginSurfaceFocusEligibilityProvider>;
}

type WorkspaceRetainedMember = SplitCanvasRetainedLeafContent & Readonly<{
    target: DestinationRef;
    navigation: DestinationNavigation;
    phone: boolean;
    inputPending: boolean;
    catalog: readonly CompactAppDestination[];
}>;

function WorkspaceCanvas(props: Readonly<{
    workspace: WorkspaceNavigationContextValue;
    catalog: readonly CompactAppDestination[];
    presentation?: 'destination';
}>) {
    const workspace = props.workspace;
    const presentation = useWorkspacePresentationVisibility(workspace.desktopPresentation);
    const visibleGroups = React.useMemo(() => Object.fromEntries(Object.entries(workspace.state.groups)
        .map(([id, group]) => [id, selectWorkspaceVisibleGroup(workspace.state, group, presentation)])), [presentation, workspace.state]);
    const arrangement = useLocalSetting('paneArrangement');
    const leafMinimum = React.useCallback((leaf: SplitCanvasLeafNode<GroupPayload>) => {
        const group = visibleGroups[leaf.payload.groupId];
        const destination = group ? workspace.state.tabs[group.activeTabId]?.target : undefined;
        return arrangement === 'editor' && (destination?.kind === 'session' || destination?.kind === 'project')
            ? EDITOR_WORKSPACE_MINIMUM : WORKSPACE_VIEW_MINIMUM;
    }, [arrangement, visibleGroups, workspace.state.tabs]);
    const scope = useActiveServerAccountScope();
    const workspaceRefs = useWorkspaceRefs();
    const runtime = useEntityDragDropRuntime();
    const dispatchCanvas = React.useCallback((action: SplitCanvasAction<GroupPayload>) => {
        if (workspace.inputPending) return;
        switch (action.type) {
            case 'focusLeaf':
                if (action.leafId) workspace.dispatch({ type: 'focusGroup', groupId: action.leafId });
                break;
            case 'closeLeaf': {
                const lifetime = captureActiveServerAccountScopeCurrentness();
                const group = workspace.state.groups[action.leafId];
                if (!group) break;
                // Closing a pane explicitly closes pinned members too; Close All keeps them.
                fireAndForget((async () => {
                    for (const tabId of hideBackgroundWorkspacePreviews(workspace.state, group).tabIds) {
                        if (!lifetime.isCurrent()) return;
                        const result = await executeWorkspaceUiAction({ actionId: 'workspace.tabs.close', input: { tabId } }, href => {
                            const navigation = workspace.navigationForTab(group.activeTabId);
                            (navigation.pushRetainingCurrent ?? navigation.push)(href);
                        });
                        if (!result.ok || ActionApprovalRequestCreatedResultAnswerSchema.safeParse(result.result).success) return;
                    }
                })(), { tag: 'Workspace.pane.close' });
                break;
            }
            case 'toggleMaximizeLeaf':
                workspace.dispatch({ type: 'toggleMaximize', groupId: action.leafId });
                break;
            case 'restoreMaximize':
                workspace.dispatch({ type: 'restoreMaximize' });
                break;
            case 'setSplitRatio':
                if (action.availableSizePx !== undefined && action.minimumFirstSizePx !== undefined && action.minimumSecondSizePx !== undefined) {
                    workspace.dispatch({ type: 'resize', splitId: action.splitId, ratio: action.ratio,
                        availableSizePx: action.availableSizePx, minimumFirstSizePx: action.minimumFirstSizePx,
                        minimumSecondSizePx: action.minimumSecondSizePx });
                }
                break;
        }
    }, [workspace]);
    // Top-row panes' tabs live in the title strip when the shell draws one (workspace lab T/S).
    const titleBarGeometry = React.useContext(WorkspaceBarGeometryContext);
    const titleBarKey = titleBarGeometry ? resolveWorkspaceTopRowGroupIds(workspace.state).join('|') : '';
    const titleBarGroupIds = React.useMemo(() => (titleBarKey ? titleBarKey.split('|') : []), [titleBarKey]);
    const renderLeafHeader = React.useCallback((input: Readonly<{
        leaf: SplitCanvasLeafNode<GroupPayload>;
        isFocused: boolean;
        touchesLeftEdge: boolean;
        touchesRightEdge: boolean;
        requestSplit: (direction: SplitCanvasDirection) => void;
    }>) => {
        if (props.presentation === 'destination') return null;
        const group = visibleGroups[input.leaf.payload.groupId];
        if (!group) return null;
        return <WorkspaceLeafSafeArea touchesLeftEdge={input.touchesLeftEdge} touchesRightEdge={input.touchesRightEdge}>
            <WorkspaceGroupView workspace={workspace} group={group} catalog={props.catalog}
            focused={input.isFocused}
            tabsInTitleBar={titleBarGroupIds.includes(group.id)} />
        </WorkspaceLeafSafeArea>;
    }, [props.catalog, props.presentation, titleBarGroupIds, visibleGroups, workspace]);
    const [previousMembers] = React.useState<{ current: ReadonlyMap<string, WorkspaceRetainedMember> }>(() => ({ current: new Map() }));
    // When each tab was last presented, for the hidden Session layer bound below.
    const [presentedOrder] = React.useState(() => ({ current: new Map<string, number>() }));
    const presentationClock = React.useRef(0);
    const sessionLayerKeepCount = React.useRef<number | null>(null);
    sessionLayerKeepCount.current ??= readRetainedSessionLayerKeepCount();
    // The heavy reveal (a tab body shown or hidden) follows the selection one deferred render later, so the
    // press commit carries only the strip and paints first; the workspace owner's value is current at once
    // (UI refinements ruling 2026-11-16 00:44Z, W2). Membership stays current: a closed tab leaves at once.
    const selectionKey = Object.values(visibleGroups).map(group => `${group.id}\u0000${group.activeTabId ?? ''}`).join('\u0001');
    const presentedSelectionKey = React.useDeferredValue(selectionKey);
    const presentedActiveTabs = React.useMemo(() => new Set(presentedSelectionKey.split('\u0001')), [presentedSelectionKey]);
    const retainedLeafContents = React.useMemo(() => {
        const retainedGroups = Object.values(workspace.state.groups)
            .map(group => selectWorkspaceVisibleGroup(workspace.state, group, presentation, true));
        const nextMembers = new Map<string, WorkspaceRetainedMember>();
        const members = retainedGroups.flatMap(group =>
            (props.presentation === 'destination'
                ? group.id === workspace.state.focusedGroupId && group.activeTabId ? [group.activeTabId] : []
                : group.tabIds).flatMap((tabId): WorkspaceRetainedMember[] => {
                const tab = workspace.state.tabs[tabId];
                if (!tab) return [];
                const navigation = workspace.navigationForTab(tabId);
                const phone = workspace.phone !== null && workspace.phone !== undefined;
                // A destination presentation lists only the active tab, so its member and selection move together.
                const isActive = props.presentation === 'destination'
                    ? tabId === group.activeTabId
                    : presentedActiveTabs.has(`${group.id}\u0000${tabId}`);
                const previous = previousMembers.current.get(tabId);
                if (isActive) presentedOrder.current.set(tabId, ++presentationClock.current);
                // A member keeps its identity while its facts stand, so another tab's write leaves its layer alone.
                const member: WorkspaceRetainedMember = previous && previous.leafId === group.id && previous.isActive === isActive
                    && previous.target === tab.target && previous.navigation === navigation
                    && previous.phone === phone && previous.inputPending === (workspace.inputPending === true) && previous.catalog === props.catalog
                    ? previous
                    : { id: tabId, leafId: group.id, isActive, target: tab.target, navigation, phone, inputPending: workspace.inputPending === true, catalog: props.catalog,
                        staysConnected: readWorkspacePluginAppPageAddress(tab.target) !== null,
                        render: ({ isFocused, isVisible, touchesLeftEdge, touchesRightEdge }) => <RetainedWorkspaceTab
                            tabId={tabId} groupId={group.id} target={tab.target} catalog={props.catalog} navigation={navigation} phone={phone} inputPending={workspace.inputPending === true}
                            focused={isFocused && isVisible} visible={isVisible}
                            touchesLeftEdge={touchesLeftEdge} touchesRightEdge={touchesRightEdge} /> };
                nextMembers.set(tabId, member);
                return [member];
            }));
        previousMembers.current = nextMembers;
        for (const tabId of presentedOrder.current.keys()) if (!nextMembers.has(tabId)) presentedOrder.current.delete(tabId);
        // A mounted Session layer keeps its transcript protected from retention eviction, so only the most
        // recently presented hidden Session layers stay mounted (`sessionTranscriptRetention.ts`).
        const unmounted = selectUnmountedHiddenSessionLayers(
            members.filter(member => !member.isActive && member.target.kind === 'session').map(member => member.id),
            presentedOrder.current, sessionLayerKeepCount.current ?? 0);
        return unmounted.size === 0 ? members
            : members.filter(member => !unmounted.has(member.id) || mountedTabHoldsUnsavedWork(member.id));
    }, [presentation, presentedActiveTabs, props.catalog, props.presentation, workspace]);
    const dropLatestRef = React.useRef({ workspace, visibleGroups, catalog: props.catalog, workspaceRefs, scope });
    dropLatestRef.current = { workspace, visibleGroups, catalog: props.catalog, workspaceRefs, scope };
    const entityDrop = React.useMemo(() => {
        if (!scope || workspace.inputPending) return undefined;
        return {
            runtime, id: 'workspace', scope, acceptedKinds: WORKSPACE_ENTITY_KINDS,
            isCurrent: () => dropLatestRef.current.workspace.active && !dropLatestRef.current.workspace.phone,
            label: (target: Parameters<typeof resolveWorkspaceEntityDrop>[0]['target']) => {
                const latest = dropLatestRef.current;
                const group = latest.visibleGroups[target.leafId];
                return describePaneDropDestination(target.placement,
                    group ? readWorkspaceTabTitle(latest.workspace.state, latest.catalog, group.activeTabId, latest.workspace.readDestinationTitles?.()) : null);
            },
            resolve: ({ declinedSplit, ...input }: {
                item: Parameters<typeof resolveWorkspaceEntityDrop>[0]['item'];
                target: Parameters<typeof resolveWorkspaceEntityDrop>[0]['target'];
                input: import('@/components/ui/treeDragDrop').EntityDragInput;
                availableSizePx?: number;
                minimumExistingSizePx?: number;
                declinedSplit?: SplitCanvasDirection;
            }) => {
                const latest = dropLatestRef.current;
                return presentPaneDropAdmission(
                    resolveWorkspaceEntityDrop({ ...input, workspace: latest.workspace, scope, catalog: latest.catalog, workspaceRefs: latest.workspaceRefs }),
                    createWorkspaceDropScene(latest.workspace.state, latest.catalog, {
                        paneId: input.target.leafId,
                        declinedSplit: Boolean(declinedSplit),
                        destinationTitles: latest.workspace.readDestinationTitles?.(),
                    }),
                );
            },
            execute: (effect: Parameters<typeof executeWorkspaceEntityDrop>[0]) => executeWorkspaceEntityDrop(effect, scope),
        };
    }, [runtime, scope, workspace.inputPending]);
    const canvasState = React.useMemo(() => ({
        root: workspace.state.root,
        focusedLeafId: workspace.state.focusedGroupId,
        maximizedLeafId: workspace.phone ? workspace.state.focusedGroupId : workspace.state.maximizedGroupId,
    }), [workspace.phone, workspace.state.focusedGroupId, workspace.state.maximizedGroupId, workspace.state.root]);
    const handleRequestSplitLeaf = React.useCallback((input: Readonly<{
        leafId: string;
        direction: SplitCanvasDirection;
        availableSizePx?: number;
        minimumExistingSizePx?: number;
    }>) => {
        const latest = dropLatestRef.current;
        const group = latest.visibleGroups[input.leafId];
        if (group?.activeTabId) splitTab(latest.workspace, { ...input, groupId: group.id, tabId: group.activeTabId });
    }, []);
    const publishFocusedSplitRight = React.useCallback<NonNullable<React.ComponentProps<typeof SplitCanvasHost>['onFocusedSplitRightMeasurement']>>((leafId, measurement) => {
        titleBarGeometry?.setFocusedSplitRight(leafId, measurement && canSplitCanvasAtDefaultRatio({
            availableSizePx: measurement.availableSizePx,
            minimumFirstSizePx: measurement.minimumExistingSizePx,
            minimumSecondSizePx: WORKSPACE_VIEW_MINIMUM.width,
        }));
    }, [titleBarGeometry]);
    return <SplitCanvasHost
        onFocusedSplitRightMeasurement={titleBarGeometry && !workspace.phone ? publishFocusedSplitRight : undefined}
        entityDrop={entityDrop}
        controlsRef={workspace.canvasControlsRef}
        state={canvasState}
        dispatch={dispatchCanvas}
        renderLeafHeader={renderLeafHeader}
        retainedLeafContents={retainedLeafContents}
        getLeafMinimumSizePx={leafMinimum}
        onRequestSplitLeaf={handleRequestSplitLeaf}
        keyboardEnabled={workspace.active && !workspace.inputPending && !workspace.overlayActive}
        chrome="flat"
        gutterSizePx={8}
    />;
}

/**
 * One retained tab's frame and destination. Memoized on its own facts, so a write to another tab
 * (a params-only Store query, a title) does not re-render this tab's host, frame or atmosphere.
 */
const RetainedWorkspaceTab = React.memo(function RetainedWorkspaceTab(props: Readonly<{
    tabId: string;
    groupId: string;
    target: DestinationRef;
    catalog: readonly CompactAppDestination[];
    navigation: DestinationNavigation;
    phone: boolean;
    inputPending: boolean;
    focused: boolean;
    visible: boolean;
    touchesLeftEdge: boolean;
    touchesRightEdge: boolean;
}>) {
    const href = hrefForDestinationRef(props.catalog, props.target);
    const pathname = href?.split(/[?#]/, 1)[0] ?? null;
    const safeGroup = toTestIdSafeValue(props.groupId);
    return <WorkspaceLeafSafeArea touchesLeftEdge={props.touchesLeftEdge} touchesRightEdge={props.touchesRightEdge}>
        {/* A tab panel only where its tab strip is drawn: a phone shows one page and no strip, so the reference
            to the strip's tab would name nothing (C77 F2); the page's own header names it there. */}
        <ScreenSafeAreaFrame presentation={undefined}><View style={styles.body} role={props.phone ? undefined : 'tabpanel'}
            testID={`workspace-retained-${props.tabId}`}
            nativeID={`workspace-${safeGroup}-panel-${toTestIdSafeValue(props.tabId)}`}
            aria-labelledby={props.phone ? undefined : `workspace-${safeGroup}-tab-${toTestIdSafeValue(props.tabId)}`}>
            {props.inputPending && !(props.focused && pathname === '/' && props.target.kind === 'sessions') ? (
                <DestinationBodyLoading holdLaunchCurtain={false} />
            ) : <DestinationInstanceHost tabId={props.tabId} ref={props.target}
                pathname={pathname ?? ''} focused={props.focused} visible={props.visible}
                navigation={props.navigation} phone={props.phone}>
                    {pathname ? <PageAtmosphereStage pathname={pathname} params={props.target.params}>
                        <React.Suspense fallback={<DestinationBodyLoading holdLaunchCurtain={false} />}>
                            <DestinationBody target={props.target} pathname={pathname}
                                renderSession={renderSession} renderSessionDetails={renderSessionDetails} />
                        </React.Suspense>
                    </PageAtmosphereStage> : <SurfaceStateCard replacesContent kind="unavailable" title={t('common.unavailable')} />}
            </DestinationInstanceHost>}
        </View></ScreenSafeAreaFrame></WorkspaceLeafSafeArea>;
});

/** A pane owns only the physical window edges reached by its current canvas placement. */
export function WorkspaceLeafSafeArea(props: Readonly<{
    touchesLeftEdge: boolean;
    touchesRightEdge: boolean;
    children: React.ReactNode;
}>) {
    const area = useHorizontalSafeArea();
    const left = props.touchesLeftEdge ? area.left : 0;
    const right = props.touchesRightEdge ? area.right : 0;
    const value = React.useMemo(
        () => ({ left, right, padded: area.padded }),
        [area.padded, left, right],
    );
    return <HorizontalSafeAreaProvider value={value}>{props.children}</HorizontalSafeAreaProvider>;
}

function WorkspaceGroupView(props: Readonly<{
    workspace: WorkspaceNavigationContextValue;
    group: WorkspaceGroup;
    catalog: readonly CompactAppDestination[];
    focused: boolean;
    /** The pane's tabs live in the window's top strip (a top-row pane under a strip that carries them). */
    tabsInTitleBar: boolean;
}>) {
    const { workspace, group } = props;
    const safeContentPadding = useHorizontalSafeAreaContentPadding();
    const safeGroup = toTestIdSafeValue(group.id);
    const geometry = React.useContext(WorkspaceBarGeometryContext);
    const subscribePaneLayout = useAppShellContentPane()?.subscribeLayout;
    const frameRef = React.useRef<View | null>(null);
    const usesTitleBar = props.tabsInTitleBar && !workspace.phone;
    const publishFrame = React.useCallback(() => {
        if (!geometry || !usesTitleBar) return;
        frameRef.current?.measureInWindow?.((x, _y, width) => {
            if (Number.isFinite(x) && Number.isFinite(width) && width > 0) geometry.setGroupFrame(group.id, { x, width });
        });
    }, [geometry, group.id, usesTitleBar]);
    React.useLayoutEffect(() => {
        if (!geometry || !usesTitleBar) return;
        publishFrame();
        const unsubscribe = subscribePaneLayout?.(publishFrame);
        return () => {
            unsubscribe?.();
            geometry.setGroupFrame(group.id, null);
        };
    }, [geometry, group.id, usesTitleBar, publishFrame, subscribePaneLayout]);
    return <View ref={frameRef} testID={`workspace-group-${safeGroup}`} style={[styles.group, safeContentPadding]} onLayout={publishFrame}>
        {props.tabsInTitleBar || workspace.phone ? null : <View style={styles.strip}>
            <WorkspaceGroupTabs workspace={workspace} group={group} catalog={props.catalog}
                focused={props.focused} placement="strip" />
        </View>}
    </View>;
}
