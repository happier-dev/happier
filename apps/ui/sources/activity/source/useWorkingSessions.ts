import * as React from 'react';

import { readSessionTurnStartedAtMs } from '@/sync/domains/session/awareness/useSessionAwareness';
import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { sessionAddressKey } from '@/sync/domains/session/sessionAddress';

import { createActivitySourceAddressTable } from './activitySourceSessionAddresses';
import { forEachActivitySummaryCandidate, readActivityCandidateWorkingBoundaryMs } from './buildActivityOverviewFromSource';
import { useSharedActivitySourceProjection, type ActivitySourceProjector } from './sharedActivitySourceProjection';

type WorkingSession = Readonly<{ homeId: string; sessionId: string; startedAtMs: number | null; nextExpiryAtMs: number | null }>;

type WorkingSessions = Readonly<{
    /** Every Session working now, by its Home's scope, then its id: when its running turn started, null when unknown. */
    startedAtMsByHome: ReadonlyMap<string, ReadonlyMap<string, number | null>>;
    nextAttentionBoundaryMs: number | null;
}>;

/** The Sessions the Activity summary's own walk calls working (`reasons.isThinking`); one Session's change re-reads that Session. */
function createWorkingSessionsProjector(): ActivitySourceProjector<WorkingSessions> {
    let nowMs = Date.now();
    const table = createActivitySourceAddressTable<WorkingSession>({
        includeWarmSourceWhenNotReady: true,
        classify: (source, addresses) => {
            const working = new Map<string, WorkingSession>();
            forEachActivitySummaryCandidate({ source, nowMs, includeWarmSourceWhenNotReady: true, addresses }, ({ entry, candidate }) => {
                if (!candidate.reasons.isThinking) return;
                working.set(sessionAddressKey(entry.address), {
                    homeId: resolveServerProfileScopeIdForIdentifier(entry.address.serverId),
                    sessionId: entry.address.sessionId,
                    startedAtMs: readSessionTurnStartedAtMs(candidate.presentationSource?.lifecycle ?? candidate.session),
                    nextExpiryAtMs: readActivityCandidateWorkingBoundaryMs(candidate, nowMs),
                });
            });
            return working;
        },
        isSame: (left, right) => left.homeId === right.homeId && left.sessionId === right.sessionId && left.startedAtMs === right.startedAtMs && left.nextExpiryAtMs === right.nextExpiryAtMs,
    });
    let published: WorkingSessions | undefined;
    return {
        project: ({ source, nowMs: projectedAtMs, state }) => {
            nowMs = projectedAtMs;
            if (!table.update(source, state) && published) return published;
            const startedAtMsByHome = new Map<string, Map<string, number | null>>();
            let nextAttentionBoundaryMs: number | null = null;
            for (const { homeId, sessionId, startedAtMs, nextExpiryAtMs } of table.entries().values()) {
                const home = startedAtMsByHome.get(homeId) ?? new Map<string, number | null>();
                startedAtMsByHome.set(homeId, home.set(sessionId, startedAtMs));
                if (nextExpiryAtMs !== null && (nextAttentionBoundaryMs === null || nextExpiryAtMs < nextAttentionBoundaryMs)) nextAttentionBoundaryMs = nextExpiryAtMs;
            }
            published = { startedAtMsByHome, nextAttentionBoundaryMs };
            return published;
        },
        observeUnchangedSource: state => table.observeUnchangedSource(state),
    };
}

const NONE_WORKING: ReadonlyMap<string, number | null> = new Map();
const retainNext = (_previous: WorkingSessions | undefined, next: WorkingSessions) => next;

/**
 * Which Sessions of one Home work at this moment (every one, or of the asked ids), and since when (null: working, start
 * unknown). A Session the account's Activity does not hold is absent, never "not working". It renders its reader only
 * when one of them starts or stops; `presented: false` keeps the last answer and reads nothing.
 */
export function useWorkingSessions(serverId: string, sessionIds: readonly string[] | null, presented: boolean): ReadonlyMap<string, number | null> {
    const pick = React.useMemo(() => {
        const homeId = resolveServerProfileScopeIdForIdentifier(serverId);
        const asked = sessionIds && new Set(sessionIds);
        let held: WorkingSessions | undefined;
        return (all: WorkingSessions): WorkingSessions => {
            const mine = new Map([...all.startedAtMsByHome.get(homeId) ?? []].filter(([id]) => !asked || asked.has(id)));
            const before = held?.startedAtMsByHome.get(homeId);
            if (held && before && held.nextAttentionBoundaryMs === all.nextAttentionBoundaryMs && before.size === mine.size
                && [...mine].every(([id, at]) => before.get(id) === at)) return held;
            held = { startedAtMsByHome: new Map([[homeId, mine]]), nextAttentionBoundaryMs: all.nextAttentionBoundaryMs };
            return held;
        };
    }, [serverId, sessionIds]);
    const working = useSharedActivitySourceProjection(createWorkingSessionsProjector, retainNext, { presented, changeDetection: 'identity', pick });
    return working.startedAtMsByHome.get(resolveServerProfileScopeIdForIdentifier(serverId)) ?? NONE_WORKING;
}
