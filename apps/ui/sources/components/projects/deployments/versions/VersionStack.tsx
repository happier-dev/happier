import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import type { DeploymentVersionChoiceView } from './deploymentVersionViews';
import { VersionPicture } from './VersionPicture';

/** Two versions of one page on top of each other: the one it is about in front, the other pale behind it. */
export const VersionStack = React.memo(function VersionStack({ front, back, small = false }: Readonly<{ front: DeploymentVersionChoiceView; back: DeploymentVersionChoiceView; small?: boolean }>) {
    return (
        <View style={styles.root} pointerEvents="none" importantForAccessibility="no-hide-descendants" aria-hidden>
            <View style={[styles.card, styles.back]}><VersionPicture version={back} page /><View style={styles.pale} /></View>
            <View style={[styles.card, styles.front, small ? styles.frontSmall : null]}><VersionPicture version={front} page /></View>
        </View>
    );
});

const styles = StyleSheet.create((theme) => ({
    root: { width: '100%', aspectRatio: 340 / 222 },
    card: { position: 'absolute', width: '84%' },
    back: { right: 0, top: 0 },
    pale: { ...StyleSheet.absoluteFill, borderRadius: theme.borderRadius.lg, backgroundColor: theme.colors.surface.base, opacity: 0.45 },
    front: { left: 0, bottom: 0, borderRadius: theme.borderRadius.lg, backgroundColor: theme.colors.surface.base, boxShadow: `0 0 0 3px ${theme.colors.surface.base}, 0 8px 26px rgba(40, 25, 10, 0.18)` },
    frontSmall: { boxShadow: `0 0 0 2px ${theme.colors.surface.base}, 0 4px 12px rgba(40, 25, 10, 0.16)` },
}));
