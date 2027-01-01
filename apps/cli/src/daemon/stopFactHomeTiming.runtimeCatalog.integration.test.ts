import { once } from 'node:events';
import { createServer, type ServerResponse } from 'node:http';

import { expect, it, vi } from 'vitest';

import { createDaemonControlApp } from './controlServer';
import { createDaemonAdmissionDrain } from './lifecycle/admissionDrain';
import { legacyPidSessionTrackingKey } from './sessions/sessionTrackingKey';
import { createWorkflowRunStorageClient } from './workflows/workflowRunStorageClient';

it.each(['today', 'acknowledged', 'connection reset', 'no answer'] as const)(
  'measures bulk Stop timing with Home storage: %s', async mode => {
    const received = Promise.withResolvers<ServerResponse>();
    const home = createServer((request, response) => {
      request.once('end', () => received.resolve(response));
      request.resume();
    });
    home.listen(0, '127.0.0.1');
    await once(home, 'listening');
    const address = home.address();
    if (!address || typeof address === 'string') throw new Error('Expected HTTP address');
    const admissionDrain = createDaemonAdmissionDrain();
    const storage = createWorkflowRunStorageClient({
      token: 'test-token', serverHttpBaseUrl: `http://127.0.0.1:${address.port}`,
      machineId: 'machine_local', createPublisherHeader: async () => 'test-proof',
    });
    const stopSession = vi.fn(async () => ({ status: 'stopped' as const }));
    const requestShutdown = vi.fn();
    const factSettled = vi.fn();
    if (mode !== 'today') admissionDrain.registerWorkflowStop((sessionIds, signal) => {
      expect([...sessionIds]).toEqual(['sess-1']);
      expect(admissionDrain.isQuiescing()).toBe(true);
      expect(admissionDrain.isFinalShutdown()).toBe(false);
      return storage.execute({ operation: 'invocations.fact', runId: 'workflow-run' }, { signal })
        .then(() => factSettled('stored'), () => factSettled('unavailable'));
    });
    const app = createDaemonControlApp({
      getChildren: () => [{ trackingKey: legacyPidSessionTrackingKey(111), startedBy: 'daemon', pid: 111, happySessionId: 'sess-1' }],
      admissionDrain, machineId: 'machine_local', stopSession, requestShutdown,
      spawnSession: async () => ({ type: 'success' as const, sessionId: 'unused' }),
      onHappySessionWebhook: () => {}, controlToken: 'test-token',
    });
    const injectStop = () => app.inject({
      method: 'POST', url: '/stop', headers: { 'x-happier-daemon-token': 'test-token' },
      payload: { stopSessions: true },
    });
    let pending: ReturnType<typeof injectStop> | undefined;
    try {
      await app.ready();
      const started = performance.now();
      pending = injectStop();
      if (mode !== 'today') {
        const response = await received.promise;
        expect(response.req.url).toBe('/v3/automations/runs/workflow-storage');
        const result = await pending;
        expect(result.statusCode).toBe(200);
        expect(stopSession).toHaveBeenCalledOnce();
        expect(factSettled).not.toHaveBeenCalled();
        console.info(`Bulk Stop ${mode} returned while Home held the reply after ${Math.round(performance.now() - started)}ms`);
        const watchdog = new AbortController();
        const finalShutdown = admissionDrain.joinWorkflowStopFacts(watchdog.signal);
        if (mode === 'acknowledged') {
          response.setHeader('content-type', 'application/json');
          response.end('{}');
        } else if (mode === 'connection reset') {
          response.destroy();
        } else {
          watchdog.abort();
        }
        await finalShutdown;
        await vi.waitFor(() => expect(factSettled).toHaveBeenCalledWith(mode === 'acknowledged' ? 'stored' : 'unavailable'));
      }
      const result = await pending;
      console.info(`Bulk Stop ${mode}: ${Math.round(performance.now() - started)}ms`);
      expect(result.statusCode).toBe(200);
      expect(result.json()).toMatchObject({ status: 'stopping' });
      expect(stopSession).toHaveBeenCalledOnce();
      await vi.waitFor(() => expect(requestShutdown).toHaveBeenCalledOnce());
    } finally {
      home.closeAllConnections();
      await pending;
      await app.close();
      await new Promise<void>(resolve => home.close(() => resolve()));
    }
  },
);
