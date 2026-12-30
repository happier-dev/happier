import { useState } from 'react';
import { View } from 'react-native';
import { Path } from 'react-native-svg';

import type { HappierUiTheme } from '../../environment/types.js';
import { HappierDecorativeSvg } from '../content/DecorativeSvg.js';
import { readHappierVisibleLayoutWidth } from '../layout/pageMetrics.js';
import type { HappierLayoutChangeEvent } from '../portableTypes.js';
import { resolveHappierToneTextColor } from '../semantics.js';
import { HappierStatusDot } from '../status/StatusDot.js';
import { HappierText } from '../text/Text.js';
import { formatHappierDataValue } from './dataModel.js';
import { HAPPIER_DATA_METRICS, useHappierDataTextStyles, type HappierDataTextStyles } from './dataText.js';

/** How far a group is; the declarative renderer hands in the declared state, so its type holds the two together. */
export type HappierCountedGroupState = 'known' | 'needsYou' | 'asks';

export type HappierCountedGroup = Readonly<{
  name: string;
  count: number;
  example?: string;
  state: HappierCountedGroupState;
}>;

/** The host's words; amounts arrive already written in the reader's locale. */
export type HappierCountedGroupsWords = Readonly<{
  states: Readonly<Record<HappierCountedGroupState, string>>;
  total: (count: string) => string;
  /** Said only when a mark stands for more than one item. */
  markUnit: (count: string) => string;
}>;

export type HappierCountedGroupsProps = Readonly<{
  /** The collection's name, for assistive technology; the frame's title names it on screen. */
  label: string;
  groups: readonly HappierCountedGroup[];
  words: HappierCountedGroupsWords;
  /** The body's width when its frame already knows it, so the first paint has the right columns. */
  width?: number;
  theme: HappierUiTheme;
  testID?: string;
}>;

const MARK = Object.freeze({ width: 10, height: 8, radius: 2, gap: 3, rowGap: 4 });
/** A group's marks stay a picture you take in at once: three lines, then one mark stands for more. */
const MARK_LINES = 3;
/** From this body width a group is one line: name, marks, count, state. Below it the marks take their own line. */
const LINE_MIN_WIDTH_PX = 520;
const MARKS_COLUMN_PX = 232;
const STATE_COLUMN_PX = 136;

const marksPerLine = (width: number) => Math.max(1, Math.floor((width + MARK.gap) / (MARK.width + MARK.gap)));

/** One for as long as the largest group fits, then 2, 5, 10, 20, 50 … the same for every group, so they stay comparable. */
export function resolveHappierCountedGroupMarkUnit(largest: number, capacity: number): number {
  for (let power = 1; ; power *= 10) {
    for (const step of [1, 2, 5]) if (largest <= step * power * capacity) return step * power;
  }
}

function marksPath(count: number, perLine: number): string {
  const { width: w, height: h, radius: r } = MARK;
  let path = '';
  for (let index = 0; index < count; index += 1) {
    const x = (index % perLine) * (w + MARK.gap);
    const y = Math.floor(index / perLine) * (h + MARK.rowGap);
    path += `M${x + r} ${y}h${w - 2 * r}a${r} ${r} 0 0 1 ${r} ${r}v${h - 2 * r}a${r} ${r} 0 0 1 ${-r} ${r}h${2 * r - w}a${r} ${r} 0 0 1 ${-r} ${-r}v${2 * r - h}a${r} ${r} 0 0 1 ${r} ${-r}z`;
  }
  return path;
}

function Marks(props: Readonly<{ count: number; perLine: number; color: string; testID?: string }>) {
  if (props.count === 0) return null;
  const across = Math.min(props.count, props.perLine);
  const lines = Math.ceil(props.count / props.perLine);
  return <HappierDecorativeSvg testID={props.testID} width={across * (MARK.width + MARK.gap) - MARK.gap}
    height={lines * (MARK.height + MARK.rowGap) - MARK.rowGap}>
    <Path d={marksPath(props.count, props.perLine)} fill={props.color} />
  </HappierDecorativeSvg>;
}

function State(props: Readonly<{ state: HappierCountedGroupState; word: string; theme: HappierUiTheme; text: HappierDataTextStyles }>) {
  const { theme, text } = props;
  const needsYou = props.state === 'needsYou';
  const color = needsYou ? resolveHappierToneTextColor(theme, 'attention') : theme.colors.secondaryText;
  return <View style={{ flexDirection: 'row', alignItems: 'center', columnGap: HAPPIER_DATA_METRICS.comparisonGapPx, flexShrink: 1 }}>
    {needsYou ? <HappierStatusDot color={theme.colors.attention} />
      : props.state === 'known' ? <HappierText style={{ ...text.body, color }}>✓</HappierText> : null}
    <HappierText style={{ ...(needsYou ? text.header : text.body), color, flexShrink: 1 }}>{props.word}</HappierText>
  </View>;
}

/**
 * Many things sorted into a few groups (lab `agents-at-work-1227`, story 5): each group's name with one example, one
 * small mark for every item, the count and where the group stands. The sum and the marks are Happier's, from the
 * counts alone, so they can't disagree with them.
 */
export function HappierCountedGroups(props: HappierCountedGroupsProps) {
  const { theme, words } = props;
  const text = useHappierDataTextStyles(theme);
  const [measured, setMeasured] = useState<number | null>(null);
  const width = measured ?? props.width ?? 0;
  const oneLine = width >= LINE_MIN_WIDTH_PX * text.drawn.scale;
  const perLine = marksPerLine(oneLine ? MARKS_COLUMN_PX : width || MARKS_COLUMN_PX);
  const largest = props.groups.reduce((most, group) => Math.max(most, group.count), 0);
  const unit = resolveHappierCountedGroupMarkUnit(largest, perLine * MARK_LINES);
  const amount = (value: number) => formatHappierDataValue(value, text.locale);
  const total = words.total(amount(props.groups.reduce((sum, group) => sum + group.count, 0)));
  const countWidth = Math.max(2, amount(largest).length) * text.drawn.body.fontSize * HAPPIER_DATA_METRICS.averageCharacterEm;
  return <View testID={props.testID} role="list" accessibilityLabel={`${props.label}, ${total}`}
    onLayout={(event: HappierLayoutChangeEvent) => {
      const visible = readHappierVisibleLayoutWidth(event.nativeEvent.layout.width);
      if (visible !== null) setMeasured(visible);
    }}>
    <HappierText testID={props.testID ? `${props.testID}-total` : undefined} tabularNumbers style={{ ...text.caption, paddingBottom: theme.spacing.xsmall }}>
      {unit > 1 ? `${total} · ${words.markUnit(amount(unit))}` : total}
    </HappierText>
    {props.groups.map((group, index) => {
      const word = words.states[group.state];
      const marks = <Marks testID={props.testID ? `${props.testID}-marks-${index}` : undefined} count={Math.ceil(group.count / unit)}
        perLine={perLine} color={group.state === 'needsYou' ? theme.colors.attention : theme.colors.mutedText} />;
      const name = <HappierText style={{ ...text.header, color: theme.colors.text }}>{group.name}</HappierText>;
      const example = group.example ? <HappierText style={text.caption} numberOfLines={2}>{group.example}</HappierText> : null;
      const count = <HappierText style={{ ...text.strong, textAlign: 'right', minWidth: countWidth }} tabularNumbers>{amount(group.count)}</HappierText>;
      const state = <State state={group.state} word={word} theme={theme} text={text} />;
      return <View key={index} role="listitem" accessible testID={props.testID ? `${props.testID}-group-${index}` : undefined}
        accessibilityLabel={[group.name, amount(group.count), word, group.example].filter(Boolean).join(', ')}
        style={{ paddingVertical: theme.spacing.small, borderTopWidth: index === 0 ? 0 : 1, borderTopColor: theme.colors.divider,
          ...(oneLine ? { flexDirection: 'row' as const, alignItems: 'center' as const, columnGap: theme.spacing.medium } : { rowGap: theme.spacing.xsmall }) }}>
        {oneLine ? <>
          <View style={{ flex: 1, minWidth: 0 }}>{name}{example}</View>
          <View style={{ width: MARKS_COLUMN_PX }}>{marks}</View>
          {count}
          <View style={{ width: STATE_COLUMN_PX * text.drawn.scale }}>{state}</View>
        </> : <>
          <View style={{ flexDirection: 'row', alignItems: 'flex-start', columnGap: theme.spacing.small }}>
            <View style={{ flex: 1, minWidth: 0 }}>{name}</View>
            {state}
            {count}
          </View>
          {example}
          {marks}
        </>}
      </View>;
    })}
  </View>;
}
