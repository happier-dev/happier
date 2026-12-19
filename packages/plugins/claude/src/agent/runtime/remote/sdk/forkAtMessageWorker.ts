import { parentPort, workerData } from 'node:worker_threads';
import { forkSession } from '@anthropic-ai/claude-agent-sdk';

import type { ClaudeForkAtMessageWorkerData, ClaudeForkAtMessageWorkerOutcome } from './forkAtMessage.js';

const input: ClaudeForkAtMessageWorkerData = workerData;

async function fork(): Promise<ClaudeForkAtMessageWorkerOutcome> {
    try {
        const result = await forkSession(input.providerSessionId, {
            dir: input.directory,
            ...(input.upToMessageId ? { upToMessageId: input.upToMessageId } : {}),
        });
        return { kind: 'forked', providerSessionId: result.sessionId };
    } catch (error) {
        // SDK 0.3.337 exposes no error codes for local forks. Translate only the
        // known absent session/conversation/cutoff cases, keeping vendor IDs and paths private.
        if (error instanceof Error && (
            ('telemetryMessage' in error && error.telemetryMessage === 'forkSession: upToMessageId not found in session')
            || error.message === `Session ${input.providerSessionId} not found in project directory for ${input.directory}`
            || error.message === `Session ${input.providerSessionId} has no messages to fork`
        )) return { kind: 'unavailable' };
        return { kind: 'failed' };
    }
}

if (parentPort) {
    parentPort.postMessage(await fork());
    parentPort.close();
}
