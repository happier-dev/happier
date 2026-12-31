import { describe, expect, it, vi } from 'vitest';
import { spawnSync as spawnSyncProcess } from 'node:child_process';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { delimiter, dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fetchGitHubLatestRelease, fetchGitHubReleaseByTag } from '@happier-dev/release-runtime';
import { execFileWithDeadline } from '../process/index.js';
import { runLoggedAgentCommand } from './install/vendorRecipeInstall.js';

import {
  installAgentCli,
  installAgentCliForRuntime,
  planAgentCliInstallForRuntime,
  resolvePlatformFromNodePlatform,
} from './install.js';

// Existing install fixtures model process results; adapt that OS boundary to async execution.
function asyncInstallCommand(spawn: typeof spawnSyncProcess) {
  return async (command: string, args: readonly string[], options: import('../process/execFileWithDeadline.js').ExecFileWithDeadlineOptions) => {
    const result = spawn(command, [...args], { ...options, encoding: 'utf8' });
    if (result.error) throw result.error;
    if (result.status !== 0 || result.signal) {
      throw Object.assign(new Error(String(result.stderr)), result, { code: result.status, signal: result.signal ?? null });
    }
    return { stdout: result.stdout, stderr: result.stderr };
  };
}

function expectedOhMyPiReleaseAssetName(): string | null {
  if (process.platform === 'darwin' && process.arch === 'arm64') return 'omp-darwin-arm64';
  if (process.platform === 'darwin' && process.arch === 'x64') return 'omp-darwin-x64';
  if (process.platform === 'linux' && process.arch === 'arm64') return 'omp-linux-arm64';
  if (process.platform === 'linux' && process.arch === 'x64') return 'omp-linux-x64';
  if (process.platform === 'win32' && process.arch === 'x64') return 'omp-windows-x64.exe';
  return null;
}

function githubReleaseHttpFixture(release: Readonly<{ tag_name?: string; assets?: ReadonlyArray<Readonly<{
  name: string; browser_download_url: string; digest?: string;
}>> }>) {
  // Only the external HTTP response is synthetic; both release readers stay real.
  const fetchImpl: typeof fetch = async (input) => {
    const url = new URL(String(input));
    if (url.pathname.includes('/expanded_assets/')) {
      const prefix = url.pathname.replace('/expanded_assets/', '/download/');
      return new Response(`<ul>${(release.assets ?? []).map((asset) => `<li><a href="${prefix}/${asset.name}">${asset.name}</a>
        ${asset.digest ? `<clipboard-copy value="${asset.digest}"></clipboard-copy>` : ''}</li>`).join('')}</ul>`);
    }
    return new Response(JSON.stringify(release), { status: 200 });
  };
  return {
    fetchGitHubLatestRelease: (params: Parameters<typeof fetchGitHubLatestRelease>[0]) => fetchGitHubLatestRelease({ ...params, fetchImpl }),
    fetchGitHubReleaseByTag: (params: Parameters<typeof fetchGitHubReleaseByTag>[0]) => fetchGitHubReleaseByTag({ ...params, fetchImpl }),
  };
}

function expectedCodexReleaseAssetName(): string | null {
  if (process.platform === 'darwin' && process.arch === 'arm64') return 'codex-package-aarch64-apple-darwin.tar.gz';
  if (process.platform === 'darwin' && process.arch === 'x64') return 'codex-package-x86_64-apple-darwin.tar.gz';
  if (process.platform === 'linux' && process.arch === 'arm64') return 'codex-package-aarch64-unknown-linux-musl.tar.gz';
  if (process.platform === 'linux' && process.arch === 'x64') return 'codex-package-x86_64-unknown-linux-musl.tar.gz';
  if (process.platform === 'win32' && process.arch === 'arm64') return 'codex-package-aarch64-pc-windows-msvc.tar.gz';
  if (process.platform === 'win32' && process.arch === 'x64') return 'codex-package-x86_64-pc-windows-msvc.tar.gz';
  return null;
}

function expectedCodexArchiveEntries() {
  if (process.platform === 'win32') {
    return [
      { archivePath: 'bin/codex.exe', destinationPath: 'bin/codex.exe' },
      { archivePath: 'bin/codex-code-mode-host.exe', destinationPath: 'bin/codex-code-mode-host.exe' },
      {
        archivePath: 'codex-resources/codex-command-runner.exe',
        destinationPath: 'codex-resources/codex-command-runner.exe',
      },
      {
        archivePath: 'codex-resources/codex-windows-sandbox-setup.exe',
        destinationPath: 'codex-resources/codex-windows-sandbox-setup.exe',
      },
    ];
  }
  return [
    { archivePath: 'bin/codex', destinationPath: 'bin/codex' },
    { archivePath: 'bin/codex-code-mode-host', destinationPath: 'bin/codex-code-mode-host' },
    ...(process.platform === 'linux' ? [
      { archivePath: 'codex-resources/bwrap', destinationPath: 'codex-resources/bwrap' },
    ] : []),
  ];
}

async function materializeDeclaredArchiveEntries(params: Readonly<{
  outputDir?: string;
  archiveEntries?: ReadonlyArray<Readonly<{ archivePath: string; destinationPath: string }>>;
}>): Promise<void> {
  if (!params.outputDir || !params.archiveEntries) throw new Error('Expected a declared archive layout');
  for (const entry of params.archiveEntries) {
    const destinationPath = join(params.outputDir, ...entry.destinationPath.split('/'));
    await mkdir(dirname(destinationPath), { recursive: true });
    await writeFile(destinationPath, '#!/bin/sh\nexit 0\n', 'utf8');
  }
}

const originalPlatformDescriptor = Object.getOwnPropertyDescriptor(process, 'platform');
const originalArchDescriptor = Object.getOwnPropertyDescriptor(process, 'arch');

describe('installAgentCli vendor_recipe execution gating', () => {
  it.skipIf(process.platform === 'win32')('publishes managed Agent ancestors without exposing private install scratch or logs', async () => {
    const assetName = expectedCodexReleaseAssetName();
    const platform = resolvePlatformFromNodePlatform(process.platform);
    if (!assetName || !platform) throw new Error('Expected supported Codex platform');
    const homeDir = await mkdtemp(join(tmpdir(), 'happier-member-install-'));
    const installHome = join(homeDir, 'public-install');
    const providers = join(installHome, 'tools', 'providers');
    const installRoot = join(providers, 'codex');
    try {
      await mkdir(installRoot, { recursive: true, mode: 0o700 });
      const result = await installAgentCli({ agentId: 'codex', platform, skipIfInstalled: false,
        env: { ...process.env, HAPPIER_HOME_DIR: homeDir, HAPPIER_FIRST_PARTY_INSTALL_HOME: installHome, PATH: '' },
        deps: { ...githubReleaseHttpFixture({ assets: [{ name: assetName, browser_download_url: `https://example.test/${assetName}`, digest: `sha256:${'c'.repeat(64)}` }] }),
          downloadGitHubReleaseAsset: async params => { await writeFile(params.destinationPath, 'archive'); },
          extractGitHubReleaseAsset: async params => {
            await materializeDeclaredArchiveEntries(params);
            if (!params.outputPath) throw new Error('Expected native executable');
            await chmod(params.outputPath, 0o700);
          } },
      });
      expect(result.ok, result.ok ? undefined : result.errorMessage).toBe(true);
      for (const path of [providers, installRoot, join(installRoot, 'current'), join(installRoot, 'current', 'bin')]) {
        expect((await stat(path)).mode & 0o777).toBe(0o755);
      }
      expect((await stat(join(installRoot, 'current', 'bin', 'codex'))).mode & 0o777).toBe(0o755);
      expect((await stat(join(installRoot, '.tmp'))).mode & 0o777).toBe(0o700);
      expect((await stat(homeDir)).mode & 0o777).toBe(0o700);
      if (result.ok && result.logPath) expect((await stat(result.logPath)).mode & 0o777).toBe(0o600);
    } finally { await rm(homeDir, { recursive: true, force: true }); }
  });
  it.skipIf(process.platform === 'win32')('preserves a Windows Path-only environment when executing a vendor recipe', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'happier-vendor-windows-path-'));
    if (!originalPlatformDescriptor) throw new Error('Expected configurable platform');
    const previousPath = process.env.PATH;
    try {
      // Harmless OS executables keep install planning, Windows invocation and
      // process capture real without running a vendor installer.
      await writeFile(join(homeDir, 'powershell.exe'), '#!/bin/sh\nif [ -z "$PATH" ]; then printf empty-path-shadow >&2; exit 42; fi\nprintf vendor-process-started\n', 'utf8');
      await chmod(join(homeDir, 'powershell.exe'), 0o755);
      delete process.env.PATH;
      Object.defineProperty(process, 'platform', { ...originalPlatformDescriptor, value: 'win32' });
      let capturedStdout = '';
      const result = await runLoggedAgentCommand({
        runtimeSpec: {
          id: 'path-fixture', title: 'Path fixture', binaryName: 'missing-agent',
          sourcePreferenceDefault: 'system-first', acceptsJavaScriptFileOverride: false,
          managedInstall: null, manualInstallKind: 'vendor_recipe',
          manualInstallRecipes: { win32: [{ cmd: 'powershell.exe', args: [] }] },
        },
        command: { cmd: join(homeDir, 'powershell.exe'), args: [] },
        env: { Path: homeDir, HAPPIER_HOME_DIR: homeDir },
        logPath: join(homeDir, 'install.log'), vendorScratchDir: null,
        runCommand: execFileWithDeadline,
        appendCommandLog: (_path, _cmd, _args, stdout) => { capturedStdout = stdout; },
        appendLogLine: () => {},
      });
      expect(result.ok, result.ok ? undefined : result.errorMessage).toBe(true);
      expect(capturedStdout).toBe('vendor-process-started');
    } finally {
      Object.defineProperty(process, 'platform', originalPlatformDescriptor);
      if (previousPath === undefined) delete process.env.PATH;
      else process.env.PATH = previousPath;
      await rm(homeDir, { recursive: true, force: true });
    }
  });

  it('selects the declared PowerShell recipe for the injected Windows platform', () => {
    const result = planAgentCliInstallForRuntime({
      runtimeSpec: {
        id: 'fixture', title: 'Fixture', binaryName: 'fixture', sourcePreferenceDefault: 'system-first',
        acceptsJavaScriptFileOverride: false, managedInstall: null,
        manualInstallKind: 'vendor_recipe',
        manualInstallRecipes: {
          linux: [{ cmd: 'sh', args: ['linux-install'] }],
          win32: [{ cmd: 'powershell.exe', args: ['-NoProfile', '-Command', 'windows-install'] }],
        },
      },
      platform: 'win32',
    });
    expect(result.ok && result.plan.commands).toEqual([{
      cmd: 'powershell.exe', args: ['-NoProfile', '-Command', 'windows-install'], requiresAdmin: false, note: null,
    }]);
  });

  it('uses install guide URLs as install-plan documentation when docsUrl is absent', () => {
    const res = planAgentCliInstallForRuntime({
      runtimeSpec: {
        id: 'guide-only-agent',
        title: 'Guide Only Agent',
        binaryName: 'guide-only',
        docsUrl: null,
        installGuideUrl: 'https://example.test/install-guide',
        sourcePreferenceDefault: 'system-first',
        managedInstall: null,
        manualInstallKind: 'vendor_recipe',
        acceptsJavaScriptFileOverride: false,
        manualInstallRecipes: {
          linux: [{ cmd: 'bash', args: ['-lc', 'install guide-only'], requiresAdmin: false }],
        },
      },
      platform: 'linux',
    });

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.plan.docsUrl).toBe('https://example.test/install-guide');
  });

  it('denies vendor_recipe execution by default (but still returns the plan)', async () => {
    const logDir = await mkdtemp(join(tmpdir(), 'happier-cli-common-install-gating-log-'));
    try {
      const platform = resolvePlatformFromNodePlatform(process.platform);
      expect(platform).not.toBeNull();
      if (!platform) return;

      const res = await installAgentCli({
        agentId: 'claude',
        platform,
        logDir,
        // Avoid accidentally running real commands in the pre-gating implementation.
        env: { ...process.env, PATH: '' },
        skipIfInstalled: false,
      });

      expect(res.ok).toBe(false);
      if (res.ok) return;

      expect(res.errorCode).toBe('vendor-recipe-disallowed');
      expect(res.plan?.installMode).toBe('vendor_recipe');
      expect(res.logPath).toBeNull();
      expect(res.errorMessage).toContain('allowVendorRecipeExecution');
    } finally {
      await rm(logDir, { recursive: true, force: true });
    }
  });

  it('fails an explicit update truthfully when the Agent has no managed updater', async () => {
    const platform = resolvePlatformFromNodePlatform(process.platform);
    expect(platform).not.toBeNull();
    if (!platform) return;

    const res = await installAgentCli({
      agentId: 'claude',
      platform,
      intent: 'update',
      dryRun: true,
      env: { ...process.env, PATH: '' },
    });

    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.errorCode).toBe('update-not-available');
    expect(res.plan?.installMode).toBe('vendor_recipe');
  });

  it('uses the injected process boundary for managed_package installs (no real processes in tests)', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'happier-cli-common-install-gating-home-'));
    const logDir = await mkdtemp(join(tmpdir(), 'happier-cli-common-install-gating-log-'));
    try {
      const platform = resolvePlatformFromNodePlatform(process.platform);
      expect(platform).not.toBeNull();
      if (!platform) return;

      type SpawnSyncFn = typeof import('node:child_process').spawnSync;
      type SpawnSyncMockFn = (
        command: string,
        args?: ReadonlyArray<string>,
        options?: import('node:child_process').SpawnSyncOptions,
      ) => import('node:child_process').SpawnSyncReturns<Buffer>;
      const spawnSyncMock = vi
        .fn<SpawnSyncMockFn>(() => ({
          pid: 0,
          output: [null, Buffer.alloc(0), Buffer.alloc(0)],
          status: 0,
          signal: null,
          stdout: Buffer.alloc(0),
          stderr: Buffer.alloc(0),
        }))
        .mockName('spawnSync');

      const res = await installAgentCli({
        agentId: 'gemini',
        platform,
        logDir,
        env: {
          ...process.env,
          HAPPIER_HOME_DIR: homeDir,
          PATH: '',
        },
        skipIfInstalled: false,
        deps: {
          ensureManagedPnpmCommand: async () => 'pnpm-does-not-exist',
          ensureManagedJavaScriptRuntimeCommand: async () => '/nonexistent/node',
          // Intentionally inject the process boundary so tests never spawn real processes.
          execFileWithDeadline: asyncInstallCommand(spawnSyncMock as unknown as SpawnSyncFn),
        },
      });

      expect(res.ok).toBe(true);
      if (!res.ok) return;
      expect(res.plan.installMode).toBe('managed_package');
      expect(spawnSyncMock).toHaveBeenCalled();
    } finally {
      await rm(homeDir, { recursive: true, force: true });
      await rm(logDir, { recursive: true, force: true });
    }
  });

  it('installs Windows OpenCode through managed pnpm instead of system npm', async () => {
    if (!originalPlatformDescriptor || !originalArchDescriptor) {
      throw new Error('Expected process.platform to be configurable for this test');
    }
    // Simulate only the genuine Windows OS-command boundary on a POSIX worker;
    // protected-temp admission and ACL validation remain real.
    const originalSystemRoot = process.env.SystemRoot;
    const sid = 'S-1-5-21-100-200-300-400';
    const windowsCommands = process.platform === 'win32' ? null : vi.spyOn(childProcess, 'spawnSync').mockImplementation((command) => {
      const stdout = String(command).endsWith('whoami.exe') ? `"fixture","${sid}"`
        : JSON.stringify({ ownerSid: sid, protected: true, reparsePoint: false,
          rules: [{ sid, type: 'Allow', inherited: false, rights: 'FullControl', appliesTo: 'ContainerInherit, ObjectInherit/None' },
            { sid: 'S-1-5-18', type: 'Allow', inherited: false, rights: 'FullControl', appliesTo: 'ContainerInherit, ObjectInherit/None' }] });
      return { pid: 0, status: 0, signal: null, stdout: Buffer.from(stdout), stderr: Buffer.alloc(0),
        output: [null, Buffer.from(stdout), Buffer.alloc(0)] };
    });
    if (windowsCommands) {
      process.env.SystemRoot = 'C:\\WINDOWS';
      syncBuiltinESMExports();
    }
    Object.defineProperty(process, 'platform', { ...originalPlatformDescriptor, value: 'win32' });
    Object.defineProperty(process, 'arch', { ...originalArchDescriptor, value: 'x64' });

    const homeDir = await mkdtemp(join(tmpdir(), 'happier-cli-common-install-opencode-home-'));
    const logDir = await mkdtemp(join(tmpdir(), 'happier-cli-common-install-opencode-log-'));
    try {
      const runtimeDir = join(homeDir, 'managed-runtime');
      const runtimeCommand = join(runtimeDir, 'node.exe');
      const runCommand = vi.fn<typeof execFileWithDeadline>(async (_command, args, options) => {
        const commandLine = args.join(' ');
        if (!commandLine.includes('@opencode/cli') || !commandLine.includes('--allow-build=@opencode/cli') || !commandLine.includes('--ignore-scripts=false')) {
          throw new Error('OpenCode vendor build was not approved');
        }
        if (typeof options.cwd !== 'string') throw new Error('Expected managed workspace');
        const binDir = join(options.cwd, 'node_modules', '.bin');
        await mkdir(binDir, { recursive: true });
        await writeFile(join(binDir, 'opencode.cmd'), '@echo 2.2.5\r\n');
        return { stdout: '', stderr: '' };
      });
      const result = await installAgentCli({
        agentId: 'opencode', platform: 'win32', logDir, skipIfInstalled: false,
        // A copied Windows environment keeps the system's own spelling `Path`.
        env: { ...Object.fromEntries(Object.entries(process.env).filter(([name]) => name.toUpperCase() !== 'PATH')),
          HAPPIER_HOME_DIR: homeDir, Path: 'C:\\WINDOWS\\system32', PATHEXT: '.EXE;.CMD;.BAT;.COM', COMSPEC: 'C:\\WINDOWS\\system32\\cmd.exe' },
        deps: { ensureManagedPnpmCommand: async () => 'C:\\happier\\managed\\pnpm.cmd',
          ensureManagedJavaScriptRuntimeCommand: async () => runtimeCommand, execFileWithDeadline: runCommand },
      });
      expect(result.ok, JSON.stringify(result)).toBe(true);
      if (!result.ok) return;
      expect(result.plan.managedInstall).toEqual({ kind: 'managed_package', packageName: '@opencode/cli', binaryName: 'opencode', allowBuild: true });
      const firstCall = runCommand.mock.calls[0];
      expect(firstCall?.[0]).toBe('C:\\WINDOWS\\system32\\cmd.exe');
      expect(firstCall?.[1].join(' ')).toContain('pnpm.cmd');
      expect(Object.entries(firstCall?.[2].env ?? {}).filter(([name]) => name.toUpperCase() === 'PATH'))
        .toEqual([['PATH', [runtimeDir, 'C:\\WINDOWS\\system32'].join(delimiter)]]);
      expect(await readFile(join(homeDir, 'tools', 'providers', 'opencode', 'current', 'workspace', 'node_modules', '.bin', 'opencode.cmd'), 'utf8')).toContain('2.2.5');
    } finally {
      Object.defineProperty(process, 'platform', originalPlatformDescriptor);
      Object.defineProperty(process, 'arch', originalArchDescriptor);
      windowsCommands?.mockRestore();
      syncBuiltinESMExports();
      if (originalSystemRoot === undefined) delete process.env.SystemRoot;
      else process.env.SystemRoot = originalSystemRoot;
      await rm(homeDir, { recursive: true, force: true });
      await rm(logDir, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform === 'win32').each(['linux', 'darwin'] as const)('installs OpenCode 2 with only its vendor build approved on %s', async (platform) => {
    if (!originalPlatformDescriptor) throw new Error('Expected configurable platform');
    const homeDir = await mkdtemp(join(tmpdir(), 'happier-install-opencode-'));
    Object.defineProperty(process, 'platform', { ...originalPlatformDescriptor, value: platform });
    try {
      // Only the package-manager OS process is synthetic; installation and promotion stay real.
      const runCommand = vi.fn<typeof execFileWithDeadline>(async (_command, args, options) => {
        if (!args.includes('@opencode/cli@latest') || !args.includes('--allow-build=@opencode/cli') || !args.includes('--ignore-scripts=false')) {
          throw Object.assign(new Error('OpenCode 2 postinstall was not approved'), { code: 1, stderr: 'OpenCode 2 postinstall was not approved' });
        }
        if (typeof options.cwd !== 'string') throw new Error('Expected managed workspace');
        const binDir = join(options.cwd, 'node_modules', '.bin');
        await mkdir(binDir, { recursive: true });
        await writeFile(join(binDir, 'opencode'), '#!/bin/sh\necho 2.2.5\n', { mode: 0o755 });
        return { stdout: '', stderr: '' };
      });
      const input = {
        agentId: 'opencode' as const, platform, skipIfInstalled: false,
        env: { ...process.env, HAPPIER_HOME_DIR: homeDir, PATH: '' }, logDir: homeDir,
        deps: { ensureManagedPnpmCommand: async () => '/managed/pnpm',
          ensureManagedJavaScriptRuntimeCommand: async () => '/managed/node/bin/node', execFileWithDeadline: runCommand },
      };
      const result = await installAgentCli(input);
      expect(result.ok, JSON.stringify(result)).toBe(true);
      if (!result.ok) return;
      expect(result.plan.managedInstall).toEqual({ kind: 'managed_package', packageName: '@opencode/cli', binaryName: 'opencode', allowBuild: true });
      const launcherPath = join(homeDir, 'tools', 'providers', 'opencode', 'current', 'bin', 'opencode');
      const launcher = await readFile(launcherPath, 'utf8');
      const launched = spawnSyncProcess(launcherPath, ['--version'], { encoding: 'utf8', env: { PATH: '/usr/bin:/bin' } });
      expect(launched.status).toBe(0);
      expect(launched.stdout.trim()).toBe('2.2.5');
      runCommand.mockRejectedValueOnce(Object.assign(new Error('vendor build failed'), { code: 1, stderr: 'vendor build failed' }));
      const failed = await installAgentCli(input);
      expect(failed).toMatchObject({ ok: false, errorCode: 'command-failed' });
      expect(await readFile(launcherPath, 'utf8')).toBe(launcher);
      expect(await readFile(failed.logPath!, 'utf8')).toContain('vendor build failed');
    } finally {
      Object.defineProperty(process, 'platform', originalPlatformDescriptor);
      await rm(homeDir, { recursive: true, force: true });
    }
  });

  it('runs managed package installs from the generated workspace and launches the installed binary from the caller cwd', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'happier-cli-common-install-managed-isolated-home-'));
    const logDir = await mkdtemp(join(tmpdir(), 'happier-cli-common-install-managed-isolated-log-'));
    const callerRepoDir = await mkdtemp(join(tmpdir(), 'happier-cli-common-install-managed-caller-repo-'));
    try {
      const platform = resolvePlatformFromNodePlatform(process.platform);
      expect(platform).not.toBeNull();
      if (!platform) return;

      await writeFile(
        join(callerRepoDir, 'package.json'),
        JSON.stringify({ private: true, packageManager: 'yarn@4.0.0' }, null, 2),
        'utf8',
      );

      type SpawnSyncFn = typeof import('node:child_process').spawnSync;
      type SpawnSyncMockFn = (
        command: string,
        args?: ReadonlyArray<string>,
        options?: import('node:child_process').SpawnSyncOptions,
      ) => import('node:child_process').SpawnSyncReturns<Buffer>;
      const spawnSyncMock = vi
        .fn<SpawnSyncMockFn>(() => ({
          pid: 0,
          output: [null, Buffer.alloc(0), Buffer.alloc(0)],
          status: 0,
          signal: null,
          stdout: Buffer.alloc(0),
          stderr: Buffer.alloc(0),
        }))
        .mockName('spawnSync');

      const res = await installAgentCli({
        agentId: 'gemini',
        platform,
        logDir,
        env: {
          ...process.env,
          HAPPIER_HOME_DIR: homeDir,
          INIT_CWD: callerRepoDir,
          PWD: callerRepoDir,
          npm_execpath: join(callerRepoDir, '.yarn', 'releases', 'yarn.cjs'),
          npm_config_user_agent: 'yarn/4.0.0 npm/? node/?',
          PATH: '',
        },
        skipIfInstalled: false,
        deps: {
          ensureManagedPnpmCommand: async () => 'pnpm-does-not-exist',
          ensureManagedJavaScriptRuntimeCommand: async () => '/nonexistent/node',
          execFileWithDeadline: asyncInstallCommand(spawnSyncMock as unknown as SpawnSyncFn),
        },
      });

      expect(res.ok).toBe(true);
      const firstCall = spawnSyncMock.mock.calls[0];
      expect(firstCall).toBeDefined();
      const args = firstCall?.[1] ?? [];
      const workspaceDir = args[args.indexOf('--dir') + 1];
      expect(typeof workspaceDir).toBe('string');
      expect(args).toContain('@google/gemini-cli@latest');
      expect(args).toContain('--save-exact');
      expect(args).toContain('--config.minimum-release-age-exclude=@google/gemini-cli');
      expect(args).toContain('--ignore-scripts');
      expect(firstCall?.[2]?.cwd).toBe(workspaceDir);
      expect(firstCall?.[2]?.env?.INIT_CWD).toBeUndefined();
      expect(firstCall?.[2]?.env?.PWD).toBe(workspaceDir);
      expect(firstCall?.[2]?.env?.npm_execpath).toBeUndefined();
      expect(firstCall?.[2]?.env?.npm_config_user_agent).toBeUndefined();

      const launcherPath = join(homeDir, 'tools', 'providers', 'gemini', 'current', 'bin', process.platform === 'win32' ? 'gemini.cmd' : 'gemini');
      const launcher = await readFile(launcherPath, 'utf8');
      const currentWorkspaceDir = join(homeDir, 'tools', 'providers', 'gemini', 'current', 'workspace');
      const managedBinDir = join(currentWorkspaceDir, 'node_modules', '.bin');
      if (process.platform === 'win32') {
        expect(launcher).not.toContain('pushd');
        expect(launcher).not.toContain('pnpm-does-not-exist');
        expect(launcher).toContain(`"${join(managedBinDir, 'gemini.cmd')}" %*`);
      } else {
        expect(launcher).not.toContain('cd ');
        expect(launcher).not.toContain('pnpm-does-not-exist');
        await mkdir(managedBinDir, { recursive: true });
        const recordPath = join(homeDir, 'launcher-record.json');
        await writeFile(
          join(managedBinDir, 'gemini'),
          `#!/bin/sh\n"${process.execPath}" - "$@" <<'NODE'\nconst fs = require('fs');\nfs.writeFileSync(process.env.HAPPIER_TEST_LAUNCHER_RECORD, JSON.stringify({ cwd: process.cwd(), pwd: process.env.PWD ?? null, args: process.argv.slice(2) }));\nNODE\n`,
          'utf8',
        );
        await chmod(join(managedBinDir, 'gemini'), 0o755);

        const launchResult = spawnSyncProcess(launcherPath, ['--flag', 'value'], {
          cwd: callerRepoDir,
          encoding: 'utf8',
          env: {
            ...process.env,
            HAPPIER_TEST_LAUNCHER_RECORD: recordPath,
            PATH: process.env.PATH ?? '',
          },
        });
        expect(launchResult.status).toBe(0);
        const launchRecord = JSON.parse(await readFile(recordPath, 'utf8')) as {
          cwd: string;
          pwd: string | null;
          args: string[];
        };
        expect(await realpath(launchRecord.cwd)).toBe(await realpath(callerRepoDir));
        expect(launchRecord.pwd).not.toBe(currentWorkspaceDir);
        expect(launchRecord.args).toEqual(['--flag', 'value']);
      }
    } finally {
      await rm(homeDir, { recursive: true, force: true });
      await rm(logDir, { recursive: true, force: true });
      await rm(callerRepoDir, { recursive: true, force: true });
    }
  });

  it('treats a runnable system command as already installed for system-first managed agents', async () => {
    if (process.platform === 'win32') return;
    const homeDir = await mkdtemp(join(tmpdir(), 'happier-cli-common-install-system-home-'));
    const binDir = await mkdtemp(join(tmpdir(), 'happier-cli-common-install-system-bin-'));
    try {
      const platform = resolvePlatformFromNodePlatform(process.platform);
      expect(platform).not.toBeNull();
      if (!platform) return;

      const ompPath = join(binDir, 'omp');
      await writeFile(ompPath, '#!/bin/sh\nexit 0\n', 'utf8');
      await chmod(ompPath, 0o755);

      const res = await installAgentCli({
        agentId: 'ohMyPi',
        platform,
        dryRun: true,
        env: {
          ...process.env,
          HAPPIER_HOME_DIR: homeDir,
          PATH: binDir,
        },
      });

      expect(res.ok).toBe(true);
      if (!res.ok) return;
      expect(res.plan.installMode).toBe('github_release_binary');
      expect(res.alreadyInstalled).toBe(true);
    } finally {
      await rm(homeDir, { recursive: true, force: true });
      await rm(binDir, { recursive: true, force: true });
    }
  });

  it('does not treat a system install as already installed under the managed_only source policy', async () => {
    if (process.platform === 'win32') return;
    const homeDir = await mkdtemp(join(tmpdir(), 'happier-cli-common-install-managed-only-home-'));
    const binDir = await mkdtemp(join(tmpdir(), 'happier-cli-common-install-managed-only-bin-'));
    try {
      const platform = resolvePlatformFromNodePlatform(process.platform);
      expect(platform).not.toBeNull();
      if (!platform) return;

      const ompPath = join(binDir, 'omp');
      await writeFile(ompPath, '#!/bin/sh\nexit 0\n', 'utf8');
      await chmod(ompPath, 0o755);

      const res = await installAgentCli({
        agentId: 'ohMyPi',
        platform,
        dryRun: true,
        sourcePolicy: 'managed_only',
        env: {
          ...process.env,
          HAPPIER_HOME_DIR: homeDir,
          PATH: binDir,
          HAPPIER_OHMYPI_PATH: ompPath,
        },
      });

      expect(res.ok).toBe(true);
      if (!res.ok) return;
      expect(res.alreadyInstalled).toBe(false);
    } finally {
      await rm(homeDir, { recursive: true, force: true });
      await rm(binDir, { recursive: true, force: true });
    }
  });

  it('refuses vendor-recipe execution under the managed_only source policy even when explicitly allowed', async () => {
    const logDir = await mkdtemp(join(tmpdir(), 'happier-cli-common-install-managed-only-vendor-log-'));
    try {
      const platform = resolvePlatformFromNodePlatform(process.platform);
      expect(platform).not.toBeNull();
      if (!platform) return;

      const res = await installAgentCli({
        agentId: 'claude',
        platform,
        logDir,
        env: { ...process.env, PATH: '' },
        skipIfInstalled: false,
        sourcePolicy: 'managed_only',
        allowVendorRecipeExecution: true,
      });

      expect(res.ok).toBe(false);
      if (res.ok) return;
      expect(res.errorCode).toBe('vendor-recipe-disallowed');
      expect(res.plan?.installMode).toBe('vendor_recipe');
    } finally {
      await rm(logDir, { recursive: true, force: true });
    }
  });

  it('does not treat a vendor-recipe system install as already installed under the managed_only source policy', async () => {
    if (process.platform === 'win32') return;
    const binDir = await mkdtemp(join(tmpdir(), 'happier-cli-common-install-managed-only-vendor-bin-'));
    try {
      const platform = resolvePlatformFromNodePlatform(process.platform);
      expect(platform).not.toBeNull();
      if (!platform) return;

      const claudePath = join(binDir, 'claude');
      await writeFile(claudePath, '#!/bin/sh\nexit 0\n', 'utf8');
      await chmod(claudePath, 0o755);

      const res = await installAgentCliForRuntime({
        runtimeSpec: {
          id: 'claude',
          title: 'Claude Code',
          binaryName: 'claude',
          sourcePreferenceDefault: 'system-first',
          managedInstall: null,
          manualInstallKind: 'vendor_recipe',
          manualInstallRecipes: {
            darwin: [{ cmd: 'sh', args: ['-c', 'exit 0'] }],
            linux: [{ cmd: 'sh', args: ['-c', 'exit 0'] }],
            win32: [{ cmd: 'sh', args: ['-c', 'exit 0'] }],
          },
          acceptsJavaScriptFileOverride: false,
        },
        platform,
        sourcePolicy: 'managed_only',
        env: { ...process.env, PATH: binDir },
      });

      expect(res.ok).toBe(false);
      if (res.ok) return;
      expect(res.errorCode).toBe('vendor-recipe-disallowed');
    } finally {
      await rm(binDir, { recursive: true, force: true });
    }
  });

  it('does not treat a system-first Codex runtime as already installed for an explicit managed update', async () => {
    if (process.platform === 'win32') return;
    const homeDir = await mkdtemp(join(tmpdir(), 'happier-cli-common-update-system-home-'));
    const binDir = await mkdtemp(join(tmpdir(), 'happier-cli-common-update-system-bin-'));
    try {
      const platform = resolvePlatformFromNodePlatform(process.platform);
      expect(platform).not.toBeNull();
      if (!platform) return;

      const codexPath = join(binDir, 'codex');
      await writeFile(codexPath, '#!/bin/sh\nexit 0\n', 'utf8');
      await chmod(codexPath, 0o755);

      const res = await installAgentCli({
        agentId: 'codex',
        platform,
        intent: 'update',
        dryRun: true,
        env: {
          ...process.env,
          HAPPIER_HOME_DIR: homeDir,
          PATH: binDir,
        },
      });

      expect(res.ok).toBe(true);
      if (!res.ok) return;
      expect(res.plan.installMode).toBe('github_release_binary');
      expect(res.alreadyInstalled).toBe(false);
    } finally {
      await rm(homeDir, { recursive: true, force: true });
      await rm(binDir, { recursive: true, force: true });
    }
  });

  it('installs an absent GitHub-release managed agent through the generic release asset path', async () => {
    const expectedAssetName = expectedOhMyPiReleaseAssetName();
    if (!expectedAssetName) return;

    const homeDir = await mkdtemp(join(tmpdir(), 'happier-cli-common-install-github-binary-home-'));
    const logDir = await mkdtemp(join(tmpdir(), 'happier-cli-common-install-github-binary-log-'));
    const downloadCalls: Array<Readonly<{ url: string; destinationPath: string; digest?: unknown }>> = [];
    try {
      const platform = resolvePlatformFromNodePlatform(process.platform);
      expect(platform).not.toBeNull();
      if (!platform) return;

      const res = await installAgentCli({
        agentId: 'ohMyPi',
        platform,
        logDir,
        env: {
          ...process.env,
          HAPPIER_HOME_DIR: homeDir,
          PATH: '',
        },
        skipIfInstalled: false,
        deps: {
          ...githubReleaseHttpFixture({
            tag_name: 'v16.1.5',
            assets: [
              {
                name: expectedAssetName,
                browser_download_url: `https://example.test/${expectedAssetName}`,
                digest: `sha256:${'a'.repeat(64)}`,
              },
            ],
          }),
          downloadGitHubReleaseAsset: async (params) => {
            downloadCalls.push({
              url: params.url,
              destinationPath: params.destinationPath,
              digest: params.digest,
            });
            await writeFile(params.destinationPath, '#!/bin/sh\nexit 0\n', 'utf8');
          },
        },
      });

      expect(res.ok).toBe(true);
      if (!res.ok) return;
      expect(res.plan.installMode).toBe('github_release_binary');
      expect(res.alreadyInstalled).toBe(false);
      expect(downloadCalls).toHaveLength(1);
      expect(downloadCalls[0]?.url).toBe(`https://example.test/${expectedAssetName}`);
      expect(downloadCalls[0]?.destinationPath).toContain(expectedAssetName);
      expect(downloadCalls[0]?.digest).toBe(`sha256:${'a'.repeat(64)}`);
      const installedPath = join(
        homeDir,
        'tools',
        'providers',
        'ohMyPi',
        'current',
        'bin',
        process.platform === 'win32' ? 'omp.exe' : 'omp',
      );
      await expect(readFile(installedPath, 'utf8')).resolves.toBe('#!/bin/sh\nexit 0\n');
    } finally {
      await rm(homeDir, { recursive: true, force: true });
      await rm(logDir, { recursive: true, force: true });
    }
  });

  it('preserves Codex archive asset selection through the generic GitHub-release path', async () => {
    // The digest-verified rust-v0.175.0 Windows x64 package uses 566,964,961
    // expanded bytes. It needs a per-file override and the shared total budget.
    const observedCodexWindowsExecutableBytes = 378_520_880;
    const expectedAssetName = expectedCodexReleaseAssetName();
    if (!expectedAssetName) return;

    const homeDir = await mkdtemp(join(tmpdir(), 'happier-cli-common-install-codex-github-binary-home-'));
    const logDir = await mkdtemp(join(tmpdir(), 'happier-cli-common-install-codex-github-binary-log-'));
    const downloadCalls: Array<Readonly<{ url: string; destinationPath: string; digest?: unknown }>> = [];
    const extractCalls: Array<Readonly<{
      archiveName: string;
      outputPath: string;
      outputDir?: string;
      archiveEntries?: ReadonlyArray<Readonly<{ archivePath: string; destinationPath: string }>>;
      archiveExtractionLimits?: Readonly<{
        maxFileBytes: number;
        maxExpandedBytes?: number;
      }>;
    }>> = [];
    try {
      const platform = resolvePlatformFromNodePlatform(process.platform);
      expect(platform).not.toBeNull();
      if (!platform) return;

      const res = await installAgentCli({
        agentId: 'codex',
        platform,
        logDir,
        env: {
          ...process.env,
          HAPPIER_HOME_DIR: homeDir,
          PATH: '',
        },
        skipIfInstalled: false,
        deps: {
          ...githubReleaseHttpFixture({
            tag_name: 'rust-v0.175.0',
            assets: [
              {
                name: expectedAssetName,
                browser_download_url: `https://example.test/${expectedAssetName}`,
                digest: `sha256:${'c'.repeat(64)}`,
              },
            ],
          }),
          downloadGitHubReleaseAsset: async (params) => {
            downloadCalls.push({
              url: params.url,
              destinationPath: params.destinationPath,
              digest: params.digest,
            });
            await writeFile(params.destinationPath, 'archive-bytes', 'utf8');
          },
          extractGitHubReleaseAsset: async (params) => {
            extractCalls.push({
              archiveName: params.archiveName,
              outputPath: params.outputPath,
              outputDir: params.outputDir,
              archiveEntries: params.archiveEntries,
              archiveExtractionLimits: params.archiveExtractionLimits,
            });
            await materializeDeclaredArchiveEntries(params);
          },
        },
      });

      expect(res.ok).toBe(true);
      if (!res.ok) return;
      expect(res.plan.installMode).toBe('github_release_binary');
      expect(downloadCalls).toHaveLength(1);
      expect(downloadCalls[0]?.url).toBe(`https://example.test/${expectedAssetName}`);
      expect(downloadCalls[0]?.destinationPath).toContain(expectedAssetName);
      expect(downloadCalls[0]?.digest).toBe(`sha256:${'c'.repeat(64)}`);
      expect(await readFile(res.logPath!, 'utf8')).toContain('# selected release: rust-v0.175.0');
      expect(extractCalls[0]?.archiveExtractionLimits?.maxFileBytes).toBeGreaterThanOrEqual(observedCodexWindowsExecutableBytes);
      expect(extractCalls).toHaveLength(1);
      const extractCall = extractCalls[0];
      expect(extractCall).toMatchObject({
        archiveName: expectedAssetName,
        archiveEntries: expectedCodexArchiveEntries(),
        archiveExtractionLimits: {
          maxFileBytes: 384 * 1024 * 1024,
        },
      });
      expect(extractCall?.archiveExtractionLimits).not.toHaveProperty('maxExpandedBytes');
      expect(extractCall?.outputDir).toContain(join('tools', 'providers', 'codex', '.tmp'));
      expect(extractCall?.outputDir).toMatch(/[/\\]candidate$/);
      expect(extractCall?.outputPath).toBe(join(
        extractCall?.outputDir ?? '',
        'bin',
        process.platform === 'win32' ? 'codex.exe' : 'codex',
      ));
      const installedPath = join(
        homeDir,
        'tools',
        'providers',
        'codex',
        'current',
        'bin',
        process.platform === 'win32' ? 'codex.exe' : 'codex',
      );
      await expect(readFile(installedPath, 'utf8')).resolves.toBe('#!/bin/sh\nexit 0\n');
    } finally {
      await rm(homeDir, { recursive: true, force: true });
      await rm(logDir, { recursive: true, force: true });
    }
  });

  it.each([
    ['system runtime with no managed install', true],
    ['current managed runtime', false],
  ] as const)('updates Codex instead of returning a successful no-op for %s', async (_caseName, useSystemRuntime) => {
    const expectedAssetName = expectedCodexReleaseAssetName();
    if (!expectedAssetName || process.platform === 'win32') return;

    const homeDir = await mkdtemp(join(tmpdir(), 'happier-cli-common-update-codex-home-'));
    const logDir = await mkdtemp(join(tmpdir(), 'happier-cli-common-update-codex-log-'));
    const binDir = await mkdtemp(join(tmpdir(), 'happier-cli-common-update-codex-bin-'));
    const downloadCalls: string[] = [];
    try {
      const platform = resolvePlatformFromNodePlatform(process.platform);
      expect(platform).not.toBeNull();
      if (!platform) return;

      if (useSystemRuntime) {
        await writeFile(join(binDir, 'codex'), '#!/bin/sh\nexit 0\n', 'utf8');
        await chmod(join(binDir, 'codex'), 0o755);
      } else {
        const managedCodexPath = join(homeDir, 'tools', 'providers', 'codex', 'current', 'bin', 'codex');
        await mkdir(dirname(managedCodexPath), { recursive: true });
        await writeFile(managedCodexPath, '#!/bin/sh\nexit 0\n', 'utf8');
        await chmod(managedCodexPath, 0o755);
      }

      const installUpdate = (tag: string) => installAgentCli({
        agentId: 'codex',
        platform,
        intent: 'update',
        logDir,
        env: {
          ...process.env,
          HAPPIER_HOME_DIR: homeDir,
          PATH: useSystemRuntime ? binDir : '',
        },
        deps: {
          ...githubReleaseHttpFixture({
            tag_name: tag,
            assets: [{
              name: expectedAssetName,
              browser_download_url: `https://example.test/${tag}/${expectedAssetName}`,
              digest: `sha256:${'d'.repeat(64)}`,
            }],
          }),
          downloadGitHubReleaseAsset: async (params) => {
            downloadCalls.push(params.url);
            await writeFile(params.destinationPath, 'archive-bytes', 'utf8');
          },
          extractGitHubReleaseAsset: async (params) => {
            await materializeDeclaredArchiveEntries(params);
          },
        },
      });
      const tags = ['rust-v0.175.0', 'rust-v0.176.0', 'rust-v0.176.0'];
      const updates = [];
      for (const tag of tags) updates.push(await installUpdate(tag));
      const res = updates[0];

      expect(res.ok).toBe(true);
      if (!res.ok) return;
      expect(updates.every((update) => update.ok)).toBe(true);
      expect(res.alreadyInstalled).toBe(false);
      expect((await stat(join(homeDir, 'tools', 'providers', 'codex', 'active', 'bin', 'codex'))).isFile()).toBe(true);
      expect(downloadCalls).toEqual(tags.map((tag) => `https://example.test/${tag}/${expectedAssetName}`));
    } finally {
      await rm(homeDir, { recursive: true, force: true });
      await rm(logDir, { recursive: true, force: true });
      await rm(binDir, { recursive: true, force: true });
    }
  });

  it('treats a runnable system command as already installed even when no install recipe exists', async () => {
    if (process.platform === 'win32') return;
    const homeDir = await mkdtemp(join(tmpdir(), 'happier-cli-common-install-system-no-recipe-home-'));
    const binDir = await mkdtemp(join(tmpdir(), 'happier-cli-common-install-system-no-recipe-bin-'));
    try {
      const platform = resolvePlatformFromNodePlatform(process.platform);
      expect(platform).not.toBeNull();
      if (!platform) return;

      const cursorPath = join(binDir, 'cursor-agent');
      await writeFile(cursorPath, '#!/bin/sh\nexit 0\n', 'utf8');
      await chmod(cursorPath, 0o755);

      const res = await installAgentCli({
        agentId: 'cursor',
        platform,
        dryRun: true,
        env: {
          ...process.env,
          HAPPIER_HOME_DIR: homeDir,
          PATH: binDir,
        },
      });

      expect(res.ok).toBe(true);
      if (!res.ok) return;
      expect(res.plan.installMode).toBe('vendor_recipe');
      expect(res.alreadyInstalled).toBe(true);
      expect(res.logPath).toBeNull();
    } finally {
      await rm(homeDir, { recursive: true, force: true });
      await rm(binDir, { recursive: true, force: true });
    }
  });

  it('writes install logs with private file permissions', async () => {
    if (process.platform === 'win32') return;
    const homeDir = await mkdtemp(join(tmpdir(), 'happier-cli-common-install-log-home-'));
    const logDir = await mkdtemp(join(tmpdir(), 'happier-cli-common-install-log-dir-'));
    try {
      const platform = resolvePlatformFromNodePlatform(process.platform);
      expect(platform).not.toBeNull();
      if (!platform) return;

      type SpawnSyncFn = typeof import('node:child_process').spawnSync;
      type SpawnSyncMockFn = (
        command: string,
        args?: ReadonlyArray<string>,
        options?: import('node:child_process').SpawnSyncOptions,
      ) => import('node:child_process').SpawnSyncReturns<Buffer>;
      const spawnSyncMock = vi
        .fn<SpawnSyncMockFn>(() => ({
          pid: 0,
          output: [null, Buffer.alloc(0), Buffer.alloc(0)],
          status: 0,
          signal: null,
          stdout: Buffer.alloc(0),
          stderr: Buffer.alloc(0),
        }))
        .mockName('spawnSync');

      const res = await installAgentCli({
        agentId: 'gemini',
        platform,
        logDir,
        env: {
          ...process.env,
          HAPPIER_HOME_DIR: homeDir,
          PATH: '',
        },
        skipIfInstalled: false,
        deps: {
          ensureManagedPnpmCommand: async () => 'pnpm-does-not-exist',
          ensureManagedJavaScriptRuntimeCommand: async () => '/nonexistent/node',
          execFileWithDeadline: asyncInstallCommand(spawnSyncMock as unknown as SpawnSyncFn),
        },
      });

      expect(res.ok).toBe(true);
      if (!res.ok) return;
      expect(res.logPath).not.toBeNull();
      if (!res.logPath) return;

      const fileStat = await stat(res.logPath);
      expect(fileStat.mode & 0o777).toBe(0o600);
    } finally {
      await rm(homeDir, { recursive: true, force: true });
      await rm(logDir, { recursive: true, force: true });
    }
  });

  it('prepends the managed JavaScript runtime path when installing managed packages', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'happier-cli-common-install-runtime-home-'));
    const logDir = await mkdtemp(join(tmpdir(), 'happier-cli-common-install-runtime-log-'));
    try {
      const platform = resolvePlatformFromNodePlatform(process.platform);
      expect(platform).not.toBeNull();
      if (!platform) return;

      type SpawnSyncFn = typeof import('node:child_process').spawnSync;
      type SpawnSyncMockFn = (
        command: string,
        args?: ReadonlyArray<string>,
        options?: import('node:child_process').SpawnSyncOptions,
      ) => import('node:child_process').SpawnSyncReturns<Buffer>;
      const spawnSyncMock = vi
        .fn<SpawnSyncMockFn>(() => ({
          pid: 0,
          output: [null, Buffer.alloc(0), Buffer.alloc(0)],
          status: 0,
          signal: null,
          stdout: Buffer.alloc(0),
          stderr: Buffer.alloc(0),
        }))
        .mockName('spawnSync');

      const runtimeCommand =
        process.platform === 'win32' ? 'C:\\managed\\node\\node.exe' : '/managed/node/bin/node';

      const res = await installAgentCli({
        agentId: 'gemini',
        platform,
        logDir,
        env: {
          ...process.env,
          HAPPIER_HOME_DIR: homeDir,
          PATH: '',
        },
        skipIfInstalled: false,
        deps: {
          ensureManagedPnpmCommand: async () => 'pnpm-does-not-exist',
          ensureManagedJavaScriptRuntimeCommand: async () => runtimeCommand,
          execFileWithDeadline: asyncInstallCommand(spawnSyncMock as unknown as SpawnSyncFn),
        },
      });

      expect(res.ok).toBe(true);
      const firstCall = spawnSyncMock.mock.calls[0];
      expect(firstCall).toBeDefined();
      const spawnEnv = firstCall?.[2]?.env;
      expect(typeof spawnEnv?.PATH).toBe('string');
      expect(String(spawnEnv?.PATH)).toContain(process.platform === 'win32' ? 'C:\\managed\\node' : '/managed/node/bin');
    } finally {
      await rm(homeDir, { recursive: true, force: true });
      await rm(logDir, { recursive: true, force: true });
    }
  });

  it('surfaces a targeted memory-pressure hint when a vendor recipe is killed with exit 137', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'happier-cli-common-install-vendor-oom-home-'));
    const logDir = await mkdtemp(join(tmpdir(), 'happier-cli-common-install-vendor-oom-log-'));
    const binDir = await mkdtemp(join(tmpdir(), 'happier-cli-common-install-vendor-oom-bin-'));
    try {
      const platform = resolvePlatformFromNodePlatform(process.platform);
      expect(platform).not.toBeNull();
      if (!platform) return;

      type SpawnSyncFn = typeof import('node:child_process').spawnSync;
      type SpawnSyncMockFn = (
        command: string,
        args?: ReadonlyArray<string>,
        options?: import('node:child_process').SpawnSyncOptions,
      ) => import('node:child_process').SpawnSyncReturns<Buffer>;
      const spawnSyncMock = vi
        .fn<SpawnSyncMockFn>(() => ({
          pid: 0,
          output: [null, Buffer.alloc(0), Buffer.from('installer died')],
          status: 137,
          signal: null,
          stdout: Buffer.alloc(0),
          stderr: Buffer.from('installer died'),
        }))
        .mockName('spawnSync');

      const bashPath = join(binDir, process.platform === 'win32' ? 'bash.cmd' : 'bash');
      await writeFile(bashPath, process.platform === 'win32' ? '@echo off\r\nexit /b 0\r\n' : '#!/bin/sh\nexit 0\n', 'utf8');
      if (process.platform !== 'win32') {
        await chmod(bashPath, 0o755);
      }

      const res = await installAgentCli({
        agentId: 'claude',
        platform,
        logDir,
        env: {
          ...process.env,
          HAPPIER_HOME_DIR: homeDir,
          HOME: homeDir,
          PATH: `${binDir}:/bin`,
        },
        skipIfInstalled: false,
        allowVendorRecipeExecution: true,
        deps: {
          execFileWithDeadline: asyncInstallCommand(spawnSyncMock as unknown as SpawnSyncFn),
        },
      });

      expect(res.ok).toBe(false);
      if (res.ok) return;
      expect(res.errorCode).toBe('command-failed');
      expect(res.errorMessage).toContain('ran out of memory');
      expect(res.errorMessage).toContain('increase available memory or swap');
      expect(res.failureCause).toMatchObject({ phase: 'agent.install.vendor', nativeErrorReason: 'killed' });
      expect(res.logPath).not.toBeNull();
    } finally {
      await rm(homeDir, { recursive: true, force: true });
      await rm(logDir, { recursive: true, force: true });
      await rm(binDir, { recursive: true, force: true });
    }
  });
});
