import { parseActionExecuteFailure, type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ExternalSessionOperationActionErrorCodeV1, ExternalSessionOperationActionErrorV1 } from '@happier-dev/protocol/sessions/external/operationActionSchemasV1';

import { alertActionExecutionFailure } from '@/sync/ops/actions/alertActionExecutionFailure';
import { t } from '@/text';
import { HappyError } from '@/utils/errors/errors';

export type ExternalSessionOperationActionErrorTranslationKey =
    | 'externalSessions.operationActionErrorUpgradeRequired'
    | 'externalSessions.operationActionErrorNotFound'
    | 'externalSessions.operationActionErrorConflict'
    | 'externalSessions.operationActionErrorStaleRevision'
    | 'externalSessions.operationActionErrorInvalidState'
    | 'externalSessions.operationActionErrorNotAllowed'
    | 'externalSessions.operationActionErrorInUse'
    | 'externalSessions.operationStatusNeedsReview'
    | 'externalSessions.nativeImportNoIdentity'
    | 'externalSessions.operationErrorSourceUnavailable'
    | 'externalSessions.operationErrorSourceChanged'
    | 'externalSessions.transcriptLoadFailed'
    | 'externalSessions.operationErrorRequiredItems'
    | 'externalSessions.operationErrorInternal';

const ERROR_TRANSLATION_KEYS: Readonly<
    Record<
        ExternalSessionOperationActionErrorCodeV1,
        ExternalSessionOperationActionErrorTranslationKey
    >
> = {
    upgrade_required: 'externalSessions.operationActionErrorUpgradeRequired',
    operation_not_found: 'externalSessions.operationActionErrorNotFound',
    operation_conflict: 'externalSessions.operationActionErrorConflict',
    stale_revision: 'externalSessions.operationActionErrorStaleRevision',
    invalid_state: 'externalSessions.operationActionErrorInvalidState',
    not_allowed: 'externalSessions.operationActionErrorNotAllowed',
    external_process_active: 'externalSessions.operationActionErrorInUse',
    reconciliation_required: 'externalSessions.operationStatusNeedsReview',
    source_unavailable: 'externalSessions.operationErrorSourceUnavailable',
    source_changed: 'externalSessions.operationErrorSourceChanged',
    read_failed: 'externalSessions.transcriptLoadFailed',
    JSONL_RECORD_TOO_LARGE: 'externalSessions.operationErrorRequiredItems',
    required_items_failed: 'externalSessions.operationErrorRequiredItems',
    native_import_no_identity: 'externalSessions.nativeImportNoIdentity',
    native_import_source_not_detected: 'externalSessions.operationErrorSourceUnavailable',
    internal_error: 'externalSessions.operationErrorInternal',
};

export function presentExternalSessionOperationActionError(
    code: ExternalSessionOperationActionErrorCodeV1,
): ExternalSessionOperationActionErrorTranslationKey {
    return ERROR_TRANSLATION_KEYS[code];
}

export function presentExternalSessionTakeoverActionError(
    error: ExternalSessionOperationActionErrorV1,
    phase: 'start' | 'resume',
): string {
    if (error.code === 'operation_conflict') {
        return t('externalSessions.takeoverActionErrorAlreadyActive');
    }
    return phase === 'start'
        ? error.message
        : t(presentExternalSessionOperationActionError(error.code));
}

export type NativeImportMissingCliPresentation = Readonly<{
    failure: ActionExecuteFailure;
    message: string;
}>;

export function tryAlertExternalSessionOperationActionFailure(
    error: unknown,
    nativeImport?: Readonly<{
        targetAgentLabel?: string;
        sourceMachineLabel?: string;
        onAgentCliMissing?: (presentation: NativeImportMissingCliPresentation) => void;
    }>,
): boolean {
    const failure = parseActionExecuteFailure(error instanceof HappyError ? error.cause : error);
    if (!failure) return false;
    if (failure.errorCode === 'agent_cli_missing' && nativeImport) {
        const message = t('externalSessions.nativeImportCliMissing', {
            agent: nativeImport.targetAgentLabel ?? t('newSession.wizardSection.agent'),
            machine: nativeImport.sourceMachineLabel ?? t('chatFooter.takeoverThisMachine'),
        });
        if (nativeImport.onAgentCliMissing) nativeImport.onAgentCliMissing({ failure, message });
        else alertActionExecutionFailure(failure, { fallbackMessage: message, closedCodesOnly: true });
        return true;
    }
    alertActionExecutionFailure(failure);
    return true;
}
