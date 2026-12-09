import { createManagedProviderAuthorityError, type ManagedProviderRefusalPredicate } from '@/daemon/agentRuntime/managedProviderAuthorityError';
import type { ResolvedManagedProviderRuntimeInvocationServices } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import { logger } from '@/ui/logger';

type MaterializeSharedBinding = NonNullable<ResolvedManagedProviderRuntimeInvocationServices['materializeManagedProviderAgentBinding']>;
type SharedProjection = Pick<Parameters<MaterializeSharedBinding>[0], 'service' | 'projection'>;

/** Coalesces Session consumer establishment at its existing custody owner. */
export function createSharedManagedProviderSessionStart(input: Readonly<{
    start(): Promise<void>;
    readProjection(): SharedProjection | null;
}>) {
    let startPromise: Promise<void> | null = null;
    return () => {
        if (startPromise) return startPromise;
        const captured = input.readProjection();
        if (captured?.projection.isCurrent()) return Promise.resolve();
        startPromise = (async () => {
            if (captured) await captured.projection.cleanup();
            await input.start();
        })().finally(() => { startPromise = null; });
        return startPromise;
    };
}

/** Reads the exact daemon-owned consumer projection without rematerializing the Agent. */
export function createSharedManagedProviderSessionAccess(input: Readonly<{
    start(): Promise<void>;
    readProjection(): SharedProjection | null;
    materialize?: MaterializeSharedBinding;
    endpointTemplateId: string;
    revalidate(): Promise<boolean>;
}>) {
    const refuse = async (
        predicate: ManagedProviderRefusalPredicate<'session_shared_gateway_access'>,
        captured: SharedProjection | null,
    ): Promise<never> => {
        try {
            await captured?.projection.cleanup();
        } catch {
            try {
                logger.warnLocalFile(JSON.stringify({ kind: 'runner_plugin_services_cleanup_failed',
                    stage: 'managed_provider', resource: 'session_projection' }));
            } catch { /* Diagnostics must preserve the deciding refusal. */ }
        }
        throw createManagedProviderAuthorityError('session_shared_gateway_access', predicate);
    };
    return async (requestSignal?: AbortSignal) => {
        requestSignal?.throwIfAborted();
        await input.start();
        const captured = input.readProjection();
        // Withdraw this access claim, not its containing Session invocation.
        // A later request must freshly reauthorize before reacquiring it.
        if (!captured) return await refuse('projection', null);
        if (!input.materialize) return await refuse('materializer', captured);
        if (!await input.revalidate()) return await refuse('currentness', captured);
        requestSignal?.throwIfAborted();
        const result = await input.materialize({
            ...captured,
            endpointTemplateId: input.endpointTemplateId,
            async materialize({ credentialPlaceholder }) {
                return {
                    v: 1,
                    kind: 'spawnEnv',
                    env: credentialPlaceholder === null ? [] : [{
                        name: 'HAPPIER_PROVIDER_GATEWAY_ACCESS',
                        value: credentialPlaceholder,
                        source: 'provider',
                    }],
                };
            },
        });
        if (!result) return await refuse('materialization', captured);
        requestSignal?.throwIfAborted();
        return result.httpBinding;
    };
}
