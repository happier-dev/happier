import type { ActionExecuteResult } from '../actions/actionExecutionResult.js';
import type { ActionExecutorContext, ActionExecutorDeps } from '../actions/executor/types.js';
import { parseSessionBoardActionPortResultV1 } from '../sessions/board/actions.js';
import { buildWidgetSnapshotBoardUpsertV1, WidgetSnapshotPostInputV1Schema } from './widgetSnapshotV1.js';

/** Invoked after Action preparation admits scope and configurable publication approval. */
export async function executeWidgetSnapshotPostV1(
  deps: ActionExecutorDeps, input: unknown, context: ActionExecutorContext,
): Promise<ActionExecuteResult> {
  const args = WidgetSnapshotPostInputV1Schema.parse(input);
  if (context.signal?.aborted) return { ok: false, errorCode: 'cancelled', error: 'cancelled' };
  if (!deps.sessionBoardAction) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action' };
  const boardInput = buildWidgetSnapshotBoardUpsertV1(args);
  // The Board port rechecks Session editor/audience/mode rights before its one sealed mutation.
  const result = await deps.sessionBoardAction({ actionId: 'session.board.item.upsert', input: boardInput, context,
    ...(context.signal ? { signal: context.signal } : {}) });
  // The Board port acknowledges its admitted routing profile. The Snapshot surface names the same Home.
  const validated = parseSessionBoardActionPortResultV1('session.board.item.upsert', boardInput, result, {
    expectedSessionId: boardInput.sessionId, expectedServerId: context.serverId ?? args.surface.serverId,
  });
  if (!validated.success) return { ok: false, errorCode: 'invalid_action_output', error: 'invalid_action_output' };
  return validated.kind === 'failure' ? validated.data as Extract<ActionExecuteResult, { ok: false }>
    : { ok: true, result: { ...validated.data, serverId: args.surface.serverId } };
}
