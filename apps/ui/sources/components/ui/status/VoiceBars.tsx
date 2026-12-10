import React, { useEffect, useMemo, useRef, useState } from 'react';
import { View, Animated } from 'react-native';

interface VoiceBarsProps {
    isActive: boolean;
    color?: string;
    size?: 'small' | 'medium';
}

export const VoiceBars: React.FC<VoiceBarsProps> = React.memo(({
    isActive,
    color = '#fff',
    size = 'small',
}) => {
    const [bar1] = useState(() => new Animated.Value(0.3));
    const [bar2] = useState(() => new Animated.Value(isActive ? 0.5 : 0.3));
    const [bar3] = useState(() => new Animated.Value(isActive ? 0.4 : 0.3));
    const wasActiveRef = useRef(isActive);

    useEffect(() => {
        if (isActive) {
            wasActiveRef.current = true;
            const animate = (bar: Animated.Value, duration: number, delay: number = 0) => {
                const loop = Animated.loop(
                    Animated.sequence([
                        Animated.delay(delay),
                        Animated.timing(bar, {
                            toValue: 1,
                            duration,
                            useNativeDriver: true,
                        }),
                        Animated.timing(bar, {
                            toValue: 0.3,
                            duration,
                            useNativeDriver: true,
                        }),
                    ]),
                );
                loop.start();
                return loop;
            };

            const loops = [
                animate(bar1, 300, 0),
                animate(bar2, 350, 100),
                animate(bar3, 400, 200),
            ];
            return () => {
                for (const loop of loops) {
                    loop.stop();
                }
            };
        }

        if (!wasActiveRef.current) {
            return;
        }
        wasActiveRef.current = false;

        const reset = Animated.parallel([
            Animated.timing(bar1, { toValue: 0.3, duration: 200, useNativeDriver: true }),
            Animated.timing(bar2, { toValue: 0.3, duration: 200, useNativeDriver: true }),
            Animated.timing(bar3, { toValue: 0.3, duration: 200, useNativeDriver: true }),
        ]);
        reset.start();
        return () => {
            reset.stop();
        };
    }, [isActive, bar1, bar2, bar3]);

    const barWidth = size === 'small' ? 2 : 3;
    const barHeight = size === 'small' ? 12 : 16;
    const gap = size === 'small' ? 1.5 : 2;

    const containerStyle = useMemo(() => ({
        flexDirection: 'row' as const,
        alignItems: 'center' as const,
        gap,
        height: barHeight,
    }), [barHeight, gap]);

    const barStyles = useMemo(() => {
        const base = {
            width: barWidth,
            height: barHeight,
            backgroundColor: color,
            borderRadius: barWidth,
            overflow: 'hidden' as const,
        };
        return [
            { ...base, transform: [{ scaleY: bar1 }] },
            { ...base, transform: [{ scaleY: bar2 }] },
            { ...base, transform: [{ scaleY: bar3 }] },
        ] as const;
    }, [bar1, bar2, bar3, barHeight, barWidth, color]);

    return (
        <View style={containerStyle}>
            <Animated.View style={barStyles[0]} />
            <Animated.View style={barStyles[1]} />
            <Animated.View style={barStyles[2]} />
        </View>
    );
});