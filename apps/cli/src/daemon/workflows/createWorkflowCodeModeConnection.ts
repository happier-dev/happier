import {
  ActionIdSchema,
  type ActionExecuteResult,
  type ActionExecutorContext,
  type ActionId,
} from '@happier-dev/protocol';
import { SESSION_TOOLS_CALL_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import {
  ActionApprovalRequestCreatedResultSchema,
  projectActionFailureCauseV1,
} from '@happier-dev/protocol/actions/actionExecutionResult';
import { SessionToolsCallOutputV1Schema } from '@happier-dev/protocol/actions/specs/sessionTools';
import { parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import type {
  ScriptToolConnection,
  ScriptToolOperation,
  ScriptToolResult,
} from '@/codeMode/runCodeModeBroker';

type WorkflowCodeActionExecutor = Readonly<{
  prepare: (
    actionId: ActionId,
    input: unknown,
    context: ActionExecutorContext,
  ) => Promise<
    | Readonly<{ kind: 'ready'; invocation: Readonly<{ run: () => Promise<ActionExecuteResult> }> }>
    | Readonly<{ kind: 'settled'; result: ActionExecuteResult }>
  >;
}>;

type WorkflowCodeApprovalObserver = (params: Readonly<{
  artifactId: string;
  actionRequestId: string;
  actionId: string;
  signal: AbortSignal;
}>) => Promise<ActionExecuteResult>;

function toScriptToolResult(result: ActionExecuteResult): ScriptToolResult {
  if (result.ok) {
    return { ok: true, result: result.result ?? null };
  }
  return {
    ok: false,
    errorCode: result.errorCode,
    error: result.error,
    ...('failureCause' in result && result.failureCause ? { failureCause: result.failureCause } : {}),
  };
}

/**
 * Bridges Workflow `kind: 'code'` tool calls (`happier.*`, `mcp.*`, `tools.{search,describe,call}`)
 * onto the canonical requester-scoped `ActionExecutor` owned by the Workflow coordinator.
 *
 * Every call carries the admitted requester's `ActionExecutorContext` and passes through
 * normal Action policy, approvals, and typed refusal propagation.
 */
export function createWorkflowCodeModeConnection(params: Readonly<{
  executor: WorkflowCodeActionExecutor;
  context: ActionExecutorContext;
  observeApproval?: WorkflowCodeApprovalObserver;
  onApprovalStateChange?: (state: 'waiting_for_approval' | 'running') => Promise<void>;
}>): ScriptToolConnection {
  let callSequence = 0;

  const runAction = async (
    actionId: string,
    input: unknown,
    signal: AbortSignal,
  ): Promise<ScriptToolResult> => {
    const callActionRequestId = typeof params.context.actionRequestId === 'string' && params.context.actionRequestId.length > 0
      ? `${params.context.actionRequestId}:call:${++callSequence}`
      : undefined;
    const callContext: ActionExecutorContext = {
      ...params.context,
      ...(callActionRequestId ? { actionRequestId: callActionRequestId } : {}),
      signal,
    };
    try {
      const builtin = ActionIdSchema.safeParse(actionId);
      const prepared = builtin.success
        ? await params.executor.prepare(builtin.data, input, callContext)
        : (() => {
            const contributed = parseQualifiedPluginActionId(actionId);
            if (!contributed) {
              return Promise.resolve({
                kind: 'settled' as const,
                result: {
                  ok: false as const,
                  errorCode: 'unknown_action',
                  error: `Unknown Action "${actionId}".`,
                },
              });
            }
            return params.executor.prepare('action.invoke', { action: contributed, input }, callContext);
          })();
      const resolved = await prepared;
      const outcome: ActionExecuteResult = resolved.kind === 'settled'
        ? resolved.result
        : await resolved.invocation.run();
      const approval = outcome.ok ? ActionApprovalRequestCreatedResultSchema.safeParse(outcome.result) : null;
      if (approval?.success) {
        if (!params.observeApproval) {
          return {
            ok: false,
            errorCode: 'approval_required',
            error: 'Action requires approval, but approval observation is unavailable.',
          };
        }
        await params.onApprovalStateChange?.('waiting_for_approval');
        try {
          const observed = await params.observeApproval({
            artifactId: approval.data.artifactId,
            actionRequestId: callActionRequestId ?? approval.data.artifactId,
            actionId: approval.data.actionId,
            signal,
          });
          signal.throwIfAborted();
          return toScriptToolResult(observed);
        } finally {
          if (!signal.aborted) {
            await params.onApprovalStateChange?.('running').catch(() => undefined);
          }
        }
      }
      return toScriptToolResult(outcome);
    } catch (error) {
      signal.throwIfAborted();
      return {
        ok: false,
        errorCode: 'action_failed',
        error: error instanceof Error ? error.message : String(error),
        failureCause: projectActionFailureCauseV1(error, actionId),
      };
    }
  };

  return {
    execute: async (
      operation: ScriptToolOperation,
      input: Record<string, unknown>,
      signal: AbortSignal,
    ): Promise<ScriptToolResult> => {
      signal.throwIfAborted();
      if (operation === 'search') {
        return await runAction('action.spec.search', input, signal);
      }
      if (operation === 'describe') {
        const tool = typeof input.tool === 'string' ? input.tool : typeof input.id === 'string' ? input.id : '';
        if (!tool) {
          return { ok: false, errorCode: 'invalid_parameters', error: 'Tool identifier is required.' };
        }
        return await runAction('action.spec.get', { id: tool }, signal);
      }
      const source = typeof input.source === 'string' ? input.source : 'happier';
      const tool = typeof input.tool === 'string' ? input.tool : '';
      const args = input.args ?? {};
      if (!tool) {
        return { ok: false, errorCode: 'invalid_parameters', error: 'Tool name is required.' };
      }
      if (source === 'happier') {
        return await runAction(tool, args, signal);
      }
      // Qualified MCP server tool call routed through canonical `tools.call` (`SESSION_TOOLS_CALL_ACTION_ID_V1`).
      const outcome = await runAction(SESSION_TOOLS_CALL_ACTION_ID_V1, { source, tool, args }, signal);
      if (!outcome.ok) return outcome;
      const parsed = SessionToolsCallOutputV1Schema.safeParse(outcome.result);
      if (!parsed.success) return outcome;
      return parsed.data.ok
        ? { ok: true, result: parsed.data.result }
        : {
            ok: false,
            errorCode: parsed.data.errorCode,
            error: parsed.data.errorCode,
            ...(parsed.data.refusalCause ? { failureCause: parsed.data.refusalCause } : {}),
          };
    },
    close: () => undefined,
  };
}

export const UNAVAILABLE_WORKFLOW_CODE_MODE_CONNECTION: ScriptToolConnection = {
  execute: async () => ({
    ok: false,
    errorCode: 'code_mode_broker_unavailable',
    error: 'Code mode broker unavailable.',
  }),
  close: () => undefined,
};
