import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

const opened = vi.hoisted(() => ({ paths: [] as string[] }));
// The filesystem stays real; the wrapper only records whole-file reads.
vi.mock('node:fs', async (importOriginal) => {
  const original = await importOriginal<typeof import('node:fs')>();
  return { ...original, createReadStream: (...args: Parameters<typeof original.createReadStream>) => {
    opened.paths.push(String(args[0]));
    return original.createReadStream(...args);
  } };
});

const {
  PINNED_ARCHIVE_MANAGED_EXECUTABLE_DIGEST_FILENAME, resolveInstalledPinnedArchiveExecutable, resolvePinnedArchiveCurrentRoot,
} = await import('./pinnedArchiveReceipt.js');

const homes: string[] = [];
afterEach(async () => {
  opened.paths.length = 0;
  await Promise.all(homes.splice(0).map(home => rm(home, { recursive: true, force: true })));
});

async function install(content: string) {
  const home = await mkdtemp(join(tmpdir(), 'pinned-archive-'));
  homes.push(home);
  const env = { HAPPIER_HOME_DIR: home };
  const root = resolvePinnedArchiveCurrentRoot('dep.tool', env);
  await mkdir(root, { recursive: true });
  const executable = join(root, 'tool');
  await writeFile(executable, content, { mode: 0o755 });
  await writeFile(join(root, PINNED_ARCHIVE_MANAGED_EXECUTABLE_DIGEST_FILENAME), `sha256:${createHash('sha256').update(content).digest('hex')}`);
  return { executable, resolve: () => resolveInstalledPinnedArchiveExecutable({ installId: 'dep.tool', executableSubpath: 'tool', env }) };
}

describe('resolveInstalledPinnedArchiveExecutable', () => {
  it('reads an unchanged executable once, however often it is looked up', async () => {
    const { executable, resolve } = await install('first build');
    expect(await Promise.all([resolve(), resolve()])).toEqual([executable, executable]);
    expect(await resolve()).toBe(executable);
    expect(opened.paths).toEqual([executable]);
  });

  it('refuses an executable that changed after it was verified, even with its size and time kept', async () => {
    const { executable, resolve } = await install('first build');
    expect(await resolve()).toBe(executable);
    const { atime, mtime } = await stat(executable);
    await writeFile(executable, 'other build');
    await utimes(executable, atime, mtime);
    expect(await resolve()).toBeNull();
  });
});
