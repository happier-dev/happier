import type { ActionExecuteResult, ActionExecutorContext, ActionId } from '@happier-dev/protocol';
import {
  ActionIdSchema,
  SESSION_TOOLS_CALL_ACTION_ID_V1,
  SESSION_TOOLS_DESCRIBE_ACTION_ID_V1,
} from '@happier-dev/protocol/actions/actionIds';
import {
  ActionApprovalRequestCreatedResultSchema,
  parseActionExecuteFailure,
  projectActionFailureCauseV1,
  type ActionFailureCauseV1,
} from '@happier-dev/protocol/actions/actionExecutionResult';
import { SessionToolsCallOutputV1Schema } from '@happier-dev/protocol/actions/specs/sessionTools';
import { parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { isPluginError } from '@happier-dev/plugin-sdk/errors';
import type { SessionMcpCustomToolsBridge } from '@/mcp/runtime/sessionMcpToolsBridge';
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

export type WorkflowCodeMcpApprovalRequester = (params: Readonly<{
  source: string;
  toolName: string;
  args: unknown;
  summary: string;
  signal: AbortSignal;
}>) => Promise<
  | Readonly<{ ok: true }>
  | Readonly<{ ok: false; errorCode: string; error: string; failureCause?: ActionFailureCauseV1 }>
>;

export type WorkflowCodeMcpBrokerHandle = Readonly<{
  bridge: SessionMcpCustomToolsBridge;
  close?: () => Promise<void> | void;
}>;

export type WorkflowCodeMcpBrokerOpener = (params: Readonly<{
  context: ActionExecutorContext;
  signal: AbortSignal;
  requestApproval?: WorkflowCodeMcpApprovalRequester;
}>) => Promise<WorkflowCodeMcpBrokerHandle>;

type ScriptToolFailure = Extract<ScriptToolResult, { ok: false }>;
type WorkflowCodeMcpBrokerFailure = Readonly<{ failure: ScriptToolFailure }>;

function toScriptToolResult(result: ActionExecuteResult): ScriptToolResult {
  if (result.ok) {
    return { ok: true, result: result.result ?? null };
  }
  return toScriptToolFailure(result);
}

function toScriptToolFailure(result: ScriptToolFailure): ScriptToolFailure {
  return {
    ok: false,
    errorCode: result.errorCode,
    error: result.error,
    ...(result.failureCause ? { failureCause: result.failureCause } : {}),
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
  mcpBridge?: SessionMcpCustomToolsBridge;
  openMcpBroker?: WorkflowCodeMcpBrokerOpener;
}>): ScriptToolConnection {
  let callSequence = 0;
  let openedMcpBrokerPromise: Promise<WorkflowCodeMcpBrokerHandle> | null = null;
  let closed = false;

  const requestMcpApproval: WorkflowCodeMcpApprovalRequester = async ({
    source,
    toolName,
    args,
    summary,
    signal,
  }) => {
    signal.throwIfAborted();
    if (!params.observeApproval) {
      return {
        ok: false,
        errorCode: 'approval_required',
        error: 'MCP tool requires approval, but approval observation is unavailable.',
      };
    }
    const callActionRequestId = typeof params.context.actionRequestId === 'string' && params.context.actionRequestId.length > 0
      ? `${params.context.actionRequestId}:mcp:${++callSequence}`
      : undefined;
    const callContext: ActionExecutorContext = {
      ...params.context,
      ...(callActionRequestId ? { actionRequestId: callActionRequestId } : {}),
      signal,
    };
    const normalizedArgs = args && typeof args === 'object' && !Array.isArray(args)
      ? args as Record<string, unknown>
      : {};
    try {
      const prepared = await params.executor.prepare(
        'approval.request.create',
        {
          actionId: SESSION_TOOLS_CALL_ACTION_ID_V1,
          actionArgs: { source, tool: toolName, args: normalizedArgs },
          summary,
          createdBy: { surface: 'cli' as const },
        },
        callContext,
      );
      const outcome: ActionExecuteResult = prepared.kind === 'settled'
        ? prepared.result
        : await prepared.invocation.run();
      if (!outcome.ok) {
        return {
          ok: false,
          errorCode: outcome.errorCode,
          error: outcome.error,
          ...('failureCause' in outcome && outcome.failureCause ? { failureCause: outcome.failureCause } : {}),
        };
      }
      const approvalCreated = ActionApprovalRequestCreatedResultSchema.safeParse(outcome.result);
      const artifactId = approvalCreated.success
        ? approvalCreated.data.artifactId
        : (outcome.result && typeof outcome.result === 'object' && !Array.isArray(outcome.result)
            && typeof (outcome.result as { artifactId?: unknown }).artifactId === 'string'
            && (outcome.result as { artifactId: string }).artifactId.length > 0)
          ? (outcome.result as { artifactId: string }).artifactId
          : null;
      if (!artifactId) {
        return {
          ok: false,
          errorCode: 'approval_required',
          error: 'MCP tool approval request did not return an artifact id.',
        };
      }
      await params.onApprovalStateChange?.('waiting_for_approval');
      try {
        const observed = await params.observeApproval({
          artifactId,
          actionRequestId: callActionRequestId ?? artifactId,
          actionId: SESSION_TOOLS_CALL_ACTION_ID_V1,
          signal,
        });
        signal.throwIfAborted();
        if (!observed.ok) {
          return {
            ok: false,
            errorCode: observed.errorCode,
            error: observed.error,
            ...('failureCause' in observed && observed.failureCause ? { failureCause: observed.failureCause } : {}),
          };
        }
        return { ok: true };
      } finally {
        if (!signal.aborted) {
          await params.onApprovalStateChange?.('running').catch(() => undefined);
        }
      }
    } catch (error) {
      signal.throwIfAborted();
      return {
        ok: false,
        errorCode: 'approval_failed',
        error: error instanceof Error ? error.message : String(error),
        failureCause: projectActionFailureCauseV1(error, SESSION_TOOLS_CALL_ACTION_ID_V1),
      };
    }
  };

  const resolveMcpBridge = async (signal: AbortSignal): Promise<SessionMcpCustomToolsBridge | WorkflowCodeMcpBrokerFailure | null> => {
    if (params.mcpBridge) return params.mcpBridge;
    if (!params.openMcpBroker) return null;
    if (!openedMcpBrokerPromise) {
      openedMcpBrokerPromise = params.openMcpBroker({
        context: params.context,
        signal,
        requestApproval: requestMcpApproval,
      }).catch((error) => {
        openedMcpBrokerPromise = null;
        throw error;
      });
    }
    return await openedMcpBrokerPromise.then(handle => handle.bridge, (error: unknown): WorkflowCodeMcpBrokerFailure => {
      const refusal = parseActionExecuteFailure(error);
      if (refusal) return { failure: toScriptToolFailure(refusal) };
      if (isPluginError(error)) return { failure: { ok: false, errorCode: error.code, error: error.message,
        failureCause: projectActionFailureCauseV1(error, SESSION_TOOLS_CALL_ACTION_ID_V1) } };
      throw error;
    });
  };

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
        const sourceFilter = typeof input.source === 'string' ? input.source.trim() || null : null;
        const action = runAction('action.spec.search', input, signal);
        const bridgeOpening = sourceFilter === 'happier' ? null : resolveMcpBridge(signal).catch(() => null);
        const actionOutcome = await action;
        const broker = await bridgeOpening;
        const refusal = broker && 'failure' in broker ? broker.failure : null;
        if (sourceFilter && refusal) return refusal;
        const custom = broker && !('failure' in broker)
          ? await broker.list(signal)
          : refusal
            ? { tools: [], warnings: [{ source: 'mcp', error: refusal.errorCode }] }
            : sourceFilter === 'happier' && (params.mcpBridge || params.openMcpBroker)
              ? { tools: [], warnings: [] }
              : null;
        if (!custom) return actionOutcome;
        const query = typeof input.query === 'string' ? input.query.trim().toLowerCase() : '';
        const matchedMcpTools = custom.tools
          .filter((tool) => !sourceFilter || tool.source === sourceFilter)
          .filter((tool) => {
            if (!query) return true;
            const hay = `${tool.source}/${tool.name} ${tool.description ?? ''}`.toLowerCase();
            return hay.includes(query);
          })
          .map((tool) => ({
            id: `${tool.source}/${tool.name}`,
            source: tool.source,
            tool: tool.name,
            ...(tool.description ? { description: tool.description } : {}),
          }));
        if (!actionOutcome.ok) {
          return matchedMcpTools.length > 0
            ? { ok: true, result: { tools: matchedMcpTools, ...(custom.warnings.length > 0 ? { warnings: [...custom.warnings] } : {}) } }
            : actionOutcome;
        }
        const base = actionOutcome.result && typeof actionOutcome.result === 'object' && !Array.isArray(actionOutcome.result)
          ? actionOutcome.result as Record<string, unknown>
          : {};
        return {
          ok: true,
          result: {
            ...base,
            mcpTools: matchedMcpTools,
            ...(custom.warnings.length > 0 ? { warnings: [...custom.warnings] } : {}),
          },
        };
      }
      if (operation === 'describe') {
        const rawTool = typeof input.tool === 'string' ? input.tool : typeof input.id === 'string' ? input.id : '';
        const explicitSource = typeof input.source === 'string' && input.source.trim().length > 0 ? input.source.trim() : undefined;
        let source = explicitSource ?? 'happier';
        let tool = rawTool;
        if (!explicitSource && rawTool.includes('/')) {
          const slashIndex = rawTool.indexOf('/');
          source = rawTool.slice(0, slashIndex);
          tool = rawTool.slice(slashIndex + 1);
        }
        if (!tool) {
          return { ok: false, errorCode: 'invalid_parameters', error: 'Tool identifier is required.' };
        }
        if (source === 'happier') {
          return await runAction('action.spec.get', { id: tool }, signal);
        }
        const bridge = await resolveMcpBridge(signal).catch(() => null);
        if (bridge && 'failure' in bridge) return bridge.failure;
        if (bridge?.describe) {
          const described = await bridge.describe(source, tool, signal);
          if (!described) {
            return { ok: false, errorCode: 'unknown_tool', error: `Unknown MCP tool "${source}/${tool}".` };
          }
          return {
            ok: true,
            result: {
              id: `${source}/${tool}`,
              source,
              tool,
              ...(described.description ? { description: described.description } : {}),
              inputSchema: described.inputSchema ?? { type: 'object' },
            },
          };
        }
        return await runAction(SESSION_TOOLS_DESCRIBE_ACTION_ID_V1, { source, tool }, signal);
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
      const bridge = await resolveMcpBridge(signal).catch((error: unknown): WorkflowCodeMcpBrokerFailure => ({
        failure: { ok: false, errorCode: 'mcp_broker_unavailable', error: error instanceof Error ? error.message : String(error) },
      }));
      if (bridge && 'failure' in bridge) {
        signal.throwIfAborted();
        return bridge.failure;
      }
      if (bridge) {
        const requesterAccountId = typeof params.context.expectedAccountId === 'string'
          && params.context.expectedAccountId.length > 0
          ? params.context.expectedAccountId
          : undefined;
        const outcome = await bridge.call({
          source,
          toolName: tool,
          args: args && typeof args === 'object' && !Array.isArray(args) ? args as Record<string, unknown> : {},
          ...(requesterAccountId ? { requesterAccountId } : {}),
        }, signal);
        return outcome.ok
          ? { ok: true, result: outcome.result ?? null }
          : {
              ok: false,
              errorCode: outcome.errorCode,
              error: outcome.error,
              ...('failureCause' in outcome && outcome.failureCause ? { failureCause: outcome.failureCause } : {}),
            };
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
    close: async () => {
      if (closed) return;
      closed = true;
      if (!openedMcpBrokerPromise) return;
      const handle = await openedMcpBrokerPromise.catch(() => null);
      await handle?.close?.();
    },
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
