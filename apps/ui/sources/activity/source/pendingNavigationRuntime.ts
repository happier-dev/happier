import * as React from 'react';
import { areSessionAddressesEqual, type SessionAddress } from '@/sync/domains/session/sessionAddress';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import type { SessionPendingNextOutput } from '@happier-dev/protocol/actions/actionSpecs';

export type PendingNavigationResult = SessionPendingNextOutput;
export type PendingNavigationUnavailableReason = NonNullable<Extract<PendingNavigationResult, { status: 'unavailable' }>['reason']>;
export type PendingNavigationInvocation = Readonly<{
    excluding?: SessionAddress | null;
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
let answered: Readonly<{ address: SessionAddress; requestId?: string; token: number }> | null = null;
let nextToken = 1;
let inboxEmptyFocusRequest = 0;
let needsYouPane: SessionAddress | null = null;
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

/** The Session open in the presented Needs you detail pane; its answers and Settle move on like the list's. */
export function useNeedsYouPaneSession(address: SessionAddress | null): void {
    const serverId = address?.serverId;
    const sessionId = address?.sessionId;
    React.useEffect(() => {
        if (serverId === undefined || sessionId === undefined) return;
        const pane = { serverId, sessionId };
        needsYouPane = pane;
        return () => { if (needsYouPane === pane) needsYouPane = null; };
    }, [serverId, sessionId]);
}

/**
 * Inbox → Needs you moves on to its next item after an answer or Settle there. Anywhere else the
 * person stays where they were and the Next capsule is offered above the composer.
 */
function movesOnFrom(address: SessionAddress, surface: PendingAnswerSurface | undefined): boolean {
    return surface === 'needs_you' || (needsYouPane !== null && areSessionAddressesEqual(address, needsYouPane));
}

export function markSessionPendingAnswer(address: SessionAddress, requestId: string, surface?: PendingAnswerSurface): void {
    if (landing !== null && landing.requestId === requestId && areSessionAddressesEqual(address, landing.address)) {
        landing = null;
    }
    answered = { address, requestId, token: nextToken++ };
    emit();
    if (movesOnFrom(address, surface)) void invokeNextPendingRequest({ excluding: address });
}

export function markSessionAttentionSettled(address: SessionAddress): void {
    if (landing && areSessionAddressesEqual(address, landing.address)) landing = null;
    answered = { address, token: nextToken++ };
    emit();
    if (movesOnFrom(address, undefined)) void invokeNextPendingRequest({ excluding: address });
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
