import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import type { McpServerCatalogEntryV1, McpServerRuleV1 } from '@happier-dev/protocol/mcp/servers/settingsV1';
import { applyMcpServerCatalogMutationV1 } from '@happier-dev/protocol/mcp/servers/serverCatalogV1';
import { expect, it, vi } from 'vitest';

import { createPluginReloadController } from '@/plugins/runtime/reload/controller';
import {
  commitActiveAccountSettingsSnapshot,
  commitActiveMcpServerCatalog,
  getActiveAccountSettingsSnapshotLifetimeToken,
  resetActiveAccountSettingsSnapshotForTests,
} from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { createDaemonPluginRuntimeOwner } from './runtimeOwner';

it.each([
  ['found on it', { kind: 'machine' as const, machineId: 'declaring-machine', agentId: 'codex' }],
  ['typed in by its owner', undefined],
])('publishes and withdraws the event of a server %s and keeps it through a test on another computer and an edit', async (_label, origin) => {
  const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-daemon-mcp-events-'));
  const machineId = 'declaring-machine';
  const scopeKey = 'mcp-event-account';
  const controller = createPluginReloadController({ happyHomeDir });
  const connectMcpEventServer = vi.fn(async () => null);
  const owner = createDaemonPluginRuntimeOwner({
    happyHomeDir, staleCandidateCleanup: 'disabled', reloadController: controller,
    resolveCurrentMachineId: () => machineId, connectMcpEventServer,
  });
  const server: McpServerCatalogEntryV1 = {
    id: 'release-server', name: 'release-server', transport: 'http',
    ...(origin ? { origin } : {}),
    remote: { url: 'http://127.0.0.1:8080', headers: {} }, env: {}, createdAt: 1, updatedAt: 2,
    toolsSnapshot: { checkedAt: 2, machineId, tools: [],
      events: { v: 1, configUpdatedAt: 2, descriptors: [{ name: 'release.ready', delivery: ['poll'] }] } },
  };
  try {
    commitActiveAccountSettingsSnapshot({ scopeKey, source: 'network', settingsVersion: 1,
      settings: accountSettingsParse({}), settingsSecretsReadKeys: [], loadedAtMs: 1 });
    await owner.initialize();
    // Initialization no longer waits for the first configured activation; settle it before timing the refresh.
    await owner.reportCurrentAvailability();
    const everywhere = (serverId: string): McpServerRuleV1 => ({ id: `everywhere-${serverId}`, serverId, target: { t: 'allMachines' },
      enabled: true, createdAt: 1, updatedAt: 1 });
    const publish = (revision: number, servers: McpServerCatalogEntryV1[], limits: McpServerRuleV1[] = []) => commitActiveMcpServerCatalog({
      scopeKey, lifetimeToken: getActiveAccountSettingsSnapshotLifetimeToken(),
      catalog: { status: 'ready', authority: 'active', revision, diagnostics: [], catalog: { v: 1, servers,
        bindings: [...servers.map(({ id }) => everywhere(id)), ...limits] } },
    });
    const readEvent = (name = 'release-server') => controller.getState().activeRegistry?.contributes.automationEligibleEvents
      ?.find(({ event }) => event.title === `MCP event · ${name}: release.ready`);
    expect(readEvent()).toBeUndefined();
    expect(publish(1, [server])).toBe(true);
    await vi.waitFor(() => expect(readEvent()).toMatchObject({ event: { automation: { source: {
      supportedObservationTransports: ['checkpointedPull'],
    } } } }), { timeout: 5000 });
    const testedElsewhere = applyMcpServerCatalogMutationV1(applyMcpServerCatalogMutationV1({ v: 1, servers: [server], bindings: [] }, { kind: 'tools-snapshot',
      serverId: server.id, snapshot: { checkedAt: 3, machineId: 'laptop', tools: [] } }, { nowMs: 3, newId: () => 'unused' }),
    { kind: 'server-update', entry: { ...server, description: 'Releases' } }, { nowMs: 4, newId: () => 'unused' });
    expect(publish(2, [...testedElsewhere.servers])).toBe(true);
    // A second server proves that the refreshed list was read; a saved trigger's event is still in it.
    expect(publish(3, [...testedElsewhere.servers, { ...server, id: 'second-server', name: 'second-server' }])).toBe(true);
    await vi.waitFor(() => expect(readEvent('second-server')).toBeDefined(), { timeout: 5000 });
    expect(readEvent()).toBeDefined();
    // Its owner turning it off for this computer takes the event away here, and turning it on again brings it back.
    const off: McpServerRuleV1 = { ...everywhere(server.id), id: 'off', target: { t: 'machine', machineId }, enabled: false };
    expect(publish(4, [...testedElsewhere.servers], [off])).toBe(true);
    await vi.waitFor(() => expect(readEvent()).toBeUndefined(), { timeout: 5000 });
    expect(publish(5, [...testedElsewhere.servers])).toBe(true);
    await vi.waitFor(() => expect(readEvent()).toBeDefined(), { timeout: 5000 });
    // A new address connects the watcher of a saved trigger again: the event comes from a new assembly.
    const registry = controller.getState().activeRegistry;
    expect(publish(6, testedElsewhere.servers.map(entry => ({ ...entry, remote: { url: 'http://127.0.0.1:8081', headers: {} } })))).toBe(true);
    await vi.waitFor(() => expect(controller.getState().activeRegistry).not.toBe(registry), { timeout: 5000 });
    expect(readEvent()).toBeDefined();
    expect(publish(7, [])).toBe(true);
    await vi.waitFor(() => expect(readEvent()).toBeUndefined(), { timeout: 5000 });
    expect(connectMcpEventServer).not.toHaveBeenCalled();
  } finally {
    await owner.changeService.shutdown();
    await controller.shutdown();
    resetActiveAccountSettingsSnapshotForTests();
    await rm(happyHomeDir, { recursive: true, force: true });
  }
});
