import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';

import { versionLetter } from './versionWords';

/** "Today" for what visitors get anyway ("Before" once another version was kept), a letter for each other version. */
export const VersionBadge = React.memo(function VersionBadge({ original, index, winner = false, replaced = false, onPicture = false }: Readonly<{ original: boolean; index: number; winner?: boolean; replaced?: boolean; /** It lies on a page's picture, light in either theme. */ onPicture?: boolean }>) {
    return (
        <View style={[styles.badge, original ? styles.today : styles.letter, winner ? (original ? styles.todayWinner : styles.letterWinner) : null, onPicture ? styles.onPicture : null]}>
            <Text variant="meta" emphasis="semiBold" style={onPicture ? styles.onPictureText : original ? styles.todayText : styles.letterText} disableUiFontScaling>
                {original ? t(replaced ? 'visitorVersions.before' : 'visitorVersions.today') : versionLetter(index)}
            </Text>
        </View>
    );
});

const styles = StyleSheet.create((theme) => ({
    badge: { height: 22, minWidth: 22, borderRadius: 7, alignItems: 'center', justifyContent: 'center', flexShrink: 0 },
    today: { paddingHorizontal: theme.space.s6, borderWidth: 1, borderColor: theme.colors.border.default },
    letter: { paddingHorizontal: theme.space.s4, backgroundColor: theme.colors.button.primary.background },
    todayWinner: { borderColor: theme.colors.state.success.foreground },
    letterWinner: { backgroundColor: theme.colors.state.success.foreground },
    onPicture: { height: 20, paddingHorizontal: theme.space.s6, borderWidth: 0, backgroundColor: '#FFFFFF' },
    onPictureText: { color: '#111111' },
    todayText: { color: theme.colors.text.secondary },
    letterText: { color: theme.colors.button.primary.tint },
}));
