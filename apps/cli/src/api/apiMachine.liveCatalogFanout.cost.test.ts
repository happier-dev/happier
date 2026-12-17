import axios from 'axios';
import { describe, expect, it, vi } from 'vitest';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { AccountEncryptionCurrentnessResponseSchema } from '@happier-dev/protocol/account/encryptionMode';

import * as persistence from '@/persistence';
import {
  clearActiveAccountSettingsSnapshot,
  commitActiveAccountSettingsSnapshot,
  getActiveAccountSettingsSnapshot,
  setActiveAccountSettingsSnapshot,
} from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { resolveAccountSettingsScopeKeyForToken } from '@/settings/accountSettings/accountSettingsScopeKey';
import type { Machine } from '@/api/types';
import { ApiMachineClient } from './apiMachine';
import { createApiSessionSocketStub } from '@/testkit/backends/apiSessionSocketHarness';

vi.mock('socket.io-client', () => ({ io: () => createApiSessionSocketStub() }));

describe('ApiMachine live Account settings change catalog fan-out cost contract', () => {
  it('issues 0 demanded catalog refreshes on an unrelated live settings bump and refreshes only MCP when mcpServersSettingsV1 is present', async () => {
    const previous = getActiveAccountSettingsSnapshot();
    const credentials = {
      token: `e30.${Buffer.from(JSON.stringify({ sub: 'live-fanout-account' })).toString('base64url')}.signature`,
      encryption: null,
    };
    const scopeKey = resolveAccountSettingsScopeKeyForToken(credentials.token);
    const stored = vi.spyOn(persistence, 'readStoredCredentials').mockResolvedValue(credentials);
    let storedCursor = 3;
    const readCursor = vi.spyOn(persistence, 'readAccountChangesCursor').mockImplementation(async () => storedCursor);
    const writeCursor = vi.spyOn(persistence, 'writeAccountChangesCursor').mockImplementation(async (_accountId, cursor) => {
      storedCursor = cursor;
    });

    let currentSettingsVersion = 7;
    let currentRawSettings: Record<string, unknown> = { sessionListLayoutV1: 'projects' };
    let nextChanges: Array<Record<string, unknown>> = [];
    let nextCursor = 4;

    clearActiveAccountSettingsSnapshot();
    setActiveAccountSettingsSnapshot({
      source: 'network',
      scopeKey,
      settings: accountSettingsParse(currentRawSettings),
      rawSettings: currentRawSettings,
      settingsVersion: currentSettingsVersion,
      loadedAtMs: 1,
      settingsSecretsReadKeys: [],
      acpCatalog: { status: 'ready', revision: 'absent', sourceSettingsVersion: 7, backends: [] } as never,
      mcpServerCatalog: { status: 'ready', revision: 1, servers: [], bindings: [], diagnostics: [] } as never,
      notificationChannelCatalog: { status: 'ready', revision: 1, channels: [], diagnostics: [] } as never,
      connectedPresentationCatalog: { status: 'ready', revision: 1, entries: [], diagnostics: [] } as never,
      connectedAcknowledgementsCatalog: { status: 'ready', revision: 1, entries: [], diagnostics: [] } as never,
      providerConnectionsCatalog: { status: 'ready', revision: 1, entries: [], diagnostics: [] } as never,
    });

    const getSpy = vi.spyOn(axios, 'get').mockImplementation(async (input) => {
      const path = new URL(String(input)).pathname;
      if (path === '/v1/account/profile') return { status: 200, data: { id: 'live-fanout-account' } };
      if (path === '/v1/account/encryption/currentness') {
        return {
          status: 200,
          data: AccountEncryptionCurrentnessResponseSchema.parse({
            mode: 'plain',
            version: 1,
            settingsVersion: currentSettingsVersion,
            signingKeyFingerprint: null,
            contentKeyFingerprint: null,
            updatedAt: 1,
          }),
        };
      }
      if (path === '/v2/changes') return { status: 200, data: { changes: nextChanges, nextCursor } };
      if (path === '/v2/account/settings') {
        return { status: 200, data: { version: currentSettingsVersion, content: { t: 'plain', v: currentRawSettings } } };
      }
      if (path === '/v2/account/settings/history') return { status: 200, data: { snapshots: [] } };
      if (path.startsWith('/v1/account/entity-rows/')) {
        return { status: 200, data: { status: 'deleted', revision: 2 } };
      }
      throw new Error(`Unexpected ApiMachine live fan-out HTTP boundary: ${path}`);
    });
    const postSpy = vi.spyOn(axios, 'post').mockResolvedValue({ status: 200, data: { success: true, version: 99 } } as never);

    const machine: Machine = {
      id: 'live-fanout-machine',
      encryptionMode: 'plain',
      metadata: null,
      metadataVersion: 0,
      daemonState: null,
      daemonStateVersion: 0,
    };
    const client = new ApiMachineClient(credentials.token, machine);
    client.onAccountSettingsVersionHint((hint) => {
      const settingsVersion = hint.settingsVersion ?? currentSettingsVersion;
      commitActiveAccountSettingsSnapshot({
        source: 'network',
        scopeKey,
        settings: accountSettingsParse(currentRawSettings),
        rawSettings: currentRawSettings,
        settingsVersion,
        loadedAtMs: settingsVersion * 1000,
        settingsSecretsReadKeys: [],
      });
    });

    const entityRowGets = () => getSpy.mock.calls
      .map(([url]) => new URL(String(url)).pathname)
      .filter((path) => path.startsWith('/v1/account/entity-rows/'));

    try {
      // Case 1: Live Account settings bump (7 -> 8) with no legacy catalog roots -> 0 demanded catalog refreshes.
      currentSettingsVersion = 8;
      currentRawSettings = { sessionListLayoutV1: 'recent_activity' };
      nextCursor = 4;
      nextChanges = [{ cursor: 4, kind: 'account', entityId: 'self', changedAt: 2, hint: { settingsVersion: 8 } }];
      getSpy.mockClear();

      await (client as unknown as { syncChangesOnConnect(options: { reason: 'live' }): Promise<void> })
        .syncChangesOnConnect({ reason: 'live' });

      expect(getActiveAccountSettingsSnapshot()?.settingsVersion).toBe(8);
      expect(entityRowGets()).toEqual([]);

      // Case 2: Live Account settings bump (8 -> 9) with mcpServersSettingsV1 present -> only MCP catalog refreshes.
      currentSettingsVersion = 9;
      currentRawSettings = {
        sessionListLayoutV1: 'recent_activity',
        mcpServersSettingsV1: { v: 1, strictMode: false, servers: [], bindings: [] },
      };
      nextCursor = 5;
      nextChanges = [{ cursor: 5, kind: 'account', entityId: 'self', changedAt: 3, hint: { settingsVersion: 9 } }];
      getSpy.mockClear();

      await (client as unknown as { syncChangesOnConnect(options: { reason: 'live' }): Promise<void> })
        .syncChangesOnConnect({ reason: 'live' });

      expect(getActiveAccountSettingsSnapshot()?.settingsVersion).toBe(9);
      expect(entityRowGets()).toEqual(['/v1/account/entity-rows/mcp']);
    } finally {
      await client.shutdown();
      getSpy.mockRestore();
      postSpy.mockRestore();
      stored.mockRestore();
      readCursor.mockRestore();
      writeCursor.mockRestore();
      clearActiveAccountSettingsSnapshot();
      if (previous) setActiveAccountSettingsSnapshot(previous);
    }
  });
});
