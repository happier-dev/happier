import * as React from 'react';
import { EXTERNAL_RESTRICTED_APPROVAL_PROFILE_V1, getBuiltInApprovalProfileV1, resolveWorkflowApprovalProfileSelectionV1 } from '@happier-dev/protocol/actions/approvalProfiles';

import { ApprovalProfileSelect } from '@/components/approvals/ApprovalProfileSelect';
import { formatTriggerApprovalOutcome } from '@/components/approvals/approvalProfileOutcome';
import { useTriggerApprovalHost } from '@/components/workflows/triggers/triggerApprovalHost';
import { useApprovalProfiles } from '@/hooks/approvals/useApprovalProfiles';
import { t } from '@/text';

import type { PluginEventAutomationComposerModel } from './usePluginEventAutomationComposer';

/** A stored profile to read by id; Account settings and the built-in ones need no read. */
const readableId = (id: string | null | undefined) => id == null || getBuiltInApprovalProfileV1(id) ? undefined : id;

/** The approval profile of a trigger that something outside fires (an Event, a webhook, a pull request), and what it means for its runs. */
export function EventSourceApprovalProfile({ scope, value, onChange, testID }: NonNullable<PluginEventAutomationComposerModel['approvalProfileChoice']>
    & Readonly<{ testID?: string }>) {
    const { workflow, triggerSet, writesIntoExistingSession } = useTriggerApprovalHost();
    const outside = { workflow, triggerSet, sourceKind: 'external_event' as const };
    const applied = resolveWorkflowApprovalProfileSelectionV1({ ...outside, trigger: value });
    // Asked without this trigger's choice, only a choice that wins over it can still answer.
    const { from } = resolveWorkflowApprovalProfileSelectionV1(outside);
    const overridden = from === 'workflow' || from === 'trigger' ? from : null;
    const appliedId = readableId(applied.profileId);
    const alsoNamed = React.useMemo(() => appliedId === undefined ? [] : [appliedId], [appliedId]);
    const source = useApprovalProfiles(readableId(value), scope, { demand: false, alsoNamed });
    const displayProfiles = React.useMemo(() => [EXTERNAL_RESTRICTED_APPROVAL_PROFILE_V1, ...source.displayProfiles], [source.displayProfiles]);
    const winner = overridden === null ? undefined : applied.profileId === null ? t('workflows.triggers.guided.profile.applies.yourSettings')
        : displayProfiles.find((profile) => profile.id === applied.profileId)?.name;
    const outcome = overridden === null ? formatTriggerApprovalOutcome(applied.profileId, displayProfiles)
        : winner === undefined ? undefined
            : overridden === 'workflow' ? t('workflows.triggers.guided.profile.applies.runsFollowWorkflowInstead', { profile: winner })
                : t('workflows.triggers.guided.profile.applies.runsFollowTriggersInstead', { profile: winner });
    // A step's own Session keeps its settings unless the workflow or the step chose a profile.
    const keepsSession = writesIntoExistingSession && overridden !== 'workflow'
        ? t('workflows.triggers.guided.profile.applies.triggerKeepsSession') : undefined;
    return <ApprovalProfileSelect
        mode="session"
        testID={testID ?? 'automation-event-approval-profile'}
        // The runtime's decision for this choice, said in place of the field's general description.
        description={[outcome, keepsSession].filter((line) => line !== undefined).join(' ') || undefined}
        value={value}
        unsetLabel={t('workflows.triggers.guided.profile.applies.notChosen')}
        onChange={onChange}
        source={{ ...source, displayProfiles }}
    />;
}
