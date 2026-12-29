import * as React from 'react';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderHook, standardCleanup } from '@/dev/testkit';

const activeServerState = vi.hoisted(() => ({ serverId: 'srv_home' as string }));
const daemonTargetState = vi.hoisted(() => ({
    target: { serverId: 'srv_daemon', machineId: 'machine_1' } as Readonly<{
        serverId: string;
        machineId: string;
    }> | null,
    selected: null as Readonly<{ serverIdentityId: string; machineId: string }> | null,
    selectionKind: 'online' as 'online' | 'offline',
}));
const featureRuntimeState = vi.hoisted(() => ({ snapshot: { status: 'loading' } as unknown }));
const featureRuntimeOptionsSpy = vi.hoisted(() => vi.fn());
const featureEnabledState = vi.hoisted(() => ({
    enabled: { search: true, 'memory.search': true } as Record<string, boolean>,
    scopes: [] as Array<readonly [string, unknown]>,
}));

vi.mock('@/hooks/server/useActiveServerSnapshot', () => ({
    useActiveServerSnapshot: () => ({ serverId: activeServerState.serverId, serverUrl: '', generation: 1 }),
}));

vi.mock('@/hooks/server/useFeatureEnabled', () => ({
    useFeatureEnabled: (featureId: string, scope?: unknown) => {
        featureEnabledState.scopes.push([featureId, scope]);
        return featureEnabledState.enabled[featureId] === true;
    },
}));

vi.mock('./resolveDaemonMemorySearchTarget', () => ({
    useDaemonMemorySearchTargetSelection: () => ({
        resolveExecutionTarget: () => null,
        selectedTarget: daemonTargetState.selected,
        state: { kind: daemonTargetState.selectionKind },
    }),
    resolveDaemonMemorySearchTarget: () => daemonTargetState.target,
}));

vi.mock('@/sync/domains/features/featureDecisionRuntime', () => ({
    useServerFeaturesRuntimeSnapshot: (options?: unknown) => {
        featureRuntimeOptionsSpy(options);
        return featureRuntimeState.snapshot;
    },
    useServerFeaturesSnapshotForServerId: () => featureRuntimeState.snapshot,
}));

afterEach(() => {
    activeServerState.serverId = 'srv_home';
    daemonTargetState.target = { serverId: 'srv_daemon', machineId: 'machine_1' };
    daemonTargetState.selected = null;
    daemonTargetState.selectionKind = 'online';
    featureRuntimeState.snapshot = { status: 'loading' };
    featureRuntimeOptionsSpy.mockReset();
    featureEnabledState.enabled = { search: true, 'memory.search': true };
    featureEnabledState.scopes = [];
    standardCleanup();
});

function setReadyHomeCapability(homeSearch: unknown) {
    featureRuntimeState.snapshot = {
        status: 'ready',
        features: { capabilities: { homeSearch } },
    };
}

async function renderProviderHook() {
    const { useMemorySearchProvider } = await import('./useMemorySearchProvider');
    return renderHook(() => useMemorySearchProvider());
}

async function renderScopedProviderHook(target:
    | Readonly<{ kind: 'none' }>
    | Readonly<{ kind: 'exact'; serverId: string; machineId?: string | null }>) {
    const { useMemorySearchProvider } = await import('./useMemorySearchProvider');
    return renderHook(() => useMemorySearchProvider(target));
}

describe('useMemorySearchProvider', () => {
    it('keeps Project search on the selected daemon even when Home search is ready', async () => {
        setReadyHomeCapability({ enabled: true });
        const { useMemorySearchProvider } = await import('./useMemorySearchProvider');
        const scope = { type: 'project' as const, projectRef: { serverId: 'srv_home', projectKey: 'payments' } };
        const hook = await renderHook(() => useMemorySearchProvider({ kind: 'ambient' }, { scope }));
        expect(hook.getCurrent()).toMatchObject({ provider: 'daemon', homeServerId: null,
            daemonTarget: daemonTargetState.target, queryAvailable: true });
        daemonTargetState.target = null;
        await hook.rerender();
        expect(hook.getCurrent()).toMatchObject({ homeServerId: null, queryAvailable: false,
            unavailableReason: 'daemon_no_target' });
    });
    it('keeps retained Project results non-authoritative when the selected Machine is unavailable', async () => {
        setReadyHomeCapability({ enabled: true });
        daemonTargetState.selected = { serverIdentityId: 'srv_home', machineId: 'machine_1' };
        daemonTargetState.target = { serverId: 'srv_home', machineId: 'machine_1' };
        daemonTargetState.selectionKind = 'offline';
        const { useMemorySearchProvider } = await import('./useMemorySearchProvider');
        const scope = { type: 'project' as const, projectRef: { serverId: 'srv_home', projectKey: 'payments' } };
        const hook = await renderHook(() => useMemorySearchProvider({ kind: 'exact', serverId: 'srv_home' }, {
            corpora: ['documents', 'sessions'], scope,
        }));
        expect(hook.getCurrent()).toMatchObject({
            provider: 'daemon',
            daemonTarget: null,
            selectedDaemonTarget: { serverId: 'srv_home', machineId: 'machine_1' },
            queryAvailable: false,
            unavailableReason: 'daemon_no_target',
        });
    });
    it('keeps ready Home Sessions and daemon native corpora available together for unified search', async () => {
        setReadyHomeCapability({ enabled: true });
        const { useMemorySearchProvider } = await import('./useMemorySearchProvider');
        const hook = await renderHook(() => useMemorySearchProvider({ kind: 'exact', serverId: 'srv_home' }, {
            conversationSearch: true, corpora: ['sessions', 'external_transcripts', 'documents'],
        }));
        expect(hook.getCurrent().conversation).toEqual({ homeSessions: true, daemonEnabled: true });
        expect(hook.getCurrent().homeServerId).toBe('srv_home');
    });
    it('reports Home indexing for conversation search until one provider can query', async () => {
        featureEnabledState.enabled['memory.search'] = false;
        setReadyHomeCapability({ enabled: false, reason: 'indexing' });
        const { useMemorySearchProvider } = await import('./useMemorySearchProvider');
        const hook = await renderHook(() => useMemorySearchProvider({ kind: 'exact', serverId: 'srv_home' }, {
            conversationSearch: true, corpora: ['sessions', 'external_transcripts'],
        }));
        expect(hook.getCurrent()).toMatchObject({ queryAvailable: false, unavailableReason: 'home_indexing' });
        setReadyHomeCapability({ enabled: true });
        await hook.rerender();
        expect(hook.getCurrent()).toMatchObject({ provider: 'home', queryAvailable: true, unavailableReason: null });
    });
    it('keeps Home Session search available for mixed corpora when no eligible daemon can answer', async () => {
        setReadyHomeCapability({ enabled: true });
        daemonTargetState.target = null;
        const { useMemorySearchProvider } = await import('./useMemorySearchProvider');
        const hook = await renderHook(() => useMemorySearchProvider({ kind: 'ambient' }, {
            corpora: ['documents', 'sessions'],
        }));
        expect(hook.getCurrent()).toMatchObject({ provider: 'home', homeServerId: 'srv_home',
            queryAvailable: true, unavailableReason: 'documents_unavailable' });
    });
    it('routes document corpora to the selected daemon even when Home transcript search is ready', async () => {
        setReadyHomeCapability({ enabled: true });
        const { useMemorySearchProvider } = await import('./useMemorySearchProvider');
        const hook = await renderHook(() => useMemorySearchProvider({ kind: 'ambient' }, {
            corpora: ['sessions', 'documents'],
        }));
        expect(hook.getCurrent()).toMatchObject({
            provider: 'daemon', daemonTarget: { serverId: 'srv_daemon', machineId: 'machine_1' },
            queryAvailable: true,
        });
    });

    it('asks for a Memory Machine choice for documents when none is chosen for this Home, even if Home could serve transcripts', async () => {
        setReadyHomeCapability({ enabled: true });
        daemonTargetState.target = null;
        const { useMemorySearchProvider } = await import('./useMemorySearchProvider');
        const hook = await renderHook(() => useMemorySearchProvider({ kind: 'exact', serverId: 'srv_home' }, {
            corpora: ['documents'],
        }));
        expect(hook.getCurrent()).toMatchObject({
            provider: null, queryAvailable: false, unavailableReason: 'documents_unavailable', machineChoiceNeeded: true,
        });
        daemonTargetState.selected = { serverIdentityId: 'srv_other_home', machineId: 'machine_elsewhere' };
        await hook.rerender();
        expect(hook.getCurrent().machineChoiceNeeded).toBe(true);
    });
    it('does not ask for a choice when a chosen Machine on this Home cannot answer, or memory search is off', async () => {
        daemonTargetState.target = null;
        daemonTargetState.selected = { serverIdentityId: 'srv_home', machineId: 'machine_offline' };
        const { useMemorySearchProvider } = await import('./useMemorySearchProvider');
        const hook = await renderHook(() => useMemorySearchProvider({ kind: 'exact', serverId: 'srv_home' }, {
            corpora: ['documents'],
        }));
        expect(hook.getCurrent().machineChoiceNeeded).toBeUndefined();
        expect(hook.getCurrent().selectedDaemonTarget).toEqual({ serverId: 'srv_home', machineId: 'machine_offline' });
        daemonTargetState.selected = null;
        featureEnabledState.enabled = { search: true, 'memory.search': false };
        await hook.rerender();
        expect(hook.getCurrent().machineChoiceNeeded).toBeUndefined();
    });
    it('falls back to daemon when the active Home capability is missing', async () => {
        const hook = await renderProviderHook();
        expect(hook.getCurrent()).toEqual({
            provider: 'daemon',
            homeServerId: null,
            homeReadiness: null,
            daemonTarget: { serverId: 'srv_daemon', machineId: 'machine_1' },
            queryAvailable: true,
            unavailableReason: null,
        });
        expect(featureRuntimeOptionsSpy).toHaveBeenCalledWith({ enabled: true });
    });

    it('chooses Home from the strict active-Home capability', async () => {
        setReadyHomeCapability({ enabled: true });
        const hook = await renderProviderHook();
        expect(hook.getCurrent()).toEqual({
            provider: 'home',
            homeServerId: 'srv_home',
            homeReadiness: 'ready',
            daemonTarget: null,
            queryAvailable: true,
            unavailableReason: null,
        });
        expect(featureEnabledState.scopes).toContainEqual(['search', { scopeKind: 'runtime' }]);
    });

    it('captures the exact focused Home as the Home search target', async () => {
        setReadyHomeCapability({ enabled: true });
        activeServerState.serverId = 'srv_home_b';

        const hook = await renderProviderHook();
        expect(hook.getCurrent()).toMatchObject({ provider: 'home', homeServerId: 'srv_home_b' });
    });

    it('never lets a ready Home capability authorize Home search while the search feature is off', async () => {
        setReadyHomeCapability({ enabled: true });
        featureEnabledState.enabled = { search: false, 'memory.search': true };

        const hook = await renderProviderHook();
        expect(hook.getCurrent()).toEqual({
            provider: 'daemon',
            homeServerId: null,
            homeReadiness: null,
            daemonTarget: { serverId: 'srv_daemon', machineId: 'machine_1' },
            queryAvailable: true,
            unavailableReason: null,
        });
    });

    it('admits no transcript provider when neither search feature is enabled', async () => {
        setReadyHomeCapability({ enabled: true });
        featureEnabledState.enabled = { search: false, 'memory.search': false };

        const hook = await renderProviderHook();
        expect(hook.getCurrent()).toEqual({
            provider: null,
            homeServerId: null,
            homeReadiness: null,
            daemonTarget: null,
            queryAvailable: false,
            unavailableReason: null,
        });
    });

    it('keeps Home usable when only daemon memory search is disabled', async () => {
        setReadyHomeCapability({ enabled: true });
        featureEnabledState.enabled = { search: true, 'memory.search': false };

        const hook = await renderProviderHook();
        expect(hook.getCurrent()).toMatchObject({ provider: 'home', queryAvailable: true });
    });

    it('uses the explicit daemon target while an admitted Home is not ready', async () => {
        setReadyHomeCapability({ enabled: false, reason: 'indexing' });
        const hook = await renderProviderHook();
        expect(hook.getCurrent()).toMatchObject({
            provider: 'daemon',
            daemonTarget: { serverId: 'srv_daemon', machineId: 'machine_1' },
            queryAvailable: true,
        });

        setReadyHomeCapability({ enabled: false, reason: 'index_unavailable' });
        const unavailableHook = await renderProviderHook();
        expect(unavailableHook.getCurrent()).toMatchObject({
            provider: 'daemon',
            daemonTarget: { serverId: 'srv_daemon', machineId: 'machine_1' },
            queryAvailable: true,
        });
    });

    it('does not daemon-fallback across servers for an explicit Home-only target', async () => {
        setReadyHomeCapability({ enabled: false, reason: 'indexing' });

        const hook = await renderScopedProviderHook({ kind: 'exact', serverId: 'srv_home_b', machineId: null });

        expect(hook.getCurrent()).toEqual({
            provider: 'home',
            homeServerId: 'srv_home_b',
            homeReadiness: 'indexing',
            daemonTarget: null,
            queryAvailable: false,
            unavailableReason: 'home_indexing',
        });
    });

    it('fails closed for an explicit scope with no Home or machine target', async () => {
        setReadyHomeCapability({ enabled: true });

        const hook = await renderScopedProviderHook({ kind: 'none' });

        expect(hook.getCurrent()).toEqual({
            provider: null,
            homeServerId: null,
            homeReadiness: null,
            daemonTarget: null,
            queryAvailable: false,
            unavailableReason: null,
        });
    });

    it('uses the selected usable daemon only when it belongs to an exact server-only target', async () => {
        setReadyHomeCapability({ enabled: false, reason: 'indexing' });
        daemonTargetState.target = { serverId: 'srv_home_b', machineId: 'machine_b' };

        const hook = await renderScopedProviderHook({ kind: 'exact', serverId: 'srv_home_b' });

        expect(hook.getCurrent()).toMatchObject({
            provider: 'daemon',
            daemonTarget: { serverId: 'srv_home_b', machineId: 'machine_b' },
            queryAvailable: true,
        });
    });

    it('keeps the admitted Home state honest when no daemon target is usable', async () => {
        daemonTargetState.target = null;
        setReadyHomeCapability({ enabled: false, reason: 'indexing' });
        const hook = await renderProviderHook();
        expect(hook.getCurrent()).toEqual({
            provider: 'home',
            homeServerId: 'srv_home',
            homeReadiness: 'indexing',
            daemonTarget: null,
            queryAvailable: false,
            unavailableReason: 'home_indexing',
        });
    });

    it('falls back to daemon for malformed Home capabilities', async () => {
        for (const homeSearch of [
            { enabled: 'yes' },
            { reason: 'indexing' },
        ]) {
            setReadyHomeCapability(homeSearch);
            const hook = await renderProviderHook();
            expect(hook.getCurrent()).toEqual({
                provider: 'daemon',
                homeServerId: null,
                homeReadiness: null,
                daemonTarget: { serverId: 'srv_daemon', machineId: 'machine_1' },
                queryAvailable: true,
                unavailableReason: null,
            });
        }
    });

    it('preserves an unknown Home readiness reason when no daemon target can answer', async () => {
        daemonTargetState.target = null;
        setReadyHomeCapability({ enabled: 'yes' });

        const hook = await renderProviderHook();

        expect(hook.getCurrent()).toEqual({
            provider: 'home',
            homeServerId: 'srv_home',
            homeReadiness: 'unknown',
            daemonTarget: null,
            queryAvailable: false,
            unavailableReason: 'home_unknown',
        });
    });

    it('stays on daemon when no focused Home target resolves', async () => {
        setReadyHomeCapability({ enabled: true });
        activeServerState.serverId = '';
        const hook = await renderProviderHook();
        expect(hook.getCurrent()).toEqual({
            provider: 'daemon',
            homeServerId: null,
            homeReadiness: null,
            daemonTarget: { serverId: 'srv_daemon', machineId: 'machine_1' },
            queryAvailable: true,
            unavailableReason: null,
        });
    });
});
