import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';

import type { InboxSharedCause } from '@/activity/presentation/inboxSharedCauses';
import type { InboxItemFocus } from '@/components/inbox/inboxItemFocus';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { useSessionListRowSelector } from '@/sync/store/hooks';
import { t } from '@/text';

import { readInboxSessionTitle } from '../sessionAttention/inboxSessionPrivacy';

type Affected = InboxSharedCause['affected'][number] & Readonly<{
    /** Why its part of the repair was refused, said under its title. */
    refusal?: string;
}>;

const STANDINGS = {
    waiting: 'waiting', resumed: 'resumed', stopped: 'stopped', needs_you: 'needsYou', unknown: 'noUpdate',
} as const satisfies Record<Affected['standing'], string>;

/** Under a shared cause: each Session it holds up with what that Session does now, then the repair where it has its own line. */
export function InboxCauseSessions(props: Readonly<{
    sessions: readonly Affected[];
    onOpen: (focus: InboxItemFocus) => void;
    repair?: React.ReactNode;
}>) {
    return (
        <View style={styles.sessions}>
            {props.sessions.map(session => <CauseSession key={session.itemKey} session={session} onOpen={props.onOpen} />)}
            {props.repair ? <View style={styles.repair}>{props.repair}</View> : null}
        </View>
    );
}

function CauseSession({ session, onOpen }: Readonly<{ session: Affected; onOpen: (focus: InboxItemFocus) => void }>) {
    const title = useSessionListRowSelector(session.titleSource?.serverId ?? session.address.serverId, session.titleSource?.sessionId ?? session.address.id,
        row => row ? readInboxSessionTitle(row, session.address.serverId) : null) ?? t('session.untitled');
    const standing = t(`inbox.work.sharedCause.${STANDINGS[session.standing]}`);
    return (
        <HappierPressable testID={`inbox.cause.worker.${session.address.id}`} accessibilityRole="button"
            accessibilityLabel={[title, standing, session.refusal].filter(Boolean).join(', ')}
            onPress={() => onOpen(session.address)}
            style={({ hovered, pressed }) => [styles.session, (hovered || pressed) && styles.sessionHovered]}>
            <View style={styles.text}>
                <Text numberOfLines={1} style={styles.title}>{title}</Text>
                {session.refusal ? <Text style={styles.standing}>{session.refusal}</Text> : null}
            </View>
            <Text style={[styles.standing, session.standing === 'needs_you' && styles.standingAttention]}>{standing}</Text>
        </HappierPressable>
    );
}

const styles = StyleSheet.create((theme) => ({
    sessions: { alignSelf: 'stretch', marginHorizontal: -theme.space.s8 },
    repair: { alignSelf: 'flex-start', paddingHorizontal: theme.space.s8, paddingTop: theme.space.s8 },
    session: {
        flexDirection: 'row',
        alignItems: 'baseline',
        gap: theme.space.s12,
        minHeight: 32,
        paddingHorizontal: theme.space.s8,
        paddingVertical: theme.space.s6,
        borderRadius: 6,
    },
    sessionHovered: { backgroundColor: theme.colors.surface.inset },
    text: { flex: 1, minWidth: 0 },
    title: { ...Typography.variant('body'), color: theme.colors.text.primary },
    standing: { ...Typography.variant('meta'), color: theme.colors.text.secondary },
    standingAttention: { color: theme.colors.state.attention.foreground },
}));
