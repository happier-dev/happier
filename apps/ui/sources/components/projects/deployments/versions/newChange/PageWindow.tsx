import * as React from 'react';
import { Image, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';

import { pathHeadline } from './pageAddress';

/**
 * One page of the site as a small browser window: its real picture where there is one, otherwise its address, large.
 * Nothing in it can be taken for a picture of the page.
 */
export const PageWindow = React.memo(function PageWindow({ host, path, picture, active }: Readonly<{
    host: string | null;
    path: string;
    picture?: string | null;
    active: boolean;
}>) {
    const words = path === '/' && host ? host : pathHeadline(path);
    const letters = [...words].length;
    return (
        <View style={[styles.window, active ? styles.active : null]}>
            <View style={styles.head}>
                <View style={styles.dot} /><View style={styles.dot} /><View style={styles.dot} />
                <View style={styles.address}><Text style={styles.addressWords} numberOfLines={1} disableUiFontScaling>{host ?? path}</Text></View>
            </View>
            <View style={styles.body}>
                {picture ? <Image source={{ uri: picture }} style={styles.image} resizeMode="cover" accessibilityIgnoresInvertColors /> : (
                    <Text style={[styles.words, { fontSize: letters < 9 ? 30 : letters < 18 ? 23 : 17, lineHeight: letters < 9 ? 36 : letters < 18 ? 28 : 22 }]} numberOfLines={3} disableUiFontScaling>{words}</Text>
                )}
            </View>
        </View>
    );
});

const styles = StyleSheet.create((theme) => ({
    window: { width: '100%', borderRadius: theme.borderRadius.lg, borderWidth: 1, borderColor: theme.colors.border.default, overflow: 'hidden', backgroundColor: theme.colors.edge.cardFill },
    active: { borderColor: theme.colors.text.tertiary },
    head: { flexDirection: 'row', alignItems: 'center', gap: 5, height: 28, paddingHorizontal: 10, backgroundColor: theme.colors.surface.inset, borderBottomWidth: 1, borderColor: theme.colors.border.default },
    dot: { width: 7, height: 7, borderRadius: 4, backgroundColor: theme.colors.text.disabled },
    address: { flex: 1, minWidth: 0, marginLeft: 6 },
    addressWords: { ...Typography.default(), fontSize: 11, lineHeight: 15, color: theme.colors.text.secondary },
    body: { aspectRatio: 1.75, alignItems: 'center', justifyContent: 'center', padding: 14 },
    image: { ...StyleSheet.absoluteFill, width: '100%', height: '100%' },
    words: { ...Typography.default('semiBold'), letterSpacing: -0.4, color: theme.colors.text.primary, textAlign: 'center' },
}));
