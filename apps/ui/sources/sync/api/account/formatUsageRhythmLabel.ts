import { formatUsageCalendarDate } from '@/sync/domains/usage/usageCalendarPresentation';

export function formatUsageWeekdayLabel(weekday: number): string {
    return formatUsageCalendarDate(Date.UTC(2024, 0, 7 + weekday), 0, { weekday: 'short' });
}

export function formatUsageHourLabel(hour: number): string {
    return formatUsageCalendarDate(Date.UTC(2024, 0, 1, hour), 0, { hour: 'numeric' });
}

/**
 * A time of day on the person's clock, as Rhythm's hours read ("6 PM", "9:19 AM"; "18 h", "09:19" where the locale keeps
 * 24 hours). Hours from the start of a calendar day; 24 is the day's closing midnight.
 */
export function formatUsageClockLabel(hour: number): string {
    const minutes = Math.round(hour * 60);
    if (minutes % 60 === 0) return formatUsageHourLabel((minutes / 60) % 24);
    return formatUsageCalendarDate(Date.UTC(2024, 0, 1, 0, minutes % 1440), 0, { hour: 'numeric', minute: '2-digit' });
}

export function formatUsageWeekdayHourLabel(weekday: number, hour: number): string {
    return `${formatUsageWeekdayLabel(weekday)} · ${formatUsageHourLabel(hour)}`;
}
