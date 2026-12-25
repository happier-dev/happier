import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { afterEach, expect, it, vi } from 'vitest';
import { Linking } from 'react-native';
import { CONNECTED_ACCOUNT_CONTROL_COMMAND_RPC_METHOD } from '@happier-dev/protocol/connect/connectedAccountDaemonRpcV1';
import { CONNECTED_SERVICES_CATALOG_LIST_ACTION_ID_V1 } from '@happier-dev/protocol/connect/configurationActionsV1';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { PROVIDER_ACCOUNT_USAGE_DAY_SUMMARY_BATCH_PATH } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { ProviderAccountUsageDaySummaryBatchFrameV1Schema, ProviderAccountUsageDaySummaryBatchReadV1Schema } from '@happier-dev/protocol/connect/providerAccountUsageDaySummary';
import { sealSessionOwnerMetadataEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1';
import { SessionReadBatchRequestV1Schema } from '@happier-dev/protocol/sessions/read/sessionReadBatchV1';
import { normalizeUsageQuery } from '@happier-dev/protocol/inputs/usageQuery';
import { PROVIDER_BROKER_OPEN_HTTP_PATH_V1, TeamCredentialQuotaReadResultSchema } from '@happier-dev/protocol/providers/brokerRouteGrantV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { RPC_ERROR_CODES, RPC_ERROR_MESSAGES } from '@happier-dev/protocol/rpc/errors';
import { SOCKET_RPC_EVENTS, type SocketRpcRequestPayload } from '@happier-dev/protocol/socketRpc';
import { socketRpcCodec } from '@happier-dev/sync-client';
import { createAccountEncryptionCurrentnessFixtureForCredentials } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createMachineFixture, createMachineReadBatchResponseFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { createPlainSessionCurrentProjectionRecordFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createAccountTokenForTests } from '@/dev/testkit/harness/homeGovernanceHarness';
import { AccountProfileSchema } from '@happier-dev/protocol/account/profile';
import { CONNECTED_SERVICE_POOL_SELECTION_RPC_METHOD } from '@happier-dev/protocol/connect/connectedServicePoolSelection';
import { createUiConnectedServiceAction } from './connectedServiceActionDeps';
import { captureLazyActionAccountContext } from './actionAccountContext';
import { createHomeHubArtifactHttpBoundary } from '@/dev/testkit/harness/homeHubArtifactHttpBoundary';
import { configureConnectedServerSocketBoundary, installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { storage } from '@/sync/domains/state/storage';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { settingsParse } from '@/sync/domains/settings/settings';
import { Encryption } from '@/sync/encryption/encryption';
import { SecretBoxEncryption } from '@/sync/encryption/encryptor';
import * as machineRpc from '@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc';
import type { ServerScopedMachineRpcParams } from '@/sync/runtime/orchestration/serverScopedRpc/serverScopedRpcTypes';
import { ConnectedPresentationRowMutationV1Schema, type ConnectedPresentationRecordV1 } from '@happier-dev/protocol/connect/connectedAccountPresentationRowsV1';

vi.mock('socket.io-client', async (importOriginal) =>
  (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
installDisconnectedServerSocketBoundary(configureConnectedServerSocketBoundary);
afterEach(() => { vi.restoreAllMocks(); });

it('reads the selected pool through the default Action executor on the captured Account without Machine work', async () => {
  const bridge = await loadSyncSingletonForTests();
  const previous = storage.getState();
  const accountId = 'selected-pool-read';
  const http = createHomeHubArtifactHttpBoundary(accountId);
  const ref = { service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, groupId: 'work' };
  const group = { v: 1, ref, incarnation: 'work-incarnation', displayName: 'Work', policy: { strategy: 'manual' },
    activeConnectedAccountId: 'selected', generation: 2, runtimeStateRevision: 1, state: {}, createdAt: 1, updatedAt: 2,
    members: [{ v: 1, connectedAccountId: 'selected', priority: 100, enabled: true, state: {}, createdAt: 1, updatedAt: 1 }] };
  const readPaths: string[] = [];
  const connection = await restoreServerAccountForTest({ accountId, serverUrl: 'https://selected-pool.test', request: async (url, init) => {
    const path = new URL(String(url)).pathname;
    readPaths.push(path);
    if (path === '/v4/connect/qualified/group') {
      expect(init?.method ?? 'GET').toBe('GET');
      return Response.json({ group });
    }
    return http.request(url, init);
  } });
  storage.setState({ profileScope: { serverId: connection.home.id, accountId }, profile: AccountProfileSchema.parse({ id: accountId }) });
  try {
    const { createDefaultActionExecutor } = await import('./defaultActionExecutor');
    const result = await createDefaultActionExecutor().execute('connectedServices.pools.get', { group: ref },
      { surface: 'mcp', authority: 'account_automation', serverId: connection.home.id });
    // The stored choice is Manual; the Pool answers with every other rule it follows.
    expect(result).toEqual({ ok: true, result: { group: { ...group, policy: expect.objectContaining({ strategy: 'manual', autoSwitch: false }) } } });
    expect(readPaths.filter(path => path.startsWith('/v4/connect/'))).toEqual(['/v4/connect/qualified/group']);
    expect(readPaths.some(path => path.startsWith('/v1/machines'))).toBe(false);
  } finally { storage.setState(previous, true); await connection.dispose(); bridge.dispose(); }
});

it('retries demanded connected-service projections through the same catalog Action on the captured Home', async () => {
  const bridge = await loadSyncSingletonForTests();
  const previous = storage.getState();
  const accountId = 'catalog-retry';
  const http = createHomeHubArtifactHttpBoundary(accountId);
  const connection = await restoreServerAccountForTest({ accountId, serverUrl: 'https://catalog-retry.test', request: http.request });
  const scope = { serverId: connection.home.id, accountId };
  storage.setState({ profileScope: scope, profile: AccountProfileSchema.parse({ id: accountId }) });
  const { captureMachineContributionRegistryProjectionScope } = await import('@/sync/ops/machineContributionRegistryProjectionRevision');
  const local = captureMachineContributionRegistryProjectionScope({ serverId: scope.serverId, machineId: 'demanded' });
  const foreign = captureMachineContributionRegistryProjectionScope({ serverId: 'other-home', machineId: 'demanded' });
  const before = local.readRevision();
  const foreignBefore = foreign.readRevision();
  const { createDefaultActionExecutor } = await import('./defaultActionExecutor');
  const executor = createDefaultActionExecutor();
  try {
    const context = { surface: 'mcp' as const, authority: 'account_automation' as const, serverId: scope.serverId };
    expect(await executor.execute(CONNECTED_SERVICES_CATALOG_LIST_ACTION_ID_V1, {}, context)).toMatchObject({ ok: true });
    expect(local.readRevision()).toBe(before);
    expect(await executor.execute(CONNECTED_SERVICES_CATALOG_LIST_ACTION_ID_V1, { refresh: true }, context)).toMatchObject({ ok: true });
    expect(local.readRevision()).toBe(before + 1);
    expect(foreign.readRevision()).toBe(foreignBefore);
    const controller = new AbortController();
    controller.abort();
    await expect(executor.execute(CONNECTED_SERVICES_CATALOG_LIST_ACTION_ID_V1, { refresh: true }, { ...context, signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' });
    expect(local.readRevision()).toBe(before + 1);
  } finally { storage.setState(previous, true); await connection.dispose(); bridge.dispose(); }
});


const catalogService = { pluginId: 'acme.accounts', localId: 'work' };
const catalogMachineId = 'catalog-selected-machine';
const describedService = {
  status: 'described', service: catalogService, occurrenceId: 'selected-occurrence',
  descriptor: { id: 'work', title: 'Work', authentication: { defaultModeId: 'manual', modes: [{
    id: 'manual', kind: 'manual', outcomeReconciliation: 'none',
    fields: [{ id: 'token', title: 'Token', secret: true, schema: { type: 'string' } }],
  }] } },
  sourceCustody: { kind: 'managed', immutableGenerationId: 'generation-1', installSource: 'npm' },
  operationTransport: { kind: 'v4' },
  accounts: [{
    ref: { service: catalogService, accountId: 'work-account' }, status: 'connected', authenticationModeId: 'manual',
    configurationReady: true, configurationRevision: null, revisionSemantics: 'legacy_unfenced',
    credentialRevision: null, scopes: [],
  }],
};

async function readMachineCatalogAtHome(outcome: 'described' | 'shared' | 'native-unavailable') {
  const bridge = await loadSyncSingletonForTests();
  const previous = storage.getState();
  const accountId = `catalog-${outcome}`;
  const http = createHomeHubArtifactHttpBoundary(accountId);
  const owned = createPlainMachineRowFixture({ id: catalogMachineId, accountId });
  const row = outcome === 'shared' ? { ...owned, access: { ...owned.access, role: 'manage' as const,
    custodian: { accountId: 'different-account', displayName: 'Machine custodian' } } } : owned;
  const outgoing: SocketRpcRequestPayload[] = [];
  const connection = await restoreServerAccountForTest({ accountId, serverUrl: `https://${accountId}.test`,
    configureSocket: socket => {
      configureConnectedServerSocketBoundary(socket);
      vi.spyOn(socket, 'timeout').mockReturnValue(socket);
      vi.spyOn(socket, 'emitWithAck').mockImplementation(async (event: string, payload: SocketRpcRequestPayload) => {
        if (!event.includes('rpc')) return { ok: true };
        outgoing.push(payload);
        // The real Home custodian restriction is covered by the server socket suite.
        if (outcome === 'shared') return { ok: false, errorCode: RPC_ERROR_CODES.FORBIDDEN, error: RPC_ERROR_MESSAGES.FORBIDDEN };
        return { ok: true, result: outcome === 'described' ? describedService : {
          status: 'unavailable', code: 'connected_account_peer_operation_admission_unavailable',
          diagnostic: { credential: 'synthetic-secret-value' },
        } };
      });
    },
    request: async (url, init) => {
      const path = new URL(String(url)).pathname;
      if (path === '/v1/machines') return Response.json([row]);
      if (path === '/v1/machines/read-batch') return createMachineReadBatchResponseFixture(init?.body, id => id === row.id ? row : null);
      if (path === `/v1/machines/${row.id}`) return Response.json({ machine: row });
      return http.request(url, init);
    },
  });
  const scope = { serverId: connection.home.id, accountId };
  storage.setState({ profileScope: scope, profile: AccountProfileSchema.parse({ id: accountId }) });
  try {
    const { createDefaultActionExecutor } = await import('./defaultActionExecutor');
    const result = await createDefaultActionExecutor().execute(CONNECTED_SERVICES_CATALOG_LIST_ACTION_ID_V1,
      { machineId: catalogMachineId, service: catalogService },
      { surface: 'mcp', authority: 'account_automation', serverId: scope.serverId });
    return { result, outgoing };
  } finally { storage.setState(previous, true); await connection.dispose(); bridge.dispose(); }
}

it('describes a qualified service and saved account profiles on the Account’s exact Machine through the catalog Action', async () => {
  const { result, outgoing } = await readMachineCatalogAtHome('described');
  expect(result).toEqual({ ok: true, result: describedService });
  expect(outgoing.map(({ method, params }) => ({ method, params }))).toEqual([{
    method: `${catalogMachineId}:${CONNECTED_ACCOUNT_CONTROL_COMMAND_RPC_METHOD}`,
    params: { v: 1, machineId: catalogMachineId, command: { operation: 'describeService', service: catalogService, requiredOperation: 'account_list' } },
  }]);
});

it('preserves the Home refusal without service details when the catalog Action selects a shared Machine', async () => {
  const { result } = await readMachineCatalogAtHome('shared');
  expect(result).toMatchObject({ ok: false, errorCode: RPC_ERROR_CODES.FORBIDDEN });
  expect(result).not.toHaveProperty('result');
});

it('returns a typed native refusal without opaque diagnostics in the catalog Action result', async () => {
  const { result } = await readMachineCatalogAtHome('native-unavailable');
  expect(result).toEqual({ ok: true, result: { status: 'unavailable', code: 'connected_account_peer_operation_admission_unavailable' } });
});

it.each(['ready', 'first-row'] as const)('sets and clears a monthly subscription price through the captured keyless Account transport from %s', async initial => {
  const bridge = await loadSyncSingletonForTests();
  const previous = storage.getState();
  const accountId = 'subscription-price';
  const http = createHomeHubArtifactHttpBoundary(accountId);
  const connectedAccount = { service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, accountId: 'personal' };
  const bodies: unknown[] = [];
  let record: ConnectedPresentationRecordV1 = { v: 1, entries: [] };
  let revision = initial === 'first-row' ? 0 : 1;
  const connection = await restoreServerAccountForTest({ accountId, serverUrl: 'https://subscription-price.test', request: async (url, init) => {
    const path = new URL(String(url)).pathname;
    if (path === '/v1/account/profile') return Response.json(AccountProfileSchema.parse({ id: accountId, connectedAccountsV4: [{ ref: connectedAccount,
      status: 'connected', authenticationModeId: 'oauth', configurationReady: true, configurationRevision: null,
      revisionSemantics: 'legacy_unfenced', credentialRevision: null }] }));
    if (path === '/v1/account/entity-rows/connected-metadata/presentation') {
      if (init?.method !== 'POST') return Response.json(revision === 0 ? { status: 'absent' }
        : { status: 'present', revision, content: { t: 'plain', v: record } });
      const body = ConnectedPresentationRowMutationV1Schema.parse(JSON.parse(String(init.body)));
      expect(body.expectedRevision).toBe(revision === 0 ? 'absent' : revision);
      expect(body.content?.t).toBe('plain');
      if (body.content?.t !== 'plain') throw new Error('Expected keyless personal metadata');
      record = body.content.v;
      bodies.push(body);
      revision += 1;
      return Response.json({ status: 'updated', revision, cursor: revision });
    }
    if (path === '/v1/account/entity-rows/connected-metadata/acknowledgements') return Response.json({ status: 'present', revision: 1, content: { t: 'plain', v: { v: 1, entries: [] } } });
    expect(path).not.toContain('/provider-account-usage/');
    return http.request(url, init);
  } });
  const scope = { serverId: connection.home.id, accountId };
  storage.setState({ profileScope: scope, profile: AccountProfileSchema.parse({ id: accountId }) });
  const account = await captureLazyActionAccountContext(connection.home.id);
  const action = createUiConnectedServiceAction(account);
  try {
    expect(await action({ actionId: 'connectedServices.subscription.price.set', input: { account: connectedAccount, price: { amount: 17, currency: 'EUR' } },
      context: { surface: 'ui', authority: 'present_user' } })).toEqual({ applied: true });
    expect(bodies.at(-1)).toMatchObject({ expectedRevision: 1, content: { t: 'plain', v: { entries: [{ subject: { kind: 'account', account: connectedAccount },
      subscriptionMonthlyPrice: { amount: 17, currency: 'EUR' } }] } } });
    expect(await action({ actionId: 'connectedServices.subscription.price.set', input: { account: connectedAccount, price: null },
      context: { surface: 'ui', authority: 'present_user' } })).toEqual({ applied: true });
    expect(bodies.at(-1)).toMatchObject({ expectedRevision: 2, content: { t: 'plain', v: { entries: [] } } });
    expect(account.credentials).not.toHaveProperty('secret');
  } finally { account.dispose(); storage.setState(previous, true); await connection.dispose(); bridge.dispose(); }
});

it.each(['current', 'retired'] as const)('opens provider billing locally only for the %s captured Account', async lifetime => {
  const bridge = await loadSyncSingletonForTests();
  const previous = storage.getState();
  const accountId = `billing-${lifetime}`;
  const http = createHomeHubArtifactHttpBoundary(accountId);
  const connection = await restoreServerAccountForTest({ accountId, serverUrl: `https://${accountId}.test`, request: http.request });
  const scope = { serverId: connection.home.id, accountId };
  storage.setState({ profileScope: scope, profile: AccountProfileSchema.parse({ id: accountId }) });
  await publishMachineInventoryForTest(scope, [createMachineFixture({ id: 'catalog-machine', activeAt: Date.now(),
    operationProtocolCapabilities: { connectedAccountAuthentication: { protocolVersions: [1] } } })]);
  const captured = await captureLazyActionAccountContext(connection.home.id);
  const service = { pluginId: 'happier.agent.claude', localId: 'claude-subscription' };
  const account = { service, accountId: 'work' };
  const input = { machineId: 'catalog-machine', account };
  const destination = 'https://claude.ai/settings/billing';
  const opened = vi.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
  // Only the daemon transport and OS navigation are replaced; admission and Account custody stay real.
  vi.spyOn(machineRpc, 'machineRpcWithServerScope').mockImplementation(async <R, A>(request: ServerScopedMachineRpcParams<A>) => {
    expect(request).toMatchObject({ serverId: scope.serverId, machineId: input.machineId,
      method: CONNECTED_ACCOUNT_CONTROL_COMMAND_RPC_METHOD, payload: { v: 1, machineId: input.machineId,
        command: { operation: 'describeService', service } } });
    request.onIssued?.();
    // The captured Action Account retires with its Home credential, not the focused profile scope (af4706f44d).
    if (lifetime === 'retired') await TokenStorage.removeCredentialsForServerUrl(connection.home.serverUrl, { serverId: connection.home.id });
    return { status: 'described', service, occurrenceId: 'runtime',
      sourceCustody: { kind: 'bundled_first_party', packagedRuntime: { kind: 'cli_version_root', versionRootId: 'cli-1' } },
      descriptor: { id: service.localId, title: 'Claude', billingUrl: destination, authentication: { defaultModeId: 'oauth', modes: [
        { id: 'oauth', kind: 'oauthAuthorizationCode', callbackUrl: 'http://127.0.0.1:4000/auth/callback', pkce: 'required', outcomeReconciliation: 'none' },
      ] } }, accounts: [{ ref: account, status: 'connected', authenticationModeId: 'oauth', configurationReady: true,
        configurationRevision: null, scopes: [], revisionSemantics: 'legacy_unfenced', credentialRevision: null }] } as R;
  });
  try {
    const result = createUiConnectedServiceAction(captured)({ actionId: 'connectedServices.billing.open', input,
      context: { surface: 'ui', authority: 'present_user' } });
    if (lifetime === 'current') { await expect(result).resolves.toEqual({ opened: true }); expect(opened).toHaveBeenCalledWith(destination); }
    else { await expect(result).rejects.toBeInstanceOf(Error); expect(opened).not.toHaveBeenCalled(); }
  } finally { captured.dispose(); storage.setState(previous, true); await connection.dispose(); bridge.dispose(); }
});

it('reads brokered quota over the requester’s encrypted Machine RPC from a fresh census and preserves refusal', async () => {
  const bridge = await loadSyncSingletonForTests();
  const previous = storage.getState();
  const accountId = 'quota-recipient';
  const requesterMachineId = 'recipient-machine';
  const resourceId = 'custodian-share';
  const sessionId = 'recipient-session';
  const service = { pluginId: 'happier.agent.codex', localId: 'openai-codex' };
  const baseSession = createPlainSessionCurrentProjectionRecordFixture({ id: sessionId,
    metadata: { path: '/repo', host: 'fixture', machineId: requesterMachineId } });
  const secret = new Uint8Array(32).fill(17);
  if (baseSession.ownerMetadata?.t !== 'plain') throw new Error('Expected the plain Session fixture owner envelope');
  const [sessionMetadata] = await new SecretBoxEncryption(secret).encrypt([JSON.parse(baseSession.metadata)]);
  const session = { ...baseSession, encryptionMode: 'e2ee' as const, metadata: Buffer.from(sessionMetadata!).toString('base64'),
    ownerMetadata: sealSessionOwnerMetadataEnvelopeV1({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), material: { type: 'legacy', secret }, ownerMetadata: baseSession.ownerMetadata.v,
      randomBytes: length => new Uint8Array(length).fill(3) }) };
  const machineKey = new Uint8Array(32).fill(29);
  const credentials = { token: createAccountTokenForTests(accountId, { currentAccount: true }),
    secret: Buffer.from(secret).toString('base64url') };
  const daemon = await Encryption.create(secret);
  await daemon.initializeMachines(new Map([[requesterMachineId, machineKey]]));
  const content = { mode: 'e2ee' as const, cipher: daemon.getMachineEncryption(requesterMachineId)! };
  const baseRow = createPlainMachineRowFixture({ id: requesterMachineId, accountId,
    machine: createMachineFixture({ id: requesterMachineId, activeAt: Date.now(), presenceProtocolVersion: 1 }) });
  const row = {
    ...baseRow,
    access: { ...baseRow.access, resourceMode: 'e2ee' as const },
    metadata: await content.cipher.encryptRaw({ name: 'Recipient Machine' }),
    storageMode: 'e2ee' as const,
    dataEncryptionKey: Buffer.from(sealEncryptedDataKeyEnvelopeV1({ purpose: 'machine', suite: 'legacy', dataKey: machineKey,
      recipientPublicKey: daemon.contentDataKey, randomBytes: length => new Uint8Array(length).fill(5) })).toString('base64'),
  };
  const foreignRow = { ...row, id: 'custodian-machine', access: { ...row.access,
    custodian: { accountId: 'quota-custodian', displayName: 'Share custodian' } } };
  const windows = [{ meterId: 'weekly', label: 'Weekly', windowDurationMs: null, remainingPct: 99, resetsAt: null }];
  const refusal = { ok: false, reasonCode: 'resource_forbidden' } as const;
  let allowed = true;
  let scoped = false;
  const rosterScopes: Array<string | null> = [];
  const http = createHomeHubArtifactHttpBoundary(accountId);
  const connection = await restoreServerAccountForTest({ accountId, credentials, serverUrl: 'https://quota-recipient.test',
    configureSocket: socket => {
      configureConnectedServerSocketBoundary(socket);
      vi.spyOn(socket, 'timeout').mockReturnValue(socket);
      vi.spyOn(socket, 'emitWithAck').mockImplementation(async (event: string, payload: SocketRpcRequestPayload) => {
        if (event !== SOCKET_RPC_EVENTS.CALL) return { ok: true };
        expect(payload.method).toBe(`${requesterMachineId}:${RPC_METHODS.DAEMON_TEAM_CREDENTIAL_QUOTA_READ}`);
        const decoded = await socketRpcCodec.decodeRequestParams(content, payload.params, payload.method);
        expect(decoded.params).toEqual(scoped ? { resourceId, sessionId } : { resourceId });
        const outcome = TeamCredentialQuotaReadResultSchema.parse(allowed ? { ok: true, windows } : refusal);
        return { ok: true, result: await socketRpcCodec.encodeResponse(content, outcome, decoded.callId) };
      });
    },
    request: async (url, init) => {
      const target = new URL(String(url));
      const path = target.pathname;
      if (path === PROVIDER_BROKER_OPEN_HTTP_PATH_V1) return Response.json({ ok: false, reasonCode: 'machine_required' });
      if (path === PROVIDER_ACCOUNT_USAGE_DAY_SUMMARY_BATCH_PATH) {
        expect(ProviderAccountUsageDaySummaryBatchReadV1Schema.parse(JSON.parse(String(init?.body)))).toEqual({
          queries: [{ teamQuotaForSession: { sessionId } }],
        });
        const frame = ProviderAccountUsageDaySummaryBatchFrameV1Schema.parse({
          index: 0, kind: 'team_quota_for_session', value: { ok: false, reasonCode: 'machine_required' },
          selection: { resourceId, service },
        });
        return new Response(JSON.stringify(frame) + '\n', { headers: { 'Content-Type': 'application/x-ndjson' } });
      }
      if (path === `/v2/sessions/${sessionId}`) return Response.json({ session });
      if (path === '/v2/sessions/read-batch') {
        const request = SessionReadBatchRequestV1Schema.parse(JSON.parse(String(init?.body)));
        return Response.json({ results: request.sessionIds.map(id => ({ sessionId: id,
          detail: id === sessionId ? { status: 200, body: { session } } : { status: 404, body: { error: 'not_found' } },
        })) });
      }
      if (path === '/v1/account/encryption/currentness') return Response.json(createAccountEncryptionCurrentnessFixtureForCredentials(credentials));
      if (path === '/v1/machines') {
        rosterScopes.push(target.searchParams.get('daemonStateScope'));
        return Response.json([foreignRow, row]);
      }
      if (path === '/v1/machines/read-batch') return createMachineReadBatchResponseFixture(init?.body, id => id === row.id ? row : null);
      if (path === `/v1/machines/${row.id}`) return Response.json({ machine: row });
      return http.request(url, init);
    },
  });
  const scope = { serverId: connection.home.id, accountId };
  storage.setState({ profileScope: scope, profile: AccountProfileSchema.parse({ id: accountId }) });
  try {
    const { createDefaultActionExecutor } = await import('./defaultActionExecutor');
    const executor = createDefaultActionExecutor();
    const read = () => executor.execute('connectedServices.quota.get', { teamCredential: { resourceId } },
      { surface: 'ui', authority: 'present_user', serverId: scope.serverId });
    rosterScopes.length = 0;
    await expect(read()).resolves.toEqual({ ok: true, result: { windows } });
    expect(rosterScopes).toContain('active');
    expect(rosterScopes).not.toContain(null);
    allowed = false;
    await expect(read()).resolves.toMatchObject({ ok: false, errorCode: refusal.reasonCode });
    scoped = true;
    allowed = true;
    const account = await captureLazyActionAccountContext(scope.serverId);
    try {
      const { readUiUsageQueryBatch } = await import('@/sync/api/account/usageQueryResource');
      const query = normalizeUsageQuery({ period: { relative: '7days' }, session: [sessionId], includeAccounting: false });
      const shared = await readUiUsageQueryBatch(account, { queries: [query] });
      expect(shared.results[0]?.sharedQuota).toEqual([{ resourceId, service, windows }]);
      allowed = false;
      const refused = await readUiUsageQueryBatch(account, { queries: [query] }, undefined, shared);
      expect(refused.results[0]?.sharedQuota).toBeUndefined();
      expect(refused.results[0]?.sources).toContainEqual({ source: 'quota:shared', status: 'error', errorCode: refusal.reasonCode });
    } finally { account.dispose(); }
  } finally { storage.setState(previous, true); await connection.dispose(); bridge.dispose(); }
});

it('reads keyless plain quota and pacing targets from the captured Home without refreshing the provider', async () => {
  const bridge = await loadSyncSingletonForTests();
  const previous = storage.getState();
  const accountId = 'quota-read';
  const http = createHomeHubArtifactHttpBoundary(accountId);
  const source = { bindingKind: 'account' as const, ref: { service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, accountId: 'work' } };
  const targets = [{ id: 'personal-pace', scope: { kind: 'personal' as const }, utilizationFraction: 0.75 }];
  const requests: string[] = [];
  const connection = await restoreServerAccountForTest({ accountId, serverUrl: 'https://quota-read.test', request: async (url, init) => {
    const path = new URL(String(url)).pathname;
    if (path === '/v2/pending/reset-starts/read') {
      expect(init?.method).toBe('POST');
      expect(JSON.parse(String(init?.body))).toEqual({ source });
      return Response.json({ entries: [] });
    }
    if (path === '/v2/account/settings') return Response.json({ content: { t: 'plain', v: { usagePacingTargetsV1: targets } }, version: 1 });
    if (path.startsWith('/v4/connect/qualified/provider-account-usage/')) {
      expect(init?.method).toBe('GET');
      requests.push(path);
      return Response.json({ error: 'not_found' }, { status: 404 });
    }
    return http.request(url, init);
  } });
  const scope = { serverId: connection.home.id, accountId };
  // Captured settings reads use the real mounted Account projection when available.
  storage.setState({ profileScope: scope, settingsScope: scope, profile: AccountProfileSchema.parse({ id: accountId }),
    settings: settingsParse({ usagePacingTargetsV1: targets }) });
  const account = await captureLazyActionAccountContext(connection.home.id);
  try {
    expect(await createUiConnectedServiceAction(account)({ actionId: 'connectedServices.quota.get', input: { source },
      context: { surface: 'ui', authority: 'present_user' } })).toEqual({ source, current: null, pace: [], targets,
        waitingWork: { status: 'available', entries: [] },
        unusedCapacity: { historyStatus: 'not_loaded', windows: [] } });
    expect(requests).toEqual(['/v4/connect/qualified/provider-account-usage/sources/resolve']);
    expect(account.credentials).not.toHaveProperty('secret');
  } finally { account.dispose(); storage.setState(previous, true); await connection.dispose(); bridge.dispose(); }
});

it.each(['current', 'retired', 'cancelled'] as const)('returns selection evidence only to the %s captured Account', async lifetime => {
  const bridge = await loadSyncSingletonForTests();
  const previous = storage.getState();
  const accountId = `selection-${lifetime}`;
  const http = createHomeHubArtifactHttpBoundary(accountId);
  const connection = await restoreServerAccountForTest({ accountId, serverUrl: `https://${accountId}.test`, request: http.request });
  const scope = { serverId: connection.home.id, accountId };
  storage.setState({ profileScope: scope, profile: AccountProfileSchema.parse({ id: accountId }) });
  const controller = new AbortController();
  const account = await captureLazyActionAccountContext(connection.home.id, controller.signal);
  const input = { machineId: 'work-machine', group: { service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, groupId: 'work' } };
  const selected = { profileId: 'work-member', priority: 1, createdAtMs: 1, enabled: true, leastLimitedScore: 80 };
  const response = { group: input.group, observedAtMs: 100, selection: { selected, reason: 'selected', excluded: [],
    decisionTrace: { activeProfileId: selected.profileId, reason: 'selected', strategy: 'priority',
      selectionBasis: 'active_stickiness', sticky: true, orderedEligibleCandidates: [selected],
      candidates: [{ profileId: selected.profileId, decision: 'selected', quotaEvidence: { status: 'fresh', remainingPercent: 80 } }] },
  } };
  // Only the machine transport is substituted; Account custody and Action execution stay real.
  vi.spyOn(machineRpc, 'machineRpcWithServerScope').mockImplementation(async <R, A>(request: ServerScopedMachineRpcParams<A>) => {
    expect(request).toMatchObject({ serverId: scope.serverId, accountId, machineId: input.machineId,
      method: CONNECTED_SERVICE_POOL_SELECTION_RPC_METHOD, payload: input, signal: controller.signal });
    request.onIssued?.();
    // The captured Action Account retires with its Home credential, not the focused profile scope (af4706f44d).
    if (lifetime === 'retired') await TokenStorage.removeCredentialsForServerUrl(connection.home.serverUrl, { serverId: connection.home.id });
    if (lifetime === 'cancelled') controller.abort();
    // The external transport's generic reply is validated by the real Action schema.
    return response as R;
  });
  try {
    const result = createUiConnectedServiceAction(account)({ actionId: 'connectedServices.pools.selection.get', input,
      context: { surface: 'ui', authority: 'present_user' }, signal: controller.signal });
    if (lifetime === 'current') await expect(result).resolves.toEqual(response);
    else if (lifetime === 'cancelled') await expect(result).resolves.toEqual({ ok: false, errorCode: 'cancelled', error: 'cancelled' });
    else await expect(result).rejects.toBeInstanceOf(Error);
  } finally { account.dispose(); storage.setState(previous, true); await connection.dispose(); bridge.dispose(); }
});
