import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { writeHappierCliChoice } from '@happier-dev/cli-common/firstPartyRuntime';
import type { SystemTaskExecutionRunner } from '@happier-dev/cli-common/systemTasks';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createDaemonServiceStatusHandler } from './daemonService.js';
import { readLocalHappierCliSetupCapable, readLocalHappierCliVersion, resolveLocalHappierCommand, runLocalHappierJsonCommand } from '../happierCli.js';
import { createLocalSetupFlowExecutor } from './localSetupFlowExecutor.js';

async function collectResult(handler: SystemTaskExecutionRunner, params: unknown) {
  const iterator = handler(params, { taskId: 'test-task', signal: new AbortController().signal, now: Date.now, emit: () => undefined });
  for (;;) {
    const next = await iterator.next();
    if (next.done) return next.value;
  }
}

/**
 * A real npm-layout `happier` on PATH (the process boundary): `<prefix>/bin/happier` → the
 * package's entry, answering `daemon status --json` with `statusScript`.
 */
function installNpmCli(rootDir: string, statusScript: string): string {
  const packageRoot = join(rootDir, 'npm-global', 'lib', 'node_modules', '@happier-dev', 'cli');
  mkdirSync(join(packageRoot, 'bin'), { recursive: true });
  writeFileSync(join(packageRoot, 'package.json'), JSON.stringify({ name: '@happier-dev/cli' }), 'utf8');
  writeFileSync(join(packageRoot, 'bin', 'happier.mjs'), `#!/usr/bin/env node\n${statusScript}\n`, 'utf8');
  chmodSync(join(packageRoot, 'bin', 'happier.mjs'), 0o755);
  const npmBin = join(rootDir, 'npm-global', 'bin');
  mkdirSync(npmBin, { recursive: true });
  const command = join(npmBin, 'happier');
  symlinkSync(join(packageRoot, 'bin', 'happier.mjs'), command);
  vi.stubEnv('PATH', `${npmBin}:${process.env.PATH ?? ''}`);
  return command;
}

const tempDirs: string[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function createComputer(): string {
  const rootDir = mkdtempSync(join(tmpdir(), 'hsetup-status-cli-choice-'));
  tempDirs.push(rootDir);
  vi.stubEnv('HAPPIER_HOME_DIR', join(rootDir, 'home'));
  // Outside any checkout, so no repo-local developer CLI answers.
  vi.stubEnv('HAPPIER_STACK_REPO_DIR', join(rootDir, 'elsewhere'));
  vi.stubEnv('HAPPIER_BOOTSTRAP_CLI_PATH', '');
  vi.stubEnv('HAPPIER_BOOTSTRAP_HAPPIER_PATH', '');
  return rootDir;
}

(process.platform === 'win32' ? describe.skip : describe)('daemon.service.status.v1 and the one-CLI choice (R12, 0.3)', () => {
  it('reads with the CLI a new terminal runs until the question is answered, and reports that CLI with its removal command', async () => {
    const rootDir = createComputer();
    const command = installNpmCli(rootDir, "process.stdout.write(JSON.stringify({ daemon: { running: true }, service: { installed: true }, auth: { machineId: 'm-1', needsAuth: false } }));");

    const result = await collectResult(createDaemonServiceStatusHandler(), { target: { kind: 'local' }, surface: 'desktop.ui' });

    expect(result).toMatchObject({
      machineId: 'm-1',
      cliChoice: {
        mode: null,
        otherCli: {
          command, origin: 'npm',
          removalCommand: `npm uninstall -g --prefix ${join(rootDir, 'npm-global')} @happier-dev/cli`,
          updateCommand: `npm install -g --prefix ${join(rootDir, 'npm-global')} @happier-dev/cli@latest`,
        },
      },
    });
  });

  it('names the CLI the person keeps and its update command in a stable App, and neither in an alpha App', async () => {
    const rootDir = createComputer();
    const command = installNpmCli(rootDir, '');
    await writeHappierCliChoice({ choice: { mode: 'own', command }, processEnv: process.env });
    const appCli = join(rootDir, 'app-cli');
    writeFileSync(appCli, `#!/bin/sh\necho '{"daemon":{"running":true},"auth":{"machineId":"m-1","needsAuth":false}}'\n`, { mode: 0o755 });
    vi.stubEnv('HAPPIER_BOOTSTRAP_CLI_PATH', appCli);
    const read = async (channel: string) => await collectResult(createDaemonServiceStatusHandler(), { target: { kind: 'local' }, surface: 'desktop.ui', channel });

    await expect(read('stable')).resolves.toMatchObject({
      machineId: 'm-1',
      cliChoice: { mode: 'own', otherCli: { command, updateCommand: expect.stringMatching(/@happier-dev\/cli@latest$/u) } },
    });
    await expect(read('alpha')).resolves.toMatchObject({ machineId: 'm-1', cliChoice: { mode: null, otherCli: null } });
  });

  it('runs the discovered npm CLI for status and explicit Home setup with a Dock-style PATH', async () => {
    const root = createComputer();
    const previousPlatform = Object.getOwnPropertyDescriptor(process, 'platform')!;
    const log = join(root, 'server-set.log');
    const loginBin = join(root, '.local', 'bin');
    mkdirSync(loginBin, { recursive: true });
    symlinkSync(process.execPath, join(loginBin, 'node'));
    const npm = installNpmCli(root, [
      "import { appendFileSync } from 'node:fs';",
      'const args = process.argv.slice(2);',
      "if (args[0] === '--version') console.log('0.3.8');",
      "else if (args[0] === 'daemon') console.log(JSON.stringify({ daemon: { running: true }, auth: { machineId: 'dock-cli' } }));",
      "else if (args[1] === 'help') console.log('happier server set ' + (process.env.OLD_CLI === '1' ? '' : '[--no-use]'));",
      "else if (args[1] === 'set') {",
      `  appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + '\\n');`,
      "  console.log(JSON.stringify({ data: { profile: { id: 'new-home' }, used: false } }));",
      '} else process.exit(1);',
    ].join('\n'));
    const command = join(loginBin, 'happier');
    symlinkSync(npm, command);
    const dockBin = join(root, 'dock-bin');
    mkdirSync(dockBin);
    for (const name of ['launchctl', 'systemctl', 'schtasks', 'docker', 'ssh']) {
      writeFileSync(join(dockBin, name), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    }
    vi.stubEnv('HOME', root);
    vi.stubEnv('HAPPIER_DAEMON_SERVICE_USER_HOME_DIR', root);
    vi.stubEnv('PATH', dockBin);
    vi.stubEnv('HAPPIER_CLI_UPDATE_CHECK', '0');
    Object.defineProperty(process, 'platform', { value: 'darwin' });
    try {
      expect(resolveLocalHappierCommand()).toBe(command);
      expect(await readLocalHappierCliVersion({ command, processEnv: process.env })).toBe('0.3.8');
      expect(await readLocalHappierCliSetupCapable({ command, processEnv: process.env })).toBe(true);
      await expect(runLocalHappierJsonCommand({ args: ['daemon', 'status', '--json'] })).resolves.toMatchObject({ auth: { machineId: 'dock-cli' } });
      await expect(collectResult(createDaemonServiceStatusHandler(), { target: { kind: 'local' } }))
        .resolves.toMatchObject({ machineId: 'dock-cli' });

      const profile = { serverUrl: 'https://home.example.test', webappUrl: 'https://home.example.test', localServerUrl: null };
      await createLocalSetupFlowExecutor({ scopeToConfiguredServer: true }).configureRelay(profile);
      const writes = readFileSync(log, 'utf8');
      expect(JSON.parse(writes)).toContain('--no-use');
      vi.stubEnv('OLD_CLI', '1');
      expect(await readLocalHappierCliSetupCapable({ command, processEnv: process.env })).toBe(false);
      await expect(createLocalSetupFlowExecutor({ scopeToConfiguredServer: true }).configureRelay(profile))
        .rejects.toMatchObject({ code: 'cli_capability_missing' });
      expect(readFileSync(log, 'utf8')).toBe(writes);
    } finally {
      Object.defineProperty(process, 'platform', previousPlatform);
    }
  });

  it('names a status read that fails on a CLI nobody chose yet as the question setup has to ask', async () => {
    const rootDir = createComputer();
    const command = installNpmCli(rootDir, "process.stderr.write('Unknown command'); process.exit(3);");

    await expect(collectResult(createDaemonServiceStatusHandler(), { target: { kind: 'local' }, surface: 'desktop.ui' }))
      .rejects.toMatchObject({ code: 'cli_choice_required', message: expect.stringContaining(command) });
  });
});
