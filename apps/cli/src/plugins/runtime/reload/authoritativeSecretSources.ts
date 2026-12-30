import { configuration } from '@/configuration';
import type { TargetSecretSourcesV1 } from '@/plugins/runtime/lifecycle/contributions/targetSecretSources';
import { logger } from '@/ui/logger';
import { acquireAuthoritativePluginRuntimeRegistryLease } from './runtimeLease';
import { pluginReloadController } from './singleton';

const unavailable = () => ({ ok: false as const, code: 'source_unavailable' as const, repair: 'configure' as const });

async function withSources<Result>(signal: AbortSignal | undefined,
    run: (sources: TargetSecretSourcesV1) => Promise<Result>): Promise<Result | ReturnType<typeof unavailable> | Readonly<{ ok: false; code: 'cancelled' }>> {
    try {
        const lease = await acquireAuthoritativePluginRuntimeRegistryLease({ happyHomeDir: configuration.happyHomeDir });
        try {
            return lease.registry.secretSources ? await run(lease.registry.secretSources) : unavailable();
        } finally {
            await lease.release().catch(() => logger.warn('[DAEMON] Failed to release the secret source registry lease'));
        }
    } catch {
        return signal?.aborted ? { ok: false, code: 'cancelled' } : unavailable();
    }
}

/** The linked vaults of the plugin runtime this daemon serves now; each call holds that runtime only while it reads. */
export const authoritativeSecretSources: TargetSecretSourcesV1 = {
    list: () => pluginReloadController.getState().activeRegistry?.secretSources?.list() ?? [],
    acquire: (source, options) => withSources(options?.signal, sources => sources.acquire(source, options)),
    listFields: (contribution, input, options) => withSources(options?.signal, sources => sources.listFields(contribution, input, options)),
    store: (contribution, input, options) => withSources(options?.signal, sources => sources.store(contribution, input, options)),
    verify: (contribution, input, options) => withSources(options?.signal, sources => sources.verify(contribution, input, options)),
};

/** Undefined in a process that runs no plugins, such as a Session runner or a command. */
export function readAuthoritativeSecretSources(): TargetSecretSourcesV1 | undefined {
    return pluginReloadController.getState().activeRegistry ? authoritativeSecretSources : undefined;
}
