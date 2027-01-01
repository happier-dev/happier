import { Typography } from '@/constants/Typography';
import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierPressable, useHappierMaterialColorResolver } from '@happier-dev/plugin-ui/presentation';

import type { AppPaneScopeApi } from '@/components/appShell/panes/hooks/useAppPaneScope';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { SurfaceStateSizeProvider, useSurfaceStateSize } from '@/components/ui/surfaces/surfaceStateSize';
import { useDeviceType } from '@/utils/platform/responsive';
import { SplitCanvasHost } from '@/components/appShell/splitCanvas/components/SplitCanvasHost';
import {
    ModalPaneBoundaryView,
    useModalPaneBoundary,
} from '@/components/ui/panels/ModalPaneBoundary';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { closeMountedDetailsTabs, detailsTabNavigationKey, DetailsTabLifetimeScope } from './detailsTabLifetime';
import { selectedPaneDestinationTabKey } from '../../model/selectedPaneDestination';
import { Text } from '@/components/ui/text/Text';
import type { FocusReturnTarget } from '@/keyboard/focusReturn';
import { t } from '@/text';
import type {
    SplitCanvasAction,
    SplitCanvasLeafNode,
} from '@/components/appShell/splitCanvas/model/splitCanvasTypes';
import { buildDetailsWorkspaceStateView } from './detailsWorkspaceSelectors';
import {
    createDetailsWorkspaceLeafNode,
    createDetailsWorkspaceSplitCanvasState,
    mapSplitCanvasDirectionToDetailsWorkspacePlacement,
    readDetailsWorkspaceGroupId,
    mapSplitCanvasDirectionToDetailsWorkspaceAxis,
} from './detailsWorkspaceSplitCanvas';
import {
    getOwnDetailsWorkspaceRecordEntry,
} from './detailsWorkspaceTypes';
import type {
    DetailsTabState,
    DetailsWorkspaceGroupView,
    DetailsWorkspaceOverlayState,
    PaneDetailsStateView,
} from './detailsWorkspaceTypes';
import { DetailsTabGroupPanel, type DetailsTabGroupPanelProps } from './DetailsTabGroupPanel';
import type { DetailsTabPresentation } from './DetailsTabStrip';
import { runGuardedTabNavigation } from '@/utils/navigation/runGuardedNavigation';
import { CurrentUiContextWorkspaceBoundary } from '@/components/appShell/currentUiContext/CurrentUiContextProvider';

const stylesheet = StyleSheet.create((theme) => ({
    root: {
        flex: 1,
        minHeight: 0,
        minWidth: 0,
        position: 'relative',
        backgroundColor: theme.colors.surface.base,
    },
    groupFrame: {
        flex: 1,
        minHeight: 0,
        minWidth: 0,
    },
    workspaceUnderlay: {
        flex: 1,
        minHeight: 0,
        minWidth: 0,
    },
    // The overlay's background can be see-through; the kept workspace may not show under it.
    workspaceUnderOverlay: {
        opacity: 0,
    },
    overlay: {
        position: 'absolute',
        top: 0,
        right: 0,
        bottom: 0,
        left: 0,
        zIndex: 10,
        backgroundColor: theme.colors.surface.base,
    },
    overlayChrome: {
        minHeight: 46,
        paddingHorizontal: theme.space.s10,
        paddingVertical: theme.space.s6,
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s8,
        borderBottomWidth: 1,
        borderBottomColor: theme.colors.border.default,
        backgroundColor: theme.colors.surface.inset,
    },
    overlayChromeSpacer: {
        flex: 1,
        minWidth: 0,
    },
    overlayAction: {
        borderRadius: 8,
        paddingHorizontal: theme.space.s10,
        justifyContent: 'center',
    },
    overlayActionText: {
        color: theme.colors.text.secondary,
        ...Typography.variant('meta', 'semiBold'),
    },
    overlayContent: {
        flex: 1,
        minHeight: 0,
        minWidth: 0,
    },
}));

export type DetailsSplitWorkspaceProps = Readonly<{
    sessionId?: string;
    preferPhoneWorkspaceRail?: boolean;
    serverId?: string | null;
    resolveTabHref?: (tab: DetailsTabState) => string | null;
    pane: AppPaneScopeApi;
    paddingTop?: number;
    headerPaddingTop?: number;
    testIds?: DetailsTabGroupPanelProps['testIds'];
    resolveTabIconName?: ((tab: DetailsTabState) => string | null | undefined) | null;
    resolveTabPresentation?: ((tab: DetailsTabState) => DetailsTabPresentation | null | undefined) | null;
    renderTabContent: DetailsTabGroupPanelProps['renderTabContent'];
    renderHeaderLeadingActions?: (() => React.ReactNode) | null;
    /** Launchers for another tab; they ride on the strip only (see `DetailsTabGroupPanel`). */
    renderStripActions?: (() => React.ReactNode) | null;
    /** What must stay reachable (Track, a pending approval, the pane's toggles); it travels with the pane's controls (see `DetailsTabGroupPanel`). */
    renderLiveActions?: (() => React.ReactNode) | null;
    renderHeaderActions?: (() => React.ReactNode) | null;
    /** Closing the pane's last tab ends the pane's presentation (see `DetailsTabGroupPanel`). */
    closeLastTab?: (() => void) | null;
    renderEmptyState?: (() => React.ReactNode) | null;
    /**
     * The current scope adapter renders an exact qualified `detailsPane`
     * destination here. The workspace continues to own the overlay's chrome,
     * return state, focus/a11y suspension, and close/reveal behavior.
     */
    renderOverlay?: ((overlay: DetailsWorkspaceOverlayState) => React.ReactNode) | null;
}>;

type DetailsLeafPayload = { groupId: string };

function isDetailsStateView(value: unknown): value is PaneDetailsStateView {
    return !!value && typeof value === 'object' && Array.isArray((value as PaneDetailsStateView).groups);
}

type LegacyDetailsStateView = Readonly<{
    isOpen?: boolean;
    tabState?: Readonly<Record<string, unknown>>;
    tabs?: ReadonlyArray<DetailsTabState>;
    activeTabKey?: string | null;
}>;

function isLegacyDetailsStateView(value: unknown): value is LegacyDetailsStateView {
    return !!value && typeof value === 'object' && Array.isArray((value as LegacyDetailsStateView).tabs);
}

function createEmptyDetailsView(): PaneDetailsStateView {
    return {
        isOpen: false,
        tabState: {},
        tabs: [],
        activeTabKey: null,
        groups: [],
        root: null,
        focusedGroupId: null,
        maximizedGroupId: null,
    };
}

function coerceLegacyDetailsStateView(value: LegacyDetailsStateView): PaneDetailsStateView {
    const tabs = value.tabs ?? [];
    const activeTabKey =
        typeof value.activeTabKey === 'string' && tabs.some((tab) => tab.key === value.activeTabKey)
            ? value.activeTabKey
            : tabs.at(-1)?.key ?? null;

    if (tabs.length === 0) {
        return createEmptyDetailsView();
    }

    const legacyGroup: DetailsWorkspaceGroupView = {
        id: 'group:legacy',
        tabKeys: tabs.map((tab) => tab.key),
        activeTabKey,
        tabs,
        isFocused: true,
    };

    return {
        isOpen: value.isOpen === true,
        tabState: value.tabState ?? {},
        tabs,
        activeTabKey,
        groups: [legacyGroup],
        root: createDetailsWorkspaceLeafNode(legacyGroup.id),
        focusedGroupId: legacyGroup.id,
        maximizedGroupId: null,
    };
}

function getDetailsView(pane: AppPaneScopeApi): PaneDetailsStateView {
    const value: unknown = pane.scopeState?.details ?? null;
    if (isDetailsStateView(value)) return value;
    if (isLegacyDetailsStateView(value)) return coerceLegacyDetailsStateView(value);
    return createEmptyDetailsView();
}

export const DetailsSplitWorkspace = React.memo((props: DetailsSplitWorkspaceProps) => {
    const enclosingStateSize = useSurfaceStateSize();
    // On a phone the details workspace is the whole screen (the shell pushes it), whichever host mounts it.
    const phone = useDeviceType() === 'phone';
    const styles = stylesheet;
    const { theme } = useUnistyles();
    const materialColor = useHappierMaterialColorResolver();
    const backgroundColor = materialColor(theme.colors.surface.base, 'transparent');
    const paneRef = React.useRef(props.pane);
    paneRef.current = props.pane;
    // DetailsTabGroupPanel and DetailsTabStrip consume only `scopeId` and action methods, not `scopeState`.
    // Forwarding through a scopeId-stable handle keeps `renderDetailsLeaf` identity stable across unrelated pane updates.
    const stablePane = React.useMemo<AppPaneScopeApi>(() => ({
        scopeId: props.pane.scopeId,
        get scopeState() { return paneRef.current.scopeState; },
        get detailsOverlayFocusReturnRef() { return paneRef.current.detailsOverlayFocusReturnRef; },
        setMainTab: (...args) => paneRef.current.setMainTab(...args),
        openRight: (...args) => paneRef.current.openRight(...args),
        closeRight: (...args) => paneRef.current.closeRight(...args),
        setRightTab: (...args) => paneRef.current.setRightTab(...args),
        selectRightDestination: (...args) => paneRef.current.selectRightDestination(...args),
        setRightTabState: (...args) => paneRef.current.setRightTabState(...args),
        openBottom: (...args) => paneRef.current.openBottom(...args),
        closeBottom: (...args) => paneRef.current.closeBottom(...args),
        setBottomTab: (...args) => paneRef.current.setBottomTab(...args),
        selectBottomDestination: (...args) => paneRef.current.selectBottomDestination(...args),
        setBottomTabState: (...args) => paneRef.current.setBottomTabState(...args),
        openDetailsTab: (...args) => paneRef.current.openDetailsTab(...args),
        replaceDetailsTab: (...args) => paneRef.current.replaceDetailsTab(...args),
        setDetailsTabState: (...args) => paneRef.current.setDetailsTabState(...args),
        patchDetailsTabState: (...args) => paneRef.current.patchDetailsTabState(...args),
        pinDetailsTab: (...args) => paneRef.current.pinDetailsTab(...args),
        unpinDetailsTab: (...args) => paneRef.current.unpinDetailsTab(...args),
        closeDetails: (...args) => paneRef.current.closeDetails(...args),
        openDetailsOverlay: (...args) => paneRef.current.openDetailsOverlay?.(...args) ?? false,
        closeDetailsOverlay: (...args) => paneRef.current.closeDetailsOverlay?.(...args),
        closeDetailsTab: (...args) => paneRef.current.closeDetailsTab(...args),
        setActiveDetailsTab: (...args) => paneRef.current.setActiveDetailsTab(...args),
        splitDetailsGroup: (...args) => paneRef.current.splitDetailsGroup?.(...args),
        moveDetailsTabToGroup: (...args) => paneRef.current.moveDetailsTabToGroup?.(...args),
        focusDetailsGroup: (...args) => paneRef.current.focusDetailsGroup?.(...args),
        setMaximizedDetailsGroup: (...args) => paneRef.current.setMaximizedDetailsGroup?.(...args),
        setDetailsSplitRatio: (...args) => paneRef.current.setDetailsSplitRatio?.(...args),
        closeDetailsGroup: (...args) => paneRef.current.closeDetailsGroup?.(...args),
    }), [props.pane.scopeId]);
    const details = getDetailsView(props.pane);
    // The cockpit's phone file page presents the focused group. Keep the saved split for wider layouts.
    const showFocusedGroup = phone && props.preferPhoneWorkspaceRail === true && details.groups.length > 1;
    const visibleGroupId = showFocusedGroup ? details.focusedGroupId : details.maximizedGroupId;
    const overlay = details.overlay?.presentation ? null : details.overlay ?? null;
    const localOpeningFocusReturnRef = React.useRef<FocusReturnTarget>(null);
    const openingFocusReturnRef = props.pane.detailsOverlayFocusReturnRef ?? localOpeningFocusReturnRef;
    const groupsById = React.useMemo(
        () => Object.fromEntries(details.groups.map((group) => [group.id, group])),
        [details.groups],
    );
    const groupPanelTestIds = React.useMemo(
        () => (props.testIds ? { ...props.testIds, root: undefined } : undefined),
        [props.testIds],
    );
    const emptyGroup = React.useMemo((): DetailsWorkspaceGroupView => ({
        id: 'group:empty',
        tabKeys: [],
        activeTabKey: null,
        tabs: [],
        isFocused: true,
    }), []);

    const renderGroup = React.useCallback((group: DetailsWorkspaceGroupView, isFocused: boolean) => {
        return (
            <View key={group.id} style={styles.groupFrame}>
                <DetailsTabGroupPanel
                    sessionId={props.sessionId}
                    serverId={props.serverId}
                    preferPhoneWorkspaceRail={props.preferPhoneWorkspaceRail}
                    pane={stablePane}
                    group={group}
                    paddingTop={props.paddingTop}
                    headerPaddingTop={props.headerPaddingTop}
                    testIds={groupPanelTestIds}
                    resolveTabIconName={props.resolveTabIconName}
                    resolveTabPresentation={props.resolveTabPresentation}
                    resolveTabHref={props.resolveTabHref}
                    // A maximized group is the only one on screen; its siblings stay
                    // mounted for continuity and must not report their tabs presented.
                    presented={!visibleGroupId || group.id === visibleGroupId}
                    renderTabContent={props.renderTabContent}
                    renderHeaderLeadingActions={isFocused ? props.renderHeaderLeadingActions : null}
                    renderStripActions={isFocused ? props.renderStripActions : null}
                    renderLiveActions={isFocused ? props.renderLiveActions : null}
                    renderHeaderActions={isFocused ? props.renderHeaderActions : null}
                    closeLastTab={details.groups.length === 1 ? props.closeLastTab : null}
                    renderEmptyState={props.renderEmptyState}
                    collapseSingleTabStrip={details.groups.length === 1}
                />
            </View>
        );
    }, [
        details.groups.length,
        groupPanelTestIds,
        props.headerPaddingTop,
        props.paddingTop,
        props.sessionId,
        props.serverId,
        stablePane,
        props.renderEmptyState,
        props.renderHeaderActions,
        props.preferPhoneWorkspaceRail,
        props.renderHeaderLeadingActions,
        props.renderStripActions,
        props.renderLiveActions,
        props.closeLastTab,
        props.renderTabContent,
        props.resolveTabIconName,
        props.resolveTabPresentation,
        props.resolveTabHref,
        styles.groupFrame,
        visibleGroupId,
    ]);

    const renderEmptyWorkspace = React.useCallback(() => (
        <DetailsTabGroupPanel
            sessionId={props.sessionId}
            serverId={props.serverId}
            pane={stablePane}
            group={emptyGroup}
            paddingTop={props.paddingTop}
            headerPaddingTop={props.headerPaddingTop}
            testIds={groupPanelTestIds}
            resolveTabIconName={props.resolveTabIconName}
            resolveTabPresentation={props.resolveTabPresentation}
            resolveTabHref={props.resolveTabHref}
            renderTabContent={props.renderTabContent}
            renderHeaderLeadingActions={props.renderHeaderLeadingActions}
            renderStripActions={props.renderStripActions}
            renderLiveActions={props.renderLiveActions}
            renderHeaderActions={props.renderHeaderActions}
            renderEmptyState={props.renderEmptyState}
        />
    ), [
        emptyGroup,
        props.sessionId,
        props.serverId,
        groupPanelTestIds,
        props.headerPaddingTop,
        props.paddingTop,
        stablePane,
        props.renderEmptyState,
        props.renderHeaderActions,
        props.renderHeaderLeadingActions,
        props.renderStripActions,
        props.renderLiveActions,
        props.renderTabContent,
        props.resolveTabIconName,
        props.resolveTabPresentation,
        props.resolveTabHref,
    ]);

    const handleRequestSplitLeaf = React.useCallback((input: Readonly<{
        leafId: string;
        direction: 'left' | 'right' | 'up' | 'down';
    }>) => {
        const axis = mapSplitCanvasDirectionToDetailsWorkspaceAxis(input.direction);
        const placement = mapSplitCanvasDirectionToDetailsWorkspacePlacement(input.direction);
        stablePane.splitDetailsGroup?.({
            axis,
            groupId: input.leafId,
            placement,
        });
    }, [stablePane]);

    const dispatch = React.useCallback((action: SplitCanvasAction<DetailsLeafPayload>) => {
        switch (action.type) {
            case 'focusLeaf':
                if (action.leafId) {
                    stablePane.focusDetailsGroup?.(action.leafId);
                }
                return;
            case 'closeLeaf': {
                const keys = (getOwnDetailsWorkspaceRecordEntry(groupsById, action.leafId)?.tabKeys ?? [])
                    .map(key => detailsTabNavigationKey(stablePane.scopeId, key));
                void runGuardedTabNavigation(keys, () => closeMountedDetailsTabs(keys, () => stablePane.closeDetailsGroup?.(action.leafId)));
                return;
            }
            case 'toggleMaximizeLeaf':
                stablePane.setMaximizedDetailsGroup?.(
                    details.maximizedGroupId === action.leafId ? null : action.leafId,
                );
                return;
            case 'restoreMaximize':
                stablePane.setMaximizedDetailsGroup?.(null);
                return;
            case 'setSplitRatio':
                stablePane.setDetailsSplitRatio?.(action.splitId, action.ratio);
                return;
            default:
                return;
        }
    }, [details.maximizedGroupId, groupsById, stablePane]);

    const splitCanvasState = React.useMemo(
        () => createDetailsWorkspaceSplitCanvasState({
            root: details.root,
            focusedGroupId: details.focusedGroupId,
            maximizedGroupId: visibleGroupId,
        }),
        [details.focusedGroupId, details.root, visibleGroupId],
    );

    const renderDetailsLeaf = React.useCallback(({ leaf, isFocused }: Readonly<{
        leaf: SplitCanvasLeafNode<DetailsLeafPayload>;
        isFocused: boolean;
    }>) => {
        const groupId = readDetailsWorkspaceGroupId(leaf);
        const group = getOwnDetailsWorkspaceRecordEntry(groupsById, groupId) ?? null;
        if (!group) return renderEmptyWorkspace();
        return renderGroup(group, isFocused);
    }, [groupsById, renderEmptyWorkspace, renderGroup]);

    const renderDetailsLeafLabel = React.useCallback((leaf: SplitCanvasLeafNode<DetailsLeafPayload>) => {
        const groupId = readDetailsWorkspaceGroupId(leaf);
        const group = getOwnDetailsWorkspaceRecordEntry(groupsById, groupId);
        // The pane is named by the tab it shows, not by the group's last tab.
        return (group?.tabs.find(tab => tab.key === group.activeTabKey) ?? group?.tabs.at(-1))?.title ?? groupId;
    }, [groupsById]);

    const handleReturnToWorkspace = React.useCallback(() => {
        stablePane.closeDetailsOverlay?.();
    }, [stablePane]);
    const handleRevealRightPane = React.useCallback(() => {
        // The right pane may be parked below the outer Details pane on narrow
        // layouts. Close that host pane, rather than merely toggling a second
        // overlay flag, so its incumbent layout owner reveals the retained
        // right state with no remount or local visibility store.
        stablePane.closeDetails();
        stablePane.openRight();
    }, [stablePane]);
    const handleFocusWorkspace = React.useCallback(() => {
        if (overlay?.returnFocusedGroupId) {
            stablePane.focusDetailsGroup?.(overlay.returnFocusedGroupId);
        }
        stablePane.closeDetailsOverlay?.();
    }, [overlay?.returnFocusedGroupId, stablePane]);
    const detailsModalBoundary = useModalPaneBoundary({
        active: overlay !== null,
        label: t('ui.modalPane.details'),
        onRequestClose: handleReturnToWorkspace,
        focusReturnRef: openingFocusReturnRef,
        allowEditableEscape: overlay !== null,
        escapeEnabled: overlay !== null,
    });
    const renderWorkspace = details.root ? (
        <SplitCanvasHost<DetailsLeafPayload>
            keyboardEnabled={!showFocusedGroup}
            chrome={showFocusedGroup ? 'flat' : undefined}
            state={splitCanvasState}
            dispatch={dispatch}
            onRequestSplitLeaf={!showFocusedGroup && props.pane.splitDetailsGroup ? handleRequestSplitLeaf : undefined}
            renderLeaf={renderDetailsLeaf}
            renderLeafLabel={renderDetailsLeafLabel}
        />
    ) : renderEmptyWorkspace();
    const overlayContent = overlay && props.renderOverlay
        ? <DetailsTabLifetimeScope scopeId={props.pane.scopeId} tabKey={selectedPaneDestinationTabKey('detailsOverlay')}>
            {props.renderOverlay(overlay)}
        </DetailsTabLifetimeScope>
        : overlay
            ? (
                <SurfaceStateCard
                    testID="details-workspace-overlay-unavailable"
                    kind="unavailable"
                    title={t('session.detailsPanel.unsupportedTab')}
                />
            )
            : null;

    return (
        // Pane-states lab 0: states in a details tab take the details step; a phone host keeps its own.
        <SurfaceStateSizeProvider size={phone || enclosingStateSize === 'phone' ? 'phone' : 'details'}>
        <CurrentUiContextWorkspaceBoundary>
        <View testID={props.testIds?.root} style={[styles.root, { backgroundColor }]}>
            <ModalPaneBoundaryView
                ref={detailsModalBoundary.setUnderlayFocusRef}
                testID={overlay ? 'details-workspace-underlay' : undefined}
                style={overlay ? [styles.workspaceUnderlay, styles.workspaceUnderOverlay] : styles.workspaceUnderlay}
                {...detailsModalBoundary.underlayProps}
            >
                <PluginSurfaceFocusEligibilityProvider active={!overlay}>
                    {renderWorkspace}
                </PluginSurfaceFocusEligibilityProvider>
            </ModalPaneBoundaryView>
            {overlay ? (
                <ModalPaneBoundaryView
                    ref={detailsModalBoundary.setOverlayFocusRef}
                    testID="details-workspace-overlay"
                    style={[styles.overlay, { backgroundColor }]}
                    {...detailsModalBoundary.overlayProps}
                >
                    <View style={[styles.overlayChrome, { backgroundColor: materialColor(theme.colors.surface.inset, 'transparent') }]}>
                        <HappierPressable
                            testID="details-workspace-overlay-back"
                            accessibilityRole="button"
                            accessibilityLabel={t('common.back')}
                            onPress={handleReturnToWorkspace}
                            style={styles.overlayAction}
                        >
                            <Text style={styles.overlayActionText}>{t('common.back')}</Text>
                        </HappierPressable>
                        <HappierPressable
                            testID="details-workspace-overlay-focus-workspace"
                            accessibilityRole="button"
                            accessibilityLabel={t('common.restore')}
                            onPress={handleFocusWorkspace}
                            style={styles.overlayAction}
                        >
                            <Text style={styles.overlayActionText}>{t('common.restore')}</Text>
                        </HappierPressable>
                        <View style={styles.overlayChromeSpacer} />
                        <HappierPressable
                            testID="details-workspace-overlay-reveal-right"
                            accessibilityRole="button"
                            accessibilityLabel={t('session.detailsPanel.openRightSidebarA11y')}
                            onPress={handleRevealRightPane}
                            style={styles.overlayAction}
                        >
                            <Text style={styles.overlayActionText}>{t('session.detailsPanel.openRightSidebarA11y')}</Text>
                        </HappierPressable>
                        <HappierPressable
                            testID="details-workspace-overlay-close"
                            accessibilityRole="button"
                            accessibilityLabel={t('common.close')}
                            onPress={stablePane.closeDetails}
                            style={styles.overlayAction}
                        >
                            <Text style={styles.overlayActionText}>{t('common.close')}</Text>
                        </HappierPressable>
                    </View>
                    <View style={styles.overlayContent}>
                        <PluginSurfaceFocusEligibilityProvider active>
                            {overlayContent}
                        </PluginSurfaceFocusEligibilityProvider>
                    </View>
                </ModalPaneBoundaryView>
            ) : null}
        </View>
        </CurrentUiContextWorkspaceBoundary>
        </SurfaceStateSizeProvider>
    );
});
