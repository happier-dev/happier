import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { reloadConfiguration } from '@/configuration';
import { readSettings } from '@/persistence';
import { FeaturesResponseSchema } from '@happier-dev/protocol';
import type { DaemonServiceListEntry } from '@/daemon/service/cli';
import { captureConsoleLogAndMuteStdout } from '@/testkit/logger/captureOutput';
import type { ProbeServerVersionResult } from '@/server/serverTest';

let promptAnswers: string[] = [];
let promptQuestions: string[] = [];
const { probeServerVersionMock, resolveInstalledDaemonServiceInventoryForCurrentRelayMock } = vi.hoisted(() => ({
  probeServerVersionMock: vi.fn<(serverUrl: string) => Promise<ProbeServerVersionResult>>(),
  resolveInstalledDaemonServiceInventoryForCurrentRelayMock: vi.fn<(...args: unknown[]) => Promise<readonly DaemonServiceListEntry[]>>(async () => []),
}));

vi.mock('@/server/serverTest', () => ({
  probeServerVersion: (serverUrl: string) => probeServerVersionMock(serverUrl),
}));

vi.mock('node:readline', () => ({
  createInterface: () => ({
    once: () => {},
    removeListener: () => {},
    question: (prompt: string, cb: (answer: string) => void) => {
      promptQuestions.push(prompt);
      cb(promptAnswers.shift() ?? '');
    },
    close: () => {},
  }),
}));

const spawnHappyCLIMock = vi.fn();
vi.mock('@/utils/spawnHappyCLI', () => ({
  spawnHappyCLI: (...args: unknown[]) => spawnHappyCLIMock(...args),
}));

const fetchServerFeaturesSnapshotMock = vi.fn<
  (params: Readonly<{ serverUrl: string; timeoutMs?: number }>) => Promise<unknown>
>();

vi.mock('@/features/serverFeaturesClient', () => ({
  fetchServerFeaturesSnapshot: (params: Readonly<{ serverUrl: string; timeoutMs?: number }>) =>
    fetchServerFeaturesSnapshotMock(params),
}));

vi.mock('@/daemon/ownership/daemonServiceInventory', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/daemon/ownership/daemonServiceInventory')>();
  return {
    ...actual,
    resolveInstalledDaemonServiceInventoryForCurrentRelay: (...args: Parameters<typeof actual.resolveInstalledDaemonServiceInventoryForCurrentRelay>) =>
      resolveInstalledDaemonServiceInventoryForCurrentRelayMock(...args),
  };
});

import { handleServerCommand } from './server';
import { runServerSubcommand } from './server/subcommands';

const runTailscaleServeStatusMock = vi.fn<
  (params: Readonly<{ timeoutMs: number; env: NodeJS.ProcessEnv; tailscaleBin: string }>) => Promise<string>
>();

vi.mock('@/integrations/tailscale/tailscaleCommand', () => ({
  runTailscaleServeStatus: (params: Readonly<{ timeoutMs: number; env: NodeJS.ProcessEnv; tailscaleBin: string }>) =>
    runTailscaleServeStatusMock(params),
}));

function setTtyMode(stdinIsTTY: boolean, stdoutIsTTY: boolean): () => void {
  const stdinDescriptor = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY');
  const stdoutDescriptor = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY');

  Object.defineProperty(process.stdin, 'isTTY', { configurable: true, value: stdinIsTTY });
  Object.defineProperty(process.stdout, 'isTTY', { configurable: true, value: stdoutIsTTY });

  return () => {
    if (stdinDescriptor) Object.defineProperty(process.stdin, 'isTTY', stdinDescriptor);
    else delete (process.stdin as any).isTTY;
    if (stdoutDescriptor) Object.defineProperty(process.stdout, 'isTTY', stdoutDescriptor);
    else delete (process.stdout as any).isTTY;
  };
}

afterEach(() => {
  probeServerVersionMock.mockReset();
  resolveInstalledDaemonServiceInventoryForCurrentRelayMock.mockReset();
});

beforeEach(() => {
  probeServerVersionMock.mockResolvedValue({
    ok: true,
    url: 'https://relay.example.test/v1/version',
    version: 'test',
  });
});

describe('happier server add guided flow', () => {
  it('refuses to persist an unreachable relay unless the user explicitly overrides the check', async () => {
    const home = await mkdtemp(join(tmpdir(), 'happier-server-add-unreachable-'));
    const prevHome = process.env.HAPPIER_HOME_DIR;
    const restoreTty = setTtyMode(false, false);
    probeServerVersionMock.mockResolvedValue({
      ok: false,
      url: 'https://typo.example.test/v1/version',
      status: null,
      error: 'getaddrinfo ENOTFOUND typo.example.test',
    });

    try {
      process.env.HAPPIER_HOME_DIR = home;
      reloadConfiguration();

      await expect(handleServerCommand([
        'add',
        '--name',
        'Typo',
        '--server-url',
        'https://typo.example.test',
        '--use',
      ])).rejects.toThrow(/--yes/);

      const settings = await readSettings();
      expect(settings.servers?.Typo).toBeUndefined();
    } finally {
      restoreTty();
      if (prevHome === undefined) delete process.env.HAPPIER_HOME_DIR;
      else process.env.HAPPIER_HOME_DIR = prevHome;
      reloadConfiguration();
      await rm(home, { recursive: true, force: true });
    }
  });

  it('saves a Home that does not answer in a terminal and says so', async () => {
    const home = await mkdtemp(join(tmpdir(), 'happier-server-add-no-answer-'));
    const prevHome = process.env.HAPPIER_HOME_DIR;
    const restoreTty = setTtyMode(true, true);
    promptAnswers = [];
    promptQuestions = [];
    probeServerVersionMock.mockResolvedValue({
      ok: false, url: 'https://off.example.test/v1/version', status: null, error: 'connect ECONNREFUSED',
    });

    try {
      process.env.HAPPIER_HOME_DIR = home;
      reloadConfiguration();

      const output = captureConsoleLogAndMuteStdout();
      try {
        await handleServerCommand(['add', '--name', 'Off', '--server-url', 'https://off.example.test', '--no-use']);
      } finally {
        output.restore();
      }

      expect(promptQuestions).toEqual([]);
      expect(output.logs.join('\n')).toContain('No Happier Home answered at https://off.example.test');
      expect((await readSettings()).servers?.Off?.serverUrl).toBe('https://off.example.test');
    } finally {
      restoreTty();
      if (prevHome === undefined) delete process.env.HAPPIER_HOME_DIR;
      else process.env.HAPPIER_HOME_DIR = prevHome;
      reloadConfiguration();
      await rm(home, { recursive: true, force: true });
      promptQuestions = [];
    }
  });

  it('guides for missing required values in interactive mode', async () => {
    const home = await mkdtemp(join(tmpdir(), 'happier-server-add-guided-'));
    const prevHome = process.env.HAPPIER_HOME_DIR;
    const prevServerUrl = process.env.HAPPIER_SERVER_URL;
    const prevWebappUrl = process.env.HAPPIER_WEBAPP_URL;
    const restoreTty = setTtyMode(true, true);
    promptAnswers = [
      'https://company.example.test', // server URL
      'Company', // profile name
      'y', // use as active
    ];
    promptQuestions = [];

    try {
      process.env.HAPPIER_HOME_DIR = home;
      delete process.env.HAPPIER_SERVER_URL;
      delete process.env.HAPPIER_WEBAPP_URL;
      reloadConfiguration();

      const output = captureConsoleLogAndMuteStdout();
      try {
        await handleServerCommand(['add']);
      } finally {
        output.restore();
      }

      const settings = await readSettings();
      expect(settings.activeServerId).toBe('Company');
      expect(settings.servers?.Company?.serverUrl).toBe('https://company.example.test');
      expect(settings.servers?.Company?.webappUrl).toBe('https://company.example.test');
      expect(spawnHappyCLIMock).not.toHaveBeenCalled();
    } finally {
      restoreTty();
      if (prevHome === undefined) delete process.env.HAPPIER_HOME_DIR;
      else process.env.HAPPIER_HOME_DIR = prevHome;
      if (prevServerUrl === undefined) delete process.env.HAPPIER_SERVER_URL;
      else process.env.HAPPIER_SERVER_URL = prevServerUrl;
      if (prevWebappUrl === undefined) delete process.env.HAPPIER_WEBAPP_URL;
      else process.env.HAPPIER_WEBAPP_URL = prevWebappUrl;
      reloadConfiguration();
      await rm(home, { recursive: true, force: true });
      promptAnswers = [];
      promptQuestions = [];
      spawnHappyCLIMock.mockReset();
    }
  });

  it.each([
    ['http://127.0.0.1:53545', 'Only this computer can reach http://127.0.0.1:53545'],
    ['http://192.168.1.20:53545', 'Only devices on this network can reach http://192.168.1.20:53545'],
  ])('saves %s and says who can reach it', async (serverUrl, sentence) => {
    const home = await mkdtemp(join(tmpdir(), 'happier-server-add-guided-local-'));
    const prevHome = process.env.HAPPIER_HOME_DIR;
    const prevServerUrl = process.env.HAPPIER_SERVER_URL;
    const prevWebappUrl = process.env.HAPPIER_WEBAPP_URL;
    const restoreTty = setTtyMode(true, true);
    promptAnswers = [
      serverUrl,
      'Local', // profile name
      'y', // use as active
    ];
    promptQuestions = [];

    try {
      process.env.HAPPIER_HOME_DIR = home;
      delete process.env.HAPPIER_SERVER_URL;
      delete process.env.HAPPIER_WEBAPP_URL;
      reloadConfiguration();

      const output = captureConsoleLogAndMuteStdout();
      try {
        await handleServerCommand(['add']);
      } finally {
        output.restore();
      }

      const settings = await readSettings();
      expect(settings.activeServerId).toBe('Local');
      expect(settings.servers?.Local?.serverUrl).toBe(serverUrl);
      expect(promptQuestions).toHaveLength(3);
      expect(output.logs.join('\n')).toContain(sentence);
    } finally {
      restoreTty();
      if (prevHome === undefined) delete process.env.HAPPIER_HOME_DIR;
      else process.env.HAPPIER_HOME_DIR = prevHome;
      if (prevServerUrl === undefined) delete process.env.HAPPIER_SERVER_URL;
      else process.env.HAPPIER_SERVER_URL = prevServerUrl;
      if (prevWebappUrl === undefined) delete process.env.HAPPIER_WEBAPP_URL;
      else process.env.HAPPIER_WEBAPP_URL = prevWebappUrl;
      reloadConfiguration();
      await rm(home, { recursive: true, force: true });
      promptAnswers = [];
      promptQuestions = [];
      spawnHappyCLIMock.mockReset();
    }
  });

  it('fails fast with instructions in non-interactive mode when required args are missing', async () => {
    const home = await mkdtemp(join(tmpdir(), 'happier-server-add-noninteractive-'));
    const prevHome = process.env.HAPPIER_HOME_DIR;
    const restoreTty = setTtyMode(false, false);

    try {
      process.env.HAPPIER_HOME_DIR = home;
      reloadConfiguration();

      await expect(runServerSubcommand('add', ['add'])).rejects.toThrow('Non-interactive mode');
      expect(spawnHappyCLIMock).not.toHaveBeenCalled();
    } finally {
      restoreTty();
      if (prevHome === undefined) delete process.env.HAPPIER_HOME_DIR;
      else process.env.HAPPIER_HOME_DIR = prevHome;
      reloadConfiguration();
      await rm(home, { recursive: true, force: true });
      spawnHappyCLIMock.mockReset();
    }
  });

  it('defaults webapp URL from --server-url in non-interactive mode when --webapp-url is omitted', async () => {
    const home = await mkdtemp(join(tmpdir(), 'happier-server-add-default-webapp-'));
    const prevHome = process.env.HAPPIER_HOME_DIR;
    const prevServerUrl = process.env.HAPPIER_SERVER_URL;
    const prevWebappUrl = process.env.HAPPIER_WEBAPP_URL;
    const restoreTty = setTtyMode(false, false);

    try {
      process.env.HAPPIER_HOME_DIR = home;
      process.env.HAPPIER_SERVER_URL = 'https://active-server.example.test';
      process.env.HAPPIER_WEBAPP_URL = 'https://active-webapp.example.test';
      reloadConfiguration();

      await handleServerCommand([
        'add',
        '--name',
        'Company',
        '--server-url',
        'https://company.example.test',
      ]);

      const settings = await readSettings();
      expect(settings.servers?.Company?.serverUrl).toBe('https://company.example.test');
      expect(settings.servers?.Company?.webappUrl).toBe('https://company.example.test');
    } finally {
      restoreTty();
      if (prevHome === undefined) delete process.env.HAPPIER_HOME_DIR;
      else process.env.HAPPIER_HOME_DIR = prevHome;
      if (prevServerUrl === undefined) delete process.env.HAPPIER_SERVER_URL;
      else process.env.HAPPIER_SERVER_URL = prevServerUrl;
      if (prevWebappUrl === undefined) delete process.env.HAPPIER_WEBAPP_URL;
      else process.env.HAPPIER_WEBAPP_URL = prevWebappUrl;
      reloadConfiguration();
      await rm(home, { recursive: true, force: true });
      spawnHappyCLIMock.mockReset();
    }
  });

  it('does not prompt when --name/--server-url/--use are provided in interactive mode', async () => {
    const home = await mkdtemp(join(tmpdir(), 'happier-server-add-no-prompts-'));
    const prevHome = process.env.HAPPIER_HOME_DIR;
    const restoreTty = setTtyMode(true, true);
    promptAnswers = [];
    promptQuestions = [];

    try {
      process.env.HAPPIER_HOME_DIR = home;
      reloadConfiguration();

      await handleServerCommand([
        'add',
        '--name',
        'Company',
        '--server-url',
        'https://company.example.test',
        '--use',
      ]);

      expect(promptQuestions).toEqual([]);
    } finally {
      restoreTty();
      if (prevHome === undefined) delete process.env.HAPPIER_HOME_DIR;
      else process.env.HAPPIER_HOME_DIR = prevHome;
      reloadConfiguration();
      await rm(home, { recursive: true, force: true });
      promptAnswers = [];
      promptQuestions = [];
      spawnHappyCLIMock.mockReset();
    }
  });

  it('rejects unknown flags for server add while still accepting legacy --public-server-url', async () => {
    const home = await mkdtemp(join(tmpdir(), 'happier-server-add-unknown-flag-'));
    const prevHome = process.env.HAPPIER_HOME_DIR;
    const restoreTty = setTtyMode(false, false);

    try {
      process.env.HAPPIER_HOME_DIR = home;
      reloadConfiguration();

      await expect(handleServerCommand([
        'add',
        '--name',
        'Company',
        '--server-url',
        'http://127.0.0.1:53545',
        '--public-server-url',
        'https://company.example.test',
        '--bogus-flag',
      ])).rejects.toThrow('--bogus-flag');
    } finally {
      restoreTty();
      if (prevHome === undefined) delete process.env.HAPPIER_HOME_DIR;
      else process.env.HAPPIER_HOME_DIR = prevHome;
      reloadConfiguration();
      await rm(home, { recursive: true, force: true });
      spawnHappyCLIMock.mockReset();
    }
  });

  it('runs daemon action commands when explicit flags are passed', async () => {
    const home = await mkdtemp(join(tmpdir(), 'happier-server-add-actions-'));
    const prevHome = process.env.HAPPIER_HOME_DIR;
    const restoreTty = setTtyMode(false, false);

    try {
      process.env.HAPPIER_HOME_DIR = home;
      reloadConfiguration();

      spawnHappyCLIMock.mockImplementation((argv: string[]) => {
        return {
          on: (event: string, handler: (...args: unknown[]) => void) => {
            if (event === 'close') handler(0);
            return undefined;
          },
        };
      });

      await handleServerCommand([
        'add',
        '--name',
        'Company',
        '--server-url',
        'https://company.example.test',
        '--webapp-url',
        'https://company.example.test',
        '--use',
        '--install-service',
      ]);

      expect(spawnHappyCLIMock).toHaveBeenCalledTimes(1);
      expect(spawnHappyCLIMock).toHaveBeenCalledWith(
        ['--server', 'Company', 'daemon', 'service', 'install'],
        expect.objectContaining({ stdio: 'inherit' }),
      );
    } finally {
      restoreTty();
      if (prevHome === undefined) delete process.env.HAPPIER_HOME_DIR;
      else process.env.HAPPIER_HOME_DIR = prevHome;
      reloadConfiguration();
      await rm(home, { recursive: true, force: true });
      spawnHappyCLIMock.mockReset();
    }
  });

  it('treats legacy --public-server-url as canonical serverUrl and legacy --server-url as localServerUrl', async () => {
    const home = await mkdtemp(join(tmpdir(), 'happier-server-add-public-url-'));
    const prevHome = process.env.HAPPIER_HOME_DIR;
    const restoreTty = setTtyMode(false, false);

    try {
      process.env.HAPPIER_HOME_DIR = home;
      reloadConfiguration();

      await handleServerCommand([
        'add',
        '--name',
        'Company',
        '--server-url',
        'http://127.0.0.1:53545',
        '--public-server-url',
        'https://company.example.test',
        '--webapp-url',
        'https://app.company.example',
        '--use',
      ]);

      const raw = JSON.parse(await readFile(join(home, 'settings.json'), 'utf-8'));
      expect(raw?.servers?.Company?.serverUrl).toBe('https://company.example.test');
      expect(raw?.servers?.Company?.localServerUrl).toBe('http://127.0.0.1:53545');
    } finally {
      restoreTty();
      if (prevHome === undefined) delete process.env.HAPPIER_HOME_DIR;
      else process.env.HAPPIER_HOME_DIR = prevHome;
      reloadConfiguration();
      await rm(home, { recursive: true, force: true });
      spawnHappyCLIMock.mockReset();
    }
  });

  it('auto-detects public URL from Tailscale Serve when serverUrl is loopback and --public-server-url is omitted', async () => {
    const home = await mkdtemp(join(tmpdir(), 'happier-server-add-auto-public-url-'));
    const prevHome = process.env.HAPPIER_HOME_DIR;
    const restoreTty = setTtyMode(false, false);

    runTailscaleServeStatusMock.mockResolvedValueOnce(
      [
        'https://my-machine.tailnet.ts.net',
        '|-- / proxy http://127.0.0.1:53545',
        '',
      ].join('\n'),
    );

    try {
      process.env.HAPPIER_HOME_DIR = home;
      reloadConfiguration();

      await handleServerCommand([
        'add',
        '--name',
        'Local',
        '--server-url',
        'http://127.0.0.1:53545',
        '--webapp-url',
        'https://app.company.example',
        '--use',
      ]);

      const raw = JSON.parse(await readFile(join(home, 'settings.json'), 'utf-8'));
      expect(raw?.servers?.Local?.serverUrl).toBe('https://my-machine.tailnet.ts.net');
      expect(raw?.servers?.Local?.localServerUrl).toBe('http://127.0.0.1:53545');
    } finally {
      restoreTty();
      if (prevHome === undefined) delete process.env.HAPPIER_HOME_DIR;
      else process.env.HAPPIER_HOME_DIR = prevHome;
      reloadConfiguration();
      await rm(home, { recursive: true, force: true });
      runTailscaleServeStatusMock.mockReset();
      spawnHappyCLIMock.mockReset();
    }
  });

  it('rejects unknown flags for server set while still accepting legacy --public-server-url', async () => {
    const home = await mkdtemp(join(tmpdir(), 'happier-server-set-unknown-flag-'));
    const prevHome = process.env.HAPPIER_HOME_DIR;
    const restoreTty = setTtyMode(false, false);

    try {
      process.env.HAPPIER_HOME_DIR = home;
      reloadConfiguration();

      await expect(runServerSubcommand('set', [
        'set',
        '--server-url',
        'http://127.0.0.1:53545',
        '--public-server-url',
        'https://company.example.test',
        '--bogus-flag',
      ])).rejects.toThrow('--bogus-flag');
    } finally {
      restoreTty();
      if (prevHome === undefined) delete process.env.HAPPIER_HOME_DIR;
      else process.env.HAPPIER_HOME_DIR = prevHome;
      reloadConfiguration();
      await rm(home, { recursive: true, force: true });
      spawnHappyCLIMock.mockReset();
    }
  });

  it('refreshes the Stack-selected server profile by its stable id', async () => {
    const home = await mkdtemp(join(tmpdir(), 'happier-server-set-stack-profile-'));
    const prevHome = process.env.HAPPIER_HOME_DIR;
    const restoreTty = setTtyMode(false, false);
    const stackServerId = 'stack_agent-qa-api-sdk-0824__id_default';

    try {
      process.env.HAPPIER_HOME_DIR = home;
      reloadConfiguration();

      await handleServerCommand([
        'add',
        '--name',
        'User relay',
        '--server-url',
        'https://user.example.test',
        '--webapp-url',
        'https://app.user.example.test',
        '--no-use',
      ]);

      await handleServerCommand([
        'set',
        '--server-id',
        stackServerId,
        '--server-url',
        'http://127.0.0.1:3010',
        '--local-server-url',
        'http://127.0.0.1:3010',
        '--webapp-url',
        'http://localhost:3010',
      ]);

      const settings = await readSettings();
      expect(settings.activeServerId).toBe(stackServerId);
      expect(settings.servers?.[stackServerId]).toMatchObject({
        id: stackServerId,
        serverUrl: 'http://127.0.0.1:3010',
        webappUrl: 'http://localhost:3010',
      });
      expect(settings.servers?.['User-relay']).toMatchObject({
        id: 'User-relay',
        serverUrl: 'https://user.example.test',
        webappUrl: 'https://app.user.example.test',
      });
    } finally {
      restoreTty();
      if (prevHome === undefined) delete process.env.HAPPIER_HOME_DIR;
      else process.env.HAPPIER_HOME_DIR = prevHome;
      reloadConfiguration();
      await rm(home, { recursive: true, force: true });
      spawnHappyCLIMock.mockReset();
    }
  });

  it.each([
    ['a plain address', 'https://home.local', 'http://10.200.94.10:3005'],
    ['another address than the tailnet one entered', 'https://home.office.ts.net', 'https://public.example.test'],
  ])('keeps the entered HTTPS address when the Home announces %s', async (_case, entered, announced) => {
    const home = await mkdtemp(join(tmpdir(), 'happier-server-add-keep-https-'));
    const prevHome = process.env.HAPPIER_HOME_DIR;
    const restoreTty = setTtyMode(false, false);
    fetchServerFeaturesSnapshotMock.mockResolvedValueOnce({
      status: 'ready',
      features: FeaturesResponseSchema.parse({
        features: {},
        capabilities: { server: { canonicalServerUrl: announced } },
      }),
    });
    try {
      process.env.HAPPIER_HOME_DIR = home;
      reloadConfiguration();
      await handleServerCommand(['add', '--name', 'Secure', '--server-url', entered, '--use', '--yes']);
      const raw = JSON.parse(await readFile(join(home, 'settings.json'), 'utf-8'));
      expect(raw.servers.Secure).toMatchObject({ serverUrl: entered });
    } finally {
      restoreTty();
      if (prevHome === undefined) delete process.env.HAPPIER_HOME_DIR;
      else process.env.HAPPIER_HOME_DIR = prevHome;
      reloadConfiguration();
      await rm(home, { recursive: true, force: true });
      fetchServerFeaturesSnapshotMock.mockReset();
    }
  });

  it('adopts an HTTPS address while keeping the entered private network route', async () => {
    const home = await mkdtemp(join(tmpdir(), 'happier-server-add-adopt-canonical-safe-'));
    const prevHome = process.env.HAPPIER_HOME_DIR;
    const restoreTty = setTtyMode(false, false);

    fetchServerFeaturesSnapshotMock.mockResolvedValueOnce({
      status: 'ready',
      features: FeaturesResponseSchema.parse({
        features: {},
        capabilities: {
          server: {
            canonicalServerUrl: 'https://public.example.test',
          },
        },
      }),
    });

    try {
      process.env.HAPPIER_HOME_DIR = home;
      reloadConfiguration();

      await handleServerCommand([
        'add',
        '--name',
        'Selfhost',
        '--server-url',
        'http://10.200.94.10:3005',
        '--use',
      ]);

      const raw = JSON.parse(await readFile(join(home, 'settings.json'), 'utf-8'));
      expect(raw?.servers?.Selfhost?.serverUrl).toBe('https://public.example.test');
      expect(raw?.servers?.Selfhost?.localServerUrl).toBe('http://10.200.94.10:3005');
    } finally {
      restoreTty();
      if (prevHome === undefined) delete process.env.HAPPIER_HOME_DIR;
      else process.env.HAPPIER_HOME_DIR = prevHome;
      reloadConfiguration();
      await rm(home, { recursive: true, force: true });
      fetchServerFeaturesSnapshotMock.mockReset();
      runTailscaleServeStatusMock.mockReset();
      spawnHappyCLIMock.mockReset();
    }
  });
});
