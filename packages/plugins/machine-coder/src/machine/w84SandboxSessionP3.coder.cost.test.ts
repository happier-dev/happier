import { performance } from 'node:perf_hooks';
import { describe, expect, it } from 'vitest';
import { createCoderClient } from './nativeClient.js';

function delay(ms: number) { return new Promise((r) => setTimeout(r, ms)); }
function summarize(times: number[]) {
  const s = [...times].sort((a, b) => a - b);
  return { median: Number(s[Math.floor(s.length / 2)]!.toFixed(2)), min: Number(s[0]!.toFixed(2)), max: Number(s[s.length - 1]!.toFixed(2)) };
}

describe('W84-P3 Coder cloud sandbox read() overlap cost contract', () => {
  it('P3: client.inspect overlaps /users/me and /workspaces/:id in 1 RTT wave (was 2) while preserving ownerId refusal precedence', async () => {
    const resource = {
      workspaceId: 'ws-1',
      workspaceName: 'happier-mm-1',
      ownerId: 'u-1',
      ownerName: 'alice',
      organizationId: 'org-1',
      templateId: 'tpl-1',
      agentName: 'main',
      managedId: 'mm-1',
    };
    const workspaceDto = {
      id: 'ws-1',
      name: 'happier-mm-1',
      owner_id: 'u-1',
      owner_name: 'alice',
      organization_id: 'org-1',
      template_id: 'tpl-1',
      dormant_at: null,
      latest_build: {
        id: 'b-1',
        workspace_id: 'ws-1',
        status: 'running',
        transition: 'start',
        template_version_id: 'tv-1',
        job: { status: 'succeeded' },
        resources: [{ agents: [{ id: 'a-1', name: 'main', status: 'connected', directory: '/home/coder' }] }],
      },
    };

    const runInspect = async (latencyMs: number, userId = 'u-1') => {
      let inFlight = 0;
      let maxInFlight = 0;
      const client = createCoderClient({
        observedAt: Date.now(),
        signal: new AbortController().signal,
        waitForObservation: async () => {},
        request: async (path) => {
          inFlight++;
          maxInFlight = Math.max(maxInFlight, inFlight);
          if (latencyMs > 0) await delay(latencyMs);
          inFlight--;
          if (path.includes('/users/me')) {
            return Response.json({ id: userId, username: 'alice' }, { status: 200 });
          }
          return Response.json(workspaceDto, { status: 200 });
        },
      });
      const t0 = performance.now();
      const out = await client.inspect(resource);
      return { elapsed: performance.now() - t0, maxInFlight, out };
    };

    const res = await runInspect(20);
    expect(res.out.availability).toBe('present');
    expect(res.maxInFlight).toBeGreaterThanOrEqual(2);

    // Owner mismatch still fails closed by rejecting with typed permission_denied
    await expect(runInspect(0, 'other-user')).rejects.toMatchObject({ code: 'permission_denied' });

    const times: number[] = [];
    for (let t = 0; t < 5; t++) times.push((await runInspect(20)).elapsed);
    console.log('W84_PLUGIN_CODER_INSPECT_JSON=' + JSON.stringify(summarize(times)));
  });
});
