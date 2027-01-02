import * as React from 'react';
import { Platform, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { Avatar } from '@/components/ui/avatar/Avatar';
import { AvatarStack } from '@/components/ui/avatar/AvatarStack';
import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
import { t } from '@/text';

import { crowdWalk } from './Crowd';

const FACE_PX = 26, STEP_PX = 24;

/** Who "us" is: the first of them, and how many more where that is known. */
export type FlagUs = Readonly<{ people: readonly Readonly<{ id: string; name: string | null; avatarUrl: string | null }>[]; more: number | null }>;

/** We stand over the visitors on the side we get, and walk over with them; whoever was chosen by name stands beside us. */
export function CrowdFaces({ us, end, gapPx, phone, children }: Readonly<{
    /** Undefined while they are read; null when nobody can say who we are. */
    us: FlagUs | null | undefined;
    /** We have the side at the end. */
    end: boolean;
    /** The room between the two sides. */
    gapPx: number;
    phone: boolean;
    children?: React.ReactNode;
}>) {
    const { theme } = useUnistyles();
    const still = useReducedMotionPreference();
    const more = us?.more ? 1 : 0, marks = us ? us.people.length + more : us === null ? 1 : 0;
    const neutral = (key: string, content: React.ReactNode) => ({ key, content: <View style={styles.neutral}>{content}</View> });
    const entries = us ? [...us.people.map((person) => ({ key: person.id, content: <Avatar id={person.id} imageUrl={person.avatarUrl} size={FACE_PX} /> })),
        ...(us.more ? [neutral('more', <Text variant="meta" emphasis="semiBold" style={styles.more}>{`+${us.more}`}</Text>)] : [])]
        : [neutral('us', <Icon name="users" size={14} color={theme.colors.text.secondary} />)];
    return (
        <View style={[styles.row, { gap: gapPx }, phone ? styles.rowPhone : null]}>
            <View style={styles.half} />
            <View style={[styles.half, styles.chosen, end && marks > 0 ? { paddingLeft: FACE_PX + 4 + (marks - 1) * STEP_PX + 6 } : null]}>{children}</View>
            {marks > 0 ? <View testID={end ? 'visitor-flag.us.new' : 'visitor-flag.us.today'} style={[styles.faces, { left: end ? '50%' : 0, marginLeft: end ? gapPx / 2 - 2 : -2 }, Platform.OS === 'web' && !still ? crowdWalk(0) : null]}>
                <AvatarStack size={FACE_PX} ringColor={theme.colors.surface.inset} entries={entries}
                    accessibilityLabel={us && us.people.some((person) => person.name) ? us.people.flatMap((person) => person.name ?? []).join(', ') : t('visitorVersions.us')} />
            </View> : null}
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    // Directly below the names of the two sides, over the first row of visitors.
    row: { flexDirection: 'row', minHeight: 40, marginTop: -theme.space.s20, marginBottom: -theme.space.s20, paddingBottom: theme.space.s10 },
    rowPhone: { minHeight: 36, marginTop: -theme.space.s10, paddingBottom: theme.space.s6 },
    half: { flex: 1, minWidth: 0 },
    chosen: { flexDirection: 'row', flexWrap: 'wrap', alignContent: 'flex-start', gap: theme.space.s6, paddingTop: theme.space.s4 },
    faces: { position: 'absolute', top: 2 },
    neutral: { width: FACE_PX, height: FACE_PX, borderRadius: FACE_PX / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: theme.colors.surface.base, borderWidth: 1, borderColor: theme.colors.border.default },
    more: { color: theme.colors.text.secondary, fontSize: 10, lineHeight: 12 },
}));
