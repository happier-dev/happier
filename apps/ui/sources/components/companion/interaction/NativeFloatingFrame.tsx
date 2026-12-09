import * as React from 'react';
import { View } from 'react-native';
import { GestureDetector } from 'react-native-gesture-handler';
import Animated, { measure, useAnimatedRef, useAnimatedStyle, useSharedValue } from 'react-native-reanimated';
import {
    HAPPIER_FLOATING_FRAME_METRICS,
    resolveFloatingFrameRect,
    resolveFloatingFrameResizeRect,
    type HappierFloatingFrameNativeBindingProps,
} from '@happier-dev/plugin-ui/presentation';

import { RetainedPresentationNativeMotionContext, usePublishRetainedPresentationNativeMotion } from '@/components/ui/presentation/retainedPresentationSlots';
import { useCompanionNoDragRegions } from './CompanionNoDragRegion';
import { useCompanionNativePanGesture } from './useCompanionNativePanGesture';

const EMPTY_NO_DRAG_REGIONS = Object.freeze([] as const);
const FLOATING_ORIGIN_STYLE = Object.freeze({ position: 'absolute', left: 0, top: 0 } as const);

/** Native dependency/measurement adapter. All pan and spring state stays in the companion owner. */
export const NativeFloatingFrame = React.memo(function NativeFloatingFrame(props: HappierFloatingFrameNativeBindingProps): React.ReactElement {
    const nativeRef = useAnimatedRef<View>();
    const noDragRegions = useCompanionNoDragRegions();
    const { rect, availableRect, aspectRatio, chromeHeight, minWidth, bodyRect, moveInput, onRectChange } = props;
    const onRectChangeRef = React.useRef(onRectChange);
    onRectChangeRef.current = onRectChange;
    const enabled = props.mode === 'floating';
    const width = useSharedValue(rect.width);
    const height = useSharedValue(rect.height);
    const resizeRight = useSharedValue(rect.x + rect.width);
    const resizeY = useSharedValue(rect.y);
    const [portalActive, setPortalActive] = React.useState(false);
    React.useEffect(() => {
        width.value = rect.width;
        height.value = rect.height;
    }, [rect.width, rect.height, props.mode, moveInput, width, height]);
    const stableAvailableRect = React.useMemo(
        () => ({ x: availableRect.x, y: availableRect.y, width: availableRect.width, height: availableRect.height }),
        [availableRect.x, availableRect.y, availableRect.width, availableRect.height],
    );
    const bounds = React.useMemo(() => ({
        minX: stableAvailableRect.x, maxX: Math.max(stableAvailableRect.x, stableAvailableRect.x + stableAvailableRect.width - rect.width),
        minY: stableAvailableRect.y, maxY: Math.max(stableAvailableRect.y, stableAvailableRect.y + stableAvailableRect.height - rect.height),
    }), [stableAvailableRect, rect.width, rect.height]);
    const panInitialPoint = React.useMemo(() => ({ x: rect.x, y: rect.y }), [rect.x, rect.y]);
    const bodyOffsetY = bodyRect.y - rect.y;
    // Registered buttons and the resize grip keep their own input. Admission uses the transformed frame's actual
    // window position, rather than the settled rect or a stale onLayout screen measurement.
    const panCanStartAt = React.useCallback((point: { x: number; y: number }) => {
        'worklet';
        const measured = measure(nativeRef);
        if (!measured) return false;
        const x = point.x - measured.pageX;
        const y = point.y - measured.pageY;
        const bodyBottom = bodyOffsetY + height.value - chromeHeight;
        const grip = HAPPIER_FLOATING_FRAME_METRICS.gripSize * 2;
        if (x < 0 || x > width.value || y < 0 || y > height.value) return false;
        if (x <= grip && y >= bodyBottom - grip && y <= bodyBottom) return false;
        return moveInput === 'surface' || y < bodyOffsetY || y > bodyBottom;
    }, [bodyOffsetY, chromeHeight, height, moveInput, nativeRef, width]);
    const panResolveReleaseTarget = React.useCallback(({ released, projected }: Readonly<{ released: { x: number; y: number }; projected: { x: number; y: number } }>) => {
        'worklet';
        const placement = resolveFloatingFrameRect({
            rect: { ...released, width: width.value, height: height.value }, availableRect: stableAvailableRect,
            aspectRatio, chromeHeight, minWidth, projectedPoint: projected,
        });
        return placement.fits ? { x: placement.rect.x, y: placement.rect.y } : released;
    }, [aspectRatio, chromeHeight, height, minWidth, stableAvailableRect, width]);
    const panOnDragRelease = React.useCallback(({ target }: Readonly<{ target: { x: number; y: number } }>) => {
        const placement = resolveFloatingFrameRect({
            rect: { ...target, width: width.value, height: height.value }, availableRect: stableAvailableRect, aspectRatio, chromeHeight, minWidth,
        });
        if (placement.fits) onRectChangeRef.current(placement.rect, { kind: 'settle' });
    }, [aspectRatio, chromeHeight, height, minWidth, stableAvailableRect, width]);
    const pan = useCompanionNativePanGesture({
        enabled,
        admissionKey: moveInput,
        bounds,
        initialPoint: panInitialPoint,
        noDragRegions,
        canStartAt: panCanStartAt,
        releaseMotion: props.releaseMotion,
        motionPolicy: props.reducedMotion ? 'snap' : 'animate',
        positionPublication: 'release',
        resolveReleaseTarget: panResolveReleaseTarget,
        onDragRelease: panOnDragRelease,
    });
    const { translateX, translateY, settleToPoint } = pan;
    const resizeInitialPoint = React.useMemo(() => ({ x: rect.width, y: 0 }), [rect.width]);
    const resizeBounds = React.useMemo(() => ({ minX: 0, maxX: stableAvailableRect.width, minY: 0, maxY: 0 }), [stableAvailableRect.width]);
    const resizeCanStartAt = React.useCallback(() => {
        'worklet';
        resizeRight.value = translateX.value + width.value;
        resizeY.value = translateY.value;
        return true;
    }, [resizeRight, resizeY, translateX, translateY, width]);
    const resizeResolveDragPoint = React.useCallback(({ start, translation }: Readonly<{ start: { x: number; y: number }; translation: { x: number; y: number } }>) => {
        'worklet';
        const next = resolveFloatingFrameResizeRect({
            rect: { x: resizeRight.value - start.x, y: resizeY.value, width: start.x, height: height.value },
            availableRect: stableAvailableRect, aspectRatio, chromeHeight,
            minWidth: Math.max(HAPPIER_FLOATING_FRAME_METRICS.gripSize * 2, minWidth ?? 0),
            translationX: translation.x,
        });
        width.value = next.width;
        height.value = next.height;
        translateX.value = next.x;
        translateY.value = next.y;
        return { x: next.width, y: 0 };
    }, [aspectRatio, chromeHeight, height, minWidth, resizeRight, resizeY, stableAvailableRect, translateX, translateY, width]);
    const resizeOnDragRelease = React.useCallback(() => {
        const placement = resolveFloatingFrameRect({
            rect: { x: translateX.value, y: translateY.value, width: width.value, height: height.value },
            availableRect: stableAvailableRect, aspectRatio, chromeHeight, minWidth,
        });
        if (!placement.fits) return;
        width.value = placement.rect.width;
        height.value = placement.rect.height;
        settleToPoint(placement.rect);
        onRectChangeRef.current(placement.rect, { kind: 'settle' });
    }, [aspectRatio, chromeHeight, height, minWidth, settleToPoint, stableAvailableRect, translateX, translateY, width]);
    // Movement and resize are two bindings over the same companion pan/lifecycle owner, just as
    // web uses two companion pointer sessions. Resize never projects a throw or publishes frames.
    const resize = useCompanionNativePanGesture({
        enabled, admissionKey: `${moveInput}:${rect.x}:${rect.y}`,
        initialPoint: resizeInitialPoint,
        bounds: resizeBounds,
        noDragRegions: EMPTY_NO_DRAG_REGIONS,
        canStartAt: resizeCanStartAt,
        resolveDragPoint: resizeResolveDragPoint,
        releaseMotion: props.releaseMotion,
        motionPolicy: 'snap', positionPublication: 'release',
        onDragRelease: resizeOnDragRelease,
    });
    const overlay = React.useMemo(
        () => (enabled && props.grip ? <GestureDetector gesture={resize.gesture}>{props.grip}</GestureDetector> : null),
        [enabled, props.grip, resize.gesture],
    );
    const portalOverlay = portalActive ? overlay : null;
    const sizeStyle = useAnimatedStyle(() => ({ width: width.value, height: height.value }), [height, width]);
    const localGripStyle = useAnimatedStyle(() => ({
        position: 'absolute', left: 0, top: bodyOffsetY,
        width: width.value, height: Math.max(0, height.value - chromeHeight),
    }), [bodyOffsetY, chromeHeight, height, width]);
    const motion = React.useMemo(() => ({
        x: translateX, y: translateY, anchorX: rect.x, anchorY: rect.y,
        width, height, chromeHeight, overlay: portalOverlay, onPortalActiveChange: setPortalActive,
    }), [translateX, translateY, rect.x, rect.y, width, height, chromeHeight, portalOverlay]);
    const presentedMotion = props.mode === 'docked' ? null : motion;
    // A body bound in another tree (the frame drawn in the app's floating layer) moves on it too.
    usePublishRetainedPresentationNativeMotion(presentedMotion);
    const floatingStyle = React.useMemo(
        () => (props.mode === 'docked' ? undefined : [FLOATING_ORIGIN_STYLE, sizeStyle, pan.animatedStyle]),
        [pan.animatedStyle, props.mode, sizeStyle],
    );

    return <RetainedPresentationNativeMotionContext.Provider value={presentedMotion}>
        <GestureDetector gesture={pan.gesture}>
            <Animated.View ref={nativeRef} collapsable={false} style={floatingStyle}>
                {props.children}
                {!portalActive && overlay ? <Animated.View style={localGripStyle} pointerEvents="box-none">{overlay}</Animated.View> : null}
            </Animated.View>
        </GestureDetector>
    </RetainedPresentationNativeMotionContext.Provider>;
});
