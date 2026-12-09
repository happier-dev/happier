import { appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BUILT_IN_INSTALLABLES_REGISTRY } from '@happier-dev/protocol/installables';
import { createInstallableCapability } from '@/capabilities/deps/installables';
import { getArchiveDownloadInstallableAdapter, getRuntimeInstallableAdapter } from '../registry';

const { configurationState, downloadMock, extractMock } = vi.hoisted(() => ({
  configurationState: { happyHomeDir: '' },
  downloadMock: vi.fn(),
  extractMock: vi.fn(),
}));

vi.mock('@/configuration', () => ({
  configuration: {
    get happyHomeDir() { return configurationState.happyHomeDir; },
    get logsDir() { return join(configurationState.happyHomeDir, 'logs'); },
  },
}));
vi.mock('@happier-dev/cli-common/agents', async (importOriginal) => ({
  ...await importOriginal<typeof import('@happier-dev/cli-common/agents')>(),
  downloadGitHubReleaseAsset: downloadMock,
}));
vi.mock('@happier-dev/release-runtime/archiveExtraction', async (importOriginal) => ({
  ...await importOriginal<typeof import('@happier-dev/release-runtime/archiveExtraction')>(),
  extractArchivePayloadToDirectory: extractMock,
}));

const version = '77.4.0';
const releaseBase = `https://github.com/vercel-labs/agent-desktop/releases/download/v${version}`;
const digest = `sha256:${'b'.repeat(64)}`;
const targets = [
  ['darwin', 'arm64', 'aarch64-apple-darwin'],
  ['darwin', 'x64', 'x86_64-apple-darwin'],
  ['linux', 'arm64', 'aarch64-unknown-linux-gnu'],
  ['linux', 'x64', 'x86_64-unknown-linux-gnu'],
  ['win32', 'arm64', 'aarch64-pc-windows-msvc'],
  ['win32', 'x64', 'x86_64-pc-windows-msvc'],
] as const;

beforeEach(async () => {
  vi.clearAllMocks();
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({
    tag_name: `v${version}`, prerelease: false, draft: false,
    assets: targets.map(([, , target]) => {
      const name = `agent-desktop-v${version}-${target}.tar.gz`;
      return { name, browser_download_url: `${releaseBase}/${name}`, digest };
    }),
  })));
  configurationState.happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-agent-desktop-test-'));
  downloadMock.mockImplementation(async (params: { destinationPath: string }) => {
    await writeFile(params.destinationPath, 'archive fixture');
  });
  // Download and archive extraction are external network/OS boundaries. Keep
  // the real registry, capability, installer, promotion and integrity readers.
  extractMock.mockImplementation(async (params: { extractDir: string }) => {
    await mkdir(params.extractDir, { recursive: true });
    for (const name of ['agent-desktop', 'agent-desktop.exe', 'agent-desktop-macos-helper', 'agent-desktop-linux-clipboard-owner', 'LICENSE']) {
      await writeFile(join(params.extractDir, name), `fixture ${name}`);
    }
  });
});

afterEach(async () => {
  vi.unstubAllGlobals();
  await rm(configurationState.happyHomeDir, { recursive: true, force: true });
});

describe('managed Agent Desktop', () => {
  it('shares the admitted capability install with native launch and rejects a modified executable', async () => {
    const contribution = BUILT_IN_INSTALLABLES_REGISTRY.descriptorsByKey['computer-agent-desktop'];
    expect(contribution).toBeDefined();
    if (!contribution) throw new Error('Agent Desktop contribution missing');
    expect(contribution?.descriptor.defaultPolicy).toEqual({ autoInstallWhenNeeded: false, autoUpdateMode: 'off' });
    expect(contribution?.descriptor.consent).toEqual({ install: 'required', update: 'required' });
    const runtime = await getRuntimeInstallableAdapter('computer-agent-desktop');
    const capability = createInstallableCapability(contribution.descriptor, runtime);
    const request = { id: 'dep.computer-agent-desktop' as const };
    await expect(capability?.detect({ request, context: { cliSnapshot: null } })).resolves.toMatchObject({ installed: false });
    expect(downloadMock).not.toHaveBeenCalled();

    await expect(capability?.invoke?.({ method: 'install' })).resolves.toEqual({ ok: true, result: { logPath: null } });
    const archive = getArchiveDownloadInstallableAdapter('computer-agent-desktop');
    expect(archive).not.toBeNull();
    const executableName = process.platform === 'win32' ? 'agent-desktop.exe' : 'agent-desktop';
    const current = join(configurationState.happyHomeDir, 'tools', 'computer-agent-desktop', 'current');
    const executable = join(current, executableName);
    await expect(archive?.resolveInstalledExecutable()).resolves.toBe(executable);
    await expect(runtime.resolveLaunchCommand?.()).resolves.toMatchObject({ ok: true, command: executable, args: [], source: 'managed' });
    await expect(capability?.detect({ request, context: { cliSnapshot: null } })).resolves.toMatchObject({ installed: true, installedVersion: version });
    await expect(readFile(join(current, 'agent-desktop-macos-helper'), 'utf8')).resolves.toBe('fixture agent-desktop-macos-helper');
    await expect(readFile(join(current, 'agent-desktop-linux-clipboard-owner'), 'utf8')).resolves.toBe('fixture agent-desktop-linux-clipboard-owner');
    await expect(readFile(join(current, 'LICENSE'), 'utf8')).resolves.toBe('fixture LICENSE');

    await appendFile(executable, 'modified');
    await expect(archive?.resolveInstalledExecutable()).resolves.toBeNull();
    await expect(runtime.resolveLaunchCommand?.()).resolves.toMatchObject({ ok: false });
    await expect(capability?.detect({ request, context: { cliSnapshot: null } })).resolves.toMatchObject({ installed: false });
  });

  it.each(targets)('installs the verified native %s/%s stable release', async (platform, arch, target) => {
    const adapter = getArchiveDownloadInstallableAdapter('computer-agent-desktop');
    expect(adapter).not.toBeNull();
    if (!adapter) throw new Error('Agent Desktop archive adapter missing');
    await expect(adapter.installOrUpgrade({ platform, arch })).resolves.toMatchObject({ ok: true, pinnedVersion: version, integrityDigest: digest });
    expect(downloadMock).toHaveBeenCalledWith(expect.objectContaining({
      url: `${releaseBase}/agent-desktop-v${version}-${target}.tar.gz`,
      digest,
    }));
    await expect(adapter.resolveInstalledExecutable({ platform, arch })).resolves.toBe(join(configurationState.happyHomeDir, 'tools', 'computer-agent-desktop', 'current', platform === 'win32' ? 'agent-desktop.exe' : 'agent-desktop'));
  });

  it('refuses unsupported hosts without downloading', async () => {
    const adapter = getArchiveDownloadInstallableAdapter('computer-agent-desktop');
    expect(adapter).not.toBeNull();
    await expect(adapter?.resolveInstalledExecutable({ platform: 'linux', arch: 'riscv64' })).resolves.toBeNull();
    await expect(adapter?.installOrUpgrade({ platform: 'linux', arch: 'riscv64' })).resolves.toMatchObject({ ok: false });
    expect(downloadMock).not.toHaveBeenCalled();
  });

  it('refuses a stable release without its required vendor checksum', async () => {
    const name = `agent-desktop-v${version}-x86_64-unknown-linux-gnu.tar.gz`;
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({
      tag_name: `v${version}`, prerelease: false, draft: false,
      assets: [{ name, browser_download_url: `${releaseBase}/${name}` }],
    })));
    const adapter = getArchiveDownloadInstallableAdapter('computer-agent-desktop');
    if (!adapter) throw new Error('Agent Desktop archive adapter missing');
    await expect(adapter.installOrUpgrade({ platform: 'linux', arch: 'x64' })).resolves.toMatchObject({
      ok: false, errorCode: 'verification-failed',
    });
    expect(downloadMock).not.toHaveBeenCalled();
  });
});
