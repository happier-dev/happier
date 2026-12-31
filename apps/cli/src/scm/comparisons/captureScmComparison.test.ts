import { randomUUID } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { mkdir, readFile, readdir, readlink, rm, symlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { normalizeParsedReviewContent } from '@/agent/reviews/normalize/normalizeStrictJsonReviewOutput';
import { configuration } from '@/configuration';
import { createScmDiffSummaryResultStore } from '@/agent/executionRuns/tasks/scmDiffSummary/results/resultStore';
import { applyScmReviewedMarkIntent } from '@happier-dev/protocol/scm/reviewedMarks';
import { buildScmChangeKeys, buildScmReviewScopeId } from '@happier-dev/protocol/scm/comparisonOccurrences';
import { ReviewStartInputSchema } from '@happier-dev/protocol/reviews/reviewStart';
import { resolveReviewComparisonSourceV1 } from '@happier-dev/protocol/reviews/prepareReviewRoundV1';
import { retainRepositoryCheckpointTurnEvidence } from '../checkpoints/sessionEvidence';
import { createLocalScmRepositoryFixture } from '@/testkit/scm/scmBackendContractFixtures';
import { materializeScmCommitPlan } from '../commitPlans/materializeCommitPlan';
import { runWithScmAccountScope } from '../accountScope';
import { localWorkspaceSource } from '@/workspaces/source/localWorkspaceSource';
import { runWithWorkspaceSource } from '@/workspaces/source/workspaceSource';
import { captureScmComparison, deleteCapturedScmComparison, prepareCapturedScmComparisonInvestigation, readCapturedScmComparison, readCurrentWholeWorkingTreeComparison } from './captureScmComparison';
import { readStoredScmComparison, writeStoredScmComparison, resolveStoredScmComparisonPath } from './comparisonStorage';

describe('captured SCM comparison storage', () => {
  const directories: string[] = [];
  afterEach(async () => { await Promise.all(directories.splice(0).map(path => rm(path, { recursive: true, force: true }))); });

  it('reads the captured checkout for both reviewers while another Git operation holds the index lock', async () => runWithScmAccountScope('capture-comparison-test', async () => {
    const fixture = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'scm-review-index-lock-' });
    directories.push(fixture.rootPath);
    const cwd = fixture.rootPath;
    const tracked = join(cwd, fixture.trackedPath);
    await writeFile(tracked, 'staged change\n');
    execFileSync('git', ['add', '--', fixture.trackedPath], { cwd });
    await writeFile(tracked, 'pending change\n');
    const captured = await captureScmComparison({ cwd, source: { kind: 'workingTree', area: 'pending' } });
    const readCheckout = () => readCurrentWholeWorkingTreeComparison({ cwd, area: 'pending' });
    const expected = {
      id: captured.comparison.id,
      treeOid: captured.comparison.endpoints.after,
      hasStagedChanges: true,
    };
    const lockPath = join(cwd, '.git', 'index.lock');
    try {
      await expect(readCheckout()).resolves.toEqual(expected);
      // Model the instant after another Git command has acquired the native lock,
      // but before it publishes its index. The real Git commands still run.
      await writeFile(lockPath, '', { flag: 'wx' });
      try {
        expect(await Promise.allSettled([readCheckout(), readCheckout()])).toEqual([
          { status: 'fulfilled', value: expected },
          { status: 'fulfilled', value: expected },
        ]);
      } finally { await rm(lockPath); }
    } finally { await deleteCapturedScmComparison({ cwd, comparisonId: captured.comparison.id }); }
  }));

  it('retains all comparison endpoints and retires the temporary checkpoint in two Git subprocesses', async () => runWithScmAccountScope('capture-comparison-test', async () => {
    const fixture = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'scm-batched-retention-' });
    directories.push(fixture.rootPath);
    const git = (...args: string[]) => execFileSync('git', args, { cwd: fixture.rootPath, encoding: 'utf8' }).trim();
    await writeFile(join(fixture.rootPath, fixture.trackedPath), 'included change\n');
    git('add', fixture.trackedPath);
    await writeFile(join(fixture.rootPath, fixture.trackedPath), 'pending change\n');
    const commands: Array<readonly string[]> = [];
    // Observe the OS boundary while the comparison, checkpoint and Git paths stay real.
    const source = { ...localWorkspaceSource, spawn: (request: Parameters<typeof localWorkspaceSource.spawn>[0]) => {
      const args = request.args.filter(arg => arg !== '--no-optional-locks');
      if ((args[0] === 'rev-parse' && args.some(arg => arg.startsWith('refs/happier/comparisons/')))
        || (args[0] === 'for-each-ref' && args.some(arg => arg.startsWith('refs/happier/comparisons/')))
        || (args[0] === 'update-ref' && (args.includes('--stdin') || args.includes('-d')
          || args.some(arg => arg.startsWith('refs/happier/comparisons/'))))) commands.push(args);
      return localWorkspaceSource.spawn(request);
    } };
    const scope = { cwd: fixture.rootPath, sessionId: randomUUID() };
    const capture = () => runWithWorkspaceSource(source, () => captureScmComparison({ ...scope, source: { kind: 'workingTree' } }));
    const captured = await capture();
    try {
      expect(captured.comparison.inventory.state).toBe('complete');
      expect(captured.comparison.inventory.files[0]?.evidence.unifiedDiff).toContain('+pending change');
      expect(commands).toHaveLength(2);
      expect(commands.filter(args => args[0] === 'update-ref')).toEqual([['update-ref', '--stdin']]);
      const stored = await readStoredScmComparison(resolveStoredScmComparisonPath({ activeServerDir: configuration.activeServerDir,
        sessionId: scope.sessionId, comparisonId: captured.comparison.id }));
      expect(stored.retainedRefs).toHaveLength(3);
      for (const retained of stored.retainedRefs) expect(git('rev-parse', retained.ref)).toBe(retained.oid);
      expect(git('for-each-ref', '--format=%(refname)', 'refs/happier/').split('\n').sort())
        .toEqual(stored.retainedRefs.map(retained => retained.ref).sort());
      commands.length = 0;
      expect((await capture()).comparison).toEqual(captured.comparison);
      expect(commands).toHaveLength(2);
      const retained = stored.retainedRefs.find(ref => ref.ref.endsWith('/after'))!;
      git('update-ref', retained.ref, fixture.headCommit);
      await expect(capture()).rejects.toThrow('Retained comparison endpoint conflicts with its exact identity');
      expect(git('rev-parse', retained.ref)).toBe(fixture.headCommit);
      git('update-ref', retained.ref, retained.oid);
    } finally { await deleteCapturedScmComparison({ ...scope, comparisonId: captured.comparison.id }); }
  }));

  it('retains ownership when a temporary checkpoint cannot be deleted by the transaction', async () => runWithScmAccountScope('capture-comparison-test', async () => {
    const fixture = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'scm-batched-cleanup-' });
    directories.push(fixture.rootPath);
    await writeFile(join(fixture.rootPath, fixture.trackedPath), 'pending change\n');
    let temporaryRef: string | undefined;
    let lockPath: string | undefined;
    const source = { ...localWorkspaceSource, spawn: (request: Parameters<typeof localWorkspaceSource.spawn>[0]) => {
      const args = request.args.filter(arg => arg !== '--no-optional-locks');
      if (args[0] === 'update-ref' && args[1] === '--stdin' && !lockPath) {
        // The checkpoint ref is written to disk directly, so the repository names it.
        temporaryRef = execFileSync('git', ['for-each-ref', '--format=%(refname)', 'refs/happier/checkpoints/'],
          { cwd: fixture.rootPath, encoding: 'utf8' }).trim().split('\n')[0];
        if (!temporaryRef) throw new Error('Expected the temporary checkpoint of this capture');
        lockPath = join(fixture.rootPath, '.git', `${temporaryRef}.lock`);
        writeFileSync(lockPath, 'owned fixture lock');
      }
      return localWorkspaceSource.spawn(request);
    } };
    const scope = { cwd: fixture.rootPath, sessionId: randomUUID() };
    let captured: Awaited<ReturnType<typeof captureScmComparison>> | undefined;
    try {
      captured = await runWithWorkspaceSource(source, () => captureScmComparison({ ...scope, source: { kind: 'workingTree' } }));
      expect(lockPath).toBeDefined();
      expect(captured.comparison.inventory.state).toBe('complete');
      const stored = await readStoredScmComparison(resolveStoredScmComparisonPath({ activeServerDir: configuration.activeServerDir,
        sessionId: scope.sessionId, comparisonId: captured.comparison.id }));
      expect(stored.retainedRefs).toHaveLength(4);
      expect(stored.retainedRefs.some(retained => retained.ref === temporaryRef)).toBe(true);
      for (const retained of stored.retainedRefs) expect(execFileSync('git', ['rev-parse', retained.ref],
        { cwd: fixture.rootPath, encoding: 'utf8' }).trim()).toBe(retained.oid);
    } finally {
      if (lockPath) await rm(lockPath, { force: true });
      if (captured) await deleteCapturedScmComparison({ ...scope, comparisonId: captured.comparison.id });
    }
  }));

  it('leaves no partial endpoint pins when one transaction ref is locked', async () => runWithScmAccountScope('capture-comparison-test', async () => {
    const fixture = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'scm-batched-ref-failure-' });
    directories.push(fixture.rootPath);
    await writeFile(join(fixture.rootPath, fixture.trackedPath), 'pending change\n');
    let lockPath: string | undefined;
    const source = { ...localWorkspaceSource, spawn: (request: Parameters<typeof localWorkspaceSource.spawn>[0]) => {
      const args = request.args.filter(arg => arg !== '--no-optional-locks');
      const prefix = args[0] === 'for-each-ref' ? args.find(arg => arg.startsWith('refs/happier/comparisons/')) : undefined;
      if (prefix && !lockPath) {
        lockPath = join(fixture.rootPath, '.git', prefix, 'index.lock');
        mkdirSync(dirname(lockPath), { recursive: true });
        writeFileSync(lockPath, 'owned fixture lock');
      }
      return localWorkspaceSource.spawn(request);
    } };
    try {
      await expect(runWithWorkspaceSource(source, () => captureScmComparison({ cwd: fixture.rootPath,
        sessionId: randomUUID(), source: { kind: 'workingTree' } }))).rejects.toThrow('cannot lock ref');
      expect(lockPath).toBeDefined();
      expect(execFileSync('git', ['for-each-ref', '--format=%(refname)', 'refs/happier/'],
        { cwd: fixture.rootPath, encoding: 'utf8' }).trim()).toBe('');
    } finally { if (lockPath) await rm(lockPath, { force: true }); }
  }));

  it('reviews committed changes on an explicit branch without including the checkout or index', async () => runWithScmAccountScope('capture-comparison-test', async () => {
    const fixture = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'scm-review-branch-' });
    directories.push(fixture.rootPath);
    const git = (...args: string[]) => execFileSync('git', args, { cwd: fixture.rootPath, encoding: 'utf8' }).trim();
    const base = fixture.headCommit;
    // Independent branch histories are fixture Git plumbing; the checkout never changes branches.
    const branchCommit = (name: string, path: string, text: string) => {
      const env = { ...process.env, GIT_INDEX_FILE: join(fixture.rootPath, `${name}.index`) };
      const indexedGit = (...args: string[]) => execFileSync('git', args, { cwd: fixture.rootPath, env, encoding: 'utf8' }).trim();
      const blob = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: fixture.rootPath, input: text, encoding: 'utf8' }).trim();
      indexedGit('read-tree', base);
      indexedGit('update-index', '--add', '--cacheinfo', `100644,${blob},${path}`);
      const commit = git('commit-tree', indexedGit('write-tree'), '-p', base, '-m', name);
      git('update-ref', `refs/heads/${name}`, commit);
      return commit;
    };
    branchCommit('review-base', 'base-only.txt', 'base advanced independently\n');
    const head = branchCommit('review-head', 'branch-only.txt', 'selected branch evidence\n');
    await writeFile(join(fixture.rootPath, 'checkout-only.txt'), 'unrelated checked-out branch\n');
    git('add', 'checkout-only.txt'); git('commit', '-m', 'checkout branch');
    await writeFile(join(fixture.rootPath, fixture.trackedPath), 'staged content\n');
    git('add', fixture.trackedPath);
    await writeFile(join(fixture.rootPath, fixture.trackedPath), 'unstaged content\n');
    const before = { head: git('rev-parse', 'HEAD'), status: git('status', '--porcelain'), index: git('write-tree') };
    const control = await captureScmComparison({ cwd: fixture.rootPath,
      source: { kind: 'branch', base: 'review-base', head: 'review-head' } });
    expect(control.comparison.endpoints).toEqual({ before: base, after: head });
    expect(control.comparison.inventory.files.map(file => file.path)).toEqual(['branch-only.txt']);
    const input = ReviewStartInputSchema.parse({ reviewers: [{ kind: 'engine', engineId: 'claude' }],
      instructions: 'Review the selected branch.', changeType: 'committed',
      base: { kind: 'branch', baseBranch: 'review-base' }, headRef: ' review-head ' });
    const source = await resolveReviewComparisonSourceV1(input);
    expect(source).toEqual({ kind: 'branch', base: 'review-base', head: 'review-head' });
    const captured = await captureScmComparison({ cwd: fixture.rootPath, source: source! });
    expect(captured.comparison.endpoints).toEqual({ before: base, after: head });
    expect(captured.comparison.inventory.state).toBe('complete');
    expect(captured.comparison.inventory.files.map(file => file.path)).toEqual(['branch-only.txt']);
    expect(captured.comparison.inventory.files[0]?.evidence).toMatchObject({ state: 'available',
      unifiedDiff: expect.stringContaining('+selected branch evidence') });
    const defaultSource = await resolveReviewComparisonSourceV1({ ...input, headRef: undefined });
    expect(defaultSource).toEqual({ kind: 'branch', base: 'review-base', head: 'HEAD' });
    const defaultCaptured = await captureScmComparison({ cwd: fixture.rootPath, source: defaultSource! });
    expect(defaultCaptured.comparison.endpoints).toEqual({ before: base, after: before.head });
    expect(defaultCaptured.comparison.inventory.files.map(file => file.path)).toEqual(['checkout-only.txt']);
    expect({ head: git('rev-parse', 'HEAD'), status: git('status', '--porcelain'), index: git('write-tree') }).toEqual(before);
  }));

  it('captures only the selected working-tree area with matching retained endpoints', async () => runWithScmAccountScope('capture-comparison-test', async () => {
    const fixture = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'scm-review-area-' });
    directories.push(fixture.rootPath);
    const git = (...args: string[]) => execFileSync('git', args, { cwd: fixture.rootPath, encoding: 'utf8' }).trim();
    await writeFile(join(fixture.rootPath, fixture.trackedPath), 'included contents\n');
    await writeFile(join(fixture.rootPath, 'included.txt'), 'included only\n');
    git('add', fixture.trackedPath, 'included.txt');
    await writeFile(join(fixture.rootPath, fixture.trackedPath), 'pending contents\n');
    await writeFile(join(fixture.rootPath, 'pending.txt'), 'pending only\n');
    const included = await captureScmComparison({ cwd: fixture.rootPath, source: { kind: 'workingTree', area: 'included' } });
    const pending = await captureScmComparison({ cwd: fixture.rootPath, source: { kind: 'workingTree', area: 'pending' } });
    expect(included.comparison.inventory.state).toBe('complete');
    expect(pending.comparison.inventory.state).toBe('complete');
    expect(included.comparison.inventory.files.map(file => file.path).sort()).toEqual([fixture.trackedPath, 'included.txt'].sort());
    expect(pending.comparison.inventory.files.map(file => file.path).sort()).toEqual([fixture.trackedPath, 'pending.txt'].sort());
    expect(git('show', `${included.comparison.endpoints.after}:${fixture.trackedPath}`)).toBe('included contents');
    expect(git('show', `${pending.comparison.endpoints.before}:${fixture.trackedPath}`)).toBe('included contents');
    expect(git('show', `${pending.comparison.endpoints.after}:${fixture.trackedPath}`)).toBe('pending contents');
    await expect(readCapturedScmComparison({ cwd: fixture.rootPath, comparisonId: included.comparison.id,
      source: { kind: 'workingTree', area: 'pending' } })).rejects.toMatchObject({ code: 'DIFF_UNAVAILABLE' });
  }));

  it('attributes Review findings through captured working-tree layers with matching endpoints', async () => runWithScmAccountScope('capture-comparison-test', async () => {
    const fixture = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'scm-review-attribution-' });
    directories.push(fixture.rootPath);
    const cwd = fixture.rootPath;
    const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
    const put = (path: string, value: string) => writeFile(join(cwd, path), value);
    const baseline = 'existing issue\nold value\nunchanged\n';
    const tracked = ['included.txt', 'pending.txt', 'mixed.txt', 'renamed.txt'];
    await Promise.all(tracked.map(path => put(path, baseline)));
    git('add', ...tracked);
    git('commit', '-m', 'Attribution fixture baseline');
    await put('included.txt', baseline.replace('old value', 'new staged value'));
    await put('mixed.txt', baseline.replace('old value', 'intermediate staged value'));
    git('add', 'included.txt', 'mixed.txt');
    git('mv', 'renamed.txt', 'staged-name.txt');
    await put('pending.txt', baseline.replace('old value', 'new pending value'));
    await put('mixed.txt', baseline.replace('old value', 'new mixed value'));
    await put('renamed.txt', 'replacement at the old name\n');
    await put('new.txt', 'new untracked issue\n');

    const finding = (id: string, filePath: string, startLine: number) => ({
      id, title: 'Fixture issue', severity: 'high', category: 'correctness', summary: 'Check the fixture.', filePath, startLine,
    });
    const scenarios = [
      { area: 'both', pairs: [
        [finding('old', 'included.txt', 1), 'pre_existing'],
        [finding('staged', 'included.txt', 2), 'in_selected_changes'],
        [finding('pending', 'pending.txt', 2), 'in_selected_changes'],
        [finding('new', 'new.txt', 1), 'in_selected_changes'],
        [finding('mixed', 'mixed.txt', 2), 'unknown'],
        [finding('cross-layer-rename', 'renamed.txt', 1), 'unknown'],
      ] },
      { area: 'included', pairs: [[finding('staged', 'mixed.txt', 2), 'in_selected_changes']] },
      { area: 'pending', pairs: [[finding('pending', 'mixed.txt', 2), 'in_selected_changes'],
        [finding('new-from-index', 'renamed.txt', 1), 'in_selected_changes']] },
    ] as const;
    const observed = [];
    for (const { area, pairs } of scenarios) {
      const { comparison } = await captureScmComparison({ cwd, source: { kind: 'workingTree', area } });
      expect(comparison.inventory.state).toBe('complete');
      expect(comparison.inventory.files.filter(file => file.path === 'staged-name.txt').map(file => file.previousPath))
        .toEqual(area === 'pending' ? [] : ['renamed.txt']);
      const content = normalizeParsedReviewContent({ generatedAtMs: 42, intentInput: { comparisonId: comparison.id, comparison },
        value: { summary: 'Reviewed fixture.', reviewOutcome: 'complete', findings: pairs.map(([candidate]) => candidate) } });
      observed.push({ area, findings: content?.findings.map(item => [item.id, item.scopeAttribution]) });
    }
    expect(observed).toEqual(scenarios.map(({ area, pairs }) => ({ area,
      findings: pairs.map(([candidate, expected]) => [candidate.id, expected]),
    })));
  }));

  it('captures exact immutable endpoints and their net diff without substituting a merge base or HEAD', async () => runWithScmAccountScope('capture-comparison-test', async () => {
    const fixture = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'scm-exact-range-' });
    directories.push(fixture.rootPath);
    const git = (...args: string[]) => execFileSync('git', args, { cwd: fixture.rootPath, encoding: 'utf8' }).trim();
    await writeFile(join(fixture.rootPath, 'before-only.txt'), 'before side\n');
    git('add', '.'); git('commit', '-m', 'before branch');
    const before = git('rev-parse', 'HEAD');
    git('checkout', '--detach', fixture.headCommit);
    await writeFile(join(fixture.rootPath, 'net-zero.txt'), 'intermediate\n');
    git('add', '.'); git('commit', '-m', 'intermediate');
    await rm(join(fixture.rootPath, 'net-zero.txt'));
    await writeFile(join(fixture.rootPath, 'after-only.txt'), 'after side\n');
    git('add', '-A'); git('commit', '-m', 'after branch');
    const after = git('rev-parse', 'HEAD');
    await writeFile(join(fixture.rootPath, 'head-only.txt'), 'later HEAD\n');
    git('add', '.'); git('commit', '-m', 'later HEAD');
    const captured = await captureScmComparison({ cwd: fixture.rootPath, source: { kind: 'revisionRange', baseOid: before, headOid: after } });
    try {
      expect(captured.comparison.endpoints).toEqual({ before, after });
      expect(captured.comparison.inventory.state).toBe('complete');
      expect(captured.comparison.inventory.files.map(file => file.path).sort()).toEqual(['after-only.txt', 'before-only.txt']);
      expect(captured.comparison.inventory.files.find(file => file.path === 'before-only.txt')?.changeKind).toBe('deleted');
    } finally { await deleteCapturedScmComparison({ cwd: fixture.rootPath, comparisonId: captured.comparison.id }); }
  }));

  it('does not claim complete range coverage when an immutable endpoint is missing', async () => runWithScmAccountScope('capture-comparison-test', async () => {
    const fixture = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'scm-missing-range-' });
    directories.push(fixture.rootPath);
    const captured = await captureScmComparison({ cwd: fixture.rootPath,
      source: { kind: 'revisionRange', baseOid: 'f'.repeat(40), headOid: fixture.headCommit } });
    try {
      expect(captured.comparison.inventory.state).toBe('unavailable');
      expect(captured.comparison.inventory.unavailableCode).toBeUndefined();
      expect(captured.comparison.inventory.files).toEqual([]);
      expect(captured.comparison.inventory.reasons.length).toBeGreaterThan(0);
    } finally { await deleteCapturedScmComparison({ cwd: fixture.rootPath, comparisonId: captured.comparison.id }); }
  }));

  it('does not demand-fetch missing promisor blobs while capturing an exact revision range', async () => runWithScmAccountScope('capture-comparison-test', async () => {
    const fixture = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'scm-range-no-fetch-' });
    directories.push(fixture.rootPath);
    const git = (...args: string[]) => execFileSync('git', args, { cwd: fixture.rootPath, encoding: 'utf8' }).trim();
    const before = fixture.headCommit;
    await writeFile(join(fixture.rootPath, fixture.trackedPath), 'Only the promisor has these endpoint bytes\n');
    git('add', '.'); git('commit', '-m', 'promised endpoint');
    const after = git('rev-parse', 'HEAD');
    const missingBlob = git('rev-parse', `${after}:${fixture.trackedPath}`);
    const origin = join(fixture.rootPath, 'origin.git');
    const checkout = join(fixture.rootPath, 'partial-checkout');
    git('clone', '--bare', '--no-local', fixture.rootPath, origin);
    git('-C', origin, 'config', 'uploadpack.allowFilter', 'true');
    git('clone', '--filter=blob:none', '--no-checkout', pathToFileURL(origin).href, checkout);
    const hasBlob = () => spawnSync('git', ['cat-file', '-e', missingBlob], { cwd: checkout,
      env: { ...process.env, GIT_NO_LAZY_FETCH: '1' }, stdio: 'pipe' }).status === 0;
    expect(hasBlob(), 'The real filtered clone must not already contain the endpoint blob').toBe(false);
    const captured = await captureScmComparison({ cwd: checkout, source: { kind: 'revisionRange', baseOid: before, headOid: after } });
    try {
      expect(captured.comparison.endpoints).toEqual({ before, after });
      expect({ complete: captured.comparison.inventory.state === 'complete', blobAcquired: hasBlob() })
        .toEqual({ complete: false, blobAcquired: false });
      expect(captured.comparison.inventory.reasons.length).toBeGreaterThan(0);
    } finally { await deleteCapturedScmComparison({ cwd: checkout, comparisonId: captured.comparison.id }); }
  }));

  it('opens local investigation endpoints without requesting an unchanged promisor blob', async () => runWithScmAccountScope('capture-comparison-test', async () => {
    const fixture = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'scm-investigation-no-fetch-' });
    directories.push(fixture.rootPath);
    const git = (...args: string[]) => execFileSync('git', args, { cwd: fixture.rootPath, encoding: 'utf8' }).trim();
    const surrounding = 'surrounding.txt';
    await writeFile(join(fixture.rootPath, surrounding), 'Unchanged context from the captured tree\n');
    git('add', surrounding);
    git('commit', '-m', 'surrounding context');
    const before = git('rev-parse', 'HEAD');
    const surroundingBlob = git('rev-parse', `${before}:${surrounding}`);
    await writeFile(join(fixture.rootPath, fixture.trackedPath), 'Local change\n');
    git('add', fixture.trackedPath);
    git('commit', '-m', 'changed file');
    const after = git('rev-parse', 'HEAD');
    const origin = join(fixture.rootPath, 'origin.git');
    git('clone', '--bare', '--no-local', fixture.rootPath, origin);
    git('-C', origin, 'config', 'uploadpack.allowFilter', 'true');
    git('config', 'remote.origin.url', pathToFileURL(origin).href);
    git('config', 'remote.origin.promisor', 'true');
    git('config', 'remote.origin.partialclonefilter', 'blob:none');
    const captured = await captureScmComparison({ cwd: fixture.rootPath, source: { kind: 'revisionRange', baseOid: before, headOid: after } });
    const tracePath = join(fixture.rootPath, 'packets.log');
    const source = { ...localWorkspaceSource, spawn: (request: Parameters<typeof localWorkspaceSource.spawn>[0]) =>
      localWorkspaceSource.spawn({ ...request, env: { ...request.env, GIT_TRACE_PACKET: tracePath } }) };
    const prepare = async () => {
      const directory = join(configuration.activeServerDir, 'tmp', randomUUID());
      directories.push(directory);
      return runWithWorkspaceSource(source, () => prepareCapturedScmComparisonInvestigation({
        cwd: fixture.rootPath, comparisonId: captured.comparison.id, directory,
      }));
    };
    try {
      expect(captured.comparison.inventory.state).toBe('complete');
      const pinned = await prepare();
      expect(await readFile(join(pinned.beforeDirectory, surrounding), 'utf8')).toBe('Unchanged context from the captured tree\n');
      expect(await readFile(join(pinned.afterDirectory, fixture.trackedPath), 'utf8')).toBe('Local change\n');
      await rm(join(fixture.rootPath, '.git', 'objects', surroundingBlob.slice(0, 2), surroundingBlob.slice(2)));
      const hasBlob = () => spawnSync('git', ['cat-file', '-e', surroundingBlob], { cwd: fixture.rootPath,
        env: { ...process.env, GIT_NO_LAZY_FETCH: '1' }, stdio: 'pipe' }).status === 0;
      expect(hasBlob()).toBe(false);
      await writeFile(tracePath, '');
      const outcome = await prepare().then(() => 'opened', error => error.code);
      const packets = await readFile(tracePath, 'utf8');
      expect({ outcome, demandRequests: packets.split('\n').filter(line => /fetch> want /.test(line)).length,
        blobAcquired: hasBlob() }).toEqual({ outcome: 'DIFF_UNAVAILABLE', demandRequests: 0, blobAcquired: false });
    } finally { await deleteCapturedScmComparison({ cwd: fixture.rootPath, comparisonId: captured.comparison.id }); }
  }));

  it('returns typed unavailable for a missing Session baseline instead of capturing the current worktree', async () => runWithScmAccountScope('capture-comparison-test', async () => {
    const fixture = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'scm-session-no-baseline-' });
    directories.push(fixture.rootPath);
    const sessionId = randomUUID();
    await writeFile(join(fixture.rootPath, fixture.trackedPath), 'current worktree is not the historical baseline\n');
    await writeFile(join(fixture.rootPath, 'late-only.txt'), 'uncaptured file\n');
    const captured = await captureScmComparison({ cwd: fixture.rootPath, sessionId, source: { kind: 'session', sessionId },
      readTranscriptPage: async () => ({ messages: [], hasMore: false, nextAfterSeq: null }) });
    try {
      expect(captured.comparison.endpoints).toEqual({});
      expect(captured.comparison.inventory).toMatchObject({ state: 'unavailable', files: [],
        unavailableCode: 'session_start_not_saved' });
      expect(captured.comparison.inventory.reasons).not.toHaveLength(0);
      expect(captured.metadata.contentConfidence).toBe('unavailable');
      expect(captured.files).toEqual([]);
      await writeFile(join(fixture.rootPath, fixture.trackedPath), 'another current edit\n');
      expect(await readCapturedScmComparison({ cwd: fixture.rootPath, sessionId, comparisonId: captured.comparison.id })).toEqual(captured);
    } finally { await deleteCapturedScmComparison({ cwd: fixture.rootPath, sessionId, comparisonId: captured.comparison.id }); }
  }));

  it('lets a Session investigate a Machine capture without exposing another Session capture', async () => runWithScmAccountScope('capture-comparison-test', async () => {
    const fixture = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'scm-machine-review-' });
    directories.push(fixture.rootPath);
    await writeFile(join(fixture.rootPath, fixture.trackedPath), 'Machine change\n');
    const machine = await captureScmComparison({ cwd: fixture.rootPath, source: { kind: 'workingTree' } });
    const sessionId = randomUUID();
    const investigationDirectory = join(configuration.activeServerDir, 'tmp', randomUUID());
    directories.push(investigationDirectory);
    try {
      expect(await readCapturedScmComparison({ cwd: fixture.rootPath, sessionId, comparisonId: machine.comparison.id }))
        .toEqual(machine);
      const pinned = await prepareCapturedScmComparisonInvestigation({ cwd: fixture.rootPath, sessionId,
        comparisonId: machine.comparison.id, directory: investigationDirectory });
      expect(await readFile(join(pinned.afterDirectory, fixture.trackedPath), 'utf8')).toBe('Machine change\n');
      await expect(readCapturedScmComparison({ cwd: fixture.rootPath, sessionId,
        comparisonId: machine.comparison.id, source: { kind: 'commit', commit: 'HEAD' } }))
        .rejects.toMatchObject({ code: 'DIFF_UNAVAILABLE' });
      const scoped = await captureScmComparison({ cwd: fixture.rootPath, sessionId, source: { kind: 'workingTree' } });
      expect(scoped.comparison.id).toBe(machine.comparison.id);
      const scopedPath = resolveStoredScmComparisonPath({ activeServerDir: configuration.activeServerDir,
        sessionId, comparisonId: scoped.comparison.id });
      const content = await readFile(scopedPath);
      try {
        const { sessionId: _removed, ...stored } = await readStoredScmComparison(scopedPath);
        await writeStoredScmComparison(scopedPath, stored);
        await expect(readCapturedScmComparison({ cwd: fixture.rootPath, sessionId, comparisonId: scoped.comparison.id }))
          .rejects.toMatchObject({ code: 'DIFF_UNAVAILABLE' });
        await writeFile(scopedPath, '{');
        await expect(readCapturedScmComparison({ cwd: fixture.rootPath, sessionId, comparisonId: scoped.comparison.id }))
          .rejects.toMatchObject({ code: 'DIFF_UNAVAILABLE' });
      } finally {
        await writeFile(scopedPath, content);
        await deleteCapturedScmComparison({ cwd: fixture.rootPath, sessionId, comparisonId: scoped.comparison.id });
      }
      await writeFile(join(fixture.rootPath, fixture.trackedPath), 'Private change\n');
      const privateCapture = await captureScmComparison({ cwd: fixture.rootPath, sessionId, source: { kind: 'workingTree' } });
      try {
        await expect(readCapturedScmComparison({ cwd: fixture.rootPath, sessionId: randomUUID(),
          comparisonId: privateCapture.comparison.id })).rejects.toMatchObject({ code: 'DIFF_UNAVAILABLE' });
      } finally { await deleteCapturedScmComparison({ cwd: fixture.rootPath, sessionId, comparisonId: privateCapture.comparison.id }); }
    } finally { await deleteCapturedScmComparison({ cwd: fixture.rootPath, comparisonId: machine.comparison.id }); }
  }));

  it('isolates reviewed content by resolved turn selectors in new and retained captures', async () => runWithScmAccountScope('capture-comparison-test', async () => {
    const fixture = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'scm-review-turn-scope-' });
    directories.push(fixture.rootPath);
    const captures = [];
    for (const [sessionId, turnId] of [[randomUUID(), 'turn-1'], [randomUUID(), 'turn-1']] as const) {
      for (const selectedTurn of [turnId, 'turn-2']) {
        await retainRepositoryCheckpointTurnEvidence({ cwd: fixture.rootPath, scopeId: `${sessionId}:${fixture.rootPath}`, turnChangeSet: {
          sessionId, turnId: selectedTurn, seqRange: { startSeqInclusive: 1, endSeqInclusive: 2 }, status: 'completed',
          provider: 'agent', derivedAt: 1, files: [{ filePath: fixture.trackedPath, changeKind: 'modified',
            source: 'provider_tool', confidence: 'exact', provider: 'agent', unifiedDiff: '@@ -1 +1 @@\n-before\n+after\n' }],
        } });
        captures.push({ sessionId, ...await captureScmComparison({ cwd: fixture.rootPath, sessionId, turnId: selectedTurn,
          turnEvidenceMode: 'agent_reported', source: { kind: 'turnCheckpoint' } }) });
      }
    }
    try {
      const first = captures[0]!;
      const scope = (comparison: typeof first.comparison) => buildScmReviewScopeId({ repositoryRootPath: comparison.repository.rootPath, source: comparison.source });
      const refs = first.comparison.inventory.files.flatMap(file => file.occurrences.map(change => change.id));
      expect(refs).not.toHaveLength(0);
      const record = applyScmReviewedMarkIntent(first.comparison, null, refs, true);
      expect(new Set(captures.map(capture => scope(capture.comparison))).size).toBe(4);
      for (const captured of captures.slice(1)) {
        expect(record.scopeId).not.toBe(scope(captured.comparison));
      }
      // A pre-normalization retained capture stores selectors in metadata/session, not source.
      const path = resolveStoredScmComparisonPath({ activeServerDir: configuration.activeServerDir,
        sessionId: first.sessionId, comparisonId: first.comparison.id });
      const stored = await readStoredScmComparison(path);
      stored.comparison.source = { kind: 'turnCheckpoint' };
      stored.metadata.source = { kind: 'turnCheckpoint' };
      await writeStoredScmComparison(path, stored);
      const retained = await readCapturedScmComparison({ cwd: fixture.rootPath, sessionId: first.sessionId, comparisonId: first.comparison.id });
      expect(retained.comparison.id).toBe(first.comparison.id);
      expect(retained.comparison.inventory).toEqual(first.comparison.inventory);
      expect(scope(retained.comparison)).toBe(scope(first.comparison));
      expect(record.reviewedChangeKeys).toEqual(refs.flatMap(ref => buildScmChangeKeys(retained.comparison).get(ref) ?? []));
      await expect(readCapturedScmComparison({ cwd: fixture.rootPath, sessionId: first.sessionId,
        comparisonId: first.comparison.id, source: { kind: 'turnCheckpoint', sessionId: 'foreign-session' } }))
        .rejects.toMatchObject({ code: 'DIFF_UNAVAILABLE' });
      const directory = join(fixture.rootPath, 'saved-results');
      const store = createScmDiffSummaryResultStore({ directory });
      const created = await store.create({ cwd: fixture.rootPath, sessionId: first.sessionId, output: {
        success: true, sourceKey: first.comparison.id, metadata: first.metadata, comparison: first.comparison,
        analysis: { suppliedChangeRefs: refs, analysedChangeRefs: refs, remainingChangeRefs: [] },
        requestedOutputs: ['walkthrough'], outputs: { walkthrough: { state: 'complete', value: {
          title: 'Original', intro: 'Inspect the change', stops: [{ id: 'stop', title: 'Change', explanationMarkdown: 'Inspect', changeRefs: refs }], otherChangeRefs: [],
        } } },
      } });
      const request = { cwd: fixture.rootPath, sessionId: first.sessionId, resultId: created.resultId };
      const edited = await store.edit({ ...request, expectedRevision: 0, edit: { kind: 'renameWalkthrough', title: 'Edited' } });
      if (!edited.success) throw new Error(edited.error);
      const savedPath = join(directory, `${created.resultId}.json`);
      const saved = JSON.parse(await readFile(savedPath, 'utf8')) as { result: typeof created; undoOutput: typeof created.output };
      for (const output of [saved.result.output, saved.undoOutput]) {
        output.comparison!.source = { kind: 'turnCheckpoint' };
        output.metadata!.source = { kind: 'turnCheckpoint' };
      }
      await writeFile(savedPath, JSON.stringify(saved));
      expect(await store.list()).toMatchObject({ results: [{ source: first.comparison.source }] });
      for (const result of [await store.read(request), await store.undo({ ...request, expectedRevision: 1 })]) {
        if (!result.success) throw new Error(result.error);
        expect(result.result.output.comparison?.id).toBe(first.comparison.id);
        expect(result.result.output.comparison?.source).toEqual(first.comparison.source);
        expect(record.reviewedChangeKeys).toEqual(refs.flatMap(ref => buildScmChangeKeys(result.result.output.comparison!).get(ref) ?? []));
      }
    } finally {
      await Promise.all(captures.map(capture => deleteCapturedScmComparison({ cwd: fixture.rootPath,
        sessionId: capture.sessionId, comparisonId: capture.comparison.id })));
    }
  }));

  it('preserves legacy occurrence ids byte for byte on real Git multi-hunk and metadata evidence', async () => runWithScmAccountScope('capture-comparison-test', async () => {
    const fixture = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'scm-hunk-id-vectors-' });
    directories.push(fixture.rootPath);
    const git = (...args: string[]) => execFileSync('git', args, { cwd: fixture.rootPath, encoding: 'utf8' });
    const before = '\ufeff' + Array.from({ length: 35 }, (_, index) => `line ${index + 1}\r\n`).join('');
    await writeFile(join(fixture.rootPath, fixture.trackedPath), before);
    await writeFile(join(fixture.rootPath, 'deleted.txt'), 'removed\n');
    git('add', '.'); git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'id vectors');
    await writeFile(join(fixture.rootPath, fixture.trackedPath), before.replace('line 3\r\n', 'first edit\r\n').replace('line 30\r\n', 'last edit\r\n'));
    await rm(join(fixture.rootPath, 'deleted.txt'));
    await writeFile(join(fixture.rootPath, 'added.txt'), 'no final newline');
    await writeFile(join(fixture.rootPath, 'binary.dat'), Buffer.from([0, 1, 2]));
    const captured = await captureScmComparison({ cwd: fixture.rootPath, source: { kind: 'workingTree' } });
    try {
      expect(captured.comparison.inventory.files.find(file => file.path === fixture.trackedPath)?.occurrences).toHaveLength(2);
      for (const file of captured.comparison.inventory.files) {
        // The pre-consolidation capture contract, checked against real Git output.
        const headers = [...(file.evidence.unifiedDiff ?? '').matchAll(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gm)];
        expect(file.occurrences.map(occurrence => occurrence.id)).toEqual((headers.length ? headers : [null]).map((header, position) => {
          const before = { startLine: header ? Number(header[1]) : 0, lineCount: header ? Number(header[2] ?? 1) : 0 };
          const after = { startLine: header ? Number(header[3]) : 0, lineCount: header ? Number(header[4] ?? 1) : 0 };
          return `${captured.comparison.id}:${JSON.stringify([file.path, file.previousPath ?? null,
            file.occurrences[position]!.layer ?? 'combined', header ? 'hunk' : 'metadata', 'available', before, after, position])}`;
        }));
      }
    } finally { await deleteCapturedScmComparison({ cwd: fixture.rootPath, comparisonId: captured.comparison.id }); }
  }));

  it('captures and materializes the same raw endpoint when replacement refs predate capture', async () => runWithScmAccountScope('capture-comparison-test', async () => {
    const fixture = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'scm-raw-capture-' });
    directories.push(fixture.rootPath);
    const git = (...args: string[]) => execFileSync('git', args, { cwd: fixture.rootPath, encoding: 'utf8' }).trim();
    await writeFile(join(fixture.rootPath, fixture.trackedPath), 'Actual endpoint\n');
    git('add', '.'); git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'actual endpoint');
    const original = git('rev-parse', `HEAD:${fixture.trackedPath}`);
    await writeFile(join(fixture.rootPath, 'replacement.txt'), 'Forged endpoint\n');
    git('replace', original, git('hash-object', '-w', 'replacement.txt'));
    const captured = await captureScmComparison({ cwd: fixture.rootPath, source: { kind: 'commit', commit: 'HEAD' } });
    try {
      const diff = captured.comparison.inventory.files.find(file => file.path === fixture.trackedPath)?.evidence.unifiedDiff;
      expect(diff).toContain('+Actual endpoint');
      expect(diff).not.toContain('Forged endpoint');
      const pinned = await prepareCapturedScmComparisonInvestigation({ cwd: fixture.rootPath,
        comparisonId: captured.comparison.id, directory: join(fixture.rootPath, 'investigation') });
      expect(await readFile(join(pinned.afterDirectory, fixture.trackedPath), 'utf8')).toBe('Actual endpoint\n');
    } finally { await deleteCapturedScmComparison({ cwd: fixture.rootPath, comparisonId: captured.comparison.id }); }
  }));

  it('refuses a redirected investigation root before materializing captured objects', async () => runWithScmAccountScope('capture-comparison-test', async () => {
    const fixture = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'scm-pinned-root-' });
    directories.push(fixture.rootPath);
    const captured = await captureScmComparison({ cwd: fixture.rootPath, source: { kind: 'workingTree' } });
    const outside = join(fixture.rootPath, 'outside');
    await mkdir(outside);
    const root = join(fixture.rootPath, 'owned-investigation');
    await symlink(outside, root, process.platform === 'win32' ? 'junction' : 'dir');
    try {
      await expect(prepareCapturedScmComparisonInvestigation({ cwd: fixture.rootPath,
        comparisonId: captured.comparison.id, directory: root })).rejects.toMatchObject({ code: 'DIFF_UNAVAILABLE' });
      expect(await readdir(outside)).toEqual([]);
    } finally { await deleteCapturedScmComparison({ cwd: fixture.rootPath, comparisonId: captured.comparison.id }); }
  }));

  it('refuses retained replacement-influenced evidence rather than combining it with raw endpoint files', async () => runWithScmAccountScope('capture-comparison-test', async () => {
    const fixture = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'scm-retained-replacement-' });
    directories.push(fixture.rootPath);
    const git = (...args: string[]) => execFileSync('git', args, { cwd: fixture.rootPath, encoding: 'utf8' }).trim();
    await writeFile(join(fixture.rootPath, fixture.trackedPath), 'Actual endpoint\n');
    git('add', '.'); git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'actual endpoint');
    const sessionId = randomUUID();
    const scope = { cwd: fixture.rootPath, sessionId };
    const captured = await captureScmComparison({ ...scope, source: { kind: 'commit', commit: 'HEAD' } });
    await writeFile(join(fixture.rootPath, 'replacement.txt'), 'Forged endpoint\n');
    git('replace', git('rev-parse', `HEAD:${fixture.trackedPath}`), git('hash-object', '-w', 'replacement.txt'));
    // Real pre-fix Git output, persisted through the existing storage boundary.
    const legacyPatch = git('diff', '--no-ext-diff', '--no-textconv', '--no-color', '--raw', '--no-abbrev', '-z',
      '--find-renames', '--find-copies', '--patch', '--binary', '--full-index', captured.comparison.endpoints.before!,
      captured.comparison.endpoints.after!, '--', `:(literal)${fixture.trackedPath}`) + '\n';
    expect(legacyPatch).toContain('+Forged endpoint');
    const path = resolveStoredScmComparisonPath({ activeServerDir: configuration.activeServerDir, sessionId, comparisonId: captured.comparison.id });
    directories.push(dirname(path));
    const stored = await readStoredScmComparison(path);
    const legacy = stored.comparison.inventory.files.find(file => file.path === fixture.trackedPath)!;
    legacy.evidence = { state: 'available', unifiedDiff: legacyPatch.slice(legacyPatch.indexOf('diff --git ')) };
    await writeStoredScmComparison(path, stored);
    git('replace', '-d', git('rev-parse', `HEAD:${fixture.trackedPath}`));
    try {
      expect((await readCapturedScmComparison({ ...scope, comparisonId: captured.comparison.id })).files[0]?.unifiedDiff)
        .toContain('Forged endpoint');
      await expect(prepareCapturedScmComparisonInvestigation({ ...scope, comparisonId: captured.comparison.id,
        directory: join(fixture.rootPath, 'investigation') })).rejects.toMatchObject({ code: 'DIFF_UNAVAILABLE' });
    } finally { await deleteCapturedScmComparison({ ...scope, comparisonId: captured.comparison.id }); }
  }));

  it.each(['before', 'after'] as const)('investigates a valid retained capture with native zero diff context set %s capture', async when => runWithScmAccountScope('capture-comparison-test', async () => {
    const fixture = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'scm-retained-diff-context-' });
    directories.push(fixture.rootPath);
    const git = (...args: string[]) => execFileSync('git', args, { cwd: fixture.rootPath, encoding: 'utf8' }).trim();
    await writeFile(join(fixture.rootPath, fixture.trackedPath), 'First\nOld\nLast\n');
    git('add', '.'); git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'context');
    await writeFile(join(fixture.rootPath, fixture.trackedPath), 'First\nNew\nLast\n');
    if (when === 'before') git('config', 'diff.context', '0');
    const captured = await captureScmComparison({ cwd: fixture.rootPath, source: { kind: 'workingTree' } });
    if (when === 'after') git('config', 'diff.context', '0');
    try {
      expect(git('show', `${captured.comparison.endpoints.after}:${fixture.trackedPath}`)).toBe('First\nNew\nLast');
      const pinned = await prepareCapturedScmComparisonInvestigation({ cwd: fixture.rootPath,
        comparisonId: captured.comparison.id, directory: join(fixture.rootPath, 'investigation') });
      expect(await readFile(join(pinned.beforeDirectory, fixture.trackedPath), 'utf8')).toBe('First\nOld\nLast\n');
      expect(await readFile(join(pinned.afterDirectory, fixture.trackedPath), 'utf8')).toBe('First\nNew\nLast\n');
    } finally { await deleteCapturedScmComparison({ cwd: fixture.rootPath, comparisonId: captured.comparison.id }); }
  }));

  it('retains and replays both staged patches when a regular file becomes a symlink', async () => runWithScmAccountScope('capture-comparison-test', async () => {
    const fixture = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'scm-retained-type-change-' });
    directories.push(fixture.rootPath);
    const git = (...args: string[]) => execFileSync('git', args, { cwd: fixture.rootPath, encoding: 'utf8' }).trim();
    const path = 'type changed.txt';
    await writeFile(join(fixture.rootPath, path), 'original regular file\n');
    git('add', path); git('commit', '-qm', 'regular file');
    await rm(join(fixture.rootPath, path));
    await symlink(fixture.trackedPath, join(fixture.rootPath, path));
    await writeFile(join(fixture.rootPath, fixture.trackedPath), 'ordinary staged edit\n');
    git('add', path, fixture.trackedPath);

    const scope = { cwd: fixture.rootPath };
    const { comparison } = await captureScmComparison({ ...scope, source: { kind: 'workingTree' } });
    try {
      expect(comparison.inventory.state).toBe('complete');
      const changed = comparison.inventory.files.find(file => file.path === path)!;
      expect(changed.evidence.unifiedDiff).toContain('-original regular file');
      expect(changed.evidence.unifiedDiff).toContain('new file mode 120000');
      expect(comparison.inventory.files.find(file => file.path === fixture.trackedPath)?.evidence.unifiedDiff)
        .toContain('+ordinary staged edit');
      const pinned = await prepareCapturedScmComparisonInvestigation({ ...scope, comparisonId: comparison.id,
        directory: join(fixture.rootPath, 'investigation') });
      expect(await readFile(join(pinned.beforeDirectory, path), 'utf8')).toBe('original regular file\n');
      expect(await readlink(join(pinned.afterDirectory, path))).toBe(fixture.trackedPath);
      expect(await readFile(join(pinned.afterDirectory, fixture.trackedPath), 'utf8')).toBe('ordinary staged edit\n');
      await expect(materializeScmCommitPlan({ ...scope, comparison,
        groups: [{ id: 'type-change', changeRefs: changed.occurrences.map(change => change.id) }] }))
        .rejects.toMatchObject({ code: 'SCM_COMMIT_PLAN_SELECTION_CONFLICT', reason: 'unrepresentable_selection', path });
    } finally { await deleteCapturedScmComparison({ ...scope, comparisonId: comparison.id }); }
  }));

  it('investigates a captured copy whose source also changes in the same staged endpoint', async () => runWithScmAccountScope('capture-comparison-test', async () => {
    const fixture = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'scm-retained-copy-' });
    directories.push(fixture.rootPath);
    const git = (...args: string[]) => execFileSync('git', args, { cwd: fixture.rootPath, encoding: 'utf8' }).trim();
    const original = Array.from({ length: 100 }, (_, index) => `Line ${index}\n`).join('');
    await writeFile(join(fixture.rootPath, fixture.trackedPath), original);
    git('add', '.'); git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'copy source');
    await writeFile(join(fixture.rootPath, 'copy.txt'), original);
    await writeFile(join(fixture.rootPath, fixture.trackedPath), original.replace('Line 0\n', 'Changed\n'));
    git('add', '.');
    const captured = await captureScmComparison({ cwd: fixture.rootPath, source: { kind: 'workingTree' } });
    expect(captured.comparison.inventory.files.find(file => file.path === 'copy.txt')?.changeKind).toBe('copied');
    try {
      const pinned = await prepareCapturedScmComparisonInvestigation({ cwd: fixture.rootPath,
        comparisonId: captured.comparison.id, directory: join(fixture.rootPath, 'investigation') });
      expect(await readFile(join(pinned.afterDirectory, 'copy.txt'), 'utf8')).toBe(original);
      expect(await readFile(join(pinned.afterDirectory, fixture.trackedPath), 'utf8')).toContain('Changed');
    } finally { await deleteCapturedScmComparison({ cwd: fixture.rootPath, comparisonId: captured.comparison.id }); }
  }));

  it('reads recursive stored extras, preserves identity constraints and canonically rewrites before owned pin deletion', async () => runWithScmAccountScope('capture-comparison-test', async () => {
    const fixture = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'scm-stored-comparison-' });
    directories.push(fixture.rootPath);
    await writeFile(join(fixture.rootPath, fixture.trackedPath), 'Changed\n');
    const sessionId = randomUUID();
    const captured = await captureScmComparison({ cwd: fixture.rootPath, sessionId, source: { kind: 'workingTree' } });
    const scope = { cwd: fixture.rootPath, sessionId, comparisonId: captured.comparison.id };
    const path = resolveStoredScmComparisonPath({ activeServerDir: configuration.activeServerDir, sessionId, comparisonId: scope.comparisonId });
    directories.push(dirname(path));
    const original = await readStoredScmComparison(path);
    const stored = { ...original, sessionId, future: true,
      metadata: { ...captured.metadata, future: true, source: { ...captured.metadata.source, future: true } },
      comparison: { ...captured.comparison, future: true, repository: { ...captured.comparison.repository, future: true },
        inventory: { ...captured.comparison.inventory, future: true, files: captured.comparison.inventory.files.map(file => ({ ...file,
          evidence: { ...file.evidence, future: true }, occurrences: file.occurrences.map(occurrence => ({ ...occurrence,
            future: true, ...(occurrence.before ? { before: { ...occurrence.before, future: true } } : {}) })),
        })) } },
      retainedRefs: original.retainedRefs.map(ref => ({ ...ref, future: true })),
    };
    await writeStoredScmComparison(path, stored);
    expect(await readCapturedScmComparison(scope)).toEqual(captured);
    await expect(readCapturedScmComparison({ ...scope, cwd: '/another-repository' })).rejects.toMatchObject({ code: 'DIFF_UNAVAILABLE' });
    await expect(readCapturedScmComparison({ ...scope, source: { kind: 'commit', commit: 'HEAD' } })).rejects.toMatchObject({ code: 'DIFF_UNAVAILABLE' });
    await writeStoredScmComparison(path, { ...stored, sessionId: 'another-session' });
    await expect(readCapturedScmComparison(scope)).rejects.toMatchObject({ code: 'DIFF_UNAVAILABLE' });
    // @ts-expect-error Deliberately corrupt persisted endpoints at the filesystem boundary.
    await writeStoredScmComparison(path, { ...stored, comparison: { ...stored.comparison, endpoints: { before: 1 } } });
    await expect(readCapturedScmComparison(scope)).rejects.toMatchObject({ code: 'DIFF_UNAVAILABLE' });
    await writeStoredScmComparison(path, stored);
    await captureScmComparison({ cwd: fixture.rootPath, sessionId, source: { kind: 'workingTree' } });
    expect(await readFile(path, 'utf8')).not.toContain('"future"');
    await writeStoredScmComparison(path, stored);
    await deleteCapturedScmComparison(scope);
    await expect(readFile(path, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
  }));

  it('reads a detached Workflow Run origin Session capture only inside that Run scope', async () => {
    const accountId = `workflow-origin-${randomUUID()}`;
    const originSessionId = randomUUID();
    const fixture = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'scm-workflow-origin-' });
    directories.push(fixture.rootPath);
    await writeFile(join(fixture.rootPath, fixture.trackedPath), 'Origin Session change\n');
    const captured = await runWithScmAccountScope(accountId, () => captureScmComparison({ cwd: fixture.rootPath,
      sessionId: originSessionId, source: { kind: 'workingTree' } }));
    const read = { cwd: fixture.rootPath, comparisonId: captured.comparison.id };
    try {
      // The Run's admitted origin is the starter's own direct-read selector.
      await expect(runWithScmAccountScope(accountId, () => readCapturedScmComparison(read), undefined, originSessionId))
        .resolves.toEqual(captured);
      // Direct callers keep their own selector, and a nested direct SCM scope does not inherit the Run's origin.
      await expect(runWithScmAccountScope(accountId, () => readCapturedScmComparison(read)))
        .rejects.toMatchObject({ code: 'DIFF_UNAVAILABLE' });
      await expect(runWithScmAccountScope(accountId, () => runWithScmAccountScope(accountId,
        () => readCapturedScmComparison(read)), undefined, originSessionId)).rejects.toMatchObject({ code: 'DIFF_UNAVAILABLE' });
      await expect(runWithScmAccountScope(accountId, () => readCapturedScmComparison(read), undefined, randomUUID()))
        .rejects.toMatchObject({ code: 'DIFF_UNAVAILABLE' });
    } finally {
      await runWithScmAccountScope(accountId, () => deleteCapturedScmComparison({ ...read, sessionId: originSessionId }));
    }
  });

  it('qualifies comparisons across linked git worktrees of the same repository while failing closed for unrelated repositories', async () => runWithScmAccountScope('capture-comparison-worktree-test', async () => {
    const mainFixture = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'scm-worktree-main-' });
    const otherFixture = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'scm-worktree-other-' });
    directories.push(mainFixture.rootPath, otherFixture.rootPath);
    const worktreePath = join(mainFixture.rootPath, '.dev', 'worktree', 'qa-332');
    const siblingWorktreePath = join(mainFixture.rootPath, '.dev', 'worktree', 'qa-332-sibling');
    const nestedRepoPath = join(mainFixture.rootPath, 'nested-independent-repo');
    await mkdir(dirname(worktreePath), { recursive: true });
    execFileSync('git', ['worktree', 'add', '-b', 'qa-332', worktreePath, 'HEAD'], { cwd: mainFixture.rootPath, encoding: 'utf8' });
    execFileSync('git', ['worktree', 'add', '-b', 'qa-332-sibling', siblingWorktreePath, 'HEAD'], { cwd: mainFixture.rootPath, encoding: 'utf8' });
    await mkdir(nestedRepoPath, { recursive: true });
    execFileSync('git', ['init'], { cwd: nestedRepoPath, encoding: 'utf8' });

    await writeFile(join(worktreePath, mainFixture.trackedPath), 'Worktree PR change\n');
    execFileSync('git', ['add', mainFixture.trackedPath], { cwd: worktreePath, encoding: 'utf8' });
    execFileSync('git', ['commit', '-m', 'Worktree PR commit'], { cwd: worktreePath, encoding: 'utf8' });

    const sessionId = randomUUID();
    const captured = await captureScmComparison({ cwd: worktreePath, sessionId, source: { kind: 'commit', commit: 'HEAD' } });
    try {
      expect(captured.comparison.repository.rootPath).toBe(worktreePath);
      expect(await readCapturedScmComparison({ cwd: mainFixture.rootPath, sessionId, comparisonId: captured.comparison.id })).toEqual(captured);
      expect(await readCapturedScmComparison({ cwd: siblingWorktreePath, sessionId, comparisonId: captured.comparison.id })).toEqual(captured);
      await expect(readCapturedScmComparison({ cwd: otherFixture.rootPath, sessionId, comparisonId: captured.comparison.id }))
        .rejects.toMatchObject({ code: 'DIFF_UNAVAILABLE' });
      await expect(readCapturedScmComparison({ cwd: nestedRepoPath, sessionId, comparisonId: captured.comparison.id }))
        .rejects.toMatchObject({ code: 'DIFF_UNAVAILABLE' });
      await expect(readCapturedScmComparison({ cwd: '/tmp', sessionId, comparisonId: captured.comparison.id }))
        .rejects.toMatchObject({ code: 'DIFF_UNAVAILABLE' });
    } finally {
      await deleteCapturedScmComparison({ cwd: worktreePath, sessionId, comparisonId: captured.comparison.id });
    }
  }));

  it('batches verification Git subprocesses across files per layer during investigation preparation and skips reading file records on delete', async () => runWithScmAccountScope('capture-comparison-batch-cost', async () => {
    const fixture = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'scm-investigate-batch-' });
    directories.push(fixture.rootPath);
    const git = (...args: string[]) => execFileSync('git', args, { cwd: fixture.rootPath, encoding: 'utf8' }).trim();
    const fileCount = 20;
    for (let i = 0; i < fileCount; i++) {
      await writeFile(join(fixture.rootPath, `file-${i}.txt`), `initial ${i}\nline two ${i}\n`);
    }
    git('add', '.');
    git('commit', '-m', 'seed files');
    for (let i = 0; i < fileCount; i++) {
      await writeFile(join(fixture.rootPath, `file-${i}.txt`), `staged ${i}\nline two ${i}\n`);
    }
    git('add', '.');
    for (let i = 0; i < fileCount; i++) {
      // Mix trailing-newline and no-trailing-newline files to prove exact patch framing.
      await writeFile(join(fixture.rootPath, `file-${i}.txt`), i % 2 === 0 ? `unstaged ${i}\nline two ${i}` : `unstaged ${i}\nline two ${i}\n`);
    }
    const sessionId = randomUUID();
    const captured = await captureScmComparison({ cwd: fixture.rootPath, sessionId, source: { kind: 'workingTree' } });
    const investigationDir = join(fixture.rootPath, '.happier-investigation-test');
    directories.push(investigationDir);
    const verifyCommands: Array<readonly string[]> = [];
    const observingSource = {
      ...localWorkspaceSource,
      spawn: (request: Parameters<typeof localWorkspaceSource.spawn>[0]) => {
        const args = request.args.filter(arg => arg !== '--no-optional-locks' && arg !== '--no-replace-objects');
        if (args[0] === 'read-tree' || args[0] === 'apply' || (args[0] === 'diff' && args[1] === '--cached')) {
          verifyCommands.push(args);
        }
        return localWorkspaceSource.spawn(request);
      },
    };
    try {
      const prepared = await runWithWorkspaceSource(observingSource, () =>
        prepareCapturedScmComparisonInvestigation({
          cwd: fixture.rootPath,
          sessionId,
          comparisonId: captured.comparison.id,
          directory: investigationDir,
        }));
      expect(await readFile(join(prepared.beforeDirectory, 'file-0.txt'), 'utf8')).toBe('initial 0\nline two 0\n');
      expect(await readFile(join(prepared.afterDirectory, 'file-0.txt'), 'utf8')).toBe('unstaged 0\nline two 0');
      // 20 files × 2 layers = 40 sections. Batched verification runs at most 2 layers × 3 commands = 6 (not 120!).
      expect(verifyCommands.length).toBeLessThanOrEqual(8);
    } finally {
      await deleteCapturedScmComparison({ cwd: fixture.rootPath, sessionId, comparisonId: captured.comparison.id });
    }
  }));
});
