import { AsyncLock } from '@happier-dev/agent-session-host/asyncLock';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/actionExecutor';
import { savedWorkRunNameV1 } from '@happier-dev/protocol/todos/todoPlanSaveV1';
import {
  ActionApprovalRequestCreatedResultSchema,
  createActionExecuteFailureError,
  type ActionExecuteResult,
} from '@happier-dev/protocol/actions/actionExecutionResult';
import {
  INTERNAL_TASK_CREATE_ACTION_ID_V1,
  INTERNAL_TASK_READ_ACTION_ID_V1,
  INTERNAL_TASK_TRANSITION_ACTION_ID_V1,
} from '@happier-dev/protocol/actions/internalTaskActionIdsV1';
import {
  InternalTaskCreateOutputSchema, InternalTaskReadOutputSchema, InternalTaskTransitionOutputSchema,
} from '@happier-dev/protocol/actions/internalTaskActions';

import type { ExecutionRunRpcHandlerContext } from './registerExecutionRunRpcHandlers';

function refuse(errorCode: string, details?: unknown): never {
  throw createActionExecuteFailureError({ ok: false, errorCode, error: errorCode, details });
}

function taskActionOutput(output: ActionExecuteResult): unknown {
  if (!output.ok) throw createActionExecuteFailureError(output);
  const approval = ActionApprovalRequestCreatedResultSchema.safeParse(output.result);
  if (approval.success) refuse('approval_required', approval.data);
  return output.result;
}

/** Every save also writes the shared Task index and may raise the version of the job's earlier Tasks. */
const taskWrites = new AsyncLock();

type DelegatedRunTaskInput = Readonly<{
  resolveExecutor: ExecutionRunRpcHandlerContext['resolveOwnAccountActionExecutor'];
  context: ActionExecutorContext;
  runId: string;
  sessionId: string;
  taskId?: string;
  title?: string;
  leadSessionTitle?: string;
  instructions?: string;
}>;

export async function saveAndTakeDelegatedRunTask(input: DelegatedRunTaskInput): Promise<() => Promise<void>> {
  const release = await taskWrites.inLock(() => saveAndTake(input));
  return () => taskWrites.inLock(release);
}

async function saveAndTake(input: DelegatedRunTaskInput): Promise<() => Promise<void>> {
  const { context, runId, sessionId } = input;
  const executor = await input.resolveExecutor?.(context.signal);
  if (!executor) refuse('requester_account_context_unavailable');

  const attempt = { sessionId, runId };
  let taskId = input.taskId;
  const workName = savedWorkRunNameV1(runId);
  if (taskId === undefined) {
    const title = input.title?.trim() || input.instructions?.trim();
    if (!title) refuse('invalid_input');

    const saved = InternalTaskCreateOutputSchema.parse(taskActionOutput(await executor.execute(
      INTERNAL_TASK_CREATE_ACTION_ID_V1,
      { plan: {
        source: { kind: 'session_work', id: workName },
        sessionId,
        title: input.leadSessionTitle,
        tasks: [{ id: workName, title, details: input.instructions }],
      } },
      { ...context, actionRequestId: JSON.stringify([runId, INTERNAL_TASK_CREATE_ACTION_ID_V1]) },
    )));
    if (saved.status !== 'plan_applied') refuse('reason' in saved ? saved.reason : 'task_save_unavailable');
    taskId = saved.tasks.find(({ planTaskId }) => planTaskId === workName)?.taskId;
    if (taskId === undefined) refuse('task_save_unavailable');
  }

  const existing = InternalTaskReadOutputSchema.parse(taskActionOutput(await executor.execute(
    INTERNAL_TASK_READ_ACTION_ID_V1,
    { taskId },
    { ...context, actionRequestId: JSON.stringify([runId, INTERNAL_TASK_READ_ACTION_ID_V1]) },
  )));
  if (existing.status !== 'applied') refuse('reason' in existing ? existing.reason : 'task_save_unavailable');
  if (existing.todo.version === undefined) refuse('task_version_unavailable');
  const previousAttempt = existing.todo.attemptBinding;
  if (input.taskId !== undefined && existing.todo.savedLeadSessionId !== sessionId) refuse('task_claim_lost');
  const replaceAttempt = previousAttempt?.sessionId === sessionId && previousAttempt.runId === undefined
    ? previousAttempt : undefined;
  const taken = InternalTaskTransitionOutputSchema.parse(taskActionOutput(await executor.execute(
    INTERNAL_TASK_TRANSITION_ACTION_ID_V1,
    { taskId, scope: existing.scope, expectedVersion: existing.todo.version,
      state: 'started', claim: { kind: 'take', attemptBinding: attempt, takeKey: runId,
        ...(replaceAttempt === undefined ? {} : { replaceAttempt }) } },
    { ...context, actionRequestId: JSON.stringify([runId, INTERNAL_TASK_TRANSITION_ACTION_ID_V1]) },
  )));
  if (taken.status !== 'applied') refuse('reason' in taken ? taken.reason : 'task_take_unavailable');
  if (!taken.claimOwnedByCall) refuse('task_claim_lost');

  return async () => {
    const current = InternalTaskReadOutputSchema.parse(taskActionOutput(await executor.execute(
      INTERNAL_TASK_READ_ACTION_ID_V1,
      { taskId },
      { ...context, signal: undefined, actionRequestId: JSON.stringify([runId, INTERNAL_TASK_READ_ACTION_ID_V1, 'release']) },
    )));
    if (current.status !== 'applied') refuse('reason' in current ? current.reason : 'task_save_unavailable');
    const holder = current.todo.attemptBinding;
    if (holder?.sessionId !== sessionId || holder.runId !== runId) return;
    const released = InternalTaskTransitionOutputSchema.parse(taskActionOutput(await executor.execute(
      INTERNAL_TASK_TRANSITION_ACTION_ID_V1,
      { taskId, scope: current.scope, expectedVersion: current.todo.version,
        state: 'unstarted', claim: { kind: 'release', attemptBinding: attempt } },
      { ...context, signal: undefined, actionRequestId: JSON.stringify([runId, INTERNAL_TASK_TRANSITION_ACTION_ID_V1, 'release']) },
    )));
    if (released.status !== 'applied') refuse('reason' in released ? released.reason : 'task_claim_lost');
  };
}
