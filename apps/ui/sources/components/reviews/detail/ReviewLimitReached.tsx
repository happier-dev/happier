import * as React from 'react';
import { View } from 'react-native';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { Icon, ICON_SIZE, type IconName } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { shadowLevelStyle } from '@/shadowElevation';
import { t } from '@/text';

import type { ReviewRoundThread } from './reviewRoundThreads';

/** One way on from the last round. A way that can't be taken isn't offered. */
export type ReviewWayOn = Readonly<{ id: string; testID: string; icon: IconName; title: string; line: string; onPress: () => unknown; busy?: boolean; disabled?: boolean }>;

const LANE_WIDTH = '46%';
const DOT_PX = 10;
const DONE_PX = 20;

/** The rounds are used up: what each one found and what is gone since, then the ways on from here. */
export function ReviewLimitReached(props: Readonly<{ threads: readonly ReviewRoundThread[]; rounds: readonly number[]; waysOn: readonly ReviewWayOn[]; onOpen: (rowId: string) => void }>) {
  return <View testID="review-detail:limit" style={styles.stack}>
    {props.threads.length > 0 ? <RoundThreads threads={props.threads} rounds={props.rounds} onOpen={props.onOpen} /> : null}
    {props.waysOn.length > 0 ? <View style={styles.ways}>{props.waysOn.map(way => <WayOn key={way.id} way={way} />)}</View> : null}
  </View>;
}

function WayOn({ way }: Readonly<{ way: ReviewWayOn }>) {
  const { theme } = useUnistyles();
  const unavailable = way.disabled === true || way.busy === true;
  return <HappierPressable testID={way.testID} accessibilityRole="button" accessibilityLabel={way.title} accessibilityHint={way.line}
    busy={way.busy} disabled={way.disabled} onPress={() => { void way.onPress(); }} style={[styles.way, unavailable ? styles.unavailable : null]}>
    <Icon name={way.icon} size={ICON_SIZE.md} color={theme.colors.text.primary} />
    <Text variant="label" emphasis="semiBold" style={styles.wayTitle}>{way.title}</Text>
    <Text variant="body" style={styles.quiet}>{way.line}</Text>
  </HappierPressable>;
}

const RoundThreads = React.memo(function RoundThreads(props: Readonly<{ threads: readonly ReviewRoundThread[]; rounds: readonly number[]; onOpen: (rowId: string) => void }>) {
  const { rounds } = props;
  const columnOf = (round: number) => Math.max(0, rounds.indexOf(round));
  return <View>
    <View style={styles.head}>
      <View style={styles.words} />
      <View style={styles.lane}>{rounds.map((round, index) => <Text key={round} variant="meta" emphasis={index === rounds.length - 1 ? 'semiBold' : undefined}
        accessibilityLabel={t('reviewWalkthrough.detail.round', { round })} style={[styles.round, index === rounds.length - 1 ? null : styles.quiet]}>{String(round)}</Text>)}</View>
    </View>
    {props.threads.map(thread => {
      const { state } = thread;
      const resolved = state.kind === 'gone' || state.kind === 'fixed';
      const settled = resolved || state.kind === 'left' || state.kind === 'later';
      const word = state.kind === 'gone' ? t('reviewImprove.goneInRound', { round: state.round }) : state.kind === 'left' ? t('reviewImprove.leftAsIs')
        : state.kind === 'fixed' ? t('reviewWalkthrough.detail.fixed')
        : state.kind === 'later' ? t('reviewImprove.leftForLater') : state.kind === 'new' ? t('reviewImprove.newFinding') : t('reviewWalkthrough.detail.stillThere');
      return <HappierPressable key={thread.rowId} testID={`review-detail:thread:${thread.rowId}`} accessibilityRole="button" accessibilityLabel={`${thread.title}, ${word}`}
        onPress={() => props.onOpen(thread.rowId)} style={styles.row}>
        <View style={styles.words}>
          <Text variant="label" numberOfLines={2} style={settled ? styles.quiet : null}>{thread.title}</Text>
          <Text variant="meta" style={resolved ? styles.good : settled ? styles.quiet : styles.attention}>{word}</Text>
        </View>
        <Thread from={columnOf(thread.from)} to={state.kind === 'gone' ? columnOf(state.round) : rounds.length - 1} columns={rounds.length} kind={state.kind} />
      </HappierPressable>;
    })}
  </View>;
});

/** A finding's line from the round that found it to where it ends. */
function Thread(props: Readonly<{ from: number; to: number; columns: number; kind: ReviewRoundThread['state']['kind'] }>) {
  const { theme } = useUnistyles();
  const at = (column: number) => `${((column + 0.5) / props.columns) * 100}%` as const;
  const aside = props.kind === 'fixed' || props.kind === 'left' || props.kind === 'later';
  const line = props.kind === 'gone' ? styles.lineGone : aside ? styles.lineAside : null;
  const start = props.kind === 'gone' ? styles.dotGone : aside ? styles.dotAside : props.kind === 'new' ? styles.dotOpen : null;
  return <View style={styles.lane} aria-hidden>
    {props.to > props.from ? <View style={[styles.line, line, { left: at(props.from), width: `${((props.to - props.from) / props.columns) * 100}%` }]} /> : null}
    <View style={[styles.dot, start, { left: at(props.from) }]} />
    {props.kind === 'gone' ? <View style={[styles.done, { left: at(props.to) }]}><Icon name="check" size={12} color={theme.colors.surface.base} /></View>
      : props.to > props.from ? <View style={[styles.dot, aside ? styles.dotAside : styles.dotOpen, { left: at(props.to) }]} /> : null}
  </View>;
}

const styles = StyleSheet.create((theme) => ({
  stack: { gap: 18, paddingTop: theme.space.s4 },
  quiet: { color: theme.colors.text.secondary },
  good: { color: theme.colors.state.success.textForeground },
  attention: { color: theme.colors.state.attention.textForeground },
  head: { flexDirection: 'row', alignItems: 'center', minHeight: 28 },
  row: { flexDirection: 'row', alignItems: 'center', minHeight: 54, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.colors.border.divider },
  words: { flex: 1, minWidth: 0, paddingVertical: theme.space.s6, paddingRight: theme.space.s8 },
  lane: { width: LANE_WIDTH, alignSelf: 'stretch', flexDirection: 'row', alignItems: 'center' },
  round: { flex: 1, textAlign: 'center', fontVariant: ['tabular-nums'] },
  line: { position: 'absolute', top: '50%', marginTop: -1, height: 2, borderRadius: 1, backgroundColor: theme.colors.text.primary },
  lineGone: { backgroundColor: theme.colors.state.success.foreground, opacity: 0.55 },
  lineAside: { backgroundColor: theme.colors.text.tertiary },
  // The ring in the page's own colour keeps the line from touching its dots.
  dot: { position: 'absolute', top: '50%', width: DOT_PX + 6, height: DOT_PX + 6, marginTop: -(DOT_PX / 2 + 3), marginLeft: -(DOT_PX / 2 + 3), borderRadius: DOT_PX, borderWidth: 3,
    borderColor: theme.colors.surface.base, backgroundColor: theme.colors.text.primary },
  dotGone: { backgroundColor: theme.colors.state.success.foreground },
  dotOpen: { backgroundColor: theme.colors.state.attention.textForeground },
  dotAside: { width: DOT_PX, height: DOT_PX, marginTop: -(DOT_PX / 2), marginLeft: -(DOT_PX / 2), borderWidth: 2, borderColor: theme.colors.text.tertiary, backgroundColor: theme.colors.surface.base },
  done: { position: 'absolute', top: '50%', width: DONE_PX, height: DONE_PX, marginTop: -(DONE_PX / 2), marginLeft: -(DONE_PX / 2), borderRadius: DONE_PX / 2, alignItems: 'center', justifyContent: 'center',
    backgroundColor: theme.colors.state.success.foreground },
  ways: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space.s10 },
  way: { flexGrow: 1, flexBasis: '45%', minWidth: 0, minHeight: 118, padding: theme.space.s14, borderRadius: theme.borderRadius.xl + 2, borderWidth: 1, borderColor: theme.colors.border.default,
    backgroundColor: theme.colors.surface.base, ...shadowLevelStyle(theme.colors.shadowLevels[1]) },
  wayTitle: { marginTop: theme.space.s10 },
  unavailable: { opacity: 0.55 },
}));
