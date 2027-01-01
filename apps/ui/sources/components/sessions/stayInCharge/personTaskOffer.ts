import { InternalTaskMutationOutputSchema } from '@happier-dev/protocol/actions/internalTaskActions';
import { isActionOutcomeUnknownErrorCodeV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/sameStrictJsonValue';
import type { ReviewHandoverTaskReferenceV1 } from '@happier-dev/protocol/reviews/reviewHumanV1';
import type { TaskResourceAddressV1 } from '@happier-dev/protocol/todos/taskResourceV1';
import { isTodoResponsibleOrAskedV1 } from '@happier-dev/protocol/todos/todoSessionLinkV1';

import {
    hasReadyTaskEditAccess, parseTaskAccessRoster, readTaskJob, readTaskJobPersonAccess, readTaskJobPieces, readTaskPersonAccess,
    type TaskJobActions, type TaskJobSnapshot,
} from '../../sharing/tasks/taskJobAccess';

export type PersonOfferTask = TaskJobSnapshot;
export type PersonTaskActions = TaskJobActions;
export { readTaskPersonAccess as readPersonOfferAccess };
export type AccessBefore = 'none' | 'view';

export function canRepairTakenOffer(task: PersonOfferTask | null): boolean {
    // All descendants of a Task address are in the same resource owner's Account.
    return task?.access === 'owner';
}

type OfferOutcome =
    | { kind: 'applied' | 'changed'; task: PersonOfferTask }
    | { kind: 'readFailed'; task?: PersonOfferTask; pieces?: number }
    | { kind: 'piecesUnavailable' }
    | { kind: 'shareFailed'; pieces: number; job: boolean; task?: PersonOfferTask }
    | { kind: 'refused'; reason: string; task: PersonOfferTask | null };
type SharedAccess = Awaited<ReturnType<typeof readTaskJobPersonAccess>>;
export type AccessKept = Readonly<{ accountId: string; accessBefore: AccessBefore }>;
type OfferResult = OfferOutcome & {
    shared?: Readonly<{ accountId: string; access: SharedAccess }>;
    accessKept?: readonly AccessKept[];
    accessEnded?: readonly string[];
};

export async function readPersonOfferTask(execute: PersonTaskActions, address: TaskResourceAddressV1): Promise<PersonOfferTask | null> {
    const task = await readTaskJob(execute, address);
    return task?.version !== undefined ? task : null;
}

function sameOpenOffer(shown: PersonOfferTask, current: PersonOfferTask) {
    // A group read and an edit reply can show different progress at the same saved Task version.
    return current.state !== 'completed' && current.state !== 'canceled'
        && (shown.version === current.version || shown.state === current.state)
        && shown.savedLeadSessionId === current.savedLeadSessionId && shown.owner === current.owner
        && sameStrictJsonValue(shown.ask, current.ask, { omitUndefinedObjectMembers: true });
}

function readAccessBefore(access: Awaited<ReturnType<typeof readTaskPersonAccess>>): AccessBefore | undefined {
    if (!access?.grant) return 'none';
    return access.grant.accessLevel === 'view' ? 'view' : undefined;
}

async function share(execute: PersonTaskActions, target: TaskResourceAddressV1, accountId: string, scope: { serverId: string; accountId: string }, accessLevel: 'view' | 'edit' | 'admin') {
    const reply = await execute('tasks.internal.share', { ...target, scope, principal: { kind: 'account', accountId }, accessLevel }).catch(() => null);
    const shared = reply?.ok ? InternalTaskMutationOutputSchema.safeParse(reply.result) : null;
    return shared?.success === true && shared.data.status === 'applied';
}

async function shareForOffer(execute: PersonTaskActions, address: TaskResourceAddressV1, recipient: string,
    scope: { serverId: string; accountId: string }, access: Awaited<ReturnType<typeof readTaskPersonAccess>>) {
    if (!access) return false;
    const level = access.grant?.accessLevel === 'admin' ? 'admin' : 'edit';
    if (hasReadyTaskEditAccess(access)) return true;
    return share(execute, address, recipient, scope, level);
}

function activeAsk(task: PersonOfferTask) {
    const ask = task.ask;
    return ask && (ask.answer === undefined || (ask.answer === 'taken' && task.owner === ask.to)) ? ask : undefined;
}

/** Ends recorded access after checking the current Task and preserving any later direct grant. */
export async function endPersonTaskOfferAccess({ execute, address, accountId, scope, accessBefore }: Readonly<{
    execute: PersonTaskActions;
    address: TaskResourceAddressV1;
    accountId: string;
    scope: { serverId: string; accountId: string };
    accessBefore: AccessBefore;
}>): Promise<{ kind: 'ended' | 'kept'; task?: PersonOfferTask }> {
    const current = await readPersonOfferTask(execute, address);
    if (!current || isTodoResponsibleOrAskedV1(current, accountId)) return { kind: 'kept', ...(current ? { task: current } : {}) };
    const access = await readTaskPersonAccess(execute, address, accountId);
    if (!access || access.grant?.accessLevel === 'admin') return { kind: 'kept', task: current };
    // The job grant can be gone or changed to view while pieces still carry the offer's edit: end those, then put view back.
    const keepsView = accessBefore === 'view' || access.grant?.accessLevel === 'view';
    const result = parseTaskAccessRoster(await execute('tasks.internal.unshare', {
        ...address, scope, principal: { kind: 'account', accountId }, preserveResponsibleOrAskedPieces: true,
    }).catch(() => null));
    if (result.kind !== 'ready') return { kind: 'kept', task: current };
    const restored = !keepsView || await share(execute, address, accountId, scope, 'view');
    return { kind: restored && !result.roster.pieceRemoval ? 'ended' : 'kept', task: current };
}

/** `reviewHandover`: the Review round that goes with the Task. */
type AskChange = { ask: string; reviewHandover?: ReviewHandoverTaskReferenceV1 } | 'take_back';
type AskEdit = Exclude<AskChange, 'take_back'> & { accessBefore?: AccessBefore } | 'take_back';

async function editOffer(execute: PersonTaskActions, address: TaskResourceAddressV1, current: PersonOfferTask, ask: AskEdit) {
    const reply = await execute('tasks.internal.edit', { ...address, expectedVersion: current.version, ask }).catch(() => null);
    const parsed = reply?.ok ? InternalTaskMutationOutputSchema.safeParse(reply.result) : null;
    const edited = parsed?.success ? parsed.data : null;
    if (edited?.status === 'applied') return { kind: 'applied' as const, task: edited.todo };
    const reason = reply && !reply.ok ? reply.errorCode : edited && 'reason' in edited ? edited.reason : 'outcome_unknown';
    return { kind: 'refused' as const, reason,
        uncertain: reply === null || edited?.status === 'uncertain' || isActionOutcomeUnknownErrorCodeV1(reason),
        task: await readPersonOfferTask(execute, address) };
}

export async function changePersonTaskOffer({ execute, address, shown, lead, scope, change, retryPieceIds }: Readonly<{
    execute: PersonTaskActions;
    address: TaskResourceAddressV1;
    shown: PersonOfferTask;
    lead: string | undefined;
    scope: { serverId: string; accountId: string };
    change: AskChange;
    /** Pieces seen missing at the press. A previously ready piece is left alone if its grant has since changed. */
    retryPieceIds?: ReadonlySet<string>;
}>): Promise<OfferResult> {
    const { accountId } = scope;
    const kept = new Map<string, AccessKept>();
    const ended = new Set<string>();
    const endSavedAccess = async (entry: AccessKept | undefined) => {
        if (!entry) return;
        const result = await endPersonTaskOfferAccess({ execute, address, scope, ...entry });
        if (result.kind === 'kept') kept.set(entry.accountId, entry);
        else { kept.delete(entry.accountId); ended.add(entry.accountId); }
    };
    const finish = (outcome: OfferOutcome): OfferResult => ({
        ...outcome,
        ...(kept.size ? { accessKept: [...kept.values()] } : {}),
        ...(ended.size ? { accessEnded: [...ended] } : {}),
    });
    const takeBack = async (task: PersonOfferTask, entry: AccessKept | undefined) => {
        const result = await editOffer(execute, address, task, 'take_back');
        await endSavedAccess(entry);
        return result.kind === 'refused' && result.reason === 'task_version_conflict' && result.task
            ? { kind: 'changed' as const, task: result.task } : result;
    };
    const current = await readPersonOfferTask(execute, address);
    if (!current) return { kind: 'readFailed' };
    const oldAsk = current.ask?.by === accountId ? current.ask : undefined;
    const repairingTaken = typeof change === 'object' && change.reviewHandover === undefined
        && oldAsk?.answer === 'taken' && oldAsk.to === change.ask && current.owner === oldAsk.to;
    if (!sameOpenOffer(shown, current) || (!repairingTaken && current.savedLeadSessionId !== lead)) {
        return { kind: 'changed', task: current };
    }
    if (repairingTaken && !canRepairTakenOffer(current)) return { kind: 'refused', reason: 'task_access_forbidden', task: current };
    const previous = oldAsk?.accessBefore === undefined ? undefined : { accountId: oldAsk.to, accessBefore: oldAsk.accessBefore };
    if (change === 'take_back') {
        if (oldAsk?.answer === 'taken') {
            const pieces = await readTaskJobPieces(execute, address, current.group === true);
            if (pieces?.claimedByOfferRecipient) return { kind: 'changed', task: current };
            if (!pieces?.complete) return { kind: 'piecesUnavailable' };
        }
        return finish(await takeBack(current, previous));
    }

    const recipient = change.ask;
    const askedAlready = oldAsk?.answer === undefined && oldAsk?.to === recipient;
    // Somebody asked about the Task alone is asked once more when a Review comes with it.
    const carriesReview = (ask: PersonOfferTask['ask']) => change.reviewHandover === undefined
        || sameStrictJsonValue(ask?.reviewHandover, change.reviewHandover, { omitUndefinedObjectMembers: true });
    const retrying = askedAlready && carriesReview(oldAsk);
    const active = activeAsk(current);
    if (active && !repairingTaken && !askedAlready && !(active.answer === 'taken' && active.to === accountId)) {
        return { kind: 'changed', task: current };
    }
    const pieces = await readTaskJobPieces(execute, address, current.group === true);
    if (!pieces?.complete) return { kind: 'piecesUnavailable' };
    const withAccess = async (outcome: OfferOutcome): Promise<OfferResult> => {
        const access = await readTaskJobPersonAccess(execute, address, recipient, pieces);
        return { ...finish(outcome), shared: { accountId: recipient, access } };
    };
    const sharePieces = async () => {
        let failures = 0;
        for (const { address: piece } of pieces.entries) {
            if (repairingTaken && retryPieceIds && !retryPieceIds.has(piece.taskId)) continue;
            const pieceAccess = await readTaskPersonAccess(execute, piece, recipient);
            // A current view grant may be a deliberate reduction since the offer.
            if (repairingTaken && pieceAccess?.grant?.accessLevel === 'view') continue;
            if (!await shareForOffer(execute, piece, recipient, scope, pieceAccess)) failures++;
        }
        return failures;
    };
    const shareAndSettle = async (saved: PersonOfferTask, entry: AccessKept | undefined) => {
        const failedPieces = await sharePieces();
        const latest = repairingTaken || pieces.entries.length ? await readPersonOfferTask(execute, address) : saved;
        if (!latest) {
            if (entry) kept.set(recipient, entry);
            return withAccess({ kind: 'readFailed', task: saved, pieces: failedPieces });
        }
        const latestAsk = latest.ask;
        const declined = !repairingTaken && latestAsk?.answer === 'not_now' && latestAsk.to === recipient
            && latestAsk.by === accountId && latestAsk.at === saved.ask?.at && latestAsk.accessBefore === entry?.accessBefore;
        if (!isTodoResponsibleOrAskedV1(latest, recipient) && !declined) {
            await endSavedAccess(entry);
            return withAccess({ kind: 'changed', task: latest });
        }
        if (failedPieces) {
            const task = repairingTaken ? latest : (await takeBack(saved, entry)).task ?? latest;
            return withAccess({ kind: 'shareFailed', pieces: failedPieces, job: false, task });
        }
        if (!repairingTaken) ended.add(recipient);
        return withAccess({ kind: 'applied', task: latest });
    };
    const access = await readTaskPersonAccess(execute, address, recipient);
    if (!access || (repairingTaken && !hasReadyTaskEditAccess(access))) return { kind: 'shareFailed', pieces: 0, job: true };
    if (repairingTaken) return shareAndSettle(current, previous);

    const accessBefore = oldAsk?.to === recipient ? oldAsk.accessBefore : readAccessBefore(access);
    const entry = accessBefore === undefined ? undefined : { accountId: recipient, accessBefore };
    if (!await shareForOffer(execute, address, recipient, scope, access)) {
        await endSavedAccess(entry);
        return withAccess({ kind: 'shareFailed', pieces: 0, job: true });
    }
    const refreshed = await readPersonOfferTask(execute, address);
    if (!refreshed || !sameOpenOffer(current, refreshed)) {
        if (!refreshed && previous) kept.set(previous.accountId, previous);
        await endSavedAccess(entry);
        return withAccess(refreshed ? { kind: 'changed', task: refreshed } : { kind: 'readFailed' });
    }
    const edited = retrying ? { kind: 'applied' as const, task: refreshed }
        : await editOffer(execute, address, refreshed, accessBefore === undefined ? change : { ...change, accessBefore });
    const saved = edited.task;
    const savedAsk = saved?.ask;
    if (edited.kind === 'refused' && !(edited.uncertain && savedAsk?.by === accountId && savedAsk.to === recipient
        && savedAsk.answer === undefined && savedAsk.accessBefore === accessBefore && carriesReview(savedAsk))) {
        if (previous && edited.uncertain && !edited.task) kept.set(previous.accountId, previous);
        else if (previous && edited.uncertain && edited.task?.ask?.to !== previous.accountId) await endSavedAccess(previous);
        await endSavedAccess(entry);
        return withAccess({ kind: 'refused', reason: edited.reason, task: edited.task });
    }
    if (!saved) return withAccess({ kind: 'readFailed' });
    if (previous && previous.accountId !== recipient) await endSavedAccess(previous);

    return shareAndSettle(saved, entry);
}
