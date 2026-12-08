import { describe, expect, it } from 'vitest';
import { createDigitalOceanNativeClient } from './nativeClient.js';

describe('machine-digitalocean destroy volume parallelism cost contract', () => {
  it('deletes owned volumes concurrently in destroy() while preserving remainingVolumeIds order on partial failure', async () => {
    let inFlight = 0;
    let peak = 0;
    let waiting = 0;
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });

    const client = createDigitalOceanNativeClient({
      token: 'test-token',
      fetch: async (input, init) => {
        const path = new URL(String(input)).pathname;
        const method = init?.method ?? 'GET';
        if (path === '/v2/droplets/42' && method === 'DELETE') {
          return new Response(null, { status: 204 });
        }
        if (path === '/v2/droplets/42' && method === 'GET') {
          return new Response(JSON.stringify({ id: 'not_found', message: 'not found' }), { status: 404 });
        }
        if (path.startsWith('/v2/volumes/') && method === 'DELETE') {
          inFlight++;
          peak = Math.max(peak, inFlight);
          waiting++;
          if (waiting >= 3) release();
          await Promise.race([gate, new Promise<void>(resolve => setTimeout(resolve, 40))]);
          inFlight--;
          if (path.endsWith('/vol-2')) {
            return new Response(JSON.stringify({ id: 'server_error', message: 'busy' }), { status: 500 });
          }
          return new Response(null, { status: 204 });
        }
        if (path.startsWith('/v2/volumes/') && method === 'GET') {
          return new Response(JSON.stringify({ id: 'not_found', message: 'not found' }), { status: 404 });
        }
        throw new Error(`Unexpected request: ${method} ${path}`);
      },
    });

    const destroyed = await client.destroy({
      dropletId: 42,
      ownedVolumeIds: ['vol-1', 'vol-2', 'vol-3'],
    });
    expect(destroyed).toMatchObject({
      kind: 'incomplete',
      dropletAbsent: true,
      remainingVolumeIds: ['vol-2'],
    });
    // BEFORE: peak === 1 (3 serial volume deletes); AFTER: peak === 3 (1 concurrent wave).
    expect(peak).toBe(3);
  });
});
