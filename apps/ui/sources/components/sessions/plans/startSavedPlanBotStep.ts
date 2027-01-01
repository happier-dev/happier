import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import {
    TRIAGE_START_ENTRY_SESSION_ACTION_LOCAL_ID_V1,
    TriageStartEntrySessionActionResultV1Schema,
    type TriageStartEntrySessionAuthoredInputV1,
} from '@happier-dev/plugins-triage/entries';
import { isActionOutcomeUnknownErrorCodeV1, readActionErrorCodeV1, type ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/invokeActionIdV1';
import { INTERNAL_TASK_EDIT_ACTION_ID_V1 } from '@happier-dev/protocol/actions/internalTaskActionIdsV1';
import { InternalTaskMutationOutputSchema } from '@happier-dev/protocol/actions/internalTaskActions';
import { readTodoClaimedSessionIdV1 } from '@happier-dev/protocol/todos/todoSessionLinkV1';
import { readSessionBotV1 } from '@happier-dev/protocol/sessions/identity/sessionBotV1';
import { INTERNAL_TASK_SOURCE_INSTANCE_ID_V1, INTERNAL_TASK_SOURCE_V1, internalTaskLocalRefV1 } from '@happier-dev/triage-protocol/v1';

import { isWritableSessionSelectionCandidate } from '@/components/sessions/selection/sessionSelectionCandidates';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { SessionPresentationSnapshotResult } from '@/sync/ops/sessionPendingNavigationDetails';

import type { PlanStepAssignmentResult, PlanStepFailure } from './planStepAssignments';
import type { PlanStartTask } from './planTaskTakes';

type Execute = (action: typeof ACTION_INVOKE_ACTION_ID_V1 | typeof INTERNAL_TASK_EDIT_ACTION_ID_V1, input: unknown, signal: AbortSignal) => Promise<ActionExecuteResult>;

function actionRefusal({ errorCode, error, details, failureCause }: Extract<ActionExecuteResult, { ok: false }>) {
    return refusal(errorCode, { error, details, failureCause });
}

function planBotStartKey(accountId: string, taskId: string, sessionId: string): string {
    return bytesToHex(sha256(utf8ToBytes(JSON.stringify(['plan-task-bot', accountId, taskId, sessionId]))));
}

export function isPlanBotSession(snapshot: SessionPresentationSnapshotResult | undefined): boolean {
    return snapshot?.kind === 'available' && readSessionBotV1(snapshot.session.metadata?.bot)?.kind === 'bot';
}

function refusal(reason: string, failure?: PlanStepFailure): PlanStepAssignmentResult {
    return { kind: isActionOutcomeUnknownErrorCodeV1(reason) ? 'uncertain' : 'refused', reason, grantApplied: false, failure };
}

export async function startSavedPlanBotStep(
    execute: Execute, account: ServerAccountScopeLifetime, todo: PlanStartTask, sessionId: string,
    bot: SessionPresentationSnapshotResult | undefined, outside: boolean, previous: PlanStepAssignmentResult | undefined, signal: AbortSignal,
): Promise<PlanStepAssignmentResult> {
    if (outside) return refusal('task_not_ready');
    const { serverId, accountId } = account.scope;
    // A non-refusal delivery failure can leave this attempt's Take in place.
    const recovering = (previous?.kind === 'uncertain' || previous?.kind === 'refused')
        && readTodoClaimedSessionIdV1(todo) === sessionId;
    if (todo.readiness?.ready !== true && !recovering) {
        const reason = todo.readiness?.ready === false ? todo.readiness.reason : 'task_read_unavailable';
        return { kind: 'blocked', reason };
    }
    if (todo.version === undefined) return refusal('task_version_unavailable');
    try {
        if (bot?.kind !== 'available') return refusal(bot?.reason ?? 'session_unavailable');
        if (!isPlanBotSession(bot) || !isWritableSessionSelectionCandidate(bot.session)) return refusal('session_input_unauthorized');
        let expectedVersion = todo.version;
        if (!recovering && !(todo.assignee?.kind === 'bot' && todo.assignee.botId === sessionId)) {
            const edited = await execute(INTERNAL_TASK_EDIT_ACTION_ID_V1, {
                taskId: todo.id, expectedVersion, fields: { assignee: { kind: 'bot', botId: sessionId } },
            }, signal);
            if (!edited.ok) return actionRefusal(edited);
            const parsed = InternalTaskMutationOutputSchema.safeParse(edited.result);
            if (!parsed.success) return { kind: 'uncertain', reason: 'task_write_unconfirmed', grantApplied: false };
            if (parsed.data.status === 'uncertain') {
                return { kind: 'uncertain', reason: parsed.data.reason, grantApplied: false };
            }
            if (parsed.data.status !== 'applied') {
                return refusal('reason' in parsed.data ? parsed.data.reason : 'task_write_unavailable');
            }
            if (parsed.data.todo.version === undefined) {
                return { kind: 'uncertain', reason: 'task_write_unconfirmed', grantApplied: false };
            }
            expectedVersion = parsed.data.todo.version;
        }
        const entryRef = { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1(todo.id, accountId) };
        const sourceInstanceId = INTERNAL_TASK_SOURCE_INSTANCE_ID_V1;
        const display = { locator: { v: 1 as const, displayPath: todo.title, routingToken: todo.id }, scopeLabel: 'Happier tasks', title: todo.title };
        const key = planBotStartKey(accountId, todo.id, sessionId);
        const reply = await execute(ACTION_INVOKE_ACTION_ID_V1, {
            action: { pluginId: INTERNAL_TASK_SOURCE_V1.pluginId, localId: TRIAGE_START_ENTRY_SESSION_ACTION_LOCAL_ID_V1 },
            input: {
                v: 1, workspaceMode: 'reference_only', entryRef, sourceInstanceId, display,
                destination: { kind: 'existing', serverId, sessionId },
                take: { expectedVersion }, takeKey: key,
                delivery: { kind: 'send', configuredText: true, idempotencyKey: key, returnResult: true,
                    attachments: [{ entryRef, sourceInstanceId, display, title: todo.title }] },
                finalOpen: 'suppressed',
            } satisfies TriageStartEntrySessionAuthoredInputV1,
        }, signal);
        if (!reply.ok) return actionRefusal(reply);
        const parsed = TriageStartEntrySessionActionResultV1Schema.safeParse(reply.result);
        if (!parsed.success) return { kind: 'uncertain', reason: 'task_write_unconfirmed', grantApplied: false };
        const result = parsed.data;
        if ('delivery' in result && (result.delivery === 'accepted' || result.delivery === 'alreadyAccepted')) return { kind: 'given' };
        if (('delivery' in result && result.delivery === 'outcomeUnknown') || ('type' in result && result.type === 'creationPending')) {
            return { kind: 'uncertain', reason: 'task_write_unconfirmed', grantApplied: false };
        }
        const delivery = 'deliveryResult' in result ? result.deliveryResult : undefined;
        const reason = ('takeRefusal' in result ? result.takeRefusal : undefined)
            ?? (delivery && 'code' in delivery ? delivery.code : undefined)
            ?? ('deliveryFailure' in result ? result.deliveryFailure?.diagnostic.codes?.[0] : undefined)
            ?? ('failure' in result ? result.failure?.codes?.[0] : undefined)
            ?? ('failureCode' in result ? result.failureCode : undefined)
            ?? ('reason' in result ? result.reason : undefined);
        return refusal(typeof reason === 'string' ? reason : 'action_failed');
    } catch (error) {
        const code = readActionErrorCodeV1(error);
        return code ? refusal(code) : { kind: 'uncertain', reason: 'task_write_unconfirmed', grantApplied: false };
    }
}
