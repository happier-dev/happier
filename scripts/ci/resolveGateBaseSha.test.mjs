import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { resolveGateBaseSha } from './resolveGateBaseSha.mjs';
import { selectAffectedGatePackages } from './selectAffectedGatePackages.mjs';

async function repository(t) {
  const repoRoot = await mkdtemp(join(tmpdir(), 'happier-gate-base-'));
  t.after(() => rm(repoRoot, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd: repoRoot, encoding: 'utf8' }).trim();
  git('init', '-q');
  const commit = async (name) => {
    await writeFile(join(repoRoot, name), name);
    git('add', name);
    git('-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-q', '-m', name);
    return git('rev-parse', 'HEAD');
  };
  return { repoRoot, commit, git };
}

// The GitHub REST API is the external boundary. A pending run that concurrency
// replaced is cancelled before any job is created, so it lists no jobs.
function githubApi({ runs, jobsByRun }) {
  const requests = [];
  return {
    requests,
    ghApi: async (path) => {
      requests.push(path);
      if (path.includes('/workflows/tests.yml/runs?')) return { workflow_runs: runs };
      const runId = /\/runs\/(\d+)\/jobs/u.exec(path)?.[1];
      if (runId) return { total_count: jobsByRun[runId] ?? 0, jobs: [] };
      throw new Error(`unexpected request ${path}`);
    },
  };
}

test('a push diffs against the newest earlier successful run, retaining failed and replaced work', async t => {
  const { repoRoot, commit } = await repository(t);
  const started = await commit('started');
  const failed = await commit('failed-ui');
  const replacedA = await commit('replaced-a');
  const replacedB = await commit('replaced-b');
  const head = await commit('head');
  const { ghApi } = githubApi({
    runs: [
      { id: 40, head_sha: head },
      { id: 35, head_sha: replacedB, conclusion: null },
      { id: 30, head_sha: replacedB, conclusion: 'cancelled' },
      { id: 20, head_sha: replacedA, conclusion: 'cancelled' },
      { id: 15, head_sha: failed, conclusion: 'failure' },
      { id: 10, head_sha: started, conclusion: 'success' },
      { id: 5, head_sha: replacedA, conclusion: 'success' },
    ],
    jobsByRun: { 10: 12, 15: 12, 30: 1 },
  });
  const base = await resolveGateBaseSha({ repoRoot, eventName: 'push', repository: 'o/r', branch: 'v0.3',
    runId: '40', headSha: head, ghApi });
  assert.equal(base, started);
});

test('pull requests keep their merge base and a push without a usable successful run selects everything', async t => {
  const { repoRoot, commit } = await repository(t);
  const first = await commit('first');
  const head = await commit('head');
  const { ghApi, requests } = githubApi({ runs: [], jobsByRun: {} });
  assert.equal(await resolveGateBaseSha({ repoRoot, eventName: 'pull_request', pullRequestBaseSha: first,
    headSha: head, ghApi }), first);
  assert.deepEqual(requests, []);
  // No earlier successful run (or one whose commit this clone lacks) is not proof
  // that nothing changed: the empty base widens selection to the whole tree.
  assert.equal(await resolveGateBaseSha({ repoRoot, eventName: 'push', repository: 'o/r', branch: 'v0.3',
    runId: '40', headSha: head, ghApi }), '');
  const missing = githubApi({ runs: [{ id: 10, head_sha: 'f'.repeat(40), conclusion: 'success' }], jobsByRun: { 10: 3 } });
  assert.equal(await resolveGateBaseSha({ repoRoot, eventName: 'push', repository: 'o/r', branch: 'v0.3',
    runId: '40', headSha: head, ghApi: missing.ghApi }), '');
});

test('a first hotfix push selects changes since the canonical stable release rather than the whole tree', async t => {
  const { repoRoot, commit, git } = await repository(t);
  await mkdir(join(repoRoot, 'apps/ui'), { recursive: true });
  await writeFile(join(repoRoot, 'package.json'), JSON.stringify({ private: true }));
  await writeFile(join(repoRoot, 'pnpm-workspace.yaml'), 'packages:\n  - apps/*\n');
  await writeFile(join(repoRoot, 'apps/ui/package.json'), JSON.stringify({ name: '@happier-dev/app' }));
  git('add', 'package.json', 'pnpm-workspace.yaml', 'apps/ui/package.json');
  const stable = await commit('stable');
  git('branch', 'main');
  git('tag', 'cli-v0.3.0');
  const head = await commit('apps/ui/fix.ts');
  git('branch', 'hotfix/0.3.1');
  const remote = join(repoRoot, 'remote.git');
  git('clone', '--bare', '.', remote);
  git('remote', 'add', 'origin', remote);
  const { ghApi, requests } = githubApi({ runs: [], jobsByRun: {} });
  const base = await resolveGateBaseSha({ repoRoot, eventName: 'push', repository: 'o/r', branch: 'hotfix/0.3.1', runId: '40', headSha: head, ghApi });
  assert.equal(base, stable);
  assert.deepEqual(await selectAffectedGatePackages({ rootDir: repoRoot, changedPaths: git('diff', '--name-only', base, head).split('\n') }), ['ui']);
  assert.deepEqual(requests, [], 'hotfix changes use the stable release owner, not a prior CI run');
});

test('manual v0.3 uses the last successful dispatch or the requested ancestor, otherwise full', async t => {
  const { repoRoot, commit } = await repository(t);
  const first = await commit('first');
  const latest = await commit('latest');
  const headSha = await commit('head');
  const api = githubApi({ runs: [first, latest].map((head_sha, id) => ({ id, head_sha, conclusion: 'success' })) });
  const input = { repoRoot, eventName: 'workflow_dispatch', branch: 'v0.3', repository: 'o/r', runId: '4', headSha, ghApi: api.ghApi };
  assert.equal(await resolveGateBaseSha(input), latest);
  assert.match(api.requests[0], /event=workflow_dispatch&branch=v0\.3&status=success/);
  assert.equal(await resolveGateBaseSha({ ...input, baseSha: first }), first);
  assert.equal(await resolveGateBaseSha({ ...input, baseSha: 'HEAD' }), '');
  assert.equal(await resolveGateBaseSha({ ...input, ghApi: githubApi({ runs: [] }).ghApi }), '');
  const candidate = githubApi({ runs: [] });
  assert.equal(await resolveGateBaseSha({ ...input, branch: 'candidate/alpha-1', ghApi: candidate.ghApi }), '');
  assert.match(candidate.requests[0], /event=workflow_dispatch&branch=candidate%2Falpha-1&status=success/);
});
