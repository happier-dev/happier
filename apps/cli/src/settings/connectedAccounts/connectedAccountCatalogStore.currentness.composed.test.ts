import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, expect, it, vi } from 'vitest';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import type { AccountEncryptionCurrentnessResponse } from '@happier-dev/protocol/account/encryptionMode';
import { createAccountScopedCryptoMaterialSnapshotV1 } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { ConnectedAccountCatalogRowReadResponseV1Schema, emptyConnectedAccountCatalogRecordV1, sealConnectedAccountCatalogContentV1, type ConnectedAccountCatalogRecordV1 } from '@happier-dev/protocol/connect/connectedAccountConfigurationRowsV1';
import { acquireRequesterAccountEncryptionCurrentness } from '@/api/client/accountEncryptionCurrentnessObservation';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { getActiveAccountSettingsSnapshot, resetActiveAccountSettingsSnapshotForTests, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { createCliConnectedAccountCatalogStore } from './connectedAccountCatalogStore';
import { readActiveConnectedAccountCatalog } from './hydrateConnectedAccountCatalog';

afterEach(() => { vi.restoreAllMocks(); resetActiveAccountSettingsSnapshotForTests(); });

it.each([
  'daemon', 'requester',
] as const)('reobserves current purpose authority without reading Settings (%s)', async custody => {
  const credentials = { token: `header.${Buffer.from(JSON.stringify({ sub: 'purpose-current' })).toString('base64url')}.signature`, encryption: null };
  const record = emptyConnectedAccountCatalogRecordV1('purposes');
  const row = ConnectedAccountCatalogRowReadResponseV1Schema.parse({ status: 'present', revision: 2,
    content: sealConnectedAccountCatalogContentV1({ writePolicy: admitAccountWritePolicy({ mode: 'plain' }), mode: 'plain', material: null, record }) });
  const requests: string[] = [];
  let boundaryError: unknown;
  const server = createServer(async (request, response) => {
    const path = request.url;
    requests.push(`${request.method} ${path}`);
    response.setHeader('Content-Type', 'application/json');
    try {
      if (path === '/v1/account/encryption/currentness') {
        response.end(JSON.stringify({ mode: 'plain', version: 1, settingsVersion: 7,
          signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 }));
      } else if (path === '/v1/account/entity-rows/connected-accounts/purposes' && request.method === 'GET') {
        response.end(JSON.stringify(row));
      } else {
        // Source cleanup failure must not undo acknowledged initialization.
        response.statusCode = request.method === 'POST' ? 503 : 404;
        response.end(JSON.stringify({ error: 'unavailable' }));
      }
    } catch (error) {
      boundaryError = error;
      response.statusCode = 500;
      response.end(JSON.stringify({ error: 'invalid-fixture-request' }));
    }
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    await runWithServerHttpBaseUrl(base, async () => {
      const snapshot = { source: 'network' as const, settings: accountSettingsParse({}), rawSettings: {}, settingsVersion: 7,
        loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials),
        connectedPurposeCatalog: { status: 'ready' as const, revision: 1, record } };
      // Requester custody is admitted at its real boundary; the final Account
      // mode proof still comes from HTTP. Its snapshot must override the daemon.
      const operationContext = custody === 'requester' ? createInvocationSavedSecretOperationContextV1({
        credentials, snapshot, serverHttpBaseUrl: base, isCurrent: async () => true,
      }) : undefined;
      setActiveAccountSettingsSnapshot(operationContext ? { ...snapshot, scopeKey: 'foreign-daemon',
        connectedPurposeCatalog: undefined } : snapshot);
      const daemonSnapshot = getActiveAccountSettingsSnapshot();
      // Concurrent readers can observe the owner's temporary loading facet;
      // that withdrawal is not evidence that the durable destination vanished.
      const catalogs = await Promise.all(Array.from({ length: 5 }, () =>
        readActiveConnectedAccountCatalog({ credentials, key: 'purposes', operationContext })));
      const catalog = catalogs[0];
      expect(catalog, JSON.stringify({ catalog, requests, boundaryError })).toMatchObject({ status: 'ready', revision: 2 });
      expect(boundaryError).toBeUndefined();
      expect((operationContext ? operationContext.readSnapshot() : getActiveAccountSettingsSnapshot())?.connectedPurposeCatalog)
        .toMatchObject({ status: 'ready', revision: 2 });
      if (operationContext) expect(getActiveAccountSettingsSnapshot()).toBe(daemonSnapshot);
      expect(requests.filter(path => path !== 'GET /v1/account/entity-rows/connected-accounts/purposes'
        && path !== 'GET /v1/account/encryption/currentness')).toEqual([]);
    });
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});

it.each([502, 503, 504])('preserves a %i gateway response during purpose admission', async status => {
  const credentials = { token: 'purpose-gateway-account', encryption: null };
  const server = createServer((request, response) => {
    if (request.url === '/v1/account/encryption/currentness') {
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({ mode: 'plain', version: 1, settingsVersion: 7,
        signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 }));
    } else {
      response.statusCode = status;
      response.end('Gateway unavailable');
    }
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    await runWithServerHttpBaseUrl(base, async () => {
      setActiveAccountSettingsSnapshot({ source: 'network', scopeKey: resolveAccountSettingsScopeKey(credentials),
        settings: accountSettingsParse({}), rawSettings: {}, settingsVersion: 7, loadedAtMs: 1, settingsSecretsReadKeys: [] });
      await expect(createCliConnectedAccountCatalogStore({ credentials }).readAdmittedCatalog('purposes'))
        .rejects.toMatchObject({ response: { status } });
    });
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});

it('receives the purpose row while Home is still answering the opening mode question', async () => {
  const openingMode = deferred();
  const rowDelivery = deferred();
  const requests: string[] = [];
  const modePath = '/v1/account/encryption/currentness';
  const purposePath = '/v1/account/entity-rows/connected-accounts/purposes';
  let modeReads = 0;
  let revoked = false;
  const credentials = { token: 'purpose-opening-account', encryption: null };
  const server = createServer(async (request, response) => {
    const path = request.url ?? '';
    requests.push(path);
    response.setHeader('content-type', 'application/json');
    if (path === modePath) {
      if (++modeReads === 1) await openingMode.promise;
      response.statusCode = revoked && modeReads > 1 ? 401 : 200;
      response.end(JSON.stringify(response.statusCode === 401 ? { error: 'unauthorized' }
        : { mode: 'plain', version: 1, settingsVersion: 7, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 }));
    } else if (path === purposePath) {
      await rowDelivery.promise;
      response.end(JSON.stringify({ status: 'present', revision: 3,
        content: { t: 'plain', v: emptyConnectedAccountCatalogRecordV1('purposes') } }));
    } else {
      response.statusCode = 404;
      response.end(JSON.stringify({ error: 'unknown_route' }));
    }
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    await runWithServerHttpBaseUrl(base, async () => {
      setActiveAccountSettingsSnapshot({ source: 'network', scopeKey: resolveAccountSettingsScopeKey(credentials),
        settings: accountSettingsParse({}), rawSettings: {}, settingsVersion: 7, loadedAtMs: 1, settingsSecretsReadKeys: [] });
      const read = createCliConnectedAccountCatalogStore({ credentials }).readAdmittedCatalog('purposes');
      const settled = read.then(value => ({ value }), error => ({ error }));
      try {
        await vi.waitFor(() => expect(requests.slice().sort()).toEqual([modePath, purposePath]));
        openingMode.resolve();
        revoked = true;
        rowDelivery.resolve();
        expect(await settled).toMatchObject({ error: { code: 'account_encryption_currentness_unavailable' } });
        expect(requests.slice(2)).toEqual([modePath]);
      } finally {
        openingMode.resolve();
        rowDelivery.resolve();
        await settled;
      }
    });
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

async function catalogAuthorityFixture() {
  const channel = await createRequesterCurrentnessSocketHarness();
  const accountId = 'catalog-authority-account';
  const secret = new Uint8Array(32).fill(7);
  const credentials = { token: `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`,
    encryption: { type: 'legacy' as const, secret } };
  const material = credentials.encryption;
  const fingerprint = convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(
    createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee', material }).contentPublicKeyFingerprint);
  let currentness: AccountEncryptionCurrentnessResponse = { mode: 'e2ee', version: 1,
    signingKeyFingerprint: 'signing-current', contentKeyFingerprint: fingerprint, updatedAt: 1 };
  const record: ConnectedAccountCatalogRecordV1 = { key: 'configurations', value: { v: 1, entries: [{
    service: { pluginId: 'happier.connected-account.test', localId: 'api' }, modeId: 'api-key', revision: 'configured',
    values: { endpoint: 'https://private.example.test' }, secretRefs: {},
  }] } };
  const row = { status: 'present', revision: 4, content: sealConnectedAccountCatalogContentV1({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), mode: 'e2ee', material, record }) };
  let revoked = false;
  let reads = 0;
  let holdRow = false;
  const rowRequested = deferred();
  const releaseRow = deferred();
  const server = createServer(async (request, response) => {
    response.setHeader('Content-Type', 'application/json');
    if (request.url === '/v1/account/encryption/currentness') {
      reads++;
      response.statusCode = revoked ? 401 : 200;
      response.end(JSON.stringify(revoked ? { error: 'unauthorized' } : currentness));
    } else if (request.url === '/v1/account/entity-rows/connected-accounts/configurations') {
      if (holdRow) { rowRequested.resolve(); await releaseRow.promise; }
      response.end(JSON.stringify(row));
    } else { response.statusCode = 404; response.end(JSON.stringify({ error: 'unsupported' })); }
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const holder = acquireRequesterAccountEncryptionCurrentness({ accountId, token: credentials.token, serverBaseUrl: base });
  const store = runWithServerHttpBaseUrl(base, () => {
    setActiveAccountSettingsSnapshot({ source: 'network', scopeKey: resolveAccountSettingsScopeKey(credentials),
      settings: accountSettingsParse({}), rawSettings: {}, settingsVersion: 7, loadedAtMs: 1, settingsSecretsReadKeys: [] });
    return createCliConnectedAccountCatalogStore({ credentials });
  });
  return {
    store, record, channel, rowRequested, releaseRow,
    /** The Home pushes a changed mode, and ends the connection of a revoked sign-in. */
    deliver: (change: 'mode' | 'epoch') => change === 'mode' ? channel.push(accountId, currentness) : channel.disconnect(),
    warm: () => holder.read(),
    reads: () => reads,
    holdRow: () => { holdRow = true; },
    change(change: 'mode' | 'epoch') {
      if (change === 'epoch') revoked = true;
      else currentness = { mode: 'plain', version: 2, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 2 };
    },
    async close() {
      releaseRow.resolve();
      await holder.dispose();
      await channel.close();
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    },
  };
}

it('opens each catalog under the Account mode it holds, without asking the Home for it again', async () => {
  const f = await catalogAuthorityFixture();
  try {
    await f.warm();
    for (let read = 0; read < 2; read++) {
      await expect(f.store.readAdmittedCatalog('configurations')).resolves.toMatchObject({ status: 'ready', record: f.record });
    }
    // Only the warm-up.
    expect(f.reads()).toBe(1);
  } finally { await f.close(); }
});

it.each([
  ['mode', false], ['epoch', false], ['mode', true], ['epoch', true],
] as const)('notices a committed %s at the next read, and at once when the connection is lost (lost=%s)', async (change, lost) => {
  const f = await catalogAuthorityFixture();
  try {
    await f.warm();
    f.holdRow();
    const read = f.store.readAdmittedCatalog('configurations');
    const settled = read.then(value => ({ value }), error => ({ error }));
    await f.rowRequested.promise;
    f.change(change);
    if (lost) await f.channel.disconnect();
    else expect(f.channel.clients.every(client => client.connected)).toBe(true);
    f.releaseRow.resolve();
    const result = await settled;
    if (lost) {
      expect(result).toEqual({ value: { status: 'unavailable', reason: 'unreachable' } });
      return;
    }
    // The row was read and opened under the mode admitted when the read began.
    expect(result).toMatchObject({ value: { status: 'ready', record: f.record } });

    await f.deliver(change);
    // The next read passes the mode admission again: an encrypted Account the Home reports as plain is refused.
    await expect(f.store.readAdmittedCatalog('configurations')).rejects.toMatchObject(change === 'mode'
      ? { code: 'account_mode_downgrade_unverified', canTryAgain: false } : { code: 'account_encryption_currentness_unavailable' });
  } finally { await f.close(); }
});

it.each([
  ['mode', undefined], ['epoch', undefined], ['mode', false], ['epoch', false],
] as const)('refuses early ready publication after committed %s while the private response is held (maintainSource=%s)', async (change, maintainSource) => {
  const f = await catalogAuthorityFixture();
  try {
    await f.warm();
    f.holdRow();
    const published: unknown[] = [];
    const read = f.store.readCatalog('configurations', async catalog => { published.push(catalog); },
      maintainSource === false ? { maintainSource } : undefined);
    const settled = read.then(value => ({ value }), error => ({ error }));
    await f.rowRequested.promise;
    f.change(change);
    expect(f.channel.clients.every(client => client.connected)).toBe(true);
    f.releaseRow.resolve();
    expect(await settled).toHaveProperty('error');
    expect(published).toEqual([]);
  } finally { await f.close(); }
});
