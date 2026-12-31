import { t } from '@/text';
import { resolvePluginEventSetupFailureCopy } from './resolvePluginEventSetupFailureCopy';
import type { AssignmentStartSourceFailure } from '../assignment/assignmentStartActions';

export function resolveAssignmentSourceFailure(failure: AssignmentStartSourceFailure, pluginId: string) {
    if (failure.kind === 'connectedAccountRequired') {
        const account = { account: failure.account };
        return {
            failure, pluginId,
            sentence: t('connectedServicesSetup.accountNeededFirst', account),
            remediation: failure.remediation,
            remediationLabel: t('connectedServicesSetup.connectAccount', account),
        };
    }
    const editorFailure = failure.kind === 'unavailable' && failure.code && failure.reason
        ? { ...failure, code: failure.code, reason: failure.reason } : null;
    return {
        failure,
        pluginId,
        sentence: resolvePluginEventSetupFailureCopy(editorFailure, pluginId) ?? t('automations.form.trigger.sourceUnavailable'),
        remediation: editorFailure?.remediation ?? null,
        remediationLabel: null,
    };
}
