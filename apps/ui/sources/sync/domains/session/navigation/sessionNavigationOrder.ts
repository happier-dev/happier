/**
 * Canonical owner for session-navigation order: how the visible session list and
 * the MRU order are turned into navigable entries, and how a direction step
 * resolves against them.
 *
 * Consumers (keyboard shortcuts, the session list shell, lateral swipe) read this
 * module; none of them re-implement ordering locally. Pure module: no React, no
 * `sync/store/**` dependency.
 *
 * This lived in `@/keyboard/sessions` while the keyboard was its only consumer. It moved here
 * when lateral swipe became a second consumer: ordering is a session-domain concept, and leaving
 * it under `keyboard/` would have made every non-keyboard surface either import from the keyboard
 * layer or re-derive the order. `keyboard/sessions` keeps only shortcut-availability policy.
 */

import { normalizeSessionListKeyParts, type NormalizedSessionListKeyParts } from '../listing/sessionListKeyNormalization';
import { buildSessionListIndexNodeId, type SessionListOccurrenceRole } from '../../sessionList/sessionListIndexIdentity';

export type SessionNavigationDirection = 'previous' | 'next';

export type VisibleSessionNavigationEntry = Readonly<{
    index: number;
    sessionId: string;
    sessionKey: string;
    occurrenceKey?: string;
    occurrenceRole?: SessionListOccurrenceRole;
    serverId?: string;
}>;

/**
 * Structural shape of a rendered session-list row: exactly the fields ordering needs,
 * so `SessionListIndexItem[]` — what the list actually renders — is passable as-is and
 * the surfaces that hold session records instead (archived, recent) normalize to it at
 * their own boundary rather than teaching this module a second row shape.
 */
export type SessionListLikeItem = Readonly<{
    type: string;
    sessionId?: unknown;
    serverId?: unknown;
    keyParts?: NormalizedSessionListKeyParts;
    occurrenceRole?: SessionListOccurrenceRole;
}>;

const DEFAULT_SESSION_MRU_MAX_ENTRIES = 50;

function normalizeSessionKeyPart(value: unknown): string {
    return typeof value === 'string' ? value.trim() : '';
}

export function buildServerScopedSessionKey(sessionId: string, serverId?: string | null, keyParts?: NormalizedSessionListKeyParts): string {
    const normalizedSessionId = normalizeSessionKeyPart(sessionId);
    const normalizedServerId = normalizeSessionKeyPart(serverId);
    return normalizeSessionListKeyParts(normalizedServerId, normalizedSessionId, keyParts).sessionKey ?? normalizedSessionId;
}

/**
 * Compatibility reader for the persisted pre-07.1 MRU key. It is compared by
 * construction against known structured entries and is never parsed. New writes
 * always use `sessionAddressKey`; remove this adapter with support for legacy local
 * `sessionMruOrderV1` values.
 */
function buildLegacySessionMruKey(entry: VisibleSessionNavigationEntry): string {
    return entry.serverId ? `${entry.serverId}:${entry.sessionId}` : entry.sessionId;
}

function createKnownMruEntryLookup(
    knownSessionEntries: readonly VisibleSessionNavigationEntry[],
): (rawKey: unknown) => VisibleSessionNavigationEntry | null {
    if (knownSessionEntries.length === 0) return () => null;
    const bySessionKey = new Map<string, VisibleSessionNavigationEntry>();
    for (const entry of knownSessionEntries) {
        if (!bySessionKey.has(entry.sessionKey)) {
            bySessionKey.set(entry.sessionKey, entry);
        }
    }
    let byLegacyKey: Map<string, VisibleSessionNavigationEntry | 'ambiguous'> | null = null;
    const readLegacyEntry = (key: string): VisibleSessionNavigationEntry | null => {
        if (byLegacyKey === null) {
            byLegacyKey = new Map();
            for (const entry of knownSessionEntries) {
                const legacyKey = buildLegacySessionMruKey(entry);
                const existing = byLegacyKey.get(legacyKey);
                if (existing === undefined) {
                    byLegacyKey.set(legacyKey, entry);
                } else if (existing !== 'ambiguous' && existing.sessionKey !== entry.sessionKey) {
                    byLegacyKey.set(legacyKey, 'ambiguous');
                }
            }
        }
        const match = byLegacyKey.get(key);
        return match && match !== 'ambiguous' ? match : null;
    };
    return (rawKey: unknown): VisibleSessionNavigationEntry | null => {
        const key = normalizeSessionKeyPart(rawKey);
        if (!key) return null;
        return bySessionKey.get(key) ?? readLegacyEntry(key);
    };
}

export function buildVisibleSessionNavigationEntries(
    items: readonly SessionListLikeItem[] | null | undefined,
): VisibleSessionNavigationEntry[] {
    if (!items) return [];

    const entries: VisibleSessionNavigationEntry[] = [];
    items.forEach((item, index) => {
        if (item.type !== 'session') return;
        const sessionId = normalizeSessionKeyPart(item.sessionId);
        if (!sessionId) return;
        const serverId = normalizeSessionKeyPart(item.serverId);
        entries.push({
            index,
            sessionId,
            sessionKey: buildServerScopedSessionKey(sessionId, serverId, item.keyParts),
            occurrenceKey: buildSessionListIndexNodeId({ type: 'session', sessionId, serverId, keyParts: item.keyParts, occurrenceRole: item.occurrenceRole }),
            ...(item.occurrenceRole ? { occurrenceRole: item.occurrenceRole } : null),
            ...(serverId ? { serverId } : null),
        });
    });
    return entries;
}

/**
 * Which visible entry an active session id maps onto. Server scope wins when it is known —
 * two servers can hold the same session id — and a bare id still resolves so a route opened
 * without a `serverId` param (or a captured order built from an unscoped surface) still anchors.
 */
export function findVisibleSessionNavigationEntryByScope(
    entries: readonly VisibleSessionNavigationEntry[],
    sessionId: string,
    serverId: string | null | undefined,
): VisibleSessionNavigationEntry | null {
    const normalizedSessionId = normalizeSessionKeyPart(sessionId);
    if (!normalizedSessionId) return null;
    const normalizedServerId = normalizeSessionKeyPart(serverId) || null;
    if (normalizedServerId) {
        const scoped = entries.find((entry) =>
            entry.sessionId === normalizedSessionId && entry.serverId === normalizedServerId
        );
        return scoped ?? null;
    }
    const matches = entries.filter((entry) => entry.sessionId === normalizedSessionId);
    return new Set(matches.map((entry) => entry.sessionKey)).size === 1 ? matches[0] ?? null : null;
}

export function resolveVisibleSessionNavigation(params: Readonly<{
    visibleEntries: readonly VisibleSessionNavigationEntry[];
    activeSessionKey: string | null;
    cursorOccurrenceKey: string | null;
    direction: SessionNavigationDirection;
}>): VisibleSessionNavigationEntry | null {
    const { visibleEntries, activeSessionKey, direction } = params;
    if (visibleEntries.length === 0) return null;

    const cursorIndex = params.cursorOccurrenceKey
        ? visibleEntries.findIndex((entry) => entry.occurrenceKey === params.cursorOccurrenceKey)
        : -1;
    const anchorIndex = cursorIndex >= 0
        ? cursorIndex
        : activeSessionKey
        ? visibleEntries.findIndex((entry) => entry.sessionKey === activeSessionKey)
        : -1;

    if (anchorIndex < 0) {
        return direction === 'previous'
            ? visibleEntries[visibleEntries.length - 1] ?? null
            : visibleEntries[0] ?? null;
    }

    const targetIndex = direction === 'previous'
        ? Math.max(0, anchorIndex - 1)
        : Math.min(visibleEntries.length - 1, anchorIndex + 1);
    return visibleEntries[targetIndex] ?? null;
}

export function resolveVisibleSessionEdgeNavigation(params: Readonly<{
    visibleEntries: readonly VisibleSessionNavigationEntry[];
    edge: 'first' | 'last';
}>): VisibleSessionNavigationEntry | null {
    if (params.visibleEntries.length === 0) return null;
    return params.edge === 'first'
        ? params.visibleEntries[0] ?? null
        : params.visibleEntries[params.visibleEntries.length - 1] ?? null;
}

export function moveSessionMruEntryToFront(params: Readonly<{
    order: readonly string[] | null | undefined;
    activeSessionKey: string | null;
    // Supply a projection only when resolving navigation against known rows. Recording
    // focus must retain history for other Homes and sessions not currently loaded.
    knownSessionEntries?: readonly VisibleSessionNavigationEntry[];
    maxEntries?: number;
}>): string[] {
    const activeSessionKey = normalizeSessionKeyPart(params.activeSessionKey);
    const maxEntries = Math.max(0, params.maxEntries ?? DEFAULT_SESSION_MRU_MAX_ENTRIES);
    if (maxEntries === 0) return [];
    const next: string[] = [];
    const seen = new Set<string>();

    const lookupKnown = params.knownSessionEntries
        ? createKnownMruEntryLookup(params.knownSessionEntries)
        : null;
    const resolveKey = (rawKey: unknown): string => lookupKnown
        ? lookupKnown(rawKey)?.sessionKey ?? ''
        : normalizeSessionKeyPart(rawKey);
    const activeKey = resolveKey(activeSessionKey);
    if (activeKey) {
        seen.add(activeKey);
        next.push(activeKey);
        if (next.length >= maxEntries) return next;
    }

    for (const rawKey of params.order ?? []) {
        const key = resolveKey(rawKey);
        if (!key || seen.has(key)) continue;
        seen.add(key);
        next.push(key);
        if (next.length >= maxEntries) break;
    }

    return next;
}

export function resolveSessionMruNavigation(params: Readonly<{
    order: readonly string[];
    knownSessionEntries: readonly VisibleSessionNavigationEntry[];
    activeSessionKey: string | null;
    cursorSessionKey: string | null;
    direction: SessionNavigationDirection;
}>): VisibleSessionNavigationEntry | null {
    const lookupKnown = createKnownMruEntryLookup(params.knownSessionEntries);
    const order: VisibleSessionNavigationEntry[] = [];
    for (const key of params.order) {
        const entry = lookupKnown(key);
        if (entry !== null) order.push(entry);
    }
    if (order.length === 0) return null;

    const anchorKey = normalizeSessionKeyPart(params.cursorSessionKey) || normalizeSessionKeyPart(params.activeSessionKey);
    const anchorIndex = anchorKey ? order.findIndex((entry) => entry.sessionKey === anchorKey) : -1;
    if (anchorIndex < 0) {
        const fallbackIndex = params.direction === 'previous' ? 0 : order.length - 1;
        return order[fallbackIndex] ?? null;
    }

    const delta = params.direction === 'previous' ? 1 : -1;
    const targetIndex = (anchorIndex + delta + order.length) % order.length;
    return order[targetIndex] ?? null;
}
