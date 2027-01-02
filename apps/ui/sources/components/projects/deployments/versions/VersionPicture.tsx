import * as React from 'react';
import { View, type LayoutChangeEvent } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { SafeExpoImage } from '@/components/ui/media/SafeExpoImage';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';

import { t } from '@/text';

import type { DeploymentVersionChoiceView } from './deploymentVersionViews';
import { useDeploymentVersionPicture } from './useDeploymentVersionPicture';
import { hasPicturePlace, pictureBinding, type VersionPictureBinding } from './versionPictureBinding';
import { versionValueWords } from './versionWords';

const PICTURE_RATIO = 320 / 236;
/** Words need less height than a page. */
const WORDS_RATIO = 320 / 180;
const LARGEST_WORDS_PX = 52;
/** In a small tile a sentence stays a sentence; only a number stands large. */
const TILE_WORDS = 0.1;
/** A name in the code says little: it never takes a picture's room. */
const CODE_HEIGHT_PX = 96;

/** A page nobody has photographed and a name in the code say themselves in a small tile; other words and numbers fill theirs. */
const isTile = ({ value }: Pick<DeploymentVersionChoiceView, 'value'>) => value.kind === 'page' || value.kind === 'branch' || (value.kind === 'text' && value.text === '');

/** Beside each other all versions stand in one proportion: a page's as soon as one is pictured or they are of different kinds. */
export function versionsStandAsPages(choices: readonly DeploymentVersionChoiceView[]): boolean {
    return choices.some(hasPicturePlace) || (choices.some(isTile) && !choices.every(isTile));
}

/** The size at which a short value fills its card: a number large, a sentence as a headline. */
function wordSize(text: string, widthPx: number, heightPx: number): number {
    const longest = Math.max(...text.split(/\s+/).map((word) => [...word].length), 1);
    const letters = [...text].length;
    const byWord = widthPx * 0.8 / (longest * 0.62);
    const byArea = Math.sqrt(widthPx * heightPx * 0.6 / (letters * 0.75));
    return Math.round(Math.max(9, Math.min(byWord, byArea, widthPx * 0.3, LARGEST_WORDS_PX)));
}

/** The first line's distance from the top, where something lies on the lower edge. */
const FOOTED_TOP_PX = 12;
const LINE_HEIGHT = 1.18;

/** How wide a word is, in its own size: letters of Chinese or Japanese stand in full squares. */
const wordEms = (word: string) => [...word].reduce((sum, letter) => sum + (letter >= '\u2e80' ? 1 : 0.56), 0);

/** The lines a text takes at this size, broken between words, and inside one that is wider than its line. */
function lineCount(text: string, size: number, widthPx: number): number {
    const line = widthPx / size;
    let lines = 1, used = 0;
    for (const word of text.split(/\s+/)) {
        const ems = wordEms(word);
        if (used > 0 && used + 0.3 + ems > line) { lines += 1; used = 0; }
        used += (used > 0 ? 0.3 : 0) + ems;
        while (used > line) { lines += 1; used -= line; }
    }
    return lines;
}

/** The largest size up to `most` at which all lines end above what lies on the lower edge. */
function sizeAbove(text: string, most: number, widthPx: number, roomPx: number): number {
    let size = most;
    while (size > 9 && lineCount(text, size, widthPx) * Math.round(size * LINE_HEIGHT) > roomPx) size -= 1;
    return size;
}

/**
 * One version as it is known: its real picture, or the text or number itself, or the name it has in the code.
 * A page nobody has photographed yet says its name, also one whose name in the code is only an ID.
 * Nothing is drawn that somebody could take for a screenshot.
 */
export const VersionPicture = React.memo(function VersionPicture({ version, heightPx, page = false, letter, footPx = 0, tone, testID }: Readonly<{
    version: Pick<DeploymentVersionChoiceView, 'value'> & Partial<Pick<DeploymentVersionChoiceView, 'name' | 'original' | 'codeIsId'>> & VersionPictureBinding & Readonly<{ picture: Readonly<{ uri: string }> | null }>;
    /** A picture in a strip of its own height; otherwise it stands in its own proportions. */
    heightPx?: number;
    /** Every version in a page's proportions, also words, where pictures lie on each other or stand in rows. */
    page?: boolean;
    /** Its letter, for a version that has neither a picture nor words. */
    letter?: string;
    /** Room at its lower edge for what lies on it: words stand above that. */
    footPx?: number;
    /** A tile of its own colour, for a value that stands alone as its picture. */
    tone?: Readonly<{ paper: string; ink: string }>;
    testID?: string;
}>) {
    const [width, setWidth] = React.useState(0);
    const onLayout = React.useCallback((event: LayoutChangeEvent) => setWidth(Math.round(event.nativeEvent.layout.width)), []);
    const onScreen = React.useRef<View>(null);
    const capture = useDeploymentVersionPicture(version, onScreen);
    // Words and numbers need no picture, so nobody watches where they are.
    const target = version[pictureBinding] ? onScreen : undefined;
    const { value } = version;
    const picture = version.picture ?? capture.picture;
    // Its place stands before the picture comes, and stays while it is looked at when none could be taken.
    const [place, setPlace] = React.useState(capture.coming);
    if (capture.coming && !place) setPlace(true);
    const height = heightPx === undefined ? null : { height: heightPx, maxHeight: heightPx, aspectRatio: undefined };
    if (picture) {
        return (
            <View ref={target} testID={testID} style={[styles.frame, height]}>
                {/* A page is known by its top and where its lines begin. */}
                <SafeExpoImage source={{ uri: picture.uri }} style={styles.image} contentFit="cover" contentPosition="top left" />
                <View style={styles.edge} pointerEvents="none" />
            </View>
        );
    }
    // Beside changed pages, today's page is kept without any words.
    const wordless = value.kind === 'text' && value.text === '';
    const named = value.kind === 'page' || version.codeIsId === true && value.kind === 'branch';
    const unseen = named || wordless, code = value.kind === 'branch' && !named, small = isTile(version);
    const words = wordless ? version.original ? t('visitorVersions.original') : version.name || letter || t('visitorVersions.newOne')
        : named && version.name || versionValueWords(version);
    const free = wordSize(words, width || 320, heightPx ?? (width || 320) / (page || place ? PICTURE_RATIO : WORDS_RATIO));
    // Before its width is known nothing is drawn.
    const room = width > 0 && heightPx !== undefined && footPx > 0 ? heightPx - footPx - FOOTED_TOP_PX : null;
    const fits = room === null ? free : sizeAbove(words, free, width * 0.86, room);
    const size = small ? Math.min(16, Math.max(10, width / 18)) : tone && value.kind === 'text' ? Math.min(fits, Math.round(width * TILE_WORDS)) : fits;
    const lineHeight = Math.round(size * LINE_HEIGHT), most = small ? 2 : 5;
    return (
        <View ref={target} testID={testID} style={[styles.frame, styles.plain, small ? styles.small : null, page || place ? styles.page : null, tone ? { backgroundColor: tone.paper } : null, height]} onLayout={onLayout}>
            <View style={[styles.center, footPx > 0 ? { paddingTop: FOOTED_TOP_PX, paddingBottom: footPx } : null]}>
                {width === 0 ? null : (
                    <Text style={[code ? styles.codeWords : unseen ? styles.unseenWords : styles.words, { fontSize: size, lineHeight, letterSpacing: small ? 0 : -size * 0.025 }, tone ? { color: tone.ink } : null]}
                        numberOfLines={room === null ? most : Math.max(1, Math.min(most, Math.floor(room / lineHeight)))} disableUiFontScaling>{words}</Text>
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
    small: { maxHeight: CODE_HEIGHT_PX, aspectRatio: undefined, height: CODE_HEIGHT_PX, backgroundColor: theme.colors.surface.inset },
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
    unseenWords: { ...Typography.default('semiBold'), color: theme.colors.text.secondary, textAlign: 'center' },
    codeWords: { ...Typography.mono(), color: theme.colors.text.secondary, textAlign: 'center' },
}));
