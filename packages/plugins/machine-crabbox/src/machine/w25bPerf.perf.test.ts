import { afterEach, describe, expect, it } from 'vitest';
import { rm } from 'node:fs/promises';
import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import type { ExecService, PluginProcessResult } from '@happier-dev/plugin-sdk/exec';
import { createCrabboxCloudPreparation } from './cloudPreparation.js';
import type { CrabboxHttp } from './nativeClient.js';

const launch = {
  backendId: 'aws' as const,
  transport: 'coordinator' as const,
  namespace: 'test',
  target: 'linux' as const,
  nativeImageId: 'ami-base',
  nativeSizeId: 'm7i.large',
  ttlSeconds: 5400,
  idleTimeoutSeconds: 1800,
};
const contributionRef = { pluginId: 'happier.machine.crabbox', localId: 'crabbox-coordinator' };
const input = {
  launch: { provider: contributionRef, schemaVersion: 1, choices: launch },
  cli: {
    identity: 'public:test',
    versionId: 'v1',
    binaryPath: '/opt/happier/bin/happier',
    installScript: 'true',
    files: [{ path: 'payload', contentsBase64: Buffer.from('cli').toString('base64') }],
  },
};
const okProc = (): PluginProcessResult => ({
  stdout: new Uint8Array(),
  stderr: new Uint8Array(),
  stdoutTruncated: false,
  stderrTruncated: false,
  termination: { observed: { kind: 'exit', exitCode: 0 }, requestedBy: { kind: 'none' } },
});

const cleanupRoots = new Set<string>();
afterEach(async () => {
  await Promise.all([...cleanupRoots].map(root => rm(root, { recursive: true, force: true })));
  cleanupRoots.clear();
});

describe('machine-crabbox cloudPreparation W25-B cost contracts', () => {
  it('overlaps checkpoint+lease reads in inspect()/build() and overlaps retire+verify in finishBuild() (peak 1 -> 2)', async () => {
    let lease: Record<string, unknown> | undefined;
    let checkpoint: Record<string, unknown> | undefined;
    let leaseGetCount = 0;

    let inFlightPreflight = 0;
    let peakPreflight = 0;
    const preflightGates: Array<() => void> = [];
    const waitPreflight = () => new Promise<void>(resolve => {
      preflightGates.push(resolve);
      if (preflightGates.length >= 2) for (const release of preflightGates.splice(0)) release();
    });

    let inFlightFinish = 0;
    let peakFinish = 0;
    const finishGates: Array<() => void> = [];
    const waitFinish = () => new Promise<void>(resolve => {
      finishGates.push(resolve);
      if (finishGates.length >= 2) for (const release of finishGates.splice(0)) release();
    });

    let inFinishPhase = false;

    const http: CrabboxHttp = async (url, init) => {
      const method = init.method ?? 'GET';
      const body = init.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {};
      if (url.endsWith('/v1/checkpoints') && method === 'POST') {
        checkpoint = {
          ...body,
          provider: 'aws',
          target: 'linux',
          state: 'ready',
          image: { id: 'ami-w25b', kind: 'aws-ami', state: 'available', architecture: 'amd64' },
        };
        inFinishPhase = true;
        return Response.json({ checkpoint });
      }
      if (url.endsWith('?verify=true')) {
        inFlightFinish++;
        peakFinish = Math.max(peakFinish, inFlightFinish);
        try {
          await Promise.race([waitFinish(), new Promise<void>(resolve => setTimeout(resolve, 40))]);
          return Response.json({ checkpoint, image: { id: 'ami-w25b', state: 'available' } });
        } finally {
          inFlightFinish--;
        }
      }
      if (url.endsWith('/release')) {
        inFlightFinish++;
        peakFinish = Math.max(peakFinish, inFlightFinish);
        try {
          await Promise.race([waitFinish(), new Promise<void>(resolve => setTimeout(resolve, 40))]);
          lease = { ...lease, state: 'released', cleanupStatus: 'complete', cleanupCompletedAt: '2026-12-07T00:00:00Z', releaseDeletesServer: true };
          return Response.json({ lease });
        } finally {
          inFlightFinish--;
        }
      }
      if (url.includes('/v1/checkpoints/') || url.includes('/v1/leases/')) {
        if (url.includes('/v1/leases/')) leaseGetCount++;
        if (!inFinishPhase) {
          inFlightPreflight++;
          peakPreflight = Math.max(peakPreflight, inFlightPreflight);
          try {
            await Promise.race([waitPreflight(), new Promise<void>(resolve => setTimeout(resolve, 40))]);
            if (url.includes('/v1/checkpoints/')) return checkpoint ? Response.json({ checkpoint }) : Response.json({}, { status: 404 });
            return lease ? Response.json({ lease }) : Response.json({}, { status: 404 });
          } finally {
            inFlightPreflight--;
          }
        }
        if (url.includes('/v1/checkpoints/')) return checkpoint ? Response.json({ checkpoint }) : Response.json({}, { status: 404 });
        return lease ? Response.json({ lease }) : Response.json({}, { status: 404 });
      }
      throw new Error(`Unexpected request: ${method} ${url}`);
    };

    const context = {
      signal: new AbortController().signal,
      services: {
        managedServices: {
          dependencies: {
            status: async () => ({
              state: 'ready',
              executable: { kind: 'managedDependency', id: { pluginId: contributionRef.pluginId, localId: 'crabbox-cli' } },
            }),
          },
        },
        exec: {
          run: async (request: Parameters<ExecService['run']>[0]) => {
            if (request.cwd) cleanupRoots.add(request.cwd);
            if (request.args?.[0] === 'warmup') {
              const leaseID = request.args[request.args.indexOf('--lease-id') + 1];
              lease = { id: leaseID, provider: 'aws', org: 'test', state: 'active', cloudID: 'i-w25b', keep: true };
            }
            return okProc();
          },
        },
      },
    } as unknown as PluginInvocationContext;

    const client = createCrabboxCloudPreparation(context, {
      connection: { endpoint: 'https://coordinator.test', namespace: 'test', token: 'private' },
      http,
    });

    const built = await client.build('w25b-crabbox', input);
    expect(built).toMatchObject({ kind: 'ready' });
    expect(peakPreflight).toBe(2);
    expect(peakFinish).toBe(2);

    // Inspect on ready checkpoint overlaps GET checkpoint + GET lease and never re-reads lease inside classify().
    inFinishPhase = false;
    peakPreflight = 0;
    const leasesBeforeInspect = leaseGetCount;
    const inspected = await client.inspect({ operationId: 'w25b-crabbox', launch });
    expect(inspected).toMatchObject({ kind: 'ready' });
    expect(peakPreflight).toBe(2);
    expect(leaseGetCount - leasesBeforeInspect).toBe(1);
  });
});
