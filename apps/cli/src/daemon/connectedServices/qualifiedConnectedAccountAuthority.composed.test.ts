import { admitAccountWritePolicy, createAccountScopedCryptoMaterialSnapshotV1 } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import nacl from 'tweetnacl';
import { afterEach, expect, it, vi } from 'vitest';
import { PluginConnectedAccountDescriptorContributionV2Schema } from '@happier-dev/protocol/connect/plugin-connected-account-authentication-v2';
import { HOST_CONNECTED_ACCOUNT_SERVICE_REF_V1 } from '@happier-dev/protocol/connect/qualified-connected-account-persistence';
import { openQualifiedConnectedAccountContentEnvelope, sealQualifiedConnectedAccountContentEnvelope } from '@happier-dev/protocol/connect/qualifiedConnectedAccountContentEnvelope';
import { StoredJsonContentEnvelopeSchema } from '@happier-dev/protocol/storage/storedJsonContentEnvelope';
import type { AccountEncryptionCurrentnessResponse } from '@happier-dev/protocol/account/encryptionMode';
import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { ConnectedServiceCredentialHttpClient } from '@/api/client/connectedServiceCredentialApi';
import { acquireRequesterAccountEncryptionCurrentness } from '@/api/client/accountEncryptionCurrentnessObservation';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import { createConnectedAccountAttemptTransactionApiBoundary } from '@/testkit/connectedAccountAttemptTransactionApi';
import type { ConnectedAccountAttemptTransactionScope } from '@/api/client/connectedAccountAttemptTransactionApi';
import { createConnectedAccountContributionRegistry } from '@/plugins/runtime/connectedAccounts/contributionRegistry';
import { createConnectedAccountHostRuntimeInvoker } from '@/plugins/runtime/connectedAccounts/runtimeInvoker';
import type { HostConnectedAccountReadContext } from '@/plugins/runtime/connectedAccounts/hostRuntime';
import { createPluginInvocationServiceBinding } from '@/plugins/runtime/invocation/services/factory';
import type { PluginReloadController } from '@/plugins/runtime/reload/controller';
import type { StoredCredentials } from '@/persistence';
import { createQualifiedConnectedAccountDaemonPersistence } from './qualifiedConnectedAccountDaemonPersistence';
import { createQualifiedConnectedAccountAttemptTransactionAdapters } from './qualifiedConnectedAccountAttemptTransactionAdapters';
import { createQualifiedConnectedAccountEstablishedRuntimeOwner } from './qualifiedConnectedAccountEstablishedRuntimeOwner';

afterEach(() => vi.restoreAllMocks());

async function authorityFixture(initialMode: 'plain' | 'e2ee' = 'plain') {
  const channel = await createRequesterCurrentnessSocketHarness();
  const accountId = 'qualified-authority-account';
  const machineKey = new Uint8Array(32).fill(17);
  const publicKey = nacl.box.keyPair.fromSecretKey(machineKey).publicKey;
  const material = { type: 'dataKey' as const, machineKey };
  const credentials: StoredCredentials = { token: `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`,
    encryption: initialMode === 'plain' ? null : { ...material, publicKey } };
  const account = { service: HOST_CONNECTED_ACCOUNT_SERVICE_REF_V1, accountId: 'connected-1' };
  const contentKeyFingerprint = convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(
    createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee', material, dataKeyPublicKey: publicKey }).contentPublicKeyFingerprint);
  const initialCurrentness: AccountEncryptionCurrentnessResponse = { mode: initialMode, version: 1, updatedAt: 1,
    signingKeyFingerprint: initialMode === 'plain' ? null : 'current-signing', contentKeyFingerprint: initialMode === 'plain' ? null : contentKeyFingerprint };
  let currentness = initialCurrentness;
  let currentnessReads = 0;
  const mutations: string[] = [];
  const credential = { ref: account, authenticationModeId: 'token', revisionSemantics: 'revisioned',
    credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS', configurationRevision: null,
    content: initialMode === 'plain'
      ? sealQualifiedConnectedAccountContentEnvelope({ kind: 'credential', accountMode: 'plain',
        payload: { v: 1, values: { token: 'private-token' } }, randomBytes: length => new Uint8Array(length) })
      : sealQualifiedConnectedAccountContentEnvelope({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), kind: 'credential', accountMode: 'e2ee', material,
        payload: { v: 1, values: { token: 'private-token' } }, randomBytes: length => new Uint8Array(length) }), metadata: { scopes: [] } };
  const attempts = createConnectedAccountAttemptTransactionApiBoundary();
  const server = createServer(async (request, response) => {
    response.setHeader('Content-Type', 'application/json');
    const path = request.url?.split('?')[0];
    if (path === '/v1/account/encryption/currentness' || path === '/v1/account/encryption') {
      currentnessReads++;
      response.end(JSON.stringify(path === '/v1/account/encryption'
        ? { mode: currentness.mode, updatedAt: currentness.updatedAt } : currentness));
    } else if (request.method === 'GET' && path === '/v4/connect/qualified/credential') {
      response.end(JSON.stringify(credential));
    } else if (request.method === 'GET' && path === '/v4/connect/qualified/configuration') {
      response.statusCode = 404;
      response.end(JSON.stringify({ error: 'not-found' }));
    } else if (request.method === 'GET' && path?.startsWith('/v2/connect/connected-account-attempt-transactions/')) {
      const attemptId = decodeURIComponent(path.slice('/v2/connect/connected-account-attempt-transactions/'.length));
      const record = await attempts.read({ attemptId });
      if (!record) {
        response.statusCode = 404;
        response.end(JSON.stringify({ error: 'connected_account_attempt_transaction_not_found' }));
      } else response.end(JSON.stringify(record));
    } else if (request.method === 'POST' && path?.startsWith('/v2/connect/connected-account-attempt-transactions/')) {
      mutations.push(`${request.method} ${path}`);
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      const body: unknown = JSON.parse(Buffer.concat(chunks).toString());
      if (typeof body !== 'object' || body === null || !('content' in body) || !('scope' in body)) throw new Error('Invalid attempt body');
      const [kind, attemptId] = path.slice('/v2/connect/connected-account-attempt-transactions/'.length).split('/');
      if ((kind !== 'manual' && kind !== 'oauth' && kind !== 'device') || !attemptId) throw new Error('Invalid attempt identity');
      const expiresAtMs = 'expiresAtMs' in body ? body.expiresAtMs : undefined;
      if (expiresAtMs !== undefined && typeof expiresAtMs !== 'number') throw new Error('Invalid attempt expiry');
      // This HTTP fixture preserves scope emitted by the real typed writer; route validation is covered by its server harness.
      const scope = body.scope as ConnectedAccountAttemptTransactionScope;
      const record = await attempts.create({ kind, attemptId: decodeURIComponent(attemptId),
        content: StoredJsonContentEnvelopeSchema.parse(body.content), scope,
        ...(expiresAtMs === undefined ? {} : { expiresAtMs }) });
      response.end(JSON.stringify(record));
    } else if (request.method !== 'GET') {
      mutations.push(`${request.method} ${path}`);
      response.statusCode = 500;
      response.end(JSON.stringify({ error: 'unexpected-mutation' }));
    } else {
      response.statusCode = 404;
      response.end(JSON.stringify({ error: 'unsupported' }));
    }
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const holder = acquireRequesterAccountEncryptionCurrentness({ accountId, token: credentials.token, serverBaseUrl: base });
  const api = new ConnectedServiceCredentialHttpClient(credentials);
  const getAccountEncryptionMode: ConnectedServiceCredentialHttpClient['getAccountEncryptionMode'] = options => api.getAccountEncryptionMode(options);
  const persistence = createQualifiedConnectedAccountDaemonPersistence({ credentials, getAccountEncryptionMode,
    secrets: { admit: async () => {}, has: async () => false, read: async () => null } });
  const descriptor = PluginConnectedAccountDescriptorContributionV2Schema.parse({
    id: account.service.localId, title: 'Authority fixture', authentication: { defaultModeId: 'token', modes: [{
      id: 'token', kind: 'manual', outcomeReconciliation: 'none',
      fields: [{ id: 'token', title: 'Token', schema: { type: 'string' }, secret: true }],
    }] },
  });
  const runtime = { authentication: { modes: {} }, refresh: async () => ({ status: 'connected' as const }),
    revoke: async () => ({ status: 'remoteUnsupported' as const }), status: async () => ({ status: 'connected' as const }),
    materialize: async (_request: unknown, context: HostConnectedAccountReadContext) => ({ kind: 'environment' as const,
      env: { TOKEN: (await context.credentials.get('token')) ?? '' } }),
    quota: async () => { throw new Error('Source capture must not invoke provider quota work'); } };
  const contributions = createConnectedAccountContributionRegistry({ descriptors: [], activateOnDemand: async () => {},
    readRegistrations: () => [], readPluginOccurrenceId: () => null, readPluginSourceCustody: () => null,
    isPluginOccurrenceCurrent: () => false });
  contributions.registerHostConnectedAccountRuntime({ ref: account.service, descriptor, runtime });
  const contribution = contributions.describe(account.service);
  if (!contribution) throw new Error('Fixture host contribution missing');
  const runtimeLease = { owner: 'host' as const, ref: account.service, descriptor, runtime,
    occurrenceId: contribution.occurrenceId, sourceCustody: { kind: 'host' as const }, isCurrent: () => true };
  const invoker = createConnectedAccountHostRuntimeInvoker({ resolveRuntime: async () => runtimeLease,
    resolvePlugin: () => ({ version: '1.0.0', hostAccessRequests: [] }),
    resolveHostPolicy: () => ({ hostAccess: [], serviceBinding:
      createPluginInvocationServiceBinding('fixture', 'producer') }),
    // This host contribution calls no platform services; invocation and guards remain real.
    createServices: () => ({}) as PluginInvocationContext['services'], registerRawForRedaction() {}, });
  const registry = { connectedAccountContributions: contributions, resolveConnectedAccountRuntime: async () => runtimeLease,
    connectedAccountRuntimeInvoker: invoker };
  const owner = createQualifiedConnectedAccountEstablishedRuntimeOwner({ credentials,
    // The plugin loader is the external boundary; its real registry and invoker are consumed below.
    reloadController: { acquireRuntimeRegistry: async () => ({ registry, source: 'active', release: async () => {} }),
      isRuntimeRegistryCurrent: () => true } as unknown as Pick<PluginReloadController, 'acquireRuntimeRegistry' | 'isRuntimeRegistryCurrent'>,
    getAccountEncryptionMode: (signal, options) => api.getAccountEncryptionMode({ ...options, signal }),
    configuration: persistence.configuration });
  return { account, credentials, persistence, owner, getAccountEncryptionMode, channel, material,
    attemptContent: () => StoredJsonContentEnvelopeSchema.parse(attempts.records.get('attempt')?.content),
    run: <T>(operation: () => T) => runWithServerHttpBaseUrl(base, operation),
    reads: () => currentnessReads, mutations,
    async warm() {
      await holder.read();
      await runWithServerHttpBaseUrl(base, async () => {
        await expect(api.getAccountEncryptionMode()).resolves.toBe(initialMode);
        await expect(api.getAccountEncryptionMode()).resolves.toBe(initialMode);
      });
      expect(currentnessReads).toBe(1);
    },
    flip() {
      currentness = { mode: 'e2ee', version: 2, updatedAt: 2, signingKeyFingerprint: 'new-signing', contentKeyFingerprint: 'new-content' };
      expect(channel.clients.every(client => client.connected)).toBe(true);
    },
    recoverMode() {
      currentness = { ...initialCurrentness, version: 3, updatedAt: 3 };
    },
    async close() {
      contributions.dispose();
      await holder.dispose(); await channel.close(); server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    },
  };
}

it('refuses account configuration sealing with retired observed plain authority before CAS', async () => {
  const f = await authorityFixture();
  try {
    await f.warm(); f.flip();
    await expect(f.run(() => f.persistence.configuration.replace({ target: { kind: 'account', account: f.account, modeId: 'token' },
      expectedRevision: null, replacement: { values: { endpoint: 'https://private.example' }, secretRefs: {} },
      occurrenceId: 'fixture', sourceCustody: { kind: 'host' } }))).resolves.toMatchObject({ status: 'unavailable' });
    expect(f.mutations).toEqual([]);
    expect(f.reads()).toBe(2);
  } finally { await f.close(); }
});

it.each(['plain', 'e2ee'] as const)('freshly seals and reopens a durable attempt without polling initial reads (%s)', async mode => {
  const f = await authorityFixture(mode);
  try {
    await f.warm();
    const adapters = f.run(() => createQualifiedConnectedAccountAttemptTransactionAdapters({ credentials: f.credentials,
      getAccountEncryptionMode: f.getAccountEncryptionMode, getMachineId: () => 'machine' }));
    await f.run(() => adapters.oauth.create({ attemptId: 'attempt', service: f.account.service,
      callbackUrl: 'https://provider.example/callback', snapshot: { attemptId: 'attempt', createdAtMs: Date.now(),
        intent: 'connect', service: f.account.service, modeId: 'token', sourceCustody: { kind: 'host' }, phase: 'starting',
        expectedCredentialRevision: null, expectedCredentialConfigurationRevision: null, expectedConfigurationRevision: 'unconfigured',
        stagedCredentials: { token: 'private-token' } } }));
    const envelope = f.attemptContent();
    const opened = mode === 'plain'
      ? openQualifiedConnectedAccountContentEnvelope({ kind: 'attempt', accountMode: 'plain', envelope })
      : openQualifiedConnectedAccountContentEnvelope({ kind: 'attempt', accountMode: 'e2ee', material: f.material, envelope });
    expect(opened).toMatchObject({ snapshot: { stagedCredentials: { token: 'private-token' } } });
    if (mode === 'e2ee') expect(JSON.stringify(envelope)).not.toContain('private-token');
    await expect(f.run(() => adapters.oauth.read?.('attempt'))).resolves.toMatchObject({ snapshot: { stagedCredentials: { token: 'private-token' } } });
    // Exactly one mode acquisition at the actual seal; ordinary reopening borrows identity.
    expect(f.reads()).toBe(2);
  } finally { await f.close(); }
});

it('refuses credential settlement with retired observed plain authority before CAS', async () => {
  const f = await authorityFixture();
  try {
    await f.warm(); f.flip();
    await expect(f.run(() => f.persistence.attempts.settlement.settle({ intent: 'connect', service: f.account.service,
      accountId: f.account.accountId, authenticationModeId: 'token', expectedCredentialRevision: null,
      expectedCredentialConfigurationRevision: null, expectedConfigurationRevision: 'unconfigured',
      stagedCredentials: { token: 'private-token' }, sourceCustody: { kind: 'host' }, displayName: 'Account', scopes: [] }))).resolves.toEqual({
        status: 'conflict', code: 'connected_account_settlement_conflict',
      });
    expect(f.mutations).toEqual([]);
    expect(f.reads()).toBeGreaterThan(1);
  } finally { await f.close(); }
});

it('refuses durable attempt sealing with retired observed plain authority before storage', async () => {
  const f = await authorityFixture();
  try {
    await f.warm(); f.flip();
    const adapters = f.run(() => createQualifiedConnectedAccountAttemptTransactionAdapters({ credentials: f.credentials,
      getAccountEncryptionMode: f.getAccountEncryptionMode, getMachineId: () => 'machine' }));
    await expect(f.run(() => adapters.oauth.create({ attemptId: 'attempt', service: f.account.service,
      callbackUrl: 'https://provider.example/callback', snapshot: { attemptId: 'attempt', createdAtMs: Date.now(),
        intent: 'connect', service: f.account.service, modeId: 'token', sourceCustody: { kind: 'host' }, phase: 'starting',
        expectedCredentialRevision: null, expectedCredentialConfigurationRevision: null, expectedConfigurationRevision: 'unconfigured',
        stagedCredentials: { token: 'private-token' } } }))).rejects.toThrow();
    expect(f.mutations).toEqual([]);
    expect(f.reads()).toBe(2);
  } finally { await f.close(); }
});

it('prepares an established replacement from the admitted Account mode without a second mode read', async () => {
  const f = await authorityFixture();
  try {
    await f.warm();
    const receipt = await f.run(() => f.owner.invokeWithReceipt({ account: f.account,
      operation: { kind: 'materialize', request: { kind: 'environment', keys: ['TOKEN'] } } }));
    expect(receipt.result).toEqual({ kind: 'environment', env: { TOKEN: 'private-token' } });
    expect(f.reads()).toBe(1);
    f.flip();
    await expect(f.run(async () => receipt.basis.prepareCredentialReplacement({ set: { token: 'rotated' }, delete: [] })))
      .resolves.toMatchObject({ authenticationModeId: 'token', content: { t: 'plain', v: { values: { token: 'rotated' } } } });
    expect(f.reads()).toBe(1);
    expect(f.mutations).toEqual([]);
  } finally { await f.close(); }
});

it.each(['capture', 'current'] as const)('retains the fresh final quota authority comparison at %s', async phase => {
  const f = await authorityFixture();
  try {
    await f.warm();
    const capture = () => f.run(() => f.owner.readQuotaSourceSnapshot({ account: f.account,
      credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS', configurationRevision: null, accountMode: 'plain' }));
    if (phase === 'capture') f.flip();
    const beforeCapture = f.reads();
    const snapshot = await capture();
    expect(f.reads() - beforeCapture).toBe(1);
    if (phase === 'capture') expect(snapshot).toBeNull();
    else {
      expect(snapshot).not.toBeNull();
      f.flip();
      const beforePublication = f.reads();
      await expect(f.run(() => snapshot!.isCurrent())).resolves.toBe(false);
      expect(f.reads() - beforePublication).toBe(1);
    }
    expect(f.mutations).toEqual([]);
    f.recoverMode();
    await expect(capture()).resolves.not.toBeNull();
  } finally { await f.close(); }
});
