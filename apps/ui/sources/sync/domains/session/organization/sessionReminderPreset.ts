import type { SessionReminderPresetRule } from '@happier-dev/protocol/account/settings/sessionReminderPresetsV1';
import { formatRelativeTimeOrAbsolute } from '@/utils/time/formatShortRelativeTime';
export { SessionReminderPresetsV1Schema } from '@happier-dev/protocol/account/settings/sessionReminderPresetsV1';
export type { SessionReminderPresetRule, SessionReminderPresetV1 } from '@happier-dev/protocol/account/settings/sessionReminderPresetsV1';
export {
    sessionReminderPresetRuleKey,
    upsertSessionReminderPreset,
    applySessionReminderPresetIntent,
    SessionReminderPresetConflictError,
    type SessionReminderPresetIntent,
} from '@happier-dev/protocol/account/settings/sessionReminderPresetsV1';

const MILLIS_PER_DAY = 24 * 60 * 60 * 1_000;

function localDayOrdinal(date: Date): number {
    return Math.floor(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / MILLIS_PER_DAY);
}

function localWeekStartOrdinal(date: Date): number {
    return localDayOrdinal(date) - ((date.getDay() + 6) % 7);
}

function setLocalMinuteOfDay(date: Date, minuteOfDay: number): void {
    date.setHours(Math.floor(minuteOfDay / 60), minuteOfDay % 60, 0, 0);
}

export function inferSessionReminderPresetRule(selectedMs: number, nowMs = Date.now()): SessionReminderPresetRule | null {
    if (!Number.isFinite(selectedMs) || !Number.isFinite(nowMs) || selectedMs <= nowMs) return null;
    const selected = new Date(selectedMs);
    const now = new Date(nowMs);
    const daysAhead = localDayOrdinal(selected) - localDayOrdinal(now);
    if (daysAhead < 0) return null;
    const minuteOfDay = selected.getHours() * 60 + selected.getMinutes();
    const weeksAhead = (localWeekStartOrdinal(selected) - localWeekStartOrdinal(now)) / 7;
    if (daysAhead === 1) return { kind: 'relative_day', daysAhead, minuteOfDay };
    if (weeksAhead === 0) return { kind: 'next_weekday', weekday: selected.getDay(), minuteOfDay };
    if (weeksAhead >= 1) return {
        kind: 'next_calendar_weekday',
        weekday: selected.getDay(),
        ...(weeksAhead > 1 ? { weeksAhead } : {}),
        minuteOfDay,
    };
    return { kind: 'relative_day', daysAhead, minuteOfDay };
}

export function resolveSessionReminderPresetRule(rule: SessionReminderPresetRule, nowMs = Date.now()): number {
    const now = new Date(nowMs);
    const resolved = new Date(nowMs);
    if (rule.kind === 'relative_day') {
        resolved.setDate(resolved.getDate() + rule.daysAhead);
        setLocalMinuteOfDay(resolved, rule.minuteOfDay);
        return resolved.getTime();
    }
    if (rule.kind === 'next_calendar_weekday') {
        resolved.setDate(resolved.getDate() - ((now.getDay() + 6) % 7) + (rule.weeksAhead ?? 1) * 7 + ((rule.weekday + 6) % 7));
        setLocalMinuteOfDay(resolved, rule.minuteOfDay);
        return resolved.getTime();
    }
    resolved.setDate(resolved.getDate() + ((rule.weekday - now.getDay() + 7) % 7));
    setLocalMinuteOfDay(resolved, rule.minuteOfDay);
    if (resolved.getTime() <= nowMs) {
        resolved.setDate(resolved.getDate() + 7);
        setLocalMinuteOfDay(resolved, rule.minuteOfDay);
    }
    return resolved.getTime();
}

const MAX_CACHED_REMINDER_LOCALES = 32;
let cachedReminderDtfCtor: typeof Intl.DateTimeFormat | undefined;
const reminderTimeFormatCache = new Map<string, Intl.DateTimeFormat>();
const reminderWeekdayFormatCache = new Map<string, Intl.DateTimeFormat>();
const reminderResolvedLocaleCache = new Map<string, string>();

function normalizeReminderLocalesKey(locales: Intl.LocalesArgument | undefined): string {
    if (locales === undefined) return '';
    if (typeof locales === 'string') return locales;
    if (Array.isArray(locales)) return locales.map((item) => String(item)).join(',');
    return String(locales);
}

function ensureReminderDateTimeFormatCache(): typeof Intl.DateTimeFormat {
    const Ctor = Intl.DateTimeFormat;
    if (cachedReminderDtfCtor !== Ctor) {
        reminderTimeFormatCache.clear();
        reminderWeekdayFormatCache.clear();
        reminderResolvedLocaleCache.clear();
        cachedReminderDtfCtor = Ctor;
    }
    return Ctor;
}

function getReminderTimeFormat(locales: Intl.LocalesArgument | undefined): Intl.DateTimeFormat {
    const Ctor = ensureReminderDateTimeFormatCache();
    const key = normalizeReminderLocalesKey(locales);
    let formatter = reminderTimeFormatCache.get(key);
    if (!formatter) {
        formatter = new Ctor(locales, { hour: 'numeric', minute: '2-digit' });
        if (reminderTimeFormatCache.size >= MAX_CACHED_REMINDER_LOCALES) reminderTimeFormatCache.clear();
        reminderTimeFormatCache.set(key, formatter);
    }
    return formatter;
}

function getReminderWeekdayFormat(locales: Intl.LocalesArgument | undefined): Intl.DateTimeFormat {
    const Ctor = ensureReminderDateTimeFormatCache();
    const key = normalizeReminderLocalesKey(locales);
    let formatter = reminderWeekdayFormatCache.get(key);
    if (!formatter) {
        formatter = new Ctor(locales, { weekday: 'long' });
        if (reminderWeekdayFormatCache.size >= MAX_CACHED_REMINDER_LOCALES) reminderWeekdayFormatCache.clear();
        reminderWeekdayFormatCache.set(key, formatter);
    }
    return formatter;
}

function getReminderResolvedLocale(locales: Intl.LocalesArgument | undefined): string {
    const Ctor = ensureReminderDateTimeFormatCache();
    const key = normalizeReminderLocalesKey(locales);
    let resolved = reminderResolvedLocaleCache.get(key);
    if (resolved === undefined) {
        resolved = new Ctor(locales).resolvedOptions().locale;
        if (reminderResolvedLocaleCache.size >= MAX_CACHED_REMINDER_LOCALES) reminderResolvedLocaleCache.clear();
        reminderResolvedLocaleCache.set(key, resolved);
    }
    return resolved;
}

export function formatSessionReminderPresetRuleLabel(
    rule: SessionReminderPresetRule,
    nowMs = Date.now(),
    locales?: Intl.LocalesArgument,
): string {
    const resolved = new Date(resolveSessionReminderPresetRule(rule, nowMs));
    const time = getReminderTimeFormat(locales).format(resolved);
    if (rule.kind === 'relative_day' && rule.daysAhead === 1) {
        const relative = formatRelativeTimeOrAbsolute(resolved.getTime(), 1, 'day', locales);
        return `${relative.charAt(0).toLocaleUpperCase() + relative.slice(1)} · ${time}`;
    }
    if (rule.kind === 'relative_day') {
        const relative = formatRelativeTimeOrAbsolute(resolved.getTime(), rule.daysAhead, 'day', locales);
        return `${relative.charAt(0).toLocaleUpperCase() + relative.slice(1)} · ${time}`;
    }
    const weekday = getReminderWeekdayFormat(locales).format(resolved);
    if (rule.kind === 'next_weekday') return `${weekday} · ${time}`;
    const weeksAhead = rule.weeksAhead ?? 1;
    const locale = getReminderResolvedLocale(locales);
    if (locale.toLowerCase().startsWith('en')) {
        return weeksAhead === 1
            ? `Next ${weekday} · ${time}`
            : `${weekday} ${formatRelativeTimeOrAbsolute(resolved.getTime(), weeksAhead, 'week', locales)} · ${time}`;
    }
    const nextWeek = formatRelativeTimeOrAbsolute(resolved.getTime(), weeksAhead, 'week', locales);
    return `${nextWeek.charAt(0).toLocaleUpperCase() + nextWeek.slice(1)} · ${weekday} · ${time}`;
}
