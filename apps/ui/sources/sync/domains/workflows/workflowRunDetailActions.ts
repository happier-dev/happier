import { answerReader } from '@happier-dev/protocol/json/storedReadSchema';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import { WorkflowInvocationCompleteReviewRequestV1Schema, WorkflowInvocationCompleteReviewResultV1Schema, WorkflowInvocationGetResultV1Schema, WorkflowInvocationListRequestV1Schema, WorkflowInvocationListResultV1Schema, WorkflowInvocationPublishDraftRequestV1Schema, WorkflowInvocationPublishDraftResultV1Schema, WorkflowInvocationRetryResultV1Schema, WorkflowRunControlResultV1Schema, WorkflowRunResumeResultV1Schema, WorkflowRunOwnerCancelResultV1Schema, WorkflowRunDeleteResultV1Schema, WorkflowRunGetResultV1Schema, WorkflowRunGetRequestV1Schema, type WorkflowInvocationCompleteReviewRequestV1, type WorkflowInvocationCompleteReviewResultV1, type WorkflowInvocationGetResultV1, type WorkflowInvocationListResultV1, type WorkflowInvocationPublishDraftRequestV1, type WorkflowInvocationPublishDraftResultV1, type WorkflowInvocationRetryResultV1, type WorkflowRunControlResultV1, type WorkflowRunOwnerCancelResultV1, type WorkflowRunDeleteResultV1, type WorkflowRunGetResultV1 } from '@happier-dev/protocol/workflows/actionsV1';
import { WORKFLOW_RUN_EDIT_ACTION_ID_V1, WORKFLOW_RUN_UPDATE_ACTION_ID_V1, type ActionId } from '@happier-dev/protocol/actions/actionIds';
import { WorkflowRunEditRequestV1Schema, WorkflowRunEditResultV1Schema, WorkflowRunUpdateRequestV1Schema, WorkflowRunUpdateResultV1Schema, type WorkflowRunUpdateRequestV1, type WorkflowRunUpdateResultV1 } from '@happier-dev/protocol/workflows/actionsV1';
import { workflowRunPresentedFailureAt, type WorkflowInvocationLifecycleV1, type WorkflowInvocationRetryInputV1, type WorkflowResumeInputV1, type WorkflowRunSummaryV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';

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

const readWorkflowInvocationListResult = answerReader(WorkflowInvocationListResultV1Schema);
const readWorkflowInvocationGetResult = answerReader(WorkflowInvocationGetResultV1Schema);

type ActionExecute = WorkflowActionExecute;
type WorkflowRunActionContext = Omit<ActionExecutorContext, 'surface' | 'signal'>;

type RevisionInput = Readonly<{ runId: string; expectedRevision: number }>;

/** Named so that declarations of its callers refer to it instead of expanding every result. */
export interface WorkflowRunDetailActions {
    readonly getRun: (runId: string, signal?: AbortSignal, options?: Readonly<{ includeUsage?: boolean; includeEditableSteps?: boolean }>, context?: WorkflowRunActionContext) => Promise<WorkflowRunGetResultV1>;
    readonly markFailureSeen: (input: Readonly<{ runId: string; revision: number; failedAt: string }>, signal?: AbortSignal) => Promise<ReturnType<typeof WorkflowRunReadStateSetResultV1Schema.parse>>;
    /**
     * One page of a Run's invocations. `lifecycles` asks the server's
     * canonical index, so an actionable row is reachable without paging the
     * whole history; the opaque cursor binds every supplied filter, so a
     * caller must not mix cursors across filters.
     */
    readonly listInvocations: (input: Readonly<{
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
    }>, signal?: AbortSignal) => Promise<WorkflowInvocationListResultV1>;
    /**
     * One exact historical attempt, including its sealed private content.
     * The server authorizes and validates the outer envelope; opening it is
     * the authorized client's own Account-content step, never the server's.
     */
    readonly getInvocation: (input: Readonly<{ runId: string; invocationId: string }>, signal?: AbortSignal, context?: WorkflowRunActionContext) => Promise<WorkflowInvocationGetResultV1>;
    readonly editRunCapacity: (input: ReturnType<typeof WorkflowRunEditRequestV1Schema.parse>, signal?: AbortSignal)
        => Promise<ReturnType<typeof WorkflowRunEditResultV1Schema.parse>>;
    /** Changes steps that haven't begun; the Run's own owner answers what it took. */
    readonly updateRunSteps: (input: WorkflowRunUpdateRequestV1, signal?: AbortSignal) => Promise<WorkflowRunUpdateResultV1>;
    readonly pauseRun: (input: RevisionInput, signal?: AbortSignal) => Promise<WorkflowRunControlResultV1>;
    /** Pauses what runs now: a Run that only moved on since it was read is asked once more. */
    readonly pauseCurrentRun: (input: RevisionInput, isCurrent: () => boolean) => Promise<WorkflowRunControlResultV1>;
    readonly resumeRun: (input: WorkflowResumeInputV1, signal?: AbortSignal) => Promise<WorkflowRunControlResultV1>;
    readonly restoreWorkspace: (input: WorkflowResumeInputV1, machineId: string, signal?: AbortSignal) => Promise<WorkflowRunControlResultV1>;
    readonly cancelRun: (input: RevisionInput, signal?: AbortSignal) => Promise<WorkflowRunOwnerCancelResultV1>;
    readonly cancelCurrentRun: (input: RevisionInput, isCurrent: () => boolean) => Promise<WorkflowRunOwnerCancelResultV1>;
    readonly retryInvocation: (input: WorkflowInvocationRetryInputV1, signal?: AbortSignal) => Promise<WorkflowInvocationRetryResultV1>;
    readonly completeReview: (input: WorkflowInvocationCompleteReviewRequestV1, signal?: AbortSignal) => Promise<WorkflowInvocationCompleteReviewResultV1>;
    readonly publishDraft: (input: WorkflowInvocationPublishDraftRequestV1, signal?: AbortSignal) => Promise<WorkflowInvocationPublishDraftResultV1>;
    readonly deleteRun: (input: RevisionInput, signal?: AbortSignal, onTransportIssued?: () => void) => Promise<WorkflowRunDeleteResultV1>;
}

export function readWorkflowRunFailureSeenInput(summary: WorkflowRunSummaryV1 | null | undefined, accountId: string | null | undefined):
    Parameters<WorkflowRunDetailActions['markFailureSeen']>[0] | null {
    if (!summary?.failureUnseen || summary.ownerAccountId !== accountId) return null;
    const failedAt = workflowRunPresentedFailureAt(summary);
    return failedAt ? { runId: summary.id, revision: summary.revision, failedAt } : null;
}

export function createWorkflowRunDetailActions(dependencies: Readonly<{
    execute?: ActionExecute;
    accountLifetime?: ServerAccountScopeLifetime | null;
}> = {}): WorkflowRunDetailActions {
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

    const cancelRun: WorkflowRunDetailActions['cancelRun'] = (input, signal) =>
        call('workflow.run.cancel', input, (value) => WorkflowRunOwnerCancelResultV1Schema.parse(value), signal);

    const getRun: WorkflowRunDetailActions['getRun'] = (runId, signal, options, context) =>
        call('workflow.run.get', WorkflowRunGetRequestV1Schema.parse({ runId, ...options, includeTriggerEventValues: true, includeDisplayMetadata: true }),
            (value) => dependencies.execute === undefined
                ? value as WorkflowRunGetResultV1
                : WorkflowRunGetResultV1Schema.parse(value),
            signal, context);

    const pauseRun: WorkflowRunDetailActions['pauseRun'] = (input, signal) =>
        call('workflow.run.pause', input, (value) => WorkflowRunControlResultV1Schema.parse(value), signal);

    /** One more try at the newest revision, while the person may still edit the Run and it still offers the control. */
    const controlCurrentRun = async <Result extends WorkflowRunControlResultV1>(
        control: (input: RevisionInput) => Promise<Result>,
        input: RevisionInput,
        isCurrent: () => boolean,
        stillOffered: (run: WorkflowRunGetResultV1['run']) => boolean = () => true,
    ): Promise<Result> => {
        try { return await control(input); }
        catch (error) {
            if (!(error instanceof WorkflowActionError) || error.code !== 'currentness_conflict' || !isCurrent()) throw error;
            const latest = await getRun(input.runId, undefined, { includeUsage: false });
            if (!isCurrent() || !latest.callerAccess.canEdit || !stillOffered(latest.run)) throw error;
            return await control({ runId: input.runId, expectedRevision: latest.run.revision });
        }
    };

    return {
        getRun,
        editRunCapacity: (input, signal) => call(WORKFLOW_RUN_EDIT_ACTION_ID_V1, WorkflowRunEditRequestV1Schema.parse(input),
            value => WorkflowRunEditResultV1Schema.parse(value), signal),
        updateRunSteps: async (input, signal) => {
            try {
                return await call(WORKFLOW_RUN_UPDATE_ACTION_ID_V1, WorkflowRunUpdateRequestV1Schema.parse(input),
                    value => WorkflowRunUpdateResultV1Schema.parse(value), signal);
            } catch (error) {
                // The front door carries this answer as a failure; its details still name the step that refused.
                const refused = error instanceof WorkflowActionError && error.rawCode === 'invalid_input'
                    ? WorkflowRunUpdateResultV1Schema.safeParse({ ...Object(error.rawDetails), kind: 'invalid_input' }) : undefined;
                if (refused?.success) return refused.data;
                throw error;
            }
        },
        markFailureSeen: (input, signal) =>
            call('workflow.run.read_state.set', WorkflowRunReadStateSetRequestV1Schema.parse(input),
                value => WorkflowRunReadStateSetResultV1Schema.parse(value), signal),

        listInvocations: (input, signal) =>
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
                    : readWorkflowInvocationListResult.parse(value),
                signal,
            ),

        getInvocation: (input, signal, context) =>
            call('workflow.run.invocations.get', input,
                (value) => dependencies.execute === undefined
                    ? value as WorkflowInvocationGetResultV1
                    : readWorkflowInvocationGetResult.parse(value),
                signal, context),

        pauseRun,
        pauseCurrentRun: (input, isCurrent) => controlCurrentRun(pauseRun, input, isCurrent, run => run.availability.pause),
        resumeRun: (input, signal) =>
            call('workflow.run.resume', input, (value) => WorkflowRunResumeResultV1Schema.parse(value), signal),
        restoreWorkspace: (input, machineId, signal) =>
            call(
                'workflow.run.resume',
                input,
                (value) => WorkflowRunResumeResultV1Schema.parse(value),
                signal,
                { externalActionTarget: { kind: 'machine', machineId } },
            ),
        cancelRun,
        cancelCurrentRun: (input, isCurrent) => controlCurrentRun(cancelRun, input, isCurrent),
        retryInvocation: (input, signal) =>
            call('workflow.run.invocations.retry', input, (value) => WorkflowInvocationRetryResultV1Schema.parse(value), signal),
        completeReview: (input, signal) =>
            call(
                'workflow.run.invocations.complete_review',
                WorkflowInvocationCompleteReviewRequestV1Schema.parse(input),
                (value) => WorkflowInvocationCompleteReviewResultV1Schema.parse(value),
                signal,
            ),
        publishDraft: (input, signal) =>
            call(
                'workflow.run.invocations.publish_draft',
                WorkflowInvocationPublishDraftRequestV1Schema.parse(input),
                (value) => WorkflowInvocationPublishDraftResultV1Schema.parse(value),
                signal,
            ),
        deleteRun: (input, signal, onTransportIssued) =>
            call('workflow.run.delete', input, (value) => WorkflowRunDeleteResultV1Schema.parse(value), signal,
                onTransportIssued ? { onTransportIssued } : undefined),
    };
}

/** The shared instance product surfaces use. */
export const workflowRunDetailActions = createWorkflowRunDetailActions();
