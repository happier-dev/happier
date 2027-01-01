import * as React from 'react';
import { Image, View, type LayoutChangeEvent } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';

import { focusRingStyle } from '@/components/ui/interactions/interactionFeedback';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';
import { asSentence } from '@/utils/text/asSentence';

import { tryItVerdictInk } from './tryItVerdict';

/** Lab `qm-res`. */
const PICTURE_WIDTH = { small: 104, smallNarrow: 96, bigNarrow: 128 } as const;
const PICTURE_SHAPE = 1.6;
const COLUMNS = 3;
const NARROW_WIDTH = 560;
const ROW_PADDING = 8;

/** How a feature looks: what the tester saw of it, else its page in the app's map; `worksWhen` stands where there is no picture. */
export type TryItFeatureFace = Readonly<{ uri?: string; worksWhen?: string }>;
/** What the app's map has of the chosen features, by their id. */
export type TryItFeaturePages = ReadonlyMap<string, TryItFeatureFace>;

export type TryItFeatureCard = Readonly<{
  id: string;
  title: string;
  /** Why it was chosen. */
  reason: string;
  /** How far the tester got; absent while nobody can say it yet. */
  came?: 'reached' | 'not_checked' | 'not_reached';
  /** Why it wasn't checked, or wasn't reached. */
  cause?: string;
  /** Null while its picture is still being read. */
  face?: TryItFeatureFace | null;
}>;

/** The words behind a reason: a feature a person added has none of its own. */
export function describeTryItFeatureReason(reason: string): string {
  return reason === 'added_by_person' ? t('reviewWalkthrough.start.tryIt.featureAddedByPerson') : reason;
}

const CAME_KEYS = {
  reached: 'reviewWalkthrough.detail.tryIt.featureReached',
  not_checked: 'reviewWalkthrough.detail.tryIt.featureNotChecked',
  not_reached: 'reviewWalkthrough.detail.tryIt.featureNotReached',
} as const satisfies Record<NonNullable<TryItFeatureCard['came']>, string>;

/**
 * The features a round was sent through (lab `qm-res`): large while there is nothing else to look at, small over the
 * recording. Pressing one goes to it; one that was never reached has nowhere to go and is no button.
 */
export const ReviewTryItFeatures = React.memo(function ReviewTryItFeatures(props: Readonly<{
  features: readonly TryItFeatureCard[]; size: 'small' | 'big'; currentId?: string; onOpen?: (id: string) => void;
}>) {
  const { currentId, features, onOpen, size } = props;
  const phone = useDeviceType() === 'phone';
  const [width, setWidth] = React.useState(0);
  const measure = React.useCallback((event: LayoutChangeEvent) => setWidth(Math.round(event.nativeEvent.layout.width)), []);
  const narrow = width > 0 ? width < NARROW_WIDTH : phone;
  const big = size === 'big';
  const columns = narrow ? 1 : features.length > COLUMNS && big ? 4 : features.length === 4 ? 2 : COLUMNS;
  const rows = Array.from({ length: Math.ceil(features.length / columns) }, (_, row) => features.slice(row * columns, (row + 1) * columns));
  // Without a single picture to show, a column of empty ones would only look unfinished.
  const pictured = features.some(feature => feature.face !== undefined);
  return <View testID="review-try-it:features" onLayout={measure} style={[styles.rows, big ? narrow ? styles.rowsBigNarrow : styles.rowsBig : narrow ? styles.rowsSmallNarrow : styles.rowsSmall]}>
    {rows.map(row => <View key={row[0]!.id} style={[styles.row, big ? styles.rowBig : styles.rowSmall]}>
      {row.map(feature => <FeatureCard key={feature.id} feature={feature} big={big} narrow={narrow} pictured={pictured} current={feature.id === currentId} onOpen={onOpen} />)}
      {Array.from({ length: columns - row.length }, (_, index) => <View key={`empty:${index}`} style={styles.cell} />)}
    </View>)}
  </View>;
});

const FeatureCard = React.memo(function FeatureCard(props: Readonly<{
  feature: TryItFeatureCard; big: boolean; narrow: boolean; pictured: boolean; current: boolean; onOpen?: (id: string) => void;
}>) {
  const { big, current, feature, narrow, onOpen } = props;
  const { theme } = useUnistyles();
  const beside = narrow || !big;
  const testID = `review-try-it:feature:${feature.id}`;
  const reason = describeTryItFeatureReason(feature.reason);
  const layout = [styles.cell, beside ? styles.beside : null, big ? null : styles.small];
  const children = <>
    {props.pictured ? <FeaturePicture face={feature.face ?? null} width={beside ? narrow ? big ? PICTURE_WIDTH.bigNarrow : PICTURE_WIDTH.smallNarrow : PICTURE_WIDTH.small : null}
      small={!big} dimmed={feature.came === 'not_reached'} /> : null}
    <View style={beside ? styles.words : props.pictured ? styles.wordsUnder : null}>
      <Text variant="label" emphasis="medium" style={styles.title}>{feature.title}</Text>
      {feature.came ? <Text variant="body" testID={`${testID}:came`} style={[styles.quiet, feature.came === 'reached' ? null : tryItVerdictInk('could_not_do')]}>{t(CAME_KEYS[feature.came])}</Text> : null}
      <Text variant="meta" style={styles.quiet}>{feature.cause ? `${asSentence(reason)} ${asSentence(feature.cause)}` : reason}</Text>
    </View>
  </>;
  if (!onOpen || feature.came === 'not_reached') return <View testID={testID} style={layout}>{children}</View>;
  return <HappierPressable testID={testID} current={current ? true : undefined} onPress={() => onOpen(feature.id)}
    style={state => [layout, current ? styles.current : state.hovered || state.pressed ? styles.hovered : null, focusRingStyle({ focused: state.focused, color: theme.colors.border.focus })]}>
    {children}
  </HappierPressable>;
});

/** Lab `qm-p`, `qm-wd`. The name beside it says what it shows. */
export function FeaturePicture(props: Readonly<{ face: TryItFeatureFace | null; width: number | null; small: boolean; dimmed: boolean;
  /** Words of the small size in a frame of the large shape. */ words?: 'small' }>) {
  const { face, small, width } = props;
  const smallWords = small || props.words === 'small';
  return <View style={[styles.picture, small ? styles.pictureSmall : null, width === null ? null : { width, flexShrink: 0 }, props.dimmed ? styles.dimmed : null]}>
    <View style={[StyleSheet.absoluteFill, styles.wash]} />
    {face?.uri ? <Image source={{ uri: face.uri }} style={StyleSheet.absoluteFill} resizeMode="cover" accessible={false} />
      : face?.worksWhen ? <View style={styles.worksWhenFrame}><Text variant={smallWords ? 'meta' : 'title'} emphasis="medium" numberOfLines={smallWords ? 3 : 5} style={[styles.worksWhen, smallWords ? styles.worksWhenSmall : null]}>{face.worksWhen}</Text></View> : null}
    <View style={[StyleSheet.absoluteFill, styles.edge, small ? styles.pictureSmall : null]} />
  </View>;
}

const styles = StyleSheet.create(theme => ({
  rows: { alignSelf: 'stretch' },
  rowsBig: { gap: 21 },
  rowsBigNarrow: { gap: 18 },
  // A pressable row's own padding stands outside the words' edge.
  rowsSmall: { gap: 10, marginHorizontal: -ROW_PADDING },
  rowsSmallNarrow: { gap: theme.space.s2, marginHorizontal: -ROW_PADDING },
  row: { flexDirection: 'row', alignItems: 'stretch' },
  rowBig: { gap: 21 },
  rowSmall: { gap: 10 },
  cell: { flex: 1, minWidth: 0 },
  beside: { flexDirection: 'row', alignItems: 'flex-start', gap: theme.space.s12 },
  small: { padding: ROW_PADDING, borderRadius: theme.borderRadius.lg },
  current: { backgroundColor: theme.colors.surface.selected },
  hovered: { backgroundColor: theme.colors.surface.hover },
  words: { flex: 1, minWidth: 0 },
  wordsUnder: { marginTop: 9 },
  title: { color: theme.colors.text.primary },
  quiet: { color: theme.colors.text.secondary, marginTop: 1 },
  picture: { aspectRatio: PICTURE_SHAPE, borderRadius: theme.borderRadius.lg, overflow: 'hidden', justifyContent: 'flex-end' },
  pictureSmall: { borderRadius: theme.borderRadius.md },
  dimmed: { opacity: 0.5 },
  wash: { backgroundColor: theme.colors.text.primary, opacity: 0.035 },
  edge: { borderWidth: 1, borderRadius: theme.borderRadius.lg, borderColor: theme.colors.text.primary, opacity: 0.1 },
  // The frame carries the padding: on the clamped words themselves the line after the last would show in it.
  worksWhenFrame: { padding: '8%' },
  worksWhen: { color: theme.colors.text.primary },
  worksWhenSmall: { lineHeight: 15 },
}));
