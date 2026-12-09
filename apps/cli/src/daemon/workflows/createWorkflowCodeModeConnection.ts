import {
  ActionIdSchema,
  type ActionExecuteResult,
  type ActionExecutorContext,
} from '@happier-dev/protocol';
import { projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import type {
  ScriptToolConnection,
  ScriptToolOperation,
  ScriptToolResult,
} from '@/codeMode/runCodeModeBroker';

type WorkflowCodeActionExecutor = Readonly<{
  prepare: (
    actionId: string,
    input: unknown,
    context: ActionExecutorContext,
  ) => Promise<
    | Readonly<{ kind: 'ready'; invocation: Readonly<{ run: () => Promise<ActionExecuteResult> }> }>
    | Readonly<{ kind: 'settled'; result: ActionExecuteResult }>
  >;
}>;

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
}>): ScriptToolConnection {
  const runAction = async (
    actionId: string,
    input: unknown,
    signal: AbortSignal,
  ): Promise<ScriptToolResult> => {
    const callContext: ActionExecutorContext = { ...params.context, signal };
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
      if (resolved.kind === 'settled') {
        return toScriptToolResult(resolved.result);
      }
      return toScriptToolResult(await resolved.invocation.run());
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
      // Qualified MCP server tool call routed through canonical session.tools.call when available.
      return await runAction('session.tools.call', { source, tool, args }, signal);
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
