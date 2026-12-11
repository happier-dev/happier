import { describe, expect, it } from 'vitest';
import { createLumeNativeClientForTest as createLumeNativeClient } from './nativeClient.testkit.js';
import { createLumeProvider } from './provider';

const baseDetails = {
  status: 'stopped',
  os: 'linux',
  cpuCount: 4,
  memorySize: 8 * 1024 ** 3,
  diskSize: { allocated: 10 * 1024 ** 3, total: 100 * 1024 ** 3 },
  display: '1024x768',
};

describe('W87 Lume prepared clone inspect cost contract', () => {
  it('skips redundant post-configure inspect when cloned VM hardware already matches launch', async () => {
    const source = { storage: 'home', vmName: 'happier-prepared-base' };
    const destination = { storage: 'home', vmName: 'happier-managed-w87' };
    const destInspects: string[] = [];
    const patches: string[] = [];
    let cloned = false;

    const native = createLumeNativeClient({
      baseUrl: 'http://localhost:7777',
      fetch: async (input, init) => {
        const url = new URL(String(input));
        const method = init?.method ?? 'GET';
        if (url.pathname === '/lume/host/status') return Response.json({ version: '0.6.1' });
        if (url.pathname === '/lume/config/locations') return Response.json([{ name: 'home' }]);
        if (url.pathname === '/lume/vms') return Response.json([{ ...baseDetails, name: source.vmName, locationName: source.storage }]);
        if (url.pathname === '/lume/vms/clone') {
          cloned = true;
          return Response.json({ source: source.vmName, destination: destination.vmName });
        }
        if (url.pathname.endsWith('/run')) return new Response(null, { status: 202 });
        if (method === 'PATCH') {
          patches.push(url.pathname);
          return new Response(null, { status: 200 });
        }
        if (url.pathname === `/lume/vms/${source.vmName}`) {
          return Response.json({ ...baseDetails, name: source.vmName, locationName: source.storage });
        }
        if (url.pathname === `/lume/vms/${destination.vmName}`) {
          destInspects.push(`${method} ${url.pathname} cloned=${cloned}`);
          if (!cloned) return Response.json({ message: `Virtual machine not found: ${destination.vmName}` }, { status: 400 });
          return Response.json({ ...baseDetails, name: destination.vmName, locationName: destination.storage });
        }
        throw new Error(`Unexpected request: ${method} ${url.pathname}`);
      },
    });

    const result = await createLumeProvider({ native, observedAt: 1 }).acquire({
      storage: destination.storage,
      image: { kind: 'prepared', ...source },
      cpu: baseDetails.cpuCount,
      memoryBytes: baseDetails.memorySize,
      diskBytes: baseDetails.diskSize.total,
    }, 'managed-w87');

    expect(result).toMatchObject({ kind: 'bound', startPending: true });
    expect(patches).toEqual([]);
    expect(destInspects.filter((entry) => entry.includes('cloned=true'))).toHaveLength(1);
  });

  it('re-inspects destination VM after issuing PATCH when hardware differs from launch', async () => {
    const source = { storage: 'home', vmName: 'happier-prepared-base' };
    const destination = { storage: 'home', vmName: 'happier-managed-w87-resize' };
    const destInspects: string[] = [];
    const patches: string[] = [];
    let cloned = false;
    let configuredCpu = baseDetails.cpuCount;

    const native = createLumeNativeClient({
      baseUrl: 'http://localhost:7777',
      fetch: async (input, init) => {
        const url = new URL(String(input));
        const method = init?.method ?? 'GET';
        if (url.pathname === '/lume/host/status') return Response.json({ version: '0.6.1' });
        if (url.pathname === '/lume/config/locations') return Response.json([{ name: 'home' }]);
        if (url.pathname === '/lume/vms') return Response.json([{ ...baseDetails, name: source.vmName, locationName: source.storage }]);
        if (url.pathname === '/lume/vms/clone') {
          cloned = true;
          return Response.json({ source: source.vmName, destination: destination.vmName });
        }
        if (url.pathname.endsWith('/run')) return new Response(null, { status: 202 });
        if (method === 'PATCH') {
          patches.push(url.pathname);
          const body = JSON.parse(String(init?.body ?? '{}')) as { cpu?: number };
          if (body.cpu) configuredCpu = body.cpu;
          return new Response(null, { status: 200 });
        }
        if (url.pathname === `/lume/vms/${source.vmName}`) {
          return Response.json({ ...baseDetails, name: source.vmName, locationName: source.storage });
        }
        if (url.pathname === `/lume/vms/${destination.vmName}`) {
          destInspects.push(`${method} ${url.pathname} cloned=${cloned}`);
          if (!cloned) return Response.json({ message: `Virtual machine not found: ${destination.vmName}` }, { status: 400 });
          return Response.json({ ...baseDetails, cpuCount: configuredCpu, name: destination.vmName, locationName: destination.storage });
        }
        throw new Error(`Unexpected request: ${method} ${url.pathname}`);
      },
    });

    const result = await createLumeProvider({ native, observedAt: 1 }).acquire({
      storage: destination.storage,
      image: { kind: 'prepared', ...source },
      cpu: 6,
      memoryBytes: baseDetails.memorySize,
      diskBytes: baseDetails.diskSize.total,
    }, 'managed-w87-resize');

    expect(result).toMatchObject({ kind: 'bound', startPending: true });
    expect(patches).toHaveLength(1);
    expect(destInspects.filter((entry) => entry.includes('cloned=true'))).toHaveLength(2);
  });
});
