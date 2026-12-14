import { createReadStream, createWriteStream } from 'node:fs';
import { mkdtemp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { zstdCompressSync } from 'node:zlib';
import { expect, it, vi } from 'vitest';

import { withCodexCompressedRolloutReadView } from './compressed.js';

// Observe real filesystem writes at the output boundary without replacing the decoder.
vi.mock(import('node:fs'), async (importOriginal) => {
  const fs = await importOriginal();
  return { ...fs, createReadStream: vi.fn(fs.createReadStream), createWriteStream: vi.fn(fs.createWriteStream) };
});

vi.mock(import('node:fs/promises'), async (importOriginal) => {
  const fs = await importOriginal();
  return { ...fs, stat: vi.fn(fs.stat) };
});

it('writes one seekable view per source version across sequential reads', async () => {
  const root = await mkdtemp(join(tmpdir(), 'codex-rollout-view-test-'));
  const writes = vi.mocked(createWriteStream);
  writes.mockClear();
  try {
    const filePath = join(root, 'rollout.jsonl.zst');
    const read = () => withCodexCompressedRolloutReadView([{ filePath }], {}, ([view]) =>
      readFile(view!.filePath, 'utf8'));
    const versions = [
      '{"type":"event_msg","payload":{"message":"first"}}\n'.repeat(4096),
      '{"type":"event_msg","payload":{"message":"second"}}\n'.repeat(4096),
    ];
    for (const contents of versions) {
      const replacement = join(root, 'replacement.zst');
      await writeFile(replacement, zstdCompressSync(contents));
      await rename(replacement, filePath);
      for (let page = 0; page < 3; page++) expect(await read()).toBe(contents);
    }
    expect(writes.mock.results.map(result => result.value.bytesWritten))
      .toEqual(versions.map(contents => Buffer.byteLength(contents)));
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('shares a view across overlapping reads and preserves it when the source changes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'codex-rollout-view-test-'));
  try {
    const filePath = join(root, 'rollout.jsonl.zst');
    const read = () => withCodexCompressedRolloutReadView([{ filePath }], {}, async ([view]) => ({
      path: view!.filePath,
      contents: await readFile(view!.filePath, 'utf8'),
    }));
    await writeFile(filePath, zstdCompressSync('first\n'));
    const acquired = Promise.withResolvers<string>();
    const finish = Promise.withResolvers<void>();
    const active = withCodexCompressedRolloutReadView([{ filePath }], {}, async ([view]) => {
      acquired.resolve(view!.filePath);
      await finish.promise;
      return readFile(view!.filePath, 'utf8');
    });
    const firstPath = await acquired.promise;
    try {
      expect(await read()).toEqual({ path: firstPath, contents: 'first\n' });
      const replacement = join(root, 'replacement.zst');
      await writeFile(replacement, zstdCompressSync('next!\n'));
      await rename(replacement, filePath);
      const next = await read();
      expect(next.contents).toBe('next!\n');
      expect(next.path).not.toBe(firstPath);
      await expect(read()).resolves.toEqual(next);
      expect(await readFile(firstPath, 'utf8')).toBe('first\n');
    } finally { finish.resolve(); }
    await expect(active).resolves.toBe('first\n');
    await expect(readFile(firstPath)).rejects.toMatchObject({ code: 'ENOENT' });
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('removes idle scratch views as sequential acquisitions move through distinct rollouts', async () => {
  const root = await mkdtemp(join(tmpdir(), 'codex-rollout-view-test-'));
  try {
    const paths: string[] = [];
    for (let index = 0; index < 12; index += 1) {
      const filePath = join(root, `rollout-${index}.jsonl.zst`);
      const contents = `rollout ${index}\n`;
      await writeFile(filePath, zstdCompressSync(contents));
      paths.push(await withCodexCompressedRolloutReadView([{ filePath }], {}, async ([view]) => {
        expect(await readFile(view!.filePath, 'utf8')).toBe(contents);
        return view!.filePath;
      }));
    }
    const sizes = await Promise.all(paths.map(path => stat(path).then(info => info.size, (error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
      return 0;
    })));
    expect(sizes).toEqual([...Array(11).fill(0), Buffer.byteLength('rollout 11\n')]);

    await withCodexCompressedRolloutReadView([{ filePath: join(root, 'rollout-0.jsonl.zst') }], {}, async ([view]) => {
      expect(view!.filePath).not.toBe(paths[0]);
      expect(await readFile(view!.filePath, 'utf8')).toBe('rollout 0\n');
    });
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('unlinks a decoded root when child acquisition aborts and keeps the previous usable set', async () => {
  const root = await mkdtemp(join(tmpdir(), 'codex-rollout-view-test-'));
  const reads = vi.mocked(createReadStream);
  const createStream = reads.getMockImplementation()!;
  try {
    const previousPath = join(root, 'previous.jsonl.zst');
    const rootPath = join(root, 'root.jsonl.zst');
    const childPath = join(root, 'child.jsonl.zst');
    for (const filePath of [previousPath, rootPath, childPath]) {
      await writeFile(filePath, zstdCompressSync('transcript\n'));
    }
    const readPrevious = () => withCodexCompressedRolloutReadView([{ filePath: previousPath }], {}, async ([view]) => view!.filePath);
    const previousView = await readPrevious();
    const writes = vi.mocked(createWriteStream);
    const nextWrite = writes.mock.calls.length;
    const controller = new AbortController();
    reads.mockImplementation((...params) => {
      if (params[0] === childPath) controller.abort();
      return createStream(...params);
    });
    const read = vi.fn(async () => {});
    await expect(withCodexCompressedRolloutReadView(
      [{ filePath: rootPath }, { filePath: childPath }], { signal: controller.signal }, read,
    )).rejects.toMatchObject({ name: 'AbortError' });
    expect(read).not.toHaveBeenCalled();
    const [abandoned] = writes.mock.calls[nextWrite]!;
    expect(writes.mock.results[nextWrite]?.value.bytesWritten).toBe(Buffer.byteLength('transcript\n'));
    await expect(readFile(abandoned)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(readPrevious()).resolves.toBe(previousView);
    await expect(readFile(previousView, 'utf8')).resolves.toBe('transcript\n');
  } finally {
    reads.mockImplementation(createStream);
    await rm(root, { recursive: true, force: true });
  }
});

it.each([false, true])('detaches an abandoned fresh view after a late successful decode (joiner=%s)', async (joiner) => {
  const root = await mkdtemp(join(tmpdir(), 'codex-rollout-view-test-'));
  const stats = vi.mocked(stat);
  const readStat = stats.getMockImplementation()!;
  const finishStat = Promise.withResolvers<void>();
  const readyForStat = Promise.withResolvers<void>();
  const joinerStat = Promise.withResolvers<void>();
  let finalStatBlocked = false;
  const writes = vi.mocked(createWriteStream);
  const firstWrite = writes.mock.calls.length;
  try {
    const filePath = join(root, 'rollout.jsonl.zst');
    const contents = 'late completion\n';
    await writeFile(filePath, zstdCompressSync(contents));
    stats.mockImplementation(async (...params) => {
      const info = await readStat(...params);
      if (params[0] === filePath && writes.mock.results[firstWrite]?.value.bytesWritten === Buffer.byteLength(contents)) {
        if (finalStatBlocked) {
          setImmediate(joinerStat.resolve);
        } else {
          finalStatBlocked = true;
          readyForStat.resolve();
          await finishStat.promise;
        }
      }
      return info;
    });
    const controller = new AbortController();
    const original = withCodexCompressedRolloutReadView([{ filePath }], { signal: controller.signal }, async ([view]) => view!.filePath);
    await readyForStat.promise;
    const [abandoned] = writes.mock.calls[firstWrite]!;
    const joinerController = new AbortController();
    const joining = joiner ? withCodexCompressedRolloutReadView(
      [{ filePath }], { signal: joinerController.signal }, async ([view]) => view!.filePath,
    ) : undefined;
    if (joining) await joinerStat.promise;
    controller.abort();
    await expect(original).rejects.toMatchObject({ name: 'AbortError' });
    if (joining) {
      await expect(readFile(abandoned, 'utf8')).resolves.toBe(contents);
      joinerController.abort();
      await expect(joining).rejects.toMatchObject({ name: 'AbortError' });
    }
    finishStat.resolve();
    const reopened = await withCodexCompressedRolloutReadView([{ filePath }], {}, async ([view]) => {
      expect(await readFile(view!.filePath, 'utf8')).toBe(contents);
      return view!.filePath;
    });
    expect(reopened).not.toBe(abandoned);
    await expect.poll(async () => readFile(abandoned).then(() => null, (error: NodeJS.ErrnoException) => error.code)).toBe('ENOENT');
  } finally {
    finishStat.resolve();
    stats.mockImplementation(readStat);
    await rm(root, { recursive: true, force: true });
  }
});
