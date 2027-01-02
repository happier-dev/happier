import { sessionAddressKey, type SessionAddress } from '@/sync/domains/session/sessionAddress';
import { resolveActivityRequestEventIdentityV1, resolveActivityTranscriptLocalIdEventIdentityV1 } from '@happier-dev/protocol/activity/eventIdentity';

import type { ActivityAlertEventKind } from './activityRemoteAlertRouting';

/**
 * Which leg last showed this device an alert for one committed event.
 *
 * This is an in-process note, not a delivery receipt: it proves nothing
 * about display, acknowledges no frontier, never advances read or Voice state,
 * says nothing about other devices, and makes no exactly-once claim. Its only
 * job is that one committed event does not produce two visible alerts on the
 * same device when a Home/rich push and this device's own local notification
 * observe it (Lane 09C §10.4 C5b step 6).
 *
 * A note exists only for a canonical committed-event identity and suppresses at
 * most one alert from the *other* leg. A ready message's existing localId and
 * committed sequence may name the same note. A timed request also has an alias
 * for an untimed alert for that request and turn. Consumption retires both keys.
 * Identityless state observations are
 * deliberately never recorded or consumed: they must re-run current
 * eligibility and policy instead of being conflated by Session/category.
 */
export type ActivityAlertPresentationSource = 'home_remote_alert' | 'rich_push' | 'local_notification';

type PresentationNoteKeys = readonly [string] | readonly [string, string];
type PresentationNote = Readonly<{
    source: ActivityAlertPresentationSource;
    keys: PresentationNoteKeys;
    untimedRequestKey?: string;
}>;

const notes = new Map<string, PresentationNote>();

function noteKey(address: SessionAddress, accountId: string, event: ActivityAlertEventKind, identity: string): string {
    return JSON.stringify([sessionAddressKey(address), accountId, event, identity]);
}

type PresentationIdentity = Readonly<{
    address: SessionAddress;
    accountId: string;
    event: ActivityAlertEventKind;
    identity: string;
    /** The same ready message's existing transport identity, not a new event id. */
    committedLocalId?: string;
    untimedRequestIdentity?: string;
    source: ActivityAlertPresentationSource;
}>;

export function resolveUntimedActivityRequestPresentationIdentity(
    requestId: string,
    turnId?: string,
    requestCreatedAt?: number,
): string | undefined {
    return turnId && requestCreatedAt !== undefined
        ? resolveActivityRequestEventIdentityV1(requestId, turnId)
        : undefined;
}

function noteKeys(params: PresentationIdentity): PresentationNoteKeys {
    const key = noteKey(params.address, params.accountId, params.event, params.identity);
    if (params.untimedRequestIdentity) {
        return [key, noteKey(params.address, params.accountId, params.event, params.untimedRequestIdentity)];
    }
    if (params.event !== 'ready' || !params.committedLocalId) return [key];
    const localKey = noteKey(params.address, params.accountId, params.event, resolveActivityTranscriptLocalIdEventIdentityV1(params.committedLocalId));
    return key === localKey ? [key] : [key, localKey];
}

function removeNote(note: PresentationNote): void {
    for (const key of note.keys) {
        if (notes.get(key) === note) notes.delete(key);
    }
}

export function noteActivityAlertPresented(params: PresentationIdentity): void {
    // Current-state observations have no committed occurrence identity. They
    // must never create a cross-leg suppression note by accidentally folding
    // every observation into the same `undefined` key.
    if (!params.identity || !params.accountId) return;
    const keys = noteKeys(params);
    for (const key of keys) {
        const existing = notes.get(key);
        // Replacing a request alias leaves the older exact occurrence matchable.
        if (existing && existing.untimedRequestKey !== key) removeNote(existing);
    }
    const note = { source: params.source, keys, untimedRequestKey: params.untimedRequestIdentity ? keys[1] : undefined };
    for (const key of keys) notes.set(key, note);
}

/**
 * True when the other leg showed the same event, allowing an untimed request
 * to match a timed occurrence in the same turn. A note suppresses only once.
 */
export function consumeOtherLegActivityAlertPresentation(params: PresentationIdentity): boolean {
    if (!params.identity || !params.accountId) return false;
    const keys = noteKeys(params);
    for (const key of keys) {
        const note = notes.get(key);
        if (!note || note.source === params.source) continue;
        // Two timed arrivals may match only by their exact keys.
        if (params.untimedRequestIdentity && key === keys[1] && note.untimedRequestKey) continue;
        removeNote(note);
        return true;
    }
    return false;
}

export function resetActivityAlertPresentationNotesForTests(): void {
    notes.clear();
}
