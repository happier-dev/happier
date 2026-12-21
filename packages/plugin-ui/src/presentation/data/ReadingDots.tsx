import { useMemo, useState } from 'react';
import { View } from 'react-native';
import { Circle, Line } from 'react-native-svg';

import type { HappierUiTheme } from '../../environment/types.js';
import { HappierDecorativeSvg as Svg } from '../content/DecorativeSvg.js';
import type { HappierLayoutChangeEvent } from '../portableTypes.js';
import { HappierText } from '../text/Text.js';
import { HAPPIER_DATA_METRICS, useHappierDataTextStyles } from './dataText.js';

/** One measured reading: when it was taken, its value, and whether the caller's rule flags it (over a limit). */
export type ReadingDot = Readonly<{ at: number; value: number; flagged?: boolean }>;

export type ReadingDotsProps = Readonly<{
  theme: HappierUiTheme;
  /** What assistive technology reads instead of the dots: the readings in the caller's words. */
  label: string;
  /** Oldest first. */
  readings: readonly ReadingDot[];
  /** The rule the readings are held to, drawn as a dashed line with its label above it. */
  limit?: Readonly<{ value: number; label: string }> | null;
  /** A flagged dot's and the limit's colour; the warning colour when absent. */
  flagColor?: string;
  startLabel: string;
  endLabel: string;
  /** The plot's height (a card's body); the data plot height when absent. */
  plotHeight?: number;
  /**
   * Where the time axis ends (the latest run); the newest reading's time when absent. When the latest runs carried
   * no value, the readings stand short of the end instead of stretching to it.
   */
  until?: number;
  /** A fixed plot width; measured from the layout when absent. */
  width?: number;
  testID?: string;
}>;

const DOT_R = 2.4;
const NEWEST_R = 4.4;

/**
 * Readings over time as dots (Home widgets r5 Check: one dot per run, its value as height), the ones the caller
 * flags in the flag colour, an optional limit as a labelled dashed rule, and the newest reading as the larger dot at
 * the end. The value scale holds every reading and the limit; nothing animates per dot.
 */
export function ReadingDots(props: ReadingDotsProps) {
  const text = useHappierDataTextStyles(props.theme);
  const [measuredWidth, setMeasuredWidth] = useState<number | null>(null);
  const width = props.width ?? measuredWidth ?? 0;
  const height = Math.max(NEWEST_R * 4, props.plotHeight ?? HAPPIER_DATA_METRICS.plotHeightPx);
  const colors = props.theme.colors;
  const flagColor = props.flagColor ?? colors.warning;
  const limitLabelHeight = props.limit ? Number(text.caption.lineHeight ?? 16) : 0;

  const plot = useMemo(() => {
    if (width <= 0 || props.readings.length === 0) return null;
    let min = props.limit?.value ?? Infinity;
    let max = props.limit?.value ?? -Infinity;
    let first = Infinity;
    let last = -Infinity;
    for (const reading of props.readings) {
      min = Math.min(min, reading.value);
      max = Math.max(max, reading.value);
      first = Math.min(first, reading.at);
      last = Math.max(last, reading.at);
    }
    last = Math.max(last, props.until ?? last);
    const span = max - min || 1;
    const top = NEWEST_R + limitLabelHeight;
    const bottom = height - NEWEST_R - 1;
    const y = (value: number) => bottom - ((value - min) / span) * (bottom - top);
    const left = NEWEST_R;
    const right = width - NEWEST_R;
    const x = (at: number) => (last === first ? right : left + ((at - first) / (last - first)) * (right - left));
    const newest = props.readings.length - 1;
    return {
      dots: props.readings.map((reading, index) => ({
        key: `${reading.at}:${index}`, cx: x(reading.at), cy: y(reading.value),
        r: index === newest ? NEWEST_R : DOT_R, flagged: reading.flagged === true, newest: index === newest,
      })),
      limitY: props.limit ? y(props.limit.value) : null,
    };
  }, [height, limitLabelHeight, props.limit, props.readings, props.until, width]);

  return (
    <View
      testID={props.testID ?? 'reading-dots'}
      accessible
      accessibilityRole="image"
      accessibilityLabel={props.label}
      onLayout={props.width === undefined
        ? (event: HappierLayoutChangeEvent) => setMeasuredWidth(event.nativeEvent.layout.width)
        : undefined}
    >
      <View style={{ height }}>
        {plot ? (
          <Svg width={width} height={height}>
            <Line x1={0} y1={height - 0.5} x2={width} y2={height - 0.5} stroke={colors.border} strokeWidth={1} />
            {plot.limitY !== null ? (
              <Line x1={0} y1={plot.limitY} x2={width} y2={plot.limitY} stroke={flagColor} strokeOpacity={0.7}
                strokeWidth={1} strokeDasharray="1.5 3" />
            ) : null}
            {plot.dots.map((dot) => (
              <Circle key={dot.key} cx={dot.cx.toFixed(1)} cy={dot.cy.toFixed(1)} r={dot.r}
                fill={dot.flagged ? flagColor : dot.newest ? colors.text : colors.mutedText} />
            ))}
          </Svg>
        ) : null}
        {plot && plot.limitY !== null && props.limit ? (
          <HappierText
            style={{ ...text.caption, color: colors.secondaryText, position: 'absolute', left: 0,
              top: Math.max(0, plot.limitY - limitLabelHeight - 1) }}
            numberOfLines={1}
          >
            {props.limit.label}
          </HappierText>
        ) : null}
      </View>
      <View style={{ flexDirection: 'row', marginTop: HAPPIER_DATA_METRICS.axisGapPx }} aria-hidden
        importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
        <HappierText style={text.caption} tabularNumbers numberOfLines={1}>{props.startLabel}</HappierText>
        <View style={{ flex: 1 }} />
        <HappierText style={text.captionStrong} tabularNumbers numberOfLines={1}>{props.endLabel}</HappierText>
      </View>
    </View>
  );
}
