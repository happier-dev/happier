import { describe, expect, it } from 'vitest';

import { MAX_CLAUDE_IDLE_RELEASE_TIMEOUT_MINUTES, readClaudeIdleReleaseMs } from './idleRelease.js';

type Settings = Parameters<typeof readClaudeIdleReleaseMs>[0];
const stored = (values: Readonly<Record<string, unknown>>) =>
  ({ get: async (key: string) => values[key] ?? null }) as unknown as Settings;

describe('the stored choice to end idle Claude processes', () => {
  it.each([
    { values: {}, expected: null },
    { values: { claudeRemoteIdleReclaimTimeoutMinutes: 5 }, expected: null },
    { values: { claudeRemoteIdleReclaimEnabled: true }, expected: 30 * 60_000 },
    { values: { claudeRemoteIdleReclaimEnabled: true, claudeRemoteIdleReclaimTimeoutMinutes: 5 }, expected: 5 * 60_000 },
    { values: { claudeRemoteIdleReclaimEnabled: true, claudeRemoteIdleReclaimTimeoutMinutes: MAX_CLAUDE_IDLE_RELEASE_TIMEOUT_MINUTES + 1 }, expected: 30 * 60_000 },
  ])('reads $values as $expected ms', async ({ values, expected }) => {
    await expect(readClaudeIdleReleaseMs(stored(values))).resolves.toBe(expected);
  });

  it('keeps processes running when the settings cannot be read', async () => {
    await expect(readClaudeIdleReleaseMs({ get: async () => { throw new Error('offline'); } } as unknown as Settings)).resolves.toBeNull();
  });
});
