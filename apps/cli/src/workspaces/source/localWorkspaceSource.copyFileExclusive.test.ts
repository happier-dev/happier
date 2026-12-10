import { constants as fsConstants } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const copyFileSpy = vi.fn();

vi.mock('fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs/promises')>();
  return {
    ...actual,
    copyFile: (...args: Parameters<typeof actual.copyFile>) => {
      copyFileSpy(...args);
      return actual.copyFile(...args);
    },
  };
});

import { localWorkspaceSource } from './localWorkspaceSource';

afterEach(() => {
  copyFileSpy.mockReset();
});

describe('localWorkspaceSource.filePublication.copyFileExclusive', () => {
  it('passes COPYFILE_EXCL | COPYFILE_FICLONE and preserves EEXIST and source timestamps', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'happier-local-cow-'));
    try {
      const src = join(dir, 'source.dat');
      const dst = join(dir, 'dest.dat');
      const payload = Buffer.from('local-workspace-cow-test-bytes');
      await writeFile(src, payload);

      const times = await localWorkspaceSource.filePublication!.copyFileExclusive!(src, dst);
      expect(times.atime).toBeInstanceOf(Date);
      expect(times.mtime).toBeInstanceOf(Date);
      expect(await readFile(dst)).toEqual(payload);
      expect(copyFileSpy).toHaveBeenCalledWith(src, dst, fsConstants.COPYFILE_EXCL | fsConstants.COPYFILE_FICLONE);

      await expect(localWorkspaceSource.filePublication!.copyFileExclusive!(src, dst)).rejects.toMatchObject({ code: 'EEXIST' });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
