import axios from 'axios';
import { describe, expect, it, vi } from 'vitest';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { AccountEncryptionCurrentnessResponseSchema } from '@happier-dev/protocol/account/encryptionMode';
import { CONNECTED_PRESENTATION_ACCOUNT_KV_KEY_V1, CONNECTED_ACKNOWLEDGEMENTS_ACCOUNT_KV_KEY_V1 } from '@happier-dev/protocol/connect/connectedAccountPresentationRowsV1';
import * as persistence from '@/persistence';
import { clearActiveAccountSettingsSnapshot, getActiveAccountSettingsSnapshot,
  setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import type { Machine } from '@/api/types';
import { ApiMachineClient } from './apiMachine';
import { createApiSessionSocketStub } from '@/testkit/backends/apiSessionSocketHarness';

vi.mock('socket.io-client', () => ({ io: () => createApiSessionSocketStub() }));

describe('ApiMachine connected metadata demand lifecycle', () => {
  it.each([CONNECTED_PRESENTATION_ACCOUNT_KV_KEY_V1, CONNECTED_ACKNOWLEDGEMENTS_ACCOUNT_KV_KEY_V1])(
    'reopens demanded connected metadata on its physical row-only hint %s without advancing preferences', async entityId => {
      const previous = getActiveAccountSettingsSnapshot();
      const credentials = { token: `e30.${Buffer.from(JSON.stringify({ sub: 'connected-row-account' })).toString('base64url')}.signature`, encryption: null };
      const stored = vi.spyOn(persistence, 'readStoredCredentials').mockResolvedValue(credentials);
      const readCursor = vi.spyOn(persistence, 'readAccountChangesCursor').mockResolvedValue(0);
      const writeCursor = vi.spyOn(persistence, 'writeAccountChangesCursor').mockResolvedValue(undefined);
      const currentness = AccountEncryptionCurrentnessResponseSchema.parse({ mode: 'plain', version: 1, settingsVersion: 7,
        signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 });
      clearActiveAccountSettingsSnapshot();
      setActiveAccountSettingsSnapshot({ source: 'network', settings: accountSettingsParse({}), rawSettings: {}, settingsVersion: 7,
        loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials),
        connectedPresentationCatalog: { status: 'ready', revision: 1, entries: [], diagnostics: [] },
        connectedAcknowledgementsCatalog: { status: 'ready', revision: 1, entries: [], diagnostics: [] } });
      // Only HTTP and device-local credential/cursor persistence are substituted.
      // Catch-up, demand admission, catalog parsing and Account publication stay real.
      const get = vi.spyOn(axios, 'get').mockImplementation(async input => {
        const path = new URL(String(input)).pathname;
        if (path === '/v1/account/profile') return { status: 200, data: { id: 'connected-row-account' } };
        if (path === '/v1/account/encryption/currentness') return { status: 200, data: currentness };
        if (path.endsWith('/connected-metadata/presentation') || path.endsWith('/connected-metadata/acknowledgements')) {
          return { status: 200, data: { status: 'deleted', revision: 2 } };
        }
        if (path === '/v2/account/settings') return { status: 200, data: { version: 7, content: { t: 'plain', v: {} } } };
        if (path === '/v2/account/settings/history') return { status: 200, data: { snapshots: [] } };
        if (path === '/v2/changes') return { status: 200, data: { changes: [{ cursor: 4, kind: 'account', entityId,
          changedAt: 1, hint: { revision: 2 } }], nextCursor: 4 } };
        throw new Error(`Unexpected connected metadata observer boundary: ${path}`);
      });
      const machine: Machine = { id: 'connected-row-machine', encryptionMode: 'plain', metadata: null,
        metadataVersion: 0, daemonState: null, daemonStateVersion: 0 };
      const client = new ApiMachineClient(credentials.token, machine);
      const settingsHint = vi.fn();
      client.onAccountSettingsVersionHint(settingsHint);
      try {
        await (client as unknown as { syncChangesOnConnect(options: { reason: 'live' }): Promise<void> }).syncChangesOnConnect({ reason: 'live' });
        expect(getActiveAccountSettingsSnapshot()?.connectedPresentationCatalog).toMatchObject({ status: 'ready', revision: 2, entries: [] });
        expect(getActiveAccountSettingsSnapshot()?.connectedAcknowledgementsCatalog).toMatchObject({ status: 'ready', revision: 2, entries: [] });
        expect(getActiveAccountSettingsSnapshot()?.settingsVersion).toBe(7);
        expect(settingsHint).not.toHaveBeenCalled();
      } finally {
        await client.shutdown(); get.mockRestore(); stored.mockRestore(); readCursor.mockRestore(); writeCursor.mockRestore();
        clearActiveAccountSettingsSnapshot();
        if (previous) setActiveAccountSettingsSnapshot(previous);
      }
    });
});
