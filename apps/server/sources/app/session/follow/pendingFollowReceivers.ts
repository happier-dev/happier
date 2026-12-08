import { isActiveHomeAccountStatus } from '@happier-dev/protocol/home/governance';
import { compareSessionFollowFrontierProgressV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowFrontierV1';
import type { SessionFollowPendingReceiversResponseV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowTransportV1';
import { inReadSnapshot, type Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { readStoredCommittedSessionInputMachineTarget } from '@/app/session/messages/sessionInputAdmission';
import { readCurrentSourceSessionFollowFrontier, readStoredSessionFollowFrontier,
    SESSION_FOLLOW_SOURCE_FRONTIER_SELECT } from '@/app/session/relations/sessionEdgeFrontier';
import { observePendingSessionFollowForInactiveDestinationInTx } from './sessionFollowEdgeService';
import { readPendingStalledSessionFollowReceiverIdsInTx } from './sessionFollowStalledRule';

type ReceiverScope = Omit<Parameters<typeof observePendingSessionFollowForInactiveDestinationInTx>[1], 'destinationSessionId'>;

/** Existing frontiers narrow discovery; the observation owner alone admits actual work and placement. */
export async function readPendingFollowReceiversInTx(tx: Tx, input: ReceiverScope): Promise<SessionFollowPendingReceiversResponseV1> {
    const account = await tx.account.findUnique({ where: { id: input.accountId }, select: { status: true } });
    if (!account || !isActiveHomeAccountStatus(account.status)) return { ok: true, v: 1, sessionIds: [] };
    const [edges, stalledReceiverIds] = await Promise.all([
        tx.sessionFollowEdge.findMany({
            where: { destinationSession: { accountId: input.accountId, archivedAt: null } },
            select: { destinationSessionId: true, deliveredTranscriptSeq: true, deliveredReadyEventSeq: true,
                deliveredAgentStateVersion: true, deliveredTurnId: true, deliveredTurnStatus: true,
                destinationSession: { select: { id: true, accountId: true, archivedAt: true, runtimeMachineTarget: true } },
                sourceSession: { select: { ...SESSION_FOLLOW_SOURCE_FRONTIER_SELECT, archivedAt: true } },
                sourceDiscussion: { select: { messageSeq: true, archivedAt: true } } },
        }),
        readPendingStalledSessionFollowReceiverIdsInTx(tx, input),
    ]);
    const candidates = new Set(stalledReceiverIds);
    const knownDestinations = new Map<string, Readonly<{
        id: string; accountId: string; archivedAt: Date | null; runtimeMachineTarget: unknown;
    }>>();
    for (const edge of edges) {
        if (edge.sourceSession?.archivedAt === null && compareSessionFollowFrontierProgressV1(
            readStoredSessionFollowFrontier(edge), readCurrentSourceSessionFollowFrontier(edge.sourceSession),
        ) === 'ahead' || edge.sourceDiscussion?.archivedAt === null
            && edge.sourceDiscussion.messageSeq > edge.deliveredTranscriptSeq) {
            candidates.add(edge.destinationSessionId);
            knownDestinations.set(edge.destinationSessionId, edge.destinationSession);
        }
    }
    if (candidates.size === 0) return { ok: true, v: 1, sessionIds: [] };
    // Batch-narrow to destinations whose committed placement matches this Machine/installation
    // before invoking per-destination observation (which remains the sole admission authority).
    const unknownCandidates = [...candidates].filter(id => !knownDestinations.has(id));
    for (const ids of portableQueryChunks({ values: unknownCandidates, bindingsPerValue: 1, fixedBindings: 2 })) {
        const rows = await tx.session.findMany({
            where: { id: { in: [...ids] }, accountId: input.accountId, archivedAt: null },
            select: { id: true, accountId: true, archivedAt: true, runtimeMachineTarget: true },
        });
        for (const row of rows) knownDestinations.set(row.id, row);
    }
    const placedCandidates: string[] = [];
    for (const destinationSessionId of candidates) {
        const row = knownDestinations.get(destinationSessionId);
        if (!row) continue;
        const target = readStoredCommittedSessionInputMachineTarget(row);
        if (target?.accountId === input.accountId
            && target.machineId === input.machineId
            && target.installationId === input.installationId) {
            placedCandidates.push(destinationSessionId);
        }
    }
    const observed = await Promise.all(placedCandidates.map(async destinationSessionId => {
        const result = await observePendingSessionFollowForInactiveDestinationInTx(tx, { ...input, destinationSessionId });
        return result.ok && result.observations.length ? destinationSessionId : null;
    }));
    const sessionIds = observed.filter((sessionId): sessionId is string => sessionId !== null);
    return { ok: true, v: 1, sessionIds: sessionIds.sort() };
}

/** Reconnect is the natural recovery boundary; no new stored work marker is needed. */
export async function readPendingFollowReceivers(input: ReceiverScope): Promise<SessionFollowPendingReceiversResponseV1> {
    return inReadSnapshot(tx => readPendingFollowReceiversInTx(tx, input));
}
