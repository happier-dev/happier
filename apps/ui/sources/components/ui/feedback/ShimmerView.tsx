import * as React from 'react';
import { View, type LayoutChangeEvent, type ViewStyle } from 'react-native';
import Animated, {
    useSharedValue,
    useAnimatedStyle,
    withRepeat,
    withTiming,
    interpolate,
    Easing,
    cancelAnimation,
} from 'react-native-reanimated';
import { LinearGradient } from 'expo-linear-gradient';
import MaskedView from '@react-native-masked-view/masked-view';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
import { resolveShimmerAnimationEnabled } from './shimmerMotion';

const AnimatedLinearGradient = Animated.createAnimatedComponent(LinearGradient);
const SHIMMER_GRADIENT_START = Object.freeze({ x: 0, y: 0 });
const SHIMMER_GRADIENT_END = Object.freeze({ x: 1, y: 0 });

interface ShimmerViewProps {
    children: React.ReactNode;
    shimmerColors?: readonly [string, string, ...string[]];
    shimmerWidthPercent?: number;
    duration?: number;
    style?: ViewStyle;
    animationEnabled?: boolean;
}

const AnimatedShimmerGradient = React.memo(function AnimatedShimmerGradient(props: Readonly<{
    colors: readonly [string, string, ...string[]];
    shimmerWidthPercent: number;
    duration: number;
    containerWidthRef: React.RefObject<number>;
    onRegisterWidthSink: (sink: ((width: number) => void) | null) => void;
}>) {
    const { colors, duration, shimmerWidthPercent, containerWidthRef, onRegisterWidthSink } = props;
    const shimmerTranslate = useSharedValue(0);
    const containerWidth = useSharedValue(containerWidthRef.current ?? 0);

    React.useLayoutEffect(() => {
        containerWidth.value = containerWidthRef.current ?? 0;
        onRegisterWidthSink((nextWidth: number) => {
            if (containerWidth.value !== nextWidth) {
                containerWidth.value = nextWidth;
            }
        });
        return () => onRegisterWidthSink(null);
    }, [containerWidth, containerWidthRef, onRegisterWidthSink]);

    React.useEffect(() => {
        shimmerTranslate.value = withRepeat(
            withTiming(1, {
                duration,
                easing: Easing.linear,
            }),
            -1,
            false,
        );
        return () => {
            cancelAnimation(shimmerTranslate);
            shimmerTranslate.value = 0;
        };
    }, [duration, shimmerTranslate]);

    const animatedStyle = useAnimatedStyle(() => {
        const width = containerWidth.value;
        const shimmerWidth = width * (shimmerWidthPercent / 100);
        const translateX = interpolate(
            shimmerTranslate.value,
            [0, 1],
            [-shimmerWidth, width],
        );
        return {
            transform: [{ translateX }],
        };
    }, [containerWidth, shimmerTranslate, shimmerWidthPercent]);

    const gradientStyle = React.useMemo(
        () => [StyleSheet.absoluteFill, animatedStyle],
        [animatedStyle],
    );

    return (
        <AnimatedLinearGradient
            colors={colors}
            start={SHIMMER_GRADIENT_START}
            end={SHIMMER_GRADIENT_END}
            style={gradientStyle}
        />
    );
});

export const ShimmerView = React.memo<ShimmerViewProps>(({
    children,
    shimmerColors,
    shimmerWidthPercent = 80,
    duration = 1500,
    style,
    animationEnabled,
}) => {
    const { theme } = useUnistyles();
    const reducedMotion = useReducedMotionPreference();
    const animate = resolveShimmerAnimationEnabled({ reducedMotion, animationEnabled });
    const containerWidthRef = React.useRef(0);
    const widthSinkRef = React.useRef<((width: number) => void) | null>(null);
    const registerWidthSink = React.useCallback((sink: ((width: number) => void) | null) => {
        widthSinkRef.current = sink;
    }, []);
    const handleLayout = React.useCallback((event: LayoutChangeEvent) => {
        const nextWidth = event.nativeEvent.layout.width;
        if (containerWidthRef.current !== nextWidth) {
            containerWidthRef.current = nextWidth;
            widthSinkRef.current?.(nextWidth);
        }
    }, []);

    const resolvedShimmerColors = React.useMemo<readonly [string, string, ...string[]]>(() => {
        if (shimmerColors && shimmerColors.length >= 2) return shimmerColors as readonly [string, string, ...string[]];
        return [
            theme.colors.surface.base,
            theme.colors.surface.inset,
            theme.colors.surface.elevated,
            theme.colors.surface.inset,
            theme.colors.surface.base,
        ] as const;
    }, [
        shimmerColors,
        theme.colors.surface.base,
        theme.colors.surface.inset,
        theme.colors.surface.elevated,
    ]);

    const baseBackgroundStyle = React.useMemo(
        () => [StyleSheet.absoluteFill, { backgroundColor: resolvedShimmerColors[0] }],
        [resolvedShimmerColors],
    );
    const maskElement = React.useMemo(
        () => (
            <View style={styles.maskContainer}>
                {children}
            </View>
        ),
        [children],
    );

    return (
        <Animated.View onLayout={handleLayout} style={style}>
            {/* Render invisible children first to establish size */}
            <View style={styles.hiddenChildren}>
                {children}
            </View>

            {/* Shimmer overlay */}
            <MaskedView
                style={StyleSheet.absoluteFill}
                maskElement={maskElement}
            >
                {/* Base background */}
                <View style={baseBackgroundStyle} />

                {/* Animated shimmer */}
                {animate ? (
                    <AnimatedShimmerGradient
                        colors={resolvedShimmerColors}
                        shimmerWidthPercent={shimmerWidthPercent}
                        duration={duration}
                        containerWidthRef={containerWidthRef}
                        onRegisterWidthSink={registerWidthSink}
                    />
                ) : null}
            </MaskedView>
        </Animated.View>
    );
});

const styles = StyleSheet.create(() => ({
    maskContainer: {
        flex: 1,
        backgroundColor: 'transparent',
    },
    hiddenChildren: {
        opacity: 0,
    },
}));
