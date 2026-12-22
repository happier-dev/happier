import { describe, expect, it } from 'vitest';
import { CallToolResultSchema } from "@modelcontextprotocol/core";
import { McpServer, InMemoryTransport, ProtocolError } from "@modelcontextprotocol/server";
import { Client } from "@modelcontextprotocol/client";
import {
  createActionExecutor, projectSessionAwarenessV1, waitForSessionAwarenessV1,
  SessionAwarenessProjectionV1Schema, WaitActionResultV1Schema, type ActionExecutorDeps,
  createWorkflowAccountRunActionOwner, WorkflowRunSummaryV1Schema,
} from '@happier-dev/protocol';
import { createActionToolExecutorBridge } from '@/agent/tools/happierTools/createActionToolExecutorBridge';
import { registerHappierMcpResources } from './registerHappierMcpResources';
import { serveMcpStdio, createMcpHttpHandler } from '@/mcp/sdk/protocolBoundary';
import { createMcp2026HttpRequestHeadersV1, createMcp2026RequestMetadataV1, MCP_RESULT_TYPE_COMPLETE, MCP_SERVER_INFO_META_KEY, MCP_SUBSCRIPTION_ID_META_KEY, McpSubscriptionAcknowledgedNotificationSchema, readMcpHttpEventStream } from '@happier-dev/protocol/mcp/protocol2026V1';
import { createMcpWatchSession, registerMcpWatchSubscriptions } from './watchSubscriptions';
import type { JSONRPCMessage } from '@modelcontextprotocol/server';
import { z } from 'zod/mini';
import { waitForExecutionRun } from '@/session/services/executionRuns';
import { ExecutionRunWaitConditionSchema, waitForExecutionRunTerminal } from '@happier-dev/protocol/execution/runs/waitForTerminal';
import { ExecutionRunGetResponseSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';

const input = { target: { kind: 'session', serverId: 'home', sessionId: 'session' }, condition: { kind: 'terminal' } };

function awarenessStorageFixture(additionalOwners: Partial<ActionExecutorDeps> = {}) {
  let active = true;
  let revision = 0;
  let reads = 0;
  let pauseReads = false;
  let storageFailure: Error | undefined;
  let opens = 0;
  const readingSignals = new Set<AbortSignal>();
  const listeners = new Set<() => void>();
  // Session reads and invalidation are the storage/socket boundary. Real
  // Action admission, awareness projection, passive owner and MCP transport run.
  const owner = createActionExecutor({
    ...additionalOwners,
    sessionActivityGet: async ({ signal }) => {
      reads++;
      if (storageFailure) throw storageFailure;
      if (pauseReads && signal) {
        readingSignals.add(signal);
        await new Promise<void>((resolve) => {
          const aborted = () => { readingSignals.delete(signal); resolve(); };
          if (signal.aborted) aborted();
          else signal.addEventListener('abort', aborted, { once: true });
        });
      }
      return projectSessionAwarenessV1({ nowMs: 1_800_000_000_000, sessionId: 'session', lifecycle: {},
        runtime: { presence: 'online', active: true, thinking: active, thinkingAtMs: 1_800_000_000_000 }, pending: {}, content: { mode: 'plain' },
        currentness: { lifecycle: 'observed', runtime: 'observed', pending: 'observed' },
      });
    },
    sessionAwarenessWait: async ({ input: request, options, readAwareness }) => waitForSessionAwarenessV1({
      condition: request.condition, deadlineMs: options.deadlineMs, signal: options.signal, onSnapshot: options.onSnapshot,
      read: async () => {
        const raw = await readAwareness();
        const parsed = SessionAwarenessProjectionV1Schema.safeParse(raw);
        if (!parsed.success) throw raw;
        return { awareness: parsed.data };
      },
      open: () => {
        opens++;
        return { currentRevision: () => revision, close: async () => {},
        waitForChange: async (previous, { signal }) => {
          if (previous !== revision) return true;
          if (signal?.aborted) return false;
          return await new Promise<boolean>((resolve) => {
            const done = () => { listeners.delete(wake); signal?.removeEventListener('abort', abort); resolve(!signal?.aborted); };
            const wake = () => done();
            const abort = () => done();
            listeners.add(wake);
            signal?.addEventListener('abort', abort, { once: true });
          });
        },
        };
      },
    }),
  } satisfies Pick<ActionExecutorDeps, 'sessionActivityGet' | 'sessionAwarenessWait'> as unknown as ActionExecutorDeps);
  const change = () => { active = false; revision++; for (const wake of [...listeners]) wake(); };
  return { owner, listeners, readingSignals, get reads() { return reads; }, get opens() { return opens; },
    pauseReads: () => { pauseReads = true; }, change,
    failStorage: (failure: Error) => { storageFailure = failure; change(); },
  };
}

async function fixture(isEnabled = true, additionalOwners: Partial<ActionExecutorDeps> = {}, defaultSessionId = 'session') {
  const storage = awarenessStorageFixture(additionalOwners);
  const { owner } = storage;
  const bridge = createActionToolExecutorBridge({ surface: 'mcp', executor: {
    execute: (id, value, context) => owner.execute(id, value, { ...context, serverId: 'home' }),
  } });
  const server = new McpServer({ name: 'watch-test', version: '1' }, { capabilities: { resources: { subscribe: true } } });
  registerHappierMcpResources(server, {
    surface: 'mcp', watch: { server, execute: bridge.executeActionByToolName, defaultSessionId, isEnabled: () => isEnabled },
  });
  const client = new Client({ name: 'watch-client', version: '1' }, { supportedProtocolVersions: ['2025-11-25'] });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const serving = serveMcpStdio(() => server, { transport: a });
  await client.connect(b);
  return { client, server: serving, listeners: storage.listeners, readingSignals: storage.readingSignals,
    get reads() { return storage.reads; }, pauseReads: storage.pauseReads, change: storage.change,
  };
}

function payload(result: Awaited<ReturnType<Client['callTool']>>) {
  const text = CallToolResultSchema.parse(result).content.find((entry) => entry.type === 'text');
  if (!text || text.type !== 'text') throw new Error('Missing text result');
  return JSON.parse(text.text);
}

describe('MCP passive watch over the real observation owner', () => {
  it('observes execution snapshots through the native service and releases the Run feed on disconnect', async () => {
    const listeners = new Set<() => void>();
    let snapshot = ExecutionRunGetResponseSchema.parse({ run: {
      runId: 'run', callId: 'call', sidechainId: 'call', intent: 'delegate',
      backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, permissionMode: 'read_only',
      retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response', startedAtMs: 1, status: 'running',
    } });
    const f = await fixture(true, { executionRunWait: async (_sessionId, request, options) => waitForExecutionRun({
      credentials: { token: 'token', encryption: null }, machineId: 'machine', runId: request.runId,
      timeoutMs: null, signal: options?.signal, onSnapshot: options?.onSnapshot,
      // Only the daemon RPC/change source is substituted; both wait owners run.
      invokeWait: async (request, signal) => {
        if (!request || typeof request !== 'object') throw new Error('invalid_rpc_request');
        const raw = request as Readonly<Record<string, unknown>>;
        return await waitForExecutionRunTerminal({ runId: 'run', timeoutMs: null, signal,
          condition: ExecutionRunWaitConditionSchema.parse(raw.condition), after: raw.after,
          readRun: async () => ({ ok: true, data: snapshot }),
          waitForTerminal: async () => { throw new Error('passive observation must not await terminal custody'); },
          waitForChange: (_runId, signal) => new Promise<void>((resolve, reject) => {
            const finish = () => { listeners.delete(change); signal?.removeEventListener('abort', abort); };
            const change = () => { finish(); resolve(); };
            const abort = () => { finish(); reject(signal?.reason); };
            listeners.add(change);
            signal?.addEventListener('abort', abort, { once: true });
            if (signal?.aborted) abort();
          }),
        });
      },
    }) });
    try {
      const watched = payload(await f.client.callTool({ name: 'watch', arguments: {
        target: { kind: 'execution_run', serverId: 'home', machineId: 'machine', sessionId: 'session', runId: 'run' },
        condition: { kind: 'needs_attention' },
      } }));
      expect(watched).toMatchObject({ resourceUri: expect.any(String), snapshot: { run: { status: 'running' } } });
      const uri = watched.resourceUri as string;
      const notifications: string[] = [];
      f.client.setNotificationHandler('notifications/resources/updated', n => { notifications.push(n.params.uri); });
      await f.client.subscribeResource({ uri });
      await expect.poll(() => listeners.size).toBe(1);
      snapshot = { ...snapshot, run: { ...snapshot.run, attention: { kind: 'permission_required', requestIds: ['permission'] } } };
      for (const change of [...listeners]) change();
      await expect.poll(() => notifications).toEqual([uri]);
      const current = await f.client.readResource({ uri });
      expect(JSON.parse(String(current.contents[0] && 'text' in current.contents[0] ? current.contents[0].text : '')).snapshot.run.attention.kind).toBe('permission_required');
      await f.client.close();
      await expect.poll(() => listeners.size).toBe(0);
    } finally { await f.client.close(); await f.server.close(); }
  });

  it.each(['unsubscribe', 'disconnect'] as const)('observes FIN workflow baseline/change; %s releases its feed', async (cleanup) => {
    const listeners = new Set<() => void>();
    let run = WorkflowRunSummaryV1Schema.parse({ sourceArtifactId: null, ownerAccountId: 'account', visibleTeamId: null,
      failureUnseen: false, invocationAttentionRequired: false, attentionSeenFailureAt: null, finishedAt: null,
      id: '11111111-1111-4111-8111-111111111111', origin: { kind: 'direct' }, state: 'running', attentionRequired: false,
      revision: 0, machineId: 'machine', workflowCustodyState: 'pending', originDeliveryAckRevision: null,
      availability: { pause: true, resumeBoundary: false, restoreWorkspace: false, cancel: true,
        inspectExecution: false, disabledReasons: [] }, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' });
    // Substitute persisted storage/feed only; FIN selection and observation stay real.
    const workflow = createWorkflowAccountRunActionOwner({ resolveAccountId: async () => 'account',
      storage: { execute: async () => run.attentionRequired
        ? { run, observation: 'needs_attention', matchedCondition: 'attention' } : { run, observation: 'waiting' },
        observeChanges: (_runId, change) => { listeners.add(change); return { dispose: async () => { listeners.delete(change); } }; } },
      definitions: { get: async () => { throw new Error('wait_requires_no_definition'); } },
      resolveEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
      normalizeAbsolutePath: () => null, randomBytes: () => { throw new Error('read_needs_no_randomness'); } });
    const f = await fixture(true, { workflowAction: async args => {
      if (args.actionId !== 'workflow.run.wait') throw new Error('watch_requires_only_workflow_wait');
      return await workflow.execute(args);
    } }, '');
    try {
      const watched = payload(await f.client.callTool({ name: 'watch', arguments: {
        target: { kind: 'workflow_run', serverId: 'home', runId: run.id }, condition: { kind: 'needs_attention' },
      } }));
      expect(watched).toMatchObject({ resourceUri: expect.any(String), snapshot: { run: { revision: 0 } } });
      const uri = watched.resourceUri as string;
      const baseline = await f.client.readResource({ uri });
      expect(JSON.parse(String(baseline.contents[0] && 'text' in baseline.contents[0] ? baseline.contents[0].text : '')).snapshot.run.revision).toBe(0);
      const notifications: string[] = [];
      f.client.setNotificationHandler('notifications/resources/updated', n => { notifications.push(n.params.uri); });
      await f.client.subscribeResource({ uri });
      await expect.poll(() => listeners.size).toBe(1);
      run = { ...run, revision: 1, attentionRequired: true, invocationAttentionRequired: true };
      for (const change of [...listeners]) change();
      await expect.poll(() => notifications).toEqual([uri]);
      const current = await f.client.readResource({ uri });
      expect(JSON.parse(String(current.contents[0] && 'text' in current.contents[0] ? current.contents[0].text : '')).snapshot.run.attentionRequired).toBe(true);
      if (cleanup === 'unsubscribe') await f.client.unsubscribeResource({ uri });
      else await f.client.close();
      await expect.poll(() => listeners.size).toBe(0);
    } finally { await f.client.close(); await f.server.close(); }
  });

  it.each(['unsubscribe', 'disconnect'] as const)('delivers a change hint and fresh read; %s releases observation', async (cleanup) => {
    const f = await fixture();
    try {
      expect(f.client.getServerCapabilities()?.resources?.subscribe).toBe(true);
      for (const invalid of [
        { ...input, unexpected: true },
        { ...input, target: { ...input.target, unexpected: true } },
      ]) {
        expect(await f.client.callTool({ name: 'watch', arguments: invalid })).toMatchObject({ isError: true });
        expect(f.reads).toBe(0);
        expect(f.listeners.size).toBe(0);
      }
      const watched = payload(await f.client.callTool({ name: 'watch', arguments: {
        ...input, target: { ...input.target, serverId: ' home ', sessionId: ' session ' },
      } }));
      expect(watched).toMatchObject({ target: input.target, condition: input.condition, resourceUri: expect.any(String) });
      const uri = watched.resourceUri as string;
      const baseline = await f.client.readResource({ uri });
      if (!baseline.contents[0] || !('text' in baseline.contents[0])) throw new Error('Missing text resource');
      expect(JSON.parse(String(baseline.contents[0]!.text)).snapshot.awareness.runtime).toBe('working');
      expect(f.listeners.size).toBe(0);
      const notifications: string[] = [];
      f.client.setNotificationHandler('notifications/resources/updated', (n) => { notifications.push(n.params.uri); });
      await f.client.subscribeResource({ uri });
      await f.client.subscribeResource({ uri }); // idempotent, no duplicate owner observation
      await expect.poll(() => f.listeners.size).toBe(1);
      expect(notifications).toEqual([]);
      f.change();
      await expect.poll(() => notifications).toEqual([uri]);
      const current = await f.client.readResource({ uri });
      if (!current.contents[0] || !('text' in current.contents[0])) throw new Error('Missing text resource');
      expect(JSON.parse(String(current.contents[0]!.text)).snapshot.awareness.runtime).toBe('idle');
      if (cleanup === 'unsubscribe') await f.client.unsubscribeResource({ uri });
      else await f.client.close();
      await expect.poll(() => f.listeners.size).toBe(0);
      const reads = f.reads;
      f.change();
      expect(f.reads).toBe(reads);
      expect(notifications).toEqual([uri]);
    } finally { await f.client.close(); await f.server.close(); }
  });

  it.each([
    { target: { kind: 'plugin_source', serverId: 'home', pluginId: 'acme.checks', sourceId: 'checkpoint' },
      condition: { kind: 'plugin', actionLocalId: 'observe/checks', condition: 'checks_passed' } },
  ])('refuses unsupported passive targets in tools and subscribe with the same typed disposition: $target.kind', async (request) => {
    const f = await fixture();
    try {
      const refused = payload(await f.client.callTool({ name: 'watch', arguments: request }));
      expect(refused).toMatchObject({ target: request.target, disposition: 'unsupported_condition' });
      expect(refused.resourceUri).toBeUndefined();
      const uri = `happier://watch/${Buffer.from(JSON.stringify(request)).toString('base64url')}`;
      try {
        await f.client.subscribeResource({ uri });
        throw new Error('Expected typed refusal');
      } catch (error) {
        expect(error).toBeInstanceOf(ProtocolError);
        expect((error as ProtocolError).data).toMatchObject({ target: request.target, disposition: 'unsupported_condition' });
      }
      expect(f.listeners.size).toBe(0);
    } finally { await f.client.close(); await f.server.close(); }
  });

  it('a crafted resource URI cannot bypass captured Home admission', async () => {
    const f = await fixture();
    try {
      const request = { ...input, target: { ...input.target, serverId: 'other-home' } };
      const uri = `happier://watch/${Buffer.from(JSON.stringify(request)).toString('base64url')}`;
      await expect(f.client.readResource({ uri })).rejects.toMatchObject({ data: { disposition: 'permission_denied' } });
      await expect(f.client.subscribeResource({ uri })).rejects.toMatchObject({ data: { disposition: 'permission_denied' } });
      expect(f.reads).toBe(0);
      expect(f.listeners.size).toBe(0);
    } finally { await f.client.close(); await f.server.close(); }
  });

  it('disconnect also cancels an in-flight watch baseline read', async () => {
    const f = await fixture();
    try {
      f.pauseReads();
      const result = f.client.callTool({ name: 'watch', arguments: input }).catch(() => undefined);
      await expect.poll(() => f.readingSignals.size).toBe(1);
      const signal = [...f.readingSignals][0]!;
      await f.client.close();
      await result;
      expect(signal.aborted).toBe(true);
      expect(f.readingSignals.size).toBe(0);
    } finally { await f.client.close(); await f.server.close(); }
  });

  it('a disabled Action refuses without reads and preserves the strict observation result shape', async () => {
    const f = await fixture(false);
    try {
      const request = { ...input, timeout: { durationMs: 10 } };
      const refused = payload(await f.client.callTool({ name: 'watch', arguments: request }));
      expect(refused).toMatchObject({ target: input.target, disposition: 'permission_denied' });
      expect(WaitActionResultV1Schema.safeParse(refused).success).toBe(true);
      expect(f.reads).toBe(0);
      expect(f.listeners.size).toBe(0);
    } finally { await f.client.close(); await f.server.close(); }
  });
});

function refusingWatchSource() {
  const storage = awarenessStorageFixture();
  const results: Array<Awaited<ReturnType<typeof storage.owner.execute>>> = [];
  const bridge = createActionToolExecutorBridge({ surface: 'mcp', executor: {
    execute: async (id, value, context) => {
      const result = await storage.owner.execute(id, value, { ...context, serverId: 'home' });
      results.push(result);
      return result;
    },
  } });
  // The persisted Session read fails after a real baseline and change wakeup.
  // Action executor's thrown-error owner classifies this as action_failed.
  const failure = new Error('Session awareness storage read failed');
  const createServer = () => {
    const server = new McpServer({ name: 'refusing-source', version: '1' }, { capabilities: { resources: { subscribe: true } } });
    server.registerTool('healthy', {}, async () => ({ content: [{ type: 'text', text: 'ready' }] }));
    registerMcpWatchSubscriptions({ server, defaultSessionId: 'session', execute: bridge.executeActionByToolName });
    return server;
  };
  return { storage, results, createServer, fail: () => storage.failStorage(failure) };
}

it('closes only the failed stdio connection and reports a post-baseline watch refusal unchanged', async () => {
  const source = refusingWatchSource();
  const errors: Error[] = [];
  const [wire, peer] = InMemoryTransport.createLinkedPair();
  const serving = serveMcpStdio(source.createServer, { transport: wire, onerror: error => errors.push(error) });
  const client = new Client({ name: 'failed-watch', version: '1' }, { versionNegotiation: { mode: 'auto' } });
  let closed = false;
  client.onclose = () => { closed = true; };
  const [healthyWire, healthyPeer] = InMemoryTransport.createLinkedPair();
  const healthyServing = serveMcpStdio(source.createServer, { transport: healthyWire });
  const healthy = new Client({ name: 'unrelated-watch', version: '1' }, { versionNegotiation: { mode: 'auto' } });
  const uri = 'happier://watch/' + Buffer.from(JSON.stringify(input)).toString('base64url');
  let acknowledged = false;
  client.setNotificationHandler('notifications/subscriptions/acknowledged', {
    params: McpSubscriptionAcknowledgedNotificationSchema.shape.params,
  }, () => { acknowledged = true; });
  try {
    await client.connect(peer);
    await healthy.connect(healthyPeer);
    const terminal = client.request({ method: 'subscriptions/listen', params: { notifications: { resourceSubscriptions: [uri] } } }, z.looseObject({}))
      .then(result => ({ result }), (error: unknown) => ({ error }));
    await expect.poll(() => acknowledged).toBe(true);
    await expect.poll(() => source.storage.listeners.size).toBe(1);
    source.fail();
    await expect.poll(() => errors.length).toBe(1);
    const refused = source.results.find(result => !result.ok);
    expect(refused).toMatchObject({ ok: false, errorCode: 'action_failed', error: 'Session awareness storage read failed' });
    expect(errors[0]).toMatchObject({ code: -32602 });
    expect((errors[0] as ProtocolError).data).toEqual(refused);
    // Native graceful close settles each listen before closing the connection.
    expect(await terminal).toMatchObject({ result: { _meta: {
      [MCP_SUBSCRIPTION_ID_META_KEY]: expect.any(Number),
      [MCP_SERVER_INFO_META_KEY]: { name: 'refusing-source', version: '1' },
    } } });
    await expect.poll(() => closed).toBe(true);
    expect(await healthy.callTool({ name: 'healthy' })).toMatchObject({ content: [{ type: 'text', text: 'ready' }] });
  } finally {
    source.fail();
    await client.close();
    await healthy.close();
    await serving.close();
    await healthyServing.close();
  }
});

it('ends only the failed HTTP watch stream and reports a post-baseline refusal unchanged', async () => {
  const source = refusingWatchSource();
  const errors: Error[] = [];
  const handler = createMcpHttpHandler(source.createServer, { onerror: error => errors.push(error) });
  const metadata = createMcp2026RequestMetadataV1({ name: 'http-refusal', version: '1' }, {});
  const uri = 'happier://watch/' + Buffer.from(JSON.stringify(input)).toString('base64url');
  const controller = new AbortController();
  const request = (id: number, method: string, params: Record<string, unknown> = {}) => {
    const headers = createMcp2026HttpRequestHeadersV1(method);
    // The healthy tool's ASCII name also belongs in the native routing header.
    if (typeof params.name === 'string') headers.set('mcp-name', params.name);
    return new Request('http://127.0.0.1/mcp', {
      method: 'POST', headers,
      body: JSON.stringify({ jsonrpc: '2.0', id, method, params: { ...params, _meta: metadata } }), signal: controller.signal,
    });
  };
  try {
    const response = await handler.fetch(request(1, 'subscriptions/listen', { notifications: { resourceSubscriptions: [uri] } }));
    expect(response.status).toBe(200);
    if (!response.body) throw new Error('Missing native watch stream');
    const events = readMcpHttpEventStream(response.body);
    expect((await events.next()).value).toMatchObject({ method: 'notifications/subscriptions/acknowledged' });
    await expect.poll(() => source.storage.listeners.size).toBe(1);
    source.fail();
    await expect.poll(() => errors.length).toBe(1);
    const refused = source.results.find(result => !result.ok);
    expect(refused).toMatchObject({ ok: false, errorCode: 'action_failed', error: 'Session awareness storage read failed' });
    expect(errors[0]).toMatchObject({ code: -32602 });
    expect((errors[0] as ProtocolError).data).toEqual(refused);
    expect((await events.next()).value).toMatchObject({ id: 1, result: {
      resultType: MCP_RESULT_TYPE_COMPLETE,
      _meta: {
        [MCP_SUBSCRIPTION_ID_META_KEY]: 1,
        [MCP_SERVER_INFO_META_KEY]: { name: 'refusing-source', version: '1' },
      },
    } });
    expect((await events.next()).done).toBe(true);
    const healthy = await handler.fetch(request(2, 'tools/call', { name: 'healthy' }));
    expect(healthy.status).toBe(200);
    expect(await healthy.json()).toMatchObject({ result: { content: [{ type: 'text', text: 'ready' }] } });
  } finally {
    source.fail();
    controller.abort();
    await handler.close();
  }
});


it('preserves passive observations as overlapping native listeners join and leave the same and different URIs', async () => {
  const storage = awarenessStorageFixture();
  const bridge = createActionToolExecutorBridge({ surface: 'mcp', executor: {
    execute: (id, value, context) => storage.owner.execute(id, value, { ...context, serverId: 'home' }),
  } });
  const session = createMcpWatchSession();
  const server = new McpServer({ name: 'overlapping-watch', version: '1' }, { capabilities: { resources: { subscribe: true }, tools: { listChanged: true } } });
  registerMcpWatchSubscriptions({ server, session, defaultSessionId: 'session', execute: bridge.executeActionByToolName });
  const [wire, peer] = InMemoryTransport.createLinkedPair();
  const serving = serveMcpStdio(() => server, { transport: wire });
  const messages: JSONRPCMessage[] = [];
  peer.onmessage = message => { messages.push(message); };
  const uri = 'happier://watch/' + Buffer.from(JSON.stringify(input)).toString('base64url');
  const otherInput = { ...input, condition: { kind: 'needs_attention' } };
  const otherUri = 'happier://watch/' + Buffer.from(JSON.stringify(otherInput)).toString('base64url');
  const count = (id: string, method: string) => messages.filter(message => 'method' in message && message.method === method
    && message.params?._meta?.[MCP_SUBSCRIPTION_ID_META_KEY] === id).length;
  const listen = (id: string, watchedUri = uri) => peer.send({ jsonrpc: '2.0', id, method: 'subscriptions/listen', params: {
    _meta: createMcp2026RequestMetadataV1({ name: 'overlapping-watch-client', version: '1' }, {}),
    notifications: { resourceSubscriptions: [watchedUri] },
  } });
  const listenCatalog = (id: string) => peer.send({ jsonrpc: '2.0', id, method: 'subscriptions/listen', params: {
    _meta: createMcp2026RequestMetadataV1({ name: 'overlapping-watch-client', version: '1' }, {}),
    notifications: { toolsListChanged: true },
  } });
  const cancel = (requestId: string) => peer.send({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId } });
  try {
    await peer.start();
    await listen('first');
    await expect.poll(() => count('first', 'notifications/subscriptions/acknowledged')).toBe(1);
    await expect.poll(() => storage.listeners.size).toBe(1);
    expect(storage.opens).toBe(1);
    const observation = session.subscriptions.get(uri);
    const baselineReads = storage.reads;
    await listen('second');
    await expect.poll(() => count('second', 'notifications/subscriptions/acknowledged')).toBe(1);
    expect(session.subscriptions.get(uri)).toBe(observation);
    expect(storage.opens).toBe(1);
    expect(storage.reads).toBe(baselineReads);
    expect(count('first', 'notifications/resources/updated')).toBe(0);
    expect(count('second', 'notifications/resources/updated')).toBe(0);
    await cancel('first');
    await listen('other', otherUri);
    await expect.poll(() => count('other', 'notifications/subscriptions/acknowledged')).toBe(1);
    await expect.poll(() => storage.listeners.size).toBe(2);
    expect(session.subscriptions.get(uri)).toBe(observation);
    expect(session.subscriptions.get(otherUri)).toBeDefined();
    expect(session.subscriptions.get(otherUri)).not.toBe(observation);
    expect(storage.opens).toBe(2); // Only B opens a new domain feed.
    const readsWithBothUris = storage.reads;
    await listenCatalog('catalog-a');
    await listenCatalog('catalog-b');
    await expect.poll(() => count('catalog-a', 'notifications/subscriptions/acknowledged')).toBe(1);
    await expect.poll(() => count('catalog-b', 'notifications/subscriptions/acknowledged')).toBe(1);
    await session.notifyListChanged('tools');
    await expect.poll(() => count('catalog-a', 'notifications/tools/list_changed')).toBe(1);
    await expect.poll(() => count('catalog-b', 'notifications/tools/list_changed')).toBe(1);
    for (const id of ['first', 'second', 'other']) expect(count(id, 'notifications/tools/list_changed')).toBe(0);

    await cancel('other');
    await expect.poll(() => session.subscriptions.has(otherUri)).toBe(false);
    await expect.poll(() => storage.listeners.size).toBe(1);
    expect(session.subscriptions.get(uri)).toBe(observation);
    expect(storage.opens).toBe(2);
    expect(storage.reads).toBe(readsWithBothUris);
    await session.notifyListChanged('tools');
    await expect.poll(() => count('catalog-a', 'notifications/tools/list_changed')).toBe(2);
    await expect.poll(() => count('catalog-b', 'notifications/tools/list_changed')).toBe(2);
    for (const id of ['first', 'second', 'other']) expect(count(id, 'notifications/tools/list_changed')).toBe(0);

    // B leaving cannot turn A's next real change into a replacement baseline.
    storage.change();
    await expect.poll(() => count('second', 'notifications/resources/updated')).toBe(1);
    expect(count('first', 'notifications/resources/updated')).toBe(0);
    expect(session.subscriptions.get(uri)).toBe(observation);
    expect(count('other', 'notifications/resources/updated')).toBe(0);
    expect(storage.opens).toBe(2);
    expect(storage.reads - readsWithBothUris).toBe(1);
    await cancel('catalog-a');
    await cancel('catalog-b');
    await cancel('second');
    await expect.poll(() => storage.listeners.size).toBe(0);
    await expect.poll(() => session.subscriptions.size).toBe(0);
    await expect.poll(() => session.listChangedSubscribers.size).toBe(0);
  } finally {
    await peer.close();
    await serving.close();
    await session.close();
  }
});
