import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  clearTimeout as clearNodeTimeout,
  setTimeout as setNodeTimeout,
} from 'node:timers';

import { describe, expect, it, vi } from 'vitest';

import type {
  SshTunnelEnsureRequest,
  SshTunnelRegistry,
  SshTunnelRegistryEntry,
} from './types';

async function loadModule() {
  return await import('./supervisor').catch(() => null);
}

function createRequest(overrides: Partial<SshTunnelEnsureRequest> = {}): SshTunnelEnsureRequest {
  return {
    remoteHostId: 'remote-1',
    ssh: { target: 'dev@example.test', port: 2202, auth: 'agent' },
    remoteHost: '127.0.0.1',
    remotePort: 8787,
    purpose: 'remote-host-access',
    idleTtlMs: 50,
    ...overrides,
  };
}

function createRegistry(entries: readonly SshTunnelRegistryEntry[] = []) {
  let current = [...entries];
  return {
    read: vi.fn(async (): Promise<readonly SshTunnelRegistryEntry[]> => current),
    write: vi.fn(async (next: readonly SshTunnelRegistryEntry[]) => {
      current = [...next];
    }),
  } satisfies SshTunnelRegistry;
}

describe('createSshTunnelSupervisor', () => {
  it.each([
    { label: 'padded', password: '  fixture-ssh  ' },
    { label: 'spaces only', password: '   ' },
    { label: 'empty', password: '' },
  ])('handles a $label password when opening the SSH forward', async ({ password }) => {
    const { createSshTunnelSupervisor } = await import('./supervisor');
    const openForward = vi.fn(async () => ({
      localPort: 49152,
      remoteHost: '127.0.0.1',
      remotePort: 8787,
      controlPath: '/tmp/control.sock',
      close: vi.fn(),
    }));
    const supervisor = createSshTunnelSupervisor({
      registry: createRegistry(),
      openForward,
      allocateLocalPort: async () => 49152,
      isLocalPortAvailable: async () => true,
      probeUrl: async () => ({ state: 'healthy', checkedAt: '2026-05-06T00:00:00.000Z' }),
      closeForward: async () => {},
    });
    const request = createRequest();
    try {
      const result = supervisor.ensureTunnel({ ...request, ssh: { ...request.ssh, auth: 'password', password } });
      if (password === '') {
        await expect(result).rejects.toThrow('password is required for password SSH tunnel auth');
        expect(openForward).not.toHaveBeenCalled();
      } else {
        await result;
        expect(openForward).toHaveBeenCalledWith(expect.objectContaining({ auth: { mode: 'password', password } }));
      }
    } finally {
      await supervisor.stopAllTunnels();
    }
  });

  it('isolates tunnel adoption and shutdown between daemon scopes sharing a data root', async () => {
    const home = await mkdtemp(join(tmpdir(), 'happier-tunnel-scopes-'));
    vi.stubEnv('HAPPIER_HOME_DIR', home);
    const firstClose = vi.fn();
    const secondClose = vi.fn();
    const openForScope = async (scope: string, localPort: number, close: () => void) => {
      vi.stubEnv('HAPPIER_DAEMON_LIFECYCLE_SCOPE_ID', scope);
      vi.resetModules();
      const { createSshTunnelSupervisor } = await import('./supervisor');
      return createSshTunnelSupervisor({
        allocateLocalPort: async () => localPort,
        openForward: async () => ({
          localPort,
          remoteHost: '127.0.0.1',
          remotePort: 8787,
          controlPath: join(home, scope + '.sock'),
          close,
        }),
        isForwardRunning: () => true,
        probeUrl: async () => ({ state: 'healthy', checkedAt: '2026-05-06T00:00:00.000Z' }),
        closeForward: async () => { close(); },
      });
    };

    try {
      const first = await openForScope('scope-first', 49152, firstClose);
      await first.ensureTunnel(createRequest());
      const second = await openForScope('scope-second', 49153, secondClose);
      await second.adoptPersistedTunnels();
      expect(await second.listTunnels()).toEqual([]);
      await second.ensureTunnel(createRequest());
      await second.stopAllTunnels();
      expect(secondClose).toHaveBeenCalledOnce();
      expect(firstClose).not.toHaveBeenCalled();

      const restarted = await openForScope('scope-first', 49152, firstClose);
      await restarted.adoptPersistedTunnels();
      expect(await restarted.listTunnels()).toEqual([expect.objectContaining({ localPort: 49152 })]);
      await restarted.stopAllTunnels();
      expect(firstClose).toHaveBeenCalledOnce();
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
      await rm(home, { recursive: true, force: true });
    }
  });

  it('deduplicates concurrent ensure calls by deterministic tunnel key', async () => {
    const mod = await loadModule();
    expect(mod?.createSshTunnelSupervisor).toEqual(expect.any(Function));

    const openForward = vi.fn(async () => ({
      localPort: 49152,
      remoteHost: '127.0.0.1',
      remotePort: 8787,
      controlPath: '/tmp/control.sock',
      close: vi.fn(),
    }));
    let releaseProbe: (() => void) | undefined;
    let leaseIdCounter = 0;
    const supervisor = mod!.createSshTunnelSupervisor({
      registry: createRegistry(),
      openForward,
      allocateLocalPort: async () => 49152,
      isLocalPortAvailable: async () => true,
      probeUrl: async () => await new Promise((resolve) => {
        releaseProbe = () => resolve({ state: 'healthy', checkedAt: '2026-05-06T00:00:00.000Z' });
      }),
      nowMs: () => 0,
      nextLeaseId: () => {
        leaseIdCounter += 1;
        return `lease-${leaseIdCounter}`;
      },
    });

    const first = supervisor.ensureTunnel(createRequest());
    const second = supervisor.ensureTunnel(createRequest());
    for (let attempt = 0; attempt < 5 && !releaseProbe; attempt += 1) {
      await Promise.resolve();
    }
    const release = releaseProbe;
    expect(release).toEqual(expect.any(Function));
    if (!release) throw new Error('expected probe release callback');
    release();
    const [firstLease, secondLease] = await Promise.all([first, second]);

    expect(openForward).toHaveBeenCalledTimes(1);
    expect(firstLease.tunnelKey).toBe(secondLease.tunnelKey);
    expect(firstLease.leaseId).toBe('lease-1');
    expect(secondLease.leaseId).toBe('lease-2');
    expect(firstLease.httpBaseUrl).toBe('http://127.0.0.1:49152');
  });

  it('reuses an existing tunnel only after forwarded URL health succeeds', async () => {
    const mod = await loadModule();
    expect(mod?.createSshTunnelSupervisor).toEqual(expect.any(Function));

    const close = vi.fn();
    const openForward = vi.fn(async () => ({
      localPort: 49152,
      remoteHost: '127.0.0.1',
      remotePort: 8787,
      controlPath: '/tmp/control.sock',
      close,
    }));
    const probeUrl = vi
      .fn()
      .mockResolvedValueOnce({ state: 'healthy', checkedAt: '2026-05-06T00:00:00.000Z' })
      .mockResolvedValueOnce({ state: 'healthy', checkedAt: '2026-05-06T00:00:01.000Z' });
    const supervisor = mod!.createSshTunnelSupervisor({
      registry: createRegistry(),
      openForward,
      allocateLocalPort: async () => 49152,
      isLocalPortAvailable: async () => true,
      probeUrl,
      nowMs: () => 0,
      nextLeaseId: () => 'lease-1',
    });

    const first = await supervisor.ensureTunnel(createRequest());
    const second = await supervisor.ensureTunnel(createRequest());

    expect(openForward).toHaveBeenCalledTimes(1);
    expect(probeUrl).toHaveBeenLastCalledWith(first.httpBaseUrl);
    expect(second.tunnelKey).toBe(first.tunnelKey);
  });

  it('reuses a saved host tunnel across different temporary key paths', async () => {
    const { createSshTunnelSupervisor } = await import('./supervisor');
    const registry = createRegistry();
    const openForward = vi.fn(async () => ({
      localPort: 49152,
      remoteHost: '127.0.0.1',
      remotePort: 8787,
      controlPath: '/tmp/control.sock',
      close: vi.fn(),
    }));
    let lease = 0;
    const supervisor = createSshTunnelSupervisor({
      registry,
      openForward,
      allocateLocalPort: async () => 49152,
      isLocalPortAvailable: async () => true,
      probeUrl: async () => ({ state: 'healthy', checkedAt: '2026-05-06T00:00:00.000Z' }),
      nextLeaseId: () => `lease-${++lease}`,
    });
    const request = createRequest();
    const first = await supervisor.ensureTunnel({
      ...request,
      ssh: { ...request.ssh, auth: 'keyfile', identityFile: '/tmp/first/key' },
    });
    const second = await supervisor.ensureTunnel({
      ...request,
      ssh: { ...request.ssh, auth: 'keyfile', identityFile: '/tmp/second/key' },
    });

    expect(openForward).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      auth: { mode: 'keyFile', privateKeyPath: '/tmp/first/key' },
    }));
    expect(second.tunnelKey).toBe(first.tunnelKey);
    expect(second.leaseId).not.toBe(first.leaseId);
    expect(await supervisor.listTunnels()).toEqual([expect.objectContaining({ tunnelKey: first.tunnelKey, leaseCount: 2 })]);
    expect(await registry.read()).toHaveLength(1);
  });

  it('reuses an existing tunnel when forwarded URL reaches an authenticated server', async () => {
    const mod = await loadModule();
    expect(mod?.createSshTunnelSupervisor).toEqual(expect.any(Function));

    const close = vi.fn();
    const openForward = vi.fn(async () => ({
      localPort: 49152,
      remoteHost: '127.0.0.1',
      remotePort: 8787,
      controlPath: '/tmp/control.sock',
      close,
    }));
    const probeUrl = vi
      .fn()
      .mockResolvedValueOnce({ state: 'healthy', checkedAt: '2026-05-06T00:00:00.000Z' })
      .mockResolvedValueOnce({ state: 'auth_required', checkedAt: '2026-05-06T00:00:01.000Z' })
      .mockResolvedValueOnce({ state: 'healthy', checkedAt: '2026-05-06T00:00:02.000Z' });
    const supervisor = mod!.createSshTunnelSupervisor({
      registry: createRegistry(),
      openForward,
      allocateLocalPort: async () => 49152,
      isLocalPortAvailable: async () => true,
      probeUrl,
      nowMs: () => 0,
      nextLeaseId: () => 'lease-1',
    });

    const first = await supervisor.ensureTunnel(createRequest());
    const second = await supervisor.ensureTunnel(createRequest());

    expect(openForward).toHaveBeenCalledTimes(1);
    expect(close).not.toHaveBeenCalled();
    expect(second.tunnelKey).toBe(first.tunnelKey);
    expect(second.status).toBe('needs-auth');
  });

  it('recreates a stale active tunnel when forwarded URL health fails', async () => {
    const mod = await loadModule();
    expect(mod?.createSshTunnelSupervisor).toEqual(expect.any(Function));

    const close = vi.fn();
    const openForward = vi
      .fn()
      .mockResolvedValueOnce({
        localPort: 49152,
        remoteHost: '127.0.0.1',
        remotePort: 8787,
        controlPath: '/tmp/first.sock',
        close,
      })
      .mockResolvedValueOnce({
        localPort: 49153,
        remoteHost: '127.0.0.1',
        remotePort: 8787,
        controlPath: '/tmp/second.sock',
        close: vi.fn(),
      });
    const supervisor = mod!.createSshTunnelSupervisor({
      registry: createRegistry(),
      openForward,
      allocateLocalPort: vi.fn(async () => 49153),
      isLocalPortAvailable: async (port: number) => port !== 49152,
      probeUrl: vi
        .fn()
        .mockResolvedValueOnce({ state: 'healthy', checkedAt: '2026-05-06T00:00:00.000Z' })
        .mockResolvedValueOnce({ state: 'local_port_unreachable', checkedAt: '2026-05-06T00:00:01.000Z' })
        .mockResolvedValueOnce({ state: 'healthy', checkedAt: '2026-05-06T00:00:02.000Z' }),
      nowMs: () => 0,
      nextLeaseId: () => 'lease-1',
    });

    await supervisor.ensureTunnel(createRequest({ requestedLocalPort: 49152 }));
    const recreated = await supervisor.ensureTunnel(createRequest({ requestedLocalPort: 49152 }));

    expect(close).toHaveBeenCalledTimes(1);
    expect(openForward).toHaveBeenCalledTimes(2);
    expect(recreated.localPort).toBe(49153);
  });

  it('rejects a newly opened tunnel when forwarded URL health is unusable', async () => {
    const mod = await loadModule();
    expect(mod?.createSshTunnelSupervisor).toEqual(expect.any(Function));

    const close = vi.fn();
    const supervisor = mod!.createSshTunnelSupervisor({
      registry: createRegistry(),
      openForward: vi.fn(async () => ({
        localPort: 49152,
        remoteHost: '127.0.0.1',
        remotePort: 8787,
        controlPath: '/tmp/control.sock',
        close,
      })),
      allocateLocalPort: async () => 49152,
      isLocalPortAvailable: async () => true,
      probeUrl: async () => ({
        state: 'remote_runtime_unavailable',
        checkedAt: '2026-05-06T00:00:00.000Z',
      }),
      nowMs: () => 0,
    });

    await expect(supervisor.ensureTunnel(createRequest())).rejects.toMatchObject({
      errorCode: 'ssh_tunnel_unavailable',
      health: expect.objectContaining({ state: 'remote_runtime_unavailable' }),
    });
    expect(close).toHaveBeenCalledTimes(1);
    expect(await supervisor.listTunnels()).toEqual([]);
  });

  it('cancels idle shutdown when a lease is reacquired and stops after the new final lease is released', async () => {
    const mod = await loadModule();
    expect(mod?.createSshTunnelSupervisor).toEqual(expect.any(Function));

    const close = vi.fn();
    const scheduled: Array<() => void> = [];
    const timers: Array<ReturnType<typeof setNodeTimeout>> = [];
    const clearTimer = vi.fn((timer: number | ReturnType<typeof setNodeTimeout>) => {
      clearNodeTimeout(timer);
    });
    let leaseIdCounter = 0;
    const supervisor = mod!.createSshTunnelSupervisor({
      registry: createRegistry(),
      openForward: vi.fn(async () => ({
        localPort: 49152,
        remoteHost: '127.0.0.1',
        remotePort: 8787,
        controlPath: '/tmp/control.sock',
        close,
      })),
      allocateLocalPort: async () => 49152,
      isLocalPortAvailable: async () => true,
      probeUrl: async () => ({ state: 'healthy', checkedAt: '2026-05-06T00:00:00.000Z' }),
      nowMs: () => 0,
      nextLeaseId: () => {
        leaseIdCounter += 1;
        return `lease-${leaseIdCounter}`;
      },
      setTimeout: (fn: () => void) => {
        scheduled.push(fn);
        const timer = setNodeTimeout(() => {}, 60_000);
        timer.unref?.();
        timers.push(timer);
        return timer;
      },
      clearTimeout: clearTimer,
    });

    const firstLease = await supervisor.ensureTunnel(createRequest({ idleTtlMs: 25 }));
    await supervisor.releaseTunnel(firstLease.leaseId);
    expect(close).not.toHaveBeenCalled();

    const secondLease = await supervisor.ensureTunnel(createRequest({ idleTtlMs: 25 }));
    expect(clearTimer).toHaveBeenCalledWith(timers[0]);
    expect(close).not.toHaveBeenCalled();

    await supervisor.releaseTunnel(secondLease.leaseId);
    expect(scheduled[1]).toEqual(expect.any(Function));
    scheduled[1]?.();
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('opens a live forward if the idle forward closes during its reuse probe', async () => {
    const { createSshTunnelSupervisor } = await import('./supervisor');
    const healthy = { state: 'healthy', checkedAt: '2026-05-06T00:00:00.000Z' } as const;
    const reuseProbe = Promise.withResolvers<typeof healthy>();
    const probing = Promise.withResolvers<void>();
    let expireIdle: (() => void) | undefined;
    let closed = false;
    const ports = [49152, 49153];
    const supervisor = createSshTunnelSupervisor({
      registry: createRegistry(),
      openForward: async ({ localPort }) => ({
        localPort, remoteHost: '127.0.0.1', remotePort: 8787,
        controlPath: `/tmp/control-${localPort}.sock`,
        close: () => { if (localPort === 49152) closed = true; },
      }),
      allocateLocalPort: async () => ports.shift()!,
      isLocalPortAvailable: async () => true,
      probeUrl: async (url) => {
        if (url !== 'http://127.0.0.1:49152' || !expireIdle) return healthy;
        probing.resolve();
        return reuseProbe.promise;
      },
      setTimeout: (callback) => {
        expireIdle = callback;
        return 1;
      },
      clearTimeout: () => {},
    });

    const first = await supervisor.ensureTunnel(createRequest());
    await supervisor.releaseTunnel(first.leaseId);
    const reacquiring = supervisor.ensureTunnel(createRequest());
    await probing.promise;
    expireIdle?.();
    expect(closed).toBe(true);
    reuseProbe.resolve(healthy);

    const next = await reacquiring;
    expect(next.httpBaseUrl).toBe('http://127.0.0.1:49153');
    expect(await supervisor.listTunnels()).toMatchObject([{ httpBaseUrl: next.httpBaseUrl }]);
  });

  it('adopts healthy advisory registry entries after daemon restart even when the old daemon pid is gone', async () => {
    const mod = await loadModule();
    expect(mod?.createSshTunnelSupervisor).toEqual(expect.any(Function));

    const healthyEntry: SshTunnelRegistryEntry = {
      tunnelKey: 'ssh-tunnel:healthy',
      controlPath: '/tmp/healthy.sock',
      localPort: 49152,
      remoteHost: '127.0.0.1',
      remotePort: 8787,
      ownerPid: 123,
      createdAt: '2026-05-06T00:00:00.000Z',
      lastProbeAt: '2026-05-06T00:00:00.000Z',
      purpose: 'remote-host-access',
      remoteHostId: 'remote-1',
      httpBaseUrl: 'http://127.0.0.1:49152',
    };
    const staleEntry: SshTunnelRegistryEntry = {
      ...healthyEntry,
      tunnelKey: 'ssh-tunnel:stale',
      controlPath: '/tmp/stale.sock',
      httpBaseUrl: 'http://127.0.0.1:49153',
      localPort: 49153,
    };
    const registry = createRegistry([healthyEntry, staleEntry]);
    const supervisor = mod!.createSshTunnelSupervisor({
      registry,
      openForward: vi.fn(),
      allocateLocalPort: async () => 49154,
      isLocalPortAvailable: async () => true,
      probeUrl: async (url: string) => ({
        state: url.includes('49152') ? 'healthy' : 'local_port_unreachable',
        checkedAt: '2026-05-06T00:00:00.000Z',
      }),
      isProcessAlive: () => false,
      isForwardRunning: ({ controlPath }: { controlPath: string }) => controlPath.includes('healthy'),
      nowMs: () => 0,
    });

    await supervisor.adoptPersistedTunnels();

    expect(await supervisor.listTunnels()).toEqual([
      expect.objectContaining({ tunnelKey: 'ssh-tunnel:healthy', status: 'available' }),
    ]);
    expect(registry.write).toHaveBeenLastCalledWith([
      expect.objectContaining({ tunnelKey: 'ssh-tunnel:healthy' }),
    ]);
  });

  it('does not adopt advisory registry entries still owned by a live daemon process', async () => {
    const mod = await loadModule();
    expect(mod?.createSshTunnelSupervisor).toEqual(expect.any(Function));

    const liveOwnedEntry: SshTunnelRegistryEntry = {
      tunnelKey: 'ssh-tunnel:live-owned',
      controlPath: '/tmp/live-owned.sock',
      localPort: 49152,
      remoteHost: '127.0.0.1',
      remotePort: 8787,
      ownerPid: 123,
      createdAt: '2026-05-06T00:00:00.000Z',
      lastProbeAt: '2026-05-06T00:00:00.000Z',
      purpose: 'remote-host-access',
      remoteHostId: 'remote-1',
      httpBaseUrl: 'http://127.0.0.1:49152',
    };
    const registry = createRegistry([liveOwnedEntry]);
    const supervisor = mod!.createSshTunnelSupervisor({
      registry,
      openForward: vi.fn(),
      allocateLocalPort: async () => 49154,
      isLocalPortAvailable: async () => true,
      probeUrl: async () => ({
        state: 'healthy',
        checkedAt: '2026-05-06T00:00:00.000Z',
      }),
      isProcessAlive: (pid: number) => pid === liveOwnedEntry.ownerPid,
      isForwardRunning: () => true,
      ownerPid: 456,
      nowMs: () => 0,
    });

    await supervisor.adoptPersistedTunnels();

    expect(await supervisor.listTunnels()).toEqual([]);
    expect(registry.write).toHaveBeenLastCalledWith([liveOwnedEntry]);
  });

  it('lists and stops an adopted tunnel stored under its former identity-file key', async () => {
    const mod = await loadModule();
    expect(mod?.createSshTunnelSupervisor).toEqual(expect.any(Function));

    // This is the stored key for remote-1 with /tmp/first/key before the path was omitted.
    const entry: SshTunnelRegistryEntry = {
      tunnelKey: 'ssh-tunnel:668f04a4e932a9739f9bd5a83d2ad83182f47f6b105c01ff6f59d6a44cb4b24f',
      controlPath: '/tmp/adopted.sock',
      localPort: 49152,
      remoteHost: '127.0.0.1',
      remotePort: 8787,
      ownerPid: 123,
      createdAt: '2026-05-06T00:00:00.000Z',
      lastProbeAt: '2026-05-06T00:00:00.000Z',
      purpose: 'remote-host-access',
      remoteHostId: 'remote-1',
      httpBaseUrl: 'http://127.0.0.1:49152',
    };
    const registry = createRegistry([entry]);
    const closeForward = vi.fn(async () => undefined);
    const deps = {
      registry,
      openForward: vi.fn(),
      allocateLocalPort: async () => 49153,
      isLocalPortAvailable: async () => true,
      probeUrl: async () => ({ state: 'healthy' as const, checkedAt: '2026-05-06T00:00:01.000Z' }),
      isProcessAlive: () => false,
      isForwardRunning: () => true,
      closeForward,
      nowMs: () => 0,
    };
    const supervisor = mod!.createSshTunnelSupervisor(deps);

    await supervisor.adoptPersistedTunnels();
    const listed = await supervisor.listTunnels();
    expect(listed).toEqual([expect.objectContaining({ tunnelKey: entry.tunnelKey, remoteHostId: entry.remoteHostId })]);
    await supervisor.stopTunnel(entry.tunnelKey);
    expect(await supervisor.listTunnels()).toEqual([]);

    expect(closeForward).toHaveBeenCalledWith(expect.objectContaining({
      controlPath: '/tmp/adopted.sock',
    }));
    expect(registry.write).toHaveBeenLastCalledWith([]);
  });

  it('keeps a surviving SSH master stoppable when HTTP is down and drops dead endpoints', async () => {
    const { createSshTunnelSupervisor } = await import('./supervisor');
    const master: SshTunnelRegistryEntry = {
      tunnelKey: 'surviving',
      controlPath: '/tmp/surviving.sock',
      localPort: 49152,
      remoteHost: '127.0.0.1',
      remotePort: 8787,
      ownerPid: 123,
      createdAt: '2026-05-06T00:00:00.000Z',
      lastProbeAt: '2026-05-06T00:00:00.000Z',
      purpose: 'remote-host-access',
      httpBaseUrl: 'http://127.0.0.1:49152',
      sshTarget: 'dev@example.test',
    };
    const registry = createRegistry([
      master,
      { ...master, tunnelKey: 'missing', controlPath: '/tmp/missing.sock', localPort: 49153, httpBaseUrl: 'http://127.0.0.1:49153' },
      { ...master, tunnelKey: 'stale', controlPath: '/tmp/stale.sock', localPort: 49154, httpBaseUrl: 'http://127.0.0.1:49154' },
    ]);
    const closeForward = vi.fn(async () => {});
    const deps = {
      registry,
      ownerPid: 456,
      isForwardRunning: ({ controlPath }: { controlPath: string }) => controlPath === master.controlPath,
      probeUrl: async (url: string) => ({
        state: url === master.httpBaseUrl ? 'remote_runtime_unavailable' as const : 'healthy' as const,
        checkedAt: '2026-05-06T00:00:01.000Z',
      }),
      closeForward,
    };
    const recovered = createSshTunnelSupervisor(deps);

    await recovered.adoptPersistedTunnels();
    expect(await recovered.listTunnels()).toEqual([expect.objectContaining({ tunnelKey: master.tunnelKey, status: 'unavailable' })]);
    expect(await registry.read()).toEqual([expect.objectContaining({ tunnelKey: master.tunnelKey })]);
    await recovered.stopTunnel(master.tunnelKey);
    expect(closeForward).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ controlPath: master.controlPath }));
    expect(await registry.read()).toEqual([]);
  });

  it('maps OpenSSH setup failures into SSH tunnel health taxonomy', async () => {
    const mod = await loadModule();
    expect(mod?.createSshTunnelSupervisor).toEqual(expect.any(Function));

    const supervisor = mod!.createSshTunnelSupervisor({
      registry: createRegistry(),
      openForward: vi.fn(async () => {
        throw new Error('SSH tunnel failed: Host key verification failed.');
      }),
      allocateLocalPort: async () => 49152,
      isLocalPortAvailable: async () => true,
      probeUrl: async () => ({ state: 'healthy', checkedAt: '2026-05-06T00:00:00.000Z' }),
      nowMs: () => 0,
    });

    await expect(supervisor.ensureTunnel(createRequest())).rejects.toMatchObject({
      message: 'SSH tunnel failed: Host key verification failed.',
      errorCode: 'ssh_tunnel_host_key_untrusted',
      health: expect.objectContaining({ state: 'host_key_untrusted' }),
    });
  });
});
