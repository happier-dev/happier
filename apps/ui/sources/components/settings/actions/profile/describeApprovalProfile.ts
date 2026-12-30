import type { ApprovalProfileV1 } from '@happier-dev/protocol/actions/approvalProfiles';

import { t } from '@/text';
import { joinList } from '@/utils/text/joinList';

const NAMED = 3;

/** "a, b and c", or the first few with how many more there are. */
export function nameApprovalProfileParts(names: readonly string[]): string {
    return names.length > NAMED
        ? t('approvalProfilePage.widenNamesMore', { names: names.slice(0, NAMED).join(', '), count: names.length - NAMED }) : joinList(names);
}

const countNamed = (profile: ApprovalProfileV1) => Object.keys({ ...profile.actions, ...profile.approvalWaivedSurfaces }).length;

/** How much a profile sets, on its own page: "6 Actions", or "4 Actions changed" for one that otherwise follows the Account. */
export function describeApprovalProfileSize(profile: ApprovalProfileV1): string | null {
    const count = countNamed(profile);
    if (profile.unlistedDefault === 'off') return t('apiTokenActions.profileActions', { count });
    return count === 0 ? null : t('workflows.triggers.guided.profile.actionsChanged', { count });
}

/** What a profile holds and which keys use it, where it is chosen (lab r4 `t-chooser`): "6 Actions · Claude and Grok Bot use it". */
export function describeApprovalProfileChoice(profile: ApprovalProfileV1, users: readonly string[] = []): string {
    const count = countNamed(profile);
    return [
        profile.unlistedDefault === 'off' ? t('apiTokenActions.profileActions', { count })
            : count === 0 ? t('workflows.triggers.guided.profile.followsAccount') : t('apiTokenActions.profileChanged', { count }),
        users.length > 0 ? t('apiTokenActions.profileUsedBy', { names: nameApprovalProfileParts(users), count: users.length }) : null,
    ].filter(Boolean).join(' · ');
}

/** A profile in one short line, wherever profiles are listed: how many Actions it names, and what the others do. */
export function describeApprovalProfile(profile: ApprovalProfileV1): string {
    const named = countNamed(profile);
    if (profile.unlistedDefault === 'off') return t('approvalProfilePage.onlyListed', { count: named });
    return named === 0 ? t('workflows.triggers.guided.profile.followsAccount') : t('workflows.triggers.guided.profile.actionsChanged', { count: named });
}
