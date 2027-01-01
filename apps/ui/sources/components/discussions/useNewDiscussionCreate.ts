import * as React from 'react';
import { canonicalSessionDraftAddressV2 } from '@happier-dev/protocol/drafts/sessionDraftsV2';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import {
  DEFAULT_DOC_PASSAGE_DISCUSSION_TITLE_V1,
  deriveDocCommentDiscussionCreationLocalIdV1,
} from '@happier-dev/protocol/artifacts/artifactCollaborationActionsV1';
import { defaultDiscussionTaskTitleV1 } from '@happier-dev/protocol/actions/discussionActionFamily';
import {
  readDiscussionMentionedParticipantIdsV1,
  readDiscussionMessagePartsV1,
  type DiscussionMessageContentV1,
} from '@happier-dev/protocol/discussions/content';
import type { DiscussionOpenedSummaryV1 } from '@happier-dev/protocol/discussions/actions';
import type { DiscussionMessageRefV1 } from '@happier-dev/protocol/discussions/messageRefs';
import type { DiscussionAnchorV1 } from '@happier-dev/protocol/discussions/replyTargets';
import type { DiscussionInitialParticipantV1 } from '@happier-dev/protocol/discussions/participants';
import { isInternalTaskReferenceV1 } from '@happier-dev/protocol/tasks/entryRefV1';

import type { ExpressionAttachmentDelivery } from '@/components/expressions/expressionChoice';
import { usePluginSurfaceAccountEncryptionMode } from '@/components/plugins/surfaces/pluginSurfaceContext';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { Modal } from '@/modal';
import { randomUUID } from '@/platform/randomUUID';
import { createDiscussionClient } from '@/sync/api/discussions/discussionActions';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { ServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import type { DiscussionRepository } from '@/sync/ops/discussions/discussionRepository';
import {
  discussionMutationBlocksComposer,
  isDiscussionSourceContentRefusal,
} from '@/sync/ops/discussions/discussionRepository';
import { getDiscussionRepository } from '@/sync/ops/discussions/discussionRepositoryRegistry';
import { useDiscussionRepositorySnapshot } from '@/sync/ops/discussions/useDiscussionRepositorySnapshot';
import { t } from '@/text';

import {
  readDiscussionContentPassage,
  resolveDiscussionCreationTitle,
} from './discussionComposerDocument';
import type {
  DiscussionDetailsTarget,
  DiscussionHomeAddress,
} from './discussionDetailsTarget';
import type { DiscussionAttachmentSendSubmission } from './useDiscussionAttachmentDrafts';
import { useDiscussionDraft } from './useDiscussionDraft';

function initialParticipantsForAnchor(
  anchor: DiscussionAnchorV1 | undefined,
  participants: readonly DiscussionInitialParticipantV1[] = [],
) {
  // A native Task supplies Account access. The comment can still mention those Accounts.
  const allowed = anchor?.kind === 'task' && isInternalTaskReferenceV1(anchor.entry)
    ? participants.filter(participant => participant.kind !== 'account')
    : participants;
  return allowed.length > 0 ? { participants: allowed } : {};
}

/** The Home's Discussion repository for this Account, mounted on one Discussion or on the list. */
export function useDiscussionRepository(
  scope: ServerAccountScope,
  address: DiscussionHomeAddress,
  accountLifetime: ServerCredentialAccountScopeBinding,
  discussionId?: string,
  active = true,
  mount = true,
): readonly [
  DiscussionRepository,
  ReturnType<typeof createDiscussionClient>,
] {
  const client = React.useMemo(
    () => createDiscussionClient({ scope, availability: 'available' }),
    [scope],
  );
  const repository = React.useMemo(
    () =>
      getDiscussionRepository({
        scope,
        address,
        client,
        accountLifetime,
      }),
    [accountLifetime, address, client, scope],
  );
  React.useEffect(
    () =>
      mount
        ? repository.mount(
            discussionId
              ? { discussionId, projection: active ? undefined : 'summary' }
              : undefined,
          )
        : undefined,
    [active, discussionId, mount, repository],
  );
  return [repository, client];
}

/**
 * Creating a Discussion from its `newDiscussion` draft: the one create path for the new-Discussion page and
 * a Doc's inline comment. The first message and title go out as one create with stable local ids; a retry
 * reuses them, a refusal mints fresh ones, and confirmation activates the thread before local draft cleanup.
 */
export function useNewDiscussionCreate(
  params: Readonly<{
    scope: ServerAccountScope;
    address: DiscussionHomeAddress;
    accountLifetime: ServerCredentialAccountScopeBinding;
    draftId?: string;
    anchor?: Extract<DiscussionDetailsTarget, { kind: 'new' }>['anchor'];
    onCreated?: (
      discussion: DiscussionOpenedSummaryV1,
      passageRoot?: DiscussionMessageRefV1,
    ) => void;
  }>,
) {
  const draftAddress = React.useMemo(
    () => ({
      kind: 'newDiscussion' as const,
      ...(params.draftId === undefined ? {} : { draftId: params.draftId }),
    }),
    [params.draftId],
  );
  const draft = useDiscussionDraft({
    scope: params.scope,
    address: draftAddress,
    composer: false,
  });
  const anchor = params.anchor;
  const anchoredTitle = draft.passage ? DEFAULT_DOC_PASSAGE_DISCUSSION_TITLE_V1
    : anchor?.kind === 'task' ? defaultDiscussionTaskTitleV1(anchor.entry) : null;
  const expressionMediaDelivery: ExpressionAttachmentDelivery =
    anchoredTitle || resolveDiscussionCreationTitle({ title: draft.title, text: '' }) ? 'send' : 'draft';
  const resolveAccountMode = React.useCallback(async (signal: AbortSignal) => {
    const context = await captureLazyActionAccountContext(params.scope.serverId, signal, undefined, params.scope);
    try {
      return await context.resolveAccountMode(signal);
    } finally {
      context.dispose();
    }
  }, [params.scope]);
  const accountMode = usePluginSurfaceAccountEncryptionMode({
    accountLifetime: draft.itemEncryptionMode === 'plain' ? params.accountLifetime : null,
    resolveMode: resolveAccountMode,
  });
  const docCommentPlain = draft.itemEncryptionMode === 'plain';
  const commentStorageNotice = docCommentPlain && accountMode.status === 'ready' && accountMode.mode === 'e2ee'
    ? t('artifacts.browser.passage.plainCommentNotice') : null;
  // Anchored inline comments (e.g. a Task or Doc margin) never appear in the Home Discussions list,
  // so opening an inline composer must not eagerly mount Account-wide Discussions list syncing.
  const [repository] = useDiscussionRepository(
    params.scope,
    params.address,
    params.accountLifetime,
    undefined,
    true,
    params.anchor === undefined,
  );
  const snapshot = useDiscussionRepositorySnapshot(repository);
  const restoredAttempt =
    draft.pendingMutationAttempt?.kind === 'create'
      ? draft.pendingMutationAttempt
      : null;
  const ids = React.useRef({
    creationLocalId: restoredAttempt?.creationLocalId ?? randomUUID(),
    messageLocalId: restoredAttempt?.messageLocalId ?? randomUUID(),
  });
  const capture = React.useRef<ReturnType<
    typeof draft.captureSubmittedCurrentness
  > | null>(null);
  const completed = React.useRef(false);
  const createdNotified = React.useRef(false);
  const [titleRequired, setTitleRequired] = React.useState(false);
  const draftKey = canonicalSessionDraftAddressV2(draftAddress);
  const recoveredMutation =
    Object.values(snapshot.mutations).find(
      (item) =>
        item.kind === 'create' &&
        (item.draftSubmission
          ? canonicalSessionDraftAddressV2(item.draftSubmission.address) ===
            draftKey
          : params.draftId === undefined),
    ) ?? null;
  const activeCreationLocalId =
    recoveredMutation?.localId ?? ids.current.creationLocalId;
  const mutation = snapshot.mutations[activeCreationLocalId] ?? null;
  const composerBlocked = discussionMutationBlocksComposer(mutation);
  const accessRevoked =
    snapshot.lists.active.status === 'revoked' ||
    snapshot.lists.archived.status === 'revoked';
  const sourceRefused =
    draft.passage !== null &&
    mutation?.status === 'failed' &&
    isDiscussionSourceContentRefusal(mutation.errorCode) &&
    mutation.content !== null &&
    mutation.content !== undefined &&
    sameStrictJsonValue(
      readDiscussionContentPassage(mutation.content),
      draft.passage,
    );
  const listStatus = snapshot.lists.active.status;
  // A standalone draft can still be edited locally and its create waits for the Home to reconnect.
  const offlineBlocked = params.anchor !== undefined &&
    (draft.status === 'offline' || listStatus === 'offline');
  const composerDisabled = offlineBlocked ||
    draft.status === 'error' || draft.status === 'conflict' ||
    listStatus === 'locked' || listStatus === 'error';
  const createDisabled = composerBlocked || composerDisabled || (docCommentPlain && accountMode.status !== 'ready');
  const createUnavailableLabel =
    offlineBlocked
      ? t('session.collaboration.discussion.offline')
      : listStatus === 'locked'
        ? t('session.access.preparing')
        : // The draft is retained locally and the conversation still works:
          // the only lost capability is syncing this draft to other devices.
          draft.status === 'unsupported'
          ? t('sessionDrafts.status.unsupported')
          : draft.status === 'error' || listStatus === 'error'
            ? t('session.collaboration.discussion.loadError')
            : null;
  const onCreated = params.onCreated;
  const finish = React.useCallback(
    async function finish(discussion: DiscussionOpenedSummaryV1) {
      if (completed.current) return;
      completed.current = true;
      const submitted =
        repository.getSnapshot().mutations[activeCreationLocalId]
          ?.draftSubmission ?? capture.current;
      const root = repository
        .getSnapshot()
        .threads[discussion.id]?.messages.find(
          (message) => message.replyTarget?.kind === 'doc_passage',
        );
      // Route replacement follows confirmed creation; local draft cleanup is persistence work.
      repository.acknowledgeObservedSuccess(activeCreationLocalId);
      const cleanup = submitted ? draft.clearAfterObservedSuccess(submitted, discussion.id) : undefined;
      if (!createdNotified.current) {
        createdNotified.current = true;
        onCreated?.(discussion, root?.messageRef);
      }
      try {
        await cleanup;
      } catch {
        // The create is committed. Retry only its local clear, never the create,
        // and keep observation effects from repeatedly retrying a failed device write.
        Modal.alert(t('common.error'), t('errors.operationFailed'), [
          {
            text: t('common.retry'),
            onPress: () => {
              completed.current = false;
              void finish(discussion);
            },
          },
        ]);
        return;
      }
    },
    [activeCreationLocalId, draft, onCreated, repository],
  );
  // The repository's own settled create names its thread. The Home list never lists an item's or a Doc's
  // comments, so for an anchored first comment that settled create is the only place the new thread appears.
  const createdSummary =
    mutation?.status === 'observed_success' && mutation.discussionId
      ? (snapshot.threads[mutation.discussionId]?.summary ?? null)
      : null;
  React.useEffect(() => {
    if (createdSummary) void finish(createdSummary);
  }, [createdSummary, finish]);
  React.useEffect(() => {
    if (!restoredAttempt || snapshot.mutations[restoredAttempt.creationLocalId])
      return;
    if (draft.submitted?.attemptLocalId !== restoredAttempt.creationLocalId)
      return;
    const content = draft.submitted.content;
    const title = draft.submitted.title;
    if (!title) return;
    repository.adoptPendingIntent({
      kind: 'create',
      creationLocalId: restoredAttempt.creationLocalId,
      messageLocalId: restoredAttempt.messageLocalId,
      expectedItemEncryptionMode: restoredAttempt.expectedItemEncryptionMode,
      title,
      content,
      ...readDiscussionMentionedParticipantIdsV1(content),
      ...(restoredAttempt.anchor ? { anchor: restoredAttempt.anchor } : {}),
      ...initialParticipantsForAnchor(restoredAttempt.anchor, restoredAttempt.participants),
      ...(restoredAttempt.replyTarget
        ? { replyTarget: restoredAttempt.replyTarget }
        : {}),
      draftSubmission: {
        scope: params.scope,
        address: draftAddress,
        currentness: restoredAttempt.currentness,
      },
    }, restoredAttempt.retryOnReconnect);
  }, [
    draft.submitted,
    draftAddress,
    params.scope,
    repository,
    restoredAttempt,
    snapshot.mutations,
  ]);
  const dismissRefusal = React.useCallback(() => {
    if (mutation?.status !== 'failed') return;
    repository.dismissFailure(mutation.localId);
    createdNotified.current = false;
    // A refused identity is never reused: the retained draft goes out as a fresh attempt.
    ids.current = {
      creationLocalId: randomUUID(),
      messageLocalId: randomUUID(),
    };
  }, [mutation, repository]);
  const serverId = params.scope.serverId;
  const submit = React.useCallback(
    async (
      textContent: DiscussionMessageContentV1,
      attachments?: DiscussionAttachmentSendSubmission,
    ) => {
      if (composerBlocked) {
        attachments?.settle('failed', 'canceled');
        return;
      }
      const content = draft.prepareContent(textContent);
      const title = resolveDiscussionCreationTitle({
        title: draft.title,
        // A Task's comments are named after the Task, never after the first thing somebody wrote there.
        text: anchor?.kind === 'task' ? '' : readDiscussionMessagePartsV1(content)
          .map((part) => (part.t === 'text' ? part.text : ''))
          .join(''),
      }) ?? anchoredTitle;
      if (!title) {
        setTitleRequired(true);
        attachments?.settle('failed', 'canceled');
        return;
      }
      setTitleRequired(false);
      if (mutation) dismissRefusal();
      if (draft.passage)
        ids.current = {
          ...ids.current,
          creationLocalId: deriveDocCommentDiscussionCreationLocalIdV1({
            ref: { ...draft.passage.ref, serverId },
            localId: ids.current.messageLocalId,
          }),
        };
      // Who the person chose to invite goes with this one create, and its retry reuses them.
      const participants = initialParticipantsForAnchor(anchor, draft.participants);
      const itemMode = draft.passage && draft.itemEncryptionMode ? { expectedItemEncryptionMode: draft.itemEncryptionMode } : {};
      const draftSubmission = draft.captureSubmittedCurrentness(
        {
          kind: 'create',
          ...ids.current,
          ...(anchor ? { anchor } : {}),
          ...participants,
          ...itemMode,
        },
        { content, composed: textContent, title },
      );
      capture.current = draftSubmission;
      await repository.create({
        ...ids.current,
        title,
        content,
        ...readDiscussionMentionedParticipantIdsV1(content),
        ...(anchor ? { anchor } : {}),
        ...participants,
        ...itemMode,
        draftSubmission,
        ...(attachments ? { attachmentSources: attachments.sources, settleAttachments: attachments.settle } : {}),
      });
    },
    [
      anchor,
      anchoredTitle,
      composerBlocked,
      dismissRefusal,
      draft,
      mutation,
      repository,
      serverId,
    ],
  );
  const retry = React.useCallback(
    () => void repository.retry(activeCreationLocalId),
    [activeCreationLocalId, repository],
  );
  return {
    draftAddress,
    draft,
    mutation,
    accessRevoked,
    sourceRefused,
    createDisabled,
    composerDisabled,
    createUnavailableLabel,
    commentStorageNotice,
    expressionMediaDelivery,
    titleRequired,
    setTitleRequired,
    dismissRefusal,
    submit,
    retry,
  };
}
