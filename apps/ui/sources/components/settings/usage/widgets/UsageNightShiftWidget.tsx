import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { DotGrid, HappierDataMetric } from '@happier-dev/plugin-ui/presentation';
import { formatHappierDataValue } from '@happier-dev/plugin-ui/presentation';
import { Icon } from '@/components/ui/icons/Icon';
import { usageNightShiftStyles, USAGE_NIGHT_SHIFT_MARK_PX } from './usageBodyReadingRoom';
import { Text } from '@/components/ui/text/Text';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { useAccountSettingsScope } from '@/sync/store/settingsReadHooks';
import { useSettingActionFeedback } from '@/components/settings/shell/useSettingActionFeedback';
import { Typography } from '@/constants/Typography';
import { useWidgetFrameBodyCaption } from '@/components/widgets/frame/widgetFrameBodyCaption';
import { getAppFormattingLocale, formatWithCachedDateTimeFormatter } from '@/utils/datetime/cachedIntlFormatters';
import { t } from '@/text';
import { usageSignatureAccent } from '../usageAccent';
import { usageGridDatum, UsageGridValues } from '../usageGridPresentation';
import { usageChartValuesLabels } from './usageChartHost';
import { USAGE_SETTINGS } from '../usageSettings';
import { useCurrentUiContextLocalCommands, type CurrentUiContextCommandInvocation } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import { UsagePlanDisclosure } from './plans/UsagePlanParts';
import { UsageWidgetPageAuthorityContext, useUsageAccountSetting } from './usageWidgetPageContext';
import {
  UsageCoverageLine,
  useUsagePluginTheme,
  type UsageBodyProps,
  joinUsageCaption, useUsageCardCaptionFacts,
} from './usageBodyKit';
import {
  formatUsageDuration,
  formatUsageClockHour,
  formatUsageNightWindow,
  usageNightGridPresentation,
} from './usageHowYouWorkPresentation';

const weekdayLabel = (weekday: number) =>
  formatWithCachedDateTimeFormatter(
    new Date(Date.UTC(2024, 0, 7 + weekday)),
    undefined,
    { weekday: 'short', timeZone: 'UTC' },
  );

/**
 * "Night shift": agent work recorded inside the stated night hours, on the query's own clock. It is a
 * fact about when work was recorded, never a claim about whether anyone was asleep or away.
 */
export function UsageNightShiftWidget(props: UsageBodyProps) {
  const { theme } = useUnistyles();
  const chartTheme = useUsagePluginTheme();
  const night = props.slice.howYouWork?.nightShift ?? null;
  const accountLifetime = React.useContext(UsageWidgetPageAuthorityContext);
  const chosen = useUsageAccountSetting('usageNightHoursV1');
  const { setSetting, isCurrent } = useSettingActionFeedback({ serverId: props.serverId, accountLifetime });
  const foregroundScope = useAccountSettingsScope(accountLifetime === undefined);
  const settingsScope = accountLifetime?.scope ?? foregroundScope;
  const [draft, setDraft] = React.useState<{ startHour: number | null; endHour: number | null }>(() => chosen ?? { startHour: null, endHour: null });
  const [open, setOpen] = React.useState<'startHour' | 'endHour' | null>(null);
  React.useEffect(() => { setDraft(chosen ?? { startHour: null, endHour: null }); setOpen(null); }, [chosen, settingsScope]);
  const choose = async (endpoint: 'startHour' | 'endHour', id: string, invocation?: CurrentUiContextCommandInvocation) => {
    if (!isCurrent()) return false;
    setOpen(null);
    if (id === 'clear') {
      const accepted = await setSetting(USAGE_SETTINGS.settings.nightHours, null, { invocation });
      if (accepted && isCurrent()) setDraft({ startHour: null, endHour: null });
      return accepted;
    }
    const next = { ...draft, [endpoint]: Number(id) };
    if (next.startHour !== null && next.endHour !== null && next.startHour !== next.endHour) {
      return await setSetting(USAGE_SETTINGS.settings.nightHours,
        { startHour: next.startHour, endHour: next.endHour }, { invocation });
    }
    setDraft(next);
    return true;
  };
  const commands = useCurrentUiContextLocalCommands((['startHour', 'endHour'] as const).flatMap(endpoint => {
    const label = t(endpoint === 'startHour' ? 'usage.board.howYouWork.nightStart' : 'usage.board.howYouWork.nightEnd');
    return [
      { key: `menu:${endpoint}`, title: `${label}: ${t(open === endpoint ? 'common.close' : 'common.open')}`,
        invoke: () => { setOpen(current => current === endpoint ? null : endpoint); return true; } },
      ...Array.from({ length: 24 }, (_, hour) => hour)
        .filter(hour => draft[endpoint === 'startHour' ? 'endHour' : 'startHour'] !== hour)
        .map(hour => ({ key: `${endpoint}:${hour}`, title: `${label}: ${formatUsageClockHour(hour)}`,
          invoke: (_input: unknown, _context: ActionExecutorContext, invocation: CurrentUiContextCommandInvocation) => choose(endpoint, String(hour), invocation) })),
      { key: `${endpoint}:clear`, title: `${label}: ${t('usage.board.howYouWork.nightClear')}`,
        invoke: (_input: unknown, _context: ActionExecutorContext, invocation: CurrentUiContextCommandInvocation) => choose(endpoint, 'clear', invocation) },
    ];
  }));
  const controls = <View style={styles.controls}>
    {(['startHour', 'endHour'] as const).map(endpoint => <DropdownMenu key={endpoint}
      testID={`${props.testID}.${endpoint}`} open={open === endpoint} onOpenChange={value => {
        if (value !== (open === endpoint)) void commands.invoke(`menu:${endpoint}`);
      }}
      selectedId={draft[endpoint] === null ? null : String(draft[endpoint])}
      itemTrigger={{ title: t(endpoint === 'startHour' ? 'usage.board.howYouWork.nightStart' : 'usage.board.howYouWork.nightEnd'),
        placeholder: t('usage.board.howYouWork.nightChooseHour') }}
      items={[...Array.from({ length: 24 }, (_, hour) => ({ id: String(hour), title: formatUsageClockHour(hour),
        disabled: draft[endpoint === 'startHour' ? 'endHour' : 'startHour'] === hour })),
        { id: 'clear', title: t('usage.board.howYouWork.nightClear') }]}
      onSelect={id => { void commands.invoke(`${endpoint}:${id}`); }} />)}
  </View>;
  const buckets =
    props.slice.howYouWork?.activity?.weekdayHourBuckets ??
    props.slice.accounting?.activity?.weekdayHourBuckets;
  const accent = usageSignatureAccent(theme);
  const grid = React.useMemo(
    () =>
      night && buckets
        ? usageNightGridPresentation({
            buckets,
            night,
            accentColor: accent,
            emptyColor: theme.colors.surface.inset,
            weekdayLabel,
            eventsLabel: (count) => t('usage.eventsCount', { count, shown: formatHappierDataValue(count, getAppFormattingLocale()) }),
          })
        : null,
    [night, buckets, accent, theme.colors.surface.inset],
  );
  const { period } = useUsageCardCaptionFacts(props.query);
  useWidgetFrameBodyCaption(joinUsageCaption(period));
  if (!night) {
    // Unknown hours are one quiet line with the choice behind it, never a form at rest in the report (77B V14): what
    // Night shift counts and the two hours open from that line.
    return (
      <View style={usageNightShiftStyles.body} testID={`${props.testID}.empty`}>
        {/* The line is the hour picker's entry, named as the control (ruling 1204 22:18Z); what it counts opens with it. */}
        {/* A quiet dependency line, not a semibold title that outweighs the report's facts above it (GO 344 RI N1). */}
        <UsagePlanDisclosure testID={`${props.testID}.hours`} title={t('usage.board.howYouWork.nightHoursSet')} dependency>
          <Text style={styles.reason}>{t('usage.board.howYouWork.nightUnknownReason')}</Text>
          {controls}
        </UsagePlanDisclosure>
      </View>
    );
  }
  const window = formatUsageNightWindow(night, props.query.timeZoneOffsetMinutes ?? 0);
  const observedDuration = night.observedBusyMs !== null;
  const value = observedDuration ? formatUsageDuration(night.observedBusyMs!)
    : night.recordedActivityCount !== null ? t('usage.board.howYouWork.eventCount', { count: night.recordedActivityCount })
      : t('usage.board.howYouWork.notRecorded');
  return (
    <View style={usageNightShiftStyles.body} testID={`${props.testID}.night`}>
      <View style={usageNightShiftStyles.hero}>
        <Icon name="moon" size={USAGE_NIGHT_SHIFT_MARK_PX} color={accent} />
        <View style={usageNightShiftStyles.heroText}>
          <HappierDataMetric theme={chartTheme} size="hero" testID={`${props.testID}.headline`}
            label={window} value={value}
            caption={observedDuration
              ? t('usage.board.howYouWork.nightBusySub', { window })
              : t('usage.board.howYouWork.nightEventsSub', { window })} />
          {night.observedBusyMs !== null &&
          night.recordedActivityCount !== null ? (
            <Text style={styles.note}>
              {t('usage.board.howYouWork.eventCount', {
                count: night.recordedActivityCount,
              })}
            </Text>
          ) : null}
        </View>
      </View>
      {grid ? (
        <>
          <DotGrid
            testID={`${props.testID}.grid`}
            theme={chartTheme}
            showReadout={false}
            {...grid}
            datumOfCell={usageGridDatum(grid.label)}
          />
          <UsageGridValues theme={chartTheme} label={grid.label} cells={grid.cells} valueColumn={t('usage.events')}
            labels={usageChartValuesLabels()} testID={`${props.testID}.grid`} />
        </>
      ) : null}
      {/* Known hours are a quiet fact with Change behind it, never a form above the result. */}
      <UsagePlanDisclosure testID={`${props.testID}.hours`} title={t('usage.board.howYouWork.nightHoursTitle')}
        meta={`${formatUsageClockHour(night.startHour)}–${formatUsageClockHour(night.endHour)}`}>
        {controls}
      </UsagePlanDisclosure>
      <UsageCoverageLine
        testID={`${props.testID}.coverage`}
        slice={props.slice}
        sources={['accounting', 'how_you_work']}
        onRetry={props.model.refresh}
      />
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  controls: { gap: theme.space.s4, minWidth: 0 },
  reason: { ...Typography.variant('body'), color: theme.colors.text.secondary },
  note: {
    ...Typography.variant('meta'),
    color: theme.colors.text.tertiary,
    fontVariant: ['tabular-nums'],
  },
}));
