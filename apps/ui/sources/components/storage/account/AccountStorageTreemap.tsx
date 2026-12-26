import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import {
  CompositionStrip,
  happierPageTextMetrics,
  Treemap,
  type CompositionSegment,
  type HappierChartPart,
} from '@happier-dev/plugin-ui/presentation';
import { formatAppDataBytes } from '@/utils/datetime/formatAppDataBytes';
import { readHappierVisibleLayoutWidth } from '@happier-dev/plugin-ui/presentation/pageMetrics';
import { STORAGE_TREEMAP_MIN_NODE_PX } from '@happier-dev/protocol/storage/storageV1';

import { useMotionPreferences } from '@/components/instrument/motion/useMotionPreferences';
import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { useStorageKindMarks, type StorageKindMark } from '@/components/storage/storageKindMarks';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';

import type { AccountStorageItem, AccountStorageKindId } from './accountStorageModel';

export const ACCOUNT_STORAGE_MAP_HEIGHT = 280;

const KIND_LEGEND_ORDER: readonly AccountStorageKindId[] = [
  'artifacts', 'artifactOldVersions', 'discussionAttachments', 'accountPets', 'pluginCollections', 'pluginArtifacts',
  'profilePictures', 'avatars', 'teamLogos',
];
const MAP_LEGEND_APPEARANCE = { legend: 'compact', textStyle: happierPageTextMetrics('meta') } as const;

const formatBytes = (bytes: number) => formatAppDataBytes(bytes, { kind: 'storage' });

/** The same page of items as a treemap (Machines' Map): area is stored size; a tile opens its item. */
export function AccountStorageTreemap(
  props: Readonly<{
    items: readonly AccountStorageItem[];
    onOpen: (item: AccountStorageItem) => void;
    itemTitle: (item: AccountStorageItem) => string;
    kindSegment: (id: AccountStorageKindId, mark: StorageKindMark, label: string, value: number | null) => CompositionSegment;
  }>,
) {
  const { theme } = useUnistyles();
  const pluginTheme = usePluginUiTheme(theme);
  const motion = useMotionPreferences();
  const marks = useStorageKindMarks();
  const [width, setWidth] = React.useState(0);
  const [pointed, setPointed] = React.useState<string | null>(null);
  const { itemTitle, kindSegment } = props;
  // Each tile takes its kind's mark from the owner the Account bar and its legend use.
  const parts = React.useMemo(
    (): HappierChartPart[] =>
      props.items.flatMap((item) =>
        item.bytes === undefined || item.bytes <= 0
          ? []
          : [
              {
                key: item.key,
                label: itemTitle(item),
                value: item.bytes,
                valueLabel: item.pluginCollectionName?.qualifier
                  ? `${formatBytes(item.bytes)} · ${item.pluginCollectionName.qualifier}`
                  : formatBytes(item.bytes),
                tone: 'accent' as const,
                color: marks[item.kind].color,
                ...(marks[item.kind].hatched ? { hatched: true } : {}),
              },
            ],
      ),
    [itemTitle, marks, props.items],
  );
  // The key names the kinds the tiles show, in the Account legend's order and marks; names only, the tiles say sizes.
  const legend = React.useMemo((): CompositionSegment[] => {
    const shown = new Set(props.items.map((item) => item.kind));
    return KIND_LEGEND_ORDER.filter((kind) => shown.has(kind)).map((kind) =>
      kindSegment(kind, marks[kind], t(`artifacts.browser.storageView.kinds.shortNames.${kind}`), null));
  }, [kindSegment, marks, props.items]);
  const itemsRef = React.useRef(props.items);
  itemsRef.current = props.items;
  const onOpen = props.onOpen;
  const open = React.useCallback(
    (key: string) => {
      const item = itemsRef.current.find((entry) => entry.key === key);
      if (item) onOpen(item);
    },
    [onOpen],
  );
  return (
    <View testID="storage:map" style={stylesheet.map}>
      {/* Measured inside the padding, so the tiles stop at the sheet's inner edge. */}
      <View onLayout={(event) => {
        const visible = readHappierVisibleLayoutWidth(event.nativeEvent.layout.width);
        if (visible !== null) setWidth(Math.round(visible));
      }}>
      {width > 0 ? (
        <Treemap
          theme={pluginTheme}
          accentColor={marks.artifacts.color}
          items={parts}
          width={width}
          height={ACCOUNT_STORAGE_MAP_HEIGHT}
          minNodePx={STORAGE_TREEMAP_MIN_NODE_PX}
          accessibilityLabel={t('artifacts.browser.storageView.items.mapLabel')}
          smallerLabel={(count) =>
            t('artifacts.browser.storageView.items.smaller', {
              count: String(count),
            })
          }
          pointedKey={pointed}
          onPointAt={setPointed}
          onOpen={open}
          reducedMotion={motion.reduceMotion}
        />
      ) : (
        <View style={{ height: ACCOUNT_STORAGE_MAP_HEIGHT }} />
      )}
      </View>
      <View style={stylesheet.mapKey}>
        <View style={stylesheet.mapLegend}>
          <CompositionStrip theme={pluginTheme} label={t('artifacts.browser.storageView.items.mapLabel')} total={null}
            segments={legend} variant="legend" unknownLabel="" appearance={MAP_LEGEND_APPEARANCE} />
        </View>
        <Text style={stylesheet.mapHint}>
          {t('artifacts.browser.storageView.items.mapHint')}
        </Text>
      </View>
    </View>
  );
}

const stylesheet = StyleSheet.create((theme) => ({
  // The map, then its key, over the table in the same sheet; a hairline parts the key from the table's header.
  map: {
    gap: theme.space.s8,
    paddingTop: theme.space.s12,
    paddingHorizontal: theme.space.s12,
    paddingBottom: theme.space.s10,
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.border.subtle,
  },
  mapKey: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: theme.space.s12,
  },
  mapLegend: {
    flexGrow: 1,
    flexShrink: 1,
  },
  mapHint: {
    ...Typography.default(),
    ...happierPageTextMetrics('meta'),
    color: theme.colors.text.secondary,
    textAlign: 'right',
  },
}));
