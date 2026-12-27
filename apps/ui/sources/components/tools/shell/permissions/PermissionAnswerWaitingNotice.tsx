import * as React from 'react';
import { HappierBodyEdgeContext } from '@happier-dev/plugin-ui/presentation';
import { t } from '@/text';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';

/**
 * The one presentation of an answer the Home keeps until the Session's computer is back: what was answered, and that
 * the agent has yet to get it. It stands where the answer's buttons were; a card that lists its answers itself
 * (a question) leaves `answer` out.
 */
export function PermissionAnswerWaitingNotice(props: Readonly<{ answer?: string; testIDPrefix: string }>) {
    const waits = t('session.pendingMessages.answerWaitsForComputer');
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
