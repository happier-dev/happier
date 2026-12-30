import * as React from 'react';
import { EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID, getBuiltInApprovalProfileV1, resolveWorkflowApprovalProfileSelectionV1 } from '@happier-dev/protocol/actions/approvalProfiles';

import { builtInApprovalProfileTitle } from '@/components/approvals/builtInApprovalProfileTitle';
import { SegmentedChoiceItem } from '@/components/ui/lists/SegmentedChoiceItem';
import { useTriggerApprovalHost } from '@/components/workflows/triggers/triggerApprovalHost';
import { useApprovalProfiles } from '@/hooks/approvals/useApprovalProfiles';
import { t } from '@/text';

import type { PluginEventAutomationComposerModel } from './usePluginEventAutomationComposer';

/** A stored profile to read by id; Account settings and the built-in ones need no read. */
const readableId = (id: string | null | undefined) => id == null || getBuiltInApprovalProfileV1(id) ? undefined : id;

/**
 * How the runs of one trigger start. Where strangers can write to its source the person chooses once, with nothing
 * preselected, and what they choose holds. A profile chosen before is named until they pick one of the two.
 */
export function EventSourceApprovalProfile({ scope, value, strangersCanWrite, onChange, testID }: NonNullable<PluginEventAutomationComposerModel['approvalProfileChoice']>
    & Readonly<{ testID?: string }>) {
    const { workflow, triggerSet, writesIntoExistingSession } = useTriggerApprovalHost();
    const applied = resolveWorkflowApprovalProfileSelectionV1({ workflow, triggerSet, trigger: value });
    const overridden = applied.from === 'workflow' ? 'workflow' : applied.from === 'trigger' && applied.profileId !== value ? 'trigger' : null;
    const appliedId = readableId(applied.profileId);
    const alsoNamed = React.useMemo(() => appliedId === undefined ? [] : [appliedId], [appliedId]);
    const source = useApprovalProfiles(readableId(value), scope, { demand: false, alsoNamed });
    const name = applied.profileId === null ? t('workflows.triggers.guided.profile.applies.yourSettings')
        : builtInApprovalProfileTitle(applied.profileId) ?? source.displayProfiles.find((profile) => profile.id === applied.profileId)?.name;
    const outcome = name === undefined ? undefined
        : overridden === 'workflow' ? t('workflows.triggers.guided.profile.applies.runsFollowWorkflowInstead', { profile: name })
            : overridden === 'trigger' ? t('workflows.triggers.guided.profile.applies.runsFollowTriggersInstead', { profile: name })
                : applied.profileId == null || applied.profileId === EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID
                    ? undefined : t('workflows.triggers.guided.profile.applies.runsFollowProfile', { profile: name });
    const existingSessionNotice = writesIntoExistingSession && value != null
        && resolveWorkflowApprovalProfileSelectionV1({ workflow, triggerSet, trigger: value, writesIntoExistingSession }).from !== 'workflow'
        ? value === EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID
            ? t('workflows.triggers.guided.profile.applies.triggerAsksExistingSession')
            : t('workflows.triggers.guided.profile.applies.triggerKeepsSession')
        : undefined;
    const prefix = testID ?? 'automation-event-approval-profile';
    return <SegmentedChoiceItem<'run' | 'ask'>
        testID={prefix}
        testIDPrefix={prefix}
        title={t('workflows.triggers.guided.profile.stranger.title')}
        subtitle={[strangersCanWrite ? t('workflows.triggers.guided.profile.stranger.reaches') : undefined, outcome, existingSessionNotice]
            .filter((line) => line !== undefined).join(' ') || undefined}
        value={value === null ? 'run' : value === EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID ? 'ask' : null}
        onChange={(choice) => onChange(choice === 'run' ? null : EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID)}
        options={[
            { id: 'run', label: t('workflows.triggers.guided.profile.stranger.run') },
            { id: 'ask', label: t('workflows.triggers.guided.profile.stranger.ask') },
        ]}
    />;
}
