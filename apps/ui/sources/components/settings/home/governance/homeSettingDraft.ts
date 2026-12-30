import type { HomeSettingEntryV1 } from '@happier-dev/protocol/home/governance';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { HOME_CERTIFICATE_SETTING_KEYS } from '@happier-dev/protocol/serverConfig/homeSettingsOwnership';

import { isHomeSettingWritable, parseHomeSettingText } from './homeSettingDeclaration';

/**
 * Staged edits of registry-declared Home settings (plan §3.14 "Console rendering"): the one draft
 * model the registry-rendered rows share, whether a page commits them with its Save (Features) or
 * one key at a time as each field is left (Server settings).
 */

/** One staged edit: a control's typed value, or a field's raw text. */
export type HomeSettingDraftValue =
    | Readonly<{ kind: 'value'; value: unknown }>
    | Readonly<{ kind: 'text'; text: string }>;

export type HomeSettingDraft = Readonly<Record<string, HomeSettingDraftValue>>;

export type HomeSettingWrite =
    | Readonly<{ ok: true; values: Readonly<Record<string, unknown>>; changed: boolean }>
    | Readonly<{ ok: false; invalidKeys: readonly string[] }>;

/** How a certificate is read. The Home compares later sign-ins with the recorded choice, also when it is the default. */
const RECORDED_CERTIFICATE_CHOICES: ReadonlySet<string> = new Set([
    HOME_CERTIFICATE_SETTING_KEYS.identitySource,
    HOME_CERTIFICATE_SETTING_KEYS.forwardedFormat,
]);
const KEPT_AT_DEFAULT: ReadonlySet<string> = new Set([...RECORDED_CERTIFICATE_CHOICES, HOME_CERTIFICATE_SETTING_KEYS.trustForwardedHeaders]);

/** Whether the Home uses this certificate choice without having recorded it. A deployment lock hides the record in `recordedMappingValue`. */
export function isHomeCertificateChoiceUnrecorded(entry: HomeSettingEntryV1 | undefined): entry is HomeSettingEntryV1 {
    return entry !== undefined && RECORDED_CERTIFICATE_CHOICES.has(entry.key) && entry.editable === 'home'
        && entry.source !== 'home' && entry.recordedMappingValue === undefined;
}

/** Whether a staged value only records the certificate choice the Home already uses. */
function recordsAsIs(entry: HomeSettingEntryV1 | undefined, staged: HomeSettingDraftValue): boolean {
    return staged.kind === 'value' && isHomeCertificateChoiceUnrecorded(entry) && sameValue(staged.value, entry.value);
}

/** After a refused save: a choice staged only to record it gives way once somebody else has recorded theirs. */
export function dropChoicesRecordedMeanwhile(
    draft: HomeSettingDraft,
    original: readonly HomeSettingEntryV1[],
    current: readonly HomeSettingEntryV1[],
): HomeSettingDraft {
    const kept = Object.entries(draft).filter(([key, staged]) => !recordsAsIs(original.find((entry) => entry.key === key), staged)
        || isHomeCertificateChoiceUnrecorded(current.find((entry) => entry.key === key)));
    return kept.length === Object.keys(draft).length ? draft : Object.fromEntries(kept);
}

/**
 * The one write the staged edits ask for, against the projection they were drawn from. A value back
 * at its registry default clears the Home's stored value rather than pinning the default; an emptied
 * field clears it too; an unchanged, fixed or read-only key is never sent. Field text is parsed by
 * the registry codec, and any text it refuses blocks the whole write.
 *
 * Trust in forwarded certificates records an explicit Off even when it matches the default: without an answer of
 * the owner's, naming the first gateway turns it on (`HomeCertificateSections.tsx`). The certificate choices keep
 * their record too, and one staged as it already is gets recorded, also under a deployment lock. An identity field is
 * never recorded alone: the Home admits nobody new while a locked format beside it stays unrecorded.
 */
export function buildHomeSettingWrite(
    entries: readonly HomeSettingEntryV1[],
    draft: HomeSettingDraft,
): HomeSettingWrite {
    const byKey = new Map(entries.map((entry) => [entry.key, entry]));
    const values: Record<string, unknown> = {};
    const invalidKeys: string[] = [];
    for (const [key, staged] of Object.entries(draft)) {
        const entry = byKey.get(key);
        if (entry && recordsAsIs(entry, staged)) {
            values[key] = entry.value;
            continue;
        }
        if (!isHomeSettingWritable(entry)) continue;
        let next: unknown;
        if (staged.kind === 'text') {
            const parsed = parseHomeSettingText(entry, staged.text);
            if (!parsed.ok) {
                if (parsed.reason === 'required') {
                    if (entry.source === 'home') values[key] = null;
                    continue;
                }
                invalidKeys.push(key);
                continue;
            }
            next = parsed.value;
        } else {
            next = staged.value;
        }
        const recordsTrustOff = key === HOME_CERTIFICATE_SETTING_KEYS.trustForwardedHeaders
            && entry.source === 'default' && next === false;
        if (sameValue(next, entry.value) && !recordsTrustOff) continue;
        const clearsAtDefault = entry.source === 'home' && !KEPT_AT_DEFAULT.has(key);
        values[key] = clearsAtDefault && sameValue(entry.declaration?.default, next) ? null : next;
    }
    const format = byKey.get(HOME_CERTIFICATE_SETTING_KEYS.forwardedFormat);
    if (HOME_CERTIFICATE_SETTING_KEYS.identitySource in values && isHomeCertificateChoiceUnrecorded(format)) values[format.key] ??= format.value;
    if (invalidKeys.length > 0) return Object.freeze({ ok: false, invalidKeys });
    return Object.freeze({ ok: true, values, changed: Object.keys(values).length > 0 });
}

/** Values compare structurally: a list setting parses to a fresh array every time. */
function sameValue(left: unknown, right: unknown): boolean {
    if (left === right) return true;
    if (typeof left !== 'object' || typeof right !== 'object' || left === null || right === null) return false;
    return sameStrictJsonValue(left, right, { omitUndefinedObjectMembers: true });
}
