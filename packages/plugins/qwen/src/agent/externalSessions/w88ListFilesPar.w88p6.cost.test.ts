import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const state = vi.hoisted(() => ({
  inFlight: 0,
  maxInFlight: 0,
  trackedDirs: new Set<string>(),
}));

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    readdir: vi.fn(async (...args: Parameters<typeof actual.readdir>) => {
      const target = String(args[0]);
      if (state.trackedDirs.has(target)) {
        state.inFlight += 1;
        state.maxInFlight = Math.max(state.maxInFlight, state.inFlight);
        await new Promise((r) => setTimeout(r, 20));
        state.inFlight -= 1;
      }
      return await (actual.readdir as (...a: unknown[]) => Promise<unknown>)(...args);
    }),
  };
});

import { listQwenFiles, resolveQwenSource } from './source.js';

const roots: string[] = [];
afterEach(async () => {
  state.inFlight = 0;
  state.maxInFlight = 0;
  state.trackedDirs.clear();
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('Qwen listQwenFiles active/archived concurrency cost contract (W88-P6 W4)', () => {
  it('scans chats/ and chats/archive/ concurrently per project', async () => {
    const root = await mkdtemp(join(tmpdir(), 'w88-qwen-'));
    roots.push(root);
    const chats = join(root, 'projects', 'proj-a', 'chats');
    const archive = join(chats, 'archive');
    await mkdir(archive, { recursive: true });
    await writeFile(join(chats, '11111111-1111-4111-8111-111111111111.jsonl'), '{}\n');
    await writeFile(join(archive, '22222222-2222-4222-8222-222222222222.jsonl'), '{}\n');

    const source = resolveQwenSource({ kind: 'qwenRuntimeDir', runtimeDir: root }, {});
    const realChats = join(source.runtimeDir, 'projects', 'proj-a', 'chats');
    state.trackedDirs.add(realChats);
    state.trackedDirs.add(join(realChats, 'archive'));

    const files = await listQwenFiles(source, new AbortController().signal);
    expect(files).toHaveLength(2);
    expect(files.some((f) => !f.archived)).toBe(true);
    expect(files.some((f) => f.archived)).toBe(true);
    expect(state.maxInFlight).toBeGreaterThanOrEqual(2);
  });
});
