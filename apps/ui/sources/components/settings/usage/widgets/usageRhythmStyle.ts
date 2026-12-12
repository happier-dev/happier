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
