import { afterEach, describe, expect, it, vi } from 'vitest';

import { parseClaudeUsageLimitReset } from './auth/services/runtime/reset.js';
import { parseClaudeTaskNotification } from './transcripts/taskNotification.js';
import { readClaudeVisibleLocalCommand } from './transcripts/visibility.js';

const ORIGINAL_DTF = Intl.DateTimeFormat;
const ORIGINAL_REGEXP = globalThis.RegExp;

afterEach(() => {
  Object.defineProperty(Intl, 'DateTimeFormat', {
    value: ORIGINAL_DTF,
    writable: true,
    configurable: true,
  });
  vi.stubGlobal('RegExp', ORIGINAL_REGEXP);
  vi.restoreAllMocks();
});

describe('W62 claude perf cost contracts', () => {
  it('caches Intl.DateTimeFormat per timeZone in parseClaudeUsageLimitReset and invalidates on constructor swap', () => {
    let constructions = 0;
    const SpyDtf = function (
      this: unknown,
      locales?: string | string[],
      options?: Intl.DateTimeFormatOptions,
    ) {
      constructions += 1;
      return new ORIGINAL_DTF(locales, options);
    } as unknown as typeof Intl.DateTimeFormat;
    Object.defineProperty(Intl, 'DateTimeFormat', {
      value: SpyDtf,
      writable: true,
      configurable: true,
    });

    const nowMs = Date.UTC(2026, 5, 10, 14, 0, 0);
    const body = { result: 'You have hit your limit · resets 6pm (America/New_York)' };
    const first = parseClaudeUsageLimitReset({ nowMs, body });
    expect(first.resetAtMs).not.toBeNull();
    for (let i = 0; i < 40; i += 1) {
      const next = parseClaudeUsageLimitReset({ nowMs, body });
      expect(next.resetAtMs).toBe(first.resetAtMs);
    }
    // Pre-fix: 2+ constructions per call (~82+). Post-fix: 1 construction per timeZone.
    expect(constructions).toBe(1);

    // Swap constructor -> cache must invalidate
    let swappedCount = 0;
    const SwappedDtf = function (
      this: unknown,
      locales?: string | string[],
      options?: Intl.DateTimeFormatOptions,
    ) {
      swappedCount += 1;
      return new ORIGINAL_DTF(locales, options);
    } as unknown as typeof Intl.DateTimeFormat;
    Object.defineProperty(Intl, 'DateTimeFormat', {
      value: SwappedDtf,
      writable: true,
      configurable: true,
    });
    const afterSwap = parseClaudeUsageLimitReset({ nowMs, body });
    expect(afterSwap.resetAtMs).toBe(first.resetAtMs);
    expect(swappedCount).toBe(1);
  });

  it('compiles zero dynamic RegExp objects in parseClaudeTaskNotification and readClaudeVisibleLocalCommand', () => {
    let regexCompilations = 0;
    const SpyRegExp = function (pattern: string | RegExp, flags?: string) {
      regexCompilations += 1;
      return new ORIGINAL_REGEXP(pattern, flags);
    } as unknown as RegExpConstructor;
    SpyRegExp.prototype = ORIGINAL_REGEXP.prototype;
    vi.stubGlobal('RegExp', SpyRegExp);

    const notificationRow = {
      type: 'user',
      uuid: 'u-1',
      message: {
        content: '<task-notification><task-id>t-1</task-id><tool-use-id>tu-1</tool-use-id><status>completed</status><summary>Done</summary><result>OK</result></task-notification>',
      },
    };
    const slashRow = {
      type: 'user',
      message: {
        content: '<command-name>/review</command-name><command-args>--strict &amp; fast</command-args>',
      },
    } as Parameters<typeof readClaudeVisibleLocalCommand>[0];

    for (let i = 0; i < 30; i += 1) {
      const parsed = parseClaudeTaskNotification(notificationRow);
      expect(parsed?.taskId).toBe('t-1');
      expect(parsed?.status).toBe('completed');
      expect(readClaudeVisibleLocalCommand(slashRow)).toEqual({ kind: 'slash_command', text: '/review --strict & fast' });
    }
    expect(regexCompilations).toBe(0);
  });
});
