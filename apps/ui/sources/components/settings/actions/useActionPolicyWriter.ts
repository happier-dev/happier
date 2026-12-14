import * as React from 'react';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ActionPolicySetInput } from '@happier-dev/protocol/actions/actionPolicyActionFamily';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';

import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { getStorage, useStorage } from '@/sync/domains/state/storageStore';
import { getApprovalProfileCatalogRows } from '@/sync/engine/settings/approvalProfileCatalog';
import { alertActionExecutionFailure } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';

import { ACCOUNT_ACTION_SETTINGS_TARGET, resolveActionSettingsTargetWrite,
    type ActionSettingsTarget, type ActionSettingsTargetIntent, type ActionSettingsTargetWrite } from './actionSettingsTarget';

/** Use the caller's mounted or captured execution lifetime and present its policy refusal exactly once. */
export async function executeActionPolicyWrite(
    execute: (actionId: 'actions.policy.set', input: ActionPolicySetInput) => Promise<ActionExecuteResult>,
    input: ActionSettingsTargetWrite,
): Promise<ActionExecuteResult> {
    const result = 'ok' in input ? input : await execute('actions.policy.set', input);
    if (!result.ok) alertActionExecutionFailure(result, {
        fallbackMessage: t('profileChange' in input ? 'workflows.triggers.guided.profile.saveFailed' : 'common.requestFailed'),
    });
    return result;
}

/**
 * Submit one policy intent for the screen's target; mounted Action admission owns the Account and approval lifetime.
 * A profile target turns the intent into its held Artifact row and revision current at the press.
 */
export function useActionPolicyWriter(
    target: ActionSettingsTarget = ACCOUNT_ACTION_SETTINGS_TARGET,
): (input: ActionSettingsTargetIntent | ActionSettingsTargetWrite) => Promise<ActionExecuteResult> {
    const scope = useStorage(state => state.settingsScope);
    const { execute } = useMountedActionExecution(scope);
    const profileId = target.kind === 'profile' ? target.id : null;
    return React.useCallback(async (input: ActionSettingsTargetIntent | ActionSettingsTargetWrite) => {
        let write: ActionSettingsTargetWrite;
        if ('ok' in input) write = input;
        else if (profileId === null) {
            if ('sessionAttention' in input) throw new Error('approval_profile_unsupported_change');
            write = input;
        } else {
            const account = normalizeActionsSettingsV1(getStorage().getState().settings.actionsSettingsV1);
            const resolved = resolveActionSettingsTargetWrite({ target: { kind: 'profile', id: profileId }, account,
                profileRows: getApprovalProfileCatalogRows(scope), input });
            // The profile screens offer only what a profile carries, so an unsupported intent is a screen defect.
            if (!resolved) throw new Error('approval_profile_unsupported_change');
            write = resolved;
        }
        return executeActionPolicyWrite(execute, write);
    }, [execute, profileId, scope]);
}
