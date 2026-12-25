import type { AgentSessionRuntime, AgentSessionRuntimeEvent } from '@happier-dev/plugin-sdk/agents/runtime';

import {
    createCloudTranscriptObservation as observeCloudTranscript,
    prepareCloudTranscriptProjection,
    type CloudTranscriptProjection,
} from '@happier-dev/agent-session-host/cloudTranscriptObservation';

export { prepareCloudTranscriptProjection };

export function createCloudTranscriptObservation(input: CloudTranscriptProjection & Readonly<{
    readCloudTranscript: NonNullable<AgentSessionRuntime['readCloudTranscript']>;
    accountKey?: string;
    lifetime: AbortSignal;
    observeTerminalTurn: (event: Extract<AgentSessionRuntimeEvent, { kind: 'turn-complete' | 'turn-failed' | 'turn-cancelled' }>) => void;
}>) {
    return observeCloudTranscript({
        ...prepareCloudTranscriptProjection(input),
        readCloudTranscript: input.readCloudTranscript,
        accountKey: input.accountKey,
        lifetime: input.lifetime,
        observeTerminalTurn: input.observeTerminalTurn,
    });
}
