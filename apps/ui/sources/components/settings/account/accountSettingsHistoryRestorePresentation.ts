import { SETTINGS_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/settingsDeclarationActionIdsV1';
import { SettingsDeclarationActionInputSchemasV1, SettingsDeclarationActionOutputSchemasV1 } from '@happier-dev/protocol/actions/settingsDeclarationActionFamily';
import type { ApprovalRequest } from '@happier-dev/protocol/approvals/approvalRequestV1';

import { AccountSettingsHistoryRestoreResultSchema } from '@/sync/engine/settings/accountSettingsHistoryRestoreResult';
import { t } from '@/text';
import { ACCOUNT_SETTINGS } from './accountSettings';

export function formatAccountSettingsHistoryRestoreConflict(currentVersion: number): string {
    return t('settingsAccount.history.conflictBody', { currentVersion: String(currentVersion) });
}

export function readAccountSettingsHistoryRestoreApprovalConflict(request: ApprovalRequest): string | undefined {
    if (request.actionId !== SETTINGS_INVOKE_ACTION_ID_V1 || request.status !== 'executed' || !request.execution?.ok) return undefined;
    const anchor = ACCOUNT_SETTINGS.settings.settingsHistory.anchor;
    const invocation = SettingsDeclarationActionInputSchemasV1[SETTINGS_INVOKE_ACTION_ID_V1].safeParse(request.actionArgs);
    if (!invocation.success || invocation.data.anchor !== anchor
        || invocation.data.input?.kind !== 'account_settings_history_restore') return undefined;

    const outcome = SettingsDeclarationActionOutputSchemasV1[SETTINGS_INVOKE_ACTION_ID_V1].safeParse(request.execution.result);
    if (!outcome.success || outcome.data.anchor !== anchor || outcome.data.status !== 'completed') return undefined;

    const result = AccountSettingsHistoryRestoreResultSchema.safeParse(outcome.data.value);
    return result.success && result.data.status === 'conflict'
        ? formatAccountSettingsHistoryRestoreConflict(result.data.currentSettingsVersion)
        : undefined;
}
