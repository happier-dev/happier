import {
    InternalTaskAccessOutputSchema, InternalTaskListOutputSchema, InternalTaskReadOutputSchema,
    type InternalTaskActionId, type InternalTaskSnapshotSchema,
} from '@happier-dev/protocol/actions/internalTaskActions';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { TaskResourceAddressV1 } from '@happier-dev/protocol/todos/taskResourceV1';

export type TaskJobActions = (action: InternalTaskActionId, input: unknown) => Promise<ActionExecuteResult>;
export type TaskJobSnapshot = ReturnType<typeof InternalTaskSnapshotSchema.parse>;

export async function readTaskJob(execute: TaskJobActions, address: TaskResourceAddressV1): Promise<TaskJobSnapshot | null> {
    const reply = await execute('tasks.internal.read', address).catch(() => null);
    const read = reply?.ok ? InternalTaskReadOutputSchema.safeParse(reply.result) : null;
    return read?.success && read.data.status === 'applied' ? read.data.todo : null;
}

export async function readTaskJobPieces(execute: TaskJobActions, address: TaskResourceAddressV1, group: boolean) {
    if (!group) return { entries: [], complete: true, claimedByOfferRecipient: false };
    const reply = await execute('tasks.internal.list', { descendantsOf: { ...address, includeGroups: true } }).catch(() => null);
    const list = reply?.ok ? InternalTaskListOutputSchema.safeParse(reply.result) : null;
    if (!list?.success || list.data.status !== 'ok' || !list.data.descendantsOf) return null;
    return {
        entries: list.data.todos.map(task => ({
            address: { ownerAccountId: address.ownerAccountId, taskId: task.id }, title: task.title,
        })),
        complete: list.data.descendantsOf.complete,
        claimedByOfferRecipient: list.data.descendantsOf.claimedByOfferRecipient === true,
    };
}

export function parseTaskAccessRoster(reply: ActionExecuteResult | null) {
    if (!reply?.ok) return { kind: 'failed' as const, reason: reply?.errorCode ?? 'task_access_failed' };
    const parsed = InternalTaskAccessOutputSchema.safeParse(reply.result);
    if (!parsed.success) return { kind: 'failed' as const, reason: 'invalid_action_output' };
    const roster = parsed.data;
    if (roster.status !== 'access') {
        return { kind: 'failed' as const, reason: roster.status === 'unavailable' ? 'task_unavailable' : roster.reason };
    }
    return { kind: 'ready' as const, roster };
}

export async function readTaskPersonAccess(execute: TaskJobActions, address: TaskResourceAddressV1, accountId: string) {
    const access = parseTaskAccessRoster(await execute('tasks.internal.grants', address).catch(() => null));
    if (access.kind === 'failed' || access.roster.access === null) return null;
    const grant = access.roster.grants.find(row => row.principal.kind === 'account' && row.principal.accountId === accountId);
    // A group audience can't tell us whether this particular Account has access.
    const ready = (row: typeof access.roster.grants[number]) => row.readiness === undefined || row.readiness.readyCount > 0;
    const readyDirectGrant = grant && ready(grant);
    const canOpen = readyDirectGrant ? true : access.roster.grants.some(row => row.principal.kind !== 'account') ? undefined : false;
    /** Everybody who may edit it by a grant of their own. */
    const editors = access.roster.grants.flatMap(row => row.principal.kind === 'account' && row.accessLevel !== 'view' && ready(row) ? [row.principal.accountId] : []);
    return { grant, canOpen, editors };
}

export function hasReadyTaskEditAccess(access: Awaited<ReturnType<typeof readTaskPersonAccess>>): boolean {
    return access?.canOpen === true && (access.grant?.accessLevel === 'edit' || access.grant?.accessLevel === 'admin');
}

export async function readTaskJobPersonAccess(
    execute: TaskJobActions, address: TaskResourceAddressV1, accountId: string,
    pieces: Awaited<ReturnType<typeof readTaskJobPieces>>,
) {
    const entries = pieces?.entries ?? [];
    const addresses = [address, ...entries.map(piece => piece.address)];
    const access = await Promise.all(addresses.map(target => readTaskPersonAccess(execute, target, accountId)));
    const missingPieces = entries.flatMap((piece, index) => {
        const grantAccess = access[index + 1];
        return hasReadyTaskEditAccess(grantAccess) ? [] : [{
            ...piece, canRepair: !!grantAccess && grantAccess.grant?.accessLevel !== 'view',
        }];
    });
    return {
        job: access[0] ?? null,
        missingPieces,
        addresses: addresses.filter((_, index) => access[index]?.grant !== undefined),
        fullyShared: pieces?.complete === true && access.every(hasReadyTaskEditAccess),
        piecesAllowTakeBack: pieces?.complete === true && !pieces.claimedByOfferRecipient,
        canStillOpen: access.some(row => row?.canOpen === true) ? true
            : pieces?.complete && access.every(row => row?.canOpen === false) ? false : undefined,
    };
}
