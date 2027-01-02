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

function isNativeToolApproval(context: Readonly<{ source?: string | null }> | null | undefined): boolean {
  return context?.source === NATIVE_TOOL_APPROVAL_REQUEST_SOURCE || context?.source === NATIVE_TOOL_APPROVAL_ONCE_REQUEST_SOURCE;
}

export function isOccurrenceApproval(context: Readonly<{ source?: string | null; lifetime?: 'turn' | 'occurrence' }> | null | undefined): boolean {
  return context?.lifetime === 'occurrence' && isNativeToolApproval(context);
}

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
  scopeRequestId: (requestId: string) => string;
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
  const pendingRequests = new Map<string, { count: number; occurrenceApproval: boolean }>();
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
    const ownTurn = context?.turnId !== undefined && isNativeToolApproval(context) && !isOccurrenceApproval(context)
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
    if (!pendingRequests.has(requestId) && !cleanupRequestIds.has(requestId)) return;
    cleanupRequestIds.add(requestId);
    abortingRequestIds.add(requestId);
    try {
      await abortPendingRequestAndFlush.call(params.handler, requestId, reason, options);
      await params.onPendingRequestAborted?.({ requestId, reason });
      pendingRequests.delete(requestId);
      cleanupRequestIds.delete(requestId);
    } finally {
      abortingRequestIds.delete(requestId);
    }
  };
  const abortPendingRequestsAndFlush: NonNullable<AcpPermissionHandler['abortPendingRequestsAndFlush']> = async (reason, options) => {
    await Promise.all([...new Set([...pendingRequests.keys(), ...cleanupRequestIds])].map(async (requestId) => {
      if (options?.keepRetainedPastTurn && pendingRequests.get(requestId)?.occurrenceApproval) return;
      await abortExact(requestId, reason, options);
    }));
  };

  return {
    scopeRequestId: scopedRequestId,
    handler: {
      ...(params.handler.getImmediateDecision
        ? {
            getImmediateDecision: (toolCallId, toolName, input, context) => {
              const result = params.handler.getImmediateDecision!(scopedRequestId(toolCallId), toolName, input, scopedContext(toolName, context));
              if (result && !isOccurrenceApproval(context)) noteDecision(toolCallId, toolName, result);
              return result;
            },
          }
        : {}),
      async handleToolCall(toolCallId, toolName, input, context) {
        const requestId = scopedRequestId(toolCallId);
        const occurrenceApproval = isOccurrenceApproval(context);
        const pending = pendingRequests.get(requestId) ?? { count: 0, occurrenceApproval };
        pending.count += 1;
        pendingRequests.set(requestId, pending);
        try {
          const result = await params.handler.handleToolCall(requestId, toolName, input, scopedContext(toolName, context));
          // An answer that arrives while the request is taken back is not about the tool.
          if (!occurrenceApproval && !abortingRequestIds.has(requestId)) noteDecision(toolCallId, toolName, result);
          return result;
        } finally {
          if (pendingRequests.get(requestId) === pending && !abortingRequestIds.has(requestId)) {
            pending.count -= 1;
            if (pending.count === 0) pendingRequests.delete(requestId);
          }
        }
      },
      async abortPendingRequestAndFlush(toolCallId, reason, options) {
        await abortExact(scopedRequestId(toolCallId), reason, options);
      },
      abortPendingRequestsAndFlush,
      async settleObservedDecision(observed) {
        const requestId = scopedRequestId(observed.requestId);
        if (!pendingRequests.has(requestId) || !params.handler.settleObservedDecision) return false;
        return await params.handler.settleObservedDecision({ ...observed, requestId });
      },
    },
    respondToPermissionRequest(providerRequestId, response) {
      const requestId = scopedRequestId(providerRequestId);
      if (!pendingRequests.has(requestId)) return false;
      const responder = params.handler.respondToPermissionRequest;
      if (!responder) return false;
      return responder(requestId, response);
    },
    readRefusedTool: () => refusedTool,
    settleTurnPermissions() {
      refusedTool = null;
      return abortPendingRequestsAndFlush('Execution run turn ended', { preserveQuestions: true, keepRetainedPastTurn: true });
    },
    dispose: abortPendingRequestsAndFlush,
  };
}
