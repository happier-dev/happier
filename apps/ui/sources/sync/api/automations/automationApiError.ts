import type { ActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { HostedTermsOptInContext } from '@happier-dev/protocol/auth/hostedTermsAcceptance';
import { HappyError } from '@/utils/errors/errors';

export type AutomationApiErrorPayload = Readonly<{
    code: string;
    status: number;
    message?: string;
    details?: unknown;
    failureCause?: ActionFailureCauseV1;
    hostedTermsContexts?: readonly HostedTermsOptInContext[];
}>;

export class AutomationApiError extends HappyError {
    readonly hostedTermsContexts: readonly HostedTermsOptInContext[];

    constructor(payload: AutomationApiErrorPayload) {
        super(
            payload.message ?? payload.code,
            payload.status === 408 || payload.status === 429 || payload.status >= 500,
            {
                code: payload.code,
                status: payload.status,
                kind: 'server',
                details: payload.details,
                ...(payload.failureCause === undefined ? {} : { failureCause: payload.failureCause }),
            },
        );
        this.name = 'AutomationApiError';
        this.hostedTermsContexts = payload.hostedTermsContexts ?? [];
        Object.setPrototypeOf(this, AutomationApiError.prototype);
    }
}

export function isAutomationApiErrorCode(error: unknown, code: string): error is AutomationApiError {
    return error instanceof AutomationApiError && error.code === code;
}
