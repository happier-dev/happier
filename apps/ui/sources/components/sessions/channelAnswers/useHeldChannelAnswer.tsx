import * as React from 'react';
import type { ApprovalRequest } from '@happier-dev/protocol/approvals/approvalRequestV1';
import type { TargetActionApprovalRequestV1 } from '@happier-dev/protocol/approvals/targetActionApprovalRequestV1';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';
import { t } from '@/text';

import { readChannelAnswerApproval } from './channelAnswerModel';
import { ChannelAnswerFoot, ChannelAnswerLetter } from './ChannelAnswerLetter';

type HeldAnswerDecision = Readonly<{ onSend: () => void; onKeep: () => void; busy: boolean }>;

const CONVERSATION_CHANGED = 'channels_session_answer_binding_changed';

/**
 * One request to send an answer to somebody outside, as the letter the person reads, changes, sends or keeps: wherever
 * it is decided (the message field's tray, the conversation, the request's page). Null for any other request.
 */
export function useHeldChannelAnswer(request: ApprovalRequest | TargetActionApprovalRequestV1 | null, disabled: boolean) {
    const answer = React.useMemo(() => readChannelAnswerApproval(request), [request]);
    const [draft, setDraft] = React.useState<string | null>(null);
    const [open, setOpen] = React.useState(false);
    if (!answer || !request || !('kind' in request)) return null;

    const { status, execution } = request;
    const waits = status === 'open';
    const text = draft ?? answer.text;
    const { question, channel } = answer;
    const title = answer.to === null ? t('channelAnswer.ready') : question ? answer.to : t('channelAnswer.to', { name: answer.to });
    const detail = answer.from.length > 0 ? t('channelAnswer.from', { account: joinHappierFacts(...answer.from) }) : null;
    const failed = execution?.ok === false;
    const sent = execution?.ok === true;
    const settled = failed ? { state: t('channelAnswer.notSent'), reason: execution.errorCode === CONVERSATION_CHANGED ? t('channelAnswer.conversationChanged') : null }
        : sent ? { state: t('channelAnswer.byYou'), reason: t('channelAnswer.byYouWhy') }
        : status === 'rejected' || status === 'canceled' ? { state: t('channelAnswer.notSent'), reason: t('channelAnswer.kept') }
        : { state: t('channelAnswer.sending'), reason: null };
    const foot = (host: Readonly<{ reason?: string | null; decision?: HeldAnswerDecision }>) => (
        <ChannelAnswerFoot testID="channel-answer" waits={waits} state={waits ? t('channelAnswer.waits') : settled.state}
            reason={waits ? t('channelAnswer.waitsWhy') : settled.reason ?? host.reason ?? ''}>
            {waits && (host.decision || !disabled) ? <>
                {host.decision ? <RoundButton testID="approval-prompt-reject" size="small" display="inverted" disabled={host.decision.busy}
                    title={t('channelAnswer.keep')} onPress={host.decision.onKeep} /> : null}
                <RoundButton testID="channel-answer.change" size="small" display="inverted" disabled={disabled} onPress={() => setOpen(value => !value)}
                    title={t(open ? 'channelAnswer.done' : 'channelAnswer.change')} />
                {host.decision ? <RoundButton testID="approval-prompt-approve" size="small" display="secondary"
                    loading={host.decision.busy} disabled={host.decision.busy || text.trim().length === 0} title={t('channelAnswer.send')} onPress={host.decision.onSend} /> : null}
            </> : null}
        </ChannelAnswerFoot>
    );
    return {
        title,
        detail,
        question,
        channel,
        text,
        sendLabel: t('channelAnswer.send'),
        keepLabel: t('channelAnswer.keep'),
        /** A letter without words can't be sent. */
        sendable: text.trim().length > 0,
        /** What the person changed; nothing when the words are the ones the agent wrote. */
        narrowedInput: draft !== null && draft !== answer.text ? { text: draft } : undefined,
        letter: (host: Readonly<{ head: boolean; foot?: React.ReactNode | null; reason?: string | null }>) => (
            <ChannelAnswerLetter testID="channel-answer" text={waits ? text : answer.text} head={host.head ? { title, question, detail, channel } : undefined}
                onChangeText={waits && open && !disabled ? setDraft : undefined}
                sent={sent ? { at: execution.executedAtMs } : undefined}
                foot={host.foot === undefined ? foot({ reason: host.reason }) : host.foot} />
        ),
        /** What became of it; with the decision where the letter is the place to make it. */
        foot,
    };
}
