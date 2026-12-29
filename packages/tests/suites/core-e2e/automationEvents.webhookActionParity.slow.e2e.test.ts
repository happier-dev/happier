import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { hostname } from 'node:os';
import { join } from 'node:path';

import { FeaturesResponseSchema } from '@happier-dev/protocol';

import type { ActionExecuteResult } from '@happier-dev/protocol/actions';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { ExternalActionResponseEnvelopeV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { WORKFLOW_TRIGGER_ADD_ACTION_ID } from '@happier-dev/protocol/actions/workflowTriggerActionIds';
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js';
import { WorkflowEventsListOutputV1Schema } from '@happier-dev/protocol/actions/specs/workflowEvents';
import { PluginEventAutomationSetupResultV1Schema } from '@happier-dev/protocol/automations/automationEventSetupResultV1';
import {
  MCP_EVENTS_EXTENSION_ID,
  MCP_RESULT_TYPE_COMPLETE,
  McpEventsSubscribeRequestSchema,
  SEP3415_MCP_EVENTS_PLUGIN_ID_V1,
} from '@happier-dev/protocol/mcp/protocol2026V1';
import { MCP_SERVER_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/protocol/mcp/servers/actionSchemasV1';
import { WorkflowDefinitionCreateResultV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { WorkflowTriggerAddRequestV1Schema, WorkflowTriggerListResultV1Schema, WorkflowTriggerWriteResultV1Schema } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import { expect, it, onTestFinished } from 'vitest';

import { buildMcpEventContributionLocalId } from '../../../../apps/cli/src/mcp/events/projectMcpEventsToAutomationCatalog';
import { startProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { createRunDirs } from '../../src/testkit/runDir';
import { waitFor } from '../../src/testkit/timing';
import { fetchJson } from '../../src/testkit/http';
import { daemonControlPostJson } from '../../src/testkit/daemon/controlServerClient';
import { connectStdioMcp, parseToolJson } from '../../src/testkit/externalMcp';
import { createIsolatedFakeClaudeControlShim, FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS,
  readFakeClaudeSessionMcpToolOutcome } from '../../src/testkit/fakeClaude';
import { resolveCliTestLaunchSpec } from '../../src/testkit/process/cliLaunchSpec';
import { sanitizeCliTestEnv } from '../../src/testkit/process/cliTestEnv';
import { runCliJson } from '../../src/testkit/uiE2e/cliJson';

const run = createRunDirs({ runLabel: 'webhook-action-parity' });
const eventName = 'review.completed';
const peerId = 'webhook_recovery';

async function listen(server: ReturnType<typeof createServer>) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  onTestFinished(async () => {
    const closed = once(server, 'close');
    server.close();
    server.closeAllConnections();
    await closed;
  });
  const address = server.address();
  assert(address && typeof address !== 'string');
  return address.port;
}

async function startWebhookPeer(ingress: URL) {
  type Subscription = Readonly<{ url: URL; key: Buffer }>;
  let subscribeAttempts = 0;
  let challengeStatus: number | undefined;
  let challengeTransportError: string | undefined;
  let subscriptionPhase = 'idle';
  let callbackFacts: { https: boolean; exactOrigin: boolean; webhookRoute: boolean } | undefined;
  async function deliver(subscription: Subscription, payload: unknown) {
    const webhookId = randomUUID();
    const timestamp = String(Math.floor(Date.now() / 1000));
    const raw = JSON.stringify(payload);
    const signature = createHmac('sha256', subscription.key)
      .update(`${webhookId}.${timestamp}.${raw}`).digest('base64');
    const url = subscription.url;
    assert(url.origin === ingress.origin && url.protocol === ingress.protocol && url.pathname.startsWith('/v1/plugins/webhooks/'),
      'MCP offered a callback outside the fixture’s signed HTTPS Home');
    const response = await fetch(url, { method: 'POST', headers: {
      'content-type': 'application/json', 'content-length': String(Buffer.byteLength(raw)),
      'webhook-id': webhookId, 'webhook-timestamp': timestamp, 'webhook-signature': `v1,${signature}`,
    }, body: raw });
    return { status: response.status, body: await response.text() };
  }
  const peer = createServer(async (request, response) => {
    if (request.method !== 'POST' || request.url !== '/mcp') {
      response.writeHead(405).end();
      return;
    }
    try {
      request.setEncoding('utf8');
      let body = '';
      for await (const chunk of request) body += chunk;
      const message = JSON.parse(body) as { id?: number | string; method: string; params?: { protocolVersion?: string } };
      if (message.id === undefined) {
        response.writeHead(202).end();
        return;
      }
      const reply = (result: Record<string, unknown>) => response.writeHead(200, { 'content-type': 'application/json' })
        .end(JSON.stringify({ jsonrpc: '2.0', id: message.id, ...result }));
      switch (message.method) {
        case 'initialize':
          reply({ result: { protocolVersion: message.params?.protocolVersion, serverInfo: { name: peerId, version: '1' },
            capabilities: { tools: {}, experimental: { [MCP_EVENTS_EXTENSION_ID]: {} } } } });
          return;
        case 'tools/list':
          reply({ result: { tools: [] } });
          return;
        case 'events/list':
          reply({ result: { events: [{ name: eventName, description: 'Completed review', delivery: ['poll', 'webhook'],
            payloadSchema: { type: 'object', properties: { accepted: { type: 'boolean' } }, required: ['accepted'] } }] } });
          return;
        case 'events/subscribe': {
          subscribeAttempts++;
          challengeStatus = undefined;
          challengeTransportError = undefined;
          subscriptionPhase = 'envelope';
          const { params } = McpEventsSubscribeRequestSchema.parse(message);
          subscriptionPhase = 'params';
          const callback = params.delivery?.url;
          const secret = params.delivery?.secret ?? params.delivery?.signingSecret;
          if (!callback || !secret?.startsWith('whsec_') || params.name !== eventName) throw new Error('Invalid subscription');
          const subscription = { url: new URL(callback), key: Buffer.from(secret.slice('whsec_'.length), 'base64') };
          callbackFacts = {
            https: subscription.url.protocol === 'https:',
            exactOrigin: subscription.url.origin === ingress.origin,
            webhookRoute: subscription.url.pathname.startsWith('/v1/plugins/webhooks/'),
          };
          subscriptionPhase = 'callback';
          const challenge = randomUUID();
          const verified = await deliver(subscription, { type: 'verification', challenge }).catch(error => {
            const cause: unknown = error instanceof Error ? error.cause : undefined;
            const code = cause && typeof cause === 'object' && 'code' in cause ? cause.code : undefined;
            challengeTransportError = typeof code === 'string' && /^[A-Z0-9_]+$/.test(code) ? code
              : error instanceof Error ? error.name : 'unknown';
            throw error;
          });
          subscriptionPhase = 'verifying';
          challengeStatus = verified.status;
          if (verified.status !== 200 || (JSON.parse(verified.body) as { challenge?: unknown }).challenge !== challenge) throw new Error('Signed verification did not echo');
          subscriptionPhase = 'verified';
          reply({ result: { resultType: MCP_RESULT_TYPE_COMPLETE, id: randomUUID(), refreshBefore: null } });
          return;
        }
        default:
          reply({ error: { code: -32601, message: 'Method not found' } });
      }
    } catch {
      response.writeHead(502).end();
    }
  });
  const port = await listen(peer);
  return {
    url: `http://127.0.0.1:${port}/mcp`,
    observeSubscription: () => ({ subscribeAttempts, subscriptionPhase, callbackFacts, challengeStatus, challengeTransportError }),
  };
}

function output(actionId: string, result: ActionExecuteResult) {
  if (!result.ok) throw new Error(`${actionId} refused (${result.errorCode})`);
  return result.result;
}

it('adds an owned Workflow webhook through signed CLI, native Agent MCP and external Actions', async ({ task }) => {
  const testDir = run.testDir(task.name);
  const features = {
    HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1', HAPPIER_FEATURE_WORKFLOWS__ENABLED: '1',
    HAPPIER_FEATURE_ACTIONS__APPROVALS__ENABLED: '1', HAPPIER_FEATURE_PLUGINS__ENABLED: '1',
    HAPPIER_FEATURE_PLUGINS_WEBHOOKS__ENABLED: '1',
  };
  console.info('[webhook-action-parity] start Home');
  const fixture = await startProjectDaemonFixture({ testDir, dbProvider: 'sqlite',
    daemonAuthentication: 'existing-terminal', personActionSurface: 'coreAction', daemonEnv: features, guestReachableHome: { host: hostname() },
    serverEnv: { ...features,
      HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional', HAPPIER_FEATURE_ENCRYPTION__ALLOW_ACCOUNT_OPTOUT: '1',
      HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'plain', HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: '0' } });
  onTestFinished(() => fixture.stop());
  const env = sanitizeCliTestEnv({ ...process.env, CI: '1', HAPPIER_VARIANT: 'dev',
    HAPPIER_E2E_PROVIDER_SKIP_CLI_SHARED_DEPS_BUILD: '1',
    NODE_EXTRA_CA_CERTS: fixture.guestHomeCaCertificatePath });
  const launch = await resolveCliTestLaunchSpec({ testDir, env }, { preferSourceEntrypoint: true });
  onTestFinished(async () => { await launch.cleanup?.(); });
  const account = await fixture.createAccount('plain-webhook-parity-owner', { encryptionMode: 'plain' });
  const accountMode = await fetchJson<{ mode?: string }>(`${fixture.server.baseUrl}/v1/account/encryption`, {
    headers: { Authorization: `Bearer ${account.auth.token}` },
  });
  expect(accountMode.status).toBe(200);
  expect(accountMode.data.mode).toBe('plain');
  const signedFeatures = await fetchJson<unknown>(`${fixture.server.baseUrl}/v1/features/authenticated`, {
    headers: { Authorization: `Bearer ${account.auth.token}` },
  });
  expect(signedFeatures.status).toBe(200);
  const descriptor = FeaturesResponseSchema.parse(signedFeatures.data).homeConnectionDescriptor;
  expect(descriptor?.homeServerIdentityId).toBe(fixture.serverId);
  assert(descriptor);
  const endpoint = descriptor.endpoints.find(endpoint => endpoint.kind === 'https');
  assert(endpoint?.kind === 'https', 'Disposable Home publishes its real TLS ingress');
  const ingress = new URL(endpoint.url);
  expect(ingress.protocol).toBe('https:');
  const ingressFeatures = await fetchJson<unknown>(new URL('/v1/features', ingress).toString());
  expect(ingressFeatures.status).toBe(200);
  expect(FeaturesResponseSchema.parse(ingressFeatures.data).capabilities.serverIdentity.serverIdentityId).toBe(fixture.serverId);
  const peer = await startWebhookPeer(ingress);
  console.info('[webhook-action-parity] enroll declaring Machine');
  const machine = await fixture.enrollDaemon(account, { cliLaunchSpec: launch });
  console.info('[webhook-action-parity] declaring Machine is ready');
  const actor = await account.actionsFromEnrolledCli(machine);
  const { machineId } = machine.target;
  const project = { machineId, directory: machine.workspaceDir };
  const catalog = MCP_SERVER_ACTION_OUTPUT_SCHEMAS_V1['mcp.servers.list'].parse(
    output('mcp.servers.list', await actor.execute('mcp.servers.list', {})));
  assert(catalog.status === 'ready', `MCP catalog is ${catalog.status}`);
  expect(output('mcp.servers.create', await actor.executeReviewed('mcp.servers.create', { expectedRevision: catalog.revision, entry: {
    id: peerId, name: peerId, transport: 'http', env: {}, remote: { url: peer.url, headers: {} },
    origin: { kind: 'machine', machineId, agentId: 'opencode' }, createdAt: Date.now(), updatedAt: Date.now(),
  } }))).toMatchObject({ status: 'updated' });
  expect(output('mcp.servers.test', await actor.executeReviewed('mcp.servers.test', { t: 'byId', serverId: peerId, ...project })))
    .toMatchObject({ ok: true });
  async function readDeclaration() {
    const result = await actor.execute('workflow.events.list', { machineId });
    return WorkflowEventsListOutputV1Schema.parse(output('workflow.events.list', result)).events.find(row =>
      row.event.identity.pluginId === SEP3415_MCP_EVENTS_PLUGIN_ID_V1
      && row.event.identity.localId === buildMcpEventContributionLocalId(peerId, eventName));
  }
  await waitFor(async () => Boolean(await readDeclaration()), { failFast: true, context: 'real Machine publishes the webhook event' });
  const declaration = await readDeclaration();
  assert(declaration?.observationBinding && declaration.setupAction);
  expect(declaration.event.automation.source.supportedObservationTransports).toContain('durablePush');
  const configured = await actor.execute('action.invoke', { action: declaration.setupAction.identity,
    expectedContributorOccurrenceId: declaration.setupAction.occurrenceId, input: { delivery: 'webhook' } }, {
    externalActionTarget: { kind: 'machine', machineId, project }, presentUserConfirmation: { actionId: 'action.invoke' },
  });
  const source = PluginEventAutomationSetupResultV1Schema.parse(output('event setup', configured));
  const definitionId = randomUUID();
  const workflow = WorkflowDefinitionCreateResultV1Schema.parse(output('workflow.definition.create',
    await actor.executeReviewed('workflow.definition.create', { definitionId, metadata: { title: 'Webhook Action parity' },
      definition: { version: 1, inputs: [], defaults: {},
        blocks: [{ id: 'list-projects', kind: 'action', actionId: 'projects.list', input: {} }] },
    })));
  expect(workflow.definitionId).toBe(definitionId);
  console.info('[webhook-action-parity] signed Workflow created', definitionId);

  const actionId = WORKFLOW_TRIGGER_ADD_ACTION_ID;
  const toolName = getActionSpec(actionId).bindings?.mcpToolName;
  assert(toolName);
  const input = WorkflowTriggerAddRequestV1Schema.parse({
    workflow: definitionId, project,
    trigger: { kind: 'pluginEvent', enabled: true, eventRef: declaration.event.identity, sourceInstanceId: source.sourceInstanceId,
      sourceContractVersion: source.sourceContractVersion, sourceConfig: source.sourceConfig, displayLabel: source.displayLabel,
      observationTransport: { kind: 'checkpointedPull', watcherMaterializationRef: declaration.observationBinding.materializationRef },
      filter: { v: 1, all: [{ op: 'eq', field: '/data/accepted', value: true }] }, maximumObservationAgeMs: null },
  });
  const completed = new Set<string>();
  const knownTriggers = new Set<string>();
  const failures: Error[] = [];
  const readTriggers = async () => {
    const listed = WorkflowTriggerListResultV1Schema.parse(output('workflow.trigger.list',
      await actor.execute('workflow.trigger.list', { workflow: definitionId })));
    return listed.sets.flatMap(set => set.triggers.map(trigger => ({ set, trigger })));
  };
  expect(await readTriggers()).toEqual([]);
  type ObjectValue = Readonly<Record<string, unknown>>;
  const object = (value: unknown): ObjectValue =>
    value && typeof value === 'object' && !Array.isArray(value) ? value as ObjectValue : {};
  const safeCode = (value: unknown) =>
    typeof value === 'string' && /^[a-zA-Z0-9_]{1,80}$/.test(value) ? value : null;

  async function check(surface: string, call: () => Promise<unknown>) {
    console.info('[webhook-action-parity] call', surface, actionId);
    const subscriptionCount = peer.observeSubscription().subscribeAttempts;
    try {
      let payload = object(await call());
      const initialError = safeCode(payload.errorCode);
      const approvalId = (payload.kind === 'approval_request_created' || payload.kind === 'approval_pending')
        ? payload.artifactId : initialError === 'approval_required' ? object(payload.details).artifactId : undefined;
      let approved = false;
      if (typeof approvalId === 'string') {
        const decision = object(output('approval.request.decide',
          await account.executeAsPerson('approval.request.decide', { artifactId: approvalId, decision: 'approve' })));
        const execution = object(decision.execution);
        console.info('[webhook-action-parity] approval', JSON.stringify({
          surface, status: safeCode(decision.status), executionError: safeCode(execution.errorCode),
        }));
        payload = execution.ok === true ? object(execution.result) : execution;
        approved = true;
      }
      const result = WorkflowTriggerWriteResultV1Schema.safeParse(payload);
      const rows = await readTriggers();
      const newRows = rows.filter(({ trigger }) => !knownTriggers.has(trigger.id));
      for (const { trigger } of rows) knownTriggers.add(trigger.id);
      const [pair] = newRows;
      const triggerMatched = Boolean(pair && result.success && result.data.triggerId === pair.trigger.id
        && result.data.set.automationId === pair.set.automationId);
      const workflowMatched = pair?.set.target?.kind === 'workflow' && pair.set.target.ref === definitionId;
      const trigger = pair?.trigger;
      const durablePush = trigger?.kind === 'pluginEvent' && trigger.observation.kind === 'durablePush';
      const provider = peer.observeSubscription();
      const evidence = { surface, actionId, initialError, approved, code: safeCode(payload.errorCode),
        verifiedThisCall: provider.subscribeAttempts > subscriptionCount && provider.subscriptionPhase === 'verified',
        phase: safeCode(object(payload.failureCause).phase), resultParsed: result.success, newRows: newRows.length,
        triggerId: trigger?.id, triggerMatched, workflowMatched, enabled: trigger?.enabled,
        webhook: result.success ? result.data.managedSep3415Webhook?.kind : undefined, durablePush, ...provider };
      console.info('[webhook-action-parity] result', JSON.stringify(evidence));
      try {
        expect(evidence).toMatchObject({ resultParsed: true, newRows: 1, triggerMatched: true, workflowMatched: true,
          enabled: true, webhook: 'webhook', durablePush: true, verifiedThisCall: true, challengeStatus: 200 });
        completed.add(surface);
      } catch {
        failures.push(new Error(`${surface}: signed webhook add did not settle with readback (${evidence.code ?? evidence.webhook ?? 'unclassified'})`));
      }
    } catch (error) {
      const firstBoundary = error instanceof Error ? error.name : 'unknown';
      console.info('[webhook-action-parity] transport', JSON.stringify({ surface, firstBoundary }));
      failures.push(new Error(`${surface}: ${firstBoundary}`));
    }
  }

  await check('signed CLI', async () => {
    const cli = await runCliJson({ testDir, cliHomeDir: machine.homeDir, serverUrl: ingress.origin, webappUrl: ingress.origin,
      label: 'webhook-trigger-add', env, cliLaunchSpec: launch, acceptedExitCodes: [1, 2],
      args: ['actions', 'invoke', actionId, '--server-id', machine.cliServerId,
        '--input-json', JSON.stringify(input), '--yes', '--json'] });
    return cli.ok ? cli.data : { errorCode: object(cli.error).code, details: object(cli.error).details };
  });

  await check('external stdio MCP', async () => {
    const { client } = await connectStdioMcp({ command: launch.command, args: [...launch.args, 'mcp', 'serve'],
      ...(launch.cwd ? { cwd: launch.cwd } : {}), env: { ...env, ...launch.env, HAPPIER_HOME_DIR: machine.homeDir } });
    try {
      const listed = await client.listTools();
      expect(listed.tools.some(tool => tool.name === 'action_execute')).toBe(true);
      return parseToolJson(await client.callTool({ name: 'action_execute', arguments: { actionId, input, machineId } }));
    } finally { await client.close(); }
  });

  const protocol = '2025-11-25';
  const headers = { authorization: `Bearer ${account.auth.token}`, 'content-type': 'application/json',
    accept: 'application/json, text/event-stream' };
  const post = (path: string, body: unknown, extraHeaders?: Record<string, string>) =>
    fetch(new URL(path, ingress), { method: 'POST', headers: { ...headers, ...extraHeaders }, body: JSON.stringify(body) });
  await check('signed Action HTTP', async () => {
    const requestId = randomUUID();
    const response = await post(`/v1/actions/${actionId}`, { v: 1, requestId, target: { kind: 'machine', machineId }, input });
    const data: unknown = await response.json();
    const envelope = ExternalActionResponseEnvelopeV1Schema.safeParse(data);
    console.info('[webhook-action-parity] HTTP', JSON.stringify({ requestId, status: response.status, envelope: envelope.success }));
    if (!envelope.success) return { errorCode: object(data).error };
    expect(envelope.data.requestId).toBe(requestId);
    return envelope.data.execution.ok ? envelope.data.execution.result : envelope.data.execution;
  });

  async function mcpRpc(id: number | undefined, method: string, params: unknown) {
    const response = await post('/mcp', { jsonrpc: '2.0', ...(id === undefined ? {} : { id }), method, params },
      { 'Mcp-Protocol-Version': protocol });
    const raw = await response.text();
    if (id === undefined) return {};
    const json = response.headers.get('content-type')?.includes('text/event-stream')
      ? raw.split(/\r?\n/).findLast(line => line.startsWith('data: '))?.slice(6) : raw;
    const value = json ? object(JSON.parse(json)) : {};
    console.info('[webhook-action-parity] MCP HTTPS', JSON.stringify({ method, status: response.status,
      rpcError: object(value.error).code, responseIdMatches: value.id === id }));
    return object(value.result);
  }
  await check('signed HTTPS MCP named tool', async () => {
    const initialized = await mcpRpc(1, 'initialize', { protocolVersion: protocol, capabilities: {},
      clientInfo: { name: 'qa-team4-row34-webhook-action-parity', version: '1' } });
    expect(initialized.protocolVersion).toBe(protocol);
    await mcpRpc(undefined, 'notifications/initialized', {});
    const { tools } = await mcpRpc(2, 'tools/list', { query: toolName });
    assert(Array.isArray(tools));
    const named = tools.find(tool => object(tool).name === toolName);
    assert(named, 'Named Workflow add Action is advertised');
    const selectorAdvertised = 'machineId' in object(object(object(named).inputSchema).properties);
    console.info('[webhook-action-parity] named Machine selector', selectorAdvertised);
    const call = CallToolResultSchema.parse(await mcpRpc(3, 'tools/call',
      { name: toolName, arguments: { ...input, ...(selectorAdvertised ? { machineId } : {}) } }));
    return parseToolJson(call);
  });

  await check('signed HTTPS MCP generic tool', async () => {
    const call = CallToolResultSchema.parse(await mcpRpc(4, 'tools/call',
      { name: 'action_execute', arguments: { actionId, input, machineId } }));
    return parseToolJson(call);
  });

  await check('native Agent MCP', async () => {
    const invocationId = 'row34-native-agent-mcp';
    const vendor = await createIsolatedFakeClaudeControlShim({ testDir: join(testDir, 'vendor'), invocationId,
      scenario: 'session-mcp-tool', captureEnvironmentKeys: [], logFullStdin: false });
    const spawned = await daemonControlPostJson<{ success: boolean; sessionId?: string; errorCode?: string }>({
      port: machine.daemon.state.httpPort, controlToken: machine.daemon.state.controlToken, path: '/spawn-session',
      body: { directory: project.directory, backendTarget: { kind: 'builtInAgent', agentId: 'claude' }, terminal: { mode: 'plain' },
        environmentVariables: { HAPPIER_CLAUDE_PATH: vendor.executablePath } },
    });
    const sessionId = spawned.data.sessionId;
    console.info('[webhook-action-parity] native Session', JSON.stringify({
      status: spawned.status, success: spawned.data.success, code: safeCode(spawned.data.errorCode),
    }));
    assert(spawned.status === 200 && spawned.data.success && sessionId);
    try {
      const commandId = randomUUID();
      const message = JSON.stringify({ id: commandId, name: 'action_execute', arguments: { actionId, input } });
      output('session.message.send', await account.executeAsPerson('session.message.send', { sessionId, message }));
      let outcome: Awaited<ReturnType<typeof readFakeClaudeSessionMcpToolOutcome>>;
      await waitFor(async () => {
        outcome = await readFakeClaudeSessionMcpToolOutcome(vendor.logPath, commandId);
        return Boolean(outcome);
      }, { timeoutMs: FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS, context: 'native Agent Workflow trigger Action result' });
      console.info('[webhook-action-parity] native tool returned', JSON.stringify({
        exactInvocation: outcome?.invocationId === invocationId, transportFailure: Boolean(outcome?.failure),
      }));
      expect(outcome?.invocationId).toBe(invocationId);
      return parseToolJson(CallToolResultSchema.parse(outcome?.result));
    } finally {
      const stopped = await account.executeAsPerson('session.stop', { sessionId });
      console.info('[webhook-action-parity] native Session stopped', stopped.ok);
      if (!stopped.ok) failures.push(new Error(`native Session cleanup (${stopped.errorCode})`));
    }
  });

  console.info('[webhook-action-parity] completed', JSON.stringify([...completed]));
  if (failures.length) throw new AggregateError(failures, 'Workflow trigger Action parity failed');
});
