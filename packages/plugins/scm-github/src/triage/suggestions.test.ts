import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as diffHunks from '@happier-dev/protocol/diff/hunks';
import { projectGithubSuggestions } from './suggestions.js';

vi.mock('@happier-dev/protocol/diff/hunks', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@happier-dev/protocol/diff/hunks')>();
  return {
    ...actual,
    parseUnifiedDiffHunks: vi.fn(actual.parseUnifiedDiffHunks),
  };
});

beforeEach(() => {
  vi.mocked(diffHunks.parseUnifiedDiffHunks).mockClear();
});

const comment = {
  path: 'file.ts', originalLine: 2, originalStartLine: null, outdated: false,
  originalCommit: { oid: 'a'.repeat(40) }, commit: { oid: 'b'.repeat(40) }, line: 99,
  diffHunk: '@@ -1,2 +1,2 @@\n context\n-old\n+original',
  body: '```suggestion\nreplacement\n```',
};

describe('GitHub suggestion snapshots', () => {
  it('keeps a carriage return that is content on a line with no terminal newline', () => {
    expect(projectGithubSuggestions({ ...comment,
      diffHunk: '@@ -1,2 +1,2 @@\n context\n-old\n+original\r\n\\ No newline at end of file' }, 'RIGHT'))
      .toMatchObject([{ originalLines: ['original\r'] }]);
  });
  it('uses the fenced block’s content indentation for an indented suggestion', () => {
    expect(projectGithubSuggestions({ ...comment, body: '  ```suggestion\n    nested();\n  ```' }, 'RIGHT'))
      .toMatchObject([{ replacement: '  nested();' }]);
  });
  it('retains deletion and multiple complete alternatives on the original commit', () => {
    expect(projectGithubSuggestions({ ...comment, body: '```suggestion\n```\n```suggestion\nother\n```' }, 'RIGHT'))
      .toMatchObject([{ commitOid: 'a'.repeat(40), startLine: 2, endLine: 2, originalLines: ['original'], replacement: '' },
        { replacement: 'other' }]);
  });
  it.each([
    { ...comment, body: '```suggestion\nunfinished' },
    { ...comment, body: '````text\n```suggestion\nexample\n```\n````' },
    { ...comment, originalLine: 3 },
    { ...comment, originalCommit: null },
  ])('omits incomplete or unbound suggestion snapshots', row => {
    expect(projectGithubSuggestions(row, 'RIGHT')).toEqual([]);
  });
  it('does not reinterpret a left-side review range as checkout lines', () => {
    expect(projectGithubSuggestions(comment, 'LEFT')).toEqual([]);
  });
  it('skips parseUnifiedDiffHunks completely for non-suggestion PR review comments', () => {
    const parseSpy = vi.mocked(diffHunks.parseUnifiedDiffHunks);
    parseSpy.mockClear();

    const nonSuggestionBodies = [
      'Looks good to me!',
      'Can we rename this variable for clarity?',
      '```ts\nconst x = 1;\n```',
      '````text\n```suggestion\nexample\n```\n````',
      '```suggestion\nunfinished',
    ];
    for (let i = 0; i < 4; i += 1) {
      for (const body of nonSuggestionBodies) {
        expect(projectGithubSuggestions({ ...comment, body }, 'RIGHT')).toEqual([]);
      }
    }
    expect(parseSpy).toHaveBeenCalledTimes(0);

    expect(projectGithubSuggestions(comment, 'RIGHT')).toMatchObject([
      { originalLines: ['original'], replacement: 'replacement' },
    ]);
    expect(parseSpy).toHaveBeenCalledTimes(1);
  });
});
