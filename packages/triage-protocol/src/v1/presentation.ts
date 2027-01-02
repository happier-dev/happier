/**
 * The pure text projections every Triage source detail body needs, in one place.
 *
 * These are functions of this package's own closed vocabularies —
 * `TriageRowFactV1`, `TriageRowFactTimestampFormatV1`,
 * `TriageRowFactNumberFormatV1`, `TriageSourceFailureV1` — so a per-source copy
 * is a place where one declared format quietly starts meaning two things. It
 * already did: six sources each re-spelled the same relative-time table and the
 * same approximate-count rule, and the drift surface was one list showing two
 * conventions for one declared `compact` number.
 *
 * They are here rather than in a UI package because they are contract
 * projections, not components: no React, no theme, no host service. A
 * third-party source author receives the same rendering with the contract
 * (`REQ-09`), which is the whole point of publishing them.
 *
 * What stays with each source is what genuinely differs: its own fact-id label
 * vocabulary, its own sentences for a failed or short walk, and its own panel
 * composition.
 */

import type {
    TriageRowFactImportanceV1,
    TriageRowFactNumberFormatV1,
    TriageRowFactStatusToneV1,
    TriageRowFactTimestampFormatV1,
} from './bounds.js';
import type { TriageSourceFailureV1 } from './diagnostics.js';
import type { TriageRowFactV1 } from './observations.js';

/**
 * The largest unit whose threshold a delta reaches decides the phrase, so the
 * table is descending and `second` is the floor below it.
 */
const RELATIVE_UNITS: readonly (readonly [Intl.RelativeTimeFormatUnit, number])[] = Object.freeze([
    ['year', 365 * 24 * 60 * 60 * 1000],
    ['month', 30 * 24 * 60 * 60 * 1000],
    ['day', 24 * 60 * 60 * 1000],
    ['hour', 60 * 60 * 1000],
    ['minute', 60 * 1000],
] as const);

/**
 * One provider-native detail row, projected from one `TriageRowFactV1`.
 *
 * `pending` is the projection of a `detailOnly` fact: the list deliberately
 * defers that fact to the detail plane, so rendering it as an empty value would
 * claim the provider has nothing to say about it (`CONTRACT.md` §4).
 */
export type TriageDetailFieldV1 =
    | Readonly<{
        kind: 'text';
        id: string;
        label: string;
        importance: TriageRowFactImportanceV1;
        value: string;
    }>
    | Readonly<{
        kind: 'timestamp';
        id: string;
        label: string;
        importance: TriageRowFactImportanceV1;
        atMs: number;
        format: TriageRowFactTimestampFormatV1;
    }>
    | Readonly<{
        kind: 'number';
        id: string;
        label: string;
        importance: TriageRowFactImportanceV1;
        value: number;
        format: TriageRowFactNumberFormatV1;
        approximate: boolean;
    }>
    | Readonly<{
        kind: 'status';
        id: string;
        label: string;
        importance: TriageRowFactImportanceV1;
        value: string;
        tone: TriageRowFactStatusToneV1;
    }>
    /** A fact the list deliberately defers and this build has not resolved yet. */
    | Readonly<{
        kind: 'pending';
        id: string;
        label: string;
        importance: TriageRowFactImportanceV1;
    }>;

/**
 * `relative` is relative to the reader's present, which is what a triage reader
 * means by "updated 4 minutes ago". `nowMs` is passed in rather than read here so
 * the value is a render input and not a hidden clock read.
 */
const MAX_TRIAGE_FORMATTERS = 64;

let cachedDateTimeFormatCtor: typeof Intl.DateTimeFormat | null = null;
const absoluteDateTimeFormatters = new Map<string, Intl.DateTimeFormat>();

let cachedRelativeTimeFormatCtor: typeof Intl.RelativeTimeFormat | null = null;
const relativeTimeFormatters = new Map<string, Intl.RelativeTimeFormat>();

let cachedNumberFormatCtor: typeof Intl.NumberFormat | null = null;
const numberFormatters = new Map<string, Intl.NumberFormat>();

function setBoundedFormatter<T>(cache: Map<string, T>, key: string, formatter: T): T {
    if (cache.size >= MAX_TRIAGE_FORMATTERS) {
        const oldest = cache.keys().next().value;
        if (oldest !== undefined) cache.delete(oldest);
    }
    cache.set(key, formatter);
    return formatter;
}

function getAbsoluteDateTimeFormatter(locale: string): Intl.DateTimeFormat | null {
    const Ctor = typeof Intl !== 'undefined' ? Intl.DateTimeFormat : undefined;
    if (typeof Ctor !== 'function') return null;
    if (cachedDateTimeFormatCtor !== Ctor) {
        absoluteDateTimeFormatters.clear();
        cachedDateTimeFormatCtor = Ctor;
    }
    const existing = absoluteDateTimeFormatters.get(locale);
    if (existing) return existing;
    return setBoundedFormatter(
        absoluteDateTimeFormatters,
        locale,
        new Ctor(locale, { dateStyle: 'medium', timeStyle: 'short' }),
    );
}

function getRelativeTimeFormatter(locale: string): Intl.RelativeTimeFormat | null {
    const Ctor = typeof Intl !== 'undefined' ? Intl.RelativeTimeFormat : undefined;
    if (typeof Ctor !== 'function') return null;
    if (cachedRelativeTimeFormatCtor !== Ctor) {
        relativeTimeFormatters.clear();
        cachedRelativeTimeFormatCtor = Ctor;
    }
    const existing = relativeTimeFormatters.get(locale);
    if (existing) return existing;
    return setBoundedFormatter(relativeTimeFormatters, locale, new Ctor(locale, { numeric: 'auto' }));
}

function getTriageNumberFormatter(
    locale: string,
    variantKey: string,
    options: Intl.NumberFormatOptions,
): Intl.NumberFormat | null {
    const Ctor = typeof Intl !== 'undefined' ? Intl.NumberFormat : undefined;
    if (typeof Ctor !== 'function') return null;
    if (cachedNumberFormatCtor !== Ctor) {
        numberFormatters.clear();
        cachedNumberFormatCtor = Ctor;
    }
    const key = `${locale}\0${variantKey}`;
    const existing = numberFormatters.get(key);
    if (existing) return existing;
    return setBoundedFormatter(numberFormatters, key, new Ctor(locale, options));
}

export function formatTriageTimestampV1(
    locale: string,
    atMs: number,
    format: TriageRowFactTimestampFormatV1,
    nowMs: number,
): string {
    // Runtimes without relative-time formatting still show the known instant in the reader's locale.
    const relative = format === 'absolute' ? null : getRelativeTimeFormatter(locale);
    if (relative === null) {
        const absolute = getAbsoluteDateTimeFormatter(locale);
        return absolute ? absolute.format(new Date(atMs)) : new Date(atMs).toISOString();
    }
    const deltaMs = atMs - nowMs;
    for (const [unit, unitMs] of RELATIVE_UNITS) {
        if (Math.abs(deltaMs) >= unitMs) return relative.format(Math.round(deltaMs / unitMs), unit);
    }
    return relative.format(Math.round(deltaMs / 1000), 'second');
}

/**
 * A compact, locale-owned age for a tabular Age column or a scanned rail ("18m", "2h", "3d", "10w", "2y"). The row's accessible
 * description keeps the full relative phrase; this is only what fits.
 */
export function formatTriageCompactAgeV1(locale: string, atMs: number, nowMs: number): string {
  if (typeof Intl === 'undefined' || typeof Intl.RelativeTimeFormat !== 'function') {
    return formatTriageTimestampV1(locale, atMs, 'absolute', nowMs);
  }
  const seconds = Math.max(0, Math.round((nowMs - atMs) / 1000));
  const [value, unit] = seconds < 3_600
    ? [Math.max(1, Math.round(seconds / 60)), 'minute' as const]
    : seconds < 86_400
      ? [Math.round(seconds / 3_600), 'hour' as const]
      : seconds < 30 * 86_400
        ? [Math.round(seconds / 86_400), 'day' as const]
        // Weeks up to a year, then years: a narrow month ("3m") would read as minutes in this column.
        : seconds < 365 * 86_400
          ? [Math.round(seconds / (7 * 86_400)), 'week' as const]
          : [Math.round(seconds / (365 * 86_400)), 'year' as const];
  const formatter = getTriageNumberFormatter(locale, `unit:${unit}`, { style: 'unit', unit, unitDisplay: 'narrow' });
  return formatter ? formatter.format(value) : `${value}${unit[0]}`;
}

/**
 * The declared number format, applied. `compact` is a contract vocabulary, so
 * honouring it in one place is what keeps two sources from presenting the same
 * declared format differently in one list.
 */
export function formatTriageCountV1(
    locale: string,
    value: number,
    format: TriageRowFactNumberFormatV1,
): string {
    const formatter = getTriageNumberFormatter(
        locale,
        format === 'compact' ? 'count:compact' : 'count:default',
        format === 'compact' ? { notation: 'compact', maximumFractionDigits: 1 } : {},
    );
    return formatter ? formatter.format(value) : String(value);
}

/**
 * The value-carrying half of a detail field: exactly what the text projection
 * reads.
 *
 * It is deliberately narrower than `TriageDetailFieldV1`. A source that renders
 * its own field row without an importance or a label — one of the six does — has
 * the same *value* vocabulary, and requiring the presentation half it does not
 * use would push it back into a private copy of this projection.
 */
export type TriageDetailFieldValueTextV1 =
    | Readonly<{ kind: 'text'; value: string }>
    | Readonly<{ kind: 'status'; value: string }>
    | Readonly<{
        kind: 'timestamp';
        atMs: number;
        format: TriageRowFactTimestampFormatV1;
    }>
    | Readonly<{
        kind: 'number';
        value: number;
        format: TriageRowFactNumberFormatV1;
        approximate: boolean;
    }>
    | Readonly<{ kind: 'pending' }>;

/**
 * The reader-facing text of one projected field, or `null` when the field has no
 * value to show.
 */
export function projectTriageDetailFieldTextV1(
    field: TriageDetailFieldValueTextV1,
    locale: string,
    nowMs: number,
): string | null {
    switch (field.kind) {
        case 'text':
        case 'status':
            return field.value;
        case 'number': {
            const formatted = formatTriageCountV1(locale, field.value, field.format);
            // A count the source could not promise as exact is never presented as a total.
            return field.approximate ? `~${formatted}` : formatted;
        }
        case 'timestamp':
            return formatTriageTimestampV1(locale, field.atMs, field.format, nowMs);
        case 'pending':
            return null;
        default:
            return null;
    }
}

/**
 * Projects one row fact into its detail field.
 *
 * `labels` is the source's own fact-id vocabulary, which genuinely differs per
 * source; the fact's own `label` and then its id are the fallbacks. A value arm
 * this build does not know is presentation-only: the row is skipped and the
 * entry kept (`INV-20`).
 *
 * `projectTriageDetailFieldsV1` below is its only caller anywhere, and is what
 * `/v1` publishes: a source renders a snapshot's facts in their declared order,
 * so the plural is the contract and this is one internal step of it.
 */
function projectTriageDetailFieldV1(
    fact: TriageRowFactV1,
    labels?: Readonly<Record<string, string | undefined>>,
): TriageDetailFieldV1 | null {
    const label = labels?.[fact.id] ?? fact.label ?? fact.id;
    const importance = fact.importance;
    switch (fact.value.kind) {
        // An actor is a person or a team; the detail body renders the display name the
        // contract already carries rather than inventing an avatar identity.
        case 'text':
        case 'actor':
            return { kind: 'text', id: fact.id, label, importance, value: fact.value.value };
        case 'timestamp':
            return {
                kind: 'timestamp',
                id: fact.id,
                label,
                importance,
                atMs: fact.value.atMs,
                format: fact.value.format,
            };
        case 'number':
            return {
                kind: 'number',
                id: fact.id,
                label,
                importance,
                value: fact.value.value,
                format: fact.value.format,
                approximate: fact.value.approximate === true,
            };
        case 'status':
            return {
                kind: 'status',
                id: fact.id,
                label,
                importance,
                value: fact.value.value,
                tone: fact.value.tone,
            };
        case 'detailOnly':
            return { kind: 'pending', id: fact.id, label, importance };
        default:
            return null;
    }
}

/** Projects a snapshot's facts in their declared order, skipping the arms this build cannot render. */
export function projectTriageDetailFieldsV1(
    facts: readonly TriageRowFactV1[],
    labels?: Readonly<Record<string, string | undefined>>,
): readonly TriageDetailFieldV1[] {
    return facts
        .map((fact) => projectTriageDetailFieldV1(fact, labels))
        .filter((field): field is TriageDetailFieldV1 => field !== null);
}

/**
 * The one sentence every failed read owes its reader, without echoing a provider
 * body or diagnostic code. Reuse the shared classified translations, allowing a
 * source's translated code-specific explanation before the localized fallback.
 * The failure itself is untouched and remains available to diagnostics.
 */
/** Incumbent source repair copy, shared by Settings and explicit source-language Action outcomes. */
export const TRIAGE_SOURCE_FAILURE_COPY_V1: Readonly<Record<TriageSourceFailureV1['class'], string>> = Object.freeze({
    authentication: 'The connected account is no longer authorized. Reconnect it in Connected Accounts.',
    permission: 'The connected account isn’t allowed to do this. Give it access at the provider.',
    rateLimit: 'The provider is rate limiting this account. Try again shortly.',
    transient: 'The provider could not be reached. Try again.',
    unsupportedContract: 'The provider returned something this version cannot read.',
    unknown: 'The provider could not be read.',
});

/** Why a Task was not given, in the words of the Task's own refusal. Nothing was sent in any of them. */
const TASK_TAKE_REFUSAL_COPY: Readonly<Record<string, Readonly<{ key: string; title: string }>>> = Object.freeze({
  task_claimed: { key: 'claimed', title: 'Someone else took this task first. Nothing was sent.' },
  task_claim_lost: { key: 'claimed', title: 'Someone else took this task first. Nothing was sent.' },
  on_hold: { key: 'paused', title: 'New work is paused on this task. Nothing was sent.' },
  task_not_ready: { key: 'waiting', title: 'This task still waits for another one. Nothing was sent.' },
  task_version_conflict: { key: 'changed', title: 'This task changed meanwhile. Nothing was sent. Look at it, then try again.' },
});

export function readTaskTakeRefusalCopyV1(code: string): Readonly<{ labelKey: string; label: string }> | undefined {
  if (code === 'task_review_pending') return { labelKey: 'plugins.triage.status.readyForReview', label: 'Ready for review' };
  if (code === 'task_terminal') return { labelKey: 'plugins.triage.status.done', label: 'Done' };
  if (code === 'task_access_forbidden' || code === 'task_access_denied') {
    return { labelKey: 'plugins.triage.internal.sharedViewOnly', label: 'Shared with you · View only' };
  }
  if (code === 'task_not_found') {
    return { labelKey: 'plugins.triage.internal.noLongerShared', label: 'This task isn’t shared with you anymore' };
  }
  const copyCode = code === 'blocker_not_terminal' || code === 'blocker_unreadable' ? 'task_not_ready' : code;
  const words = Object.hasOwn(TASK_TAKE_REFUSAL_COPY, copyCode) ? TASK_TAKE_REFUSAL_COPY[copyCode] : undefined;
  return words === undefined ? undefined : { labelKey: `plugins.triage.tasks.give.refused.${words.key}`, label: words.title };
}

export function describeTriageSourceFailureV1(
    failure: (Pick<TriageSourceFailureV1, 'code'> & Partial<Pick<TriageSourceFailureV1, 'class'>>) | null,
    fallback: string,
    translate?: (key: string, fallback?: string) => string,
    /** Explicit opt-in for a source Action without a client translator; existing localized callers stay unchanged. */
    fallbackLocale?: 'en',
): string {
    if (failure === null) return fallback;
    // Generic retry advice must not replace an operation's warning that a write
    // may already have taken effect. Access/contract guidance remains actionable.
    const hasAccessGuidance = failure.class === 'authentication' || failure.class === 'permission' || failure.class === 'unsupportedContract';
    const contextual = hasAccessGuidance && fallbackLocale === 'en' ? TRIAGE_SOURCE_FAILURE_COPY_V1[failure.class] : fallback;
    if (translate === undefined) return contextual;
    const classified = hasAccessGuidance
        ? translate(`plugins.triage.sourceSettings.failure.${failure.class}`, contextual)
        : fallback;
    return translate(`plugins.triage.sourceFailure.${failure.code}`, classified);
}

/**
 * How a source's status fact speaks, in the shared status vocabulary (Happier DESIGN.md → "One attention
 * colour, a short status vocabulary"): a healthy fact ("Checks passed") and news stay quiet, a caution is
 * the attention tone ("needs you"), a failure is danger. The names are the presentation tones a plugin
 * surface renders (`@happier-dev/plugin-ui` `HappierTone`); a source never colours a fact by itself.
 */
export type TriageRowFactStatusPresentationToneV1 = 'secondary' | 'attention' | 'danger';

export function resolveTriageRowFactStatusToneV1(tone: TriageRowFactStatusToneV1): TriageRowFactStatusPresentationToneV1 {
    switch (tone) {
        case 'warning':
            return 'attention';
        case 'danger':
            return 'danger';
        case 'success':
        case 'info':
        case 'neutral':
            return 'secondary';
    }
}
