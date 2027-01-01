import { ActionApprovalRequestCreatedResultAnswerSchema } from '../actionApprovalRequestCreatedResultV1.js';
import type { ActionId } from '../actionIds.js';
import { type ActionExecuteFailure, type ActionExecuteResult } from '../actionExecutionResult.js';
import { readRecord } from '../../inputs/inputRecords.js';
import { readSessionAccessProjectionRoleV1 } from '../../sessions/access/sessionEffectiveAccessV1.js';
import { readActionFailureEnvelope } from './actionFailureEnvelope.js';
import type { FollowRuleSetActionOutputV1 } from '../../sessions/follow/actions.js';
import { readSessionOrganizationBatchResponseV1 } from '../../sessions/organization/batch.js';
import { SessionCoordinatorEnableInputV1Schema, type SessionCoordinatorEnableInputV1,
  type SessionCoordinatorEnableResultV1, type SessionCoordinatorEffectV1 } from '../../sessions/follow/sessionCoordinatorActionsV1.js';

type ChildAction = (actionId: ActionId, input: unknown) => Promise<ActionExecuteResult>;

/** No transaction or coordinator record: each existing owner reports its actual accepted effect. */
export async function executeSessionCoordinatorEnableV1(
  input: SessionCoordinatorEnableInputV1, child: ChildAction, signal?: AbortSignal,
): Promise<SessionCoordinatorEnableResultV1> {
  const request = SessionCoordinatorEnableInputV1Schema.parse(input);
  const effects: SessionCoordinatorEffectV1[] = [];
  const perform = async (operation: SessionCoordinatorEffectV1['operation'], actionId: ActionId,
    value: unknown, ruleId?: string): Promise<SessionCoordinatorEffectV1> => {
    const identity = { operation, ...(ruleId === undefined ? {} : { ruleId }) };
    let effect: SessionCoordinatorEffectV1;
    if (signal?.aborted) effect = { ...identity, status: 'not_attempted', errorCode: 'cancelled' };
    else {
      try {
        const result = await child(actionId, value);
        if (!result.ok) effect = { ...identity, status: 'failed', errorCode: result.errorCode };
        else {
          const approval = ActionApprovalRequestCreatedResultAnswerSchema.safeParse(result.result);
          if (approval.success) effect = { ...identity, status: 'approval_required', approval: approval.data };
          else if (operation === 'rule') {
            // The child executor already validates the rule response and its target.
            const output = result.result as FollowRuleSetActionOutputV1;
            effect = { ...identity, status: 'accepted', version: output.rule.version };
          } else if (operation === 'pin') {
            // The batch reports this Session's own refusal beside an ok envelope.
            const entry = readSessionOrganizationBatchResponseV1([request.sessionId], result.result)?.results[0];
            effect = entry?.ok ? { ...identity, status: 'accepted' }
              : { ...identity, status: 'failed', errorCode: entry?.error ?? 'invalid_action_output' };
          } else effect = { ...identity, status: 'accepted' };
        }
      } catch (error) {
        const code = error && typeof error === 'object' && 'code' in error && typeof error.code === 'string' ? error.code : undefined;
        effect = { ...identity, status: 'failed', errorCode: signal?.aborted ? 'cancelled' : code ?? 'action_failed' };
      }
    }
    effects.push(effect);
    return effect;
  };
  await perform('role', 'session.role.set', { sessionId: request.sessionId, roleId: request.roleId,
    ...(request.answersWorkerQuestions === undefined ? {} : { answersWorkerQuestions: request.answersWorkerQuestions }) });
  if (request.keep === 'list_pin') await perform('pin', 'session.organization.pin.set', {
    sessionIds: [request.sessionId], pinned: true, surface: 'list',
  });
  if (request.managedBy) await perform('manager', 'session.manager.set', { sessionId: request.sessionId, ...request.managedBy });
  for (const suggestion of request.ruleSuggestions) await perform('rule', 'follow.set', {
    ...suggestion, receiver: { kind: 'session', sessionId: request.sessionId }, policy: { preset: 'important' },
  }, suggestion.source.ruleId);
  return { sessionId: request.sessionId, status: effects.every(effect => effect.status === 'accepted') ? 'configured' : 'partial', effects };
}

/** The new lead of saved work is one of the caller's own Sessions. */
export function readHandoverSessionOwnerFailure(sessionId: string, response: unknown): ActionExecuteFailure | null {
  const status = readRecord(response);
  const failure = readActionFailureEnvelope(response);
  if (failure) return failure;
  if (status.ok === false && typeof status.code === 'string') return { ok: false, errorCode: status.code, error: status.code };
  const session = readRecord(status.session);
  return session.id === sessionId && session.effectiveAccess !== undefined
    && readSessionAccessProjectionRoleV1(session) === 'owner'
    ? null : { ok: false, errorCode: 'permission_denied', error: 'permission_denied' };
}
