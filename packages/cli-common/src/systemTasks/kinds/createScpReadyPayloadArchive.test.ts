import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { chmod, lstat, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { promisify } from 'node:util';

import { expect, it, vi } from 'vitest';

import { createScpReadyPayloadArchive } from './createScpReadyPayloadArchive.js';

const execFileAsync = promisify(execFile);

vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs')>();
  return { ...fs, createReadStream: vi.fn(fs.createReadStream) };
});

it('hashes the bytes of a fresh archive without reopening it', async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'happier-archive-stream-'));
  try {
    await writeFile(join(scratch, 'happier'), 'payload');
    const archive = await createScpReadyPayloadArchive(scratch);
    try {
      const file = join(archive.archiveStageRoot, archive.archiveFileName);
      expect(archive.sha256).toBe(createHash('sha256').update(await readFile(file)).digest('hex'));
      expect(vi.mocked(createReadStream).mock.calls.filter(([path]) => path === file)).toHaveLength(0);
    } finally {
      await archive.cleanup();
    }
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
});

it.skipIf(process.platform === 'win32')('reuses verified archive bytes and rebuilds a same-size corrupt cache entry', async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'happier-archive-cache-'));
  const payload = join(scratch, 'payload');
  await mkdir(payload);
  const bytes = 'finalized payload';
  await writeFile(join(payload, 'happier'), bytes);
  const identity = createHash('sha256').update(bytes).digest('hex');
  vi.stubEnv('TMPDIR', scratch);
  try {
    const first = await createScpReadyPayloadArchive(payload, identity);
    const firstPath = join(first.archiveStageRoot, first.archiveFileName);
    const expected = await readFile(firstPath);
    const inode = (await lstat(firstPath)).ino;
    await first.cleanup();

    const second = await createScpReadyPayloadArchive(payload, identity);
    const secondPath = join(second.archiveStageRoot, second.archiveFileName);
    expect((await lstat(secondPath)).ino).toBe(inode);
    const corrupt = Buffer.from(expected);
    corrupt.writeUInt8(corrupt.readUInt8(corrupt.length - 1) ^ 0xff, corrupt.length - 1);
    await writeFile(secondPath, corrupt);
    await second.cleanup();

    const repaired = await createScpReadyPayloadArchive(payload, identity);
    const extracted = join(scratch, 'extracted');
    await mkdir(extracted);
    await execFileAsync('tar', ['-xf', join(repaired.archiveStageRoot, repaired.archiveFileName), '-C', extracted]);
    expect(await readFile(join(extracted, basename(payload), 'happier'), 'utf8')).toBe(bytes);
    await repaired.cleanup();
  } finally {
    vi.unstubAllEnvs();
    await rm(scratch, { recursive: true, force: true });
  }
});

it.skipIf(process.platform === 'win32')('delivers a read-only payload through platform tar without metadata warnings or changed executable bytes', async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'happier-readonly-payload-'));
  const payload = join(scratch, 'payload');
  const nested = join(payload, '.project');
  const longFileName = `${'λ'.repeat(60)}.json`;
  await mkdir(nested, { recursive: true });
  await writeFile(join(payload, 'happier'), '#!/bin/sh\nexit 0\n', { mode: 0o555 });
  await writeFile(join(nested, 'fixture'), 'read-only payload data', { mode: 0o444 });
  await writeFile(join(nested, longFileName), 'long Unicode payload path', { mode: 0o444 });
  await chmod(nested, 0o555);
  await chmod(payload, 0o555);
  vi.stubEnv('TMPDIR', scratch);
  try {
    const archive = await createScpReadyPayloadArchive(payload);
    try {
      const extracted = join(scratch, 'extracted');
      await mkdir(extracted);
      const extraction = await execFileAsync('tar', ['-xf', join(archive.archiveStageRoot, archive.archiveFileName), '-C', extracted]);
      expect(extraction.stderr).toBe('');
      const delivered = join(extracted, basename(payload));
      expect(await readFile(join(delivered, '.project', 'fixture'), 'utf8')).toBe('read-only payload data');
      expect(await readFile(join(delivered, '.project', longFileName), 'utf8')).toBe('long Unicode payload path');
      expect(await readFile(join(delivered, 'happier'), 'utf8')).toBe('#!/bin/sh\nexit 0\n');
      expect((await lstat(join(delivered, 'happier'))).mode & 0o111).toBe(0o111);
      expect((await lstat(payload)).mode & 0o777).toBe(0o555);
      expect((await lstat(nested)).mode & 0o777).toBe(0o555);
    } finally {
      await archive.cleanup();
    }
  } finally {
    vi.unstubAllEnvs();
    // Only this test's fixture/scratch may be made writable for removal, including a failed copy.
    const unlock = async (directory: string): Promise<void> => {
      await chmod(directory, 0o700);
      for (const entry of await readdir(directory, { withFileTypes: true })) {
        if (entry.isDirectory()) await unlock(join(directory, entry.name));
      }
    };
    await unlock(scratch);
    await rm(scratch, { recursive: true, force: true });
  }
});
