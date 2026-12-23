import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';

import { describe, expect, it } from 'vitest';

import { buildServiceDefinition, planServiceAction, resolveServiceDefinitionPath } from '../service/index.js';
import { resolveRelayRuntimeDefaults } from './relayRuntime.js';
import { installOrUpdateRelayRuntimeLocal } from './relayRuntimeInstall.js';

const VALUE = 'made-up "value" $HOME 100% \\ end';

async function withInstall(platform: 'linux' | 'darwin', run: (context: Readonly<{
  settingsPath: string; definitionPath: string; statePath: string; install: () => Promise<unknown>;
}>) => Promise<void>): Promise<void> {
  const homeDir = await mkdtemp(join(tmpdir(), 'happier-relay-settings-access-'));
  try {
    const serverBinaryPath = join(homeDir, 'payload', 'happier-server');
    await mkdir(dirname(serverBinaryPath), { recursive: true });
    await writeFile(serverBinaryPath, '#!/bin/sh\necho ok\n', 'utf8');
    const defaults = resolveRelayRuntimeDefaults({ platform, mode: 'user', channel: 'preview', homeDir });
    await run({
      settingsPath: join(defaults.configDir, 'server.env'),
      statePath: join(defaults.installRoot, 'self-host-state.json'),
      definitionPath: resolveServiceDefinitionPath({ platform, mode: 'user', homeDir, label: defaults.serviceName }),
      install: async () => await installOrUpdateRelayRuntimeLocal({
        serverBinaryPath, channel: 'preview', mode: 'user', platform, arch: 'arm64', homeDir,
        purpose: { kind: 'generic' }, env: { PORT: '4010', FIXTURE_SETTING: VALUE },
        runServiceCommands: false, skipHealthCheck: true,
      }),
    });
  } finally {
    await rm(homeDir, { recursive: true, force: true });
  }
}

const modeOf = async (path: string) => await stat(path).then(({ mode }) => (mode & 0o777).toString(8), () => 'missing');

describe.skipIf(process.platform === 'win32')('relay runtime settings access', () => {
  it.each(['linux', 'darwin'] as const)('installs and updates %s settings for their own user only', async (platform) => {
    await withInstall(platform, async ({ settingsPath, definitionPath, statePath, install }) => {
      const valuesPath = platform === 'linux' ? definitionPath.replace(/\.service$/u, '.env') : definitionPath;
      await install();
      expect([await modeOf(settingsPath), await modeOf(valuesPath)]).toEqual(['600', '600']);

      for (const path of new Set([settingsPath, valuesPath, definitionPath])) await chmod(path, 0o644);
      await install();
      expect([await modeOf(settingsPath), await modeOf(valuesPath)]).toEqual(['600', '600']);
      expect(await readFile(settingsPath, 'utf8')).toContain(`FIXTURE_SETTING=${VALUE}`);
      // Status without administrator rights still finds the Server.
      expect(JSON.parse(await readFile(statePath, 'utf8'))).toMatchObject({ baseUrl: 'http://127.0.0.1:4010' });
    });
  });

  it('replaces a systemd unit that holds the settings with one that refers to them', async () => {
    await withInstall('linux', async ({ definitionPath, install }) => {
      await mkdir(dirname(definitionPath), { recursive: true });
      await writeFile(definitionPath, '[Service]\nEnvironment=FIXTURE_SETTING=made-up\n', { mode: 0o644 });
      await install();
      const unit = await readFile(definitionPath, 'utf8');
      const valuesPath = definitionPath.replace(/\.service$/u, '.env');
      expect(unit).not.toContain('made-up');
      expect(unit).toContain(`EnvironmentFile=${valuesPath}\n`);
      expect(await readFile(valuesPath, 'utf8')).toContain('FIXTURE_SETTING="made-up \\"value\\" \\$HOME 100% \\\\ end"\n');
    });
  });

  it('removes the settings with the unit on uninstall', () => {
    const definition = buildServiceDefinition({ backend: 'systemd-system', homeDir: '', spec: {
      label: 'happier-server', programArgs: ['/opt/happier/bin/happier-server'], env: { FIXTURE_SETTING: VALUE }, protectEnv: true } });
    const plan = planServiceAction({ backend: 'systemd-system', action: 'uninstall', label: 'happier-server', definitionPath: definition.path });
    expect(plan.removals?.map(removal => removal.path)).toEqual([definition.path, definition.environmentFile?.path]);
  });
});
