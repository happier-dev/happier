import * as React from 'react';
import { PAGE_LIST_METRICS } from '@/components/ui/lists/pageListMetrics';
import type { TeamMembershipV1 } from '@happier-dev/protocol/teams';
import { List } from '@happier-dev/plugin-ui/components';

import { Avatar } from '@/components/ui/avatar/Avatar';
import { Item } from '@/components/ui/lists/Item';
import { StatusPill } from '@/components/ui/status/StatusPill';
import { resolveAccountDisplayName } from '@/sync/domains/account/formatAccountDisplayName';
import { t } from '@/text';
import { formatCalendarDate } from '@/utils/datetime/cachedIntlFormatters';

import type { TeamSectionContext } from '../teamSectionContext';
import { TeamLeaveAction } from './TeamLeaveAction';
import { teamMemberRowSubtitle } from './teamMemberPresentation';


/** One person on a Team: the Members roster and the People page draw the same row. */
export const TeamMemberRow = React.memo(function TeamMemberRow(props: Readonly<{
    membership: TeamMembershipV1;
    viewerAccountId: string;
    /** Invalidate the memoized row when the App language changes. */
    language: string;
    leaveContext?: TeamSectionContext;
    selectable?: boolean;
    onOpen: (membershipId: string) => void;
}>) {
    const { membership, leaveContext } = props;
    const person = resolveAccountDisplayName({ profile: membership.account, accountId: membership.accountId, viewerAccountId: props.viewerAccountId });
    const subtitle = teamMemberRowSubtitle(membership, person, t('teams.members.joined', {
        when: formatCalendarDate(membership.joinedAt),
    }));
    const avatar = <Avatar id={membership.accountId} size={PAGE_LIST_METRICS.rowIdentityMarkPx} imageUrl={membership.account.avatarUrl} supporter={membership.account.supporter === true} />;
    const accessory = membership.status === 'suspended' || leaveContext ? <>
        {membership.status === 'suspended' ? <StatusPill testID={`team-members-status:${membership.id}`}
            variant="warning" label={t('teams.status.suspended')} labelVariant="phrase" /> : null}
        {leaveContext ? <TeamLeaveAction context={leaveContext} presentation="button" testID={`team-members-leave:${membership.id}`} /> : null}
    </> : undefined;
    if (props.selectable) return <List.Item testID={`team-members-row:${membership.id}`} title={person.name}
        subtitle={subtitle} icon={avatar} accessory={accessory} accessoryOutsidePressable={leaveContext !== undefined}
        onPress={() => props.onOpen(membership.id)} showChevron />;
    return (
        <Item
            testID={`team-members-row:${membership.id}`}
            title={person.name}
            subtitle={subtitle}
            leftElement={avatar}
            accessoryLayout="adaptive"
            rightElementOutsidePressable={leaveContext !== undefined}
            rightElement={accessory}
            onPress={() => props.onOpen(membership.id)}
        />
    );
});
