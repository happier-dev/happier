import * as React from 'react';
import { View, type LayoutChangeEvent } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { SafeExpoImage } from '@/components/ui/media/SafeExpoImage';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';

import type { DeploymentVersionChoiceView } from './deploymentVersionViews';
import { versionValueWords } from './versionWords';

const PICTURE_RATIO = 320 / 236;
/** Words need less height than a page. */
const WORDS_RATIO = 320 / 180;
const LARGEST_WORDS_PX = 52;
/** In a small tile a sentence stays a sentence; only a number stands large. */
const TILE_WORDS = 0.1;
/** A name in the code says little: it never takes a picture's room. */
const CODE_HEIGHT_PX = 96;

/** The size at which a short value fills its card: a number large, a sentence as a headline. */
function wordSize(text: string, widthPx: number, heightPx: number): number {
    const longest = Math.max(...text.split(/\s+/).map((word) => [...word].length), 1);
    const letters = [...text].length;
    const byWord = widthPx * 0.8 / (longest * 0.62);
    const byArea = Math.sqrt(widthPx * heightPx * 0.6 / (letters * 0.75));
    return Math.round(Math.max(9, Math.min(byWord, byArea, widthPx * 0.3, LARGEST_WORDS_PX)));
}

/**
 * One version as it is known: its real picture, or the text or number itself, or the name it has in the code.
 * Nothing is drawn that somebody could take for a screenshot.
 */
export const VersionPicture = React.memo(function VersionPicture({ version, heightPx, page = false, footPx = 0, tone, testID }: Readonly<{
    version: Pick<DeploymentVersionChoiceView, 'value'> & Readonly<{ picture: Readonly<{ uri: string }> | null }>;
    /** A picture in a strip of its own height; otherwise it stands in its own proportions. */
    heightPx?: number;
    /** Every version in a page's proportions, also words, where pictures lie on each other or stand in rows. */
    page?: boolean;
    /** Room at its lower edge for what lies on it: words stand above that. */
    footPx?: number;
    /** A tile of its own colour, for a value that stands alone as its picture. */
    tone?: Readonly<{ paper: string; ink: string }>;
    testID?: string;
}>) {
    const [width, setWidth] = React.useState(0);
    const onLayout = React.useCallback((event: LayoutChangeEvent) => setWidth(Math.round(event.nativeEvent.layout.width)), []);
    const { value, picture } = version;
    const height = heightPx === undefined ? null : { height: heightPx, maxHeight: heightPx, aspectRatio: undefined };
    if (picture) {
        return (
            <View testID={testID} style={[styles.frame, height]}>
                {/* A page is known by its top, however long it is. */}
                <SafeExpoImage source={{ uri: picture.uri }} style={styles.image} contentFit="cover" contentPosition="top" />
                <View style={styles.edge} pointerEvents="none" />
            </View>
        );
    }
    const code = value.kind === 'branch' || value.kind === 'page';
    const words = versionValueWords(value);
    const fits = wordSize(words, width || 320, heightPx ?? (width || 320) / (page ? PICTURE_RATIO : WORDS_RATIO));
    const size = code ? Math.min(16, Math.max(10, width / 18)) : tone && value.kind === 'text' ? Math.min(fits, Math.round(width * TILE_WORDS)) : fits;
    return (
        <View testID={testID} style={[styles.frame, styles.plain, code ? styles.code : null, page ? styles.page : null, tone ? { backgroundColor: tone.paper } : null, height]} onLayout={onLayout}>
            <View style={[styles.center, footPx > 0 ? { paddingBottom: footPx } : null]}>
                {width === 0 ? null : (
                    <Text style={[code ? styles.codeWords : styles.words, { fontSize: size, lineHeight: Math.round(size * 1.18), letterSpacing: code ? 0 : -size * 0.025 }, tone ? { color: tone.ink } : null]}
                        numberOfLines={code ? 2 : 5} disableUiFontScaling>{words}</Text>
                )}
            </View>
            <View style={styles.edge} pointerEvents="none" />
        </View>
    );
});

const styles = StyleSheet.create((theme) => ({
    frame: {
        width: '100%',
        aspectRatio: PICTURE_RATIO,
        borderRadius: theme.borderRadius.lg,
        overflow: 'hidden',
        backgroundColor: theme.colors.edge.cardFill,
    },
    plain: { aspectRatio: WORDS_RATIO },
    code: { maxHeight: CODE_HEIGHT_PX, aspectRatio: undefined, height: CODE_HEIGHT_PX, backgroundColor: theme.colors.surface.inset },
    page: { aspectRatio: PICTURE_RATIO, height: undefined, maxHeight: undefined },
    image: { width: '100%', height: '100%' },
    edge: {
        ...StyleSheet.absoluteFill,
        borderRadius: theme.borderRadius.lg,
        borderWidth: 1,
        borderColor: theme.colors.border.default,
    },
    center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: '7%' },
    words: { ...Typography.default('semiBold'), color: theme.colors.text.primary, textAlign: 'center' },
    codeWords: { ...Typography.mono(), color: theme.colors.text.secondary, textAlign: 'center' },
}));
