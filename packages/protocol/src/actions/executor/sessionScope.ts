import type { ActionExecuteFailure, ActionExecutorContext, ActionExecutorDeps, ActionMachineRuntimeDemandV1, ActionSessionAddress, ActionSessionReferenceResolution } from './types.js';
import { normalizeId } from './inputReading.js';
import { readRecord, hasOwn } from '../../inputs/inputRecords.js';
import { readWidgetDefinitionActionSessionV1 } from '../../widgets/definitionActionsV1.js';
import { readWidgetActionSurfaceV1, readWidgetActionDestinationV1 } from '../../widgets/actionsV1.js';
import { readActionFailureEnvelope } from './actionFailureEnvelope.js';
import { readSessionAccessProjectionRoleV1 } from '../../sessions/access/sessionEffectiveAccessV1.js';

export function resolveSessionIdFromInput(input: unknown, ctx: Pick<ActionExecutorContext, 'defaultSessionId'>): string | null {
  const sessionId = normalizeId(readRecord(input).sessionId);
  if (sessionId) return sessionId;
  const definitionSession = readWidgetDefinitionActionSessionV1(input);
  if (definitionSession) return definitionSession.sessionId;
  const widgetSurface = readWidgetActionSurfaceV1(input);
  if (widgetSurface?.owner.kind === 'sessionBoard' || widgetSurface?.owner.kind === 'companion') return widgetSurface.owner.sessionId;
  const widgetDestination = readWidgetActionDestinationV1(input);
  if (widgetDestination?.owner.kind === 'sessionBoard' || widgetDestination?.owner.kind === 'companion') return widgetDestination.owner.sessionId;
  const fallback = normalizeId(ctx.defaultSessionId);
  return fallback || null;
}

/** Driving existing Session work demands that Session's Machine; a Session selector declares none here. */
export function resolveSessionDriveMachineRuntimeDemandV1(input: unknown, ctx: ActionExecutorContext): ActionMachineRuntimeDemandV1 | null {
  const requested = readRecord(input).sessionId;
  if (requested !== undefined && typeof requested !== 'string') return null;
  const sessionId = resolveSessionIdFromInput(input, ctx);
  return sessionId ? { target: { kind: 'session', sessionId }, ...(ctx.serverId ? { serverId: ctx.serverId } : {}) } : null;
}

/**
 * The execution-run scope is deliberately not the general Session defaulting
 * rule: presence of `sessionId: null` is an explicit detached request, while
 * an omitted property may inherit the contextual Session. Do not collapse this
 * with `??` or truthiness; those would make explicit detached starts attach to
 * the current Session.
 */
export function resolveExecutionRunScope(input: unknown, ctx: ActionExecutorContext): string | null {
  const record = readRecord(input);
  if (hasOwn(record, 'sessionId') && record.sessionId !== undefined) {
    return record.sessionId === null ? null : normalizeId(record.sessionId) || null;
  }
  const fallback = normalizeId(ctx.defaultSessionId);
  return fallback || null;
}

export function resolveDetachedRunTargetMachineId(context: ActionExecutorContext): string | null | undefined {
  return context.externalActionTarget?.kind === 'machine'
    ? context.externalActionTarget.machineId : context.executionRunTargetMachineId;
}

/** Declaration projection of the same attached/detached scope used by Run execution. */
export function resolveExecutionRunMachineRuntimeDemand(input: unknown, context: ActionExecutorContext): ActionMachineRuntimeDemandV1 | null {
  const sessionId = resolveExecutionRunScope(input, context);
  const machineId = resolveDetachedRunTargetMachineId(context);
  const target = sessionId ? { kind: 'session' as const, sessionId }
    : machineId ? { kind: 'machine' as const, machineId } : null;
  return target ? { target, ...(context.serverId ? { serverId: context.serverId } : {}) } : null;
}

export function withoutExecutionRunScope(input: unknown): Record<string, unknown> {
  const request = { ...readRecord(input) };
  delete request.sessionId;
  return request;
}

const sessionReferenceNextStep = {
  ambiguous: 'Nothing was done, because these Sessions all fit. Ask the person which one they mean, naming what differs, such as the project or when it was last used, and wait for their answer. Then use its sessionId and serverId without a name.',
  mismatch: 'Nothing was done, because the Session name and ID point to different Sessions. Ask the person which Session they mean, and wait for their answer.',
  incomplete: 'Nothing was done, because the Session list could not be read in full. If the person named a Home, use listSessions on that Home to find the Session ID. Otherwise, retry when the relevant Homes can be read.',
  none: 'Nothing was done, because no Session fits. If the person named it, use listSessions to check how the name is written, then ask which Session they mean if it is still unclear. Do not start one they did not ask for.',
};

export const voiceSendAskWhichSession = 'This message was not sent. Ask which Session the person means and wait for their answer.';

export function projectSessionReferenceFailure(
  resolution: Exclude<ActionSessionReferenceResolution, Readonly<{ kind: 'unique'; address: ActionSessionAddress }>>,
  options?: Readonly<{ voiceSend?: boolean }>,
): ActionExecuteFailure {
  if (resolution.kind === 'ambiguous') {
    return { ok: false, errorCode: 'session_id_ambiguous', error: 'session_id_ambiguous',
      details: { candidates: resolution.candidates, nextStep: options?.voiceSend
        ? 'This message was not sent. Ask which Session they mean, naming what differs (for example the project), and wait. After they choose, call action_execute with actionId session.message.send. In input, repeat the original sessionTitle, message and reply, and add the chosen sessionId and serverId.'
        : sessionReferenceNextStep.ambiguous } };
  }
  if (resolution.kind === 'mismatch') {
    return { ok: false, errorCode: 'session_reference_mismatch', error: 'session_reference_mismatch',
      details: { nextStep: options?.voiceSend ? voiceSendAskWhichSession : sessionReferenceNextStep.mismatch } };
  }
  if (resolution.kind === 'incomplete') {
    return { ok: false, errorCode: 'session_lookup_incomplete', error: 'session_lookup_incomplete',
      details: { nextStep: options?.voiceSend
        ? 'This message was not sent. The Session list could not be read in full. Ask which Home to look in, or try again later.'
        : sessionReferenceNextStep.incomplete } };
  }
  const sessions = resolution.sessions;
  const noMatch = options?.voiceSend ? voiceSendAskWhichSession : sessionReferenceNextStep.none;
  const nextStep = sessions?.length
    ? `${options?.voiceSend ? 'This message was not sent.' : 'Nothing was done.'} If one listed title sounds like the name they said, ask if they meant that exact Session and wait. If they say yes, retry the original Action with that exact sessionTitle and the same remaining arguments. If no title is likely, ask which Session they mean.`
    : noMatch;
  return { ok: false, errorCode: 'session_not_found', error: 'session_not_found',
    details: { nextStep, ...(sessions?.length ? { sessions } : {}) } };
}

export function resolveServerIdForSession(deps: ActionExecutorDeps, ctx: ActionExecutorContext, sessionId: string): string | null {
  const explicit = normalizeId(ctx.serverId);
  if (explicit) return explicit;
  return deps.resolveServerIdForSessionId ? deps.resolveServerIdForSessionId(sessionId) : null;
}

/** The Session belongs to another person, so its placement is not readable here. */
export const SHARED_SESSION_TARGET_REASON_V1 = 'shared_session';

export async function resolveSessionControlTarget(
  deps: ActionExecutorDeps, ctx: ActionExecutorContext, sessionId: string,
): Promise<ActionExecuteFailure | Readonly<{ ok: true; sessionId: string; machineId: string; serverId: string | null }>> {
  let shared = false;
  const serverId = ctx.expectedSessionAddress?.serverId ?? resolveServerIdForSession(deps, ctx, sessionId);
  let machineId = ctx.expectedSessionMachineId;
  if (!machineId) {
    const status = await deps.sessionStatusGet?.({ sessionId, ...(serverId ? { serverId } : {}), context: ctx, signal: ctx.signal });
    const refusal = readActionFailureEnvelope(status);
    if (refusal) return refusal;
    const session = readRecord(readRecord(status).session);
    machineId = normalizeId(session.machineId);
    shared = readSessionAccessProjectionRoleV1(session) === 'recipient';
  }
  return machineId
    ? { ok: true, sessionId, machineId, serverId }
    : { ok: false, errorCode: 'unavailable', error: 'unavailable', ...(shared ? { details: { reason: SHARED_SESSION_TARGET_REASON_V1 } } : {}) };
}

export function resolveServerIdForExecutionRunScope(
  deps: ActionExecutorDeps,
  ctx: ActionExecutorContext,
  sessionId: string | null,
): string | null {
  if (sessionId) return resolveServerIdForSession(deps, ctx, sessionId);
  return normalizeId(ctx.serverId) || null;
}
