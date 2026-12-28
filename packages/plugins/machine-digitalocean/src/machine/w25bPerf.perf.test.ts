import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createDigitalOceanPreparationClient } from './preparation.js';

const launch = { regionSlug: 'nyc3', sizeSlug: 's-1vcpu-1gb', imageId: 1, publicNetworking: { ipv6: false } };
const operationId = 'w25b-do-perf';
const operationTag = 'happier-prepared-' + createHash('sha256').update(operationId).digest('hex');

const json = (status: number, value?: unknown) =>
  value === undefined
    ? new Response(null, { status })
    : new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });

describe('machine-digitalocean preparation W25-B cost contracts', () => {
  it('fetches snapshot candidates in locate() with bounded(6) concurrency and overlaps snapshot+droplet deletes in destroy()', async () => {
    let inFlightSnapshotGets = 0;
    let peakSnapshotGets = 0;
    const snapGates: Array<() => void> = [];
    const waitSnapWave = () => new Promise<void>(resolve => {
      snapGates.push(resolve);
      if (snapGates.length >= 6) for (const release of snapGates.splice(0)) release();
    });

    let inFlightDeletes = 0;
    let peakDeletes = 0;
    const deleteGates: Array<() => void> = [];
    const waitDeletePair = () => new Promise<void>(resolve => {
      deleteGates.push(resolve);
      if (deleteGates.length >= 2) for (const release of deleteGates.splice(0)) release();
    });

    const snapshotIds = Array.from({ length: 10 }, (_, idx) => 100 + idx);
    let dropletPresent = true;
    let ownedSnapshotPresent = true;

    const client = createDigitalOceanPreparationClient({
      token: 'fixture-token',
      fetch: async (input, init) => {
        const method = init?.method ?? 'GET';
        const url = new URL(String(input));
        const path = url.pathname;
        if (path === '/v2/droplets/42' && method === 'GET') {
          return dropletPresent
            ? json(200, {
              droplet: {
                id: 42,
                name: 'builder',
                status: 'off',
                tags: [operationTag],
                volume_ids: [],
                region: { slug: launch.regionSlug },
                size_slug: launch.sizeSlug,
                image: { id: launch.imageId },
                snapshot_ids: ownedSnapshotPresent ? snapshotIds : [],
              },
            })
            : json(404, { id: 'not_found' });
        }
        if (path === '/v2/droplets/42/actions' && method === 'GET') {
          return json(200, { actions: [], links: {} });
        }
        if (path.startsWith('/v2/snapshots/') && method === 'GET') {
          const snapId = path.slice('/v2/snapshots/'.length);
          inFlightSnapshotGets++;
          peakSnapshotGets = Math.max(peakSnapshotGets, inFlightSnapshotGets);
          try {
            await Promise.race([waitSnapWave(), new Promise<void>(resolve => setTimeout(resolve, 40))]);
            if (snapId === '109' && ownedSnapshotPresent) {
              return json(200, {
                snapshot: {
                  id: '109',
                  name: operationTag,
                  resource_id: '42',
                  resource_type: 'droplet',
                  regions: [launch.regionSlug],
                  tags: [operationTag],
                },
              });
            }
            if (snapId === '109') return json(404, { id: 'not_found' });
            return json(200, {
              snapshot: {
                id: snapId,
                name: `unrelated-${snapId}`,
                resource_id: '42',
                resource_type: 'droplet',
                regions: [launch.regionSlug],
                tags: [],
              },
            });
          } finally {
            inFlightSnapshotGets--;
          }
        }
        if ((path === '/v2/snapshots/109' || path === '/v2/droplets/42') && method === 'DELETE') {
          inFlightDeletes++;
          peakDeletes = Math.max(peakDeletes, inFlightDeletes);
          try {
            await Promise.race([waitDeletePair(), new Promise<void>(resolve => setTimeout(resolve, 40))]);
            if (path === '/v2/snapshots/109') ownedSnapshotPresent = false;
            else dropletPresent = false;
            return json(204);
          } finally {
            inFlightDeletes--;
          }
        }
        throw new Error(`Unexpected DigitalOcean request: ${method} ${path}`);
      },
      waitForObservation: async () => {},
    });

    const inspected = await client.inspect({ nativeOperation: { operationTag, launch, dropletId: 42 } });
    expect(inspected).toMatchObject({ kind: 'failed', code: 'digitalocean_preparation_cleanup_required' });
    expect(peakSnapshotGets).toBe(6);

    const destroyed = await client.destroy({ nativeOperation: { operationTag, launch, dropletId: 42, snapshotId: '109' } });
    expect(destroyed).toEqual({ kind: 'confirmed' });
    expect(peakDeletes).toBe(2);
  });
});
