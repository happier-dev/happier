import type { AgentSessionRuntime, AgentSessionRuntimeEvent } from '@happier-dev/plugin-sdk/agents/runtime';
import type { SessionTurnV1, SessionTurnsProjectionV1 } from '@happier-dev/protocol/sessions/turns/sessionTurnV1';
import type { SessionCloudTranscriptObservationResultV1 } from '@happier-dev/protocol/sessions/messages/transcriptObservationV1';

import {
    getSessionCommittedTranscriptLocalIds,
    type CommittedTranscriptLocalIdBaseline,
} from './committedTranscriptLocalIdBaseline.js';
import {
    projectRuntimeTranscriptEvent,
    useSessionScopedRuntimeToolIds,
    type RuntimeTranscriptProjectionSession,
} from './projectRuntimeTranscriptEvent.js';
import { AsyncLock } from './asyncLock.js';
import { RuntimeTranscriptRequiredAdmissionError } from './runtimeTranscriptAdmissionError.js';

type CloudRecoveryTurn = Pick<SessionTurnV1, 'turnId' | 'agentTurnId' | 'status'>;
type CloudRecoveryTurnProjection = Pick<SessionTurnsProjectionV1, 'latestTurnId'>
    & Readonly<{ turns: readonly CloudRecoveryTurn[] }>;

export function createCloudTranscriptObservation(input: Readonly<{
    committedLocalIds: Set<string>;
    projectReplayEvent: (event: AgentSessionRuntimeEvent, signal: AbortSignal) => Promise<boolean>;
    readCloudTranscript: NonNullable<AgentSessionRuntime['readCloudTranscript']>;
    readTurns?: (signal: AbortSignal) => Promise<CloudRecoveryTurnProjection | null>;
    loadCommittedLocalIds?: (options: Readonly<{ signal: AbortSignal }>) => Promise<CommittedTranscriptLocalIdBaseline>;
    lifetime: AbortSignal;
    observeTerminalTurn: (event: Extract<AgentSessionRuntimeEvent, { kind: 'turn-complete' | 'turn-failed' }>) => void;
}>) {
    const lock = new AsyncLock();
    const committed = input.committedLocalIds;
    let hasBaseline = input.loadCommittedLocalIds === undefined;
    let cursor: string | null = null;
    let retainedTurn: Parameters<NonNullable<AgentSessionRuntime['readCloudTranscript']>>[0]['retainedTurn'] | null;
    const unavailable = { status: 'unavailable', code: 'target_unavailable' } as const;

    return (demand?: AbortSignal) => lock.inLock(async (): Promise<SessionCloudTranscriptObservationResultV1> => {
        const signal = demand ? AbortSignal.any([demand, input.lifetime]) : input.lifetime;
        if (signal.aborted) return unavailable;
        try {
            if (retainedTurn === undefined && input.readTurns) {
                const turns = await input.readTurns(signal);
                if (!turns || signal.aborted) return unavailable;
                const latest = turns.turns.find(turn => turn.turnId === turns.latestTurnId);
                retainedTurn = latest?.agentTurnId && latest.status !== 'completed'
                    ? { turnId: latest.turnId, agentTurnId: latest.agentTurnId }
                    : null;
            }
            const result = await input.readCloudTranscript({ after: cursor, signal, ...(retainedTurn ? { retainedTurn } : {}) });
            if (signal.aborted) return unavailable;
            if (result.status !== 'replay') return { status: result.status, code: result.diagnostic.code };
            if (result.events.length > 0 && !hasBaseline && input.loadCommittedLocalIds) {
                const baseline = await input.loadCommittedLocalIds({ signal });
                if (signal.aborted || !baseline.complete) return unavailable;
                if (baseline.localIds !== committed) {
                    for (const localId of baseline.localIds) committed.add(localId);
                }
                hasBaseline = true;
            }
            for (const event of result.events) {
                // Replay may use stable native IDs, but it never stamps a host Turn.
                const { turnId: _turnId, ...historical } = event;
                if (!await input.projectReplayEvent(historical, signal)) return unavailable;
            }
            if (signal.aborted) return unavailable;
            if (result.terminalTurn) input.observeTerminalTurn(result.terminalTurn);
            cursor = result.nextCursor;
            return { status: 'observed' as const };
        } catch (error) {
            if (signal.aborted || error instanceof RuntimeTranscriptRequiredAdmissionError) return unavailable;
            throw error;
        }
    });
}

export type CloudTranscriptProjection = Readonly<{
    session: RuntimeTranscriptProjectionSession;
    provider: string;
    readTurns?: (signal: AbortSignal) => Promise<CloudRecoveryTurnProjection | null>;
    loadCommittedLocalIds?: (options: Readonly<{ signal: AbortSignal }>) => Promise<CommittedTranscriptLocalIdBaseline>;
}>;

export function prepareCloudTranscriptProjection(input: CloudTranscriptProjection):
    Omit<Parameters<typeof createCloudTranscriptObservation>[0], 'lifetime' | 'readCloudTranscript' | 'observeTerminalTurn'> {
    useSessionScopedRuntimeToolIds(input.session);
    return {
        committedLocalIds: getSessionCommittedTranscriptLocalIds(input.session),
        projectReplayEvent: async (event, signal) => {
            const projection = await projectRuntimeTranscriptEvent({
                session: input.session, provider: input.provider, event,
                replayCloudTranscript: true, admission: { signal, requireDelivery: true },
            });
            return projection.projected;
        },
        readTurns: input.readTurns,
        loadCommittedLocalIds: input.loadCommittedLocalIds,
    };
}
