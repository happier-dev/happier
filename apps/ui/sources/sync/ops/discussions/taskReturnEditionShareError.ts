import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';

export class TaskReturnEditionShareError extends Error {
    constructor(readonly title: string, readonly failure: ActionExecuteFailure) {
        super(failure.error, { cause: failure });
    }
}
