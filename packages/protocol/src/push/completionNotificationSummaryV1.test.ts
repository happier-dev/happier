import { describe, expect, it } from 'vitest';

import {
  buildCompletionNotificationSummaryBody,
  buildCompletionNotificationSummaryLines,
  buildCompletionNotificationSummaryV1,
  buildStrictLocalOnlyNotificationBody,
  deriveCompletionNotificationDoneText,
  sanitizeStrictLocalOnlySummary,
} from './completionNotificationSummaryV1.js';

describe('strict local-only notification sanitizer', () => {
  it('keeps a natural-language summary and drops code, paths and commands', () => {
    expect(sanitizeStrictLocalOnlySummary('Tests pass in src/auth/session.ts after the fix.'))
      .toBe('Tests pass in after the fix.');
    expect(sanitizeStrictLocalOnlySummary('Ran `pnpm test` and everything passed.'))
      .toBe('Ran and everything passed.');
    expect(sanitizeStrictLocalOnlySummary('See https://example.com/build/123 for details'))
      .toBe('See for details');
    expect(sanitizeStrictLocalOnlySummary('TOKEN=abc123secret and API_KEY=xyz'))
      .toBe('and');
  });

  it('rejects diff and log-shaped content', () => {
    expect(sanitizeStrictLocalOnlySummary('@@ -1,4 +1,8 @@')).toBeNull();
    expect(sanitizeStrictLocalOnlySummary('+const secret = "x"')).toBeNull();
    expect(sanitizeStrictLocalOnlySummary('```ts\nconsole.log("x")\n```')).toBeNull();
    expect(sanitizeStrictLocalOnlySummary('{{{{{')).toBeNull();
  });

  it('builds only a status and a sanitized one-line summary', () => {
    expect(buildStrictLocalOnlyNotificationBody({
      status: 'completed',
      summaryText: 'Tests pass in src/auth/session.ts after the fix.',
    })).toBe('Completed · Tests pass in after the fix.');
    expect(buildStrictLocalOnlyNotificationBody({ status: 'approval_waiting' }))
      .toBe('Approval waiting');
    expect(buildStrictLocalOnlyNotificationBody({
      status: 'failed',
      summaryText: 'src/daemon/startDaemon.ts: command timed out',
    })).toBe('Failed · command timed out');
  });
});

describe('completion notification summary', () => {
  it('renders three stable lines with change stats, outcome and next action', () => {
    const summary = {
      v: 1 as const,
      filesChanged: 3,
      linesAdded: 120,
      linesRemoved: 45,
      whatDone: 'Implemented the notification quick actions',
      nextActionLabel: 'コミットして完了',
      nextActionPrompt: 'コミットして完了',
    };
    expect(buildCompletionNotificationSummaryLines(summary)).toEqual([
      '3 files changed (+120/−45 lines)',
      'Done: Implemented the notification quick actions',
      'Next: コミットして完了',
    ]);
    expect(buildCompletionNotificationSummaryBody(summary).split('\n')).toHaveLength(3);
  });

  it('states when the working tree is unavailable or clean', () => {
    expect(buildCompletionNotificationSummaryLines({
      v: 1, filesChanged: null, linesAdded: null, linesRemoved: null,
      whatDone: 'Nothing to do', nextActionLabel: null, nextActionPrompt: null,
    })[0]).toBe('Working-tree size unavailable');
    expect(buildCompletionNotificationSummaryLines({
      v: 1, filesChanged: 0, linesAdded: 0, linesRemoved: 0,
      whatDone: 'Nothing to do', nextActionLabel: null, nextActionPrompt: null,
    })[0]).toBe('No working-tree changes');
  });

  it('derives one clean done line from turn text', () => {
    expect(deriveCompletionNotificationDoneText('## Done\n- Implemented **quick actions** in the composer. More detail follows.'))
      .toBe('Implemented quick actions in the composer.');
    expect(deriveCompletionNotificationDoneText('```ts\nconst x = 1\n```')).toBe('Turn completed');
    expect(deriveCompletionNotificationDoneText(null)).toBe('Turn completed');
  });

  it('builds the three-line summary from turn text, scm totals and a quick prompt', () => {
    const summary = buildCompletionNotificationSummaryV1({
      assistantText: 'Implemented the notification quick actions. Tests are next.',
      filesChanged: 4,
      linesAdded: 90,
      linesRemoved: 12,
      nextAction: { label: 'テスト実行して', prompt: 'テストを実行して' },
    });
    expect(summary).toMatchObject({
      v: 1,
      filesChanged: 4,
      linesAdded: 90,
      linesRemoved: 12,
      whatDone: 'Implemented the notification quick actions.',
      nextActionLabel: 'テスト実行して',
      nextActionPrompt: 'テストを実行して',
    });
  });
});
