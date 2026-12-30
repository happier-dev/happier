import { act } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { McpServerCatalogEntryV1Schema } from '@happier-dev/protocol/mcp/servers/settingsV1';

import { renderHook, standardCleanup } from '@/dev/testkit';
import { createSecretSettingsTestHarness } from '@/components/settings/secrets/secretSettingsTestHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { settingsParse } from '@/sync/domains/settings/settings';
import { resetSavedSecretCatalogEngineForTests } from '@/sync/engine/settings/savedSecretCatalogEngine';
import { getSavedSecretCatalogSnapshot, resetSavedSecretCatalogSnapshotsForTests } from '@/sync/store/settings/savedSecretCatalogSnapshot';
import type { ManagedInventoryFamilies, ManagedInventoryQuery } from './useManagedInventory';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('expo-router/build/react-navigation/native/index', async () => (await import('@/dev/testkit/mocks/reactNavigation')).createReactNavigationNativeMock());
vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
installDisconnectedServerSocketBoundary();
let home: Awaited<ReturnType<typeof createSecretSettingsTestHarness>> | null = null;

beforeEach(() => {
    resetSavedSecretCatalogEngineForTests();
    resetSavedSecretCatalogSnapshotsForTests();
});
afterEach(async () => {
    await standardCleanup();
    resetSavedSecretCatalogEngineForTests();
    await home?.dispose();
    home = null;
    installDisconnectedServerSocketBoundary();
});

it('asks for a key only when the Home no longer lists it, on a page that opens before any key was read', async () => {
    home = await createSecretSettingsTestHarness({ settings: settingsParse({ secrets: [] }) });
    const { entry } = await home.addOwnerResource();
    const scope = home.scope;
    const row = (id: string, secretId: string) => ({ kind: 'mcpServer', key: `mcp-${id}`, scope, reach: [],
        native: McpServerCatalogEntryV1Schema.parse({ id, name: id, transport: 'stdio', createdAt: 1, updatedAt: 1,
            stdio: { command: 'npx', args: [] }, env: { TOKEN: { t: 'savedSecret', secretId } } }) });
    const families = { mcpServer: { rows: [row('healthy', entry.ref), row('orphan', 'happier:shared-secret:v1:gone')] },
        skill: { rows: [], coverage: 'complete' }, provider: { rows: [] }, agent: { rows: [] } } as unknown as ManagedInventoryFamilies;
    const query = { scope, machine: null, projectKey: null } as unknown as ManagedInventoryQuery;
    const { useManagedInventoryAttention } = await import('./useManagedInventoryAttention');
    const { InboxArtifactSourceBoundary } = await import('@/hooks/inbox/useInboxArtifactSource');
    const seen: string[][] = [];
    const hook = await renderHook(() => {
        const { attention } = useManagedInventoryAttention(query, families, families.mcpServer.rows, scope);
        const keys = attention.flatMap(item => item.kind === 'capability' && item.native.kind === 'key' ? [item.key] : []);
        seen.push(keys);
        return keys;
    }, { wrapper: ({ children }) => <InboxArtifactSourceBoundary>{children}</InboxArtifactSourceBoundary> });
    await act(async () => { await vi.waitFor(() => expect(getSavedSecretCatalogSnapshot(scope)?.status).toBe('ready')); });
    expect(hook.getCurrent()).toEqual(['mcp-orphan:key']);
    expect(seen.flat()).not.toContain('mcp-healthy:key');
    // A mark on a list never needs the key's value.
    expect(getSavedSecretCatalogSnapshot(scope)?.includesMaterial).not.toBe(true);
});
