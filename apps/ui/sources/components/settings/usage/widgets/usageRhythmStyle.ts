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
