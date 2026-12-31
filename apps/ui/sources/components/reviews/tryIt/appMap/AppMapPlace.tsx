import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';

import type { AppMapWriter } from './appMapWriter';

/** Words with one name in them, the name in the stronger weight. */
export function NamedText(props: Readonly<{ text: string; name: string; testID?: string; style?: React.ComponentProps<typeof Text>['style']; variant?: React.ComponentProps<typeof Text>['variant'] }>) {
    const at = props.name ? props.text.indexOf(props.name) : -1;
    return <Text variant={props.variant ?? 'body'} testID={props.testID} style={[styles.words, props.style]}>
        {at < 0 ? props.text : <>{props.text.slice(0, at)}<Text variant={props.variant ?? 'body'} emphasis="semiBold" style={styles.name}>{props.name}</Text>{props.text.slice(at + props.name.length)}</>}
    </Text>;
}

const WORDS = {
    pictures: { private: 'appMap.picturesPrivate', public: 'appMap.picturesPublic', unknown: 'appMap.picturesUnknown' },
    picture: { private: 'appMap.picturePrivate', public: 'appMap.picturePublic', unknown: 'appMap.pictureUnknown' },
    all: { private: 'appMap.allPrivate', public: 'appMap.allPublic', unknown: 'appMap.allUnknown' },
    pages: { private: 'appMap.pagesPrivate', public: 'appMap.pagesPublic', unknown: 'appMap.pagesUnknown' },
} as const;

/** The repository something goes into, by its name, and who can see it there. */
export function AppMapPlace(props: Readonly<{ writer: Pick<AppMapWriter, 'repository' | 'visibility'>; what: keyof typeof WORDS }>) {
    const { theme } = useUnistyles();
    const { repository, visibility } = props.writer;
    const open = visibility === 'public';
    return <View style={styles.row} testID="app-map:place">
        <View style={styles.icon}><Icon name={open ? 'globe' : props.what === 'pictures' ? 'eye' : 'lock'} size={ICON_SIZE.sm} color={open ? theme.colors.state.attention.foreground : theme.colors.text.secondary} /></View>
        <NamedText text={t(WORDS[props.what][visibility], { repository })} name={repository} style={open ? styles.open : undefined} />
    </View>;
}

const styles = StyleSheet.create(theme => ({
    row: { flexDirection: 'row', gap: theme.space.s10 },
    icon: { paddingTop: 2 },
    words: { flexShrink: 1, color: theme.colors.text.secondary },
    name: { color: theme.colors.text.primary },
    open: { color: theme.colors.state.attention.textForeground },
}));
