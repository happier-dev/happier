import { once } from 'node:events';
import { mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { withTempDir } from '@/testkit/fs/tempDir';

const originalArgv = process.argv;
afterEach(() => {
  process.argv = originalArgv;
  vi.unstubAllEnvs();
  vi.resetModules();
});

it.skipIf(process.platform === 'win32')('keeps detached fatal stderr private in the child home, without stdout', async () => {
  await withTempDir('daemon-fatal-', async (root) => {
    const entrypoint = join(root, 'package-dist', 'index.mjs');
    await mkdir(join(root, 'package-dist'));
    await writeFile(entrypoint, `
      process.stdout.write('discard stdout');
      throw new Error('fatal fixture');
    `);
    vi.stubEnv('HAPPIER_HOME_DIR', join(root, 'launcher'));
    process.argv = [process.execPath, entrypoint, 'daemon', 'start'];
    const { spawnDetachedDaemonStartSync } = await import('./spawnDetachedDaemonStartSync');
    const child = await spawnDetachedDaemonStartSync({
      cwd: root,
      env: { HAPPIER_HOME_DIR: root, HAPPIER_CLI_SUBPROCESS_PREFER_TSX: '0' },
    });
    expect((await once(child, 'close'))[0]).toBe(1);
    const logs = join(root, 'logs');
    const names = (await readdir(logs).catch(() => [])).filter(name => name.endsWith('-stderr-daemon.log'));
    expect(names).toHaveLength(1);
    const path = join(logs, names[0]!);
    expect((await stat(path)).mode & 0o777).toBe(0o600);
    const content = await readFile(path, 'utf8');
    expect(content).toContain('fatal fixture');
    expect(content).not.toContain('discard stdout');
  });
});

it.skipIf(process.platform === 'win32')('a failed capture setup does not block the detached child or reuse an inherited path', async () => {
  await withTempDir('daemon-unwritable-', async (root) => {
    const entrypoint = join(root, 'package-dist', 'index.mjs');
    await mkdir(join(root, 'package-dist'));
    await writeFile(entrypoint, 'process.exitCode = process.env.HAPPIER_DAEMON_STDERR_LOG_PATH ? 1 : 0;');
    await writeFile(join(root, 'logs'), 'occupied');
    vi.stubEnv('HAPPIER_HOME_DIR', join(root, 'launcher'));
    process.argv = [process.execPath, entrypoint, 'daemon', 'start'];
    const { spawnDetachedDaemonStartSync } = await import('./spawnDetachedDaemonStartSync');
    const child = await spawnDetachedDaemonStartSync({
      cwd: root,
      env: { HAPPIER_HOME_DIR: root, HAPPIER_CLI_SUBPROCESS_PREFER_TSX: '0', HAPPIER_DAEMON_STDERR_LOG_PATH: 'parent' },
    });
    expect((await once(child, 'close'))[0]).toBe(0);
  });
});
