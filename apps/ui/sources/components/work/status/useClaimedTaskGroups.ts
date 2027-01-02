import { useMemo } from 'react';
import { shallow } from 'zustand/shallow';
import { readPieceAgentFacts, resolvePieceGroup, type PieceGroup, type PieceGroupInput } from '@happier-dev/plugin-ui/presentation';

import { bindSessionRelationRecordReader } from '@/components/sessions/work/reportSubtree';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { useServerProfilesGeneration } from '@/hooks/server/useServerProfilesGeneration';
import { resolveSessionListHomeSubscriptionKeys } from '@/sync/domains/session/listing/sessionListRowStateLookup';
import { readSessionPresentationInputSource, readSessionPresentationRecord } from '@/sync/domains/session/listing/sessionListRenderableSessionProjection';
import { useSessionContentDemand } from '@/sync/domains/session/useSessionContentDemand';
import { useStorage } from '@/sync/domains/state/storage';

import { isWorkStatusFailure, isWorkStatusNeedsYou, resolveWorkStatusTone } from './resolveWorkStatusTone';
import { readSessionWorkStatusFacts } from './sessionWorkStatusFacts';

export type ClaimedTask = Readonly<{ id: string; sessionId: string; readiness?: PieceGroupInput['readiness'] }>;
const EMPTY_GROUPS: ReadonlyMap<string, PieceGroup> = new Map();

/** The exact Session claims already admitted by the caller, using Home-qualified records and their live Work status. */
export function useClaimedTaskGroups(serverId: string | null | undefined, tasks: readonly ClaimedTask[]): ReadonlyMap<string, PieceGroup> {
    const visible = useLayoutPresentationActive();
    const enabled = !!serverId && tasks.length > 0;
    const generation = useServerProfilesGeneration(enabled);
    const scope = useMemo(() => ({
        sessions: enabled ? [...new Set(tasks.map(task => task.sessionId))] : [],
        sessionListRowsByServerId: enabled ? resolveSessionListHomeSubscriptionKeys(serverId) : [],
    }), [enabled, generation, serverId, tasks]);
    const addresses = useMemo(() => serverId ? scope.sessions.map(sessionId => ({ serverId, sessionId })) : [],
        [scope.sessions, serverId]);
    useSessionContentDemand(addresses, {
        tag: 'WorkflowAssignment.claimedSessions', hydrate: 'viewport', active: visible, resetVersion: generation,
    });
    return useStorage(state => {
        if (!serverId || !enabled) return EMPTY_GROUPS;
        const read = bindSessionRelationRecordReader(state.sessions, serverId, state.sessionListRowsByServerId);
        const now = Date.now();
        const agents = new Map<string, Omit<PieceGroupInput, 'state' | 'readiness'>>();
        const groups = new Map<string, PieceGroup>();
        for (const { id, sessionId, readiness } of tasks) {
            if (!agents.has(sessionId)) {
                const session = read(sessionId);
                if (!session) {
                    agents.set(sessionId, { sessionLoading: true });
                } else {
                    const facts = readSessionWorkStatusFacts(readSessionPresentationRecord(session), now, readSessionPresentationInputSource(session));
                    const status = resolveWorkStatusTone({ kind: 'session', facts, describeArchivedStop: true });
                    agents.set(sessionId, {
                        ...readPieceAgentFacts({ ...status, settled: facts.settled }),
                        questionWaiting: status.hasCurrentRequest === true || isWorkStatusNeedsYou(status),
                        lastAttempt: isWorkStatusFailure(status) ? 'failed' : undefined,
                    });
                }
            }
            const group = resolvePieceGroup({ state: 'started', readiness, ...agents.get(sessionId) });
            if (group !== null) groups.set(id, group);
        }
        return groups;
    }, scope, shallow);
}
