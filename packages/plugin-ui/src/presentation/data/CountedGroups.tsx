import { useMemo, useState } from 'react';
import { View } from 'react-native';
import { Path } from 'react-native-svg';
import type { PluginDeclarativeCountedGroupsNodeV1 } from '@happier-dev/plugin-sdk/ui';

import { useOptionalHappierUiTypography } from '../../environment/context.js';
import type { HappierUiTheme } from '../../environment/types.js';
import { HappierDecorativeSvg } from '../content/DecorativeSvg.js';
import { HappierSpinner } from '../feedback/Spinner.js';
import { readHappierVisibleLayoutWidth } from '../layout/pageMetrics.js';
import type { HappierLayoutChangeEvent, HappierPortableStyle } from '../portableTypes.js';
import { resolveHappierToneTextColor } from '../semantics.js';
import { HappierStatusDot } from '../status/StatusDot.js';
import { HappierText } from '../text/Text.js';
import { resolveHappierTypeRoleStyle } from '../text/typeRole.js';
import { formatHappierDataValue } from './dataModel.js';
import { HAPPIER_DATA_METRICS, useHappierDataTextStyles } from './dataText.js';

/** How far a group is; the declarative renderer hands in the declared state, so its type holds the two together. */
export type HappierCountedGroupState = 'known' | 'needsYou' | 'asks';

export type HappierCountedGroupRequestState = 'pending' | 'answered' | 'denied' | 'canceled' | 'unavailable';

export type HappierCountedGroupRequest = Readonly<{
  id: string;
  state: HappierCountedGroupRequestState;
}>;

export type HappierCountedGroup = Readonly<{
  name: string;
  count: number;
  example?: string;
  state: HappierCountedGroupState;
  request?: HappierCountedGroupRequest;
}>;

/** The host's words; amounts arrive already written in the reader's locale. */
export type HappierCountedGroupsWords = Readonly<{
  states: Readonly<Record<HappierCountedGroupState, string>>;
  /** A group that needed the person, once they answered its question. */
  knownNow: string;
  /** Said in place of the total while the author still reads. */
  reading: string;
  total: (count: string) => string;
  /** An example as it was said or written, in the reader's quotation marks. */
  example: (line: string) => string;
  /** Said only when a mark stands for more than one item. */
  markUnit: (count: string) => string;
}>;

export type HappierCountedGroupsProps = Readonly<{
  /** The collection's name, for assistive technology; the frame's title names it on screen. */
  label: string;
  groups: readonly HappierCountedGroup[];
  /** A source the author reports having read. */
  sourceName?: string;
  /** The service the author reports having read. This identifies a mark, without granting access. */
  sourceService?: PluginDeclarativeCountedGroupsNodeV1['sourceService'];
  /** The whole read. When omitted, the displayed group counts give the total. */
  total?: number;
  reading?: true;
  words: HappierCountedGroupsWords;
  /** The body's width when its frame already knows it, so the first paint has the right columns. */
  width?: number;
  theme: HappierUiTheme;
  testID?: string;
}>;

const MARK = Object.freeze({ width: 10, height: 8, radius: 1.5, gap: 3, rowGap: 4 });
const CHECK_PX = 14;
/** A group's marks stay a picture you take in at once: three lines, then one mark stands for more. */
const MARK_LINES = 3;
/** From this body width a group is one line: name, marks, count, state. Below it the marks take their own line. */
const LINE_MIN_WIDTH_PX = 520;
const MARKS_COLUMN_PX = 232;
/** Lab `.fqr`: 45 a line; on a phone 70, with the marks below the example. */
const ROW = Object.freeze({ paddingVertical: 4, columnGap: 14, phonePaddingTop: 7, phonePaddingBottom: 13, phoneColumnGap: 10, phoneMarksGap: 6 });
const STATE_COLUMN_PX = 164;
/** A semibold digit's advance, so the counts of all groups end on one edge. */
const COUNT_CHARACTER_EM = 0.68;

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

type GroupText = Readonly<Record<'name' | 'example' | 'count' | 'state' | 'needsYou', HappierPortableStyle>>;

/** Lab `.fqr`: the name leads; on a phone the state steps down beside it. */
function useGroupText(theme: HappierUiTheme, oneLine: boolean): GroupText {
  const typography = useOptionalHappierUiTypography();
  return useMemo(() => {
    const stateRole = oneLine ? 'body' as const : 'meta' as const;
    return {
      name: { ...resolveHappierTypeRoleStyle('label', theme, typography, 'medium'), color: theme.colors.text },
      example: { ...resolveHappierTypeRoleStyle('meta', theme, typography), color: theme.colors.secondaryText },
      count: { ...resolveHappierTypeRoleStyle('body', theme, typography, 'semiBold'), color: theme.colors.text },
      state: { ...resolveHappierTypeRoleStyle(stateRole, theme, typography), color: theme.colors.secondaryText },
      needsYou: { ...resolveHappierTypeRoleStyle(stateRole, theme, typography, 'medium'), color: resolveHappierToneTextColor(theme, 'attention') },
    };
  }, [oneLine, theme, typography]);
}

/** The person's answer is what the group waited for: from then on it is known, whatever the author last wrote. */
function stands(group: HappierCountedGroup): HappierCountedGroupState | 'knownNow' {
  return group.state === 'needsYou' && group.request?.state === 'answered' ? 'knownNow' : group.state;
}

function State(props: Readonly<{ state: HappierCountedGroupState | 'knownNow'; word: string; theme: HappierUiTheme; text: GroupText }>) {
  const { theme, text } = props;
  const needsYou = props.state === 'needsYou';
  return <View style={{ flexDirection: 'row', alignItems: 'center', columnGap: HAPPIER_DATA_METRICS.comparisonGapPx, flexShrink: 1 }}>
    {needsYou ? <HappierStatusDot color={theme.colors.attention} />
      : props.state === 'known' || props.state === 'knownNow' ? <HappierDecorativeSvg width={CHECK_PX} height={CHECK_PX}>
        <Path d="M2.5 7.75 5.5 10.75 11.75 4" fill="none" stroke={theme.colors.secondaryText} strokeWidth={1.1} strokeLinecap="round" strokeLinejoin="round" />
      </HappierDecorativeSvg> : null}
    <HappierText style={{ ...(needsYou ? text.needsYou : text.state), flexShrink: 1 }}>{props.word}</HappierText>
  </View>;
}

/**
 * Many things sorted into a few groups (lab `agents-at-work-1227`, story 5): each group's name with one example, one
 * small mark for every grouped item, the count and where the group stands. An author may report the whole read
 * when only some of the items appear in these groups.
 */
export function HappierCountedGroups(props: HappierCountedGroupsProps) {
  const { theme, words } = props;
  const text = useHappierDataTextStyles(theme);
  const [measured, setMeasured] = useState<number | null>(null);
  const width = measured ?? props.width ?? 0;
  const oneLine = width >= LINE_MIN_WIDTH_PX * text.drawn.scale;
  const groupText = useGroupText(theme, oneLine);
  const perLine = marksPerLine(oneLine ? MARKS_COLUMN_PX : width || MARKS_COLUMN_PX);
  const largest = props.groups.reduce((most, group) => Math.max(most, group.count), 0);
  const unit = resolveHappierCountedGroupMarkUnit(largest, perLine * MARK_LINES);
  const amount = (value: number) => formatHappierDataValue(value, text.locale);
  const total = words.total(amount(props.total ?? props.groups.reduce((sum, group) => sum + group.count, 0)));
  const countWidth = Math.ceil(Math.max(2, amount(largest).length) * (groupText.count.fontSize ?? theme.typography.body.fontSize) * text.drawn.scale * COUNT_CHARACTER_EM);
  const sum = props.reading ? words.reading : unit > 1 ? `${total} · ${words.markUnit(amount(unit))}` : total;
  return <View testID={props.testID} role="list" accessibilityLabel={[props.label, props.sourceName, props.reading ? words.reading : total].filter(Boolean).join(', ')}
    onLayout={(event: HappierLayoutChangeEvent) => {
      const visible = readHappierVisibleLayoutWidth(event.nativeEvent.layout.width);
      if (visible !== null) setMeasured(visible);
    }}>
    <View style={{ flexDirection: 'row', alignItems: 'center', columnGap: theme.spacing.small, paddingBottom: theme.spacing.xsmall }}>
      <HappierText testID={props.testID ? `${props.testID}-total` : undefined} tabularNumbers style={{ ...text.caption, flexShrink: 1 }}>
        {props.sourceName ? `${props.sourceName} · ${sum}` : sum}
      </HappierText>
      {props.reading ? <HappierSpinner size={CHECK_PX} color={theme.colors.secondaryText} /> : null}
    </View>
    {props.groups.map((group, index) => {
      const stand = stands(group);
      const word = stand === 'knownNow' ? words.knownNow : words.states[stand];
      const marks = <Marks testID={props.testID ? `${props.testID}-marks-${index}` : undefined} count={Math.ceil(group.count / unit)}
        perLine={perLine} color={stand === 'needsYou' ? theme.colors.attention : theme.colors.mutedText} />;
      const name = <HappierText style={groupText.name}>{group.name}</HappierText>;
      const example = group.example ? <HappierText style={groupText.example} numberOfLines={1}>{words.example(group.example)}</HappierText> : null;
      const count = <HappierText style={{ ...groupText.count, textAlign: 'right', minWidth: countWidth }} tabularNumbers>{amount(group.count)}</HappierText>;
      const state = <State state={stand} word={word} theme={theme} text={groupText} />;
      return <View key={index} role="listitem" accessible testID={props.testID ? `${props.testID}-group-${index}` : undefined}
        accessibilityLabel={[group.name, amount(group.count), word, group.example].filter(Boolean).join(', ')}
        style={{ borderTopWidth: index === 0 ? 0 : 1, borderTopColor: theme.colors.divider,
          ...(oneLine ? { flexDirection: 'row' as const, alignItems: 'center' as const, columnGap: ROW.columnGap, paddingVertical: ROW.paddingVertical }
            : { paddingTop: ROW.phonePaddingTop, paddingBottom: ROW.phonePaddingBottom }) }}>
        {oneLine ? <>
          <View style={{ flex: 1, minWidth: 0 }}>{name}{example}</View>
          <View style={{ width: MARKS_COLUMN_PX }}>{marks}</View>
          {count}
          <View style={{ width: STATE_COLUMN_PX * text.drawn.scale }}>{state}</View>
        </> : <>
          <View style={{ flexDirection: 'row', alignItems: 'center', columnGap: ROW.phoneColumnGap }}>
            <View style={{ flex: 1, minWidth: 0 }}>{name}</View>
            {state}
            {count}
          </View>
          {example}
          <View style={{ paddingTop: ROW.phoneMarksGap }}>{marks}</View>
        </>}
      </View>;
    })}
  </View>;
}
