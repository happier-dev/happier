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
let cachedDateTime: Intl.DateTimeFormat | undefined;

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
        cachedDateTime = undefined;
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

export function formatDesignDateTime(epochMs: number): string {
    const ctor = resolveDateTimeCtor();
    if (ctor === undefined) {
        return new Date(epochMs).toISOString();
    }
    if (cachedDateTime === undefined) {
        cachedDateTime = new ctor(cachedDateTimeLocale ?? 'en-US', { dateStyle: 'medium', timeStyle: 'short' });
    }
    return cachedDateTime.format(epochMs);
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
