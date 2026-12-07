import { execFile } from 'node:child_process';
import { chmod, cp, mkdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

import { expect, it } from 'vitest';
import { resolveInstalledFirstPartyComponentPaths } from '@happier-dev/cli-common/firstPartyRuntime';

import { projectPath } from '@/projectPath';
import { withTempDir } from '@/testkit/fs/tempDir';

it.skipIf(process.platform === 'win32')('promotes a cold managed payload without loading other self commands or Windows process supervision', async () => {
  const cli = projectPath();
  const repo = resolve(cli, '../..');
  const entrypoint = resolve(cli, 'src/index.ts');
  await withTempDir('happier-guest-install-loading-', async (root) => {
    const home = resolve(root, 'home');
    const payload = resolve(root, 'payload');
    await mkdir(resolve(payload, 'package-dist'), { recursive: true });
    await writeFile(resolve(payload, 'package-dist/index.mjs'), 'export {};\n');
    const binary = resolve(payload, 'happier');
    await writeFile(binary, '#!/bin/sh\nprintf "0.3.0\\n"\n');
    await chmod(binary, 0o755);

    const args = ['self', '__install-payload', '--component', 'happier-cli', '--channel', 'stable',
      '--payload-root', payload, '--version', 'local-loading-test', '--managed-guest'];
    const script = `
      import { writeSync } from 'node:fs';
      import { registerHooks } from 'node:module';
      const loaded = new Set();
      registerHooks({ load(url, context, next) {
        const owner = url.match(/\\/(handleSelfReleaseChannelCommand|maybeRunDoctorRepair|maybeRunVersionGatedRuntimeMigration|quiesceInstalledCliWindowsPayloadOwners|restartServiceDaemonAfterUpdate)\\.ts$/)?.[1];
        if (owner) loaded.add(owner);
        return next(url, context);
      }});
      process.once('exit', () => writeSync(2, 'unrelatedInstallModules=' + JSON.stringify([...loaded]) + '\\n'));
      process.argv = [process.execPath, ${JSON.stringify(entrypoint)}, ...${JSON.stringify(args)}];
      await import(${JSON.stringify(pathToFileURL(entrypoint).href)});
    `;
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
      !key.startsWith('HAPPIER_') && key !== 'NODE_OPTIONS' && key !== 'DEBUG',
    ));
    const { stderr } = await promisify(execFile)(process.execPath, [
      '--conditions=happier-source', '--import', resolve(repo, 'packages/cli-common/registerSourceRuntime.mjs'),
      '--input-type=module', '-e', script,
    ], { cwd: repo, env: { ...env,
      HAPPIER_HOME_DIR: home, HAPPIER_FIRST_PARTY_INSTALL_HOME: home,
      HAPPIER_CLI_SKIP_INSTALL_PAYLOAD_MIGRATION: '1', HAPPIER_CLI_RUNTIME_DISABLE: '1',
      TSX_TSCONFIG_PATH: resolve(cli, 'tsconfig.json'),
    } });

    expect(await readFile(resolve(home, 'cli/current/happier'), 'utf8')).toContain('0.3.0');
    expect(stderr).toContain('unrelatedInstallModules=[]\n');
  });
}, 120_000);

it.skipIf(process.platform === 'win32')('finishes migration after promoting the payload that contains the running installer', async () => {
  const cli = projectPath();
  const repo = resolve(cli, '../..');
  await withTempDir('happier-self-install-move-', async (root) => {
    const home = resolve(root, 'home');
    const payload = resolve(root, 'payload');
    const copiedCli = resolve(payload, 'apps/cli');
    const commands = resolve(copiedCli, 'src/cli/commands');
    await mkdir(commands, { recursive: true });
    await cp(resolve(cli, 'src/cli/commands/self.ts'), resolve(commands, 'self.ts'));
    await cp(resolve(cli, 'src/cli/commands/self'), resolve(commands, 'self'), { recursive: true });
    await cp(resolve(cli, 'package.json'), resolve(copiedCli, 'package.json'));
    await symlink(resolve(cli, 'node_modules'), resolve(copiedCli, 'node_modules'), 'dir');
    await symlink(resolve(cli, 'src/cli/commands/service'), resolve(commands, 'service'), 'dir');
    await mkdir(resolve(payload, 'package-dist'), { recursive: true });
    await writeFile(resolve(payload, 'package-dist/index.mjs'), 'export {};\n');
    await writeFile(resolve(payload, 'happier'), '#!/bin/sh\nprintf "0.3.0\\n"\n');
    await chmod(resolve(payload, 'happier'), 0o755);
    const args = ['self', '__install-payload', '--component', 'happier-cli', '--channel', 'publicdev',
      '--payload-root', payload, '--version', '0.3.0'];
    const script = `
      const { handleSelfCliCommand } = await import(${JSON.stringify(pathToFileURL(resolve(commands, 'self.ts')).href)});
      await handleSelfCliCommand({ args: ${JSON.stringify(args)}, rawArgv: ${JSON.stringify(args)}, terminalRuntime: null });
    `;
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
      !key.startsWith('HAPPIER_') && key !== 'NODE_OPTIONS' && key !== 'DEBUG',
    ));
    await promisify(execFile)(process.execPath, [
      '--conditions=happier-source', '--import', resolve(repo, 'packages/cli-common/registerSourceRuntime.mjs'),
      '--input-type=module', '-e', script,
    ], { cwd: repo, env: { ...env,
      HOME: home, HAPPIER_HOME_DIR: home, HAPPIER_FIRST_PARTY_INSTALL_HOME: home,
      HAPPIER_CLI_RUNTIME_DISABLE: '1', TSX_TSCONFIG_PATH: resolve(cli, 'tsconfig.json'),
    } });
    const installed = resolveInstalledFirstPartyComponentPaths({
      componentId: 'happier-cli', channel: 'publicdev',
      processEnv: { HAPPIER_FIRST_PARTY_INSTALL_HOME: home },
    });
    expect(await readFile(installed.binaryPath, 'utf8')).toContain('0.3.0');
  });
}, 120_000);
