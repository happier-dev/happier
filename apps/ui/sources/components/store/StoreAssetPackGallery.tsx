import * as React from 'react';
import { Platform, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { decodeBase64 } from '@/encryption/base64';
import type { RegistryAssetPackPayloadV1 } from '@happier-dev/protocol/registries';

import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { MediaPicture } from '@/components/ui/media/MediaPicture';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';

const PICTURE = { width: 72, height: 72 };
/** Two rows on a page and four on a phone; a longer pack mounts the rest when asked. */
const FIRST_ITEMS = 12;
const sharedUtf8Decoder = new TextDecoder();

/** What a pack holds, seen at once: every picture with the name people search it by (expressions lab, pack listing). */
export function StoreAssetPackGallery({ pack }: Readonly<{ pack: RegistryAssetPackPayloadV1 }>) {
    const [all, setAll] = React.useState(false);
    const items = all ? pack.items : pack.items.slice(0, FIRST_ITEMS);
    return <View style={styles.gallery} testID="store.asset.gallery">
        <View style={styles.grid}>{items.map(asset => <PackItem key={asset.id} asset={asset} />)}</View>
        {items.length < pack.items.length ? <TextLinkButton label={t('memoryContext.memory.showAll', { count: pack.items.length })}
            onPress={() => setAll(true)} testID="store.asset.gallery.showAll" /> : null}
    </View>;
}

const PackItem = React.memo(function PackItem({ asset }: Readonly<{ asset: RegistryAssetPackPayloadV1['items'][number] }>) {
    return <View style={styles.item}>
        <StorePackPicture asset={asset} size={PICTURE} accessibilityLabel={asset.label} testID="store.asset.gallery.picture" />
        <Text variant="meta" numberOfLines={1} style={styles.label} accessible={false} aria-hidden>{asset.label}</Text>
    </View>;
});

export function StorePackPicture({ asset, size, accessibilityLabel, testID }: Readonly<{
    asset: RegistryAssetPackPayloadV1['items'][number];
    size: typeof PICTURE;
    accessibilityLabel?: string;
    testID: string;
}>) {
    const svg = asset.mediaType === 'image/svg+xml';
    const svgText = React.useMemo(() => svg && Platform.OS !== 'web'
        ? sharedUtf8Decoder.decode(decodeBase64(asset.contentBase64)) : null, [asset.contentBase64, svg]);
    return <MediaPicture kind={svg ? 'svg' : 'image'} fit="contain" size={size}
        uri={`data:${asset.mediaType};base64,${asset.contentBase64}`} svgText={svgText}
        accessibilityLabel={accessibilityLabel} testID={testID} />;
}

const styles = StyleSheet.create(theme => ({
    gallery: { gap: theme.space.s16, padding: theme.space.s16, borderRadius: theme.borderRadius.lg,
        backgroundColor: theme.colors.surface.inset },
    grid: { flexDirection: 'row', flexWrap: 'wrap', columnGap: theme.space.s12, rowGap: theme.space.s16 },
    // Three across on a phone, down to a 360 px screen; as many as fit on a page.
    item: { width: '30%', maxWidth: 96, alignItems: 'center', gap: theme.space.s6 },
    label: { alignSelf: 'stretch', textAlign: 'center', color: theme.colors.text.secondary },
}));
