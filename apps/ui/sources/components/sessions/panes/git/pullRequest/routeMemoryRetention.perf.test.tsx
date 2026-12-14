// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderScreen } from '@/dev/testkit';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const machineRpcMock = vi.hoisted(() => vi.fn());
const materializeImageMock = vi.hoisted(() => vi.fn(() => ({ admitted: true })));

vi.mock('@happier-dev/plugin-ui/advanced', async (importOriginal) => {
    const actual = await importOriginal<Record<string, unknown>>();
    return {
        ...actual,
        materializeHappierRenderableImage: materializeImageMock,
    };
});

vi.mock('@/sync/domains/plugins/availability/generatedBundledPluginUiArtifacts', () => ({
    BUNDLED_PLUGIN_BRAND_MARKS: Array.from({ length: 200 }, (_, i) => ({
        pluginId: `test.plugin.${i}`,
        displayName: `Plugin ${i}`,
        releaseVersion: '1.0.0',
        resourceId: 'brand',
        digest: `sha-${i}`,
        bytes: new Uint8Array([1, 2, 3, i % 255]),
    })),
}));

vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', () => ({
    machineRpcWithServerScope: (...args: unknown[]) => machineRpcMock(...args),
}));

vi.mock('@/auth/storage/tokenStorage', async (importOriginal) => {
    const actual = await importOriginal<Record<string, unknown>>();
    return {
        ...actual,
        TokenStorage: {
            getCredentialsForServerUrl: vi.fn(async () => ({
                token: 'eyJhbGciOiJub25lIn0.eyJzdWIiOiJhY2MtMSJ9.sig',
                secret: 'secret',
            })),
        },
    };
});

vi.mock('@/sync/domains/server/serverProfiles', async (importOriginal) => {
    const actual = await importOriginal<Record<string, unknown>>();
    return {
        ...actual,
        getServerProfileById: vi.fn(() => ({ id: 'srv-1', serverUrl: 'https://srv-1.example' })),
    };
});

vi.mock('@/sync/domains/server/serverRuntime', async (importOriginal) => {
    const actual = await importOriginal<Record<string, unknown>>();
    return {
        ...actual,
        getActiveServerSnapshot: vi.fn(() => ({ serverId: 'srv-1', serverUrl: 'https://srv-1.example', generation: 1 })),
    };
});

vi.mock('@/sync/domains/state/storage', async () => {
    const { createStorageModuleStub } = await import('@/dev/testkit/mocks/storage');
    return createStorageModuleStub({
    useActiveServerAccountScopeLifetime: () => null,
});
});

vi.mock('@/agents/registry/registryUi', () => ({
    getAgentUiConfig: () => ({}),
}));

vi.mock('@/agents/catalog/resolveBundledAgentIdFromContributionIdentity', () => ({
    resolveBundledAgentIdFromPluginId: () => null,
}));

vi.mock('@/components/pets/builtIns/builtInPetRegistry', async (importOriginal) => {
    const actual = await importOriginal<Record<string, unknown>>();
    return {
        ...actual,
        resolveBuiltInPetPackage: () => ({
            spritesheetSource: 'builtin-fallback',
            manifest: { spriteVersionNumber: 1 },
        }),
    };
});

// Preload heavy transitive module graphs during collection, outside per-test timeouts.
const { useBundledPluginBrandPresentation } = await import('@/components/plugins/shared/installedPluginBrandPresentation');
const { usePetSpritesheetSourceResult } = await import('@/components/pets/render/usePetSpritesheetSource');

afterEach(() => {
    vi.restoreAllMocks();
    machineRpcMock.mockReset();
    materializeImageMock.mockClear();
});

describe('Route & Session-Switch Memory Retention Bounds', () => {
    it('prunes empty listener Sets in gitPullRequestFormState on unmount (100 sessions -> 0 leaked keys)', async () => {
        const { useGitPullRequestFormState } = await import('@/components/sessions/panes/git/pullRequest/gitPullRequestFormState');

        const originalSet = Map.prototype.set;
        const originalDelete = Map.prototype.delete;
        const trackedKeys = new Set<string>();

        vi.spyOn(Map.prototype, 'set').mockImplementation(function (this: Map<unknown, unknown>, key: unknown, value: unknown) {
            if (typeof key === 'string' && key.includes('pr-leak-session-') && value instanceof Set) {
                trackedKeys.add(key);
            }
            return originalSet.call(this, key, value);
        });
        vi.spyOn(Map.prototype, 'delete').mockImplementation(function (this: Map<unknown, unknown>, key: unknown) {
            if (typeof key === 'string' && trackedKeys.has(key)) {
                trackedKeys.delete(key);
            }
            return originalDelete.call(this, key);
        });

        function Harness({ sessionId }: { sessionId: string }) {
            useGitPullRequestFormState(sessionId, 'srv-1');
            return null;
        }

        const screen = await renderScreen(<Harness sessionId="pr-leak-session-0" />);
        for (let i = 1; i < 100; i += 1) {
            await screen.update(<Harness sessionId={`pr-leak-session-${i}`} />);
        }
        await screen.unmount();

        expect(trackedKeys.size).toBe(0);
    });

    it('bounds inactive workspace entries in repositoryTreeBrowserState while preserving active & recent scopes', async () => {
        const { useRepositoryTreeBrowserState } = await import('@/hooks/workspaces/files/repositoryTreeBrowserState');

        const latestByScope = new Map<string, ReturnType<typeof useRepositoryTreeBrowserState>>();
        function Harness({ scopeKey }: { scopeKey: string }) {
            latestByScope.set(scopeKey, useRepositoryTreeBrowserState(scopeKey));
            return null;
        }

        // Keep an actively mounted workspace pinned while 150 other workspaces are visited and unmounted.
        const activeScreen = await renderScreen(<Harness scopeKey="ws-active-pinned" />);
        await act(async () => {
            latestByScope.get('ws-active-pinned')!.setSearchQuery('pinned-query');
        });

        const switcher = await renderScreen(<Harness scopeKey="ws-churn-0" />);
        for (let i = 0; i < 150; i += 1) {
            const key = `ws-churn-${i}`;
            await switcher.update(<Harness scopeKey={key} />);
            await act(async () => {
                latestByScope.get(key)!.setSearchQuery(`query-${i}`);
            });
        }

        // Recent scope is still retained.
        await switcher.update(<Harness scopeKey="ws-churn-149" />);
        expect(latestByScope.get('ws-churn-149')!.searchQuery).toBe('query-149');

        // Oldest inactive scope was evicted (no unbounded growth).
        await switcher.update(<Harness scopeKey="ws-churn-0" />);
        expect(latestByScope.get('ws-churn-0')!.searchQuery).toBe('');

        // Actively mounted pinned scope was NEVER evicted.
        expect(latestByScope.get('ws-active-pinned')!.searchQuery).toBe('pinned-query');

        await switcher.unmount();
        await activeScreen.unmount();
    });

    it('bounds admittedBundledBrands cache in installedPluginBrandPresentation so oldest entries evict instead of growing unboundedly', async () => {
        const firstRenderValues = new Map<string, unknown>();
        function Probe({ pluginId }: { pluginId: string }) {
            const value = useBundledPluginBrandPresentation(pluginId);
            if (!firstRenderValues.has(pluginId)) {
                firstRenderValues.set(pluginId, value);
            }
            return null;
        }

        const screen = await renderScreen(<Probe pluginId="test.plugin.0" />);
        for (let i = 1; i < 200; i += 1) {
            await screen.update(<Probe pluginId={`test.plugin.${i}`} />);
        }
        await screen.unmount();

        // Remounting recent plugin 199 hits the bounded LRU cache synchronously on first render.
        firstRenderValues.clear();
        const recent = await renderScreen(<Probe pluginId="test.plugin.199" />);
        expect(firstRenderValues.get('test.plugin.199')).not.toBeNull();
        await recent.unmount();

        // Remounting evicted plugin 0 does NOT hit synchronously (proving LRU eviction bounded the Map).
        firstRenderValues.clear();
        const oldest = await renderScreen(<Probe pluginId="test.plugin.0" />);
        expect(firstRenderValues.get('test.plugin.0')).toBeNull();
        await oldest.unmount();
    });

    it('bounds daemonPreviewAssetCache in usePetSpritesheetSource so multi-KB base64 spritesheets evict on LRU', async () => {
        machineRpcMock.mockImplementation(async ({ payload }: any) => ({
            sourceKey: payload.sourceKey,
            digest: `digest-${payload.sourceKey}`,
            mediaType: 'image/png',
            dataBase64: 'AAAA'.repeat(100),
            sizeBytes: 300,
        }));

        function Harness({ index }: { index: number }) {
            const source = React.useMemo(() => ({
                kind: 'happierManagedLocal' as const,
                sourceKey: `pet-${index}`,
                digest: `digest-pet-${index}`,
                daemonTarget: { serverId: 'srv-1', machineId: 'm-1' },
            }), [index]);
            usePetSpritesheetSourceResult(source);
            return null;
        }

        const screen = await renderScreen(<Harness index={0} />);
        await vi.waitFor(() => expect(machineRpcMock).toHaveBeenCalledTimes(1));

        for (let i = 1; i < 40; i += 1) {
            await screen.update(<Harness index={i} />);
            await vi.waitFor(() => expect(machineRpcMock).toHaveBeenCalledTimes(i + 1));
        }
        await screen.unmount();

        expect(machineRpcMock).toHaveBeenCalledTimes(40);
        machineRpcMock.mockClear();

        // Recent pet #39 hits the LRU cache (0 RPC calls).
        const recent = await renderScreen(<Harness index={39} />);
        await act(async () => {
            await new Promise((resolve) => setTimeout(resolve, 20));
        });
        expect(machineRpcMock).toHaveBeenCalledTimes(0);
        await recent.unmount();

        // Oldest pet #0 was evicted by the LRU cap (triggers 1 fresh RPC instead of pinning all spritesheets forever).
        const oldest = await renderScreen(<Harness index={0} />);
        await vi.waitFor(() => expect(machineRpcMock).toHaveBeenCalledTimes(1));
        await oldest.unmount();
    });
});
