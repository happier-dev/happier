import { createServer } from 'node:http';
import { InMemoryTransport, McpServer } from '@modelcontextprotocol/server';
import { createMcpHttpHandler, serveMcpStdio } from '@/mcp/sdk/protocolBoundary';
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
