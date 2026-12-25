import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AgentCliRuntimeDescriptor } from '@happier-dev/cli-common/agents';

import { createCapabilitiesService, type Capability } from '@/capabilities/service';
import { buildMachineAgentsDetectRequest } from '@happier-dev/protocol/capabilities/machineAgentInventory';
import { createTempDirSync, removeTempDirSync } from '@/testkit/fs/tempDir';

import { PLUGIN_MANIFEST as ANTIGRAVITY_PLUGIN_MANIFEST } from '@happier-dev/plugins-antigravity/manifest';
import { normalizePluginManifestV2 } from '@/plugins/manifest/normalize';
import { projectNativeAgentCliRuntimeDescriptor } from '@/plugins/projection/registry/agentCliRuntimeDescriptor';

import { withAgentCliUpdates } from './agentCliUpdates';
import { fetchAgentCliLatestVersion } from '@happier-dev/cli-common/agents';
import { fetchGitHubLatestRelease } from './githubReleaseLookup';

/** Claude's manifest update facts (packages/plugins/claude/src/manifest.ts `cli.install`). */
const claudeRuntimeSpec: AgentCliRuntimeDescriptor = {
  id: 'claude',
  title: 'Claude Code CLI',
  binaryName: 'claude',
  sourcePreferenceDefault: 'system-first',
  managedInstall: null,
  manualInstallKind: 'vendor_recipe',
  manualInstallRecipes: { linux: [{ cmd: 'bash', args: ['-lc', 'exit 0'] }], darwin: [{ cmd: 'bash', args: ['-lc', 'exit 0'] }] },
  acceptsJavaScriptFileOverride: true,
  npmPackageName: '@anthropic-ai/claude-code',
  nativeUpdate: { args: ['update'], installPaths: ['.local/share/claude', '.local/bin/claude.exe'] },
};

/**
 * Stands in for the agent detect, which spawns the installed executable to read its version (an
 * OS process boundary); the version it reports is the state the vendor updater changes.
 */
function createInstalledCliCapability(params: { resolvedPath: string; version: () => string }): Capability {
  return {
    descriptor: { id: 'cli.claude', kind: 'cli', title: 'Claude CLI', methods: { install: { title: 'Install' } } },
    detect: async () => ({
      available: true,
      resolvedPath: params.resolvedPath,
      resolutionSource: 'system',
      version: params.version(),
    }),
    invoke: async () => ({ ok: false, error: { message: 'unexpected', code: 'unexpected' } }),
  };
}

describe.skipIf(process.platform === 'win32')('withAgentCliUpdates (K6)', () => {
  let root: string;
  let home: string;
  let launcher: string;
  let versioned: string;
  let versionFile: string;

  beforeEach(() => {
    root = createTempDirSync('happier-agent-cli-updates-');
    home = join(root, 'home');
    versionFile = join(root, 'installed-version');
    writeFileSync(versionFile, '2.1.0', 'utf8');
    versioned = join(home, '.local', 'share', 'claude', 'versions', '2.1.0');
    mkdirSync(join(versioned, '..'), { recursive: true });
    // The real vendor updater: `claude update` installs the next version.
    writeFileSync(versioned, `#!/bin/sh\n[ "$1" = update ] && printf 2.2.0 > '${versionFile}'\nexit 0\n`, { mode: 0o755 });
    launcher = join(home, '.local', 'bin', 'claude');
    mkdirSync(join(home, '.local', 'bin'), { recursive: true });
    symlinkSync(versioned, launcher);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    removeTempDirSync(root);
  });

  function deps(overrides: Partial<NonNullable<Parameters<typeof withAgentCliUpdates>[2]>> = {}) {
    return {
      env: { ...process.env, HOME: home, HAPPIER_HOME_DIR: join(home, '.happier'), PATH: '/usr/bin:/bin' },
      nodePlatform: 'linux',
      latestVersionTtlMs: 60_000,
      resolveRuntimeSpec: () => claudeRuntimeSpec,
      buildContext: async () => ({ cliSnapshot: null }),
      // The registry is a network boundary; tests that need a latest version supply one.
      fetchLatestVersion: async () => ({ latestVersion: null }),
      ...overrides,
    };
  }

  it('reports the install owner, its update command and a cached latest version', async () => {
    const fetchLatestVersion = vi.fn(async () => ({ latestVersion: '2.2.0' }));
    const cap = withAgentCliUpdates(
      createInstalledCliCapability({ resolvedPath: launcher, version: () => '2.1.0' }),
      'claude',
      deps({ fetchLatestVersion }),
    );

    await expect(cap.detect({ request: { id: 'cli.claude' }, context: { cliSnapshot: null } })).resolves.toEqual({
      available: true,
      resolvedPath: launcher,
      resolutionSource: 'system',
      version: '2.1.0',
      installSource: 'native',
      updateSupported: true,
      updateCommand: `${launcher} update`,
    });
    expect(fetchLatestVersion).not.toHaveBeenCalled();

    const request = { id: 'cli.claude' as const, params: { includeLatestVersion: true } };
    await expect(cap.detect({ request, context: { cliSnapshot: null } })).resolves.toMatchObject({ latestVersion: '2.2.0' });
    await cap.detect({ request, context: { cliSnapshot: null } });
    expect(fetchLatestVersion).toHaveBeenCalledTimes(1);

    await cap.detect({ request: { id: 'cli.claude', params: { includeLatestVersion: true, bypassCache: true } }, context: { cliSnapshot: null } });
    expect(fetchLatestVersion).toHaveBeenCalledTimes(2);
  });

  it('offers the Antigravity installer\'s agy its own updater against the latest GitHub release', async () => {
    const agent = normalizePluginManifestV2(ANTIGRAVITY_PLUGIN_MANIFEST).contributes.agents?.[0];
    if (!agent?.cli) throw new Error('Expected the Antigravity CLI declaration');
    const runtimeSpec = projectNativeAgentCliRuntimeDescriptor({ agentId: 'antigravity', pluginId: 'happier.agent.antigravity', title: agent.title, cli: agent.cli });
    // Google's install.sh places the binary at ~/.local/bin/agy.
    const agy = join(home, '.local', 'bin', 'agy');
    writeFileSync(agy, '#!/bin/sh\n', { mode: 0o755 });
    // GitHub's release API is the network boundary; the release owner and source choice stay real.
    const fetchImpl = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => new Response(
      JSON.stringify(String(url).includes('google-antigravity/antigravity-cli') ? { tag_name: '1.5.18' } : {}), { status: 200 }));
    const cap = withAgentCliUpdates({
      descriptor: { id: 'cli.antigravity', kind: 'cli', title: 'Antigravity CLI' },
      detect: async () => ({ available: true, resolvedPath: agy, resolutionSource: 'system', version: '1.5.11' }),
    }, 'antigravity', deps({ resolveRuntimeSpec: () => runtimeSpec, fetchLatestVersion: undefined }));

    await expect(cap.detect({ request: { id: 'cli.antigravity', params: { includeLatestVersion: true, bypassCache: true } },
      context: { cliSnapshot: null } })).resolves.toMatchObject({
      version: '1.5.11', installSource: 'native', updateSupported: true, updateCommand: `${agy} update`, latestVersion: '1.5.18',
    });
    expect(fetchImpl.mock.calls.some(([url]) => String(url).includes('google-antigravity/antigravity-cli'))).toBe(true);
  });

  it('keeps latest versions consistent with the installed package when switching OpenCode generations', async () => {
    let packageName = 'opencode-ai';
    const writeExecutable = (path: string) => { mkdirSync(join(path, '..'), { recursive: true }); writeFileSync(path, '#!/bin/sh\n', { mode: 0o755 }); return path; };
    const legacy = writeExecutable(join(root, 'prefix/lib/node_modules/opencode-ai/bin/opencode.exe'));
    const current = writeExecutable(join(root, 'prefix/lib/node_modules/@opencode/cli/bin/opencode.exe'));
    const fetchImpl = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) =>
      new Response(JSON.stringify({ version: String(url).includes('opencode-ai') ? '1.19.5' : '2.2.5' })));
    const cap = withAgentCliUpdates({
      descriptor: { id: 'cli.opencode', kind: 'cli', title: 'OpenCode CLI' },
      // Detect's executable/version probe is an OS boundary; attribution and cache stay real.
      detect: async () => ({ available: true, resolvedPath: packageName === 'opencode-ai' ? legacy : current,
        resolutionSource: 'system', version: packageName === 'opencode-ai' ? '1.19.5' : '2.2.5' }),
    }, 'opencode', deps({
      resolveRuntimeSpec: () => ({ ...claudeRuntimeSpec, id: 'opencode', nativeUpdate: null, npmPackageName: 'opencode-ai',
        managedInstall: { kind: 'managed_package', packageName: '@opencode/cli', binaryName: 'opencode', allowBuild: true } }),
      fetchLatestVersion: undefined,
    }));
    const args = { request: { id: 'cli.opencode' as const, params: { includeLatestVersion: true } }, context: { cliSnapshot: null } };
    await expect(cap.detect(args)).resolves.toMatchObject({ latestVersion: '1.19.5', updateCommand: 'npm install -g opencode-ai@latest' });
    packageName = '@opencode/cli';
    await expect(cap.detect(args)).resolves.toMatchObject({ latestVersion: '2.2.5', updateCommand: 'npm install -g @opencode/cli@latest' });
    packageName = 'opencode-ai';
    await expect(cap.detect(args)).resolves.toMatchObject({ latestVersion: '1.19.5' });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('returns launch inventory before the vendor release registry responds', async () => {
    let releaseVendor!: () => void;
    const vendorReply = new Promise<void>((resolve) => { releaseVendor = resolve; });
    const cap = withAgentCliUpdates(
      createInstalledCliCapability({ resolvedPath: launcher, version: () => '2.1.0' }),
      'claude',
      deps({ fetchLatestVersion: async () => {
        await vendorReply;
        return { latestVersion: '2.2.0' };
      } }),
    );
    const service = createCapabilitiesService({
      capabilities: [cap], checklists: { 'new-session': [], 'machine-details': [] },
      buildContext: async () => ({ cliSnapshot: null }),
    });
    let inventory: Awaited<ReturnType<typeof service.detect>> | undefined;
    const request = buildMachineAgentsDetectRequest({
      agents: [{ agentId: 'claude', title: 'Claude' }], includeLatestVersion: false,
    });
    const pending = service.detect(request).then((response) => { inventory = response; });
    try {
      await vi.waitFor(() => expect(inventory?.results['cli.claude']).toMatchObject({
        ok: true, data: { available: true, version: '2.1.0' },
      }));
      const result = inventory?.results['cli.claude'];
      if (!result?.ok) throw new Error('Expected installed CLI inventory');
      expect(result.data).not.toHaveProperty('latestVersion');
    } finally { releaseVendor(); await pending; }
  });

  it('preserves detected CLI facts after a 403 latest-version failure without caching it', async () => {
    const fetchLatestVersion = vi.fn(async () => {
      throw new Error('GitHub latest release lookup failed (403)');
    });
    const cap = withAgentCliUpdates(
      createInstalledCliCapability({ resolvedPath: launcher, version: () => '2.1.0' }),
      'claude',
      deps({ fetchLatestVersion }),
    );
    const request = { id: 'cli.claude' as const, params: { includeLatestVersion: true } };

    await expect(cap.detect({ request, context: { cliSnapshot: null } })).resolves.toMatchObject({
      available: true, version: '2.1.0', resolvedPath: launcher, resolutionSource: 'system',
      updateSupported: true, latestVersion: null,
    });
    await cap.detect({ request, context: { cliSnapshot: null } });
    expect(fetchLatestVersion).toHaveBeenCalledTimes(2);
  });

  it('honors GitHub reset time in the existing update cache across inventory refreshes', async () => {
    let now = 1792364399000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    const fetchImpl = vi.fn(async () => new Response('', { status: 403, headers: {
      'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1792364400',
    } }));
    const spec: AgentCliRuntimeDescriptor = { ...claudeRuntimeSpec,
      managedInstall: { kind: 'github_release_binary', githubRepo: 'fixture/tool', binaryName: 'claude' },
    };
    const cap = withAgentCliUpdates(
      createInstalledCliCapability({ resolvedPath: launcher, version: () => '2.1.0' }), 'claude',
      deps({ resolveRuntimeSpec: () => spec,
        fetchLatestVersion: (runtimeSpec, installSource) => fetchAgentCliLatestVersion({ runtimeSpec, installSource,
          deps: { fetchGitHubLatestRelease: (params) => fetchGitHubLatestRelease({ ...params, fetchImpl }) },
        }),
      }),
    );
    const probe = (bypassCache = false) => cap.detect({
      request: { id: 'cli.claude', params: { includeLatestVersion: true, bypassCache } }, context: { cliSnapshot: null },
    });
    await probe();
    await expect(probe(true)).resolves.toMatchObject({ available: true, version: '2.1.0', latestVersion: null });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    now = 1792364400000;
    await probe();
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('updates through the install owner after confirmation and succeeds only on a changed re-read version', async () => {
    const cap = withAgentCliUpdates(
      createInstalledCliCapability({ resolvedPath: launcher, version: () => readFileSync(versionFile, 'utf8') }),
      'claude',
      deps(),
    );

    await expect(cap.invoke!({ method: 'install', params: { intent: 'update' } }))
      .resolves.toMatchObject({ ok: false, error: { code: 'install-confirmation-required' } });
    expect(readFileSync(versionFile, 'utf8')).toBe('2.1.0');

    await expect(cap.invoke!({ method: 'install', params: { intent: 'update', allowVendorRecipeExecution: true } })).resolves.toMatchObject({
      ok: true,
      result: { previousVersion: '2.1.0', version: '2.2.0', installSource: 'native' },
    });
  });

  it('does not count a clean exit as success when the version did not change', async () => {
    writeFileSync(versioned, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    const cap = withAgentCliUpdates(
      createInstalledCliCapability({ resolvedPath: launcher, version: () => '2.1.0' }),
      'claude',
      deps(),
    );

    await expect(cap.invoke!({ method: 'install', params: { intent: 'update', allowVendorRecipeExecution: true } }))
      .resolves.toMatchObject({ ok: false, error: { code: 'update-not-verified' } });
  });

  it('refuses a package-manager install by name with its own command', async () => {
    const packageDir = join(root, 'prefix', 'lib', 'node_modules', '@anthropic-ai', 'claude-code');
    mkdirSync(packageDir, { recursive: true });
    writeFileSync(join(packageDir, 'cli.js'), '#!/bin/sh\n', { mode: 0o755 });
    const npmLauncher = join(root, 'prefix', 'bin', 'claude');
    mkdirSync(join(npmLauncher, '..'), { recursive: true });
    symlinkSync(join(packageDir, 'cli.js'), npmLauncher);
    const cap = withAgentCliUpdates(
      createInstalledCliCapability({ resolvedPath: npmLauncher, version: () => '2.1.0' }),
      'claude',
      deps(),
    );

    await expect(cap.detect({ request: { id: 'cli.claude' }, context: { cliSnapshot: null } })).resolves.toMatchObject({
      installSource: 'npm',
      updateSupported: false,
      updateCommand: 'npm install -g @anthropic-ai/claude-code@latest',
    });
    const refused = await cap.invoke!({ method: 'install', params: { intent: 'update', allowVendorRecipeExecution: true } });
    expect(refused).toMatchObject({ ok: false, error: { code: 'update-not-available' } });
    if (!refused.ok) expect(refused.error.message).toContain('npm install -g @anthropic-ai/claude-code@latest');
  });

  it('keeps answering other capability requests while a slow vendor updater runs', async () => {
    const startedMarker = join(root, 'update-started');
    writeFileSync(
      versioned,
      `#!/bin/sh\ntouch '${startedMarker}'\nsleep 2\nprintf 2.2.0 > '${versionFile}'\n`,
      { mode: 0o755 },
    );
    const cap = withAgentCliUpdates(
      createInstalledCliCapability({ resolvedPath: launcher, version: () => readFileSync(versionFile, 'utf8') }),
      'claude',
      deps(),
    );

    const updating = cap.invoke!({ method: 'install', params: { intent: 'update', allowVendorRecipeExecution: true } });
    const startedAt = Date.now();
    while (!existsSync(startedMarker) && Date.now() - startedAt < 10_000) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(existsSync(startedMarker)).toBe(true);

    await expect(cap.detect({ request: { id: 'cli.claude' }, context: { cliSnapshot: null } })).resolves.toMatchObject({ version: '2.1.0' });
    await expect(updating).resolves.toMatchObject({ ok: true, result: { previousVersion: '2.1.0', version: '2.2.0' } });
  }, 30_000);

  it('treats an unchanged version that is already the latest as up to date', async () => {
    // Observed 2026-09-26: a retried `claude update` printed "Claude Code is up to date (2.1.283)".
    writeFileSync(versioned, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    const cap = withAgentCliUpdates(
      createInstalledCliCapability({ resolvedPath: launcher, version: () => readFileSync(versionFile, 'utf8') }),
      'claude',
      deps({ fetchLatestVersion: async () => ({ latestVersion: '2.1.0' }) }),
    );

    await expect(cap.invoke!({ method: 'install', params: { intent: 'update', allowVendorRecipeExecution: true } }))
      .resolves.toMatchObject({
        ok: true,
        result: { previousVersion: '2.1.0', version: '2.1.0', latestVersion: '2.1.0', alreadyCurrent: true },
      });
  });

  it.each([
    { endpoint: 'https://vendor.example/latest', response: '2.1.0\n' },
    { endpoint: 'https://vendor.example/install', response: 'download="https://vendor.example/releases/2.1.0/cli"\n',
      versionPattern: '/releases/([^/]+)/cli' },
  ])('verifies a vendor-owned update at the stable version published by $endpoint', async ({ endpoint, response, versionPattern }) => {
    writeFileSync(versioned, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    const fetchImpl = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(response));
    const spec = { ...claudeRuntimeSpec, npmPackageName: null,
      stableVersionEndpoint: { url: endpoint, ...(versionPattern ? { versionPattern } : {}) } };
    const cap = withAgentCliUpdates(
      createInstalledCliCapability({ resolvedPath: launcher, version: () => readFileSync(versionFile, 'utf8') }),
      'claude',
      deps({ resolveRuntimeSpec: () => spec, fetchLatestVersion: undefined }),
    );

    await expect(cap.invoke!({ method: 'install', params: { intent: 'update', allowVendorRecipeExecution: true } }))
      .resolves.toMatchObject({ ok: true, result: { version: '2.1.0', latestVersion: '2.1.0', alreadyCurrent: true } });
    expect(fetchImpl).toHaveBeenCalledWith(endpoint, expect.anything());
  });
});
