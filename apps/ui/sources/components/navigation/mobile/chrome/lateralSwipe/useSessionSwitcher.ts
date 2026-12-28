/**
 * The JS side of the phone's session switcher: which rows each gesture shows, and what opening
 * one does. One owner for every input that moves sessions from the bar — drag up, sideways,
 * flicks, the docked panel and the VoiceOver/TalkBack band actions — so there is exactly one
 * answer to what lies each way and what the person is told about the landing.
 *
 * Ordering is not decided here (`sessionSwitcherOrder` owns both sources); rows, cursor,
 * workspace tabs, and source settings are read once per touch (`prepare()`), never subscribed,
 * because this lives in chrome on every session.
 */

import * as React from 'react';

import { readPhoneWorkspaceTabsSnapshot } from '@/components/appShell/workspace/usePhoneWorkspaceTabs';
import { useWorkspaceRouterOperations } from '@/components/appShell/workspace/WorkspaceNavigationContext';
import { announceAccessibilityMessage } from '@/components/ui/accessibility/announceAccessibilityMessage';
import { useNavigateToSession } from '@/hooks/session/useNavigateToSession';
import { useSessionRecordingVisibility } from '@/hooks/session/useSessionListRecordingPrivacy';
import { readSessionRecordingVisibility } from '@/sync/store/sessionRecordingVisibility';
import { readSessionNavigationCursor } from '@/sync/domains/session/navigation/sessionNavigationCursorStore';
import { readSessionMruOrder } from '@/sync/domains/session/navigation/recentSessions';
import {
    buildServerScopedSessionKey,
    moveSessionMruEntryToFront,
    type SessionNavigationDirection,
} from '@/sync/domains/session/navigation/sessionNavigationOrder';
import {
    resolveSessionSwitcherDirectionalEntries,
    resolveSessionSwitcherFlickTarget,
    resolveSessionSwitcherRecentPool,
    resolveSessionSwitcherVerticalEntries,
    type SessionSwitcherOpenTab,
    type SessionSwitcherSource,
} from '@/sync/domains/session/navigation/sessionSwitcherOrder';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import { storage, useActiveServerAccountScope } from '@/sync/domains/state/storage';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';

import {
    buildSessionSwitcherAddressIndex,
    readFirstSessionSwitcherLanding,
    readSessionSwitcherRows,
    type SessionSwitcherRow,
    type SessionSwitcherTabPresentation,
} from './sessionSwitcherRows';

/** Which panel the switcher shows: the vertical one (drag up, hold), or sideways one way. */
export type SessionSwitcherMode = 'up' | SessionNavigationDirection;

export type SessionSwitcherPrepared = Readonly<{
    rows: Readonly<Record<SessionSwitcherMode, readonly SessionSwitcherRow[]>>;
    sources: Readonly<Record<SessionSwitcherMode, SessionSwitcherSource>>;
    /** The row for where you are, for "Here" / "Stay on …". */
    current: SessionSwitcherRow | null;
    /** Open tabs lead the recent order (two or more open). */
    tabsSynced: boolean;
    /** Frozen vertical order; independent of the sideways preference. */
    flickOrder: Readonly<{ rows: readonly SessionSwitcherRow[]; index: number; cycle: boolean }>;
}>;

/** Flicks within this window walk one frozen order (the iOS quick-switch rule). */
const FLICK_BURST_MS = 1500;

type Burst = { rows: readonly SessionSwitcherRow[]; index: number; cycle: boolean; timer: ReturnType<typeof setTimeout> | null };

export type SessionSwitcher = Readonly<{
    /** Reads every row the gestures can show, once per touch. */
    prepare: () => SessionSwitcherPrepared;
    /** Opens a row: a session, or an open tab. Announces the landing. */
    open: (row: SessionSwitcherRow) => void;
    /** One flick that way; false when there is nowhere to go. */
    flick: (direction: SessionNavigationDirection) => SessionSwitcherRow | null;
    /** The band's accessibility step: the nearest row sideways that way. */
    step: (direction: SessionNavigationDirection) => boolean;
}>;

export function useSessionSwitcher(params: Readonly<{ sessionId: string | null; serverId: string | null }>): SessionSwitcher {
    // Stable router operations let prepare()/open() read live phone tabs on demand without
    // subscribing always-mounted session chrome to workspace state, tab titles, or store slices.
    const routerOps = useWorkspaceRouterOperations();
    const draftScope = useActiveServerAccountScope();
    const navigateToSession = useNavigateToSession();
    const visibility = useSessionRecordingVisibility();

    const latest = React.useRef({ ...params, routerOps, draftScope, navigateToSession });
    latest.current = { ...params, routerOps, draftScope, navigateToSession };
    const burst = React.useRef<Burst | null>(null);

    const readOrder = React.useCallback(() => {
        const { sessionId, serverId, routerOps: workspaceOps, draftScope: scope } = latest.current;
        const storeState = storage.getState();
        const state = storeState as unknown as Parameters<typeof readSessionSwitcherRows>[0]['state'];
        const order = readSessionNavigationCursor();
        const phoneTabs = readPhoneWorkspaceTabsSnapshot(workspaceOps?.read() ?? null);
        const up: SessionSwitcherSource = storeState.settings.sessionSwitcherDragUpSource === 'list' ? 'list' : 'recent';
        const side: SessionSwitcherSource = storeState.settings.sessionCockpitSwipeSource === 'recent' ? 'recent' : 'list';
        const isSessionVisible = readSessionRecordingVisibility();
        const cursorEntries = order?.entries ?? [];
        // The current session's key in the shape every other key has: the captured list's entry when
        // it is there (a route opened without a serverId still anchors), else this Home's address.
        const matching = sessionId ? cursorEntries.filter((entry) => entry.sessionId === sessionId) : [];
        const listServerId = matching.length === 1 ? matching[0].serverId ?? null : null;
        const scopedServerId = serverId ?? listServerId ?? scope?.serverId ?? null;
        const currentAddress: SessionAddress | null = sessionId && scopedServerId ? { serverId: scopedServerId, sessionId } : null;
        const currentKey = sessionId ? buildServerScopedSessionKey(sessionId, scopedServerId) : null;

        const openTabs: SessionSwitcherOpenTab[] = [];
        const tabsById = new Map<string, SessionSwitcherTabPresentation>();
        const tabAddresses: SessionAddress[] = [];
        for (const tab of phoneTabs) {
            if (tab.preview) continue; // The preview is history, not a kept tab: it lives in Recent.
            const session = tab.session && (tab.session.serverId ?? scope?.serverId)
                ? { serverId: (tab.session.serverId ?? scope?.serverId) as string, sessionId: tab.session.sessionId }
                : null;
            if (session && !isSessionVisible(session)) continue;
            if (session) tabAddresses.push(session);
            openTabs.push({ tabId: tab.id, sessionKey: session ? buildServerScopedSessionKey(session.sessionId, session.serverId) : null });
            tabsById.set(tab.id, { tabId: tab.id, title: tab.title, icon: tab.icon, unavailable: tab.unavailable, session, context: tab.context });
        }
        const addressByKey = buildSessionSwitcherAddressIndex(state, [
            ...cursorEntries.flatMap((entry) => (entry.serverId ? [{ serverId: entry.serverId, sessionId: entry.sessionId }] : [])),
            ...tabAddresses,
            ...(currentAddress ? [currentAddress] : []),
        ]);
        const mru = readSessionMruOrder();
        // Fast O(|mru|) normalization against canonical keys; fall back to full knownSessionEntries scan only if a legacy key misses.
        let needsLegacyMruResolution = false;
        const fastMru: string[] = [];
        const seenMru = new Set<string>();
        for (let i = 0; i < mru.length; i += 1) {
            const rawKey = typeof mru[i] === "string" ? mru[i]!.trim() : "";
            if (!rawKey) continue;
            const address = addressByKey.get(rawKey);
            if (!address) {
                needsLegacyMruResolution = true;
                break;
            }
            if (!seenMru.has(rawKey)) {
                seenMru.add(rawKey);
                if (isSessionVisible(address)) fastMru.push(rawKey);
            }
        }
        const normalizedMru = needsLegacyMruResolution
            ? moveSessionMruEntryToFront({ order: mru, activeSessionKey: null, maxEntries: mru.length,
                knownSessionEntries: Array.from(addressByKey, ([sessionKey, address], index) => ({ index, sessionKey, ...address })) })
                .filter(key => { const address = addressByKey.get(key); return !address || isSessionVisible(address); })
            : fastMru;
        const pool = resolveSessionSwitcherRecentPool({ currentKey, mruSessionKeys: normalizedMru, openTabs });
        const listSessionKeys = cursorEntries.map((entry) => entry.sessionKey);
        return { state, scope, up, side, isSessionVisible, currentKey, listSessionKeys, pool, addressByKey, tabsById, tabsSynced: openTabs.length >= 2 } as const;
    }, []);

    const prepare = React.useCallback((): SessionSwitcherPrepared => {
        const { state, scope, up, side, isSessionVisible, currentKey, listSessionKeys, pool, addressByKey, tabsById, tabsSynced } = readOrder();
        const nowMs = Date.now();
        const rowCache = new Map<string, SessionSwitcherRow | null>();
        const read = (entries: Parameters<typeof readSessionSwitcherRows>[0]['entries']): SessionSwitcherRow[] => {
            const result: SessionSwitcherRow[] = [];
            for (let i = 0; i < entries.length; i += 1) {
                const entry = entries[i]!;
                const cacheKey = `${entry.section}\0${entry.key}\0${entry.sessionKey ?? ""}\0${entry.tabId ?? ""}`;
                let row = rowCache.get(cacheKey);
                if (row === undefined) {
                    row = readSessionSwitcherRows({
                        entries: [entry], state, addressByKey, tabsById, draftScope: scope, nowMs, isSessionVisible,
                    })[0] ?? null;
                    rowCache.set(cacheKey, row);
                }
                if (row !== null) result.push(row);
            }
            return result;
        };
        const directional = (direction: SessionNavigationDirection, source = side) => read(resolveSessionSwitcherDirectionalEntries({
            source, direction, currentKey, listSessionKeys, pool,
        }));
        const current = currentKey
            ? read([{ key: currentKey, section: 'recent', sessionKey: currentKey, tabId: null }])[0] ?? null
            : null;
        const vertical = read(resolveSessionSwitcherVerticalEntries({ source: up, currentKey, listSessionKeys, pool }));
        const nextRows = directional('next');
        const previousRows = directional('previous');
        const previous = up === 'list' ? (side === 'list' ? previousRows : directional('previous', up)) : [];
        const flickNext = up === 'list' ? (side === 'list' ? nextRows : directional('next', up)) : [];
        const flickRows = up === 'list'
            ? [...previous.slice().reverse(), ...(current ? [current] : []), ...flickNext]
            : [...(current ? [current] : []), ...vertical];
        return {
            rows: {
                up: vertical,
                next: nextRows,
                previous: previousRows,
            },
            sources: { up, next: side, previous: side },
            current,
            tabsSynced,
            flickOrder: { rows: flickRows, index: current ? previous.length : -1, cycle: up === 'recent' && tabsSynced },
        };
    }, [readOrder, visibility]);

    const open = React.useCallback((row: Pick<SessionSwitcherRow, 'target' | 'title'>) => {
        const { navigateToSession: navigate, routerOps: workspaceOps } = latest.current;
        const phone = workspaceOps?.read().phone ?? null;
        if (row.target.kind === 'tab') phone?.activateTab(row.target.tabId);
        else if (row.target.tabId) phone?.activateTab(row.target.tabId);
        else fireAndForget(navigate(row.target.sessionId, row.target.serverId ? { serverId: row.target.serverId } : undefined));
        announceAccessibilityMessage(t('phoneNav.switcher.switchedTo', { name: row.title }));
    }, []);

    React.useEffect(() => {
        if (burst.current?.timer) clearTimeout(burst.current.timer);
        burst.current = null;
    }, [visibility]);

    const flick = React.useCallback((direction: SessionNavigationDirection): SessionSwitcherRow | null => {
        let current = burst.current;
        if (!current) {
            // Freeze the order the flicks walk: the vertical source, with where you are in it.
            const prepared = prepare();
            current = { ...prepared.flickOrder, timer: null };
        }
        const target = resolveSessionSwitcherFlickTarget({
            length: current.rows.length, fromIndex: current.index, direction, cycle: current.cycle,
        });
        if (target === null) return null;
        current.index = target;
        if (current.timer) clearTimeout(current.timer);
        current.timer = setTimeout(() => { burst.current = null; }, FLICK_BURST_MS);
        burst.current = current;
        const row = current.rows[target];
        open(row);
        return row;
    }, [open, prepare]);

    React.useEffect(() => () => {
        if (burst.current?.timer) clearTimeout(burst.current.timer);
    }, []);

    const step = React.useCallback((direction: SessionNavigationDirection): boolean => {
        const { state, side, isSessionVisible, currentKey, listSessionKeys, pool, addressByKey, tabsById } = readOrder();
        const entries = resolveSessionSwitcherDirectionalEntries({ source: side, direction, currentKey, listSessionKeys, pool });
        const row = readFirstSessionSwitcherLanding(entries, { state, addressByKey, tabsById, isSessionVisible });
        if (!row) return false;
        open(row);
        return true;
    }, [open, readOrder]);

    return React.useMemo(() => ({ prepare, open, flick, step }), [flick, open, prepare, step]);
}
