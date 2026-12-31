import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { SURFACE_CARD_RADIUS_PX } from '@/components/ui/cards/surfaceCardMetrics';
import { useDeviceType } from '@/utils/platform/responsive';

/** How far the frame hangs past the thread on each side, so that what it holds stands under the faces. */
const HANG_PX = { wide: 14, phone: 6 } as const;

/** What waits in the thread for this person's yes and nobody else sees yet: dashed, half in the page. */
export function DiscussionDraftFrame(props: Readonly<{
    testID: string;
    /** What a Discussion's thread insets its text by: what the frame holds starts at the faces. Left out inside another card. */
    outset?: number;
    head: React.ReactNode;
    children: React.ReactNode;
}>) {
    const phone = useDeviceType() === 'phone';
    const hang = phone ? HANG_PX.phone : HANG_PX.wide;
    return <View testID={props.testID} style={[styles.frame, phone ? styles.framePhone : null,
        props.outset === undefined ? null : { marginLeft: -(props.outset + hang), marginRight: -hang }]}>
        <View pointerEvents="none" style={styles.ground} />
        <View style={styles.head}>{props.head}</View>
        {props.children}
    </View>;
}

const styles = StyleSheet.create((theme) => ({
    frame: { gap: theme.space.s10, marginTop: theme.space.s12, paddingVertical: theme.space.s12, paddingHorizontal: theme.space.s14, borderRadius: SURFACE_CARD_RADIUS_PX + theme.space.s4,
        borderWidth: 1.5, borderStyle: 'dashed', borderColor: theme.colors.border.default },
    framePhone: { paddingHorizontal: theme.space.s10 },
    // Half in the page: lighter than an inset, so what the frame holds leads.
    ground: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, borderRadius: SURFACE_CARD_RADIUS_PX + theme.space.s2,
        backgroundColor: theme.colors.surface.inset, opacity: 0.6 },
    head: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8 },
}));
