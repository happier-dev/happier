import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';
import { joinList } from '@/utils/text/joinList';

import type { DiscussionCrewInvitation } from './projectDiscussionCrewInvitations';

function describeWhoAnswers(members: DiscussionCrewInvitation['members']): string {
    const answering = members.filter(member => member.answers).map(member => member.name);
    const reading = members.filter(member => !member.answers).map(member => member.name);
    if (members.length > 1 && reading.length === 0) return t('session.collaboration.discussion.controls.crewAllAnswer');
    if (members.length > 1 && answering.length === 0) return t('session.collaboration.discussion.controls.crewAllRead');
    return `${[
        ...(answering.length > 0 ? [t('session.collaboration.discussion.controls.crewTheseAnswer', { names: joinList(answering), count: answering.length })] : []),
        ...(reading.length > 0 ? [t('session.collaboration.discussion.controls.crewTheseRead', { names: joinList(reading), count: reading.length })] : []),
    ].join('; ')}.`;
}

/** Who brought agents in, that none of them started, and which of them answer (Discussions lab, step 4). It says how they stand now. */
export function DiscussionCrewInvitationLine(props: Readonly<{
    invitation: DiscussionCrewInvitation;
    /** Null when the reader invited them. */
    inviterName: string | null;
    /** Only the inviter knows which Crew they came from. */
    crew?: Readonly<{ name: string; mark: () => React.ReactNode }>;
}>) {
    const { invitation, inviterName, crew } = props;
    const { theme } = useUnistyles();
    const count = invitation.members.length;
    const invited = inviterName !== null ? t('session.collaboration.discussion.controls.crewInvitedBy', { person: inviterName, count })
        : crew ? t('session.collaboration.discussion.controls.crewYouInvited', { crew: crew.name, count })
        : t('session.collaboration.discussion.controls.crewYouInvitedAgents', { count });
    const waiting = invitation.pendingCount === 0 ? null
        : invitation.pendingCount === count && count > 1 ? t('session.collaboration.discussion.controls.crewNoneStarted')
        : t('session.collaboration.discussion.controls.crewSomeNotStarted', { count: invitation.pendingCount });
    return <View testID={`session-discussion-crew-invited-${invitation.id}`} style={styles.line}>
        <View style={styles.mark}>{crew ? crew.mark() : <Icon name="user-plus" size={ICON_SIZE.xs} color={theme.colors.text.secondary} />}</View>
        <Text variant="meta" style={styles.text}>{invited}{' '}
            {waiting ? <><Text variant="meta" emphasis="semiBold">{waiting}</Text>{' '}</> : null}
            {describeWhoAnswers(invitation.members)}</Text>
    </View>;
}

const styles = StyleSheet.create(theme => ({
    line: { flexDirection: 'row', alignItems: 'flex-start', gap: theme.space.s6 },
    mark: { paddingTop: 2 },
    text: { flex: 1, minWidth: 0, color: theme.colors.text.secondary },
}));
