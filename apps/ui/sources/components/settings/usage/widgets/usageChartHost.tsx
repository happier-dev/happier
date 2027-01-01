import * as React from 'react';
import { PixelRatio } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import {
  usagePlanetMeridianWeight,
  type UsageChartAgent,
  type UsageChartPaint,
  type UsageChartValuesLabels,
  type UsagePlanetSlot,
  type UsagePlanetSpec,
} from '@happier-dev/plugin-ui/presentation';
import {
  createPlanetScene,
  planetLightForProgress,
} from '@happier-dev/brand/planet';
import { PlanetCanvas } from '@/components/atmosphere/PlanetCanvas';
import { t } from '@/text';
import { formatTokenCount, formatUsageCost } from '@/utils/format/usageNumbers';
import { formatUsageCalendarDate } from '@/sync/domains/usage/usageCalendarPresentation';
import { resolveUsageCalendarDateStart } from '@happier-dev/protocol/usage/usageCalendar';
import type {
  UsageQuery,
  UsagePresentationMetric,
} from '@happier-dev/protocol/inputs/usageQuery';
import { getAppFormattingLocale } from '@/utils/datetime/cachedIntlFormatters';
import { useUsageAgentColor, useUsageChartPaint } from '../usageAccent';
import {
  UsageAgentMark,
  usageAgentTitle,
  useUsagePluginTheme,
} from './usageBodyKit';
import { formatUsageDuration } from './usageHowYouWorkPresentation';
export { formatUsageSharePercent as usageChartPercent } from '@happier-dev/protocol/usage/usageFormatting';
// The charts' clock is the person's, as Rhythm reads it (USAGE 346 D5); the public profile keeps the protocol's 24 h one.
export { formatUsageClockLabel as usageChartClock } from '@/sync/api/account/formatUsageRhythmLabel';

/**
 * The app's side of the shared Usage chart bodies: Agent identities from the catalog, the Usage accent and card
 * paper, the Brand planet through the canonical planet canvas, and localized wording. Bodies stay pure.
 */
export function useUsageChartHost(serverId: string | null, agentColorOverride?: (agentId: string) => string): {
  theme: ReturnType<typeof useUsagePluginTheme>;
  paint: UsageChartPaint;
  agent: (agentId: string) => UsageChartAgent;
  renderPlanet: UsagePlanetSlot;
} {
  const { theme } = useUnistyles();
  const pluginTheme = useUsagePluginTheme();
  const paint = useUsageChartPaint();
  const pageAgentColor = useUsageAgentColor();
  const agentColor = agentColorOverride ?? pageAgentColor;
  const agent = React.useCallback(
    (agentId: string): UsageChartAgent => ({
      id: agentId,
      name: usageAgentTitle(agentId),
      color: agentColor(agentId),
      mark: <UsageAgentMark agentId={agentId} serverId={serverId} size={16} />,
    }),
    [agentColor, serverId],
  );
  const renderPlanet = React.useCallback<UsagePlanetSlot>(
    (spec) => <UsageChartPlanet spec={spec} dark={theme.dark} />,
    [theme.dark],
  );
  return { theme: pluginTheme, paint, agent, renderPlanet };
}

/** A chart's Brand planet: the canonical planet canvas, a phase mark at small sizes, or the planet with data on its surface. */
function UsageChartPlanet({
  spec,
  dark,
}: Readonly<{ spec: UsagePlanetSpec; dark: boolean }>) {
  const theme = dark ? 'dark' : 'light';
  const dpr = PixelRatio.get();
  const light =
    spec.light === undefined ? undefined : planetLightForProgress(spec.light);
  const ink = spec.ink || undefined;
  const meridianKey = spec.meridians?.join(',');
  const dots = React.useMemo(() => {
    if (spec.mark && !meridianKey) return null;
    const { body, haze } = createPlanetScene({
      theme,
      R: spec.radius,
      cx: spec.size / 2,
      cy: spec.size / 2,
      view: { w: spec.size, h: spec.size },
      rotate: spec.rotate,
      mirror: false,
      ...(meridianKey ? { fullness: 1, halo: 0, tail: 0 } : {
        dpr,
        fullness: spec.night ?? 0,
        halo: spec.halo,
        tail: spec.tail,
        rise: spec.rise,
      }),
      style: spec.style,
      field: { around: 0, over: 0 },
      ...(light ? { light } : {}),
    });
    return meridianKey ? body.map((dot) => ({
      ...dot,
      opacity: dot.opacity * usagePlanetMeridianWeight(spec, dot.x),
    })) : [...body, ...haze];
    // The meridian weights are value-keyed; the spec object is rebuilt on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    dpr,
    meridianKey,
    spec.halo,
    spec.light,
    spec.mark,
    spec.night,
    spec.radius,
    spec.rise,
    spec.rotate,
    spec.size,
    spec.style,
    spec.tail,
    theme,
  ]);
  if (dots)
    return (
      <PlanetCanvas
        width={spec.size}
        height={spec.size}
        dots={dots}
        ink={ink}
      />
    );
  return (
    <PlanetCanvas
      width={spec.size}
      height={spec.size}
      ink={ink}
      mark={{
        size: spec.size,
        theme,
        halo: spec.halo,
        ...(light ? { light } : {}),
      }}
    />
  );
}

export const usageChartValuesLabels = (): UsageChartValuesLabels => ({
  show: t('usage.board.charts.showValues'),
  hide: t('usage.board.charts.hideValues'),
});

/** "Mon 7". US English alone turns the pair round ("7 Mon"); every other language keeps its own order. */
export function usageChartDayLabel(atMs: number, offset: number): string {
  const text = (options: Intl.DateTimeFormatOptions) => formatUsageCalendarDate(atMs, offset, options);
  return getAppFormattingLocale().startsWith('en') ? `${text({ weekday: 'short' })} ${text({ day: 'numeric' })}`
    : text({ weekday: 'short', day: 'numeric' });
}

/** "Jul", "Tue 18 Aug", "13 Jul", "Mon 7" on the query's own calendar. */
export function usageChartDateLabels(
  query: Pick<UsageQuery, 'timeZoneOffsetMinutes'>,
) {
  const offset = query.timeZoneOffsetMinutes ?? 0;
  const at = (date: string) => resolveUsageCalendarDateStart(date, offset);
  return {
    month: (date: string) =>
      formatUsageCalendarDate(at(date), offset, { month: 'short' }),
    day: (date: string) =>
      formatUsageCalendarDate(
        at(date),
        offset,
        { weekday: 'short', day: 'numeric', month: 'short' },
      ),
    short: (date: string) =>
      formatUsageCalendarDate(
        at(date),
        offset,
        { day: 'numeric', month: 'short' },
      ),
    weekday: (date: string) => usageChartDayLabel(at(date), offset),
  };
}

/** Monday-first weekday names (the tide's rows). */
export function usageChartWeekdays(): readonly [
  string,
  string,
  string,
  string,
  string,
  string,
  string,
] {
  const name = (mondayIndex: number) =>
    formatUsageCalendarDate(Date.UTC(2024, 0, 1 + mondayIndex), 0, {
      weekday: 'short',
    });
  return [name(0), name(1), name(2), name(3), name(4), name(5), name(6)];
}

/** A presentation metric's value in its own unit; one formatter per unit, never another metric's. */
export type UsageChartMetric = UsagePresentationMetric;
export function formatUsageChartMetric(
  metric: UsageChartMetric,
  value: number,
  currency: string | null,
): string {
  switch (metric) {
    case 'tokens':
      return formatTokenCount(value);
    case 'cost':
      return currency === null ? t('common.unavailable') : formatUsageCost(value, currency);
    case 'busy':
      return formatUsageDuration(value);
    case 'sessions':
      return t('usage.board.charts.sessionsCount', {
        count: Math.round(value),
      });
    case 'steering':
      return t('usage.board.charts.steersCount', { count: Math.round(value) });
    case 'peakParallel':
      return t('usage.board.charts.atOnceCount', { count: Math.round(value) });
  }
}

/** A chart's measure by name. How a token total was added up is the header Details' to say, never the name's (80B M2). */
export function usageChartMetricName(metric: UsageChartMetric): string {
  return t(`usage.board.charts.metric_${metric}`);
}

/**
 * What a card's days show, said in its caption. An active day is a day with recorded usage (`isUsageActiveDay`), so
 * every card that counts active days or streaks says "Days with usage". Sky lights days by its chosen measure and names it.
 */
export function usageActiveDayBasis(basis: UsageChartMetric | 'usage'): string {
  return t(`usage.board.charts.activeBasis_${basis}`);
}
