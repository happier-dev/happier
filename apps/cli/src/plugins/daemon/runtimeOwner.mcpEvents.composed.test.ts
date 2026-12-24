import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import type { McpServerCatalogEntryV1 } from '@happier-dev/protocol/mcp/servers/settingsV1';
import { expect, it, vi } from 'vitest';

import { createPluginReloadController } from '@/plugins/runtime/reload/controller';
import {
  commitActiveAccountSettingsSnapshot,
  commitActiveMcpServerCatalog,
  getActiveAccountSettingsSnapshotLifetimeToken,
  resetActiveAccountSettingsSnapshotForTests,
} from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { createDaemonPluginRuntimeOwner } from './runtimeOwner';

it('publishes and withdraws a probed MCP event on its declaring Machine without active trigger demand', async () => {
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
    origin: { kind: 'machine', machineId, agentId: 'codex' },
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
    const publish = (revision: number, servers: McpServerCatalogEntryV1[]) => commitActiveMcpServerCatalog({
      scopeKey, lifetimeToken: getActiveAccountSettingsSnapshotLifetimeToken(),
      catalog: { status: 'ready', authority: 'active', revision, diagnostics: [], catalog: { v: 1, servers, bindings: [] } },
    });
    const readEvent = () => controller.getState().activeRegistry?.contributes.automationEligibleEvents
      ?.find(({ event }) => event.title === 'MCP event · release-server: release.ready');
    expect(readEvent()).toBeUndefined();
    expect(publish(1, [server])).toBe(true);
    await vi.waitFor(() => expect(readEvent()).toMatchObject({ event: { automation: { source: {
      supportedObservationTransports: ['checkpointedPull'],
    } } } }), { timeout: 5000 });
    expect(publish(2, [])).toBe(true);
    await vi.waitFor(() => expect(readEvent()).toBeUndefined(), { timeout: 5000 });
    expect(connectMcpEventServer).not.toHaveBeenCalled();
  } finally {
    await owner.changeService.shutdown();
    await controller.shutdown();
    resetActiveAccountSettingsSnapshotForTests();
    await rm(happyHomeDir, { recursive: true, force: true });
  }
});
