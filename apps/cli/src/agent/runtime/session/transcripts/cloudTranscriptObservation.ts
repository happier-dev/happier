import type { AgentSessionRuntime, AgentSessionRuntimeEvent } from '@happier-dev/plugin-sdk/agents/runtime';
import type { SessionCloudTranscriptObservationResultV1 } from '@happier-dev/protocol/sessions/messages/transcriptObservationV1';

import { getSessionCommittedTranscriptLocalIds } from '@/api/session/client/transcript/committedTranscriptLocalIdBaseline';
import type { CommittedTranscriptLocalIdBaseline } from '@/api/session/client/transcript/committedTranscriptLocalIdBaseline';
import { AsyncLock } from '@/utils/lock';
import {
    projectRuntimeTranscriptEvent,
    RuntimeTranscriptRequiredAdmissionError,
    useSessionScopedRuntimeToolIds,
    type RuntimeTranscriptProjectionSession,
} from './projectRuntimeTranscriptEvent';

export function createCloudTranscriptObservation(input: Readonly<{
    session: RuntimeTranscriptProjectionSession;
    provider: string;
    readCloudTranscript: NonNullable<AgentSessionRuntime['readCloudTranscript']>;
    loadCommittedLocalIds?: (options: Readonly<{ signal: AbortSignal }>) => Promise<CommittedTranscriptLocalIdBaseline>;
    lifetime: AbortSignal;
    observeTerminalTurn: (event: Extract<AgentSessionRuntimeEvent, { kind: 'turn-complete' | 'turn-failed' }>) => void;
}>) {
    useSessionScopedRuntimeToolIds(input.session);
    const lock = new AsyncLock();
    const committed = getSessionCommittedTranscriptLocalIds(input.session);
    let hasBaseline = input.loadCommittedLocalIds === undefined;
    let cursor: string | null = null;
    const unavailable = { status: 'unavailable', code: 'target_unavailable' } as const;

    return (demand?: AbortSignal) => lock.inLock(async (): Promise<SessionCloudTranscriptObservationResultV1> => {
        const signal = demand ? AbortSignal.any([demand, input.lifetime]) : input.lifetime;
        if (signal.aborted) return unavailable;
        try {
            const result = await input.readCloudTranscript({ after: cursor, signal });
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
                const projection = await projectRuntimeTranscriptEvent({
                    session: input.session, provider: input.provider, event: historical,
                    replayCloudTranscript: true, admission: { signal, requireDelivery: true },
                });
                if (!projection.projected) return unavailable;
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
