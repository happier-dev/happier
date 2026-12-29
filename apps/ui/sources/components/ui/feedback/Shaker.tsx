import * as React from 'react';
import { readReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
import { Animated, Platform, View, ViewProps } from 'react-native';

export type ShakeInstance = {
    shake: () => void;
}

export const Shaker = React.memo(React.forwardRef<ShakeInstance, ViewProps>((props, ref) => {
    const { style, ...rest } = props;
    const baseRef = React.useRef<View>(null);
    const [shakeValue] = React.useState(() => new Animated.Value(0));
    const activeAnimationRef = React.useRef<Animated.CompositeAnimation | null>(null);
    React.useEffect(() => () => {
        activeAnimationRef.current?.stop();
        activeAnimationRef.current = null;
    }, []);
    React.useImperativeHandle(ref, () => ({
        shake: () => {
            if (readReducedMotionPreference()) return;
            activeAnimationRef.current?.stop();
            const offsets = shakeKeyframes();
            const duration = 300;
            const animations: Animated.CompositeAnimation[] = [];
            for (let i = 0; i < offsets.length; i++) {
                animations.push(Animated.timing(shakeValue, {
                    toValue: offsets[i],
                    duration: duration / offsets.length,
                    useNativeDriver: Platform.OS !== 'web'
                }));
            }
            const animation = Animated.sequence(animations);
            activeAnimationRef.current = animation;
            animation.start();
        }
    }), [shakeValue]);
    const shakeStyle = React.useMemo(
        () => [{ transform: [{ translateX: shakeValue }] }, style],
        [shakeValue, style],
    );
    return (
        <Animated.View ref={baseRef} style={shakeStyle} {...rest} />
    );
}));

function shakeKeyframes(amplitude: number = 3.0, count: number = 4, decay: boolean = false) {
    let keyframes: number[] = [];
    keyframes.push(0);
    for (let i = 0; i < count; i++) {
        let sign = (i % 2 == 0) ? 1.0 : -1.0;
        let multiplier = decay ? (1.0 / (i + 1)) : 1.0;
        keyframes.push(amplitude * sign * multiplier);
    }
    keyframes.push(0);
    return keyframes;
}
