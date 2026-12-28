import { SESSION_CONNECTED_SERVICE_AUTH_SET_ACTION_ID_V1, SESSION_MESSAGE_SEND_ACTION_ID_V1,
    type ActionId } from '@happier-dev/protocol/actions/actionIds';
import type { ActionSessionAddressV1 } from '@happier-dev/protocol/actions/sessionAddressV1';
import { ActionApprovalRequestCreatedResultSchema, readUnexpectedActionErrorDiagnosticV1, type ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { ActionSessionFanoutResultV1Schema } from '@happier-dev/protocol/actions/sessionTargetV1';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import type { ExistingSessionChangePlan } from '@happier-dev/protocol/sessions/authoring/existingSessionPlanner';
import type { createDefaultActionExecutor, UiActionExecutorContext } from '@/sync/ops/actions/defaultActionExecutor';
import { sessionAddressKey } from '@/sync/domains/session/sessionAddress';

export type BulkSessionChangeRow = Readonly<{
    target: ActionSessionAddressV1;
    actionId: ActionId;
    state: 'applying' | 'sent' | 'applied' | 'switched' | 'failed' | 'waking' | 'approval_pending' | 'skipped';
    sendRequest?: Readonly<{ requestId: string; accountId: string }>;
    code?: string;
    reason?: string;
    result?: ActionExecuteResult;
    /** An earlier stage switched this target's Agent (qualified Agent ids): the row keeps saying so after its message. */
    switchedFrom?: string;
    switchedTo?: string;
}>;
export const bulkChangeTargetKey = sessionAddressKey;

export function projectBulkSessionInitialRows(
    plan: ExistingSessionChangePlan,
    targets: readonly ActionSessionAddressV1[],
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

function projectRow(target: ActionSessionAddressV1, actionId: ActionId, result: ActionExecuteResult): BulkSessionChangeRow {
    if (!result.ok) return { target, actionId, result, state: result.errorCode === 'managed_wake_unconfirmed' ? 'waking' : 'failed',
        code: result.errorCode ?? 'action_failed', reason: result.error };
    const approval = ActionApprovalRequestCreatedResultSchema.safeParse(result.result);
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
        return { target, actionId, result, state: value.status === 'held' ? 'approval_pending' : 'failed',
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
    const rank: Record<BulkSessionChangeRow['state'], number> = { failed: 0, waking: 1, approval_pending: 1, applying: 2, sent: 3, applied: 3, switched: 3, skipped: 4 };
    return [...rows].sort((a, b) => rank[a.state] - rank[b.state]);
}

/** Each Home admits its own targets for each planner stage. The executor alone enumerates effects. */
export async function executeBulkSessionChanges(input: Readonly<{
    plan: ExistingSessionChangePlan;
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
            return state !== 'failed' && state !== 'waking' && state !== 'approval_pending';
        });
        if (!targets.length) continue;
        const completed = new Set<string>();
        const accept = (target: ActionSessionAddressV1, result: ActionExecuteResult) => {
            const key = bulkChangeTargetKey(target);
            if (completed.has(key)) return;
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
            input.onResult?.(row);
        };
        const targetsByHome = new Map<string, ActionSessionAddressV1[]>();
        for (const target of targets) {
            const homeTargets = targetsByHome.get(target.serverId);
            if (homeTargets) homeTargets.push(target);
            else targetsByHome.set(target.serverId, [target]);
        }
        await Promise.all([...targetsByHome].map(async ([serverId, homeTargets]) => {
            let result: ActionExecuteResult;
            try {
                result = await input.executeConfirmed(stage.actionId, { ...stage.input,
                    sessionId: { selector: 'sessions', addresses: homeTargets } }, { ...input.context, serverId,
                    onSessionTargetStart: event => {
                        input.context?.onSessionTargetStart?.(event);
                        if (event.actionId !== SESSION_MESSAGE_SEND_ACTION_ID_V1 || !event.accountId || !input.onSendStarted) return;
                        const prior = rows.get(bulkChangeTargetKey(event.target));
                        input.onSendStarted({ target: event.target, actionId: event.actionId, state: 'applying',
                            sendRequest: { requestId: event.requestId, accountId: event.accountId },
                            ...(prior?.switchedFrom ? { switchedFrom: prior.switchedFrom } : {}),
                            ...(prior?.switchedTo ? { switchedTo: prior.switchedTo } : {}) });
                    },
                    onSessionTargetResult: event => {
                        input.context?.onSessionTargetResult?.(event);
                        accept(event.target, event.result);
                    } });
            } catch (error) {
                const diagnostic = readUnexpectedActionErrorDiagnosticV1(error);
                result = { ok: false, errorCode: diagnostic.errorCode ?? 'action_failed', error: diagnostic.errorClass };
            }
            const fanout = result.ok ? ActionSessionFanoutResultV1Schema.safeParse(result.result) : null;
            if (fanout?.success) for (const leaf of fanout.data.results) accept(leaf.target, leaf.result);
            else for (const target of homeTargets) accept(target, result);
        }));
    }
    return orderBulkSessionChangeRows([...rows.values()]);
}

/** Counts distinct recipients, not grouped Action calls; BC-D localizes these facts. */
export function summarizeBulkSessionChanges(plan: ExistingSessionChangePlan) {
    const count = (actionId: ActionId) => new Set(plan.stages.filter(stage => stage.actionId === actionId)
        .flatMap(stage => stage.targets.map(bulkChangeTargetKey))).size;
    const settingsTargets = new Set(plan.stages.filter(stage => stage.actionId !== SESSION_MESSAGE_SEND_ACTION_ID_V1)
        .flatMap(stage => stage.targets.map(bulkChangeTargetKey))).size;
    return { restarts: count(SESSION_CONNECTED_SERVICE_AUTH_SET_ACTION_ID_V1), engineSwitches: count('session.agent.transition'),
        messages: count(SESSION_MESSAGE_SEND_ACTION_ID_V1), skipped: plan.skippedTargets.length,
        settingsTargets, hasSettingsChanges: settingsTargets > 0,
        unsupportedFields: plan.unsupportedFields };
}
