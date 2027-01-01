import { ActionApprovalRequestCreatedResultAnswerSchema } from '../actionApprovalRequestCreatedResultV1.js';
import { USAGE_COACH_UNDO_ACTION_ID, USAGE_COACH_DISMISS_ACTION_ID, USAGE_COACH_SNOOZE_ACTION_ID, USAGE_QUERY_ACTION_ID_V1 } from '../../usage/usageActionIdsV1.js';
import { SESSION_SPAWN_NEW_ACTION_ID_V1 } from '../actionIds.js';
import type { ActionId } from '../actionIds.js';
import type { ActionExecuteResult, ActionExecuteFailure } from '../actionExecutionResult.js';
import { SettingsDeclarationActionOutputSchemasV1 } from '../settingsDeclarationActionFamily.js';
import { UsageCoachApplyInputSchema, UsageCoachUndoInputSchema, UsageCoachDismissInputSchema,
    UsageCoachSnoozeInputSchema, type UsageCoachReversal } from '../../usage/coach/coachActions.js';
import { UsageCoachRemedySchema, isSameUsageCoachEffect, type UsageCoachRemedy } from '../../usage/coach/coachRemedy.js';
import type { UsageCoachActionId } from '../specs/usageCoach.js';
import type { UsageCoachSuppressionPort } from '../../usage/coach/coachActions.js';
import { UsageQueryBatchResultSchema } from '../../usage/projectUsageQueryDelivery.js';
import { getUsageQueryKey } from '../../inputs/usageQuery.js';
import { SessionModelSetResultV1Schema } from '../../sessions/control/modelTransitionV1.js';
import { McpRulesSetOutputV1Schema } from '../specs/capabilityRules.js';
import { reachRulesToDraftsV1 } from '../../reach/reachRulesChangeV1.js';
import { SessionSpawnNewActionResultV1Schema } from '../../sessions/creation/sessionSpawnNewResultV1.js';
import { projectSessionSpawnNewActionInputV2 } from '../../sessions/creation/sessionSpawnNewInputV2.js';
import { sameStrictJsonValue } from '../../json/strictJsonValue.js';

type Child = (actionId: ActionId, input: unknown) => Promise<ActionExecuteResult>;
const failure = (errorCode: string, details?: unknown): ActionExecuteFailure =>
    ({ ok: false, errorCode, error: errorCode, ...(details === undefined ? {} : { details }) });
const record = (value: unknown): Readonly<Record<string, unknown>> | null =>
    value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Readonly<Record<string, unknown>> : null;
const paused = (result: ActionExecuteResult) => !result.ok || ActionApprovalRequestCreatedResultAnswerSchema.safeParse(result.result).success;

/** The one reading of what an exact finding offers now: the approval names it, and Apply does it. */
export async function resolveUsageCoachRemedy(value: unknown, child: Child):
    Promise<Readonly<{ ok: true; remedy: UsageCoachRemedy }> | Readonly<{ ok: false; result: ActionExecuteResult }>> {
    const request = UsageCoachApplyInputSchema.parse(value);
    const queried = await child(USAGE_QUERY_ACTION_ID_V1, { queries: [request.query] });
    if (paused(queried)) return { ok: false, result: queried };
    const batch = UsageQueryBatchResultSchema.safeParse(queried.ok ? queried.result : undefined);
    if (!batch.success || batch.data.results.length !== 1 || batch.data.results[0]?.key !== getUsageQueryKey(request.query))
        return { ok: false, result: failure('usage_query_result_invalid') };
    const coach = batch.data.results[0]?.coach;
    if (coach?.currentness !== 'current') return { ok: false, result: failure('coach_evidence_not_current') };
    const matches = coach.findings.filter(finding => finding.evidenceKey === request.evidenceKey);
    const finding = matches.length === 1 ? matches[0] : undefined;
    if (!finding || finding.currentness !== 'current' || finding.queryKey !== getUsageQueryKey(request.query))
        return { ok: false, result: failure('coach_evidence_not_current') };
    const remedy = finding.remedy;
    if (!remedy) return { ok: false, result: failure('coach_remedy_unavailable') };
    if ((remedy.kind === 'model' || remedy.kind === 'recovery') && request.query.session !== null
        && !(typeof request.query.session === 'string' ? [request.query.session] : request.query.session).includes(remedy.sessionId)) {
        return { ok: false, result: failure('coach_remedy_target_mismatch') };
    }
    return { ok: true, remedy };
}

/** Query Apply evidence and delegate effects; only mutation owners capture or restore state. */
export async function executeUsageCoachAction(actionId: UsageCoachActionId, value: unknown, child: Child,
    suppressionsOwner?: UsageCoachSuppressionPort,
    /** Present only when an approval replays: the remedy its review named, which this Apply must still be. */
    approved?: Readonly<{ remedy: unknown }>): Promise<ActionExecuteResult> {
    const parsedRequest = actionId === USAGE_COACH_UNDO_ACTION_ID ? { actionId, request: UsageCoachUndoInputSchema.parse(value) } as const
        : actionId === USAGE_COACH_DISMISS_ACTION_ID ? { actionId, request: UsageCoachDismissInputSchema.parse(value) } as const
        : actionId === USAGE_COACH_SNOOZE_ACTION_ID ? { actionId, request: UsageCoachSnoozeInputSchema.parse(value) } as const
        : { actionId, request: UsageCoachApplyInputSchema.parse(value) } as const;
    const request = parsedRequest.request;
    // A successful remedy can remove its finding. The original mutation
    // owner's atomic receipt admits Undo without requiring fresh advice.
    if (parsedRequest.actionId === USAGE_COACH_UNDO_ACTION_ID) {
        const reversal = parsedRequest.request.reversal;
        if (reversal.kind === 'model' && request.query.session !== null
            && !(typeof request.query.session === 'string' ? [request.query.session] : request.query.session).includes(reversal.sessionId)) {
            return failure('coach_reversal_target_mismatch');
        }
        let restored: ActionExecuteResult;
        switch (reversal.kind) {
            case 'setting':
                restored = await child('settings.set', { anchor: reversal.anchor, value: reversal.appliedValue,
                    reversal: { kind: 'restore', ...reversal.owner } });
                break;
            case 'model':
                restored = await child('session.model.set', { sessionId: reversal.sessionId, modelId: reversal.owner.before.modelId,
                    providerConnectionId: reversal.owner.before.providerConnectionId,
                    expected: { owner: reversal.owner.owner, ...(reversal.owner.owner === 'active' ? { runId: reversal.owner.runId } : {}),
                        selection: reversal.owner.applied, updatedAt: reversal.owner.updatedAt, scope: reversal.owner.scope } });
                break;
            case 'mcp_binding':
                restored = await child('mcp.rules.set', { items: [{ serverId: reversal.owner.serverId }],
                    expectedRevision: reversal.appliedRevision,
                    change: { kind: 'replace', rules: reachRulesToDraftsV1(reversal.owner.previous) } });
                break;
        }
        if (paused(restored)) return restored;
        const result = restored.ok ? restored.result : undefined;
        if (reversal.kind === 'setting') {
            if (!SettingsDeclarationActionOutputSchemasV1['settings.set'].safeParse(result).success) return failure('coach_owner_result_invalid');
        } else if (reversal.kind === 'model') {
            const model = SessionModelSetResultV1Schema.safeParse(result);
            if (!model.success) return failure('coach_owner_result_invalid');
            if (model.data.status === 'armed') return failure('coach_owner_refused', result);
        } else {
            const receipt = McpRulesSetOutputV1Schema.safeParse(result);
            if (!receipt.success) return failure('coach_owner_result_invalid');
            if (!receipt.data.ok) return failure(receipt.data.code, receipt.data);
        }
        return { ok: true, result: { kind: 'undone', evidenceKey: request.evidenceKey } };
    }
    if (parsedRequest.actionId === USAGE_COACH_DISMISS_ACTION_ID || parsedRequest.actionId === USAGE_COACH_SNOOZE_ACTION_ID) {
        const preferenceRequest = parsedRequest.request;
        if (!suppressionsOwner) return failure('coach_preferences_unavailable');
        await suppressionsOwner.edit({ evidenceKey: request.evidenceKey,
            ...('dismissed' in preferenceRequest ? { dismissed: preferenceRequest.dismissed } : { untilMs: preferenceRequest.untilMs }) });
        return { ok: true, result: { kind: 'preference_updated', evidenceKey: request.evidenceKey,
            ...('dismissed' in preferenceRequest ? { dismissed: preferenceRequest.dismissed } : {}), ...('untilMs' in preferenceRequest ? { untilMs: preferenceRequest.untilMs } : {}) } };
    }
    const resolved = await resolveUsageCoachRemedy(request, child);
    if (!resolved.ok) return resolved.result;
    const { remedy } = resolved;
    if (approved) {
        const reviewed = UsageCoachRemedySchema.safeParse(approved.remedy);
        if (!reviewed.success || !isSameUsageCoachEffect(reviewed.data, remedy)) return failure('coach_remedy_unavailable');
    }
    let applied: ActionExecuteResult;
    switch (remedy.kind) {
        case 'setting': applied = await child('settings.set', { anchor: remedy.anchor, value: remedy.value, reversal: { kind: 'capture' } }); break;
        case 'model': applied = await child('session.model.set', { sessionId: remedy.sessionId, modelId: remedy.modelId,
            ...(remedy.providerConnectionId !== undefined ? { providerConnectionId: remedy.providerConnectionId } : {}),
            ...(remedy.expected ? { expected: remedy.expected } : {}), captureBefore: true }); break;
        case 'mcp_binding': applied = await child('mcp.rules.set', { items: [{ serverId: remedy.serverId }],
            expectedRevision: remedy.expectedRevision,
            change: { kind: 'write', write: { place: remedy.target, state: remedy.enabled ? 'on' : 'off',
                ...(remedy.agentId ? { agentId: remedy.agentId } : {}) } } }); break;
        case 'prepared_session': applied = await child(SESSION_SPAWN_NEW_ACTION_ID_V1, projectSessionSpawnNewActionInputV2(remedy.input)); break;
        case 'recovery': applied = await child(remedy.actionId, { sessionId: remedy.sessionId }); break;
    }
    if (paused(applied)) return applied;
    const result = record(applied.ok ? applied.result : undefined);
    let reversal: UsageCoachReversal | undefined;
    let noChange = false;
    if (remedy.kind === 'setting') {
        const setting = SettingsDeclarationActionOutputSchemasV1['settings.set'].safeParse(result);
        if (!setting.success || !('value' in setting.data) || 'effective' in setting.data) return failure('coach_owner_result_invalid');
        if (!sameStrictJsonValue(setting.data.value, remedy.value)) return failure('coach_owner_result_invalid');
        if (setting.data.reversalUnavailableReason === 'no_change') {
            if (setting.data.reversal) return failure('coach_owner_result_invalid');
            noChange = true;
        } else {
            if (!setting.data.reversal) return failure('coach_owner_result_invalid');
            reversal = { kind: 'setting', anchor: remedy.anchor, appliedValue: setting.data.value, owner: setting.data.reversal };
        }
    } else if (remedy.kind === 'model') {
        const model = SessionModelSetResultV1Schema.safeParse(result);
        if (!model.success) return failure('coach_owner_result_invalid');
        if (model.data.status === 'armed') return failure('coach_owner_refused', result);
        if (!('reversal' in model.data) || !model.data.reversal) return failure('coach_owner_result_invalid');
        reversal = { kind: 'model', sessionId: remedy.sessionId, owner: model.data.reversal };
    } else if (remedy.kind === 'mcp_binding') {
        const receipt = McpRulesSetOutputV1Schema.safeParse(result);
        if (!receipt.success) return failure('coach_owner_result_invalid');
        if (!receipt.data.ok) return failure(receipt.data.code, receipt.data);
        if (receipt.data.items.length !== 1) return failure('coach_owner_result_invalid');
        reversal = { kind: 'mcp_binding', owner: receipt.data.items[0]!, appliedRevision: receipt.data.revision };
    } else if (remedy.kind === 'prepared_session') {
        const spawned = SessionSpawnNewActionResultV1Schema.safeParse(result);
        if (!spawned.success || spawned.data.type !== 'success') return failure('coach_session_not_created', result);
        if (!['accepted', 'alreadyAccepted'].includes(spawned.data.initialInput.status)) return failure('coach_prompt_not_admitted', result);
    } else if (result?.ok === false) {
        return failure(typeof result.errorCode === 'string' ? result.errorCode : 'coach_owner_refused', result);
    }
    return { ok: true, result: { kind: 'applied', evidenceKey: request.evidenceKey, remedy,
        ...(reversal ? { reversal } : { reversalUnavailableReason: noChange ? 'no_change' : 'not_reversible' }),
        ...(remedy.kind === 'prepared_session' && typeof result?.sessionId === 'string' ? { spawnedSessionId: result.sessionId } : {}) } };
}
