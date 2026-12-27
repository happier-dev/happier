import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { spawn } from 'node:child_process';
import { once } from 'node:events';

import { describe, expect, it } from 'vitest';

import { startTestDaemon, stopDaemonFromHomeDir, waitForDaemonState } from './daemon';
import { runLoggedCommand } from '../process/spawnProcess';

describe('startTestDaemon startup diagnostics', () => {
  it('discards the stopped daemon Home compile cache and keeps its evidence', async () => {
    const testDir = await mkdtemp(join(tmpdir(), 'happier-daemon-cache-cleanup-'));
    const homeDir = join(testDir, 'home');
    const cacheDir = join(homeDir, 'cache', 'node-compile-cache');
    const database = join(homeDir, 'retained.sqlite');
    const fakeDaemonPath = join(testDir, 'daemon.mjs');
    try {
      await mkdir(cacheDir, { recursive: true });
      await writeFile(join(cacheDir, 'entry'), 'compiled');
      await writeFile(database, 'retained data');
      await writeFile(fakeDaemonPath, [
        "import { writeFileSync } from 'node:fs';",
        "import { createServer } from 'node:http';",
        "const server = createServer((_request, reply) => reply.end(() => process.exit(0)));",
        "server.listen(0, '127.0.0.1', () => {",
        "  console.log('daemon evidence');",
        `  writeFileSync(${JSON.stringify(join(homeDir, 'daemon.state.json'))}, JSON.stringify({ pid: process.pid, httpPort: server.address().port }));`,
        '});',
      ].join('\n'));
      const daemon = await startTestDaemon({
        testDir, happyHomeDir: homeDir, env: {},
        cliLaunchSpec: { command: process.execPath, args: [fakeDaemonPath] },
      });

      try {
        await expect(readFile(join(cacheDir, 'entry'), 'utf8')).resolves.toBe('compiled');
      } finally {
        await daemon.stop();
      }
      await expect(stat(cacheDir)).rejects.toMatchObject({ code: 'ENOENT' });
      await expect(readFile(database, 'utf8')).resolves.toBe('retained data');
      await expect(readFile(daemon.proc.stdoutPath, 'utf8')).resolves.toContain('daemon evidence');
    } finally {
      await rm(testDir, { recursive: true, force: true });
    }
  });

  it('rejects prior daemon state when the spawned process exits without publishing its own state', async () => {
    const testDir = await mkdtemp(join(tmpdir(), 'happier-daemon-stale-startup-'));
    const homeDir = join(testDir, 'home');
    const priorDaemonPath = join(testDir, 'prior-daemon.mjs');
    const failedDaemonPath = join(testDir, 'failed-daemon.mjs');
    await mkdir(homeDir, { recursive: true });
    await writeFile(priorDaemonPath, [
      "import { writeFileSync } from 'node:fs';",
      `writeFileSync(${JSON.stringify(join(homeDir, 'daemon.state.json'))}, JSON.stringify({ pid: process.pid, httpPort: 1, machineControlReady: true }));`,
    ].join('\n'));
    await writeFile(failedDaemonPath, 'process.exit(17);');
    try {
      await expect(startTestDaemon({
        testDir, happyHomeDir: homeDir, env: {}, startupTimeoutMs: 1_000,
        cliLaunchSpec: { command: process.execPath, args: [failedDaemonPath], cwd: testDir, env: {} },
        __beforeSpawn: () => runLoggedCommand({
          command: process.execPath, args: [priorDaemonPath], cwd: testDir, env: {},
          stdoutPath: join(testDir, 'prior.stdout.log'), stderrPath: join(testDir, 'prior.stderr.log'),
          timeoutMs: null,
        }),
      }).then(async daemon => {
        await daemon.proc.stop();
        throw new Error('Startup accepted stale prior daemon state');
      })).rejects.toThrow(/Daemon exited before writing daemon\.state\.json|phase=waitForDaemonState/);
    } finally {
      await rm(testDir, { recursive: true, force: true });
    }
  });

  it('requires acknowledged Machine control when enrollment requests it, while retaining local-control startup', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'happier-daemon-readiness-'));
    const statePath = join(homeDir, 'daemon.state.json');
    const listeningState = { pid: process.pid, httpPort: 12345, machineControlReady: false };
    try {
      await writeFile(statePath, JSON.stringify(listeningState));
      expect(await waitForDaemonState(homeDir)).toMatchObject(listeningState);
      await expect(waitForDaemonState(homeDir, { timeoutMs: 1, requireMachineControlReady: true }))
        .rejects.toThrow('Timed out waiting for daemon.state.json');
      await writeFile(statePath, JSON.stringify({ ...listeningState, machineControlReady: true }));
      expect(await waitForDaemonState(homeDir, { requireMachineControlReady: true }))
        .toMatchObject({ machineControlReady: true });
    } finally {
      await rm(homeDir, { recursive: true, force: true });
    }
  });

  it('retains bounded redacted child output after failed-start cleanup removes the log files', async () => {
    const testDir = await mkdtemp(join(tmpdir(), 'happier-daemon-startup-diagnostics-'));
    const homeDir = resolve(testDir, 'home');
    const fakeDaemonPath = resolve(testDir, 'failed-daemon.mjs');
    await mkdir(homeDir, { recursive: true });
    await writeFile(
      fakeDaemonPath,
      [
        `process.stdout.write('${'x'.repeat(5_000)}stdout-cause\\n');`,
        "process.stderr.write('Bearer private-access-token\\n');",
        "process.stderr.write('{\"controlToken\":\"private-control-token\"}\\n');",
        "process.stderr.write('controlToken=private-unquoted-control-token\\n');",
        "process.stderr.write('controlToken status is unavailable\\n');",
        "process.stderr.write('stderr-cause\\n');",
        'process.exit(1);',
      ].join('\n'),
      'utf8',
    );

    const error = await startTestDaemon({
      testDir,
      happyHomeDir: homeDir,
      env: {},
      startupTimeoutMs: 1_000,
      cliLaunchSpec: {
        command: process.execPath,
        args: [fakeDaemonPath],
        cwd: testDir,
        env: {},
      },
    }).then(
      async (daemon) => {
        await daemon.stop();
        return new Error('Expected daemon startup to fail');
      },
      (startupError: unknown) => (
        startupError instanceof Error
          ? startupError
          : new Error(String(startupError))
      ),
    );

    await rm(testDir, { recursive: true, force: true });

    expect(error.message).toContain('stdout-cause');
    expect(error.message).toContain('stderr-cause');
    expect(error.message).toContain('Bearer ');
    expect(error.message).toContain('controlToken');
    expect(error.message).toContain('controlToken=<redacted>');
    expect(error.message).toContain('controlToken status is unavailable');
    expect(error.message).not.toContain('private-access-token');
    expect(error.message).not.toContain('private-control-token');
    expect(error.message).not.toContain('private-unquoted-control-token');
    expect(error.message.length).toBeLessThan(12_000);
  });
});

it.skipIf(process.platform === 'win32')('stops a daemon that has ended but was not collected by its parent yet', async () => {
  const homeDir = await mkdtemp(join(tmpdir(), 'happier-daemon-ended-'));
  // The shell's child ends at once; the shell became `sleep`, which never collects it.
  const parent = spawn('sh', ['-c', 'true & echo $!; exec sleep 30'], { stdio: ['ignore', 'pipe', 'inherit'] });
  try {
    const [output] = await once(parent.stdout, 'data') as [Buffer];
    await new Promise(resolve => setTimeout(resolve, 500));
    await writeFile(join(homeDir, 'daemon.state.json'), JSON.stringify({ pid: Number(String(output).trim()), httpPort: 1 }));
    await expect(stopDaemonFromHomeDir(homeDir)).resolves.toBeUndefined();
  } finally {
    parent.kill();
    await rm(homeDir, { recursive: true, force: true });
  }
});
