import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import type { AnchoredDiscussionThreadProps } from '@happier-dev/plugin-ui/components';
import { HAPPIER_PAGE_METRICS } from '@happier-dev/plugin-ui/presentation';
import type { TriageEntryRefV1 } from '@happier-dev/protocol/tasks/entryRefV1';
import type { DiscussionOpenedSummaryV1 } from '@happier-dev/protocol/discussions/actions';

import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { useSessionCollaborationAvailabilityState } from '@/hooks/session/useSessionCollaborationAvailability';
import { itemCommentKey, itemDiscussionDraftAddress, useIsCreatingItemDiscussion, useItemDiscussion } from './useItemDiscussion';
import {
  useServerCredentialAccountScopeBindings,
  type ServerCredentialAccountScopeBinding,
} from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { t } from '@/text';
import { DiscussionDetailsView, type DiscussionMessagesMeasured } from './DiscussionDetailsView';
import { DiscussionInlineCreateComposer } from './DiscussionInlineCreateComposer';
import { discussionFailureLabel } from './discussionFailureLabel';
import { useDiscussionDraftSessionMentionLabel } from './useDiscussionDraft';
import { useDeviceType } from '@/utils/platform/responsive';
import { WordCrossFade } from '@/components/ui/motion/WordCrossFade';
import {
  useItemCommentAudience,
  writeItemCommentAudience,
  type ItemCommentAudience,
} from '@/sync/domains/state/itemCommentAudienceUiState';

export type ItemDiscussionThreadProps = Readonly<{
  serverId: string;
  anchor: TriageEntryRefV1;
  audience?: 'thread' | 'internal';
  sourceName?: string;
  externalComment?: AnchoredDiscussionThreadProps['externalComment'];
  readOnly?: boolean;
  onPosted?: () => void;
  testID?: string;
}>;

type ItemThreadLookup =
  | Readonly<{ kind: 'resolving' }>
  | Readonly<{ kind: 'none' }>
  | Readonly<{ kind: 'found'; discussionId: string; summary: DiscussionOpenedSummaryV1 }>
  | Readonly<{ kind: 'failed'; errorCode: string }>;

/** The device key of one person's last Internal | source choice on one item. */
function itemAudienceKey(scope: ServerCredentialAccountScopeBinding['scope'], itemKey: string): string {
  return encodeURIComponent(JSON.stringify([scope.serverId, scope.accountId, itemKey]));
}

/**
 * Comments on one item (a Task, an external issue): the item's one Discussion, found through the Discussions
 * list owner's exact item filter, drawn by the Discussion page itself (timeline, composer, held mentions,
 * capabilities). Before the first comment there is no Discussion: the first Send creates it, anchored to the
 * item, through the one create path. Audience, keys and post admission stay with the server and the item's
 * own grants; `readOnly` is the item owner's decision passed through, used only to not offer a first comment.
 */
export function ItemDiscussionThread(
  props: ItemDiscussionThreadProps,
): React.ReactElement | null {
  const serverIds = React.useMemo(() => [props.serverId], [props.serverId]);
  const binding =
    [...useServerCredentialAccountScopeBindings(serverIds).values()][0] ?? null;
  const availability = useSessionCollaborationAvailabilityState(props.serverId);
  if (availability === 'loading') return null;
  if (props.externalComment && (!binding || availability !== 'available')) return <>{props.externalComment.fallback}</>;
  if (!binding) return null;
  if (availability !== 'available') {
    return (
      <SurfaceStateCard
        size="line"
        kind="unavailable"
        title={t('session.collaboration.discussion.unavailable')}
      />
    );
  }
  return (
    <ItemDiscussionThreadContent
      key={`${binding.scope.serverId}:${binding.scope.accountId}`}
      {...props}
      binding={binding}
    />
  );
}

function ItemDiscussionThreadContent(
  props: ItemDiscussionThreadProps &
    Readonly<{ binding: ServerCredentialAccountScopeBinding }>,
) {
  const { binding, anchor } = props;
  const { list, refresh, repository } = useItemDiscussion(binding, anchor);
  // The shared draft repository reopens new Discussion drafts by UUID.
  const draftId = itemDiscussionDraftAddress(anchor).draftId;
  const creating = useIsCreatingItemDiscussion(repository, draftId);
  const thread = list?.items[0];
  const lookup: ItemThreadLookup = creating ? { kind: 'none' } : thread ? { kind: 'found', discussionId: thread.id, summary: thread }
    : list?.errorCode ? { kind: 'failed', errorCode: list.errorCode }
    : list?.status === 'ready' ? { kind: 'none' } : { kind: 'resolving' };
  const { onPosted } = props;
  const created = React.useCallback(() => { onPosted?.(); }, [onPosted]);
  // Another device posted the first comment between our read and our Send: open the thread it made.
  const refused = React.useCallback((errorCode: string | undefined) => {
    if (errorCode === 'discussion_task_thread_exists') refresh();
  }, [refresh]);
  // An item with an external side (a GitHub issue) offers Internal | GitHub on its one composer. The choice is
  // this person's, per item, on this device; switching varies the composer's props, never its instance.
  const { externalComment } = props;
  const itemKey = itemCommentKey(anchor);
  const audienceKey = itemAudienceKey(binding.scope, itemKey);
  const mode: ItemCommentAudience = useItemCommentAudience(audienceKey);
  const sendsExternally = externalComment !== undefined && mode === 'external';
  const discussionId = lookup.kind === 'found' ? lookup.discussionId : undefined;
  const draftAddress = React.useMemo(
    () =>
      discussionId
        ? { kind: 'discussion' as const, discussionId }
        : { kind: 'newDiscussion' as const, draftId },
    [draftId, discussionId],
  );
  const testID = props.testID ?? 'item-discussion-thread';
  // An item's comments are part of its page: the composer is the page's flat card, flush with the Activity edge,
  // and its empty line says what a comment here can do.
  const phone = useDeviceType() === 'phone';
  const placeholder = phone ? t('session.collaboration.discussion.controls.itemCommentPlaceholderShort')
    : t('session.collaboration.discussion.controls.itemCommentPlaceholder');
  const sourceName = props.sourceName?.trim() || undefined;
  const choose = React.useCallback((next: ItemCommentAudience) => writeItemCommentAudience(audienceKey, next), [audienceKey]);
  const audienceChoice = React.useMemo(() => externalComment === undefined ? undefined : {
    mode, onSelect: choose,
    externalLabel: sourceName ?? t('session.collaboration.discussion.controls.audiencePublic'),
  }, [choose, externalComment, mode, sourceName]);
  const shared = lookup.kind === 'found'
    && (lookup.summary.sharedWithTeamScope !== undefined || (lookup.summary.participantAccounts?.length ?? 0) > 1);
  const note = React.useMemo(() => (
    <ItemCommentNote
      testID={`${testID}.note`}
      scope={binding.scope}
      address={draftAddress}
      mode={externalComment === undefined ? 'task' : sendsExternally ? 'external' : 'internal'}
      internalThread={props.audience === 'internal'}
      shared={shared}
      sourceName={sourceName}
      destination={externalComment?.destination}
      unavailableReason={externalComment?.unavailableReason}
    />
  ), [binding.scope, draftAddress, externalComment, props.audience, sendsExternally, shared, sourceName, testID]);
  const composerPresentation = React.useMemo(
    () => ({
      panelPresentation: 'document' as const, placeholder,
      sendLabel: t('session.collaboration.discussion.controls.commentInternally'),
      externalComment: sendsExternally ? externalComment : undefined,
      audienceChoice, note,
    }),
    [audienceChoice, externalComment, note, placeholder, sendsExternally],
  );
  return (
    <View testID={testID} style={styles.root}>
      {lookup.kind === 'resolving' ? null : lookup.kind === 'failed' ? externalComment ? externalComment.fallback : (
        <SurfaceStateCard
          size="line"
          kind="warning"
          title={discussionFailureLabel(lookup.errorCode)}
        />
      ) : lookup.kind === 'found' ? (
        <ItemThreadFrame key={lookup.discussionId} testID={`${testID}.timeline`}>{onMessagesMeasured => (
          <DiscussionDetailsView
            onMessagesMeasured={onMessagesMeasured}
            target={{
              kind: 'discussion',
              address: { serverId: binding.scope.serverId },
              discussionId: lookup.discussionId,
            }}
            initialSummary={lookup.summary}
            {...(onPosted === undefined ? {} : { onMessagePosted: onPosted })}
            composerPresentation={composerPresentation}
            active
          />)}
        </ItemThreadFrame>
      ) : props.readOnly === true ? (
        <Text
          testID={`${testID}.empty`}
          variant="meta"
          style={styles.secondary}
        >
          {t('session.collaboration.discussion.controls.itemCommentsEmpty')}
        </Text>
      ) : (
        <DiscussionInlineCreateComposer
          testID={`${testID}.first`}
          binding={binding}
          draftId={draftId}
          anchor={{ kind: 'task', entry: anchor }}
          onCreated={created}
          onRefused={refused}
          presentation={composerPresentation}
        />
      )}
    </View>
  );
}

/** A thread stands on the page as tall as its messages and composer are, up to one reading block; then it scrolls within. */
function ItemThreadFrame(props: Readonly<{
  testID: string;
  children: (onMessagesMeasured: (measured: DiscussionMessagesMeasured) => void) => React.ReactNode;
}>) {
  const [height, setHeight] = React.useState<number>(HAPPIER_PAGE_METRICS.readingClipHeightPx);
  const shown = React.useRef(height);
  const known = React.useRef<{ contentPx?: number; aroundPx?: number }>({});
  const measured = React.useCallback(({ contentPx, roomPx }: DiscussionMessagesMeasured) => {
    if (contentPx !== undefined) known.current.contentPx = contentPx;
    // What isn't messages (the composer and its lines) keeps its height whatever the frame's is.
    if (roomPx !== undefined) known.current.aroundPx = Math.max(0, shown.current - roomPx);
    if (known.current.contentPx === undefined || known.current.aroundPx === undefined) return;
    shown.current = Math.min(HAPPIER_PAGE_METRICS.readingClipHeightPx, Math.ceil(known.current.contentPx + known.current.aroundPx));
    setHeight(shown.current);
  }, []);
  return <View testID={props.testID} style={[styles.timeline, { height }]}>{props.children(measured)}</View>;
}

/**
 * The one line under an item's composer: who will read what is sent from here, as the chosen side says it.
 * Inside an Internal thread an addressed agent replies here only (the server refuses any public write from it),
 * so the line says that while the draft addresses one; a source comment says the agent is not notified there,
 * and still sends.
 */
function ItemCommentNote(
  props: Readonly<{
    testID: string;
    scope: ServerCredentialAccountScopeBinding['scope'];
    address:
      | Readonly<{ kind: 'discussion'; discussionId: string }>
      | Readonly<{ kind: 'newDiscussion'; draftId: string }>;
    mode: 'external' | 'internal' | 'task';
    internalThread: boolean;
    shared: boolean;
    sourceName?: string;
    destination?: string;
    unavailableReason?: string;
  }>,
) {
  const mentioned = useDiscussionDraftSessionMentionLabel({ scope: props.scope, address: props.address });
  const source = props.sourceName;
  let line: string;
  if (props.mode === 'external') {
    if (props.unavailableReason?.trim()) line = props.unavailableReason.trim();
    else {
      const sourceLabel = source ?? t('session.collaboration.discussion.controls.audiencePublic');
      line = props.destination?.trim()
        ? t('session.collaboration.discussion.controls.externalAudienceAt', { destination: props.destination.trim(), source: sourceLabel })
        : t('session.collaboration.discussion.controls.externalAudience', { source: sourceLabel });
      if (mentioned !== null) {
        line = `${line} ${t('session.collaboration.discussion.controls.externalMentionNotNotified', {
          name: mentioned || t('session.collaboration.discussion.participants.session'), source: sourceLabel })}`;
      }
    }
  } else if (props.mode === 'task' && !props.internalThread) {
    line = t('session.collaboration.discussion.controls.taskAudience');
  } else if (mentioned !== null) {
    line = source
      ? t('session.collaboration.discussion.controls.internalAgentGuard', { source })
      : t('session.collaboration.discussion.controls.internalAgentGuardUnnamed');
  } else if (props.shared) {
    line = source
      ? t('session.collaboration.discussion.controls.internalAudienceShared', { source })
      : t('session.collaboration.discussion.controls.internalAudienceSharedUnnamed');
  } else {
    line = t('session.collaboration.discussion.controls.internalAudiencePersonal');
  }
  // Switching sides crossfades this line in place; nothing around it moves.
  return (
    <WordCrossFade wordKey={props.mode}>
      <Text testID={props.testID} variant="meta" style={styles.note}>{line}</Text>
    </WordCrossFade>
  );
}

const styles = StyleSheet.create((theme) => ({
  root: { gap: theme.space.s8, alignSelf: 'stretch' },
  timeline: { alignSelf: 'stretch' },
  secondary: { color: theme.colors.text.secondary },
  // Under the card, a breath below its edge, on its text's inset.
  note: { color: theme.colors.text.tertiary, paddingTop: theme.space.s6, paddingHorizontal: theme.space.s4 },
}));
