import test from 'node:test';
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  buildWorkflowRunsEndpoint,
  main,
  selectExactCanonicalCiRun,
  selectExactSuccessfulCiRun,
} from './verify-existing-ci.mjs';

const sha = 'a'.repeat(40);

test('asks GitHub for the exact source SHA instead of relying on a finite recent-run window', () => {
  assert.equal(
    buildWorkflowRunsEndpoint('happier-dev/happier', 'tests.yml', 'dev', sha),
    `repos/happier-dev/happier/actions/workflows/tests.yml/runs?branch=dev&head_sha=${sha}&per_page=100`,
  );
});

test('selects a successful same-repository trusted CI run for the exact source and branch', () => {
  const selected = selectExactSuccessfulCiRun([
    { id: 1, path: '.github/workflows/tests.yml', head_sha: sha, head_branch: 'dev', event: 'pull_request', status: 'completed', conclusion: 'success', head_repository: { full_name: 'happier-dev/happier' } },
    { id: 2, path: '.github/workflows/tests.yml', head_sha: sha, head_branch: 'dev', event: 'push', status: 'completed', conclusion: 'failure', head_repository: { full_name: 'happier-dev/happier' } },
    { id: 3, path: '.github/workflows/tests.yml', head_sha: sha, head_branch: 'dev', event: 'push', status: 'completed', conclusion: 'success', head_repository: { full_name: 'fork/happier' } },
    { id: 4, path: '.github/workflows/tests.yml', head_sha: sha, head_branch: 'dev', event: 'push', status: 'completed', conclusion: 'success', head_repository: { full_name: 'happier-dev/happier' } },
  ], { repository: 'happier-dev/happier', sourceSha: sha, sourceBranch: 'dev' });

  assert.equal(selected.id, 4);
});

test('dev release discovery ignores a newer manual run', () => {
  const push = { id: 5, path: '.github/workflows/tests.yml', head_sha: sha, head_branch: 'dev', event: 'push', status: 'completed', conclusion: 'success', head_repository: { full_name: 'happier-dev/happier' } };
  const selected = selectExactSuccessfulCiRun([push, { ...push, id: 6, event: 'workflow_dispatch' }],
    { repository: 'happier-dev/happier', sourceSha: sha, sourceBranch: 'dev' });
  assert.equal(selected.id, 5);
});

test('selects an active trusted exact-SHA CI so the release can wait for it', () => {
  const selected = selectExactCanonicalCiRun([
    { id: 7, path: '.github/workflows/tests.yml', head_sha: sha, head_branch: 'dev', event: 'push', status: 'queued', conclusion: null, head_repository: { full_name: 'happier-dev/happier' } },
  ], { repository: 'happier-dev/happier', sourceSha: sha, sourceBranch: 'dev' });
  assert.equal(selected.id, 7);
});

test('fails when the exact source has no successful canonical CI', () => {
  assert.throws(() => selectExactSuccessfulCiRun([
    { id: 5, path: '.github/workflows/tests.yml', head_sha: 'b'.repeat(40), head_branch: 'dev', event: 'push', status: 'completed', conclusion: 'success', head_repository: { full_name: 'happier-dev/happier' } },
  ], { repository: 'happier-dev/happier', sourceSha: sha, sourceBranch: 'dev' }), /No exact-SHA canonical CI/);
});

test('does not admit a newer failed trusted run merely because an older run succeeded', () => {
  assert.throws(() => selectExactSuccessfulCiRun([
    { id: 8, path: '.github/workflows/tests.yml', head_sha: sha, head_branch: 'dev', event: 'push', status: 'completed', conclusion: 'success', head_repository: { full_name: 'happier-dev/happier' } },
    { id: 9, path: '.github/workflows/tests.yml', head_sha: sha, head_branch: 'dev', event: 'push', status: 'completed', conclusion: 'failure', head_repository: { full_name: 'happier-dev/happier' } },
  ], { repository: 'happier-dev/happier', sourceSha: sha, sourceBranch: 'dev' }), /completed\/failure/);
});

test('alpha attestation writes evidence only for successful canonical manual CI on the exact source', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'happier-ci-attestation-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const trustedRun = {
    id: 123, html_url: 'https://github.com/happier-dev/happier/actions/runs/123',
    path: '.github/workflows/tests.yml', head_sha: sha, head_branch: 'v0.3',
    event: 'workflow_dispatch', head_repository: { full_name: 'happier-dev/happier' },
    status: 'completed', conclusion: 'success',
  };
  const sourceProof = {
    schemaVersion: 1, runId: '123', sourceSha: sha, failures: [],
    lanes: [{
      id: 'release-contracts', result: 'success',
      outputs: { source_suite: 'release-contracts', source_profile: 'stable', source_policy: 'production', source_sha: sha },
    }, ...['gate-prepare', 'gate-source-policy', 'gate-compiler', 'gate-build-artifacts', 'gate-protocol', 'gate-ui-smoke', 'e2e-core']
      .map(id => ({ id, result: 'success', outputs: {} }))],
  };
  let evidence = sourceProof;
  let response = trustedRun;
  // GitHub's process boundary is replaced; parsing, admission and evidence writes stay real.
  const requests = [];
  t.mock.method(childProcess, 'spawnSync', (command, args) => {
    requests.push([command, args]);
    if (args[0] === 'api') return { status: 0, stdout: JSON.stringify(response), stderr: '' };
    writeFileSync(join(args[args.indexOf('--dir') + 1], 'ci-summary.json'), JSON.stringify(evidence));
    return { status: 0, stdout: '', stderr: '' };
  });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });

  const args = ['--repository', 'happier-dev/happier', '--source-sha', sha,
    '--source-branch', 'v0.3', '--source-profile', 'stable', '--run-id', '123'];
  for (const [label, overrides] of [
    ['trusted', {}],
    ['wrong-workflow', { path: '.github/workflows/other.yml' }],
    ['wrong-source', { head_sha: 'b'.repeat(40) }],
    ['wrong-branch', { head_branch: 'preview' }],
    ['push-run', { event: 'push' }],
    ['different-run', { id: 122 }],
    ['fork', { head_repository: { full_name: 'fork/happier' } }],
    ['pending', { status: 'in_progress' }],
    ['failed', { conclusion: 'failure' }],
  ]) {
    response = { ...trustedRun, ...overrides };
    requests.length = 0;
    const outputPath = join(root, label);
    const request = [...args, '--github-output', outputPath];
    if (label === 'trusted') {
      assert.deepEqual(await main(request), {
        runId: 123, runUrl: trustedRun.html_url, sourceSha: sha, sourceBranch: 'v0.3',
      });
      assert.match(await readFile(outputPath, 'utf8'), /^source_contracts_production=success$/m);
      assert.equal(requests[1][1][6], 'ci-lane-summary');
    } else {
      await assert.rejects(main(request), /not a successful canonical workflow_dispatch CI/);
      await assert.rejects(readFile(outputPath), { code: 'ENOENT' });
    }
    assert.deepEqual(requests[0], ['gh', ['api', 'repos/happier-dev/happier/actions/runs/123']]);
    assert.equal(requests.length, label === 'trusted' ? 2 : 1);
  }
  const candidate = args.with(args.indexOf('v0.3'), 'candidate/alpha-1');
  response = { ...trustedRun, head_branch: 'candidate/alpha-1' };
  assert.equal((await main(candidate)).sourceBranch, 'candidate/alpha-1');
  await assert.rejects(main(args), /not a successful canonical workflow_dispatch CI/);
  for (const overrides of [{ head_branch: 'candidate/other' }, { event: 'push' }, { head_sha: 'b'.repeat(40) }]) {
    response = { ...trustedRun, head_branch: 'candidate/alpha-1', ...overrides };
    await assert.rejects(main(candidate), /not a successful canonical workflow_dispatch CI/);
  }
  await assert.rejects(main(args.with(args.indexOf('v0.3'), 'feature/alpha-1')), /--source-branch must be/);
  response = trustedRun;
  for (const invalid of [
    { ...sourceProof, lanes: [sourceProof.lanes[0]] },
    ...sourceProof.lanes.slice(1).map(lane => ({ ...sourceProof, lanes: sourceProof.lanes.filter(other => other !== lane) })),
    { ...sourceProof, sourceSha: 'b'.repeat(40) },
    { ...sourceProof, lanes: [{ ...sourceProof.lanes[0], result: 'skipped' }] },
    { ...sourceProof, lanes: [{ ...sourceProof.lanes[0], id: 'binary-smoke' }] },
    { ...sourceProof, lanes: [{ ...sourceProof.lanes[0], outputs: { ...sourceProof.lanes[0].outputs, source_profile: 'integrated' } }] },
  ]) {
    evidence = invalid;
    await assert.rejects(main(args), /manual CI.*release-contracts proof/i);
  }
});

test('a release waits for the exact-SHA CI that is still running, then admits its success', async (t) => {
  const running = {
    id: 321, html_url: 'https://github.com/happier-dev/happier/actions/runs/321',
    path: '.github/workflows/tests.yml', head_sha: sha, head_branch: 'dev',
    event: 'push', head_repository: { full_name: 'happier-dev/happier' }, status: 'in_progress', conclusion: null,
  };
  let watched = false;
  let watchStatus = 0;
  const requests = [];
  // GitHub's process boundary is replaced; selection, waiting and admission stay real.
  t.mock.method(childProcess, 'spawnSync', (command, args) => {
    requests.push(args.slice(0, 2).join(' '));
    if (args[0] === 'run' && args[1] === 'watch') { watched = true; return { status: watchStatus, stdout: '', stderr: '' }; }
    const run = watched ? { ...running, status: 'completed', conclusion: watchStatus === 0 ? 'success' : 'failure' } : running;
    return { status: 0, stdout: JSON.stringify({ workflow_runs: [run] }), stderr: '' };
  });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  const args = ['--repository', 'happier-dev/happier', '--source-sha', sha, '--source-branch', 'dev'];

  assert.equal((await main(args)).runId, 321);
  assert.deepEqual(requests, ['api repos/happier-dev/happier/actions/workflows/tests.yml/runs?branch=dev&head_sha=' + sha + '&per_page=100', 'run watch',
    'api repos/happier-dev/happier/actions/workflows/tests.yml/runs?branch=dev&head_sha=' + sha + '&per_page=100']);

  watched = false;
  watchStatus = 1;
  await assert.rejects(main(args), /did not complete successfully/);
});


test('hotfix discovers canonical push CI by exact SHA across prepared hotfix branches', () => {
  const expected = { repository: 'happier-dev/happier', sourceSha: sha, sourceBranch: 'v0.3', sourceProfile: 'hotfix' };
  const run = { id: 123, path: '.github/workflows/tests.yml', head_sha: sha, head_branch: 'hotfix/0.3.1', event: 'push', status: 'completed', conclusion: 'success', head_repository: { full_name: expected.repository } };
  assert.equal(selectExactSuccessfulCiRun([run], expected).id, 123);
  assert.equal(buildWorkflowRunsEndpoint(expected.repository, 'tests.yml', expected.sourceBranch, sha, 'hotfix'), `repos/happier-dev/happier/actions/workflows/tests.yml/runs?head_sha=${sha}&per_page=100`);
  assert.throws(() => selectExactSuccessfulCiRun([run], { ...expected, sourceProfile: '' }));
  for (const invalid of [{ head_branch: 'feature/fix' }, { event: 'pull_request' }, { event: 'workflow_dispatch' }, { head_sha: 'b'.repeat(40) }, { path: '.github/workflows/other.yml' }, { head_repository: { full_name: 'fork/happier' } }]) {
    assert.throws(() => selectExactSuccessfulCiRun([{ ...run, ...invalid }], expected));
  }
});

test('hotfix discovery and explicit admission consume the candidate CI source proof', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'happier-hotfix-source-ci-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const run = { id: 123, path: '.github/workflows/tests.yml', head_sha: sha, head_branch: 'hotfix/0.3.1', event: 'push', status: 'completed', conclusion: 'success', head_repository: { full_name: 'happier-dev/happier' } };
  const proof = { schemaVersion: 1, runId: '123', sourceSha: sha, failures: [], lanes: [{ id: 'release-contracts', result: 'success', outputs: { source_suite: 'release-contracts', source_profile: 'stable', source_policy: 'production', source_sha: sha } }] };
  const endpoints = [];
  // Only GitHub's process boundary is mocked; source proof validation remains real.
  t.mock.method(childProcess, 'spawnSync', (command, args) => {
    assert.equal(command, 'gh');
    if (args[0] === 'api') {
      endpoints.push(args[1]);
      return { status: 0, stdout: JSON.stringify(args[1].includes('/workflows/') ? { workflow_runs: [run] } : run), stderr: '' };
    }
    writeFileSync(join(args[args.indexOf('--dir') + 1], 'ci-summary.json'), JSON.stringify(proof));
    return { status: 0, stdout: '', stderr: '' };
  });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  const output = join(root, 'output');
  const args = ['--repository', 'happier-dev/happier', '--source-sha', sha, '--source-branch', 'v0.3', '--source-profile', 'hotfix', '--github-output', output];
  assert.equal((await main(args)).runId, 123);
  assert.equal((await main([...args, '--run-id', '123'])).runId, 123);
  assert.match(await readFile(output, 'utf8'), /^source_contracts_production=success$/m);
  assert.deepEqual(endpoints, [
    `repos/happier-dev/happier/actions/workflows/tests.yml/runs?head_sha=${sha}&per_page=100`,
    'repos/happier-dev/happier/actions/runs/123',
  ]);
  proof.lanes[0].outputs.source_policy = 'preview';
  await assert.rejects(main(args), /Hotfix.*stable production/);
});
