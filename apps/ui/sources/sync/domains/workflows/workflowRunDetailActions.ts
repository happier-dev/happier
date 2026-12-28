import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import { WorkflowInvocationCompleteReviewRequestV1Schema, WorkflowInvocationCompleteReviewResultV1Schema, WorkflowInvocationGetResultV1Schema, WorkflowInvocationListRequestV1Schema, WorkflowInvocationListResultV1Schema, WorkflowInvocationPublishDraftRequestV1Schema, WorkflowInvocationPublishDraftResultV1Schema, WorkflowInvocationRetryResultV1Schema, WorkflowRunControlResultV1Schema, WorkflowRunDeleteResultV1Schema, WorkflowRunGetResultV1Schema, WorkflowRunGetRequestV1Schema, type WorkflowInvocationCompleteReviewRequestV1, type WorkflowInvocationGetResultV1, type WorkflowInvocationListResultV1, type WorkflowInvocationPublishDraftRequestV1, type WorkflowRunGetResultV1 } from '@happier-dev/protocol/workflows/actionsV1';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import type { WorkflowInvocationLifecycleV1, WorkflowInvocationRetryInputV1, WorkflowResumeInputV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';

import { callWorkflowAction, type WorkflowActionExecute } from './callWorkflowAction';

import { WorkflowActionError } from './workflowActionError';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { WorkflowRunReadStateSetRequestV1Schema, WorkflowRunReadStateSetResultV1Schema } from '@happier-dev/protocol/workflows/actionsV1';

/**
 * The exact Run **detail** reader and control caller.
 *
 * Scope boundary, mirroring `workflowRunListActions.ts`: that module owns the
 * collection's paged Run list, this one owns one exact Run — its detail,
 * invocation pages and controls. Neither keeps a Run body cache; bodies belong
 * to the Account-scoped `workflowRunsById` owner.
 *
 * Every operation travels through the one Action front door, so surface
 * enablement, approval routing and provenance stay owned there. Responses are
 * parsed through the canonical result schemas, so a partially migrated server
 * fails closed instead of seeding the store with a guessed row.
 */

type ActionExecute = WorkflowActionExecute;
/** An interface keeps its name in inferred declarations instead of expanding the whole Action context. */
interface WorkflowRunActionContext extends Omit<ActionExecutorContext, 'surface' | 'signal'> {}

export function createWorkflowRunDetailActions(dependencies: Readonly<{
    execute?: ActionExecute;
    accountLifetime?: ServerAccountScopeLifetime | null;
}> = {}) {
    async function call<TResult>(
        actionId: string,
        input: unknown,
        parse: (value: unknown) => TResult,
        signal?: AbortSignal,
        context?: WorkflowRunActionContext,
    ): Promise<TResult> {
        // Dispatch and failure mapping stay at the one shared workflow Action
        // seam; this client only supplies its optional injected executor.
        return callWorkflowAction({
            actionId: actionId as ActionId,
            input,
            parseResult: parse,
            ...(dependencies.execute === undefined ? {} : { execute: dependencies.execute }),
            ...(signal === undefined ? {} : { signal }),
            ...(context === undefined ? {} : { context }),
            ...(dependencies.accountLifetime === undefined ? {} : { accountLifetime: dependencies.accountLifetime }),
        });
    }

    const cancelRun = (input: Readonly<{ runId: string; expectedRevision: number }>, signal?: AbortSignal) =>
        call('workflow.run.cancel', input, (value) => WorkflowRunControlResultV1Schema.parse(value), signal);

    const getRun = (
        runId: string,
        signal?: AbortSignal,
        options?: Readonly<{ includeUsage?: boolean }>,
        context?: WorkflowRunActionContext,
    ) =>
        call('workflow.run.get', WorkflowRunGetRequestV1Schema.parse({ runId, ...options, includeTriggerEventValues: true }),
            (value) => dependencies.execute === undefined
                ? value as WorkflowRunGetResultV1
                : WorkflowRunGetResultV1Schema.parse(value),
            signal, context);

    return {
        getRun,
        markFailureSeen: (input: Readonly<{ runId: string; revision: number; failedAt: string }>, signal?: AbortSignal) =>
            call('workflow.run.read_state.set', WorkflowRunReadStateSetRequestV1Schema.parse(input),
                value => WorkflowRunReadStateSetResultV1Schema.parse(value), signal),

        /**
         * One page of a Run's invocations. `lifecycles` asks the server's
         * canonical index, so an actionable row is reachable without paging the
         * whole history; the opaque cursor binds every supplied filter, so a
         * caller must not mix cursors across filters.
         */
        listInvocations: (input: Readonly<{
            runId: string;
            cursor?: string;
            limit?: number;
            invocationId?: string;
            invocationIds?: readonly string[];
            knownContentRevisions?: Readonly<Record<string, string>>;
            knownProgressRevisions?: Readonly<Record<string, string>>;
            parentRecordId?: string;
            memberOrdinal?: string;
            lifecycles?: readonly WorkflowInvocationLifecycleV1[];
            includeContent?: boolean;
        }>, signal?: AbortSignal) =>
            call(
                'workflow.run.invocations.list',
                WorkflowInvocationListRequestV1Schema.parse({
                    runId: input.runId,
                    ...(input.cursor === undefined ? {} : { cursor: input.cursor }),
                    ...(input.limit === undefined ? {} : { limit: input.limit }),
                    ...(input.invocationId === undefined ? {} : { invocationId: input.invocationId }),
                    ...(input.invocationIds === undefined ? {} : { invocationIds: [...input.invocationIds] }),
                    ...(input.knownContentRevisions === undefined ? {} : { knownContentRevisions: input.knownContentRevisions }),
                    ...(input.knownProgressRevisions === undefined ? {} : { knownProgressRevisions: input.knownProgressRevisions }),
                    ...(input.parentRecordId === undefined ? {} : { parentRecordId: input.parentRecordId }),
                    ...(input.memberOrdinal === undefined ? {} : { memberOrdinal: input.memberOrdinal }),
                    ...(input.lifecycles === undefined ? {} : { lifecycles: [...input.lifecycles] }),
                    ...(input.includeContent === undefined ? {} : { includeContent: input.includeContent }),
                }),
                // Default front-door dispatch already validated the storage
                // response through WorkflowInvocationListResultV1Schema at the
                // protocol trust boundary; parse again only for injected executors.
                (value) => dependencies.execute === undefined
                    ? value as WorkflowInvocationListResultV1
                    : WorkflowInvocationListResultV1Schema.parse(value),
                signal,
            ),

        /**
         * One exact historical attempt, including its sealed private content.
         * The server authorizes and validates the outer envelope; opening it is
         * the authorized client's own Account-content step, never the server's.
         */
        getInvocation: (
            input: Readonly<{ runId: string; invocationId: string }>,
            signal?: AbortSignal,
            context?: WorkflowRunActionContext,
        ) =>
            call('workflow.run.invocations.get', input,
                (value) => dependencies.execute === undefined
                    ? value as WorkflowInvocationGetResultV1
                    : WorkflowInvocationGetResultV1Schema.parse(value),
                signal, context),

        pauseRun: (input: Readonly<{ runId: string; expectedRevision: number }>, signal?: AbortSignal) =>
            call('workflow.run.pause', input, (value) => WorkflowRunControlResultV1Schema.parse(value), signal),
        resumeRun: (input: WorkflowResumeInputV1, signal?: AbortSignal) =>
            call('workflow.run.resume', input, (value) => WorkflowRunControlResultV1Schema.parse(value), signal),
        restoreWorkspace: (input: WorkflowResumeInputV1, machineId: string, signal?: AbortSignal) =>
            call(
                'workflow.run.resume',
                input,
                (value) => WorkflowRunControlResultV1Schema.parse(value),
                signal,
                { externalActionTarget: { kind: 'machine', machineId } },
            ),
        cancelRun,
        cancelCurrentRun: async (input: Readonly<{ runId: string; expectedRevision: number }>, isCurrent: () => boolean) => {
            try { return await cancelRun(input); }
            catch (error) {
                if (!(error instanceof WorkflowActionError) || error.code !== 'currentness_conflict' || !isCurrent()) throw error;
                const latest = await getRun(input.runId, undefined, { includeUsage: false });
                if (!isCurrent() || !latest.callerAccess.canEdit) throw error;
                return await cancelRun({ runId: input.runId, expectedRevision: latest.run.revision });
            }
        },
        retryInvocation: (input: WorkflowInvocationRetryInputV1, signal?: AbortSignal) =>
            call('workflow.run.invocations.retry', input, (value) => WorkflowInvocationRetryResultV1Schema.parse(value), signal),
        completeReview: (input: WorkflowInvocationCompleteReviewRequestV1, signal?: AbortSignal) =>
            call(
                'workflow.run.invocations.complete_review',
                WorkflowInvocationCompleteReviewRequestV1Schema.parse(input),
                (value) => WorkflowInvocationCompleteReviewResultV1Schema.parse(value),
                signal,
            ),
        publishDraft: (input: WorkflowInvocationPublishDraftRequestV1, signal?: AbortSignal) =>
            call(
                'workflow.run.invocations.publish_draft',
                WorkflowInvocationPublishDraftRequestV1Schema.parse(input),
                (value) => WorkflowInvocationPublishDraftResultV1Schema.parse(value),
                signal,
            ),
        deleteRun: (input: Readonly<{ runId: string; expectedRevision: number }>, signal?: AbortSignal, onTransportIssued?: () => void) =>
            call('workflow.run.delete', input, (value) => WorkflowRunDeleteResultV1Schema.parse(value), signal,
                onTransportIssued ? { onTransportIssued } : undefined),
    } as const;
}

export type WorkflowRunDetailActions = ReturnType<typeof createWorkflowRunDetailActions>;

/** The shared instance product surfaces use. */
export const workflowRunDetailActions = createWorkflowRunDetailActions();
