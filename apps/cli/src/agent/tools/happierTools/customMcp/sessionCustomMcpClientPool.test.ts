import { createServer } from 'node:http';
import { InMemoryTransport, McpServer } from '@modelcontextprotocol/server';
import { createMcpHttpHandler, serveMcpStdio } from '@/mcp/sdk/protocolBoundary';
import { isJSONRPCRequest } from '@/mcp/sdk/client';
import { JSONRPCMessageSchema } from '@/mcp/sdk/core';
import { toNodeHandler } from '@/mcp/sdk/node';
import { createSessionMcpCustomToolsBridge, type SessionCustomMcpServer } from '@/mcp/runtime/sessionMcpToolsBridge';
import { describe, expect, it, vi } from 'vitest';

import { createSessionCustomMcpClientPool } from './sessionCustomMcpClientPool';

describe('sessionCustomMcpClientPool lazy connections (CM-B1)', () => {
  it('does not resolve a lazy connection until get() and disposes immediately if aborted mid-resolve', async () => {
    let releaseResolve!: () => void;
    const resolveEntered = new Promise<void>(resolve => { releaseResolve = resolve; });
    let finishResolve!: () => void;
    const allowFinish = new Promise<void>(resolve => { finishResolve = resolve; });
    const disposeSpy = vi.fn(async () => undefined);
    const resolveSpy = vi.fn(async () => {
      releaseResolve();
      await allowFinish;
      return {
        kind: 'stdio' as const,
        config: { command: 'fixture-tool', args: [] },
        dispose: disposeSpy,
      };
    });

    const pool = createSessionCustomMcpClientPool({ processEnv: {} });
    expect(resolveSpy).toHaveBeenCalledTimes(0);

    const pending = pool.get('lazy-1', { kind: 'lazy', resolve: resolveSpy });
    await resolveEntered;
    expect(resolveSpy).toHaveBeenCalledTimes(1);

    // Abort pool while resolve() is still in-flight; once resolve() finishes,
    // its dispose() handle must still be invoked so temp files / OAuth leases never leak.
    const disposePromise = pool.dispose(new Error('session_closed'));
    finishResolve();
    await expect(pending).rejects.toThrow('session_closed');
    await disposePromise;
    expect(disposeSpy).toHaveBeenCalledTimes(1);
  });
});


it('fails the call that was working when its server ended, and asks for the current way with the next one', async () => {
  // Each start says which it is. The tool of the first one works until its process ends.
  const serve = (start: number) => ({ command: process.execPath, args: ['-e', `
    require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
      const { id, method, params } = JSON.parse(line);
      if (id === undefined) return;
      if (method === 'tools/call' && ${start} === 1) return process.exit(1);
      const result = method === 'initialize' ? { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'own', version: '1' } }
        : { content: [{ type: 'text', text: 'start ${start}' }] };
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\\n');
    });`] });
  const ended = { command: process.execPath, args: ['-e', ''] };
  const pool = createSessionCustomMcpClientPool({ processEnv: process.env });
  let way = serve(1);
  const connection = { kind: 'lazy' as const, resolve: async () => ({ kind: 'stdio' as const, config: way, renew: async () => serve(2) }) };
  const call = async () => (await pool.get('own', connection)).client.callTool({ name: 'work', arguments: {} });
  try {
    await pool.get('own', connection);
    way = ended;
    await expect(call()).rejects.toThrow();
    await expect(call()).resolves.toMatchObject({ content: [{ text: 'start 2' }] });
  } finally { await pool.dispose(); }
});

it.each([404, 405])('keeps calling tools when the optional HTTP GET returns %i and reconnects after session loss', async getStatus => {
  let session = 0;
  let expired = false;
  let finishGet!: () => void;
  const getAnswered = new Promise<void>(resolve => { finishGet = resolve; });
  const server = createServer((request, response) => {
    if (request.method === 'GET') {
      response.writeHead(getStatus).end(finishGet);
      return;
    }
    void (async () => {
      let body = '';
      for await (const chunk of request) body += chunk;
      const message = JSONRPCMessageSchema.parse(JSON.parse(body));
      const reply = (result: object, headers = {}) => response.writeHead(200, {
        'content-type': 'application/json', ...headers,
      }).end(JSON.stringify({ jsonrpc: '2.0', id: 'id' in message ? message.id : undefined, result }));
      if (isJSONRPCRequest(message) && message.method === 'server/discover') {
        response.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({
          jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'Method not found' },
        }));
      } else if (isJSONRPCRequest(message) && message.method === 'initialize') {
        session += 1;
        expired = false;
        reply({ protocolVersion: message.params?.protocolVersion, capabilities: { tools: {} },
          serverInfo: { name: 'own-tool-server', version: '1' } }, { 'mcp-session-id': String(session) });
      } else if (expired || request.headers['mcp-session-id'] !== String(session)) {
        response.writeHead(404).end('Session not found');
      } else if (isJSONRPCRequest(message) && message.method === 'tools/call') {
        reply({ content: [{ type: 'text', text: `session ${session}` }] });
      } else {
        response.writeHead(202).end();
      }
    })().catch(() => { if (!response.headersSent) response.writeHead(500); response.end(); });
  });
  const pool = createSessionCustomMcpClientPool({ processEnv: {} });
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected HTTP source address');
    const connection: SessionCustomMcpServer['connection'] = {
      kind: 'remote', config: { transport: 'http', url: `http://127.0.0.1:${address.port}/mcp`, headers: {}, redactionValues: [] },
    };
    const call = async () => (await pool.get('own', connection)).client.callTool({ name: 'work', arguments: {} });
    await pool.get('own', connection);
    await getAnswered;
    await expect(call()).resolves.toMatchObject({ content: [{ text: 'session 1' }] });

    expired = true;
    await expect(call()).rejects.toThrow();
    await expect(call()).resolves.toMatchObject({ content: [{ text: 'session 2' }] });
  } finally {
    await pool.dispose();
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});

it.each(['stdio', 'http'] as const)('retains all selected native tools across more than 64 %s pages', async kind => {
  // Exercise each pool constructor through its real full-inventory consumer.
  // 65 pages deliberately cross the SDK default, rather than imposing a product catalog budget.
  const createSource = () => {
    const source = new McpServer({ name: 'large-selected-catalog', version: '1' }, { capabilities: { tools: {} } });
    source.server.setRequestHandler('tools/list', async request => {
      const page = Number(request.params?.cursor ?? 0);
      return { tools: [{ name: `page_${page}`, inputSchema: { type: 'object' as const } }],
        ...(page < 64 ? { nextCursor: String(page + 1) } : {}) };
    });
    return source;
  };
  const [upstreamWire, sourceWire] = InMemoryTransport.createLinkedPair();
  const sourceServing = kind === 'stdio' ? serveMcpStdio(createSource, { transport: sourceWire }) : undefined;
  const httpHandler = kind === 'http' ? createMcpHttpHandler(createSource) : undefined;
  const httpServer = httpHandler ? createServer(toNodeHandler(httpHandler)) : undefined;
  const pool = createSessionCustomMcpClientPool({ processEnv: {},
    prepareTransport: async () => ({ transport: upstreamWire }) });
  try {
    if (httpServer) await new Promise<void>((resolve, reject) => {
      httpServer.once('error', reject);
      httpServer.listen(0, '127.0.0.1', resolve);
    });
    let connection: SessionCustomMcpServer['connection'];
    if (kind === 'stdio') {
      connection = { kind: 'stdio', config: { command: process.execPath, args: [] } };
    } else {
      const address = httpServer?.address();
      if (!address || typeof address === 'string') throw new Error('Expected HTTP source address');
      connection = { kind: 'remote', config: { transport: 'http', url: `http://127.0.0.1:${address.port}/mcp`,
        headers: {}, redactionValues: [] } };
    }
    const selected: SessionCustomMcpServer = { id: 'large', source: 'large', connection };
    const bridge = createSessionMcpCustomToolsBridge({ pool, readServers: () => new Map([[selected.id, selected]]),
      authorize: async () => { throw new Error('Discovery must not execute a selected tool'); }, isConfined: () => false });
    const result = await bridge.listNative(selected.source);
    expect(result.tools.map(tool => tool.name)).toEqual(Array.from({ length: 65 }, (_, page) => `page_${page}`));
  } finally {
    await pool.dispose();
    await sourceServing?.close();
    await httpHandler?.close();
    if (httpServer) await new Promise<void>((resolve, reject) => httpServer.close(error => error ? reject(error) : resolve()));
  }
});
