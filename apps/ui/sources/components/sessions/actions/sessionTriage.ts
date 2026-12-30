import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { presentActionExecutionResult } from '@/sync/ops/actions/alertActionExecutionFailure';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { SESSION_ATTENTION_SET_ACTION_ID } from '@happier-dev/protocol/sessions/organization/attentionActionIdsV1';
import type { SessionActionTarget } from './sessionActionTypes';
import { getStorage } from '@/sync/domains/state/storageStore';
import { findSessionListLookupSession } from '@/sync/domains/session/listing/sessionListLookupState';
import { projectSingleSessionActionResult } from '@/sync/ops/sessionOrganization/sessionOrganizationBatch';
import { isDeferredApprovalResult, normalizeActionExecutorThrownError } from '@happier-dev/protocol/actions/executor/resultProjection';

export type SessionTriageTarget = Readonly<{
    sessionId: string;
    serverId?: string | null;
    agentStateVersion?: number;
    actionTarget?: SessionActionTarget;
}>;
export type SessionTriageVerb = 'settle' | 'snooze' | 'toggleRead' | 'archive';
export type SessionTriageIntent =
    | Readonly<{ verb: Exclude<SessionTriageVerb, 'snooze'> }>
    | Readonly<{ verb: 'snooze'; remindAt: number | null }>;
export type SessionTriageResult = Readonly<{ target: SessionTriageTarget; result: ActionExecuteResult }>;
type Execute = (actionId: ActionId, input: unknown, target: SessionTriageTarget) => Promise<ActionExecuteResult>;

/** The Agent state a reminder is set against. A list draws its rows without document versions; the stored row keeps them. */
export function readSessionTriageAgentStateVersion(target: SessionActionTarget): number | undefined {
    const stored = target.serverId ? findSessionListLookupSession(getStorage().getState(), {
        serverId: target.serverId, sessionId: target.sessionId,
    }) : null;
    const session = stored?.session ?? target.session;
    return 'agentStateVersion' in session ? session.agentStateVersion : undefined;
}

/** Every selected row uses the ordinary executor; one row's refusal never prevents the others. */
export async function executeSessionTriage(params: SessionTriageIntent & Readonly<{
    targets: readonly SessionTriageTarget[];
    execute: Execute;
}>): Promise<readonly SessionTriageResult[]> {
    const results: SessionTriageResult[] = [];
    for (const target of params.targets) {
        const input = { sessionId: target.sessionId };
        let result: ActionExecuteResult;
        try {
            if (params.verb === 'settle') {
                result = projectSingleSessionActionResult(await params.execute(SESSION_ATTENTION_SET_ACTION_ID,
                    { sessionIds: [target.sessionId], standing: false }, target));
                if (result.ok && !isDeferredApprovalResult(result)) result = await params.execute('session.read_state.set', { ...input, state: 'read' }, target);
            } else if (params.verb === 'snooze') {
                // The expected version belongs to this row, so a snooze stays one Session per call.
                result = projectSingleSessionActionResult(await params.execute(SESSION_ATTENTION_SET_ACTION_ID, { sessionIds: [target.sessionId], remindAt: params.remindAt,
                    ...(params.remindAt === null || target.agentStateVersion === undefined ? {} : { expectedAgentStateVersion: target.agentStateVersion }) }, target));
            } else if (params.verb === 'toggleRead') {
                const action = target.actionTarget?.readStateAction;
                result = action?.visible ? await params.execute('session.read_state.set', { ...input, state: action.targetState }, target)
                    : { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action' };
            } else {
                result = await archiveSessionTriage(target);
            }
        } catch (error) {
            result = { ok: false, ...normalizeActionExecutorThrownError(error, 'session.triage') };
        }
        results.push({ target, result });
    }
    return results;
}

/** Archive keeps the existing reports choice, pending state and active-Session stop flow. */
async function archiveSessionTriage(target: SessionTriageTarget): Promise<ActionExecuteResult> {
    const [{ executeSessionAction }, { confirmSessionArchive },
        { SESSION_ACTION_ARCHIVE_ID }, { createSessionActionTarget }] = await Promise.all([
        import('./sessionActionExecution'), import('./confirmSessionArchive'), import('./sessionActionIds'),
        import('./sessionActionContext'),
    ]);
    const stored = target.serverId ? findSessionListLookupSession(getStorage().getState(), {
        serverId: target.serverId, sessionId: target.sessionId,
    }) : null;
    const actionTarget = target.actionTarget ?? (stored ? createSessionActionTarget({ session: stored.session, serverId: stored.serverId }) : null);
    if (!actionTarget) return { ok: false, errorCode: 'session_not_found', error: 'session_not_found' };
    const confirmation = await confirmSessionArchive({ leadSessionId: target.sessionId, serverId: target.serverId ?? null, lead: actionTarget.session });
    if (!confirmation.confirmed) return { ok: false, errorCode: 'approval_canceled', error: 'approval_canceled' };
    const result = await executeSessionAction({ actionId: SESSION_ACTION_ARCHIVE_ID, target: actionTarget,
        input: { alsoArchiveReports: confirmation.alsoArchiveReports },
        context: { hideInactiveSessions: getStorage().getState().settings.hideInactiveSessions === true },
    });
    return result === false ? { ok: false, errorCode: 'approval_canceled', error: 'approval_canceled' }
        : { ok: true, result: { archived: true } };
}

const execute = createFrontDoorActionExecute();

/** Settle or remind for one Session, as the person using a menu. */
export async function runSessionMenuTriage(intent: SessionTriageIntent, target: SessionActionTarget, signal?: AbortSignal,
    agentStateVersion?: number, expectedAccountId?: string) {
    const [outcome] = await executeSessionTriage({
        ...intent,
        targets: [{ sessionId: target.sessionId, serverId: target.serverId, agentStateVersion, actionTarget: target }],
        execute: (actionId, input, triageTarget) => execute(actionId, input, {
            surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
            defaultSessionId: triageTarget.sessionId, serverId: triageTarget.serverId ?? undefined, expectedAccountId, signal,
        }),
    });
    return outcome!.result;
}

export function bindSessionMenuReminder(target: SessionActionTarget, expectedAccountId?: string) {
    const agentStateVersion = readSessionTriageAgentStateVersion(target);
    const write = async (remindAt: number | null, signal?: AbortSignal) => {
        const result = await runSessionMenuTriage({ verb: 'snooze', remindAt }, target, signal, agentStateVersion, expectedAccountId);
        if (result.ok && !signal?.aborted) presentActionExecutionResult(result);
        return result;
    };
    return { schedule: write, clear: (signal?: AbortSignal) => write(null, signal) };
}
