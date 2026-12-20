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
import { applyNativePermissionImmediateDecision, observedPermissionResultMatches, resolveNativePermissionChoice } from '@/agent/permissions/nativePermissionChoice';
import { isHostOccurrenceQuestion, resolveStructuredQuestionRequestMetadata } from '@/agent/permissions/requestKind';
import { normalizePermissionRequestOwner, permissionRequestOwnersEqual } from '@/agent/permissions/permissionRequestOwner';
import { prepareRunToolPolicy, readToolPermissionFacts, resolveImmediateToolPermission, resolvePendingRunToolPermission,
  type ToolPermissionCallContext } from '@/agent/permissions/providerEnforced/immediatePolicy';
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
  publishPendingRequest?: (request: Omit<Parameters<AgentStateRequestStore['publishRequest']>[0], 'createdAt'>) => Promise<void> | void;
  }>): ExecutionRunPermissionHandler {
  const pending = new Map<string, { resolve: (value: PermissionResult) => void;
    readCurrentDecision: () => PermissionResult | null;
    context?: ExecutionRunPermissionCallContext; toolName?: string; cleanup?: () => void; preparing?: boolean;
    application?: Promise<boolean | PermissionResult | null>;
    observed?: { result: ObservedPermissionResult; persistence?: Promise<boolean> } }>();

  type Pending = NonNullable<ReturnType<typeof pending.get>>;
  const settle = (requestId: string, request: Pending, result: PermissionResult): void => {
    if (pending.get(requestId) !== request) return;
    pending.delete(requestId);
    request.cleanup?.();
    request.resolve(result);
  };
  const persistObserved = async (requestId: string, request: Pending, result: ObservedPermissionResult): Promise<boolean> => {
    const store = args.getPermissionRequestStore?.();
    const application = store?.captureRequestApplication?.(requestId);
    if (!application || !store?.completeRequest || pending.get(requestId) !== request) return false;
    const completion = { requestId, status: result.decision === 'abort' ? 'canceled' : result.decision,
      decision: result.decision,
      ...(result.answers ? { structuredAnswersV1: result.answers } : {}),
      ...(result.answerDetails === undefined ? {} : { answerDetails: result.answerDetails }),
      extraCompletedFields: { responseTarget: undefined }, applicationAcknowledged: application };
    const persistence = Promise.resolve(store.completeRequest(completion)).then(saved => saved !== false);
    request.observed = { result, persistence };
    const retained = store.readAppliedCompletion?.(completion);
    if (retained?.matches) void retained.acknowledgement.then(saved => { if (saved) settle(requestId, request, result); });
    const saved = await persistence;
    if (saved) settle(requestId, request, result);
    return saved;
  };

  const settleObservedDecision: ProviderEnforcedPermissionHandler['settleObservedDecision'] = async observed => {
    const request = pending.get(observed.requestId);
    const context = request?.context;
    if (!request || !context || request.observed
      || (!context.nativeChoices && !isHostOccurrenceQuestion(request.toolName ?? '', context))
      || !observed.source.trim() || observed.source.trim() !== context.source?.trim()
      || !permissionRequestOwnersEqual(normalizePermissionRequestOwner(context.owner), normalizePermissionRequestOwner(observed.owner))) return false;
    const result: ObservedPermissionResult = { decision: observed.decision,
      ...(observed.answers === undefined ? {} : { answers: observed.answers }),
      ...(observed.answerDetails === undefined ? {} : { answerDetails: observed.answerDetails }) };
    if (request.application) {
      request.observed = { result };
      try { const applied = await request.application; if (applied !== false && applied !== null) return true; } catch { /* Native observation remains authoritative after refusal. */ }
      return await (request.observed.persistence ?? Promise.resolve(false));
    }
    return await persistObserved(observed.requestId, request, result);
  };

  const respondToPermissionRequest: ExecutionRunPermissionResponder = (toolCallId, response) => {
    const request = pending.get(toolCallId) ?? null;
    const legacy = typeof response === 'boolean';
    if (!request || request.preparing) return legacy ? false : null;
    let accepted: PermissionResult;
    if (request.context?.nativeChoices) {
      const native = !legacy && resolveNativePermissionChoice(request.context.nativeChoices, response.nativeChoice);
      if (!native) return legacy ? false : null;
      accepted = native.result;
      if (request.readCurrentDecision()?.decision === 'denied'
        && accepted.decision !== 'denied' && accepted.decision !== 'abort') return null;
    } else {
      accepted = legacy ? { decision: response ? 'approved' : 'denied' } : response;
      if (request.readCurrentDecision()?.decision === 'denied') accepted = { decision: 'denied' };
    }
    if (legacy && !request.context?.acknowledgeDecisionApplication) {
      pending.delete(toolCallId);
      request.cleanup?.();
      request.resolve(accepted);
      return true;
    }
    request.preparing = true;
    const application = Promise.resolve().then(async () => {
      try {
        try {
          await request.context?.acknowledgeDecisionApplication?.(accepted);
        } catch (error) {
          if (request.observed && !request.observed.persistence) await persistObserved(toolCallId, request, request.observed.result);
          throw error;
        }
        if (request.observed) {
          if (request.observed.persistence) {
            return await request.observed.persistence && observedPermissionResultMatches(accepted, request.observed.result)
              ? legacy ? true : accepted : legacy ? false : null;
          }
          if (!observedPermissionResultMatches(accepted, request.observed.result)) {
            await persistObserved(toolCallId, request, request.observed.result);
            return legacy ? false : null;
          }
        }
        if (pending.get(toolCallId) !== request) return legacy ? false : null;
        pending.delete(toolCallId);
        request.cleanup?.();
        request.resolve(accepted);
        return legacy ? true : accepted;
      } finally {
        if (pending.get(toolCallId) === request) {
          request.preparing = false;
          if (request.application === application) delete request.application;
        }
      }
    });
    request.application = application;
    return application;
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
        let cancelled = false;
        const cancellation = new Promise<void>(resolve => {
          pending.set(toolCallId, { preparing: true, readCurrentDecision: () => null,
            resolve: () => { cancelled = true; resolve(); } });
        });
        const request = pending.get(toolCallId);
        // Cancellation owns this waiter, never the shared catalog hydration.
        await Promise.race([catalogPreparation, cancellation]);
        if (cancelled || pending.get(toolCallId) !== request) return { decision: 'denied' };
        pending.delete(toolCallId);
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
      const pendingDecision = new Promise<PermissionResult>((resolve) => {
        const onAbort = () => {
          const request = pending.get(toolCallId);
          if (!request) return;
          pending.delete(toolCallId);
          request.cleanup?.();
          resolve({ decision: 'denied' });
        };
        pending.set(toolCallId, { resolve, context, toolName,
          readCurrentDecision: () => readImmediate(toolName, input, context),
          cleanup: () => context?.signal?.removeEventListener('abort', onAbort) });
        context?.signal?.addEventListener('abort', onAbort, { once: true });
      });
      try {
        await args.publishPendingRequest({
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
        });
      } catch (error) {
        pending.get(toolCallId)?.cleanup?.();
        pending.delete(toolCallId);
        throw error;
      }
      return await pendingDecision;
    },
    async abortPendingRequestAndFlush(toolCallId) {
      const request = pending.get(toolCallId);
      if (!request) return;
      pending.delete(toolCallId);
      request.cleanup?.();
      request.resolve({ decision: 'denied' });
    },
    async abortPendingRequestsAndFlush() {
      const requests = [...pending.values()];
      pending.clear();
      for (const request of requests) { request.cleanup?.(); request.resolve({ decision: 'denied' }); }
    },
  };
}
