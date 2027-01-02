import type { WorkflowAcceptedSnapshotV1 } from '@happier-dev/protocol/workflows/workflowDefinitionV1';
import { omitPullRequestGithubStepOwnership } from './workflowActionAdmission';
import { ActionApprovalRequestCreatedResultAnswerSchema } from '@happier-dev/protocol/actions/actionApprovalRequestCreatedResultV1';
import { createWorkflowCodeActionRequestIdV1 } from '@happier-dev/protocol/workflows/workflowSessionScopeV1';
import type { ActionExecuteResult, ActionExecutorContext, ActionId } from '@happier-dev/protocol';
import { isSessionAttentionResponseActionId } from '@happier-dev/protocol/actions/actionApprovalPolicy';
import { resolveSessionIdFromInput } from '@happier-dev/protocol/actions/executor/sessionScope';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import {
  ActionIdSchema,
  SESSION_TOOLS_CALL_ACTION_ID_V1,
  SESSION_TOOLS_DESCRIBE_ACTION_ID_V1,
} from '@happier-dev/protocol/actions/actionIds';
import {
  createActionExecuteFailureError,
  parseActionExecuteFailure,
  projectActionFailureCauseV1,
  type ActionFailureCauseV1,
} from '@happier-dev/protocol/actions/actionExecutionResult';
import { SessionToolsCallInputV1Schema, SessionToolsCallOutputV1Schema } from '@happier-dev/protocol/actions/specs/sessionTools';
import { parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { isPluginError } from '@happier-dev/plugin-sdk/errors';
import { describeSessionTool, projectSessionToolSearch } from '@/mcp/runtime/sessionToolActions';
import type { SessionMcpCustomToolsBridge } from '@/mcp/runtime/sessionMcpToolsBridge';
import { McpServerCatalogUnavailableError } from '@/mcp/servers/readMcpServersSettingsFromAccountSettings';
import { SavedSecretResolutionError, savedSecretOperationAdmissionStatus } from '@/settings/secrets/savedSecretCatalog';
import { SavedSecretOperationAdmissionError } from '@/settings/secrets/savedSecretCatalogRead';
import type {
  ScriptToolConnection,
  ScriptToolOperation,
  ScriptToolResult,
} from '@/codeMode/runCodeModeBroker';

import { SessionToolsSearchInputV1Schema } from '@happier-dev/protocol/actions/specs/sessionTools';

type WorkflowCodeActionExecutor = Readonly<{
  requestApprovalForAdmittedInvocation?: ReturnType<typeof import('@happier-dev/protocol')['createActionExecutor']>['requestApprovalForAdmittedInvocation'];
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
  signal: AbortSignal;
  execute: () => Promise<ActionExecuteResult>;
}>) => Promise<
  | Readonly<{ ok: true; result: unknown }>
  | Extract<ScriptToolResult, { ok: false }>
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

export function projectWorkflowCodeMcpSecretRefusal(error: unknown): ScriptToolFailure | undefined {
  if (error instanceof SavedSecretOperationAdmissionError || error instanceof SavedSecretResolutionError) {
    const errorCode = 'saved_secret_resolution_failed' satisfies SavedSecretResolutionError['code'];
    const reason = error instanceof SavedSecretOperationAdmissionError
      ? savedSecretOperationAdmissionStatus(error.reason)
      : error.status;
    const failureCause = error instanceof SavedSecretOperationAdmissionError ? error.failureCause : undefined;
    return {
      ok: false,
      errorCode,
      error: errorCode,
      details: { reason },
      ...(failureCause ? { failureCause } : {}),
    };
  }
  return undefined;
}

function toScriptToolResult(
  result: ActionExecuteResult, actionId: string, input: unknown, context: ActionExecutorContext,
): ScriptToolResult {
  if (result.ok) {
    return { ok: true, result: result.result ?? null };
  }
  const failure = toScriptToolFailure(result);
  if (result.errorCode !== 'permission_request_not_found' || !isSessionAttentionResponseActionId(actionId)) {
    return failure;
  }
  const sessionId = resolveSessionIdFromInput(input, context);
  const { requestId, turnId } = readRecord(input);
  if (!sessionId || typeof requestId !== 'string') return failure;
  return {
    ...failure,
    sessionAttentionRefusal: { actionId, input: { sessionId, requestId, ...(typeof turnId === 'string' ? { turnId } : {}) } },
  };
}

function toScriptToolFailure(result: ScriptToolFailure): ScriptToolFailure {
  return {
    ok: false,
    errorCode: result.errorCode,
    error: result.error,
    ...(result.details === undefined ? {} : { details: result.details }),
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
  source?: WorkflowAcceptedSnapshotV1['source'];
  observeApproval?: WorkflowCodeApprovalObserver;
  onApprovalStateChange?: (state: 'waiting_for_approval' | 'running') => Promise<void>;
  mcpBridge?: SessionMcpCustomToolsBridge;
  openMcpBroker?: WorkflowCodeMcpBrokerOpener;
}>): ScriptToolConnection {
  let callSequence = 0;
  let openedMcpBrokerPromise: Promise<WorkflowCodeMcpBrokerHandle> | null = null;
  let closed = false;
  let approvalWaitObserver: ((waiting: boolean) => void) | undefined;
  let approvalWaitDepth = 0;
  let approvalStateProjection: Promise<void> | undefined;
  const onApprovalStateChange = params.onApprovalStateChange;

  const changeApprovalWait = (waiting: boolean, signal: AbortSignal) => {
    const changed = waiting ? approvalWaitDepth++ === 0 : --approvalWaitDepth === 0;
    if (changed) {
      approvalWaitObserver?.(waiting);
      if (onApprovalStateChange && (waiting || !signal.aborted)) {
        // Write transitions in order. A failed projection cannot replace the tool result.
        const state = waiting ? 'waiting_for_approval' : 'running';
        approvalStateProjection = (approvalStateProjection ?? Promise.resolve())
          .then(() => onApprovalStateChange(state)).catch(() => undefined);
      }
    }
    return approvalStateProjection;
  };

  const requestMcpApproval: WorkflowCodeMcpApprovalRequester = async ({ source, toolName, args, signal, execute }) => {
    signal.throwIfAborted();
    const requestApproval = params.executor.requestApprovalForAdmittedInvocation;
    if (!requestApproval) {
      return { ok: false, errorCode: 'approval_required', error: 'MCP approval continuation is unavailable.' };
    }
    const callActionRequestId = typeof params.context.actionRequestId === 'string' && params.context.actionRequestId.length > 0
      ? `${params.context.actionRequestId}:mcp:${++callSequence}` : undefined;
    let stateProjection: Promise<void> | undefined;
    let waiting = false;
    const callContext: ActionExecutorContext = { ...params.context,
      ...(callActionRequestId ? { actionRequestId: callActionRequestId } : {}), signal,
      operationOwnerUpdate: {
        update(update) {
          params.context.operationOwnerUpdate?.update(update);
          if (update.progress?.phase === 'waiting_for_approval' && !waiting) {
            waiting = true;
            stateProjection = changeApprovalWait(true, signal);
          } else if (update.progress && Object.keys(update.progress).length === 0 && waiting) {
            waiting = false;
            stateProjection = changeApprovalWait(false, signal);
          }
        },
      },
    };
    try {
      const observed = await requestApproval({ actionId: SESSION_TOOLS_CALL_ACTION_ID_V1,
        input: { source, tool: toolName, args }, context: callContext,
        execute: async () => { await stateProjection; return await execute(); } });
      if (!observed.ok) return { ok: false, errorCode: observed.errorCode, error: observed.error,
        ...(observed.details === undefined ? {} : { details: observed.details }),
        ...('failureCause' in observed && observed.failureCause ? { failureCause: observed.failureCause } : {}) };
      const output = SessionToolsCallOutputV1Schema.parse(observed.result);
      return output.ok ? output : { ok: false, errorCode: output.errorCode, error: output.signInMessage ?? output.errorCode,
        ...(output.refusalCause ? { failureCause: output.refusalCause } : {}) };
    } catch (error) {
      signal.throwIfAborted();
      return { ok: false, errorCode: 'approval_failed', error: error instanceof Error ? error.message : String(error),
        failureCause: projectActionFailureCauseV1(error, SESSION_TOOLS_CALL_ACTION_ID_V1) };
    } finally {
      if (waiting) stateProjection = changeApprovalWait(false, signal);
      await stateProjection;
    }
  };

  const projectMcpFailure = (error: unknown, signal: AbortSignal): WorkflowCodeMcpBrokerFailure => {
    signal.throwIfAborted();
    const refusal = parseActionExecuteFailure(error);
    if (refusal) return { failure: toScriptToolFailure(refusal) };
    if (!(error instanceof McpServerCatalogUnavailableError)) throw error;
    return { failure: { ok: false, errorCode: error.code, error: error.message, details: { reason: error.reason } } };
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
      if (signal.aborted) {
        return { failure: { ok: false, errorCode: 'cancelled', error: 'cancelled' } };
      }
      if (error instanceof McpServerCatalogUnavailableError) return projectMcpFailure(error, signal);
      const secretRefusal = projectWorkflowCodeMcpSecretRefusal(error);
      if (secretRefusal) return { failure: secretRefusal };
      return { failure: { ok: false, errorCode: 'mcp_broker_unavailable', error: 'mcp_broker_unavailable' } };
    });
  };

  const runAction = async (
    actionId: string,
    input: unknown,
    signal: AbortSignal,
  ): Promise<ScriptToolResult> => {
    const callActionRequestId = typeof params.context.actionRequestId === 'string' && params.context.actionRequestId.length > 0
      ? createWorkflowCodeActionRequestIdV1(params.context.actionRequestId, ++callSequence)
      : undefined;
    const callContext: ActionExecutorContext = {
      ...omitPullRequestGithubStepOwnership(params.context, params.source, actionId, input),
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
      const approval = outcome.ok ? ActionApprovalRequestCreatedResultAnswerSchema.safeParse(outcome.result) : null;
      if (approval?.success) {
        if (!params.observeApproval) {
          return {
            ok: false,
            errorCode: 'approval_required',
            error: 'Action requires approval, but approval observation is unavailable.',
          };
        }
        const waitingProjection = changeApprovalWait(true, signal);
        try {
          await waitingProjection;
          const observed = await params.observeApproval({
            artifactId: approval.data.artifactId,
            actionRequestId: callActionRequestId ?? approval.data.artifactId,
            actionId: approval.data.actionId,
            signal,
          });
          signal.throwIfAborted();
          return toScriptToolResult(observed, actionId, input, callContext);
        } finally {
          await changeApprovalWait(false, signal);
        }
      }
      return toScriptToolResult(outcome, actionId, input, callContext);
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
    observeApprovalWait(listener) {
      approvalWaitObserver = listener;
      return () => { if (approvalWaitObserver === listener) approvalWaitObserver = undefined; };
    },
    execute: async (
      operation: ScriptToolOperation,
      input: Record<string, unknown>,
      signal: AbortSignal,
    ): Promise<ScriptToolResult> => {
      signal.throwIfAborted();
      if (operation === 'search') {
        const sourceFilter = typeof input.source === 'string' ? input.source.trim() || undefined : undefined;
        const search = SessionToolsSearchInputV1Schema.safeParse({ query: input.query, limit: input.limit });
        if (!search.success) {
          return { ok: false, errorCode: 'invalid_parameters', error: 'Invalid tool search input.' };
        }
        const action = !sourceFilter || sourceFilter === 'happier'
          ? runAction('action.spec.search', { ...search.data, limit: null }, signal)
          : null;
        const brokerOpening = sourceFilter === 'happier' ? null : resolveMcpBridge(signal);
        const [actionOutcome, broker] = await Promise.all([action, brokerOpening]);
        if (actionOutcome && !actionOutcome.ok && actionOutcome.errorCode === 'cancelled') return actionOutcome;
        const listed = broker && !('failure' in broker)
          ? await broker.list(signal, sourceFilter).catch(error => projectMcpFailure(error, signal))
          : broker;
        const refusal = listed && 'failure' in listed ? listed.failure : null;
        if (sourceFilter && refusal) return refusal;
        const custom = listed && !('failure' in listed)
          ? listed
          : { tools: [], warnings: refusal ? [{ source: 'mcp', error: refusal.errorCode }] : [] };
        const result = projectSessionToolSearch(search.data, actionOutcome?.ok ? actionOutcome.result : undefined, custom);
        if (actionOutcome && !actionOutcome.ok && result.tools.length === 0) return actionOutcome;
        return { ok: true, result };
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
        const bridge = source === 'happier' ? null : await resolveMcpBridge(signal);
        if (bridge && 'failure' in bridge) return bridge.failure;
        if (source !== 'happier' && !bridge?.describe) {
          return await runAction(SESSION_TOOLS_DESCRIBE_ACTION_ID_V1, { source, tool }, signal);
        }
        try {
          return { ok: true, result: await describeSessionTool({ source, tool }, {
            signal,
            readAction: async args => {
              const outcome = await runAction('action.spec.get', args, signal);
              if (!outcome.ok) throw createActionExecuteFailureError(outcome);
              return outcome.result;
            },
            describeCustom: bridge?.describe,
          }) };
        } catch (error) {
          signal.throwIfAborted();
          const refusal = parseActionExecuteFailure(error);
          if (refusal) return toScriptToolFailure(refusal);
          if (error instanceof McpServerCatalogUnavailableError) return projectMcpFailure(error, signal).failure;
          if (error instanceof Error && 'code' in error && error.code === 'unknown_tool') {
            return { ok: false, errorCode: 'unknown_tool', error: error.message };
          }
          throw error;
        }
      }
      const source = typeof input.source === 'string' ? input.source : 'happier';
      const tool = typeof input.tool === 'string' ? input.tool : '';
      if (!tool) {
        return { ok: false, errorCode: 'invalid_parameters', error: 'Tool name is required.' };
      }
      if (source === 'happier') {
        return await runAction(tool, input.args ?? {}, signal);
      }
      const call = SessionToolsCallInputV1Schema.safeParse({ source, tool, args: input.args });
      if (!call.success) {
        return { ok: false, errorCode: 'invalid_parameters', error: 'MCP tool arguments must be a JSON object.' };
      }
      const { args = {} } = call.data;
      const bridge = await resolveMcpBridge(signal);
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
          args,
          ...(requesterAccountId ? { requesterAccountId } : {}),
        }, signal).catch(error => projectMcpFailure(error, signal).failure);
        return outcome.ok
          ? { ok: true, result: outcome.result ?? null }
          : toScriptToolFailure(outcome);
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
            error: parsed.data.signInMessage ?? parsed.data.errorCode,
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
