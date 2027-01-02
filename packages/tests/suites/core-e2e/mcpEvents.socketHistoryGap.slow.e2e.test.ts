import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { expect, it, onTestFinished } from 'vitest';

import { HAPPIER_CLOUD_PLANS_CONFIG_V1 } from '@happier-dev/protocol';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions';
import { WorkflowEventsListOutputV1Schema } from '@happier-dev/protocol/actions/specs/workflowEvents';
import { PluginEventAutomationSetupResultV1Schema } from '@happier-dev/protocol/automations/automationEventSetupResultV1';
import { MAX_AUTOMATION_EVENT_PAYLOAD_UTF8_BYTES } from '@happier-dev/protocol/automations/automationEventJsonBoundsV1';
import { MCP_EVENTS_EXTENSION_ID, MCP_SUBSCRIPTION_ID_META_KEY, SEP3415_MCP_EVENTS_PLUGIN_ID_V1, type McpEventsPollResult } from '@happier-dev/protocol/mcp/protocol2026V1';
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

async function startEventPeer(delivery: 'push' | 'poll') {
  type Request = { id?: string | number; method: string; params?: { protocolVersion?: string; cursor?: string } };
  const methods: string[] = [];
  const polls: Array<Readonly<{ requestedCursor: string | null; send: (page: McpEventsPollResult) => void }>> = [];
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
        reply({ result: { events: [{ name: eventName, description: 'History gap event', delivery: [delivery] }] } });
        return;
      case 'events/poll':
        polls.push({
          requestedCursor: params?.cursor ?? null,
          send: page => { if (!response.destroyed) reply({ result: { ...page, nextPollMs: 25 } }); },
        });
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
  return { url: `http://127.0.0.1:${address.port}/mcp`, methods, streams, polls };
}

function actionResult(actionId: string, result: ActionExecuteResult) {
  if (!result.ok) throw new Error(`${actionId} refused (${result.errorCode})`);
  return result.result;
}

async function adoptEventTrigger(testName: string, peer: Awaited<ReturnType<typeof startEventPeer>>,
  transport: 'socket' | 'checkpointedPull', holdRunClaims?: Promise<void>) {
  const features = { HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1', HAPPIER_FEATURE_WORKFLOWS__ENABLED: '1',
    HAPPIER_FEATURE_ACTIONS__APPROVALS__ENABLED: '1' };
  const testDir = run.testDir(testName);
  const fixture = await startProjectDaemonFixture({ testDir, dbProvider: 'sqlite',
    daemonAuthentication: 'existing-terminal', personActionSurface: 'coreAction', daemonEnv: features,
    ...(holdRunClaims ? {
      beforeHttpRequest: ({ path }) => path === '/v3/automations/runs/claim' ? holdRunClaims : undefined,
    } : {}),
    serverEnv: { ...features, HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
      ...(holdRunClaims ? { HAPPIER_PLANS__CONFIG: JSON.stringify(HAPPIER_CLOUD_PLANS_CONFIG_V1) } : {}),
      HAPPIER_FEATURE_ENCRYPTION__ALLOW_ACCOUNT_OPTOUT: '1', HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'plain',
      HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: '0' } });
  onTestFinished(() => fixture.stop());
  const account = await fixture.createAccount('event-history-owner', { encryptionMode: 'plain' });
  const machine = await fixture.enrollDaemon(account);
  const actor = await account.actionsFromEnrolledCli(machine);
  const { machineId } = machine.target;
  const project = { machineId, directory: machine.workspaceDir };
  const serverId = 'event_history_gap';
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
      display: { name: 'MCP History gap', description: null },
      trigger: { kind: 'pluginEvent', enabled: true, eventRef: declaration.event.identity,
        sourceInstanceId: source.sourceInstanceId, sourceContractVersion: source.sourceContractVersion,
        sourceConfig: source.sourceConfig, displayLabel: source.displayLabel,
        observationTransport: { kind: transport, watcherMaterializationRef: declaration.observationBinding.materializationRef },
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
  return { actor, declaration, machine, project, readTrigger, readHistory, hasSettledRuns, historyAddress };
}

it('retains the socket history gap when a later event produces a Run', async ({ task }) => {
  const peer = await startEventPeer('push');
  const { readTrigger, readHistory, hasSettledRuns } = await adoptEventTrigger(task.name, peer, 'socket');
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

for (const mode of ['cursorless', 'positioned'] as const) {
  it(`preserves the poll loss reason until recovery for a ${mode} source`, async ({ task }) => {
    const peer = await startEventPeer('poll');
    const { actor, declaration, machine, project, readTrigger, readHistory, hasSettledRuns, historyAddress } =
      await adoptEventTrigger(task.name, peer, 'checkpointedPull');
    const cursorless = mode === 'cursorless';
    const position = (index: number) => cursorless ? null : `position-${index}`;
    function event(index: number, oversized = false) {
      return { name: eventName, eventId: `event-${index}`, cursor: position(index), timestamp: new Date().toISOString(),
        data: oversized ? { body: 'x'.repeat(MAX_AUTOMATION_EVENT_PAYLOAD_UTF8_BYTES) } : {} };
    }
    async function poll(index: number) {
      await waitFor(() => peer.polls.length > index, { context: `provider poll ${index + 1}` });
      return peer.polls[index]!;
    }
    async function expectStatus(code: string | null, admittedCount: number) {
      expect((await readTrigger()).sourceStatus).toMatchObject({
        state: code === null ? 'observing' : 'attention', code, admittedCount, observedCount: admittedCount, skippedCount: 0,
      });
    }

    const first = await poll(0);
    expect(first.requestedCursor).toBeNull();
    first.send({ events: [event(1), event(2, true), event(3)], cursor: position(3) });
    const second = await poll(1);
    expect(second.requestedCursor).toBe(position(1));
    if (!cursorless) {
      await expectStatus('mcp_event_payload_too_large', 1);
      // The source can replay the refused occurrence from the saved prefix.
      second.send({ events: [event(2), event(3)], cursor: position(3) });
      expect((await poll(2)).requestedCursor).toBe(position(3));
      await expectStatus(null, 3);
      await waitFor(async () => hasSettledRuns(await readHistory(), 3), { context: 'replayed occurrences produce Runs once' });
      return;
    }

    second.send({ events: [], cursor: null });
    const third = await poll(2);
    expect(third.requestedCursor).toBeNull();
    await expectStatus('mcp_event_payload_too_large_history_gap', 2);
    third.send({ events: [event(4)], cursor: null });
    const fourth = await poll(3);
    await expectStatus('mcp_event_payload_too_large_history_gap', 3);
    await waitFor(async () => hasSettledRuns(await readHistory(), 3), { context: 'three valid occurrences produce Runs once before restart' });
    const runIds = (await readHistory()).runs.map(run => run.id).sort();

    await machine.restart();
    const afterRestart = await poll(4);
    expect(afterRestart.requestedCursor).toBeNull();
    afterRestart.send({ events: [], cursor: null });
    await poll(5);
    await expectStatus('mcp_event_payload_too_large_history_gap', 3);

    const trigger = await readTrigger();
    const recovery = declaration.historyGapResetAction;
    assert(recovery, 'The Event catalog declares a Catch up action for a poll source');
    const result = await actor.execute('action.invoke', {
      action: recovery.identity,
      expectedContributorOccurrenceId: recovery.occurrenceId,
      input: { ...historyAddress, triggerRevision: trigger.revision, sourceSelectorId: trigger.sourceSelectorId },
    }, {
      externalActionTarget: { kind: 'machine', machineId: machine.target.machineId, project },
      presentUserConfirmation: { actionId: 'action.invoke' },
    });
    expect(actionResult('Catch up', result)).toMatchObject({ kind: 'baselined' });
    expect((await readTrigger()).sourceStatus).toMatchObject({ state: 'baselined', code: null, admittedCount: 3 });
    const recoveredHistory = await readHistory();
    expect(hasSettledRuns(recoveredHistory, 3)).toBe(true);
    expect(recoveredHistory.runs.map(run => run.id).sort()).toEqual(runIds);
    expect(fourth.requestedCursor).toBeNull();
  });
}

it('keeps the persisted capacity warning through stationary poll replies until the held occurrence settles', async ({ task }) => {
  const peer = await startEventPeer('poll');
  const claims = Promise.withResolvers<void>();
  try {
    const { readTrigger, readHistory } = await adoptEventTrigger(task.name, peer, 'checkpointedPull', claims.promise);
    const succeededRuns = async (count: number) => {
      const { runs } = await readHistory();
      return runs.length === count && runs.every(run => run.state === 'succeeded');
    };
    const earlierEvents = [1, 2, 3].map(index => ({ name: eventName, eventId: `earlier-${index}`, cursor: `position-${index}`,
      timestamp: new Date().toISOString(), data: {} }));
    const lastSettled = earlierEvents[2]!;
    const held = { ...lastSettled, eventId: 'held-event', cursor: 'position-4' };
    const nextPoll = async (index: number, cursor: string | null) => {
      await waitFor(() => peer.polls.length > index, { context: `provider poll ${index + 1}` });
      const poll = peer.polls[index]!;
      expect(poll.requestedCursor).toBe(cursor);
      return poll;
    };
    const expectCapacityWarning = async () => {
      expect((await readTrigger()).sourceStatus).toMatchObject({
        state: 'backingOff', code: 'capacityBlocked', admittedCount: 3,
      });
    };

    (await nextPoll(0, null)).send({ events: [], cursor: null });
    const firstEvents = await nextPoll(1, null);
    expect((await readTrigger()).sourceStatus).toMatchObject({ state: 'observing', code: null });
    // The test Home's Free plan has three Run places. Hold the claim boundary so those places stay occupied.
    firstEvents.send({ events: earlierEvents, cursor: lastSettled.cursor });
    (await nextPoll(2, lastSettled.cursor)).send({ events: [held], cursor: held.cursor });
    const empty = await nextPoll(3, lastSettled.cursor);
    await expectCapacityWarning();
    empty.send({ events: [], cursor: lastSettled.cursor });
    const duplicate = await nextPoll(4, lastSettled.cursor);
    await expectCapacityWarning();
    duplicate.send({ events: [lastSettled], cursor: lastSettled.cursor });
    const retry = await nextPoll(5, lastSettled.cursor);
    await expectCapacityWarning();
    retry.send({ events: [held], cursor: held.cursor });
    const recovered = await nextPoll(6, lastSettled.cursor);
    await expectCapacityWarning();

    claims.resolve();
    await waitFor(() => succeededRuns(3), { context: 'the earlier Runs release their places' });
    recovered.send({ events: [held], cursor: held.cursor });
    await nextPoll(7, held.cursor);
    expect((await readTrigger()).sourceStatus).toMatchObject({ state: 'observing', code: null, admittedCount: 4 });
    await waitFor(() => succeededRuns(4), { context: 'the held Event runs exactly once' });
  } finally {
    claims.resolve();
  }
});
