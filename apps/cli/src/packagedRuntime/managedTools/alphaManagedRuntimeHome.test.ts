import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { resolveAgentCliManagedCommandPath } from '@happier-dev/cli-common/agents';

let home: string;
let restoreRing: () => void;
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'happier-alpha-managed-runtime-'));
  vi.stubEnv('HOME', home);
  vi.stubEnv('USERPROFILE', home);
  for (const key of ['HAPPIER_HOME_DIR', 'HAPPIER_STACK_CLI_HOME_DIR', 'HAPPIER_FIRST_PARTY_INSTALL_HOME',
    'HAPPIER_MANAGED_TOOLS_ROOT', 'HAPPIER_PNPM_BIN', 'XDG_CACHE_HOME', 'HAPPIER_CODEX_PATH', 'HAPPIER_CURSOR_PATH']) {
    vi.stubEnv(key, undefined);
  }
  vi.stubEnv('PATH', join(home, 'empty-bin'));
  vi.stubEnv('HAPPIER_PUBLIC_RELEASE_CHANNEL', 'alpha');
  vi.stubEnv('HAPPIER_MANAGED_PNPM_BOOTSTRAP', '0');
  vi.resetModules();
  const { setHappyHomeReleaseRing } = await import('@happier-dev/cli-common/firstPartyRuntime/resolveManagedCliReleaseChannel');
  const previous = setHappyHomeReleaseRing('alpha');
  restoreRing = () => { setHappyHomeReleaseRing(previous); };
});
afterEach(async () => {
  restoreRing();
  vi.unstubAllEnvs();
  vi.resetModules();
  await rm(home, { recursive: true, force: true });
});

async function writeFixture(path: string, content: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, content, { mode: 0o755 });
}

it.skipIf(process.platform === 'win32')('resolves alpha managed Agent code beside a distinct stable install', async () => {
  const { resolveAgentCliCommand } = await import('./agentCliResolution');
  const stable = resolveAgentCliManagedCommandPath('codex', { happyHomeDir: join(home, '.happier') });
  const alpha = resolveAgentCliManagedCommandPath('codex', { happyHomeDir: join(home, '.happier-alpha') });
  await writeFixture(stable, '#!/bin/sh\necho stable-codex\n');
  await writeFixture(alpha, '#!/bin/sh\necho alpha-codex\n');
  expect(resolveAgentCliCommand('codex')).toEqual({ source: 'managed', command: alpha });
});

it.skipIf(process.platform === 'win32')('uses the alpha Agent program setting in both launch paths', async () => {
  const { resolveAgentCliLaunchSpecForRuntime } = await import('./agentCliLaunchSpec');
  const { resolveAgentCliLaunchSpecForRuntimeAsync } = await import('./agentCliLaunchSpecAsync');
  const runtime = {
    id: 'cursor', title: 'Cursor', binaryName: 'cursor-agent', sourcePreferenceDefault: 'system-first',
    managedInstall: null, manualInstallKind: 'none', manualInstallRecipes: null, acceptsJavaScriptFileOverride: false,
    programPathSetting: { pluginId: 'happier.agent.cursor', settingId: 'cursorBinaryPath' },
  } as const;

  const stable = join(home, '.happier', 'cursor-stable');
  const alpha = join(home, '.happier-alpha', 'cursor-alpha');
  for (const program of [stable, alpha]) {
    const record = join(dirname(program), 'plugins', 'plugins', 'storage', 'happier.agent.cursor', 'daemon.v1.json');
    await writeFixture(program, '#!/bin/sh\nexit 0\n');
    await writeFixture(record, JSON.stringify({ values: { '@happier/settings/v1': { values: { cursorBinaryPath: program } } } }));
  }
  expect(resolveAgentCliLaunchSpecForRuntime(runtime)).toMatchObject({ resolvedPath: alpha });
  await expect(resolveAgentCliLaunchSpecForRuntimeAsync(runtime)).resolves.toMatchObject({ resolvedPath: alpha });
});

it.skipIf(process.platform === 'win32')('runs alpha managed pnpm with the alpha cache and preserves the stable binary', async () => {
  const { runManagedPluginPnpm } = await import('@/plugins/authoring/toolchain');
  const { managedPnpmBinPath } = await import('@happier-dev/cli-common/agents');
  const stable = managedPnpmBinPath({ HAPPIER_HOME_DIR: join(home, '.happier') });
  const alpha = managedPnpmBinPath({ HAPPIER_HOME_DIR: join(home, '.happier-alpha') });
  const stableContent = '#!/bin/sh\nprintf "stable:%s\\n" "$XDG_CACHE_HOME"\n';
  await writeFixture(stable, stableContent);
  await writeFixture(alpha, '#!/bin/sh\nprintf "alpha:%s\\n" "$XDG_CACHE_HOME"\n');
  await expect(runManagedPluginPnpm({ projectRoot: home, args: ['--version'] })).resolves.toMatchObject({
    ok: true, result: { exitCode: 0, stdout: `alpha:${join(home, '.happier-alpha', 'cache')}\n` },
  });
  expect(await readFile(stable, 'utf8')).toBe(stableContent);
});

it.skipIf(process.platform !== 'linux')('builds the alpha Linux tools layout under the alpha home', async () => {
  const { buildAgentIsolationProvisioningSteps } = await import('@/daemon/agentIsolation/provisioning');
  const stable = join(home, '.happier', 'install-layout.json');
  await writeFixture(stable, '{"managedToolsRoot":"/opt/stable-tools"}');
  const steps = buildAgentIsolationProvisioningSteps({
    daemonUsername: 'happier', daemonPrimaryGroup: 'happier', binaryPath: join(home, 'happier-alpha'),
  });
  expect(steps.find(step => step.id === 'tools-layout')).toMatchObject({
    kind: 'file', path: join(home, '.happier-alpha', 'install-layout.json'),
  });
  expect(await readFile(stable, 'utf8')).toBe('{"managedToolsRoot":"/opt/stable-tools"}');
});

it.skipIf(process.platform === 'win32')('uninstalls a Machine Agent only from the alpha managed root', async () => {
  const { createAgentInstallJobOwner } = await import('@/capabilities/installJobs/agentInstallJobOwner');
  const spec = {
    id: 'alpha-fixture', title: 'Fixture Agent', binaryName: 'fixture-agent', sourcePreferenceDefault: 'managed-first',
    manualInstallKind: 'none', manualInstallRecipes: null, acceptsJavaScriptFileOverride: false,
    managedInstall: { kind: 'github_release_binary', githubRepo: 'fixture/agent', binaryName: 'fixture-agent' },
  } as const;
  const { resolveAgentCliManagedCommandPathForRuntime } = await import('@happier-dev/cli-common/agents');
  const stable = resolveAgentCliManagedCommandPathForRuntime(spec, { happyHomeDir: join(home, '.happier') })!;
  const alpha = resolveAgentCliManagedCommandPathForRuntime(spec, { happyHomeDir: join(home, '.happier-alpha') })!;
  await writeFixture(stable, 'stable-agent');
  await writeFixture(alpha, 'alpha-agent');
  const owner = createAgentInstallJobOwner({
    readRegistry: () => ({ agents: [{ id: spec.id, runtimeSpec: spec, pluginId: 'fixture.plugin' }] }),
    readTrackedSessions: () => [],
  });
  try {
    const started = owner.start({ agentId: spec.id, intent: 'uninstall', consent: { vendorRecipe: false } });
    expect(started).toMatchObject({ ok: true });
    if (!started.ok) return;
    await expect(owner.read({ jobId: started.jobId, cursor: 0, waitForTerminal: true })).resolves.toMatchObject({
      ok: true, done: true, outcome: { kind: 'succeeded' },
    });
    expect(await readFile(stable, 'utf8')).toBe('stable-agent');
    await expect(readFile(alpha, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
  } finally {
    await owner.shutdown();
  }
});

it('gets the alpha GitHub CLI update timestamp when status passes the CLI environment explicitly', async () => {
  const { getGhDepStatus } = await import('@/capabilities/deps/gh');
  const { INSTALLABLE_KEYS } = await import('@happier-dev/protocol/installables/keys');
  const statePath = (ringDir: string) => join(home, ringDir, 'installables', 'runtime-auto-update-state.json');
  const state = (at: number) => JSON.stringify({ lastCheckAtMsByInstallableKey: { [INSTALLABLE_KEYS.GH]: at } });
  await writeFixture(statePath('.happier'), state(42));
  await writeFixture(statePath('.happier-alpha'), state(75));
  await expect(getGhDepStatus({ env: process.env })).resolves.toMatchObject({ lastBackgroundUpdateCheckAtMs: 75 });
  expect(await readFile(statePath('.happier'), 'utf8')).toBe(state(42));
});

it('lists and removes configured ACP receipts only in the alpha tools root', async () => {
  const { listManagedAcpInstalls, removeManagedAcpInstall } = await import('@/agent/acp/catalog/registry/managedAgentInstalls');
  const { managedAcpInstallId } = await import('@happier-dev/cli-common/agents');
  const accountId = 'account-fixture';
  const definitionId = 'configured-fixture';
  const version = '1';
  const installId = 'dep.' + managedAcpInstallId({ accountId, definitionId, version });
  const stable = join(home, '.happier', 'tools', installId);
  const alpha = join(home, '.happier-alpha', 'tools', installId);
  const receiptPath = (root: string) => join(root, 'current', '.happier-managed-version');
  const receipt = (title: string) => JSON.stringify({ version, definitionId, title, kind: 'archive' });
  await writeFixture(receiptPath(stable), receipt('Stable fixture'));
  await writeFixture(receiptPath(alpha), receipt('Alpha fixture'));

  const scope = { accountId, env: process.env };
  await expect.soft(listManagedAcpInstalls(scope)).resolves.toMatchObject([{ installRoot: alpha, title: 'Alpha fixture' }]);
  await expect(removeManagedAcpInstall({ ...scope, definitionId, isDefinitionInUse: () => false })).resolves.toEqual({ ok: true });
  await expect.soft(readFile(receiptPath(stable), 'utf8')).resolves.toBe(receipt('Stable fixture'));
  await expect(readFile(receiptPath(alpha), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
});
