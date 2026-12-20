import type { ApprovalProfileV1 } from '@happier-dev/protocol/actions/approvalProfiles';

import { t } from '@/text';

/** A profile in one short line, wherever profiles are listed: how many Actions it names, and what the others do. */
export function describeApprovalProfile(profile: ApprovalProfileV1): string {
    const named = Object.keys({ ...profile.actions, ...profile.approvalWaivedSurfaces }).length;
    if (profile.unlistedDefault === 'off') return t('approvalProfilePage.onlyListed', { count: named });
    return named === 0 ? t('workflows.triggers.guided.profile.followsAccount') : t('workflows.triggers.guided.profile.actionsChanged', { count: named });
}
