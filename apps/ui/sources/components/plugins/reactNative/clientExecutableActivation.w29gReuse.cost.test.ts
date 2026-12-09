import { afterEach, describe, expect, it, vi } from 'vitest';
import { PluginContributesV2Schema } from '@happier-dev/protocol/plugins/contributions/v2';
import { PluginProjectionV2Schema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import type { PluginMachineExecutionOriginV1 } from '@happier-dev/protocol/machines/administration/pluginMachineExecutionOriginV1';
import { PluginUiArtifactsManifestEntryV2Schema } from '@happier-dev/protocol/plugins/ui';
import type { PluginClientApi } from '@happier-dev/plugin-sdk';

import {
    createPluginReactNativeBundleCache,
    type PluginReactNativeBundleCache,
} from './bundleCache';
import { getPluginUiClientExecutableComposition } from './clientExecutableContributions';
import { createPluginUiExecutableModuleHost } from './executableModuleHost';
import type { PluginReactNativeLoaderBackend } from './loader';
import {
    EMPTY_PLUGIN_UI_PROJECTION,
    normalizePluginUiProjection,
    type PluginUiProjectionModel,
} from '@/sync/domains/plugins/ui/projection';
import { PLUGIN_UI_CONTRIBUTION_ORIGIN_KEY } from '@/sync/domains/plugins/ui/projectionUnion';
import type { ActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import type { PluginReactNativeBundleCacheIdentity } from '@/sync/domains/plugins/ui/reactNativeRuntime';

const artifactAvailabilitySpy = vi.hoisted(() => vi.fn());
const installedRuntime = vi.hoisted(() => ({
    cache: null as PluginReactNativeBundleCache | null,
}));

vi.mock('@/sync/domains/plugins/availability/reactNativeArtifactAvailability', () => ({
    acquirePluginReactNativeArtifactAvailability: (...args: unknown[]) => artifactAvailabilitySpy(...args),
}));

vi.mock('./bundleCache', async (importOriginal) => {
    const actual = await importOriginal<typeof import('./bundleCache')>();
    return {
        ...actual,
        getInstalledPluginReactNativeBundleCache: () => installedRuntime.cache ?? actual.getInstalledPluginReactNativeBundleCache(),
    };
});

import { reconcileProjectedPluginUiClientExecutables } from './clientExecutableActivation';

const pluginId = 'acme.w29g-reuse';
const serverId = 'server-1';
const machineId = 'machine-1';
const target = Object.freeze({
    artifactId: 'voice-runtime',
    exportName: 'activate',
    platform: 'web' as const,
});
const origin: PluginMachineExecutionOriginV1 = Object.freeze({
    serverIdentityId: 'srv_w29g_reuse',
    materializationRef: Object.freeze({
        pluginId,
        machineId,
        materializationId: 'voice-runtime-install',
    }),
});

function createFixture(generation: number) {
    const occurrenceId = `${pluginId}:occurrence:${generation}`;
    const artifactGraph = PluginUiArtifactsManifestEntryV2Schema.parse({
        artifactId: target.artifactId,
        tier: 'reactNative',
        entry: 'react-native/voice-runtime/entry.cjs.bundle',
        files: [{
            relativePath: 'react-native/voice-runtime/entry.cjs.bundle',
            digest: 'sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
            byteSize: 1,
        }],
        digest: 'sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
        builtWith: { bundler: 'esbuild', version: '0.27.2' },
        executable: { exports: ['activate'] },
        hostUiApiRange: '^1.0.0',
    });
    const voiceProvider = PluginContributesV2Schema.parse({
        voiceProviders: [{
            id: 'conversation',
            title: 'Conversation',
            kind: 'conversation',
            roles: ['realtime_conversation'],
            platforms: [target.platform],
            capabilities: {
                turn: {
                    cancelResponse: true,
                    bargeIn: false,
                },
            },
            client: {
                artifactId: target.artifactId,
                exportName: target.exportName,
            },
        }],
    }).voiceProviders[0]!;
    const hostOrigin = Object.freeze({
        machineId,
        serverId,
        phase: 'current' as const,
        interactionEnabled: true,
        executionOrigin: origin,
    });
    const normalized = normalizePluginUiProjection(PluginProjectionV2Schema.parse({
        v: 2,
        generation,
        installedPackagesById: {
            [pluginId]: {
                id: pluginId,
                displayName: 'W29G Reuse',
                version: '1.0.0',
                enabled: true,
                source: { kind: 'local', locator: '/plugins/w29g' },
            },
        },
        agentsById: {},
        actionsById: {},
        resourcesById: {},
        settingsById: {},
        diagnostics: [],
        familiesById: {
            voiceProviders: {
                family: 'voiceProviders',
                entriesById: {
                    [`${pluginId}/${voiceProvider.id}`]: {
                        id: `${pluginId}/${voiceProvider.id}`,
                        pluginId,
                        occurrenceId,
                        contributionKey: `${pluginId}/${voiceProvider.id}`,
                        definition: voiceProvider,
                    },
                },
            },
        },
    }), target.platform);
    const voiceProvidersById = Object.freeze(Object.fromEntries(
        Object.entries(normalized.voiceProvidersById).map(([key, entry]) => [
            key,
            Object.freeze({
                ...entry,
                executionOrigin: origin,
                [PLUGIN_UI_CONTRIBUTION_ORIGIN_KEY]: hostOrigin,
            }),
        ]),
    ));
    const cacheIdentity: PluginReactNativeBundleCacheIdentity = Object.freeze({
        pluginId,
        contributionId: 'conversation',
        artifactId: target.artifactId,
        artifactDigest: artifactGraph.digest,
        platform: target.platform,
    });
    const model: PluginUiProjectionModel = Object.freeze({
        ...EMPTY_PLUGIN_UI_PROJECTION,
        generation,
        installedPackagesById: normalized.installedPackagesById,
        voiceProvidersById,
        reactNativeBundlesById: Object.freeze({
            [`reactNativeBundle:${pluginId}:${voiceProvider.id}`]: Object.freeze({
                id: `reactNativeBundle:${pluginId}:${voiceProvider.id}`,
                pluginId,
                contributionKind: 'reactNativeBundle' as const,
                contributionId: voiceProvider.id,
                generatedOwnerKind: 'voiceProvider' as const,
                executionOrigin: origin,
                artifactGraph,
                runtime: Object.freeze({
                    decision: Object.freeze({ state: 'load' as const }),
                    loadPolicy: Object.freeze({ source: 'installedArtifact' as const }),
                    cacheIdentity: { artifactDigest: cacheIdentity.artifactDigest },
                }),
                [PLUGIN_UI_CONTRIBUTION_ORIGIN_KEY]: hostOrigin,
            }),
        }),
    });
    return { model, cacheIdentity, artifactGraph };
}

function createAvailableArtifact() {
    let revoked = false;
    const listeners = new Set<() => void>();
    return {
        handle: {
            kind: 'available' as const,
            isCurrent: () => !revoked,
            onRevoke: (listener: () => void) => {
                listeners.add(listener);
                return { dispose: () => { listeners.delete(listener); } };
            },
            dispose: vi.fn(),
        },
        revoke() {
            revoked = true;
            for (const listener of listeners) listener();
        },
    };
}

describe('reconcileProjectedPluginUiClientExecutables active-target reuse cost contract (W29-G)', () => {
    afterEach(() => {
        installedRuntime.cache = null;
        artifactAvailabilitySpy.mockReset();
    });

    it('reuses already-active unchanged targets with 0 redundant artifact acquisitions or preload calls across repeated reconciles', async () => {
        const cache = createPluginReactNativeBundleCache();
        installedRuntime.cache = cache;
        const fixture1 = createFixture(1);
        cache.putInstalledArtifact({
            identity: fixture1.cacheIdentity,
            bytes: new Uint8Array([47, 47, 32, 114, 117, 110, 116, 105, 109, 101]),
            format: 'plainJs',
        });
        const artifact = createAvailableArtifact();
        artifactAvailabilitySpy.mockImplementation(async () => artifact.handle);

        const host = createPluginUiExecutableModuleHost();
        const composition = getPluginUiClientExecutableComposition(host);
        const activate = vi.fn((api: PluginClientApi) => {
            api.voiceProviders.register('conversation', {
                kind: 'conversation',
                protocol: {
                    async prepare() { return { kind: 'prepared' as const, session: { config: {}, safeMetadata: null } }; },
                    decodeControl: () => [],
                    encodeTurnControl: () => null,
                },
                async createConnection() { throw new Error('not reached'); },
                encodeToolResults: () => [],
                encodeToolContinuation: () => null,
                encodeContextUpdate: () => [],
                encodeTextTurn: () => [],
                microphoneMode: 'provider_managed' as const,
                setInputMuted: () => {},
            });
        });
        const loaderBackend: PluginReactNativeLoaderBackend = Object.freeze({
            backendId: 'commonJs',
            available: true,
            loadInstalledBundle: vi.fn(async () => activate),
        });
        const preloadSpy = vi.fn(async () => {});
        const accountLifetime: ActiveServerAccountScopeLifetime = {
            scope: { serverId, accountId: 'account-1' },
            isCurrent: () => true,
            onRetire: () => ({ dispose: () => {} }),
        };
        const baseInput = {
            actionProjection: Object.freeze({ projection: fixture1.model }),
            voiceProjection: Object.freeze({ projection: fixture1.model, directMachineAuthority: { machineId, serverId } }),
            voiceProviderIds: new Set(Object.keys(fixture1.model.voiceProvidersById)),
            platform: target.platform,
            executableHost: host,
            loaderBackend,
            reader: {} as never,
            accountLifetime,
            retainCommittedActivation: true,
            prepareDerivedScope: () => Object.assign(() => null, { preload: preloadSpy }),
        };

        const first = await reconcileProjectedPluginUiClientExecutables(baseInput);
        expect(first).toMatchObject([{ result: { ok: true }, reused: false }]);
        expect(artifactAvailabilitySpy).toHaveBeenCalledTimes(1);
        expect(preloadSpy).toHaveBeenCalledTimes(1);
        expect(activate).toHaveBeenCalledTimes(1);

        // Reconciling 3 more times with the same unchanged active target (e.g., J2b/J2c session switches)
        // must do 0 redundant artifact acquisitions, 0 preloads, and 0 reactivations!
        const second = await reconcileProjectedPluginUiClientExecutables(baseInput);
        const third = await reconcileProjectedPluginUiClientExecutables(baseInput);
        expect(second).toMatchObject([{ result: { ok: true }, reused: true }]);
        expect(third).toMatchObject([{ result: { ok: true }, reused: true }]);
        expect(artifactAvailabilitySpy).toHaveBeenCalledTimes(1);
        expect(preloadSpy).toHaveBeenCalledTimes(1);
        expect(activate).toHaveBeenCalledTimes(1);

        // Correctness control: a new generation (occurrenceId changed) MUST acquire and activate fresh.
        const fixture2 = createFixture(2);
        cache.putInstalledArtifact({
            identity: fixture2.cacheIdentity,
            bytes: new Uint8Array([47, 47, 32, 114, 117, 110, 116, 105, 109, 101]),
            format: 'plainJs',
        });
        const fourth = await reconcileProjectedPluginUiClientExecutables({
            ...baseInput,
            actionProjection: Object.freeze({ projection: fixture2.model }),
            voiceProjection: Object.freeze({ projection: fixture2.model, directMachineAuthority: { machineId, serverId } }),
            voiceProviderIds: new Set(Object.keys(fixture2.model.voiceProvidersById)),
        });
        expect(fourth).toMatchObject([{ result: { ok: true }, reused: false }]);
        expect(artifactAvailabilitySpy).toHaveBeenCalledTimes(2);
        expect(activate).toHaveBeenCalledTimes(2);

        await composition.unload();
    });
});
