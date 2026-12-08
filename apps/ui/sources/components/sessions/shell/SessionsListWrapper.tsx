import * as React from 'react';
import { useIsFocused } from '@/components/appShell/workspace/destinationRoute';
import { usePathname } from '@/components/appShell/workspace/destinationRoute';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { HomeBotFaces } from '@/components/hub/HomeBotFaces';
import { SessionsListPaneContent } from '@/components/sessions/shell/SessionsListPaneContent';
import {
    resolvePhoneRootSessionListSurfaceDataActive,
    resolveSessionListSurfaceOwnership,
    SESSION_LIST_SURFACE_OWNER_PHONE_ROOT,
} from '@/components/sessions/shell/surface/sessionListSurfaceOwnership';
import {
    isOverlaySurfaceRoutePathname,
    useSurfaceAnchorPathname,
} from '@/components/sessions/shell/surface/sessionSurfaceAnchorPathname';

const stylesheet = StyleSheet.create(() => ({
    container: {
        flex: 1,
    },
}));

export function SessionsListWrapper(props: Readonly<{
    pathname?: string;
}> = {}) {
    const isFocused = useIsFocused();
    const presented = useLayoutPresentationActive();
    const routePathname = usePathname();
    const anchorPathname = useSurfaceAnchorPathname(routePathname);
    const overlayRouteActive = isOverlaySurfaceRoutePathname(routePathname);
    // An overlay route (the new-session modal and friends) is presented *over* the root list, so the
    // list is still on screen behind it: keep it painted with its last active snapshot instead of
    // blanking, while `dataActive` stays false so it freezes rather than keeping subscriptions live.
    const anchoredToPhoneRoot = resolvePhoneRootSessionListSurfaceDataActive(anchorPathname);
    const surfaceOwnership = resolveSessionListSurfaceOwnership({
        ownerKey: SESSION_LIST_SURFACE_OWNER_PHONE_ROOT,
        interactiveOwnerKey: SESSION_LIST_SURFACE_OWNER_PHONE_ROOT,
        visible: presented && (isFocused || (anchoredToPhoneRoot && overlayRouteActive)),
        dataActive: presented && isFocused && anchoredToPhoneRoot && !overlayRouteActive,
    });
    const styles = stylesheet;
    // The phone's Sessions tab opens on the Bots rail under My work (lab session-orchestration L1 phone).
    const railVisible = surfaceOwnership.visible;
    // Under an overlay route the rail stays painted but still: its faces move only while the list is the live surface.
    const railAnimated = surfaceOwnership.dataActive;
    const botsRail = React.useMemo(
        () => <HomeBotFaces presentation="phoneList" visible={railVisible} animate={railAnimated} />,
        [railVisible, railAnimated],
    );

    return (
        <View style={styles.container}>
            <SessionsListPaneContent
                fallbackGuidanceVariant="phone"
                pathname={props.pathname}
                surfaceRoutePathname={routePathname}
                sessionListSurfaceDataActive={surfaceOwnership.dataActive}
                surfaceOwnership={surfaceOwnership}
                leading={botsRail}
            />
        </View>
    );
}
