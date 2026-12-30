import axios from 'axios';
import { afterEach, expect, it, vi } from 'vitest';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { RemoteHostRecordV1Schema, RemoteHostCatalogRowMutationV1Schema } from '@happier-dev/protocol/remoteHosts/remoteHostRecordV1';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { resetActiveAccountSettingsSnapshotForTests, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { createInvocationSavedSecretOperationContextV1 } from "@/settings/secrets/savedSecretOperationContext";
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { createCliRemoteHostStore, createCliRemoteHostStoreForOperation } from './remoteHostStore';
import { createCliRemoteHostActionExecuteV1 } from '@/session/actions/cliActionDeps/createCliRemoteHostActionDeps';
import { deriveSavedSecretImportResourceIdV1 } from '@happier-dev/protocol/account/settings/savedSecretMutationOwner';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { SavedSecretResourceMaterialV1Schema } from '@happier-dev/protocol/account/settings/savedSecretCatalogV1';
import { AccountSettingsV2HistoryMutationRequestSchema, AccountSettingsV2UpdateRequestSchema } from '@happier-dev/protocol/account/settings/accountSettingsApiV2';
import type { AccountSettingsStoredContentEnvelope } from '@happier-dev/protocol/account/settings/accountSettingsStoredContentEnvelope';
import { createActionExecutor, FeaturesResponseSchema } from '@happier-dev/protocol';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); resetActiveAccountSettingsSnapshotForTests(); });

it('preserves a malformed retained host source while the destination stays usable', async () => {
  const accountId = 'malformed-retained-hosts';
  const credentials = { token: `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`, encryption: null };
  const host = RemoteHostRecordV1Schema.parse({ id: 'retained-host', name: 'Retained host', createdAt: 1, updatedAt: 1,
    lastUsedAt: null, ssh: { target: 'user@example.test', authMode: 'agent' } });
  const sourceRaw = { remoteHostsV1: null, preferredLanguage: 'en' };
  const context = await runWithServerHttpBaseUrl('https://captured-home.test', () => createInvocationSavedSecretOperationContextV1({
    credentials, serverHttpBaseUrl: 'https://captured-home.test', isCurrent: async () => true,
    snapshot: { source: 'network', settings: accountSettingsParse({}), rawSettings: {}, settingsVersion: 7,
      loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials) },
  }));
  // Only HTTP is substituted; retained-source admission and cleanup use their real owners.
  vi.stubGlobal('fetch', vi.fn(async () => Response.json(FeaturesResponseSchema.parse({
    features: { teams: { enabled: true } }, capabilities: {},
  }))));
  vi.spyOn(axios, 'get').mockImplementation(async input => {
    const path = new URL(String(input)).pathname;
    if (path.endsWith('/currentness')) return { status: 200, data: { mode: 'plain', version: 1,
      settingsVersion: 7, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
    if (path.endsWith('/profiles/transfer')) return { status: 200, data: { status: 'absent' } };
    if (path === '/v1/account/saved-secrets/resources/materials') return { status: 200, data: { resources: [] } };
    if (path === '/v2/account/settings') return { status: 200, data: { version: 7, content: { t: 'plain', v: sourceRaw } } };
    if (path.endsWith('/entity-rows/remote-hosts')) return { status: 200, data: { status: 'present', revision: 2,
      content: { t: 'plain', v: { v: 1, hosts: [host] } } } };
    if (path === '/v2/account/settings/history') return { status: 200, data: { snapshots: [] } };
    return { status: 404, data: {} };
  });
  const writes: unknown[] = [];
  vi.spyOn(axios, 'post').mockImplementation(async (_input, body) => {
    writes.push(AccountSettingsV2UpdateRequestSchema.parse(body));
    return { status: 200, data: { success: true, version: 8 } };
  });
  const result = await createCliRemoteHostStoreForOperation({ operationContext: context }).readCatalog();
  expect(result).toMatchObject({ status: 'ready', revision: 2, hosts: [host], cleanup: 'pending' });
  expect(writes).toEqual([]);
});

it('does not disclose a current remote-host row when final Account authority becomes unavailable', async () => {
  const credentials = { token: 'remote-current-authority', encryption: null };
  setActiveAccountSettingsSnapshot({ source: 'network', settings: accountSettingsParse({}), rawSettings: {}, settingsVersion: 7,
    loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials) });
  let rowRead = false;
  vi.spyOn(axios, 'get').mockImplementation(async input => {
    const path = new URL(String(input)).pathname;
    if (path === '/v1/account/encryption/currentness') return rowRead ? { status: 503, data: {} }
      : { status: 200, data: { mode: 'plain', version: 1, settingsVersion: 7,
        signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
    if (path === '/v1/account/entity-rows/remote-hosts') {
      rowRead = true;
      return { status: 200, data: { status: 'deleted', revision: 2 } };
    }
    throw new Error(`Unexpected current remote-host boundary: ${path}`);
  });
  await expect(createCliRemoteHostStore({ credentials }).readCatalogForOperation()).rejects.toThrow();
});

it.each(['matching', 'rotated', 'unrelated-publication', 'unrelated-reference-publication'] as const)('cleans signed SSH history through the issued CLI catalog only for exact historical material (%s)', async state => {
  const accountId = 'ssh-history-account';
  const value = '  historical SSH private fixture\n';
  const source = { kind: 'remote-host-ssh-credential' as const, hostId: 'history-host', slot: 'password' as const };
  const resourceId = deriveSavedSecretImportResourceIdV1({ accountId, source });
  const ref = formatSharedSavedSecretRefV1(resourceId);
  const host = RemoteHostRecordV1Schema.parse({ id: source.hostId, name: 'Host', createdAt: 1, updatedAt: 1,
    lastUsedAt: null, ssh: { target: 'dev@example.test', authMode: 'password', passwordSecretRef: ref } });
  const currentValue = state === 'rotated' ? 'rotated-private-fixture' : value;
  let settingsVersion = 7;
  let sourceRaw: Readonly<Record<string, unknown>> = { remoteHostsV1: [{ ...host,
    ssh: { target: host.ssh.target, authMode: 'password', passwordEnc: { _isSecretValue: true, value: currentValue } } }], preferredLanguage: 'en' };
  const credentials = { token: `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`, encryption: null };
  let publishedReferenceSettings = false;
  const context = await runWithServerHttpBaseUrl('https://captured-home.test', () => createInvocationSavedSecretOperationContextV1({
    credentials, serverHttpBaseUrl: 'https://captured-home.test', isCurrent: async (): Promise<boolean> => {
      const snapshot = context.readSnapshot();
      if (state === 'unrelated-reference-publication' && !publishedReferenceSettings && snapshot?.savedSecretResources?.length) {
        publishedReferenceSettings = true;
        await context.replaceAccountSettings({ ...snapshot, settingsVersion: snapshot.settingsVersion + 1,
          settings: accountSettingsParse({ preferredLanguage: 'fr' }), rawSettings: { preferredLanguage: 'fr' } });
      }
      return true;
    },
    snapshot: { source: 'network', settings: accountSettingsParse({}), rawSettings: {}, settingsVersion: 7,
      loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials) },
  }));
  let recorded: AccountSettingsStoredContentEnvelope = { t: 'plain', v: { remoteHostsV1: [{ ...host,
    ssh: { target: host.ssh.target, authMode: 'password', passwordEnc: { _isSecretValue: true, value } } }], preferredLanguage: 'de' } };
  const resource = SavedSecretResourceMaterialV1Schema.parse({ resourceId, encryptionMode: 'plain', recipientEnvelope: null,
    storedContent: { t: 'plain', v: { v: 1, name: 'SSH password', kind: 'password', value: currentValue } },
    entry: { ref, source: 'shared_resource', relationship: 'owner', name: 'SSH password', kind: 'password',
      encryptionMode: 'plain', ownerAccountId: accountId, revision: 3, materialStatus: 'ready',
      capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } } });
  // Captured Home HTTP is the sole substituted boundary; catalog admission, materialization and History stay real.
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => {
    expect(new URL(String(input)).origin).toBe('https://captured-home.test');
    return Response.json(FeaturesResponseSchema.parse({ features: { teams: { enabled: true } }, capabilities: {} }));
  }));
  vi.spyOn(axios, 'get').mockImplementation(async input => {
    const url = new URL(String(input));
    expect(url.origin).toBe('https://captured-home.test');
    const path = url.pathname;
    if (path.endsWith('/currentness')) return { status: 200, data: { mode: 'plain', version: 1,
      settingsVersion, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
    if (path.endsWith('/profiles/transfer')) return { status: 200, data: { status: 'absent' } };
    if (path === '/v1/account/saved-secrets/resources/materials') return { status: 200, data: { resources: [resource] } };
    if (path === '/v2/account/settings') return { status: 200, data: { version: settingsVersion, content: { t: 'plain', v: sourceRaw } } };
    if (path.endsWith('/entity-rows/remote-hosts')) return { status: 200, data: { status: 'present', revision: 2,
      content: { t: 'plain', v: { v: 1, hosts: [host] } } } };
    if (path === '/v2/account/settings/history') {
      if (state === 'unrelated-publication') {
        const snapshot = context.readSnapshot()!;
        await context.replaceAccountSettings({ ...snapshot, settingsVersion: snapshot.settingsVersion + 1,
          settings: accountSettingsParse({ ...snapshot.rawSettings, preferredLanguage: 'fr' }),
          rawSettings: { ...snapshot.rawSettings, preferredLanguage: 'fr' } });
      }
      return { status: 200, data: { snapshots: [{ version: 4,
        createdAt: '2026-01-01T00:00:00.000Z', contentKind: 'plain', byteLength: JSON.stringify(recorded).length }] } };
    }
    if (path === '/v2/account/settings/history/4') return { status: 200, data: { version: 4,
      createdAt: '2026-01-01T00:00:00.000Z', content: recorded } };
    return { status: 404, data: {} };
  });
  const mutations: ReturnType<typeof AccountSettingsV2HistoryMutationRequestSchema.parse>[] = [];
  const hostWrites: ReturnType<typeof RemoteHostCatalogRowMutationV1Schema.parse>[] = [];
  vi.spyOn(axios, 'post').mockImplementation(async (input, body) => {
    if (String(input) === 'https://captured-home.test/v1/account/entity-rows/remote-hosts') {
      const mutation = RemoteHostCatalogRowMutationV1Schema.parse(body && typeof body === 'object' && 'mutation' in body ? body.mutation : null);
      hostWrites.push(mutation);
      return { status: 200, data: { status: 'updated', revision: 3, cursor: 1 } };
    }
    if (String(input) === 'https://captured-home.test/v2/account/settings') {
      const mutation = AccountSettingsV2UpdateRequestSchema.parse(body);
      expect(mutation.expectedVersion).toBe(7);
      expect(mutation.content).toEqual({ t: 'plain', v: { preferredLanguage: 'en' } });
      if (mutation.content?.t !== 'plain') throw new Error('Expected Plain source cleanup');
      sourceRaw = mutation.content.v; settingsVersion = 8;
      return { status: 200, data: { success: true, version: settingsVersion } };
    }
    expect(String(input)).toBe('https://captured-home.test/v2/account/settings/history/4/mutate');
    const mutation = AccountSettingsV2HistoryMutationRequestSchema.parse(body);
    expect(mutation.expectedSettingsVersion).toBe(8);
    if (mutation.operation.kind !== 'normalize') throw new Error('Expected History normalization');
    mutations.push(mutation); recorded = mutation.operation.content!;
    return { status: 200, data: { status: 'applied' } };
  });
  const store = createCliRemoteHostStoreForOperation({ operationContext: context });
  const result = await store.readCatalog();
  expect(sourceRaw).toEqual({ preferredLanguage: 'en' });
  expect(result).toMatchObject({ status: 'ready', revision: 2 });
  expect(result.status === 'ready' ? result.cleanup : null).toBe(state === 'rotated' ? 'pending' : undefined);
  expect(mutations).toHaveLength(state === 'rotated' ? 0 : 1);
  if (state !== 'rotated') {
    expect(mutations[0]!.operation).toMatchObject({ savedSecretTransfers: [{ source, resourceId, expectedRevision: 3 }] });
    expect(recorded).toEqual({ t: 'plain', v: { preferredLanguage: 'de' } });
    if (state === 'unrelated-reference-publication') expect(publishedReferenceSettings).toBe(true);
  } else {
    expect(recorded.t === 'plain' && recorded.v.remoteHostsV1).toBeTruthy();
    expect(await store.saveHost({ host: { ...host, name: 'Edited while history is pending' }, expectedRevision: 2 }))
      .toEqual({ status: 'updated', hostId: host.id, revision: 3 });
    expect(hostWrites[0]).toMatchObject({ expectedRevision: 2, referencedSavedSecretRevisions: [{ resourceId, revision: 3 }] });
    expect(await store.saveHost({ host, expectedRevision: 1 })).toEqual({ status: 'conflict', revision: 2 });
    expect(await store.saveHost({ host: { ...host, ssh: { ...host.ssh, passwordSecretRef: ref + '-missing' } }, expectedRevision: 2 }))
      .toMatchObject({ status: 'unavailable' });
    expect(await store.removeHost({ hostId: host.id, expectedRevision: 2 })).toEqual({ status: 'updated', hostId: host.id, revision: 3 });
    expect(hostWrites).toHaveLength(2);
    expect(hostWrites[1]).toMatchObject({ expectedRevision: 2, referencedSavedSecretRevisions: [], content: { t: 'plain', v: { v: 1, hosts: [] } } });
    expect(mutations).toEqual([]);
    expect(recorded.t === 'plain' && recorded.v.remoteHostsV1).toBeTruthy();
    vi.mocked(axios.get).mockClear();
    expect(await store.readCatalog()).toMatchObject({ status: 'ready' });
    expect(vi.mocked(axios.get).mock.calls.some(([url]) => new URL(String(url)).pathname.startsWith('/v2/account/settings/history'))).toBe(false);
  }
});

it('updates a host when unrelated Settings publish during reference authority observation', async () => {
  const accountId = 'remote-reference-publication';
  const credentials = { token: `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`, encryption: null };
  const resourceId = 'host-credential';
  const ref = formatSharedSavedSecretRefV1(resourceId);
  const host = RemoteHostRecordV1Schema.parse({ id: 'host', name: 'Host', createdAt: 1, updatedAt: 1,
    lastUsedAt: null,
    ssh: { target: 'dev@example.test', authMode: 'password', passwordSecretRef: ref } });
  let published = false;
  const context = runWithServerHttpBaseUrl('https://reference-publication.test', () => createInvocationSavedSecretOperationContextV1({
    credentials, serverHttpBaseUrl: 'https://reference-publication.test',
    snapshot: { source: 'network', settings: accountSettingsParse({}), rawSettings: {}, settingsVersion: 7,
      loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials) },
    isCurrent: async (): Promise<boolean> => {
      const snapshot = context.readSnapshot();
      if (!published && snapshot?.savedSecretResources?.length) {
        published = true;
        await context.replaceAccountSettings({ ...snapshot, settingsVersion: 8,
          settings: accountSettingsParse({ preferredLanguage: 'fr' }), rawSettings: { preferredLanguage: 'fr' } });
      }
      return true;
    },
  }));
  vi.spyOn(axios, 'get').mockImplementation(async input => {
    const path = new URL(String(input)).pathname;
    if (path.endsWith('/currentness')) return { status: 200, data: { mode: 'plain', version: 1,
      settingsVersion: 7, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
    if (path.endsWith('/entity-rows/remote-hosts')) return { status: 200, data: { status: 'present', revision: 2,
      content: { t: 'plain', v: { v: 1, hosts: [host] } } } };
    if (path.endsWith('/saved-secrets/resources/materials')) return { status: 200, data: { resources: [{ resourceId,
      encryptionMode: 'plain', recipientEnvelope: null,
      storedContent: { t: 'plain', v: { v: 1, name: 'Credential', kind: 'password', value: 'fixture-credential' } },
      entry: { ref, source: 'shared_resource', relationship: 'owner', name: 'Credential', kind: 'password',
        ownerAccountId: accountId, revision: 3, materialStatus: 'ready',
        capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } } }] } };
    throw new Error(`Unexpected reference authority boundary: ${path}`);
  });
  const writes: ReturnType<typeof RemoteHostCatalogRowMutationV1Schema.parse>[] = [];
  vi.spyOn(axios, 'post').mockImplementation(async (_input, body) => {
    writes.push(RemoteHostCatalogRowMutationV1Schema.parse(body && typeof body === 'object' && 'mutation' in body ? body.mutation : null));
    return { status: 200, data: { status: 'updated', revision: 3, cursor: 1 } };
  });
  await expect(createCliRemoteHostStoreForOperation({ operationContext: context }).saveHost({ host, expectedRevision: 2 }))
    .resolves.toEqual({ status: 'updated', hostId: host.id, revision: 3 });
  expect(published).toBe(true);
  expect(writes).toMatchObject([{ referencedSavedSecretRevisions: [{ resourceId, revision: 3 }] }]);
});

it('reads and updates only the issued Home while preserving neighboring hosts and exact catalog CAS', async () => {
  const credentials = { token: 'captured-remote-hosts', encryption: null };
  const host = RemoteHostRecordV1Schema.parse({ id: 'Host/A', name: 'Development', createdAt: 1, updatedAt: 2,
    lastUsedAt: null, ssh: { target: 'user@private.example', authMode: 'agent' } });
  const neighbor = { ...host, id: 'neighbor', name: 'Neighbor' };
  let delayHistory = false;
  let releaseHistory!: () => void;
  const historyReady = new Promise<void>(resolve => { releaseHistory = resolve; });
  const context = await runWithServerHttpBaseUrl('https://captured-home.test', () => createInvocationSavedSecretOperationContextV1({
    credentials, serverHttpBaseUrl: 'https://captured-home.test', isCurrent: async () => true,
    snapshot: { source: 'network', settings: accountSettingsParse({}), rawSettings: {}, settingsVersion: 7,
      loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials) },
  }));
  setActiveAccountSettingsSnapshot({ source: 'network', settings: accountSettingsParse({}), settingsVersion: 20,
    loadedAtMs: 2, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey({ token: 'ambient-other-account', encryption: null }) });
  // HTTP is the only substituted boundary; source loading, Account custody and sealing stay real.
  vi.spyOn(axios, 'get').mockImplementation(async input => {
    const url = new URL(String(input));
    expect(url.origin).toBe('https://captured-home.test');
    if (url.pathname.endsWith('/currentness')) return { status: 200, data: {
      mode: 'plain', version: 1, settingsVersion: 7, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
    if (url.pathname.endsWith('/profiles/transfer')) return { status: 200, data: { status: 'absent' } };
    if (url.pathname === '/v2/account/settings/history') {
      if (delayHistory) await historyReady;
      return { status: 200, data: { snapshots: [] } };
    }
    if (url.pathname === '/v2/account/settings') return { status: 200, data: { version: 7, content: { t: 'plain', v: {} } } };
    if (url.pathname.endsWith('/entity-rows/remote-hosts')) return { status: 200, data: {
      status: 'present', revision: 4, content: { t: 'plain', v: { v: 1, hosts: [host, neighbor] } } } };
    return { status: 404, data: {} };
  });
  const writes: unknown[] = [];
  vi.spyOn(axios, 'post').mockImplementation(async (input, body) => {
    expect(new URL(String(input)).origin).toBe('https://captured-home.test');
    const packet = body && typeof body === 'object' && 'mutation' in body ? body.mutation : null;
    const mutation = RemoteHostCatalogRowMutationV1Schema.parse(packet);
    writes.push(mutation);
    expect(mutation.expectedRevision).toBe(4);
    expect(mutation.content).toEqual({ t: 'plain', v: { v: 1, hosts: [{ ...host, name: 'Renamed' }, neighbor] } });
    return { status: 200, data: { status: 'updated', revision: 5, cursor: 5 } };
  });
  const store = createCliRemoteHostStoreForOperation({ operationContext: context });
  expect(await store.readCatalog()).toMatchObject({ status: 'ready', revision: 4, hosts: [host, neighbor] });
  expect(await store.saveHost({ host: { ...host, name: 'Renamed' }, expectedRevision: 3 })).toEqual({ status: 'conflict', revision: 4 });
  expect(writes).toEqual([]);
  delayHistory = true;
  const execute = createCliRemoteHostActionExecuteV1({ credentials, serverId: 'issued-home',
    serverHttpBaseUrl: 'https://captured-home.test', operationContext: context });
  let listed: Awaited<ReturnType<typeof execute>> | undefined;
  const listing = execute({ actionId: 'remote_hosts.list', input: {} }, {}).then(result => { listed = result; });
  let saving: ReturnType<typeof store.saveHost> | undefined;
  try {
    await vi.waitFor(() => { expect(listed).toMatchObject({ ok: true, result: {
      status: 'listed', hosts: [host, neighbor], revision: 4, complete: true,
    } }); });
    saving = store.saveHost({ host: { ...host, name: 'Renamed' }, expectedRevision: 4 });
    await vi.waitFor(() => { expect(writes).toHaveLength(1); });
    expect(await saving).toEqual({ status: 'updated', hostId: host.id, revision: 5 });
  } finally { releaseHistory(); await listing; await saving; }
  expect(writes).toHaveLength(1);
});

it('refuses blank and padded host IDs and applies CLI host mutations after one revision read each', async () => {
  const credentials = { token: 'captured-save-remote-hosts', encryption: null };
  const host = RemoteHostRecordV1Schema.parse({ id: 'Build/Host', name: 'Development', createdAt: 1, updatedAt: 2,
    lastUsedAt: null, ssh: { target: 'user@dev.example', authMode: 'agent' } });
  const neighbor = { ...host, id: 'Other/Host', name: 'Neighbor' };
  let revision = 4;
  let catalogReads = 0;
  let content: ReturnType<typeof RemoteHostCatalogRowMutationV1Schema.parse>['content'] = { t: 'plain', v: { v: 1, hosts: [neighbor] } };
  const serverHttpBaseUrl = 'https://captured-home.test';
  const operationContext = await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => createInvocationSavedSecretOperationContextV1({
    credentials, serverHttpBaseUrl, isCurrent: async () => true,
    snapshot: { source: 'network', settings: accountSettingsParse({}), rawSettings: {}, settingsVersion: 7,
      loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials) },
  }));
  // Substitute HTTP only. The CLI Action, catalog reader and mutation all run normally.
  vi.spyOn(axios, 'get').mockImplementation(async input => {
    const path = new URL(String(input)).pathname;
    if (path.endsWith('/currentness')) return { status: 200, data: { mode: 'plain', version: 1,
      settingsVersion: 7, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
    if (path === '/v1/account/entity-rows/remote-hosts') {
      catalogReads += 1;
      return { status: 200, data: { status: 'present', revision, content } };
    }
    throw new Error(`Unexpected catalog read: ${path}`);
  });
  let writes = 0;
  vi.spyOn(axios, 'post').mockImplementation(async (input, body) => {
    expect(new URL(String(input)).pathname).toBe('/v1/account/entity-rows/remote-hosts');
    const mutation = RemoteHostCatalogRowMutationV1Schema.parse(body && typeof body === 'object' && 'mutation' in body ? body.mutation : null);
    expect(mutation.expectedRevision).toBe(revision);
    content = mutation.content;
    revision += 1;
    writes += 1;
    return { status: 200, data: { status: 'updated', revision, cursor: revision } };
  });
  const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(),
    remoteHostActionExecute: createCliRemoteHostActionExecuteV1({ credentials, serverId: 'issued-home',
      serverHttpBaseUrl, operationContext }) });
  const caller = { surface: 'cli', authority: 'present_user', bypassApprovals: true } as const;

  expect(await executor.execute('remote_hosts.save', { host, expectedRevision: 4 }, caller))
    .toMatchObject({ ok: true, result: { status: 'updated', hostId: host.id, revision: 5 } });
  for (const id of [` ${host.id} `, '   ', '']) {
    expect.soft(await executor.execute('remote_hosts.save', { host: { ...host, id, name: 'Wrong host' }, expectedRevision: revision }, caller))
      .toMatchObject({ ok: false, errorCode: 'invalid_parameters', details: { issues: [{ path: ['host', 'id'] }] } });
  }
  expect(writes).toBe(1);
  expect(await executor.execute('remote_hosts.read', { hostId: host.id }, caller))
    .toMatchObject({ ok: true, result: { status: 'present', host, revision: 5 } });
  catalogReads = 0;
  expect(await executor.execute('remote_hosts.credential.change', {
    hostId: host.id, expectedRevision: 5, credential: { kind: 'keyfile' },
  }, caller)).toMatchObject({ ok: true, result: { status: 'updated', hostId: host.id, revision: 6 } });
  expect.soft(catalogReads).toBe(1);
  const updated = { id: host.id, name: host.name, ssh: { target: host.ssh.target, authMode: 'keyfile' } };
  expect(content).toMatchObject({ t: 'plain', v: { hosts: [neighbor, updated] } });

  catalogReads = 0;
  expect(await executor.execute('remote_hosts.duplicate', {
    hostId: host.id, expectedRevision: 5, newHostId: 'stale-copy', name: 'Stale copy',
  }, caller)).toMatchObject({ ok: true, result: { status: 'conflict', revision: 6 } });
  expect(catalogReads).toBe(1);
  expect(writes).toBe(2);

  catalogReads = 0;
  expect(await executor.execute('remote_hosts.duplicate', {
    hostId: host.id, expectedRevision: 6, newHostId: 'copy', name: 'Development copy',
  }, caller)).toMatchObject({ ok: true, result: { status: 'updated', hostId: 'copy', revision: 7 } });
  expect.soft(catalogReads).toBe(1);
  expect(content).toMatchObject({ t: 'plain', v: { hosts: [neighbor, updated,
    { ...updated, id: 'copy', name: 'Development copy' }] } });

  catalogReads = 0;
  expect(await executor.execute('remote_hosts.delete', { hostId: host.id, expectedRevision: 7 }, caller))
    .toMatchObject({ ok: true, result: { status: 'updated', hostId: host.id, revision: 8 } });
  expect.soft(catalogReads).toBe(1);
  expect(await executor.execute('remote_hosts.read', { hostId: host.id }, caller))
    .toMatchObject({ ok: true, result: { status: 'unavailable', reason: 'remote_host_not_found' } });
  expect(await executor.execute('remote_hosts.read', { hostId: neighbor.id }, caller))
    .toMatchObject({ ok: true, result: { status: 'present', host: neighbor, revision: 8 } });
});

it('does not replay a dispatched mutation after its response is lost', async () => {
  const credentials = { token: 'captured-unknown-remote-hosts', encryption: null };
  const host = RemoteHostRecordV1Schema.parse({ id: 'host', name: 'Development', createdAt: 1, updatedAt: 2,
    lastUsedAt: null, ssh: { target: 'user@private.example', authMode: 'agent' } });
  const context = await runWithServerHttpBaseUrl('https://captured-home.test', () => createInvocationSavedSecretOperationContextV1({
    credentials, serverHttpBaseUrl: 'https://captured-home.test', isCurrent: async () => true,
    snapshot: { source: 'network', settings: accountSettingsParse({}), rawSettings: {}, settingsVersion: 7,
      loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials) },
  }));
  vi.spyOn(axios, 'get').mockImplementation(async input => {
    const path = new URL(String(input)).pathname;
    if (path.endsWith('/currentness')) return { status: 200, data: { mode: 'plain', version: 1,
      settingsVersion: 7, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
    if (path.endsWith('/profiles/transfer')) return { status: 200, data: { status: 'absent' } };
    if (path === '/v2/account/settings/history') return { status: 200, data: { snapshots: [] } };
    if (path === '/v2/account/settings') return { status: 200, data: { version: 7, content: { t: 'plain', v: {} } } };
    if (path.endsWith('/entity-rows/remote-hosts')) return { status: 200, data: { status: 'present', revision: 4, content: { t: 'plain', v: { v: 1, hosts: [host] } } } };
    return { status: 404, data: {} };
  });
  let writes = 0;
  vi.spyOn(axios, 'post').mockImplementation(async () => { writes++; throw new Error('connection lost after dispatch'); });
  const store = createCliRemoteHostStoreForOperation({ operationContext: context });
  expect(await store.removeHost({ hostId: host.id, expectedRevision: 4 })).toEqual({ status: 'outcome_unknown' });
  expect(writes).toBe(1);
});
