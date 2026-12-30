import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import type { DiscussionSelectionSourceV1 } from '@happier-dev/protocol/discussions/content';

import { SessionAskTargetChip } from '@/components/sessions/transcript/askRecord/SessionAskRecord';
import { SessionPeerWakeLine } from '@/components/sessions/peerWake/SessionPeerWakeLine';
import { useSessionPeerWake } from '@/components/sessions/peerWake/useSessionPeerWake';
import { ToolbarButton } from '@/components/ui/buttons/ToolbarButton';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { randomUUID } from '@/platform/randomUUID';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { useSetting } from '@/sync/domains/state/storage';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { t } from '@/text';
import {
  sendDiscussionSelectionToSessionNow,
  type DiscussionSessionSendReceipt,
} from './sendDiscussionSelectionToSession';

type PreparedReply = Readonly<{
  text: string;
  source: Omit<DiscussionSelectionSourceV1, 'draftCorrelationId'>;
}>;
type Attempt = Readonly<{
  localId: string;
  receipt: DiscussionSessionSendReceipt | null;
  sending: boolean;
}>;

/** What the chip says of a reply Home gave back by itself: it reached the Session as information. */
const RETURNED_TARGET = { status: 'queued', requestBound: false } as const;

/** Reopened rows observe the same in-flight Send and any retry keeps its localId. */
const attempts = new Map<string, Attempt>();
const attemptListeners = new Map<string, Set<() => void>>();

function subscribeToAttempt(key: string, listener: () => void): () => void {
  let listeners = attemptListeners.get(key);
  if (!listeners) {
    listeners = new Set();
    attemptListeners.set(key, listeners);
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) attemptListeners.delete(key);
  };
}

function publishAttempt(key: string, attempt: Attempt): void {
  attempts.set(key, attempt);
  for (const listener of attemptListeners.get(key) ?? []) listener();
}

/**
 * Lab T3-D's action row under a finished reply in a Session-anchored Discussion: Send it to that Session as
 * information (`session.message.send`, reply none), settling in place into the ask record's target chip.
 * It never touches the Session's composer draft; the selection bar keeps that handoff.
 */
export function DiscussionReplySendToSession(
  props: Readonly<{
    scope: ServerAccountScope;
    sessionId: string;
    /** The Session's readable name; the button says where the reply goes. */
    sessionName: string | null;
    discussionId: string;
    messageId: string;
    /** The reply as the selection handoff formats it; null when it can't be read. */
    prepare: () => PreparedReply | null;
    /** Whether the button stands under the reply (the newest answer); an older one is sent from its ⋯ and shows only what became of it. */
    shown?: boolean;
    /** Home already gave this reply to that Session, whose question it answers; the reply's ⋯ can still send it again. */
    returned?: boolean;
    /** The person chose Send in the reply's ⋯: it is sent once, as the button would. */
    sendRequested?: boolean;
    /** Invite another model or Session into this Discussion through its existing invite step. */
    onAskAnother?: () => void;
  }>,
) {
  const { theme } = useUnistyles();
  const template = useSetting('transcriptMessageSendToSessionTemplate');
  const key = `${props.scope.serverId}\u0000${props.scope.accountId}\u0000${props.discussionId}\u0000${props.messageId}\u0000${props.sessionId}`;
  const subscribe = React.useCallback((listener: () => void) => subscribeToAttempt(key, listener), [key]);
  const readAttempt = React.useCallback(() => attempts.get(key) ?? null, [key]);
  const attempt = React.useSyncExternalStore(subscribe, readAttempt, readAttempt);
  const sending = attempt?.sending === true;
  const send = React.useCallback(async () => {
    const currentAttempt = attempts.get(key);
    if (currentAttempt?.sending) return;
    const prepared = props.prepare();
    if (!prepared) return;
    const localId = currentAttempt?.localId ?? randomUUID();
    publishAttempt(key, { localId, receipt: currentAttempt?.receipt ?? null, sending: true });
    let receipt: DiscussionSessionSendReceipt;
    try {
      receipt = await sendDiscussionSelectionToSessionNow({
        scope: props.scope,
        sessionId: props.sessionId,
        selectedText: prepared.text,
        source: prepared.source,
        template,
        sourceSessionName: props.sessionName,
        localId,
        execute: createFrontDoorActionExecute(),
      });
    } catch {
      receipt = { status: 'unknown', requestBound: false };
    }
    publishAttempt(key, { localId, receipt, sending: false });
  }, [
    key,
    props.prepare,
    props.scope,
    props.sessionId,
    props.sessionName,
    template,
  ]);

  const requested = props.sendRequested === true;
  React.useEffect(() => {
    if (requested && !attempts.has(key)) void send();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one press sends once; `send` changing is not a press
  }, [key, requested]);

  const receipt = attempt?.receipt ?? null;
  const returned = props.returned === true && attempt === null && !requested;
  const offersSend = !returned && receipt === null && (props.shown !== false || requested || sending);
  const peerWake = useSessionPeerWake(offersSend ? props.scope : null, props.sessionId);
  if (props.shown === false && !returned && !requested && receipt === null && !sending) return null;
  const testID = `discussion-reply-send:${props.messageId}`;
  return (
    <View style={styles.row} testID={testID}>
      {returned ? (
        <SessionAskTargetChip
          target={RETURNED_TARGET}
          reply="none"
          sentTo={props.sessionName}
          testID={`${testID}:receipt`}
        />
      ) : receipt ? (
        <>
          <SessionAskTargetChip
            target={receipt}
            reply="none"
            sentTo={props.sessionName}
            testID={`${testID}:receipt`}
          />
          {receipt.status === 'queued' || receipt.status === 'unknown' ? (
            <Text style={styles.hint} numberOfLines={2}>
              {receipt.status === 'queued'
                ? t('session.collaboration.discussion.secondOpinion.sentNextTurn')
                : t('session.collaboration.discussion.secondOpinion.uncertainHint')}
            </Text>
          ) : null}
          {receipt.status === 'failed' || receipt.status === 'unknown' ? (
            <ToolbarButton
              testID={`${testID}:retry`}
              busy={sending}
              disabled={sending}
              onPress={() => void send()}
              label={
                receipt.status === 'failed'
                  ? t('common.retry')
                  : t(
                      'session.collaboration.discussion.secondOpinion.checkAgain',
                    )
              }
            />
          ) : null}
        </>
      ) : (
        <>
        <ToolbarButton
          testID={`${testID}:send`}
          style={styles.send}
          label={
            props.sessionName
              ? t('session.collaboration.discussion.secondOpinion.sendTo', {
                  name: props.sessionName,
                })
              : t(
                  'session.collaboration.discussion.secondOpinion.sendToSession',
                )
          }
          icon={
            <Icon
              name="paper-plane-tilt"
              size={ICON_SIZE.xs}
              color={theme.colors.text.secondary}
            />
          }
          busy={sending}
          disabled={sending}
          onPress={() => void send()}
        />
        {peerWake ? <SessionPeerWakeLine wake={peerWake} testID={`${testID}:peer-wake`} /> : null}
        </>
      )}
      {props.onAskAnother ? (
        <ToolbarButton
          testID={`${testID}:ask-another`}
          label={t('session.collaboration.discussion.secondOpinion.askAnother')}
          onPress={props.onAskAnother}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  row: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: theme.space.s8,
  },
  // A Session is named by its first message, which can be longer than the column.
  send: {
    flexShrink: 1,
    maxWidth: '100%',
  },
  hint: {
    ...Typography.variant('meta'),
    color: theme.colors.text.secondary,
    flexShrink: 1,
  },
}));
