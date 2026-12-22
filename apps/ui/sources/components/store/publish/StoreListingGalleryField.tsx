import * as React from 'react';
import { View } from 'react-native';
import { File } from 'expo-file-system';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierField } from '@happier-dev/plugin-ui/presentation';
import { CommunityIndexGalleryMediaV1Schema, resolveCommunityIndexGalleryCoverV1, type CommunityIndexGalleryMediaV1 } from '@happier-dev/protocol/registries';

import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { SafeExpoImage } from '@/components/ui/media/SafeExpoImage';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';
import { nativePickImages } from '@/utils/files/nativePickImages';

import { appendStoreGalleryUploads, storeGalleryImageUri, storeGalleryUpload, type StoreListingGallery } from './storeListingGallery';

export function StoreListingGalleryField(props: Readonly<{
  gallery: StoreListingGallery;
  disabled: boolean;
  /** A row that already names the gallery (My listings' Gallery row) draws it without the field's own label. */
  unlabelled?: boolean;
  storedImageUrl?: (key: string) => string | undefined;
  onChange: (update: (gallery: StoreListingGallery) => StoreListingGallery) => void;
}>) {
  const { theme } = useUnistyles();
  const pluginTheme = usePluginUiTheme(theme);
  const [pickFailed, setPickFailed] = React.useState(false);
  const { disabled, gallery, onChange, storedImageUrl } = props;
  const cover = resolveCommunityIndexGalleryCoverV1(gallery.cover, gallery.items[0]?.key);

  async function addImages() {
    setPickFailed(false);
    try {
      const picked = await nativePickImages();
      const uploads: CommunityIndexGalleryMediaV1[] = [];
      for (const image of picked) {
        const mediaType = CommunityIndexGalleryMediaV1Schema.shape.mediaType.safeParse(image.kind === 'web' ? image.file.type : image.mimeType);
        if (!mediaType.success) {
          setPickFailed(true);
          continue;
        }
        const bytes = image.kind === 'web' ? new Uint8Array(await image.file.arrayBuffer()) : await new File(image.uri).bytes();
        if (bytes.length > 0) uploads.push(storeGalleryUpload(bytes, mediaType.data));
        else setPickFailed(true);
      }
      if (uploads.length) onChange(current => appendStoreGalleryUploads(current, uploads));
    } catch {
      setPickFailed(true);
    }
  }

  function moveEarlier(key: string) {
    onChange(current => {
      const index = current.items.findIndex(item => item.key === key);
      if (index < 1) return current;
      const items = [...current.items];
      [items[index - 1], items[index]] = [items[index]!, items[index - 1]!];
      return { ...current, items };
    });
  }

  const content = (
    <>
      <View style={styles.gallery}>
        {gallery.items.map((item, index) => {
          const uri = storeGalleryImageUri(item, storedImageUrl);
          const coverImage = cover === item.key;
          return (
            <View key={item.key} style={styles.frame}>
              {uri ? <SafeExpoImage source={{ uri }} style={styles.image} contentFit="contain" testID={`store.gallery.image.${item.key}`} /> : null}
              {coverImage ? <Text style={styles.caption}>{t('capabilities.store.community.publish.coverLabel')}</Text> : null}
              {disabled ? null : (
                <View style={styles.actions}>
                  {coverImage ? null : <RoundButton size="mini" display="secondary" title={t('capabilities.store.community.publish.makeCover')} testID={`store.gallery.cover.${item.key}`} onPress={() => onChange(current => ({ ...current, cover: item.key }))} />}
                  {index === 0 ? null : <RoundButton size="mini" display="secondary" title={t('capabilities.store.community.publish.moveImageEarlier')} testID={`store.gallery.move-earlier.${item.key}`} onPress={() => moveEarlier(item.key)} />}
                  <RoundButton size="mini" display="secondary" title={t('common.remove')} testID={`store.gallery.remove.${item.key}`} onPress={() => onChange(current => ({
                    cover: current.cover === item.key ? null : current.cover,
                    items: current.items.filter(candidate => candidate.key !== item.key),
                  }))} />
                </View>
              )}
            </View>
          );
        })}
      </View>
      {disabled ? null : <RoundButton size="small" display="secondary" title={t('capabilities.store.community.publish.addImages')} testID="store.gallery.add" action={addImages} />}
      {pickFailed ? <Text accessibilityLiveRegion="polite" style={styles.error}>{t('capabilities.store.community.publish.imagePickFailed')}</Text> : null}
    </>
  );
  // The field's own spacing between the images and Add images, without its label.
  if (props.unlabelled) return <View style={{ gap: pluginTheme.spacing.xsmall }}>{content}</View>;
  return (
    <HappierField label={t('capabilities.store.community.publish.galleryLabel')} theme={pluginTheme}>
      {content}
    </HappierField>
  );
}

const styles = StyleSheet.create(theme => ({
  gallery: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
  frame: { flexBasis: 184, flexGrow: 1, maxWidth: 280, gap: 4 },
  image: { width: '100%', aspectRatio: 16 / 10, borderRadius: 6, backgroundColor: theme.colors.surface.elevated },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 4 },
  caption: { color: theme.colors.text.secondary },
  error: { color: theme.colors.text.secondary },
}));
