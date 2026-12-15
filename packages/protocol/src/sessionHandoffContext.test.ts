import { describe, expect, it } from 'vitest';

import {
  SessionHandoffContextV1Schema,
  WorkspaceGitBaselineV1Schema,
  WorkspaceHandoffFactsV1Schema,
} from './sessionHandoffContext';

describe('session handoff context contracts', () => {
  it('parses source-labelled structured handoff notes and rejects excess or malformed entries', () => {
    const parsed = SessionHandoffContextV1Schema.parse({
      v: 1,
      goals: [{ text: 'Ship safely', source: 'user', confirmed: true }],
      constraints: [{ text: 'No secrets', source: 'user' }],
      nextSteps: [{ text: 'Run tests', source: 'agent' }],
      decisions: [{ text: 'Keep local', source: 'user', confirmed: true }],
      openQuestions: [{ text: 'Windows?', source: 'user' }],
    });
    expect(parsed.constraints?.[0]?.source).toBe('user');

    expect(SessionHandoffContextV1Schema.safeParse({
      v: 1,
      goals: [{ text: 'x', source: 'system' }],
    }).success).toBe(false);
    expect(SessionHandoffContextV1Schema.safeParse({
      v: 1,
      goals: Array.from({ length: 51 }, (_, i) => ({ text: `goal ${i}`, source: 'user' })),
    }).success).toBe(false);
  });

  it('validates workspace baseline and facts summaries', () => {
    expect(WorkspaceGitBaselineV1Schema.safeParse({
      v: 1,
      head: null,
      staged: [],
      unstaged: ['a.ts'],
      untracked: [],
    }).success).toBe(true);

    expect(WorkspaceHandoffFactsV1Schema.safeParse({
      v: 1,
      status: 'ok',
      head: 'abc',
      staged: { count: 0, files: [] },
      unstaged: { count: 1, files: ['a.ts'] },
      untracked: { count: 0, files: [] },
      truncated: false,
      baseline: { available: false },
    }).success).toBe(true);
    expect(WorkspaceHandoffFactsV1Schema.safeParse({
      v: 1,
      status: 'timeout',
    }).success).toBe(true);
  });
});
