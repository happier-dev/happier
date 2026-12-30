import * as React from 'react';
import { Animated } from 'react-native';

import { motionTokens } from '@/components/ui/motion/motionTokens';
import { useTranscriptRowLayoutMutation } from '@/components/sessions/transcript/measurement/TranscriptRowLayoutMutationContext';

import { useTranscriptMotion } from './TranscriptMotionContext';

const COLLAPSED_IDLE_STYLE = {
    overflow: 'hidden' as const,
    maxHeight: 0,
    opacity: 0,
};

// Not clipped, so that what stands in it can stay in view while the chat scrolls (a waiting plan's answers).
const EXPANDED_IDLE_STYLE = {
    overflow: 'visible' as const,
    maxHeight: undefined,
    opacity: 1,
};

type CollapsibleAnimationNodes = Readonly<{
    progress: Animated.Value;
    cappedStyle: Readonly<{
        overflow: 'hidden';
        maxHeight: ReturnType<Animated.Value['interpolate']>;
        opacity: ReturnType<Animated.Value['interpolate']>;
        transform: readonly [Readonly<{ translateY: ReturnType<Animated.Value['interpolate']> }>];
    }>;
    uncappedStyle: Readonly<{
        overflow: 'hidden';
        maxHeight: undefined;
        opacity: ReturnType<Animated.Value['interpolate']>;
        transform: readonly [Readonly<{ translateY: ReturnType<Animated.Value['interpolate']> }>];
    }>;
}>;

function createCollapsibleAnimationNodes(initialValue: number): CollapsibleAnimationNodes {
    const progress = new Animated.Value(initialValue);
    const maxHeight = progress.interpolate({ inputRange: [0, 1], outputRange: [0, 10_000] });
    const opacity = progress.interpolate({ inputRange: [0, 0.3, 1], outputRange: [0, 0.6, 1] });
    const translateY = progress.interpolate({ inputRange: [0, 1], outputRange: [-2, 0] });
    const transform = [{ translateY }] as const;
    return {
        progress,
        cappedStyle: { overflow: 'hidden', maxHeight, opacity, transform },
        uncappedStyle: { overflow: 'hidden', maxHeight: undefined, opacity, transform },
    };
}

export const TranscriptCollapsible = React.memo(function TranscriptCollapsible(props: {
    id: string;
    createdAt: number;
    expanded: boolean;
    children: React.ReactNode;
}) {
    const runtime = useTranscriptMotion();
    const notifyRowLayoutMutation = useTranscriptRowLayoutMutation();

    // Lazily allocate Animated.Value and its 3 interpolations only when an expand/collapse
    // animation actually runs; mounted/scrolled idle rows share static styles with zero Animated churn.
    const animationNodesRef = React.useRef<CollapsibleAnimationNodes | null>(null);
    const [shouldRenderChildren, setShouldRenderChildren] = React.useState<boolean>(props.expanded);
    // The height cap exists only for the expand/collapse animation; settled open content is never clipped.
    const [heightCapped, setHeightCapped] = React.useState<boolean>(!props.expanded);
    const [isAnimating, setIsAnimating] = React.useState<boolean>(false);
    const activeAnimationRef = React.useRef<Animated.CompositeAnimation | null>(null);
    const didMountRef = React.useRef(false);
    const shouldAnimateLastToggleRef = React.useRef(false);
    const latestRuntimeRef = React.useRef(runtime);
    const latestNotifyRowLayoutMutationRef = React.useRef(notifyRowLayoutMutation);
    const latestCreatedAtRef = React.useRef(props.createdAt);
    const latestIdRef = React.useRef(props.id);

    const animateEnabled =
        runtime?.config.preset !== 'off' &&
        runtime?.config.animateToolExpandCollapseEnabled === true;
    const latestAnimateEnabledRef = React.useRef(animateEnabled);

    latestRuntimeRef.current = runtime;
    latestNotifyRowLayoutMutationRef.current = notifyRowLayoutMutation;
    latestAnimateEnabledRef.current = animateEnabled;
    latestCreatedAtRef.current = props.createdAt;
    latestIdRef.current = props.id;

    React.useEffect(() => () => {
        activeAnimationRef.current?.stop?.();
        activeAnimationRef.current = null;
    }, []);

    React.useLayoutEffect(() => {
        if (!didMountRef.current) {
            didMountRef.current = true;
            return;
        }

        const currentRuntime = latestRuntimeRef.current;
        const currentAnimateEnabled = latestAnimateEnabledRef.current;
        const notifyCurrentRowLayoutMutation = latestNotifyRowLayoutMutationRef.current;
        const currentId = latestIdRef.current;

        const ensureAnimationNodes = (initialValue: number): CollapsibleAnimationNodes => {
            if (animationNodesRef.current === null) {
                animationNodesRef.current = createCollapsibleAnimationNodes(initialValue);
            }
            return animationNodesRef.current;
        };

        activeAnimationRef.current?.stop?.();
        activeAnimationRef.current = null;

        if (!currentRuntime || !currentAnimateEnabled) {
            shouldAnimateLastToggleRef.current = false;
            setIsAnimating(false);
            if (props.expanded) {
                notifyCurrentRowLayoutMutation({ reason: 'expand', sourceId: currentId });
                setShouldRenderChildren(true);
                animationNodesRef.current?.progress.setValue(1);
                setHeightCapped(false);
            } else {
                notifyCurrentRowLayoutMutation({ reason: 'collapse', sourceId: currentId });
                setHeightCapped(true);
                animationNodesRef.current?.progress.setValue(0);
                setShouldRenderChildren(false);
            }
            return;
        }

        const duration =
            currentRuntime.config.preset === 'full'
                ? motionTokens.durationMs.base
                : motionTokens.durationMs.fast;

        if (props.expanded) {
            notifyCurrentRowLayoutMutation({ reason: 'expand', sourceId: currentId });
            setShouldRenderChildren(true);
            const shouldAnimate =
                currentRuntime.config.animateToolExpandCollapseFreshOnly === true
                    ? currentRuntime.gate.consumeFreshness({
                        id: `expandCollapse:${currentId}`,
                        createdAt: latestCreatedAtRef.current,
                    })
                    : true;
            shouldAnimateLastToggleRef.current = shouldAnimate;
            if (!shouldAnimate) {
                animationNodesRef.current?.progress.setValue(1);
                setHeightCapped(false);
                setIsAnimating(false);
                return;
            }
            const nodes = ensureAnimationNodes(0);
            setHeightCapped(true);
            setIsAnimating(true);
            const animation = Animated.timing(nodes.progress, {
                toValue: 1,
                duration,
                easing: motionTokens.easing.standard,
                useNativeDriver: false,
            });
            activeAnimationRef.current = animation;
            animation.start(({ finished }) => {
                if (activeAnimationRef.current === animation) {
                    activeAnimationRef.current = null;
                }
                if (finished) {
                    setHeightCapped(false);
                    setIsAnimating(false);
                }
            });
            return;
        }

        const shouldAnimate = shouldAnimateLastToggleRef.current === true;
        shouldAnimateLastToggleRef.current = false;
        setHeightCapped(true);
        if (!shouldAnimate) {
            notifyCurrentRowLayoutMutation({ reason: 'collapse', sourceId: currentId });
            animationNodesRef.current?.progress.setValue(0);
            setShouldRenderChildren(false);
            setIsAnimating(false);
            return;
        }

        const nodes = ensureAnimationNodes(1);
        setIsAnimating(true);
        notifyCurrentRowLayoutMutation({ reason: 'collapse', sourceId: currentId });
        const animation = Animated.timing(nodes.progress, {
            toValue: 0,
            duration,
            easing: motionTokens.easing.standard,
            useNativeDriver: false,
        });
        activeAnimationRef.current = animation;
        animation.start(({ finished }) => {
            if (activeAnimationRef.current === animation) {
                activeAnimationRef.current = null;
            }
            if (finished) {
                setShouldRenderChildren(false);
                setIsAnimating(false);
            }
        });
    }, [props.expanded]);

    const animatedNodes = isAnimating ? animationNodesRef.current : null;
    const containerStyle = animatedNodes !== null
        ? (heightCapped ? animatedNodes.cappedStyle : animatedNodes.uncappedStyle)
        : (heightCapped ? COLLAPSED_IDLE_STYLE : EXPANDED_IDLE_STYLE);

    return (
        <Animated.View
            style={containerStyle}
            pointerEvents={props.expanded ? 'auto' : 'none'}
        >
            {shouldRenderChildren ? props.children : null}
        </Animated.View>
    );
});
