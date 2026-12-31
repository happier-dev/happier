/**
 * Which body a Rhythm Style draws, decided once and kept light: the widget's dispatch, its first read and the caption
 * declaration read it before the body's code has loaded.
 */
export type UsageCalendarArtStyle =
  | 'ninetyPlanets'
  | 'streakThread'
  | 'weeksSkyline'
  | 'daysOnSurface'
  | 'ringedStreaks'
  | 'aroundPeriod';

export const USAGE_RHYTHM_CHART_STYLE_NAME = {
  sky: 'usage.board.charts.inputSky',
  weekTide: 'usage.board.charts.inputWeekTide',
  daylight: 'usage.board.charts.inputDaylight',
} as const;

export const CALENDAR_STYLE_NAME = {
  ninetyPlanets: 'usage.board.charts.inputPlanets',
  streakThread: 'usage.board.charts.inputThread',
  weeksSkyline: 'usage.board.charts.inputSkyline',
  daysOnSurface: 'usage.board.charts.inputSurface',
  ringedStreaks: 'usage.board.charts.inputRings',
  aroundPeriod: 'usage.board.charts.inputPeriodOrbit',
} as const satisfies Record<UsageCalendarArtStyle, string>;

/** A Recap Style that names its own card: Personal records is not "Recap", before or after its body reads (VISUAL-344 D4). */
export const USAGE_RECORDS_STYLE_NAME = 'usage.board.charts.inputPersonalRecords';

/** The Project ledger's drawn Style is not a ledger: it names its three columns. */
export const USAGE_WORK_FLOW_STYLE_NAME = 'usage.board.work.flowTitle';

/** Outcomes shows its parts as cards of their own (lab `d2work` A, `d2views` COST): each names the question it answers, not "Outcomes". */
const USAGE_WORK_OUTCOMES_STYLE_NAME = {
  bought: 'usage.board.work.boughtTitle',
  perPr: 'usage.board.work.prLabel',
  sessionToMerge: 'usage.board.work.sessionToMerge',
  sessionsToPrs: 'usage.board.work.funnelLabel',
} as const;

/** Costs shows the money by its basis as a card of its own (lab `d2views` COST). */
export const USAGE_COST_BASIS_STYLE_NAME = 'usage.board.page.basisTitle';

/** The card name a widget's Style gives it, decided before the body reads, so the frame title never changes on arrival. */
export function usageStyleCardName(widgetId: string, style: string | undefined) {
  if (widgetId === 'usage_rhythm') return usageRhythmStyleName(style);
  if (widgetId === 'usage_project_ledger') return style === 'workFlow' ? USAGE_WORK_FLOW_STYLE_NAME : null;
  if (widgetId === 'usage_outcomes') return style !== undefined && Object.hasOwn(USAGE_WORK_OUTCOMES_STYLE_NAME, style)
    ? USAGE_WORK_OUTCOMES_STYLE_NAME[style as keyof typeof USAGE_WORK_OUTCOMES_STYLE_NAME] : null;
  if (widgetId === 'usage_cost_facts') return style === 'basis' ? USAGE_COST_BASIS_STYLE_NAME : null;
  return widgetId === 'usage_recap' && style === 'personalRecords' ? USAGE_RECORDS_STYLE_NAME : null;
}

export function usageRhythmStyleName(style: string | undefined) {
  if (style === undefined) return null;
  if (Object.hasOwn(USAGE_RHYTHM_CHART_STYLE_NAME, style)) {
    return USAGE_RHYTHM_CHART_STYLE_NAME[style as keyof typeof USAGE_RHYTHM_CHART_STYLE_NAME];
  }
  return isUsageCalendarArtStyle(style) ? CALENDAR_STYLE_NAME[style] : null;
}
export const USAGE_CALENDAR_ART_STYLES: readonly UsageCalendarArtStyle[] = [
  'ninetyPlanets',
  'streakThread',
  'weeksSkyline',
  'daysOnSurface',
  'ringedStreaks',
  'aroundPeriod',
];
export function isUsageCalendarArtStyle(
  style: string | undefined,
): style is UsageCalendarArtStyle {
  return (
    style !== undefined &&
    (USAGE_CALENDAR_ART_STYLES as readonly string[]).includes(style)
  );
}

/** Rhythm's original form (the calendar beside the weekday × hour grid); every other Style draws its own body. */
export function isUsageRhythmOriginalStyle(style: string | undefined): boolean {
  return style === undefined || style === 'heatmap' || style === 'weekdayHour';
}
