import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { expect, it, onTestFinished } from 'vitest';

import type { ActionExecuteResult } from '@happier-dev/protocol/actions';
import { WorkflowEventsListOutputV1Schema } from '@happier-dev/protocol/actions/specs/workflowEvents';
import { PluginEventAutomationSetupResultV1Schema } from '@happier-dev/protocol/automations/automationEventSetupResultV1';
import { MCP_EVENTS_EXTENSION_ID, MCP_SUBSCRIPTION_ID_META_KEY, SEP3415_MCP_EVENTS_PLUGIN_ID_V1 } from '@happier-dev/protocol/mcp/protocol2026V1';
import { MCP_SERVER_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/protocol/mcp/servers/actionSchemasV1';
import { WorkflowRunListResultV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { WorkflowTriggerListResultV1Schema, WorkflowTriggerWriteResultV1Schema } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';

import { buildMcpEventContributionLocalId } from '../../../../apps/cli/src/mcp/events/projectMcpEventsToAutomationCatalog';
import { startProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { createRunDirs } from '../../src/testkit/runDir';
import { waitFor } from '../../src/testkit/timing';
import { runCliJson } from '../../src/testkit/uiE2e/cliJson';

const run = createRunDirs({ runLabel: 'core' });
const eventName = 'workflow.history-gap';
const firstCursor = 'first-delivered-cursor';
const unverifiedCursor = 'peer-truncated-cursor';

async function startPushEventPeer() {
  type Request = { id?: string | number; method: string; params?: { protocolVersion?: string; cursor?: string } };
  const methods: string[] = [];
  const streams: Array<Readonly<{
    requestedCursor: string | null;
    event: (eventId: string, cursor: string) => void;
    terminate: () => void;
  }>> = [];
  const server = createServer(async (request, response) => {
    if (request.method !== 'POST' || request.url !== '/mcp') {
      response.writeHead(405).end();
      return;
    }
    request.setEncoding('utf8');
    let body = '';
    for await (const chunk of request) body += chunk;
    const { id, method, params } = JSON.parse(body) as Request;
    methods.push(method);
    if (id === undefined) {
      response.writeHead(202).end();
      return;
    }
    const reply = (result: Record<string, unknown>) => response.writeHead(200, { 'content-type': 'application/json' })
      .end(JSON.stringify({ jsonrpc: '2.0', id, ...result }));
    switch (method) {
      case 'initialize':
        reply({ result: { protocolVersion: params?.protocolVersion, serverInfo: { name: eventName, version: '1' },
          capabilities: { tools: {}, experimental: { [MCP_EVENTS_EXTENSION_ID]: { listChanged: true } } } } });
        return;
      case 'tools/list':
        reply({ result: { tools: [] } });
        return;
      case 'events/list':
        reply({ result: { events: [{ name: eventName, description: 'Socket History event', delivery: ['push'] }] } });
        return;
      case 'events/stream':
        break;
      default:
        reply({ error: { code: -32601, message: 'Method not found' } });
        return;
    }
    const requestedCursor = params?.cursor ?? null;
    const truncated = streams.length > 0;
    const notify = (name: string, params: Record<string, unknown>) => {
      response.write(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', method: `notifications/events/${name}`,
        params: { ...params, _meta: { [MCP_SUBSCRIPTION_ID_META_KEY]: String(id), 'io.modelcontextprotocol/related-request-id': id } } })}\n\n`);
    };
    response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
    notify('active', { truncated, cursor: truncated ? unverifiedCursor : requestedCursor });
    streams.push({ requestedCursor,
      event: (eventId, cursor) => notify('event', { name: eventName, eventId, cursor,
        timestamp: new Date().toISOString(), data: {} }),
      terminate: () => { notify('terminated', {}); response.end(); },
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  onTestFinished(async () => {
    const closed = once(server, 'close');
    server.close();
    server.closeAllConnections();
    await closed;
  });
  return { url: `http://127.0.0.1:${address.port}/mcp`, methods, streams };
}

function actionResult(actionId: string, result: ActionExecuteResult) {
  if (!result.ok) throw new Error(`${actionId} refused (${result.errorCode})`);
  return result.result;
}

it('retains the socket history gap when a later event produces a Run', async ({ task }) => {
  const peer = await startPushEventPeer();
  const features = { HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1', HAPPIER_FEATURE_WORKFLOWS__ENABLED: '1',
    HAPPIER_FEATURE_ACTIONS__APPROVALS__ENABLED: '1' };
  const testDir = run.testDir(task.name);
  const fixture = await startProjectDaemonFixture({ testDir, dbProvider: 'sqlite',
    daemonAuthentication: 'existing-terminal', personActionSurface: 'coreAction', daemonEnv: features,
    serverEnv: { ...features, HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
      HAPPIER_FEATURE_ENCRYPTION__ALLOW_ACCOUNT_OPTOUT: '1', HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'plain',
      HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: '0' } });
  onTestFinished(() => fixture.stop());
  const account = await fixture.createAccount('socket-history-owner', { encryptionMode: 'plain' });
  const machine = await fixture.enrollDaemon(account);
  const actor = await account.actionsFromEnrolledCli(machine);
  const { machineId } = machine.target;
  const project = { machineId, directory: machine.workspaceDir };
  const serverId = 'socket_history_gap';
  const catalog = MCP_SERVER_ACTION_OUTPUT_SCHEMAS_V1['mcp.servers.list'].parse(
    actionResult('mcp.servers.list', await actor.execute('mcp.servers.list', {})));
  assert(catalog.status === 'ready', `MCP catalog is ${catalog.status}`);
  expect(await actor.executeReviewed('mcp.servers.create', { expectedRevision: catalog.revision, entry: {
    id: serverId, name: serverId, transport: 'http', env: {}, remote: { url: peer.url, headers: {} },
    origin: { kind: 'machine', machineId, agentId: 'opencode' },
    createdAt: Date.now(), updatedAt: Date.now(),
  } })).toMatchObject({ ok: true, result: { status: 'updated' } });
  const beforeTest = peer.methods.length;
  const test = await runCliJson({
    testDir, cliHomeDir: machine.homeDir, serverUrl: fixture.actionServerApiUrl, webappUrl: fixture.server.baseUrl,
    env: { ...process.env, NODE_OPTIONS: fixture.sourceOptions },
    label: 'mcp.servers.test', acceptedExitCodes: [1, 2],
    launchOptions: { preferSourceEntrypoint: true, skipSharedDepsBuild: true },
    args: ['actions', 'invoke', 'mcp.servers.test', '--server-id', machine.cliServerId,
      '--machine-id', machineId, '--yes', '--input-json', JSON.stringify({ t: 'byId', serverId, ...project }), '--json'],
  });
  expect({
    action: test.ok ? test.data : { errorCode: (test.error as { code?: string } | undefined)?.code },
    peer: peer.methods.slice(beforeTest),
  }).toMatchObject({ action: { ok: true }, peer: expect.arrayContaining(['initialize', 'tools/list', 'events/list']) });

  async function readEventDeclaration() {
    const result = await actor.execute('workflow.events.list', { machineId });
    return WorkflowEventsListOutputV1Schema.parse(actionResult('workflow.events.list', result)).events
      .find(row => row.event.identity.pluginId === SEP3415_MCP_EVENTS_PLUGIN_ID_V1
        && row.event.identity.localId === buildMcpEventContributionLocalId(serverId, eventName));
  }
  await waitFor(async () => Boolean(await readEventDeclaration()), { failFast: true, context: 'Machine publishes eligible event' });
  const declaration = await readEventDeclaration();
  assert(declaration?.observationBinding && declaration.setupAction);
  const setup = await actor.execute('action.invoke', { action: declaration.setupAction.identity,
    expectedContributorOccurrenceId: declaration.setupAction.occurrenceId, input: {} }, {
    externalActionTarget: { kind: 'machine', machineId, project }, presentUserConfirmation: { actionId: 'action.invoke' },
  });
  const source = PluginEventAutomationSetupResultV1Schema.parse(actionResult('MCP event setup', setup));
  const saved = WorkflowTriggerWriteResultV1Schema.parse(actionResult('workflow.trigger.add',
    await actor.executeReviewed('workflow.trigger.add', {
      target: { kind: 'inline', definition: { version: 1, inputs: [], defaults: {},
        blocks: [{ id: 'list-projects', kind: 'action', actionId: 'projects.list', input: {} }] } },
      project,
      display: { name: 'Socket History gap', description: null },
      trigger: { kind: 'pluginEvent', enabled: true, eventRef: declaration.event.identity,
        sourceInstanceId: source.sourceInstanceId, sourceContractVersion: source.sourceContractVersion,
        sourceConfig: source.sourceConfig, displayLabel: source.displayLabel,
        observationTransport: { kind: 'socket', watcherMaterializationRef: declaration.observationBinding.materializationRef },
        filter: { v: 1, all: [{ op: 'eq', field: '/name', value: eventName }] }, maximumObservationAgeMs: null },
    })));
  assert(saved.triggerId);
  const historyAddress = { automationId: saved.set.automationId, triggerId: saved.triggerId };
  async function readTrigger() {
    const result = await actor.execute('workflow.trigger.list', historyAddress);
    const trigger = WorkflowTriggerListResultV1Schema.parse(actionResult('workflow.trigger.list', result)).sets
      .flatMap(set => set.triggers).find(row => row.id === historyAddress.triggerId);
    assert(trigger?.kind === 'pluginEvent', 'The saved plugin event trigger reopened from Home');
    return trigger;
  }
  async function readHistory() {
    const result = await actor.execute('workflow.run.list', { ...historyAddress, includeTriggerDispositions: true });
    return WorkflowRunListResultV1Schema.parse(actionResult('workflow.run.list', result));
  }
  function hasSettledRuns(history: Awaited<ReturnType<typeof readHistory>>, count: number) {
    return history.runs.length === count && history.runs.every(run => run.state === 'succeeded')
      && history.triggerDispositions?.length === count
      && history.runs.every(run => history.triggerDispositions?.some(row => row.runId === run.id && row.disposition === 'admitted_ran'));
  }
  expect((await readTrigger()).observation.kind).toBe('socket');
  expect((await readHistory()).runs).toEqual([]);
  await waitFor(() => peer.streams.length === 1, { context: 'socket subscription before first event' });
  const [firstStream] = peer.streams;
  assert(firstStream);
  expect(firstStream.requestedCursor).toBeNull();
  firstStream.event('event-a', firstCursor);
  await waitFor(async () => hasSettledRuns(await readHistory(), 1)
    && (await readTrigger()).sourceStatus?.admittedCount === 1, { failFast: true, context: 'first socket event Run and counters' });
  const [firstRun] = (await readHistory()).runs;
  assert(firstRun);

  firstStream.terminate();
  await waitFor(() => peer.streams.length === 2, { context: 'socket reconnect at stored event cursor' });
  const reopened = peer.streams[1];
  assert(reopened);
  expect(reopened.requestedCursor).toBe(firstCursor);
  await waitFor(async () => (await readTrigger()).sourceStatus?.code === 'historyGap',
    { failFast: true, context: 'truncation warning retained by Home' });
  expect((await readTrigger()).sourceStatus).toMatchObject({ state: 'attention', code: 'historyGap', admittedCount: 1 });

  reopened.event('event-b', 'second-delivered-cursor');
  await waitFor(async () => hasSettledRuns(await readHistory(), 2)
    && (await readTrigger()).sourceStatus?.admittedCount === 2, { failFast: true, context: 'both retained Runs and later admission' });
  expect((await readHistory()).runs.map(row => row.id)).toContain(firstRun.id);
  expect(peer.methods).not.toContain('events/poll');
  expect((await readTrigger()).sourceStatus).toMatchObject({ state: 'attention', code: 'historyGap', admittedCount: 2 });
});
