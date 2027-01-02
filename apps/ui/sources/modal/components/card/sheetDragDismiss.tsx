import * as React from 'react';
import { Animated, PanResponder, Platform, View, type LayoutChangeEvent, type StyleProp, type ViewStyle } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { HAPPIER_FLOW_SHEET_PLACEMENT } from '@happier-dev/plugin-ui/presentation/pageMetrics';

import { motionTokens } from '@/components/ui/motion/motionTokens';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';

/**
 * Drag to dismiss for the app's bottom sheet (`BaseModal placement="bottom"` + `ModalCardFrame
 * presentation="sheet"`). The modal that can close itself provides the dismissal; the sheet frame
 * draws the grabber and follows the finger only when one is provided, so a grabber always means the
 * gesture works. Escape, the scrim and Back keep closing it as before.
 */
type SheetDismiss = () => unknown;
const SheetDismissContext = React.createContext<SheetDismiss | null>(null);
const BottomSheetContext = React.createContext(false);

export function SheetDismissProvider(props: Readonly<{
    isBottomSheet: boolean;
    onDismiss: SheetDismiss | null;
    children: React.ReactNode;
}>): React.ReactElement {
    return (
        <BottomSheetContext.Provider value={props.isBottomSheet}>
            <SheetDismissContext.Provider value={props.onDismiss}>{props.children}</SheetDismissContext.Provider>
        </BottomSheetContext.Provider>
    );
}

export function useIsBottomSheet(): boolean {
    return React.useContext(BottomSheetContext);
}

export function useSheetDismiss(): SheetDismiss | null {
    return React.useContext(SheetDismissContext);
}

/**
 * The perception thresholds of a dragged sheet, in the platform sheet convention: past a third of
 * its own height it is meant to go; a deliberate downward flick (px/ms, as PanResponder reports it)
 * closes a shorter drag. Below both it settles back where it was.
 */
const DISMISS_FRACTION = 1 / 3;
const FLING_VELOCITY_PX_PER_MS = 0.5;

export function resolveSheetDragRelease(input: Readonly<{ translationY: number; velocityY: number; sheetHeightPx: number }>): 'dismiss' | 'settle' {
    if (input.translationY <= 0 || input.velocityY < 0) return 'settle';
    if (input.velocityY >= FLING_VELOCITY_PX_PER_MS) return 'dismiss';
    return input.translationY > input.sheetHeightPx * DISMISS_FRACTION ? 'dismiss' : 'settle';
}

/**
 * The sheet's drag: the offset that moves the frame, the grabber's handlers and its layout probe.
 * The finger moves the sheet directly; a settle springs back (a cut under reduced motion) and a
 * dismiss hands over to the modal's own exit.
 * `headAtRest`: a head that scrolls with the body (a phone flow sheet) takes the sheet down from its own words too,
 * but only a downward drag while the body is at its top (`headPanHandlers`); any other drag there scrolls.
 */
export function useSheetDrag(onDismiss: ((offsetPx: number) => unknown) | null, headAtRest?: () => boolean, rightwardWidthPx?: number) {
    const reducedMotion = useReducedMotionPreference();
    const onDismissRef = React.useRef(onDismiss);
    onDismissRef.current = onDismiss;
    const reducedMotionRef = React.useRef(reducedMotion);
    reducedMotionRef.current = reducedMotion;
    const [offset] = React.useState(() => new Animated.Value(0));
    const height = React.useRef(0);
    const settleAnimationRef = React.useRef<Animated.CompositeAnimation | null>(null);
    React.useEffect(() => () => {
        settleAnimationRef.current?.stop();
        settleAnimationRef.current = null;
    }, []);
    const onLayout = React.useCallback((event: LayoutChangeEvent) => { height.current = event.nativeEvent.layout.height; }, []);
    const reset = React.useCallback(() => {
        settleAnimationRef.current?.stop();
        settleAnimationRef.current = null;
        offset.setValue(0);
    }, [offset]);
    const headAtRestRef = React.useRef(headAtRest);
    headAtRestRef.current = headAtRest;
    const settle = React.useCallback(() => {
        if (reducedMotionRef.current) {
            offset.setValue(0);
        } else {
            const animation = Animated.timing(offset, { toValue: 0, duration: motionTokens.durationMs.fast, useNativeDriver: Platform.OS !== 'web' });
            settleAnimationRef.current = animation;
            animation.start(() => {
                if (settleAnimationRef.current === animation) settleAnimationRef.current = null;
            });
        }
    }, [offset]);
    // Only a sheet whose head scrolls (`headAtRest` given) has a second responder; every other sheet keeps the one.
    const hasScrollingHead = headAtRest !== undefined;
    const createDrag = React.useCallback((scrolledHead: boolean) => PanResponder.create({
        // Take over only once the pointer starts a drag; tapping the grabber does not dismiss.
        onStartShouldSetPanResponder: () => false,
        onMoveShouldSetPanResponder: (event, gesture) => {
            if (onDismissRef.current === null) return false;
            if (rightwardWidthPx !== undefined) {
                // React Native Web emulates touches for mouse input; the responder preserves the DOM event type.
                const touch = event.nativeEvent as typeof event.nativeEvent & { type?: string };
                return (Platform.OS !== 'web' || touch.type === 'touchmove') && gesture.dx > Math.abs(gesture.dy);
            }
            return Math.abs(gesture.dy) > Math.abs(gesture.dx)
                && (!scrolledHead || (gesture.dy > 0 && headAtRestRef.current?.() === true));
        },
        onPanResponderMove: (_event, gesture) => {
            settleAnimationRef.current?.stop();
            settleAnimationRef.current = null;
            offset.setValue(rightwardWidthPx === undefined ? Math.max(0, gesture.dy) : Math.max(0, Math.min(gesture.dx, rightwardWidthPx)));
        },
        onPanResponderRelease: (_event, gesture) => {
            settleAnimationRef.current?.stop();
            settleAnimationRef.current = null;
            const release = resolveSheetDragRelease(rightwardWidthPx === undefined
                ? { translationY: gesture.dy, velocityY: gesture.vy, sheetHeightPx: height.current }
                : { translationY: gesture.dx, velocityY: gesture.vx, sheetHeightPx: rightwardWidthPx });
            const dismiss = onDismissRef.current;
            if (release === 'dismiss' && dismiss) {
                const releaseOffsetPx = rightwardWidthPx === undefined ? Math.max(0, gesture.dy) : Math.max(0, Math.min(gesture.dx, rightwardWidthPx));
                void Promise.resolve(dismiss(releaseOffsetPx)).then(decision => {
                    if (decision === false) settle();
                }, settle);
                return;
            }
            settle();
        },
        onPanResponderTerminate: reset,
    }), [offset, reset, rightwardWidthPx, settle]);
    const handlers = React.useMemo(() => createDrag(false), [createDrag]);
    const headHandlers = React.useMemo(() => hasScrollingHead ? createDrag(true) : null, [createDrag, hasScrollingHead]);
    return { offset, reset, panHandlers: handlers.panHandlers, headPanHandlers: headHandlers?.panHandlers ?? null, onLayout };
}

type SheetPanHandlers = ReturnType<typeof PanResponder.create>['panHandlers'];
const SheetDragHandlersContext = React.createContext<SheetPanHandlers | null>(null);

/** The dismissible sheet frame shares its drag with the zones inside it; outside one, zones are plain views. */
export function SheetDragHandlersProvider(props: Readonly<{ panHandlers: SheetPanHandlers | null; children: React.ReactNode }>): React.ReactElement {
    return <SheetDragHandlersContext.Provider value={props.panHandlers}>{props.children}</SheetDragHandlersContext.Provider>;
}

/** The presenting sheet frame's drag, for a retained body that carries it to the frame that now presents it. */
export function useSheetDragHandlers(): SheetPanHandlers | null {
    return React.useContext(SheetDragHandlersContext);
}

/**
 * The sheet's top, where a finger takes it down as on the grabber: its band, or the own title of a body that
 * leads with one (a reading sheet with no band). Only a mostly vertical drag is taken, so taps, the controls
 * inside and sideways gestures keep working. Outside a dismissible sheet it is a plain view.
 */
export function SheetDragZone(props: Readonly<{ style?: StyleProp<ViewStyle>; testID?: string; children: React.ReactNode }>): React.ReactElement {
    const panHandlers = useSheetDragHandlers();
    return <View testID={props.testID} style={props.style} {...panHandlers}>{props.children}</View>;
}

/** The height the grabber's zone takes above a sheet's content, so a body sized to the sheet fits under it. */
export const SHEET_GRABBER_ZONE_PX = HAPPIER_FLOW_SHEET_PLACEMENT.phoneGrabberZonePx;
// The grabber stands 6 from the sheet's top (deploy-flow-final f-*-390); the zone keeps its height, so what sits under
// it does not move.
const GRABBER_PAD_TOP_PX = 6;
const GRABBER_HEIGHT_PX = 5;
const GRABBER_PAD_BOTTOM_PX = SHEET_GRABBER_ZONE_PX - GRABBER_PAD_TOP_PX - GRABBER_HEIGHT_PX;

const webGrabberClickTarget = { onClick: () => {} };

/**
 * The grabber at the top of a dismissible sheet: where the drag starts; the sheet header owns its Close control.
 * `panHandlers: null`: the zone alone, for a head measured under it on a sheet a drag may not close.
 */
export function SheetGrabber(props: Readonly<{
    panHandlers: SheetPanHandlers | null;
    testID?: string;
}>): React.ReactElement {
    return (
        <View {...props.panHandlers}>
            <SheetGrabberMark testID={props.testID} draggable={props.panHandlers !== null} />
        </View>
    );
}

/** The drawn grabber alone, for an owner that puts its own button between the drag and the mark. */
export function SheetGrabberMark({ testID, draggable = true }: Readonly<{ testID?: string; draggable?: boolean }>): React.ReactElement {
    return (
        <View
            testID={testID}
            style={styles.zone}
            accessible={false}
            aria-hidden
            importantForAccessibility="no-hide-descendants"
            // Keep Chromium from retargeting a finger on the grabber to the nearby sheet body.
            {...(Platform.OS === 'web' && draggable ? webGrabberClickTarget : undefined)}
        >
            <View style={[styles.grabber, draggable ? null : { opacity: 0 }]} />
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    zone: { alignSelf: 'stretch', alignItems: 'center', paddingTop: GRABBER_PAD_TOP_PX, paddingBottom: GRABBER_PAD_BOTTOM_PX },
    grabber: { width: 36, height: GRABBER_HEIGHT_PX, borderRadius: 2.5, backgroundColor: theme.colors.border.strong },
}));
