import {
    REMOVE_INDEX_LOCK_CONFIRMATION_TOKEN,
    normalizeScmOperationOutcome,
    ScmOperationErrorCodeSchema,
    type ScmOperationOutcome,
    type ScmRepositoryRemoveIndexLockRequest,
    type ScmRepositoryRemoveIndexLockResponse,
} from '@happier-dev/protocol/scm';

import { Modal } from '@/modal';
import { t } from '@/text';
import { isRecoverableGitIndexLockError } from '@/scm/operations/userFacingErrors';

type ScmOperationResponse = { success: boolean; errorCode?: string; error?: string; stderr?: string; outcome?: ScmOperationOutcome; commitSha?: string };

export async function runScmOperationWithGitIndexLockRecovery<
    TFailureResponse extends ScmOperationResponse,
    TRetryResponse extends ScmOperationResponse = TFailureResponse,
>(input: Readonly<{
    cwd: string;
    failedResponse: TFailureResponse;
    removeIndexLock: (request: ScmRepositoryRemoveIndexLockRequest) => Promise<ScmRepositoryRemoveIndexLockResponse>;
    retryOriginalOperation: () => Promise<TRetryResponse>;
}>): Promise<TFailureResponse | TRetryResponse> {
    if (
        normalizeScmOperationOutcome({ ...input.failedResponse, errorCode: ScmOperationErrorCodeSchema.safeParse(input.failedResponse.errorCode).data }).kind !== 'failed'
        || !isRecoverableGitIndexLockError(input.failedResponse)
    ) {
        return input.failedResponse;
    }

    const confirmed = await Modal.confirm(
        t('files.indexLockRecovery.title'),
        t('files.indexLockRecovery.body'),
        {
            cancelText: t('common.cancel'),
            confirmText: t('files.indexLockRecovery.confirm'),
            destructive: true,
        },
    );
    if (!confirmed) {
        return input.failedResponse;
    }

    const removeResponse = await input.removeIndexLock({
        cwd: input.cwd,
        confirmed: true,
        confirmationToken: REMOVE_INDEX_LOCK_CONFIRMATION_TOKEN,
    });
    // If the privileged unlink itself failed, surface that distinct error to the caller
    // by returning a synthesized failure shaped like the original response. This avoids
    // misleading the user with the original lock-contention error when the actual
    // failure was permissions/IO/symlink-rejection from the backend.
    if (!removeResponse.success) {
        const error = t('files.indexLockRecovery.failed', { error: removeResponse.error });
        return {
            ...input.failedResponse,
            ...removeResponse,
            error,
            errorCode: removeResponse.errorCode,
            stderr: removeResponse.stderr,
            outcome: normalizeScmOperationOutcome({ ...removeResponse, error }),
        };
    }

    return await input.retryOriginalOperation();
}
