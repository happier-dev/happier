import * as React from 'react';
import { Platform, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { HAPPIER_SELECTION_ACTION_BAR_HEIGHT_PX, type HappierListMultiSelectionStore } from '@happier-dev/plugin-ui/presentation';

import { useOptionalSafeAreaInsets } from '@/hooks/ui/useOptionalSafeAreaInsets';
import { useSessionCockpitPageBottomClearance, useReportSessionCockpitFloatingBottomChromeHeight } from '@/components/workspaceCockpit/session/SessionCockpitChromeRegistry';
import { resolveFloatingTabBarBottomPadding } from '@/components/ui/navigation/floatingTabBarBottomInset';
import { useLayerOverlayPortal } from '@/components/ui/popover/OverlayPortal';
import { useNativeOverlayPortalNode } from '@/components/ui/popover/portal';

/** The gap a pinned selection bar keeps above its page's last content. */
const PINNED_GAP_PX = 12;
export const SELECTION_ACTION_BAR_RESERVE_PX = HAPPIER_SELECTION_ACTION_BAR_HEIGHT_PX + PINNED_GAP_PX * 2;

/** The space a page keeps clear under its last content while its pinned bar for `store` shows. */
export function SelectionActionBarReserve({ store }: Readonly<{ store: HappierListMultiSelectionStore }>) {
    const selecting = React.useSyncExternalStore(store.subscribe, () => store.getSnapshot().selectedKeys.size > 0, () => false);
    return selecting ? <View style={{ height: SELECTION_ACTION_BAR_RESERVE_PX }} /> : null;
}

/** Core and plugin selection bars share the same frame and the shell's phone slot arithmetic. */
export function useSelectionActionBarPinnedBottom(claimsPhoneBottom: boolean): number {
    const safeArea = useOptionalSafeAreaInsets();
    const bottomChrome = useSessionCockpitPageBottomClearance();
    return claimsPhoneBottom
        ? resolveFloatingTabBarBottomPadding(safeArea.bottom, Platform.OS === 'ios')
        : (bottomChrome > 0 ? bottomChrome : safeArea.bottom) + PINNED_GAP_PX;
}

export function SelectionActionBarPinnedFrame(props: React.PropsWithChildren<Readonly<{ bottom: number; testID?: string }>>) {
    return <View testID={props.testID} pointerEvents="box-none" style={[styles.pinned, { bottom: props.bottom }]}>{props.children}</View>;
}

/** A plugin's authored footer remains in its page; its phone capsule occupies the enclosing screen's slot. */
export function PhoneSelectionActionBarFrame(props: React.PropsWithChildren<Readonly<{ active: boolean; testID?: string }>>) {
    const portal = useLayerOverlayPortal();
    const portalId = React.useId();
    const bottom = useSelectionActionBarPinnedBottom(props.active);
    // The screen's portal may stand above the chrome registry: publish beside the page, before moving its frame.
    const report = useReportSessionCockpitFloatingBottomChromeHeight(props.active);
    React.useEffect(() => {
        report(props.active ? bottom + HAPPIER_SELECTION_ACTION_BAR_HEIGHT_PX + PINNED_GAP_PX : 0);
    }, [bottom, props.active, report]);
    const content = props.active ? <SelectionActionBarPinnedFrame bottom={bottom}
        testID={props.testID === undefined ? undefined : `${props.testID}:phone-slot`}>{props.children}</SelectionActionBarPinnedFrame> : null;
    useNativeOverlayPortalNode({ overlayPortal: portal, portalId, enabled: props.active, content });
    return props.active ? (portal ? null : content) : props.children;
}

const styles = StyleSheet.create((theme) => ({
    pinned: { position: 'absolute', left: theme.space.s16, right: theme.space.s16, zIndex: 30, elevation: 30, alignItems: 'center' },
}));
