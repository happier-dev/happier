import { findLast } from '@/utils/findLast';

import { canRetryWorkBoardSaveFailure, workBoardIntentBoardId, type WorkBoardSaveFailure, type WorkBoardSaveState } from './workBoardSaveQueue';

function resolveSaveFailure(state: WorkBoardSaveState, matches: (failure: WorkBoardSaveFailure) => boolean): WorkBoardSaveFailure | null {
    return findLast(state.failures, failure => matches(failure) && canRetryWorkBoardSaveFailure(failure))
        ?? findLast(state.failures, matches)
        ?? null;
}

/** A Board's own failure is shown on its page, including a refused create. */
export function resolveBoardSaveFailure(
    state: WorkBoardSaveState,
    boardId: string,
    intentKind?: WorkBoardSaveFailure['intent']['kind'],
): WorkBoardSaveFailure | null {
    return resolveSaveFailure(state, failure =>
        (intentKind === undefined || failure.intent.kind === intentKind) && workBoardIntentBoardId(failure.intent) === boardId,
    );
}

/** The collection shows a failure from the Boards whose page is not open, including a refused delete. */
export function resolveCollectionSaveFailure(state: WorkBoardSaveState, openBoardId: string | null): WorkBoardSaveFailure | null {
    return resolveSaveFailure(state, failure => workBoardIntentBoardId(failure.intent) !== openBoardId);
}
