import { type ApprovalProfileV1 } from '@happier-dev/protocol/actions/approvalProfiles';
import type { ApprovalExecutionOriginV1 } from '@happier-dev/protocol/approvals/approvalRequestV1';
import type { AutomationRunCause } from '@happier-dev/protocol/automations/automationRunCause';

import { t } from '@/text';
import { builtInApprovalProfileTitle } from '@/components/approvals/builtInApprovalProfileTitle';

/** Pull request triggers watch GitHub; a brand name is the same in every language. */
const PULL_REQUEST_SOURCE_NAME = 'GitHub';

/**
 * Why a Workflow's request asks, in the words the person set it with. The Run records its own reason
 * (`approvalProfileSource`); without it this says nothing, and it never works one out.
 * `pluginName` is what the Event's plugin goes by, never its id. A profile without a readable name goes unnamed.
 */
export function formatWorkflowApprovalReason(input: Readonly<{
    origin: Pick<ApprovalExecutionOriginV1, 'approvalProfileId' | 'approvalProfileSource'>;
    cause: AutomationRunCause | undefined;
    profiles: readonly Pick<ApprovalProfileV1, 'id' | 'name'>[];
    pluginName?: string | null;
}>): string | null {
    const { approvalProfileSource: source, approvalProfileId } = input.origin;
    if (source === undefined) return null;
    if (source === 'outside_start') {
        const { cause } = input;
        if (cause?.kind === 'conversation') return cause.triggerId === undefined
            ? t('workflows.triggers.guided.profile.applies.askOutsideChannel')
            : t('workflows.triggers.guided.profile.applies.askOutside', { source: PULL_REQUEST_SOURCE_NAME });
        if (cause?.kind === 'trigger' && cause.triggerKind === 'sessionLifecycle' && cause.evidence.event === 'sessionPrUpdated')
            return t('workflows.triggers.guided.profile.applies.askOutsidePullRequestUpdate');
        return input.pluginName ? t('workflows.triggers.guided.profile.applies.askOutside', { source: input.pluginName })
            : t('workflows.triggers.guided.profile.applies.askOutsideUnnamed');
    }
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
