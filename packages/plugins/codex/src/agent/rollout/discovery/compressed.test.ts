import { mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { zstdCompressSync } from 'node:zlib';
import { expect, it } from 'vitest';

import { withCodexCompressedRolloutReadView } from './compressed.js';

it('shares a seekable rollout view across reads and replaces it when the source changes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'codex-rollout-view-test-'));
  try {
    const filePath = join(root, 'rollout.jsonl.zst');
    const read = () => withCodexCompressedRolloutReadView([{ filePath }], {}, async ([view]) => ({
      path: view!.filePath,
      contents: await readFile(view!.filePath, 'utf8'),
    }));
    await writeFile(filePath, zstdCompressSync('first\n'));
    const first = await read();
    expect(first.contents).toBe('first\n');
    expect(await Promise.all([read(), read()])).toEqual([first, first]);

    const acquired = Promise.withResolvers<string>();
    const finish = Promise.withResolvers<void>();
    const active = withCodexCompressedRolloutReadView([{ filePath }], {}, async ([view]) => {
      acquired.resolve(view!.filePath);
      await finish.promise;
      return readFile(view!.filePath, 'utf8');
    });
    expect(await acquired.promise).toBe(first.path);
    try {
      const replacement = join(root, 'replacement.zst');
      await writeFile(replacement, zstdCompressSync('next!\n'));
      await rename(replacement, filePath);
      const next = await read();
      expect(next.contents).toBe('next!\n');
      expect(next.path).not.toBe(first.path);
    } finally { finish.resolve(); }
    await expect(active).resolves.toBe('first\n');
    await expect.poll(async () => readFile(first.path).then(() => null, (error: NodeJS.ErrnoException) => error.code)).toBe('ENOENT');
  } finally { await rm(root, { recursive: true, force: true }); }
});
