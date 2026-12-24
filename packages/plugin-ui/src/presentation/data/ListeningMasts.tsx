import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { Circle, G, Line, Path } from 'react-native-svg';

import type { HappierUiTheme } from '../../environment/types.js';
import { HappierDecorativeSvg as Svg } from '../content/DecorativeSvg.js';
import { HappierPressable } from '../interaction/Pressable.js';
import type { HappierLayoutChangeEvent } from '../portableTypes.js';
import { HAPPIER_SCENE_TOWER } from '../state/scenes.js';
import { HappierText } from '../text/Text.js';
import { HAPPIER_DATA_METRICS, useHappierDataTextStyles } from './dataText.js';

/** One running service: its name and address under its mast, and what pressing it does. */
export type ListeningMast = Readonly<{
  key: string;
  name: string;
  /** Where it answers (":5173"), quiet under the name. */
  detail?: string | null;
  /** What pressing the mast does ("Open Storefront in the browser"); also the mast's name without `onPress`. */
  accessibilityLabel: string;
  /** The mast is a button only with this. */
  onPress?: () => void;
  testID?: string;
}>;

export type ListeningMastsProps = Readonly<{
  theme: HappierUiTheme;
  masts: readonly ListeningMast[];
  /** The picture's height, labels included. */
  height: number;
  /** A fixed width; measured from the layout when absent. */
  width?: number;
  /** "2 more" at the top end when the width holds fewer masts than the caller has. */
  moreLabel?: (count: number) => string;
  /** Makes "N more" a button (the list the masts leave out); it receives the first mast left out. */
  onMore?: (firstHidden: ListeningMast) => void;
  /** The lit beacon; the success colour when absent. */
  litColor?: string;
  testID?: string;
}>;

/** The narrowest cell a mast and a short name stand in; past it, the rest fold into "N more". */
const MIN_CELL_PX = 76;
/** The tallest a mast stands, so a tall card keeps masts, not pylons. */
const MAX_MAST_PX = 96;
const BEACON_R = 1.9;

/**
 * Running services as masts on one horizon (Home widgets r5 Local services, the empty scene's tower once per
 * service): each a lit beacon over its name and address, pressable to open it. Every mast stands the same height;
 * the width decides how many stand, and the rest are counted, never squeezed.
 */
export function ListeningMasts(props: ListeningMastsProps) {
  const text = useHappierDataTextStyles(props.theme);
  const [measuredWidth, setMeasuredWidth] = useState<number | null>(null);
  const width = props.width ?? measuredWidth ?? 0;
  const capacity = width > 0 ? Math.max(1, Math.floor(width / (MIN_CELL_PX * text.drawn.scale))) : 0;
  const shown = props.masts.slice(0, capacity);
  const more = props.masts.length - shown.length;
  const nameLine = text.drawn.captionStrong.lineHeight;
  const detailLine = text.drawn.caption.lineHeight;
  const labelBand = HAPPIER_DATA_METRICS.axisGapPx + nameLine + detailLine;
  const base = props.height - labelBand;
  const cell = shown.length > 0 ? width / shown.length : 0;
  const mast = Math.max(0, Math.min(base - HAPPIER_DATA_METRICS.blockGapPx, cell * 0.9, MAX_MAST_PX));
  const scale = mast / HAPPIER_SCENE_TOWER.height;
  const colors = props.theme.colors;
  const stroke = 1.3 / Math.max(scale, 0.01);

  return (
    <View
      testID={props.testID}
      style={{ height: props.height }}
      onLayout={props.width === undefined
        ? (event: HappierLayoutChangeEvent) => setMeasuredWidth(event.nativeEvent.layout.width)
        : undefined}
    >
      {width > 0 && base > 0 ? (
        <Svg width={width} height={props.height} style={StyleSheet.absoluteFill}>
          <Line x1={0} y1={base - 0.5} x2={width} y2={base - 0.5} stroke={colors.border} strokeWidth={1} />
          {shown.map((entry, index) => (
            <G key={entry.key} transform={`translate(${(cell * (index + 0.5)).toFixed(1)} ${base.toFixed(1)}) scale(${scale.toFixed(3)})`}>
              <Path d={`${HAPPIER_SCENE_TOWER.legs}${HAPPIER_SCENE_TOWER.braces}`} fill="none" stroke={colors.text}
                strokeOpacity={0.72} strokeWidth={stroke} strokeLinecap="round" strokeLinejoin="round" />
              <Circle cx={0} cy={HAPPIER_SCENE_TOWER.beaconY} r={BEACON_R} fill={props.litColor ?? colors.success} />
              <Path d={HAPPIER_SCENE_TOWER.waves} fill="none" stroke={colors.text} strokeOpacity={0.34} strokeWidth={stroke}
                strokeLinecap="round" strokeDasharray={`${(0.9).toFixed(1)} ${(2.2).toFixed(1)}`} />
            </G>
          ))}
        </Svg>
      ) : null}
      {shown.map((entry, index) => {
        const label = (
          <View style={{ ...styles.labels, top: base + HAPPIER_DATA_METRICS.axisGapPx }}>
            <HappierText style={text.captionStrong} numberOfLines={1}>{entry.name}</HappierText>
            {entry.detail ? <HappierText style={text.caption} tabularNumbers numberOfLines={1}>{entry.detail}</HappierText> : null}
          </View>
        );
        const place = { left: cell * index, width: cell };
        return entry.onPress ? (
          <HappierPressable key={entry.key} testID={entry.testID} accessibilityRole="button"
            accessibilityLabel={entry.accessibilityLabel} onPress={entry.onPress} style={{ ...styles.cell, ...place }}>
            {label}
          </HappierPressable>
        ) : (
          <View key={entry.key} testID={entry.testID} accessible accessibilityLabel={entry.accessibilityLabel}
            style={{ ...styles.cell, ...place }}>
            {label}
          </View>
        );
      })}
      {more > 0 && props.moreLabel ? (props.onMore ? (
        <HappierPressable testID={props.testID ? `${props.testID}.more` : undefined} accessibilityRole="button"
          accessibilityLabel={props.moreLabel(more)} onPress={() => props.onMore?.(props.masts[shown.length]!)} style={styles.more}>
          <HappierText style={text.caption} tabularNumbers numberOfLines={1}>{props.moreLabel(more)}</HappierText>
        </HappierPressable>
      ) : (
        <HappierText style={{ ...text.caption, ...styles.more }} tabularNumbers numberOfLines={1}>{props.moreLabel(more)}</HappierText>
      )) : null}
    </View>
  );
}

const styles = {
  cell: { position: 'absolute', top: 0, bottom: 0 },
  labels: { position: 'absolute', left: HAPPIER_DATA_METRICS.axisGapPx, right: HAPPIER_DATA_METRICS.axisGapPx, alignItems: 'center' },
  more: { position: 'absolute', top: 0, right: 0 },
} as const;
