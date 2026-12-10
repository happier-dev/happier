import * as React from 'react';
import { Platform, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { decodeBase64 } from '@/encryption/base64';
import type { RegistryAssetPackPayloadV1 } from '@happier-dev/protocol/registries';

import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { MediaPicture } from '@/components/ui/media/MediaPicture';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';

const previewSize = { width: 160, height: 160 };
const sharedUtf8Decoder = new TextDecoder();

export function StoreAssetPackGallery({ pack }: Readonly<{ pack: RegistryAssetPackPayloadV1 }>) {
    const [selected, setSelected] = React.useState(0);
    const index = Math.min(selected, pack.items.length - 1);
    const asset = pack.items[index];
    const svg = asset?.mediaType === 'image/svg+xml';
    const svgText = React.useMemo(() => asset && svg && Platform.OS !== 'web'
        ? sharedUtf8Decoder.decode(decodeBase64(asset.contentBase64)) : null, [asset, svg]);
    if (!asset) return null;

    return <View style={styles.gallery} testID="store.asset.gallery">
        <View style={styles.preview}>
            <MediaPicture key={asset.id} kind={svg ? 'svg' : 'image'} fit="contain" size={previewSize}
                uri={`data:${asset.mediaType};base64,${asset.contentBase64}`} svgText={svgText}
                accessibilityLabel={asset.label} testID="store.asset.gallery.picture" />
        </View>
        <Text variant="meta" accessibilityLiveRegion="polite">{asset.label}</Text>
        {pack.items.length > 1 ? <View style={styles.controls}>
            <TextLinkButton label={t('common.previous')} disabled={index === 0}
                onPress={() => setSelected(index - 1)} testID="store.asset.gallery.previous" />
            <TextLinkButton label={t('common.next')} disabled={index === pack.items.length - 1}
                onPress={() => setSelected(index + 1)} testID="store.asset.gallery.next" />
        </View> : null}
    </View>;
}

const styles = StyleSheet.create(theme => ({
    gallery: { alignItems: 'center', gap: 8 },
    preview: { alignSelf: 'stretch', alignItems: 'center', padding: 16,
        borderRadius: 12, backgroundColor: theme.colors.surface.base },
    controls: { flexDirection: 'row', gap: 16 },
}));
