import * as React from 'react';
import { Platform, ScrollView, View, type StyleProp, type ViewStyle } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import type { CommunityIndexGalleryMediaV1 } from '@happier-dev/protocol/registries';
import { HAPPIER_FOCUS_RING_V1, HappierPressable, isHappierFocusVisible, type HappierFocusable } from '@happier-dev/plugin-ui/presentation';

import { StoredImagePicture } from '@/components/ui/media/StoredImagePicture';
import { useMediaStage } from '@/components/ui/media/stage/useMediaStage';
import { useHorizontalScrollEdgeMask } from '@/components/ui/scroll/useHorizontalScrollEdgeMask';
import { storeListingGalleryImageUrl } from '@/sync/api/communityIndex/apiCommunityIndexPublisher';
import { t } from '@/text';

import { storeGalleryImageUri } from './publish/storeListingGallery';

type Address = Readonly<{ key: string; uri: string | null | undefined }>;
type Picture = Readonly<{ key: string; uri: string; title: string; originRef: React.RefObject<HappierFocusable | null> }>;

/** The Index states no picture sizes, so every frame is the publisher's own 3:2 tile and nothing moves while they load. */
const FRAME_ASPECT_RATIO = 3 / 2;
/** On a 360 px phone the next picture's edge still shows. */
const TILE_WIDTH_PX = 300;
const TILE_GAP_PX = 12;
/** The row scrolls, so it clips: it reaches out by the keyboard ring's extent and pads its pictures back in place. */
const RING_ROOM_PX = HAPPIER_FOCUS_RING_V1.widthPx + HAPPIER_FOCUS_RING_V1.gapPx;

/** The publisher's pictures on a live Store listing, from their public addresses. */
export const StoreListingGallery = React.memo(function StoreListingGallery(props: Readonly<{
    index: Parameters<typeof storeListingGalleryImageUrl>[0];
    slug: string;
    galleryKeys: readonly string[];
    style?: StyleProp<ViewStyle>;
}>) {
    const { index, slug, galleryKeys } = props;
    const addresses = React.useMemo(() => galleryKeys.map(key => ({ key, uri: storeListingGalleryImageUrl(index, slug, key) })),
        [index, slug, galleryKeys]);
    return <ListingPictures addresses={addresses} style={props.style} />;
});

/** The same pictures from an admitted read that carries their bytes: a restricted listing's have no public address. */
export const StoreListingMediaGallery = React.memo(function StoreListingMediaGallery({ media }: Readonly<{
    media: readonly CommunityIndexGalleryMediaV1[];
}>) {
    const addresses = React.useMemo(() => media.map(upload => ({ key: upload.key, uri: storeGalleryImageUri({ key: upload.key, upload }) })), [media]);
    return <ListingPictures addresses={addresses} />;
});

/**
 * In the publisher's order: one row that settles on a picture's start, or the one picture large. A press opens all of
 * them in the Media stage. A picture that can't load takes no room.
 */
function ListingPictures(props: Readonly<{ addresses: readonly Address[]; style?: StyleProp<ViewStyle> }>) {
    const { addresses } = props;
    const stage = useMediaStage();
    const [failed, setFailed] = React.useState<ReadonlySet<string>>(() => new Set());
    const pictures = React.useMemo(() => addresses.flatMap(({ key, uri }, index): Picture[] => {
        return uri ? [{ key, uri, title: t('capabilities.store.community.publish.galleryImageTitle', { index: index + 1 }),
            originRef: React.createRef<HappierFocusable>() }] : [];
    }), [addresses]);
    const shown = pictures.filter(picture => !failed.has(picture.key));
    if (shown.length === 0) return null;

    const tiles = shown.map((picture, index) => <GalleryTile key={picture.key} picture={picture} large={shown.length === 1}
        onOpen={() => stage.open(shown.map(({ title, uri, originRef }) => ({
            kind: 'image', title, source: { enabled: true, source: { kind: 'uri', uri } }, originRef })), index)}
        onFailed={() => setFailed(current => new Set(current).add(picture.key))} />);
    return <View style={props.style} testID="store.listing.gallery">
        {shown.length === 1 ? tiles : <GalleryRow>{tiles}</GalleryRow>}
    </View>;
}

function GalleryRow(props: Readonly<{ children: React.ReactNode }>) {
    const mask = useHorizontalScrollEdgeMask({ style: styles.row });
    return mask.wrapScroller(
        <ScrollView testID="store.listing.gallery.row" horizontal showsHorizontalScrollIndicator={false}
            accessibilityLabel={t('capabilities.store.community.publish.galleryLabel')}
            pagingEnabled snapToInterval={TILE_WIDTH_PX + TILE_GAP_PX} snapToAlignment="start" decelerationRate="fast"
            style={mask.scrollerStyle} contentContainerStyle={styles.rowContent}
            onScroll={mask.onScroll} scrollEventThrottle={16}
            onLayout={mask.onViewportLayout} onContentSizeChange={mask.onContentSizeChange}>
            {props.children}
        </ScrollView>,
    );
}

function GalleryTile({ picture, large, onOpen, onFailed }: Readonly<{
    picture: Picture; large: boolean; onOpen: () => void; onFailed: () => void;
}>) {
    // A browser leaves a half-visible control where it is when Tab reaches it; the row brings that picture in whole.
    const revealForKeyboard = (focused: boolean) => {
        if (!focused || Platform.OS !== 'web' || !isHappierFocusVisible()) return;
        const node = picture.originRef.current as unknown as Pick<Element, 'scrollIntoView'> | null;
        node?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    };
    return <HappierPressable testID="store.listing.gallery.picture" accessibilityRole="button" accessibilityLabel={picture.title}
        accessibilityHint={t('files.viewer.viewFullScreen')} onPress={onOpen} onFocusChange={revealForKeyboard}
        controlRef={node => { picture.originRef.current = node; }} style={[styles.tile, large ? styles.large : styles.inRow]}>
        <StoredImagePicture uri={picture.uri} onError={onFailed} testID="store.listing.gallery.image" />
    </HappierPressable>;
}

const styles = StyleSheet.create(theme => ({
    row: { margin: -RING_ROOM_PX, flexGrow: 0,
        ...(Platform.OS === 'web' ? ({ scrollPaddingLeft: RING_ROOM_PX, scrollPaddingRight: RING_ROOM_PX } as object) : null) },
    rowContent: { padding: RING_ROOM_PX, gap: TILE_GAP_PX },
    tile: { aspectRatio: FRAME_ASPECT_RATIO, overflow: 'hidden', borderRadius: theme.borderRadius.lg,
        backgroundColor: theme.colors.surface.inset },
    inRow: { width: TILE_WIDTH_PX },
    large: { width: '100%' },
}));
