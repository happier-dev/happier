import * as React from 'react';
import { Image, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import type { AppFeaturePageV1 } from '@happier-dev/protocol/qa/appFeaturePageV1';

import { useFilePreviewSource, type FilePreviewSource } from '@/components/ui/media/useFilePreviewSource';
import { Text } from '@/components/ui/text/Text';

import { APP_FEATURE_COVER_ASPECT_RATIO } from './renderAppFeatureCover';

/** One feature on the screen: its page as it would be written, and where its picture comes from. */
export type AppMapItem = Readonly<{
    page: AppFeaturePageV1;
    picture: FilePreviewSource | null;
    /** Taken while its screen was watched; it stands there until the picture out of the recording is ready. */
    still?: FilePreviewSource | null;
    joined: boolean;
}>;

/** Lab `qmap`: the large tile, half a phone's width, the small one beside the live screen, and the one in a window. */
const RADIUS = { tile: 12, phoneTile: 12, mini: 9, phoneMini: 9, window: 8, phoneWindow: 8 } as const;
/** What fits into the picture's height at each size. */
const LINES = { tile: 5, phoneTile: 3, mini: 4, phoneMini: 3, window: 4, phoneWindow: 3 } as const;
const NO_PICTURE: FilePreviewSource = { kind: 'uri', uri: '' };

const capitalised = (words: string) => words ? words[0]!.toLocaleUpperCase() + words.slice(1) : words;

/** The picture as it goes into the project. One that is replaced stays until the next one is there. */
function usePicture(source: FilePreviewSource | null): string | null {
    const preview = useFilePreviewSource({ enabled: source !== null, source: source ?? NO_PICTURE,
        cacheKey: source?.kind === 'resource' ? source.id : null });
    const last = React.useRef<string | null>(null);
    if (source === null) last.current = null;
    else if (preview.status === 'loaded' && preview.uri) last.current = preview.uri;
    return last.current;
}

/** A feature as its real screen, 16:10 at every size. Without a picture it says what one sees when it works. */
export const AppMapPicture = React.memo(function AppMapPicture(props: Readonly<{
    source: FilePreviewSource | null;
    still?: FilePreviewSource | null;
    /** What stands there without a picture. */
    words?: string;
    size: keyof typeof RADIUS;
    testID?: string;
}>) {
    const { size, source, still, words } = props;
    const picture = usePicture(source);
    const before = usePicture(source ? still ?? null : null);
    const uri = picture ?? before;
    return <View aria-hidden testID={props.testID} style={[styles.frame, { borderRadius: RADIUS[size] }]}>
        {uri ? <Image source={{ uri }} resizeMode="cover" style={styles.fill} testID={props.testID ? `${props.testID}:image` : undefined} />
            : <View style={styles.words}>
                {source === null && words ? <Text variant={size === 'tile' ? 'title' : 'meta'} emphasis="medium" style={styles.ink}
                    numberOfLines={LINES[size]}>{capitalised(words)}</Text> : null}
            </View>}
        <View style={[styles.edge, { borderRadius: RADIUS[size] }]} />
    </View>;
});

const styles = StyleSheet.create(theme => ({
    frame: { width: '100%', aspectRatio: APP_FEATURE_COVER_ASPECT_RATIO, overflow: 'hidden', backgroundColor: theme.colors.surface.base },
    fill: { width: '100%', height: '100%' },
    words: { flex: 1, justifyContent: 'flex-end', padding: '8%', backgroundColor: theme.colors.surface.inset },
    ink: { color: theme.colors.text.primary },
    edge: { ...StyleSheet.absoluteFillObject, borderWidth: StyleSheet.hairlineWidth, borderColor: theme.colors.border.default, pointerEvents: 'none' },
}));
