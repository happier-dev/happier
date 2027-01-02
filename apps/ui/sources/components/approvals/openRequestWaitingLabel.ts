import { t } from '@/text';

import { isConfidentialSecretApprovalAction } from './confidentialSecretApprovalModel';

/** What an open request waits for, where more than "needs approval" can be said of it; null otherwise. */
export function openRequestWaitingLabel(actionId: string | null | undefined): string | null {
    return actionId && isConfidentialSecretApprovalAction(actionId) ? t('approvals.waitingForPassword') : null;
}
