import { isActionOutcomeUnknownErrorCodeV1, type ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { admitSelectedTaskStartsV1 } from '@happier-dev/protocol/actions/internalTaskActions';
import type { AgentExecutionTargetV1 } from '@happier-dev/protocol/agents/executionTargetV1';
import { SessionManagerRefusalCodeV1Schema } from '@happier-dev/protocol/sessions/follow/sessionManagerV1';
import { INTERNAL_TASK_SOURCE_INSTANCE_ID_V1, INTERNAL_TASK_SOURCE_V1, internalTaskLocalRefV1 } from '@happier-dev/triage-protocol/v1';

import { randomUUID } from '@/platform/randomUUID';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';

import { describePieceRefusal } from './editOwnTask';
import { describeManagerRefusal } from './putUnderPresentation';
import type { SelectedWorkStopTarget } from './selectedWorkStop';
import type { TaskPieceBasis } from './sessionWorkTaskItems';

/** Which Agent goes on, on whose computer and in which folder. */
export type GiveTo = Readonly<{ agentTarget: AgentExecutionTargetV1; machineId: string; directory: string; manager?: Readonly<{ sessionId: string }> }>;

/** One start of a new agent on one Task. Asked for again, it is the same start: its Session and its first message exist once. */
export type OwnTaskStart = Readonly<{
    /** The Task as it stood at the press. Null once it refused at that version: another try names the one it has then. */
    basis: TaskPieceBasis | null;
    title: string;
    to: GiveTo;
    startKey: string;
    /** Who worked on it at the press, and stops once the new agent has it. */
    holders: readonly SelectedWorkStopTarget[];
}>;
type ReadyTaskStart = OwnTaskStart & Readonly<{ basis: TaskPieceBasis }>;
export type OwnTaskStartAnswer =
    | Readonly<{ status: 'ok' }>
    | Readonly<{ status: 'failed'; why: string; taskRefused?: true }>
    /** Nobody knows whether it started. Only the same start again can tell. */
    | Readonly<{ status: 'unknown' }>;

type Execute = (actionId: 'action.invoke' | 'tasks.internal.list', input: unknown,
    target?: Readonly<{ externalActionTarget: Readonly<{ kind: 'machine'; machineId: string }> }>) => Promise<ActionExecuteResult>;

export function planOwnTaskStart(start: Omit<ReadyTaskStart, 'startKey'>): ReadyTaskStart {
    return { ...start, startKey: randomUUID() };
}

function readStartAnswer(value: unknown): OwnTaskStartAnswer {
    const result = (value ?? {}) as Readonly<{ type?: string; delivery?: string; takeRefusal?: string; failureCode?: string; failureCause?: unknown; spawnFailure?: unknown; failure?: { codes?: readonly string[] } }>;
    switch (result.type) {
        case 'opened': case 'linked': case 'openPending':
            return result.delivery === 'accepted' ? { status: 'ok' } : result.delivery === 'outcomeUnknown' ? { status: 'unknown' }
                : { status: 'failed', why: t('stepIn.pieces.noMessage') };
        case 'linkPending':
            return { status: 'failed', why: describePieceRefusal(result.takeRefusal ?? result.failure?.codes?.[0] ?? 'action_failed'), taskRefused: true };
        case 'creationPending': return { status: 'unknown' };
        default: {
            const code = result.failureCode ?? result.failure?.codes?.[0] ?? 'action_failed';
            return { status: 'failed', why: SessionManagerRefusalCodeV1Schema.safeParse(code).success
                ? describeManagerRefusal(code)
                : describePieceRefusal(code, undefined, { details: result.spawnFailure, failureCause: result.failureCause }) };
        }
    }
}

async function startOne(execute: Execute, scope: ServerAccountScope, { basis, title, to, startKey }: ReadyTaskStart): Promise<OwnTaskStartAnswer> {
    const { address: { taskId, ownerAccountId }, version, attempt } = basis;
    const entryRef = { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1(taskId, ownerAccountId) };
    const display = { locator: { v: 1, displayPath: title, routingToken: taskId }, scopeLabel: 'Happier tasks', title };
    try {
        const response = await execute('action.invoke', {
            action: { pluginId: INTERNAL_TASK_SOURCE_V1.pluginId, localId: 'sessions/start-entry-v1' },
            input: {
                v: 1, workspaceMode: 'repository', entryRef, display, sourceInstanceId: INTERNAL_TASK_SOURCE_INSTANCE_ID_V1,
                destination: { kind: 'new', creationKey: startKey,
                    spawn: { executionTarget: { serverId: scope.serverId, machineId: to.machineId }, agentTarget: to.agentTarget },
                    materialization: { kind: 'selectedProject', directory: to.directory } },
                ...(to.manager === undefined ? {} : { manager: to.manager }),
                take: { expectedVersion: version, ...(attempt ? { replaceAttempt: attempt } : {}) },
                // The words are the ones the person's own start of a Task sends.
                delivery: { kind: 'send', configuredText: true, idempotencyKey: startKey,
                    attachments: [{ entryRef, display, sourceInstanceId: INTERNAL_TASK_SOURCE_INSTANCE_ID_V1, title }] },
                finalOpen: 'suppressed',
            },
        // No Task page stands behind this press that would name the computer whose plugin starts it.
        }, { externalActionTarget: { kind: 'machine', machineId: to.machineId } });
        if (response.ok) return readStartAnswer(response.result);
        return isActionOutcomeUnknownErrorCodeV1(response.errorCode) ? { status: 'unknown' }
            : { status: 'failed', why: describePieceRefusal(response.errorCode, response.error, response) };
    } catch {
        return { status: 'unknown' };
    }
}

/** Starts a new agent on each Task, one after the other. A limit is asked once for all of them, before the first. */
export async function startOwnTasks(
    execute: Execute, scope: ServerAccountScope, starts: ReadonlyMap<string, ReadyTaskStart>,
): Promise<ReadonlyMap<string, OwnTaskStartAnswer>> {
    const refuseAll = (code: string, refusal?: Extract<ActionExecuteResult, { ok: false }>) => new Map([...starts.keys()].map(key => [key, { status: 'failed' as const, why: describePieceRefusal(code, refusal?.error, refusal) }]));
    let admission: Awaited<ReturnType<typeof admitSelectedTaskStartsV1>>;
    try {
        const refused: { current?: Extract<ActionExecuteResult, { ok: false }> } = {};
        const answer = await admitSelectedTaskStartsV1(async (actionId, input) => {
            const response = await execute(actionId, input);
            if (response.ok) return response.result;
            refused.current = response;
            return { status: 'unavailable', reason: response.errorCode };
        }, [...starts.values()].map(({ basis }) => ({ taskId: basis.address.taskId, ownerAccountId: basis.address.ownerAccountId })));
        if (refused.current) return refuseAll(refused.current.errorCode, refused.current);
        admission = answer;
    } catch {
        return refuseAll('invalid_action_output');
    }
    if (admission.status !== 'ok') return refuseAll('reason' in admission ? admission.reason : 'task_read_unavailable');
    const { todos } = admission;
    const answers = new Map<string, OwnTaskStartAnswer>();
    for (const [key, start] of starts) {
        const { taskId, ownerAccountId } = start.basis.address;
        const readiness = todos.find(todo => todo.id === taskId && (todo.ownerAccountId ?? scope.accountId) === ownerAccountId)?.readiness;
        answers.set(key, readiness?.ready === false && readiness.reason === 'on_hold'
            ? { status: 'failed', why: describePieceRefusal('on_hold') } : await startOne(execute, scope, start));
    }
    return answers;
}
