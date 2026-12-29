import * as React from 'react';
import { areSessionAddressesEqual, type SessionAddress } from '@/sync/domains/session/sessionAddress';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import type { SessionPendingNextOutput } from '@happier-dev/protocol/actions/actionSpecs';
import type { InboxItemFocus } from '@/components/inbox/inboxItemFocus';

export type PendingNavigationResult = SessionPendingNextOutput;
export type PendingNavigationUnavailableReason = NonNullable<Extract<PendingNavigationResult, { status: 'unavailable' }>['reason']>;
export type AnsweredPendingRequests = Readonly<{ address: SessionAddress; requestIds: ReadonlySet<string> }>;
export type PendingNavigationInvocation = Readonly<{
    excluding?: SessionAddress | null;
    /** The Inbox item just decided, which may still read as waiting until its owner's projection catches up. */
    excludingItem?: InboxItemFocus | null;
    excludingAnsweredRequests?: AnsweredPendingRequests;
    /** Opens the chosen Needs you row in the detail pane it was answered in, keeping the list beside it. */
    openItem?: (focus: InboxItemFocus) => void;
    /** The move an answer makes by itself: nobody asked for Next, so finding none now is not worth a warning. */
    afterAnswer?: boolean;
    expectedServerId?: string | null;
    signal?: AbortSignal;
}>;
export type PendingNavigationLanding = Readonly<{
    address: SessionAddress;
    requestId: string;
    requestSource?: string;
    state: 'pending' | 'settled';
    focusTarget: 'transcript' | 'prompt';
    token: number;
}>;

let handler: ((options: PendingNavigationInvocation) => Promise<PendingNavigationResult>) | null = null;
let landing: PendingNavigationLanding | null = null;
let answered: Readonly<{ address: SessionAddress; requestId?: string; turnId?: string; requestIds?: ReadonlySet<string>; token: number }> | null = null;
let nextToken = 1;
let inboxEmptyFocusRequest = 0;
type NeedsYouPaneSubject = Readonly<{ kind: InboxItemFocus['kind']; serverId: string; id: string }>;
let needsYouPane: Readonly<{ subject: NeedsYouPaneSubject; open: (focus: InboxItemFocus) => void }> | null = null;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
};
const emit = () => { for (const listener of listeners) listener(); };

/** A new empty landing still takes focus when Inbox is already open and retained. */
export function requestInboxEmptyFocus(): void {
    inboxEmptyFocusRequest = nextToken++;
    emit();
}

export function useInboxEmptyFocusRequest(): number {
    return React.useSyncExternalStore(subscribe, () => inboxEmptyFocusRequest, () => 0);
}

/** One mounted app-shell navigation owner, shared by Actions, keys and pills. */
export function registerPendingNavigationRuntime(next: NonNullable<typeof handler>): () => void {
    handler = next;
    return () => {
        if (handler !== next) return;
        handler = null;
        clearPendingNavigationState();
    };
}

export async function invokeNextPendingRequest(options: PendingNavigationInvocation = {}): Promise<PendingNavigationResult> {
    if (options.signal?.aborted) return { status: 'unavailable', reason: 'cancelled' };
    if (!handler) return { status: 'unavailable', reason: 'no_navigation_host' };
    return handler(options);
}

/** Ephemeral landing intent; never a pending-request authority or a saved cursor. */
export function setPendingNavigationLanding(address: SessionAddress, requestId: string, state: 'pending' | 'settled' = 'pending', focusTarget: 'transcript' | 'prompt' = 'prompt', requestSource?: string): void {
    landing = { address, requestId, state, focusTarget, ...(requestSource ? { requestSource } : {}), token: nextToken++ };
    emit();
}

export function markPendingNavigationSettled(address: SessionAddress, requestId: string): void {
    if (!landing || landing.state === 'settled' || landing.requestId !== requestId || !areSessionAddressesEqual(address, landing.address)) return;
    landing = { ...landing, state: 'settled' };
    emit();
}

/** An async reveal cannot resurrect an answered or superseded landing. */
export function markPendingNavigationTranscriptReady(expected: PendingNavigationLanding): void {
    if (!landing || landing.token !== expected.token || landing.state !== 'pending'
        || landing.focusTarget === 'transcript') return;
    landing = { ...landing, focusTarget: 'transcript' };
    emit();
}

/** Inbox → Needs you, the one surface whose answers move on to its next item. */
export type PendingAnswerSurface = 'needs_you';

/**
 * The item open in the presented Needs you detail pane, and how that pane opens another row. Its answers,
 * Settle and approval decisions move on like the list's, to the next row in the same pane.
 */
export function useNeedsYouPane(focus: InboxItemFocus | null, openItem: (focus: InboxItemFocus) => void): void {
    const openRef = React.useRef(openItem);
    openRef.current = openItem;
    const kind = focus?.kind;
    const serverId = focus?.serverId;
    const id = focus?.id;
    React.useEffect(() => {
        if (kind === undefined || serverId === undefined || id === undefined) return;
        const pane = { subject: { kind, serverId, id }, open: (next: InboxItemFocus) => openRef.current(next) };
        needsYouPane = pane;
        return () => { if (needsYouPane === pane) needsYouPane = null; };
    }, [kind, serverId, id]);
}

const sessionSubject = (address: SessionAddress): NeedsYouPaneSubject => ({ kind: 'session', serverId: address.serverId, id: address.sessionId });

/**
 * The one advance rule, for Session requests and action approvals alike: Inbox → Needs you moves on to
 * its next item after an answer, Settle or decision there, from its list to the next item's page and from
 * its detail pane to the next row in that pane. Anywhere else the person stays where they were and the
 * Next capsule is offered above the composer.
 */
function moveOnFrom(subject: NeedsYouPaneSubject, surface: PendingAnswerSurface | undefined,
    exclusion: Pick<PendingNavigationInvocation, 'excluding' | 'excludingItem' | 'excludingAnsweredRequests'>): void {
    const pane = needsYouPane !== null && needsYouPane.subject.kind === subject.kind && needsYouPane.subject.id === subject.id
        && needsYouPane.subject.serverId === subject.serverId ? needsYouPane : null;
    if (pane === null && surface !== 'needs_you') return;
    void invokeNextPendingRequest({ ...exclusion, afterAnswer: true, ...(pane ? { openItem: pane.open } : {}) });
}

/**
 * An accepted answer. One answer of a set that sends together holds its move (`moveOn: false`); the set moves on
 * once, with `moveOnFromSessionAnswer`, when its whole Send has settled.
 */
export function markSessionPendingAnswer(address: SessionAddress, requestId: string, surface?: PendingAnswerSurface,
    options?: Readonly<{ moveOn?: boolean; turnId?: string }>): void {
    if (landing !== null && landing.requestId === requestId && areSessionAddressesEqual(address, landing.address)) {
        landing = null;
    }
    const previousIds = answered && areSessionAddressesEqual(address, answered.address) ? answered.requestIds : undefined;
    const requestIds = new Set(previousIds).add(requestId);
    answered = { address, requestId, turnId: options?.turnId, requestIds, token: nextToken++ };
    emit();
    if (options?.moveOn !== false) moveOnFromSessionAnswer(address, surface);
}

/** The last accepted answer on this device can precede its Session projection. */
export function wasLastSessionPendingAnswer(address: SessionAddress, requestId: string, turnId: string): boolean {
    return answered?.requestId === requestId && answered.turnId === turnId && areSessionAddressesEqual(address, answered.address);
}

export function moveOnFromSessionAnswer(address: SessionAddress, surface?: PendingAnswerSurface): void {
    if (!answered?.requestIds || !areSessionAddressesEqual(address, answered.address)) return;
    moveOnFrom(sessionSubject(address), surface, { excluding: null, excludingAnsweredRequests: { address, requestIds: answered.requestIds } });
}

export function markSessionAttentionSettled(address: SessionAddress): void {
    if (landing && areSessionAddressesEqual(address, landing.address)) landing = null;
    answered = { address, token: nextToken++ };
    emit();
    moveOnFrom(sessionSubject(address), undefined, { excluding: address });
}

/** The decision owner accepted an answer to this Inbox item (an action approval), before its projection catches up. */
export function markInboxItemDecided(focus: InboxItemFocus): void {
    moveOnFrom(focus, undefined, { excluding: null, excludingItem: focus });
}

export function clearPendingNavigationState(serverId?: string): void {
    const clearLanding = landing !== null && (serverId === undefined
        || areServerProfileIdentifiersEquivalent(landing.address.serverId, serverId));
    const clearAnswered = answered !== null && (serverId === undefined
        || areServerProfileIdentifiersEquivalent(answered.address.serverId, serverId));
    if (!clearLanding && !clearAnswered) return;
    if (clearLanding) landing = null;
    if (clearAnswered) answered = null;
    emit();
}

export function usePendingNavigationLanding(address: SessionAddress | null, requestId?: string): PendingNavigationLanding | null {
    const serverId = address?.serverId;
    const sessionId = address?.sessionId;
    const read = React.useCallback(() => (
        landing !== null && landing.address.serverId === serverId && landing.address.sessionId === sessionId
            && (requestId === undefined || landing.requestId === requestId) ? landing : null
    ), [serverId, sessionId, requestId]);
    return React.useSyncExternalStore(subscribe, read, read);
}

export function useSessionPendingAnswerToken(address: SessionAddress | null, requestId?: string): number | null {
    const serverId = address?.serverId;
    const sessionId = address?.sessionId;
    const read = React.useCallback(() => (
        answered !== null && answered.address.serverId === serverId && answered.address.sessionId === sessionId
            && (requestId === undefined || answered.requestId === requestId) ? answered.token : null
    ), [serverId, sessionId, requestId]);
    return React.useSyncExternalStore(subscribe, read, read);
}
