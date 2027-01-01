import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { Icon } from '@/components/ui/icons/Icon';
import { SafeExpoImage } from '@/components/ui/media/SafeExpoImage';
import { MiddleEllipsisText } from '@/components/ui/text/MiddleEllipsisText';

/** What a page's picture is cut to: the page from its top left corner, where its name stands. */
const PAGE_PICTURE_RATIO = 320 / 236;

/** A page of the site: its real picture where there is one, otherwise its address. Nothing in it can be taken for a picture of the page. */
export const PagePicture = React.memo(function PagePicture({ address, picture, size = 'tile', active = false }: Readonly<{
    /** The site and the path, as somebody reads it. */
    address: string;
    /** Null while it is on its way: its place stands already, so nothing moves when it comes. */
    picture: string | null | undefined;
    /** `large`: the one page this is about. */
    size?: 'tile' | 'large';
    /** The pointer is on it. */
    active?: boolean;
}>) {
    const { theme } = useUnistyles();
    const frame = [styles.frame, size === 'large' ? styles.large : null, active ? styles.active : null];
    if (picture) return <View style={frame}><SafeExpoImage source={{ uri: picture }} style={styles.image} contentFit="cover" contentPosition="top left" accessibilityIgnoresInvertColors /></View>;
    return (
        <View style={[frame, styles.address, picture === null ? styles.waiting : null]}>
            <Icon name="globe" size={22} color={theme.colors.text.secondary} />
            <View style={styles.addressWords}><MiddleEllipsisText variant="body" emphasis="semiBold" style={styles.words} value={address} /></View>
        </View>
    );
});

const styles = StyleSheet.create((theme) => ({
    frame: { width: '100%', borderRadius: 10, borderWidth: 1, borderColor: theme.colors.border.default, overflow: 'hidden', backgroundColor: theme.colors.surface.inset },
    large: { borderRadius: 14, boxShadow: '0 10px 34px rgba(40, 25, 10, 0.13)' },
    active: { boxShadow: `0 0 0 3px ${theme.colors.surface.selected}` },
    image: { width: '100%', aspectRatio: PAGE_PICTURE_RATIO },
    address: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: theme.space.s10, height: 150, paddingHorizontal: theme.space.s16 },
    waiting: { height: undefined, aspectRatio: PAGE_PICTURE_RATIO },
    addressWords: { flexShrink: 1, minWidth: 0 },
    words: { color: theme.colors.text.secondary },
}));
