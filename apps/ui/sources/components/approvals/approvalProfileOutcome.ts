import type { ApprovalProfileV1 } from '@happier-dev/protocol/actions/approvalProfiles';
import { isExternalRestrictedApprovalProfileIdV1 } from '@happier-dev/protocol/actions/approvalProfiles';

import { t } from '@/text';

type NamedProfiles = readonly Pick<ApprovalProfileV1, 'id' | 'name'>[];

/**
 * What an outside trigger's approval profile means for the runs it starts. `profileId` is the profile that applies
 * (the Protocol decides it), not the stored choice. A profile that can't be named yet says nothing.
 */
export function formatTriggerApprovalOutcome(profileId: string | null | undefined, profiles: NamedProfiles): string | undefined {
    if (profileId === undefined) return undefined;
    if (profileId === null) return t('workflows.triggers.guided.profile.applies.runsFollowSettings');
    if (isExternalRestrictedApprovalProfileIdV1(profileId)) return t('workflows.triggers.guided.profile.applies.runsAsk');
    const profile = profiles.find(row => row.id === profileId);
    return profile && t('workflows.triggers.guided.profile.applies.runsFollowProfile', { profile: profile.name });
}
