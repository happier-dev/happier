import type { AgentRuntime } from '@happier-dev/plugin-sdk/agents/runtime';

import type { CliRuntimeCore } from '@/agent/runtime/registry/engineRegistryTypes';

import { createExecutionRunCodedError } from '../errors';
import { withExecutionRunHostRuntimeCleanup } from '../hostRuntime/cleanup';
import { createLazyExecutionRunHostRuntime } from '../hostRuntime/lazy';
import { readProviderSessionId } from '../messages/sessionStateEmission';
import { buildLaunchEnvironment } from '../nativeAgentExecutionRun';

type CleanupCarrier = Readonly<{
    cleanup?: (() => void | Promise<void>) | undefined;
}>;

export async function cleanupExecutionRunIsolationBundle(bundle: CleanupCarrier | null | undefined): Promise<void> {
    const cleanup = bundle?.cleanup;
    if (!cleanup) {
        return;
    }
    try {
        await Promise.resolve(cleanup());
    } catch {
        // Best-effort: isolation cleanup must not mask the primary runtime error.
    }
}

/**
 * Applies an Agent's part of an ephemeral (one-off helper) Run's isolation bundle: the Agent may
 * refuse the Run before it opens, add launch environment, and discard the native sessions the Run
 * opened once it is disposed. Runs with any other retention pass through unchanged.
 */
export function withAgentEphemeralRunIsolation(
    runtimeCore: CliRuntimeCore,
    agentRuntime: AgentRuntime | null,
): CliRuntimeCore {
    const isolation = agentRuntime?.sessions?.ephemeralRunIsolation;
    const createRun = runtimeCore.createExecutionRunBackend;
    if (!isolation || !createRun) return runtimeCore;
    return Object.freeze({
        ...runtimeCore,
        createExecutionRunBackend(options) {
            if (options.start?.retentionPolicy !== 'ephemeral') return createRun(options);
            return createLazyExecutionRunHostRuntime({
                async resolveRuntime(signal) {
                    const prepared = await isolation.prepare({
                        runId: options.runId ?? '',
                        cwd: options.cwd,
                        launchEnvironment: buildLaunchEnvironment(options),
                    });
                    signal.throwIfAborted();
                    if (prepared.status === 'refused') {
                        throw createExecutionRunCodedError(prepared.diagnostic.code,
                            prepared.diagnostic.message ?? prepared.diagnostic.code);
                    }
                    const run = createRun(prepared.environment ? {
                        ...options,
                        isolation: { ...options.isolation, env: { ...options.isolation?.env, ...prepared.environment },
                            unsetEnvKeys: options.isolation?.unsetEnvKeys?.filter(key => !Object.hasOwn(prepared.environment!, key)) },
                    } : options);
                    const discard = prepared.discard;
                    if (!discard) return run;
                    const providerSessionIds = new Set<string>();
                    const unsubscribe = run.subscribeMessages((message) => {
                        if (message.type !== 'event') return;
                        if (message.name !== 'provider_session_id' && message.name !== 'vendor_session_id') return;
                        const providerSessionId = readProviderSessionId(message.payload);
                        if (providerSessionId) providerSessionIds.add(providerSessionId);
                    });
                    return withExecutionRunHostRuntimeCleanup(run, async () => {
                        unsubscribe();
                        const current = run.readProviderSessionId?.();
                        if (current) providerSessionIds.add(current);
                        await discard({ providerSessionIds: [...providerSessionIds] });
                    });
                },
            });
        },
    });
}
