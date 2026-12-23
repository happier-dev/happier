import { describe, expect, it } from 'vitest';
import { createActionExecuteFailureError, type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { HappyError } from '@/utils/errors/errors';
import { installSettingsViewCommonModuleMocks } from '@/components/settings/settingsViewTestHelpers';

installSettingsViewCommonModuleMocks({ storage: 'real' });
const { homeDomainFailureFromActionFailure } = await import('@/sync/api/home/homeDomainActions');
const { presentActionExecutionFailure } = await import('@/sync/ops/actions/resolveActionExecutionFailureMessage');
const { projectSavedSecretResourceOperationError, projectSavedSecretResourceOperationFailure } = await import('./savedSecretResourceOperations');

describe('Saved Secret failure diagnostics', () => {
    const failure = { ok: false, error: 'resource_changed', errorCode: 'resource_changed', requestId: 'saved-secret-request',
        effectAttempted: false, failureCause: { phase: 'home.http.request', errorClass: 'HttpStatusError',
            errorCode: 'resource_changed', httpStatus: 409 }, details: { value: 'private-secret-value' },
    } as const satisfies ActionExecuteFailure;

    it.each(['home', 'thrown-action', 'happy-error'] as const)('retains producer diagnostics through the real presenter (%s)', source => {
        const result = source === 'home'
            ? projectSavedSecretResourceOperationFailure(homeDomainFailureFromActionFailure(failure))
            : projectSavedSecretResourceOperationError(source === 'thrown-action' ? createActionExecuteFailureError(failure)
                : new HappyError('private-secret-value', false, { code: failure.errorCode, ...failure }));
        expect(result.failure?.actionFailure).toMatchObject({ requestId: failure.requestId,
            effectAttempted: false, failureCause: failure.failureCause });
        if (!result.failure?.actionFailure) throw new Error('Missing canonical Action failure');
        const presented = presentActionExecutionFailure(result.failure.actionFailure, 'Request failed');
        expect(presented.technicalDetails).toEqual(expect.arrayContaining([
            expect.objectContaining({ key: 'requestId', value: failure.requestId }),
            expect.objectContaining({ key: 'effectAttempted', value: 'false' }),
            expect.objectContaining({ key: 'httpStatus', value: '409' }),
        ]));
        expect(JSON.stringify(presented)).not.toContain('private-secret-value');
    });
});
