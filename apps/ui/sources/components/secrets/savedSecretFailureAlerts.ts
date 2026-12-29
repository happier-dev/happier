import { isActionApprovalDeclinedErrorCode, type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { savedSecretUsedByCopy } from '@/components/secrets/savedSecretRowCopy';
import { Modal } from '@/modal';
import { presentActionExecutionFailure, resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import type { SavedSecretResourceDeleteResult, SavedSecretResourceOperationResult } from '@/sync/ops/settings/savedSecretResourceOperations';
import { t } from '@/text';
import { alertActionFailure } from '@/utils/errors/alertActionFailure';

export function presentSavedSecretActionFailure(failure: ActionExecuteFailure, fallback: string) {
    const { reason, technicalDetails } = presentActionExecutionFailure(failure, fallback, { closedCodesOnly: true });
    return { code: failure.errorCode, reason, context: Object.fromEntries(technicalDetails.map(({ key, value }) => [key, value])) };
}

export function alertSavedSecretOperationFailure(reason: string,
    failure?: Exclude<SavedSecretResourceOperationResult, Readonly<{ ok: true }>>['failure']) {
    const code = failure?.code ?? reason;
    const fallback = t('secrets.catalog.operationFailed');
    const presentation = failure?.actionFailure
        ? presentSavedSecretActionFailure(failure.actionFailure, fallback)
        : null;
    alertActionFailure({ code, context: {
        ...failure?.context,
        ...presentation?.context,
    }, reason: reason === 'outcome_unknown' ? t('secrets.catalog.outcomeUnknown')
        : presentation?.reason ?? resolveActionExecutionErrorMessage({ code }, fallback) });
}

/** One message for a refused delete, on every surface that offers one: it names the bindings still using the secret. */
export function alertSavedSecretDeleteRefusal(result: Exclude<SavedSecretResourceDeleteResult, Readonly<{ ok: true }>>): void {
    // The warning was already presented by the deletion confirmation; cancelling keeps the record.
    if (result.reason === 'unreadable_references') return;
    // The person cancelled the ordinary confirmation: nothing failed.
    if (isActionApprovalDeclinedErrorCode(result.failure?.code)) return;
    if (result.reason === 'in_use' && result.references.length > 0) {
        Modal.alert(t('secrets.catalog.inUseTitle'), t('secrets.catalog.inUseBody', {
            places: result.references.map((reference) => {
                const { title, subtitle } = savedSecretUsedByCopy(reference);
                return [title, subtitle].filter(Boolean).join(' · ');
            }).join('\n'),
        }));
        return;
    }
    alertSavedSecretOperationFailure(result.reason, result.failure);
}
