import { appendFile, lstat, mkdir, mkdtemp, open, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createDayPartitionedJsonl } from './dayPartitionedJsonl';

// Count calls at the filesystem boundary while running the real filesystem operations.
vi.mock('node:fs/promises', async importOriginal => {
  const fs = await importOriginal<typeof import('node:fs/promises')>();
  return { ...fs, lstat: vi.fn(fs.lstat), open: vi.fn(fs.open) };
});

const directories: string[] = [];
afterEach(async () => { await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true }))); });
async function fixture(durability?: 'cache') {
  const root = await mkdtemp(join(tmpdir(), 'happier-day-journal-'));
  directories.push(root);
  const directory = join(root, 'journal');
  await mkdir(directory, { mode: 0o700 });
  const store = await createDayPartitionedJsonl({ directory, ...{ durability }, prefix: 'events', nowMs: () => Date.UTC(2026, 9, 10, 12),
    timestamp: (row: { at: number; value: string }) => row.at,
    parse: (value) => {
      if (typeof value !== 'object' || value === null || !('at' in value) || !('value' in value)
        || typeof value.at !== 'number' || typeof value.value !== 'string') return null;
      return { at: value.at, value: value.value };
    } });
  return { root, directory, store };
}

describe('day-partitioned JSONL', () => {
  it('appends and rotates cache partitions without syncing and with fewer steady-state filesystem calls', async () => {
    const { directory, store } = await fixture('cache');
    const first = { at: Date.UTC(2026, 9, 10), value: 'first' };
    const next = { at: first.at + 60_000, value: 'next' };
    const rotated = { at: Date.UTC(2026, 9, 11), value: 'rotated' };
    const probe = await open(directory, 'r');
    const sync = vi.spyOn(Object.getPrototypeOf(probe), 'sync');
    await probe.close();
    const counts = async (record: typeof first) => {
      sync.mockClear();
      vi.mocked(open).mockClear();
      vi.mocked(lstat).mockClear();
      await store.append(record);
      return { sync: sync.mock.calls.length, open: vi.mocked(open).mock.calls.length,
        lstat: vi.mocked(lstat).mock.calls.length };
    };
    try {
      const initial = await counts(first);
      const steady = await counts(next);
      const rotation = await counts(rotated);
      expect(await store.read(first.at)).toEqual([first, next, rotated]);
      expect(await store.read(rotated.at)).toEqual([rotated]);
      expect({ initialSync: initial.sync, steady, rotationSync: rotation.sync }).toEqual({
        initialSync: 0, steady: { sync: 0, open: 1, lstat: 2 }, rotationSync: 0,
      });
    } finally { sync.mockRestore(); }
  });

  it('appends to protected UTC partitions and skips corrupt or incomplete rows without losing later appends', async () => {
    const { directory, store } = await fixture();
    const first = { at: Date.UTC(2026, 9, 10), value: 'first' };
    await store.append(first);
    expect(await store.read(first.at)).toEqual([first]);
    const path = join(directory, 'events-2026-10-10.jsonl');
    await appendFile(path, 'not-json\n{"at":5}\n{"at":');
    await store.append({ at: first.at + 60_000, value: 'after tear' });
    await appendFile(path, `${JSON.stringify({ at: first.at + 120_000, value: 'future', unknown: true })}\n`);
    await appendFile(path, JSON.stringify({ at: first.at + 180_000, value: 'no newline' }));
    expect(await store.read(first.at)).toEqual([first, { at: first.at + 60_000, value: 'after tear' },
      { at: first.at + 120_000, value: 'future' }]);
    if (process.platform !== 'win32') {
      expect((await stat(directory)).mode & 0o777).toBe(0o700);
      expect((await stat(path)).mode & 0o777).toBe(0o600);
    }
    expect(await readFile(path, 'utf8')).toContain('after tear');
  });

  it('prunes whole owned partitions and preserves the partially retained UTC day and unrelated files', async () => {
    const { directory, store } = await fixture();
    await store.append({ at: Date.UTC(2026, 9, 2), value: 'old' });
    await store.append({ at: Date.UTC(2026, 9, 3), value: 'retained day' });
    await writeFile(join(directory, 'other-2026-10-01.jsonl'), 'unrelated');
    await store.pruneOlderThan(7);
    expect(await store.read(0)).toEqual([{ at: Date.UTC(2026, 9, 3), value: 'retained day' }]);
    expect(await readFile(join(directory, 'other-2026-10-01.jsonl'), 'utf8')).toBe('unrelated');
    await expect(stat(join(directory, 'events-2026-10-02.jsonl'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it.skipIf(process.platform === 'win32').each([undefined, 'cache'] as const)('refuses a partition symlink before disclosure or append (%s)', async durability => {
    const { root, directory, store } = await fixture(durability);
    const external = join(root, 'external');
    await writeFile(external, '{"at":1,"value":"secret"}\n', { mode: 0o600 });
    await symlink(external, join(directory, 'events-2026-10-10.jsonl'));
    await expect(store.read(0)).rejects.toThrow(/symbolic link/);
    await expect(store.append({ at: Date.UTC(2026, 9, 10), value: 'write' })).rejects.toThrow(/symbolic link/);
    expect(await readFile(external, 'utf8')).toBe('{"at":1,"value":"secret"}\n');
  });
});
