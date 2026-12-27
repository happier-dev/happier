import { afterEach, describe, expect, it, vi } from 'vitest';
import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { CODEX_ACP_INSTALLABLE_DESCRIPTOR } from '@happier-dev/plugins-codex/agent/installables/codexAcp';

import type { InstallableDepDataLike } from '../../../../ui/sources/capabilities/installablesRegistry';
import { isInstallableDepUpdateAvailable } from '../../../../ui/sources/capabilities/installablesUpdateAvailable';

vi.mock('@happier-dev/cli-common/agents', async () => {
  const actual = await vi.importActual<typeof import('@happier-dev/cli-common/agents')>('@happier-dev/cli-common/agents');
  return {
    ...actual,
    downloadGitHubReleaseAsset: async ({ destinationPath }: { destinationPath: string }) => {
      await mkdir(dirname(destinationPath), { recursive: true });
      await writeFile(destinationPath, 'mock-archive', 'utf8');
    },
    extractGitHubReleaseAsset: async ({ outputPath }: { outputPath: string }) => {
      await mkdir(dirname(outputPath), { recursive: true });
      await writeFile(outputPath, '#!/bin/sh\necho codex-acp\n', 'utf8');
      if (process.platform !== 'win32') {
        await chmod(outputPath, 0o755);
      }
    },
  };
});

const ORIGINAL_PLATFORM_DESCRIPTOR = Object.getOwnPropertyDescriptor(process, 'platform');
const ORIGINAL_ARCH_DESCRIPTOR = Object.getOwnPropertyDescriptor(process, 'arch');
const ORIGINAL_HOME = process.env.HAPPIER_HOME_DIR;
const ORIGINAL_PATH = process.env.PATH;

const tempDirs = new Set<string>();

async function createFakeManagedJavaScriptRuntime(homeDir: string): Promise<void> {
  const runtimeInstallDir = join(homeDir, 'tools', 'js-runtime', 'current');
  const wrapperPath = join(runtimeInstallDir, 'bin', process.platform === 'win32' ? 'happier-js-runtime.cmd' : 'happier-js-runtime');
  const nodePath = process.platform === 'win32'
    ? join(runtimeInstallDir, 'runtime', 'node.exe')
    : join(runtimeInstallDir, 'runtime', 'bin', 'node');

  await mkdir(dirname(wrapperPath), { recursive: true });
  await mkdir(dirname(nodePath), { recursive: true });
  await writeFile(wrapperPath, process.platform === 'win32' ? '@echo off\r\necho runtime\r\n' : '#!/bin/sh\necho runtime\n', 'utf8');
  await writeFile(nodePath, process.platform === 'win32' ? '@echo off\r\necho node\r\n' : '#!/bin/sh\necho node\n', 'utf8');
  if (process.platform !== 'win32') {
    await chmod(wrapperPath, 0o755);
    await chmod(nodePath, 0o755);
  }
}

afterEach(async () => {
  if (ORIGINAL_PLATFORM_DESCRIPTOR) {
    Object.defineProperty(process, 'platform', ORIGINAL_PLATFORM_DESCRIPTOR);
  }
  if (ORIGINAL_ARCH_DESCRIPTOR) {
    Object.defineProperty(process, 'arch', ORIGINAL_ARCH_DESCRIPTOR);
  }
  if (ORIGINAL_HOME === undefined) delete process.env.HAPPIER_HOME_DIR;
  else process.env.HAPPIER_HOME_DIR = ORIGINAL_HOME;
  if (ORIGINAL_PATH === undefined) delete process.env.PATH;
  else process.env.PATH = ORIGINAL_PATH;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.resetModules();
  for (const dir of tempDirs) {
    await rm(dir, { recursive: true, force: true });
  }
  tempDirs.clear();
});

describe('codexAcp release-binary installer', () => {
  it('keeps passive Machine Tool status local and returns release facts on request', async () => {
    const home = await mkdtemp(join(tmpdir(), 'happier-codex-acp-status-'));
    tempDirs.add(home);
    process.env.HAPPIER_HOME_DIR = home;
    process.env.PATH = home;
    const source = CODEX_ACP_INSTALLABLE_DESCRIPTOR.source;
    if (source.kind !== 'github_release_binary') throw new Error('Expected Codex ACP release source');
    const assets = Object.values(source.targetByPlatform ?? {}).map(target => {
      const name = `codex-acp-0.9.5-${target}${target.endsWith('msvc') ? '.zip' : '.tar.gz'}`;
      return { name, browser_download_url: `https://github.com/${source.repo}/releases/download/v0.9.5/${name}` };
    });
    const lookup = vi.fn<typeof fetch>(async url => {
      expect(String(url)).toBe(`https://api.github.com/repos/${source.repo}/releases/latest`);
      return new Response(JSON.stringify({ tag_name: 'v0.9.5', assets }), { status: 200 });
    });
    vi.stubGlobal('fetch', lookup);
    const { reloadConfiguration } = await import('@/configuration');
    reloadConfiguration();
    const { managedBinaryBinPath, stageManagedBinaryState } = await import('./managedBinary');
    const executable = managedBinaryBinPath(CODEX_ACP_INSTALLABLE_DESCRIPTOR);
    await mkdir(dirname(executable), { recursive: true });
    await writeFile(executable, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    await stageManagedBinaryState(dirname(dirname(executable)), '0.9.4');

    const { createCliCapabilitiesService } = await import('@/rpc/handlers/capabilities');
    const service = await createCliCapabilitiesService();
    const id = CODEX_ACP_INSTALLABLE_DESCRIPTOR.capabilityId;
    const read = async (includeLatestVersion: boolean) => (await service.detect({
      requests: [{ id, params: { includeLatestVersion, onlyIfInstalled: true } }],
    })).results[id];
    const passive = await read(false);
    expect(passive).toMatchObject({ ok: true, data: { installed: true, installedVersion: '0.9.4' } });
    expect.soft(lookup).not.toHaveBeenCalled();
    const explicit = await read(true);
    expect(explicit).toMatchObject({ ok: true, data: {
      installed: true, installedVersion: '0.9.4',
      latestVersionCheck: { ok: true, latestVersion: '0.9.5', label: 'v0.9.5' },
    } });
    expect(isInstallableDepUpdateAvailable(passive?.ok ? passive.data as InstallableDepDataLike : null)).toBe(false);
    expect(isInstallableDepUpdateAvailable(explicit?.ok ? explicit.data as InstallableDepDataLike : null)).toBe(true);
    expect(lookup).toHaveBeenCalledTimes(1);
  }, 30_000);

  it.skipIf(process.platform === 'win32')('recognizes a legacy managed launch using the Session relative JavaScript runtime', async () => {
    const root = await mkdtemp(join(tmpdir(), 'managed-legacy-session-runtime-'));
    tempDirs.add(root);
    const cwd = join(root, 'session');
    const env = { NODE_ENV: 'test' as const, HOME: root, USERPROFILE: root,
      HAPPIER_HOME_DIR: join(root, 'home'), HAPPIER_JS_RUNTIME_PATH: 'bin/node', PATH: '' };
    const { managedBinaryInstallDir, getManagedBinaryDepStatus } = await import('./managedBinary');
    const { runAddedHostedSession } = await import('@/agent/runtime/lifecycle/hostedSessionScope');
    const legacy = join(managedBinaryInstallDir(CODEX_ACP_INSTALLABLE_DESCRIPTOR, env), 'node_modules', '.bin', 'codex-acp');
    for (const path of [legacy, join(cwd, 'bin', 'node')]) {
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, '#!/bin/sh\nexit 0\n'); await chmod(path, 0o755);
    }
    const status = await runAddedHostedSession({ environment: env, workingDirectory: cwd, end() {} },
      () => getManagedBinaryDepStatus(CODEX_ACP_INSTALLABLE_DESCRIPTOR, { env }));
    expect(status).toMatchObject({ installed: true, binPath: legacy });
  });

  it('installs the latest release asset into the managed current/bin path', async () => {
    if (!ORIGINAL_PLATFORM_DESCRIPTOR || !ORIGINAL_ARCH_DESCRIPTOR) {
      throw new Error('Expected process.platform/process.arch to be configurable for this test');
    }

    Object.defineProperty(process, 'platform', { ...ORIGINAL_PLATFORM_DESCRIPTOR, value: 'darwin' });
    Object.defineProperty(process, 'arch', { ...ORIGINAL_ARCH_DESCRIPTOR, value: 'arm64' });

    const home = await mkdtemp(join(tmpdir(), 'happier-codex-acp-home-'));
    tempDirs.add(home);
    process.env.HAPPIER_HOME_DIR = home;

    const fetchMock = vi.fn(async (url: string) => {
      if (url === 'https://api.github.com/repos/zed-industries/codex-acp/releases/latest') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            tag_name: 'v0.9.5',
            assets: [
              {
                name: 'codex-acp-0.9.5-aarch64-apple-darwin.tar.gz',
                browser_download_url: 'https://github.com/zed-industries/codex-acp/releases/download/v0.9.5/codex-acp-0.9.5-aarch64-apple-darwin.tar.gz',
                digest: 'sha256:mock',
              },
            ],
          }),
        } as Response;
      }

      if (url === 'https://github.com/zed-industries/codex-acp/releases/download/v0.9.5/codex-acp-0.9.5-aarch64-apple-darwin.tar.gz') {
        return {
          ok: true,
          status: 200,
          arrayBuffer: async () => new ArrayBuffer(0),
        } as Response;
      }

      throw new Error(`Unexpected fetch URL: ${url}`);
    });

    vi.stubGlobal('fetch', fetchMock);

    const { managedBinaryBinPath, getManagedBinaryDepStatus } = await import('./managedBinary');
    const { CODEX_ACP_INSTALLABLE_DESCRIPTOR } = await import('@happier-dev/plugins-codex/agent/installables/codexAcp');
    const { getGitHubReleaseBinaryRuntimeInstallableAdapter } = await import(
      '@/packagedRuntime/installables/sourceAdapters/githubReleaseBinary'
    );
    const adapter = await getGitHubReleaseBinaryRuntimeInstallableAdapter(CODEX_ACP_INSTALLABLE_DESCRIPTOR);

    await expect(adapter?.installOrUpgrade()).resolves.toEqual(expect.objectContaining({ ok: true }));

    const binPath = managedBinaryBinPath(CODEX_ACP_INSTALLABLE_DESCRIPTOR);
    await expect(readFile(binPath, 'utf8')).resolves.toContain('codex-acp');
    await expect(stat(binPath)).resolves.toEqual(expect.objectContaining({ isFile: expect.any(Function) }));

    await expect(getManagedBinaryDepStatus(CODEX_ACP_INSTALLABLE_DESCRIPTOR, { includeLatestVersion: true })).resolves.toEqual(
      expect.objectContaining({
        installed: true,
        binPath,
        installedVersion: '0.9.5',
        latestVersionCheck: { ok: true, latestVersion: '0.9.5', label: 'v0.9.5' },
      }),
    );
  });

  it('uses the managed windows executable path and latest release lookup', async () => {
    if (!ORIGINAL_PLATFORM_DESCRIPTOR || !ORIGINAL_ARCH_DESCRIPTOR) {
      throw new Error('Expected process.platform/process.arch to be configurable for this test');
    }

    Object.defineProperty(process, 'platform', { ...ORIGINAL_PLATFORM_DESCRIPTOR, value: 'win32' });
    Object.defineProperty(process, 'arch', { ...ORIGINAL_ARCH_DESCRIPTOR, value: 'x64' });

    const home = await mkdtemp(join(tmpdir(), 'happier-codex-acp-win-home-'));
    tempDirs.add(home);
    process.env.HAPPIER_HOME_DIR = home;

    const fetchMock = vi.fn(async (url: string) => {
      if (url === 'https://api.github.com/repos/zed-industries/codex-acp/releases/latest') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            tag_name: 'v0.9.6',
            assets: [
              {
                name: 'codex-acp-0.9.6-x86_64-pc-windows-msvc.zip',
                browser_download_url: 'https://example.test/codex-acp-win.zip',
                digest: 'sha256:deadbeef',
              },
            ],
          }),
        } as Response;
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    });

    vi.stubGlobal('fetch', fetchMock);

    const { managedBinaryBinPath, managedBinaryInstallDir, getManagedBinaryDepStatus } = await import('./managedBinary');
    await mkdir(dirname(managedBinaryBinPath(CODEX_ACP_INSTALLABLE_DESCRIPTOR)), { recursive: true });
    await writeFile(managedBinaryBinPath(CODEX_ACP_INSTALLABLE_DESCRIPTOR), 'echo off\r\n', 'utf8');
    await writeFile(join(managedBinaryInstallDir(CODEX_ACP_INSTALLABLE_DESCRIPTOR), 'install-state.json'), JSON.stringify({
      installedVersion: '0.9.5',
      lastInstallLogPath: join(dirname(managedBinaryBinPath(CODEX_ACP_INSTALLABLE_DESCRIPTOR)), 'install.log'),
    }), 'utf8');

    await expect(getManagedBinaryDepStatus(CODEX_ACP_INSTALLABLE_DESCRIPTOR, { includeLatestVersion: true })).resolves.toEqual(
      expect.objectContaining({
        installed: true,
        binPath: expect.stringMatching(/codex-acp\.exe$/),
        installedVersion: '0.9.5',
        latestVersionCheck: { ok: true, latestVersion: '0.9.6', label: 'v0.9.6' },
      }),
    );
  });

  it('removes legacy npm-managed codex-acp artifacts after installing the release binary', async () => {
    if (!ORIGINAL_PLATFORM_DESCRIPTOR || !ORIGINAL_ARCH_DESCRIPTOR) {
      throw new Error('Expected process.platform/process.arch to be configurable for this test');
    }

    Object.defineProperty(process, 'platform', { ...ORIGINAL_PLATFORM_DESCRIPTOR, value: 'darwin' });
    Object.defineProperty(process, 'arch', { ...ORIGINAL_ARCH_DESCRIPTOR, value: 'arm64' });

    const home = await mkdtemp(join(tmpdir(), 'happier-codex-acp-cleanup-home-'));
    tempDirs.add(home);
    process.env.HAPPIER_HOME_DIR = home;

    const fetchMock = vi.fn(async (url: string) => {
      if (url === 'https://api.github.com/repos/zed-industries/codex-acp/releases/latest') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            tag_name: 'v0.9.5',
            assets: [
              {
                name: 'codex-acp-0.9.5-aarch64-apple-darwin.tar.gz',
                browser_download_url: 'https://github.com/zed-industries/codex-acp/releases/download/v0.9.5/codex-acp-0.9.5-aarch64-apple-darwin.tar.gz',
                digest: 'sha256:mock',
              },
            ],
          }),
        } as Response;
      }

      if (url === 'https://github.com/zed-industries/codex-acp/releases/download/v0.9.5/codex-acp-0.9.5-aarch64-apple-darwin.tar.gz') {
        return {
          ok: true,
          status: 200,
          arrayBuffer: async () => new ArrayBuffer(0),
        } as Response;
      }

      throw new Error(`Unexpected fetch URL: ${url}`);
    });

    vi.stubGlobal('fetch', fetchMock);

    const { managedBinaryInstallDir } = await import('./managedBinary');
    const { CODEX_ACP_INSTALLABLE_DESCRIPTOR } = await import('@happier-dev/plugins-codex/agent/installables/codexAcp');
    const { getGitHubReleaseBinaryRuntimeInstallableAdapter } = await import(
      '@/packagedRuntime/installables/sourceAdapters/githubReleaseBinary'
    );
    const adapter = await getGitHubReleaseBinaryRuntimeInstallableAdapter(CODEX_ACP_INSTALLABLE_DESCRIPTOR);
    const installDir = managedBinaryInstallDir(CODEX_ACP_INSTALLABLE_DESCRIPTOR);
    await mkdir(join(installDir, 'node_modules', '.bin'), { recursive: true });
    await writeFile(join(installDir, 'node_modules', '.bin', 'codex-acp'), '#!/bin/sh\necho legacy\n', {
      encoding: 'utf8',
      mode: 0o755,
    });
    await writeFile(join(installDir, 'package.json'), '{"name":"legacy"}', 'utf8');
    await writeFile(join(installDir, 'package-lock.json'), '{"lockfileVersion":3}', 'utf8');

    await expect(adapter?.installOrUpgrade()).resolves.toEqual(expect.objectContaining({ ok: true }));

    await expect(stat(join(installDir, 'current', 'bin', 'codex-acp'))).resolves.toEqual(
      expect.objectContaining({ isFile: expect.any(Function) }),
    );
    await expect(stat(join(installDir, 'node_modules'))).rejects.toThrow();
    await expect(stat(join(installDir, 'package.json'))).rejects.toThrow();
    await expect(stat(join(installDir, 'package-lock.json'))).rejects.toThrow();
  });

  it('detects legacy npm-style managed installs when current/bin is absent and a managed JS runtime exists', async () => {
    const home = await mkdtemp(join(tmpdir(), 'happier-codex-acp-legacy-home-'));
    tempDirs.add(home);
    process.env.HAPPIER_HOME_DIR = home;
    await createFakeManagedJavaScriptRuntime(home);

    const { managedBinaryInstallDir, getManagedBinaryDepStatus } = await import('./managedBinary');
    const legacyBinPath = join(
      managedBinaryInstallDir(CODEX_ACP_INSTALLABLE_DESCRIPTOR),
      'node_modules',
      '.bin',
      process.platform === 'win32' ? 'codex-acp.cmd' : 'codex-acp',
    );
    await mkdir(dirname(legacyBinPath), { recursive: true });
    await writeFile(legacyBinPath, process.platform === 'win32' ? '@echo off\r\n' : '#!/bin/sh\necho legacy\n', {
      encoding: 'utf8',
      mode: 0o755,
    });
    await writeFile(
      join(managedBinaryInstallDir(CODEX_ACP_INSTALLABLE_DESCRIPTOR), 'install-state.json'),
      JSON.stringify({ installedVersion: '0.9.4', lastInstallLogPath: '/tmp/codex-acp.log' }),
      'utf8',
    );

    await expect(getManagedBinaryDepStatus(CODEX_ACP_INSTALLABLE_DESCRIPTOR)).resolves.toEqual(
      expect.objectContaining({
        installed: true,
        binPath: legacyBinPath,
        installedVersion: '0.9.4',
        lastInstallLogPath: '/tmp/codex-acp.log',
      }),
    );
  });

  it('ignores legacy npm-style managed installs when no system node runtime is available', async () => {
    const home = await mkdtemp(join(tmpdir(), 'happier-codex-acp-legacy-missing-node-home-'));
    tempDirs.add(home);
    process.env.HAPPIER_HOME_DIR = home;
    process.env.PATH = '';

    const { managedBinaryInstallDir, getManagedBinaryDepStatus } = await import('./managedBinary');
    const legacyBinPath = join(
      managedBinaryInstallDir(CODEX_ACP_INSTALLABLE_DESCRIPTOR),
      'node_modules',
      '.bin',
      process.platform === 'win32' ? 'codex-acp.cmd' : 'codex-acp',
    );
    await mkdir(dirname(legacyBinPath), { recursive: true });
    await writeFile(legacyBinPath, process.platform === 'win32' ? '@echo off\r\n' : '#!/bin/sh\necho legacy\n', {
      encoding: 'utf8',
      mode: 0o755,
    });

    await expect(getManagedBinaryDepStatus(CODEX_ACP_INSTALLABLE_DESCRIPTOR)).resolves.toEqual(
      expect.objectContaining({
        installed: false,
        binPath: null,
      }),
    );
  });

  it('ignores legacy npm-style managed installs when node is only available on PATH', async () => {
    const home = await mkdtemp(join(tmpdir(), 'happier-codex-acp-legacy-path-node-home-'));
    tempDirs.add(home);
    process.env.HAPPIER_HOME_DIR = home;

    const pathDir = await mkdtemp(join(tmpdir(), 'happier-codex-acp-node-path-'));
    tempDirs.add(pathDir);
    const nodePath = join(pathDir, process.platform === 'win32' ? 'node.exe' : 'node');
    await writeFile(nodePath, process.platform === 'win32' ? '@echo off\r\necho node\r\n' : '#!/bin/sh\necho node\n', {
      encoding: 'utf8',
      mode: 0o755,
    });
    if (process.platform !== 'win32') await chmod(nodePath, 0o755);
    process.env.PATH = pathDir;

    const { managedBinaryInstallDir, getManagedBinaryDepStatus } = await import('./managedBinary');
    const legacyBinPath = join(
      managedBinaryInstallDir(CODEX_ACP_INSTALLABLE_DESCRIPTOR),
      'node_modules',
      '.bin',
      process.platform === 'win32' ? 'codex-acp.cmd' : 'codex-acp',
    );
    await mkdir(dirname(legacyBinPath), { recursive: true });
    await writeFile(legacyBinPath, process.platform === 'win32' ? '@echo off\r\n' : '#!/bin/sh\necho legacy\n', {
      encoding: 'utf8',
      mode: 0o755,
    });

    await expect(getManagedBinaryDepStatus(CODEX_ACP_INSTALLABLE_DESCRIPTOR)).resolves.toEqual(
      expect.objectContaining({
        installed: false,
        binPath: null,
      }),
    );
  });

  it('ignores legacy npm-style managed installs on Windows when only a .exe shim is present and no managed JS runtime exists', async () => {
    if (!ORIGINAL_PLATFORM_DESCRIPTOR) {
      throw new Error('Expected process.platform to be configurable for this test');
    }

    Object.defineProperty(process, 'platform', { ...ORIGINAL_PLATFORM_DESCRIPTOR, value: 'win32' });

    const previousManagedNodeBin = process.env.HAPPIER_MANAGED_NODE_BIN;
    const previousNodePath = process.env.HAPPIER_NODE_PATH;
    const previousJsRuntimePath = process.env.HAPPIER_JS_RUNTIME_PATH;

    try {
      delete process.env.HAPPIER_MANAGED_NODE_BIN;
      delete process.env.HAPPIER_NODE_PATH;
      delete process.env.HAPPIER_JS_RUNTIME_PATH;

      const home = await mkdtemp(join(tmpdir(), 'happier-codex-acp-legacy-win-exe-home-'));
      tempDirs.add(home);
      process.env.HAPPIER_HOME_DIR = home;

      const { managedBinaryInstallDir, getManagedBinaryDepStatus } = await import('./managedBinary');
      const legacyExePath = join(managedBinaryInstallDir(CODEX_ACP_INSTALLABLE_DESCRIPTOR), 'node_modules', '.bin', 'codex-acp.exe');
      await mkdir(dirname(legacyExePath), { recursive: true });
      await writeFile(legacyExePath, 'MZ', 'utf8');

      await expect(getManagedBinaryDepStatus(CODEX_ACP_INSTALLABLE_DESCRIPTOR)).resolves.toEqual(
        expect.objectContaining({
          installed: false,
          binPath: null,
        }),
      );
    } finally {
      if (previousManagedNodeBin === undefined) delete process.env.HAPPIER_MANAGED_NODE_BIN;
      else process.env.HAPPIER_MANAGED_NODE_BIN = previousManagedNodeBin;
      if (previousNodePath === undefined) delete process.env.HAPPIER_NODE_PATH;
      else process.env.HAPPIER_NODE_PATH = previousNodePath;
      if (previousJsRuntimePath === undefined) delete process.env.HAPPIER_JS_RUNTIME_PATH;
      else process.env.HAPPIER_JS_RUNTIME_PATH = previousJsRuntimePath;
    }
  });

  it('treats legacy npm-style managed installs as runnable when a managed JS runtime exists', async () => {
    const home = await mkdtemp(join(tmpdir(), 'happier-codex-acp-legacy-managed-node-home-'));
    tempDirs.add(home);
    process.env.HAPPIER_HOME_DIR = home;
    process.env.PATH = '';

    const managedNodePath = join(home, process.platform === 'win32' ? 'managed-node.cmd' : 'managed-node');
    await writeFile(managedNodePath, process.platform === 'win32' ? '@echo off\r\n' : '#!/bin/sh\nexit 0\n', {
      encoding: 'utf8',
      mode: 0o755,
    });
    if (process.platform !== 'win32') await chmod(managedNodePath, 0o755);
    process.env.HAPPIER_MANAGED_NODE_BIN = managedNodePath;

    const { managedBinaryInstallDir, getManagedBinaryDepStatus } = await import('./managedBinary');
    const legacyBinPath = join(
      managedBinaryInstallDir(CODEX_ACP_INSTALLABLE_DESCRIPTOR),
      'node_modules',
      '.bin',
      process.platform === 'win32' ? 'codex-acp.cmd' : 'codex-acp',
    );
    await mkdir(dirname(legacyBinPath), { recursive: true });
    await writeFile(legacyBinPath, process.platform === 'win32' ? '@echo off\r\n' : '#!/bin/sh\necho legacy\n', {
      encoding: 'utf8',
      mode: 0o755,
    });

    await expect(getManagedBinaryDepStatus(CODEX_ACP_INSTALLABLE_DESCRIPTOR)).resolves.toEqual(
      expect.objectContaining({
        installed: true,
        binPath: legacyBinPath,
      }),
    );
  });

  it('fails closed for legacy npm-style managed installs when the explicit JS runtime override is invalid', async () => {
    const home = await mkdtemp(join(tmpdir(), 'happier-codex-acp-legacy-invalid-runtime-home-'));
    tempDirs.add(home);
    process.env.HAPPIER_HOME_DIR = home;

    const pathDir = await mkdtemp(join(tmpdir(), 'happier-codex-acp-node-path-'));
    tempDirs.add(pathDir);
    const nodeOnPath = join(pathDir, process.platform === 'win32' ? 'node.exe' : 'node');
    await writeFile(nodeOnPath, process.platform === 'win32' ? '@echo off\r\n' : '#!/bin/sh\nexit 0\n', {
      encoding: 'utf8',
      mode: 0o755,
    });
    if (process.platform !== 'win32') await chmod(nodeOnPath, 0o755);
    process.env.PATH = pathDir;
    process.env.HAPPIER_MANAGED_NODE_BIN = join(home, 'missing-node-runtime');

    const { managedBinaryInstallDir, getManagedBinaryDepStatus } = await import('./managedBinary');
    const legacyBinPath = join(
      managedBinaryInstallDir(CODEX_ACP_INSTALLABLE_DESCRIPTOR),
      'node_modules',
      '.bin',
      process.platform === 'win32' ? 'codex-acp.cmd' : 'codex-acp',
    );
    await mkdir(dirname(legacyBinPath), { recursive: true });
    await writeFile(legacyBinPath, process.platform === 'win32' ? '@echo off\r\n' : '#!/bin/sh\necho legacy\n', {
      encoding: 'utf8',
      mode: 0o755,
    });

    await expect(getManagedBinaryDepStatus(CODEX_ACP_INSTALLABLE_DESCRIPTOR)).resolves.toEqual(
      expect.objectContaining({
        installed: false,
        binPath: null,
      }),
    );
  });

  it('includes the last background auto-update check timestamp in dep status', async () => {
    const home = await mkdtemp(join(tmpdir(), 'happier-codex-acp-update-state-home-'));
    tempDirs.add(home);
    process.env.HAPPIER_HOME_DIR = home;

    const {
      managedBinaryBinPath,
      managedBinaryInstallDir,
      getManagedBinaryDepStatus,
    } = await import('./managedBinary');
    const { writeRuntimeInstallableLastCheckAtMs } = await import('@/packagedRuntime/installables/updateState');

    const lastBackgroundUpdateCheckAtMs = 1_773_164_020_808;
    await mkdir(dirname(managedBinaryBinPath(CODEX_ACP_INSTALLABLE_DESCRIPTOR)), { recursive: true });
    await writeFile(managedBinaryBinPath(CODEX_ACP_INSTALLABLE_DESCRIPTOR), '#!/bin/sh\necho codex-acp\n', { encoding: 'utf8', mode: 0o755 });
    if (process.platform !== 'win32') await chmod(managedBinaryBinPath(CODEX_ACP_INSTALLABLE_DESCRIPTOR), 0o755);
    await writeFile(
      join(managedBinaryInstallDir(CODEX_ACP_INSTALLABLE_DESCRIPTOR), 'install-state.json'),
      JSON.stringify({ installedVersion: '0.9.5', lastInstallLogPath: '/tmp/codex-acp.log' }),
      'utf8',
    );
    await writeRuntimeInstallableLastCheckAtMs('codex-acp', lastBackgroundUpdateCheckAtMs);

    await expect(getManagedBinaryDepStatus(CODEX_ACP_INSTALLABLE_DESCRIPTOR)).resolves.toEqual(
      expect.objectContaining({
        installed: true,
        installedVersion: '0.9.5',
        lastBackgroundUpdateCheckAtMs,
      }),
    );
  });
});
