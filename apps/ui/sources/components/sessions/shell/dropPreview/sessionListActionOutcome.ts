import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { EntityDropOutcomeV1 } from '@happier-dev/protocol/plugins/ui';
import { describeManagerRefusal, isManagerRefusal } from '@/components/sessions/work/putUnderPresentation';
import { t } from '@/text';
import { projectSingleSessionActionResult } from '@/sync/ops/sessionOrganization/sessionOrganizationBatch';
import { describeSessionListDropReason } from './sessionListDropPresentation';

/** Acknowledged applied/refused or unknown, in the owner's words. */
export function projectActionOutcome(actionId: string, executed: ActionExecuteResult): EntityDropOutcomeV1 {
    // A dragged Session is a one-Session section batch: its own refusal is the drop's refusal.
    const result = actionId === 'session.folder.set' ? projectSingleSessionActionResult(executed) : executed;
    if (!result.ok) {
        if (actionId === 'session.manager.set' && isManagerRefusal(result.errorCode)) {
            return { status: 'refused', reason: { code: result.errorCode, message: describeManagerRefusal(result.errorCode) } };
        }
        if (result.errorCode === 'invalid-parent-folder' || result.errorCode === 'folder_project_mismatch') {
            return { status: 'refused', reason: describeSessionListDropReason(result.errorCode) };
        }
        if (actionId === 'session.folder.set' && (result.errorCode === 'session-not-found'
            || result.errorCode === 'folder_not_found' || result.errorCode === 'folder_scope_mismatch'
            || result.errorCode === 'invalid-request')) {
            return { status: 'refused', reason: describeSessionListDropReason(result.errorCode) };
        }
        if (result.errorCode === 'credential_scope_denied') {
            return { status: 'refused', reason: { code: result.errorCode, message: t('errors.permissionDenied') } };
        }
        return { status: 'unknown', reason: { code: result.errorCode || 'unknown', message: t('entityDragDrop.preview.unknownDetail') } };
    }
    if (actionId !== 'session.organization.move') return { status: 'applied' };
    const output = result.result as Readonly<{ status?: string; reason?: string }> | null;
    if (output?.status === 'applied') return { status: 'applied' };
    if (output?.status === 'refused' || output?.status === 'unavailable') {
        return { status: 'refused', reason: describeSessionListDropReason(output.reason ?? 'unavailable') };
    }
    return { status: 'unknown', reason: { code: output?.reason ?? 'unknown', message: t('entityDragDrop.preview.unknownDetail') } };
}
