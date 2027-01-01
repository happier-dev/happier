import { ActionApprovalRequestCreatedResultAnswerSchema } from '@happier-dev/protocol/actions/actionApprovalRequestCreatedResultV1';
import { SESSION_CONFIG_OPTION_SET_ACTION_ID_V1, SESSION_CONNECTED_SERVICE_AUTH_SET_ACTION_ID_V1, SESSION_MESSAGE_SEND_ACTION_ID_V1,
    SESSION_MODEL_SET_ACTION_ID_V1, SESSION_PERMISSION_MODE_SET_ACTION_ID_V1,
    type ActionId } from '@happier-dev/protocol/actions/actionIds';
import { SESSION_AGENT_TRANSITION_ACTION_ID_V1 } from '@happier-dev/protocol/actions/sessionAgentTransitionActionIdsV1';
import type { ActionSessionAddressV1 } from '@happier-dev/protocol/actions/sessionAddressV1';
import {
    parseActionExecuteFailure,
    projectUnexpectedActionFailureV1,
    type ActionExecuteResult,
} from '@happier-dev/protocol/actions/actionExecutionResult';
import { ActionSessionFanoutResultV1Schema } from '@happier-dev/protocol/actions/sessionTargetV1';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import type { ExistingSessionChangePlan, ExistingSessionChangeStage } from '@happier-dev/protocol/sessions/authoring/existingSessionPlanner';
import type { createDefaultActionExecutor, UiActionExecutorContext } from '@/sync/ops/actions/defaultActionExecutor';
import { recordHelperWorkEvent } from '@/sync/ops/sessions/sessionWorkEvents';
import { sessionAddressKey } from '@/sync/domains/session/sessionAddress';
import { selectedTargetActionFailure } from '@/components/sessions/actions/selectedTargetOutcome';

export type BulkRunMessageTarget = ActionSessionAddressV1 & Readonly<{ runId: string; title: string }>;
export type BulkChangeTarget = ActionSessionAddressV1 & Readonly<{ runId?: string; title?: string }>;
type BulkSessionChangeStage = Omit<ExistingSessionChangeStage, 'targets'> & Readonly<{ targets: readonly BulkChangeTarget[] }>;
export type BulkSessionChangePlan = Omit<ExistingSessionChangePlan, 'stages'> & Readonly<{ stages: readonly BulkSessionChangeStage[] }>;

export type BulkSessionChangeRow = Readonly<{
    target: BulkChangeTarget;
    actionId: ActionId;
    state: 'applying' | 'sent' | 'applied' | 'switched' | 'failed' | 'unconfirmed' | 'waking' | 'approval_pending' | 'skipped';
    sendRequest?: Readonly<{ requestId: string; accountId: string }>;
    code?: string;
    reason?: string;
    result?: ActionExecuteResult;
    /** An earlier stage switched this target's Agent (qualified Agent ids): the row keeps saying so after its message. */
    switchedFrom?: string;
    switchedTo?: string;
}>;
export function bulkChangeTargetKey(target: BulkChangeTarget): string {
    return target.runId === undefined ? sessionAddressKey(target) : JSON.stringify([target.serverId, target.sessionId, target.runId]);
}

export function projectBulkSessionInitialRows(
    plan: BulkSessionChangePlan,
    targets: readonly BulkChangeTarget[],
): BulkSessionChangeRow[] {
    const firstActions = new Map<string, ActionId>();
    for (const stage of plan.stages) {
        for (const target of stage.targets) {
            const key = bulkChangeTargetKey(target);
            if (!firstActions.has(key)) firstActions.set(key, stage.actionId);
        }
    }
    return targets.map(target => {
        const actionId = firstActions.get(bulkChangeTargetKey(target));
        return actionId ? { target, actionId, state: 'applying' }
            : { target, actionId: 'session.message.send', state: 'skipped', code: 'no_change' };
    });
}

function projectRow(target: BulkChangeTarget, actionId: ActionId, result: ActionExecuteResult): BulkSessionChangeRow {
    if (!result.ok) {
        const outcome = selectedTargetActionFailure(target, result);
        const state = result.errorCode === 'managed_wake_unconfirmed' ? 'waking'
            : outcome.status === 'unconfirmed' ? 'unconfirmed' : 'failed';
        return { target, actionId, result, state, code: result.errorCode, reason: result.error };
    }
    const approval = ActionApprovalRequestCreatedResultAnswerSchema.safeParse(result.result);
    if (approval.success) return { target, actionId, result, state: 'approval_pending', code: 'approval_request_created' };
    const value = readRecord(result.result);
    if (actionId === SESSION_CONNECTED_SERVICE_AUTH_SET_ACTION_ID_V1 && value.ok === true && value.action === 'unchanged') {
        return { target, actionId, result, state: 'skipped', code: 'no_change' };
    }
    if (actionId === 'session.agent.transition' && value.type !== 'accepted') return {
        target, actionId, result, state: 'failed', code: typeof value.code === 'string' ? value.code : String(value.type),
        ...(typeof value.reason === 'string' ? { reason: value.reason } : {}),
    };
    if (actionId === 'session.message.send' && value.status !== 'accepted' && value.status !== 'alreadyAccepted' && value.status !== 'replied') {
        return { target, actionId, result, state: value.status === 'held' ? 'approval_pending'
            // The sender keeps this message and still delivers it, so nobody is offered to send it again.
            : value.status === 'outcomeUnknown' ? 'unconfirmed' : 'failed',
            code: typeof value.code === 'string' ? value.code : String(value.status),
            ...(typeof value.reason === 'string' ? { reason: value.reason } : {}) };
    }
    return { target, actionId, result, state: actionId === 'session.message.send' ? 'sent'
        : actionId === 'session.agent.transition' ? 'switched' : 'applied' };
}
export function isBulkSessionRetryable(row: BulkSessionChangeRow): boolean {
    return row.state === 'failed';
}
export function orderBulkSessionChangeRows(rows: readonly BulkSessionChangeRow[]): BulkSessionChangeRow[] {
    const rank: Record<BulkSessionChangeRow['state'], number> = {
        failed: 0, unconfirmed: 1, waking: 1, approval_pending: 1, applying: 2, sent: 3, applied: 3, switched: 3, skipped: 4,
    };
    return [...rows].sort((a, b) => rank[a.state] - rank[b.state]);
}

/** Each Home admits its own targets for each planner stage. The executor alone enumerates effects. */
export async function executeBulkSessionChanges(input: Readonly<{
    plan: BulkSessionChangePlan;
    executeConfirmed: ReturnType<typeof createDefaultActionExecutor>['executeConfirmed'];
    context?: UiActionExecutorContext;
    onSendStarted?: (row: BulkSessionChangeRow) => void;
    onResult?: (row: BulkSessionChangeRow) => void;
}>): Promise<readonly BulkSessionChangeRow[]> {
    const rows = new Map<string, BulkSessionChangeRow>();
    for (const skipped of input.plan.skippedTargets) {
        const row: BulkSessionChangeRow = {
            target: skipped.address, actionId: 'session.message.send', state: 'skipped', code: skipped.reason, reason: skipped.reason,
        };
        rows.set(bulkChangeTargetKey(skipped.address), row);
        input.onResult?.(row);
    }
    for (const stage of input.plan.stages) {
        const targets = stage.targets.filter(target => {
            const state = rows.get(bulkChangeTargetKey(target))?.state;
            return state !== 'failed' && state !== 'unconfirmed' && state !== 'waking' && state !== 'approval_pending';
        });
        if (!targets.length) continue;
        const completed = new Set<string>();
        const targetsByKey = new Map(targets.map(target => [bulkChangeTargetKey(target), target]));
        const accept = (address: BulkChangeTarget, result: ActionExecuteResult) => {
            const key = bulkChangeTargetKey(address);
            const target = targetsByKey.get(key);
            if (!target || completed.has(key)) return;
            completed.add(key);
            const projected = projectRow(target, stage.actionId, result);
            const prior = rows.get(key);
            if (projected.state === 'skipped' && projected.code === 'no_change' && prior) return;
            const selection = projected.state === 'switched' ? readRecord(stage.input.selection) : undefined;
            const switchedFrom = selection ? stage.input.expectedCurrentAgentId : prior?.switchedFrom;
            const switchedTo = selection ? selection.agentId : prior?.switchedTo;
            const row: BulkSessionChangeRow = { ...projected,
                ...(typeof switchedFrom === 'string' ? { switchedFrom } : {}),
                ...(typeof switchedTo === 'string' ? { switchedTo } : {}),
            };
            rows.set(key, row);
            if (row.state === 'sent' && row.target.runId === undefined) recordHelperWorkEvent({ kind: 'wrote', sessionId: target.sessionId, serverId: target.serverId });
            input.onResult?.(row);
        };
        const targetsByHome = new Map<string, BulkChangeTarget[]>();
        for (const target of targets) {
            const homeTargets = targetsByHome.get(target.serverId);
            if (homeTargets) homeTargets.push(target);
            else targetsByHome.set(target.serverId, [target]);
        }
        await Promise.all([...targetsByHome].map(async ([serverId, homeTargets]) => {
            // A Run stage addresses one recipient through its Session's message queue. The Home's
            // Session address in callbacks identifies the queue, while the result row identifies the Run.
            const single = homeTargets[0];
            const runTarget = single?.runId === undefined ? undefined : single;
            let result: ActionExecuteResult;
            try {
                result = await input.executeConfirmed(stage.actionId, { ...stage.input,
                    sessionId: runTarget ? runTarget.sessionId : { selector: 'sessions', addresses: homeTargets.map(({ serverId, sessionId }) => ({ serverId, sessionId })) } }, { ...input.context, serverId,
                    onSessionTargetStart: event => {
                        input.context?.onSessionTargetStart?.(event);
                        if (event.actionId !== SESSION_MESSAGE_SEND_ACTION_ID_V1 || !event.accountId || !input.onSendStarted) return;
                        const target = runTarget ?? targetsByKey.get(bulkChangeTargetKey(event.target));
                        if (!target) return;
                        const prior = rows.get(bulkChangeTargetKey(target));
                        input.onSendStarted({ target, actionId: event.actionId, state: 'applying',
                            sendRequest: { requestId: event.requestId, accountId: event.accountId },
                            ...(prior?.switchedFrom ? { switchedFrom: prior.switchedFrom } : {}),
                            ...(prior?.switchedTo ? { switchedTo: prior.switchedTo } : {}) });
                    },
                    onSessionTargetResult: event => {
                        input.context?.onSessionTargetResult?.(event);
                        accept(runTarget ?? event.target, event.result);
                    } });
            } catch (error) {
                result = parseActionExecuteFailure(error) ?? projectUnexpectedActionFailureV1(null);
            }
            const fanout = result.ok ? ActionSessionFanoutResultV1Schema.safeParse(result.result) : null;
            if (fanout?.success) for (const leaf of fanout.data.results) accept(runTarget ?? leaf.target, leaf.result);
            else for (const target of homeTargets) accept(target, result);
        }));
    }
    return orderBulkSessionChangeRows([...rows.values()]);
}

/** Counts distinct recipients, not grouped Action calls; BC-D localizes these facts. */
function collectBulkChangeTargets(plan: BulkSessionChangePlan, applies: (stage: BulkSessionChangeStage) => boolean): Set<string> {
    return new Set(plan.stages.filter(applies)
        .flatMap(stage => stage.targets.map(target => bulkChangeTargetKey(target))));
}

export function summarizeBulkSessionChanges(plan: BulkSessionChangePlan) {
    const count = (actionId: ActionId) => collectBulkChangeTargets(plan, stage => stage.actionId === actionId).size;
    const settingsTargets = new Set(plan.stages.filter(stage => stage.actionId !== SESSION_MESSAGE_SEND_ACTION_ID_V1)
        .flatMap(stage => stage.targets.map(target => bulkChangeTargetKey(target)))).size;
    return { restarts: count(SESSION_CONNECTED_SERVICE_AUTH_SET_ACTION_ID_V1), engineSwitches: count('session.agent.transition'),
        messages: count(SESSION_MESSAGE_SEND_ACTION_ID_V1), skipped: plan.skippedTargets.length,
        settingsTargets, hasSettingsChanges: settingsTargets > 0,
        unsupportedFields: plan.unsupportedFields };
}

export type BulkWorkSelection = Readonly<{
    /** One group per picked row, empty when its work has no reachable destination. */
    targetsByRow: readonly (readonly BulkChangeTarget[])[];
    stopApplies: number;
}>;

/** Project actual planned recipients against the entire selection, including work with no eligible worker yet. */
export function readBulkWorkChangeApplicability(plan: BulkSessionChangePlan, selection: BulkWorkSelection) {
    const total = selection.targetsByRow.length;
    const keysByRow = selection.targetsByRow.map(targets => targets.map(bulkChangeTargetKey));
    const applies = (action: ActionId, transitionFields?: readonly string[]) => {
        const keys = collectBulkChangeTargets(plan, stage => stage.actionId === action
            || (stage.actionId === SESSION_AGENT_TRANSITION_ACTION_ID_V1 && transitionFields?.some(
                field => field in readRecord(stage.input.selection),
            ) === true));
        return { applies: keysByRow.filter(row => row.some(key => keys.has(key))).length, total };
    };
    return {
        model: applies(SESSION_MODEL_SET_ACTION_ID_V1, ['modelSelection', 'modelId']),
        effort: applies(SESSION_CONFIG_OPTION_SET_ACTION_ID_V1, ['sessionConfigOptionOverrides']),
        account: applies(SESSION_CONNECTED_SERVICE_AUTH_SET_ACTION_ID_V1),
        permissions: applies(SESSION_PERMISSION_MODE_SET_ACTION_ID_V1),
        message: applies(SESSION_MESSAGE_SEND_ACTION_ID_V1),
        stop: { applies: selection.stopApplies, total },
    };
}
