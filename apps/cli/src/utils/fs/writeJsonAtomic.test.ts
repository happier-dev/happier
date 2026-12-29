import { chmod, link, mkdtemp, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { writeFileAtomically, writeJsonAtomic } from './writeJsonAtomic';

vi.mock(import('node:fs/promises'), async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, link: vi.fn(actual.link) };
});

describe('writeFileAtomically create-only publication', () => {
  const platform = process.platform;

  afterEach(() => {
    Object.defineProperty(process, 'platform', { value: platform });
    vi.mocked(link).mockReset();
  });

  it.each([
    ['linux', 'EPERM'],
    ['linux', 'ENOTSUP'],
    ['darwin', 'ENOTSUP'],
    ['win32', 'EISDIR'],
    ['win32', 'ENOTSUP'],
  ])('publishes the flushed file when %s links fail with %s', async (linkPlatform, code) => {
    const dir = await mkdtemp(join(tmpdir(), 'happier-writeJsonAtomic-copy-'));
    const path = join(dir, 'state.json');
    const mode = 0o751;
    Object.defineProperty(process, 'platform', { value: linkPlatform });
    vi.mocked(link).mockRejectedValueOnce(Object.assign(new Error('hard link unavailable'), { code }));

    await expect(writeFileAtomically({
      path,
      createOnly: true,
      mode: 'preserve',
      fsync: true,
      writeTemporaryFile: async (temporaryPath) => {
        await writeFile(temporaryPath, 'new bytes', { mode });
        if (platform !== 'win32') await chmod(temporaryPath, mode);
      },
    })).resolves.toBe('published');

    expect(await readFile(path, 'utf8')).toBe('new bytes');
    if (platform !== 'win32') expect((await stat(path)).mode & 0o777).toBe(mode);
    expect(await readdir(dir)).toEqual(['state.json']);
  });

  it.each(['EEXIST', 'ENOTSUP'])('keeps an existing destination when link reports %s', async (code) => {
    const dir = await mkdtemp(join(tmpdir(), 'happier-writeJsonAtomic-collision-'));
    const path = join(dir, 'state.json');
    await writeFile(path, 'existing bytes');
    vi.mocked(link).mockRejectedValueOnce(Object.assign(new Error('link failed'), { code }));

    await expect(writeFileAtomically({ path, createOnly: true,
      writeTemporaryFile: temporaryPath => writeFile(temporaryPath, 'new bytes') })).resolves.toBe('destination_exists');

    expect(await readFile(path, 'utf8')).toBe('existing bytes');
    expect(await readdir(dir)).toEqual(['state.json']);
  });

  it.each([['linux', 'EIO'], ['linux', 'EISDIR'], ['win32', 'EPERM']])(
    'propagates %s link error %s and removes the staged file', async (linkPlatform, code) => {
      const dir = await mkdtemp(join(tmpdir(), 'happier-writeJsonAtomic-link-error-'));
      const path = join(dir, 'state.json');
      const error = Object.assign(new Error('link failed'), { code });
      Object.defineProperty(process, 'platform', { value: linkPlatform });
      vi.mocked(link).mockRejectedValueOnce(error);

      await expect(writeFileAtomically({ path, createOnly: true,
        writeTemporaryFile: temporaryPath => writeFile(temporaryPath, 'new bytes') })).rejects.toBe(error);

      expect(await readdir(dir)).toEqual([]);
    },
  );
});

describe('writeJsonAtomic', () => {
  it.each([0o751, 0o444])('preserves destination permissions (%o) when publishing flushed workspace content', async mode => {
    const dir = await mkdtemp(join(tmpdir(), 'happier-preserve-mode-'));
    const path = join(dir, 'executable');
    await writeFile(path, 'before', { mode });
    if (process.platform !== 'win32') await chmod(path, mode);
    await writeFileAtomically({ path, mode: 'preserve', fsync: true,
      writeTemporaryFile: temporaryPath => writeFile(temporaryPath, 'after') });
    expect(await readFile(path, 'utf8')).toBe('after');
    if (process.platform !== 'win32') expect((await stat(path)).mode & 0o777).toBe(mode);
  });
  it('creates a new JSON file when the destination does not exist', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'happier-writeJsonAtomic-new-'));
    const path = join(dir, 'state.json');

    await writeJsonAtomic(path, { generation: 1 });

    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({ generation: 1 });
  });

  it('writes JSON content atomically', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'happier-writeJsonAtomic-'));
    const path = join(dir, 'auth.json');

    await writeFile(path, '{"a":1}', 'utf8');
    await writeJsonAtomic(path, { a: 2, b: 'x' });

    const raw = await readFile(path, 'utf8');
    expect(JSON.parse(raw)).toEqual({ a: 2, b: 'x' });
    if (process.platform !== 'win32') {
      expect((await stat(path)).mode & 0o777).toBe(0o600);
    }
  });
});
