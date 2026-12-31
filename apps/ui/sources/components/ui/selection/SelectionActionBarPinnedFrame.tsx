import * as React from 'react';
import { Animated, Platform, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { HAPPIER_SELECTION_ACTION_BAR_HEIGHT_PX, useHappierPageBarFrame, type HappierListMultiSelectionStore } from '@happier-dev/plugin-ui/presentation';

import { useIsMobileLayoutWidth } from '@/components/sessions/layout/isMobileLayoutWidth';
import { useFloatingChromeClearance } from '@/components/ui/layout/useFloatingChromeClearance';
import { useOptionalSafeAreaInsets } from '@/hooks/ui/useOptionalSafeAreaInsets';
import { useSessionCockpitBottomChromeHeight, useSessionCockpitPageBottomClearance, useReportSessionCockpitFloatingBottomChromeHeight } from '@/components/workspaceCockpit/session/SessionCockpitChromeRegistry';
import { resolveFloatingTabBarBottomPadding } from '@/components/ui/navigation/floatingTabBarBottomInset';
import { useLayerOverlayPortal } from '@/components/ui/popover/OverlayPortal';
import { useNativeOverlayPortalNode } from '@/components/ui/popover/portal';
import { useIsInsideModalBoundary } from '@/modal/context/ModalBoundaryContext';
import { useDeviceType } from '@/utils/platform/responsive';
import { motionTokens } from '@/components/ui/motion/motionTokens';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';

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
    const pageBottom = useSessionCockpitPageBottomClearance();
    const clearance = useFloatingChromeClearance();
    const compact = useIsMobileLayoutWidth();
    const inModal = useIsInsideModalBoundary();
    const bottomChrome = Platform.OS === 'web' && !compact && !inModal ? clearance : pageBottom;
    return claimsPhoneBottom
        ? resolveFloatingTabBarBottomPadding(safeArea.bottom, Platform.OS === 'ios')
        : (bottomChrome > 0 ? bottomChrome : safeArea.bottom) + PINNED_GAP_PX;
}

export function SelectionActionBarPinnedFrame(props: React.PropsWithChildren<Readonly<{ bottom: number; testID?: string; onHeight?: (height: number) => void }>>) {
    const { onHeight } = props;
    return <View testID={props.testID} pointerEvents="box-none" style={[styles.pinned, { bottom: props.bottom }]}
        onLayout={onHeight ? (event) => onHeight(event.nativeEvent.layout.height) : undefined}>{props.children}</View>;
}

/** A bar that asks (cards under its count) is taller than the one-row bar every page reserves for. */
function useSelectionActionBarHeight(): readonly [number, (height: number) => void] {
    const [height, setHeight] = React.useState(HAPPIER_SELECTION_ACTION_BAR_HEIGHT_PX);
    return [height, React.useCallback((next: number) => setHeight(Math.max(HAPPIER_SELECTION_ACTION_BAR_HEIGHT_PX, Math.ceil(next))), [])];
}

/**
 * A bar seated in its page's flow stays there; while it claims the phone's bottom, its capsule takes the screen's slot.
 * Moving between the two, the same capsule travels: it starts where it was and moves vertically into its new place
 * (the standard motion; at once under reduced motion), with no entrance of its own (lab P1, owner 12-02).
 */
export function PhoneSelectionActionBarFrame(props: React.PropsWithChildren<Readonly<{
    active: boolean;
    testID?: string;
    /** The seat is on screen (a transcript's, above its composer), so the capsule travels to and from the slot. */
    travels?: boolean;
}>>) {
    const reducedMotion = useReducedMotionPreference();
    const [travel] = React.useState(() => new Animated.Value(0));
    const activeAnimationRef = React.useRef<Animated.CompositeAnimation | null>(null);
    React.useEffect(() => () => {
        activeAnimationRef.current?.stop();
        activeAnimationRef.current = null;
    }, []);
    const placedTopRef = React.useRef<number | null>(null);
    const travelFromRef = React.useRef<number | null>(null);
    const placedActiveRef = React.useRef(props.active);
    if (placedActiveRef.current !== props.active) {
        placedActiveRef.current = props.active;
        travelFromRef.current = placedTopRef.current;
    }
    const capsuleRef = React.useRef<View | null>(null);
    const place = React.useCallback((y: number) => {
        const from = travelFromRef.current;
        travelFromRef.current = null;
        placedTopRef.current = y;
        if (from === null || reducedMotion || from === y) return;
        activeAnimationRef.current?.stop();
        travel.setValue(from - y);
        const animation = Animated.timing(travel, {
            toValue: 0,
            duration: motionTokens.durationMs.base,
            easing: motionTokens.easing.standard,
            useNativeDriver: Platform.OS !== 'web',
        });
        activeAnimationRef.current = animation;
        animation.start();
    }, [reducedMotion, travel]);
    const capsuleStyle = React.useMemo(
        () => ({ width: '100%' as const, transform: [{ translateY: travel }] }),
        [travel],
    );
    // Each mount (the seat's, the slot's) reads its place as it attaches, before the first paint, so the capsule never
    // shows at its new place before it travels there. Native reads it once laid out.
    const attachCapsule = React.useCallback((node: View | null) => {
        capsuleRef.current = node;
        if (!node || Platform.OS !== 'web') return;
        const top = (node as unknown as { getBoundingClientRect?: () => { top: number } }).getBoundingClientRect?.().top;
        if (typeof top === 'number') place(top);
    }, [place]);
    const onCapsuleLayout = React.useCallback(() => {
        if (Platform.OS === 'web') return;
        capsuleRef.current?.measureInWindow((_x, y) => place(y));
    }, [place]);
    const capsule = props.travels === true ? (
        <Animated.View ref={attachCapsule} onLayout={onCapsuleLayout} pointerEvents="box-none"
            style={capsuleStyle}>
            {props.children}
        </Animated.View>
    ) : props.children;
    const [barHeight, setBarHeight] = useSelectionActionBarHeight();
    const portal = useLayerOverlayPortal();
    const portalId = React.useId();
    const bottom = useSelectionActionBarPinnedBottom(props.active);
    // The screen's portal may stand above the chrome registry: publish beside the page, before moving its frame.
    const report = useReportSessionCockpitFloatingBottomChromeHeight(props.active);
    // A travelling capsule takes over the bar's room only once the bar has let it go: while the folded bar still
    // holds its room, the band adds nothing, so the composer folds out from where it sits (owner 12-02).
    const shellBarHeight = useSessionCockpitBottomChromeHeight();
    const band = props.active && !(props.travels === true && shellBarHeight > 0)
        ? bottom + barHeight + PINNED_GAP_PX : 0;
    React.useEffect(() => {
        report(band);
    }, [band, report]);
    const content = props.active ? <SelectionActionBarPinnedFrame bottom={bottom} onHeight={setBarHeight}
        testID={props.testID === undefined ? undefined : `${props.testID}:phone-slot`}>{capsule}</SelectionActionBarPinnedFrame> : null;
    useNativeOverlayPortalNode({ overlayPortal: portal, portalId, enabled: props.active, content });
    return props.active ? (portal ? null : content) : capsule;
}

/**
 * A plugin List's bar (`List.SelectionActionBar`, authored in its list's footer), placed like a core page bar (owner
 * 12-01): on a phone it takes the screen's bottom slot while it claims it; on a wide layout it floats pinned over the
 * enclosing page or pane frame, and its authored seat keeps the reserve clear under the list's last content while it
 * shows. Outside a frame (a dialog, a side panel, the fixed footer of a list that scrolls its own rows) it stays in its
 * seat.
 */
export function HostedSelectionActionBarFrame(props: React.PropsWithChildren<Readonly<{ active: boolean; shown: boolean; testID?: string }>>) {
    const frame = useHappierPageBarFrame();
    const phone = useDeviceType() === 'phone';
    const inModal = useIsInsideModalBoundary();
    const pinned = frame !== null && !phone && !inModal;
    return pinned
        ? <FramePinnedSelectionActionBar frame={frame} shown={props.shown} testID={props.testID}>{props.children}</FramePinnedSelectionActionBar>
        : <PhoneSelectionActionBarFrame active={props.active} testID={props.testID}>{props.children}</PhoneSelectionActionBarFrame>;
}

function FramePinnedSelectionActionBar(props: React.PropsWithChildren<Readonly<{
    frame: NonNullable<ReturnType<typeof useHappierPageBarFrame>>; shown: boolean; testID?: string;
}>>) {
    const portalId = React.useId();
    const bottom = useSelectionActionBarPinnedBottom(false);
    // Mounted while hidden too, so the bar's own exit plays in the frame.
    const [barHeight, setBarHeight] = useSelectionActionBarHeight();
    const content = <SelectionActionBarPinnedFrame bottom={bottom} onHeight={setBarHeight}
        testID={props.testID === undefined ? undefined : `${props.testID}:pinned`}>{props.children}</SelectionActionBarPinnedFrame>;
    useNativeOverlayPortalNode({ overlayPortal: props.frame, portalId, enabled: true, content });
    return props.shown ? <View testID={props.testID === undefined ? undefined : `${props.testID}:reserve`}
        style={{ height: barHeight + PINNED_GAP_PX * 2 }} /> : null;
}

const styles = StyleSheet.create((theme) => ({
    pinned: { position: 'absolute', left: theme.space.s16, right: theme.space.s16, zIndex: 30, elevation: 30, alignItems: 'center' },
}));
