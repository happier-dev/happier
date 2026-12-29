import * as React from 'react';
import { isHappierTextEntryTarget } from '@happier-dev/plugin-ui/presentation';
import { Animated, Platform, View, type StyleProp, type ViewProps, type ViewStyle } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { resolveTranscriptMotionConfig } from '@/components/sessions/transcript/motion/resolveTranscriptMotionConfig';
import { motionTokens } from '@/components/ui/motion/motionTokens';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import { useSetting } from '@/sync/domains/state/storage';
import { useVoiceReadAloudMessagePhase } from '@/components/voice/presence/useVoiceReadAloudMessagePhase';
import { t } from '@/text';
import { clearTranscriptMessageCursor } from '../messageCursor/transcriptMessageCursorStore';

import {
    TRANSCRIPT_JUMP_HIGHLIGHT_DURATION_MS,
    TRANSCRIPT_JUMP_HIGHLIGHT_FADE_MS,
    markTranscriptJumpHighlightPainted,
    useTranscriptJumpHighlight,
} from './transcriptJumpHighlightStore';

export const TRANSCRIPT_JUMP_HIGHLIGHT_TEST_ID = 'transcript-jump-highlight';

const TRANSCRIPT_JUMP_HIGHLIGHT_POP_MS = 260;
const TRANSCRIPT_JUMP_HIGHLIGHT_POP_SCALE = 1.012;

/**
 * Jump-landing attention treatment for the transcript element the user actually
 * jumped to — the user bubble, the agent block, the tool row — instead of the
 * full-width row that centres it (which washed the gutters too).
 *
 * Only the absolutely-positioned ring animates (opacity plus a short scale pop),
 * so the landing position cannot shift: this fires immediately after a jump lands
 * and any layout change would corrupt it. Keeping the animation inside the ring
 * also keeps every non-highlighted row free of animation state and preference
 * subscriptions. The ring inherits the element's own radius and paints behind its
 * content. An effective Off preset keeps the ring static for the full duration.
 *
 * Jump timing stays owned by `transcriptJumpHighlightStore`. Read-aloud uses
 * the same treatment without animation, for the speech owner's active row.
 */
export function TranscriptJumpAttention(props: Readonly<{
    sessionAddress: SessionAddress | null;
    routeMessageId?: string | null;
    seq?: number | null;
    filePath?: string | null;
    radius: number;
    style?: StyleProp<ViewStyle>;
    viewProps?: ViewProps;
    viewRef?: React.Ref<View>;
    /** This element's message holds the keyboard message cursor (#1031): it takes focus and keeps a static ring. */
    cursorFocused?: boolean;
    /** Content with no surface of its own (agent prose): the ring stands off it, so it never touches the text. */
    frameless?: boolean;
    children: React.ReactNode;
}>): React.ReactElement {
    const token = useTranscriptJumpHighlight({
        sessionAddress: props.sessionAddress,
        routeMessageId: props.routeMessageId ?? null,
        seq: props.seq ?? null,
        filePath: props.filePath ?? null,
    });
    const readAloud = useVoiceReadAloudMessagePhase(props.filePath ? null : props.sessionAddress, props.routeMessageId ?? null);
    const cursorFocused = props.cursorFocused === true;
    const ref = useMessageCursorFocus(cursorFocused, props.viewRef);
    const ringStyle = React.useMemo(
        () => [styles.ring, props.frameless ? styles.ringFrameless : null, { borderRadius: props.radius }],
        [props.frameless, props.radius]);
    return (
        <View {...(props.viewProps ?? null)} ref={ref} style={props.style}>
            {token !== null ? (
                <TranscriptJumpCue key={token} token={token} style={ringStyle} covered={readAloud !== 'idle'} />
            ) : null}
            {readAloud !== 'idle' ? (
                <View pointerEvents="none" accessible
                    accessibilityLabel={readAloud === 'preparing' ? t('voicePresence.readAloud.preparing') : t('voicePresence.readAloud.speaking')}
                    style={ringStyle}
                    testID="transcript-read-aloud-highlight" />
            ) : cursorFocused && token === null ? (
                <View pointerEvents="none" style={ringStyle} testID={TRANSCRIPT_MESSAGE_CURSOR_TEST_ID} />
            ) : null}
            {props.children}
        </View>
    );
}

export const TRANSCRIPT_MESSAGE_CURSOR_TEST_ID = 'transcript-message-cursor';

/**
 * The cursor's message holds real keyboard focus on web, so screen readers announce it and the keyboard owner
 * reads a non-editable target. Moving into a text field outside a dialog (clicking the composer) ends the cursor;
 * a dialog (the palette) returns focus here when it closes.
 */
function useMessageCursorFocus(focused: boolean, forwardedRef: React.Ref<View> | undefined): React.RefCallback<View> {
    const nodeRef = React.useRef<View | null>(null);
    const forwardedRefRef = React.useRef(forwardedRef);
    forwardedRefRef.current = forwardedRef;
    const ref = React.useCallback((node: View | null) => {
        nodeRef.current = node;
        const forwarded = forwardedRefRef.current;
        if (typeof forwarded === 'function') forwarded(node);
        else if (forwarded) (forwarded as React.MutableRefObject<View | null>).current = node;
    }, []);
    React.useEffect(() => {
        if (Platform.OS !== 'web' || !focused) return;
        const element = nodeRef.current as unknown as HTMLElement | null;
        if (!element || typeof element.focus !== 'function') return;
        element.setAttribute('tabindex', '-1');
        element.style.outline = 'none';
        element.focus({ preventScroll: true });
        const onBlur = (event: FocusEvent) => {
            const next = event.relatedTarget as Element | null;
            if (isHappierTextEntryTarget(next) && !next?.closest('[role="dialog"], [aria-modal="true"]')) clearTranscriptMessageCursor();
        };
        element.addEventListener('blur', onBlur);
        return () => {
            element.removeEventListener('blur', onBlur);
            element.removeAttribute('tabindex');
            element.style.outline = '';
        };
    }, [focused]);
    return ref;
}

function useJumpAttentionPaint(token: number, onPainted: (token: number) => void): void {
    // The cue's duration starts after the landing row commits.
    React.useEffect(() => {
        const frame = requestAnimationFrame(() => onPainted(token));
        return () => cancelAnimationFrame(frame);
    }, [onPainted, token]);
}

function TranscriptJumpCue(props: Readonly<{ token: number; style: StyleProp<ViewStyle>; covered: boolean }>) {
    // When speech supplies the visible feedback, it still consumes this landing.
    useJumpAttentionPaint(props.token, markTranscriptJumpHighlightPainted);
    const transcriptMotionPreset = useSetting('transcriptMotionPreset');
    const reducedMotionPreferred = useReducedMotionPreference();
    const motionDisabled = resolveTranscriptMotionConfig({ transcriptMotionPreset, reducedMotionPreferred }).preset === 'off';

    return props.covered ? null : (
        <AttentionRing style={props.style} testID={TRANSCRIPT_JUMP_HIGHLIGHT_TEST_ID} motionDisabled={motionDisabled} />
    );
}

/** The ring that marks a session-list landing, subject to system reduced motion. */
export const JumpAttentionRing = React.memo(function JumpAttentionRing(props: Readonly<{
    token: number;
    style: StyleProp<ViewStyle>;
    testID: string;
    onPainted: (token: number) => void;
}>) {
    useJumpAttentionPaint(props.token, props.onPainted);
    const motionDisabled = useReducedMotionPreference();

    return <AttentionRing style={props.style} testID={props.testID} motionDisabled={motionDisabled} />;
});

function AttentionRing(props: Readonly<{ style: StyleProp<ViewStyle>; testID: string; motionDisabled: boolean }>) {
    const { motionDisabled } = props;
    const opacityRef = React.useRef<Animated.Value | null>(null);
    const scaleRef = React.useRef<Animated.Value | null>(null);
    if (opacityRef.current == null) {
        opacityRef.current = new Animated.Value(1);
    }
    if (scaleRef.current == null) {
        scaleRef.current = new Animated.Value(1);
    }
    const opacity = opacityRef.current;
    const scale = scaleRef.current;

    React.useEffect(() => {
        if (motionDisabled) {
            opacity.setValue(1);
            scale.setValue(1);
            return;
        }
        const fade = Animated.timing(opacity, {
            toValue: 0,
            duration: TRANSCRIPT_JUMP_HIGHLIGHT_FADE_MS,
            delay: Math.max(0, TRANSCRIPT_JUMP_HIGHLIGHT_DURATION_MS - TRANSCRIPT_JUMP_HIGHLIGHT_FADE_MS),
            easing: motionTokens.easing.standard,
            useNativeDriver: Platform.OS !== 'web',
        });
        const halfPopMs = Math.round(TRANSCRIPT_JUMP_HIGHLIGHT_POP_MS / 2);
        const settle = Animated.timing(scale, {
            toValue: 1,
            duration: halfPopMs,
            easing: motionTokens.easing.standard,
            useNativeDriver: Platform.OS !== 'web',
        });
        const pop = Animated.timing(scale, {
            toValue: TRANSCRIPT_JUMP_HIGHLIGHT_POP_SCALE,
            duration: halfPopMs,
            easing: motionTokens.easing.standard,
            useNativeDriver: Platform.OS !== 'web',
        });
        fade.start();
        pop.start((result?: { finished?: boolean }) => {
            if (result?.finished !== false) settle.start();
        });
        return () => {
            fade.stop();
            pop.stop();
            settle.stop();
        };
    }, [opacity, motionDisabled, scale]);

    return (
        <Animated.View
            pointerEvents="none"
            style={[styles.ring, props.style, { opacity, transform: [{ scale }] }]}
            testID={props.testID}
        />
    );
}

const styles = StyleSheet.create((theme) => ({
    ring: {
        position: 'absolute',
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
        borderWidth: 1.5,
        borderColor: theme.colors.state.active.foreground,
        backgroundColor: theme.colors.state.active.background,
    },
    // Sideways only: the list row clips anything drawn above it.
    ringFrameless: {
        left: -theme.space.s8,
        right: -theme.space.s8,
    },
}));
