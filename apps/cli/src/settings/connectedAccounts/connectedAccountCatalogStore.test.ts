import axios from 'axios';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { PROFILE_TRANSFER_ROUTE_V1 } from '@happier-dev/protocol/profiles/profileTransferV1';
import { ConnectedAccountCatalogRowMutationV1Schema, type ConnectedAccountCatalogRecordV1 } from '@happier-dev/protocol/connect/connectedAccountConfigurationRowsV1';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { resetActiveAccountSettingsSnapshotForTests, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import * as persistence from '@/persistence';
import { createCliConnectedAccountCatalogStore } from './connectedAccountCatalogStore';
import { refreshActiveConnectedAccountCatalog } from './hydrateConnectedAccountCatalog';

describe('Connected catalog source admission', () => {
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); resetActiveAccountSettingsSnapshotForTests(); });

  it('retains confirmed database rollback through configuration catalog hydration', async () => {
    const credentials = { token: 'configuration-read-rollback', encryption: null };
    setActiveAccountSettingsSnapshot({ source: 'network', scopeKey: resolveAccountSettingsScopeKey(credentials),
      settings: accountSettingsParse({}), rawSettings: {}, settingsVersion: 7, loadedAtMs: 1, settingsSecretsReadKeys: [] });
    vi.spyOn(axios, 'get').mockImplementation(async url => {
      if (new URL(String(url)).pathname === '/v1/account/encryption/currentness') return { status: 200, data: {
        mode: 'plain', version: 1, settingsVersion: 7, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
      return { status: 503, data: { error: 'database_transaction_conflict_exhausted', statusCode: 503 } };
    });
    expect(await refreshActiveConnectedAccountCatalog({ credentials, key: 'configurations' })).toMatchObject({
      status: 'unavailable', reason: 'database_transaction_conflict_exhausted' });
  });

  it.each([
    { status: 500, body: { error: 'database_transaction_conflict_exhausted' }, code: 'outcome_unknown' },
    { status: 503, body: { error: 'database_transaction_conflict_exhausted', statusCode: 503 }, code: 'database_transaction_conflict_exhausted' },
    { status: 503, body: { error: 'database_transaction_conflict_exhausted' }, code: 'outcome_unknown' },
  ])('preserves configuration mutation disposition for HTTP $status / $code', async ({ status, body, code }) => {
    const credentials = { token: 'connected-rollback', encryption: null };
    setActiveAccountSettingsSnapshot({ source: 'network', scopeKey: resolveAccountSettingsScopeKey(credentials),
      settings: accountSettingsParse({}), rawSettings: {}, settingsVersion: 7, loadedAtMs: 1, settingsSecretsReadKeys: [] });
    vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: { mode: 'plain', version: 1,
      settingsVersion: 7, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } });
    vi.spyOn(axios, 'post').mockImplementation(async (url, mutation) => {
      expect(new URL(String(url)).pathname).toBe('/v1/account/entity-rows/connected-accounts/configurations');
      expect(ConnectedAccountCatalogRowMutationV1Schema.parse(mutation)).toMatchObject({ expectedRevision: 4 });
      return { status, data: body };
    });
    await expect(createCliConnectedAccountCatalogStore({ credentials }).writeRecord({ expectedRevision: 4,
      record: { key: 'configurations', value: { v: 1, entries: [] } } })).rejects.toMatchObject({ code });
  });

  it('observes admitted configuration authority without transferring an absent source or writing Settings', async () => {
    const credentials = { token: `header.${Buffer.from(JSON.stringify({ sub: 'configuration-read-owner' })).toString('base64url')}.signature`, encryption: null };
    const raw = { connectedAccountServiceConfigurationsV1: { v: 1, entries: [] } };
    setActiveAccountSettingsSnapshot({ source: 'network', scopeKey: resolveAccountSettingsScopeKey(credentials), settings: accountSettingsParse(raw),
      rawSettings: raw, settingsVersion: 7, loadedAtMs: 1, settingsSecretsReadKeys: [] });
    const requested: string[] = [];
    vi.spyOn(axios, 'get').mockImplementation(async input => {
      const path = new URL(String(input)).pathname;
      requested.push(path);
      if (path.endsWith('/currentness')) return { status: 200, data: { mode: 'plain', version: 1,
        signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
      if (path.endsWith('/account/encryption')) return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
      if (path.endsWith('/connected-accounts/configurations')) return { status: 200, data: { status: 'absent' } };
      throw new Error(`Unexpected source read: ${path}`);
    });
    const writes = vi.spyOn(axios, 'post').mockRejectedValue(new Error('A read cannot transfer retained Settings'));
    const result = await createCliConnectedAccountCatalogStore({ credentials }).readAdmittedCatalog('configurations');
    expect(result.status).toBe('unavailable');
    expect(requested).not.toContain('/v2/account/settings');
    expect(writes).not.toHaveBeenCalled();
  });

  it('opens an existing configuration row without importing unrelated retained personal secrets', async () => {
    const credentials = { token: `header.${Buffer.from(JSON.stringify({ sub: 'catalog-owner' })).toString('base64url')}.signature`, encryption: null };
    const raw = { themePreference: 'dark', secrets: [{ id: 'retained-personal', name: 'Retained unrelated credential',
      kind: 'apiKey', encryptedValue: { _isSecretValue: true, value: 'retained-private-value' }, createdAt: 1, updatedAt: 1 }] };
    const record = { key: 'configurations' as const, value: { v: 1 as const, entries: [{
      service: { pluginId: 'happier.connected-account.test', localId: 'api' }, modeId: 'api-key',
      revision: 'configured', values: { endpoint: 'https://api.example.test' }, secretRefs: {},
    }] } };
    setActiveAccountSettingsSnapshot({ source: 'network', scopeKey: resolveAccountSettingsScopeKey(credentials),
      settings: accountSettingsParse(raw), rawSettings: raw, settingsVersion: 7, loadedAtMs: 1, settingsSecretsReadKeys: [] });
    // HTTP and persisted credentials are genuine boundaries. A destination
    // read may clean its own retained source, but cannot activate other catalogs.
    vi.spyOn(persistence, 'readStoredCredentials').mockResolvedValue(credentials);
    const unrelatedDemands: string[] = [];
    vi.spyOn(axios, 'get').mockImplementation(async input => {
      const path = new URL(String(input)).pathname;
      if (path.endsWith('/currentness')) return { status: 200, data: { mode: 'plain', version: 1,
        signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
      if (path.endsWith('/account/encryption')) return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
      if (path.endsWith('/connected-accounts/configurations')) return { status: 200, data: {
        status: 'present', revision: 4, content: { t: 'plain', v: record } } };
      if (path === '/v2/account/settings') return { status: 200, data: { version: 7, content: { t: 'plain', v: raw } } };
      // The incumbent history owner probes raw transfer authority without
      // activating Profiles; unsupported proof leaves cleanup pending.
      if (path === PROFILE_TRANSFER_ROUTE_V1) return { status: 404, data: { error: 'unsupported' } };
      if (path.includes('/settings/history')) return { status: 404, data: { error: 'unsupported' } };
      unrelatedDemands.push(path);
      return { status: 404, data: { error: 'unsupported' } };
    });
    vi.spyOn(axios, 'post').mockImplementation(async input => {
      throw new Error(`Unexpected mutation: ${new URL(String(input)).pathname}`);
    });
    await expect(createCliConnectedAccountCatalogStore({ credentials }).readCatalog('configurations')).resolves.toMatchObject({
      status: 'ready', revision: 4, record,
    });
    expect(unrelatedDemands).toEqual([]);
  });

  it.each(['connectedServicesDefaultAuthByAgentIdV1', 'connectedServicesAdditionalDefaultAuthByAgentIdV1'] as const)(
    'leaves %s for the App and reads the Agent default only from its row', async carrier => {
      const credentials = { token: `header.${Buffer.from(JSON.stringify({ sub: 'purpose-import-owner' })).toString('base64url')}.signature`, encryption: null };
      const service = { pluginId: 'happier.agent.codex', localId: 'openai-codex' };
      const purpose = { consumer: { pluginId: 'happier.agent.codex', localId: 'codex' }, purpose: 'primary' };
      const raw = { futurePreference: { retained: true }, [carrier]: { v: 1, bindingsByAgentId: { codex: {
        v: 1, bindingsByServiceId: { 'openai-codex': { source: 'connected', selection: 'group', groupId: 'predecessor-group' } },
      } } } };
      setActiveAccountSettingsSnapshot({ source: 'network', scopeKey: resolveAccountSettingsScopeKey(credentials),
        settings: accountSettingsParse(raw), rawSettings: raw, settingsVersion: 7, loadedAtMs: 1, settingsSecretsReadKeys: [] });
      let record: ConnectedAccountCatalogRecordV1 | null = null;
      const get = vi.spyOn(axios, 'get').mockImplementation(async input => {
        const path = new URL(String(input)).pathname;
        if (path.endsWith('/currentness')) return { status: 200, data: { mode: 'plain', version: 1,
          signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
        if (path.endsWith('/account/encryption')) return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
        if (path.endsWith('/connected-accounts/purposes')) return { status: 200, data: record
          ? { status: 'present', revision: 4, content: { t: 'plain', v: record } } : { status: 'absent' } };
        if (path === '/v2/account/settings') return { status: 200, data: { version: 7, content: { t: 'plain', v: raw } } };
        return { status: 404, data: { error: 'unsupported' } };
      });
      const post = vi.spyOn(axios, 'post').mockResolvedValue({ status: 200, data: { status: 'updated', revision: 4, cursor: 4 } });
      const catalog = createCliConnectedAccountCatalogStore({ credentials });
      await expect(catalog.readCatalog('purposes')).resolves.toMatchObject({
        status: 'ready', revision: 'absent', record: { key: 'purposes', value: { bindings: [] } },
      });
      expect(post).not.toHaveBeenCalled();
      expect(get.mock.calls.map(([url]) => new URL(String(url)).pathname)).not.toContain('/v2/account/settings');
      record = { key: 'purposes', value: { v: 1, bindings: [{ purpose, target: { kind: 'group', service, groupId: 'current-group' } }] } };
      await expect(catalog.readCatalog('purposes')).resolves.toMatchObject({ status: 'ready', revision: 4, record });
    },
  );
});
