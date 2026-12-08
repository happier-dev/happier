import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { readJsonlSessionLastActivityMs, scanJsonlSessionFile } from './boundedJsonlScanner.js';

const tempDirs = new Set<string>();

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all([...tempDirs].map((dir) => rm(dir, { recursive: true, force: true })));
  tempDirs.clear();
});

function buildLargeSessionJsonl(middleLineCount: number): string {
  const lines: string[] = [];
  lines.push(
    JSON.stringify({
      type: 'session',
      id: 'sess-perf-1',
      cwd: '/repo/app',
      timestamp: '2026-12-01T10:00:00.000Z',
    }),
  );
  lines.push(
    JSON.stringify({
      type: 'title',
      title: 'Optimize plugin scanner',
      timestamp: '2026-12-01T10:00:01.000Z',
    }),
  );
  lines.push(
    JSON.stringify({
      type: 'user',
      message: { role: 'user', content: 'First prompt text' },
      timestamp: '2026-12-01T10:00:02.000Z',
    }),
  );

  for (let i = 0; i < middleLineCount; i += 1) {
    lines.push(
      JSON.stringify({
        type: 'assistant',
        message: { role: 'assistant', content: `Intermediate output chunk ${i} ${'x'.repeat(250)}` },
        timestamp: `2026-12-01T10:${String(Math.floor(i / 60)).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}.000Z`,
      }),
    );
  }

  lines.push(
    JSON.stringify({
      type: 'user',
      message: { role: 'user', content: 'Latest user message' },
      timestamp: '2026-12-01T11:59:58.000Z',
    }),
  );
  lines.push(
    JSON.stringify({
      type: 'assistant',
      message: { role: 'assistant', content: 'Done.' },
      timestamp: '2026-12-01T12:00:00.000Z',
    }),
  );

  return `${lines.join('\n')}\n`;
}

describe('boundedJsonlScanner cost contracts', () => {
  it('reads lastActivityAtMs by scanning tail lines backward (1 JSON.parse instead of all 200+ tail lines)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'happier-jsonl-cost-'));
    tempDirs.add(dir);
    const filePath = join(dir, 'session.jsonl');
    await writeFile(filePath, buildLargeSessionJsonl(250), 'utf8');

    const parseSpy = vi.spyOn(JSON, 'parse');
    const lastActivityAtMs = await readJsonlSessionLastActivityMs(filePath);

    expect(lastActivityAtMs).toBe(Date.parse('2026-12-01T12:00:00.000Z'));
    // Backward tail scan parses only the last timestamped line (1), NOT all 255 lines in the 256 KB tail.
    expect(parseSpy.mock.calls.length).toBeLessThanOrEqual(3);
  });

  it('scans a full session descriptor in O(1) parsed lines when head and tail facts appear near the boundaries', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'happier-jsonl-scan-cost-'));
    tempDirs.add(dir);
    const filePath = join(dir, 'session.jsonl');
    await writeFile(filePath, buildLargeSessionJsonl(250), 'utf8');

    const parseSpy = vi.spyOn(JSON, 'parse');
    const descriptor = await scanJsonlSessionFile(filePath);

    expect(descriptor).toEqual({
      filePath,
      sessionId: 'sess-perf-1',
      cwd: '/repo/app',
      createdAtMs: Date.parse('2026-12-01T10:00:00.000Z'),
      title: 'Optimize plugin scanner',
      firstUserMessage: 'First prompt text',
      lastUserMessage: 'Latest user message',
      lastActivityAtMs: Date.parse('2026-12-01T12:00:00.000Z'),
    });
    // Head finds header + title + firstUserMessage in 3 lines; tail finds lastActivity + lastUserMessage in 2 lines.
    // Previously parsed 200+ head lines TWICE plus 255 tail lines (= 650+ JSON.parse calls)!
    expect(parseSpy.mock.calls.length).toBeLessThanOrEqual(10);
  });
});
