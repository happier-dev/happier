import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createPullRequestComparisonPageReader, readPullRequestComparison, readPullRequestComparisonHead } from './readPullRequestComparisonPage';

describe('hosted comparison unified evidence', () => {
  it('uses a fork PR source inventory and exact endpoints instead of a stale local base', async () => {
    const source = { kind: 'pullRequest' as const, locator: { providerId: 'github', repository: 'upstream/repo', number: 17,
      baseOid: 'a'.repeat(40), headOid: 'b'.repeat(40), sourceAction: {
        action: { pluginId: 'happier.scm.forge.github', localId: 'triage/list-github-changed-files' },
        input: { repository: 'upstream/repo', number: 17 },
      } } };
    const rows = Array.from({ length: 4 }, (_, index) => ({ path: `pr-${index}.ts`, status: 'modified',
      diffAvailable: true, evidence: { state: 'available', patch: '@@ -1 +1 @@\n-old\n+new\n' } }));
    const page = { kind: 'changedFiles', omittedRowCount: 0, projectionTruncated: false, rows,
      comparison: { url: 'https://github.com/upstream/repo/pull/17', beforeOid: 'c'.repeat(40), baseOid: source.locator.baseOid, headOid: source.locator.headOid,
        locator: { providerId: 'github', repository: 'upstream/repo', number: 17 }, totalFileCount: 4,
        enumeratedFileCount: 4, freshness: 'current', inventory: 'complete', content: 'complete', reasons: [] } };
    const captured = await readPullRequestComparison({ source, readPage: async () => page });
    expect(captured).toMatchObject({ state: 'complete', before: 'c'.repeat(40), after: 'b'.repeat(40),
      pullRequest: { baseOid: 'a'.repeat(40), url: 'https://github.com/upstream/repo/pull/17' } });
    expect(captured.files.map(file => file.path)).toEqual(rows.map(row => row.path));
    // The source Action transport is the trust boundary. Reject a stale fork's
    // repository or either pinned endpoint before admitting its unrelated files.
    for (const comparison of [
      { ...page.comparison, locator: { ...page.comparison.locator, repository: 'fork/repo' } },
      { ...page.comparison, baseOid: 'd'.repeat(40) },
      { ...page.comparison, headOid: 'd'.repeat(40) },
    ]) {
      const refused = await readPullRequestComparison({ source, readPage: async () => ({ ...page, comparison }) });
      expect(refused.state).toBe('unavailable');
      expect(refused.files).toEqual([]);
    }
  });
  it('captures the routed occurrence and still reads the live head for publication', async () => {
    const pinned = { baseOid: 'a'.repeat(40), headOid: 'b'.repeat(40) };
    const liveHead = 'd'.repeat(40);
    const locator = { providerId: 'github', repository: 'owner/repo', number: 17 };
    const source = { kind: 'pullRequest' as const, locator: { ...locator, ...pinned, sourceAction: {
      action: { pluginId: 'happier.scm.forge.github', localId: 'triage/list-github-changed-files' },
      input: { comparison: pinned },
    } } };
    const readPage = createPullRequestComparisonPageReader(async (_action, input) => {
      if (input.comparison === 'head') return { kind: 'pullRequestHead', locator, headOid: liveHead };
      const headOid = typeof input.comparison === 'object' ? pinned.headOid : liveHead;
      return { kind: 'changedFiles', omittedRowCount: 0, projectionTruncated: false,
        rows: [{ path: 'admitted.ts', status: 'modified', diffAvailable: true,
          evidence: { state: 'available', patch: '@@ -1 +1 @@\n-old\n+new\n' } }],
        comparison: { beforeOid: 'c'.repeat(40), baseOid: pinned.baseOid, headOid, locator, totalFileCount: 1,
          enumeratedFileCount: 1, freshness: 'current', inventory: 'complete', content: 'complete', reasons: [] },
      };
    });
    expect(await readPullRequestComparison({ source, readPage })).toMatchObject({
      after: pinned.headOid, state: 'complete', files: [{ path: 'admitted.ts' }],
    });
    expect(await readPullRequestComparisonHead({ source, readPage })).toMatchObject({ headOid: liveHead });
  });

  it('reads missing patch text from the checkout that holds the same two commits', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'happier-pr-local-'));
    try {
      const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', ...args], { cwd, encoding: 'utf8' }).trim();
      git('init', '-q');
      writeFileSync(join(cwd, 'a.ts'), 'old\n'); git('add', '.'); git('commit', '-qm', 'one');
      const beforeOid = git('rev-parse', 'HEAD');
      writeFileSync(join(cwd, 'a.ts'), 'new\n'); git('commit', '-qam', 'two');
      const headOid = git('rev-parse', 'HEAD');
      const locator = { providerId: 'azure-devops', repository: 'org/project/repo', number: 17 };
      const read = (head: string) => readPullRequestComparison({ cwd,
        source: { kind: 'pullRequest', locator: { ...locator, sourceAction: { action: { pluginId: 'p', localId: 'l' }, input: {} } } },
        readPage: async () => ({ kind: 'changedFiles', omittedRowCount: 0, projectionTruncated: false,
          rows: [{ path: 'a.ts', status: 'modified', diffAvailable: false, evidence: { state: 'unavailable', reason: 'provider_patch_missing' } }],
          comparison: { beforeOid, baseOid: beforeOid, headOid: head, locator, totalFileCount: 1, enumeratedFileCount: 1,
            freshness: 'current', inventory: 'complete', content: 'incomplete', reasons: [] } }) });
      const local = await read(headOid);
      expect(local).toMatchObject({ state: 'complete', reasons: [], before: beforeOid, after: headOid, files: [{ path: 'a.ts' }] });
      expect(local.files[0]?.unifiedDiff).toContain('+new');
      expect(await read('d'.repeat(40))).toMatchObject({ state: 'incomplete', files: [{ path: 'a.ts', unavailableReason: 'provider_patch_missing' }] });
    } finally { rmSync(cwd, { recursive: true, force: true }); }
  });

  it('frames renamed provider fragments with lossless Git paths', async () => {
    const path = 'new\tname\n"quoted"\\file.ts';
    const previousPath = 'old\tname\n"quoted"\\file.ts';
    const comparison = await readPullRequestComparison({
      source: { kind: 'pullRequest', locator: { providerId: 'github', repository: 'owner/repo', number: 17,
        sourceAction: { action: { pluginId: 'happier.scm.forge.github', localId: 'triage/list-github-changed-files' }, input: {} } } },
      // Authenticated source Action transport is the boundary; framing stays real.
      readPage: async () => ({ kind: 'changedFiles', omittedRowCount: 0, projectionTruncated: false,
        rows: [
          { path, previousPath, status: 'renamed', diffAvailable: true,
            evidence: { state: 'available', patch: '@@ -1 +1 @@\n-GIT binary patch\n+Binary files a/a and b/a differ\n' } },
          { path: 'bytes.bin', status: 'modified', diffAvailable: true,
            evidence: { state: 'available', patch: 'Binary files a/bytes.bin and b/bytes.bin differ\r\n' } },
        ],
        comparison: { beforeOid: 'a'.repeat(40), baseOid: 'a'.repeat(40), headOid: 'b'.repeat(40),
          locator: { providerId: 'github', repository: 'owner/repo', number: 17 },
          totalFileCount: 2, enumeratedFileCount: 2, freshness: 'current', inventory: 'complete', content: 'complete', reasons: [] },
      }),
    });
    expect(comparison.state).toBe('complete');
    expect(comparison.files[0]).toMatchObject({ path, previousPath, changeKind: 'renamed', binary: false });
    expect(comparison.files[1]).toMatchObject({ path: 'bytes.bin', binary: true });
    const unifiedDiff = comparison.files[0]?.unifiedDiff ?? '';
    // Parse outside a repository: Git otherwise filters paths by the package's worktree prefix.
    const cwd = mkdtempSync(join(tmpdir(), 'happier-pr-framing-'));
    try {
      const stats = execFileSync('git', ['apply', '--numstat', '-z', '-'], { cwd, input: unifiedDiff, encoding: 'utf8' });
      expect(stats).toBe(`1\t1\t${path}\0`);
    } finally { rmSync(cwd, { recursive: true, force: true }); }
  });

  it.each(['first', 'later'] as const)('returns a forge refusal on the %s page without losing usable evidence', async (position) => {
    const refusal = { kind: 'unavailable', failure: { class: 'permission', code: 'forge_repository_forbidden' } };
    let pages = 0;
    const read = readPullRequestComparison({
      source: { kind: 'pullRequest', locator: { providerId: 'gitlab', repository: 'owner/repo', number: 17,
        sourceAction: { action: { pluginId: 'happier.scm.forge.gitlab', localId: 'triage/list-gitlab-changes' }, input: {} } } },
      readPage: async () => position === 'first' || pages++ > 0 ? refusal : { kind: 'changedFiles', omittedRowCount: 0, projectionTruncated: false,
        rows: [{ path: 'prefix.ts', status: 'modified', diffAvailable: true, evidence: { state: 'available', patch: '@@ -1 +1 @@\n-old\n+new\n' } }],
        continuation: 'second', comparison: { beforeOid: 'c'.repeat(40), baseOid: 'a'.repeat(40), headOid: 'b'.repeat(40),
          locator: { providerId: 'gitlab', repository: 'owner/repo', number: 17 }, totalFileCount: 2, enumeratedFileCount: 1,
          freshness: 'current', inventory: 'incomplete', content: 'complete', reasons: ['pages_pending'] } },
    });
    if (position === 'first') await expect(read).rejects.toMatchObject({ code: 'forge_repository_forbidden' });
    else await expect(read).resolves.toMatchObject({ state: 'incomplete', files: [{ path: 'prefix.ts' }],
      reasons: expect.arrayContaining(['forge_repository_forbidden']) });
  });

  it.each(['beforeOid', 'baseOid', 'headOid'] as const)('retains the usable prefix but refuses a changed %s on the next page', async (endpoint) => {
    let page = 0;
    const comparison = await readPullRequestComparison({
      source: { kind: 'pullRequest', locator: { providerId: 'github', repository: 'owner/repo', number: 17,
        sourceAction: { action: { pluginId: 'happier.scm.forge.github', localId: 'triage/list-github-changed-files' }, input: {} } } },
      readPage: async () => {
        const first = page++ === 0;
        return { kind: 'changedFiles', omittedRowCount: 0, projectionTruncated: false,
          rows: [{ path: first ? 'prefix.ts' : 'mixed.ts', status: 'modified', diffAvailable: true,
            evidence: { state: 'available', patch: '@@ -1 +1 @@\n-old\n+new\n' } }],
          ...(first ? { continuation: 'second' } : {}),
          comparison: { beforeOid: 'c'.repeat(40), baseOid: 'a'.repeat(40), headOid: 'b'.repeat(40),
            ...(!first ? { [endpoint]: 'd'.repeat(40) } : {}),
            locator: { providerId: 'github', repository: 'owner/repo', number: 17 },
            totalFileCount: 2, enumeratedFileCount: first ? 1 : 2, freshness: 'current',
            inventory: first ? 'incomplete' : 'complete', content: 'complete', reasons: first ? ['pages_pending'] : [] },
        };
      },
    });
    expect(comparison).toMatchObject({ before: 'c'.repeat(40), after: 'b'.repeat(40), state: 'incomplete', freshness: 'stale' });
    expect(comparison.files.map(file => file.path)).toEqual(['prefix.ts']);
  });
});
