import { MAX_TRIAGE_TEXT_UTF8_BYTES_V1 } from './bounds.js';

/**
 * One projected display value, plus whether producing it cost content.
 *
 * `truncated` is exactly what `projectionTruncated` reports: content was
 * shortened. Collapsing a control run is not truncation — the words on both
 * sides survive — so normalization alone never sets it.
 */
export type TriageBoundedTextV1 = Readonly<{ value: string; truncated: boolean }>;

/** C0 controls and `U+007F`: the code points no V1 string can represent. */
const CONTROL_RUN = /[\u0000-\u001f\u007f]+/gu;
const REPEATED_SPACE = / {2,}/gu;

/**
 * The one owner of the V1 single-line rule: collapse every control run to one
 * space and trim.
 *
 * `TRIAGE_SINGLE_LINE_STRING_PATTERN_V1` states the shape a V1 string must
 * already have; this states how provider text reaches it. Splitting those two
 * halves across packages is what let four sources project raw provider text —
 * a GitHub issue title may contain a newline and a Sentry exception message
 * routinely does — into a result the strict target rejects **atomically**,
 * so one bad row discards every other row on the same scan page and the user
 * sees an unexplained empty list (`CONTRACT.md` §2.1).
 *
 * Collapsing rather than stripping preserves the word boundary the control
 * character stood for, and it is what keeps the entity visible: a title with a
 * newline is normalized, never a reason to drop an identity-valid entry. It is
 * a byte contract too — a control character costs one UTF-8 byte against a
 * bound but six once JSON escapes it, so normalizing before measuring is what
 * keeps the derived worst-case page size honest.
 *
 * An empty result means no display text survived, which is a different answer
 * from a blank required field: the caller supplies its own identity-derived
 * fallback.
 */
export function normalizeTriageSingleLineV1(value: string): string {
    return value.replace(CONTROL_RUN, ' ').replace(REPEATED_SPACE, ' ').trim();
}

/**
 * Truncate to a UTF-8 byte budget on a whole code point, never mid-sequence and
 * never on a surrogate boundary.
 *
 * Cutting mid-sequence produces a replacement character in the UI and silently
 * changes the text the user is reading, so a shortened string stays valid text.
 * Callers projecting provider text want `projectTriageDisplayTextV1`; this is
 * for the ones that must reserve part of the budget for their own suffix.
 */
export function truncateTriageUtf8V1(value: string, maxUtf8Bytes: number): TriageBoundedTextV1 {
    if (maxUtf8Bytes <= 0) return { value: '', truncated: value.length > 0 };

    let used = 0;
    const length = value.length;
    for (let index = 0; index < length;) {
        const code = value.charCodeAt(index);
        let step = 1;
        let size: number;
        if (code <= 0x7f) {
            size = 1;
        } else if (code <= 0x7ff) {
            size = 2;
        } else if (code >= 0xd800 && code <= 0xdbff && index + 1 < length) {
            const next = value.charCodeAt(index + 1);
            if (next >= 0xdc00 && next <= 0xdfff) {
                size = 4;
                step = 2;
            } else {
                // Lone high surrogate encodes as U+FFFD (3 UTF-8 bytes) under TextEncoder.
                size = 3;
            }
        } else {
            // Remaining BMP code points and lone low surrogates (U+FFFD) take 3 UTF-8 bytes.
            size = 3;
        }
        if (used + size > maxUtf8Bytes) {
            return { value: value.slice(0, index), truncated: true };
        }
        used += size;
        index += step;
    }
    return { value, truncated: false };
}

/**
 * Project untrusted provider text into one bounded, single-line V1 display
 * string: the whole rule a source owes the contract, in one call.
 *
 * Normalization runs before bounding, because measuring an unnormalized string
 * charges a control character one byte for content that escapes to six. A
 * trailing space stranded by truncation is removed, which cannot reintroduce an
 * overflow.
 */
export function projectTriageDisplayTextV1(
    value: string,
    maxUtf8Bytes: number = MAX_TRIAGE_TEXT_UTF8_BYTES_V1,
): TriageBoundedTextV1 {
    const bounded = truncateTriageUtf8V1(normalizeTriageSingleLineV1(value), maxUtf8Bytes);
    return { value: bounded.value.trimEnd(), truncated: bounded.truncated };
}
