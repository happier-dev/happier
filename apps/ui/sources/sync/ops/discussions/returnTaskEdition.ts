import {
    ActionApprovalRequestCreatedResultSchema,
    isActionOutcomeUnknownErrorCodeV1,
    parseActionExecuteFailure,
    type ActionExecuteFailure,
} from '@happier-dev/protocol/actions/actionExecutionResult';
import { INTERNAL_TASK_READ_ACTION_ID_V1, INTERNAL_TASK_TRANSITION_ACTION_ID_V1 } from '@happier-dev/protocol/actions/internalTaskActionIdsV1';
import { InternalTaskReadOutputSchema } from '@happier-dev/protocol/actions/internalTaskActions';
import { ArtifactCreateIdV1Schema } from '@happier-dev/protocol/artifacts/artifactIdV1';
import { DiscussionPostActionInputV1Schema, DiscussionPostResultV1Schema, DiscussionReadResultV1Schema, type DiscussionOpenedMessageV1 } from '@happier-dev/protocol/discussions/actions';
import { buildReturnedTaskEditionPart, readDiscussionReturnedEditions } from '@happier-dev/protocol/discussions/content';
import type { DiscussionParticipantsListResponseV1 } from '@happier-dev/protocol/discussions/participants';
import { INTERNAL_TASK_SOURCE_V1, internalTaskLocalRefV1 } from '@happier-dev/protocol/tasks/entryRefV1';
import type { PrincipalRefV1 } from '@happier-dev/protocol/teams/principal';
import { readTodoResponsibleAccountIdV1, resolveTodoStateV1 } from '@happier-dev/protocol/todos/todoSessionLinkV1';
import type { TaskResourceAddressV1 } from '@happier-dev/protocol/todos/taskResourceAddressV1';

import type { DiscussionClientOutcome } from '@/sync/api/discussions/discussionActions';
import { sharePrincipalKey } from '@/components/sharing/sharePrincipalPresentation';
import { createArtifactEditionShare } from '@/components/sharing/documents/artifactEditionShare';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { TaskReturnEditionShareError } from './taskReturnEditionShareError';

const RETURN_BODY_VERSION = 1;

type Edition = Readonly<{ artifactId: string; bodyVersion: typeof RETURN_BODY_VERSION }>;
type ReturnFailure = Readonly<{
    kind: 'refused' | 'unknown';
    failure: ActionExecuteFailure;
    postMayHaveReachedHome: boolean;
}> & (
    | Readonly<{ copied?: never; edition?: never }>
    | Readonly<{ copied: 'saved' | 'shared'; edition: Edition }>
);
type ReturnResult =
    | Readonly<{ kind: 'returned'; message: DiscussionOpenedMessageV1; edition: Edition }>
    | ReturnFailure;

type ReturnInput = Readonly<{
    scope: ServerAccountScope;
    task: TaskResourceAddressV1;
    edition: Omit<Parameters<typeof createArtifactEditionShare>[0], 'copyId' | 'scope'>;
    text: string;
    recipients: readonly PrincipalRefV1[];
    localId: string;
    copyId: string;
    /** A replay of this submission after an uncertain post. */
    retry?: true;
}>;

export function readReturnedTaskEdition(content: DiscussionOpenedMessageV1['content']): (Edition & { title: string }) | null {
    return readDiscussionReturnedEditions(content)[0] ?? null;
}

type EditionShare = Parameters<typeof createArtifactEditionShare>[0];
export type TaskReturnEdition = Readonly<Pick<EditionShare, 'artifactId' | 'bodyVersion' | 'copyId'> & {
    title: string;
    kind?: string;
    mime?: string;
}>;

function recipientsOf(roster: DiscussionParticipantsListResponseV1, accountId: string): Map<string, PrincipalRefV1> {
    const owner: PrincipalRefV1 = { kind: 'account', accountId: roster.ownerAccountId };
    return new Map([owner, ...roster.grants.map(grant => grant.principal)].flatMap(principal =>
        principal.kind === 'account' && principal.accountId === accountId ? [] : [[sharePrincipalKey(principal), principal] as const]));
}

/** Prepares the selected copies for the current explicit grantees covered by the review. */
export function createTaskReturnEditionApproval(scope: ServerAccountScope) {
    const shares = new Map<string, ReturnType<typeof createArtifactEditionShare>>();
    return async (input: Readonly<{
        shown: DiscussionParticipantsListResponseV1;
        reviewedAudience: string;
        readCurrent: () => Promise<DiscussionClientOutcome<DiscussionParticipantsListResponseV1>>;
        editions: readonly TaskReturnEdition[];
        omitted: ReadonlySet<string>;
    }>) => {
        const refuse = (errorCode: string): ActionExecuteFailure => ({ ok: false, errorCode, error: errorCode, effectAttempted: false });
        const current = await input.readCurrent();
        if (current.kind === 'failed') throw { ...refuse(current.errorCode), failureCause: current.failureCause };
        if (current.kind !== 'succeeded') throw refuse('approval_required');
        const recipients = recipientsOf(input.shown, scope.accountId);
        const currentRecipients = recipientsOf(current.value, scope.accountId);
        if (current.value.audiencePreview?.matchesReviewedAudience !== true
            || [...currentRecipients.keys()].some(key => !recipients.has(key))) {
            throw refuse('discussion_audience_changed');
        }
        const shareRecipients = [...currentRecipients.values()];
        for (const { artifactId, bodyVersion, copyId, title, kind, mime } of input.editions) {
            if (input.omitted.has(copyId)) continue;
            const share = shares.get(copyId) ?? createArtifactEditionShare({
                artifactId, bodyVersion, copyId, scope, shown: { title, rawHeader: { kind, mime } },
            });
            shares.set(copyId, share);
            const result = await share.share({ recipients: shareRecipients, signedInLink: false });
            if (result.kind === 'refused') throw new TaskReturnEditionShareError(title, result.failure);
            if (result.kind === 'unknown') throw result.failure;
        }
        return { narrowedInput: { reviewedAudience: input.reviewedAudience,
            ...(input.omitted.size ? { omittedEditionIds: [...input.omitted] } : {}) } };
    };
}

export async function returnTaskEdition(input: ReturnInput, signal?: AbortSignal): Promise<ReturnResult> {
    const { scope, task, edition, copyId, localId } = input;
    const context = { surface: 'ui', authority: 'present_user', serverId: scope.serverId, expectedAccountId: scope.accountId, signal } as const;
    const anchorTask = { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1(task.taskId, task.ownerAccountId) };
    const post = DiscussionPostActionInputV1Schema.safeParse({
        anchorTask, localId, content: { v: 1, parts: [
            { t: 'text', text: input.text.normalize('NFC') },
            buildReturnedTaskEditionPart(copyId, edition.shown.title ?? undefined),
        ] },
    });
    const copy: Edition = { artifactId: copyId, bodyVersion: RETURN_BODY_VERSION };
    let copied: 'saved' | 'shared' | undefined = input.retry ? 'shared' : undefined;
    let postMayHaveReachedHome = input.retry === true;
    function failed(failure: ActionExecuteFailure, postUncertain = postMayHaveReachedHome): ReturnFailure {
        const kind = postUncertain || isActionOutcomeUnknownErrorCodeV1(failure.errorCode) ? 'unknown' : 'refused';
        const result = { kind, failure, postMayHaveReachedHome: postUncertain } as const;
        return copied ? { ...result, copied, edition: copy } : result;
    }
    const refused = (code: string, postUncertain?: boolean) => failed({ ok: false, errorCode: code, error: code }, postUncertain);
    if (!post.success) return refused('discussion_invalid_content');
    if (!ArtifactCreateIdV1Schema.safeParse(copyId).success || copyId === edition.artifactId) {
        return refused('artifact_invalid_id');
    }

    const execute = createFrontDoorActionExecute();
    const setReadyForReview = async (message: DiscussionOpenedMessageV1): Promise<void> => {
        if (message.producerV1) return;
        const read = await execute(INTERNAL_TASK_READ_ACTION_ID_V1, task, context);
        if (!read.ok) return;
        const current = InternalTaskReadOutputSchema.safeParse(read.result);
        if (!current.success || current.data.status !== 'applied') return;
        const { todo } = current.data;
        const state = resolveTodoStateV1(todo);
        if (todo.attemptBinding || readTodoResponsibleAccountIdV1(todo) !== message.authorAccountId
            || (todo.ask?.at ?? 0) > message.createdAt || state === 'completed' || state === 'canceled'
            || state === 'ready_for_review' || todo.version === undefined) return;
        await execute(INTERNAL_TASK_TRANSITION_ACTION_ID_V1, { ...task, state: 'ready_for_review', expectedVersion: todo.version }, context);
    };
    const acknowledge = async (message: DiscussionOpenedMessageV1): Promise<ReturnResult> => {
        if (message.localId !== localId || message.authorAccountId !== scope.accountId
            || readReturnedTaskEdition(message.content)?.artifactId !== copyId) return refused('outcome_unknown', true);
        // The published return is already durable. A refused or interrupted transition does not undo it.
        await setReadyForReview(message).catch(() => undefined);
        return { kind: 'returned', message, edition: copy };
    };
    try {
        if (input.retry) {
            const read = await execute('discussion.read', { anchorTask, localId }, context);
            if (read.ok) {
                const value = DiscussionReadResultV1Schema.safeParse(read.result);
                if (!value.success) return refused('outcome_unknown', true);
                const [saved] = value.data.messages;
                if (saved) return acknowledge(saved);
            } else if (read.errorCode !== 'discussion_not_found') {
                return failed(read);
            }
        } else {
            const read = await execute(INTERNAL_TASK_READ_ACTION_ID_V1, task, context);
            if (!read.ok) return failed(read);
            const current = InternalTaskReadOutputSchema.parse(read.result);
            if (current.status !== 'applied') {
                return refused('reason' in current ? current.reason : 'task_storage_unavailable');
            }
            if (readTodoResponsibleAccountIdV1(current.todo) !== scope.accountId) return refused('task_not_responsible');

            const shared = await createArtifactEditionShare({ ...edition, copyId, scope })
                .share({ recipients: input.recipients, signedInLink: false }, signal);
            copied = shared.kind === 'shared' ? 'shared' : shared.copied ? 'saved' : undefined;
            if (shared.kind !== 'shared') return failed(shared.failure);
        }

        const posted = await execute('discussion.post', post.data, context);
        if (!posted.ok) {
            postMayHaveReachedHome ||= posted.effectAttempted === true && isActionOutcomeUnknownErrorCodeV1(posted.errorCode);
            return failed(posted);
        }
        if (ActionApprovalRequestCreatedResultSchema.safeParse(posted.result).success) return refused('approval_required');
        const value = DiscussionPostResultV1Schema.safeParse(posted.result);
        return value.success ? acknowledge(value.data.message) : refused('outcome_unknown', true);
    } catch (error) {
        const cause = parseActionExecuteFailure(error);
        return cause ? failed(cause) : refused(signal?.aborted ? 'canceled' : 'action_not_admitted');
    }
}
