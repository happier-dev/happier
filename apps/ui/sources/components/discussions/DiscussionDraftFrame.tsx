import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { SURFACE_CARD_RADIUS_PX } from '@/components/ui/cards/surfaceCardMetrics';

/** What waits in the thread for this person's yes and nobody else sees yet: dashed, half in the page. */
export function DiscussionDraftFrame(props: Readonly<{
    testID: string;
    /** What the thread insets its text by: the frame starts at the faces. */
    outset: number;
    head: React.ReactNode;
    children: React.ReactNode;
}>) {
    return <View testID={props.testID} style={[styles.frame, { marginLeft: -props.outset }]}>
        <View pointerEvents="none" style={styles.ground} />
        <View style={styles.head}>{props.head}</View>
        {props.children}
    </View>;
}

const styles = StyleSheet.create((theme) => ({
    frame: { gap: theme.space.s10, marginTop: theme.space.s12, padding: theme.space.s12, borderRadius: SURFACE_CARD_RADIUS_PX + theme.space.s4,
        borderWidth: 1.5, borderStyle: 'dashed', borderColor: theme.colors.border.default },
    // Half in the page: lighter than an inset, so what the frame holds leads.
    ground: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, borderRadius: SURFACE_CARD_RADIUS_PX + theme.space.s2,
        backgroundColor: theme.colors.surface.inset, opacity: 0.6 },
    head: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8 },
}));
