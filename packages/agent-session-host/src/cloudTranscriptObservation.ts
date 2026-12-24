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

// A person waits at most this long for an answer, and an idle Turn costs one reading a minute. Our choice, no vendor's number.
const LONGEST_READING_GAP_MS = 60_000;

/** Resolves true when somebody's own look has just read. Without a gap, only that look ends the wait. */
function waitForNextReading(gapMs: number | null, signal: AbortSignal, onLook: (looked: () => void) => void): Promise<boolean> {
    return new Promise(resolve => {
        const settle = (looked: boolean) => {
            clearTimeout(timer);
            signal.removeEventListener('abort', stop);
            resolve(looked);
        };
        const stop = () => settle(false);
        const timer = gapMs === null ? undefined : setTimeout(settle, gapMs, false);
        signal.addEventListener('abort', stop, { once: true });
        onLook(() => settle(true));
    });
}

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
    let looked: (() => void) | undefined;
    const unavailable = { status: 'unavailable', code: 'target_unavailable' } as const;

    const read = (demand?: AbortSignal) => lock.inLock(async (): Promise<SessionCloudTranscriptObservationResultV1> => {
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

    return {
        async observe(demand?: AbortSignal): Promise<SessionCloudTranscriptObservationResultV1> {
            try {
                return await read(demand);
            } finally {
                looked?.();
            }
        },
        /** Reads a running Turn of a vendor without a live path, until the Turn or the Session ends. */
        async followTurn(intervalMs: number, turn: AbortSignal, reportFailure: (error: unknown) => void): Promise<void> {
            const signal = AbortSignal.any([turn, input.lifetime]);
            let gap: number | null = intervalMs;
            while (!signal.aborted) {
                if (await waitForNextReading(gap, signal, resolve => { looked = resolve; })) {
                    gap = intervalMs;
                    continue;
                }
                if (signal.aborted) return;
                const known = committed.size;
                const result = await read(signal).catch(error => {
                    reportFailure(error);
                    return unavailable;
                });
                // Without a usable sign-in only a person can go on: their next look reads again.
                gap = result.status === 'unavailable' && result.code === 'credential_unavailable' ? null
                    : committed.size === known ? Math.min((gap ?? intervalMs) * 2, LONGEST_READING_GAP_MS) : intervalMs;
            }
        },
    };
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
