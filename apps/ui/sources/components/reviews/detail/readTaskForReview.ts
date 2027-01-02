import { INTERNAL_TASK_READ_ACTION_ID_V1 } from '@happier-dev/protocol/actions/internalTaskActionIdsV1';
import { InternalTaskReadOutputSchema, type TaskResourceAddressV1 } from '@happier-dev/protocol/actions/internalTaskActions';
import {
    INTERNAL_TASK_SOURCE_V1, internalTaskLocalRefV1,
    TRIAGE_READ_ENTRY_DETAIL_ACTION_LOCAL_ID_V1, TRIAGE_RESOLVE_RESOURCE_ACTION_REF_V1,
    TRIAGE_TASKS_READ_ORIGIN_REVIEW_ACTION_LOCAL_ID_V1,
    TriageReadEntryDetailResultV1Schema, TriageReadTaskOriginReviewResultV1Schema, TriageResolveResourceActionResultV1Schema,
} from '@happier-dev/triage-protocol/v1';

import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';

/** The route supplies the Review address. The Task supplies the returned subject. */
export type ReviewTaskRelation = 'returnedResult' | 'returnedPullRequest' | 'origin';
type AppliedTaskRead = Extract<ReturnType<typeof InternalTaskReadOutputSchema.parse>, { status: 'applied' }>;
type ReviewTaskRead = Readonly<{ todo: AppliedTaskRead['todo']; relation: ReviewTaskRelation }>;
type ReviewTaskReadResult = ReviewTaskRead | Readonly<{ errorCode: string }>;

export async function readTaskForReview({ lifetime, task, reviewId, roundOrdinal, signal }: Readonly<{
    lifetime: ServerAccountScopeLifetime;
    task: TaskResourceAddressV1;
    reviewId: string;
    roundOrdinal?: number;
    signal: AbortSignal;
}>): Promise<ReviewTaskReadResult> {
    const { serverId, accountId } = lifetime.scope;
    const execute = createFrontDoorActionExecute();
    const context = { surface: 'ui', authority: 'present_user', serverId, expectedAccountId: accountId, signal } as const;
    const response = await execute(INTERNAL_TASK_READ_ACTION_ID_V1, task, context);
    if (!response.ok) return { errorCode: response.errorCode };
    const result = InternalTaskReadOutputSchema.safeParse(response.result).data;
    if (result?.status !== 'applied') {
        return { errorCode: result && 'reason' in result ? result.reason : 'task_storage_unavailable' };
    }
    const { todo } = result;
    if (todo.results?.some(result => result.artifactId === reviewId)) return { todo, relation: 'returnedResult' };
    const entryRef = { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1(task.taskId, task.ownerAccountId) };
    const invoke = (localId: string, input: unknown) => execute('action.invoke', {
        action: { pluginId: TRIAGE_RESOLVE_RESOURCE_ACTION_REF_V1.pluginId, localId }, input,
    }, context);
    // A relation reader can be unavailable while another reader still proves the Review relation.
    // Preserve the first typed refusal, continue the independent checks, and only call this a
    // subject mismatch after every attempted check answered without a matching relation.
    let relationFailure: string | null = null;
    const rememberFailure = (errorCode: string) => { relationFailure ??= errorCode; };
    if (todo.handoff) {
        const { url, headSha } = todo.handoff.prRef;
        const resource = await invoke(TRIAGE_RESOLVE_RESOURCE_ACTION_REF_V1.localId, {
            v: 1, resource: { kind: 'pullRequest', url },
        });
        if (!resource.ok) rememberFailure(resource.errorCode);
        else {
            const resolved = TriageResolveResourceActionResultV1Schema.safeParse(resource.result);
            if (!resolved.success) rememberFailure('task_storage_unavailable');
            else if (resolved.data.kind === 'unavailable') rememberFailure(resolved.data.code);
            else {
                const returnedReview = headSha === undefined || roundOrdinal === undefined
                    ? undefined : { reviewId, roundOrdinal, pullRequestUrl: url };
                const detail = await invoke(TRIAGE_READ_ENTRY_DETAIL_ACTION_LOCAL_ID_V1, {
                    v: 1, entryRef: resolved.data.entryRef, sourceInstanceId: resolved.data.sourceInstance.sourceInstanceId,
                    ...(headSha === undefined ? {} : { returnedReviewHead: headSha }),
                    ...(returnedReview === undefined ? {} : { returnedReview }),
                });
                if (!detail.ok) {
                    rememberFailure(detail.errorCode);
                } else {
                    const admitted = TriageReadEntryDetailResultV1Schema.safeParse(detail.result);
                    if (!admitted.success) rememberFailure('task_storage_unavailable');
                    else if (admitted.data.kind !== 'read') rememberFailure(admitted.data.kind);
                    else if (admitted.data.admittedReview?.reviewId === reviewId
                        && (!returnedReview || admitted.data.admittedReview.roundOrdinal === returnedReview.roundOrdinal)) {
                        return { todo, relation: 'returnedPullRequest' };
                    }
                }
            }
        }
    }
    const origin = await invoke(TRIAGE_TASKS_READ_ORIGIN_REVIEW_ACTION_LOCAL_ID_V1, { v: 1, entryRef });
    if (!origin.ok) rememberFailure(origin.errorCode);
    else {
        const originResult = TriageReadTaskOriginReviewResultV1Schema.safeParse(origin.result);
        if (!originResult.success) rememberFailure('task_storage_unavailable');
        else if (originResult.data.originReview?.reviewId === reviewId) return { todo, relation: 'origin' };
    }
    return relationFailure === null ? { errorCode: 'task_subject_not_found' } : { errorCode: relationFailure };
}
