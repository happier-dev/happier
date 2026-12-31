import * as React from 'react';
import { SessionReviewSuggestion } from '@/components/reviews/habit/SessionReviewSuggestion';
import { Animated, View } from 'react-native';
import { ComposerKeyboardScrollInset } from '@/components/sessions/keyboardAvoidance/ComposerKeyboardScrollInset';
import { TRANSCRIPT_TOP_GUTTER_PX } from '@/components/sessions/transcript/_constants';
import { useTranscriptFindClearance } from '@/components/sessions/transcript/find/TranscriptFindContext';
import { motionTokens } from '@/components/ui/motion/motionTokens';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
import { SessionGoalCard, SessionGoalOpeningLine } from '@/components/sessions/workState/SessionGoalInConversation';
import { BotSetupInConversation } from '@/components/sessions/bots/templates/BotSetupInConversation';
import { BotConversationOpening } from '@/components/sessions/bots/BotConversationOpening';
import { TranscriptSessionActivityLine } from './TranscriptSessionActivityLine';
import { SessionReportsChip } from './SessionReportsChip';
import { SessionTaskOpeningLine } from '@/components/sessions/work/SessionTaskOpeningLine';
import { SessionWorkHappenedCard } from '@/components/sessions/work/SessionWorkHappened';
import { ProjectSetupSessionReturn } from '@/components/projects/projectSetup/ProjectSetupReturn';
import { ProjectSetupSessionReviews } from '@/components/projects/projectSetup/ProjectSetupSessionReview';

export const ListHeader = React.memo((props: Readonly<{
    /** The conversation whose first message stands right below; null while older messages can still come. */
    startOf?: Readonly<{ sessionId: string; serverId: string | null }> | null;
}>) => {
    // While the inline Find capsule floats over the transcript, the first row starts below it. The band
    // opens and closes with the capsule (its overlay popover timing), not as a jump; at once under
    // reduced motion (a height cannot cross-fade).
    const findClearance = useTranscriptFindClearance();
    const target = Math.max(TRANSCRIPT_TOP_GUTTER_PX, findClearance);
    const reducedMotion = useReducedMotionPreference();
    const [height] = React.useState(() => new Animated.Value(target));
    const previous = React.useRef(target);
    React.useLayoutEffect(() => {
        if (previous.current === target) return;
        const opening = target > previous.current;
        previous.current = target;
        if (reducedMotion) { height.setValue(target); return; }
        const animation = Animated.timing(height, {
            toValue: target,
            duration: opening ? motionTokens.overlay.popover.enterMs : motionTokens.overlay.popover.exitMs,
            easing: motionTokens.easing.standard,
            useNativeDriver: false,
        });
        animation.start();
        return () => animation.stop();
    }, [height, reducedMotion, target]);
    const gutterStyle = React.useMemo(() => ({ height }), [height]);
    return (
        <View>
            <Animated.View testID="transcript-top-gutter" style={gutterStyle} />
            {props.startOf ? <BotConversationOpening {...props.startOf} /> : null}
            {props.startOf ? <SessionGoalOpeningLine {...props.startOf} /> : null}
            {props.startOf ? <SessionTaskOpeningLine sessionId={props.startOf.sessionId} /> : null}
        </View>
    );
});

export const ChatListFooterWithKeyboardInset = React.memo((props: {
    sessionId: string;
    serverId?: string | null;
    showToolCalls?: boolean;
    onComposerInsetHeightChange?: (height: number) => void;
}) => {
    return (
        <View>
            {/* What a new Bot still needs, one thing at a time (lab agents-at-work, story 5). */}
            <BotSetupInConversation sessionId={props.sessionId} serverId={props.serverId ?? null} />
            {/* What the Session's Goal still needs, under the latest message (lab `s=8&w=goal`). */}
            <SessionGoalCard sessionId={props.sessionId} serverId={props.serverId ?? null} />
            {props.showToolCalls === false && props.serverId ? (
                <TranscriptSessionActivityLine sessionId={props.sessionId} serverId={props.serverId} />
            ) : null}
            {/* A finished job of several pieces: the way to how it went (lab agents-at-work, story 12). */}
            <SessionWorkHappenedCard sessionId={props.sessionId} serverId={props.serverId} />
            {/* The Sessions this Session started: one chip into the Agents destination (lab `b-launch`). */}
            <SessionReportsChip sessionId={props.sessionId} serverId={props.serverId} />
            {/* A finite command this Session's agent started that is held on setup consent asks here (lab `s-setup` ASK). */}
            <ProjectSetupSessionReviews sessionId={props.sessionId} serverId={props.serverId} />
            {/* A Session started from Project setup ends with its way back (lab `s-setup` DONE). */}
            <ProjectSetupSessionReturn sessionId={props.sessionId} serverId={props.serverId} />
            {/* An idle Session with changes no Review covered says so once, with Review them (lab `session-finished`). */}
            <SessionReviewSuggestion sessionId={props.sessionId} serverId={props.serverId} />
            <ComposerKeyboardScrollInset
                testID="transcript-composer-keyboard-inset"
                onHeightChange={props.onComposerInsetHeightChange}
            />
        </View>
    );
});
