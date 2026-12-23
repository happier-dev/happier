import { describe, expect, it } from 'vitest';
import { createSuperserveNativeClient } from './nativeClient.js';
import { createSuperservePreparationClient } from './preparation.js';

const sourceId = '1b4e28ba-2fa1-11d2-883f-0016d3cca427';
const seed = {
  sandboxId: 'sb-use-' + sourceId,
  name: 'happier-prepared-w25b-one',
  managedId: 'prepared-w25b-one',
};

describe('machine-superserve W25-B cost contracts', () => {
  it('caches active guest session across preparation exec/putFile calls (12 -> 1 /activate RTTs) and refreshes on 401', async () => {
    let activateCalls = 0;
    let guestAuthFailuresRemaining = 0;
    let tokenVersion = 1;
    const seedDto = () => ({
      id: seed.sandboxId,
      name: seed.name,
      status: 'active',
      metadata: { 'happier-managed-id': seed.managedId },
      access_token: `guest-token-v${tokenVersion}`,
    });

    const request: typeof fetch = async (url, init) => {
      const req = new Request(url, init);
      const location = new URL(req.url);
      if (location.origin === 'https://sandbox.superserve.ai') {
        if (guestAuthFailuresRemaining > 0) {
          guestAuthFailuresRemaining--;
          tokenVersion++;
          return Response.json({ error: { message: 'expired' } }, { status: 401 });
        }
        expect(req.headers.get('x-access-token')).toBe(`guest-token-v${tokenVersion}`);
        if (location.pathname === '/exec') {
          return Response.json({
            exit_code: 0,
            stdout: JSON.stringify({ exitCode: 0, stdoutBase64: Buffer.from('/tmp/staged').toString('base64'), stderrBase64: '' }),
            stderr: '',
          });
        }
        if (location.pathname === '/files') {
          const path = location.searchParams.get('path') ?? '';
          const bytes = new Uint8Array(await req.arrayBuffer());
          return Response.json({ path, size: bytes.length });
        }
      }
      if (location.pathname === '/sandboxes' && req.method === 'POST') {
        return Response.json(seedDto(), { status: 201 });
      }
      if (location.pathname === '/sandboxes/' + seed.sandboxId + '/activate') {
        activateCalls++;
        return Response.json(seedDto());
      }
      if (location.pathname === '/sandboxes/' + seed.sandboxId + '/pause') {
        return new Response(null, { status: 204 });
      }
      if (location.pathname === '/sandboxes/' + seed.sandboxId + '/snapshot') {
        return Response.json({ id: 'snapshot-w25b', sandbox_id: sourceId, name: seed.name, status: 'ready' }, { status: 201 });
      }
      throw new Error(`Unexpected route: ${req.method} ${location.href}`);
    };

    const prep = createSuperservePreparationClient(request);
    const files = Array.from({ length: 10 }, (_, index) => ({
      path: `bin/file-${index}.js`,
      contentsBase64: Buffer.from(`payload-${index}`).toString('base64'),
    }));
    const built = await prep.build({
      operationId: 'w25b-one',
      input: {
        launch: {
          provider: { pluginId: 'happier.machine.superserve', localId: 'superserve' },
          schemaVersion: 1,
          choices: { template: 'chosen/base' },
        },
        cli: {
          identity: 'fixture:0.3.0',
          versionId: '0.3.0',
          binaryPath: '/opt/happier/cli/happier',
          installScript: 'printf cli',
          files,
        },
      },
    });
    expect(built).toMatchObject({ kind: 'ready' });
    // Before W25-B: 12 /activate calls (1 mkdir + 10 putFile + 1 install); W25-B: 1; W60-P4: 0 (seeded from acquire/inspect).
    expect(activateCalls).toBe(0);

    // Verify 401 refresh and power eviction on direct client.
    activateCalls = 0;
    const native = createSuperserveNativeClient(request);
    await native.exec({ resource: seed, argv: ['true'] });
    await native.exec({ resource: seed, argv: ['true'] });
    expect(activateCalls).toBe(1);

    guestAuthFailuresRemaining = 1;
    await native.exec({ resource: seed, argv: ['true'] });
    expect(activateCalls).toBe(2);

    await native.power(seed, 'suspend');
    await native.exec({ resource: seed, argv: ['true'] });
    expect(activateCalls).toBe(3);
  });

  it('overlaps active+deleted recoverSeed queries (peak 1 -> 2) and avoids redundant 3rd inspect in retireSeed', async () => {
    let inFlightFind = 0;
    let peakFind = 0;
    let seedInspectCalls = 0;
    let seedDeleted = false;
    const findGates: Array<() => void> = [];
    const waitFind = () => new Promise<void>(resolve => {
      findGates.push(resolve);
      if (findGates.length >= 2) for (const release of findGates.splice(0)) release();
    });

    const request: typeof fetch = async (url, init) => {
      const req = new Request(url, init);
      const location = new URL(req.url);
      if (location.pathname === '/sandboxes' && req.method === 'GET') {
        inFlightFind++;
        peakFind = Math.max(peakFind, inFlightFind);
        try {
          await Promise.race([waitFind(), new Promise<void>(resolve => setTimeout(resolve, 40))]);
          const deletedOnly = location.searchParams.get('status') === 'deleted';
          return Response.json(deletedOnly
            ? [{ id: seed.sandboxId, name: seed.name, status: 'deleted', metadata: { 'happier-managed-id': seed.managedId } }]
            : []);
        } finally {
          inFlightFind--;
        }
      }
      if (location.pathname === '/sandboxes/' + seed.sandboxId + '/snapshots') {
        return Response.json([{ id: 'snapshot-w25b', sandbox_id: sourceId, name: seed.name, status: 'ready' }]);
      }
      if (location.pathname === '/snapshots/snapshot-w25b' && req.method === 'GET') {
        return Response.json({}, { status: 404 });
      }
      if (location.pathname === '/sandboxes/' + seed.sandboxId && req.method === 'DELETE') {
        seedDeleted = true;
        return new Response(null, { status: 204 });
      }
      if (location.pathname === '/sandboxes/' + seed.sandboxId && req.method === 'GET') {
        seedInspectCalls++;
        return Response.json({
          id: seed.sandboxId,
          name: seed.name,
          status: seedDeleted ? 'deleted' : 'paused',
          metadata: { 'happier-managed-id': seed.managedId },
        });
      }
      throw new Error(`Unexpected route: ${req.method} ${location.href}`);
    };

    const prep = createSuperservePreparationClient(request);
    const inspected = await prep.inspect({ operationId: 'w25b-one', launch: { template: 'chosen/base' } });
    expect(inspected).toMatchObject({ kind: 'ready' });
    expect(peakFind).toBe(2);

    const destroyed = await prep.destroy({
      nativeOperation: { name: seed.name, managedId: seed.managedId, seed, snapshotId: 'snapshot-w25b' },
    });
    expect(destroyed).toEqual({ kind: 'confirmed' });
    // Before: 3 GET /sandboxes/{id} (before + inside destroy + redundant after). After: 2.
    expect(seedInspectCalls).toBe(2);
  });
});
