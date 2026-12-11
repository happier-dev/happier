import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const state = vi.hoisted(() => ({
  inFlight: 0,
  maxInFlight: 0,
  trackPrefix: '',
}));

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    readFile: vi.fn(async (...args: Parameters<typeof actual.readFile>) => {
      const target = String(args[0]);
      if (state.trackPrefix && target.includes(state.trackPrefix) && target.endsWith('.json')) {
        state.inFlight += 1;
        state.maxInFlight = Math.max(state.maxInFlight, state.inFlight);
        await new Promise((r) => setTimeout(r, 20));
        state.inFlight -= 1;
      }
      return await (actual.readFile as (...a: unknown[]) => Promise<unknown>)(...args);
    }),
  };
});

import { geminiExternalSessionsContribution } from './contribution.js';

const roots: string[] = [];
afterEach(async () => {
  state.inFlight = 0;
  state.maxInFlight = 0;
  state.trackPrefix = '';
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('Gemini load() preferred transcript concurrency cost contract (W88-P6 W3)', () => {
  it('reads multiple preferred-prefix transcripts concurrently while preserving exact session match', async () => {
    const root = await mkdtemp(join(tmpdir(), 'w88-gemini-'));
    roots.push(root);
    const chats = join(root, 'tmp', 'proj-a', 'chats');
    await mkdir(chats, { recursive: true });
    state.trackPrefix = 'session-2026-01-';

    const targetId = '12345678-target-full-session-id';
    for (let i = 0; i < 6; i += 1) {
      const sessionId = i === 5 ? targetId : `12345678-other-session-${i}`;
      await writeFile(
        join(chats, `session-2026-01-0${i + 1}T00-00-12345678.json`),
        JSON.stringify({
          sessionId,
          projectHash: 'proj-a',
          startTime: '2026-01-01T00:00:00.000Z',
          lastUpdated: '2026-01-01T00:01:00.000Z',
          messages: [
            { id: 'm1', timestamp: '2026-01-01T00:00:01.000Z', type: 'user', content: `hello ${i}` },
          ],
        }),
      );
    }

    const result = await geminiExternalSessionsContribution.pageTranscript({
      source: { kind: 'geminiConfigDir', configDir: root },
      remoteSessionId: targetId,
      direction: 'backward',
      maxItems: 10,
      signal: new AbortController().signal,
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.items).toHaveLength(1);
    }
    expect(state.maxInFlight).toBeGreaterThanOrEqual(4);
  });
});
