import { randomUUID } from 'node:crypto';
import {
  CreateElicitationRequest,
  type CreateElicitationResponse,
} from '@agentclientprotocol/sdk/unstable';
import {
  type SessionInputCausalPermissionAuthorityV1,
} from '@happier-dev/protocol';
import type { AgentAcpRuntimeDefinition } from '@happier-dev/plugin-sdk/agents/runtime';
import type { NativePermissionChoicesV1 } from '@happier-dev/protocol/sessions/permissions/respondRpcParamsV1';
import { AgentRuntimeJsonValueV1Schema } from '@happier-dev/protocol/runtime/agentSessionV1';
import { TurnIdSchema } from '@happier-dev/protocol/sessions/idsV1';
import { readNonBlankOpaqueIdentifier } from '@happier-dev/protocol/strings/opaqueIdentifier';
import type { HostCurrentSessionInteractionsService as PluginCurrentSessionInteractionsService } from '@/agent/runtime/state/currentSessionUiTypes';
import { isWorkflowInteractionCapacityError } from '@/agent/permissions/interactionPersistenceError';
import { logger } from '@/ui/logger';
import {
  mcpElicitationFormContent,
  mcpElicitationFormRequest,
  parseAcpElicitationFormSchema,
} from '@/plugins/runtime/invocation/services/mcpElicitationForm';

import type {
  AcpElicitationCallContext,
  AcpPermissionCallContext,
  AcpPermissionDecisionResult,
  AcpPermissionHandler,
} from '@/agent/acp/permissions/acpPermissionHandler';

type ProjectElicitationPlanReview = NonNullable<NonNullable<AgentAcpRuntimeDefinition['permissions']>['projectElicitationPlanReview']>;

const CANCEL_ELICITATION = Object.freeze({ action: 'cancel' as const });

function abortDecision(rationale?: string): AcpPermissionDecisionResult {
  return Object.freeze({
    decision: 'abort' as const,
    ...(rationale ? { rationale } : {}),
  });
}

export function createPublicAcpPermissionHandler(params: Readonly<{
  interactions: PluginCurrentSessionInteractionsService;
  signal: AbortSignal;
  resolveRequestId(toolCallId: string): string | null;
  /** Returns only the current active turn's host-stamped identity. */
  resolveTurnId?(toolCallId: string): string | null;
  /** Returns only the current active turn's host-stamped admitted-input authority. */
  resolveCausalPermissionAuthority?(toolCallId: string): SessionInputCausalPermissionAuthorityV1 | null;
  /** Whether the current active turn is the user's own Session turn, which follows the Session's permission mode. */
  resolveFollowsSessionPolicy?(toolCallId: string): boolean;
  /** Whether native approvals are delegated to the provider's current mode. */
  preservesProviderApproval?(): boolean;
  hostPermissionIntent?: boolean;
  projectElicitationPlanReview?: ProjectElicitationPlanReview;
  enqueuePlanRevision?: AcpPermissionCallContext['admitPlanRevision'];
}>): AcpPermissionHandler {
  type PendingRequest = Readonly<{
    controller: AbortController;
    settled: Promise<void>;
    resolveSettled(): void;
    toolCallId?: string;
    occurrence?: boolean;
    elicitationPlan?: true;
  }>;
  const pending = new Set<PendingRequest>();
  /** Tool calls whose pending request the provider keeps waiting on after the turn that asked it ended. */
  const retainedPastTurn = new Set<string>();

  const resolveTurnCustody = (
    toolCallId: string,
    context?: AcpPermissionCallContext,
  ):
    | Readonly<{
        ok: true;
        requestId: string;
        permissionContext?: Readonly<{
          origin?: AcpPermissionCallContext['origin'];
          turnId?: string;
          causalPermissionAuthority?: SessionInputCausalPermissionAuthorityV1 | null;
          requireExplicitApproval?: AcpPermissionCallContext['requireExplicitApproval'];
          followsSessionPolicy?: true;
          hostPermissionIntent?: true;
        }>;
      }>
    | Readonly<{ ok: false; rationale: string }> => {
    const requestId = params.resolveRequestId(toolCallId);
    if (!requestId) {
      return { ok: false, rationale: 'ACP permission request has no active public turn' };
    }
    const hasCausalPermissionAuthorityResolver =
      typeof params.resolveCausalPermissionAuthority === 'function';
    const hasTurnIdResolver = typeof params.resolveTurnId === 'function';
    let turnId: string | null = null;
    try {
      const candidate = params.resolveTurnId?.(toolCallId) ?? null;
      const parsedTurnId = TurnIdSchema.safeParse(candidate);
      turnId = parsedTurnId.success ? parsedTurnId.data : null;
    } catch {
      return { ok: false, rationale: 'ACP permission request turn custody is unavailable' };
    }
    if (hasTurnIdResolver && !turnId) {
      return { ok: false, rationale: 'ACP permission request turn custody is unavailable' };
    }
    let causalPermissionAuthority: SessionInputCausalPermissionAuthorityV1 | null = null;
    try {
      causalPermissionAuthority = params.resolveCausalPermissionAuthority?.(toolCallId) ?? null;
    } catch {
      return { ok: false, rationale: 'ACP permission request causal authority is unavailable' };
    }
    if (context?.requireExplicitApproval === true && turnId) {
      return { ok: true, requestId, permissionContext: Object.freeze({
        ...(context.origin ? { origin: context.origin } : {}), turnId,
        causalPermissionAuthority: null, requireExplicitApproval: true,
      }) };
    }
    // Current public ACP sessions always install the active-turn reader. A
    // null result therefore means that this provider request cannot be tied
    // to an admitted input, not that it is a legacy host operation.
    if (hasCausalPermissionAuthorityResolver && !causalPermissionAuthority) {
      return { ok: false, rationale: 'ACP permission request causal authority is unavailable' };
    }
    const followsSessionPolicy = causalPermissionAuthority !== null
      && params.resolveFollowsSessionPolicy?.(toolCallId) === true;
    const asksExplicitly = context?.requireExplicitApproval === 'provider' || context?.nativePlanReview === true
      || (context?.nativeChoices !== undefined && params.preservesProviderApproval?.() === true);
    const permissionContext = context?.origin || causalPermissionAuthority || turnId || asksExplicitly
      ? Object.freeze({
          ...(context?.origin ? { origin: context.origin } : {}),
          ...(turnId ? { turnId } : {}),
          ...(causalPermissionAuthority ? { causalPermissionAuthority } : {}),
          ...(followsSessionPolicy ? { followsSessionPolicy: true as const } : {}),
          ...(params.hostPermissionIntent && context?.nativeChoices ? { hostPermissionIntent: true as const } : {}),
          ...(asksExplicitly ? { requireExplicitApproval: 'provider' as const } : {}),
        })
      : undefined;

    return {
      ok: true,
      requestId,
      ...(permissionContext ? { permissionContext } : {}),
    };
  };

  function beginPendingRequest(facts?: Pick<PendingRequest, 'toolCallId' | 'elicitationPlan' | 'occurrence'>): PendingRequest {
    let resolveSettled!: () => void;
    const entry = Object.freeze({
      controller: new AbortController(),
      settled: new Promise<void>(resolve => { resolveSettled = resolve; }),
      resolveSettled: () => resolveSettled(),
      ...facts,
    });
    pending.add(entry);
    return entry;
  }

  function endPendingRequest(entry: PendingRequest): void {
    pending.delete(entry);
    const { toolCallId } = entry;
    if (toolCallId && ![...pending].some(other => other.toolCallId === toolCallId)) retainedPastTurn.delete(toolCallId);
    entry.resolveSettled();
  }

  async function handleToolCall(
    toolCallId: string,
    toolName: string,
    input: unknown,
    context?: AcpPermissionCallContext,
    planOffer?: PendingRequest,
  ): Promise<AcpPermissionDecisionResult> {
    const parsedInput = AgentRuntimeJsonValueV1Schema.safeParse(input);
    if (!parsedInput.success) {
      return abortDecision('ACP tool input is not valid bounded JSON');
    }
    const custody = context?.occurrencePermissionContext
      ? { ok: true as const, permissionContext: context.occurrencePermissionContext }
      : resolveTurnCustody(toolCallId, context);
    if (!custody.ok) {
      return abortDecision(custody.rationale);
    }

    const entry = planOffer ?? beginPendingRequest({
      toolCallId,
      occurrence: context?.occurrencePermissionContext !== undefined,
    });
    try {
      const result = await params.interactions.request({
        kind: 'approval',
        title: `Allow ${toolName}?`,
        subject: Object.freeze({
          kind: 'tool',
          name: toolName,
          input: parsedInput.data,
        }),
        allowSessionPersistence:
          context?.requireExplicitApproval !== true
          && context?.nativePlanReview !== true
          && context?.origin !== 'host_acp_terminal',
        ...(context?.nativeChoices ? { nativeChoices: context.nativeChoices } : {}),
      }, {
        signal: AbortSignal.any([params.signal, entry.controller.signal, ...(context?.signal ? [context.signal] : [])]),
        ...(context?.buildNativeChoices ? { buildNativeChoices: context.buildNativeChoices } : {}),
        ...(context?.admitPlanRevision ? { admitPlanRevision: context.admitPlanRevision } : {}),
        ...(context?.planExitChoiceId ? { planExitChoiceId: context.planExitChoiceId } : {}),
        ...(context?.origin
          ? (custody.permissionContext ? { permissionContext: custody.permissionContext } : {})
          : { permissionContext: {
            ...custody.permissionContext,
            toolCallId,
            ...(context?.sidechainId ? { sidechainId: context.sidechainId } : {}),
          } }),
      });

      if (result.status === 'declined') {
        return Object.freeze({
          decision: 'denied' as const,
          ...(result.nativeChoice ? { nativeChoice: result.nativeChoice } : {}),
          ...(result.personRefused ? { personRefused: true } : {}),
          ...(result.reasonCode ? { reasonCode: result.reasonCode } : {}),
        });
      }
      if (result.status !== 'approved') {
        return abortDecision();
      }

      return Object.freeze({
        decision: result.persistence === 'session' ? 'approved_for_session' as const : 'approved' as const,
        ...(result.nativeChoice ? { nativeChoice: result.nativeChoice } : {}),
      });
    } catch (error) {
      return abortDecision(error instanceof Error ? error.message : undefined);
    } finally {
      if (!planOffer) endPendingRequest(entry);
    }
  }

  return Object.freeze({
    handleToolCall,

    retainPendingRequestPastTurn(toolCallId: string) {
      if (![...pending].some((entry) => entry.toolCallId === toolCallId)) return false;
      retainedPastTurn.add(toolCallId);
      return true;
    },

    async handleElicitation(
      request: CreateElicitationRequest,
      context?: AcpElicitationCallContext,
    ): Promise<CreateElicitationResponse> {
      if (request.mode !== 'form' || context?.signal?.aborted || params.signal.aborted) {
        return Object.freeze({ action: 'cancel' as const });
      }
      if (!CreateElicitationRequest.isForm(request)) {
        logger.warn('[ACP] Form elicitation schema could not be presented');
        return Object.freeze({ action: 'cancel' as const });
      }
      const offer = params.projectElicitationPlanReview?.(request);
      if (offer) {
        const olderOffers = [...pending].filter(entry => entry.elicitationPlan);
        const toolCallId = `elicitation:${randomUUID()}`;
        const entry = beginPendingRequest({ toolCallId, elicitationPlan: true });
        const signal = AbortSignal.any([params.signal, entry.controller.signal, ...(context?.signal ? [context.signal] : [])]);
        try {
          for (const older of olderOffers) older.controller.abort();
          const [review] = await Promise.all([offer, Promise.all(olderOffers.map(older => older.settled))]);
          if (signal.aborted) return CANCEL_ELICITATION;
          if (review) {
            const nativeChoices: NativePermissionChoicesV1 = {
              requirementId: toolCallId,
              source: 'acp',
              choices: [
                ...(review.incomplete ? [] : [{
                  id: 'start', label: 'Start work', scope: 'once' as const,
                  decision: 'approved' as const, response: { approved: true },
                }]),
                {
                  id: 'decline', label: "Don't do this", scope: 'once',
                  decision: 'denied', response: { approved: false }, allowsFeedback: true,
                },
              ],
            };
            const { enqueuePlanRevision } = params;
            const input = {
              plan: review.plan,
              ...(review.incomplete ? { incomplete: review.incomplete } : {}),
              // A change goes in as the owner's message, so the card offers it to nobody else.
              ...(enqueuePlanRevision ? { changes: 'session_owner' as const } : {}),
            };
            let revisionAccepted = false;
            const result = await handleToolCall(toolCallId, 'ExitPlanMode', input, {
              ...context, nativePlanReview: true, nativeChoices, signal,
              ...(enqueuePlanRevision ? { admitPlanRevision: async (...revision) => {
                const admission = await enqueuePlanRevision(...revision);
                revisionAccepted = admission.status === 'accepted' || admission.status === 'alreadyAccepted';
                return admission;
              } } : {}),
            }, entry);
            if (signal.aborted) return CANCEL_ELICITATION;
            if (result.decision === 'approved' && !review.incomplete) {
              return { action: 'accept', content: { [review.fieldId]: review.startValue } };
            }
            if (result.decision === 'denied' && revisionAccepted) {
              return { action: 'accept', content: { [review.fieldId]: review.reviseValue } };
            }
            return CANCEL_ELICITATION;
          }
        } catch {
          if (!signal.aborted) logger.warn('[ACP] Plan elicitation presentation failed');
          return CANCEL_ELICITATION;
        } finally {
          endPendingRequest(entry);
        }
      }

      const toolCallId = readNonBlankOpaqueIdentifier('toolCallId' in request ? request.toolCallId : null)
        ?? `elicitation:${randomUUID()}`;
      const custody = resolveTurnCustody(toolCallId, context);
      if (!custody.ok) {
        return Object.freeze({ action: 'cancel' as const });
      }

      // ACP cancellation withdraws this native request; it does not detach a durable Session question.
      const permissionContext = Object.freeze({
        ...custody.permissionContext,
        origin: 'host_occurrence_question' as const,
        lifetime: 'occurrence' as const,
      });
      let schema: ReturnType<typeof parseAcpElicitationFormSchema>;
      let interaction: ReturnType<typeof mcpElicitationFormRequest>;
      try {
        schema = parseAcpElicitationFormSchema(request.requestedSchema);
        interaction = mcpElicitationFormRequest(schema, request.message, context?.toolCallInput);
      } catch {
        logger.warn('[ACP] Form elicitation schema could not be presented');
        return Object.freeze({ action: 'cancel' as const });
      }

      const entry = beginPendingRequest();
      const signal = AbortSignal.any([params.signal, entry.controller.signal, ...(context?.signal ? [context.signal] : [])]);
      try {
        if (interaction.kind === 'confirmation') {
          const result = await params.interactions.request(
            interaction,
            {
              signal,
              permissionContext,
            },
          );
          if (signal.aborted) return Object.freeze({ action: 'cancel' as const });
          if (result.status === 'approved') {
            return Object.freeze({ action: 'accept' as const, content: {} });
          }
          if (result.status === 'declined') {
            return Object.freeze({ action: 'decline' as const });
          }
          return Object.freeze({ action: 'cancel' as const });
        }

        const result = await params.interactions.request(
          interaction,
          {
            signal,
            permissionContext,
          },
        );
        if (signal.aborted || result.status !== 'answered') {
          return Object.freeze({ action: 'cancel' as const });
        }
        return Object.freeze({
          action: 'accept' as const,
          content: mcpElicitationFormContent(schema, result.answers),
        });
      } catch (error) {
        if (isWorkflowInteractionCapacityError(error)) {
          throw error;
        }
        if (!signal.aborted) logger.warn('[ACP] Form elicitation presentation failed');
        return Object.freeze({ action: 'cancel' as const });
      } finally {
        endPendingRequest(entry);
      }
    },

    async abortPendingRequestsAndFlush(_reason?: string, options?: Readonly<{ keepRetainedPastTurn?: boolean }>) {
      const snapshot = [...pending].filter((entry) => !entry.occurrence && !(options?.keepRetainedPastTurn === true
        && entry.toolCallId !== undefined && retainedPastTurn.has(entry.toolCallId)));
      if (options?.keepRetainedPastTurn !== true) retainedPastTurn.clear();
      for (const entry of snapshot) entry.controller.abort();
      await Promise.all(snapshot.map((entry) => entry.settled));
    },
  });
}
