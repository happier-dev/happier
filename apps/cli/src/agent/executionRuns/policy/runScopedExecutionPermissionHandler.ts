import type { AcpPermissionHandler } from '@/agent/acp/AcpBackend';
import type { ExecutionRunPermissionInteractionMode, ExecutionRunPermissionInteractionRequestKind } from './executionRunPermissionInteractionPolicy';
import { type ExecutionRunPermissionCallContext, type ExecutionRunPermissionHandler, type ExecutionRunPermissionResponder } from './executionRunPermissionDecision';
import type { AcpPermissionCallContext } from '@/agent/acp/permissions/acpPermissionHandler';
import { NATIVE_TOOL_APPROVAL_ONCE_REQUEST_SOURCE, NATIVE_TOOL_APPROVAL_REQUEST_SOURCE } from '@happier-dev/protocol/sessions/permissions/v1';
import { prepareRunToolPolicy, type RunToolPolicyOptions, type ToolPermissionCallContext } from '@/agent/permissions/providerEnforced/immediatePolicy';
import type { PermissionResult } from '@/agent/permissions/providerEnforced/handler';
import { isHostOccurrenceQuestion } from '@/agent/permissions/requestKind';
import { buildRunScopedExecutionPermissionRequestId, readRunScopedExecutionPermissionRequestIdentity } from '@happier-dev/protocol/execution/runs/runPrimitives';

export { buildRunScopedExecutionPermissionRequestId };

/** The tool this turn was refused last, with the Agent's own call id. */
export type RefusedRunTool = Readonly<{ toolCallId: string; toolName: string; personRefused?: true; reasonCode?: string }>;

export function readRunScopedExecutionProviderRequestId(params: Readonly<{
  runId: string;
  controllerOccurrenceId: string;
  requestId: string;
}>): string | null {
  const runId = String(params.runId ?? '').trim();
  const controllerOccurrenceId = String(params.controllerOccurrenceId ?? '').trim();
  const identity = readRunScopedExecutionPermissionRequestIdentity(params.requestId);
  return runId && controllerOccurrenceId && identity?.runId === runId && identity.controllerOccurrenceId === controllerOccurrenceId
    ? identity.providerRequestId : null;
}

export function createRunScopedExecutionPermissionHandler(params: Readonly<{
  runId: string;
  controllerOccurrenceId: string;
  sidechainId?: string;
  handler: AcpPermissionHandler & Partial<Pick<ExecutionRunPermissionHandler, 'respondToPermissionRequest' | 'settleObservedDecision'>>;
  /** Explicit detached scope has no Session startup question owner. */
  parentSessionId?: string | null;
  toolPolicy?: RunToolPolicyOptions & Readonly<{ backendId?: string }>;
  mcpToolPolicy?: NonNullable<AcpPermissionCallContext['mcpToolPolicy']>;
  onPendingRequestAborted?: (request: Readonly<{
    requestId: string;
    reason: string;
  }>) => void | Promise<void>;
  readInteractionMode?: (requestKind: ExecutionRunPermissionInteractionRequestKind) => ExecutionRunPermissionInteractionMode;
  readOwnTurnWorkAuthority?: (turnId: string | null) => NonNullable<AcpPermissionCallContext['causalPermissionAuthority']> | undefined;
}>): Readonly<{
  handler: Omit<AcpPermissionHandler, 'handleToolCall'> & Pick<ExecutionRunPermissionHandler, 'handleToolCall' | 'settleObservedDecision'>;
  respondToPermissionRequest: ExecutionRunPermissionResponder;
  /** The refused tool. An unavailable approval survives later allowed tools until the turn settles. */
  readRefusedTool: () => RefusedRunTool | null;
  settleTurnPermissions: () => Promise<void>;
  dispose: (reason: string) => Promise<void>;
}> {
  const runId = String(params.runId ?? '').trim();
  if (!runId) throw new Error('Execution-run permission scope requires a non-blank runId');
  const controllerOccurrenceId = String(params.controllerOccurrenceId ?? '').trim();
  if (!controllerOccurrenceId) throw new Error('Execution-run permission scope requires a controller occurrence id');
  const abortPendingRequestAndFlush = params.handler.abortPendingRequestAndFlush;
  if (typeof abortPendingRequestAndFlush !== 'function') {
    throw new Error('Execution-run permission scope requires exact permission cancellation support');
  }
  const pendingRequestCounts = new Map<string, number>();
  const toolPolicy = params.toolPolicy ? prepareRunToolPolicy(params.toolPolicy) : undefined;
  const cleanupRequestIds = new Set<string>();
  const abortingRequestIds = new Set<string>();
  let refusedTool: RefusedRunTool | null = null;
  const noteDecision = (toolCallId: string, toolName: string, result: PermissionResult) => {
    // `abort` refuses the tool too; for some Agents it is the only "no", and they still end the turn themselves.
    refusedTool = result.decision === 'denied' || result.decision === 'abort'
      ? { toolCallId, toolName,
        ...(result.personRefused ? { personRefused: true } : {}),
        ...(result.reasonCode ? { reasonCode: result.reasonCode } : {}) }
      : refusedTool?.reasonCode === 'execution_run_interaction_unavailable' ? refusedTool : null;
  };
  const scopedRequestId = (requestId: string) => buildRunScopedExecutionPermissionRequestId({
    runId,
    controllerOccurrenceId,
    providerRequestId: requestId,
  });
  const scopedContext = (toolName: string, context: ExecutionRunPermissionCallContext): ToolPermissionCallContext => {
    const ownTurn = context?.turnId !== undefined
      && (context.source === NATIVE_TOOL_APPROVAL_REQUEST_SOURCE || context.source === NATIVE_TOOL_APPROVAL_ONCE_REQUEST_SOURCE)
      ? params.readOwnTurnWorkAuthority?.(context.turnId) : undefined;
    const mcpToolPolicy = context?.mcpToolPolicy?.selectedTool ? context.mcpToolPolicy
      : params.mcpToolPolicy ?? (toolPolicy?.getMcpToolContext
        ? { permissionMode: toolPolicy.permissionMode, readContext: toolPolicy.getMcpToolContext }
        : context?.mcpToolPolicy);
    const sidechainId = context?.sidechainId ?? params.sidechainId;
    return {
      ...context,
      ...(sidechainId ? { sidechainId } : {}),
      ...(toolPolicy ? { runToolPolicy: toolPolicy } : {}),
      ...(mcpToolPolicy ? { mcpToolPolicy } : {}),
      ...(ownTurn ? {
        causalPermissionAuthority: ownTurn,
        actionRequestAttributionV1: undefined,
        followsSessionPolicy: undefined,
        readRunInteractionMode: params.readInteractionMode ?? (() => 'interaction_unavailable'),
      } : params.readInteractionMode && !(isHostOccurrenceQuestion(toolName, context) && params.parentSessionId !== null)
        ? { readRunInteractionMode: params.readInteractionMode }
        : {}),
    };
  };

  const abortExact = async (requestId: string, reason: string, options?: Readonly<{ preserveQuestions?: boolean }>): Promise<void> => {
    if (!pendingRequestCounts.has(requestId) && !cleanupRequestIds.has(requestId)) return;
    cleanupRequestIds.add(requestId);
    abortingRequestIds.add(requestId);
    try {
      await abortPendingRequestAndFlush.call(params.handler, requestId, reason, options);
      await params.onPendingRequestAborted?.({ requestId, reason });
      pendingRequestCounts.delete(requestId);
      cleanupRequestIds.delete(requestId);
    } finally {
      abortingRequestIds.delete(requestId);
    }
  };
  const abortPendingRequestsAndFlush: NonNullable<AcpPermissionHandler['abortPendingRequestsAndFlush']> = async (reason, options) => {
    await Promise.all([...new Set([...pendingRequestCounts.keys(), ...cleanupRequestIds])].map(async (requestId) => {
      await abortExact(requestId, reason, options);
    }));
  };

  return {
    handler: {
      ...(params.handler.getImmediateDecision
        ? {
            getImmediateDecision: (toolCallId, toolName, input, context) => {
              const result = params.handler.getImmediateDecision!(scopedRequestId(toolCallId), toolName, input, scopedContext(toolName, context));
              if (result) noteDecision(toolCallId, toolName, result);
              return result;
            },
          }
        : {}),
      async handleToolCall(toolCallId, toolName, input, context) {
        const requestId = scopedRequestId(toolCallId);
        pendingRequestCounts.set(requestId, (pendingRequestCounts.get(requestId) ?? 0) + 1);
        try {
          const result = await params.handler.handleToolCall(requestId, toolName, input, scopedContext(toolName, context));
          // An answer that arrives while the request is taken back is not about the tool.
          if (!abortingRequestIds.has(requestId)) noteDecision(toolCallId, toolName, result);
          return result;
        } finally {
          const count = pendingRequestCounts.get(requestId);
          if (count && !abortingRequestIds.has(requestId)) {
            if (count === 1) pendingRequestCounts.delete(requestId);
            else pendingRequestCounts.set(requestId, count - 1);
          }
        }
      },
      async abortPendingRequestAndFlush(toolCallId, reason, options) {
        await abortExact(scopedRequestId(toolCallId), reason, options);
      },
      abortPendingRequestsAndFlush,
      async settleObservedDecision(observed) {
        const requestId = scopedRequestId(observed.requestId);
        if (!pendingRequestCounts.has(requestId) || !params.handler.settleObservedDecision) return false;
        return await params.handler.settleObservedDecision({ ...observed, requestId });
      },
    },
    respondToPermissionRequest(providerRequestId, response) {
      const requestId = scopedRequestId(providerRequestId);
      if (!pendingRequestCounts.has(requestId)) return false;
      const responder = params.handler.respondToPermissionRequest;
      if (!responder) return false;
      return responder(requestId, response);
    },
    readRefusedTool: () => refusedTool,
    settleTurnPermissions() {
      refusedTool = null;
      return abortPendingRequestsAndFlush('Execution run turn ended', { preserveQuestions: true });
    },
    dispose: abortPendingRequestsAndFlush,
  };
}
