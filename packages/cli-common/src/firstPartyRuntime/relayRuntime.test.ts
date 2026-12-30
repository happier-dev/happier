import { readFile } from 'node:fs/promises';

import { describe, expect, it, vi } from 'vitest';

import { renderWindowsScheduledTaskWrapperPs1 } from '../service/windows.js';

import {
  checkRelayRuntimeHealth,
  normalizeRelayRuntimeStatus,
  resolveRelayRuntimeDefaults,
  resolveLocalRelayRuntimeDefaults,
} from './relayRuntime';

vi.mock('node:fs/promises', async (importOriginal) => ({
  ...await importOriginal<typeof import('node:fs/promises')>(),
  readFile: vi.fn(),
}));

describe('resolveLocalRelayRuntimeDefaults', () => {
  it('uses the released Windows service layout only while the matching managed service owns it', async () => {
    const params = { platform: 'win32', mode: 'system', channel: 'preview', homeDir: 'C:/Users/alex' } as const;
    const wrapperPath = 'C:/ProgramData/happier/services/happier-server-preview.ps1';
    const reads = vi.mocked(readFile);
    let wrapper = [
      '$ErrorActionPreference = "Stop"',
      'Set-Location -LiteralPath "/opt/happier-preview"',
      '$ErrorActionPreference = "Continue"',
      '& "/opt/happier-preview/bin/happier-server.exe"',
      'exit $LASTEXITCODE',
    ].join('\n');
    reads.mockImplementation(async (path) => {
      switch (String(path).replaceAll('\\', '/')) {
        // The released scheduled-task wrapper used the Unix-style system root on Windows.
        case wrapperPath: return wrapper;
        default: throw new Error('fixture path is absent');
      }
    });
    try {
      await expect(resolveLocalRelayRuntimeDefaults(params)).resolves.toMatchObject({
        installRoot: 'C:/opt/happier-preview'.replaceAll('/', '\\'),
        configDir: 'C:/etc/happier-preview'.replaceAll('/', '\\'),
        dataDir: 'C:/var/lib/happier-preview'.replaceAll('/', '\\'),
        serviceName: 'happier-server-preview',
      });
      wrapper = renderWindowsScheduledTaskWrapperPs1({
        programArgs: ['C:/opt/happier-preview/bin/happier-server.exe'],
        workingDirectory: 'C:/opt/happier-preview',
      });
      await expect(resolveLocalRelayRuntimeDefaults(params)).resolves.toMatchObject({
        installRoot: 'C:/opt/happier-preview'.replaceAll('/', '\\'),
      });
      reads.mockRejectedValue(new Error('fixture path is absent'));
      await expect(resolveLocalRelayRuntimeDefaults(params)).resolves.toEqual(resolveRelayRuntimeDefaults(params));
    } finally {
      reads.mockReset();
    }
  });
});

describe('resolveRelayRuntimeDefaults', () => {
  it.each([
    { platform: 'linux', homeDir: '/home/alex', alphaHome: '/home/alex/.happier-alpha', pathSep: '/' },
    { platform: 'darwin', homeDir: '/Users/alex', alphaHome: '/Users/alex/.happier-alpha', pathSep: '/' },
    { platform: 'win32', homeDir: 'C:\\Users\\alex', alphaHome: 'C:\\Users\\alex\\.happier-alpha', pathSep: '\\' },
  ] as const)('isolates alpha Home files and the server shim with $platform', ({ platform, homeDir, alphaHome, pathSep }) => {
    const stable = resolveRelayRuntimeDefaults({ platform, mode: 'user', channel: 'stable', homeDir });
    const alpha = resolveRelayRuntimeDefaults({ platform, mode: 'user', channel: 'alpha', homeDir });
    expect(alpha).toMatchObject({
      installRoot: `${alphaHome}${pathSep}self-host-alpha`,
      binDir: `${alphaHome}${pathSep}bin`,
      serviceName: 'happier-server-alpha',
    });
    expect(alpha.dataDir).not.toBe(stable.dataDir);
    expect(resolveRelayRuntimeDefaults({ platform, mode: 'system', channel: 'alpha' }).binDir)
      .not.toBe(resolveRelayRuntimeDefaults({ platform, mode: 'system', channel: 'stable' }).binDir);
  });

  it('returns cross-platform install roots and service labels for user mode', () => {
    expect(resolveRelayRuntimeDefaults({
      platform: 'darwin',
      mode: 'user',
      channel: 'stable',
      homeDir: '/Users/alex',
    })).toMatchObject({
      installRoot: '/Users/alex/.happier/self-host',
      configDir: '/Users/alex/.happier/self-host/config',
      dataDir: '/Users/alex/.happier/self-host/data',
      logDir: '/Users/alex/.happier/self-host/logs',
      serviceName: 'happier-server',
      serverPort: 3005,
    });

    expect(resolveRelayRuntimeDefaults({
      platform: 'win32',
      mode: 'user',
      channel: 'preview',
      homeDir: 'C:\\Users\\alex',
    })).toMatchObject({
      installRoot: 'C:\\Users\\alex\\.happier\\self-host-preview',
      binDir: 'C:\\Users\\alex\\.happier\\bin',
      serviceName: 'happier-server-preview',
      serverPort: 3005,
    });
  });

  it('returns system-mode locations without depending on a home directory', () => {
    expect(resolveRelayRuntimeDefaults({
      platform: 'linux',
      mode: 'system',
      channel: 'publicdev',
      homeDir: '/ignored',
    })).toMatchObject({
      installRoot: '/opt/happier-dev',
      configDir: '/etc/happier-dev',
      dataDir: '/var/lib/happier-dev',
      logDir: '/var/log/happier-dev',
      serviceName: 'happier-server-dev',
      serverPort: 3005,
    });

    expect(resolveRelayRuntimeDefaults({
      platform: 'win32',
      mode: 'system',
      channel: 'preview',
      homeDir: 'C:\\Users\\ignored',
    })).toMatchObject({
      installRoot: 'C:\\ProgramData\\happier\\self-host-preview',
      binDir: 'C:\\ProgramData\\happier\\bin',
      configDir: 'C:\\ProgramData\\happier\\self-host-preview\\config',
      dataDir: 'C:\\ProgramData\\happier\\self-host-preview\\data',
      logDir: 'C:\\ProgramData\\happier\\self-host-preview\\logs',
      serviceName: 'happier-server-preview',
      serverPort: 3005,
    });
  });
});

describe('normalizeRelayRuntimeStatus', () => {
  it('normalizes platform-specific service reports into a stable status model', () => {
    expect(normalizeRelayRuntimeStatus({
      platform: 'linux',
      installVersion: '1.2.3',
      service: {
        backend: 'systemd-user',
        raw: {
          unitFileState: 'enabled',
          activeState: 'active',
          subState: 'running',
        },
      },
      health: {
        portOpen: true,
        pingOk: true,
        url: 'http://127.0.0.1:3005/health',
      },
    })).toEqual({
      installed: true,
      version: '1.2.3',
      service: {
        backend: 'systemd-user',
        installed: true,
        enabled: true,
        active: true,
        stateLabel: 'running',
      },
      health: {
        reachable: true,
        portOpen: true,
        pingOk: true,
        url: 'http://127.0.0.1:3005/health',
      },
    });

    expect(normalizeRelayRuntimeStatus({
      platform: 'win32',
      installVersion: null,
      service: {
        backend: 'schtasks-user',
        raw: {
          exists: false,
        },
      },
      health: {
        portOpen: false,
        pingOk: false,
        url: 'http://127.0.0.1:3005/health',
      },
    })).toEqual({
      installed: false,
      version: null,
      service: {
        backend: 'schtasks-user',
        installed: false,
        enabled: false,
        active: false,
        stateLabel: 'not_installed',
      },
      health: {
        reachable: false,
        portOpen: false,
        pingOk: false,
        url: 'http://127.0.0.1:3005/health',
      },
    });
  });
});

describe('checkRelayRuntimeHealth', () => {
  it('defaults to the /health path when probing the runtime', async () => {
    await expect(checkRelayRuntimeHealth({
      host: '127.0.0.1',
      port: 3005,
      timeoutMs: 5_000,
      probePortOpen: async () => true,
      fetchJson: async ({ url }) => {
        expect(url).toBe('http://127.0.0.1:3005/health');
        return { ok: true, status: 200, body: { status: 'ok' } };
      },
    })).resolves.toMatchObject({
      reachable: true,
      url: 'http://127.0.0.1:3005/health',
    });
  });

  it('requires both the port probe and the app ping to succeed', async () => {
    await expect(checkRelayRuntimeHealth({
      host: '127.0.0.1',
      port: 3005,
      path: '/health',
      timeoutMs: 5_000,
      probePortOpen: async () => true,
      fetchJson: async () => ({ ok: true, status: 200, body: { version: '1.2.3' } }),
    })).resolves.toEqual({
      reachable: true,
      portOpen: true,
      pingOk: true,
      url: 'http://127.0.0.1:3005/health',
      statusCode: 200,
      version: '1.2.3',
    });

    await expect(checkRelayRuntimeHealth({
      host: '127.0.0.1',
      port: 3005,
      path: '/health',
      timeoutMs: 1,
      probePortOpen: async () => true,
      fetchJson: async () => ({ ok: false, status: 503, body: null }),
    })).resolves.toEqual({
      reachable: false,
      portOpen: true,
      pingOk: false,
      url: 'http://127.0.0.1:3005/health',
      statusCode: 503,
      version: null,
    });
  });

  it('retries until the runtime becomes reachable within the timeout window', async () => {
    vi.useFakeTimers();
    try {
      let probeAttempts = 0;
      const healthPromise = checkRelayRuntimeHealth({
        host: '127.0.0.1',
        port: 3005,
        path: '/health',
        timeoutMs: 1_000,
        probePortOpen: async () => {
          probeAttempts += 1;
          return probeAttempts >= 3;
        },
        fetchJson: async () => ({ ok: true, status: 200, body: { version: '1.2.3' } }),
      });

      await vi.runAllTimersAsync();
      await expect(healthPromise).resolves.toMatchObject({
        reachable: true,
        pingOk: true,
      });
      expect(probeAttempts).toBeGreaterThanOrEqual(3);
    } finally {
      vi.useRealTimers();
    }
  });
});
