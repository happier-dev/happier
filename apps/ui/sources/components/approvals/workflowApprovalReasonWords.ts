import { isExternalRestrictedApprovalProfileIdV1, type ApprovalProfileV1 } from '@happier-dev/protocol/actions/approvalProfiles';
import type { ApprovalExecutionOriginV1 } from '@happier-dev/protocol/approvals/approvalRequestV1';

import { t } from '@/text';
import { builtInApprovalProfileTitle } from '@/components/approvals/builtInApprovalProfileTitle';

/**
 * Why a Workflow's request asks, in the words the person set it with. The Run records its own reason
 * (`approvalProfileSource`); without it this says nothing, and it never works one out.
 * A profile without a readable name goes unnamed.
 */
export function formatWorkflowApprovalReason(input: Readonly<{
    origin: Pick<ApprovalExecutionOriginV1, 'approvalProfileId' | 'approvalProfileSource'>;
    profiles: readonly Pick<ApprovalProfileV1, 'id' | 'name'>[];
}>): string | null {
    const { approvalProfileSource: source, approvalProfileId } = input.origin;
    if (source === undefined) return null;
    // `outside_start`: strangers can write to its source and nobody chose, so it asks first too.
    if (source === 'outside_start' || (source === 'trigger' && isExternalRestrictedApprovalProfileIdV1(approvalProfileId)))
        return t('workflows.triggers.guided.profile.stranger.asking');
    const profile = builtInApprovalProfileTitle(approvalProfileId) ?? input.profiles.find((row) => row.id === approvalProfileId)?.name;
    switch (source) {
        case 'step': return profile === undefined ? t('workflows.triggers.guided.profile.applies.askStepUnnamed')
            : t('workflows.triggers.guided.profile.applies.askStep', { profile });
        case 'workflow': return profile === undefined ? t('workflows.triggers.guided.profile.applies.askWorkflowUnnamed')
            : t('workflows.triggers.guided.profile.applies.askWorkflow', { profile });
        case 'trigger': return profile === undefined ? t('workflows.triggers.guided.profile.applies.askTriggerUnnamed')
            : t('workflows.triggers.guided.profile.applies.askTrigger', { profile });
    }
}
