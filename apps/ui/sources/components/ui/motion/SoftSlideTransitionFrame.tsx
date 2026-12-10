import * as React from 'react';
import { Animated, Platform, View, type StyleProp, type ViewStyle } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { getBlurViewComponent } from '@/components/ui/glass/blurMaterial';

import type { StepTransitionDirection } from '@/components/ui/motion/resolveStepTransitionDirection';
import {
    slideTransitionTokens,
    type SlideTransitionRole,
    type SlideTransitionRoleTokens,
} from '@/components/ui/motion/slideTransitionTokens';

type SoftSlideTransitionLayer = Readonly<{
    children: React.ReactNode;
    direction: StepTransitionDirection;
    key: string | number;
}>;

type SoftSlideLayers = Readonly<{
    current: SoftSlideTransitionLayer;
    exit: SoftSlideTransitionLayer | null;
}>;

type StoredSoftSlideState = Readonly<{
    currentKey: string | number;
    currentDirection: StepTransitionDirection;
    exit: SoftSlideTransitionLayer | null;
}>;

/** Keep keyed slide wrappers in the same sibling list while their visual role changes. */
function useSoftSlideLayers(props: SoftSlideTransitionFrameProps) {
    const [stored, setStored] = React.useState<StoredSoftSlideState>(() => ({
        currentKey: props.transitionKey,
        currentDirection: props.direction,
        exit: null,
    }));
    const latestCurrentChildrenRef = React.useRef<React.ReactNode>(props.children);
    let state = stored;
    if (stored.currentKey !== props.transitionKey) {
        state = {
            currentKey: props.transitionKey,
            currentDirection: props.direction,
            exit: {
                key: stored.currentKey,
                children: latestCurrentChildrenRef.current,
                direction: props.direction,
            },
        };
        setStored(state);
    } else {
        latestCurrentChildrenRef.current = props.children;
    }
    const layers: SoftSlideLayers = {
        current: {
            key: state.currentKey,
            children: props.children,
            direction: state.currentDirection,
        },
        exit: state.exit,
    };
    const completeExit = React.useCallback((currentKey: string | number) => {
        setStored((previous) => previous.currentKey === currentKey && previous.exit
            ? { ...previous, exit: null }
            : previous);
    }, []);
    return { layers, completeExit };
}

function layerReactKey(key: string | number): string {
    return `${typeof key}:${key}`;
}

export type SoftSlideTransitionFrameProps = Readonly<{
    children: React.ReactNode;
    contentStyle?: StyleProp<ViewStyle>;
    direction: StepTransitionDirection;
    reducedMotion: boolean;
    reducedMotionDurationMs?: number;
    style?: StyleProp<ViewStyle>;
    testID?: string;
    transitionKey: string | number;
    /** Defaults to `'signature'`; `StepTransitionFrame` owns the `'routine'` step body. */
    preset?: SlideTransitionRole;
    /**
     * Views that stay mounted, hidden, while they are neither current nor leaving (a sheet's own view
     * under a view pushed inside it). A retained view slides out and back in without a remount.
     */
    retainedLayers?: ReadonlyArray<SoftSlideRetainedLayer>;
}>;

export type SoftSlideRetainedLayer = Readonly<{ key: string | number; children: React.ReactNode }>;

/** The retained layers that are neither current nor leaving: mounted, hidden, out of the accessibility tree. */
function renderRetainedLayers(
    props: SoftSlideTransitionFrameProps,
    layers: SoftSlideLayers,
    LayerView: React.ElementType,
): React.ReactElement[] {
    return (props.retainedLayers ?? []).filter((layer) => layer.key !== layers.current.key && layer.key !== layers.exit?.key)
        .map((layer) => (
            <LayerView
                key={layerReactKey(layer.key)}
                pointerEvents="none"
                aria-hidden={true}
                accessibilityElementsHidden={true}
                importantForAccessibility="no-hide-descendants"
                style={RETAINED_LAYER_HIDDEN}
            >
                {layer.children}
            </LayerView>
        ));
}

const RETAINED_LAYER_HIDDEN = { display: 'none' } as const;

/** A leaving layer shows its last children, unless it is retained: a retained view stays live while it leaves. */
function exitChildren(props: SoftSlideTransitionFrameProps, exitLayer: SoftSlideTransitionLayer): React.ReactNode {
    const retained = props.retainedLayers?.find((layer) => layer.key === exitLayer.key);
    return retained ? retained.children : exitLayer.children;
}

const USE_NATIVE_DRIVER = Platform.OS !== 'web';

type WebSlidePhase = 'idle' | 'prepare' | 'animate';

const stylesheet = StyleSheet.create({
    container: {
        width: '100%',
        overflow: 'hidden',
        position: 'relative',
    },
    currentLayer: {
        width: '100%',
    },
    exitLayer: {
        ...StyleSheet.absoluteFill,
        zIndex: 1,
    },
    blurFill: {
        ...StyleSheet.absoluteFill,
    },
});

function enterOffset(direction: StepTransitionDirection, translatePx: number): number {
    if (direction === 'forward') return translatePx;
    if (direction === 'backward') return -translatePx;
    return 0;
}

function exitOffset(direction: StepTransitionDirection, translatePx: number): number {
    if (direction === 'forward') return -translatePx;
    if (direction === 'backward') return translatePx;
    return 0;
}

function cssTransitionStyle(
    durationMs: number,
    roleTokens: SlideTransitionRoleTokens,
): StyleProp<ViewStyle> {
    return {
        transitionDelay: '0ms',
        transitionDuration: `${durationMs}ms`,
        transitionProperty: 'opacity, transform, filter',
        transitionTimingFunction: roleTokens.timed.easingCss,
        willChange: 'opacity, transform, filter',
    } as unknown as StyleProp<ViewStyle>;
}

function timedDurationMs(props: SoftSlideTransitionFrameProps, role: SlideTransitionRoleTokens, phase: 'enter' | 'exit') {
    return props.reducedMotion ? props.reducedMotionDurationMs ?? role.reducedMotionDurationMs : role.timed.durationMs[phase];
}

export function SoftSlideTransitionFrame(props: SoftSlideTransitionFrameProps) {
    if (Platform.OS === 'web') {
        return <WebSoftSlideTransitionFrame {...props} />;
    }
    return <NativeSoftSlideTransitionFrame {...props} />;
}

function WebSoftSlideTransitionFrame(props: SoftSlideTransitionFrameProps) {
    const styles = stylesheet;
    const roleTokens = slideTransitionTokens[props.preset ?? 'signature'];
    const transitionTokens = roleTokens.timed;
    const enterMs = timedDurationMs(props, roleTokens, 'enter');
    const exitMs = timedDurationMs(props, roleTokens, 'exit');
    const lastKeyRef = React.useRef(props.transitionKey);
    const { layers, completeExit } = useSoftSlideLayers(props);
    const cancelPending = React.useRef<(() => void) | undefined>(undefined);
    const [phase, setPhase] = React.useState<WebSlidePhase>('idle');
    const exitLayer = layers.exit;

    React.useLayoutEffect(() => () => cancelPending.current?.(), []);

    React.useLayoutEffect(() => {
        if (lastKeyRef.current === props.transitionKey) {
            return;
        }
        lastKeyRef.current = props.transitionKey;

        cancelPending.current?.();
        setPhase('prepare');

        const animate = () => {
            setPhase('animate');
            const timeout = setTimeout(() => {
                cancelPending.current = undefined;
                completeExit(props.transitionKey);
                setPhase('idle');
            }, enterMs);
            cancelPending.current = () => clearTimeout(timeout);
        };

        if (typeof requestAnimationFrame === 'function' && typeof cancelAnimationFrame === 'function') {
            let frame = requestAnimationFrame(() => {
                frame = requestAnimationFrame(animate);
            });
            cancelPending.current = () => cancelAnimationFrame(frame);
        } else {
            const timeout = setTimeout(animate, 16);
            cancelPending.current = () => clearTimeout(timeout);
        }
    }, [completeExit, enterMs, props.transitionKey]);

    const currentOffset = !props.reducedMotion && phase === 'prepare'
        ? enterOffset(props.direction, transitionTokens.translatePx)
        : 0;
    const exitOffsetX = !props.reducedMotion && exitLayer && phase === 'animate'
        ? exitOffset(exitLayer.direction, transitionTokens.translatePx)
        : 0;
    const currentBlur = !props.reducedMotion && phase === 'prepare' ? transitionTokens.blurPx : 0;
    const exitBlur = !props.reducedMotion && exitLayer && phase === 'animate' ? transitionTokens.blurPx : 0;
    const currentOpacity = phase === 'prepare' ? 0 : 1;
    const exitOpacity = exitLayer && phase === 'animate' ? 0 : 1;

    return (
        <View style={[styles.container, props.style]} testID={props.testID}>
            {/* One flat keyed list: a layer moving between current, leaving and retained keeps its mount. */}
            {[exitLayer ? (
                <View
                    key={layerReactKey(exitLayer.key)}
                    pointerEvents="none"
                    aria-hidden={true}
                    accessibilityElementsHidden={true}
                    importantForAccessibility="no-hide-descendants"
                    style={[
                        styles.exitLayer,
                        cssTransitionStyle(exitMs, roleTokens),
                        {
                            opacity: exitOpacity,
                            filter: `blur(${exitBlur}px)`,
                            transform: [{ translateX: exitOffsetX }],
                        } as unknown as ViewStyle,
                    ]}
                    testID={props.testID ? `${props.testID}-exit-layer` : undefined}
                >
                    {exitChildren(props, exitLayer)}
                </View>
            ) : null,
            <View
                key={layerReactKey(layers.current.key)}
                style={[
                    styles.currentLayer,
                    props.contentStyle,
                    cssTransitionStyle(enterMs, roleTokens),
                    {
                        opacity: currentOpacity,
                        filter: `blur(${currentBlur}px)`,
                        transform: [{ translateX: currentOffset }],
                    } as unknown as ViewStyle,
                ]}
                testID={props.testID ? `${props.testID}-current-layer` : undefined}
            >
                {layers.current.children}
            </View>,
            ...renderRetainedLayers(props, layers, View)]}
        </View>
    );
}

function NativeSlideBlurOverlay(props: Readonly<{
    intensity: number;
    opacity: Animated.AnimatedInterpolation<string | number>;
}>): React.ReactElement | null {
    const styles = stylesheet;
    const NativeBlurView = getBlurViewComponent();
    if (!NativeBlurView) return null;

    return (
        <Animated.View
            pointerEvents="none"
            style={[styles.blurFill, { opacity: props.opacity }]}
        >
            <NativeBlurView
                intensity={props.intensity}
                style={styles.blurFill}
                tint="default"
            />
        </Animated.View>
    );
}

function NativeSoftSlideTransitionFrame(props: SoftSlideTransitionFrameProps) {
    const styles = stylesheet;
    const roleTokens = slideTransitionTokens[props.preset ?? 'signature'];
    const transitionTokens = roleTokens.timed;
    const enterMs = timedDurationMs(props, roleTokens, 'enter');
    const exitMs = timedDurationMs(props, roleTokens, 'exit');
    const [enterProgress] = React.useState(() => new Animated.Value(1));
    const [exitProgress] = React.useState(() => new Animated.Value(0));
    const lastKeyRef = React.useRef(props.transitionKey);
    const { layers, completeExit } = useSoftSlideLayers(props);
    const transitionRunRef = React.useRef(0);
    const timeoutRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
    const activeAnimationRef = React.useRef<Animated.CompositeAnimation | null>(null);
    const exitLayer = layers.exit;

    React.useEffect(() => {
        return () => {
            if (timeoutRef.current) {
                clearTimeout(timeoutRef.current);
                timeoutRef.current = null;
            }
            activeAnimationRef.current?.stop();
            activeAnimationRef.current = null;
        };
    }, []);

    React.useLayoutEffect(() => {
        if (lastKeyRef.current === props.transitionKey) {
            return;
        }
        lastKeyRef.current = props.transitionKey;

        if (timeoutRef.current) {
            clearTimeout(timeoutRef.current);
            timeoutRef.current = null;
        }

        enterProgress.setValue(0);
        exitProgress.setValue(0);
        transitionRunRef.current += 1;
        const transitionRun = transitionRunRef.current;

        activeAnimationRef.current?.stop();
        const animation = Animated.parallel([
            Animated.timing(enterProgress, {
                toValue: 1,
                duration: enterMs,
                easing: transitionTokens.easing,
                useNativeDriver: USE_NATIVE_DRIVER,
            }),
            Animated.timing(exitProgress, {
                toValue: 1,
                duration: exitMs,
                easing: transitionTokens.easingExit,
                useNativeDriver: USE_NATIVE_DRIVER,
            }),
        ]);
        activeAnimationRef.current = animation;
        animation.start();

        timeoutRef.current = setTimeout(() => {
            timeoutRef.current = null;
            if (transitionRun === transitionRunRef.current) {
                completeExit(props.transitionKey);
            }
        }, enterMs);
    }, [
        enterProgress,
        exitProgress,
        completeExit,
        enterMs,
        exitMs,
        props.transitionKey,
        transitionTokens,
    ]);

    const enterStartX = props.reducedMotion ? 0 : enterOffset(props.direction, transitionTokens.translatePx);
    const enterTranslateX = React.useMemo(
        () => enterProgress.interpolate({
            inputRange: [0, 1],
            outputRange: [enterStartX, 0],
        }),
        [enterProgress, enterStartX],
    );
    const enterBlurEnabled = !props.reducedMotion && transitionTokens.nativeBlurIntensity !== 0;
    const enterBlurOpacity = React.useMemo(
        () => (enterBlurEnabled
            ? enterProgress.interpolate({
                inputRange: [0, 1],
                outputRange: [1, 0],
            })
            : null),
        [enterBlurEnabled, enterProgress],
    );
    const exitDirection = exitLayer?.direction ?? null;
    const exitEndX = exitDirection === null || props.reducedMotion
        ? 0
        : exitOffset(exitDirection, transitionTokens.translatePx);
    const exitTranslateX = React.useMemo(
        () => (exitDirection !== null
            ? exitProgress.interpolate({
                inputRange: [0, 1],
                outputRange: [0, exitEndX],
            })
            : null),
        [exitDirection, exitEndX, exitProgress],
    );
    const exitOpacity = React.useMemo(
        () => (exitDirection !== null
            ? exitProgress.interpolate({
                inputRange: [0, 1],
                outputRange: [1, 0],
            })
            : null),
        [exitDirection, exitProgress],
    );
    const exitBlurOpacity = React.useMemo(
        () => (exitDirection !== null && enterBlurEnabled
            ? exitProgress.interpolate({
                inputRange: [0, 1],
                outputRange: [0, 1],
            })
            : null),
        [enterBlurEnabled, exitDirection, exitProgress],
    );
    const currentAnimatedStyle = React.useMemo(
        () => ({
            opacity: enterProgress,
            transform: [{ translateX: enterTranslateX }],
        }),
        [enterProgress, enterTranslateX],
    );
    const exitAnimatedStyle = React.useMemo(
        () => (exitOpacity !== null && exitTranslateX !== null
            ? {
                opacity: exitOpacity,
                transform: [{ translateX: exitTranslateX }],
            }
            : null),
        [exitOpacity, exitTranslateX],
    );

    return (
        <View style={[styles.container, props.style]} testID={props.testID}>
            {/* One flat keyed list: a layer moving between current, leaving and retained keeps its mount. */}
            {[exitLayer ? (
                <Animated.View
                    key={layerReactKey(exitLayer.key)}
                    pointerEvents="none"
                    aria-hidden={true}
                    accessibilityElementsHidden={true}
                    importantForAccessibility="no-hide-descendants"
                    style={[
                        styles.exitLayer,
                        exitAnimatedStyle,
                    ]}
                    testID={props.testID ? `${props.testID}-exit-layer` : undefined}
                >
                    {exitChildren(props, exitLayer)}
                    {exitBlurOpacity === null ? null : (
                        <NativeSlideBlurOverlay
                            intensity={transitionTokens.nativeBlurIntensity}
                            opacity={exitBlurOpacity}
                        />
                    )}
                </Animated.View>
            ) : null,
            <Animated.View
                key={layerReactKey(layers.current.key)}
                style={[
                    styles.currentLayer,
                    props.contentStyle,
                    currentAnimatedStyle,
                ]}
                testID={props.testID ? `${props.testID}-current-layer` : undefined}
            >
                {layers.current.children}
                {enterBlurOpacity === null ? null : (
                    <NativeSlideBlurOverlay
                        intensity={transitionTokens.nativeBlurIntensity}
                        opacity={enterBlurOpacity}
                    />
                )}
            </Animated.View>,
            ...renderRetainedLayers(props, layers, Animated.View)]}
        </View>
    );
}
