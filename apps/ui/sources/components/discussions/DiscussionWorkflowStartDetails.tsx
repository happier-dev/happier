import * as React from 'react';
import type { DiscussionAddressV1 } from '@happier-dev/protocol/discussions';
import { normalizeAuthoredExecutableParticipantSelectionV1 } from '@happier-dev/protocol/discussions/executableParticipants';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { DetailsSurfaceRenderInputV1 } from '@/components/appShell/panes/details/surfaces';
import { DetailsSurfaceFallback } from '@/components/appShell/panes/details/surfaces/DetailsSurfaceFallback';
import { WorkflowProjectTargetControl } from '@/components/workflows/editor/WorkflowProjectTargetControl';
import { WorkflowStartDetailsBody, isWorkflowStartResource,
    type WorkflowStartResource } from '@/components/workflows/run/WorkflowStartDetails';
import { createWorkflowRunPeekDetailsTab } from '@/components/sessions/work/createWorkflowRunPeekDetailsTab';
import { createDiscussionClient, type DiscussionExecutableParticipantInviteOutcome } from '@/sync/api/discussions/discussionActions';
import type { ServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { useServerCredentialAccountScopeBindings } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { WorkflowActionError } from '@/sync/domains/workflows/workflowActionError';
import type { DiscussionRepository } from '@/sync/ops/discussions/discussionRepository';
import { discussionMutationBlocksComposer } from '@/sync/ops/discussions/discussionRepository';
import { getDiscussionRepository } from '@/sync/ops/discussions/discussionRepositoryRegistry';
import { useDiscussionRepositorySnapshot } from '@/sync/ops/discussions/useDiscussionRepositorySnapshot';
import { composerReferencesFromStructuredMentions, composerStructuredMentionsFromReferences,
    placePositionlessComposerReferences } from '@/components/sessions/composer/composerScopeAdapters';
import { readSessionDisplayTitle } from '@/utils/sessions/sessionDisplayTitle';
import { prepareDiscussionParticipantMentions } from './prepareDiscussionParticipantMentions';
import { readCurrentDiscussionComposer, useDiscussionDraft } from './useDiscussionDraft';
import { useDiscussionWorkflowRunStarted } from './useDiscussionManagedWorkflowRuns';
import { useDiscussionWorkflowProject } from './useDiscussionWorkflowProject';
import { buildDiscussionWorkflowQuestionLocalId } from '@happier-dev/protocol/workflows/workflowInvocationIdentityV1';

type DiscussionWorkflowStartResource = WorkflowStartResource & Readonly<{
    origin: Readonly<{ kind: 'discussion'; discussion: DiscussionAddressV1 }>;
}>;

export function isDiscussionWorkflowStartResource(value: unknown): value is DiscussionWorkflowStartResource {
    return isWorkflowStartResource(value) && value.origin?.kind === 'discussion';
}

/** IDs are retained in Details; the mounted body acquires its own Account, draft and post owner. */
export function DiscussionWorkflowStartDetails(props: Readonly<{ input: DetailsSurfaceRenderInputV1 }>) {
    const resource = props.input.tab.resource;
    if (!isDiscussionWorkflowStartResource(resource)) return null;
    return <DiscussionWorkflowStartAccount input={props.input} resource={resource} />;
}

function DiscussionWorkflowStartAccount(props: Readonly<{
    input: DetailsSurfaceRenderInputV1;
    resource: DiscussionWorkflowStartResource;
}>) {
    const serverIds = React.useMemo(() => [props.resource.origin.discussion.serverId], [props.resource.origin.discussion.serverId]);
    const bindings = useServerCredentialAccountScopeBindings(serverIds);
    const binding = [...bindings.values()][0];
    return binding ? <DiscussionWorkflowStartBody
        key={JSON.stringify([binding.scope.serverId, binding.scope.accountId, props.resource.origin.discussion.discussionId])}
        {...props} accountLifetime={binding} />
        : <DetailsSurfaceFallback status="missing" />;
}

function DiscussionWorkflowStartBody(props: Readonly<{
    input: DetailsSurfaceRenderInputV1;
    resource: DiscussionWorkflowStartResource;
    accountLifetime: ServerCredentialAccountScopeBinding;
}>) {
    const { accountLifetime } = props;
    const discussionId = props.resource.origin.discussion.discussionId;
    const discussion = React.useMemo(() => ({ serverId: accountLifetime.scope.serverId, discussionId }), [accountLifetime.scope.serverId, discussionId]);
    const address = React.useMemo(() => ({ serverId: discussion.serverId }), [discussion.serverId]);
    const client = React.useMemo(() => createDiscussionClient({ scope: accountLifetime.scope, availability: 'available' }), [accountLifetime.scope]);
    const repository = React.useMemo(() => getDiscussionRepository({ scope: accountLifetime.scope, address, client, accountLifetime }),
        [accountLifetime, address, client]);
    React.useEffect(() => {
        const unmount = repository.mount({ discussionId, projection: 'summary' });
        if (!repository.getSnapshot().threads[discussionId]?.summary) void repository.refreshSummary(discussionId);
        return unmount;
    }, [discussionId, repository]);
    const snapshot = useDiscussionRepositorySnapshot(repository);
    const thread = snapshot.threads[discussionId];
    const draftAddress = React.useMemo(() => ({ kind: 'discussion' as const, discussionId }), [discussionId]);
    const draft = useDiscussionDraft({ scope: accountLifetime.scope, address: draftAddress, accountLifetime });
    const [retained] = React.useState(() => ({
        text: draft.text, mentions: draft.mentions, currentness: draft.captureSubmittedCurrentness().currentness,
    }));
    const placement = useDiscussionWorkflowProject(accountLifetime);
    const publishStarted = useDiscussionWorkflowRunStarted({ discussion, accountLifetime });
    const onComplete = React.useMemo(() => ({ kind: 'originating_discussion' as const }), []);
    const prepareOrigin = React.useCallback<NonNullable<React.ComponentProps<typeof WorkflowStartDetailsBody>['prepareOrigin']>>(async request => {
        if (!accountLifetime.isCurrent()) throw new WorkflowActionError({ message: 'action_account_scope_changed', rawCode: 'action_account_scope_changed' });
        const localId = buildDiscussionWorkflowQuestionLocalId(request.runId);
        if (request.supersededRunId !== undefined) {
            repository.supersedePost(discussionId, buildDiscussionWorkflowQuestionLocalId(request.supersededRunId));
        }
        const snapshot = repository.getSnapshot();
        const thread = snapshot.threads[discussionId];
        const otherPosts = Object.values(snapshot.mutations).filter(mutation => mutation.kind === 'post'
            && mutation.discussionId === discussionId && mutation.localId !== localId);
        const occupied = otherPosts.some(discussionMutationBlocksComposer);
        if (occupied || !thread?.summary?.capabilities.postMessages || thread.summary.archivedAt !== null) throw new Error('discussion_post_unavailable');
        const committed = repository.readOwnPost(discussionId, localId);
        if (committed) return { kind: 'discussion', discussion, addressingMessageId: committed.id };
        const pending = snapshot.mutations[localId];
        if (pending?.kind === 'post' && pending.discussionId === discussionId
            && (pending.status === 'checking' || pending.status === 'outcome_unknown' || pending.status === 'observed_success')) {
            if (pending.status !== 'observed_success') {
                const outcome = await repository.retry(localId, undefined, { waitForObservation: true });
                if (outcome.kind === 'failed') throw discussionWorkflowActionError(outcome);
                if (outcome.kind === 'approval_request_created') {
                    throw discussionWorkflowActionError({ ...outcome, actionId: 'discussion.post' });
                }
            }
            if (!accountLifetime.isCurrent()) throw new WorkflowActionError({ message: 'action_account_scope_changed', rawCode: 'action_account_scope_changed' });
            return { kind: 'discussion', discussion, addressingMessageId: committedPostId(repository, discussionId, localId) };
        }
        // Choosing a Session to answer brings it into the Discussion, exactly as Invite does.
        // Before the question is posted, so a refused Session leaves no unanswered question behind.
        const askedSessionIds = [...new Set(Object.values(request.inputs ?? {}).flat()
            .map(normalizeAuthoredExecutableParticipantSelectionV1)
            .flatMap(selection => selection?.kind === 'session' ? [selection.session.sessionId] : []))];
        const invitations = await Promise.all(askedSessionIds.map(async sessionId => ({ sessionId,
            outcome: await repository.inviteExecutableParticipant({ discussionId,
                selection: { kind: 'session', session: { serverId: discussion.serverId, sessionId } } }) })));
        for (const { sessionId, outcome } of invitations) {
            if (outcome.kind === 'succeeded') continue;
            const participantLabel = readSessionDisplayTitle({ serverId: discussion.serverId, sessionId }) ?? sessionId;
            throw discussionWorkflowActionError(outcome, participantLabel);
        }
        const composer = request.submittedDraft === null ? readCurrentDiscussionComposer(accountLifetime.scope, draftAddress) : retained;
        const submittedDraft = request.submittedDraft ?? composer.text;
        const previousOrigin = request.previousOrigin;
        const postedQuestion = previousOrigin?.kind === 'discussion'
            ? thread.messages.find(message => message.id === previousOrigin.addressingMessageId
                && message.authorAccountId === accountLifetime.scope.accountId) : undefined;
        if (postedQuestion && !submittedDraft.trim()) {
            return { kind: 'discussion', discussion, addressingMessageId: postedQuestion.id };
        }
        // The question field returns text alone, after any number of edits: each mention is placed where its token still stands.
        const mentions = composerStructuredMentionsFromReferences({ existing: composer.mentions,
            references: placePositionlessComposerReferences({ text: submittedDraft,
                references: composerReferencesFromStructuredMentions({ text: composer.text, mentions: composer.mentions }) }) });
        const prepared = await prepareDiscussionParticipantMentions({
            document: { text: submittedDraft, mentions }, discussionId, repository,
            inviteExecutable: (selection, options) => repository.inviteExecutableParticipant({ discussionId, selection, ...options }),
            isCurrent: () => accountLifetime.isCurrent(),
            alreadyAskedSessionIds: askedSessionIds,
        }).catch(() => {
            throw new WorkflowActionError({ message: 'discussion_invalid_content', rawCode: 'discussion_invalid_content' });
        });
        if (prepared.kind === 'refused') throw discussionWorkflowActionError(prepared.outcome);
        const { content } = prepared;
        if (postedQuestion && sameStrictJsonValue(content, postedQuestion.content)) {
            return { kind: 'discussion', discussion, addressingMessageId: postedQuestion.id };
        }
        if (otherPosts.length > 0) {
            draft.releaseSubmittedAttempt();
            for (const refusal of otherPosts) repository.dismissFailure(refusal.localId);
        }
        const draftSubmission = draft.captureSubmittedCurrentness({ kind: 'post', discussionId, localId },
            { content, ...(request.submittedDraft === null ? {} : { retainedCurrentness: retained.currentness }) });
        const outcome = await repository.post({ discussionId, localId, content, draftSubmission }, undefined, { waitForObservation: true });
        if (outcome.kind === 'failed') throw discussionWorkflowActionError(outcome);
        if (outcome.kind === 'approval_request_created') {
            throw discussionWorkflowActionError({ ...outcome, actionId: 'discussion.post' });
        }
        if (!accountLifetime.isCurrent()) throw new WorkflowActionError({ message: 'action_account_scope_changed', rawCode: 'action_account_scope_changed' });
        const messageId = outcome.kind === 'succeeded' ? outcome.value.message.id
            : committedPostId(repository, discussionId, localId);
        return { kind: 'discussion', discussion, addressingMessageId: messageId };
    }, [accountLifetime, discussion, discussionId, draft, draftAddress, repository, retained]);
    const onStarted = React.useCallback<React.ComponentProps<typeof WorkflowStartDetailsBody>['onStarted']>((result, serverId) => {
        publishStarted(result);
        props.input.callbacks.replaceTab?.(props.input.tab.key,
            createWorkflowRunPeekDetailsTab({ runId: result.run.id, serverId, title: props.input.tab.title }), { intent: 'pinned' });
    }, [props.input.callbacks, props.input.tab.key, props.input.tab.title, publishStarted]);
    if (!props.resource.source) return <DetailsSurfaceFallback status="missing" />;
    if (!thread?.summary) return <DetailsSurfaceFallback
        status={!thread || thread.status === 'idle' || thread.status === 'loading' ? 'pending' : 'stale'}
        reason={thread?.errorCode} onRetry={() => { void repository.refreshSummary(discussionId); }} />;
    return <WorkflowStartDetailsBody source={props.resource.source} accountLifetime={accountLifetime} intentKey={props.input.tab.key}
        retainedDraft={retained.text} project={placement.project} prepareOrigin={prepareOrigin} onComplete={onComplete} onStarted={onStarted}>
        <WorkflowProjectTargetControl purpose="workflow" accountLifetime={accountLifetime} target={placement.target} machines={placement.machines}
            machineName={placement.machineName} onChange={placement.choose} testIDPrefix="discussion-workflow-start" />
    </WorkflowStartDetailsBody>;
}

function discussionWorkflowActionError(
    outcome: Exclude<DiscussionExecutableParticipantInviteOutcome, { kind: 'succeeded' }>,
    participantLabel?: string,
): WorkflowActionError {
    const code = outcome.kind === 'failed' ? outcome.errorCode
        : outcome.kind === 'checking' ? 'outcome_unknown' : 'approval_required';
    return new WorkflowActionError({ message: code, rawCode: code, rawDetails: { origin: 'discussion', participantLabel },
        ...(outcome.kind === 'approval_request_created' ? { approval: outcome } : {}) });
}

function committedPostId(repository: DiscussionRepository, discussionId: string, localId: string): string {
    const committed = repository.readOwnPost(discussionId, localId);
    if (committed) return committed.id;
    const mutation = repository.getSnapshot().mutations[localId];
    if (mutation?.status === 'approval_pending' && mutation.artifactId) {
        throw discussionWorkflowActionError({ kind: 'approval_request_created', artifactId: mutation.artifactId, actionId: 'discussion.post' });
    }
    if (mutation?.status === 'failed') {
        throw discussionWorkflowActionError({ kind: 'failed', errorCode: mutation.errorCode ?? 'outcome_unknown' });
    }
    throw discussionWorkflowActionError({ kind: 'checking' });
}
