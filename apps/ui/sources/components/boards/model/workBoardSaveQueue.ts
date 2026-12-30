import { applyWorkBoardIntentV1, buildWorkBoardWidgetKeyV1, WorkBoardWidgetMutationErrorV1, type WorkBoardIntentV1, type WorkBoardsV1 } from '@happier-dev/protocol/boards/workBoardV1';
import { WorkBoardMutationErrorV1, type WorkBoardArtifactPortV1 } from '@happier-dev/protocol/boards/workBoardArtifactV1';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { WIDGET_SIZE_POLICY_V1 } from '@happier-dev/protocol/widgets';

/**
 * The optimistic queue of a Home's Board Artifacts.
 *
 * Every edit is a `WorkBoardIntentV1` from the protocol owner. It shows at once — the displayed
 * boards are the last acknowledged boards with the pending intents replayed on top — and is then
 * written through the shared Board Artifact port, which replays the same intent against the
 * current Artifact winner. A refusal drops the intent, so
 * the last acknowledged board shows again, and leaves an actionable failure with Retry.
 *
 * Writes run one at a time, in order: each replays against the result of the one before.
 */

export type WorkBoardSaveFailureReason = 'invalidValue' | 'not_found' | 'item_gone' | 'unavailable';

export function isGoneBoardItem(code: string): boolean {
    return code === 'board-item-gone' || code === 'widget_instance_not_found';
}

export function canRetryWorkBoardSaveFailure(failure: WorkBoardSaveFailure): boolean {
    return failure.reason !== 'not_found' && failure.reason !== 'item_gone';
}

export type WorkBoardSaveFailure = Readonly<{
    intent: WorkBoardIntentV1;
    reason: WorkBoardSaveFailureReason;
}>;

export type WorkBoardSaveState = Readonly<{
    pending: readonly WorkBoardIntentV1[];
    failures: readonly WorkBoardSaveFailure[];
}>;

export type WorkBoardSaveOutcome = Readonly<{ status: 'applied'; boards: WorkBoardsV1 }>
    | Readonly<{ status: 'pending'; code: 'approval_required' }>
    /** `details` is the Action refusal's own reason (a widget's refused inputs), kept so its Add can say what is wrong. */
    | Readonly<{ status: 'refused' | 'unknown'; code: string; details?: unknown }>;

const INITIAL_STATE: WorkBoardSaveState = Object.freeze({ pending: Object.freeze([]), failures: Object.freeze([]) });

export function workBoardIntentBoardId(intent: WorkBoardIntentV1): string {
    return intent.kind === 'create' ? intent.board.id : intent.boardId;
}

function withoutMembership(intent: WorkBoardIntentV1): WorkBoardIntentV1 {
    if (intent.kind !== 'set_positions' && intent.kind !== 'remove_item') return intent;
    const { membership: _membership, ...requested } = intent;
    return requested;
}

function isSameWorkBoardSave(left: WorkBoardIntentV1, right: WorkBoardIntentV1): boolean {
    // The Action admits an omitted Add size as the Board's default and fills in the network of an added page.
    const normalized = (intent: WorkBoardIntentV1) => intent.kind === 'widget_add'
        ? { ...intent, size: intent.size ?? WIDGET_SIZE_POLICY_V1.workBoard.defaultSize, instance: { ...intent.instance, networkOverride: undefined } }
        : withoutMembership(intent);
    return sameStrictJsonValue(normalized(left), normalized(right), { omitUndefinedObjectMembers: true });
}

function replacesWorkBoardSave(previous: WorkBoardIntentV1, latest: WorkBoardIntentV1): boolean {
    if (workBoardIntentBoardId(previous) !== workBoardIntentBoardId(latest)) return false;
    const coversPaths = (before: readonly string[] | undefined, after: readonly string[] | undefined) =>
        after === undefined || (before !== undefined && before.every(path => after.includes(path)));
    switch (latest.kind) {
        case 'update': {
            if (previous.kind !== 'update') return false;
            const { source: oldSource, ...oldFields } = previous.patch;
            const { source: newSource, ...newFields } = latest.patch;
            const covers = (before: Readonly<Record<string, unknown>>, after: Readonly<Record<string, unknown>>) =>
                Object.entries(before).every(([key, value]) => value === undefined || after[key] !== undefined);
            return covers(oldFields, newFields) && covers(oldSource ?? {}, newSource ?? {});
        }
        case 'set_positions':
            return previous.kind === latest.kind
                && Object.keys(previous.positionsByItemRef).every(key => Object.hasOwn(latest.positionsByItemRef, key));
        case 'widget_move':
        case 'widget_size':
        case 'widget_frame':
        case 'widget_rename':
        case 'widget_network':
            return previous.kind === latest.kind
                && buildWorkBoardWidgetKeyV1(previous.ref) === buildWorkBoardWidgetKeyV1(latest.ref);
        case 'widget_inputs':
        case 'widget_inputs_reset':
            return (previous.kind === 'widget_inputs' || previous.kind === 'widget_inputs_reset')
                && buildWorkBoardWidgetKeyV1(previous.ref) === buildWorkBoardWidgetKeyV1(latest.ref)
                && coversPaths(previous.paths, latest.paths);
        case 'board_inputs':
        case 'board_inputs_reset':
            return (previous.kind === 'board_inputs' || previous.kind === 'board_inputs_reset')
                && coversPaths(previous.paths, latest.paths);
        default:
            return false;
    }
}

/** A replay can replace failures before its original position, never later edits. */
function withoutReplacedFailures(failures: readonly WorkBoardSaveFailure[], intent: WorkBoardIntentV1) {
    const replayed = failures.findIndex(failure => isSameWorkBoardSave(failure.intent, intent));
    const end = replayed < 0 ? failures.length : replayed;
    return failures.filter((failure, index) => index !== replayed && (index >= end || !replacesWorkBoardSave(failure.intent, intent)));
}

/** The boards to show: the acknowledged boards with every pending edit replayed by the protocol owner. */
export function projectDisplayedWorkBoards(acknowledged: WorkBoardsV1, pending: readonly WorkBoardIntentV1[]): WorkBoardsV1 {
    let boards = acknowledged;
    for (const intent of pending) {
        try {
            const result = applyWorkBoardIntentV1(boards, intent);
            if (result.status === 'applied') boards = result.boards;
        } catch (error) {
            // An acknowledgement may publish before its pending intent retires, or a
            // concurrent edit may invalidate it. Keep the acknowledged projection;
            // the actual writer still decides and exposes the pending edit's outcome.
            if (!(error instanceof WorkBoardWidgetMutationErrorV1)) throw error;
        }
    }
    return boards;
}

export type WorkBoardSaveQueue = Readonly<{
    getState(): WorkBoardSaveState;
    subscribe(listener: () => void): () => void;
    dispatch(intent: WorkBoardIntentV1): Promise<WorkBoardSaveOutcome>;
    /** Admission can refuse before an optimistic write begins; recovery still belongs to this queue. */
    recordFailure(intent: WorkBoardIntentV1, reason: WorkBoardSaveFailureReason): void;
    failureFor(intent: WorkBoardIntentV1): WorkBoardSaveFailure | undefined;
    /** Replays outstanding edits for the selected Board in their original order. */
    retry(failure?: WorkBoardSaveFailure, replay?: WorkBoardSaveQueue['dispatch']): Promise<WorkBoardSaveOutcome | null>;
    dismissFailure(failure: WorkBoardSaveFailure): void;
    /** Forgets pending edits and failures when another Account or Home takes over. */
    reset(): void;
}>;

export function createWorkBoardSaveQueue(deps: Readonly<{ port: Pick<WorkBoardArtifactPortV1, 'readBoard' | 'apply'> }>): WorkBoardSaveQueue {
    let state = INITIAL_STATE;
    let generation = 0;
    let tail: Promise<void> = Promise.resolve();
    const listeners = new Set<() => void>();
    const setState = (next: WorkBoardSaveState) => {
        state = next;
        for (const listener of listeners) listener();
    };

    const readAddedWidget = async (intent: Extract<WorkBoardIntentV1, { kind: 'widget_add' }>): Promise<WorkBoardSaveOutcome | null> => {
        const board = await deps.port.readBoard(intent.boardId);
        const placement = board?.widgets?.find(item => buildWorkBoardWidgetKeyV1(item.ref) === buildWorkBoardWidgetKeyV1(intent.ref));
        if (!board || !placement) return null;
        if (!sameStrictJsonValue(placement.instance, intent.instance)
            || placement.size !== (intent.size ?? WIDGET_SIZE_POLICY_V1.workBoard.defaultSize)
            || (placement.frameStyle ?? 'card') !== (intent.frameStyle ?? 'card')) {
            throw new WorkBoardWidgetMutationErrorV1('widget_instance_already_exists');
        }
        return { status: 'applied', boards: { v: 1, boards: [board] } };
    };
    const write = async (intent: WorkBoardIntentV1, writeGeneration: number, retryingAdd: boolean): Promise<WorkBoardSaveOutcome> => {
        let failure: WorkBoardSaveFailure | null = null;
        let outcome: WorkBoardSaveOutcome;
        let applying = false;
        try {
            if (writeGeneration !== generation) return { status: 'refused', code: 'board_scope_retired' };
            // A retry first asks the actual Artifact owner. An unavailable read cannot
            // authorize another write, and a committed placement is already success.
            const recovered = retryingAdd && intent.kind === 'widget_add' ? await readAddedWidget(intent) : null;
            applying = !recovered;
            outcome = recovered ?? { status: 'applied', boards: await deps.port.apply(intent) };
        } catch (error) {
            failure = { intent, reason: error instanceof WorkBoardWidgetMutationErrorV1
                ? isGoneBoardItem(error.code) ? 'item_gone' : 'invalidValue'
                : error instanceof WorkBoardMutationErrorV1
                    ? error.code === 'board_not_found' ? 'not_found'
                        : error.code === 'board_scope_retired' ? 'unavailable' : 'invalidValue'
                    : 'unavailable' };
            outcome = error instanceof WorkBoardWidgetMutationErrorV1 || error instanceof WorkBoardMutationErrorV1 && error.code !== 'board_scope_retired'
                ? { status: 'refused', code: error.code }
                : { status: 'unknown', code: error instanceof WorkBoardMutationErrorV1 ? error.code : 'board_write_unknown' };
            const lateAdd = applying && retryingAdd && error instanceof WorkBoardWidgetMutationErrorV1 && error.code === 'widget_instance_already_exists';
            if (lateAdd) {
                outcome = { status: 'unknown', code: 'board_write_unknown' };
                failure = { intent, reason: 'unavailable' };
            }
            if (applying && intent.kind === 'widget_add' && writeGeneration === generation && outcome.status === 'unknown') {
                // The transport may have committed before losing its acknowledgement,
                // including between a retry's read and CAS. Identity survives that retry.
                try {
                    const recovered = await readAddedWidget(intent);
                    if (recovered) { outcome = recovered; failure = null; }
                } catch (readError) {
                    if (readError instanceof WorkBoardWidgetMutationErrorV1) {
                        outcome = { status: 'refused', code: readError.code };
                        failure = { intent, reason: 'invalidValue' };
                    }
                    // Unavailable read-back keeps the unknown outcome and original intent.
                }
            }
        }
        // Retirement hides the projection, never rewrites an already-dispatched outcome.
        if (writeGeneration !== generation) return outcome;
        setState({
            pending: state.pending.filter((candidate) => candidate !== intent),
            failures: failure
                ? [...state.failures.filter(candidate => !isSameWorkBoardSave(candidate.intent, intent)), failure]
                : state.failures,
        });
        return outcome;
    };

    const dispatch = (intent: WorkBoardIntentV1): Promise<WorkBoardSaveOutcome> => {
        const writeGeneration = generation;
        const retryingAdd = intent.kind === 'widget_add' && state.failures.some(failed => failed.reason === 'unavailable'
            && failed.intent.kind === 'widget_add' && failed.intent.boardId === intent.boardId
            && buildWorkBoardWidgetKeyV1(failed.intent.ref) === buildWorkBoardWidgetKeyV1(intent.ref));
        setState({
            pending: [...state.pending, intent],
            failures: withoutReplacedFailures(state.failures, intent),
        });
        const result = tail.then(() => write(intent, writeGeneration, retryingAdd));
        tail = result.then(() => {});
        return result;
    };

    return {
        getState: () => state,
        subscribe(listener) {
            listeners.add(listener);
            return () => { listeners.delete(listener); };
        },
        dispatch,
        recordFailure(intent, reason) {
            const failures = withoutReplacedFailures(state.failures, intent);
            setState({ ...state, failures: [...failures, { intent, reason }] });
        },
        failureFor(intent) {
            return state.failures.find(candidate => isSameWorkBoardSave(candidate.intent, intent));
        },
        async retry(failed = state.failures.at(-1), replay = dispatch) {
            if (!failed || !canRetryWorkBoardSaveFailure(failed) || !state.failures.includes(failed)) return null;
            const boardId = workBoardIntentBoardId(failed.intent);
            const failures = state.failures.filter(candidate => workBoardIntentBoardId(candidate.intent) === boardId
                && canRetryWorkBoardSaveFailure(candidate));
            let result: WorkBoardSaveOutcome | null = null;
            for (const candidate of failures) {
                const originalIndex = state.failures.indexOf(candidate);
                if (originalIndex < 0) continue;
                const earlier = state.failures.slice(0, originalIndex);
                const outcome = await replay(candidate.intent);
                if (!result || result.status === 'applied') result = outcome;

                const repeated = state.failures.find(failure => isSameWorkBoardSave(failure.intent, candidate.intent));
                if (!repeated || repeated === candidate) continue;
                const remaining = state.failures.filter(failure => failure !== repeated);
                const nextIndex = remaining.findIndex(failure => !earlier.includes(failure));
                if (nextIndex !== -1) {
                    setState({ ...state, failures: [...remaining.slice(0, nextIndex), repeated, ...remaining.slice(nextIndex)] });
                }
                if (repeated.reason === 'unavailable') break;
            }
            return result;
        },
        dismissFailure(failure) {
            if (state.failures.includes(failure)) {
                setState({ ...state, failures: state.failures.filter(candidate => candidate !== failure) });
            }
        },
        reset() {
            generation += 1;
            setState(INITIAL_STATE);
        },
    };
}
