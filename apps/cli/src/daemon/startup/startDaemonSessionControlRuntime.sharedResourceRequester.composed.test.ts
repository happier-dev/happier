import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import axios from 'axios';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import { mcpPluginItemIdV1 } from '@happier-dev/protocol/mcp/servers/settingsV1';
import type { startDaemonControlServer } from '@/daemon/controlServer';
import { createInstalledProjectAgentDaemonFixture } from '@/daemon/testkit/installedProjectAgentDaemonFixture';
import { prepareRunnerDaemonPluginServices } from '@/agent/runtime/session/process/runnerDaemonPluginServices';
import { decodeRunnerDaemonPluginServiceWireValueV1 } from '@/agent/runtime/session/process/agentRuntimeDaemonPluginServicesProtocol';
import { createUnavailablePluginServices } from '@/plugins/runtime/invocation/services/unavailable';
import { createPluginReloadController } from '@/plugins/runtime/reload/controller';
import { createPluginManifestV2Fixture } from '@/plugins/testkit/manifestV2Fixture';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';

const boundary = vi.hoisted(() => ({ control: null as Parameters<typeof startDaemonControlServer>[0] | null, notices: [] as unknown[] }));
// Only the listening socket is replaced; the Agent's requests pass the real daemon dispatcher.
vi.mock('@/daemon/controlServer', async importOriginal => ({
  ...await importOriginal<typeof import('@/daemon/controlServer')>(),
  startDaemonControlServer: async (input: Parameters<typeof startDaemonControlServer>[0]) => {
    boundary.control = input;
    return { port: 43131, stop: async () => {} };
  },
}));
// The socket of the running Session.
vi.mock('@/session/transport/rpc/localSessionRpcChannel', async importOriginal => ({
  ...await importOriginal<typeof import('@/session/transport/rpc/localSessionRpcChannel')>(),
  publishLocalSessionCapabilityNotice: async (input: unknown) => { boundary.notices.push(input); },
}));
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); boundary.control = null; boundary.notices = []; });

/** One plugin whose shared Resource says for whom the Action behind it ran, read from each place a runner asks the daemon to run plugin code. With `refuses` it has nothing for anybody but the owner and throws. */
const askingPlugin = (answers: string, refuses: boolean) => ({
  manifest: createPluginManifestV2Fixture({ id: 'acme.project-launch', contributes: {
    agents: [{ id: 'agent', title: 'Project launch Agent', runtime: { kind: 'custom' }, primary: 'sessions',
      capabilities: { sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } } }],
    actions: [{ id: 'who', title: 'Who asks', scopes: ['global'], surfaces: ['plugin'], execution: { target: 'daemon' }, dangerLevel: 'safe', readOnly: true }],
    resources: [{ id: 'asker', source: 'dynamic', scope: 'global', kind: 'prompt', contentType: 'text/plain' }],
    promptAssets: [{ id: 'rules', kind: 'guidelines', resource: 'asker', target: { kind: 'agent', agent: 'agent' } }],
    hooks: [{ id: 'context', on: 'agent.composition.resolve', category: 'augmentation', scope: 'agent', executionKind: 'augment' },
      { id: 'started', on: 'executionRun.started', category: 'lifecycle', scope: 'session', executionKind: 'observe' }],
    mcp: { servers: [{ id: 'tools', title: 'Tools', kind: 'dynamic', sessionScope: 'session' },
      { id: 'other', title: 'Other', kind: 'dynamic', sessionScope: 'session' }] },
  } }),
  files: { 'agent.mjs': `export function factory() { return { sessions: { open() { throw new Error('No Agent open here'); } } }; }`,
    'daemon.mjs': `import { writeFile } from 'node:fs/promises';
      import { factory } from './agent.mjs';
      const ask = async services => new TextDecoder().decode((await services.resources.read('asker')).bytes);
      const keep = async services => { await writeFile(${JSON.stringify(answers)}, await ask(services).catch(error => error.code)); };
      const none = async () => ({ items: [] });
      export function activate(api) {
        api.agents.register('agent', factory, { sessionRunnerFactory: { module: './agent.mjs', export: 'factory', runtimeApiVersion: 1 } });
        api.actions.register('who', async (_input, context) => context.requesterAccount?.accountId ?? 'nobody else');
        api.resources.registerDynamicResource('asker', { observe: () => ({ dispose() {} }), async read({ readAction }) {
          const outcome = await readAction({ pluginId: 'acme.project-launch', localId: 'who' }, {});
          if (${refuses} && outcome.result !== 'nobody else') throw new Error('Only for the owner');
          return outcome.ok ? outcome.result : outcome.errorCode;
        } });
        api.hooks.register('context', async (_event, { services }) => ({ additionalInstructions: await ask(services) }));
        api.hooks.register('started', async (_event, { services }) => { await keep(services); });
        const server = listTools => ({ listTools, listResources: none, listResourceTemplates: none, listPrompts: none, async dispose() {},
          async callTool() { return {}; }, async readResource() { return { contents: [] }; },
          async subscribeResource() { return { dispose() {} }; }, async getPrompt() { return { messages: [] }; } });
        api.mcp.registerServer('tools', server(async (_request, { services }) => { await keep(services); await ask(services); return { items: [] }; }));
        api.mcp.registerServer('other', server(none));
      }` },
});

const open = async (session: 'guest' | 'owner', refuses = false) => {
  const directory = await mkdtemp(join(tmpdir(), 'happier-who-asks-'));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  const answers = join(directory, 'answer');
  const installed = { token: `e30.${Buffer.from(JSON.stringify({ sub: 'custodian',
    provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } })).toString('base64url')}.signature`, encryption: null };
  const h = await createInstalledProjectAgentDaemonFixture(() => boundary.control, undefined, false, askingPlugin(answers, refuses), createPluginReloadController(), {
    credentials: installed, accountActionCredentials: installed, machineAccess: { custodianAccountId: 'custodian', role: 'manage', admitted: true },
    resolveCurrentMachineExecutionOriginContext: async () => ({ machineId: 'machine', serverIdentityId: 'srv_installed_project_fixture' }),
    agentIsolation: { read: () => ({ enabled: false, status: { kind: 'disabled' }, workspaceRoots: [] }) } as never,
    mcpCatalog: { v: 1, servers: [], bindings: [] },
    additionalAccountCredentials: [installed], ...(session === 'owner' ? { ordinaryAccountSession: true } : {}), pluginRuntimeOptions: { accountStorageDependencies: { readCredentials: async () => installed } } });
  return { h, answers };
};
const serverIds = ['tools', 'other'].map(localId => mcpPluginItemIdV1({ pluginId: 'acme.project-launch', localId }));

it.each([
  ["a guest's Session", 'guest', undefined, 'requester'],
  ["the owner's Session", 'owner', undefined, 'nobody else'],
  ["a guest's Run in the owner's Session", 'owner', 'guest', 'requester'],
  ["the owner's Run in a guest's Session", 'guest', 'owner', 'nobody else'],
  ["a Run of nobody known in the owner's Session", 'owner', null, null],
] as const)('reads a shared plugin Resource for the person of %s', async (_title, session, person, expected) => {
  const { h, answers } = await open(session);
  const guest = h.requester.bootstrap.attribution;
  let snapshotId: string | undefined;
  if (person !== undefined) {
    const snapshot = await h.dispatch({ kind: 'execution_run.snapshot.acquire_v1', backendTarget: { kind: 'backend', backendId: h.retainedAgent.agentId },
      nativeRequester: person && { kind: 'isolated', separationRequired: person === 'guest', requester: person === 'guest' ? guest : { ...guest, accountId: 'custodian' } } });
    if (!snapshot.ok || snapshot.result.kind !== 'execution_run.snapshot') throw new Error(`Missing admitted Run snapshot: ${JSON.stringify(snapshot)}`);
    snapshotId = snapshot.result.snapshotId;
  }
  const contribute = async (request: Extract<Parameters<typeof h.dispatch>[0], { kind: 'turn_contributions.resolve' }>['request']) => {
    const response = await h.dispatch({ kind: 'turn_contributions.resolve', requestId: randomUUID(), request }, snapshotId);
    if (!response.ok) return { refused: response.error.code };
    if (response.result.kind !== 'turn_contributions' || response.result.status !== 'resolved') throw new Error('Missing contributions');
    return response.result.contributions;
  };
  const invocationId = 'who-asks';
  try {
    const services = await prepareRunnerDaemonPluginServices({ invocationId, signal: h.signal, ...(snapshotId ? { executionRunCwd: h.cwd } : {}),
      local: createUnavailablePluginServices(), dispatch: async operation => {
        const response = await h.dispatch(operation, snapshotId);
        if (!response.ok) throw Object.assign(new Error(response.error.message), { code: response.error.code });
        if (response.result.kind !== 'plugin_services.result_v1') throw new Error('Missing invocation service result');
        return decodeRunnerDaemonPluginServiceWireValueV1(response.result.value);
      } });
    const agentRead = services.resources.read('asker').then(value => new TextDecoder().decode(value.bytes), (error: { code?: string }) => error.code);
    expect.soft(await agentRead, 'Agent code').toBe(expected ?? 'plugin_resource_context_unavailable');
    const prompt = await contribute({ kind: 'prompt' });
    if (expected === null) expect.soft(prompt, 'prompt').toMatchObject({ promptAssetBlocks: [], optionalPromptAssetsUnavailable: true });
    else expect.soft(prompt, 'prompt').toMatchObject({ promptAssetBlocks: [{ text: expected }] });
    // A hook has no way to say that nobody knows for whom a Run works.
    if (expected === null) return;
    expect.soft(await contribute({ kind: 'composition', runtimeFamily: 'hostSession' }), 'composition hook')
      .toMatchObject({ additionalInstructions: [{ text: expected }] });
    const observed = await contribute({ kind: 'lifecycleHook', event: { hookVersion: 1, eventId: 'executionRun.started', category: 'lifecycle', scope: 'session',
      timestampMs: 1, happySessionId: h.sessionId, payload: { timestampMs: 1, runId: 'run', intent: 'review', runtimeTargetKeys: ['agent:agent'], retentionPolicy: 'ephemeral',
        runClass: 'bounded', ioMode: 'request_response' } } } as Parameters<typeof contribute>[0]);
    expect(observed).toMatchObject({ result: { outcomes: [{ status: 'fulfilled' }] } });
    expect.soft(await readFile(answers, 'utf8'), 'lifecycle hook').toBe(expected);
    if (snapshotId) return;
    await writeFile(answers, '');
    const preparationId = randomUUID();
    const prepared = await h.dispatch({ kind: 'mcp.plugin.prepare', preparationId, directory: h.cwd, catalog: { bindings: [] } });
    expect(prepared).toMatchObject({ ok: true });
    await h.dispatch({ kind: 'mcp.plugin.materialize', preparationId, servers: [{ id: serverIds[0]!,
      name: 'tools', transport: { kind: 'http', url: 'http://127.0.0.1/' } }] });
    await h.dispatch({ kind: 'mcp.plugin.close', preparationId });
    expect.soft(await readFile(answers, 'utf8'), 'MCP server').toBe(expected);
  } finally {
    await h.dispatch({ kind: 'plugin_services.close_v1', ...h.operationBase(invocationId) }, snapshotId);
    if (snapshotId) await h.dispatch({ kind: 'execution_run.snapshot.release_v1', snapshotId });
  }
}, 120_000);

it.each([
  ['answers the guest', false, 'requester'],
  ['refuses the guest', true, 'plugin_resource_io_failed'],
] as const)("prepares the tool servers of a guest's protected Session when one %s", async (_title, refuses, answer) => {
  const { h, answers } = await open('guest', refuses);
  const readHome = vi.mocked(axios.get).getMockImplementation()!;
  vi.mocked(axios.get).mockImplementation(async (url, options) => new URL(String(url)).pathname !== `/v2/sessions/${h.sessionId}` ? await readHome(url, options)
    : { status: 200, data: { session: createSessionRecordFixture({ id: h.sessionId, encryptionMode: 'plain', dataEncryptionKey: null, share: null,
      metadata: JSON.stringify({ machineId: 'machine', mcpSelectionV1: { v: 1, managedServersEnabled: true, forceIncludeServerIds: serverIds, forceExcludeServerIds: [] } }) }) } });
  vi.stubEnv('HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT', '1');
  const response = await h.dispatch({ kind: 'admitted_facts.read', demand: { kind: 'selected_mcp' } });
  expect.soft(await readFile(answers, 'utf8')).toBe(answer);
  if (!response.ok) throw new Error(JSON.stringify(response));
  const { facts } = response.result as unknown as { facts: { mcpServerIdentities: Record<string, { serverId: string }> } };
  expect.soft(Object.values(facts.mcpServerIdentities).map(identity => identity.serverId).sort()).toEqual((refuses ? serverIds.slice(1) : [...serverIds]).sort());
  expect.soft(boundary.notices).toMatchObject(refuses ? [{ notice: { items: [{ kind: 'mcp_server', itemId: serverIds[0], detail: 'mcp_list_failed' }] } }] : []);
}, 120_000);

it.each(['owner', 'guest'] as const)("leaves out only the plugin parts that refuse the person of the %s's Session", async session => {
  const { h } = await open(session, true);
  const prompt = await h.dispatch({ kind: 'turn_contributions.resolve', requestId: randomUUID(), request: { kind: 'prompt' } });
  expect.soft(prompt, 'prompt').toMatchObject({ ok: true, result: { contributions: session === 'owner' ? { promptAssetBlocks: [{ text: 'nobody else' }] }
    : { promptAssetBlocks: [], optionalPromptAssetsUnavailable: true } } });
  const preparationId = randomUUID();
  expect(await h.dispatch({ kind: 'mcp.plugin.prepare', preparationId, directory: h.cwd, catalog: { bindings: [] } })).toMatchObject({ ok: true });
  const materialized = await h.dispatch({ kind: 'mcp.plugin.materialize', preparationId, servers: serverIds.map(id => ({ id, name: id,
    transport: { kind: 'http' as const, url: 'http://127.0.0.1/' } })) });
  await h.dispatch({ kind: 'mcp.plugin.close', preparationId });
  expect.soft(materialized, 'tool servers').toMatchObject({ ok: true });
  const { servers } = (materialized as unknown as { result?: { servers?: readonly { id: string }[] } }).result ?? {};
  expect.soft(servers?.map(({ id }) => id).sort()).toEqual((session === 'owner' ? [...serverIds] : serverIds.slice(1)).sort());
}, 120_000);
