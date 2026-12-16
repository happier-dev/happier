import { PluginError } from '@happier-dev/plugin-sdk';
import type { DatabaseFailureV1 } from '@happier-dev/plugin-sdk/database';
import { projectNativeJsonValueForTransport } from '@happier-dev/plugin-sdk/protocol';

/** The database's own words for a failure, when it gave any. */
function databaseFailureReason(failure: DatabaseFailureV1): string | undefined {
    return ('cause' in failure ? failure.cause?.message : undefined) ?? ('reason' in failure ? failure.reason : undefined);
}

/** A failure behind Details: its code and the database's own words. */
export function databaseFailureDetails(failure: DatabaseFailureV1): string {
    const reason = databaseFailureReason(failure);
    return reason ? `${failure.code} (${reason})` : failure.code;
}

export class WorkbenchOperationError extends PluginError {
    constructor(readonly failure: DatabaseFailureV1) {
        super({
            code: failure.code,
            message: databaseFailureReason(failure),
            details: projectNativeJsonValueForTransport(failure),
        });
    }
}
