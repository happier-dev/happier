import * as React from 'react';
import { readTaskForReview } from '@/components/reviews/detail/readTaskForReview';
import { v5 as uuidv5 } from 'uuid';
import { isActionOutcomeUnknownErrorCodeV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readDiscussionMentionedParticipantIdsV1 } from '@happier-dev/protocol/discussions/content';
import { INTERNAL_TASK_SOURCE_V1, internalTaskLocalRefV1 } from '@happier-dev/protocol/tasks/entryRefV1';
import { buildTaskAddressKeyV1, type TaskResourceAddressV1 } from '@happier-dev/protocol/todos/taskResourceAddressV1';
import { readTodoResponsibleAccountIdV1 } from '@happier-dev/protocol/todos/todoSessionLinkV1';

import { getAdmittedAccountProfile } from '@/components/account/readAccountProfiles';
import { randomUUID } from '@/platform/randomUUID';
import { createDiscussionClient, type DiscussionClientFailure } from '@/sync/api/discussions/discussionActions';
import { resolveAccountActorName } from '@/sync/domains/account/accountActorPresentation';
import { serverAccountScopedResourceKey, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { flushSessionDraftLocally } from '@/sync/ops/sessionDrafts/sessionDraftRepository';
import { fireAndForget } from '@/utils/system/fireAndForget';

import { useDiscussionReviewedAudience, type DiscussionReviewedAudience } from './discussionAudience';
import { buildDiscussionContent, prepareDiscussionContentForRecipients } from './discussionComposerDocument';
import { useDiscussionDraft } from './useDiscussionDraft';

type Person = Readonly<{ accountId: string; name: string }>;
type OpenedTask = Readonly<{ sender: Person; responsibleAccountId?: string; pullRequestUrl: string | null }>;

export type TaskDiscussionCorrection = Readonly<{
    text: string;
    setText(text: string): void;
    canPost: boolean;
    responsible: Person | null;
    audience: Extract<DiscussionReviewedAudience, { status: 'ready' }> | null;
    sender: Person | null;
    pullRequestUrl: string | null;
    failure: DiscussionClientFailure | null;
    errorCode?: string;
    /** Why the Task or its readers couldn't be read. `retry` reads them again. */
    readErrorCode?: string;
    isSending: boolean;
    hasPendingDelivery: boolean;
    pendingText: string | null;
    send(text: string): Promise<void>;
    retry(): Promise<void>;
}>;

export function useTaskDiscussionCorrection({ lifetime, task, onPosted, reviewId, roundOrdinal }: Readonly<{
    lifetime: ServerAccountScopeLifetime;
    task: TaskResourceAddressV1;
    reviewId: string;
    /** Each round keeps its own words and its own message on the way. */
    roundOrdinal: number;
    onPosted?: () => void;
}>): TaskDiscussionCorrection {
    const { scope } = lifetime;
    const { accountId, serverId } = scope;
    const { ownerAccountId, taskId } = task;
    const target = React.useMemo(() => ({ ownerAccountId, taskId }), [ownerAccountId, taskId]);
    const taskKey = buildTaskAddressKeyV1(target);
    const subject = serverAccountScopedResourceKey(scope, JSON.stringify([reviewId, roundOrdinal, taskKey]));
    const anchorTask = React.useMemo(() => ({
        source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1(taskId, ownerAccountId),
    }), [ownerAccountId, taskId]);
    const address = React.useMemo(() => ({
        kind: 'newDiscussion' as const, draftId: uuidv5(`happier.task-correction-draft.v1:${subject}`, uuidv5.URL),
    }), [subject]);
    const draft = useDiscussionDraft({ scope, address, deviceLocal: true });
    const client = React.useMemo(() => createDiscussionClient({ scope: { accountId, serverId }, availability: 'available' }), [accountId, serverId]);
    const readAudience = React.useCallback((signal: AbortSignal) => client.taskAudience(anchorTask, signal), [client, anchorTask]);
    const [opened, setOpened] = React.useState<Readonly<{ subject: string; task?: OpenedTask; errorCode?: string }> | null>(null);
    const [readRetry, setReadRetry] = React.useState(0);
    const openedTask = opened?.subject === subject ? opened.task : undefined;
    const { audience: review, retry: refreshAudience } = useDiscussionReviewedAudience({
        subject: openedTask ? subject : null, readAudience, requirePreview: true,
    });
    const [failure, setFailure] = React.useState<DiscussionClientFailure | null>(null);
    const [isSending, setIsSending] = React.useState(false);
    const activeSend = React.useRef<AbortController | null>(null);
    React.useEffect(() => {
        const controller = new AbortController();
        const retirement = lifetime.onRetire(() => controller.abort());
        const apply = (value: Omit<NonNullable<typeof opened>, 'subject'>) => {
            if (!controller.signal.aborted && lifetime.isCurrent()) setOpened({ subject, ...value });
        };
        void readTaskForReview({ lifetime, task: target, reviewId, roundOrdinal, signal: controller.signal }).then(read => {
            if ('errorCode' in read) return apply({ errorCode: read.errorCode });
            const sender = { accountId: ownerAccountId, name: read.todo.ownerDisplayName
                ?? resolveAccountActorName({ profile: getAdmittedAccountProfile(lifetime, ownerAccountId) ?? null }, false) };
            apply({ task: {
                sender, responsibleAccountId: readTodoResponsibleAccountIdV1(read.todo),
                pullRequestUrl: read.todo.handoff?.prRef.url ?? null,
            } });
        }, (error: unknown) => apply({ errorCode: typeof error === 'object' && error !== null && 'errorCode' in error
            && typeof error.errorCode === 'string' ? error.errorCode : 'task_storage_unavailable' }));
        return () => {
            retirement.dispose();
            controller.abort();
        };
    }, [lifetime, ownerAccountId, readRetry, reviewId, roundOrdinal, subject, target]);
    React.useEffect(() => {
        setFailure(null);
        setIsSending(false);
        return () => {
            activeSend.current?.abort();
            activeSend.current = null;
        };
    }, [lifetime, subject]);

    const audience = review.status === 'ready' ? review.preview : null;
    const responsibleAccountId = openedTask?.responsibleAccountId;
    const responsible = responsibleAccountId ? {
        accountId: responsibleAccountId,
        name: audience?.namedReaders.find(reader => reader.accountId === responsibleAccountId)?.name
            ?? resolveAccountActorName({ profile: getAdmittedAccountProfile(lifetime, responsibleAccountId) ?? null }, false),
    } : null;
    const attempt = draft.pendingMutationAttempt;
    const pending = openedTask && attempt?.kind === 'post' && attempt.anchorTask && draft.submitted ? {
        attempt, content: draft.submitted.content,
    } : null;
    const pendingWords = pending && 'parts' in pending.content ? pending.content.parts.at(-1) : undefined;
    const readErrorCode = opened?.subject === subject && opened.errorCode !== undefined ? opened.errorCode
        : review.status === 'unavailable' ? review.errorCode ?? 'discussions_unavailable' : undefined;
    const canPost = review.status === 'ready' && responsibleAccountId !== undefined;

    async function deliver(text?: string): Promise<void> {
        if (activeSend.current || !lifetime.isCurrent()) return;
        const sending = pending ?? (review.status === 'ready' && responsibleAccountId && text?.trim() ? {
            text, responsibleAccountId, receipt: review.receipt,
        } : null);
        if (!sending) return;
        const controller = new AbortController();
        const { signal } = controller;
        const retirement = lifetime.onRetire(() => controller.abort());
        const isCurrent = () => !signal.aborted && lifetime.isCurrent();
        activeSend.current = controller;
        setIsSending(true);
        setFailure(null);
        try {
            const localId = 'attempt' in sending ? sending.attempt.localId : randomUUID();
            if ('attempt' in sending) {
                const saved = await client.readTaskMessage(anchorTask, localId, signal);
                if (!isCurrent()) return;
                if (saved.kind === 'succeeded' && saved.value.messages.length) {
                    const own = saved.value.messages.find(message => message.localId === localId && message.authorAccountId === accountId);
                    if (!own) return setFailure({ kind: 'failed', errorCode: 'outcome_unknown' });
                    finish(sending.attempt.currentness);
                    return;
                }
                if (saved.kind === 'failed' && saved.errorCode !== 'discussion_not_found') return setFailure(saved);
                if (saved.kind === 'approval_request_created') return setFailure({ kind: 'failed', errorCode: 'approval_required' });
            }
            const reviewedAudience = 'attempt' in sending ? sending.attempt.reviewedAudience : sending.receipt;
            if (!reviewedAudience) return;
            const content = 'attempt' in sending ? sending.content : prepareDiscussionContentForRecipients({
                content: buildDiscussionContent(sending.text, []), recipients: [{ kind: 'account', accountId: sending.responsibleAccountId }],
            });
            const currentness = 'attempt' in sending ? sending.attempt.currentness : draft.captureSubmittedCurrentness({
                kind: 'post', anchorTask, localId, reviewedAudience,
            }, { content }).currentness;
            await flushSessionDraftLocally({ scope, address });
            if (!isCurrent()) return;
            const sent = await client.post({ anchorTask, localId, reviewedAudience, content, ...readDiscussionMentionedParticipantIdsV1(content) }, signal);
            if (!isCurrent()) return;
            if (sent.kind === 'succeeded' && sent.value.message.localId === localId && sent.value.message.authorAccountId === accountId) {
                finish(currentness);
                return;
            }
            const refused: DiscussionClientFailure = sent.kind === 'failed' ? sent : {
                kind: 'failed', errorCode: sent.kind === 'approval_request_created' ? 'approval_required' : 'outcome_unknown',
            };
            setFailure(refused);
            if (!isActionOutcomeUnknownErrorCodeV1(refused.errorCode) && !(pending && refused.errorCode === 'discussion_idempotency_conflict')) {
                draft.releaseSubmittedAttempt();
                fireAndForget(flushSessionDraftLocally({ scope, address }), { tag: 'TaskDiscussionCorrection.refused' });
            }
            if (refused.errorCode === 'discussion_audience_changed') refreshAudience();
        } catch {
            if (isCurrent()) setFailure({ kind: 'failed', errorCode: 'outcome_unknown' });
        } finally {
            retirement.dispose();
            if (activeSend.current === controller) {
                activeSend.current = null;
                if (isCurrent()) setIsSending(false);
            }
        }

        function finish(currentness: Parameters<typeof draft.clearAfterObservedSuccess>[0]['currentness']) {
            fireAndForget(draft.clearAfterObservedSuccess({ scope, address, currentness }), { tag: 'TaskDiscussionCorrection.posted' });
            onPosted?.();
        }
    }

    return {
        text: draft.text,
        setText: draft.setText,
        canPost,
        responsible,
        audience: review.status === 'ready' ? review : null,
        sender: openedTask?.sender ?? null,
        pullRequestUrl: openedTask?.pullRequestUrl ?? null,
        failure,
        errorCode: failure?.errorCode ?? readErrorCode,
        readErrorCode,
        isSending,
        hasPendingDelivery: pending !== null,
        pendingText: pendingWords?.t === 'text' ? pendingWords.text : null,
        send: deliver,
        retry: async () => {
            if (pending) await deliver();
            else if (openedTask === undefined) {
                setOpened(null);
                setReadRetry(value => value + 1);
            } else refreshAudience();
        },
    };
}
