import { createPurposeTargetResolver } from '@happier-dev/cli-common/connectedAccounts';
import { PluginConnectedAccountAuthenticationV2Schema, QualifiedConnectedAccountProfileV4Schema } from '@happier-dev/protocol';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConnectedAccountCatalogSnapshotV1 } from '@happier-dev/protocol/connect/connectedAccountCatalogV1';
import { commitActiveConnectedAccountCatalog, commitActiveProfileCatalog, commitActivePromptLibraryCatalog,
  commitActiveSavedSecretCatalog, getActiveAccountSettingsSnapshotLifetimeToken,
  getActiveAccountSettingsSnapshot, setActiveAccountSettingsSnapshot, resetActiveAccountSettingsSnapshotForTests } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { createActiveAccountSettingsConnectedAccountPurposeBindingStore, createConnectedAccountPurposeBindingOwner } from './ConnectedAccountPurposeBindingOwner';
import * as persistence from '@/persistence';
import axios from 'axios';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { refreshActiveConnectedAccountCatalog, refreshDemandedActiveConnectedAccountCatalogs } from '@/settings/connectedAccounts/hydrateConnectedAccountCatalog';
import { createStablePluginConnectedAccountsHost } from '@/plugins/runtime/invocation/services/connectedAccounts';

const purpose = { consumer: { pluginId: 'happier.voice.test', localId: 'speech' }, purpose: 'voice-api' };
const service = { pluginId: 'happier.connected-account.test', localId: 'api' };
const value = { v: 1 as const, bindings: [{ purpose, target: { kind: 'account' as const, account: { service, accountId: 'selected' } } }] };
const credentials = { token: 'catalog-publication-owner', encryption: null };

function publish(catalog: ConnectedAccountCatalogSnapshotV1) {
  setActiveAccountSettingsSnapshot({ source: 'network', settings: accountSettingsParse({}), rawSettings: {},
    settingsVersion: 9, loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials),
    ...{ connectedPurposeCatalog: catalog } });
}

describe('connected purpose catalog store', () => {
  beforeEach(resetActiveAccountSettingsSnapshotForTests);
  afterEach(() => { vi.restoreAllMocks(); resetActiveAccountSettingsSnapshotForTests(); });

  it.each([true, false])('reads the last publication during refresh, waiting only for first publication (published=%s)', async published => {
    const credentials = { token: 'publication-ordering', encryption: null };
    setActiveAccountSettingsSnapshot({ source: 'network', settings: accountSettingsParse({}), rawSettings: {},
      settingsVersion: 9, loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials),
      ...(published ? { connectedPurposeCatalog: { status: 'ready' as const, revision: 3,
        record: { key: 'purposes' as const, value } } } : {}) });
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    let entered!: () => void;
    const reading = new Promise<void>(resolve => { entered = resolve; });
    let catalogReads = 0;
    // Only Home HTTP is delayed; the actual catalog publisher and binding store run.
    vi.spyOn(axios, 'get').mockImplementation(async input => {
      const path = new URL(String(input)).pathname;
      if (path.endsWith('/currentness')) return { status: 200, data: { mode: 'plain', version: 1,
        signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
      if (path.endsWith('/connected-accounts/purposes')) {
        catalogReads += 1;
        entered();
        await gate;
        return { status: 200, data: { status: 'present', revision: 4,
          content: { t: 'plain', v: { key: 'purposes', value: { v: 1, bindings: [] } } } } };
      }
      throw new Error(`Unexpected Home read: ${path}`);
    });
    const refresh = refreshActiveConnectedAccountCatalog({ credentials, key: 'purposes', readMode: 'admitted' }, true);
    await reading;
    const store = createActiveAccountSettingsConnectedAccountPurposeBindingStore({ credentials });
    let completed = false;
    const read = store.read(undefined, { published: true }).then(result => { completed = true; return result; });
    try {
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(completed).toBe(published);
      expect(catalogReads).toBe(1);
    } finally { release(); await refresh; }
    expect(await read).toEqual(published ? value : { v: 1, bindings: [] });
    // A genuinely published clear is authoritative, unlike temporary loading.
    expect(await store.read(undefined, { published: true })).toEqual({ v: 1, bindings: [] });
    expect(catalogReads).toBe(1);
  });

  it.each(['restored', 'withdrawn', 'forbidden'] as const)(
    'uses the current purpose binding after a reconnect refresh (%s)', async scenario => {
      const account = value.bindings[0]!.target.account;
      const authentication = PluginConnectedAccountAuthenticationV2Schema.parse({ defaultModeId: 'token', modes: [{
        id: 'token', kind: 'manual', outcomeReconciliation: 'none',
        fields: [{ id: 'token', title: 'Token', required: true, schema: { type: 'string' } }],
      }] });
      const unexpected = async (): Promise<never> => { throw new Error('A binding lookup cannot select or open credentials'); };
      const owner = createConnectedAccountPurposeBindingOwner({
        store: createActiveAccountSettingsConnectedAccountPurposeBindingStore({ credentials }),
        resolveTarget: createPurposeTargetResolver({ available: true,
          resolveService: async () => ({ service, authentication }),
          listAccounts: async () => [QualifiedConnectedAccountProfileV4Schema.parse({
            ref: account, authenticationModeId: 'token', status: 'connected', revisionSemantics: 'revisioned',
            credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS', configurationReady: true, configurationRevision: 'config-one', scopes: [], displayName: 'Selected',
          })] }),
        selectTarget: unexpected, materializeAccount: unexpected,
        projectTargetAccounts: unexpected, assertTargetAccountMaterializable: unexpected,
      });
      const signal = new AbortController().signal;
      const connectedAccounts = createStablePluginConnectedAccountsHost(owner).bind({
        plugin: { id: purpose.consumer.pluginId, version: '1.0.0' },
        contribution: { id: purpose.consumer.localId, qualifiedId: 'happier.voice.test/actions/speech' },
        occurrenceId: 'purpose-reconnect', correlationId: 'purpose-reconnect', surface: 'cli',
        signal, retirementSignal: signal, isOccurrenceCurrent: () => true,
      }, [{ purpose: purpose.purpose, serviceRefs: [service], operations: ['use'], materializationKinds: [] }]);
      const actionRead = () => connectedAccounts.getBinding(purpose.purpose);
      const refusal = (reason: string) => ({
        code: 'plugin_connected_account_settings_unavailable', details: { reason },
      });
      let home: 'online' | 'offline' | 'forbidden' = 'online';
      let homeValue = value;
      let rowReads = 0;
      vi.spyOn(persistence, 'readStoredCredentials').mockResolvedValue(credentials);
      vi.spyOn(axios, 'get').mockImplementation(async input => {
        const path = new URL(String(input)).pathname;
        if (path.endsWith('/connected-accounts/purposes')) rowReads += 1;
        if (home === 'offline') throw Object.assign(new Error('Connection refused'), { code: 'ECONNREFUSED' });
        if (path.endsWith('/currentness')) return { status: 200, data: { mode: 'plain', version: 1,
          signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
        if (path.endsWith('/connected-accounts/purposes')) return home === 'forbidden'
          ? { status: 403, data: {} } : { status: 200, data: { status: 'present', revision: homeValue === value ? 3 : 4,
            content: { t: 'plain', v: { key: 'purposes', value: homeValue } } } };
        throw new Error(`Unexpected Home read: ${path}`);
      });
      publish({ status: 'loading' });
      await expect(actionRead()).resolves.toMatchObject({ account });

      home = scenario === 'forbidden' ? 'forbidden' : 'offline';
      await refreshDemandedActiveConnectedAccountCatalogs({ token: credentials.token });
      expect(getActiveAccountSettingsSnapshot()?.connectedPurposeCatalog).toEqual({
        status: 'unavailable', reason: scenario === 'forbidden' ? 'forbidden' : 'unreachable',
      });
      const readsAfterRefresh = rowReads;
      if (scenario === 'forbidden') {
        home = 'online';
        await expect(actionRead()).rejects.toMatchObject(refusal('forbidden'));
        expect(rowReads).toBe(readsAfterRefresh);
        return;
      }

      if (scenario === 'withdrawn') homeValue = { v: 1, bindings: [] };
      home = 'online';
      const results = await Promise.all([actionRead(), actionRead(), actionRead()]);
      if (scenario === 'withdrawn') expect(results).toEqual([null, null, null]);
      else for (const result of results) expect(result).toMatchObject({ account });
      expect(rowReads).toBe(readsAfterRefresh + 1);
    },
  );

  it('settles one demand with the typed outage while Home is still unreachable', async () => {
    const get = vi.spyOn(axios, 'get').mockRejectedValue(Object.assign(new Error('Connection refused'), { code: 'ECONNREFUSED' }));
    publish({ status: 'loading' });
    vi.spyOn(persistence, 'readStoredCredentials').mockResolvedValue(credentials);
    await refreshDemandedActiveConnectedAccountCatalogs({ token: credentials.token });
    expect(getActiveAccountSettingsSnapshot()?.connectedPurposeCatalog).toEqual({ status: 'unavailable', reason: 'unreachable' });
    get.mockClear();

    const store = createActiveAccountSettingsConnectedAccountPurposeBindingStore({ credentials });
    await expect(store.read(undefined, { published: true })).rejects.toMatchObject({
      code: 'plugin_connected_account_settings_unavailable', details: { reason: 'unreachable' },
    });
    expect(get.mock.calls.filter(([url]) => url.endsWith('/connected-accounts/purposes'))).toHaveLength(1);
  });

  it('does not wake purpose readers for unrelated or same-value catalog publications, but keeps binding and authority changes live', () => {
    publish({ status: 'ready', revision: 3, record: { key: 'purposes', value } });
    let wakes = 0;
    const subscription = createActiveAccountSettingsConnectedAccountPurposeBindingStore().subscribe(() => { wakes += 1; });
    const update = (patch: Partial<NonNullable<ReturnType<typeof getActiveAccountSettingsSnapshot>>>) => {
      const current = getActiveAccountSettingsSnapshot()!;
      const bound = { scopeKey: current.scopeKey!, lifetimeToken: getActiveAccountSettingsSnapshotLifetimeToken() };
      const { profileCatalog, promptLibraryCatalog, connectedPurposeCatalog, connectedConfigurationCatalog,
        savedSecretResources, savedSecretCatalogState, ...preferences } = patch;
      if (profileCatalog) commitActiveProfileCatalog({ ...bound, catalog: profileCatalog });
      if (promptLibraryCatalog) commitActivePromptLibraryCatalog({ ...bound, catalog: promptLibraryCatalog });
      if (connectedPurposeCatalog) commitActiveConnectedAccountCatalog({ ...bound, key: 'purposes', catalog: connectedPurposeCatalog });
      if (connectedConfigurationCatalog) commitActiveConnectedAccountCatalog({ ...bound, key: 'configurations', catalog: connectedConfigurationCatalog });
      if (savedSecretResources !== undefined || savedSecretCatalogState !== undefined) commitActiveSavedSecretCatalog({ ...bound,
        resources: savedSecretResources ?? current.savedSecretResources ?? [], state: savedSecretCatalogState ?? current.savedSecretCatalogState ?? 'ready' });
      if (Object.keys(preferences).length > 0) setActiveAccountSettingsSnapshot({ ...getActiveAccountSettingsSnapshot()!,
        ...preferences, settingsVersion: current.settingsVersion + 1 });
    };
    try {
      // These independent catalogs do not change purpose intent, configuration,
      // referenced material or the Account lifetime. A wake starts fresh reads.
      for (let index = 0; index < 8; index += 1) {
        update({ profileCatalog: { status: 'loading' }, promptLibraryCatalog: { status: 'loading' } });
      }
      expect(wakes).toBe(0);

      // An absent configuration catalog already means loading. Publishing that
      // same fact, or an equal purpose catalog, must not trigger binding reads.
      for (let index = 0; index < 25; index += 1) {
        update({ connectedConfigurationCatalog: { status: 'loading' },
          connectedPurposeCatalog: { status: 'ready', revision: 3,
            record: { key: 'purposes', value: { ...value, bindings: [...value.bindings] } } } });
      }
      expect(wakes).toBe(0);

      for (let index = 0; index < 25; index++) {
        update({ settings: accountSettingsParse({ analyticsOptOut: index % 2 === 0 }),
          rawSettings: { analyticsOptOut: index % 2 === 0 } });
      }
      expect(wakes).toBe(0);

      update({ connectedPurposeCatalog: { status: 'ready', revision: 4,
        record: { key: 'purposes', value: { v: 1, bindings: [] } } } });
      expect(wakes).toBe(1);
      update({ connectedConfigurationCatalog: { status: 'unavailable', reason: 'unreachable' } });
      expect(wakes).toBe(2);
      update({ savedSecretCatalogState: 'temporarily_unavailable' });
      expect(wakes).toBe(3);
      const secrets = [{ id: 'selected-secret', name: 'Fixture secret', kind: 'apiKey',
        encryptedValue: { _isSecretValue: true, value: 'fixture-only' }, createdAt: 1, updatedAt: 1 }];
      update({ settings: accountSettingsParse({ secrets }), rawSettings: { secrets } });
      expect(wakes).toBe(4);
      update({ settingsSecretsReadKeys: [new Uint8Array([1])] });
      expect(wakes).toBe(5);
      update({ scopeKey: 'replacement-account' });
      expect(wakes).toBe(6);
    } finally {
      subscription.dispose();
    }
    update({ connectedPurposeCatalog: { status: 'loading' } });
    expect(wakes).toBe(6);
  });

  it('refuses cached purpose truth when credentials for revalidation are unavailable', async () => {
    vi.spyOn(persistence, 'readStoredCredentials').mockResolvedValue(null);
    publish({ status: 'ready', revision: 3, record: { key: 'purposes', value } });
    await expect(createActiveAccountSettingsConnectedAccountPurposeBindingStore().read()).rejects.toMatchObject({
      code: 'plugin_connected_account_settings_unavailable', details: { reason: 'credentials-unavailable' },
    });
  });

  it('refuses another Account publication when the supplied credentials do not own it', async () => {
    publish({ status: 'ready', revision: 3, record: { key: 'purposes', value } });
    const credentials = { token: 'different-account', encryption: null };
    await expect(createActiveAccountSettingsConnectedAccountPurposeBindingStore({ credentials }).read(undefined, { published: true }))
      .rejects.toMatchObject({ code: 'plugin_connected_account_settings_unavailable', details: { reason: 'scope-retired' } });
  });

  it('refuses unavailable purpose truth instead of authorizing an empty default', async () => {
    publish({ status: 'ready', revision: 3, record: { key: 'purposes', value } });
    commitActiveConnectedAccountCatalog({ scopeKey: resolveAccountSettingsScopeKey(credentials),
      lifetimeToken: getActiveAccountSettingsSnapshotLifetimeToken(), key: 'purposes',
      catalog: { status: 'unavailable', reason: 'account-mode-mismatch' } });
    await expect(createActiveAccountSettingsConnectedAccountPurposeBindingStore({ credentials }).read(undefined, { published: true }))
      .rejects.toMatchObject({ code: 'plugin_connected_account_settings_unavailable', details: { reason: 'account-mode-mismatch' } });
  });
});
