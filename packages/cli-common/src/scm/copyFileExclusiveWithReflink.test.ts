import { constants } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { copyFileExclusiveWithReflink } from './gitTemporaryIndex';

describe('copyFileExclusiveWithReflink', () => {
  it('requests COPYFILE_EXCL | COPYFILE_FICLONE on the first attempt', async () => {
    const modes: Array<number | undefined> = [];
    const copyImpl = vi.fn(async (_src: string, _dest: string, mode?: number) => {
      modes.push(mode);
    });

    await copyFileExclusiveWithReflink('/src/file', '/dst/file', copyImpl);

    expect(modes).toEqual([constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE]);
  });

  it.each(['EXDEV', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EINVAL', 'EPERM'] as const)(
    'falls back cleanly to plain COPYFILE_EXCL when reflink fails with %s',
    async (code) => {
      const modes: Array<number | undefined> = [];
      const copyImpl = vi.fn(async (_src: string, _dest: string, mode?: number) => {
        modes.push(mode);
        if (modes.length === 1) {
          throw Object.assign(new Error(`unsupported: ${code}`), { code });
        }
      });

      await copyFileExclusiveWithReflink('/src/file', '/dst/file', copyImpl);

      expect(modes).toEqual([
        constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE,
        constants.COPYFILE_EXCL,
      ]);
    },
  );

  it.each(['EEXIST', 'ENOENT'] as const)(
    'rethrows %s immediately without falling back',
    async (code) => {
      const copyImpl = vi.fn(async () => {
        throw Object.assign(new Error(`fatal: ${code}`), { code });
      });

      await expect(copyFileExclusiveWithReflink('/src/file', '/dst/file', copyImpl)).rejects.toMatchObject({ code });
      expect(copyImpl).toHaveBeenCalledTimes(1);
    },
  );

  it('copies bytes exclusively on real disk and rejects EEXIST', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'happier-cow-test-'));
    try {
      const src = join(dir, 'src.bin');
      const dst = join(dir, 'dst.bin');
      const payload = Buffer.from('copy-on-write-exclusive-payload');
      await writeFile(src, payload);

      await copyFileExclusiveWithReflink(src, dst);
      expect(await readFile(dst)).toEqual(payload);

      await expect(copyFileExclusiveWithReflink(src, dst)).rejects.toMatchObject({ code: 'EEXIST' });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
