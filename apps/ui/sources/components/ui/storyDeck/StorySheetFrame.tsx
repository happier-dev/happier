import * as React from 'react';
import { useWindowDimensions, View, type StyleProp, type ViewStyle } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, {
    Easing,
    runOnJS,
    useAnimatedStyle,
    useSharedValue,
    withTiming,
} from 'react-native-reanimated';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { useChromeSafeAreaInsets } from '@/components/ui/layout/useChromeSafeAreaInsets';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
import { shadowLevelStyle } from '@/shadowElevation';
import { useModalContentViewport } from '@/modal/context/ModalBoundaryContext';

import { resolveStoryDeckPresentation } from './storyDeckPresentation';

const PHONE_SHEET_MAX_RATIO = 0.85;
const CENTERED_SHEET_MAX_RATIO = 0.9;
const PHONE_BREAKPOINT = 480;

export const DRAG_DISMISS_FRACTION = 0.3;
export const DRAG_VELOCITY_THRESHOLD = 800;
const SHEET_SLIDE_IN_DURATION_MS = 280;
const SHEET_SLIDE_OUT_DURATION_MS = 240;

/**
 * `sheet`: a deck of cards in the app's own sheet or dialog.
 * `story`: one full picture at a time. It fills a phone edge to edge and stands as one 9:16 card on a wide screen.
 */
export type StorySheetFormat = 'sheet' | 'story';

const STORY_ASPECT = 9 / 16;
const STORY_MAX_HEIGHT = 810;
/** Under this height (a phone on its side) a portrait card would be too narrow to read, so the story fills the window. */
const STORY_CARD_MIN_WINDOW_HEIGHT = 560;

export type StoryFrameSize = Readonly<{ width: number; height: number; fullBleed: boolean }>;

export function resolveStoryFrameSize(window: Readonly<{ width: number; height: number }>): StoryFrameSize {
    if (window.width <= PHONE_BREAKPOINT || window.height < STORY_CARD_MIN_WINDOW_HEIGHT) {
        return { width: window.width, height: window.height, fullBleed: true };
    }
    const height = Math.round(Math.min(STORY_MAX_HEIGHT, window.height * CENTERED_SHEET_MAX_RATIO));
    return { width: Math.round(height * STORY_ASPECT), height, fullBleed: false };
}

function useStoryWindow() {
    const windowDimensions = useWindowDimensions();
    return useModalContentViewport() ?? windowDimensions;
}

/** The story's own size, for content drawn to the frame (a planet, a dot figure). */
export function useStoryFrameSize(): StoryFrameSize {
    const { width, height } = useStoryWindow();
    return React.useMemo(() => resolveStoryFrameSize({ width, height }), [width, height]);
}

export type StorySheetFrameProps = Readonly<{
    /** Absent, `sheet`. A `story` draws its own safe areas: its picture runs under them. */
    format?: StorySheetFormat;
    children: React.ReactNode;
    testID?: string;
    style?: StyleProp<ViewStyle>;
    /**
     * Optional dismiss callback wired into the drag-to-dismiss gesture (phone-width sheets).
     * If omitted, the sheet still animates in but cannot be dragged closed; callers should
     * provide their own external dismiss path (e.g. through the modal system).
     */
    onDismiss?: () => void;
    topRightAction?: React.ReactNode;
}>;

const stylesheet = StyleSheet.create((theme) => ({
    backdropPhone: {
        alignItems: 'center',
        justifyContent: 'flex-end',
    },
    backdropCentered: {
        ...StyleSheet.absoluteFill,
        alignItems: 'center',
        justifyContent: 'center',
    },
    sheetPhone: {
        width: '100%',
        backgroundColor: theme.colors.surface.base,
        borderTopLeftRadius: 22,
        borderTopRightRadius: 22,
        overflow: 'hidden',
        ...shadowLevelStyle(theme.colors.shadowLevels[4]),
    },
    storyPhone: {
        backgroundColor: theme.colors.surface.base,
        overflow: 'hidden',
    },
    sheetCentered: {
        backgroundColor: theme.colors.surface.base,
        borderRadius: theme.borderRadius.modalCard,
        overflow: 'hidden',
        ...shadowLevelStyle(theme.colors.shadowLevels[4]),
    },
    topRightAction: {
        position: 'absolute',
        top: 8,
        right: 14,
        zIndex: 2,
    },
}));

/**
 * Cross-platform sheet/card chrome for StoryDeck.
 *
 * Phone-width screens:
 *   - Bottom-anchored sheet, rounded top corners.
 *   - Drag-to-dismiss via Reanimated+gesture-handler:
 *       - downward pan tracks the finger
 *       - release below 30% of sheet height OR with downward velocity > 800 → dismiss
 *       - otherwise springs back to rest
 *   - Reduced motion: instant transitions, gesture still works but without animation.
 *
 * Tablet/desktop/wide web:
 *   - Centered modal card with bounded width/height. No drag.
 */
export function StorySheetFrame(props: StorySheetFrameProps) {
    useUnistyles();
    const styles = stylesheet;
    const modalViewport = useModalContentViewport();
    const { width, height } = useStoryWindow();
    const story = props.format === 'story' ? resolveStoryFrameSize({ width, height }) : null;
    const insets = useChromeSafeAreaInsets();
    const reducedMotion = useReducedMotionPreference();

    const isPhoneSheet = story ? story.fullBleed : width <= PHONE_BREAKPOINT;
    const presentation = resolveStoryDeckPresentation(width);
    const canDragDismiss = isPhoneSheet;
    const sheetMaxHeight = story ? story.height : isPhoneSheet
        ? Math.max(0, height * PHONE_SHEET_MAX_RATIO)
        : Math.min(presentation.frameMaxHeight, height * CENTERED_SHEET_MAX_RATIO);
    const sheetWidth = story ? story.width : isPhoneSheet
        ? width
        : Math.min(width - 32, presentation.frameMaxWidth);

    const containerStyle = isPhoneSheet ? styles.backdropPhone : styles.backdropCentered;

    // Slide-in offset (px) from the bottom. Used only when the surface is a sheet.
    const offsetY = useSharedValue(isPhoneSheet && !reducedMotion ? sheetMaxHeight : 0);

    React.useEffect(() => {
        if (!isPhoneSheet) return;
        if (reducedMotion) {
            offsetY.value = 0;
            return;
        }
        offsetY.value = withTiming(0, {
            duration: SHEET_SLIDE_IN_DURATION_MS,
            easing: Easing.bezier(0.2, 0, 0, 1),
        });
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [isPhoneSheet, reducedMotion]);

    const onDismissRef = React.useRef(props.onDismiss);
    onDismissRef.current = props.onDismiss;
    const hasOnDismiss = props.onDismiss != null;
    const handleDismiss = React.useCallback(() => {
        onDismissRef.current?.();
    }, []);

    const panGesture = React.useMemo(() => {
        return Gesture.Pan()
            .enabled(canDragDismiss && hasOnDismiss)
            .activeOffsetY([6, 1024])
            .failOffsetX([-12, 12])
            .onUpdate((event) => {
                'worklet';
                offsetY.value = Math.max(0, event.translationY);
            })
            .onEnd((event) => {
                'worklet';
                const passedDistance = event.translationY > sheetMaxHeight * DRAG_DISMISS_FRACTION;
                const passedVelocity = event.velocityY > DRAG_VELOCITY_THRESHOLD;
                if (passedDistance || passedVelocity) {
                    offsetY.value = withTiming(
                        sheetMaxHeight,
                        { duration: SHEET_SLIDE_OUT_DURATION_MS, easing: Easing.bezier(0.4, 0, 1, 1) },
                        (finished) => {
                            if (finished) {
                                runOnJS(handleDismiss)();
                            }
                        },
                    );
                } else {
                    offsetY.value = withTiming(0, {
                        duration: 220,
                        easing: Easing.bezier(0.2, 0, 0, 1),
                    });
                }
            });
    }, [canDragDismiss, handleDismiss, hasOnDismiss, offsetY, sheetMaxHeight]);

    const animatedSheetStyle = useAnimatedStyle(() => ({
        transform: [{ translateY: offsetY.value }],
    }), [offsetY]);

    const sheetContent = (
        <Animated.View
            style={[
                story?.fullBleed ? styles.storyPhone : isPhoneSheet ? styles.sheetPhone : styles.sheetCentered,
                { width: sheetWidth, height: sheetMaxHeight, maxHeight: sheetMaxHeight },
                // A phone sheet reaches the bottom edge and pads the home-indicator inset inside its own surface.
                isPhoneSheet && !story ? { paddingBottom: modalViewport?.bottomInset ?? insets.bottom } : null,
                isPhoneSheet ? animatedSheetStyle : null,
                props.style,
            ]}
        >
            {props.topRightAction ? (
                <View
                    testID={`${props.testID ?? 'story-sheet'}-top-right-action`}
                    style={styles.topRightAction}
                >
                    {props.topRightAction}
                </View>
            ) : null}
            {props.children}
        </Animated.View>
    );

    const sheet = isPhoneSheet ? (
        <GestureDetector gesture={panGesture}>
            {sheetContent}
        </GestureDetector>
    ) : sheetContent;

    return (
        <View
            style={[
                containerStyle,
                isPhoneSheet ? { width, height } : null,
            ]}
            testID={props.testID}
            pointerEvents="box-none"
        >
            {sheet}
        </View>
    );
}
