import { createServer } from 'node:http';
import { connect, type Socket } from 'node:net';
import { Server as SocketIoServer } from 'socket.io';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import axios from 'axios';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { projectSessionAccessCapabilitiesV1 } from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';
import { SessionStatusResultSchema } from '@happier-dev/protocol/sessions/control/contract';
import { createAccountEncryptionCurrentnessFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { getSessionStatus } from './getSessionStatus';
import * as sessionSockets from '@/api/session/sockets';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { MachinesAgentsListOutputSchema } from '@happier-dev/protocol/capabilities/machineAgentInventory';
import { UNSUPPORTED_AGENT_SESSION_CAPABILITIES } from '@happier-dev/agents';
import type { TeamCredentialResourceCatalogEntryV1 } from '@happier-dev/protocol/teams/credentials/resourceV1';
import type { SessionReadinessInventoryReader } from './readSessionReadiness';

beforeEach(() => {
  // Direct owner reads may maintain their display projection. Keep that HTTP
  // boundary local while exercising the real best-effort unsupported-peer path.
  vi.spyOn(axios, 'patch').mockResolvedValue({ status: 400, data: {} });
});

afterEach(() => { vi.restoreAllMocks(); });

it.each([
  [{ sessionCapabilities: { ...UNSUPPORTED_AGENT_SESSION_CAPABILITIES, compaction: { events: true, manual: true } } }, 'supported'],
  [{ sessionCapabilities: UNSUPPORTED_AGENT_SESSION_CAPABILITIES }, 'unsupported'],
  [undefined, 'unknown'],
] as const)('projects compact evidence through the CLI status schema: %s', async (publication, status) => {
  const sessionId = 'c123456789012345678901234';
  const row = createSessionRecordFixture({ id: sessionId, encryptionMode: 'plain',
    metadata: JSON.stringify({ flavor: 'external/agent', ...(publication ? { agentRuntimeCapabilitiesV1: publication } : {}) }) });
  vi.spyOn(axios, 'get').mockImplementation(async url => {
    const path = new URL(String(url)).pathname;
    if (path === '/v1/account/encryption/currentness') return { status: 200, data: createAccountEncryptionCurrentnessFixture() };
    if (path === `/v2/sessions/${sessionId}`) return { status: 200, data: { session: row } };
    throw new Error(`Unexpected HTTP read ${path}`);
  });
  const result = await getSessionStatus({ credentials: { token: 'token', encryption: null }, idOrPrefix: sessionId, live: false });
  expect(result).toMatchObject({ ok: true, compaction: { status } });
  if (result.ok) expect(SessionStatusResultSchema.parse(result)).toEqual(result);
});

it.each([
  [['workspace_only']],
  [['conversation_only', 'conversation_and_workspace']],
  [[]],
  [undefined],
] as const)('says before a rewind what the opened Agent can take back: %s', async rollbackModes => {
  const sessionId = 'c123456789012345678901234';
  const row = createSessionRecordFixture({ id: sessionId, encryptionMode: 'plain',
    metadata: JSON.stringify({ flavor: 'external/agent', agentRuntimeCapabilitiesV1: {
      sessionCapabilities: UNSUPPORTED_AGENT_SESSION_CAPABILITIES, ...(rollbackModes ? { rollbackModes } : {}) } }) });
  vi.spyOn(axios, 'get').mockImplementation(async url => {
    const path = new URL(String(url)).pathname;
    if (path === '/v1/account/encryption/currentness') return { status: 200, data: createAccountEncryptionCurrentnessFixture() };
    if (path === `/v2/sessions/${sessionId}`) return { status: 200, data: { session: row } };
    throw new Error(`Unexpected HTTP read ${path}`);
  });
  const result = await getSessionStatus({ credentials: { token: 'token', encryption: null }, idOrPrefix: sessionId, live: false });
  expect(result.ok).toBe(true);
  if (result.ok) expect(SessionStatusResultSchema.parse(result).rollbackModes).toEqual(rollbackModes);
});

it.each([
  { signIn: { status: 'unknown', loginSupport: 'unsupported' }, state: 'ready', configured: true },
  { signIn: { status: 'signedOut', loginSupport: 'unsupported', required: true }, state: 'needsSignIn' },
  { signIn: { status: 'signedOut', loginSupport: 'login_terminal' }, state: 'needsSignIn' },
  { signIn: { status: 'signedIn', loginSupport: 'login_terminal' }, state: 'ready' },
  { signIn: { status: 'signedOut', loginSupport: 'login_terminal' }, state: 'ready', connected: true },
  { signIn: { status: 'signedOut', loginSupport: 'login_terminal' }, state: 'ready', provider: true },
])('uses canonical Agent readiness in Session status: $state / $signIn.loginSupport', async ({ signIn, state, ...selection }) => {
  const sessionId = 'c123456789012345678901234';
  const configured = 'configured' in selection && selection.configured;
  const agentId = configured ? 'custom-acp' : 'codex';
  const definitionId = configured ? 'qa-foldseed-acp' : undefined;
  const connected = 'connected' in selection && selection.connected;
  const purpose = { consumer: { pluginId: 'provider.test', localId: 'gateway' }, purpose: 'inference' };
  const row = createSessionRecordFixture({ id: sessionId, active: false, encryptionMode: 'plain',
    metadata: JSON.stringify({ machineId: 'machine-1', flavor: agentId, path: '/workspace',
      ...(connected ? { modelSelectionIntentV2: { v: 2, updatedAt: 10,
        ref: { source: 'connected_account', purpose, endpointTemplateId: 'route',
          agentTargetKey: 'agent:happier.agent.codex/codex', modelId: 'provider/model' } } } : {}),
      ...('provider' in selection ? { modelSelectionIntentV2: { v: 2, updatedAt: 10, ref: { source: 'account_provider_connection',
        providerConnectionId: 'my-connection', agentTargetKey: 'agent:happier.agent.codex/codex', modelId: 'provider/model' } } } : {}),
      ...(configured ? {
      runtimeDescriptorV1: { v: 1, agentId, agent: { definitionId } },
      acpConfiguredBackendV1: { v: 1, updatedAt: 1, backendId: definitionId, title: 'Foldseed' } } : {}) }),
    effectiveAccess: { v: 1, level: 'owner', sources: [],
      capabilities: projectSessionAccessCapabilitiesV1({ owner: true, grants: [] }) } });
  const inventory = MachinesAgentsListOutputSchema.parse({ items: [{ agentId: configured ? 'happier.agent.custom-acp/custom-acp' : agentId, definitionId, title: 'Agent',
    installed: true, version: null, latestVersion: null, update: { supported: false, command: null },
    signIn, platform: { supported: true }, dependencies: [],
    install: { available: false, mode: 'none', sizeBytes: null, guideUrl: null } }] });
  vi.spyOn(axios, 'get').mockImplementation(async url => {
    const path = new URL(String(url)).pathname;
    if (path === '/v1/account/encryption/currentness') return { status: 200, data: createAccountEncryptionCurrentnessFixture() };
    if (path === `/v2/sessions/${sessionId}`) return { status: 200, data: { session: row } };
    if (path === '/v1/machines/machine-1') return { status: 200, data: { machine: { id: 'machine-1', active: true,
      revokedAt: null, replacedByMachineId: null, access: { custodian: { accountId: 'owner', displayName: 'Owner' },
        role: 'manage', resourceMode: 'plain', accessState: 'ready' } } } };
    throw new Error(`Unexpected HTTP read ${path}`);
  });
  const result = await getSessionStatus({ credentials: { token: 'token', encryption: null },
    idOrPrefix: sessionId, live: false, readiness: true,
    readReadinessInventory: async () => inventory });
  expect(result).toMatchObject({ ok: true, readiness: { agent: { agentId, current: true, state } } });
  if (connected) expect(result).toMatchObject({ ok: true, readiness: {
    status: 'unknown', cause: 'credential', reason: 'personal_credential_readiness_unknown',
    credential: { kind: 'personal', purpose, usable: null, repair: null },
  } });
  if (result.ok) expect(SessionStatusResultSchema.parse(result)).toEqual(result);
});

it.each([
  { serviceId: null, expectedState: 'ready' },
  { serviceId: 'happier.agent.codex/openai-codex', expectedState: 'ready' },
  { serviceId: 'acme.auth/subscription', expectedState: 'unknown' },
] as const)('projects inactive Team Session readiness for retained binding $serviceId', async ({ serviceId, expectedState }) => {
  const sessionId = 'c123456789012345678901234';
  const team = { teamId: 'muse-team', resourceId: 'muse-resource', deliveryMode: 'brokered' } as const;
  const row = createSessionRecordFixture({ id: sessionId, active: false, encryptionMode: 'plain',
    metadata: JSON.stringify({ machineId: 'machine-1', flavor: 'codex', path: '/workspace',
      ...(serviceId ? { connectedServices: { v: 2, bindingsByServiceId: {
        [serviceId]: { source: 'connected', selection: 'profile', profileId: 'retained-profile' },
      } } } : {}),
      modelSelectionIntentV2: { v: 2, updatedAt: 10, ref: { source: 'team_resource', ...team,
        expectedResourceRevision: 2, agentTargetKey: 'agent:happier.agent.codex/codex', modelId: 'muse-spark-1.3-contributor' } } }),
    acceptedTeamCredentialBinding: { v: 1, slot: { kind: 'provider_model' }, ...team, expectedResourceRevision: 4 },
    effectiveAccess: { v: 1, level: 'owner', sources: [],
      capabilities: projectSessionAccessCapabilitiesV1({ owner: true, grants: [] }) } });
  const inventory = MachinesAgentsListOutputSchema.parse({ items: [{ agentId: 'codex', title: 'Codex',
    installed: true, version: null, latestVersion: null, update: { supported: false, command: null },
    signIn: { status: 'signedOut', loginSupport: 'login_terminal' }, platform: { supported: true }, dependencies: [],
    install: { available: false, mode: 'none', sizeBytes: null, guideUrl: null } }] });
  vi.spyOn(axios, 'get').mockImplementation(async url => {
    const path = new URL(String(url)).pathname;
    if (path === '/v1/account/encryption/currentness') return { status: 200, data: createAccountEncryptionCurrentnessFixture() };
    if (path === `/v2/sessions/${sessionId}`) return { status: 200, data: { session: row } };
    if (path === '/v1/machines/machine-1') return { status: 200, data: { machine: { id: 'machine-1', active: true,
      revokedAt: null, replacedByMachineId: null, access: { custodian: { accountId: 'owner', displayName: 'Owner' },
        role: 'manage', resourceMode: 'plain', accessState: 'ready' } } } };
    throw new Error(`Unexpected HTTP read ${path}`);
  });
  const resource: TeamCredentialResourceCatalogEntryV1 = {
    id: team.resourceId, teamId: team.teamId, resourceRevision: 4, displayName: null, sourceOwnerDisplayName: null,
    readiness: { kind: 'available' }, recoveryAction: null, mayBroker: true, mayReceiveDirect: false,
    allowedRoutes: ['brokered'], directMaterialState: 'never_delivered', sessionUsePolicy: null,
    sourcePresentation: null, providerModels: [], connectedServiceSelections: [],
  };
  const readReadinessInventory: SessionReadinessInventoryReader = async (_input, providerIsolation) => {
    providerIsolation?.reportSuppression(['openai-codex']);
    return inventory;
  };
  const result = await getSessionStatus({ credentials: { token: 'token', encryption: null },
    idOrPrefix: sessionId, live: false, readiness: true, readReadinessInventory,
    readReadinessTeamProviderResources: async () => [resource] });
  expect(result).toMatchObject({ ok: true, readiness: { status: expectedState, cause: expectedState === 'ready' ? null : 'agent',
    credential: { kind: 'team', teamId: team.teamId, resourceId: team.resourceId, readiness: { kind: 'available' } },
    agent: { agentId: 'codex', current: true, state: expectedState, repair: null } } });
  if (result.ok) expect(SessionStatusResultSchema.parse(result)).toEqual(result);
});

it.each(['profile', 'pool', 'native', 'malformed'] as const)('projects the Session Connected selection without credentials: %s', async kind => {
  const sessionId = 'c123456789012345678901234';
  const connectedServices = { v: 2, bindingsByServiceId: kind === 'native' ? {} : {
    'acme.auth/subscription': kind === 'pool'
      ? { source: 'connected', selection: 'group', groupId: 'session-pool', profileId: 'current-member' }
      : { source: 'connected', selection: 'profile', profileId: 'session-selected',
        ...(kind === 'malformed' ? { accessToken: 'must-never-escape' } : {}) },
  } };
  const row = createSessionRecordFixture({ id: sessionId, encryptionMode: 'plain',
    metadata: JSON.stringify({ machineId: 'machine-1', connectedServices, environmentVariables: { PRIVATE: 'must-never-escape' } }) });
  vi.spyOn(axios, 'get').mockImplementation(async url => {
    const path = new URL(String(url)).pathname;
    if (path === '/v1/account/encryption/currentness') return { status: 200, data: createAccountEncryptionCurrentnessFixture() };
    if (path === `/v2/sessions/${sessionId}`) return { status: 200, data: { session: row } };
    throw new Error(`Unexpected HTTP read ${path}`);
  });
  const result = await getSessionStatus({ credentials: { token: 'token', encryption: null }, idOrPrefix: sessionId, live: false });
  expect(result.ok).toBe(true);
  if (kind === 'malformed') expect(result).not.toHaveProperty('connectedServices');
  else expect(result).toMatchObject({ connectedServices: kind === 'pool' ? { v: 2, bindingsByServiceId: {
    'acme.auth/subscription': { source: 'connected', selection: 'group', groupId: 'session-pool' },
  } } : connectedServices });
  if (kind === 'pool') expect(JSON.stringify(result)).not.toContain('current-member');
  expect(JSON.stringify(result)).not.toContain('must-never-escape');
  if (result.ok) expect(SessionStatusResultSchema.parse(result)).toEqual(result);
});

it.each(['in_progress', 'completed'] as const)('reports the same connected conversation readiness to the CLI and a signed Session caller: %s', async latestTurnStatus => {
  const sessionId = 'c123456789012345678901234';
  const activeAt = Date.now();
  const row = createSessionRecordFixture({ id: sessionId, encryptionMode: 'plain', active: true, activeAt,
    latestTurnStatus, latestTurnStatusObservedAt: activeAt,
    metadata: JSON.stringify({ machineId: 'machine-1', flavor: 'codex', path: '/workspace', connectedServices: {
      v: 2, bindingsByServiceId: { 'acme.auth/subscription': { source: 'connected', selection: 'profile', profileId: 'selected' } },
    } }),
    effectiveAccess: { v: 1, level: 'owner', sources: [],
      capabilities: projectSessionAccessCapabilitiesV1({ owner: true, grants: [] }) } });
  const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-root', binding: {
    accountId: 'requester', authentication: { kind: 'account', tokenEpoch: 1 }, serverIdentityId: 'home',
    machineId: 'machine-1', custodianAccountId: 'host', installationId: 'installed',
    actionId: 'session.status.get', requestId: 'status', requestEnvelopeDigest: 'a'.repeat(43),
    target: { kind: 'session', sessionId },
  } });
  const http = vi.spyOn(axios, 'get').mockImplementation(async url => {
    const path = new URL(String(url)).pathname;
    if (path === '/v1/account/encryption/currentness') return { status: 200, data: createAccountEncryptionCurrentnessFixture() };
    if (path === `/v2/sessions/${sessionId}`) return { status: 200, data: { session: row } };
    if (path === '/v1/machines/machine-1') return { status: 200, data: { machine: { id: 'machine-1', active: true,
      revokedAt: null, replacedByMachineId: null, access: { custodian: { accountId: 'host', displayName: 'Host' },
        role: 'manage', resourceMode: 'plain', accessState: 'ready' } } } };
    throw new Error(`Unexpected HTTP read ${path}`);
  });
  const inventory = vi.fn(async () => MachinesAgentsListOutputSchema.parse({ items: [{ agentId: 'codex', title: 'Codex',
    installed: true, version: null, latestVersion: null, update: { supported: false, command: null },
    signIn: { status: 'signedIn', loginSupport: 'login_terminal' }, platform: { supported: true }, dependencies: [],
    install: { available: false, mode: 'none', sizeBytes: null, guideUrl: null } }] }));
  const input = { credentials: { token: 'host-token', encryption: null }, idOrPrefix: sessionId,
    live: false, readiness: true, readReadinessInventory: inventory };
  const cli = await getSessionStatus(input);
  const agent = await getSessionStatus({ ...input, authorization,
    resolveAuthorizationHeaders: () => ({ Authorization: 'Bearer requester-bound-read' }) });
  const runtime = latestTurnStatus === 'in_progress' ? 'working' : 'idle';
  for (const result of [cli, agent]) expect(result).toMatchObject({ ok: true, awareness: { freshness: 'live', runtime },
    readiness: { status: 'ready', machine: { status: 'ready', machineId: 'machine-1' },
      agent: { state: 'ready', current: true, observedAtMs: activeAt } } });
  if (cli.ok && agent.ok) expect(cli.readiness).toEqual(agent.readiness);
  expect(http.mock.calls.some(([url]) => new URL(String(url)).pathname.startsWith('/v1/machines'))).toBe(false);
  expect(inventory).not.toHaveBeenCalled();
});

it('uses the Home CONNECT route for live status and falls back when it refuses the socket', async () => {
  const sessionId = 'c123456789012345678901234';
  const now = Date.now();
  const question = { tool: 'AskUserQuestion', kind: 'user_action', arguments: { questions: [] }, createdAt: now };
  const row = createSessionRecordFixture({ id: sessionId, share: null, active: true, activeAt: now,
    encryptionMode: 'plain', agentState: JSON.stringify({ requests: { snapshot: question } }) });
  vi.spyOn(axios, 'get').mockImplementation(async url => {
    const path = new URL(String(url)).pathname;
    if (path === '/v1/account/encryption/currentness') return { status: 200, data: createAccountEncryptionCurrentnessFixture() };
    if (path === `/v2/sessions/${sessionId}`) return { status: 200, data: { session: row } };
    throw new Error(`Unexpected HTTP read ${path}`);
  });
  const home = createServer();
  const proxy = createServer();
  const listen = async (server: typeof home) => {
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing listener');
    return address.port;
  };
  const io = new SocketIoServer(home, { path: '/v1/updates/' });
  io.on('connection', socket => {
    socket.emit('update', { id: 'live-update', seq: 1, createdAt: now + 1, body: {
      t: 'update-session', id: sessionId, agentState: { version: 1,
        value: JSON.stringify({ requests: { live: { ...question, createdAt: now + 1 } } }) },
    } });
  });
  const [homePort, proxyPort] = await Promise.all([listen(home), listen(proxy)]);
  const authority = `fixture-home.invalid:${homePort}`;
  const refusedAuthority = `refused-home.invalid:${homePort}`;
  const requestedAuthorities: string[] = [];
  const upstreams = new Set<Socket>();
  proxy.on('connect', (request, downstream, head) => {
    requestedAuthorities.push(request.url ?? '');
    if (request.url !== authority) {
      downstream.end('HTTP/1.1 502 Bad Gateway\r\n\r\n');
      return;
    }
    const upstream = connect(homePort, '127.0.0.1', () => {
      downstream.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length) upstream.write(head);
      downstream.pipe(upstream).pipe(downstream);
    });
    upstreams.add(upstream);
    upstream.on('error', () => downstream.destroy());
    upstream.on('close', () => { upstreams.delete(upstream); downstream.destroy(); });
    downstream.on('error', () => upstream.destroy());
    downstream.on('close', () => upstream.destroy());
  });
  vi.stubEnv('HTTP_PROXY', `http://127.0.0.1:${proxyPort}`);
  vi.stubEnv('NO_PROXY', '');
  vi.stubEnv('no_proxy', '');
  vi.stubEnv('HAPPIER_SESSION_STATUS_LIVE_WAIT_MS', '2000');
  const status = (homeAuthority: string) => runWithServerHttpBaseUrl(`http://${homeAuthority}`, () => getSessionStatus({
    credentials: { token: 'fixture', encryption: null }, idOrPrefix: sessionId, live: true,
  }));
  try {
    await expect(status(authority)).resolves.toMatchObject({ ok: true, pendingRequests: [{ requestId: 'live' }] });
    await vi.waitFor(() => expect(io.sockets.sockets.size).toBe(0));
    expect(requestedAuthorities).toContain(authority);
    await expect(status(refusedAuthority)).resolves.toMatchObject({ ok: true, pendingRequests: [{ requestId: 'snapshot' }] });
    expect(requestedAuthorities).toContain(refusedAuthority);
    expect(io.sockets.sockets.size).toBe(0);
  } finally {
    vi.unstubAllEnvs();
    for (const upstream of upstreams) upstream.destroy();
    await io.close();
    await new Promise<void>(resolve => proxy.close(() => resolve()));
  }
});

it('never widens a protected status read to a live socket using the host token', async () => {
  const sessionId = 'c123456789012345678901234';
  const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-root', binding: {
    accountId: 'requester', authentication: { kind: 'account', tokenEpoch: 1 }, serverIdentityId: 'home',
    machineId: 'machine', custodianAccountId: 'host', installationId: 'installed',
    actionId: 'session.status.get', requestId: 'status', requestEnvelopeDigest: 'a'.repeat(43),
    target: { kind: 'session', sessionId },
  } });
  const row = createSessionRecordFixture({ id: sessionId, encryptionMode: 'plain', metadata: '{}' });
  vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
    expect(config?.headers?.Authorization).toBe('Bearer requester-bound-read');
    const path = new URL(String(url)).pathname;
    if (path === '/v1/account/encryption/currentness') return { status: 200, data: createAccountEncryptionCurrentnessFixture() };
    if (path === `/v2/sessions/${sessionId}`) return { status: 200, data: { session: row } };
    throw new Error(`Unexpected HTTP read ${path}`);
  });
  const socket = vi.spyOn(sessionSockets, 'createSessionScopedSocketConnection').mockImplementation(() => {
    throw new Error('An unscoped live socket must not be opened');
  });
  expect(await getSessionStatus({ credentials: { token: 'host-token', encryption: null },
    idOrPrefix: sessionId, live: true, authorization,
    resolveAuthorizationHeaders: () => ({ Authorization: 'Bearer requester-bound-read' }),
  })).toMatchObject({ ok: true, session: { id: sessionId } });
  expect(socket).not.toHaveBeenCalled();
});

it.each([true, false])('distinguishes saved setup from current invocation permission (%s)', async allowed => {
  const sessionId = 'c123456789012345678901234';
  const row = createSessionRecordFixture({ id: sessionId, encryptionMode: 'plain',
    metadata: JSON.stringify({ machineId: 'machine-1', flavor: 'codex', path: '/workspace' }),
    effectiveAccess: { v: 1, level: allowed ? 'owner' : 'view', sources: [],
      capabilities: projectSessionAccessCapabilitiesV1({ owner: allowed, grants: [] }) } });
  vi.spyOn(axios, 'get').mockImplementation(async url => {
    const path = new URL(String(url)).pathname;
    if (path === '/v1/account/encryption/currentness') return { status: 200, data: createAccountEncryptionCurrentnessFixture() };
    if (path === `/v2/sessions/${sessionId}`) return { status: 200, data: { session: row } };
    throw new Error(`Unexpected HTTP read ${path}`);
  });
  const result = await getSessionStatus({ credentials: { token: 'token', encryption: null },
    idOrPrefix: sessionId, live: false, readiness: true });
  expect(result).toMatchObject({ ok: true, readiness: { v: 1, configured: true,
    status: allowed ? 'unknown' : 'unavailable', cause: allowed ? 'machine' : 'invocation',
    invocation: { capabilities: { submitAgentInput: allowed } },
    machine: { status: 'unknown', machineId: 'machine-1' }, agent: null,
    credential: { kind: 'not_required' } } });
  if (result.ok) expect(SessionStatusResultSchema.parse(result)).toEqual(result);
});

it('does not acquire inventory when readiness was not requested', async () => {
  const sessionId = 'c123456789012345678901234';
  const row = createSessionRecordFixture({ id: sessionId, encryptionMode: 'plain', metadata: '{}' });
  const requests: string[] = [];
  const readReadinessInventory = vi.fn(async () => MachinesAgentsListOutputSchema.parse({ items: [] }));
  vi.spyOn(axios, 'get').mockImplementation(async url => {
    const path = new URL(String(url)).pathname;
    requests.push(path);
    if (path === '/v1/account/encryption/currentness') return { status: 200, data: createAccountEncryptionCurrentnessFixture() };
    if (path === `/v2/sessions/${sessionId}`) return { status: 200, data: { session: row } };
    throw new Error(`Unexpected HTTP read ${path}`);
  });
  const result = await getSessionStatus({ credentials: { token: 'token', encryption: null }, idOrPrefix: sessionId, live: false,
    readReadinessInventory });
  expect(result.ok).toBe(true);
  expect(result).not.toHaveProperty('readiness');
  expect(readReadinessInventory).not.toHaveBeenCalled();
  expect(requests).not.toContain('/v1/machines');
});

it('reads only the Session Machine host facts for readiness, independent of the Account fleet', async () => {
  const sessionId = 'c123456789012345678901234';
  const row = createSessionRecordFixture({ id: sessionId, encryptionMode: 'plain',
    metadata: JSON.stringify({ machineId: 'machine-1', flavor: 'codex', path: '/workspace' }),
    effectiveAccess: { v: 1, level: 'owner', sources: [],
      capabilities: projectSessionAccessCapabilitiesV1({ owner: true, grants: [] }) } });
  const machineRow = (id: string) => ({ id, active: true, revokedAt: null, replacedByMachineId: null,
    metadata: JSON.stringify({ displayName: id, host: id, platform: 'linux' }),
    access: { custodian: { accountId: 'owner', displayName: 'Owner' }, role: 'manage', resourceMode: 'plain', accessState: 'ready' } });
  const fleet = ['machine-1', ...Array.from({ length: 128 }, (_, index) => `unrelated-${index}`)].map(machineRow);
  const served = { rows: 0, fullProjectionReads: 0 };
  vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
    const path = new URL(String(url)).pathname;
    const hostFacts = (config?.headers as Record<string, unknown> | undefined)?.Accept
      === 'application/json;happier-machine-projection=host-facts';
    if (path === '/v1/account/encryption/currentness') return { status: 200, data: createAccountEncryptionCurrentnessFixture() };
    if (path === `/v2/sessions/${sessionId}`) return { status: 200, data: { session: row } };
    if (path === '/v1/machines' || path.startsWith('/v1/machines/')) {
      const rows = path === '/v1/machines' ? fleet : fleet.filter(machine => path === `/v1/machines/${machine.id}`);
      served.rows += rows.length;
      if (!hostFacts) served.fullProjectionReads += 1;
      const projected = hostFacts ? rows.map(({ metadata: _metadata, ...facts }) => facts) : rows;
      return { status: 200, data: path === '/v1/machines' ? projected : { machine: projected[0] } };
    }
    throw new Error(`Unexpected HTTP read ${path}`);
  });
  const inventory = MachinesAgentsListOutputSchema.parse({ items: [{ agentId: 'codex', title: 'Codex',
    installed: true, version: null, latestVersion: null, update: { supported: false, command: null },
    signIn: { status: 'signedIn', loginSupport: 'login_terminal' }, platform: { supported: true }, dependencies: [],
    install: { available: false, mode: 'none', sizeBytes: null, guideUrl: null } }] });
  const result = await getSessionStatus({ credentials: { token: 'token', encryption: null },
    idOrPrefix: sessionId, live: false, readiness: true, readReadinessInventory: async () => inventory,
    // A requester-bound status read: the owner display-projection write is not part of this contract.
    resolveAuthorizationHeaders: () => ({ Authorization: 'Bearer token' }) });
  expect(result).toMatchObject({ ok: true, readiness: { machine: { machineId: 'machine-1' },
    agent: { agentId: 'codex', current: true, state: 'ready' } } });
  expect(served).toEqual({ rows: 1, fullProjectionReads: 0 });
});
