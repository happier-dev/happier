import { createServer } from 'node:http';
import { performance } from 'node:perf_hooks';
import { Server } from 'socket.io';
import { describe, expect, it } from 'vitest';

import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { createServerBackedSessionTranscriptStore, createSettledTranscriptHistoryFollow } from './createServerBackedSessionTranscriptStore';
import { createSessionTranscriptFollowLeaseRegistry, followSessionTranscript } from './followSessionTranscript';

describe('Home-backed transcript Action waits', () => {
  it('waits for content and access changes, retries a throttled read, and releases on abort or revocation', async () => {
    let rows: { id: string; seq: number; localId: null; createdAt: number; updatedAt: number; content: { t: 'plain'; v: unknown } }[] = [];
    let reads = 0;
    let throttleNextRead = false;
    let canRead = true;
    const http = createServer((request, response) => {
      reads++;
      if (!canRead) {
        response.writeHead(404);
        response.end(JSON.stringify({ error: 'session_not_found' }));
        return;
      }
      if (throttleNextRead) {
        throttleNextRead = false;
        response.writeHead(429, { 'Retry-After': '1' });
        response.end(JSON.stringify({ error: 'rate_limited' }));
        return;
      }
      const url = new URL(request.url ?? '/', 'http://fixture');
      const after = Number(url.searchParams.get('afterSeq') ?? 0);
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({ messages: rows.filter((row) => row.seq > after), hasMore: false, nextAfterSeq: null }));
    });
    const io = new Server(http, { path: '/v1/updates/' });
    await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve));
    const address = http.address();
    if (!address || typeof address === 'string') throw new Error('Missing fixture address');
    const endpoint = `http://127.0.0.1:${address.port}`;
    const registry = createSessionTranscriptFollowLeaseRegistry({ idleTtlMs: 20 });
    const connectionChanges: boolean[] = [];
    let controller = new AbortController();
    const store = createServerBackedSessionTranscriptStore({ token: 'terminal-test', sessionId: 'session-1', mode: 'plain', ctx: null,
      settledHistoryFollow: createSettledTranscriptHistoryFollow(connected => connectionChanges.push(connected)) });
    const follow = (cursor: string) => runWithServerHttpBaseUrl(endpoint, () => followSessionTranscript({
      store,
      registry, sessionId: 'session-1', signal: controller.signal,
      input: { cursor, leaseId: 'lease-1', waitForChanges: true },
    }));
    const update = (body: unknown) => io.emit('update', { id: 'update', seq: 1, createdAt: 1, body });
    try {
      const first = follow('tail');
      void first.catch(() => undefined);
      await expect.poll(() => io.engine.clientsCount).toBe(1);
      await expect.poll(() => reads).toBe(1);
      await new Promise((resolve) => setTimeout(resolve, 40));
      expect(reads).toBe(1);
      expect(registry.activeCount()).toBe(1);
      rows = [{ id: 'row-1', seq: 1, localId: null, createdAt: 1, updatedAt: 1,
        content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'appended' } } } }];
      throttleNextRead = true;
      const emittedAt = performance.now();
      update({ t: 'new-message', delivery: 'full' as const, sid: 'session-1', message: rows[0] });
      await expect(first).rejects.toMatchObject({ response: { status: 429 }, retryAfterMs: 1000 });
      expect(registry.activeCount()).toBe(1);
      await expect(follow('tail')).resolves.toMatchObject({ ok: true, items: [{ seq: 1 }], nextCursor: '1' });
      const socketToActionMs = performance.now() - emittedAt;
      console.info('WAKE_TIMING', JSON.stringify({ socketToActionMs }));
      expect(socketToActionMs).toBeLessThan(1000);
      // A revision between Action calls must survive on the retained lease.
      update({ t: 'message-updated', delivery: 'full' as const, sid: 'session-1', message: { ...rows[0], updatedAt: 2 } });
      await new Promise<void>((resolve) => setImmediate(resolve));
      await expect(follow('1')).resolves.toMatchObject({ ok: true, items: [],
        changes: [{ kind: 'revision', messageId: 'row-1', seq: 1 }] });
      const second = follow('1');
      await new Promise((resolve) => setTimeout(resolve, 40));
      expect(reads).toBe(4);
      rows.push({ ...rows[0]!, id: 'row-2', seq: 2 });
      update({ t: 'new-message', delivery: 'full' as const, sid: 'session-1', message: rows[1] });
      const secondResult = await second;
      expect(secondResult).toMatchObject({ ok: true, items: [{ seq: 2 }], nextCursor: '2' });
      if (!secondResult.ok) throw new Error('Second follow failed');
      expect(secondResult.items).toHaveLength(1);
      const idle = follow('2');
      void idle.catch(() => undefined);
      await new Promise((resolve) => setTimeout(resolve, 40));
      expect(reads).toBe(5);
      controller.abort();
      await expect(idle).rejects.toMatchObject({ name: 'AbortError' });
      expect(registry.activeCount()).toBe(0);
      await expect.poll(() => io.engine.clientsCount).toBe(0);

      controller = new AbortController();
      const access = follow('2');
      void access.catch(() => undefined);
      await expect.poll(() => reads).toBe(6);
      update({ t: 'account-change', changeKinds: ['session'], entityIds: ['another-session'] });
      await new Promise((resolve) => setTimeout(resolve, 40));
      expect(reads).toBe(6);
      canRead = false;
      update({ t: 'account-change', changeKinds: ['session'], entityIds: ['session-1'] });
      await expect.poll(() => reads).toBe(7);
      await expect(access).rejects.toMatchObject({ response: { status: 404 } });
      expect(registry.activeCount()).toBe(0);

      // The waiter gets a transport transition even though no history read failed.
      canRead = true;
      const reconnect = follow('2');
      void reconnect.catch(() => undefined);
      await expect.poll(() => reads).toBe(8);
      const [socket] = Array.from(io.sockets.sockets.values());
      socket!.conn.close();
      await expect.poll(() => connectionChanges).toEqual([false, true]);
      await expect(reconnect).resolves.toMatchObject({ ok: true, items: [], changes: [{ kind: 'reset' }] });
      expect(reads).toBe(9);
    } finally {
      controller.abort();
      await registry.dispose();
      await new Promise<void>((resolve) => io.close(() => resolve()));
    }
  });
});
