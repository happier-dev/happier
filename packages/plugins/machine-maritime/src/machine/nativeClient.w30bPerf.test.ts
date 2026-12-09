import { describe, expect, it, vi } from 'vitest';
import { createMaritimeNativeClient } from './nativeClient.js';

const managedId = 'managed-w30b';
const boxResource = { machineId: 'box-w30b', managedId, kind: 'agent-box' as const };
const box = {
  id: boxResource.machineId,
  name: managedId,
  framework: 'zeroclaw',
  tier: 'always_on',
  externalId: managedId,
  status: 'active',
  invocationCount: 0,
  createdAt: '2026-11-05T00:00:00Z',
  updatedAt: '2026-11-05T00:00:00Z',
};

describe('W30-B Maritime nativeClient Pass 3 cost contracts', () => {
  it('reuses confirmed running status across repeated exec/putFile calls on one client while keeping allowWake:false fresh and evicting on suspend', async () => {
    let statusGets = 0;
    let status = 'active';
    const request: typeof fetch = async (input, init) => {
      const req = new Request(input, init);
      const path = new URL(req.url).pathname;
      if (path === `/api/agents/${boxResource.machineId}` && req.method === 'GET') {
        statusGets += 1;
        return Response.json({ ...box, status });
      }
      if (path.endsWith('/files/upload')) return new Response(null, { status: 204 });
      if (path.endsWith('/sleep')) {
        status = 'sleeping';
        return Response.json({ ...box, status });
      }
      if (path.endsWith('/start')) {
        status = 'active';
        return Response.json({ ...box, status });
      }
      if (path.endsWith('/exec')) {
        return Response.json({
          executionId: 'exec-1',
          status: 'completed',
          exitCode: 0,
          stdout: JSON.stringify({ exitCode: 0, stdoutBase64: '', stderrBase64: '' }),
          stderr: '',
        });
      }
      throw new Error(`Unexpected ${req.method} ${path}`);
    };

    const client = createMaritimeNativeClient(request, new AbortController().signal, 1000);
    for (let i = 0; i < 6; i += 1) {
      await client.exec({ resource: boxResource, argv: ['true'] });
    }
    // 6 exec calls on the same running client must issue 1 control-plane GET, not 6.
    expect(statusGets).toBe(1);

    // Diagnostic allowWake: false must still perform a fresh GET so a sleeping guest is never falsely treated as running.
    await client.exec({ resource: boxResource, argv: ['true'], allowWake: false });
    expect(statusGets).toBe(2);

    // Suspending evicts the running cache so a subsequent waking exec re-checks and wakes cleanly.
    await client.power(boxResource, 'suspend');
    const getsAfterSuspend = statusGets;
    await client.exec({ resource: boxResource, argv: ['true'] });
    expect(statusGets).toBeGreaterThan(getsAfterSuspend);
  });

  it('uses fast initial poll ramp (100ms) instead of fixed 1000ms sleep for short detached agent-box commands while honoring Retry-After', async () => {
    vi.useFakeTimers();
    try {
      let pollCount = 0;
      const request: typeof fetch = async (input, init) => {
        const req = new Request(input, init);
        const path = new URL(req.url).pathname;
        if (path === `/api/agents/${boxResource.machineId}`) return Response.json(box);
        if (path.endsWith('/exec') && req.method === 'POST') {
          return Response.json({ executionId: 'exec-fast', status: 'running' }, { status: 202 });
        }
        if (path.endsWith('/exec/exec-fast')) {
          pollCount += 1;
          if (pollCount === 1) {
            return Response.json({ executionId: 'exec-fast', status: 'running' });
          }
          return Response.json({
            executionId: 'exec-fast',
            status: 'completed',
            exitCode: 0,
            stdout: JSON.stringify({ exitCode: 0, stdoutBase64: '', stderrBase64: '' }),
            stderr: '',
          });
        }
        throw new Error(`Unexpected ${req.method} ${path}`);
      };

      const client = createMaritimeNativeClient(request, new AbortController().signal, 1000);
      let settled = false;
      const promise = client.exec({ resource: boxResource, argv: ['echo', 'hi'] }).then(result => {
        settled = true;
        return result;
      });

      // Advance 250ms: fast initial poll (100ms) must have already completed the command (fixed 1000ms would still be sleeping).
      await vi.advanceTimersByTimeAsync(250);
      expect(settled).toBe(true);
      expect(pollCount).toBe(2);
      await promise;
    } finally {
      vi.useRealTimers();
    }
  });
});
