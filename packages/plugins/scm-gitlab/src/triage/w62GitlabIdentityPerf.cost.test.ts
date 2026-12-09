import { afterEach, describe, expect, it, vi } from 'vitest';
import { readGitlabProjectPath } from './identity.js';

const ORIGINAL_REGEXP = globalThis.RegExp;

afterEach(() => {
  vi.stubGlobal('RegExp', ORIGINAL_REGEXP);
  vi.restoreAllMocks();
});

describe('W62 scm-gitlab identity perf cost contract', () => {
  it('compiles zero dynamic RegExp objects when falling back to web_url in readGitlabProjectPath', () => {
    let regexCompilations = 0;
    const SpyRegExp = function (pattern: string | RegExp, flags?: string) {
      regexCompilations += 1;
      return new ORIGINAL_REGEXP(pattern, flags);
    } as unknown as RegExpConstructor;
    SpyRegExp.prototype = ORIGINAL_REGEXP.prototype;
    vi.stubGlobal('RegExp', SpyRegExp);

    for (let i = 0; i < 50; i += 1) {
      expect(
        readGitlabProjectPath('merge-request', {
          web_url: `https://gitlab.example.com/Org/Sub/Repo/-/merge_requests/${i + 1}`,
        }),
      ).toBe('org/sub/repo');
      expect(
        readGitlabProjectPath('issue', {
          web_url: `https://gitlab.example.com/Org/Repo/issues/${i + 1}`,
        }),
      ).toBe('org/repo');
    }
    expect(regexCompilations).toBe(0);
  });
});
