import { mkdir, mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

const { copyFileSpy, linkSpy } = vi.hoisted(() => ({
  copyFileSpy: vi.fn(),
  linkSpy: vi.fn(),
}));

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    copyFile: copyFileSpy,
    link: linkSpy.mockImplementation(actual.link),
  };
});

import { importConnectedServiceSessionFiles } from './importConnectedServiceSessionFiles';

describe('importConnectedServiceSessionFiles disappearing source races', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    copyFileSpy.mockReset();
  });

  it('skips a session file that disappears between enumeration and copy instead of failing the whole import', async () => {
    const actualFs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    copyFileSpy.mockImplementation(async (sourcePath: string, destinationPath: string) => {
      if (sourcePath.endsWith('vanishing.jsonl')) {
        const error = new Error(`ENOENT: no such file or directory, copyfile '${sourcePath}' -> '${destinationPath}'`) as NodeJS.ErrnoException;
        error.code = 'ENOENT';
        throw error;
      }
      return await actualFs.copyFile(sourcePath, destinationPath);
    });

    const root = await mkdtemp(join(tmpdir(), 'happier-session-import-race-'));
    const sourceRoot = join(root, 'source');
    const destinationRoot = join(root, 'destination');
    await mkdir(sourceRoot, { recursive: true });
    await writeFile(join(sourceRoot, 'stable.jsonl'), '{"id":"stable"}\n');
    await writeFile(join(sourceRoot, 'vanishing.jsonl'), '{"id":"vanishing"}\n');

    const result = await importConnectedServiceSessionFiles({
      roots: [{
        sourceRoot,
        destinationRoot,
        includeFile: (relativePath) => relativePath.endsWith('.jsonl'),
      }],
    });

    expect(result).toMatchObject({
      imported: 1,
      skippedIdentical: 0,
      conflicted: 0,
    });
    expect(result.details).toEqual([
      expect.objectContaining({
        relativePath: 'stable.jsonl',
        action: 'imported',
      }),
    ]);
    await expect(readFile(join(destinationRoot, 'stable.jsonl'), 'utf8')).resolves.toBe('{"id":"stable"}\n');
    await expect(readFile(join(destinationRoot, 'vanishing.jsonl'), 'utf8')).rejects.toThrow();
  });
});

describe('importConnectedServiceSessionFiles occupied destination races', () => {
  afterEach(() => {
    copyFileSpy.mockReset();
  });

  async function importWhileNamesFill(occupied: readonly string[]) {
    const actualFs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    const root = await mkdtemp(join(tmpdir(), 'happier-session-import-occupied-'));
    const sourceRoot = join(root, 'source');
    const destinationRoot = join(root, 'destination');
    await mkdir(sourceRoot, { recursive: true });
    await writeFile(join(sourceRoot, 'chat.jsonl'), 'imported\n');
    // Each time the importer has staged its copy, another process takes the name it chose.
    const pending = [...occupied];
    copyFileSpy.mockImplementation(async (from: string, to: string, mode?: number) => {
      await actualFs.copyFile(from, to, mode);
      const contents = pending.shift();
      if (contents === undefined) return;
      const names = await readdir(destinationRoot);
      const conflictName = names.map(name => /^(chat\.happier-import-[0-9a-f]{12}(?:-\d+)?\.jsonl)\./.exec(name)?.[1]).find(Boolean);
      await writeFile(join(destinationRoot, conflictName ?? 'chat.jsonl'), contents, { flag: 'wx' });
    });
    const result = await importConnectedServiceSessionFiles({ roots: [{ sourceRoot, destinationRoot }] });
    const files = await Promise.all((await readdir(destinationRoot)).sort()
      .map(async name => await readFile(join(destinationRoot, name), 'utf8')));
    return { result, files, original: await readFile(join(destinationRoot, 'chat.jsonl'), 'utf8') };
  }

  it('keeps a conversation created meanwhile and imports beside it', async () => {
    const { result, files, original } = await importWhileNamesFill(['native\n']);
    expect(original).toBe('native\n');
    expect(files.sort()).toEqual(['imported\n', 'native\n']);
    expect(result).toMatchObject({ imported: 0, skippedIdentical: 0, conflicted: 1 });
  });

  it('keeps a file created meanwhile under the alternative name too', async () => {
    const { result, files, original } = await importWhileNamesFill(['native\n', 'second\n']);
    expect(original).toBe('native\n');
    expect(files.sort()).toEqual(['imported\n', 'native\n', 'second\n']);
    expect(result).toMatchObject({ imported: 0, skippedIdentical: 0, conflicted: 1 });
  });

  it('adds no second copy when the same conversation arrived meanwhile', async () => {
    const { result, files } = await importWhileNamesFill(['imported\n']);
    expect(files).toEqual(['imported\n']);
    expect(result).toMatchObject({ imported: 0, skippedIdentical: 1, conflicted: 0 });
  });

  it('imports on a file system without hard links and still replaces nothing', async () => {
    linkSpy.mockRejectedValueOnce(Object.assign(new Error('unsupported'), { code: 'EPERM' }))
      .mockRejectedValueOnce(Object.assign(new Error('unsupported'), { code: 'EPERM' }));
    const { files, original } = await importWhileNamesFill(['native\n']);
    expect(original).toBe('native\n');
    expect(files.sort()).toEqual(['imported\n', 'native\n']);
  });
});
