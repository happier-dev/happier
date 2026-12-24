import axios from 'axios';
import { expect, it, vi } from 'vitest';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { AccountEncryptionCurrentnessResponseSchema } from '@happier-dev/protocol/account/encryptionMode';
import { TEAM_CREDENTIAL_SHARES_KV_KEY_V1 } from '@happier-dev/protocol/teams/credentials/shareRecordV1';
import { TeamCredentialSourceBindingV1Schema } from '@happier-dev/protocol/teams/credentials/sourceBindingV1';
import * as persistence from '@/persistence';
import { createTeamCredentialShareAdmission, subscribeTeamCredentialShareChanges } from '@/providers/broker/teamCredentialShareAdmission';
import { clearActiveAccountSettingsSnapshot, getActiveAccountSettingsSnapshot,
  setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { resolveAccountSettingsScopeKeyForToken } from '@/settings/accountSettings/accountSettingsScopeKey';
import { createApiSessionSocketStub, type ApiSessionSocketStub } from '@/testkit/backends/apiSessionSocketHarness';
import { ApiMachineClient } from './apiMachine';

const sockets = vi.hoisted((): ApiSessionSocketStub[] => []);
vi.mock('socket.io-client', () => ({ io: () => {
  const socket = createApiSessionSocketStub();
  sockets.push(socket);
  return socket;
} }));

const source = TeamCredentialSourceBindingV1Schema.parse({ v: 1, kind: 'connected_account', credentialIncarnation: 'credential',
  target: { kind: 'account', account: { service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, accountId: 'shared' } } });

const settingsChange = { kind: 'account', entityId: 'self', hint: { settingsVersion: 7 } };

it.each([
  { name: 'reads the record of Team shares again when the record changed', becomesEncrypted: null, readsAgain: true,
    change: { kind: 'kv', entityId: 'self', hint: { keys: [TEAM_CREDENTIAL_SHARES_KV_KEY_V1] } } },
  { name: 'reads the record of Team shares again when the Account became encrypted', becomesEncrypted: 'while connected', readsAgain: true,
    change: settingsChange },
  { name: 'reads the record of Team shares again when the Account became encrypted before its mode was first seen',
    becomesEncrypted: 'before the first mode', readsAgain: true, change: settingsChange },
  { name: 'keeps the record of Team shares when only Settings were saved', becomesEncrypted: null, readsAgain: false,
    change: settingsChange },
])('$name', async ({ change, becomesEncrypted, readsAgain }) => {
  sockets.length = 0;
  const previous = getActiveAccountSettingsSnapshot();
  const credentials = { token: `e30.${Buffer.from(JSON.stringify({ sub: 'share-owner' })).toString('base64url')}.signature`, encryption: null };
  const stored = vi.spyOn(persistence, 'readStoredCredentials').mockResolvedValue(credentials);
  const readCursor = vi.spyOn(persistence, 'readAccountChangesCursor').mockResolvedValue(0);
  const writeCursor = vi.spyOn(persistence, 'writeAccountChangesCursor').mockResolvedValue(undefined);
  const currentness = AccountEncryptionCurrentnessResponseSchema.parse({ mode: 'plain', version: 1, settingsVersion: 7,
    signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 });
  const encryptedCurrentness = { ...currentness, mode: 'e2ee', version: 2, signingKeyFingerprint: 'signing', contentKeyFingerprint: 'content', updatedAt: 2 };
  let encrypted = false;
  let cursor = 3;
  clearActiveAccountSettingsSnapshot();
  setActiveAccountSettingsSnapshot({ source: 'network', settings: accountSettingsParse({}), rawSettings: {}, settingsVersion: 7,
    loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKeyForToken(credentials.token) });
  // Only HTTP and device-local credential/cursor persistence are substituted.
  const get = vi.spyOn(axios, 'get').mockImplementation(async input => {
    const path = new URL(String(input)).pathname;
    if (path === '/v1/account/profile') return { status: 200, data: { id: 'share-owner' } };
    if (path === '/v1/account/encryption/currentness') return { status: 200, data: encrypted ? encryptedCurrentness : currentness };
    if (path === '/v2/account/settings') return { status: 200, data: { version: 7, content: { t: 'plain', v: {} } } };
    if (path === '/v2/account/settings/history') return { status: 200, data: { snapshots: [] } };
    if (path === '/v1/account/saved-secrets/resources/materials') return { status: 200, data: { resources: [] } };
    if (path === '/v2/changes') return { status: 200, data: { changes: [{ cursor: ++cursor, changedAt: 1, ...change }], nextCursor: cursor } };
    throw new Error(`Unexpected change feed boundary: ${path}`);
  });
  const client = new ApiMachineClient(credentials.token, { id: 'share-machine', encryptionMode: 'plain', metadata: null,
    metadataVersion: 0, daemonState: null, daemonStateVersion: 0 });
  const admission = createTeamCredentialShareAdmission({ read: async () => encrypted
    ? { mode: 'e2ee', shares: { v: 1, kind: 'team_credential_shares', shares: [] } } : { mode: 'plain' } });
  const stop = subscribeTeamCredentialShareChanges(client, admission);
  const admit = () => admission.admit({ teamId: 'team', resourceId: 'resource', source, route: 'brokered' });
  const sync = () => (client as unknown as { syncChangesOnConnect(options: { reason: 'live' }): Promise<void> }).syncChangesOnConnect({ reason: 'live' });
  try {
    if (becomesEncrypted !== 'before the first mode') await sync();
    await admit();
    encrypted = true;
    await sync();
    if (becomesEncrypted === 'while connected') {
      await admit();
      for (const socket of sockets) socket.trigger('update', { id: 'mode-change', seq: 5, createdAt: 2, body: { t: 'update-account', id: 'share-owner',
        encryptionCurrentness: encryptedCurrentness } });
    }
    if (readsAgain) await expect(admit()).rejects.toMatchObject({ code: 'share_again_required' });
    else await admit();
  } finally {
    stop(); await client.shutdown(); get.mockRestore(); stored.mockRestore(); readCursor.mockRestore(); writeCursor.mockRestore();
    clearActiveAccountSettingsSnapshot();
    if (previous) setActiveAccountSettingsSnapshot(previous);
  }
});
