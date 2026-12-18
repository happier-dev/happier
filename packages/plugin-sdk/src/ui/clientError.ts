import { PluginError, type PluginErrorData } from '@happier-dev/cli-common/plugins/errors';

export class PluginUiHostApiClientError extends PluginError {
    constructor(
        code: string,
        message?: string,
        retryable = false,
        data: Pick<PluginErrorData, 'details' | 'effectAttempted' | 'failureCause' | 'remediation' | 'diagnostics' | 'actionHandlerInvocation'> = {},
    ) {
        super({
            code,
            ...(message === undefined ? {} : { message }),
            retryable,
            ...(data.details === undefined ? {} : { details: data.details }),
            ...(data.effectAttempted === undefined ? {} : { effectAttempted: data.effectAttempted }),
            ...(data.failureCause === undefined ? {} : { failureCause: data.failureCause }),
            ...(data.remediation === undefined ? {} : { remediation: data.remediation }),
            ...(data.diagnostics === undefined ? {} : { diagnostics: data.diagnostics }),
        });
        if (data.actionHandlerInvocation === 'notStarted') {
            Object.defineProperty(this, 'actionHandlerInvocation', { value: 'notStarted', enumerable: true });
            Object.defineProperty(this, 'data', { value: Object.freeze({ ...this.data, actionHandlerInvocation: 'notStarted' }), enumerable: true });
        }
    }
}
