import * as React from 'react';
import { View, type StyleProp, type TextStyle } from 'react-native';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';
import { isActionApprovalDeclinedErrorCode } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { DiscussionOpenedMessageV1 } from '@happier-dev/protocol/discussions/actions';
import { formatApprovalDecisionFailureLabel } from '@/components/approvals/approvalStatusLabel';
import { ToolOutcomeStatus } from '@/components/tools/shell/presentation/ToolOutcomeStatus';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import type { DiscussionPostOutcome } from '@/sync/api/discussions/discussionActions';
import { discussionFailureLabel } from './discussionFailureLabel';

/** Failure codes speak to the reader; only these two also describe a participant's answer. */
function participantFailureLabel(participant: string | null, code: string): string {
    // It may have been posted, so it is not called a failure.
    if (code === 'outcome_unknown') return `${participant ?? t('session.collaboration.discussion.heldParticipant')} · ${discussionFailureLabel(code)}`;
    const failed = t('session.collaboration.discussion.participantReturnFailed', { participant });
    return code === 'discussions_unavailable' ? `${failed} ${discussionFailureLabel(code)}` : failed;
}

export function DiscussionDeliveryNotice(props: Readonly<{
    message: DiscussionOpenedMessageV1;
    resolveSessionLabel: (sessionId: string) => string | null;
    /** By Session: why an Agent asked here doesn't answer, and what helps. */
    stoppedMembers: ReadonlyMap<string, string>;
    onRetry?: () => Promise<DiscussionPostOutcome>;
    textStyle: StyleProp<TextStyle>;
    errorStyle: StyleProp<TextStyle>;
    retryStyle: React.ComponentProps<typeof HappierPressable>['style'];
    retryTextStyle: StyleProp<TextStyle>;
}>) {
    const [sending, setSending] = React.useState(false);
    const [error, setError] = React.useState<string | undefined>();
    /** Null when this reader can't be told the name: the sentence then says "the agent". */
    const readName = (sessionId: string): string | null => {
        const label = props.resolveSessionLabel(sessionId);
        return label === t('session.collaboration.discussion.heldParticipant') ? null : label;
    };
    return <>
        {props.message.participantDeliveryV1?.map(delivery => delivery.disposition === 'failed'
            && isActionApprovalDeclinedErrorCode(delivery.failure.code)
            ? <View key={delivery.participantSessionId} accessibilityLiveRegion="polite"><ToolOutcomeStatus
                testID={`session-discussion-participant-declined-${props.message.id}-${delivery.participantSessionId}`}
                label={`${props.resolveSessionLabel(delivery.participantSessionId) ?? t('session.collaboration.discussion.heldParticipant')} · ${formatApprovalDecisionFailureLabel(delivery.failure.code)}`}
                glyph="minus-circle" tone="quiet" /></View>
            : <Text key={delivery.participantSessionId}
            testID={`session-discussion-participant-${delivery.disposition}-${props.message.id}-${delivery.participantSessionId}`}
            accessibilityLiveRegion="polite" style={delivery.disposition === 'failed' ? props.errorStyle : props.textStyle}
        >{delivery.disposition === 'failed'
            ? participantFailureLabel(readName(delivery.participantSessionId), delivery.failure.code)
            : props.stoppedMembers.get(delivery.participantSessionId)
            || t(delivery.disposition === 'held' ? 'session.collaboration.discussion.participantHeld' : 'session.collaboration.discussion.participantPending', {
                participant: readName(delivery.participantSessionId),
            })}</Text>)}
        {props.onRetry ? <HappierPressable testID={`session-discussion-delivery-retry-${props.message.id}`}
            style={props.retryStyle} accessibilityRole="button" disabled={sending} busy={sending}
            accessibilityLabel={t('session.collaboration.discussion.retry')} onPress={async () => {
                if (sending) return;
                setSending(true);
                setError(undefined);
                try {
                    const outcome = await props.onRetry!();
                    if (outcome.kind === 'failed') {
                        setError(resolveActionExecutionErrorMessage(outcome, discussionFailureLabel(outcome.errorCode), { safeToRetry: true }));
                    }
                } finally { setSending(false); }
            }}><Text style={props.retryTextStyle}>{t(sending ? 'session.collaboration.discussion.checking' : 'session.collaboration.discussion.retry')}</Text></HappierPressable> : null}
        {props.onRetry && error ? <Text accessibilityLiveRegion="polite" style={props.errorStyle}>{error}</Text> : null}
    </>;
}
