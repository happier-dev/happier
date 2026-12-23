import * as React from 'react';
import { Platform, View } from 'react-native';
import { File } from 'expo-file-system';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { useHappierPrecisePrimaryPointer } from '@happier-dev/plugin-ui/environment';
import { HappierField } from '@happier-dev/plugin-ui/presentation';
import { CommunityIndexGalleryMediaV1Schema, resolveCommunityIndexGalleryCoverV1, type CommunityIndexGalleryMediaV1 } from '@happier-dev/protocol/registries';

import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { SelectionTiles, type SelectionTile } from '@/components/ui/forms/SelectionTiles';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { PageHeaderMenu } from '@/components/ui/layout/PageHeaderEntityParts';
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
  const precisePointer = useHappierPrecisePrimaryPointer(Platform.OS);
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

  function remove(key: string) {
    onChange(current => ({
      cover: current.cover === key ? null : current.cover,
      items: current.items.filter(candidate => candidate.key !== key),
    }));
  }

  // The shared picture-tile grid (lab share-publish-draft): two up, the cover chosen by its ring and named on its
  // picture, each image's rarer operations in its "…", and Add images as the grid's last, dashed tile.
  const options: SelectionTile<string>[] = gallery.items.map((item, index) => {
    const uri = storeGalleryImageUri(item, storedImageUrl);
    return {
      id: item.key,
      title: t('capabilities.store.community.publish.galleryImageTitle', { index: index + 1 }),
      ...(cover === item.key ? { previewBadge: t('capabilities.store.community.publish.coverLabel') } : {}),
      preview: uri ? <SafeExpoImage source={{ uri }} style={styles.image} contentFit="contain" testID={`store.gallery.image.${item.key}`} /> : null,
      testID: `store.gallery.tile.${item.key}`,
    };
  });
  if (!disabled) {
    options.push({
      id: ADD_TILE_ID,
      title: t('capabilities.store.community.publish.addImages'),
      testID: 'store.gallery.add',
      action: () => { void addImages(); },
      preview: (
        <View style={styles.addTile}>
          <View style={styles.addMark}><Icon name="plus" size={ICON_SIZE.sm} color={theme.colors.text.secondary} /></View>
          <Text variant="body" emphasis="medium">{t('capabilities.store.community.publish.addImages')}</Text>
          <Text variant="meta" style={[styles.secondary, styles.addHint]}>{t('capabilities.store.community.publish.addImagesHint')}</Text>
        </View>
      ),
    });
  }

  const content = (
    <>
      <View style={styles.grid}>
        <SelectionTiles
          variant="visual"
          tileSizing="fill"
          maximumColumns={2}
          minimumTileWidth={140}
          previewAspectRatio={3 / 2}
          labels="hidden"
          accessibilityLabel={t('capabilities.store.community.publish.galleryLabel')}
          value={cover ?? null}
          onChange={(next) => {
            // Read-only (My listings before Edit, or while publishing) the pictures stay at full ink and keep the cover.
            if (next && !disabled) onChange(current => ({ ...current, cover: next }));
          }}
          options={options}
          renderOptionAccessory={({ option, revealed }) => {
            const index = gallery.items.findIndex(item => item.key === option.id);
            if (disabled || index < 0) return null;
            // Under a precise pointer the "…" comes with hover or focus and keeps its place; touch always shows it.
            return (
              <View style={revealed || !precisePointer ? null : styles.quietMenu}><PageHeaderMenu
                testID={`store.gallery.menu.${option.id}`}
                accessibilityLabel={t('common.moreActionsFor', { title: option.title })}
                actions={[
                  ...(index === 0 ? [] : [{ id: 'move-earlier', testID: `store.gallery.move-earlier.${option.id}`, title: t('capabilities.store.community.publish.moveImageEarlier'), onSelect: () => moveEarlier(option.id) }]),
                  { id: 'remove', testID: `store.gallery.remove.${option.id}`, title: t('common.remove'), destructive: true, onSelect: () => remove(option.id) },
                ]}
              /></View>
            );
          }}
        />
      </View>
      {pickFailed ? <Text accessibilityLiveRegion="polite" style={styles.secondary}>{t('capabilities.store.community.publish.imagePickFailed')}</Text> : null}
    </>
  );
  // The field's own spacing between the images and the pick failure, without its label.
  if (props.unlabelled) return <View style={{ gap: pluginTheme.spacing.xsmall }}>{content}</View>;
  return (
    <HappierField label={t('capabilities.store.community.publish.galleryLabel')} theme={pluginTheme}>
      {content}
    </HappierField>
  );
}

const ADD_TILE_ID = 'store.gallery.add';

const styles = StyleSheet.create(theme => ({
  // Two tiles stay thumbnails on My listings' wide column.
  grid: { maxWidth: 570 },
  image: { width: '100%', height: '100%' },
  addTile: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: theme.space.s2, paddingHorizontal: theme.space.s8 },
  addHint: { textAlign: 'center' },
  quietMenu: { opacity: 0 },
  addMark: { width: 28, height: 28, borderRadius: 14, alignItems: 'center', justifyContent: 'center', backgroundColor: theme.colors.surface.elevated },
  secondary: { color: theme.colors.text.secondary },
}));
