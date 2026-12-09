import * as React from 'react';
import { type StyleProp, type ViewStyle } from 'react-native';
import Animated, {
    useAnimatedReaction,
    useAnimatedStyle,
    useSharedValue,
    withTiming,
} from 'react-native-reanimated';
import { StyleSheet } from 'react-native-unistyles';

import { reanimatedMotionTokens } from '@/components/ui/motion/reanimatedMotionTokens';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
import { TreeDropIndicatorLine } from './TreeDropIndicatorLine';
import { TreeDropOutline } from './TreeDropOutline';
import { shouldSnapTreeDropOverlay } from './treeDropOverlayMotion';
import { useTreeDropFlashHighlight } from './useTreeDropFlashHighlight';
import {
    TREE_DROP_OVERLAY_KIND_LINE,
    TREE_DROP_OVERLAY_KIND_OUTLINE,
    type TreeDropOverlaySharedValues,
} from './treeDropOverlayTypes';

/**
 * Generic list-level tree drop overlay.
 *
 * Phase 1 of `.project/plans/session-list-drag-geometry-performance-unification.md`
 * (sections 3.1, 3.4). This is ONE viewport-level, absolutely-positioned,
 * non-interactive indicator. It replaces the old row-local drop indicators: a
 * pointer move never reconciles mounted rows because the overlay's position is
 * driven entirely by numeric Reanimated shared values, not React props.
 *
 * It reuses the themed `TreeDropIndicatorLine` and `TreeDropOutline`. Position
 * glides between targets with `withTiming` (+ `motionTokens`) under normal
 * motion and snaps immediately under reduced motion. An outline appearing /
 * changing target flashes via `useTreeDropFlashHighlight`.
 *
 * The host renders this as a sibling of the scroll viewport; the overlay fills
 * that viewport and positions its indicator in viewport-overlay coordinates.
 */
export type TreeDropOverlayProps = Readonly<{
    /** Numeric, worklet-readable overlay geometry shared values. */
    shared: TreeDropOverlaySharedValues;
    /** Per-depth horizontal indent applied to the reorder line. */
    indentPx: number;
    /**
     * How far a row's visible frame (its sheet, hover fill and selection chip) sits in from the
     * measured row bounds on each side. The outline lies on that frame and the line stays inside it,
     * so neither indicator runs past the sheet into the column edge (DnD lab E1s).
     */
    frameInsetPx?: number;
    /** The line's own inset inside the frame on each side: it starts at the rows' text edge. */
    lineInsetPx?: number;
    /** The corner of the row frame the outline lies on, so the two coincide. */
    outlineRadius?: number;
    testID?: string;
    style?: StyleProp<ViewStyle>;
}>;

/** High z-index so the overlay always paints above list rows/headers. */
const TREE_DROP_OVERLAY_Z_INDEX = 1000;

/**
 * Peak extra scale applied to the outline by the appear-flash: a breath, not a jump. A sidebar row
 * is ~360px wide, so this grows it ~3px a side for one press beat. Never under reduced motion.
 */
const TREE_DROP_OUTLINE_FLASH_SCALE = 0.015;

const stylesheet = StyleSheet.create(() => ({
    root: {
        position: 'absolute',
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
        zIndex: TREE_DROP_OVERLAY_Z_INDEX,
    },
    indicatorContainer: {
        position: 'absolute',
    },
}));

const TreeDropOverlayInner = React.memo(function TreeDropOverlayInner(props: TreeDropOverlayProps): React.ReactElement {
    const { shared, indentPx } = props;
    const frameInset = props.frameInsetPx ?? 0;
    const lineInset = frameInset + (props.lineInsetPx ?? 0);
    const styles = stylesheet;
    const reducedMotion = useReducedMotionPreference();
    const flash = useTreeDropFlashHighlight();

    // Displayed position of the indicator. A reaction owns these so the overlay
    // SNAPS to its first target (no slide-in from a stale `overlayTop`, which
    // retains the initial 0 or the previous drag's last position while hidden)
    // and GLIDES between subsequent targets within the same drag. The animated
    // styles read only these — never `overlayTop`/`overlayLeft` directly — so
    // the snap/glide decision can't race style evaluation.
    const displayTop = useSharedValue(0);
    const displayLeft = useSharedValue(0);

    useAnimatedReaction(
        () => ({
            visible: shared.overlayVisible.value > 0,
            top: shared.overlayTop.value,
            left: shared.overlayLeft.value,
        }),
        (current, previous) => {
            const snap = shouldSnapTreeDropOverlay({
                visible: current.visible,
                previousVisible: previous ? previous.visible : null,
                reducedMotion,
            });
            if (snap) {
                displayTop.value = current.top;
                displayLeft.value = current.left;
                return;
            }
            displayTop.value = withTiming(current.top, {
                duration: reanimatedMotionTokens.durationMs.fast,
                easing: reanimatedMotionTokens.easing.standard,
            });
            displayLeft.value = withTiming(current.left, {
                duration: reanimatedMotionTokens.durationMs.fast,
                easing: reanimatedMotionTokens.easing.standard,
            });
        },
        [reducedMotion],
    );

    // Flash the outline when it first appears or moves to a new nest target.
    useAnimatedReaction(
        () => (
            shared.overlayVisible.value > 0 && shared.overlayKind.value === TREE_DROP_OVERLAY_KIND_OUTLINE
                ? shared.overlayTop.value
                : null
        ),
        (current, previous) => {
            if (current !== null && current !== previous && !reducedMotion) {
                flash.trigger();
            }
        },
        [reducedMotion],
    );

    const lineStyle = useAnimatedStyle(() => {
        const isLine = shared.overlayVisible.value > 0
            && shared.overlayKind.value === TREE_DROP_OVERLAY_KIND_LINE;
        const indent = lineInset + Math.max(0, shared.overlayDepth.value * indentPx);
        const width = Math.max(0, shared.overlayRight.value - shared.overlayLeft.value - indent - lineInset);
        return {
            top: displayTop.value,
            left: displayLeft.value + indent,
            width,
            height: shared.overlayHeight.value,
            opacity: isLine ? 1 : 0,
        };
    }, [displayLeft, displayTop, indentPx, lineInset, shared]);

    const outlineStyle = useAnimatedStyle(() => {
        const isOutline = shared.overlayVisible.value > 0
            && shared.overlayKind.value === TREE_DROP_OVERLAY_KIND_OUTLINE;
        const width = Math.max(0, shared.overlayRight.value - shared.overlayLeft.value - frameInset * 2);
        // `flash.progress` peaks at 1 right after a nest target appears/changes,
        // then settles to 0: map it to a subtle scale pop so the outline reads
        // as actively landing on the new container.
        const flashScale = 1 + TREE_DROP_OUTLINE_FLASH_SCALE * flash.progress.value;
        return {
            top: displayTop.value,
            left: displayLeft.value + frameInset,
            width,
            height: shared.overlayHeight.value,
            opacity: isOutline ? 1 : 0,
            transform: [{ scale: flashScale }],
        };
    }, [displayLeft, displayTop, flash.progress, frameInset, shared]);

    return (
        <Animated.View
            testID={props.testID}
            pointerEvents="none"
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            style={[styles.root, props.style]}
        >
            <Animated.View
                testID={props.testID ? `${props.testID}-line` : undefined}
                pointerEvents="none"
                style={[styles.indicatorContainer, lineStyle]}
            >
                <TreeDropIndicatorLine
                    visual={EMPTY_LINE_VISUAL}
                    indentPx={0}
                    style={lineFillStyle}
                />
            </Animated.View>
            <Animated.View
                testID={props.testID ? `${props.testID}-outline` : undefined}
                pointerEvents="none"
                style={[styles.indicatorContainer, outlineStyle]}
            >
                <TreeDropOutline
                    visual={EMPTY_OUTLINE_VISUAL}
                    radius={props.outlineRadius}
                    style={outlineFillStyle}
                />
            </Animated.View>
        </Animated.View>
    );
});

export function TreeDropOverlay(props: TreeDropOverlayProps): React.ReactElement {
    return <TreeDropOverlayInner {...props} />;
}

// The indicator components own their own theming; the overlay sizes them to
// fill its animated container, which carries the resolved geometry.
const lineFillStyle = { width: '100%' as const };
const outlineFillStyle = { width: '100%' as const, height: '100%' as const };
const EMPTY_LINE_VISUAL = Object.freeze({ kind: 'line' as const, targetId: '', edge: 'top' as const, depth: 0 });
const EMPTY_OUTLINE_VISUAL = Object.freeze({ kind: 'outline' as const, targetId: '' });
