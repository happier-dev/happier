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
import { settingsDefaults } from '@/sync/domains/settings/settings';
import { applyPromptLibraryCatalogSnapshot } from '@/sync/store/settings/promptLibraryCatalogSnapshot';
import { BUILT_IN_ROLE_IDS_V1 } from '@happier-dev/protocol/prompts/roles/builtInRolesV1';
import { CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION } from '@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1';
import { PROMPT_LIBRARY_ROWS_ROUTE_V1 } from '@happier-dev/protocol/prompts/library/promptLibrarySchemasV1';
import { buildPromptLibraryPhysicalKeyV1 } from '@happier-dev/protocol/prompts/library/promptLibraryRowsV1';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { useRoleCatalog } from './useRoleCatalog';

installDisconnectedServerSocketBoundary();

describe('Role override catalog projection', () => {
    it('applies row restrictions on catalog-only refresh and withdraws authority when unavailable', async () => {
        await loadSyncSingletonForTests();
        const bridge = await loadVitestModuleForNodeRequire(
            new URL('../../../sync/ops/actions/defaultActionExecutor.ts', import.meta.url),
            () => import('@/sync/ops/actions/defaultActionExecutor'),
        );
        onTestFinished(bridge.dispose);
        const initial = storage.getState();
        onTestFinished(() => storage.setState(initial, true));
        const requests: string[] = [];
        const roleId = BUILT_IN_ROLE_IDS_V1[0];
        let revision = 4;
        let instructionsOverride = 'Row instructions';
        const roleRow = () => ({ revision, content: { t: 'plain', v: { key: 'role-overrides', value: { v: 1, overrides: {
            [roleId]: { roleId, instructionsOverride: roleInstructionsFromTextV1(instructionsOverride), workspaceWrites: 'deny', secondOpinion: 'encouraged' },
        } } } } });
        const rolePath = `${PROMPT_LIBRARY_ROWS_ROUTE_V1}/role-overrides`;
        const connection = await restoreServerAccountForTest({
            serverUrl: 'https://role-override-row.example.test', accountId: 'alice',
            request: async url => {
                const path = new URL(String(url)).pathname;
                if (path.startsWith(PROMPT_LIBRARY_ROWS_ROUTE_V1)) {
                    requests.push(path);
                    if (path === rolePath) return Response.json({ status: 'present', ...roleRow() });
                    if (path === PROMPT_LIBRARY_ROWS_ROUTE_V1) {
                        return Response.json({ status: 'listed', rows: [{ key: 'role-overrides', ...roleRow() }] });
                    }
                }
                if (path === '/v1/features') return Response.json({ features: {}, capabilities: { accountStoredContentCompatibility: {
                    v: 1, minimumProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION,
                    currentProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION,
                    declarationTransport: 'http-header-and-socket-auth-v1',
                } } });
                if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 0 });
                if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
                if (path === '/v2/account/settings') return Response.json({ content: { t: 'plain', v: {} }, version: 7 });
                if (path === '/v1/artifacts') return createArtifactListHttpResponse(new URL(String(url)), []);
                return new Response(null, { status: 404 });
            },
        });
        onTestFinished(connection.dispose);
        const scope = { serverId: connection.home.id, accountId: 'alice' };
        storage.getState().activateProfileScope(scope);
        storage.setState({ settings: settingsDefaults, settingsScope: scope, settingsVersion: 7 });
        const hook = await renderHook(() => useRoleCatalog());
        const entry = () => hook.getCurrent().entries.find(item => item.roleId === roleId);
        await vi.waitFor(() => expect(entry()?.role.instructions).toEqual(roleInstructionsFromTextV1('Row instructions')));
        expect(entry()?.role).toMatchObject({ workspaceWrites: 'deny', secondOpinion: 'encouraged' });
        expect(requests).toEqual([rolePath]);

        const unrelatedKey = buildPromptLibraryPhysicalKeyV1('skill-rules');
        const roleKey = buildPromptLibraryPhysicalKeyV1('role-overrides');
        await act(async () => {
            publishHomeAccountChange(scope.serverId, [unrelatedKey], {
                changeKinds: ['account'], feedPageConsumed: true, entityRevisions: { [unrelatedKey]: 12 },
            });
        });
        expect(requests).toEqual([rolePath]);

        revision++;
        instructionsOverride = 'Changed on another client';
        await act(async () => {
            publishHomeAccountChange(scope.serverId, [roleKey], {
                changeKinds: ['account'], feedPageConsumed: true, entityRevisions: { [roleKey]: revision },
            });
        });
        await vi.waitFor(() => expect(entry()?.role.instructions).toEqual(roleInstructionsFromTextV1('Changed on another client')));
        expect(requests).toEqual([rolePath, rolePath]);
        expect(storage.getState().settingsVersion).toBe(7);
        await act(async () => { applyPromptLibraryCatalogSnapshot(scope, {
            catalog: { status: 'unavailable', reason: 'forbidden' }, rawSettings: {}, sourceSettingsVersion: 7,
        }, true); });
        expect(hook.getCurrent().status).toBe('failed');
        expect(hook.getCurrent().entries).toEqual([]);
    });
});
