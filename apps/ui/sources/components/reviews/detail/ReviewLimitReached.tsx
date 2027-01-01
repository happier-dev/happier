import * as React from 'react';
import { View } from 'react-native';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { Icon, ICON_SIZE, type IconName } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { shadowLevelStyle } from '@/shadowElevation';
import { t } from '@/text';

import { ReviewHandedOver, ReviewPersonHandedOver, type ReviewPersonHandedOverProps } from '../handover/ReviewHandedOver';
import type { ReviewRoundThread } from './reviewRoundThreads';

/** One way on from the last round. A way that can't be taken isn't offered. */
export type ReviewWayOn = Readonly<{ id: string; testID: string; icon: IconName; title: string; line: string; onPress: () => unknown; busy?: boolean; disabled?: boolean }>;

const LANE_WIDTH = '46%';
const DOT_PX = 10;
const DONE_PX = 20;

/** The rounds are used up: what each one found and what is gone since, then the ways on from here. */
export function ReviewLimitReached(props: Readonly<{ threads: readonly ReviewRoundThread[]; rounds: readonly number[]; waysOn: readonly ReviewWayOn[]; onOpen: (rowId: string) => void;
  /** Where somebody can have been given it: who, and in whose place the ways on stand until then. */
  handedOver?: Omit<React.ComponentProps<typeof ReviewHandedOver>, 'children'> | null;
  /** The person it was given to stands before an Agent. */
  handedToPerson?: Omit<ReviewPersonHandedOverProps, 'children'> | null }>) {
  const ways = props.waysOn.length > 0 ? <View style={styles.ways}>{props.waysOn.map(way => <WayOn key={way.id} way={way} />)}</View> : null;
  const onward = props.handedOver ? <ReviewHandedOver {...props.handedOver}>{ways}</ReviewHandedOver> : ways;
  return <View testID="review-detail:limit" style={styles.stack}>
    <ReviewRoundThreads threads={props.threads} rounds={props.rounds} onOpen={props.onOpen} />
    {props.handedToPerson ? <ReviewPersonHandedOver {...props.handedToPerson}>{onward}</ReviewPersonHandedOver> : onward}
  </View>;
}

function WayOn({ way }: Readonly<{ way: ReviewWayOn }>) {
  const { theme } = useUnistyles();
  const unavailable = way.disabled === true || way.busy === true;
  return <HappierPressable testID={way.testID} accessibilityRole="button" accessibilityLabel={way.title} accessibilityHint={way.line}
    busy={way.busy} disabled={way.disabled} onPress={() => { void way.onPress(); }}
    style={({ hovered }) => [styles.way, hovered && !unavailable ? styles.wayHovered : null, unavailable ? styles.unavailable : null]}>
    <Icon name={way.icon} size={ICON_SIZE.md} color={theme.colors.text.primary} />
    <Text variant="label" emphasis="semiBold" style={styles.wayTitle}>{way.title}</Text>
    <Text variant="body" style={styles.quiet}>{way.line}</Text>
  </HappierPressable>;
}

/** Each finding followed through the rounds, and on to `nextRound` while its fix is made. */
export const ReviewRoundThreads = React.memo(function ReviewRoundThreads(props: Readonly<{ threads: readonly ReviewRoundThread[]; rounds: readonly number[]; nextRound?: number; onOpen: (rowId: string) => void }>) {
  const { theme } = useUnistyles();
  const { nextRound, rounds } = props;
  if (props.threads.length === 0) return null;
  const columns = rounds.length + (nextRound === undefined ? 0 : 1);
  const isNow = (index: number) => nextRound === undefined && index === rounds.length - 1;
  const columnOf = (round: number) => Math.max(0, rounds.indexOf(round));
  return <View>
    <View style={styles.head}>
      <View style={styles.words} />
      <View style={styles.lane}>{rounds.map((round, index) => <Text key={round} variant="meta" emphasis={isNow(index) ? 'semiBold' : undefined}
        accessibilityLabel={t('reviewWalkthrough.detail.round', { round })} style={[styles.round, isNow(index) ? null : styles.quiet]}>{String(round)}</Text>)}
        {nextRound === undefined ? null : <View style={styles.next}><ActivitySpinner size={12} color={theme.colors.text.tertiary} accessibilityLabel={t('reviewImprove.nextRound', { round: nextRound })} /></View>}</View>
    </View>
    {props.threads.map(thread => {
      const { state } = thread;
      const resolved = state.kind === 'gone' || state.kind === 'fixed';
      const aside = state.kind === 'left' || state.kind === 'later';
      const word = state.kind === 'gone' ? t('reviewImprove.goneInRound', { round: state.round }) : state.kind === 'left' ? t('reviewImprove.leftAsIs')
        : state.kind === 'fixed' ? t('reviewWalkthrough.detail.fixed') : state.kind === 'fixing' ? t('reviewImprove.beingFixed')
        : state.kind === 'later' ? t('reviewImprove.leftForLater') : state.kind === 'new' ? t('reviewImprove.newFinding') : t('reviewWalkthrough.detail.stillThere');
      return <HappierPressable key={thread.rowId} testID={`review-detail:thread:${thread.rowId}`} accessibilityRole="button" accessibilityLabel={`${thread.title}, ${word}`}
        onPress={() => props.onOpen(thread.rowId)} style={({ hovered }) => [styles.row, hovered ? styles.rowHovered : null]}>
        <View style={styles.words}>
          <Text variant="label" numberOfLines={2} style={resolved || aside ? styles.quiet : null}>{thread.title}</Text>
          <Text variant="meta" style={resolved ? styles.good : aside || state.kind === 'fixing' ? styles.quiet : styles.attention}>{word}</Text>
        </View>
        <Thread from={columnOf(thread.from)} to={state.kind === 'gone' ? columnOf(state.round) : rounds.length - 1} columns={columns} kind={state.kind} />
      </HappierPressable>;
    })}
  </View>;
});

/** A finding's line from the round that found it to where it ends, dashed on to the round that isn't there yet. */
function Thread(props: Readonly<{ from: number; to: number; columns: number; kind: ReviewRoundThread['state']['kind'] }>) {
  const { theme } = useUnistyles();
  const at = (column: number) => `${((column + 0.5) / props.columns) * 100}%` as const;
  const goesOn = props.columns - 1 > props.to && (props.kind === 'fixing' || props.kind === 'left' || props.kind === 'later');
  const aside = props.kind === 'fixed' || props.kind === 'left' || props.kind === 'later';
  const line = props.kind === 'gone' ? styles.lineGone : aside ? styles.lineAside : null;
  const start = props.kind === 'gone' ? styles.dotGone : aside ? styles.dotAside : props.kind === 'new' ? styles.dotOpen : null;
  return <View style={styles.lane} aria-hidden>
    {props.to > props.from ? <View style={[styles.line, line, { left: at(props.from), width: `${((props.to - props.from) / props.columns) * 100}%` }]} /> : null}
    {goesOn ? <View style={[styles.lineOn, { left: at(props.to), width: `${100 / props.columns}%` }]} /> : null}
    <View style={[styles.dot, start, { left: at(props.from) }]} />
    {props.kind === 'gone' ? <View style={[styles.done, { left: at(props.to) }]}><Icon name="check" size={12} color={theme.colors.surface.base} /></View>
      : props.kind === 'fixing' ? <View style={[styles.dotNext, { left: at(props.to + 1) }]} />
      : props.to > props.from && !goesOn ? <View style={[styles.dot, aside ? styles.dotAside : styles.dotOpen, { left: at(props.to) }]} /> : null}
  </View>;
}

const styles = StyleSheet.create((theme) => ({
  stack: { gap: 18, paddingTop: theme.space.s4 },
  quiet: { color: theme.colors.text.secondary },
  good: { color: theme.colors.state.success.textForeground },
  attention: { color: theme.colors.state.attention.textForeground },
  head: { flexDirection: 'row', alignItems: 'center', minHeight: 28 },
  row: { flexDirection: 'row', alignItems: 'center', minHeight: 54, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.colors.border.divider },
  rowHovered: { backgroundColor: theme.colors.surface.hover },
  words: { flex: 1, minWidth: 0, paddingVertical: theme.space.s6, paddingRight: theme.space.s8 },
  lane: { width: LANE_WIDTH, alignSelf: 'stretch', flexDirection: 'row', alignItems: 'center' },
  round: { flex: 1, textAlign: 'center', fontVariant: ['tabular-nums'] },
  next: { flex: 1, alignItems: 'center' },
  line: { position: 'absolute', top: '50%', marginTop: -1, height: 2, borderRadius: 1, backgroundColor: theme.colors.text.primary },
  lineGone: { backgroundColor: theme.colors.state.success.foreground, opacity: 0.55 },
  lineAside: { backgroundColor: theme.colors.text.tertiary },
  lineOn: { position: 'absolute', top: '50%', marginTop: -1, borderTopWidth: 2, borderStyle: 'dashed', borderColor: theme.colors.text.tertiary },
  // The ring in the page's own colour keeps the line from touching its dots.
  dot: { position: 'absolute', top: '50%', width: DOT_PX + 6, height: DOT_PX + 6, marginTop: -(DOT_PX / 2 + 3), marginLeft: -(DOT_PX / 2 + 3), borderRadius: DOT_PX, borderWidth: 3,
    borderColor: theme.colors.surface.base, backgroundColor: theme.colors.text.primary },
  dotGone: { backgroundColor: theme.colors.state.success.foreground },
  dotOpen: { backgroundColor: theme.colors.state.attention.textForeground },
  dotAside: { width: DOT_PX, height: DOT_PX, marginTop: -(DOT_PX / 2), marginLeft: -(DOT_PX / 2), borderWidth: 2, borderColor: theme.colors.text.tertiary, backgroundColor: theme.colors.surface.base },
  dotNext: { position: 'absolute', top: '50%', width: 14, height: 14, marginTop: -7, marginLeft: -7, borderRadius: 7, borderWidth: 2, borderStyle: 'dashed', borderColor: theme.colors.text.tertiary,
    backgroundColor: theme.colors.surface.base },
  done: { position: 'absolute', top: '50%', width: DONE_PX, height: DONE_PX, marginTop: -(DONE_PX / 2), marginLeft: -(DONE_PX / 2), borderRadius: DONE_PX / 2, alignItems: 'center', justifyContent: 'center',
    backgroundColor: theme.colors.state.success.foreground },
  ways: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space.s10 },
  way: { flexGrow: 1, flexBasis: '45%', minWidth: 0, minHeight: 118, padding: theme.space.s14, borderRadius: theme.borderRadius.xl + 2, borderWidth: 1, borderColor: theme.colors.border.default,
    backgroundColor: theme.colors.surface.base, ...shadowLevelStyle(theme.colors.shadowLevels[1]) },
  wayHovered: { backgroundColor: theme.colors.surface.inset },
  wayTitle: { marginTop: theme.space.s10 },
  unavailable: { opacity: 0.55 },
}));
