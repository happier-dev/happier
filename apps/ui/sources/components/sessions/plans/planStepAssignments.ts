import { PluginError } from '@happier-dev/plugin-sdk';
import { giveTaskToPerson, type TaskPersonAssignment } from '@happier-dev/plugins-triage/task-person-assignment';
import { InternalTaskMutationOutputSchema, InternalTaskReadOutputSchema } from '@happier-dev/protocol/actions/internalTaskActions';
import type { ActionExecuteFailure, ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { projectNativeJsonValueForTransport } from '@happier-dev/protocol/json/strictJsonValue';
import { readTodoClaimedSessionIdV1, readTodoResponsibleAccountIdV1 } from '@happier-dev/protocol/todos/todoSessionLinkV1';

export type PlanStepAssignment =
    | Readonly<{ kind: 'person'; id: string; name: string }>
    | Readonly<{ kind: 'bot'; id: string; name: string }>;
export type PlanStepAssignments = ReadonlyMap<string, PlanStepAssignment>;

export type SavedPlanStepAssignment =
    | Readonly<{ kind: 'asked' | 'person'; accountId: string }>
    | Readonly<{ kind: 'session' | 'returned' | 'bot'; sessionId: string }>;

export type PlanStepFailure = Pick<ActionExecuteFailure, 'error' | 'details' | 'failureCause'>;

export type PlanStepAssignmentResult =
    | Readonly<{ kind: 'given'; held?: true }>
    | Readonly<{ kind: 'returned' }>
    | Readonly<{ kind: 'blocked'; reason: string }>
    | Readonly<{ kind: 'refused' | 'uncertain'; reason: string; grantApplied: boolean; grantReason?: string; failure?: PlanStepFailure }>;

type Execute = (action: 'tasks.internal.read' | 'tasks.internal.share' | 'tasks.internal.edit', input: unknown, signal: AbortSignal) => Promise<ActionExecuteResult>;

export async function giveSavedPlanStep(
    execute: Execute,
    assignment: TaskPersonAssignment & Readonly<{ keepExistingAssignment?: boolean }>,
    signal: AbortSignal,
): Promise<PlanStepAssignmentResult> {
    async function value(action: Parameters<Execute>[0], input: unknown, signal: AbortSignal) {
        const reply = await execute(action, input, signal);
        if (reply.ok) return reply.result;
        throw new PluginError({
            code: reply.errorCode, message: reply.error, retryable: false, effectAttempted: reply.effectAttempted,
            failureCause: reply.failureCause, details: projectNativeJsonValueForTransport({ ...readRecord(reply.details), requestId: reply.requestId }),
        });
    }
    const result = await giveTaskToPerson({
        read: async (input, signal) => {
            const result = InternalTaskReadOutputSchema.parse(await value('tasks.internal.read', input, signal));
            if (result.status !== 'applied' || !assignment.keepExistingAssignment) return result;
            const responsible = readTodoResponsibleAccountIdV1(result.todo);
            const asked = result.todo.ask?.answer === undefined ? result.todo.ask?.to : undefined;
            if (readTodoClaimedSessionIdV1(result.todo)
                || (responsible && responsible !== assignment.scope.accountId && responsible !== assignment.personId)
                || (asked && asked !== assignment.personId)) {
                return { status: 'refused', reason: 'task_claimed' };
            }
            return result;
        },
        share: async (input, signal) => InternalTaskMutationOutputSchema.parse(await value('tasks.internal.share', input, signal)),
        edit: async (input, signal) => {
            const { clearedHold: _clearedHold, ...mutation } = readRecord(await value('tasks.internal.edit', input, signal));
            return InternalTaskMutationOutputSchema.parse(mutation);
        },
    }, assignment, signal);
    const edited = result.edited;
    if (edited?.status === 'applied') return { kind: 'given' };
    const failure = result.failure;
    const grantFailure = result.shareFailure;
    return {
        kind: edited?.status === 'refused' || failure?.kind === 'refused' ? 'refused' : 'uncertain',
        reason: edited && 'reason' in edited ? edited.reason
            : failure?.kind === 'refused' ? failure.reason : failure?.failure?.code ?? 'task_write_unconfirmed',
        grantApplied: result.grantApplied,
        grantReason: grantFailure?.kind === 'refused' ? grantFailure.reason : grantFailure?.failure?.code,
    };
}
