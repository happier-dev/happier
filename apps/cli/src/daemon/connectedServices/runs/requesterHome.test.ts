import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest';

import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { resolveAntigravityLaunch } from '../../../../../../packages/plugins/antigravity/src/agent/runtime/factory';
import { createExecutionRunRequesterHomePreparer } from './requesterHome';

describe('requester home of a Run', () => {
  let root: string;
  let runtime: Awaited<ReturnType<typeof createAdmittedPluginRuntimeFixture>>;
  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'run-requester-home-'));
    runtime = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController, runtimeOptions: { pluginIds: [
      'happier.agent.codex', 'happier.agent.claude', 'happier.agent.gemini', 'happier.agent.kilo', 'happier.agent.opencode', 'happier.agent.antigravity', 'happier.agent.muse'] } });
  }, 120_000);
  afterAll(async () => {
    await runtime?.dispose();
    await rm(root, { recursive: true, force: true });
  });

  const preparer = (input: Partial<Parameters<typeof createExecutionRunRequesterHomePreparer>[0]> = {}) =>
    createExecutionRunRequesterHomePreparer({ activeServerDir: join(root, 'server'), readIsolation: () => undefined,
      resolveBaseDir: async () => join(root, 'materialized'), platform: 'linux', ...input });
  const run = (runKey: string, agentId: string) => ({ runKey, agentId, parentSessionId: null, sessionDirectory: root }) as
    Parameters<ReturnType<typeof createExecutionRunRequesterHomePreparer>>[0];

  it.each([['codex', 'CODEX_HOME'], ['claude', 'CLAUDE_CONFIG_DIR'], ['gemini', 'GEMINI_CLI_HOME']])(
    'gives %s its own %s and the same one when the Run resumes', async (agentId, homeKey) => {
      const first = await preparer()(run(`run-${agentId}`, agentId));
      const home = first!.env[homeKey]!;
      expect(home.startsWith(join(root, 'materialized'))).toBe(true);
      expect((await stat(home)).isDirectory()).toBe(true);
      expect((await preparer()(run(`run-${agentId}`, agentId)))!.env[homeKey]).toBe(home);
      expect((await preparer()(run(`other-${agentId}`, agentId)))!.env[homeKey]).not.toBe(home);
    });

  it('redirects every folder of an Agent that keeps its sign-in outside one home', async () => {
    const { env } = (await preparer()(run('run-kilo', 'kilo')))!;
    const paths = Object.values(env).filter(value => value.startsWith('/'));
    expect(paths.length).toBeGreaterThan(1);
    expect(paths.every(value => value.startsWith(join(root, 'materialized')))).toBe(true);
  });

  it("starts Antigravity in a guest's background Run without the keyring that holds the computer owner's sign-in", async () => {
    const values = (await preparer()(run('run-antigravity', 'antigravity')))!.env;
    const launch = resolveAntigravityLaunch({ launchEnvironment: { values, unset: [] } });
    expect(launch.geminiDir!.startsWith(join(root, 'materialized'))).toBe(true);
    // Without this, an empty profile signs in with the login in the keyring of the computer's user.
    expect(launch.launchEnvironment.values).toMatchObject({ AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1' });
    expect(launch.launchEnvironment.unset).not.toContain('AGY_CLI_FORCE_FILE_TOKEN_STORAGE');
  });

  it("keeps Muse in a guest's background Run on the sign-in file of its own home", async () => {
    const values = (await preparer()(run('run-muse', 'muse')))!.env;
    expect(values.XDG_CONFIG_HOME!.startsWith(join(root, 'materialized'))).toBe(true);
    expect(values.TBH_CREDENTIAL_BACKEND).toBe('file');
  });

  it.each([
    ['a file in the opened folder', { files: ['repo/opencode.json'], repository: 'repo', open: 'repo', expected: 'repo/opencode.json' }],
    ['a file at the top of the project', { files: ['repo/opencode.jsonc'], repository: 'repo', open: 'repo/packages/app', expected: 'repo/opencode.jsonc' }],
    ['the nearest of two files', { files: ['repo/opencode.json', 'repo/app/opencode.json'], repository: 'repo', open: 'repo/app', expected: 'repo/app/opencode.json' }],
    ['a file in a folder without a repository', { files: ['plain/opencode.json'], open: 'plain', expected: 'plain/opencode.json' }],
    ['nothing above a folder without a repository', { files: ['opencode.json', 'work/opencode.json'], open: 'work/plain' }],
    ['nothing above the project', { files: ['opencode.json', 'work/opencode.json'], repository: 'work/repo', open: 'work/repo' }],
    ["nothing from the computer owner's own folder", { files: ['opencode.json'], repository: '.', open: 'work' }],
    ["nothing when the computer owner's own folder is open", { files: ['opencode.json'], open: '.' }],
  ] as const)('lets OpenCode read %s', async (_name, input) => {
    const ownerHome = await mkdtemp(join(root, 'owner-'));
    vi.stubEnv('HOME', ownerHome);
    vi.stubEnv('USERPROFILE', ownerHome);
    onTestFinished(() => { vi.unstubAllEnvs(); });
    await mkdir(join(ownerHome, input.open), { recursive: true });
    if ('repository' in input) await mkdir(join(ownerHome, input.repository, '.git'), { recursive: true });
    for (const file of input.files) {
      await mkdir(dirname(join(ownerHome, file)), { recursive: true });
      await writeFile(join(ownerHome, file), '{}');
    }
    const home = await preparer()({ ...run(ownerHome, 'opencode'), sessionDirectory: join(ownerHome, input.open) });
    expect(home!.env.OPENCODE_CONFIG).toBe('expected' in input ? join(ownerHome, input.expected) : undefined);
    // The program's own search has no upper end and would find the computer owner's files.
    expect(home!.env.OPENCODE_CONFIG_PROJECT_DISABLE).toBe('1');
  });

  it("downloads the packages OpenCode installs for itself once per computer, and keeps the guest's own in their home", async () => {
    const ownerHome = await mkdtemp(join(root, 'owner-'));
    vi.stubEnv('HOME', ownerHome);
    vi.stubEnv('USERPROFILE', ownerHome);
    vi.stubEnv('LOCALAPPDATA', join(ownerHome, 'local'));
    onTestFinished(() => { vi.unstubAllEnvs(); });
    const { env } = (await preparer()(run(ownerHome, 'opencode')))!;
    const settings = join(env.XDG_CONFIG_HOME!, 'opencode', '.npmrc');
    const shared = process.platform === 'win32' ? join(ownerHome, 'local', 'npm-cache') : join(ownerHome, '.npm');
    expect(await readFile(settings, 'utf8')).toBe(`cache=${JSON.stringify(shared)}\n`);
    // Without a package file here, npm takes the settings of a folder above, such as the owner's home.
    expect(await readFile(join(settings, '..', 'package.json'), 'utf8')).toBe('{}\n');
    // npm reads a sign-in from HOME, and packages the guest installs land there too.
    expect([env.HOME, env.XDG_DATA_HOME].every(value => value!.startsWith(join(root, 'materialized')))).toBe(true);
    expect(Object.keys(env).filter(key => key.toLowerCase().startsWith('npm_config_'))).toEqual([]);

    await writeFile(settings, 'cache=chosen-by-the-guest\n');
    await preparer()(run(ownerHome, 'opencode'));
    expect(await readFile(settings, 'utf8')).toBe('cache=chosen-by-the-guest\n');

    // Sharing the downloads only saves time: the Agent starts without it too.
    await rm(env.XDG_CONFIG_HOME!, { recursive: true });
    await writeFile(env.XDG_CONFIG_HOME!, 'in the way');
    expect((await preparer()(run(ownerHome, 'opencode')))!.env.HOME).toBe(env.HOME);
  });

  it('sets the Windows user folder only when the Agent finds its home through HOME', async () => {
    const { env } = (await preparer({ platform: 'win32' })(run('run-windows', 'codex')))!;
    expect(env).not.toHaveProperty('USERPROFILE');
  });

  it('prepares nothing when isolation starts the Agent as another OS user', async () => {
    await expect(preparer({ readIsolation: () => ({ enabled: true }) })(run('run-isolated', 'codex'))).resolves.toBeNull();
  });

  it('refuses when no private folder belongs to the Run', async () => {
    await expect(preparer({ resolveBaseDir: async () => null })(run('run-unknown', 'codex'))).rejects.toThrow('agent_native_home_unavailable');
  });
});
