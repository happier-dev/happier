import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';

export class TaskReturnEditionShareError extends Error {
    declare readonly cause: ActionExecuteFailure;

    constructor(readonly title: string, failure: ActionExecuteFailure) {
        super(failure.error, { cause: failure });
    }
}
