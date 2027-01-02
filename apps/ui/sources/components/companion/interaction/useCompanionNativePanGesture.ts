import * as React from 'react';
import type { ViewStyle } from 'react-native';
import { Gesture } from 'react-native-gesture-handler';
import Animated, {
    cancelAnimation,
    measure,
    runOnJS,
    useAnimatedStyle,
    useSharedValue,
    withSpring,
    withTiming,
} from 'react-native-reanimated';

import { pointIntersectsCompanionNoDragRegions, type CompanionNoDragRegionRect } from './CompanionNoDragRegion';
import {
    COMPANION_DRAG_THRESHOLD_PX,
    clampCompanionPoint as clampPoint,
    projectCompanionRelease,
    resolveCompanionReleaseSpringConfig,
    type CompanionPoint,
    type CompanionDragBounds,
    type CompanionDragMotionPolicy,
    type CompanionReleaseMotion,
} from '@happier-dev/plugin-ui/presentation';

export type { CompanionPoint, CompanionDragBounds, CompanionDragMotionPolicy } from '@happier-dev/plugin-ui/presentation';

export const COMPANION_NATIVE_PAN_DRAG_THRESHOLD_PT = COMPANION_DRAG_THRESHOLD_PX;

/** How long the "picked up" affordance takes to grow and to let go. */
const COMPANION_DRAG_LIFT_IN_MS = 120;
const COMPANION_DRAG_LIFT_OUT_MS = 180;

type NativePanEvent = Readonly<{
    x?: number;
    y?: number;
    absoluteX?: number;
    absoluteY?: number;
    translationX?: number;
    translationY?: number;
    velocityX?: number;
    velocityY?: number;
}>;

/**
 * Where a release lands. The default is "wherever the finger let go, clamped" — the pet's
 * behaviour. A companion that wants edge snapping (the Voice orb) supplies its own resolver and
 * reads `projected`, which already carries its own projection coefficient.
 *
 * Runs on the UI thread: it must be a worklet.
 */
export type CompanionReleaseTargetResolver = (input: Readonly<{
    released: CompanionPoint;
    projected: CompanionPoint;
    velocityX: number;
    velocityY: number;
    bounds: CompanionDragBounds;
}>) => CompanionPoint;

export type UseCompanionNativePanGestureResult<TDragState> = Readonly<{
    gesture: ReturnType<typeof Gesture.Pan>;
    animatedStyle: ReturnType<typeof useAnimatedStyle<ViewStyle>>;
    /** 0 at rest, 1 while the companion is held. Drives lift/scale without re-rendering. */
    dragProgress: ReturnType<typeof useSharedValue<number>>;
    /**
     * The live position, on the UI thread. Exposed because a companion that docks (the Voice orb
     * interpolating into its sheet) has to read where it currently is without a re-render.
     */
    translateX: ReturnType<typeof useSharedValue<number>>;
    translateY: ReturnType<typeof useSharedValue<number>>;
    /** Settle geometry resolved by a companion's other binding using this same motion owner. */
    settleToPoint: (target: CompanionPoint) => void;
    dragState: TDragState | null;
    point: CompanionPoint;
    shouldSuppressPress: () => boolean;
    /** The press that is down became something else (a hold to talk): it moves nothing any more. The next press drags again. */
    yieldPress: () => void;
}>;

export type UseCompanionNativePanGestureParams<TDragState> = Readonly<{
    enabled?: boolean;
    bounds: CompanionDragBounds;
    initialPoint: CompanionPoint;
    noDragRegions: readonly CompanionNoDragRegionRect[];
    /** UI-thread admission against the consumer's measured surface (must be a worklet). */
    canStartAt?: (point: CompanionPoint) => boolean;
    /** A changed input authority retires the old gesture even when chrome remains draggable. */
    admissionKey?: string;
    /** UI-thread geometry for direct manipulation (e.g. a leading-edge resize grip). */
    resolveDragPoint?: (input: Readonly<{ start: CompanionPoint; translation: CompanionPoint }>) => CompanionPoint;
    /**
     * The companion's own settle. Injected rather than baked in: the pet arrives with a clipped
     * overshoot, the Voice orb is critically damped and must not inherit that bounce.
     */
    releaseMotion: CompanionReleaseMotion;
    /** Defaults to the pet-compatible animated behavior. */
    motionPolicy?: CompanionDragMotionPolicy;
    /** Shared-value consumers publish only the final position; the pet keeps its continuous point. */
    positionPublication?: 'continuous' | 'release';
    resolveReleaseTarget?: CompanionReleaseTargetResolver;
    /** Horizontal drag distance → the companion's own drag state. Omitted when it has none. */
    resolveDragState?: (translationX: number) => TDragState | null;
    onDragStateChange?: (state: TDragState | null) => void;
    onPositionChange?: (payload: Readonly<{ point: CompanionPoint }>) => void;
    onDragRelease?: (payload: Readonly<{
        velocityX: number;
        velocityY: number;
        target: CompanionPoint;
    }>) => void;
}>;

function readFinite(value: number | undefined, fallback = 0): number {
    'worklet';
    return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function eventStartedInNoDragRegion(
    event: NativePanEvent,
    regions: readonly CompanionNoDragRegionRect[],
    canStartAt?: (point: CompanionPoint) => boolean,
): boolean {
    'worklet';
    const x = readFinite(event.absoluteX, readFinite(event.x));
    const y = readFinite(event.absoluteY, readFinite(event.y));
    if (canStartAt && !canStartAt({ x, y })) return true;
    for (const region of regions) {
        // Read screen coordinates on the UI thread at admission: onLayout is parent-relative and
        // doesn't run as an ancestor's spring/transform moves the control.
        const measured = region.nativeRef ? measure(region.nativeRef) : null;
        if (region.nativeRef && !measured) continue;
        const rect = measured
            ? { id: region.id, x: measured.pageX, y: measured.pageY, width: measured.width, height: measured.height }
            : region;
        if (pointIntersectsCompanionNoDragRegions({ x, y }, [rect])) {
            return true;
        }
    }
    return false;
}

/**
 * Native pan for a floating companion: 1:1 drag, bounds clamp, no-drag regions, and a release that
 * is entirely described by the caller's `releaseMotion` + `resolveReleaseTarget`.
 *
 * Everything companion-specific — the spring, the projection, the drag state vocabulary, and what
 * (if anything) is persisted — is supplied from outside. What remains here is the gesture session
 * itself, which is genuinely the same object-under-a-finger problem for every companion.
 */
export function useCompanionNativePanGesture<TDragState = never>(
    params: UseCompanionNativePanGestureParams<TDragState>,
): UseCompanionNativePanGestureResult<TDragState> {
    const translateX = useSharedValue(params.initialPoint.x);
    const translateY = useSharedValue(params.initialPoint.y);
    const startX = useSharedValue(params.initialPoint.x);
    const startY = useSharedValue(params.initialPoint.y);
    const ignored = useSharedValue(false);
    const moved = useSharedValue(false);
    const ended = useSharedValue(false);
    // Controlled geometry acknowledges the destination while the UI-thread spring is still moving.
    const targetX = useSharedValue(params.initialPoint.x);
    const targetY = useSharedValue(params.initialPoint.y);
    const dragProgress = useSharedValue(0);
    const lastPublishedDragState = useSharedValue<TDragState | null>(null);
    const [point, setPoint] = React.useState<CompanionPoint>(params.initialPoint);
    const [dragState, setDragState] = React.useState<TDragState | null>(null);
    const suppressNextPressRef = React.useRef(false);
    const callbacksRef = React.useRef({
        onDragStateChange: params.onDragStateChange,
        onPositionChange: params.onPositionChange,
        onDragRelease: params.onDragRelease,
    });
    callbacksRef.current = {
        onDragStateChange: params.onDragStateChange,
        onPositionChange: params.onPositionChange,
        onDragRelease: params.onDragRelease,
    };
    const enabled = params.enabled !== false;
    const admissionKeyRef = React.useRef(params.admissionKey);

    React.useEffect(() => {
        const admissionChanged = admissionKeyRef.current !== params.admissionKey;
        admissionKeyRef.current = params.admissionKey;
        if (!admissionChanged && enabled && params.initialPoint.x === targetX.value && params.initialPoint.y === targetY.value) return;
        cancelAnimation(translateX);
        cancelAnimation(translateY);
        // A new placement or control takeover invalidates the in-flight gesture's old closure.
        ignored.value = true;
        moved.value = false;
        ended.value = true;
        targetX.value = params.initialPoint.x;
        targetY.value = params.initialPoint.y;
        translateX.value = params.initialPoint.x;
        translateY.value = params.initialPoint.y;
        startX.value = params.initialPoint.x;
        startY.value = params.initialPoint.y;
        setPoint(params.initialPoint);
    }, [
        enabled,
        params.admissionKey,
        params.initialPoint.x,
        params.initialPoint.y,
        startX,
        startY,
        translateX,
        translateY,
        targetX,
        targetY,
        ignored,
        moved,
        ended,
    ]);

    React.useEffect(() => () => {
        cancelAnimation(translateX);
        cancelAnimation(translateY);
        cancelAnimation(dragProgress);
    }, [translateX, translateY, dragProgress]);

    const publishPoint = React.useCallback((nextPoint: CompanionPoint) => {
        setPoint(nextPoint);
    }, []);

    const publishDragState = React.useCallback((nextState: TDragState | null) => {
        setDragState(nextState);
        callbacksRef.current.onDragStateChange?.(nextState);
    }, []);

    const commitPosition = React.useCallback((nextPoint: CompanionPoint) => {
        callbacksRef.current.onPositionChange?.({ point: nextPoint });
    }, []);

    const publishRelease = React.useCallback((
        velocityX: number,
        velocityY: number,
        target: CompanionPoint,
    ) => {
        callbacksRef.current.onDragRelease?.({ velocityX, velocityY, target });
    }, []);

    const setPressSuppressed = React.useCallback((suppressed: boolean) => {
        suppressNextPressRef.current = suppressed;
    }, []);

    const releaseMotion = params.releaseMotion;
    const snapMotion = params.motionPolicy === 'snap';
    const resolveReleaseTarget = params.resolveReleaseTarget;
    const resolveDragState = params.resolveDragState;
    const continuousPosition = params.positionPublication !== 'release';
    const resolveDragPoint = params.resolveDragPoint;
    const dragPoint = React.useCallback((translationX: number, translationY: number) => {
        'worklet';
        const start = { x: startX.value, y: startY.value };
        return clampPoint(resolveDragPoint
            ? resolveDragPoint({ start, translation: { x: translationX, y: translationY } })
            : { x: start.x + translationX, y: start.y + translationY }, params.bounds);
    }, [startX, startY, resolveDragPoint, params.bounds]);

    const animateToPoint = React.useCallback((target: CompanionPoint, velocityX: number, velocityY: number) => {
        'worklet';
        targetX.value = target.x;
        targetY.value = target.y;
        translateX.value = snapMotion ? target.x : withSpring(target.x, resolveCompanionReleaseSpringConfig(releaseMotion, velocityX));
        translateY.value = snapMotion ? target.y : withSpring(target.y, resolveCompanionReleaseSpringConfig(releaseMotion, velocityY));
    }, [releaseMotion, snapMotion, targetX, targetY, translateX, translateY]);
    const settleToPoint = React.useCallback((target: CompanionPoint) => {
        'worklet';
        animateToPoint(target, 0, 0);
    }, [animateToPoint]);

    const settleRelease = React.useCallback((released: CompanionPoint, velocityX: number, velocityY: number) => {
        'worklet';
        ended.value = true;
        const projected = {
            x: projectCompanionRelease(released.x, velocityX, releaseMotion),
            y: projectCompanionRelease(released.y, velocityY, releaseMotion),
        };
        const target = resolveReleaseTarget
            ? resolveReleaseTarget({ released, projected, velocityX, velocityY, bounds: params.bounds })
            : released;
        animateToPoint(target, velocityX, velocityY);
        runOnJS(publishPoint)(target);
        if (moved.value) {
            runOnJS(setPressSuppressed)(true);
            runOnJS(commitPosition)(target);
            runOnJS(publishRelease)(velocityX, velocityY, target);
        }
    }, [ended, moved, params.bounds, releaseMotion, resolveReleaseTarget, animateToPoint,
        publishPoint, setPressSuppressed, commitPosition, publishRelease]);

    const gesture = React.useMemo(() => Gesture.Pan()
        .enabled(enabled)
        .minDistance(COMPANION_NATIVE_PAN_DRAG_THRESHOLD_PT)
        .withTestId('companion-native-pan-gesture')
        .onTouchesDown((event, manager) => {
            if (event.allTouches.length === 1) runOnJS(setPressSuppressed)(false);
            const touch = event.allTouches[0];
            ignored.value = !enabled || (touch ? eventStartedInNoDragRegion(touch, params.noDragRegions, params.canStartAt) : false);
            // Fail before recognition, rather than recognizing a pan that only ignores updates:
            // recognition itself cancels the nested native control's press.
            if (ignored.value) manager.fail();
        })
        .onTouchesMove((_event, manager) => {
            // The press was given away after it began: fail here too, before the pan is recognized.
            if (ignored.value) manager.fail();
        })
        .onBegin((event: NativePanEvent) => {
            ignored.value = !enabled || eventStartedInNoDragRegion(event, params.noDragRegions, params.canStartAt);
            moved.value = false;
            ended.value = false;
            startX.value = translateX.value;
            startY.value = translateY.value;
            if (!ignored.value) {
                cancelAnimation(translateX);
                cancelAnimation(translateY);
                dragProgress.value = snapMotion
                    ? 1
                    : withTiming(1, { duration: COMPANION_DRAG_LIFT_IN_MS });
            }
        })
        .onUpdate((event: NativePanEvent) => {
            if (ignored.value) return;

            const translationX = readFinite(event.translationX);
            const translationY = readFinite(event.translationY);
            const nextMoved =
                Math.abs(translationX) >= COMPANION_NATIVE_PAN_DRAG_THRESHOLD_PT
                || Math.abs(translationY) >= COMPANION_NATIVE_PAN_DRAG_THRESHOLD_PT;
            moved.value = moved.value || nextMoved;

            const nextPoint = dragPoint(translationX, translationY);
            translateX.value = nextPoint.x;
            translateY.value = nextPoint.y;
            if (continuousPosition) runOnJS(publishPoint)(nextPoint);

            if (
                resolveDragState
                && Math.abs(translationX) >= COMPANION_NATIVE_PAN_DRAG_THRESHOLD_PT
            ) {
                const nextDragState = resolveDragState(translationX);
                if (nextDragState !== null && nextDragState !== lastPublishedDragState.value) {
                    lastPublishedDragState.value = nextDragState;
                    runOnJS(publishDragState)(nextDragState);
                }
            }
        })
        .onEnd((event: NativePanEvent, success = true) => {
            if (ignored.value) return;

            const velocityX = success ? readFinite(event.velocityX) : 0;
            const velocityY = success ? readFinite(event.velocityY) : 0;
            const released = success
                ? dragPoint(readFinite(event.translationX), readFinite(event.translationY))
                : clampPoint({ x: translateX.value, y: translateY.value }, params.bounds);
            settleRelease(released, velocityX, velocityY);
        })
        .onFinalize(() => {
            if (enabled && !ignored.value && moved.value && !ended.value) {
                settleRelease(clampPoint({ x: translateX.value, y: translateY.value }, params.bounds), 0, 0);
            } else if (enabled && !ignored.value && !ended.value) {
                // A tap may pick up a travelling frame without recognizing a pan. Resume its
                // already-published destination instead of leaving the picture between anchors.
                animateToPoint({ x: targetX.value, y: targetY.value }, 0, 0);
            }
            ignored.value = false;
            moved.value = false;
            dragProgress.value = snapMotion
                ? 0
                : withTiming(0, { duration: COMPANION_DRAG_LIFT_OUT_MS });
            if (resolveDragState && lastPublishedDragState.value !== null) {
                lastPublishedDragState.value = null;
                runOnJS(publishDragState)(null);
            }
        }), [
            continuousPosition,
            dragPoint,
            animateToPoint,
            enabled,
            ended,
            dragProgress,
            ignored,
            lastPublishedDragState,
            moved,
            params.bounds,
            params.canStartAt,
            params.noDragRegions,
            publishDragState,
            publishPoint,
            resolveDragState,
            snapMotion,
            settleRelease,
            setPressSuppressed,
            startX,
            startY,
            translateX,
            translateY,
            targetX,
            targetY,
        ]);

    const animatedStyle = useAnimatedStyle(() => ({
        transform: [
            { translateX: translateX.value },
            { translateY: translateY.value },
        ],
    }));

    const shouldSuppressPress = React.useCallback(() => {
        if (!suppressNextPressRef.current) return false;
        suppressNextPressRef.current = false;
        return true;
    }, []);
    const yieldPress = React.useCallback(() => {
        ignored.value = true;
        animateToPoint({ x: targetX.value, y: targetY.value }, 0, 0);
    }, [animateToPoint, ignored, targetX, targetY]);

    return {
        gesture,
        animatedStyle,
        dragProgress,
        translateX,
        translateY,
        settleToPoint,
        dragState,
        point,
        shouldSuppressPress,
        yieldPress,
    };
}

export const CompanionNativeAnimatedView = Animated.View;
