import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';
import { McpServerCatalogEntryV1Schema } from '@happier-dev/protocol/mcp/servers/settingsV1';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { SavedSecretCatalogEntryV1Schema } from '@happier-dev/protocol/account/settings/savedSecretCatalogV1';

import { createDeferred, renderHook, standardCleanup } from '@/dev/testkit';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createSecretSettingsTestHarness, type SecretSettingsTestHarness } from '@/components/settings/secrets/secretSettingsTestHarness';
import { settingsParse } from '@/sync/domains/settings/settings';
import { resetSavedSecretCatalogEngineForTests } from '@/sync/engine/settings/savedSecretCatalogEngine';
import { getSavedSecretCatalogSnapshot, resetSavedSecretCatalogSnapshotsForTests } from '@/sync/store/settings/savedSecretCatalogSnapshot';
import type { InstalledMcpServerRow } from '../catalog/storeKinds';
import type { ManagedInventoryFamilies } from './useManagedInventory';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
vi.mock('expo-router/build/react-navigation/native/index', async () => (await import('@/dev/testkit/mocks/reactNavigation')).createReactNavigationNativeMock());
vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
installDisconnectedServerSocketBoundary();

const catalogPath = '/v1/account/saved-secrets/resources';
const personal = SavedSecretCatalogEntryV1Schema.parse({
    ref: formatSharedSavedSecretRefV1('private-key'), name: 'Private key', source: 'shared_resource', relationship: 'owner',
    audience: { accounts: [], teams: [], groups: [] }, kind: 'apiKey', revision: 1, materialStatus: 'ready',
    capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true },
});
const shared = SavedSecretCatalogEntryV1Schema.parse({
    ref: formatSharedSavedSecretRefV1('granted-key'), name: 'Granted key', source: 'shared_resource', relationship: 'recipient',
    ownerAccountId: 'other-account', kind: 'apiKey', revision: 2, materialStatus: 'ready',
    capabilities: { use: true, rename: false, rotate: false, manageAccess: false, delete: false },
});

let home: SecretSettingsTestHarness | null = null;

beforeEach(() => {
    resetSavedSecretCatalogEngineForTests();
    resetSavedSecretCatalogSnapshotsForTests();
});

afterEach(async () => {
    await standardCleanup();
    resetSavedSecretCatalogEngineForTests();
    resetSavedSecretCatalogSnapshotsForTests();
    await home?.dispose();
    home = null;
});

function secretRequests(current: SecretSettingsTestHarness) {
    return current.request.mock.calls.map(([url]) => new URL(String(url)).pathname)
        .filter(path => path.startsWith(catalogPath));
}

async function openInventory(current: SecretSettingsTestHarness, { includeBindings = true, presented = true } = {}) {
    const { useManagedInventoryAttention } = await import('./useManagedInventoryAttention');
    const { InboxArtifactSourceBoundary } = await import('@/hooks/inbox/useInboxArtifactSource');
    const { scope } = current;
    const rows: readonly InstalledMcpServerRow[] = [personal, shared].map((secret, index) => {
        const id = index === 0 ? 'private-server' : 'shared-server';
        const native = McpServerCatalogEntryV1Schema.parse({
            id, name: id, transport: 'http', env: {}, createdAt: 1, updatedAt: 1,
            remote: {
                url: 'https://mcp.example.test',
                headers: includeBindings && index === 0 ? { Authorization: {
                    t: 'template', template: 'Bearer {key}', vars: { key: { t: 'savedSecret', secretId: secret.ref } },
                } } : {},
                ...(includeBindings && index === 1 ? { urlTemplate: {
                    t: 'template', template: 'https://mcp.example.test/?key={key}',
                    vars: { key: { t: 'savedSecret', secretId: secret.ref } },
                } } : {}),
            },
        });
        return { kind: 'mcpServer', scope, key: id, native, reach: [] };
    });
    const empty = { rows: [] as const, coverage: 'available' as const };
    const emptyAccount = { ...empty, appliesToScope: false };
    const families: ManagedInventoryFamilies = {
        mcpServer: { ...empty, rows },
        skill: empty, provider: empty, agent: empty, browserExtension: empty, plugin: empty, software: empty,
        app: { ...empty, navigation: {
            hasNextPage: false, hasPreviousPage: false, nextPage() {}, previousPage() {}, refresh: async () => {},
        } },
        theme: emptyAccount, asset: emptyAccount,
    };
    const query = { scope, machine: null, projectKey: null, presented };
    const shownRows = presented ? rows : [];
    return renderHook(() => useManagedInventoryAttention(query, families, shownRows, scope).attention
        .filter(entry => entry.kind === 'capability' && entry.row?.kind === 'mcpServer'),
    { wrapper: ({ children }) => <InboxArtifactSourceBoundary>{children}</InboxArtifactSourceBoundary> });
}

describe('Installed MCP Saved Secret attention', () => {
    it('opens cold with one names-only request and stays quiet while loading and after healthy private and shared keys settle', async () => {
        const reply = createDeferred<void>();
        home = await createSecretSettingsTestHarness({ settings: settingsParse({}), handleRequest: async path => {
            if (path !== catalogPath) return null;
            await reply.promise;
            return Response.json({ resources: [personal, shared] });
        } });
        const current = home;
        const before = secretRequests(current).length;
        const hook = await openInventory(current);
        try {
            expect(hook.getCurrent()).toEqual([]);
            await vi.waitFor(() => expect(secretRequests(current).slice(before)).toEqual([catalogPath]));
            expect(getSavedSecretCatalogSnapshot(current.scope)?.status).toBe('loading');
            expect(hook.getCurrent()).toEqual([]);
        } finally {
            await act(async () => { reply.resolve(); });
        }
        await vi.waitFor(() => expect(getSavedSecretCatalogSnapshot(current.scope)?.status).toBe('ready'));
        expect(hook.getCurrent()).toEqual([]);
        expect(secretRequests(current).slice(before)).toEqual([catalogPath]);
    });

    it.each([
        { entry: personal, status: 'deleted', server: 'private-server' },
        { entry: shared, status: 'access_removed', server: 'shared-server' },
    ] as const)('reports exactly one link for a $status key', async ({ entry, status, server }) => {
        const remaining = entry === personal ? shared : personal;
        const withdrawn = SavedSecretCatalogEntryV1Schema.parse({ ...entry, materialStatus: status,
            capabilities: { use: false, rename: false, rotate: false, manageAccess: false, delete: false } });
        home = await createSecretSettingsTestHarness({ settings: settingsParse({}), handleRequest: async path =>
            path === catalogPath ? Response.json({ resources: [remaining, withdrawn] }) : null });
        const current = home;
        const before = secretRequests(current).length;
        const hook = await openInventory(current);
        await vi.waitFor(() => expect(hook.getCurrent()).toHaveLength(1));
        expect(hook.getCurrent()).toEqual([expect.objectContaining({
            native: { kind: 'key' }, href: `/settings/mcp/${server}`,
        })]);
        expect(secretRequests(current).slice(before)).toEqual([catalogPath]);
    });

    it.each([
        { condition: 'shown rows without bindings', includeBindings: false, presented: true },
        { condition: 'hidden rows with bindings', includeBindings: true, presented: false },
    ])('makes no secret catalog request for $condition', async options => {
        home = await createSecretSettingsTestHarness({ settings: settingsParse({}) });
        const before = secretRequests(home).length;
        const hook = await openInventory(home, options);
        expect(hook.getCurrent()).toEqual([]);
        expect(secretRequests(home).slice(before)).toEqual([]);
    });
});
