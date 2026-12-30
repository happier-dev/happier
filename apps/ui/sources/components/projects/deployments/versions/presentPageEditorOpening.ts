import { Modal } from '@/modal';
import type { PageEditorOperationResult } from '@/sync/domains/browser/pageEdits/types';
import { alertActionExecutionFailure } from '@/sync/ops/actions/alertActionExecutionFailure';
import { t } from '@/text';

/** Says why the live page didn’t open, or leads to the approval it waits for. */
export function presentPageEditorOpening(result: PageEditorOperationResult, onOpenApproval: (approvalId: string) => void) {
    if (result.kind === 'approvalNeeded') onOpenApproval(result.approvalId);
    else if (result.kind === 'refused' && result.failure) alertActionExecutionFailure(result.failure, { title: t('pageEditor.notOpened') });
    else if (result.kind !== 'ok') void Modal.alert(t('pageEditor.notOpened'), t('pageEditor.notOpenedBody'));
}
