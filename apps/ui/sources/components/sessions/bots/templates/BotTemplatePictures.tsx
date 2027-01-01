import * as React from 'react';
import { View } from 'react-native';
import Svg, { Circle, Path } from 'react-native-svg';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import type { BotTemplateContentV1 } from '@happier-dev/protocol/bots/templates/botTemplateV1';

import { InstalledPluginMarkById } from '@/components/plugins/shared/InstalledPluginMarkById';
import { ConnectedServiceMark } from '@/components/settings/connectedServices/ConnectedServiceMark';
import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { parseCalendarSchedule, SIMPLE_SCHEDULE_WEEKDAYS, type ClockTime } from '@/components/workflows/triggers/triggerSchedule';

import { accountServiceIdentity } from './SetupNeedMark';

type SuggestedAutomation = NonNullable<BotTemplateContentV1['pausedWorkflows']>[number];

/** The picture column of a template's parts (lab agents-at-work story 5): a small page, a clock, a quotation mark. */
export const TEMPLATE_PICTURE_PX = 48;
const MARK_PX = 30;
// The example shop's own colours (lab agents-at-work story 5), the same on light and dark.
const SHOP_WALL = '#c47a5e';
const SHOP_DOOR = '#fffdf8';

/** When a suggested Automation runs, as a picture: its hour and its days, or who starts it. */
export function AutomationPicture({ workflow, accounts }: Readonly<{
  workflow: SuggestedAutomation;
  /** The services the template asks an account for. */
  accounts: readonly string[];
}>) {
  const { theme } = useUnistyles();
  if (workflow.kind === 'memoryUpkeep') {
    return (
      <View style={styles.picture}>
        <View style={styles.stack}>{[20, 27, 34].map((width) => <View key={width} style={[styles.stackItem, { width }]} />)}</View>
        <WeekDots days={[0]} />
      </View>
    );
  }
  const mark = (name: React.ComponentProps<typeof Icon>['name']) => <Icon name={name} size={MARK_PX} color={theme.colors.text.primary} />;
  if (workflow.kind === 'sourceBound') {
    return <View style={styles.picture}>{workflow.source.trigger.kind === 'pluginEvent'
      ? <SourceMark pluginId={workflow.source.trigger.eventRef.pluginId} accounts={accounts} /> : mark('git-pull-request')}</View>;
  }
  if (workflow.trigger.kind !== 'schedule') return <View style={styles.picture}>{mark('lightning')}</View>;
  const { schedule } = workflow.trigger;
  const calendar = schedule.kind === 'cron' && schedule.scheduleExpr ? parseCalendarSchedule(schedule.scheduleExpr) : null;
  const time = calendar && calendar.repeat !== 'hourly' ? calendar.times[0] : undefined;
  if (!calendar || !time) return <View style={styles.picture}>{mark('clock')}</View>;
  return (
    <View style={styles.picture}>
      <ClockFace time={time} />
      {calendar.repeat === 'weekly' ? <WeekDots days={calendar.weekdays} /> : calendar.repeat === 'daily' ? <WeekDots days={SIMPLE_SCHEDULE_WEEKDAYS} /> : null}
    </View>
  );
}

/** The service that starts it, by its own mark: the one the template's account need already shows, else its plugin's. */
function SourceMark({ pluginId, accounts }: Readonly<{ pluginId: string; accounts: readonly string[] }>) {
  const service = accounts.map(accountServiceIdentity).find((entry) => entry?.pluginId === pluginId);
  return service ? <ConnectedServiceMark legacyServiceId={null} service={service} size="page" /> : <InstalledPluginMarkById pluginId={pluginId} size={MARK_PX} />;
}

type ExampleSource = NonNullable<NonNullable<BotTemplateContentV1['workedExample']>['sources']>[number];

/** Where an example's answer comes from: a shop has a small house of its own, a folder and a mailbox their icons. */
export function ExampleSourceMark({ kind, size }: Readonly<{ kind: ExampleSource['kind']; size: number }>) {
  const { theme } = useUnistyles();
  if (kind !== 'shop') return <Icon name={kind === 'files' ? 'folder' : 'envelope'} size={size} color={theme.colors.text.secondary} />;
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" aria-hidden>
      <Path d="M4 21V11a8 8 0 0 1 16 0v10Z" fill={SHOP_WALL} />
      <Path d="M9 21v-5a3 3 0 0 1 6 0v5Z" fill={SHOP_DOOR} />
    </Svg>
  );
}

const handEnd = (turn: number, length: number) => {
  const angle = (turn - 0.25) * 2 * Math.PI;
  return `${(20 + length * Math.cos(angle)).toFixed(1)} ${(20 + length * Math.sin(angle)).toFixed(1)}`;
};

/** `size` 36 stands in a list; the large face of a Bot's own question draws its hands apart (lab `.clk`). */
export function ClockFace({ time, size = 36 }: Readonly<{ time: ClockTime; size?: number }>) {
  const { theme } = useUnistyles();
  const ink = theme.colors.text.primary;
  const large = size > 36;
  return (
    <Svg width={size} height={size} viewBox="0 0 40 40">
      <Circle cx={20} cy={20} r={18.25} fill={theme.colors.edge.floatingFill} stroke={theme.colors.border.strong} strokeWidth={1.25} />
      <Path d={`M20 20 ${handEnd((time.hour % 12) / 12 + time.minute / 720, large ? 9.7 : 8.5)}`} stroke={ink} strokeWidth={large ? 2.2 : 2} strokeLinecap="round" />
      <Path d={`M20 20 ${handEnd(time.minute / 60, 13)}`} stroke={ink} strokeWidth={large ? 1.4 : 2} strokeLinecap="round" />
      <Circle cx={20} cy={20} r={1.75} fill={ink} />
    </Svg>
  );
}

/** Monday to Sunday; the days it runs are inked. */
function WeekDots({ days }: Readonly<{ days: readonly number[] }>) {
  return (
    <View style={styles.week}>
      {SIMPLE_SCHEDULE_WEEKDAYS.map((day) => <View key={day} style={[styles.day, days.includes(day) ? styles.dayOn : null]} />)}
    </View>
  );
}

/** What comes along as text, drawn as the small page it is. The row beside it says the same in words. */
export function PagePicture(props: Readonly<{ title: string; text: string }>) {
  return (
    <View style={styles.picture} accessibilityElementsHidden importantForAccessibility="no-hide-descendants" aria-hidden>
      <View style={styles.page}>
        <Text numberOfLines={1} maxFontSizeMultiplier={1} style={styles.pageTitle}>{props.title}</Text>
        <Text numberOfLines={8} ellipsizeMode="clip" maxFontSizeMultiplier={1} style={styles.pageText}>{props.text}</Text>
      </View>
    </View>
  );
}

/** A rule it keeps to, as something it was told. */
export function RulePicture() {
  const { theme } = useUnistyles();
  return <View style={styles.picture}><Svg width={26} height={22} viewBox="0 0 26 22">
      <Path fill={theme.colors.text.tertiary} d="M10.6 1.2 11.4 3C8.300 4.700 6.600 7 6.300 9.600c.5-.2 1-.3 1.500-.3 2.400 0 4.200 1.800 4.200 4.300 0 2.600-1.900 4.600-4.700 4.600C4.100 18.200 2 15.800 2 12.100 2 7.200 5 3.300 10.600 1.200Zm13 0 .8 1.800c-3.100 1.700-4.800 4-5.100 6.600.5-.2 1-.3 1.500-.3 2.400 0 4.200 1.800 4.200 4.300 0 2.600-1.900 4.600-4.700 4.600-3.200 0-5.300-2.400-5.300-6.100 0-4.900 3-8.800 8.600-10.900Z" />
    </Svg></View>;
}

const styles = StyleSheet.create((theme) => ({
  picture: { width: TEMPLATE_PICTURE_PX, height: 54, alignItems: 'center', justifyContent: 'center', gap: 7 },
  week: { flexDirection: 'row', gap: 2.5 },
  day: { width: 4, height: 4, borderRadius: 2, backgroundColor: theme.colors.text.tertiary, opacity: 0.45 },
  dayOn: { backgroundColor: theme.colors.text.primary, opacity: 1 },
  stack: { height: 36, justifyContent: 'flex-end', alignItems: 'center', gap: 3 },
  stackItem: { height: 9, borderRadius: 3, borderWidth: 1.25, borderColor: theme.colors.text.secondary, backgroundColor: theme.colors.edge.floatingFill },
  page: {
    width: 46,
    height: 54,
    paddingVertical: 6,
    paddingHorizontal: 5,
    gap: 1,
    borderRadius: 5,
    overflow: 'hidden',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.colors.border.default,
    backgroundColor: theme.colors.edge.floatingFill,
  },
  // A picture of a page, not text to read: its size belongs to the drawing.
  pageTitle: { flexShrink: 0, fontSize: 4.5, lineHeight: 6, fontWeight: '700', color: theme.colors.text.primary },
  pageText: { fontSize: 4, lineHeight: 5.5, letterSpacing: 0, color: theme.colors.text.secondary },
}));
