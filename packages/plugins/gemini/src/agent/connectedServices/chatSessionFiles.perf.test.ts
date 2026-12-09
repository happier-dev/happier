import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const fsStats = vi.hoisted(() => ({
  openCalls: 0,
  readdirCalls: 0,
  activeOpens: 0,
  peakConcurrentOpens: 0,
  openDelayMs: 0,
  reset() {
    this.openCalls = 0;
    this.readdirCalls = 0;
    this.activeOpens = 0;
    this.peakConcurrentOpens = 0;
    this.openDelayMs = 0;
  },
}));

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    open: (async (...args: Parameters<typeof actual.open>) => {
      fsStats.openCalls += 1;
      fsStats.activeOpens += 1;
      if (fsStats.activeOpens > fsStats.peakConcurrentOpens) {
        fsStats.peakConcurrentOpens = fsStats.activeOpens;
      }
      try {
        if (fsStats.openDelayMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, fsStats.openDelayMs));
        }
        return await actual.open(...args);
      } finally {
        fsStats.activeOpens -= 1;
      }
    }) as typeof actual.open,
    readdir: (async (...args: Parameters<typeof actual.readdir>) => {
      fsStats.readdirCalls += 1;
      return await actual.readdir(...args);
    }) as typeof actual.readdir,
  };
});

import { findGeminiChatSessionFile } from './chatSessionFiles.js';

const roots: string[] = [];

afterEach(async () => {
  fsStats.reset();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe('findGeminiChatSessionFile performance cost contract', () => {
  it('checks filename-matching files in cwdSlug directly without reading unrelated sessions or sibling projects', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-gemini-resume-perf-'));
    roots.push(root);
    const geminiDir = join(root, '.gemini');
    const activeChats = join(geminiDir, 'tmp', 'active-proj', 'chats');
    await mkdir(activeChats, { recursive: true });
    await writeFile(join(geminiDir, 'projects.json'), JSON.stringify({ projects: { '/repo': 'active-proj' } }));

    // 80 older unrelated sessions in the active project (sorted alphabetically BEFORE target)
    for (let i = 0; i < 80; i += 1) {
      const hex = i.toString(16).padStart(8, '0');
      await writeFile(
        join(activeChats, `session-2025-01-01T00-00-${String(i).padStart(2, '0')}-${hex}.jsonl`),
        `${JSON.stringify({ sessionId: `${hex}-0000-0000-0000-000000000000`, projectHash: 'active-proj' })}\n`,
      );
    }
    const targetSessionId = 'deadbeef-546e-4a3b-a6c2-4c1d6109f210';
    const targetPath = join(activeChats, 'session-2026-12-08T12-00-00-deadbeef.jsonl');
    await writeFile(targetPath, `${JSON.stringify({ sessionId: targetSessionId, projectHash: 'active-proj' })}\n`);

    // 20 unrelated sibling projects
    for (let p = 0; p < 20; p += 1) {
      const siblingChats = join(geminiDir, 'tmp', `other-proj-${String(p).padStart(2, '0')}`, 'chats');
      await mkdir(siblingChats, { recursive: true });
      await writeFile(
        join(siblingChats, `session-2025-02-01-aaaaaaaa.jsonl`),
        `${JSON.stringify({ sessionId: `aaaaaaaa-0000-0000-0000-${String(p).padStart(12, '0')}` })}\n`,
      );
    }

    fsStats.reset();
    const match = await findGeminiChatSessionFile({ geminiDir, sessionId: targetSessionId, cwd: '/repo' });

    expect(match).toEqual({ filePath: targetPath, projectSlug: 'active-proj' });
    // Should open ONLY the filename-matching file in active-proj (1 open, not 81)
    expect(fsStats.openCalls).toBeLessThanOrEqual(2);
    // Should read ONLY active-proj/chats (1 readdir, not 22 across all sibling projects)
    expect(fsStats.readdirCalls).toBeLessThanOrEqual(2);
  });

  it('uses bounded concurrency when falling back to non-filename-matched sessions in cwdSlug', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-gemini-resume-fallback-perf-'));
    roots.push(root);
    const geminiDir = join(root, '.gemini');
    const activeChats = join(geminiDir, 'tmp', 'active-proj', 'chats');
    await mkdir(activeChats, { recursive: true });
    await writeFile(join(geminiDir, 'projects.json'), JSON.stringify({ projects: { '/repo': 'active-proj' } }));

    for (let i = 0; i < 20; i += 1) {
      await writeFile(
        join(activeChats, `session-custom-${String(i).padStart(2, '0')}.jsonl`),
        `${JSON.stringify({ sessionId: `other-${i}` })}\n`,
      );
    }
    const targetSessionId = 'cafebabe-1111-2222-3333-444444444444';
    const targetPath = join(activeChats, 'session-custom-99.jsonl');
    await writeFile(targetPath, `${JSON.stringify({ sessionId: targetSessionId })}\n`);

    fsStats.reset();
    fsStats.openDelayMs = 15;
    const match = await findGeminiChatSessionFile({ geminiDir, sessionId: targetSessionId, cwd: '/repo' });

    expect(match).toEqual({ filePath: targetPath, projectSlug: 'active-proj' });
    expect(fsStats.peakConcurrentOpens).toBeGreaterThanOrEqual(3);
    expect(fsStats.peakConcurrentOpens).toBeLessThanOrEqual(16);
  });

  it('falls back across sibling projects when cwdSlug does not contain the target session', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-gemini-resume-cross-proj-'));
    roots.push(root);
    const geminiDir = join(root, '.gemini');
    const activeChats = join(geminiDir, 'tmp', 'active-proj', 'chats');
    const otherChats = join(geminiDir, 'tmp', 'other-proj', 'chats');
    await mkdir(activeChats, { recursive: true });
    await mkdir(otherChats, { recursive: true });
    await writeFile(join(geminiDir, 'projects.json'), JSON.stringify({ projects: { '/repo': 'active-proj' } }));

    const targetSessionId = '12345678-aaaa-bbbb-cccc-dddddddddddd';
    const targetPath = join(otherChats, 'session-2026-12-08-12345678.jsonl');
    await writeFile(targetPath, `${JSON.stringify({ sessionId: targetSessionId })}\n`);

    fsStats.reset();
    const match = await findGeminiChatSessionFile({ geminiDir, sessionId: targetSessionId, cwd: '/repo' });

    expect(match).toEqual({ filePath: targetPath, projectSlug: 'other-proj' });
    expect(fsStats.openCalls).toBe(1);
  });
});
