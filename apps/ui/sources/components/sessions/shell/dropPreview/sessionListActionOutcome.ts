import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { EntityDropOutcomeV1 } from '@happier-dev/protocol/plugins/ui';
import { describeManagerRefusal, isManagerRefusal } from '@/components/sessions/work/putUnderPresentation';
import { t } from '@/text';
import { projectSingleSessionActionResult } from '@/sync/ops/sessionOrganization/sessionOrganizationBatch';
import { describeSessionListDropReason } from './sessionListDropPresentation';

/** A drop files every carried Session in one batch: the first one refused is the drop's refusal. */
function projectFiledSessionsResult(executed: ActionExecuteResult): ActionExecuteResult {
    const value = executed.ok ? executed.result as Readonly<{ results?: readonly Readonly<{ ok: boolean }>[] }> | null : null;
    if (!Array.isArray(value?.results) || value.results.length < 2) return projectSingleSessionActionResult(executed);
    return projectSingleSessionActionResult({ ok: true, result: { ...value,
        results: [value.results.find(entry => !entry.ok) ?? value.results[0]] } });
}

/** Acknowledged applied/refused or unknown, in the owner's words. */
export function projectActionOutcome(actionId: string, executed: ActionExecuteResult): EntityDropOutcomeV1 {
    const result = actionId === 'session.folder.set' ? projectFiledSessionsResult(executed) : executed;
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
