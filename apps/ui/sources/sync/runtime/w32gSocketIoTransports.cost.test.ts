import { createServer } from 'node:http';
import { Server } from 'socket.io';
import { afterEach, describe, expect, it, vi } from 'vitest';

async function startTestSocketIoServer(opts: Readonly<{ blockWebSocket: boolean }>) {
  const httpServer = createServer();
  const ioServer = new Server(httpServer, {
    path: '/v1/updates/',
    transports: ['polling', 'websocket'],
  });

  let pollingRequests = 0;
  let wsUpgrades = 0;

  httpServer.on('request', (req) => {
    if (req.url?.includes('transport=polling')) {
      pollingRequests += 1;
    }
  });

  if (opts.blockWebSocket) {
    httpServer.removeAllListeners('upgrade');
    httpServer.on('upgrade', (_req, socket) => {
      wsUpgrades += 1;
      socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      socket.destroy();
    });
  } else {
    httpServer.on('upgrade', () => {
      wsUpgrades += 1;
    });
  }

  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  const address = httpServer.address();
  if (!address || typeof address === 'string') {
    throw new Error('Expected TCP address');
  }
  const baseUrl = `http://127.0.0.1:${address.port}`;

  return {
    baseUrl,
    getStats: () => ({ pollingRequests, wsUpgrades }),
    close: async () => {
      await new Promise<void>((resolve) => ioServer.close(() => resolve()));
    },
  };
}

describe('W32-G Stage 1 Cut 2 — UI Socket.IO WS-First Transport with Automatic Polling Fallback', () => {
  afterEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
  });

  it('resolveSocketIoTransportOptionsForCarrier selects WS-first with tryAllTransports fallback by default and websocket-only for iroh or forced config', async () => {
    const mod = await import('./socketIoTransports');
    expect(typeof (mod as Record<string, unknown>).resolveSocketIoTransportOptionsForCarrier).toBe('function');

    const resolveOptions = (mod as unknown as {
      resolveSocketIoTransportOptionsForCarrier: (carrier: 'https' | 'iroh' | undefined) => {
        transports: string[];
        engineOptions?: { tryAllTransports?: boolean };
      };
    }).resolveSocketIoTransportOptionsForCarrier;

    expect(resolveOptions(undefined)).toEqual({
      transports: ['websocket', 'polling'],
      engineOptions: { tryAllTransports: true },
    });
    expect(resolveOptions('https')).toEqual({
      transports: ['websocket', 'polling'],
      engineOptions: { tryAllTransports: true },
    });
    expect(resolveOptions('iroh')).toEqual({
      transports: ['websocket'],
    });
  });

  it('createConcurrentServerSocketTransport connects WS-first (0 polling requests) on normal servers and falls back to polling when WebSocket is blocked', async () => {
    // Use real socket.io-client rather than global testkit stub for this wire-level contract test.
    vi.doUnmock('socket.io-client');
    const { createConcurrentServerSocketTransport } = await import(
      './orchestration/concurrentServerConnections/createConcurrentServerSocketTransport'
    );

    const normalServer = await startTestSocketIoServer({ blockWebSocket: false });
    try {
      const { socket, transport } = createConcurrentServerSocketTransport({
        serverUrl: normalServer.baseUrl,
        token: 'ui-token',
      });
      try {
        await transport.connect();
        expect(socket.connected).toBe(true);
        expect((socket.io.engine as any).transport.name).toBe('websocket');
        expect(normalServer.getStats().pollingRequests).toBe(0);
      } finally {
        await transport.destroy();
      }
    } finally {
      await normalServer.close();
    }

    const proxyBlockedServer = await startTestSocketIoServer({ blockWebSocket: true });
    try {
      const { socket, transport } = createConcurrentServerSocketTransport({
        serverUrl: proxyBlockedServer.baseUrl,
        token: 'ui-token',
      });
      try {
        await transport.connect();
        expect(socket.connected).toBe(true);
        expect((socket.io.engine as any).transport.name).toBe('polling');
        expect(proxyBlockedServer.getStats().wsUpgrades).toBeGreaterThanOrEqual(1);
        expect(proxyBlockedServer.getStats().pollingRequests).toBeGreaterThanOrEqual(1);
      } finally {
        await transport.destroy();
      }
    } finally {
      await proxyBlockedServer.close();
    }
  });
});
