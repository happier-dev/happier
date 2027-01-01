import * as React from 'react';
import type { ToolCall } from '@happier-dev/session-core/messages';

import { normalizeSessionAddress, type SessionAddress } from '@/sync/domains/session/sessionAddress';
import { t } from '@/text';

import { readAnswerSentByItselfFacts } from './channelAnswerModel';
import { ChannelAnswerFoot, ChannelAnswerLetter, type ChannelAnswerHead } from './ChannelAnswerLetter';
import { useAnswersAskFirst } from './useAnswersAskFirst';

/** An answer that went out without asking, in its place in the conversation. One the person sent stands with its request. */
export function ChannelAnswerActionResultReference(props: Readonly<{ tool: ToolCall; sessionId?: string; serverId?: string }>) {
    const answer = React.useMemo(() => readAnswerSentByItselfFacts(props.tool), [props.tool]);
    const address = React.useMemo(() => normalizeSessionAddress(props.serverId, props.sessionId), [props.serverId, props.sessionId]);
    if (answer === null) return null;
    const letter = { answer, sent: { at: props.tool.completedAt } };
    return address ? <SentByItself {...letter} address={address} /> : <SentByItselfLetter text={answer.text} sent={letter.sent}
        head={{ title: answer.to ?? t('channelAnswer.ready'), question: answer.question, channel: answer.channel,
            detail: answer.from.length > 0 ? t('channelAnswer.from', { account: answer.from.join(' · ') }) : null }}
        allowedBy={answer.consentSentence} />;
}

function SentByItself(props: Readonly<{ answer: Readonly<import('./channelAnswerModel').ChannelAnswer>; sent: Readonly<{ at: number | null }>; address: SessionAddress }>) {
    const { answer } = props;
    return <SentByItselfLetter text={answer.text} sent={props.sent}
        head={{ title: answer.to ?? t('channelAnswer.ready'), question: answer.question, channel: answer.channel,
            detail: answer.from.length > 0 ? t('channelAnswer.from', { account: answer.from.join(' · ') }) : null }}
        allowedBy={answer.consentSentence} {...useAnswersAskFirst(props.address, 'channel-answer.ask-first')} />;
}

export function SentByItselfLetter(props: Readonly<{
    text: string;
    sent: Readonly<{ at: number | null }>;
    head?: ChannelAnswerHead;
    /** The sentence that let it go out, where the answer recorded it. */
    allowedBy?: string | null;
} & Partial<ReturnType<typeof useAnswersAskFirst>>>) {
    return <ChannelAnswerLetter testID="channel-answer" text={props.text} sent={props.sent} head={props.head} foot={
        <ChannelAnswerFoot testID="channel-answer" state={t('channelAnswer.byItself')}
            reason={props.said ?? (props.allowedBy ? `${t('channelAnswer.allowed')} ${props.allowedBy}` : t('channelAnswer.byItselfWhy'))}>
            {props.button}
        </ChannelAnswerFoot>} />;
}
