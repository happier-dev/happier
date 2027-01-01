import * as React from 'react';
import { EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID, getBuiltInApprovalProfileV1 } from '@happier-dev/protocol/actions/approvalProfiles';

import { builtInApprovalProfileTitle } from '@/components/approvals/builtInApprovalProfileTitle';
import { SegmentedChoiceItem } from '@/components/ui/lists/SegmentedChoiceItem';
import { useTriggerApprovalHost } from '@/components/workflows/triggers/triggerApprovalHost';
import { useApprovalProfiles } from '@/hooks/approvals/useApprovalProfiles';
import { t } from '@/text';

import type { PluginEventAutomationComposerModel } from './usePluginEventAutomationComposer';

/** A stored profile to read by id; Account settings and the built-in ones need no read. */
const readableId = (id: string | null | undefined) => id == null || getBuiltInApprovalProfileV1(id) ? undefined : id;

export function readEventSourceApprovalChoice(profileId: string | null | undefined): 'run' | 'ask' | null {
    return profileId === null ? 'run' : profileId === EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID ? 'ask' : null;
}

/**
 * How the runs of one trigger start. Where strangers can write to its source the person chooses once, with nothing
 * preselected, and what they choose holds. A profile chosen before is named until they pick one of the two.
 */
export function EventSourceApprovalProfile({ scope, value, strangersCanWrite, onChange, testID, presentation }: NonNullable<PluginEventAutomationComposerModel['approvalProfileChoice']>
    & Readonly<{ testID?: string; presentation?: 'item' | 'flow' }>) {
    const { applied, existing, existingStepProfileIds } = useTriggerApprovalHost(value);
    const overridden = applied.from === 'workflow' ? 'workflow' : applied.from === 'trigger' && applied.profileId !== value ? 'trigger' : null;
    const appliedId = readableId(applied.profileId);
    const existingId = readableId(existing?.profileId);
    const alsoNamed = React.useMemo(() => [...new Set([appliedId, existingId, ...existingStepProfileIds.map(readableId)].filter(id => id !== undefined))],
        [appliedId, existingId, existingStepProfileIds]);
    const source = useApprovalProfiles(readableId(value), scope, { demand: false, alsoNamed });
    const profileName = (id: string | null | undefined) => id === null ? t('workflows.triggers.guided.profile.applies.yourSettings')
        : builtInApprovalProfileTitle(id) ?? source.displayProfiles.find((profile) => profile.id === id)?.name;
    const name = profileName(applied.profileId);
    const outcome = name === undefined ? undefined
        : overridden === 'workflow' ? t('workflows.triggers.guided.profile.applies.runsFollowWorkflowInstead', { profile: name })
            : overridden === 'trigger' ? t('workflows.triggers.guided.profile.applies.runsFollowTriggersInstead', { profile: name })
                : applied.profileId == null || applied.profileId === EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID
                    ? undefined : t('workflows.triggers.guided.profile.applies.runsFollowProfile', { profile: name });
    const existingName = existing?.from === 'workflow' && applied.from !== 'workflow' ? profileName(existing.profileId) : undefined;
    const keptProfiles = [
        existingName === undefined ? undefined : t('workflows.triggers.guided.profile.applies.fromWorkflow', { profile: existingName }),
        ...existingStepProfileIds.map(profileName),
    ].filter((line) => line !== undefined);
    const keptProfilesNotice = keptProfiles.length === 0 ? undefined
        : [t('workflows.conversation.existingSession'), ...keptProfiles].join(' · ');
    const existingSessionNotice = existing?.from === 'trigger' && value != null
            ? existing.profileId === EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID
                ? t('workflows.triggers.guided.profile.applies.triggerAsksExistingSession')
                : t('workflows.triggers.guided.profile.applies.triggerKeepsSession')
            : undefined;
    const prefix = testID ?? 'automation-event-approval-profile';
    return <SegmentedChoiceItem<'run' | 'ask'>
        testID={prefix}
        testIDPrefix={prefix}
        presentation={presentation}
        title={t('workflows.triggers.guided.profile.stranger.title')}
        subtitle={[strangersCanWrite ? t('workflows.triggers.guided.profile.stranger.reaches') : undefined, outcome, existingSessionNotice, keptProfilesNotice]
            .filter((line) => line !== undefined).join(' ') || undefined}
        value={readEventSourceApprovalChoice(value)}
        onChange={(choice) => onChange(choice === 'run' ? null : EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID)}
        options={[
            { id: 'run', label: t('workflows.triggers.guided.profile.stranger.run') },
            { id: 'ask', label: t('workflows.triggers.guided.profile.stranger.ask') },
        ]}
    />;
}
