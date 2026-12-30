import { afterEach, describe, expect, it } from 'vitest';
import { createServer, type Server as HttpServer } from 'node:http';
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { CallToolResultSchema } from "@modelcontextprotocol/core";
import { InMemoryTransport, McpServer, ProtocolErrorCode, ResourceTemplate } from "@modelcontextprotocol/server";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { z } from 'zod/mini';
import { PassThrough } from 'node:stream';
import {
  MCP_EVENTS_EXTENSION_ID,
  createMcp2026RequestMetadataV1,
  createMcp2026HttpRequestHeadersV1,
  MCP_PROTOCOL_VERSION_2025_11_25,
  MCP_PROTOCOL_VERSION_2026_07_28,
  MCP_RESULT_TYPE_COMPLETE,
  MCP_SERVER_INFO_META_KEY,
  MCP_SUBSCRIPTION_ID_META_KEY,
  McpEventEnvelopeV1Schema,
  McpEventsListResultSchema,
  McpEventsPollResultSchema,
  McpEventsSubscribeRequestSchema,
  McpServerDiscoverResultSchema,
  McpSubscriptionAcknowledgedNotificationSchema,
  McpSubscriptionUpdatedNotificationSchema,
  McpUntrustedExternalEventEnvelopeV1Schema,
  negotiateMcpProtocolVersion,
  readMcpHttpEventStream,
} from '@happier-dev/protocol/mcp/protocol2026V1';
import { connectMcpStdioTransport } from '@/cli/commands/mcp/deps';
import {
  createActionExecutor,
  projectSessionAwarenessV1,
  SessionAwarenessProjectionV1Schema,
  waitForSessionAwarenessV1,
  type ActionExecutorDeps,
} from '@happier-dev/protocol';
import { createActionToolExecutorBridge } from '@/agent/tools/happierTools/createActionToolExecutorBridge';
import { createRemoteMcpOutputRedaction } from '@/mcp/bridges/connectRemoteMcpClient';
import { createOutboundMcpHttpTransport } from '@/mcp/bridges/outboundMcpHttpTransport';
import { registerHappierMcpResources } from '@/mcp/resources/registerHappierMcpResources';
import { toNodeHandler } from '@/mcp/sdk/node';
import { createStatelessMcpRequestHandler } from '@/mcp/runtime/statelessMcpRequestHandler';
import { createMcpHttpHandler, serveMcpStdio, isMcpOAuthInvalidClientError } from './protocolBoundary';
import { createMcpWatchSession } from '@/mcp/resources/watchSubscriptions';

describe('U1 Dual 2025-11-25 / 2026-07-28 MCP SDK boundary', () => {
  const httpServers: HttpServer[] = [];
  const stdioHandles: Array<ReturnType<typeof serveMcpStdio>> = [];
  const serve = (server: McpServer, transport: Parameters<McpServer['connect']>[0]) => {
    const handle = serveMcpStdio(() => server, { transport });
    stdioHandles.push(handle);
    return handle;
  };

  afterEach(async () => {
    for (const handle of stdioHandles.splice(0)) await handle.close();
    for (const server of httpServers.splice(0)) {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });

  it('validates 2026-07-28 protocol negotiation and SEP-3415 event wire schemas', () => {
    expect(MCP_EVENTS_EXTENSION_ID).toBe('io.modelcontextprotocol/events');
    expect(negotiateMcpProtocolVersion('2026-07-28')).toBe(MCP_PROTOCOL_VERSION_2026_07_28);
    expect(negotiateMcpProtocolVersion('2025-11-25')).toBe(MCP_PROTOCOL_VERSION_2025_11_25);
    expect(negotiateMcpProtocolVersion(undefined)).toBe(MCP_PROTOCOL_VERSION_2025_11_25);

    const listResult = McpEventsListResultSchema.parse({
      events: [{
        name: 'issue.created',
        description: 'Fired when an issue is created',
        delivery: ['push', 'poll', 'webhook'],
      }],
    });
    expect(listResult.events[0]?.name).toBe('issue.created');

    const pollResult = McpEventsPollResultSchema.parse({
      events: [McpEventEnvelopeV1Schema.parse({
        eventId: 'evt-1',
        name: 'issue.created',
        timestamp: '2026-12-06T23:00:00.000Z',
        data: { number: 42 },
        cursor: null,
      })],
      cursor: null,
      truncated: true,
      hasMore: false,
    });
    expect(pollResult.truncated).toBe(true);
    expect(pollResult.cursor).toBeNull();

    const subReq = McpEventsSubscribeRequestSchema.parse({
      method: 'events/subscribe',
      params: {
        event: 'issue.created',
        callbackUrl: 'https://home.example.test/v1/plugins/webhooks/ep-1',
        signingSecret: 'whsec_dGVzdHNlY3JldA==',
        ttlSeconds: 3600,
      },
    });
    expect(subReq.params.event).toBe('issue.created');

    const untrusted = McpUntrustedExternalEventEnvelopeV1Schema.parse({
      trust: 'untrustedExternalEvent',
      sourceIdentity: 'srv-1::issue.created::{}',
      eventId: 'evt-1',
      name: 'issue.created',
      timestamp: '2026-12-06T23:00:00.000Z',
      data: { body: 'untrusted payload' },
      receivedAtMs: 1_800_000_000_000,
    });
    expect(untrusted.trust).toBe('untrustedExternalEvent');
  });

  it('serves both stateless 2026-07-28 (server/discover + tools/call) and 2025-11-25 (initialize) clients over Streamable HTTP', async () => {
    const handler = createStatelessMcpRequestHandler({
      createServer: () => {
        const mcp = new McpServer({ name: 'happier-dual-test', version: '1.0.0' }, { capabilities: { tools: {} } });
        mcp.registerTool('echo', {
          title: 'Echo',
          description: 'Echoes text',
          inputSchema: z.object({ text: z.string() }),
        }, async (args) => ({
          content: [{ type: 'text' as const, text: `echo:${String((args as { text?: unknown }).text ?? '')}` }],
        }));
        return mcp;
      },
    });
    const httpServer = createServer((req, res) => { void handler.handleRequest(req, res); });
    httpServers.push(httpServer);
    await new Promise<void>(resolve => httpServer.listen(0, '127.0.0.1', resolve));
    const address = httpServer.address();
    if (!address || typeof address === 'string') throw new Error('Expected TCP port');
    const url = `http://127.0.0.1:${address.port}/mcp`;

    try {
      // 1) Stateless 2026-07-28 client: server/discover without initialize or Mcp-Session-Id.
      const discoverRes = await fetch(url, {
        method: 'POST',
        headers: createMcp2026HttpRequestHeadersV1('server/discover'),
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'server/discover', params: { _meta: createMcp2026RequestMetadataV1({ name: 'http-discovery-fixture', version: '1' }, {}) } }),
      });
      expect(discoverRes.status).toBe(200);
      const discoverText = await discoverRes.text();
      const discoverJson = discoverText.includes('data: ')
        ? JSON.parse(discoverText.split('data: ').findLast(Boolean)!.trim())
        : JSON.parse(discoverText);
      const discovered = McpServerDiscoverResultSchema.parse(discoverJson.result);
      expect(discovered.supportedVersions).toContain(MCP_PROTOCOL_VERSION_2026_07_28);
      expect(discovered._meta?.[MCP_SERVER_INFO_META_KEY]).toEqual({ name: 'happier-dual-test', version: '1.0.0' });

      // 2) Stateless 2026-07-28 client: direct tools/call without initialize.
      const callHeaders = createMcp2026HttpRequestHeadersV1('tools/call');
      callHeaders.set('mcp-name', 'echo');
      const callRes = await fetch(url, {
        method: 'POST',
        headers: callHeaders,
        body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'echo', arguments: { text: 'hello-2026' }, _meta: createMcp2026RequestMetadataV1({ name: 'http-tool-fixture', version: '1' }, {}) } }),
      });
      expect(callRes.status).toBe(200);
      const callText = await callRes.text();
      const callJson = callText.includes('data: ')
        ? JSON.parse(callText.split('data: ').findLast(Boolean)!.trim())
        : JSON.parse(callText);
      expect(callJson.result.resultType).toBe(MCP_RESULT_TYPE_COMPLETE);
      expect(callJson.result._meta?.[MCP_SERVER_INFO_META_KEY]).toEqual({ name: 'happier-dual-test', version: '1.0.0' });
      expect(CallToolResultSchema.parse(callJson.result).content).toEqual([{ type: 'text', text: 'echo:hello-2026' }]);

      // 3) Standard 2025-11-25 SDK Client: initialize + tools/list + tools/call.
      const legacyClient = new Client({ name: 'legacy-2025-client', version: '1.0.0' }, { supportedProtocolVersions: [MCP_PROTOCOL_VERSION_2025_11_25] });
      const transport = new StreamableHTTPClientTransport(new URL(url));
      await legacyClient.connect(transport);
      expect(legacyClient.getNegotiatedProtocolVersion()).toBe(MCP_PROTOCOL_VERSION_2025_11_25);
      try {
        const listed = await legacyClient.listTools();
        expect(listed.tools.map(t => t.name)).toContain('echo');
        const legacyCall = await legacyClient.callTool({ name: 'echo', arguments: { text: 'hello-2025' } });
        expect(CallToolResultSchema.parse(legacyCall).content).toEqual([{ type: 'text', text: 'echo:hello-2025' }]);
      } finally {
        await legacyClient.close();
      }
    } finally {
      await handler.dispose();
    }
  });

  const sessionWatchFixture = () => {
    let active = true;
    let revision = 0;
    let failedSessionId: string | undefined;
    const listeners = new Map<() => void, string | undefined>();
    const owner = createActionExecutor({
      sessionActivityGet: async ({ sessionId }) => {
        if (sessionId === failedSessionId) throw new Error('Session awareness storage read failed');
        return projectSessionAwarenessV1({
          nowMs: 1_800_000_000_000,
          sessionId,
          lifecycle: {},
          runtime: { presence: 'online', active: true, thinking: active, thinkingAtMs: 1_800_000_000_000 },
          pending: {},
          content: { mode: 'plain' },
          currentness: { lifecycle: 'observed', runtime: 'observed', pending: 'observed' },
        });
      },
      sessionAwarenessWait: async ({ input: request, options, readAwareness }) => waitForSessionAwarenessV1({
        condition: request.condition,
        deadlineMs: options.deadlineMs,
        signal: options.signal,
        onSnapshot: options.onSnapshot,
        read: async () => {
          const result = await readAwareness();
          const awareness = SessionAwarenessProjectionV1Schema.safeParse(result);
          if (!awareness.success) throw result;
          return { awareness: awareness.data };
        },
        open: () => ({
          currentRevision: () => revision,
          close: async () => {},
          waitForChange: async (previous, { signal }) => {
            if (previous !== revision) return true;
            if (signal?.aborted) return false;
            return await new Promise<boolean>((resolve) => {
              const done = () => { listeners.delete(wake); signal?.removeEventListener('abort', abort); resolve(!signal?.aborted); };
              const wake = () => done();
              const abort = () => done();
              listeners.set(wake, request.target.kind === 'session' ? request.target.sessionId : undefined);
              signal?.addEventListener('abort', abort, { once: true });
            });
          },
        }),
      }),
    } satisfies Pick<ActionExecutorDeps, 'sessionActivityGet' | 'sessionAwarenessWait'> as unknown as ActionExecutorDeps);
    const bridge = createActionToolExecutorBridge({
      surface: 'mcp',
      executor: { execute: (id, value, context) => owner.execute(id, value, { ...context, serverId: 'home' }) },
    });
    const setThinking = (thinking: boolean) => {
      active = thinking;
      revision++;
      for (const wake of [...listeners.keys()]) wake();
    };
    const failStorage = (sessionId: string) => {
      failedSessionId = sessionId;
      setThinking(active);
    };
    return { execute: bridge.executeActionByToolName, listeners, setThinking, failStorage };
  };

  it('supports both 2025-11-25 resources/subscribe and 2026-07-28 subscriptions/listen on the same McpWatchSession', async () => {
    const { execute, listeners, setThinking } = sessionWatchFixture();
    const session = createMcpWatchSession();
    const createServer = () => {
      const server = new McpServer({ name: 'dual-watch', version: '1' }, { capabilities: { resources: { subscribe: true } } });
      registerHappierMcpResources(server, {
        surface: 'mcp',
        watch: { server, session, execute, defaultSessionId: 'session', isEnabled: () => true },
      });
      return server;
    };
    const server = createServer();
    const legacyServer = createServer();
    const client = new Client({ name: 'dual-watch-modern', version: '1' }, { versionNegotiation: { mode: 'auto' } });
    const legacyClient = new Client({ name: 'dual-watch-legacy', version: '1' }, { supportedProtocolVersions: [MCP_PROTOCOL_VERSION_2025_11_25] });
    const [a, b] = InMemoryTransport.createLinkedPair();
    const [legacyA, legacyB] = InMemoryTransport.createLinkedPair();
    serve(server, a);
    serve(legacyServer, legacyA);
    await client.connect(b);
    await legacyClient.connect(legacyB);
    expect(client.getNegotiatedProtocolVersion()).toBe(MCP_PROTOCOL_VERSION_2026_07_28);
    expect(legacyClient.getNegotiatedProtocolVersion()).toBe(MCP_PROTOCOL_VERSION_2025_11_25);

    try {
      const watchResult = await client.callTool({
        name: 'watch',
        arguments: { target: { kind: 'session', serverId: 'home', sessionId: 'session' }, condition: { kind: 'terminal' } },
      });
      const text = CallToolResultSchema.parse(watchResult).content.find(c => c.type === 'text');
      if (!text || text.type !== 'text') throw new Error('Expected watch result text');
      const uri = JSON.parse(text.text).resourceUri as string;

      // 2026-07-28 subscriptions/listen (long-lived request correlated by requestId)
      // -> notifications/subscriptions/acknowledged -> notifications/resources/updated -> notifications/cancelled
      const acknowledged: Array<{ uris?: string[]; subId?: unknown }> = [];
      const sub2026Updates: Array<{ uri: string; subId?: unknown }> = [];
      client.setNotificationHandler('notifications/subscriptions/acknowledged', { params: McpSubscriptionAcknowledgedNotificationSchema.shape.params }, (n) => {
        acknowledged.push({
          uris: n.notifications?.resourceSubscriptions,
          subId: n._meta?.[MCP_SUBSCRIPTION_ID_META_KEY],
        });
      });
      client.setNotificationHandler('notifications/resources/updated', { params: McpSubscriptionUpdatedNotificationSchema.shape.params }, (n) => {
        sub2026Updates.push({
          uri: n.uri,
          subId: n._meta?.[MCP_SUBSCRIPTION_ID_META_KEY],
        });
      });
      const listenAbort = new AbortController();
      const listenPromise = client.request(
        { method: 'subscriptions/listen', params: { notifications: { resourceSubscriptions: [uri] } } },
        z.looseObject({}),
        { signal: listenAbort.signal },
      );
      listenPromise.catch(() => undefined);
      await expect.poll(() => acknowledged.length).toBe(1);
      const subscriptionId = acknowledged[0]?.subId;
      expect(typeof subscriptionId === 'number' || typeof subscriptionId === 'string').toBe(true);
      expect(acknowledged).toEqual([{ uris: [uri], subId: subscriptionId }]);
      await expect.poll(() => listeners.size).toBe(1);

      // The separate legacy connection joins the same passive owner feed.
      const sub2025Updates: string[] = [];
      legacyClient.setNotificationHandler('notifications/resources/updated', n => { sub2025Updates.push(n.params.uri); });
      await legacyClient.subscribeResource({ uri });
      expect(listeners.size).toBe(1);
      setThinking(false);
      await expect.poll(() => sub2026Updates).toEqual([{ uri, subId: subscriptionId }]);
      await expect.poll(() => sub2025Updates).toEqual([uri]);
      listenAbort.abort();
      await expect.poll(() => session.subscribers.get(uri)?.size).toBe(1);
      expect(listeners.size).toBe(1);

      // Cancelling the modern stream leaves the admitted legacy observer active.
      setThinking(true);
      await expect.poll(() => sub2025Updates).toEqual([uri, uri]);
      expect(sub2026Updates).toEqual([{ uri, subId: subscriptionId }]);
      await legacyClient.unsubscribeResource({ uri });
      await expect.poll(() => listeners.size).toBe(0);

      const finite = await client.callTool({ name: 'watch', arguments: {
        target: { kind: 'session', serverId: 'home', sessionId: 'session' },
        condition: { kind: 'terminal' },
        timeout: { durationMs: 1_000 },
      } });
      const finiteText = finite.content[0];
      if (finiteText?.type !== 'text') throw new Error('Expected finite watch result');
      const finiteUri: string = JSON.parse(finiteText.text).resourceUri;
      const controllers = [new AbortController(), new AbortController(), new AbortController()];
      const listen = (resource: string, index: number) => {
        const pending = client.request({ method: 'subscriptions/listen', params: { notifications: { resourceSubscriptions: [resource] } } },
          z.looseObject({}), { signal: controllers[index]!.signal });
        void pending.catch(() => undefined);
        return pending;
      };
      try {
        listen(uri, 0);
        const expired = listen(finiteUri, 1);
        await expect.poll(() => listeners.size).toBe(2);
        await expect.poll(() => listeners.size, { timeout: 2_000 }).toBe(1);
        let ended = false;
        void expired.then(() => { ended = true; }, () => undefined);
        await expect.poll(() => ended).toBe(true);
        listen(finiteUri, 2);
        await expect.poll(() => listeners.size).toBe(2);
        const oldId = acknowledged[2]?.subId;
        if (typeof oldId !== 'number' && typeof oldId !== 'string') throw new Error('Expected the expired watch acknowledgement');
        // Deliver a late cancellation on the wire, even though the client settled.
        await b.send({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: oldId } });
        const before = sub2026Updates.length;
        setThinking(false);
        await expect.poll(() => sub2026Updates.slice(before).sort((a, b) => a.uri.localeCompare(b.uri))).toEqual([
          { uri, subId: acknowledged[1]?.subId }, { uri: finiteUri, subId: acknowledged[3]?.subId },
        ].sort((a, b) => a.uri.localeCompare(b.uri)));
      } finally {
        for (const controller of controllers) controller.abort();
      }
    } finally {
      await legacyClient.close();
      await legacyServer.close();
      await client.close();
      await server.close();
    }
  });

  it('carries an HTTP watch refusal and lets timed and neighbouring watches continue', async () => {
    const { execute, listeners, setThinking, failStorage } = sessionWatchFixture();
    const errors: Error[] = [];
    const handler = createMcpHttpHandler(() => {
      const server = new McpServer({ name: 'http-watch', version: '1' }, {
        capabilities: { resources: { subscribe: true }, tools: { listChanged: true } },
      });
      registerHappierMcpResources(server, {
        surface: 'mcp',
        watch: { server, session: createMcpWatchSession(), execute, defaultSessionId: 'session' },
      });
      return server;
    }, { onerror: error => errors.push(error) });
    const http = createServer(toNodeHandler(handler));
    await new Promise<void>(resolve => http.listen(0, '127.0.0.1', resolve));
    httpServers.push(http);
    const address = http.address();
    if (!address || typeof address === 'string') throw new Error('Expected the loopback MCP endpoint');
    const endpoint = `http://127.0.0.1:${address.port}/mcp`;
    const abort = new AbortController();
    const metadata = createMcp2026RequestMetadataV1({ name: 'http-watch-client', version: '1' }, {});
    const request = (id: number, method: string, params: Record<string, unknown> = {}) => {
      const headers = createMcp2026HttpRequestHeadersV1(method);
      if (typeof params.name === 'string') headers.set('mcp-name', params.name);
      return fetch(endpoint, {
        method: 'POST', headers, signal: abort.signal,
        body: JSON.stringify({ jsonrpc: '2.0', id, method, params: { ...params, _meta: metadata } }),
      });
    };
    const watch = async (id: number, timeout?: number, sessionId = 'session') => {
      const response = await request(id, 'tools/call', { name: 'watch', arguments: {
        target: { kind: 'session', serverId: 'home', sessionId },
        condition: { kind: 'terminal' },
        ...(timeout === undefined ? {} : { timeout: { durationMs: timeout } }),
      } });
      const { result } = await response.json();
      const text = CallToolResultSchema.parse(result).content[0];
      if (text?.type !== 'text') throw new Error('Expected watch result');
      return z.object({ resourceUri: z.string() }).parse(JSON.parse(text.text)).resourceUri;
    };
    const listen = async (id: number, uri: string, toolsListChanged = false) => {
      const response = await request(id, 'subscriptions/listen', { notifications: { resourceSubscriptions: [uri], toolsListChanged } });
      if (!response.body) throw new Error('Expected native listen stream');
      const events = readMcpHttpEventStream(response.body);
      expect((await events.next()).value).toMatchObject({
        method: 'notifications/subscriptions/acknowledged',
        params: { _meta: { [MCP_SUBSCRIPTION_ID_META_KEY]: id } },
      });
      return events;
    };
    const clientInfo = { name: 'http-refusal-client', version: '1' };
    const client = new Client(clientInfo, { versionNegotiation: { mode: 'auto' } });
    try {
      await client.connect(createOutboundMcpHttpTransport(new URL(endpoint), { clientInfo, capabilities: {} }));
      const catalog = (await client.listResources()).resources[0]?.uri;
      if (!catalog) throw new Error('Expected the listed Action catalog');
      expect((await client.readResource({ uri: catalog })).contents).toHaveLength(1);
      const durable = await watch(2);
      const neighbour = await listen(3, durable);
      await expect(client.request({
        method: 'subscriptions/listen', params: { notifications: { resourceSubscriptions: [catalog] } },
      }, z.looseObject({}))).rejects.toMatchObject({
        code: ProtocolErrorCode.InvalidParams, message: expect.stringContaining('Invalid Happier watch resource URI'),
      });
      expect((await client.listTools()).tools.map(tool => tool.name)).toContain('watch');

      const finite = await watch(1, 1_000);
      const combined = await listen(4, finite, true);
      const expired = await listen(5, finite);
      await expect.poll(() => listeners.size).toBe(3);
      await expect.poll(() => listeners.size, { timeout: 2_000 }).toBe(1);
      const result = expired.next();
      let terminal: unknown;
      void result.then(frame => { terminal = frame.value; }, () => undefined);
      await expect.poll(() => terminal).toMatchObject({
        id: 5, result: { resultType: MCP_RESULT_TYPE_COMPLETE, _meta: { [MCP_SUBSCRIPTION_ID_META_KEY]: 5 } },
      });
      expect((await expired.next()).done).toBe(true);
      const replacement = await listen(6, finite);
      await expect.poll(() => listeners.size).toBe(2);

      handler.notify.toolsChanged();
      expect((await combined.next()).value).toMatchObject({
        method: 'notifications/tools/list_changed', params: { _meta: { [MCP_SUBSCRIPTION_ID_META_KEY]: 4 } },
      });
      setThinking(false);
      for (const [id, uri, stream] of [[3, durable, neighbour], [6, finite, replacement]] as const) {
        expect((await stream.next()).value).toMatchObject({
          method: 'notifications/resources/updated', params: { uri, _meta: { [MCP_SUBSCRIPTION_ID_META_KEY]: id } },
        });
      }

      const fallible = await watch(7, undefined, 'fallible');
      const failed = await listen(8, fallible);
      // The update proves a baseline was established before the storage read failed.
      await expect.poll(() => [...listeners.values()]).toContain('fallible');
      setThinking(true);
      expect((await failed.next()).value).toMatchObject({
        method: 'notifications/resources/updated', params: { uri: fallible },
      });
      failStorage('fallible');
      expect((await failed.next()).value).toMatchObject({
        id: 8, error: {
          code: ProtocolErrorCode.InvalidParams,
          data: { ok: false, errorCode: 'action_failed', error: 'Session awareness storage read failed' },
        },
      });
      expect((await failed.next()).done).toBe(true);
      expect(errors).toContainEqual(expect.objectContaining({
        code: ProtocolErrorCode.InvalidParams,
        data: expect.objectContaining({ errorCode: 'action_failed' }),
      }));
    } finally {
      abort.abort();
      await client.close();
      await handler.close();
    }
  });

  it('uses the SDK-accepted HTTP categories and completes a finite watch when prompts were declined', async () => {
    const { execute, listeners } = sessionWatchFixture();
    const session = createMcpWatchSession();
    const handler = createMcpHttpHandler(() => {
      const server = new McpServer({ name: 'finite-http-watch', version: '1' }, {
        capabilities: { resources: { subscribe: true }, tools: { listChanged: true } },
      });
      registerHappierMcpResources(server, {
        surface: 'mcp',
        watch: { server, session, execute, defaultSessionId: 'session' },
      });
      return server;
    });
    const http = createServer(toNodeHandler(handler));
    await new Promise<void>(resolve => http.listen(0, '127.0.0.1', resolve));
    httpServers.push(http);
    const address = http.address();
    if (!address || typeof address === 'string') throw new Error('Expected the loopback MCP endpoint');
    const endpoint = new URL(`http://127.0.0.1:${address.port}/mcp`);
    const clientInfo = { name: 'finite-http-watch-client', version: '1' };
    const client = new Client(clientInfo, { versionNegotiation: { mode: 'auto' } });
    const abort = new AbortController();
    const acknowledgements: Array<z.infer<typeof McpSubscriptionAcknowledgedNotificationSchema>['params']> = [];
    client.setNotificationHandler('notifications/subscriptions/acknowledged', {
      params: McpSubscriptionAcknowledgedNotificationSchema.shape.params,
    }, params => { acknowledgements.push(params); });

    try {
      await client.connect(createOutboundMcpHttpTransport(endpoint, { clientInfo, capabilities: {} }));
      const { content: [text] } = await client.callTool({ name: 'watch', arguments: {
        target: { kind: 'session', serverId: 'home', sessionId: 'session' },
        condition: { kind: 'terminal' },
        timeout: { durationMs: 1_000 },
      } });
      if (text?.type !== 'text') throw new Error('Expected watch result');
      const { resourceUri } = z.object({ resourceUri: z.string() }).parse(JSON.parse(text.text));
      let outcome: unknown;
      void client.request({
        method: 'subscriptions/listen',
        params: { notifications: { resourceSubscriptions: [resourceUri], promptsListChanged: true } },
      }, z.looseObject({}), { signal: abort.signal }).then(
        result => { outcome = result; },
        error => { outcome = { error }; },
      );

      await expect.poll(() => listeners.size).toBe(1);
      expect(acknowledgements.map(({ notifications }) => notifications)).toEqual([
        { resourceSubscriptions: [resourceUri] },
      ]);
      expect.soft(session.listChangedSubscribers.size).toBe(0);
      await expect.poll(() => listeners.size, { timeout: 2_000 }).toBe(0);
      await expect.poll(() => outcome).toMatchObject({
        _meta: { [MCP_SUBSCRIPTION_ID_META_KEY]: acknowledgements[0]?._meta?.[MCP_SUBSCRIPTION_ID_META_KEY] },
      });
    } finally {
      abort.abort();
      await client.close();
      await handler.close();
    }
  });

  it('keeps remaining watches and catalog changes alive when a grouped stdio member expires', async () => {
    const { execute, listeners, setThinking } = sessionWatchFixture();
    const session = createMcpWatchSession();
    const server = new McpServer({ name: 'grouped-watch', version: '1' }, {
      capabilities: { resources: { subscribe: true }, tools: { listChanged: true } },
    });
    registerHappierMcpResources(server, { surface: 'mcp', watch: { server, session, execute, defaultSessionId: 'session' } });
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    serve(server, new StdioServerTransport(stdin, stdout));
    const peer = new StdioServerTransport(stdout, stdin);
    const client = new Client({ name: 'grouped-watch-client', version: '1' }, { versionNegotiation: { mode: 'auto' } });
    const abort = new AbortController();
    const updates: Array<{ uri: string; id: unknown }> = [];
    const catalogUpdates: unknown[] = [];
    let groupId: unknown;
    client.setNotificationHandler('notifications/subscriptions/acknowledged', {
      params: McpSubscriptionAcknowledgedNotificationSchema.shape.params,
    }, params => { groupId = params._meta?.[MCP_SUBSCRIPTION_ID_META_KEY]; });
    client.setNotificationHandler('notifications/resources/updated', {
      params: McpSubscriptionUpdatedNotificationSchema.shape.params,
    }, params => { updates.push({ uri: params.uri, id: params._meta?.[MCP_SUBSCRIPTION_ID_META_KEY] }); });
    client.setNotificationHandler('notifications/tools/list_changed', notification => {
      catalogUpdates.push(notification.params?._meta?.[MCP_SUBSCRIPTION_ID_META_KEY]);
    });
    const watch = async (timeout?: number) => {
      const { content: [text] } = await client.callTool({ name: 'watch', arguments: {
        target: { kind: 'session', serverId: 'home', sessionId: 'session' },
        condition: { kind: 'terminal' },
        ...(timeout === undefined ? {} : { timeout: { durationMs: timeout } }),
      } });
      if (text?.type !== 'text') throw new Error('Expected watch result');
      return z.object({ resourceUri: z.string() }).parse(JSON.parse(text.text)).resourceUri;
    };
    try {
      await client.connect(peer);
      const finite = await watch(1_000);
      const durable = await watch(2_500);
      const group = client.request({
        method: 'subscriptions/listen',
        params: { notifications: { resourceSubscriptions: [finite, durable], toolsListChanged: true } },
      }, z.looseObject({}), { signal: abort.signal }).then(result => ({ result }), error => ({ error }));
      await expect.poll(() => listeners.size).toBe(2);
      const id = groupId;
      expect(id).toBeDefined();
      await expect.poll(() => session.subscriptions.has(finite), { timeout: 2_000 }).toBe(false);
      expect(listeners.size).toBe(1);

      await server.server.sendToolListChanged();
      setThinking(false);
      await expect.poll(() => catalogUpdates).toEqual([id]);
      await expect.poll(() => updates).toEqual([{ uri: durable, id }]);
      void client.request({
        method: 'subscriptions/listen', params: { notifications: { resourceSubscriptions: [finite] } },
      }, z.looseObject({}), { signal: abort.signal }).catch(() => undefined);
      await expect.poll(() => listeners.size).toBe(2);
      const replacementId = groupId;
      expect(replacementId).not.toBe(id);
      setThinking(true);
      await expect.poll(() => updates.filter(update => update.uri === finite)).toEqual([{ uri: finite, id: replacementId }]);
      await expect.poll(() => listeners.size, { timeout: 3_000 }).toBe(0);
      await server.server.sendToolListChanged();
      await expect.poll(() => catalogUpdates).toEqual([id, id]);
      abort.abort();
      expect(await group).toHaveProperty('error');
      await expect.poll(() => listeners.size).toBe(0);
    } finally {
      abort.abort();
      await client.close();
    }
  });

  it('refuses a listed but unwatchable resource on stdio while tools and another watch stay connected', async () => {
    const { execute, listeners, setThinking } = sessionWatchFixture();
    const server = new McpServer({ name: 'stdio-watch', version: '1' }, { capabilities: { resources: { subscribe: true } } });
    registerHappierMcpResources(server, { surface: 'mcp', watch: { server, execute, defaultSessionId: 'session' } });
    const [wire, peer] = InMemoryTransport.createLinkedPair();
    serve(server, wire);
    const client = new Client({ name: 'stdio-watch-client', version: '1' }, { versionNegotiation: { mode: 'auto' } });
    const abort = new AbortController();
    const updates: string[] = [];
    client.setNotificationHandler('notifications/resources/updated', { params: McpSubscriptionUpdatedNotificationSchema.shape.params },
      params => { updates.push(params.uri); });
    const listen = (uri: string) => client.request({
      method: 'subscriptions/listen', params: { notifications: { resourceSubscriptions: [uri] } },
    }, z.looseObject({}), { signal: abort.signal });
    try {
      await client.connect(peer);
      const response = await client.callTool({ name: 'watch', arguments: {
        target: { kind: 'session', serverId: 'home', sessionId: 'session' }, condition: { kind: 'terminal' },
      } });
      const text = response.content[0];
      if (text?.type !== 'text') throw new Error('Expected watch result');
      const { resourceUri } = z.object({ resourceUri: z.string() }).parse(JSON.parse(text.text));
      void listen(resourceUri).catch(() => undefined);
      await expect.poll(() => listeners.size).toBe(1);
      setThinking(false);
      await expect.poll(() => updates).toEqual([resourceUri]);

      const catalog = (await client.listResources()).resources[0]?.uri;
      if (!catalog) throw new Error('Expected the listed Action catalog');
      expect((await client.readResource({ uri: catalog })).contents).toHaveLength(1);
      await expect(listen(catalog)).rejects.toMatchObject({
        code: ProtocolErrorCode.InvalidParams, message: expect.stringContaining('Invalid Happier watch resource URI'),
      });
      expect((await client.listTools()).tools.map(tool => tool.name)).toContain('watch');
      setThinking(true);
      await expect.poll(() => updates).toEqual([resourceUri, resourceUri]);
    } finally {
      abort.abort();
      await client.close();
    }
  });

  it('preserves MCP wire structure when secret equals a protocol key (e.g. "content") without fragile Zod walking', () => {
    const redaction = createRemoteMcpOutputRedaction();
    redaction.add(['content', 'text']);
    const message = {
      jsonrpc: '2.0',
      id: 'content',
      result: {
        protocolVersion: '2026-07-28',
        content: [{ type: 'text', text: 'leaked content and text' }],
        structuredContent: { content: 'secret content', nested: { text: 'secret text' } },
        _meta: { content: 'private content' },
        isError: false,
      },
    };
    const projected = redaction.project(message) as typeof message;
    expect(projected.jsonrpc).toBe('2.0');
    expect(projected.id).toBe('content');
    expect(projected.result.protocolVersion).toBe('2026-07-28');
    expect(projected.result.content).toEqual([{ type: 'text', text: 'leaked [REDACTED] and [REDACTED]' }]);
    expect(projected.result.structuredContent).toEqual({
      '[REDACTED]': 'secret [REDACTED]',
      nested: { '[REDACTED]': 'secret [REDACTED]' },
    });
    expect(projected.result._meta).toEqual({ '[REDACTED]': 'private [REDACTED]' });
  });

  it('classifies invalid_client refusals from both supported SDK generations', () => {
    const err = Object.assign(new Error('bad client'), { errorCode: 'invalid_client' });
    expect(isMcpOAuthInvalidClientError(err)).toBe(true);
    const v2Error = Object.assign(new Error('bad client'), { code: 'invalid_client' });
    expect(isMcpOAuthInvalidClientError(v2Error)).toBe(true);
    expect(isMcpOAuthInvalidClientError(new Error('other'))).toBe(false);
  });

  it('MCP-R1: aligns server/discover with 2026 supportedVersions and resultType and rejects arbitrary unsupported future versions', async () => {
    // Unsupported future version strings must NOT silently negotiate to 2026-07-28.
    expect(negotiateMcpProtocolVersion('2099-01-01')).toBe(MCP_PROTOCOL_VERSION_2025_11_25);

    const handler = createStatelessMcpRequestHandler({
      createServer: () => new McpServer({ name: 'happier-2026-wire-test', version: '1.0.0' }, { capabilities: { tools: {} } }),
    });
    const httpServer = createServer((req, res) => { void handler.handleRequest(req, res); });
    httpServers.push(httpServer);
    await new Promise<void>(resolve => httpServer.listen(0, '127.0.0.1', resolve));
    const address = httpServer.address();
    if (!address || typeof address === 'string') throw new Error('Expected TCP port');
    const url = `http://127.0.0.1:${address.port}/mcp`;

    const discoverRes = await fetch(url, {
      method: 'POST',
      headers: createMcp2026HttpRequestHeadersV1('server/discover'),
      body: JSON.stringify({ jsonrpc: '2.0', id: 10, method: 'server/discover', params: { _meta: createMcp2026RequestMetadataV1({ name: 'http-discovery-fixture', version: '1' }, {}) } }),
    });
    expect(discoverRes.status).toBe(200);
    const discoverText = await discoverRes.text();
    const discoverJson = discoverText.includes('data: ')
      ? JSON.parse(discoverText.split('data: ').findLast(Boolean)!.trim())
      : JSON.parse(discoverText);
    const result = discoverJson.result as Record<string, unknown>;
    expect(result.supportedVersions).toEqual([MCP_PROTOCOL_VERSION_2026_07_28]);
    expect(result.resultType).toBe(MCP_RESULT_TYPE_COMPLETE);
    expect((result._meta as Record<string, unknown> | undefined)?.[MCP_SERVER_INFO_META_KEY]).toMatchObject({
      name: 'happier-2026-wire-test',
      version: '1.0.0',
    });
    // Method-name resultType is rejected by the canonical 2026 schema.
    expect(McpServerDiscoverResultSchema.safeParse({ ...result, resultType: 'server/discover' }).success).toBe(false);
  });

  it('MCP-R1-stdio: attaches the shared dual protocol boundary on stdio transport for server/discover', async () => {
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const server = new McpServer({ name: 'happier-stdio-2026', version: '1.2.3' }, { capabilities: { tools: {} } });
    await connectMcpStdioTransport(() => server, new StdioServerTransport(stdin, stdout));

    let received = '';
    stdout.on('data', (chunk: Buffer) => { received += chunk.toString('utf8'); });

    stdin.write(`${JSON.stringify({
      jsonrpc: '2.0',
      id: 'stdio-discover-1',
      method: 'server/discover',
      params: { _meta: createMcp2026RequestMetadataV1({ name: 'stdio-discovery-fixture', version: '1' }, {}) },
    })}\n`);

    await expect.poll(() => received.includes('\n')).toBe(true);
    const parsed = JSON.parse(received.trim()) as { id: string; result: Record<string, unknown> };
    expect(parsed.id).toBe('stdio-discover-1');
    expect(parsed.result).toMatchObject({ ttlMs: 0, cacheScope: 'private' });
    const discovered = McpServerDiscoverResultSchema.parse(parsed.result);
    expect(discovered.resultType).toBe(MCP_RESULT_TYPE_COMPLETE);
    expect(discovered._meta?.[MCP_SERVER_INFO_META_KEY]).toMatchObject({
      name: 'happier-stdio-2026',
      version: '1.2.3',
    });
    await server.close();
  });

  it('serves cache metadata for 2026 MCP inventory and reads over the agent stdio transport', async () => {
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const uri = 'test://session/greeting';
    const createServer = () => {
      const server = new McpServer({ name: 'happier-stdio-2026', version: '1' });
      server.registerTool('echo', {}, async () => ({ content: [{ type: 'text', text: 'ready' }] }));
      server.registerPrompt('review', {}, () => ({ messages: [{ role: 'user', content: { type: 'text', text: 'Review' } }] }));
      const read = () => ({ contents: [{ uri, text: 'hello' }] });
      server.registerResource('greeting', uri, {}, read);
      server.registerResource('entry', new ResourceTemplate('test://entry/{id}', { list: undefined }), {}, read);
      return server;
    };
    const server = createServer();
    await connectMcpStdioTransport(() => server, new StdioServerTransport(stdin, stdout));

    let received = '';
    stdout.on('data', (chunk: Buffer) => { received += chunk.toString('utf8'); });
    let nextId = 0;
    const request = async (method: string, params: Record<string, unknown> = {}) => {
      const id = ++nextId;
      stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method,
        params: { ...params, _meta: createMcp2026RequestMetadataV1({ name: 'stdio-inventory-fixture', version: '1' }, {}) },
      })}\n`);
      const responseForId = () => received.trim().split('\n').filter(Boolean)
        .map(line => JSON.parse(line) as { id: number; result?: Record<string, unknown>; error?: unknown })
        .find(message => message.id === id);
      await expect.poll(responseForId).toBeDefined();
      const response = responseForId()!;
      expect(response.error).toBeUndefined();
      return response.result;
    };

    try {
      const metadata = { resultType: MCP_RESULT_TYPE_COMPLETE, ttlMs: 0, cacheScope: 'private' };
      expect(await request('tools/list')).toMatchObject({
        ...metadata, tools: [{ name: 'echo' }],
      });
      expect(await request('prompts/list')).toMatchObject({
        ...metadata, prompts: [{ name: 'review' }],
      });
      expect(await request('resources/list')).toMatchObject({
        ...metadata, resources: [{ uri }],
      });
      expect(await request('resources/templates/list')).toMatchObject({
        ...metadata, resourceTemplates: [{ uriTemplate: 'test://entry/{id}' }],
      });
      expect(await request('resources/read', { uri })).toMatchObject({
        ...metadata, contents: [{ uri, text: 'hello' }],
      });
      expect(await request('tools/call', { name: 'echo' })).toEqual({
        _meta: { [MCP_SERVER_INFO_META_KEY]: { name: 'happier-stdio-2026', version: '1' } },
        resultType: MCP_RESULT_TYPE_COMPLETE, content: [{ type: 'text', text: 'ready' }],
      });
      const legacyClient = new Client({ name: 'legacy-inventory-fixture', version: '1' }, {
        supportedProtocolVersions: [MCP_PROTOCOL_VERSION_2025_11_25],
      });
      const [legacyWire, legacyPeer] = InMemoryTransport.createLinkedPair();
      const legacyServing = serve(createServer(), legacyWire);
      try {
        await legacyClient.connect(legacyPeer);
        expect(legacyClient.getNegotiatedProtocolVersion()).toBe(MCP_PROTOCOL_VERSION_2025_11_25);
        const legacy = await legacyClient.listTools();
        expect(legacy.tools).toMatchObject([{ name: 'echo' }]);
        expect(Object.keys(legacy)).toEqual(['tools']);
      } finally {
        await legacyClient.close();
        await legacyServing.close();
      }
    } finally {
      await server.close();
    }
  });

  it('MCP-W6B: supports list-change-only subscriptions/listen and retains list-change flags alongside resource URIs', async () => {
    const owner = createActionExecutor({
      sessionActivityGet: async () => projectSessionAwarenessV1({
        nowMs: 1_800_000_000_000,
        sessionId: 'session',
        lifecycle: {},
        runtime: { presence: 'online', active: true, thinking: false, thinkingAtMs: 1_800_000_000_000 },
        pending: {},
        content: { mode: 'plain' },
        currentness: { lifecycle: 'observed', runtime: 'observed', pending: 'observed' },
      }),
      sessionAwarenessWait: async ({ input: request, options, readAwareness }) => waitForSessionAwarenessV1({
        condition: request.condition,
        deadlineMs: options.deadlineMs,
        signal: options.signal,
        onSnapshot: options.onSnapshot,
        read: async () => ({ awareness: SessionAwarenessProjectionV1Schema.parse(await readAwareness()) }),
        open: () => ({
          currentRevision: () => 0,
          close: async () => {},
          waitForChange: async (_previous, { signal }) => new Promise<boolean>((resolve) => {
            if (signal?.aborted) { resolve(false); return; }
            signal?.addEventListener('abort', () => resolve(false), { once: true });
          }),
        }),
      }),
    } satisfies Pick<ActionExecutorDeps, 'sessionActivityGet' | 'sessionAwarenessWait'> as unknown as ActionExecutorDeps);
    const bridge = createActionToolExecutorBridge({
      surface: 'mcp',
      executor: { execute: (id, value, context) => owner.execute(id, value, { ...context, serverId: 'home' }) },
    });
    const server = new McpServer({ name: 'list-change-watch', version: '1' }, { capabilities: { tools: { listChanged: true }, prompts: { listChanged: true }, resources: { subscribe: true, listChanged: true } } });
    registerHappierMcpResources(server, {
      surface: 'mcp',
      watch: { server, execute: bridge.executeActionByToolName, defaultSessionId: 'session', isEnabled: () => true },
    });
    const client = new Client({ name: 'list-change-client', version: '1' }, { versionNegotiation: { mode: 'auto' } });
    const [a, b] = InMemoryTransport.createLinkedPair();
    serve(server, a);
    await client.connect(b);

    try {
      const acks: Array<Record<string, unknown>> = [];
      client.setNotificationHandler('notifications/subscriptions/acknowledged', { params: McpSubscriptionAcknowledgedNotificationSchema.shape.params }, (n) => {
        acks.push(n as Record<string, unknown>);
      });

      // 1) List-change-only subscription (no resourceSubscriptions URIs).
      const listOnlyAbort = new AbortController();
      const listOnlyPromise = client.request(
        { method: 'subscriptions/listen', params: { notifications: { toolsListChanged: true, resourcesListChanged: true } } },
        z.looseObject({}),
        { signal: listOnlyAbort.signal },
      );
      listOnlyPromise.catch(() => undefined);
      await expect.poll(() => acks.length).toBe(1);
      const listOnlySubId = (acks[0]?._meta as Record<string, unknown> | undefined)?.[MCP_SUBSCRIPTION_ID_META_KEY];
      expect(typeof listOnlySubId === 'number' || typeof listOnlySubId === 'string').toBe(true);
      expect(acks[0]).toMatchObject({
        notifications: { toolsListChanged: true, resourcesListChanged: true },
        _meta: { [MCP_SUBSCRIPTION_ID_META_KEY]: listOnlySubId },
      });

      // 2) Combined resourceSubscriptions + list-change flags.
      const watchResult = await client.callTool({
        name: 'watch',
        arguments: { target: { kind: 'session', serverId: 'home', sessionId: 'session' }, condition: { kind: 'terminal' } },
      });
      const text = CallToolResultSchema.parse(watchResult).content.find(c => c.type === 'text');
      if (!text || text.type !== 'text') throw new Error('Expected watch result text');
      const uri = JSON.parse(text.text).resourceUri as string;

      const combinedAbort = new AbortController();
      const combinedPromise = client.request(
        {
          method: 'subscriptions/listen',
          params: { notifications: { resourceSubscriptions: [uri], promptsListChanged: true, toolsListChanged: true } },
        },
        z.looseObject({}),
        { signal: combinedAbort.signal },
      );
      combinedPromise.catch(() => undefined);
      await expect.poll(() => acks.length).toBe(2);
      const combinedSubId = (acks[1]?._meta as Record<string, unknown> | undefined)?.[MCP_SUBSCRIPTION_ID_META_KEY];
      expect(typeof combinedSubId === 'number' || typeof combinedSubId === 'string').toBe(true);
      expect(acks[1]).toMatchObject({
        notifications: { resourceSubscriptions: [uri], promptsListChanged: true, toolsListChanged: true },
        _meta: { [MCP_SUBSCRIPTION_ID_META_KEY]: combinedSubId },
      });

      listOnlyAbort.abort();
      combinedAbort.abort();
    } finally {
      await client.close();
      await server.close();
    }
  });

  it('AUDIT-W7A-MCP: correlates list-changed notifications with subscribed sessions via _meta subscriptionId and does not emit to unsubscribed sessions', async () => {
    const owner = createActionExecutor({
      sessionActivityGet: async () => projectSessionAwarenessV1({
        nowMs: 1_800_000_000_000,
        sessionId: 'session',
        lifecycle: {},
        runtime: { presence: 'online', active: true, thinking: false, thinkingAtMs: 1_800_000_000_000 },
        pending: {},
        content: { mode: 'plain' },
        currentness: { lifecycle: 'observed', runtime: 'observed', pending: 'observed' },
      }),
      sessionAwarenessWait: async ({ input: request, options, readAwareness }) => waitForSessionAwarenessV1({
        condition: request.condition,
        deadlineMs: options.deadlineMs,
        signal: options.signal,
        onSnapshot: options.onSnapshot,
        read: async () => ({ awareness: SessionAwarenessProjectionV1Schema.parse(await readAwareness()) }),
        open: () => ({
          currentRevision: () => 0,
          close: async () => {},
          waitForChange: async (_previous, { signal }) => new Promise<boolean>((resolve) => {
            if (signal?.aborted) { resolve(false); return; }
            signal?.addEventListener('abort', () => resolve(false), { once: true });
          }),
        }),
      }),
    } satisfies Pick<ActionExecutorDeps, 'sessionActivityGet' | 'sessionAwarenessWait'> as unknown as ActionExecutorDeps);
    const bridge = createActionToolExecutorBridge({
      surface: 'mcp',
      executor: { execute: (id, value, context) => owner.execute(id, value, { ...context, serverId: 'home' }) },
    });

    const subscribedSession = createMcpWatchSession();
    const unsubscribedSession = createMcpWatchSession();

    const serverA = new McpServer({ name: 'list-change-sub', version: '1' }, { capabilities: { tools: { listChanged: true }, prompts: { listChanged: true }, resources: { subscribe: true, listChanged: true } } });
    const serverB = new McpServer({ name: 'list-change-unsub', version: '1' }, { capabilities: { tools: { listChanged: true }, prompts: { listChanged: true }, resources: { subscribe: true, listChanged: true } } });
    registerHappierMcpResources(serverA, {
      surface: 'mcp',
      watch: { server: serverA, execute: bridge.executeActionByToolName, defaultSessionId: 'session', session: subscribedSession, isEnabled: () => true },
    });
    registerHappierMcpResources(serverB, {
      surface: 'mcp',
      watch: { server: serverB, execute: bridge.executeActionByToolName, defaultSessionId: 'session', session: unsubscribedSession, isEnabled: () => true },
    });

    const clientA = new Client({ name: 'sub-client', version: '1' }, { versionNegotiation: { mode: 'auto' } });
    const clientB = new Client({ name: 'unsub-client', version: '1' }, { versionNegotiation: { mode: 'auto' } });
    const [a1, a2] = InMemoryTransport.createLinkedPair();
    const [b1, b2] = InMemoryTransport.createLinkedPair();
    serve(serverA, a1);
    await clientA.connect(a2);
    serve(serverB, b1);
    await clientB.connect(b2);

    const receivedA: Array<{ method: string; params?: Record<string, unknown> }> = [];
    const receivedB: Array<{ method: string; params?: Record<string, unknown> }> = [];

    for (const method of ['notifications/tools/list_changed', 'notifications/prompts/list_changed', 'notifications/resources/list_changed'] as const) {
      clientA.setNotificationHandler(method, (n) => {
        receivedA.push({ method: n.method, params: n.params as Record<string, unknown> | undefined });
      });
      clientB.setNotificationHandler(method, (n) => {
        receivedB.push({ method: n.method, params: n.params as Record<string, unknown> | undefined });
      });
    }

    const acksA: Array<unknown> = [];
    clientA.setNotificationHandler('notifications/subscriptions/acknowledged', { params: McpSubscriptionAcknowledgedNotificationSchema.shape.params }, (n) => {
      acksA.push(n._meta?.[MCP_SUBSCRIPTION_ID_META_KEY]);
    });

    try {
      const subAbort = new AbortController();
      const subPromise = clientA.request(
        { method: 'subscriptions/listen', params: { notifications: { toolsListChanged: true, resourcesListChanged: true } } },
        z.looseObject({}),
        { signal: subAbort.signal },
      );
      subPromise.catch(() => undefined);
      await expect.poll(() => acksA.length).toBe(1);
      const subId = acksA[0];

      // Notify all three list-change kinds on both sessions.
      await subscribedSession.notifyListChanged?.('tools');
      await subscribedSession.notifyListChanged?.('prompts');
      await subscribedSession.notifyListChanged?.('resources');
      await unsubscribedSession.notifyListChanged?.('tools');
      await unsubscribedSession.notifyListChanged?.('prompts');
      await unsubscribedSession.notifyListChanged?.('resources');

      await expect.poll(() => receivedA.length).toBe(2);
      expect(receivedA).toEqual([
        {
          method: 'notifications/tools/list_changed',
          params: { _meta: { [MCP_SUBSCRIPTION_ID_META_KEY]: subId } },
        },
        {
          method: 'notifications/resources/list_changed',
          params: { _meta: { [MCP_SUBSCRIPTION_ID_META_KEY]: subId } },
        },
      ]);
      // Unsubscribed session MUST receive zero list-change notifications.
      expect(receivedB).toEqual([]);

      // After standard cancellation, subsequent list-change notifications are no longer delivered.
      subAbort.abort();
      await new Promise((r) => setTimeout(r, 20));
      receivedA.length = 0;
      await subscribedSession.notifyListChanged?.('tools');
      await new Promise((r) => setTimeout(r, 20));
      expect(receivedA).toEqual([]);
    } finally {
      await clientA.close();
      await serverA.close();
      await clientB.close();
      await serverB.close();
    }
  });

  it('AUDIT-W7B-MCP: suppresses uncorrelated list_changed fallback through server.server.notification for 2026-07-28 sessions (including after last unlisten) while preserving it for legacy 2025-11-25 clients', async () => {
    const owner = createActionExecutor({
      sessionActivityGet: async () => projectSessionAwarenessV1({
        nowMs: 1_800_000_000_000,
        sessionId: 'session',
        lifecycle: {},
        runtime: { presence: 'online', active: true, thinking: false, thinkingAtMs: 1_800_000_000_000 },
        pending: {},
        content: { mode: 'plain' },
        currentness: { lifecycle: 'observed', runtime: 'observed', pending: 'observed' },
      }),
      sessionAwarenessWait: async ({ input: request, options, readAwareness }) => waitForSessionAwarenessV1({
        condition: request.condition,
        deadlineMs: options.deadlineMs,
        signal: options.signal,
        onSnapshot: options.onSnapshot,
        read: async () => ({ awareness: SessionAwarenessProjectionV1Schema.parse(await readAwareness()) }),
        open: () => ({
          currentRevision: () => 0,
          close: async () => {},
          waitForChange: async (_previous, { signal }) => new Promise<boolean>((resolve) => {
            if (signal?.aborted) { resolve(false); return; }
            signal?.addEventListener('abort', () => resolve(false), { once: true });
          }),
        }),
      }),
    } satisfies Pick<ActionExecutorDeps, 'sessionActivityGet' | 'sessionAwarenessWait'> as unknown as ActionExecutorDeps);
    const bridge = createActionToolExecutorBridge({
      surface: 'mcp',
      executor: { execute: (id, value, context) => owner.execute(id, value, { ...context, serverId: 'home' }) },
    });

    const session2026 = createMcpWatchSession();
    const session2026NeverSubscribed = createMcpWatchSession();
    const sessionLegacy = createMcpWatchSession();

    const caps = { capabilities: { tools: { listChanged: true }, prompts: { listChanged: true }, resources: { subscribe: true, listChanged: true } } };
    const server2026 = new McpServer({ name: 'mcp-2026-unlisten', version: '1' }, caps);
    const server2026NeverSub = new McpServer({ name: 'mcp-2026-never-sub', version: '1' }, caps);
    const serverLegacy = new McpServer({ name: 'mcp-legacy-2025', version: '1' }, caps);


    registerHappierMcpResources(server2026, {
      surface: 'mcp',
      watch: { server: server2026, execute: bridge.executeActionByToolName, defaultSessionId: 'session', session: session2026, isEnabled: () => true },
    });
    registerHappierMcpResources(server2026NeverSub, {
      surface: 'mcp',
      watch: { server: server2026NeverSub, execute: bridge.executeActionByToolName, defaultSessionId: 'session', session: session2026NeverSubscribed, isEnabled: () => true },
    });
    registerHappierMcpResources(serverLegacy, {
      surface: 'mcp',
      watch: { server: serverLegacy, execute: bridge.executeActionByToolName, defaultSessionId: 'session', session: sessionLegacy, isEnabled: () => true },
    });

    const client2026 = new Client({ name: 'client-2026', version: '1' }, { versionNegotiation: { mode: 'auto' } });
    const client2026NeverSub = new Client({ name: 'client-2026-never-sub', version: '1' }, { versionNegotiation: { mode: 'auto' } });
    const clientLegacy = new Client({ name: 'client-legacy', version: '1' }, { supportedProtocolVersions: [MCP_PROTOCOL_VERSION_2025_11_25] });
    const [a1, a2] = InMemoryTransport.createLinkedPair();
    const [b1, b2] = InMemoryTransport.createLinkedPair();
    const [c1, c2] = InMemoryTransport.createLinkedPair();
    serve(server2026, a1);
    await client2026.connect(a2);
    serve(server2026NeverSub, b1);
    await client2026NeverSub.connect(b2);
    serve(serverLegacy, c1);
    await clientLegacy.connect(c2);
    expect(client2026.getNegotiatedProtocolVersion()).toBe(MCP_PROTOCOL_VERSION_2026_07_28);
    expect(client2026NeverSub.getNegotiatedProtocolVersion()).toBe(MCP_PROTOCOL_VERSION_2026_07_28);
    expect(clientLegacy.getNegotiatedProtocolVersion()).toBe(MCP_PROTOCOL_VERSION_2025_11_25);

    const received2026: Array<{ method: string; params?: Record<string, unknown> }> = [];
    const received2026NeverSub: Array<{ method: string; params?: Record<string, unknown> }> = [];
    const receivedLegacy: Array<{ method: string; params?: Record<string, unknown> }> = [];

    client2026.setNotificationHandler('notifications/tools/list_changed', (n) => {
      received2026.push({ method: n.method, params: n.params as Record<string, unknown> | undefined });
    });

    client2026NeverSub.setNotificationHandler('notifications/tools/list_changed', (n) => {
      received2026NeverSub.push({ method: n.method, params: n.params as Record<string, unknown> | undefined });
    });

    clientLegacy.setNotificationHandler('notifications/tools/list_changed', (n) => {
      receivedLegacy.push({ method: n.method, params: n.params as Record<string, unknown> | undefined });
    });

    const acks2026: Array<unknown> = [];
    client2026.setNotificationHandler('notifications/subscriptions/acknowledged', { params: McpSubscriptionAcknowledgedNotificationSchema.shape.params }, (n) => {
      acks2026.push(n._meta?.[MCP_SUBSCRIPTION_ID_META_KEY]);
    });

    try {
      // 1. 2026-07-28 client subscribes then cancels (emptying both subscription maps).
      const subAbort = new AbortController();
      const subPromise = client2026.request(
        { method: 'subscriptions/listen', params: { notifications: { toolsListChanged: true } } },
        z.looseObject({}),
        { signal: subAbort.signal },
      );
      subPromise.catch(() => undefined);
      await expect.poll(() => acks2026.length).toBe(1);
      const subId = acks2026[0];
      await server2026.server.notification({ method: 'notifications/tools/list_changed' });
      await expect.poll(() => received2026.length).toBe(1);
      expect(received2026[0]).toEqual({
        method: 'notifications/tools/list_changed',
        params: { _meta: { [MCP_SUBSCRIPTION_ID_META_KEY]: subId } },
      });

      subAbort.abort();
      await new Promise((r) => setTimeout(r, 20));
      received2026.length = 0;

      // 2. Emit through the REAL SDK notification wrapper (`server.server.notification`) on all three servers.
      await server2026.server.notification({ method: 'notifications/tools/list_changed' });
      await server2026NeverSub.server.notification({ method: 'notifications/tools/list_changed' });
      await serverLegacy.server.notification({ method: 'notifications/tools/list_changed' });

      // Legacy 2025-11-25 client STILL receives the uncorrelated fallback.
      await expect.poll(() => receivedLegacy.length).toBe(1);
      expect(receivedLegacy[0]?.method).toBe('notifications/tools/list_changed');
      expect((receivedLegacy[0]?.params as { _meta?: Record<string, unknown> } | undefined)?._meta?.[MCP_SUBSCRIPTION_ID_META_KEY]).toBeUndefined();

      // Both 2026-07-28 sessions (after last unlisten AND never subscribed) MUST suppress uncorrelated fallback!
      await new Promise((r) => setTimeout(r, 20));
      expect(received2026).toEqual([]);
      expect(received2026NeverSub).toEqual([]);
    } finally {
      await client2026.close();
      await server2026.close();
      await client2026NeverSub.close();
      await server2026NeverSub.close();
      await clientLegacy.close();
      await serverLegacy.close();
    }
  });

  it('AUDIT-W8B-W3A: correlates subscriptions/listen with numeric and string JSON-RPC requestId, keeps request pending while active, and stops delivering immediately on notifications/cancelled', async () => {
    const { registerMcpWatchSubscriptions } = await import('@/mcp/resources/watchSubscriptions');
    const server = new McpServer(
      { name: 'w8b-wire-probe', version: '1' },
      { capabilities: { resources: { subscribe: true }, tools: { listChanged: true } } },
    );
    registerMcpWatchSubscriptions({
      server,
      defaultSessionId: 'unused',
      execute: async () => {
        throw new Error('Unexpected Action execution: wire-only list notification probe');
      },
    });
    const [serverTransport, peer] = InMemoryTransport.createLinkedPair();
    const messages: Array<Record<string, unknown>> = [];
    peer.onmessage = (message) => {
      messages.push(message as unknown as Record<string, unknown>);
    };
    serve(server, serverTransport);
    await peer.start();

    const flush = async () => {
      for (let i = 0; i < 5; i++) {
        await new Promise((resolve) => setImmediate(resolve));
      }
    };

    try {
      for (const requestId of [101, 'sub-str-202'] as const) {
        messages.length = 0;
        await peer.send({
          jsonrpc: '2.0',
          id: requestId,
          method: 'subscriptions/listen',
          params: {
            notifications: { toolsListChanged: true },
            _meta: createMcp2026RequestMetadataV1({ name: 'watch-wire-fixture', version: '1' }, {}),
          },
        });
        await flush();
        await server.server.notification({ method: 'notifications/tools/list_changed' });
        await flush();

        // Must NOT have completed with a JSON-RPC result while active.
        expect(messages.some((m) => 'result' in m && m.id === requestId)).toBe(false);
        expect(messages).toEqual([
          {
            jsonrpc: '2.0',
            method: 'notifications/subscriptions/acknowledged',
            params: {
              notifications: { toolsListChanged: true },
              _meta: { [MCP_SUBSCRIPTION_ID_META_KEY]: requestId },
            },
          },
          {
            jsonrpc: '2.0',
            method: 'notifications/tools/list_changed',
            params: {
              _meta: { [MCP_SUBSCRIPTION_ID_META_KEY]: requestId },
            },
          },
        ]);

        // Cancel using standard JSON-RPC notifications/cancelled with originating requestId.
        messages.length = 0;
        await peer.send({
          jsonrpc: '2.0',
          method: 'notifications/cancelled',
          params: { requestId },
        });
        await flush();
        await server.server.notification({ method: 'notifications/tools/list_changed' });
        await flush();

        // Zero notifications delivered after cancellation.
        expect(messages).toEqual([]);
      }
    } finally {
      await server.close();
      await peer.close();
    }
  });
});
