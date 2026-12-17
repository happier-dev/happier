import type { Session } from '@/sync/domains/state/storageTypes';
import type { SessionListRenderableSession } from '@/sync/domains/session/listing/sessionListRenderable';
import type { SessionListIndexItem } from '@/sync/domains/sessionList/sessionListIndex';
import { sessionAddressKey } from '@/sync/domains/session/sessionAddress';
import { resolveServerIdForSessionIdFromLocalState } from '@/sync/domains/session/resolveSessionAddressFromLocalState';
import { useStorage } from '@/sync/domains/state/storageStore';
import { useMemo } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { isUserFacingSession } from '@/sync/domains/session/listing/isUserFacingSession';
import type { SessionSelectionCandidate } from './projectSessionSelectionRows';

export function isWritableSessionSelectionCandidate(session: SessionSelectionCandidate): boolean {
    return session.access?.capabilities.submitAgentInput === true && isUserFacingSession(session);
}

export function isReadableSessionSelectionCandidate(session: Session | SessionListRenderableSession): boolean {
    return session.access?.capabilities.readTranscript === true && isUserFacingSession(session);
}

export function readSessionListIndexSessionItems(
    byServer: Readonly<Record<string, readonly SessionListIndexItem[] | null | undefined>>,
): Extract<SessionListIndexItem, { type: 'session' }>[] {
    const out: Extract<SessionListIndexItem, { type: 'session' }>[] = [];
    for (const [serverId, items] of Object.entries(byServer)) {
        if (!serverId.trim() || !Array.isArray(items)) continue;
        for (const item of items) {
            if (item.type === 'session') out.push(item.serverId ? item : { ...item, serverId });
        }
    }
    return out;
}

const EMPTY_SESSION_FACTS: ReadonlyArray<Session | string> = [];

export function useSessionSelectionCandidates(
    sessionListItems: readonly Extract<SessionListIndexItem, { type: 'session' }>[],
    indexedRows: ReadonlyMap<string, SessionListRenderableSession>,
): SessionSelectionCandidate[] {
    const liveFallbackFacts = useStorage(useShallow(state => {
        if (!state.isDataReady) return EMPTY_SESSION_FACTS;
        const facts: Array<Session | string> = [];
        for (const session of Object.values(state.sessions)) {
            if (!session.id.trim() || !isUserFacingSession(session)) continue;
            const serverId = (session.serverId ?? resolveServerIdForSessionIdFromLocalState(state, session.id))?.trim();
            if (!serverId || indexedRows.has(sessionAddressKey({ serverId, sessionId: session.id }))) continue;
            facts.push(session, serverId);
        }
        return facts;
    }), { sessions: true, isDataReady: true, ordinarySessionListMembershipByServerId: true });
    return useMemo(() => {
        const targets: SessionSelectionCandidate[] = [];
        const seen = new Set<string>();
        for (const item of sessionListItems) {
            const serverId = item.serverId?.trim();
            if (!serverId) continue;
            const key = sessionAddressKey({ serverId, sessionId: item.sessionId });
            if (seen.has(key)) continue;
            const row = indexedRows.get(key);
            if (!row?.id.trim()) continue;
            seen.add(key);
            if (isUserFacingSession(row)) targets.push({ ...row, serverId });
        }
        for (let index = 0; index < liveFallbackFacts.length; index += 2) {
            const session = liveFallbackFacts[index];
            const serverId = liveFallbackFacts[index + 1];
            if (typeof session !== 'object' || typeof serverId !== 'string') continue;
            targets.push({ ...session, serverId });
        }
        return targets;
    }, [indexedRows, liveFallbackFacts, sessionListItems]);
}
