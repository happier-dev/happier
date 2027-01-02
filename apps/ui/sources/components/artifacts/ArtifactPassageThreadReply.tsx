import * as React from 'react';
import { View } from 'react-native';
import type { DiscussionPublicReviewLinkV1 } from '@happier-dev/protocol/discussions/models';
import type { DiscussionParticipantRefV1 } from '@happier-dev/protocol/discussions/references';
import { DiscussionComposer, type DiscussionComposerValue } from '@/components/discussions/DiscussionComposer';
import { discussionFailureLabel, itemDiscussionSendRecoveryLabel, isPlainItemDiscussion } from '@/components/discussions/discussionFailureLabel';
import { prepareDiscussionParticipantMentions, type DiscussionParticipantMentionPreparation } from '@/components/discussions/prepareDiscussionParticipantMentions';
import { createDiscussionPassageBadge, createDiscussionReplyBadge } from '@/components/discussions/discussionComposerContextItems';
import { resolveDiscussionMessageSpeakerLabel, projectDiscussionMessageReferences } from '@/components/discussions/discussionTimelineProjection';
import { useDiscussionDraft } from '@/components/discussions/useDiscussionDraft';
import { useDiscussionParticipantManagement } from '@/components/discussions/useDiscussionParticipantManagement';
import { describeDiscussionGuestReply, useDiscussionGuestComposer } from '@/components/discussions/discussionGuestReply';
import { useDiscussionPost } from '@/components/discussions/useDiscussionPost';
import { useDiscussionRecipientSelection } from '@/components/discussions/useDiscussionRecipientSelection';
import { useShareViewerProfile } from '@/components/sharing/useShareViewerProfile';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { formatAccountDisplayName } from '@/sync/domains/account/formatAccountDisplayName';
import { createDiscussionClient } from '@/sync/api/discussions/discussionActions';
import { useServerCredentialAccountScopeBinding, type ServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { getDiscussionRepository } from '@/sync/ops/discussions/discussionRepositoryRegistry';
import { useDiscussionComposerSnapshot } from '@/sync/ops/discussions/useDiscussionRepositorySnapshot';
import { t } from '@/text';

/** A public link's guest whose comment the card shows; the answer goes to them through that link. */
export type ArtifactPassageThreadGuest = Readonly<{ messageId: string; name: string; link: DiscussionPublicReviewLinkV1 | null }>;

/** Selecting an existing passage thread opens the same private draft and post lifecycle as its page. */
export function ArtifactPassageThreadReply(props: Readonly<{
    serverId: string;
    discussionId: string;
    guest?: ArtifactPassageThreadGuest;
    resolveAccountLabel(accountId: string): string | null;
    resolveSessionLabel(sessionId: string): string | null;
    onOpen(): void;
}>) {
    const { binding } = useServerCredentialAccountScopeBinding(props.serverId);
    return binding ? <Reply key={JSON.stringify([binding.scope.serverId, binding.scope.accountId, props.discussionId])}
        {...props} binding={binding} /> : null;
}

function Reply(props: Readonly<{
    binding: ServerCredentialAccountScopeBinding;
    discussionId: string;
    guest?: ArtifactPassageThreadGuest;
    resolveAccountLabel(accountId: string): string | null;
    resolveSessionLabel(sessionId: string): string | null;
    onOpen(): void;
}>) {
    const { binding, discussionId, guest } = props;
    const address = React.useMemo(() => ({ serverId: binding.scope.serverId }), [binding.scope.serverId]);
    const client = React.useMemo(() => createDiscussionClient({ scope: binding.scope, availability: 'available' }), [binding.scope]);
    const repository = React.useMemo(() => getDiscussionRepository({ scope: binding.scope, address, client, accountLifetime: binding }),
        [address, binding, client]);
    const snapshot = useDiscussionComposerSnapshot(repository, discussionId);
    const summary = snapshot.thread?.summary ?? null;
    const guestMessageId = guest?.messageId;
    // Every guest of a link is in its one Discussion, so an answer is drafted at the comment it answers.
    const draftAddress = React.useMemo(() => ({ kind: 'discussion' as const, discussionId,
        ...(guestMessageId === undefined ? {} : { messageId: guestMessageId }) }), [discussionId, guestMessageId]);
    const storedDraft = useDiscussionDraft({ scope: binding.scope, address: draftAddress, accountLifetime: binding });
    const draft = React.useMemo(() => guestMessageId === undefined ? storedDraft
        : { ...storedDraft, replyTarget: { kind: 'message' as const, messageId: guestMessageId } }, [guestMessageId, storedDraft]);
    const participants = useDiscussionParticipantManagement({ accountLifetime: binding, discussionId, repository, summary,
        enabled: snapshot.thread?.status !== 'revoked' });
    const roster = participants.roster;
    const label = React.useCallback((participant: DiscussionParticipantRefV1) => {
        if (participant.kind === 'session') return props.resolveSessionLabel(participant.sessionId)
            ?? t('session.collaboration.discussion.participants.session');
        const grant = roster?.grants.find(entry => entry.principal.kind === 'account' && entry.principal.accountId === participant.accountId);
        return props.resolveAccountLabel(participant.accountId) ?? grant?.display.name ?? grant?.display.username ?? t('session.collaboration.unnamed');
    }, [props.resolveAccountLabel, props.resolveSessionLabel, roster?.grants]);
    const recipients = useDiscussionRecipientSelection({ draft, roster, ensureRoster: participants.ensureRoster, label });
    const viewerProfile = useShareViewerProfile(binding.scope);
    const postable = summary?.archivedAt === null && summary.capabilities.postMessages;
    const { mutation, composerDisabled, sendDisabled, isSending, send, dismissRefusal } = useDiscussionPost({ scope: binding.scope, discussionId, repository,
        mutations: snapshot.mutations, messages: snapshot.thread?.messages ?? [], draft, draftAddress,
        canPost: postable, threadStatus: snapshot.thread?.status, recipientSelection: recipients, keepComposerOnReconnect: true,
        publicReviewName: formatAccountDisplayName(viewerProfile ?? {}) ?? t('teams.role.owner') });
    const [mentionFailure, setMentionFailure] = React.useState<Extract<DiscussionParticipantMentionPreparation, { kind: 'refused' }>['outcome'] | null>(null);
    const prepareParticipantMentions = React.useCallback(async (document: DiscussionComposerValue, isCurrent: () => boolean) => {
        setMentionFailure(null);
        const result = await prepareDiscussionParticipantMentions({ document, discussionId, repository, inviteExecutable: participants.inviteExecutable,
            isCurrent: () => binding.isCurrent() && isCurrent() });
        if (result.kind === 'ready') return result.content;
        if (binding.isCurrent() && isCurrent()) setMentionFailure(result.outcome);
        return null;
    }, [binding, discussionId, participants.inviteExecutable, repository]);
    const { text, mentions, attachments } = draft;
    const value = React.useMemo(() => ({ text, mentions, attachments }), [text, mentions, attachments]);
    const contextItems = React.useMemo(() => {
        const items: ReturnType<typeof createDiscussionReplyBadge>[] = [];
        // The card itself is the comment being answered.
        if (guestMessageId !== undefined) return items;
        if (draft.replyTarget?.kind === 'message') {
            const messageId = draft.replyTarget.messageId;
            const message = snapshot.thread?.messages.find(item => item.id === messageId);
            items.push(createDiscussionReplyBadge({
                authorLabel: message ? resolveDiscussionMessageSpeakerLabel(message, { account: props.resolveAccountLabel,
                    session: props.resolveSessionLabel, workflowRun: () => null }) : null,
                text: message?.content ? projectDiscussionMessageReferences(message.content, {
                    account: props.resolveAccountLabel, session: props.resolveSessionLabel }).readableText : null,
                onOpen: props.onOpen, onRemove: () => draft.setReplyTarget(null),
            }));
        }
        if (draft.passage) items.push(createDiscussionPassageBadge({ passage: draft.passage,
            onOpen: props.onOpen, onRemove: () => draft.setPassage(null) }));
        return items;
    }, [draft.passage, draft.replyTarget, draft.setPassage, draft.setReplyTarget, guestMessageId, props.onOpen, props.resolveAccountLabel, props.resolveSessionLabel, snapshot.thread?.messages]);
    const externalComment = useDiscussionGuestComposer({ guestName: guest?.name ?? null, disabled: sendDisabled, send });
    const guestNotice = guest ? <SurfaceStateCard testID="artifact:passage-thread.guest-reply" size="line" kind="empty" iconName="arrow-square-out"
        accessibilitySemantics="status" title={describeDiscussionGuestReply(guest.link, guest.name)} /> : null;
    if (guest && !guest.link) return guestNotice;
    if (!postable) return null;
    const failed = mutation?.status === 'failed';
    const unknown = mutation?.status === 'outcome_unknown';
    return <View testID={`artifact:passage-thread:${discussionId}.composer`}>
        {mentionFailure ? <SurfaceStateCard size="line" kind="warning" title={mentionFailure.kind === 'failed' ? discussionFailureLabel(mentionFailure.errorCode)
            : mentionFailure.kind === 'approval_request_created' ? t('approvals.status.open') : t('session.collaboration.discussion.deliveryUnknown')}
            action={{ label: t('artifacts.browser.passage.openConversation'), onPress: props.onOpen }} /> : null}
        {mutation && (failed || unknown) ? <SurfaceStateCard size="line" kind="warning"
            title={failed ? itemDiscussionSendRecoveryLabel(mutation, { plainItemReply: !guest && isPlainItemDiscussion(summary) }) ?? discussionFailureLabel(mutation.errorCode) : t('session.collaboration.discussion.deliveryUnknown')}
            action={failed && mutation.recovery === 'dismiss'
                ? { label: t('session.collaboration.discussion.dismiss'), onPress: dismissRefusal }
                : { label: t('session.collaboration.discussion.retry'), onPress: () => { void repository.retry(mutation.localId); } }} /> : null}
        {guestNotice}
        <DiscussionComposer scope={binding.scope} accountLifetime={binding} address={address} discussionId={discussionId}
            roster={roster} onRefreshParticipants={participants.refresh} ensureParticipantRoster={participants.ensureRoster} availability="available"
            disabled={composerDisabled} isSendDisabled={sendDisabled} isSending={isSending} value={value} onChange={draft.setComposer} externalComment={externalComment}
            onSend={(content, attachments) => { void send(content, attachments); }} draftAddress={draftAddress}
            prepareParticipantMentions={prepareParticipantMentions} recipients={recipients} contextItems={contextItems} focusOnOpen
            placeholder={t('artifacts.browser.passage.replyPlaceholder')} panelPresentation="embedded" />
    </View>;
}
