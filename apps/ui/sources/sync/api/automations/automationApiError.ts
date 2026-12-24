import type { ActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { HappyError } from '@/utils/errors/errors';

export type AutomationApiErrorPayload = Readonly<{
    code: string;
    status: number;
    message?: string;
    failureCause?: ActionFailureCauseV1;
}>;

export class AutomationApiError extends HappyError {
    constructor(payload: AutomationApiErrorPayload) {
        super(
            payload.message ?? payload.code,
            payload.status === 408 || payload.status === 429 || payload.status >= 500,
            {
                code: payload.code,
                status: payload.status,
                kind: 'server',
                ...(payload.failureCause === undefined ? {} : { failureCause: payload.failureCause }),
            },
        );
        this.name = 'AutomationApiError';
        Object.setPrototypeOf(this, AutomationApiError.prototype);
    }
}

export function isAutomationApiErrorCode(error: unknown, code: string): error is AutomationApiError {
    return error instanceof AutomationApiError && error.code === code;
}
