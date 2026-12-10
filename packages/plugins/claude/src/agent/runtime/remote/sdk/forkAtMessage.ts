import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { Worker } from 'node:worker_threads';
import { readDistinctNativeForkChildSessionId } from '@happier-dev/plugin-sdk/agents/runtime';
import { PluginError } from '@happier-dev/plugin-sdk/errors';

import { resolveClaudeConfigDir } from '../../../environment.js';
import { ClaudeSdkTurnCheckpointSchema, ClaudeSdkUuidSchema } from '../../providerEvents.js';

export type ClaudeForkAtMessageWorkerData = Readonly<{
    directory: string;
    providerSessionId: string;
    upToMessageId: string;
}>;

export type ClaudeForkAtMessageWorkerOutcome =
    | Readonly<{ kind: 'forked'; providerSessionId: string }>
    | Readonly<{ kind: 'unavailable' | 'failed' }>;

function forkUnavailable(): PluginError {
    return new PluginError({ code: 'agent_session_fork_unavailable', retryable: false,
        message: 'Claude could not find this exact conversation checkpoint.' });
}

export async function forkClaudeSdkSessionAtMessage(input: Readonly<{
    directory: string;
    providerSessionId: string;
    checkpoint: unknown;
    launchEnv: Readonly<Record<string, string>>;
    signal: AbortSignal;
}>): Promise<string> {
    const nativeSessionId = ClaudeSdkUuidSchema.safeParse(input.providerSessionId);
    const checkpoint = ClaudeSdkTurnCheckpointSchema.safeParse(input.checkpoint);
    if (!nativeSessionId.success || !checkpoint.success) throw forkUnavailable();
    const upToMessageId = typeof checkpoint.data === 'string' ? checkpoint.data : checkpoint.data.assistantMessageId;
    if (!upToMessageId) throw forkUnavailable();
    input.signal.throwIfAborted();
    // The standalone SDK reads the configuration root from its own process.env.
    // Resolve a relative override exactly as the managed Claude CLI's cwd would.
    const configDir = resolve(input.directory, resolveClaudeConfigDir(input.launchEnv));
    const workerData: ClaudeForkAtMessageWorkerData = {
        directory: input.directory,
        providerSessionId: nativeSessionId.data,
        upToMessageId,
    };
    const outcome = await new Promise<ClaudeForkAtMessageWorkerOutcome>(resolveOutcome => {
        try {
            // File-backed private entry in both source and packaged plugin hosts.
            const packageRequire = typeof require === 'function' ? require : createRequire(import.meta.url);
            const worker = new Worker(packageRequire.resolve('#claude-fork-at-message-worker'), {
                env: { CLAUDE_CONFIG_DIR: configDir }, workerData,
            });
            // A started vendor write settles via its worker before open completes.
            // Worker exit without a result must settle the same wait.
            worker.once('message', resolveOutcome);
            worker.once('error', () => resolveOutcome({ kind: 'failed' }));
            worker.once('exit', () => resolveOutcome({ kind: 'failed' }));
        } catch {
            resolveOutcome({ kind: 'failed' });
        }
    });
    if (outcome.kind === 'forked') {
        const child = ClaudeSdkUuidSchema.safeParse(outcome.providerSessionId);
        const childId = child.success ? readDistinctNativeForkChildSessionId(child.data, nativeSessionId.data) : null;
        if (childId) return childId;
    }
    if (outcome.kind === 'unavailable') throw forkUnavailable();
    throw new PluginError({ code: 'agent_startup_failed', message: 'Claude could not create the native fork.' });
}
