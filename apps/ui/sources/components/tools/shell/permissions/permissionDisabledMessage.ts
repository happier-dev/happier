import { t } from '@/text';
import type { TranscriptPermissionDisabledReason } from '@/utils/sessions/deriveTranscriptInteraction';

/**
 * The one sentence a non-actionable prompt shows for why it cannot be answered here. Every prompt
 * surface (permission, approval, question, plan, import) reads it, so a reason never has two wordings.
 */
export function resolvePermissionDisabledMessage(reason: TranscriptPermissionDisabledReason | undefined, request?: 'question'): string {
    switch (reason) {
        case 'public':
            return t('session.sharing.permissionApprovalsDisabledPublic');
        case 'historicalReadOnly':
            return t('session.access.historicalSessionReadOnly');
        case 'readOnly':
            // Answering a question is steering; a permission or a plan takes the approval right as well.
            return request === 'question' ? t('session.sharing.questionAnswerReadOnly')
                : t('session.sharing.permissionApprovalsDisabledReadOnly');
        case 'openSession':
            return t('session.embedded.respondInSession');
        case 'waitingForOwner':
            return t('status.waitingForOwner');
        case 'machineAway':
            return t('session.permissionUnreachable.detail');
        case 'inactive':
            return t('errors.sessionNotRunning');
        default:
            return t('session.sharing.permissionApprovalsDisabledNotGranted');
    }
}
