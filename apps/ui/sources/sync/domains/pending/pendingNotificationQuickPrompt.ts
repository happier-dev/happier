import { randomUUID } from '@/platform/randomUUID';

/**
 * A quick-prompt notification action carries user intent but cannot send
 * directly: the outbound message must be sealed by the UI's encryption owner
 * and rendered into the session's transcript. The action therefore records the
 * intent here, opens the session, and the session view sends it once it is
 * hydrated. This is one gesture's state, not a durable queue.
 *
 * A tapped action only represents the user's intent while the gesture is
 * fresh. Hydration normally completes in seconds; after this window the
 * session itself owns the suggestion, and auto-sending a stale action would
 * surprise the user. This bounds the in-memory intent, not notification
 * delivery.
 */
export const PENDING_NOTIFICATION_QUICK_PROMPT_TTL_MS = 5 * 60_000;

export type PendingNotificationQuickPrompt = Readonly<{
    sessionId: string;
    prompt: string;
    /**
     * Stable idempotency key shared by every attempt to send this gesture.
     * A retry after a visible failure must not create a duplicate message.
     */
    localId: string;
    createdAtMs: number;
    /**
     * Push notifications carry their origin so the intent cannot be consumed
     * by an identically named session on another Home. Local notifications are
     * already on the active Home and leave this null.
     */
    serverUrl: string | null;
    accountId: string | null;
}>;

export type PendingNotificationQuickPromptInput = Readonly<{
    sessionId: string;
    prompt: string;
    serverUrl?: string | null;
    accountId?: string | null;
}>;

let pending: PendingNotificationQuickPrompt | null = null;
let claimedLocalId: string | null = null;
const listeners = new Set<() => void>();

function notify(): void {
    for (const listener of listeners) listener();
}

export function subscribePendingNotificationQuickPrompt(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
}

export function setPendingNotificationQuickPrompt(
    value: PendingNotificationQuickPromptInput,
    nowMs: number = Date.now(),
): void {
    const sessionId = String(value.sessionId ?? '').trim();
    const prompt = String(value.prompt ?? '').trim();
    if (!sessionId || !prompt) return;
    const serverUrl = typeof value.serverUrl === 'string' && value.serverUrl.trim()
        ? value.serverUrl.trim()
        : null;
    const accountId = typeof value.accountId === 'string' && value.accountId.trim()
        ? value.accountId.trim()
        : null;
    pending = {
        sessionId,
        prompt,
        localId: randomUUID(),
        createdAtMs: nowMs,
        serverUrl,
        accountId,
    };
    // A newer gesture supersedes the claim of an older one. Its own attempt
    // still settles by matching localId, so it cannot clear this intent.
    claimedLocalId = null;
    notify();
}

/**
 * Claim the gesture for one send attempt. The intent stays stored until the
 * attempt settles, so a remount can still surface or retry a failed send.
 */
export function claimPendingNotificationQuickPrompt(params: Readonly<{
    sessionId: string;
    nowMs?: number;
}>): PendingNotificationQuickPrompt | null {
    const current = pending;
    if (!current) return null;
    const nowMs = params.nowMs ?? Date.now();
    if (nowMs - current.createdAtMs >= PENDING_NOTIFICATION_QUICK_PROMPT_TTL_MS) {
        pending = null;
        claimedLocalId = null;
        notify();
        return null;
    }
    if (current.sessionId !== params.sessionId) return null;
    if (claimedLocalId === current.localId) return null;
    claimedLocalId = current.localId;
    return current;
}

export function completePendingNotificationQuickPrompt(localId: string): void {
    if (pending?.localId !== localId) return;
    pending = null;
    if (claimedLocalId === localId) claimedLocalId = null;
    notify();
}

/** Release a failed attempt so a later mount or an explicit retry can claim it. */
export function releasePendingNotificationQuickPrompt(localId: string): void {
    if (claimedLocalId !== localId) return;
    claimedLocalId = null;
}

export function peekPendingNotificationQuickPrompt(): PendingNotificationQuickPrompt | null {
    return pending;
}

export function clearPendingNotificationQuickPrompt(): void {
    claimedLocalId = null;
    if (!pending) return;
    pending = null;
    notify();
}
