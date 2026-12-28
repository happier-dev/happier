import { Modal } from '@/modal';
import { t } from '@/text';
import {
    STAGED_UPLOAD_DISCARDED_ERROR_CODE,
    STAGED_UPLOAD_UNAVAILABLE_ERROR_CODE,
} from '@/sync/domains/transfers/runtime/transferRuntime/plumbing/transferFailureCode';
import {
    DIRECT_IMPORT_FINALIZE_OUTCOME_INDETERMINATE_ERROR_CODE,
    DIRECT_IMPORT_REMOTE_COMMITTED_RESULT_UNUSABLE_ERROR_CODE,
} from '@/sync/domains/transfers/runtime/transferRuntime/plumbing/directTransferImportClient';
import type {
    TransferFinalizeRecoveryAction,
    TransferFinalizeRecoveryActionResult,
    TransferFinalizeRecoveryContinuation,
    TransferFinalizeRecoveryFailure,
} from '@/sync/domains/transfers/runtime/transferRuntime';

import { TransferFinalizeRecoveryModal } from './TransferFinalizeRecoveryModal';

const MODAL_HOST_UNMOUNTED = Symbol('transfer-finalize-recovery-modal-host-unmounted');

async function chooseTransferFinalizeRecoveryAction(params: Readonly<{
    title: string;
    message: string;
    signal?: AbortSignal | null;
    releaseLocalScope?: () => void;
}>): Promise<
    TransferFinalizeRecoveryAction
    | typeof MODAL_HOST_UNMOUNTED
    | null
> {
    if (params.signal?.aborted) return null;
    return await new Promise((resolve) => {
        let modalId: string | undefined;
        let settled = false;
        const finish = (action: TransferFinalizeRecoveryAction | typeof MODAL_HOST_UNMOUNTED | null) => {
            if (settled) return;
            settled = true;
            params.signal?.removeEventListener('abort', onAbort);
            resolve(action);
        };
        const onAbort = () => {
            finish(null);
            if (modalId) Modal.hide(modalId);
        };
        params.signal?.addEventListener('abort', onAbort, { once: true });
        modalId = Modal.show({
            component: TransferFinalizeRecoveryModal,
            closeOnBackdrop: false,
            onRequestClose: () => {
                if (settled) return;
                finish(null);
                params.releaseLocalScope?.();
            },
            onHostUnmount: () => finish(MODAL_HOST_UNMOUNTED),
            props: {
                title: params.title,
                message: params.message,
                onResolve: finish,
            },
        });
        if (!modalId) {
            finish(null);
        }
        if (params.signal?.aborted) onAbort();
    });
}

export async function runTransferFinalizeRecovery<TResponse>(params: Readonly<{
    recovery: TransferFinalizeRecoveryContinuation<TResponse>;
    title: string;
    message: string;
    signal?: AbortSignal | null;
}>): Promise<TransferFinalizeRecoveryActionResult<TResponse> | null> {
    while (!params.signal?.aborted) {
        const action = await chooseTransferFinalizeRecoveryAction({
            ...params,
            releaseLocalScope: params.recovery.releaseLocalScope,
        });
        if (!action) return null;
        if (action === MODAL_HOST_UNMOUNTED) continue;
        if (params.signal?.aborted) return null;
        let result: TransferFinalizeRecoveryActionResult<TResponse>;
        try {
            result = await params.recovery.invoke(action, params.signal);
        } catch (error) {
            if (params.signal?.aborted) return null;
            throw error;
        }
        if (params.signal?.aborted) return null;
        if (!params.recovery.isActionable()) return result;
    }
    return null;
}

export async function recoverStagedUpload<TResponse>(
    failure: TransferFinalizeRecoveryFailure<TResponse>,
    signal?: AbortSignal | null,
) {
    const outcome = await runTransferFinalizeRecovery({
        recovery: failure.recovery,
        title: t('transferRecovery.title'),
        message: t('transferRecovery.message'),
        signal,
    });
    if (outcome?.status === 'finalized') return outcome.response;
    if (outcome?.status === 'discarded') {
        return { success: false as const, error: t('transferRecovery.discarded'), errorCode: STAGED_UPLOAD_DISCARDED_ERROR_CODE };
    }
    if (outcome?.status === 'unavailable') {
        if (outcome.reason === 'result_unusable') {
            return { success: false as const, error: outcome.error, errorCode: DIRECT_IMPORT_REMOTE_COMMITTED_RESULT_UNUSABLE_ERROR_CODE };
        }
        if (outcome.reason === 'outcome_indeterminate') {
            return { success: false as const, error: outcome.error, errorCode: DIRECT_IMPORT_FINALIZE_OUTCOME_INDETERMINATE_ERROR_CODE };
        }
        return { success: false as const, error: t('transferRecovery.unavailable'), errorCode: STAGED_UPLOAD_UNAVAILABLE_ERROR_CODE };
    }
    return { success: false as const, error: failure.error, errorCode: failure.errorCode };
}
