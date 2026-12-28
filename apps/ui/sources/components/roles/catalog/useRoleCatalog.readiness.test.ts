import { roleInstructionsFromTextV1 } from '@happier-dev/protocol/prompts/roles/roleInstructionsV1';
import { act } from 'react-test-renderer';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
import { renderHook } from '@/dev/testkit';
import { createArtifactListHttpResponse } from '@/dev/testkit/harness/artifactStoreBoundary';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { loadVitestModuleForNodeRequire } from '@/dev/vitestRnShim';
import { storage } from '@/sync/domains/state/storageStore';
import { PROMPT_LIBRARY_ROWS_ROUTE_V1 } from '@happier-dev/protocol/prompts/library/promptLibraryRowsV1';
import { createPromptLibraryCatalogBoundary } from '@/dev/testkit/harness/promptLibraryCatalogBoundary';
import { PROFILE_TRANSFER_ROUTE_V1 } from '@happier-dev/protocol/profiles/profileTransferV1';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { getPromptLibraryCatalogSnapshot, getPromptLibraryCatalogValue, resetPromptLibraryCatalogSnapshotsForTests } from '@/sync/store/settings/promptLibraryCatalogSnapshot';
import { invalidatePromptLibraryCatalogProjection, resetPromptLibraryCatalogEngineForTests } from '@/sync/engine/settings/promptLibraryCatalogEngine';
import { useRoleCatalog } from './useRoleCatalog';

installDisconnectedServerSocketBoundary();

describe('fresh Role catalog readiness', () => {
    it('renders and refreshes authoritative Role rows without opening Settings history', async () => {
        await loadSyncSingletonForTests();
        const bridge = await loadVitestModuleForNodeRequire(
            new URL('../../../sync/ops/actions/defaultActionExecutor.ts', import.meta.url),
            () => import('@/sync/ops/actions/defaultActionExecutor'),
        );
        onTestFinished(bridge.dispose);
        const initial = storage.getState();
        onTestFinished(() => storage.setState(initial, true));
        onTestFinished(() => { resetPromptLibraryCatalogEngineForTests(); resetPromptLibraryCatalogSnapshotsForTests(); });
        let historyReads = 0;
        let revision = 1;
        const sourceRaw = { rolesV1: { overrides: {} } };
        const connection = await restoreServerAccountForTest({
            serverUrl: 'https://role-history-readiness.example.test', accountId: 'alice',
            // Only Home HTTP is substituted; catalog, transfer, lifetime and Action paths stay real.
            request: async (url, init) => {
                const path = new URL(String(url)).pathname;
                if (path === '/v1/features') return Response.json(createRootLayoutFeaturesResponse());
                if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 0 });
                if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture({ settingsVersion: 7 }));
                if (path === '/v2/account/settings') return Response.json({ content: { t: 'plain', v: sourceRaw }, version: 7 });
                if (path === '/v1/artifacts') return createArtifactListHttpResponse(new URL(String(url)), []);
                if (path === PROFILE_TRANSFER_ROUTE_V1) return Response.json({ status: 'absent' });
                if (path.startsWith(PROMPT_LIBRARY_ROWS_ROUTE_V1)) return (await createPromptLibraryCatalogBoundary({ revision, records: [
                    { key: 'role-overrides', value: { v: 1, overrides: {
                        builder: { roleId: 'builder', instructionsOverride: roleInstructionsFromTextV1(`Revision ${revision}`) },
                    } } },
                ] }).handle(path, init))!;
                // The Settings History screen owns normalization of retained versions.
                if (path.startsWith('/v2/account/settings/history')) {
                    historyReads += 1;
                    return Response.json({ snapshots: [] });
                }
                return new Response(null, { status: 404 });
            },
        });
        onTestFinished(connection.dispose);
        const scope = { serverId: connection.home.id, accountId: 'alice' };
        storage.getState().activateProfileScope(scope);
        // The first opening of an Account on a device looks once for tags that 0.2 left behind; that read isn't the catalog's.
        await vi.waitFor(() => expect(historyReads).toBe(1));
        const hook = await renderHook(() => useRoleCatalog());
        await vi.waitFor(() => expect(hook.getCurrent().status).toBe('ready'));
        expect(hook.getCurrent().entries.find(item => item.roleId === 'builder')?.role.instructions).toEqual(roleInstructionsFromTextV1('Revision 1'));
        let refresh!: Promise<void>;
        await act(async () => {
            revision = 2;
            refresh = invalidatePromptLibraryCatalogProjection(scope);
            expect(getPromptLibraryCatalogValue(scope, 'role-overrides').stale).toBe(true);
            await refresh;
        });
        expect(hook.getCurrent().entries.find(item => item.roleId === 'builder')?.role.instructions).toEqual(roleInstructionsFromTextV1('Revision 2'));
        expect(historyReads).toBe(1);
        expect(getPromptLibraryCatalogSnapshot(scope)?.catalog.status).toBe('ready');
    });
});
