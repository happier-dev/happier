import * as React from 'react';

import { SurfaceStateCard, type SurfaceStateAction } from '@/components/ui/surfaces/SurfaceStateCard';
import { t } from '@/text';

import { canRetryWorkBoardSaveFailure, type WorkBoardSaveFailure, type WorkBoardSaveFailureReason } from './model/workBoardSaveQueue';
import { useWorkBoardSaveQueue } from './model/useWorkBoards';
import type { WorkBoardEntityContext } from './model/workBoardEntityDrop';

export function describeBoardSaveFailure(reason: WorkBoardSaveFailureReason): string {
    if (reason === 'not_found') return t('boards.saveFailed.notFound');
    if (reason === 'item_gone') return t('entityDragDrop.reasons.gone');
    return reason === 'unavailable' ? t('sessionBoard.mutation.outcomeUnknown') : t('boards.saveFailed.generic');
}

/** A refused board save, said once where the person is (the board, or the Boards collection), with a way forward and Dismiss. */
export const BoardSaveFailureLine = React.memo(function BoardSaveFailureLine(props: Readonly<{
    failure: WorkBoardSaveFailure;
    testID: string;
    context?: Omit<WorkBoardEntityContext, 'scope'>;
    /** Away from the Board, the way to it: a save needs the cards the open Board holds, so Try again is offered there. */
    openBoard?: SurfaceStateAction;
}>) {
    const saveQueue = useWorkBoardSaveQueue(props.context);
    const { failure } = props;
    return (
        <SurfaceStateCard
            testID={props.testID}
            kind="error"
            size="line"
            accessibilitySemantics="alert"
            title={describeBoardSaveFailure(failure.reason)}
            action={canRetryWorkBoardSaveFailure(failure) ? props.openBoard ?? { label: t('boards.saveFailed.retry'), onPress: () => { void saveQueue.retry(failure); } } : undefined}
            secondaryAction={{ label: t('boards.saveFailed.dismiss'), onPress: () => saveQueue.dismissFailure(failure) }}
        />
    );
});
