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

export const ShimmerView = React.memo<ShimmerViewProps>(({
    children,
    shimmerColors,
    shimmerWidthPercent = 80,
    duration = 1500,
    style,
    animationEnabled,
}) => {
    const { theme } = useUnistyles();
    const shimmerTranslate = useSharedValue(0);
    const containerWidth = useSharedValue(0);
    const reducedMotion = useReducedMotionPreference();
    const animate = resolveShimmerAnimationEnabled({ reducedMotion, animationEnabled });
    const handleLayout = React.useCallback((event: LayoutChangeEvent) => {
        const nextWidth = event.nativeEvent.layout.width;
        if (containerWidth.value !== nextWidth) {
            containerWidth.value = nextWidth;
        }
    }, [containerWidth]);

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

    React.useEffect(() => {
        if (!animate) {
            cancelAnimation(shimmerTranslate);
            shimmerTranslate.value = 0;
            return;
        }
        shimmerTranslate.value = withRepeat(
            withTiming(1, {
                duration,
                easing: Easing.linear,
            }),
            -1,
            false
        );
        return () => cancelAnimation(shimmerTranslate);
    }, [animate, duration, shimmerTranslate]);

    const animatedStyle = useAnimatedStyle(() => {
        const width = containerWidth.value;
        const shimmerWidth = width * (shimmerWidthPercent / 100);
        const translateX = interpolate(
            shimmerTranslate.value,
            [0, 1],
            [-shimmerWidth, width]
        );
        return {
            transform: [{ translateX }],
        };
    }, [containerWidth, shimmerTranslate, shimmerWidthPercent]);

    const baseBackgroundStyle = React.useMemo(
        () => [StyleSheet.absoluteFillObject, { backgroundColor: resolvedShimmerColors[0] }],
        [resolvedShimmerColors],
    );

    return (
        <Animated.View onLayout={handleLayout} style={style}>
            {/* Render invisible children first to establish size */}
            <View style={styles.hiddenChildren}>
                {children}
            </View>
            
            {/* Shimmer overlay */}
            <MaskedView
                style={StyleSheet.absoluteFillObject}
                maskElement={
                    <View style={styles.maskContainer}>
                        {children}
                    </View>
                }
            >
                {/* Base background */}
                <View style={baseBackgroundStyle} />

                {/* Animated shimmer */}
                {animate ? (
                    <AnimatedLinearGradient
                        colors={resolvedShimmerColors}
                        start={SHIMMER_GRADIENT_START}
                        end={SHIMMER_GRADIENT_END}
                        style={[
                            StyleSheet.absoluteFillObject,
                            animatedStyle,
                        ]}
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
