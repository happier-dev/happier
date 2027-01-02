import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import type { DiscussionErrorCodeV1 } from '@happier-dev/protocol/discussions/errors';
import type { DiscussionOpenedSummaryV1 } from '@happier-dev/protocol/discussions/actions';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import type { ServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { t } from '@/text';
import { DiscussionComposer, type DiscussionComposerPresentation } from './DiscussionComposer';
import type { DiscussionDetailsTarget } from './discussionDetailsTarget';
import { DiscussionMessageContent } from './DiscussionMessageContent';
import { discussionFailureLabel, itemDiscussionSendRecoveryLabel } from './discussionFailureLabel';
import { useDiscussionDraftComposerValue } from './useDiscussionDraft';
import { useNewDiscussionCreate } from './useNewDiscussionCreate';

/**
 * The first comment of a thread that does not exist yet, written in place (a Doc passage's margin, an item's
 * Activity): its private `newDiscussion` draft and the one Discussion composer. Send creates the Discussion
 * through the one create path the new-Discussion page uses; nothing is sent before Send. An outcome that needs
 * the person (refused, not known yet, waiting for approval) says so in place, and leads to the full page when
 * the caller offers one.
 */
export function DiscussionInlineCreateComposer(
  props: Readonly<{
    testID: string;
    binding: ServerCredentialAccountScopeBinding;
    draftId: string;
    anchor?: Extract<DiscussionDetailsTarget, { kind: 'new' }>['anchor'];
    focusOnOpen?: boolean;
    onCreated: (discussion: DiscussionOpenedSummaryV1) => void;
    /** A refusal this caller resolves itself (an item thread that another device created first). */
    onRefused?: (errorCode: DiscussionErrorCodeV1 | string | undefined) => void;
    onOpenDiscussion?: () => void;
    /** How the host seats the composer (an item's Activity: a flat document card and its own placeholder). */
    presentation?: DiscussionComposerPresentation;
  }>,
): React.ReactElement {
  const { binding } = props;
  const address = React.useMemo(
    () => ({ serverId: binding.scope.serverId }),
    [binding.scope.serverId],
  );
  const create = useNewDiscussionCreate({
    scope: binding.scope,
    address,
    accountLifetime: binding,
    draftId: props.draftId,
    ...(props.anchor ? { anchor: props.anchor } : {}),
    onCreated: props.onCreated,
  });
  const value = useDiscussionDraftComposerValue({
    scope: binding.scope,
    address: create.draftAddress,
    accountLifetime: binding,
  });
  const { mutation } = create;
  const failedCode =
    mutation?.status === 'failed' ? mutation.errorCode : undefined;
  const onRefused = props.onRefused;
  React.useEffect(() => {
    if (mutation?.status === 'failed') onRefused?.(failedCode);
  }, [failedCode, mutation?.status, onRefused]);
  // Sending and checking are on their way; anything else that is not done is the person's to settle.
  const isSending = mutation?.status === 'sending' || mutation?.status === 'checking';
  const needsPerson =
    mutation !== null &&
    (mutation.status === 'failed' ||
      mutation.status === 'outcome_unknown' ||
      mutation.status === 'approval_pending');
  return (
    <>
      {!props.presentation?.externalComment && create.createUnavailableLabel ? (
        <SurfaceStateCard
          size="line"
          kind="warning"
          title={create.createUnavailableLabel}
        />
      ) : null}
      {/* The sent words have left the field: they stay readable here until the thread holds them. */}
      {mutation && (needsPerson || isSending) && !props.presentation?.externalComment ? (
        <View testID={needsPerson ? `${props.testID}.needsPerson` : `${props.testID}.sending`} style={styles.needsPerson}>
          {needsPerson ? <Text variant="meta" style={styles.needsPersonText}>
            {mutation.status === 'failed'
              ? itemDiscussionSendRecoveryLabel(mutation, props.anchor?.kind === 'task' ? { taskCommentServerId: binding.scope.serverId } : undefined) ?? discussionFailureLabel(mutation.errorCode)
              : mutation.status === 'approval_pending'
                ? t('approvals.status.open')
                : t('session.collaboration.discussion.deliveryUnknown')}
          </Text> : null}
          {isSending || mutation.heldComposer ? (
            <DiscussionMessageContent
              message={{ id: mutation.messageLocalId ?? mutation.localId, content: mutation.content }}
              serverId={binding.scope.serverId}
              accountLifetime={binding}
            />
          ) : null}
          {needsPerson ? <View style={styles.recoveryActions}>
            {props.onOpenDiscussion ? (
              <RoundButton
                size="small"
                display="inverted"
                title={t('artifacts.browser.passage.openConversation')}
                testID={`${props.testID}.open`}
                onPress={props.onOpenDiscussion}
              />
            ) : null}
            {((mutation.status === 'outcome_unknown' && !props.onOpenDiscussion) ||
              (mutation.status === 'failed' && mutation.recovery !== 'dismiss')) ? (
              <RoundButton
                size="small"
                display="inverted"
                title={t(mutation.status === 'failed' ? 'session.collaboration.discussion.retry' : 'common.retry')}
                testID={`${props.testID}.retry`}
                onPress={create.retry}
              />
            ) : null}
            {mutation.status === 'failed' ? (
              <RoundButton
                size="small"
                display="inverted"
                title={mutation.heldComposer ? t('common.remove') : t('common.close')}
                testID={`${props.testID}.dismiss`}
                onPress={create.dismissRefusal}
              />
            ) : null}
          </View> : null}
        </View>
      ) : null}
      <DiscussionComposer
        scope={binding.scope}
        accountLifetime={binding}
        address={address}
        availability="available"
        disabled={create.composerDisabled}
        isSendDisabled={create.createDisabled}
        expressionMediaDelivery={create.expressionMediaDelivery}
        isSending={isSending}
        value={value}
        onChange={create.draft.setComposer}
        onSend={(content, attachments) =>
          void create.submit(content, attachments)
        }
        draftAddress={create.draftAddress}
        focusOnOpen={props.focusOnOpen === true}
        {...props.presentation}
        note={props.presentation?.externalComment || !create.commentStorageNotice ? props.presentation?.note
          : <Text variant="meta" style={styles.storageNotice}>{create.commentStorageNotice}</Text>}
      />
    </>
  );
}

const styles = StyleSheet.create((theme) => ({
  needsPerson: { gap: theme.space.s8, alignItems: 'flex-start' },
  recoveryActions: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space.s8 },
  needsPersonText: { color: theme.colors.text.secondary },
  storageNotice: { color: theme.colors.text.secondary, paddingHorizontal: theme.space.s16 },
}));
