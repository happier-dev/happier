import * as React from 'react';

import { useBooleanSignal } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import type { SessionLeavingRule } from '@/sync/api/session/apiSessionLeaving';
import type { SessionListRenderableSession } from '@/sync/domains/session/listing/sessionListRenderable';
import { useServerFeaturesRuntimeSnapshot } from '@/sync/domains/features/featureDecisionRuntime';
import { buildSessionOrganizationServerKey } from '@/sync/domains/session/organization/keys';
import {
    leavingSessionPolicyKey,
    readLeavingSessionPolicy,
    retainLeavingSessions,
    useLeavingSessionsValue,
    type LeavingSession,
    type LeavingSessionsData,
    type LeavingSessionsEntry,
} from '@/sync/domains/session/retention/leavingSessionsResource';
import { useStorage } from '@/sync/domains/state/storage';
import { EMPTY_STORAGE_SCOPE } from '@/sync/domains/state/storageSubscriptions';
import type { StorageState } from '@/sync/store/types';

import { formatLeavingRowLabel } from './keepOrLetGoCopy';

/**
 * What the session list shows about leaving sessions: the leaving read minus anything pinned since.
 *
 * One provider per list mount owns the read (its demand) and publishes this view through context, so
 * the foot and every row read the same projection: a row's "Leaves 31 Dec" label is one map lookup,
 * not a store subscription per row. The view's identity changes only when the leaving read or the
 * pinned membership of its sessions changes, so session list arrivals re-render nothing here.
 */
export type LeavingSessionsView = Readonly<{
    serverId: string;
    rule: SessionLeavingRule;
    /** Unpinned leaving sessions, soonest first. */
    sessions: readonly LeavingSession[];
    leavesAtById: ReadonlyMap<string, number>;
    /** Server count less the sessions pinned since the read. */
    count: number;
    truncated: boolean;
    soonestLeavesAt: number | null;
    newestLeavesAt: number;
    batchId?: string;
}>;

const LeavingSessionsViewContext = React.createContext<LeavingSessionsView | null>(null);

const EMPTY_SESSIONS: readonly LeavingSession[] = Object.freeze([]);
const EMPTY_PIN_KEYS: readonly string[] = Object.freeze([]);
const selectEntry = (entry: LeavingSessionsEntry) => entry;

/**
 * The pinned members of a leaving read, as a newline-joined id list: a stable primitive, so a store
 * selector over it renders nothing on an unrelated store change.
 */
export function selectPinnedLeavingKey(state: StorageState, serverId: string, sessions: readonly LeavingSession[]): string {
    let key = '';
    for (const session of sessions) {
        if (state.sessionOrganizationPinsBySessionKey[buildSessionOrganizationServerKey(serverId, session.id)]) {
            key += `${session.id}\n`;
        }
    }
    return key;
}

/** The one projection of a leaving read into what the list and the Keep stack show. */
export function projectLeavingSessionsView(
    serverId: string,
    data: LeavingSessionsData | null,
    pinnedKey: string,
): LeavingSessionsView | null {
    if (!data) return null;
    const pinnedIds = new Set(pinnedKey.split('\n').filter(Boolean));
    const sessions = pinnedIds.size === 0 ? data.sessions : data.sessions.filter((session) => !pinnedIds.has(session.id));
    const count = Math.max(sessions.length, data.count - (data.sessions.length - sessions.length));
    const truncated = data.sessions.length < data.count;
    const newestLeavesAt = data.newestLeavesAt ?? sessions.at(-1)?.leavesAt;
    if (count === 0 || newestLeavesAt === undefined) return null;
    return {
        serverId,
        rule: data.rule,
        sessions,
        leavesAtById: sessions === data.sessions
            ? data.leavesAtById
            : new Map(sessions.map((session) => [session.id, session.leavesAt])),
        count,
        truncated,
        soonestLeavesAt: truncated ? null : sessions[0]?.leavesAt ?? null,
        newestLeavesAt,
        batchId: data.batchId ?? undefined,
    };
}

function useLeavingSessionsViewValue(enabled: boolean): LeavingSessionsView | null {
    const snapshot = useServerFeaturesRuntimeSnapshot({ enabled });
    const policy = readLeavingSessionPolicy(snapshot);
    const policyKey = leavingSessionPolicyKey(policy);
    const observed = enabled && snapshot.status === "ready";
    const mayRead = enabled && policy !== null;
    const gate = useBooleanSignal(mayRead);
    const entry = useLeavingSessionsValue(selectEntry, gate);
    React.useEffect(() => (observed ? retainLeavingSessions(policyKey) : undefined), [observed, entry.serverId, policyKey]);
    const data = mayRead && (entry.status === 'ready' || entry.status === 'loading') ? entry.data : null;
    const sessions = data?.sessions ?? EMPTY_SESSIONS;
    const serverId = entry.serverId;
    const pinScope = React.useMemo(() => ({
        sessionOrganizationPinsBySessionKey: sessions.length === 0
            ? EMPTY_PIN_KEYS
            : sessions.map((session) => buildSessionOrganizationServerKey(serverId, session.id)),
    }), [serverId, sessions]);
    const pinnedKey = useStorage(React.useCallback(
        (state: StorageState) => selectPinnedLeavingKey(state, serverId, sessions),
        [serverId, sessions],
    ), mayRead ? pinScope : EMPTY_STORAGE_SCOPE);
    return React.useMemo(
        () => (mayRead ? projectLeavingSessionsView(serverId, data, pinnedKey) : null),
        [data, mayRead, pinnedKey, serverId],
    );
}

export function LeavingSessionsProvider(props: Readonly<{ enabled: boolean; children: React.ReactNode }>) {
    const view = useLeavingSessionsViewValue(props.enabled);
    return (
        <LeavingSessionsViewContext.Provider value={view}>
            {props.children}
        </LeavingSessionsViewContext.Provider>
    );
}

export function useLeavingSessionsView(): LeavingSessionsView | null {
    return React.useContext(LeavingSessionsViewContext);
}

/** The row subtitle for a leaving session, or null. One lookup in the published view. */
export function useLeavingSessionRowLabel(
    sessionId: string,
    serverId: string | null | undefined,
    listDeadline: number | undefined,
    pinned: boolean | undefined,
    currentStorageState: SessionListRenderableSession['currentStorageState'],
): string | null {
    const view = React.useContext(LeavingSessionsViewContext);
    if (!view || pinned || currentStorageState === 'machine_only') return null;
    if (serverId && serverId !== view.serverId) return null;
    const leavesAt = view.leavesAtById.get(sessionId) ?? (view.truncated ? listDeadline : undefined);
    return leavesAt === undefined ? null : formatLeavingRowLabel(leavesAt, Date.now());
}
