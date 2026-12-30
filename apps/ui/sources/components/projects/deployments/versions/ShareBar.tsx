import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

/** How many of 100 visitors get it: a bar, or two dots for people chosen by name. */
export const ShareBar = React.memo(function ShareBar({ share }: Readonly<{ share: number | 'chosen' }>) {
    return (
        <View style={styles.track} aria-hidden importantForAccessibility="no-hide-descendants">
            {share === 'chosen' ? <><View style={styles.dot} /><View style={styles.dot} /></> : <View style={[styles.fill, { width: `${share}%` }]} />}
        </View>
    );
});

const styles = StyleSheet.create((theme) => ({
    track: { width: 108, height: 8, borderRadius: 4, flexDirection: 'row', gap: theme.space.s2, overflow: 'hidden', backgroundColor: theme.colors.switch.track.inactive },
    dot: { width: 8, height: 8, borderRadius: 4, backgroundColor: theme.colors.text.primary },
    fill: { height: 8, borderRadius: 4, backgroundColor: theme.colors.text.primary },
}));
