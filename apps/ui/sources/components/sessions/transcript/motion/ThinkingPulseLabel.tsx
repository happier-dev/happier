import * as React from 'react';
import { Animated, Easing, Platform } from 'react-native';

import { Text } from '@/components/ui/text/Text';

const AnimatedThinkingPulseLabel = React.memo(function AnimatedThinkingPulseLabel(props: {
    label: string;
    style?: any;
}) {
    const [opacity] = React.useState(() => new Animated.Value(1));

    React.useEffect(() => {
        if (typeof (Animated as any).loop !== 'function') return;

        const durationMs = 1800;
        const useNativeDriver = Platform.OS !== 'web';
        const animation = (Animated as any).loop(
            (Animated as any).sequence([
                Animated.timing(opacity, {
                    toValue: 0.60,
                    duration: durationMs,
                    easing: Easing.inOut(Easing.quad),
                    useNativeDriver,
                }),
                Animated.timing(opacity, {
                    toValue: 1,
                    duration: durationMs,
                    easing: Easing.inOut(Easing.quad),
                    useNativeDriver,
                }),
            ]),
        );
        animation.start();
        return () => {
            animation.stop?.();
            opacity.setValue?.(1);
        };
    }, [opacity]);

    const animatedStyle = React.useMemo(() => ({ opacity }), [opacity]);

    return (
        <Animated.View style={animatedStyle}>
            <Text style={props.style}>{props.label}</Text>
        </Animated.View>
    );
});

export const ThinkingPulseLabel = React.memo(function ThinkingPulseLabel(props: {
    label: string;
    enabled: boolean;
    style?: any;
}) {
    if (!props.enabled) {
        return <Text style={props.style}>{props.label}</Text>;
    }

    return <AnimatedThinkingPulseLabel label={props.label} style={props.style} />;
});
