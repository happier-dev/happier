import { PluginError } from '@happier-dev/plugin-sdk';
import type { DatabaseFailureV1 } from '@happier-dev/plugin-sdk/database';
import { projectNativeJsonValueForTransport } from '@happier-dev/plugin-sdk/protocol';

export class WorkbenchOperationError extends PluginError {
    constructor(readonly failure: DatabaseFailureV1) {
        super({
            code: failure.code,
            message: ('cause' in failure ? failure.cause?.message : undefined) ?? ('reason' in failure ? failure.reason : undefined),
            details: projectNativeJsonValueForTransport(failure),
        });
    }
}
