import { getAppFormattingLocale } from '@/utils/datetime/cachedIntlFormatters';
import { formatHappierDataBytes } from '@happier-dev/plugin-ui/presentation';
import { t } from '@/text';
import type { FilesystemEffectFailureDetailsV1 } from '@happier-dev/protocol/actions/filesystemActionFamily';
import type { TransferFailureReason } from '@/sync/domains/transfers/runtime/transferRuntime';

export function describeUploadFailureReason(reason: TransferFailureReason, machineName: string): string {
    switch (reason) {
        case 'carrierUnavailable': return t('files.transfers.failureReasons.carrierUnavailable');
        case 'carrierInterrupted': return t('files.transfers.failureReasons.carrierInterrupted');
        case 'unreachable': return t('projects.checkouts.outOfReach', { machine: machineName });
        case 'declined': return t('files.transfers.failureReasons.declined');
        case 'accessRefused': return t('files.transfers.failureReasons.accessRefused');
        case 'teamSignIn': return t('files.transfers.failureReasons.teamSignIn');
        case 'updateRequired': return t('files.transfers.failureReasons.updateRequired', { machine: machineName });
        case 'executionUnavailable': return t('files.transfers.failureReasons.executionUnavailable', { machine: machineName });
        case 'permission': return t('errors.permissionDenied');
        case 'tooLarge': return t('files.transfers.failureReasons.tooLarge');
        case 'sourceUnavailable': return t('files.transfers.failureReasons.sourceUnavailable');
        case 'sessionUnavailable': return t('files.transfers.failureReasons.sessionUnavailable');
        case 'targetUnavailable': return t('errors.actionTargetUnavailable');
        case 'discarded': return t('transferRecovery.discarded');
        case 'stagingUnavailable': return t('transferRecovery.unavailable');
        case 'unconfirmed': return t('files.transfers.failureReasons.unconfirmed');
        case 'other': return t('files.transfers.failureReasons.other', { machine: machineName });
    }
}

/** Why a download ended. What only an upload can meet (the Machine taking a file) never words one. */
export function describeDownloadFailure(reason: TransferFailureReason, machineName: string): string {
    switch (reason) {
        case 'tooLarge': return t('files.transfers.failureReasons.tooLargeToDownload');
        case 'other':
        case 'executionUnavailable':
        case 'unconfirmed': return t('files.transfers.failureReasons.downloadFailed');
        default: return describeUploadFailureReason(reason, machineName);
    }
}

export function describeUploadFailure(reason: TransferFailureReason, machineName: string, details?: FilesystemEffectFailureDetailsV1): string {
    if (details?.reason === 'upload_size_limit') {
        return t('files.transfers.failureReasons.tooLargeWithLimit', { limit: formatHappierDataBytes(details.maxBytes, { kind: 'storage', locale: getAppFormattingLocale() }) });
    }
    const message = describeUploadFailureReason(reason, machineName);
    if (reason === 'discarded' || reason === 'stagingUnavailable') {
        // The daemon opens recovery after destination rollback fails. Settling staging leaves that destination warning in effect.
        return `${message} · ${describeUploadFailureReason('unconfirmed', machineName)}`;
    }
    return `${t('files.transfers.uploadFailed')} · ${message}`;
}
