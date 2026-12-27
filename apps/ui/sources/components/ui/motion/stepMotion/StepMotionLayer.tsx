import * as React from 'react';
import { Animated, Easing, Platform, View, type LayoutChangeEvent, type StyleProp, type ViewStyle } from 'react-native';

import { restoreFocusToBestTarget, type FocusReturnTarget } from '@/keyboard/focusReturn';

import { motionTokens } from '../motionTokens';
import { findNativeStepAnchor } from './capturePressedElementHost';
import { findWebStepAnchor } from './capturePressedElement.web';
import { StepEntranceBodyContext } from './StepEntranceBody';
import { runStepMove, useStepMotionStage } from './StepMotionStage';
import { stepEntranceFrames } from './stepMotionChoreography';
import type { NativePressEvent, StepMotionLayerHandle } from './stepMotionTypes';
import { StepFocalContext } from './useStepFocal';

export type StepMotionLayerProps = React.PropsWithChildren<Readonly<{
    layerKey: string;
    stepKey?: string | number;
    active?: boolean;
    compact?: boolean;
    testID?: string;
    backTestID?: string;
    webChrome?: StepMotionLayerHandle['webChrome'];
    webAtmosphere?: StepMotionLayerHandle['webAtmosphere'];
    retainContent?: boolean;
    warmOnMount?: boolean;
    shareFocalWithParent?: boolean;
    style?: StyleProp<ViewStyle>;
    onLayout?: (event: LayoutChangeEvent) => void;
}>>;

export const FIRST_RUN_WORKFLOW_LAYER = 'workflow';
const MotionLayerContext = React.createContext<Readonly<{ active: boolean; firstRun: boolean }> | null>(null);

export function useFirstRunWorkflowMotion() {
    return React.useContext(MotionLayerContext)?.firstRun === true;
}

export function useFirstRunRouteMove() {
    const firstRun = useFirstRunWorkflowMotion();
    return React.useCallback(<T,>(commit: () => T): T => firstRun
        ? runStepMove({ layer: FIRST_RUN_WORKFLOW_LAYER, kind: 'step', commit })
        : commit(), [firstRun]);
}

function focusStepTarget(target: FocusReturnTarget, fallback?: FocusReturnTarget) {
    if (Platform.OS === 'web' && typeof HTMLElement !== 'undefined' && target instanceof HTMLElement && !target.hasAttribute('tabindex')) {
        target.tabIndex = -1;
    }
    restoreFocusToBestTarget({ current: target }, { current: fallback });
}

export function StepMotionLayer(props: StepMotionLayerProps) {
    const stage = useStepMotionStage();
    const parent = React.useContext(MotionLayerContext);
    const active = parent?.active !== false && props.active !== false;
    const firstRun = parent?.firstRun === true || props.layerKey === FIRST_RUN_WORKFLOW_LAYER;
    const scope = React.useMemo(() => ({ active, firstRun }), [active, firstRun]);
    const wasActive = React.useRef(active);
    const root = React.useRef<View>(null);
    const ownHeading = React.useRef<FocusReturnTarget>(null);
    const ownFocal = React.useRef<FocusReturnTarget>(null);
    const awaitingFocalFrom = React.useRef<HTMLElement | null>(null);
    const { layerKey, backTestID, compact = false, warmOnMount = true, webChrome, webAtmosphere } = props;
    const register = React.useCallback((kind: 'heading' | 'focal', target: FocusReturnTarget) => {
        (kind === 'heading' ? ownHeading : ownFocal).current = target;
        if (!target) return;
        if (Platform.OS !== 'web') {
            stage?.focalRegistered(layerKey);
            return;
        }
        const previous = awaitingFocalFrom.current;
        if (!previous) return;
        // A step that loads after the move gets focus on its heading first; its focal element may come later still.
        awaitingFocalFrom.current = kind === 'heading' && target instanceof HTMLElement ? target : null;
        if (previous.ownerDocument.activeElement === previous) focusStepTarget(target, previous);
    }, [layerKey, stage]);
    const ownFocals = React.useMemo(() => ({ heading: ownHeading, focal: ownFocal, awaitingFocalFrom, register }), [register]);
    const parentFocals = React.useContext(StepFocalContext);
    const focals = props.shareFocalWithParent && parentFocals ? parentFocals : ownFocals;
    const parentEntranceBody = React.useContext(StepEntranceBodyContext);
    const [fadeOpacity] = React.useState(() => new Animated.Value(1));
    const entrance = React.useMemo(() => {
        const clock = new Animated.Value(1);
        const interpolate = (outputRange: number[]) => clock.interpolate({ inputRange: stepEntranceFrames.map(frame => frame.progress), outputRange });
        return {
            clock,
            opacity: interpolate(stepEntranceFrames.map(frame => frame.opacity)),
            translateY: interpolate(stepEntranceFrames.map(frame => frame.translateY)),
            body: { targets: new Set<HTMLElement>(), opacity: interpolate(stepEntranceFrames.map(frame => frame.bodyOpacity)) },
        };
    }, []);
    const entranceBody = React.useMemo(() => props.shareFocalWithParent && parentEntranceBody ? {
        targets: [entrance.body.targets, ...parentEntranceBody.targets],
        opacity: Animated.multiply(entrance.body.opacity, parentEntranceBody.opacity),
    } : { targets: [entrance.body.targets], opacity: entrance.body.opacity }, [entrance.body, parentEntranceBody, props.shareFocalWithParent]);
    const webElement = React.useCallback((): HTMLElement | null => {
        if (Platform.OS === 'web' && typeof HTMLElement !== 'undefined' && root.current instanceof HTMLElement) return root.current;
        return null;
    }, []);
    const layer = React.useMemo<StepMotionLayerHandle>(() => ({
        key: layerKey,
        backTestID,
        compact,
        warmOnMount,
        webElement,
        webChrome,
        webAtmosphere,
        nativeElement: () => root.current,
        focal(returnTo) {
            const web = webElement();
            const preferred = returnTo ? web
                ? findWebStepAnchor(web, returnTo) ?? webChrome?.().map(region => findWebStepAnchor(region, returnTo)).find(Boolean)
                : findNativeStepAnchor(root.current, returnTo) : null;
            return preferred ?? focals.focal.current ?? focals.heading.current ?? web?.querySelector<HTMLElement>('[role="heading"], h1, h2');
        },
        focus(returnTo, allowLateFocal) {
            const web = webElement();
            const target = this.focal(returnTo);
            // A late focal takes over only while focus is still at the initial destination.
            focals.awaitingFocalFrom.current = allowLateFocal && web && !focals.focal.current
                ? (target instanceof HTMLElement ? target : web.ownerDocument.body)
                : null;
            if (target) focusStepTarget(target, returnTo ? this.focal() : undefined);
            return Boolean(target);
        },
        paintOpacity(values, durationMs, delayMs) {
            const web = webElement();
            if (web?.animate) {
                const animation = web.animate(values.map(opacity => ({ opacity })), { duration: durationMs, delay: delayMs, fill: 'both' });
                return () => animation.cancel();
            }
            const [first = 1] = values;
            if (first === 1) return () => {};
            // The view keeps this one value through the move: a value swapped out while the native driver still runs
            // leaves the step at the opacity it last drew.
            fadeOpacity.setValue(first);
            const animation = Animated.timing(fadeOpacity, {
                toValue: 1, duration: durationMs, delay: delayMs, useNativeDriver: true,
                easing: progress => (values[Math.round(progress * (values.length - 1))]! - first) / (1 - first),
            });
            animation.start();
            return () => {
                animation.stop();
                fadeOpacity.setValue(1);
            };
        },
        fadeIn(onSettled, rise, duration = motionTokens.stepMotion.noticeCrossFadeMs) {
            const web = webElement();
            if (web?.animate) {
                const frames = rise
                    ? stepEntranceFrames.map(({ opacity, translateY }) => ({ opacity, transform: `translateY(${translateY}px)` }))
                    : [{ opacity: 0 }, { opacity: 1 }];
                const animation = web.animate(frames, { duration });
                const bodyAnimations = rise ? [...entrance.body.targets].map(body =>
                    body.animate(stepEntranceFrames.map(({ bodyOpacity }) => ({ opacity: bodyOpacity })), { duration })) : [];
                animation.onfinish = onSettled;
                return () => {
                    animation.onfinish = null;
                    animation.cancel();
                    for (const body of bodyAnimations) body.cancel();
                };
            }
            const clock = rise ? entrance.clock : fadeOpacity;
            clock.setValue(0);
            const animation = Animated.timing(clock, { toValue: 1, duration, easing: rise ? Easing.linear : undefined, useNativeDriver: Platform.OS !== 'web' });
            animation.start(({ finished }) => { if (finished) onSettled(); });
            return () => {
                animation.stop();
                clock.setValue(1);
            };
        },
    }), [layerKey, backTestID, compact, entrance, fadeOpacity, focals, warmOnMount, webAtmosphere, webChrome, webElement]);
    React.useLayoutEffect(() => active ? stage?.attach(layer) : undefined, [active, stage, layer]);
    React.useLayoutEffect(() => {
        if (active) stage?.commit(layer, !wasActive.current);
        wasActive.current = active;
    }, [active, stage, layer, props.stepKey]);
    const onNativePress = React.useCallback((event: NativePressEvent) => {
        if (root.current) stage?.nativeTouch(event, root.current);
    }, [stage]);
    const onEntranceLayout = React.useCallback(() => {
        stage?.laidOut?.(layer);
    }, [layer, stage]);
    const surfaceStyle = React.useMemo(() => [props.style, { opacity: fadeOpacity }], [props.style, fadeOpacity]);
    const nativeEntranceStyle = React.useMemo(
        () => ({ flexGrow: 1, opacity: entrance.opacity, transform: [{ translateY: entrance.translateY }] }),
        [entrance.opacity, entrance.translateY],
    );
    const contentKey = props.retainContent ? undefined : props.stepKey;
    return (
        <Animated.View
            ref={root}
            collapsable={false}
            style={surfaceStyle}
            testID={props.testID}
            onLayout={props.onLayout}
            onTouchStart={Platform.OS !== 'web' ? onNativePress : undefined}
            // TalkBack and a hardware keyboard activate a control on Android without a touch.
            {...(Platform.OS === 'android' ? { onClickCapture: onNativePress } : {})}
        >
            <MotionLayerContext.Provider value={scope}>
                <StepFocalContext.Provider value={focals}>
                    <StepEntranceBodyContext.Provider value={entranceBody}>
                        {Platform.OS === 'web'
                            ? <React.Fragment key={contentKey}>{props.children}</React.Fragment>
                            : <Animated.View key={contentKey} style={nativeEntranceStyle}
                                onLayout={onEntranceLayout}>{props.children}</Animated.View>}
                    </StepEntranceBodyContext.Provider>
                </StepFocalContext.Provider>
            </MotionLayerContext.Provider>
        </Animated.View>
    );
}
