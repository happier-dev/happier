import * as React from 'react';
import { View, Pressable, useWindowDimensions } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { useKeyboardGesture, useKeyboardShortcutHandlers, useKeyboardShortcutContextSnapshot, KeyboardShortcutContextBridge } from '@/keyboard/KeyboardShortcutProvider';
import { SelectionList, type SelectionListStep } from '@/components/ui/selectionList';
import { useLayerOverlayPortal } from '@/components/ui/popover/OverlayPortal';
import { FloatingOverlay } from '@/components/ui/overlays/FloatingOverlay';
import { COMMAND_SURFACE_CARD_DIMENSIONS } from '@/modal/components/card/commandSurfaceCard';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { t } from '@/text';
import type { WorkspaceState } from './workspaceState';
import type { CompactAppDestination } from '../destinations/compactAppDestinationCatalog';
import { executeWorkspaceUiAction } from './workspaceActionRuntime';
import { createRecentPlacesSwitcher, type RecentPlaceMark } from './recentPlaces';
import { AgentIcon } from '@/agents/registry/AgentIcon';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { readRecentPlaces } from './recentPlacesProjection';
import { fireAndForget } from '@/utils/system/fireAndForget';
import type { Href } from 'expo-router';
import { useOptionalWorkspaceNavigation } from './WorkspaceNavigationContext';
import { subscribeSessionRecordingVisibility } from '@/sync/store/sessionRecordingVisibility';

export function WorkspaceRecentPlacesBridge() {
    const workspace = useOptionalWorkspaceNavigation();
    const getState = useEventCallback(() => workspace!.state);
    const openApproval = useEventCallback((href: Href) => {
        const group = workspace!.state.groups[workspace!.state.focusedGroupId];
        workspace!.navigationForTab(group.activeTabId).pushRetainingCurrent?.(href);
    });
    if (!workspace?.catalog) return null;
    return <WorkspaceRecentPlaces active={workspace.active && !workspace.overlayActive} getState={getState}
        catalog={workspace.catalog} openApproval={openApproval} layoutId={workspace.desktopPresentation?.layoutId} />;
}

/** This leaf, rather than the retained workspace/page, subscribes to held-key highlights. */
export function WorkspaceRecentPlaces(props: Readonly<{ active: boolean; getState: () => WorkspaceState;
    catalog: readonly CompactAppDestination[]; layoutId?: string; openApproval: (href: Href) => void }>) {
    const latest = React.useRef(props);
    latest.current = props;
    const invokingFocus = React.useRef<Element | null>(null);
    const [switcher] = React.useState(() => createRecentPlacesSwitcher({
        read: () => {
            invokingFocus.current = typeof document === 'undefined' ? null : document.activeElement;
            return readRecentPlaces(latest.current.getState(), latest.current.catalog, latest.current.layoutId);
        },
        activate: place => fireAndForget(executeWorkspaceUiAction(place.request, latest.current.openApproval), { tag: 'Workspace.recentPlaces' }),
        restoreFocus: () => {
            const element = invokingFocus.current;
            if (typeof HTMLElement !== 'undefined' && element instanceof HTMLElement && element.isConnected) element.focus({ preventScroll: true });
        },
    }));
    useKeyboardGesture(switcher);
    React.useEffect(() => { if (!props.active) switcher.cancel(); }, [props.active, switcher]);
    useKeyboardShortcutHandlers(props.active ? {
        'workspace.recent.next': () => switcher.cycle(1),
        'workspace.recent.previous': () => switcher.cycle(-1),
        'workspace.recent.open': switcher.open,
    } : {});
    const portal = useLayerOverlayPortal();
    const keyboard = useKeyboardShortcutContextSnapshot();
    const id = React.useId();
    const isOpen = React.useCallback(() => switcher.store.getState() !== null, [switcher]);
    const open = React.useSyncExternalStore(switcher.store.subscribe, isOpen, isOpen);
    React.useEffect(() => open ? subscribeSessionRecordingVisibility(switcher.cancel) : undefined, [open, switcher]);
    React.useEffect(() => {
        if (!portal || !open) return;
        portal.setPortalNode(id, <KeyboardShortcutContextBridge snapshot={keyboard}>
            <RecentPlacesOverlay switcher={switcher} />
        </KeyboardShortcutContextBridge>);
        return () => portal.removePortalNode(id);
    }, [id, keyboard, open, portal, switcher]);
    return !portal && open ? <RecentPlacesOverlay switcher={switcher} /> : null;
}

function RecentPlacesOverlay({ switcher }: Readonly<{ switcher: ReturnType<typeof createRecentPlacesSwitcher> }>) {
    const snapshot = React.useSyncExternalStore(switcher.store.subscribe, switcher.store.getState, switcher.store.getState);
    const { height } = useWindowDimensions();
    const select = useEventCallback((id: string) => {
        const current = switcher.store.getState();
        if (!current) return;
        const index = current.places.findIndex(place => place.id === id);
        if (index < 0) return;
        switcher.store.setState({ ...current, index }, true);
        switcher.commit();
    });
    const rootStep = React.useMemo<SelectionListStep>(() => ({
        id: 'recent-places', virtualization: 'force', title: t('settingsKeyboard.commands.recentPlacesOpen'),
        sections: [{ kind: 'static', id: 'places', options: (snapshot?.places ?? []).map(place => ({
            id: place.id, label: place.title, ...(place.subtitle ? { subtitle: place.subtitle } : {}),
            icon: () => <RecentPlaceMarkIcon mark={place.mark} />,
        })) }],
    }), [snapshot?.places]);
    if (!snapshot) return null;
    const selectedId = snapshot.places[snapshot.index].id;
    return <View style={styles.layer} testID="workspace-recent-places">
        <Pressable style={StyleSheet.absoluteFill} onPress={switcher.cancel} accessibilityLabel={t('common.cancel')} />
        <View style={styles.card}>
            <FloatingOverlay scrollEnabled={false}>
                <SelectionList rootStep={rootStep}
                    selectionMark="enter"
                    selectedOptionId={selectedId} activeScrollOptionId={selectedId}
                    autoFocusInputOnWeb={false} autoFocusInputOnNative={false}
                    keyboardHintsEnabled={true} onSelect={select} onRequestClose={switcher.cancel}
                    maxHeight={height * COMMAND_SURFACE_CARD_DIMENSIONS.maxHeightRatio!} testID="recent-places-list" />
            </FloatingOverlay>
        </View>
    </View>;
}
/** The same marks the palette draws for these rows: the Session's Agent, or the destination's icon. */
function RecentPlaceMarkIcon({ mark }: Readonly<{ mark: RecentPlaceMark }>) {
    return mark.kind === 'agent' ? <AgentIcon agentId={mark.agentId} size={ICON_SIZE.md} />
        : <Icon name={mark.icon} size={ICON_SIZE.md} />;
}
const styles = StyleSheet.create(theme => ({
    layer: { ...StyleSheet.absoluteFillObject, alignItems: 'center', justifyContent: 'center' },
    card: { width: '100%', maxWidth: COMMAND_SURFACE_CARD_DIMENSIONS.width, padding: theme.space.s16 },
}));
