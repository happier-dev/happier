import {
    ActionApprovalRequestCreatedResultSchema,
    isActionOutcomeUnknownErrorCodeV1,
    parseActionExecuteFailure,
    type ActionExecuteFailure,
} from '@happier-dev/protocol/actions/actionExecutionResult';
import { InternalTaskReadOutputSchema } from '@happier-dev/protocol/actions/internalTaskActions';
import { ArtifactCreateIdV1Schema } from '@happier-dev/protocol/artifacts/artifactIdV1';
import { DiscussionPostActionInputV1Schema, DiscussionPostResultV1Schema, DiscussionReadResultV1Schema, type DiscussionOpenedMessageV1 } from '@happier-dev/protocol/discussions/actions';
import { buildMentionRefV1, MENTION_BOUNDS, parseMentionRefV1 } from '@happier-dev/protocol/runtime/input/mentionRefV1';
import { INTERNAL_TASK_SOURCE_V1, internalTaskLocalRefV1 } from '@happier-dev/protocol/tasks/entryRefV1';
import type { PrincipalRefV1 } from '@happier-dev/protocol/teams/principal';
import { readTodoResponsibleAccountIdV1 } from '@happier-dev/protocol/todos/todoSessionLinkV1';
import type { TaskResourceAddressV1 } from '@happier-dev/protocol/todos/taskResourceAddressV1';

import { createArtifactEditionShare } from '@/components/sharing/documents/artifactEditionShare';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';

const RETURN_EDITION_KIND = 'happier.artifactEdition';
const RETURN_EDITION_SCHEME = 'artifact-edition';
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
    if (!content || !('parts' in content)) return null;
    const part = content.parts.find(part => part.t === 'reference' && part.reference.kind === RETURN_EDITION_KIND);
    if (part?.t !== 'reference') return null;
    const reference = parseMentionRefV1(part.reference.ref);
    if (reference?.scheme !== RETURN_EDITION_SCHEME) return null;
    const [artifactId, version, ...extra] = reference.opaque.split('/');
    const id = ArtifactCreateIdV1Schema.safeParse(artifactId);
    if (!id.success || extra.length || version !== String(RETURN_BODY_VERSION)) return null;
    return { artifactId: id.data, bodyVersion: RETURN_BODY_VERSION, title: part.reference.label ?? '' };
}

export async function returnTaskEdition(input: ReturnInput, signal?: AbortSignal): Promise<ReturnResult> {
    const { scope, task, edition, copyId, localId } = input;
    const context = { surface: 'ui', authority: 'present_user', serverId: scope.serverId, expectedAccountId: scope.accountId, signal } as const;
    const anchorTask = { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1(task.taskId, task.ownerAccountId) };
    const title = edition.shown.title?.normalize('NFC').trim() ?? '';
    const label = title.length > MENTION_BOUNDS.maxLabelChars
        ? `${title.slice(0, MENTION_BOUNDS.maxLabelChars - 1).replace(/[\uD800-\uDBFF]$/u, '')}…` : title;
    const ref = buildMentionRefV1(RETURN_EDITION_SCHEME, `${copyId}/${RETURN_BODY_VERSION}`);
    const post = DiscussionPostActionInputV1Schema.safeParse({
        anchorTask, localId, content: { v: 1, parts: [
            { t: 'text', text: input.text.normalize('NFC') },
            { t: 'reference', reference: { kind: RETURN_EDITION_KIND, ref, token: label || ref, ...(label ? { label } : {}) } },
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
    const acknowledge = (message: DiscussionOpenedMessageV1): ReturnResult => {
        if (message.localId !== localId || message.authorAccountId !== scope.accountId
            || readReturnedTaskEdition(message.content)?.artifactId !== copyId) return refused('outcome_unknown', true);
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
            const read = await execute('tasks.internal.read', task, context);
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
