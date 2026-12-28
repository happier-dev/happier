import { setHappyHomeReleaseRing } from '@happier-dev/cli-common/firstPartyRuntime/resolveManagedCliReleaseChannel';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import { createSystemTaskRegistry, executeSystemTask } from '@happier-dev/cli-common/systemTasks';

import { createTailscaleEnsureReadyHandler } from '../../systemTasks/kinds/tailscaleEnsureReady.js';
import { ensureTailscaleInstalled } from './ensureTailscaleInstalled.js';

type FetchResponse = Readonly<{
  ok: boolean;
  status: number;
  statusText: string;
  text: () => Promise<string>;
  arrayBuffer: () => Promise<ArrayBuffer>;
}>;

function createTextResponse(text: string, params: Readonly<{ ok?: boolean; status?: number; statusText?: string }> = {}): FetchResponse {
  return {
    ok: params.ok ?? true,
    status: params.status ?? 200,
    statusText: params.statusText ?? 'OK',
    text: async () => text,
    arrayBuffer: async () => new ArrayBuffer(0),
  };
}

function createBinaryResponse(bytes: Uint8Array, params: Readonly<{ ok?: boolean; status?: number; statusText?: string }> = {}): FetchResponse {
  const arrayBuffer = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(arrayBuffer).set(bytes);
  return {
    ok: params.ok ?? true,
    status: params.status ?? 200,
    statusText: params.statusText ?? 'OK',
    text: async () => '',
    arrayBuffer: async () => arrayBuffer,
  };
}

describe('ensureTailscaleInstalled', () => {
  it('returns ready immediately when tailscale is already available', async () => {
    const result = await ensureTailscaleInstalled({}, {
      platform: 'darwin',
      env: {},
      resolveTailscaleBin: async () => 'tailscale',
    });

    expect(result).toEqual({
      outcome: 'ready',
      installedNow: false,
      installerLaunched: false,
      tailscaleBin: 'tailscale',
    });
  });

  it('caches an alpha Desktop installer beside the stable cache', async () => {
    const home = await mkdtemp(join(tmpdir(), 'happier-alpha-tailscale-'));
    const installer = 'tailscale-1.2.3-macos.pkg';
    const cachePath = (dir: string) => join(home, dir, 'cache', 'tailscale', 'installers', installer);
    const stable = cachePath('.happier');
    const alpha = cachePath('.happier-alpha');
    const previous = setHappyHomeReleaseRing('alpha');
    try {
      await mkdir(dirname(stable), { recursive: true });
      await writeFile(stable, 'stable-installer');
      await ensureTailscaleInstalled({}, {
        platform: 'darwin',
        env: { HOME: home, USERPROFILE: home, HAPPIER_DESKTOP_BUNDLE_ID: 'dev.happier.app.alpha' },
        fetch: async input => input.endsWith(installer)
          ? createBinaryResponse(Buffer.from('alpha-installer'))
          : createTextResponse(`<a href="${installer}">download</a>`),
        runCommand: async () => ({ status: 0, stdout: '', stderr: '' }),
        resolveTailscaleBin: vi.fn().mockRejectedValueOnce(new Error('missing')).mockResolvedValue('tailscale'),
        resolveInstallStrategy: () => ({
          kind: 'downloadAndLaunch', platform: 'darwin', docsUrl: 'https://example.test/download',
          manifestUrl: 'https://example.test/stable/', waitForCliTimeoutMs: 5000,
          pollIntervalMs: 1000, postInstallAppLaunch: null,
        }),
      });
      expect(await readFile(stable, 'utf8')).toBe('stable-installer');
      expect(await readFile(alpha, 'utf8')).toBe('alpha-installer');
    } finally {
      setHappyHomeReleaseRing(previous);
      await rm(home, { recursive: true, force: true });
    }
  });

  it('returns a manual-install prompt on Linux', async () => {
    const result = await ensureTailscaleInstalled({}, {
      platform: 'linux',
      env: {},
      resolveTailscaleBin: async () => {
        throw new Error('not found');
      },
      resolveInstallStrategy: () => ({
        kind: 'manual',
        platform: 'linux',
        docsUrl: 'https://tailscale.example.test/install',
      }),
    });

    expect(result).toEqual({
      outcome: 'prompt',
      installerLaunched: false,
      prompt: {
        platform: 'linux',
        url: 'https://tailscale.example.test/install',
        reason: 'manual_install_required',
      },
    });
  });

  it('downloads and launches the macOS installer, then resolves the CLI', async () => {
    const fetch = vi.fn(async (input: string) => {
      if (input === 'https://pkgs.tailscale.example.test/stable/') {
        return createTextResponse('<a href="tailscale-1.2.3-macos.pkg">download</a>');
      }
      if (input === 'https://pkgs.tailscale.example.test/stable/tailscale-1.2.3-macos.pkg') {
        return createBinaryResponse(new Uint8Array([1, 2, 3]));
      }
      throw new Error(`Unexpected fetch url: ${input}`);
    });
    const mkdir = vi.fn(async () => undefined);
    const writeFile = vi.fn(async () => undefined);
    const runCommand = vi.fn(async () => ({ status: 0, stdout: '', stderr: '' }));

    let nowMs = 0;
    const sleep = vi.fn(async (ms: number) => {
      nowMs += ms;
    });
    const now = () => nowMs;

    let resolveCalls = 0;
    const resolveTailscaleBin = vi.fn(async () => {
      resolveCalls += 1;
      if (resolveCalls <= 2) {
        throw new Error('not found');
      }
      return 'tailscale';
    });

    const result = await ensureTailscaleInstalled({}, {
      platform: 'darwin',
      env: {},
      fetch,
      mkdir,
      writeFile,
      runCommand,
      now,
      sleep,
      resolveCacheDir: () => '/tmp/happier-cache',
      resolveTailscaleBin,
      resolveInstallStrategy: () => ({
        kind: 'downloadAndLaunch',
        platform: 'darwin',
        docsUrl: 'https://tailscale.example.test/download',
        manifestUrl: 'https://pkgs.tailscale.example.test/stable/',
        waitForCliTimeoutMs: 5_000,
        pollIntervalMs: 1_000,
        postInstallAppLaunch: null,
      }),
    });

    expect(writeFile).toHaveBeenCalledWith(
      '/tmp/happier-cache/tailscale-1.2.3-macos.pkg',
      expect.any(Buffer),
    );
    expect(runCommand).toHaveBeenCalledWith(expect.objectContaining({
      command: 'open',
      args: ['/tmp/happier-cache/tailscale-1.2.3-macos.pkg'],
    }));
    expect(result).toEqual({
      outcome: 'ready',
      installedNow: true,
      installerLaunched: true,
      tailscaleBin: 'tailscale',
    });
  });

  it('returns installer_unavailable when the manifest download fails', async () => {
    const result = await ensureTailscaleInstalled({}, {
      platform: 'darwin',
      env: {},
      resolveTailscaleBin: async () => {
        throw new Error('not found');
      },
      fetch: async () => createTextResponse('nope', { ok: false, status: 500, statusText: 'fail' }),
      resolveInstallStrategy: () => ({
        kind: 'downloadAndLaunch',
        platform: 'darwin',
        docsUrl: 'https://tailscale.example.test/download',
        manifestUrl: 'https://pkgs.tailscale.example.test/stable/',
        waitForCliTimeoutMs: 1_000,
        pollIntervalMs: 100,
        postInstallAppLaunch: null,
      }),
    });

    expect(result).toEqual({
      outcome: 'prompt',
      installerLaunched: false,
      prompt: {
        platform: 'darwin',
        url: 'https://tailscale.example.test/download',
        reason: 'installer_unavailable',
      },
    });
  });

  it.each([
    ['darwin', 'tailscale-1.2.3-macos.pkg'],
    ['win32', 'tailscale-setup-1.2.3.exe'],
  ] as const)('cancels the %s CLI wait without publishing an install prompt', async (platform, installer) => {
    const controller = new AbortController();
    const manifestUrl = 'https://pkgs.tailscale.example.test/stable/';
    const handler = createTailscaleEnsureReadyHandler({
      inspectState: async () => ({
        installed: false,
        loggedIn: false,
        running: false,
        daemonReachable: false,
        authUrl: null,
        shareableHttpsUrl: null,
      }),
      ensureInstalled: (_params, options) => ensureTailscaleInstalled(options, {
        platform,
        env: { HAPPIER_TAILSCALE_INSTALL_MANIFEST_URL: manifestUrl },
        fetch: async (url) => url === manifestUrl
          ? createTextResponse(`<a href="${installer}">download</a>`)
          : createBinaryResponse(new Uint8Array([1, 2, 3])),
        mkdir: async () => undefined,
        writeFile: async () => undefined,
        resolveCacheDir: () => '/tmp/tailscale-installers',
        resolveTailscaleBin: async () => { throw new Error('not found'); },
        runCommand: async () => ({ status: 0, stdout: '', stderr: '' }),
        now: () => 0,
        sleep: async (_ms, signal) => {
          controller.abort();
          signal?.throwIfAborted();
        },
      }),
    });
    const kind = 'tailscale.ensureReady.v1';
    const emitEvent = vi.fn();
    const result = await executeSystemTask({
      spec: { protocolVersion: 1, kind, params: { installPolicy: 'installIfMissing' } },
      taskId: 'install-wait',
      registry: createSystemTaskRegistry([{ kind, handler }]),
      signal: controller.signal,
      emitEvent,
    });

    expect(controller.signal.aborted).toBe(true);
    expect(result).toMatchObject({ ok: false, error: { code: 'cancelled' } });
    expect(emitEvent).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'prompt' }));
  });

  it('returns install_incomplete when the installer is launched but the CLI never becomes available', async () => {
    const fetch = vi.fn(async (input: string) => {
      if (input === 'https://pkgs.tailscale.example.test/stable/') {
        return createTextResponse('<a href="tailscale-1.2.3-macos.pkg">download</a>');
      }
      if (input === 'https://pkgs.tailscale.example.test/stable/tailscale-1.2.3-macos.pkg') {
        return createBinaryResponse(new Uint8Array([1, 2, 3]));
      }
      throw new Error(`Unexpected fetch url: ${input}`);
    });
    const runCommand = vi.fn(async () => ({ status: 0, stdout: '', stderr: '' }));

    let nowMs = 0;
    const sleep = vi.fn(async (ms: number) => {
      nowMs += ms;
    });
    const now = () => nowMs;

    const result = await ensureTailscaleInstalled({}, {
      platform: 'darwin',
      env: {},
      fetch,
      runCommand,
      now,
      sleep,
      resolveCacheDir: () => '/tmp/happier-cache',
      resolveTailscaleBin: async () => {
        throw new Error('not found');
      },
      mkdir: async () => undefined,
      writeFile: async () => undefined,
      resolveInstallStrategy: () => ({
        kind: 'downloadAndLaunch',
        platform: 'darwin',
        docsUrl: 'https://tailscale.example.test/download',
        manifestUrl: 'https://pkgs.tailscale.example.test/stable/',
        waitForCliTimeoutMs: 2_000,
        pollIntervalMs: 1_000,
        postInstallAppLaunch: null,
      }),
    });

    expect(result).toEqual({
      outcome: 'prompt',
      installerLaunched: true,
      prompt: {
        platform: 'darwin',
        url: 'https://tailscale.example.test/download',
        reason: 'install_incomplete',
      },
    });
  });
});
