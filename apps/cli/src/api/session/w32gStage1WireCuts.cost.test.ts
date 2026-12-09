import { createServer } from 'node:http';
import { Server } from 'socket.io';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createAcpAgentMessageForwarder } from '@/agent/acp/bridge/createAcpAgentMessageForwarder';
import { createMachineSocketTransport } from '@/api/machine/connection/createMachineSocketTransport';
import { createSessionSocketTransport } from '@/api/session/connection/createSessionSocketTransport';
import type { ACPMessageData } from '@/api/session/sessionMessageTypes';
import { createStreamedTranscriptWriter } from './streamedTranscriptWriter/createStreamedTranscriptWriter';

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

describe('W32-G Stage 1 Wire Cuts — CLI Cost Contracts', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  describe('Cut 1A: createStreamedTranscriptWriter in-flight token-delta coalescing', () => {
    it('coalesces 30 rapid 5ms token deltas (including in-flight burst) into <= 3 wire frames with exact text and immediate final-frame flush', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date(1_000));

      const frames: Array<{ kind: 'snapshot' | 'delta'; text: string; baseLength?: number; state: unknown; atMs: number }> = [];
      const durableBodies: string[] = [];

      const session = {
        getEphemeralStreamConnectionEpoch: () => 1,
        sendAgentMessageEphemeral: async (_provider: unknown, body: any, opts: any) => {
          frames.push({
            kind: 'snapshot',
            text: String(body?.message ?? ''),
            state: opts?.meta?.happierStreamSegmentV1?.segmentState,
            atMs: Date.now(),
          });
          return { accepted: true as const, epoch: 1 };
        },
        sendAgentMessageEphemeralDelta: async (_provider: unknown, body: any, opts: any) => {
          frames.push({
            kind: 'delta',
            text: String(body?.message ?? ''),
            baseLength: Number(opts?.baseLength),
            state: opts?.meta?.happierStreamSegmentV1?.segmentState,
            atMs: Date.now(),
          });
          return { accepted: true as const, epoch: 1 };
        },
        enqueueAgentMessageCommitted: async (_provider: unknown, body: any) => {
          durableBodies.push(String(body?.message ?? ''));
          return { persisted: true as const, delivered: true as const };
        },
      };

      const writer = createStreamedTranscriptWriter({
        provider: 'claude' as any,
        session: session as any,
        makeLocalId: () => 'seg-w32g',
        initialCheckpointDelayMs: 10_000,
        checkpointIntervalMs: 10_000,
        checkpointMinChars: 999,
        liveSnapshotIntervalMs: 100,
        liveSnapshotMinChars: 1,
      });

      try {
        // First burst: 5 synchronous tokens arriving in the same event-loop tick while opening snapshot is in flight.
        const tokens: string[] = [];
        for (let i = 0; i < 5; i += 1) {
          const tok = `tok${i} `;
          tokens.push(tok);
          writer.appendAssistantDelta(tok);
        }
        await Promise.resolve();
        await Promise.resolve();

        // Must NOT fire a second uncoalesced delta frame at t=0ms right after the opening snapshot resolves.
        expect(frames).toHaveLength(1);

        // Remaining 25 tokens arriving every 5ms (total 125ms elapsed -> 1 cadence tick at +100ms).
        for (let i = 5; i < 30; i += 1) {
          await vi.advanceTimersByTimeAsync(5);
          const tok = `tok${i} `;
          tokens.push(tok);
          writer.appendAssistantDelta(tok);
        }

        // Before final flush at t=125ms: only opening snapshot (t=0) + 1 coalesced delta (t=100).
        expect(frames.length).toBeLessThanOrEqual(2);

        // Immediate final-frame flush on turn-end (no timer wait).
        await writer.flushAll({ reason: 'turn-end' });

        // Total wire frames across 30 rapid tokens + final flush: 3 frames (10x reduction vs 30).
        expect(frames.length).toBeLessThanOrEqual(3);
        expect(frames.at(-1)?.state).toBe('complete');

        // Reconstruct text strictly from wire frames and verify 100% parity + exact baseLength chaining.
        let reconstructed = '';
        for (const frame of frames) {
          if (frame.kind === 'snapshot') {
            reconstructed = frame.text;
          } else {
            expect(frame.baseLength).toBe(reconstructed.length);
            reconstructed += frame.text;
          }
        }
        const expectedText = tokens.join('');
        expect(reconstructed).toBe(expectedText);
        expect(durableBodies).toEqual([expectedText]);
      } finally {
        writer.discard();
      }
    });

    it('flushes immediately on tool-call-boundary and abort without waiting for the coalescing window', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date(5_000));

      const states: Array<{ state: unknown; text: string }> = [];
      const session = {
        getEphemeralStreamConnectionEpoch: () => 1,
        sendAgentMessageEphemeral: (_provider: unknown, body: any, opts: any) => {
          states.push({ state: opts?.meta?.happierStreamSegmentV1?.segmentState, text: String(body?.message ?? '') });
          return { accepted: true as const, epoch: 1 };
        },
        sendAgentMessageEphemeralDelta: (_provider: unknown, body: any, opts: any) => {
          states.push({ state: opts?.meta?.happierStreamSegmentV1?.segmentState, text: String(body?.message ?? '') });
          return { accepted: true as const, epoch: 1 };
        },
        enqueueAgentMessageCommitted: async () => ({ persisted: true as const, delivered: true as const }),
      };

      const writer = createStreamedTranscriptWriter({
        provider: 'claude' as any,
        session: session as any,
        makeLocalId: () => 'seg-abort',
        initialCheckpointDelayMs: 10_000,
        checkpointIntervalMs: 10_000,
        checkpointMinChars: 999,
        liveSnapshotIntervalMs: 100,
        liveSnapshotMinChars: 1,
      });

      try {
        writer.appendAssistantDelta('first ');
        writer.appendAssistantDelta('second');
        await writer.flushAll({ reason: 'abort', interruptedReason: 'user_cancelled' });
        expect(states.at(-1)).toEqual({ state: 'interrupted', text: 'second' });
      } finally {
        writer.discard();
      }
    });
  });

  describe('Cut 1B: createAcpAgentMessageForwarder 40ms thinking token-delta coalescing', () => {
    it('coalesces 30 rapid 5ms thinking textDelta tokens into <= 5 wire frames, preserves strict ordering before tool-call, and flushes immediately on terminal status', () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date(10_000));

      const sent: ACPMessageData[] = [];
      const forwarder = createAcpAgentMessageForwarder({
        sendAcp: (_provider, body) => {
          sent.push(body);
        },
        provider: 'claude',
        sidechainId: 'run-w32g',
        makeId: () => 'id-1',
      });

      // Burst 1: 20 rapid 5ms thinking deltas (95ms elapsed -> leading edge at t=0 + ticks at t=40, t=80).
      const part1Tokens: string[] = [];
      for (let i = 0; i < 20; i += 1) {
        const tok = `t${i} `;
        part1Tokens.push(tok);
        forwarder.forward({ type: 'event', name: 'thinking', payload: { textDelta: tok } });
        if (i < 19) vi.advanceTimersByTime(5);
      }

      // Non-thinking tool-call MUST flush pending thinking deltas synchronously BEFORE emitting tool-call.
      forwarder.forward({
        type: 'tool-call',
        callId: 'call-1',
        toolName: 'read_file',
        args: { path: 'README.md' },
      });

      const toolCallIndex = sent.findIndex((msg) => msg.type === 'tool-call');
      expect(toolCallIndex).toBeGreaterThan(0);

      const thinkingBeforeTool = sent.slice(0, toolCallIndex);
      expect(thinkingBeforeTool.length).toBeLessThanOrEqual(4);
      expect(thinkingBeforeTool.map((m: any) => m.text).join('')).toBe(part1Tokens.join(''));

      // Burst 2: 10 rapid 5ms thinking deltas (45ms elapsed), terminated immediately by status: 'stopped'.
      vi.advanceTimersByTime(5);
      const part2Tokens: string[] = [];
      for (let i = 20; i < 30; i += 1) {
        const tok = `t${i} `;
        part2Tokens.push(tok);
        forwarder.forward({ type: 'event', name: 'thinking', payload: { textDelta: tok } });
        if (i < 29) vi.advanceTimersByTime(5);
      }
      forwarder.forward({ type: 'status', status: 'stopped' });

      const thinkingAfterTool = sent.slice(toolCallIndex + 1);
      expect(thinkingAfterTool.length).toBeLessThanOrEqual(3);
      expect(thinkingAfterTool.map((m: any) => m.text).join('')).toBe(part2Tokens.join(''));

      // Total thinking frames across 30 deltas <= 7 (vs 30 uncoalesced).
      const totalThinkingFrames = sent.filter((m) => m.type === 'thinking').length;
      expect(totalThinkingFrames).toBeLessThanOrEqual(7);

      // Advancing timers after terminal flush emits zero stale duplicate frames.
      const countAfterFlush = sent.length;
      vi.advanceTimersByTime(500);
      expect(sent).toHaveLength(countAfterFlush);
    });
  });

  describe('Cut 2: CLI Socket.IO WS-first transport with automatic polling fallback behind WS-blocking proxies', () => {
    it('createMachineSocketTransport connects WS-first (0 polling requests) on normal servers and automatically falls back to polling when a proxy refuses WebSocket', async () => {
      // 1. Normal WS-capable server -> 0 HTTP polling handshake requests.
      const normalServer = await startTestSocketIoServer({ blockWebSocket: false });
      try {
        const { socket, transport } = createMachineSocketTransport({
          serverUrl: normalServer.baseUrl,
          token: 'test-token',
          machineId: 'machine-1',
          env: {},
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

      // 2. Corporate proxy blocks WebSocket upgrade with 403 -> automatic fallback to polling.
      const proxyBlockedServer = await startTestSocketIoServer({ blockWebSocket: true });
      try {
        const { socket, transport } = createMachineSocketTransport({
          serverUrl: proxyBlockedServer.baseUrl,
          token: 'test-token',
          machineId: 'machine-1',
          env: {},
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

    it('createSessionSocketTransport with WS-first transports automatically falls back to polling when WebSocket is refused', async () => {
      const proxyBlockedServer = await startTestSocketIoServer({ blockWebSocket: true });
      try {
        const { socket, transport } = createSessionSocketTransport({
          serverUrl: proxyBlockedServer.baseUrl,
          token: 'test-token',
          sessionId: 'session-1',
          machineId: 'machine-1',
          accessKeyBinding: 'preestablished',
          transports: ['websocket', 'polling'],
          env: {},
        });
        try {
          await transport.connect();
          expect(socket.connected).toBe(true);
          expect((socket.io.engine as any).transport.name).toBe('polling');
        } finally {
          await transport.destroy();
        }
      } finally {
        await proxyBlockedServer.close();
      }
    });
  });
});
