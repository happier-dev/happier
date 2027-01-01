import * as React from 'react';
import { HappierBodyEdgeContext } from '@happier-dev/plugin-ui/presentation';
import { t } from '@/text';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { useSessionTranscriptSource } from '@/components/sessions/transcript/source/SessionTranscriptSourceContext';
import { isSessionHeldByPersonStop, isSessionProcessClosed } from '@/sync/domains/session/control/sessionStopHold';
import { useSessionSelector } from '@/sync/store/hooks';

/**
 * The one presentation of an answer the Home keeps until the Session's computer is back: what was answered, and that
 * the agent has yet to get it. It stands where the answer's buttons were; a card that lists its answers itself
 * (a question) leaves `answer` out. Once the Session's process is lost, or a person stopped the Session on its computer,
 * a question's answer waits until the Session is resumed, which this person's answer may have begun, and any other has
 * nothing left to act on. A process that closed with its computer's shutdown leaves every kept answer waiting for that
 * resume. While the kept answer can't be read yet, it says only that it loads.
 * `notSent`: the agent never got the answer. The request `ended` before, or somebody else's answer came first
 * (`overtaken`). This one line says both that and why.
 */
export function PermissionAnswerWaitingNotice(props: Readonly<{ answer?: string; question?: true; loading?: boolean;
    notSent?: 'ended' | 'overtaken'; testIDPrefix: string }>) {
    const source = useSessionTranscriptSource();
    const { processLost } = source.useInteraction();
    const resuming = useSessionSelector(source.sessionId, source.serverId, session => session?.resumingAt != null);
    const stopped = useSessionSelector(source.sessionId, source.serverId,
        session => session !== null && session.active !== true && isSessionHeldByPersonStop(session));
    const closed = useSessionSelector(source.sessionId, source.serverId, session => session !== null && isSessionProcessClosed(session));
    const processEnded = processLost || stopped;
    const notSent = props.notSent ?? (processEnded && !props.question ? 'ended' : null);
    const status = t(notSent === 'overtaken' ? 'tools.askUserQuestion.anotherAnswerFirst'
        : notSent ? 'session.pendingMessages.answerNoLongerAwaited'
        : !processEnded && !closed ? 'session.pendingMessages.answerWaitsForComputer'
            : resuming ? 'session.resuming' : 'session.pendingMessages.answerWaitsForResume');
    return (
        <HappierBodyEdgeContext.Provider value>
            <SurfaceStateCard
                testID={`${props.testIDPrefix}.${props.loading ? 'answer-loading' : notSent ? 'answer-not-sent' : 'answer-waiting'}`}
                kind={props.loading ? 'loading' : notSent ? 'empty' : 'success'}
                size="line"
                iconName={props.loading ? undefined : notSent ? 'minus-circle' : 'clock'}
                accessibilitySemantics="status"
                title={props.loading ? t('common.loading') : props.answer === undefined ? status : notSent ? props.answer : `${t('tools.askUserQuestion.answered')}: ${props.answer}`}
                reason={props.answer === undefined ? undefined : status}
            />
        </HappierBodyEdgeContext.Provider>
    );
}
