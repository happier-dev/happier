import { act } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProjectDefinitionInspectRead } from '@happier-dev/protocol/actions/projectDefinitionActionFamily';
import type { WorkspaceAddressV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';

import { createDeferred, renderHook } from '@/dev/testkit';
import type { ServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const inspectCalls = vi.hoisted(() => [] as Array<{
    kind: 'inspect' | 'revalidate';
    read: ProjectDefinitionInspectRead;
    revision?: string;
}>);
const clientHandlers = vi.hoisted(() => ({
    inspect: vi.fn(),
    revalidate: vi.fn(),
}));

vi.mock('./projectManifestActionClient', () => ({
    createProjectManifestActionClient: () => ({
        inspect: (read: ProjectDefinitionInspectRead) => {
            inspectCalls.push({ kind: 'inspect', read });
            return clientHandlers.inspect(read);
        },
        revalidate: (read: ProjectDefinitionInspectRead, revision: string) => {
            inspectCalls.push({ kind: 'revalidate', read, revision });
            return clientHandlers.revalidate(read, revision);
        },
    }),
}));

vi.mock('@/components/ui/presentation/PluginSurfaceFocusEligibility', () => ({
    useLayoutPresentationActive: () => true,
}));

const { useProjectDefinitionInspection } = await import('./useProjectDefinitionInspection');

function createBinding(serverId = 'home-f6', accountId = 'acct-f6', credentialKey = 'cred-f6'): ServerCredentialAccountScopeBinding {
    return {
        serverId,
        accountId,
        revision: 1,
        scope: { serverId, accountId },
        credentialKey,
        isCurrent: () => true,
        onRetire: () => ({ dispose: () => {} }),
    } as unknown as ServerCredentialAccountScopeBinding;
}

const manifestInspection = (revision: string) => ({
    revision,
    definition: {
        basis: { kind: 'present' as const, hash: revision },
        document: {
            status: 'valid' as const,
            manifest: {
                version: 1 as const,
                scripts: {
                    test: { execution: 'portable' as const, source: { kind: 'command' as const, command: 'pnpm test' } },
                },
            },
            diagnostics: [],
        },
    },
    detection: { entries: [], toolchains: [], devcontainers: [], coverage: 'complete' as const, diagnostics: [] },
    importCandidates: [],
});

describe('useProjectDefinitionInspection retention and cross-tab sharing (F6)', () => {
    beforeEach(() => {
        inspectCalls.length = 0;
        clientHandlers.inspect.mockReset();
        clientHandlers.revalidate.mockReset();
    });

    it('retains last-known overview inspection across unmount and revalidates by revision instead of showing a blank load', async () => {
        const workspace: WorkspaceAddressV1 = {
            serverId: 'home-f6',
            workspaceId: 'ws-overview-retain',
            machineId: 'machine-1',
            rootPath: '/repo/retain',
        };
        const binding = createBinding('home-f6', 'acct-f6', 'cred-overview');
        const initial = manifestInspection('rev-overview-1');
        const revalidateDeferred = createDeferred<{ unchanged: true }>();
        clientHandlers.inspect.mockResolvedValue(initial);
        clientHandlers.revalidate.mockImplementation(() => revalidateDeferred.promise);

        const first = await renderHook(() => useProjectDefinitionInspection(workspace, binding, { kind: 'overview', detectedRows: 6 }));
        await vi.waitFor(() => expect(first.getCurrent().read).toMatchObject({ value: initial, refreshing: false }));
        expect(inspectCalls).toEqual([{ kind: 'inspect', read: { kind: 'overview', detectedRows: 6 } }]);
        await first.unmount();

        // Remounting Overview immediately shows last-known value (no blank loading flash) and revalidates by revision.
        const second = await renderHook(() => useProjectDefinitionInspection(workspace, binding, { kind: 'overview', detectedRows: 6 }));
        try {
            expect(second.getCurrent().read).toMatchObject({ value: initial });
            await vi.waitFor(() => expect(inspectCalls).toContainEqual({
                kind: 'revalidate',
                read: { kind: 'overview', detectedRows: 6 },
                revision: 'rev-overview-1',
            }));
            await act(async () => { revalidateDeferred.resolve({ unchanged: true }); });
            await vi.waitFor(() => expect(second.getCurrent().read).toMatchObject({ value: initial, refreshing: false }));
        } finally {
            revalidateDeferred.resolve({ unchanged: true });
            await second.unmount();
        }
    });

    it('seeds scripts inspection immediately from a cached overview inspection for the same checkout (and vice versa)', async () => {
        const workspace: WorkspaceAddressV1 = {
            serverId: 'home-f6',
            workspaceId: 'ws-shared-overview-scripts',
            machineId: 'machine-1',
            rootPath: '/repo/shared',
        };
        const binding = createBinding('home-f6', 'acct-f6', 'cred-shared');
        const overviewValue = manifestInspection('rev-shared-1');
        const scriptsRefresh = createDeferred<ReturnType<typeof manifestInspection>>();
        clientHandlers.inspect.mockImplementation((read: ProjectDefinitionInspectRead) =>
            read.kind === 'overview' ? Promise.resolve(overviewValue) : scriptsRefresh.promise);
        clientHandlers.revalidate.mockImplementation(() => scriptsRefresh.promise);

        const overview = await renderHook(() => useProjectDefinitionInspection(workspace, binding, { kind: 'overview', detectedRows: 6 }));
        await vi.waitFor(() => expect(overview.getCurrent().read).toMatchObject({ value: overviewValue }));
        await overview.unmount();

        // Switching from Overview to Scripts immediately paints the cached manifest while Scripts refreshes in background.
        const scripts = await renderHook(() => useProjectDefinitionInspection(workspace, binding, { kind: 'scripts' }));
        try {
            expect(scripts.getCurrent().read).toMatchObject({ value: overviewValue });
            const freshScripts = manifestInspection('rev-shared-2');
            await act(async () => { scriptsRefresh.resolve(freshScripts); });
            await vi.waitFor(() => expect(scripts.getCurrent().read).toMatchObject({ value: freshScripts, refreshing: false }));
        } finally {
            scriptsRefresh.resolve(overviewValue);
            await scripts.unmount();
        }
    });
});
