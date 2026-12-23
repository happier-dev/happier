import type { AcpPermissionHandler } from '@/agent/acp/AcpBackend';
import type {
  AcpPermissionCallContext,
  AcpPermissionCausalAuthority,
} from '@/agent/acp/permissions/acpPermissionHandler';
import { resolveCausalPermissionMode } from '@/agent/permissions/causalPermissionMode';
import type { PermissionMode } from '@/api/types';
import type { AgentSessionConfigurationSnapshotV1 } from '@happier-dev/protocol/runtime/agentSessionV1';

import { executionRunPermissionIntentV1 as permissionMode } from '@happier-dev/protocol/actions/executionRunActionPermissionMode';
import { prepareMcpToolCatalog, type McpToolPolicyContext } from '@/mcp/runtime/resolveMcpToolIdentity';
import { SessionInputCausalPermissionAuthorityV1Schema, type SessionInputCausalPermissionAuthorityV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import type { ProviderEnforcedPermissionHandler, PermissionResult } from '@/agent/permissions/providerEnforced/handler';
import type { AgentStateRequestStore } from '@/agent/permissions/agentStateRequestStore';
import { applyNativePermissionImmediateDecision, resolveNativePermissionChoice } from '@/agent/permissions/nativePermissionChoice';
import { isHostOccurrenceQuestion, resolveStructuredQuestionRequestMetadata } from '@/agent/permissions/requestKind';
import { normalizePermissionRequestOwner, permissionRequestOwnersEqual } from '@/agent/permissions/permissionRequestOwner';
import { prepareRunToolPolicy, readToolPermissionFacts, resolveImmediateToolPermission, resolvePendingRunToolPermission,
  type ToolPermissionCallContext } from '@/agent/permissions/providerEnforced/immediatePolicy';
import {
  PermissionRequestAbortError, PermissionRequestCoordinator,
  type PermissionRequestCoordinatorCompletedRequest, type PermissionRequestCoordinatorRequest,
} from '@/agent/permissions/permissionRequestCoordinator';
import type { ExecutionRunPermissionRequestStoreProvider } from '@/agent/runtime/bridges/executionRun/executionRunPermissionResponseTarget';

export type ExecutionRunPermissionCallContext = Parameters<ProviderEnforcedPermissionHandler['handleToolCall']>[3];
type ObservedPermissionResult = Pick<Parameters<ProviderEnforcedPermissionHandler['settleObservedDecision']>[0], 'decision' | 'answers' | 'answerDetails'>;
export type ExecutionRunPermissionResponder = (toolCallId: string, response: boolean | PermissionResult) =>
  boolean | PermissionResult | null | Promise<boolean | PermissionResult | null>;

/** Admission for a fresh Run input; an earlier turn never supplies its authority. */
export function resolveExecutionRunInputAuthority(input: Readonly<{
  permissionMode: string;
  causalPermissionAuthority?: unknown;
  effectiveCallerPermissionMode?: string;
}>): Readonly<{
  ok: true;
  causalPermissionAuthority: SessionInputCausalPermissionAuthorityV1;
  effectiveCallerPermissionMode: PermissionMode;
}> | Readonly<{ ok: false; errorCode: 'execution_run_not_allowed'; error: string }> {
  const failure = { ok: false as const, errorCode: 'execution_run_not_allowed' as const,
    error: 'causal_permission_authority_invalid' };
  const hasAuthority = Object.hasOwn(input, 'causalPermissionAuthority');
  // A private caller mode proves that this input must carry its original witness.
  if (!hasAuthority && input.effectiveCallerPermissionMode !== undefined) return failure;
  const parsed = SessionInputCausalPermissionAuthorityV1Schema.safeParse(hasAuthority
    ? input.causalPermissionAuthority
    : { kind: 'admittedSessionInputV1', admittedPermissionCeiling: permissionMode(input.permissionMode) });
  if (!parsed.success) return failure;
  const resolved = resolveCausalPermissionMode({ currentPermissionMode: permissionMode(input.permissionMode),
    context: { causalPermissionAuthority: parsed.data,
      ...(input.effectiveCallerPermissionMode !== undefined ? { callerPermissionMode: input.effectiveCallerPermissionMode } : {}) },
  });
  return resolved.ok
    ? { ok: true, causalPermissionAuthority: parsed.data, effectiveCallerPermissionMode: resolved.effectiveMode }
    : failure;
}

export type ExecutionRunPermissionHandler = Omit<AcpPermissionHandler, 'handleToolCall'> & Readonly<{
  handleToolCall: ProviderEnforcedPermissionHandler['handleToolCall'];
  getImmediateDecision: NonNullable<AcpPermissionHandler['getImmediateDecision']>;
  respondToPermissionRequest: ExecutionRunPermissionResponder;
  settleObservedDecision: ProviderEnforcedPermissionHandler['settleObservedDecision'];
}>;

export function createExecutionRunPermissionHandler(args: Readonly<{
  permissionMode: string;
  allowedTools?: AgentSessionConfigurationSnapshotV1['allowedTools'];
  unlistedTools?: AgentSessionConfigurationSnapshotV1['unlistedTools'];
  workspaceWrites?: 'allow' | 'deny';
  backendId: string;
  causalPermissionAuthority?: AcpPermissionCausalAuthority;
  reviewVerification?: Parameters<typeof prepareRunToolPolicy>[0]['reviewVerification'];
  getMcpToolContext?: () => McpToolPolicyContext | null;
  getPermissionRequestStore?: ExecutionRunPermissionRequestStoreProvider;
  decoratePendingRequest?: (request: PermissionRequestCoordinatorRequest) => PermissionRequestCoordinatorRequest;
  publishPendingRequest?: (request: Parameters<AgentStateRequestStore['publishRequest']>[0]) => Promise<void> | void;
}>): ExecutionRunPermissionHandler {
  const readStore = () => args.getPermissionRequestStore?.();
  const coordinator = new PermissionRequestCoordinator<PermissionResult>({ store: {
    publishRequest: request => args.publishPendingRequest?.(request),
    readOutstandingRequest: id => readStore()?.readOutstandingRequest?.(id) ?? null,
    hasOutstandingRequest: id => readStore()?.readOutstandingRequest?.(id) != null,
    hasPermissionResponseClaim: id => readStore()?.hasPermissionResponseClaim?.(id) === true,
    listOutstandingRequests: () => readStore()?.listOutstandingRequests?.() ?? [],
    captureRequestApplication: (id, expected) => readStore()?.captureRequestApplication?.(id, expected) ?? null,
    readAppliedCompletion: completion => readStore()?.readAppliedCompletion?.(completion) ?? null,
    completeRequest: completion => readStore()?.completeRequest?.(completion) ?? false,
  } });
  // Catalog hydration is shared with other callers. A Run can withdraw its
  // own preparation without cancelling the underlying catalog work.
  const preparing = new Map<string, () => void>();

  const toCompletion = (result: ObservedPermissionResult): PermissionRequestCoordinatorCompletedRequest => ({
    status: result.decision === 'abort' ? 'canceled' : result.decision,
    decision: result.decision,
    ...(result.answers ? { structuredAnswersV1: result.answers } : {}),
    ...(result.answerDetails === undefined ? {} : { answerDetails: result.answerDetails }),
    extraCompletedFields: { responseTarget: undefined },
  });
  const settleObservedDecision: ProviderEnforcedPermissionHandler['settleObservedDecision'] = async observed => {
    const result: ObservedPermissionResult = { decision: observed.decision,
      ...(observed.answers === undefined ? {} : { answers: observed.answers }),
      ...(observed.answerDetails === undefined ? {} : { answerDetails: observed.answerDetails }) };
    return coordinator.observePublishedResponse({ ...observed, completion: { result, completedRequest: toCompletion(result) } });
  };
  const respondToPermissionRequest: ExecutionRunPermissionResponder = (requestId, response) => {
    const applied = coordinator.applyPublishedResponse(requestId, response, toCompletion);
    if (typeof response !== 'boolean') return applied;
    return applied instanceof Promise ? applied.then(result => result !== null) : applied !== null;
  };

  const policy = prepareRunToolPolicy(args);
  const readFacts = (toolName: string, context?: ToolPermissionCallContext) =>
    readToolPermissionFacts({ toolName, context, currentMode: permissionMode(policy.permissionMode),
      run: policy, readMcpToolContext: () => null });
  const readImmediate = (toolName: string, input: unknown, context?: ToolPermissionCallContext, facts = readFacts(toolName, context)) =>
    resolveImmediateToolPermission({ toolName, toolInput: input, context, facts, detachedRun: policy });

  return {
    respondToPermissionRequest,
    settleObservedDecision,
    getImmediateDecision(_toolCallId, toolName, input, context) {
      return readImmediate(toolName, input, context);
    },
    async handleToolCall(toolCallId, toolName, input, context) {
      if (context?.signal?.aborted) throw new Error('Permission request aborted');
      const catalogPreparation = prepareMcpToolCatalog({ toolName, context: context?.mcpToolPolicy
        ? context.mcpToolPolicy.readContext() : args.getMcpToolContext?.() });
      if (catalogPreparation) {
        const previous = preparing.get(toolCallId);
        let cancel!: () => void;
        const cancellation = new Promise<false>(resolve => { cancel = () => resolve(false); });
        const withdraw = () => { previous?.(); cancel(); };
        preparing.set(toolCallId, withdraw);
        const hydrated = await Promise.race([catalogPreparation.then(() => true), cancellation]);
        if (preparing.get(toolCallId) === withdraw) preparing.delete(toolCallId);
        if (!hydrated || context?.signal?.aborted) return { decision: 'denied' };
      }
      const facts = readFacts(toolName, context);
      const immediate = readImmediate(toolName, input, context, facts);
      if (immediate) return await applyNativePermissionImmediateDecision(immediate, context);

      const disposition = resolvePendingRunToolPermission(toolName, context, facts.mcpTool);
      if (disposition) return await applyNativePermissionImmediateDecision(disposition, context);

      if (!args.publishPendingRequest) {
        const error = Object.assign(
          new Error('Execution-run permission interaction target is unavailable'),
          { code: 'execution_run_interaction_unavailable' },
        );
        throw error;
      }
      const request: PermissionRequestCoordinatorRequest = {
        requestId: toolCallId,
        toolName,
        toolInput: input,
        ...resolveStructuredQuestionRequestMetadata({ toolName, source: context?.source,
          nativeChoices: context?.nativeChoices }),
        ...(context?.nativeChoices ? { nativeChoices: context.nativeChoices } : {}),
        ...(context?.source ? { source: context.source } : {}),
        ...(context?.owner ? { owner: context.owner } : {}),
        ...(context?.lifetime ? { lifetime: context.lifetime } : {}),
        ...(facts.mcpTool ? { mcpTool: facts.mcpTool } : {}),
        ...(context?.turnId ? { turnId: context.turnId } : {}),
      };
      try {
        return await coordinator.requestDecision(args.decoratePendingRequest?.(request) ?? request, {
          signal: context?.signal,
          publishedResponse: {
            acknowledge: context?.acknowledgeDecisionApplication,
            canObserve: (source, owner) => !!(context?.nativeChoices || isHostOccurrenceQuestion(toolName, context))
              && !!source.trim() && source.trim() === context?.source?.trim()
              && permissionRequestOwnersEqual(normalizePermissionRequestOwner(context?.owner), normalizePermissionRequestOwner(owner)),
            resolve: (response, nativeChoices) => {
              const denied = readImmediate(toolName, input, context)?.decision === 'denied';
              if (!nativeChoices) {
                return denied ? { decision: 'denied' } : typeof response === 'boolean'
                  ? { decision: response ? 'approved' : 'denied' } : response;
              }
              const selected = typeof response !== 'boolean' && resolveNativePermissionChoice(nativeChoices, response.nativeChoice);
              if (!selected || (denied && selected.result.decision !== 'denied' && selected.result.decision !== 'abort')) return null;
              return selected.result;
            },
          },
        });
      } catch (error) {
        if (error instanceof PermissionRequestAbortError) return { decision: 'denied' };
        throw error;
      }
    },
    async abortPendingRequestAndFlush(toolCallId, reason) {
      preparing.get(toolCallId)?.();
      preparing.delete(toolCallId);
      coordinator.cancelRequest(toolCallId, reason);
    },
    async abortPendingRequestsAndFlush(reason) {
      for (const cancel of preparing.values()) cancel();
      preparing.clear();
      coordinator.cancelPendingWaiters(reason);
    },
  };
}
