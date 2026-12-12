import type { PluginReactNativeBundleCache } from './bundleCache';
import type {
    PluginReactNativeLoaderBackend,
    PluginReactNativeExecutableModuleReference,
    PluginReactNativeExportLoaderResult,
} from './loader';
import { loadPluginReactNativeBundleExport } from './loader';
import type { PluginReactNativeBundleCacheIdentity } from '@/sync/domains/plugins/ui/reactNativeRuntime';
import { log } from '@/log';
export { readPluginUiAccountExecutableOrigin, type PluginUiAccountExecutableOrigin } from '@/sync/domains/plugins/ui/projectionOrigins';

export type PluginUiExecutableActivationScope<TApi> = Readonly<{
    api: TApi;
    commit: () => void | Promise<void>;
    unwind: () => void | Promise<void>;
    isCurrent?: () => boolean;
}>;

export type PluginUiMachineExecutableAuthority = Readonly<{
    serverId: string | null;
    machineId: string;
}>;
export type PluginUiAccountExecutableAuthority = Readonly<{
    kind: 'account';
    serverId: string;
    accountId: string;
    custodyId: string;
}>;
export type PluginUiExecutableAuthority = PluginUiMachineExecutableAuthority | PluginUiAccountExecutableAuthority;

export function getPluginUiExecutableAuthorityKey(authority: PluginUiExecutableAuthority): string {
    return JSON.stringify('kind' in authority ? ['account', authority.serverId, authority.accountId, authority.custodyId]
        : ['machine', authority.serverId, authority.machineId]);
}

export function arePluginUiExecutableAuthoritiesEqual(left: PluginUiExecutableAuthority, right: PluginUiExecutableAuthority): boolean {
    if ('kind' in left || 'kind' in right) {
        return 'kind' in left && 'kind' in right && left.serverId === right.serverId
            && left.accountId === right.accountId && left.custodyId === right.custodyId;
    }
    return left.serverId === right.serverId && left.machineId === right.machineId;
}

export type PluginUiExecutableModuleActivationResult =
    | Readonly<{ ok: true }>
    | Readonly<{
        ok: false;
        code:
            | 'loader_backend_unavailable'
            | 'artifact_cache_miss'
            | 'invalid_executable_export'
            | 'platform_mismatch'
            | 'artifact_replaced'
            | 'activation_failed';
        diagnostics: readonly string[];
    }>;

type PluginUiExecutableModuleActivationAddress = Readonly<{
    identity: PluginReactNativeBundleCacheIdentity;
    moduleReference: PluginReactNativeExecutableModuleReference;
    authority: PluginUiExecutableAuthority;
}>;

export type PluginUiExecutableModuleHost = Readonly<{
    hasCurrentActivation(input: PluginUiExecutableModuleActivationAddress): boolean;
    activate<TApi>(input: Readonly<{
        cache: PluginReactNativeBundleCache;
        identity: PluginReactNativeBundleCacheIdentity;
        moduleReference: PluginReactNativeExecutableModuleReference;
        backend: PluginReactNativeLoaderBackend;
        hostPlatform: string;
        authority: PluginUiExecutableAuthority;
        createScope: () => PluginUiExecutableActivationScope<TApi>;
        loadExport?: () => Promise<PluginReactNativeExportLoaderResult>;
    }>): Promise<PluginUiExecutableModuleActivationResult>;
    replaceAuthority(authority: PluginUiExecutableAuthority | null): Promise<void>;
    invalidateActivation(input: Readonly<{
        identity: PluginReactNativeBundleCacheIdentity;
        moduleReference: PluginReactNativeExecutableModuleReference;
    }>): Promise<void>;
    invalidatePlugin(pluginId: string): Promise<void>;
    unload(): Promise<void>;
}>;

export function createPluginUiExecutableModuleHost(): PluginUiExecutableModuleHost {
    type ActiveActivation = Readonly<{
        key: string;
        pluginId: string;
        fingerprint: string;
        cleanup?: () => void | Promise<void>;
        scope: PluginUiExecutableActivationScope<unknown>;
    }>;
    type PendingActivation = Readonly<{
        fingerprint: string;
        authorityRevision: number;
        pluginRevision: number;
        activationRevision: number;
        promise: Promise<PluginUiExecutableModuleActivationResult>;
    }>;

    const activeByKey = new Map<string, ActiveActivation>();
    const pendingByKey = new Map<string, PendingActivation>();
    const pluginRevisions = new Map<string, number>();
    const activationRevisions = new Map<string, number>();
    let authority: PluginUiExecutableAuthority | null = null;
    let authorityInitialized = false;
    let authorityRevision = 0;

    const sameAuthority = (
        left: PluginUiExecutableAuthority | null,
        right: PluginUiExecutableAuthority | null,
    ): boolean => (
        left === right
        || (left !== null && right !== null
            && arePluginUiExecutableAuthoritiesEqual(left, right))
    );

    const activationKey = (input: Readonly<{
        identity: PluginReactNativeBundleCacheIdentity;
        moduleReference: PluginReactNativeExecutableModuleReference;
    }>) => [
        input.identity.pluginId,
        input.identity.contributionId,
        input.moduleReference.exportName,
    ].join('\u0000');

    const activationFingerprint = (input: Readonly<{
        identity: PluginReactNativeBundleCacheIdentity;
        moduleReference: PluginReactNativeExecutableModuleReference;
        authorityRevision: number;
    }>) => [
        input.identity.artifactDigest,
        input.identity.artifactId,
        input.identity.platform,
        input.moduleReference.exportName,
        String(input.authorityRevision),
    ].join('\u0000');

    const readPluginRevision = (pluginId: string): number => pluginRevisions.get(pluginId) ?? 0;
    const advancePluginRevision = (pluginId: string): void => {
        pluginRevisions.set(pluginId, readPluginRevision(pluginId) + 1);
    };
    const readActivationRevision = (key: string): number => activationRevisions.get(key) ?? 0;
    const advanceActivationRevision = (key: string): void => {
        activationRevisions.set(key, readActivationRevision(key) + 1);
    };

    async function disposeActivation(active: ActiveActivation): Promise<void> {
        let unwind: Promise<void>;
        try {
            // Calling directly runs the scope's synchronous authority-withdrawal
            // prefix before any plugin-owned teardown can start.
            unwind = Promise.resolve(active.scope.unwind());
        } catch (error) {
            unwind = Promise.reject(error);
        }
        try {
            await unwind;
        } catch {
            log.log(`[PluginUiExecutableModuleHost] scope_unwind_failed:${active.pluginId}`);
        }
        if (!active.cleanup) return;
        try {
            await active.cleanup();
        } catch {
            log.log(`[PluginUiExecutableModuleHost] plugin_cleanup_failed:${active.pluginId}`);
        }
    }

    async function invalidateWhere(predicate: (active: ActiveActivation) => boolean): Promise<void> {
        const retiring: ActiveActivation[] = [];
        for (const [key, active] of activeByKey.entries()) {
            if (predicate(active)) {
                activeByKey.delete(key);
                retiring.push(active);
            }
        }
        await Promise.all(retiring.map(disposeActivation));
    }

    async function activate<TApi>(input: Readonly<{
        cache: PluginReactNativeBundleCache;
        identity: PluginReactNativeBundleCacheIdentity;
        moduleReference: PluginReactNativeExecutableModuleReference;
        backend: PluginReactNativeLoaderBackend;
        hostPlatform: string;
        authority: PluginUiExecutableAuthority;
        createScope: () => PluginUiExecutableActivationScope<TApi>;
        loadExport?: () => Promise<PluginReactNativeExportLoaderResult>;
    }>): Promise<PluginUiExecutableModuleActivationResult> {
        if (!authorityInitialized) {
            return Object.freeze({
                ok: false,
                code: 'artifact_replaced',
                diagnostics: Object.freeze(['artifact_authority_not_initialized']),
            });
        }
        if (
            authority === null
            || !sameAuthority(authority, input.authority)
        ) {
            return Object.freeze({
                ok: false,
                code: 'artifact_replaced',
                diagnostics: Object.freeze(['artifact_replaced']),
            });
        }

        const key = activationKey(input);
        const startAuthorityRevision = authorityRevision;
        const startActivationRevision = readActivationRevision(key);
        const fingerprint = activationFingerprint({ ...input, authorityRevision: startAuthorityRevision });
        const existing = activeByKey.get(key);
        if (existing?.fingerprint === fingerprint) {
            if (existing.scope.isCurrent?.() !== false) {
                return Object.freeze({ ok: true });
            }
            activeByKey.delete(key);
            await disposeActivation(existing);
        }
        const pending = pendingByKey.get(key);
        if (
            pending?.fingerprint === fingerprint
            && pending.authorityRevision === startAuthorityRevision
            && pending.pluginRevision === readPluginRevision(input.identity.pluginId)
            && pending.activationRevision === startActivationRevision
        ) {
            return await pending.promise;
        }

        const startPluginRevision = readPluginRevision(input.identity.pluginId);
        const isCurrent = () => (
            sameAuthority(authority, input.authority)
            && authorityRevision === startAuthorityRevision
            && readPluginRevision(input.identity.pluginId) === startPluginRevision
            && readActivationRevision(key) === startActivationRevision
        );

        const promise = (async (): Promise<PluginUiExecutableModuleActivationResult> => {
            const loaded = await (input.loadExport?.() ?? loadPluginReactNativeBundleExport({
                cache: input.cache,
                identity: input.identity,
                moduleReference: input.moduleReference,
                backend: input.backend,
                hostPlatform: input.hostPlatform,
            })).catch(() => null);
            if (loaded === null) {
                return Object.freeze({
                    ok: false,
                    code: 'activation_failed',
                    diagnostics: Object.freeze(['activation_failed']),
                });
            }
            if (!loaded.ok) {
                return loaded;
            }
            if (!isCurrent()) {
                return Object.freeze({
                    ok: false,
                    code: 'artifact_replaced',
                    diagnostics: Object.freeze(['artifact_replaced']),
                });
            }

            let scope: PluginUiExecutableActivationScope<TApi>;
            try {
                scope = input.createScope();
            } catch {
                return Object.freeze({
                    ok: false,
                    code: 'activation_failed',
                    diagnostics: Object.freeze(['activation_failed']),
                });
            }
            let cleanup: (() => void | Promise<void>) | undefined;
            try {
                const activationResult = await Reflect.apply(loaded.exported, undefined, [scope.api]);
                if (activationResult !== undefined && typeof activationResult !== 'function') {
                    throw new TypeError('invalid_activation_cleanup');
                }
                cleanup = activationResult as (() => void | Promise<void>) | undefined;
            } catch {
                await disposeActivation({
                    key,
                    pluginId: input.identity.pluginId,
                    fingerprint,
                    scope,
                });
                return Object.freeze({
                    ok: false,
                    code: 'activation_failed',
                    diagnostics: Object.freeze(['activation_failed']),
                });
            }

            if (!isCurrent() || scope.isCurrent?.() === false) {
                await disposeActivation({
                    key,
                    pluginId: input.identity.pluginId,
                    fingerprint,
                    ...(cleanup ? { cleanup } : {}),
                    scope,
                });
                return Object.freeze({
                    ok: false,
                    code: 'artifact_replaced',
                    diagnostics: Object.freeze(['artifact_replaced']),
                });
            }

            try {
                await scope.commit();
            } catch {
                await disposeActivation({
                    key,
                    pluginId: input.identity.pluginId,
                    fingerprint,
                    ...(cleanup ? { cleanup } : {}),
                    scope,
                });
                return Object.freeze({
                    ok: false,
                    code: 'activation_failed',
                    diagnostics: Object.freeze(['activation_failed']),
                });
            }

            if (!isCurrent() || scope.isCurrent?.() === false) {
                await disposeActivation({
                    key,
                    pluginId: input.identity.pluginId,
                    fingerprint,
                    ...(cleanup ? { cleanup } : {}),
                    scope,
                });
                return Object.freeze({
                    ok: false,
                    code: 'artifact_replaced',
                    diagnostics: Object.freeze(['artifact_replaced']),
                });
            }

            const nextActive: ActiveActivation = {
                key,
                pluginId: input.identity.pluginId,
                fingerprint,
                ...(cleanup ? { cleanup } : {}),
                scope: scope as PluginUiExecutableActivationScope<unknown>,
            };
            const previous = activeByKey.get(key);
            activeByKey.set(key, nextActive);
            if (previous) {
                await disposeActivation(previous);
            }
            return Object.freeze({ ok: true });
        })();

        pendingByKey.set(key, Object.freeze({
            fingerprint,
            authorityRevision: startAuthorityRevision,
            pluginRevision: startPluginRevision,
            activationRevision: startActivationRevision,
            promise,
        }));
        try {
            return await promise;
        } finally {
            if (pendingByKey.get(key)?.promise === promise) {
                pendingByKey.delete(key);
            }
        }
    }

    const replaceAuthority = async (nextAuthority: PluginUiExecutableAuthority | null): Promise<void> => {
        if (authorityInitialized && sameAuthority(authority, nextAuthority)) {
            return;
        }
        authority = nextAuthority;
        authorityInitialized = true;
        authorityRevision += 1;
        await invalidateWhere(() => true);
    };

    return Object.freeze({
        activate,
        hasCurrentActivation: (input) => {
            if (!sameAuthority(authority, input.authority)) return false;
            const key = activationKey(input);
            if (pendingByKey.has(key)) return false;
            const active = activeByKey.get(key);
            return active?.fingerprint === activationFingerprint({ ...input, authorityRevision })
                && active.scope.isCurrent?.() !== false;
        },
        replaceAuthority,
        invalidateActivation: async (input) => {
            const key = activationKey(input);
            advanceActivationRevision(key);
            await invalidateWhere((active) => active.key === key);
        },
        invalidatePlugin: async (pluginId) => {
            advancePluginRevision(pluginId);
            await invalidateWhere((active) => active.pluginId === pluginId);
        },
        unload: async () => {
            await replaceAuthority(null);
        },
    });
}

const installedPluginUiExecutableModuleHost = createPluginUiExecutableModuleHost();

export function getInstalledPluginUiExecutableModuleHost(): PluginUiExecutableModuleHost {
    return installedPluginUiExecutableModuleHost;
}
