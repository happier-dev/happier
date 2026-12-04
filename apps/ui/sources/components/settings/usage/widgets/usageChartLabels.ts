import type {
  HappierPublicProfileUsageLabels, PublicUsageOriginalLabels, UsageAtmosphereLabels, UsageCalendarLabels, UsageConstellationLabels,
  UsageCrewLabels, UsageDayLabels, UsageDaylightLabels, UsageMachinesLabels, UsageMoonsLabels, UsageOrbitLabels, UsagePortraitLabels,
  UsageProjectsLabels, UsageRingsLabels, UsageRiverLabels, UsageRiverModel, UsageRunLengthLabels, UsageShippedLabels, UsageSkyLabels, UsageSurfaceLabels,
  UsageWeekTideLabels,
} from '@happier-dev/plugin-ui/presentation';
import { resolveUsageCalendarInstant } from '@happier-dev/protocol/usage/usageCalendar';
import type { UsageQuery } from '@happier-dev/protocol/inputs/usageQuery';
import { t } from '@/text';
import { formatTokenCount } from '@/utils/format/usageNumbers';
import { usageAgentTitle } from '@/sync/domains/usage/usageLabels';
import { usageChartClock, usageChartDateLabels, usageChartPercent, usageChartValuesLabels, usageChartWeekdays } from './usageChartHost';
import { formatUsageDuration } from './usageHowYouWorkPresentation';

/** Original shared forms bind the same Usage wording to already admitted public facts. */
export function usagePublicOriginalLabels(query: Pick<UsageQuery, 'timeZoneOffsetMinutes'>, period: string): PublicUsageOriginalLabels {
  const dates = usageChartDateLabels(query);
  const levels = usageActivityLevelNames();
  return {
    metrics: {
      tokens: t('publicIdentity.publicData.fields.tokens'), activeDays: t('publicIdentity.publicData.fields.activeDays'),
      agentTimeMs: t('usage.board.page.agentTime'), mergedPrs: t('publicIdentity.publicData.fields.mergedPrs'),
      currentStreakDays: t('publicIdentity.publicData.fields.currentStreak'), bestStreakDays: t('publicIdentity.publicData.fields.bestStreak'),
      peakParallel: t('publicIdentity.publicData.fields.peakParallel'),
    },
    formatMetric: (kind, value) => kind === 'agentTimeMs' ? formatUsageDuration(value) : kind === 'tokens' ? formatTokenCount(value) : value.toLocaleString(),
    activityLevel: t('publicIdentity.page.activityLevel'), level: value => levels[value] ?? t('common.unavailable'),
    tokensFromParts: t('usage.board.page.tokensFromParts'),
    date: dates.short, weekdays: usageChartWeekdays(), clock: usageChartClock,
    showValues: t('usage.board.charts.showValues'), hideValues: t('usage.board.charts.hideValues'),
    agentMix: t('publicIdentity.publicData.fields.agentMix'), sourceSplit: t('publicIdentity.publicData.fields.sourceSplit'), percent: usageChartPercent,
    source: execution => execution === 'happier' ? t('usage.board.page.executionHappier') : execution === 'outside'
      ? t('usage.board.page.executionOutside') : t('usage.board.page.executionUnknown'),
    coverage: { title: t('usage.widgets.usage_source_coverage'), columns: [t('usage.widgets.usage_sources'), t('usage.widgets.usage_source_coverage')],
      status: status => status === 'complete_for_supplied_facts' ? t('usage.board.sources.coverageAvailable') : status === 'partial'
        ? t('usage.board.page.factIncomplete') : status === 'unknown' ? t('usage.board.sources.coverageUnknown') : t('common.unavailable'),
      method: method => method === 'runtime' ? t('usage.board.page.sourceKindMeasured') : method === 'logs'
        ? t('usage.board.page.sourceKindFromLogs') : method === 'context_only' ? t('usage.board.charts.coverageContextOnlyShort')
          : method === 'unknown' ? t('usage.board.sources.coverageUnknown') : t('usage.widgets.usage_sources'),
    },
    footprint: { title: t('usage.board.howYouWork.footprintInsufficientTitle'), reason: t('usage.board.howYouWork.footprintInsufficientReason'),
      accounted: t('usage.board.howYouWork.footprintAccounted'), tokensUnit: t('usage.tokens').toLocaleLowerCase(),
      proxy: t('usage.board.howYouWork.footprintProxy'), proxyDetail: t('usage.board.howYouWork.footprintProxyDetail'),
      methodTitle: t('usage.board.howYouWork.footprintMethodTitle'), methodBody: t('usage.board.howYouWork.footprintMethodBody') },
    period,
  };
}

/**
 * The app's wording for the shared chart bodies, built once for every consumer: private Usage
 * widgets and the owner's public profile preview read the same labels.
 */
export function usageSkyLabels(input: Readonly<{
  query: Pick<UsageQuery, 'timeZoneOffsetMinutes'>; metricName: string; formatValue: (value: number) => string;
  colourBy: 'intensity' | 'leadingAgent';
  streakMeasure?: string;
  streakLowerBound?: boolean;
}>): UsageSkyLabels {
  const dates = usageChartDateLabels(input.query);
  const nameStreakMeasure = (label: string) => input.streakMeasure ? `${label} · ${input.streakMeasure}` : label;
  const streakLabel = (days: number, best: boolean, exactLabel: () => string) => nameStreakMeasure(input.streakLowerBound
    ? `${t(best ? 'usage.board.charts.recordStreak' : 'usage.summary.currentStreak')} · ${t('usage.board.page.atLeast')} ${t('usage.board.charts.daysCount', { count: days })}`
    : exactLabel());
  return {
    formatValue: input.formatValue, month: dates.month, day: dates.day,
    incomplete: t('usage.board.charts.coveragePartialShort'),
    levels: { quiet: t('usage.board.charts.levelQuiet'), steady: t('usage.board.charts.levelSteady'), busy: t('usage.board.charts.levelBusy'), busiest: t('usage.board.charts.levelBusiest') },
    streakBestOngoing: (days) => streakLabel(days, true, () => t('usage.board.charts.streakBestOngoing', { count: days })),
    streakBest: (days) => streakLabel(days, true, () => t('usage.board.charts.streakBest', { count: days })),
    streakNow: (days) => streakLabel(days, false, () => t('usage.board.charts.streakNow', { count: days })),
    streakShort: (days, best) => streakLabel(days, best, () => t(
      best ? 'usage.board.charts.streakShortBest' : 'usage.board.charts.streakShort', { count: days },
    )),
    key: { tie: t('usage.board.charts.tie'), notAttributed: t('usage.board.charts.notAttributed'), noActivity: t('usage.board.charts.noActivity'),
      notRecorded: t('usage.board.charts.notRecorded'), quieter: t('usage.board.charts.quieter'), busier: t('usage.board.charts.busier'),
      runs: t('usage.board.charts.skyKeyRuns'), average: t('usage.board.charts.skyKeyAverage') },
    caption: input.colourBy === 'leadingAgent' ? t('usage.board.charts.skyCaptionAgent', { metric: input.metricName }) : t('usage.board.charts.skyCaptionIntensity'),
    values: { ...usageChartValuesLabels(), dateColumn: t('usage.board.charts.dateColumn'), valueColumn: input.metricName, leaderColumn: t('usage.board.charts.leaderColumn'),
      noActivity: t('usage.board.charts.noActivity'), notRecorded: t('usage.board.charts.notRecorded'), tie: t('usage.board.charts.tie'), notAttributed: t('usage.board.charts.notAttributed') },
  };
}

export function usageOrbitLabels(): UsageOrbitLabels {
  return { percent: usageChartPercent, unknown: (names) => t('usage.board.charts.shareUnknown', { names }), unknownAgent: usageAgentTitle(''), other: t('usage.modelMix.other'),
    values: { ...usageChartValuesLabels(), agentColumn: t('usage.board.charts.agentColumn'), shareColumn: t('usage.board.charts.shareColumn') } };
}

/** `activeDays` is the period's active-day total when known; Agent days then read "12 of 40". */
export function usageCrewLabels(activeDays: number | null): UsageCrewLabels {
  return { percent: usageChartPercent, unknownAgent: usageAgentTitle(''),
    days: (days) => activeDays === null ? t('usage.board.charts.daysCount', { count: days }) : t('usage.board.charts.daysOf', { count: days, total: activeDays }) };
}

export function usagePlanetLabels(streakLowerBound = false): UsagePortraitLabels {
  return { rows: { light: t('usage.board.charts.planetLight'), halo: t('usage.board.charts.planetHalo'), trail: t('usage.board.charts.planetTrail') },
    activeDays: (active, of) => t('usage.board.charts.daysOf', { count: active, total: of }), peak: (count) => t('usage.board.charts.upToAtOnce', { count }),
    streak: (days) => streakLowerBound
      ? days === 0 ? t('usage.board.charts.notRecorded')
        : `${t('usage.board.page.atLeast')} ${t('usage.board.charts.daysCount', { count: days })}`
      : t('usage.board.charts.dayStreak', { count: days }), notShared: t('usage.board.charts.notRecorded'),
    lightNote: t('usage.board.charts.planetLightNote'), lightRest: t('usage.board.charts.planetLightRest'), haloNote: t('usage.board.charts.planetHaloNote'),
    haloRest: t('usage.board.charts.planetHaloRest'), trailNote: (best) => best === null ? t('usage.board.charts.planetTrailNoteNoBest')
      : streakLowerBound ? `${t('usage.board.charts.recordStreak')} · ${t('usage.board.page.atLeast')} ${t('usage.board.charts.daysCount', { count: best })}`
      : t('usage.board.charts.planetTrailNote', { count: best }),
    trailRest: t('usage.board.charts.planetTrailRest') };
}

export function usageShippedLabels(query: Pick<UsageQuery, 'timeZoneOffsetMinutes'>, colourBy: UsageShippedLabels['colourBy']): UsageShippedLabels {
  const dates = usageChartDateLabels(query);
  return { week: dates.short, noDate: t('usage.board.charts.noDate'), countLine: (count) => t('usage.board.charts.shippedCount', { count }),
    mixed: t('usage.board.charts.mixed'), noMergeDate: t('usage.board.charts.noMergeDate'), colourBy,
    values: { ...usageChartValuesLabels(), weekColumn: t('usage.board.charts.weekColumn'), countColumn: t('usage.board.charts.countColumn') } };
}

/** Wording shared by the calendar bodies (Ninety planets, Streak thread, Weeks, Around the period, Days on the surface, Rings). */
export function usageCalendarLabels(query: Pick<UsageQuery, 'timeZoneOffsetMinutes'>): UsageCalendarLabels {
  const dates = usageChartDateLabels(query);
  const initials = t('usage.board.charts.weekdayInitials').split(',');
  return {
    month: dates.month, day: dates.day, short: dates.short,
    weekdayInitials: [initials[0] ?? '', initials[1] ?? '', initials[2] ?? '', initials[3] ?? '', initials[4] ?? '', initials[5] ?? '', initials[6] ?? ''],
    levels: { quiet: t('usage.board.charts.levelQuiet'), steady: t('usage.board.charts.levelSteady'), busy: t('usage.board.charts.levelBusy'), busiest: t('usage.board.charts.levelBusiest') },
    noActivity: t('usage.board.charts.noActivity'), notRecorded: t('usage.board.charts.notRecorded'),
    quieter: t('usage.board.charts.quieter'), busier: t('usage.board.charts.busier'),
    best: (count) => t('usage.board.charts.streakBestDays', { count }), now: (count) => t('usage.board.charts.streakNowDays', { count }),
    ongoingBest: (count) => t('usage.board.charts.streakOngoingBest', { count }),
    values: { ...usageChartValuesLabels(), dateColumn: t('usage.board.charts.dateColumn'), levelColumn: t('usage.board.charts.levelColumn'),
      weekColumn: t('usage.board.charts.weekColumn'), activeDaysColumn: t('usage.board.charts.activeDaysColumn') },
  };
}

export function usageSurfaceLabels(query: Pick<UsageQuery, 'timeZoneOffsetMinutes'>): UsageSurfaceLabels {
  return { ...usageCalendarLabels(query), lit: (count, total) => t('usage.board.charts.daysLit', { count, total }) };
}

export function usageRingsLabels(query: Pick<UsageQuery, 'timeZoneOffsetMinutes'>): UsageRingsLabels {
  return { ...usageCalendarLabels(query), noRuns: t('usage.board.charts.noStreakRings') };
}

export function usageMoonsLabels(): UsageMoonsLabels {
  return { percent: usageChartPercent, unknownAgent: usageAgentTitle(''),
    days: (count, total) => t('usage.board.charts.daysOf', { count, total }),
    caption: (daysShared) => daysShared ? t('usage.board.charts.moonsCaptionDays') : t('usage.board.charts.moonsCaption'),
    values: { ...usageChartValuesLabels(), agentColumn: t('usage.board.charts.agentColumn'), shareColumn: t('usage.board.charts.shareColumn'),
      daysColumn: t('usage.board.charts.daysColumn') } };
}

export function usageMachinesLabels(): UsageMachinesLabels {
  return { percent: usageChartPercent,
    // The owner has no witnessed kind taxonomy yet; an unnamed kind is said as Unknown, never guessed.
    kind: (kind, count) => `${kind === 'unknown' ? t('usage.board.charts.machineKindUnknown') : kind}${count > 1 ? ` ×${count}` : ''}`,
    unavailable: t('usage.board.charts.machinesUnavailable'), empty: t('usage.board.charts.machinesEmpty'),
    values: { ...usageChartValuesLabels(), kindColumn: t('usage.board.charts.kindColumn'), countColumn: t('usage.board.charts.countColumn'),
      shareColumn: t('usage.board.charts.shareColumn') } };
}

export function usageProjectsLabels(): UsageProjectsLabels {
  return { empty: t('usage.board.charts.projectsEmpty') };
}

export function usageAtmosphereLabels(query: Pick<UsageQuery, 'timeZoneOffsetMinutes'>): UsageAtmosphereLabels {
  const dates = usageChartDateLabels(query);
  const offset = query.timeZoneOffsetMinutes ?? 0;
  const peak = (count: number, partial = false) => partial
    ? `${t('usage.board.charts.atOnceCount', { count })} · ${t('usage.board.charts.coveragePartialShort')}`
    : t('usage.board.charts.upToAtOnce', { count });
  return { week: (startMs) => dates.short(resolveUsageCalendarInstant(startMs, offset).date), peak,
    firstWeek: t('usage.board.charts.atmosphereFirstWeek'),
    caption: (count, partial) => count === null ? t('usage.board.charts.atmosphereCaption')
      : partial ? `${t('usage.board.charts.atmosphereCaption')} ${peak(count, true)}.`
        : t('usage.board.charts.atmosphereCaptionPeak', { count }),
    values: { ...usageChartValuesLabels(), weekColumn: t('usage.board.charts.weekColumn'), peakColumn: t('usage.board.charts.peakColumn'),
      notRecorded: t('usage.board.charts.notRecorded') } };
}

function usageActivityLevelNames() {
  return [t('usage.board.charts.levelNone'), t('usage.board.charts.levelQuiet'), t('usage.board.charts.levelSteady'),
    t('usage.board.charts.levelBusy'), t('usage.board.charts.levelBusiest')];
}

export function usageWeekTideLabels(formatValue: (value: number) => string): UsageWeekTideLabels {
  const weekdays = usageChartWeekdays();
  return { weekdays, clock: usageChartClock,
    peak: (weekday, hour, value) => t('usage.board.charts.tidePeak', { when: `${weekdays[weekday]} ${usageChartClock(hour)}`, value: formatValue(value) }),
    values: { ...usageChartValuesLabels(), weekdayColumn: t('usage.board.charts.weekdayColumn'), formatValue, levelNames: usageActivityLevelNames() } };
}

export function usageDaylightLabels(metricName: string, formatValue: (value: number) => string, showPeak = true): UsageDaylightLabels {
  const window = (from: number, to: number) => `${usageChartClock(from)}–${usageChartClock(to)}`;
  return { clock: usageChartClock,
    night: (from, to, share) => share === null ? t('usage.board.charts.nightWindow', { window: window(from, to) })
      : t('usage.board.charts.nightWindowShare', { window: window(from, to), share: usageChartPercent(share) }),
    caption: (peak, share) => !showPeak ? t('usage.board.charts.daylightCaptionNoPeak')
      : peak === null ? (share === null ? t('usage.board.charts.daylightCaptionNoPeak') : t('usage.board.charts.daylightCaptionNightOnly', { share: usageChartPercent(share) }))
      : share === null ? t('usage.board.charts.daylightCaption', { hour: usageChartClock(peak) })
      : t('usage.board.charts.daylightCaptionNight', { hour: usageChartClock(peak), share: usageChartPercent(share) }),
    values: { ...usageChartValuesLabels(), hourColumn: t('usage.board.charts.hourColumn'), valueColumn: metricName,
      formatValue, levelNames: usageActivityLevelNames() } };
}

export function usageParallelLabels(): UsageDayLabels {
  return { unknownAgent: usageAgentTitle(''), peakOnlyCaption: t('usage.board.charts.peakOnlyCaption'), clock: usageChartClock,
    duration: formatUsageDuration, atOnce: t('usage.board.charts.atOnce'), turns: t('usage.board.charts.turns'), agentTime: t('usage.board.charts.agentTime'),
    peak: (count, at) => t('usage.board.charts.peakAt', { count, time: usageChartClock(at) }), peakCount: (count) => t('usage.board.charts.atOnceCount', { count }),
    peakLine: (at, byAgent) => `${usageChartClock(at)} · ${byAgent.map((entry) => `${entry.name} ${entry.count}`).join(', ')}`,
    waiting: t('usage.board.charts.waitingForYou'), caption: { lanes: t('usage.board.charts.lanesCaption'), dial: t('usage.board.charts.dialCaption') },
    values: { ...usageChartValuesLabels(), agentColumn: t('usage.board.charts.agentColumn'),
      agentTimeColumn: t('usage.board.charts.agentTime'), spansColumn: t('usage.board.charts.spansColumn'),
      formatSpan: (from, to) => `${usageChartClock(from)}–${usageChartClock(to)}` } };
}

export function usageRiverLabels(query: Pick<UsageQuery, 'timeZoneOffsetMinutes'>, model: Pick<UsageRiverModel, 'width'>,
  totals?: Pick<UsageRiverLabels['values'], 'totalColumn' | 'formatTotal'>): UsageRiverLabels {
  const { short } = usageChartDateLabels(query);
  const shareOnly = model.width === 'share';
  return { week: short, inline: (name, share, week) => `${name} ${usageChartPercent(share)} · ${week}`,
    caption: shareOnly ? t('usage.board.charts.riverShareCaption') : t('usage.board.charts.riverCaption'), unknownAgent: usageAgentTitle(''),
    // The axis marks a partial week itself ("Nov 5–Nov 8 · part week"), so the caption no longer says it (82B R5).
    partialWeek: (start, end) => t('usage.board.charts.partialWeek', { from: short(start), to: short(end) }),
    values: { ...usageChartValuesLabels(), weekColumn: t('usage.board.charts.weekColumn'),
      ...(!shareOnly ? totals : undefined), percent: usageChartPercent } };
}

export function usageConstellationLabels(nodesOnly: string): UsageConstellationLabels {
  return { kinds: { session: t('usage.board.charts.edgeSession'), run: t('usage.board.charts.edgeRun'), native: t('usage.board.charts.edgeNative') },
    arrowNote: t('usage.board.charts.edgeNote'), unknownStarts: (count) => t('usage.board.charts.unknownStarts', { count }),
    nodesOnly, unknownAgent: usageAgentTitle(''),
    values: { ...usageChartValuesLabels(), agentColumn: t('usage.board.charts.agentColumn'), shareColumn: t('usage.board.charts.shareColumn'),
      kindColumn: t('usage.board.charts.kindColumn'), countColumn: t('usage.board.charts.countColumn') } };
}

export function usageRunLengthLabels(caption: string): UsageRunLengthLabels {
  return { duration: formatUsageDuration, unknownAgent: usageAgentTitle(''),
    detail: (p90, samples) => t('usage.board.charts.runDetail', { p90: formatUsageDuration(p90), count: samples }),
    ticks: { minute: t('usage.board.charts.tickMinute'), tenMinutes: t('usage.board.charts.tickTenMinutes'),
      hour: t('usage.board.charts.tickHour'), fourHours: t('usage.board.charts.tickFourHours') },
    caption,
    values: { ...usageChartValuesLabels(), agentColumn: t('usage.board.charts.agentColumn'), medianColumn: t('usage.board.charts.median'),
      p90Column: t('usage.board.charts.p90'), samplesColumn: t('usage.board.charts.closedTurns'), formatCount: (count) => count.toLocaleString() } };
}

export function usageRecordsCaption(): string {
  return t('usage.board.charts.recordsCaption');
}

/** A whole-profile host supplies every chart's labels. New shared label keys make this owner incomplete at compile time. */
export function usagePublicChartLabels(query: Pick<UsageQuery, 'timeZoneOffsetMinutes'>, period: string): Required<HappierPublicProfileUsageLabels> {
  const original = usagePublicOriginalLabels(query, period);
  const recordTitles = { activeDays: original.metrics.activeDays, currentStreakDays: original.metrics.currentStreakDays,
    bestStreakDays: original.metrics.bestStreakDays, peakParallel: t('usage.board.charts.recordPeak'),
    longestTurnMs: t('usage.board.charts.recordLongestTurn') };
  return {
    chartLabel: widgetId => t(`usage.widgets.${widgetId}`), unavailable: t('publicIdentity.page.blockUnavailable'),
    original,
    sky: usageSkyLabels({ query, metricName: original.activityLevel, formatValue: original.level, colourBy: 'intensity' }),
    weekTide: usageWeekTideLabels(original.level),
    daylight: usageDaylightLabels(original.activityLevel, original.level, false),
    parallel: usageParallelLabels(),
    crew: usageCrewLabels(null),
    orbit: usageOrbitLabels(),
    river: model => usageRiverLabels(query, model),
    shipped: usageShippedLabels(query, 'accent'),
    constellation: usageConstellationLabels(original.agentMix),
    planet: usagePlanetLabels(),
    runLength: usageRunLengthLabels(t('usage.board.charts.runCaption')),
    galaxy: { label: t('usage.board.charts.inputGalaxy'), caption: t('usage.board.charts.galaxyCaption') },
    calendar: { ...usageSurfaceLabels(query), noRuns: usageRingsLabels(query).noRuns },
    moons: usageMoonsLabels(),
    machines: usageMachinesLabels(),
    projects: usageProjectsLabels(),
    atmosphere: usageAtmosphereLabels(query),
    records: {
      format: (kind, value) => ({
        title: recordTitles[kind],
        value: kind === 'longestTurnMs' ? formatUsageDuration(value) : kind === 'peakParallel' ? t('usage.board.charts.atOnceCount', { count: value })
          : t('usage.board.charts.daysCount', { count: value }),
        detail: period,
      }),
      caption: usageRecordsCaption(),
    },
  };
}

/**
 * The usage-over-time chart's name, said by the bucket its bars draw: a title never names a bucket the chart does not
 * draw ("Hourly usage" for Today, "Weekly usage" for a year). The Usage page card and the Environment's LLM calls card
 * both title the chart from here (design review N1, Usage ruling 11-26); the catalog and Gallery name the widget
 * without a bucket ("Usage over time", J-B78) until its body knows which it draws.
 */
export function usageSeriesTitle(granularity: UsageQuery['granularity']): string {
  switch (granularity) {
    case 'hour': return t('usage.board.page.hourlyUsage');
    case 'week': return t('usage.board.page.weeklyUsage');
    case 'month': return t('usage.board.page.monthlyUsage');
    default: return t('usage.board.page.dailyUsage');
  }
}
