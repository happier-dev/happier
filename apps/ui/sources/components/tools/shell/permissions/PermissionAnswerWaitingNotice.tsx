import * as React from 'react';
import { HappierBodyEdgeContext } from '@happier-dev/plugin-ui/presentation';
import { t } from '@/text';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { useSessionTranscriptSource } from '@/components/sessions/transcript/source/SessionTranscriptSourceContext';
import { useSessionSelector } from '@/sync/store/hooks';

/**
 * The one presentation of an answer the Home keeps until the Session's computer is back: what was answered, and that
 * the agent has yet to get it. It stands where the answer's buttons were; a card that lists its answers itself
 * (a question) leaves `answer` out. Once the Session's process is lost, a question's answer waits until the Session is
 * resumed, which this person's answer may have begun, and any other has nothing left to act on.
 */
export function PermissionAnswerWaitingNotice(props: Readonly<{ answer?: string; question?: true; testIDPrefix: string }>) {
    const source = useSessionTranscriptSource();
    const { processLost } = source.useInteraction();
    const resuming = useSessionSelector(source.sessionId, source.serverId, session => session?.resumingAt != null);
    const waits = t(!processLost ? 'session.pendingMessages.answerWaitsForComputer'
        : props.question ? resuming ? 'session.resuming' : 'session.pendingMessages.answerWaitsForResume' : 'workflows.triggers.row.skippedStale');
    return (
        <HappierBodyEdgeContext.Provider value>
            <SurfaceStateCard
                testID={`${props.testIDPrefix}.answer-waiting`}
                kind="success"
                size="line"
                iconName="clock"
                accessibilitySemantics="status"
                title={props.answer === undefined ? waits : `${t('tools.askUserQuestion.answered')}: ${props.answer}`}
                reason={props.answer === undefined ? undefined : waits}
            />
        </HappierBodyEdgeContext.Provider>
    );
}
