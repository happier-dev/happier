import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport, McpServer } from '@modelcontextprotocol/server';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { createActionToolExecutorBridge } from '@/agent/tools/happierTools/createActionToolExecutorBridge';
import { createHappierToolInventory } from '@/agent/tools/happierTools/listBuiltInHappierTools';
import { prepareHappierMcpToolInventory, registerHappierMcpBuiltInTools } from '@/mcp/server/registerHappierMcpBuiltInTools';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { afterEach, expect, it, vi } from 'vitest';
import { accountSettingsParse } from '@happier-dev/protocol';
import { CONNECTED_SERVICE_POOL_SELECTION_RPC_METHOD } from '@happier-dev/protocol/connect/connectedServicePoolSelection';
import { createCliConnectedServiceAction } from './connectedServiceActionDeps';
import { createInvocationSavedSecretOperationContextV1 } from "@/settings/secrets/savedSecretOperationContext";
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { resetActiveAccountSettingsSnapshotForTests } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import axios from 'axios';
import { AccountProfileSchema } from '@happier-dev/protocol/account/profile';
import { buildProviderAccountUsageRecordId, ProviderAccountUsageSnapshotV1Schema } from '@happier-dev/protocol/connect/account-usage-primitives';

afterEach(() => { vi.restoreAllMocks(); resetActiveAccountSettingsSnapshotForTests(); });

it.each(['current', 'retired', 'mode-denied', 'first-row'] as const)('writes entered monthly price through captured keyless Account authority while %s', async lifetime => {
  const credentials = { token: 'subscription-requester', encryption: null };
  const account = { service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, accountId: 'personal' };
  let current = true;
  let written: unknown;
  const rows = new Map<string, unknown>();
  const operationContext = createInvocationSavedSecretOperationContextV1({ credentials,
    serverHttpBaseUrl: 'https://subscription.test', isCurrent: async () => current,
    snapshot: { source: 'network', settings: accountSettingsParse({}), rawSettings: {}, settingsVersion: 1,
      loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials) },
  });
  vi.spyOn(axios, 'get').mockImplementation(async (url, options) => {
    expect(options?.headers).toMatchObject({ 'X-Captured-Requester': 'price-authority' });
    if (lifetime === 'retired') current = false;
    const path = new URL(String(url)).pathname;
    if (path === '/v2/account/settings') return { status: 200, data: { content: { t: 'plain', v: {} }, version: 1 } };
    if (path === '/v1/account/profile') return { status: 200, data: AccountProfileSchema.parse({ id: 'price-owner', connectedAccountsV4: [{ ref: account,
      status: 'connected', authenticationModeId: 'oauth', configurationReady: true, configurationRevision: null,
      revisionSemantics: 'legacy_unfenced', credentialRevision: null }] }) };
    if (path.startsWith('/v1/account/entity-rows/connected-metadata/')) {
      if (lifetime === 'first-row') return { status: 200, data: rows.get(path) ?? { status: 'absent' } };
      return { status: 200, data: {
      status: 'present', revision: 1, content: { t: 'plain', v: { v: 1, entries: [] } },
      } };
    }
    return { status: 200, data: { mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
  });
  vi.spyOn(axios, 'post').mockImplementation(async (url, body, options) => {
    const path = new URL(String(url)).pathname;
    expect(path).toMatch(/^\/v1\/account\/entity-rows\/connected-metadata\/(presentation|acknowledgements)$/);
    expect(options?.headers).toMatchObject({ 'X-Captured-Requester': 'price-authority' });
    if (path.endsWith('/presentation')) written = body;
    if (lifetime === 'first-row') {
      const mutation = body as { content: unknown };
      const revision = rows.has(path) ? 2 : 1;
      rows.set(path, { status: 'present', revision, content: mutation.content });
      return { status: 200, data: { status: 'updated', revision, cursor: revision } };
    }
    return lifetime === 'mode-denied' ? { status: 409, data: { status: 'account-mode-mismatch' } }
      : { status: 200, data: { status: 'updated', revision: 2, cursor: 2 } };
  });
  const action = createCliConnectedServiceAction({ serverId: 'home', credentials, serverHttpBaseUrl: 'https://subscription.test',
    operationContext,
    isCredentialCurrent: async () => current, resolveHeaders: () => ({ 'X-Captured-Requester': 'price-authority' }),
    callMachineAction: async () => { throw new Error('A subscription price is not machine control'); },
  });
  const result = action({ actionId: 'connectedServices.subscription.price.set', input: { account, price: { amount: 17, currency: 'EUR' } }, context });
  if (lifetime === 'retired') { await expect(result).rejects.toMatchObject({ code: 'scope-retired' }); expect(written).toBeUndefined(); }
  else if (lifetime === 'mode-denied') await expect(result).rejects.toMatchObject({ code: 'account-mode-mismatch' });
  else { await expect(result).resolves.toEqual({ applied: true }); expect(written).toMatchObject({ expectedRevision: lifetime === 'first-row' ? 'absent' : 1,
    content: { t: 'plain', v: { entries: [{ subject: { kind: 'account', account }, subscriptionMonthlyPrice: { amount: 17, currency: 'EUR' } }] } } }); }
});

const input = { machineId: 'work-machine', group: { service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, groupId: 'work' } };
const context = { surface: 'cli' as const, authority: 'present_user' as const, actionCaller: { kind: 'host' as const } };

it.each(['current', 'retired', 'old-server'] as const)('lists saved Account summaries through captured HTTP authority while %s', async lifetime => {
  const requests: string[] = [];
  let current = true;
  vi.spyOn(axios, 'request').mockImplementation(async request => {
    const path = new URL(String(request.url)).pathname;
    requests.push(path);
    expect(request.headers).toMatchObject({ 'X-Captured-Requester': 'summary-reader' });
    expect(request.method).toBe('GET');
    expect(path).toBe('/v1/account/profile');
    if (lifetime === 'retired') current = false;
    return { status: 200, data: { id: 'viewer', timestamp: 100,
      ...(lifetime === 'old-server' ? {} : { connectedAccountsV4: [{ ref: { service: input.group.service, accountId: 'saved' },
        status: 'needs_reauth', authenticationModeId: 'oauth', configurationReady: true, configurationRevision: null,
        revisionSemantics: 'legacy_unfenced', credentialRevision: null }], connectedAccountGroupsV4: [] }),
    } };
  });
  const action = createCliConnectedServiceAction({ serverId: 'home', credentials: { token: 'summary-requester', encryption: null }, serverHttpBaseUrl: 'https://summary.test',
    isCredentialCurrent: async () => current, resolveHeaders: () => ({ 'X-Captured-Requester': 'summary-reader' }),
    async callMachineAction() { throw new Error('Saved summaries do not need a Machine'); },
  });
  const result = action({ actionId: 'connectedServices.accounts.list', input: {}, context });
  if (lifetime === 'retired') await expect(result).rejects.toMatchObject({ code: 'scope-retired' });
  else if (lifetime === 'old-server') await expect(result).resolves.toMatchObject({ ok: false, errorCode: 'unsupported_action' });
  else await expect(result).resolves.toMatchObject({ accounts: [{ account: { ref: { accountId: 'saved' } }, health: 'error' }], pools: [] });
  expect(requests).toEqual(['/v1/account/profile']);
});

it('keeps provider account addresses out of the Agent tool reply and preserves the person and plugin replies on later reads', async () => {
  const account = {
    ref: { service: input.group.service, accountId: 'private-work' },
    status: 'connected', authenticationModeId: 'oauth', configurationReady: true, configurationRevision: null,
    revisionSemantics: 'legacy_unfenced', credentialRevision: null,
    displayName: 'work@example.test',
    providerIdentity: { email: 'work@example.test', accountId: 'provider-account', organizationId: 'provider-organization' },
  };
  const credentials = { token: 'fixture', encryption: null };
  const serverHttpBaseUrl = 'https://summary.test';
  const operationContext = createInvocationSavedSecretOperationContextV1({ credentials, serverHttpBaseUrl,
    isCurrent: async () => true, snapshot: { source: 'network', settings: accountSettingsParse({}), rawSettings: {},
      settingsVersion: 1, loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials) },
  });
  const [named, first, second] = ['personal-account', 'shared-first', 'shared-second'].map(accountId => ({
    ...account, ref: { ...account.ref, accountId },
  }));
  const accounts = [{ ...account, displayName: 'Vendor name' }, named, first, second];
  const pool = {
    v: 1, ref: input.group, displayName: 'pool@example.test', incarnation: 'work:1', generation: 1,
    runtimeStateRevision: 1, policy: { autoSwitch: false }, activeConnectedAccountId: 'private-work',
    state: {}, createdAt: 0, updatedAt: 0, members: [],
  };
  const namedPool = { ...pool, ref: { ...pool.ref, groupId: 'personal-pool' }, displayName: 'Vendor pool name' };
  vi.spyOn(axios, 'get').mockImplementation(async url => {
    switch (new URL(String(url)).pathname) {
      case '/v1/account/encryption/currentness':
        return { status: 200, data: { mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
      case '/v1/account/entity-rows/connected-metadata/presentation':
        return { status: 200, data: { status: 'present', revision: 1, content: { t: 'plain', v: { v: 1, entries: [
          { v: 1, subject: { kind: 'account', account: account.ref }, label: 'owner-label@example.test' },
          { v: 1, subject: { kind: 'account', account: named.ref }, label: 'My personal account' },
          { v: 1, subject: { kind: 'group', ...namedPool.ref }, label: 'My personal pool' },
          { v: 1, subject: { kind: 'account', account: first.ref }, label: 'Shared name' },
          { v: 1, subject: { kind: 'account', account: second.ref }, label: 'Shared name' },
        ] } } } };
      case '/v1/account/entity-rows/connected-metadata/acknowledgements':
        return { status: 200, data: { status: 'present', revision: 1, content: { t: 'plain', v: { v: 1, entries: [] } } } };
      default:
        throw new Error('Unexpected request in the account-list fixture');
    }
  });
  vi.spyOn(axios, 'request').mockImplementation(async request => {
    const path = new URL(String(request.url)).pathname;
    if (path === '/v4/connect/qualified/group') return { status: 200, data: { group: pool } };
    expect(path).toBe('/v1/account/profile');
    return { status: 200, data: { id: 'tool-reader', connectedAccountsV4: accounts, connectedAccountGroupsV4: [pool, namedPool] } };
  });
  const action = createCliConnectedServiceAction({ serverId: 'home', credentials, operationContext,
    serverHttpBaseUrl, isCredentialCurrent: async () => true, resolveHeaders: () => ({}),
    async callMachineAction() { throw new Error('Saved summaries do not need a Machine'); },
  });
  const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(), connectedServiceAction: action });
  const writes = vi.spyOn(axios, 'post');
  const agentAction = await action({ actionId: 'connectedServices.accounts.list', input: {}, context: {
    surface: 'agent', actionCaller: { kind: 'session', sessionId: 'session', starterDepth: 0, turnDepth: 0 },
  } });
  expect(agentAction).toMatchObject({ pools: [{ pool }, { pool: { ref: namedPool.ref, displayName: 'My personal pool' } }], accounts: [
    { account: { ref: account.ref, displayName: 'owner-label@example.test' } },
    { account: { ref: named.ref, displayName: 'My personal account' } },
    { account: { ref: first.ref, displayName: 'Shared name' } },
    { account: { ref: second.ref, displayName: 'Shared name' } },
  ] });
  expect(agentAction).not.toHaveProperty('connectedAccountAgentToolLabels');

  const bridge = createActionToolExecutorBridge({ surface: 'agent', executor });
  const inventory = createHappierToolInventory({ surface: 'agent' });
  const server = new McpServer({ name: 'connected-account-reply', version: '1' });
  registerHappierMcpBuiltInTools(server, { sessionId: 'session', surface: 'agent',
    toolInventory: prepareHappierMcpToolInventory({ sessionId: 'session', inventory: {
      ...inventory, tools: inventory.tools.filter(tool => tool.name === 'action_execute'),
    } }), deps: { ...bridge, changeTitle: async () => ({ success: true }),
      resolveActionOptions: args => bridge.resolveActionOptions(args, 'session') } });
  const client = new Client({ name: 'account-tool-agent', version: '1' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    const answer = await client.callTool({ name: 'action_execute', arguments: {
      actionId: 'connectedServices.accounts.list', input: {},
    } });
    expect(answer.isError, JSON.stringify(answer)).toBe(false);
    expect(JSON.stringify(answer)).not.toMatch(/@|providerIdentity/);
    expect(JSON.parse((answer.content as { text: string }[])[0].text)).toMatchObject({
      accounts: [
        { account: { ref: account.ref, status: 'connected', displayName: 'Openai Codex priva•••rk' } },
        { account: { ref: named.ref, displayName: 'My personal account' } },
        { account: { ref: first.ref, displayName: 'Shared name · share•••st' } },
        { account: { ref: second.ref, displayName: 'Shared name · share•••nd' } },
      ],
      pools: [{ pool: { ref: pool.ref, displayName: 'work' } }, { pool: { ref: namedPool.ref, displayName: 'My personal pool' } }],
    });
    const poolAnswer = await client.callTool({ name: 'action_execute', arguments: {
      actionId: 'connectedServices.pools.get', input: { group: pool.ref },
    } });
    expect(poolAnswer.isError, JSON.stringify(poolAnswer)).toBe(false);
    expect(JSON.stringify(poolAnswer)).not.toContain('@');
    expect(JSON.parse((poolAnswer.content as { text: string }[])[0].text)).toMatchObject({
      group: { ref: pool.ref, displayName: 'work' },
    });
  } finally {
    await client.close();
    await server.close();
  }
  for (const caller of [context, { surface: 'plugin', actionCaller: { kind: 'plugin', pluginId: 'example.reader' } }] as const) {
    const reply = await executor.execute('connectedServices.accounts.list', {}, caller);
    expect(reply).toMatchObject({
      ok: true, result: { accounts: accounts.map(account => ({ account })), pools: [{ pool }, { pool: namedPool }] },
    });
  }
  expect(writes).not.toHaveBeenCalled();
});

it.each(['ready', 'partial'] as const)('reads a cold quota subscription with its exact-account %s catalog price without borrowing daemon settings', async catalogStatus => {
  const credentials = { token: 'cold-price-reader', encryption: null };
  const source = { bindingKind: 'account' as const, ref: { service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, accountId: 'work' } };
  const recordKey = { providerId: 'test', accountSubjectId: 'subject', subjectKind: 'account' as const, quotaScope: 'account' as const };
  const snapshot = ProviderAccountUsageSnapshotV1Schema.parse({ v: 1, recordId: buildProviderAccountUsageRecordId(recordKey), recordKey, providerId: 'test',
    accountSubject: { kind: 'providerSubject', id: 'subject' }, observedAtMs: 100, fetchedAtMs: 100, staleAfterMs: 1000,
    source: 'providerHttp', confidence: 'confirmed', meters: [], subscription: { status: 'subscribed', renewal: 'on', observedAtMs: 100, staleAfterMs: 1000 } });
  const price = { amount: 17, currency: 'EUR', enteredAtMs: 100 };
  const currentnessStarted = Promise.withResolvers<void>();
  const releaseCurrentness = Promise.withResolvers<void>();
  let settingsRequests = 0;
  const boundary = async (url: unknown) => {
    const path = new URL(String(url)).pathname;
    if (path === '/v1/account/encryption/currentness') {
      currentnessStarted.resolve();
      await releaseCurrentness.promise;
      return { status: 200, data: { mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
    }
    if (path === '/v2/account/settings') {
      settingsRequests++;
      return { status: 200, data: { content: { t: 'plain', v: {} }, version: 1 } };
    }
    if (path.endsWith('/sources/resolve')) return { status: 200, data: { source, recordId: snapshot.recordId, providerAccountId: 'subject', fetchedAt: 100, staleAfterMs: 1000 } };
    if (path.endsWith('/record')) return { status: 200, data: { content: { t: 'plain', v: snapshot }, metadata: { fetchedAt: 100, staleAfterMs: 1000, status: 'ok' }, sources: [source] } };
    if (path.endsWith('/presentation')) return { status: 200, data: { status: 'present', revision: 1, content: { t: 'plain', v: { v: 1, entries: [
      { v: 1, subject: { kind: 'account', account: source.ref }, label: '', subscriptionMonthlyPrice: price },
      ...(catalogStatus === 'partial' ? [{ v: 1, label: 123 }] : []),
    ] } } } };
    if (path.endsWith('/acknowledgements')) return { status: 200, data: { status: 'present', revision: 1, content: { t: 'plain', v: { v: 1, entries: [] } } } };
    if (path === '/v2/pending/reset-starts/read') return { status: 200, data: { entries: [] } };
    throw new Error(`Unexpected cold price read ${path}`);
  };
  vi.spyOn(axios, 'get').mockImplementation(async url => boundary(url));
  vi.spyOn(axios, 'post').mockImplementation(async url => boundary(url));
  vi.spyOn(axios, 'request').mockImplementation(async request => boundary(request.url));
  const action = createCliConnectedServiceAction({ serverId: 'home', credentials, serverHttpBaseUrl: 'https://cold-price.test',
    isCredentialCurrent: async () => true, resolveHeaders: () => ({ 'X-Captured-Requester': 'price-reader' }),
    callMachineAction: async () => { throw new Error('No machine read'); } });
  const read = action({ actionId: 'connectedServices.quota.get', input: { source }, context });
  try {
    await Promise.race([currentnessStarted.promise, read]);
    await vi.waitFor(() => expect(settingsRequests).toBe(1));
  } finally {
    releaseCurrentness.resolve();
    await expect(read).resolves.toMatchObject({ current: { subscription: { enteredMonthlyPrice: price } } });
  }
});

it.each(['captured', 'cold', 'retired'] as const)('reads keyless plain quota with requester authorization only while the %s requester is current', async lifetime => {
  const credentials = { token: 'captured-quota-requester', encryption: null };
  let current = true;
  let credentialCurrentnessChecksBeforeFirstRequest = 0;
  const source = { bindingKind: 'account' as const, ref: { service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, accountId: 'work' } };
  const targets = [{ id: 'personal-pace', scope: { kind: 'personal' as const }, utilizationFraction: 0.75 }];
  const operationContext = createInvocationSavedSecretOperationContextV1({ credentials,
    serverHttpBaseUrl: 'https://work-quota.test', isCurrent: async () => true,
    snapshot: { source: 'network', settings: accountSettingsParse({}), rawSettings: {}, settingsVersion: 1,
      loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials) },
  });
  const requests: string[] = [];
  const readBoundary = async (url: unknown, headers: unknown, method = 'GET', body?: unknown) => {
    const parsed = new URL(String(url));
    expect(parsed.origin).toBe('https://work-quota.test');
    expect(headers).toMatchObject({ 'X-Captured-Requester': 'read-authority' });
    requests.push(parsed.pathname);
    if (parsed.pathname === '/v2/pending/reset-starts/read') {
      expect(method).toBe('POST'); expect(body).toEqual({ source });
      return { status: 200, data: { entries: [] } };
    }
    if (parsed.pathname === '/v1/account/encryption/currentness') return { status: 200, data: { mode: 'plain', version: 1,
      signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
    if (parsed.pathname === '/v2/account/settings') return { status: 200, data: { content: { t: 'plain', v: { usagePacingTargetsV1: targets } }, version: 1 } };
    if (parsed.pathname === '/v4/connect/qualified/provider-account-usage/sources/resolve') {
      if (lifetime === 'retired') current = false;
      return { status: 404, data: { error: 'not_found' } };
    }
    throw new Error(`Unexpected quota read: ${parsed.pathname}`);
  };
  vi.spyOn(axios, 'get').mockImplementation(async (url, options) => readBoundary(url, options?.headers));
  vi.spyOn(axios, 'post').mockImplementation(async (url, body, options) => readBoundary(url, options?.headers, 'POST', body));
  vi.spyOn(axios, 'request').mockImplementation(async options => readBoundary(options.url, options.headers, options.method?.toUpperCase(), options.data));
  const action = createCliConnectedServiceAction({ credentials, serverHttpBaseUrl: 'https://work-quota.test', serverId: 'work-home',
    ...(lifetime === 'captured' ? { operationContext } : {}), isCredentialCurrent: async () => {
      if (requests.length === 0) credentialCurrentnessChecksBeforeFirstRequest++;
      return current;
    },
    resolveHeaders(caller, actionId, request) {
      expect(caller).toBe(context); expect(actionId).toBe('connectedServices.quota.get');
      if (request.method === 'POST') expect(request).toEqual({ method: 'POST', path: '/v2/pending/reset-starts/read', body: { source } });
      else expect(request.method).toBe('GET');
      return { 'X-Captured-Requester': 'read-authority' };
    }, callMachineAction: async () => { throw new Error('Quota read is not machine control'); },
  });
  const result = action({ actionId: 'connectedServices.quota.get', input: { source }, context });
  if (lifetime === 'retired') await expect(result).rejects.toMatchObject({ code: 'scope-retired' });
  else await expect(result).resolves.toEqual({ source, current: null, pace: [], targets,
    waitingWork: { status: 'available', entries: [] },
    unusedCapacity: { historyStatus: 'not_loaded', windows: [] } });
  expect(requests).toContain('/v4/connect/qualified/provider-account-usage/sources/resolve');
  expect(credentialCurrentnessChecksBeforeFirstRequest, 'credential lifetime checks before a quota request').toBe(2);
});

it.each(['current', 'retired'] as const)('reads cold selector evidence without settings only while credentials are %s', async lifetime => {
  resetActiveAccountSettingsSnapshotForTests();
  let current = true;
  const response = { status: 'unavailable' as const, code: 'connected_account_daemon_runtime_unavailable' as const };
  const action = createCliConnectedServiceAction({ credentials: { token: 'cold-requester', encryption: null }, serverId: 'cold-home',
    ...{ isCredentialCurrent: async () => current },
    resolveHeaders() { throw new Error('Selector does not read Account settings'); },
    async callMachineAction(request) {
      expect(request).toMatchObject({ serverId: 'cold-home', machineId: input.machineId,
        method: CONNECTED_SERVICE_POOL_SELECTION_RPC_METHOD, request: input });
      if (lifetime === 'retired') current = false;
      return response;
    },
  });
  const result = action({ actionId: 'connectedServices.pools.selection.get', input, context });
  if (lifetime === 'current') await expect(result).resolves.toEqual(response);
  else await expect(result).rejects.toMatchObject({ code: 'scope-retired' });
});

it.each(['current', 'retired', 'cancelled'] as const)('returns selection evidence only to the %s captured Account', async lifetime => {
  const credentials = { token: 'captured-requester', encryption: null };
  let current = true;
  const controller = new AbortController();
  const operationContext = createInvocationSavedSecretOperationContextV1({ credentials,
    serverHttpBaseUrl: 'https://work-selection.test', isCurrent: async () => current,
    snapshot: { source: 'network', settings: accountSettingsParse({}), rawSettings: {}, settingsVersion: 1,
      loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials) },
  });
  const selected = { profileId: 'work-member', priority: 1, createdAtMs: 1, enabled: true, leastLimitedScore: 80 };
  const response = { group: input.group, observedAtMs: 100, selection: { selected, reason: 'selected', excluded: [],
    decisionTrace: { activeProfileId: selected.profileId, reason: 'selected', strategy: 'priority',
      selectionBasis: 'active_stickiness', sticky: true, orderedEligibleCandidates: [selected],
      candidates: [{ profileId: selected.profileId, decision: 'selected', quotaEvidence: { status: 'fresh', remainingPercent: 80 } }] },
  } };
  const action = createCliConnectedServiceAction({ credentials, operationContext, serverId: 'work-home',
    resolveHeaders() { throw new Error('Selection is a machine read'); },
    // Machine transport is the external boundary; scope admission and Action parsing stay real.
    async callMachineAction(request) {
      expect(request).toEqual({ machineId: input.machineId, serverId: 'work-home',
        method: CONNECTED_SERVICE_POOL_SELECTION_RPC_METHOD, request: input, signal: controller.signal });
      if (lifetime === 'retired') current = false;
      if (lifetime === 'cancelled') controller.abort();
      return response;
    },
  });
  const result = action({ actionId: 'connectedServices.pools.selection.get', input, context, signal: controller.signal });
  if (lifetime === 'current') await expect(result).resolves.toEqual(response);
  else await expect(result).rejects.toBeInstanceOf(Error);
});
