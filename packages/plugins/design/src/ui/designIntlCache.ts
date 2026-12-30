/**
 * Hermes-safe cached Intl.DateTimeFormat formatters for Design surfaces.
 *
 * Each lookup checks the Intl constructor and the host locale. A polyfill swap
 * or language switch invalidates the formatters.
 */

import { designLocale } from './designText.js';

let cachedDateTimeCtor: typeof Intl.DateTimeFormat | undefined;
let cachedDateTimeLocale: string | undefined;
let cachedShortTime: Intl.DateTimeFormat | undefined;
let cachedMonthDay: Intl.DateTimeFormat | undefined;
let cachedDay: Intl.DateTimeFormat | undefined;
let cachedDayOfYear: Intl.DateTimeFormat | undefined;
let cachedWeekday: Intl.DateTimeFormat | undefined;
let cachedDate: Intl.DateTimeFormat | undefined;
let cachedDayName: Intl.RelativeTimeFormat | undefined;

const SHORT_TIME_OPTIONS: Intl.DateTimeFormatOptions = {
    hour: 'numeric',
    minute: '2-digit',
};

const MONTH_DAY_OPTIONS: Intl.DateTimeFormatOptions = {
    month: 'short',
    day: 'numeric',
};

function resolveDateTimeCtor(): typeof Intl.DateTimeFormat | undefined {
    const ctor = typeof Intl !== 'undefined' && typeof Intl.DateTimeFormat === 'function'
        ? Intl.DateTimeFormat
        : undefined;
    const locale = designLocale();
    if (ctor !== cachedDateTimeCtor || locale !== cachedDateTimeLocale) {
        cachedShortTime = undefined;
        cachedMonthDay = undefined;
        cachedDay = undefined;
        cachedDayOfYear = undefined;
        cachedWeekday = undefined;
        cachedDate = undefined;
        cachedDayName = undefined;
        cachedDateTimeCtor = ctor;
        cachedDateTimeLocale = locale;
    }
    return ctor;
}

export function formatDesignTime(epochMs: number): string {
    const ctor = resolveDateTimeCtor();
    if (ctor === undefined) {
        return new Date(epochMs).toISOString();
    }
    if (cachedShortTime === undefined) {
        cachedShortTime = new ctor(cachedDateTimeLocale, SHORT_TIME_OPTIONS);
    }
    return cachedShortTime.format(epochMs);
}

/** “Today 14:20”, “Yesterday 17:40”, “Mon 09:15” within the week, then “31 Mar, 09:15” with its year when that isn't this one. */
export function formatDesignDateTime(epochMs: number): string {
    const ctor = resolveDateTimeCtor();
    if (ctor === undefined) {
        return new Date(epochMs).toISOString();
    }
    const calendarDay = (at: number) => { const date = new Date(at); return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()); };
    const daysAgo = (calendarDay(Date.now()) - calendarDay(epochMs)) / 86_400_000;
    const time = formatDesignTime(epochMs);
    if (daysAgo === 0 || daysAgo === 1) {
        cachedDayName ??= new Intl.RelativeTimeFormat(cachedDateTimeLocale ?? 'en-US', { numeric: 'auto' });
        const day = cachedDayName.format(-daysAgo, 'day');
        return `${day.charAt(0).toLocaleUpperCase()}${day.slice(1)} ${time}`;
    }
    if (daysAgo > 1 && daysAgo < 7) {
        cachedWeekday ??= new ctor(cachedDateTimeLocale ?? 'en-US', { weekday: 'short' });
        return `${cachedWeekday.format(epochMs)} ${time}`;
    }
    if (new Date(epochMs).getFullYear() === new Date().getFullYear()) return `${formatDesignMonthDay(epochMs)}, ${time}`;
    cachedDate ??= new ctor(cachedDateTimeLocale ?? 'en-US', { dateStyle: 'medium' });
    return `${cachedDate.format(epochMs)}, ${time}`;
}

export function formatDesignMonthDay(epochMs: number): string {
    const ctor = resolveDateTimeCtor();
    if (ctor === undefined) {
        return new Date(epochMs).toISOString().slice(0, 10);
    }
    if (cachedMonthDay === undefined) {
        cachedMonthDay = new ctor(cachedDateTimeLocale ?? 'en-US', MONTH_DAY_OPTIONS);
    }
    return cachedMonthDay.format(epochMs);
}

/** “31 March”, with its year when that isn't this one. */
export function formatDesignDay(epochMs: number): string {
    const ctor = resolveDateTimeCtor();
    if (ctor === undefined) {
        return new Date(epochMs).toISOString().slice(0, 10);
    }
    if (new Date(epochMs).getFullYear() === new Date().getFullYear()) {
        cachedDay ??= new ctor(cachedDateTimeLocale ?? 'en-US', { month: 'long', day: 'numeric' });
        return cachedDay.format(epochMs);
    }
    cachedDayOfYear ??= new ctor(cachedDateTimeLocale ?? 'en-US', { dateStyle: 'long' });
    return cachedDayOfYear.format(epochMs);
}
