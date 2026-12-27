import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';

import { DEFAULT_RELEASE_CI_LANES, readClassifierLaneGroups, verifyCanonicalCiEvidence } from '../pipeline/release/verify-existing-ci.mjs';
import { admitRelease } from '../pipeline/release/admit-release.mjs';
import { resolveNotesOnlySourceCi } from './classify-source-ci-paths.mjs';
import { evaluate } from '../release/releaseConditionsTestkit.mjs';

const workflow = YAML.parse(readFileSync(new URL('../../.github/workflows/tests.yml', import.meta.url), 'utf8'));
const repository = 'happier-dev/happier';
const groups = Object.fromEntries([
  'run_ui', 'run_cli', 'run_stack', 'run_server', 'run_shared_packages', 'run_typecheck', 'run_e2e_core',
].map((selection) => [selection, readClassifierLaneGroups()[selection]]));

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'happier-affected-ci-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  const write = (path, content) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  };
  const manifest = (path, name, dependencies = {}) =>
    write(path + '/package.json', JSON.stringify({ name, version: '0.2.16', dependencies }));
  const commit = (title) => {
    git('add', '-A');
    git('commit', '-qm', title);
    return git('rev-parse', 'HEAD');
  };
  git('init', '-q', '-b', 'dev');
  write('.git/info/exclude', '/bin/\n/ci.json\n/github-output\n/ci-summary.json\n');
  git('config', 'user.name', 'CI Fixture');
  git('config', 'user.email', 'ci@example.invalid');
  write('package.json', JSON.stringify({ workspaces: ['apps/ui', 'apps/cli', 'apps/server', 'apps/stack', 'packages/protocol', 'packages/tests'] }));
  manifest('apps/ui', '@happier-dev/app', { '@happier-dev/protocol': '*' });
  manifest('apps/cli', '@happier-dev/cli', { '@happier-dev/protocol': '*' });
  manifest('apps/server', '@happier-dev/server');
  manifest('apps/stack', '@happier-dev/stack');
  manifest('packages/protocol', '@happier-dev/protocol');
  manifest('packages/tests', '@happier-dev/tests', { '@happier-dev/protocol': '*' });
  write('apps/ui/sources/session.ts', 'original');
  write('apps/cli/src/session.ts', 'original');
  write('apps/ui/CHANGELOG.md', '## Release 2026-10-08.1 - 2026-10-08\n\n<!-- happier-release-note-projections:v1\n' +
    JSON.stringify({ expo: { message: 'Update.' }, appStore: { whatsNew: 'Update.' }, playStore: { whatsNew: 'Update.' } }) + '\n-->\n\nUpdate.\n');
  const baseSha = commit('full baseline');
  const run = (id, sha, overrides = {}) => ({
    id, path: '.github/workflows/tests.yml', head_sha: sha, head_branch: 'dev', event: 'push',
    status: 'completed', conclusion: 'success', head_repository: { full_name: repository }, ...overrides,
  });
  const allIds = ['ci_plan', 'trusted_ref_guard', ...Object.values(groups).flat()];
  const summary = (id, sha, inherited = {}, base = null, historical = false) => ({
    schemaVersion: 1, cliLaneFormat: 'split', runId: String(id), sourceSha: sha, failures: [],
    ...(!historical ? { base } : {}),
    lanes: allIds.map((id) => ({
      id,
      result: inherited[id] ? 'skipped' : 'success',
      ...(!historical && { evidence: inherited[id] ? { kind: 'inherited', fromRunId: inherited[id] } : { kind: 'ran' } }),
      outputs: id === 'ci_plan' ? Object.fromEntries(Object.keys(workflow.jobs.ci_plan.outputs)
        .filter((name) => name.startsWith('run_')).map((name) => [name, String(groups[name]?.every((id) => !inherited[id]) ?? false)])) : {},
    })),
  });
  const runs = [run(42, baseSha)];
  const summaries = { 42: summary(42, baseSha, {}, null, true) };
  const savedPath = process.env.PATH;
  process.env.PATH = join(root, 'bin') + ':' + savedPath;
  t.after(() => { process.env.PATH = savedPath; });
  const data = join(root, 'ci.json');
  write('bin/gh', '#!/usr/bin/env node\n' + `
    const fs = require('node:fs');
    const { runs, summaries } = JSON.parse(fs.readFileSync(${JSON.stringify(data)}));
    const args = process.argv.slice(2);
    if (args[0] === 'api' && args[1].includes('/workflows/tests.yml/')) {
      const query = new URLSearchParams(args[1].split('?')[1]);
      console.log(JSON.stringify({workflow_runs: runs.filter(run =>
        (!query.get('head_sha') || run.head_sha === query.get('head_sha')) &&
        (!query.get('branch') || run.head_branch === query.get('branch')) && run.conclusion === 'success')}));
    } else if (args[0] === 'api') {
      console.log(JSON.stringify(runs.find(run => run.id === Number(args[1].split('/').at(-1)))));
    } else {
      const payload = summaries[Number(args[2])];
      if (!payload) process.exit(1);
      fs.writeFileSync(args[args.indexOf('--dir')+1]+'/ci-summary.json', JSON.stringify(payload));
    }
  `);
  execFileSync('chmod', ['+x', join(root, 'bin/gh')]);
  const sync = () => write('ci.json', JSON.stringify({ runs, summaries }));
  const plan = (sourceSha, sourceBranch = 'dev', before = baseSha, runAttempt = '1') => {
    sync();
    const step = workflow.jobs.ci_plan.steps.find((step) => step.id === 'affected');
    const outputs = {};
    if (step && evaluate(step.if, {}, {}, { event_name: 'push', ref: 'refs/heads/' + sourceBranch, run_attempt: runAttempt }, { notes: { outputs: { notes_only: 'false' } } })) {
      // Execute the checked-in planner step, with only Actions context and GitHub REST supplied by the fixture.
      const output = join(root, 'github-output');
      write('github-output', '');
      const command = step.run.replace('scripts/ci/classify-source-ci-paths.mjs', fileURLToPath(new URL('./classify-source-ci-paths.mjs', import.meta.url)));
      const child = spawnSync('bash', ['-e', '-c', command], { cwd: root, encoding: 'utf8', env: {
        ...process.env, GITHUB_OUTPUT: output, GITHUB_REPOSITORY: repository,
        CI_SOURCE_SHA: sourceSha, CI_BASE_SHA: before, CI_SOURCE_BRANCH: sourceBranch, GITHUB_RUN_ATTEMPT: runAttempt,
      } });
      assert.equal(child.status, 0, child.stderr);
      for (const line of readFileSync(output, 'utf8').trim().split('\n').filter(Boolean)) {
        const separator = line.indexOf('=');
        outputs[line.slice(0, separator)] = line.slice(separator + 1);
      }
    }
    const selected = Object.fromEntries(Object.keys(groups).map((output) => [output, evaluate(workflow.jobs.ci_plan.outputs[output], {}, {},
      { event_name: 'push', ref_name: sourceBranch, ref: 'refs/heads/' + sourceBranch },
      { affected: { outputs }, notes: { outputs: {} }, changes: { outputs: {} }, unmatched: { outputs: {} } })]));
    return { selected, outputs };
  };
  return { root, git, write, commit, baseSha, run, summary, runs, summaries, sync, plan };
}

test('ordinary push planning uses complete diffs and inherits only compatible lane groups', (t) => {
  const f = fixture(t);
  const check = (changed, title, selected) => {
    f.git('checkout', '--detach', f.baseSha);
    for (const file of changed) f.write(file, title);
    const head = f.commit(title);
    const result = f.plan(head).selected;
    assert.deepEqual(Object.keys(result).filter((key) => result[key]), selected, title);
  };
  // Each case descends from the tested baseline independently.
  for (const [path, title, selected] of [
    ['docs/guide.md', 'docs only', []],
    ['apps/ui/sources/session.ts', 'UI leaf', ['run_ui', 'run_typecheck', 'run_e2e_core']],
    ['apps/cli/src/session.ts', 'CLI leaf', ['run_cli', 'run_typecheck', 'run_e2e_core']],
    ['packages/protocol/src/index.ts', 'shared fan-out', ['run_ui', 'run_cli', 'run_shared_packages', 'run_typecheck', 'run_e2e_core']],
    ['packages/tests/suites/core-e2e/session.slow.e2e.test.ts', 'end-to-end test only', ['run_shared_packages', 'run_typecheck', 'run_e2e_core']],
    // CLI unit tests import these helpers.
    ...['packages/tests/src/testkit/daemon.ts', 'yarn.lock', '.github/workflows/other.yml', 'unknown.ts', 'apps/ui/CHANGELOG.md', 'apps/ui/sources/changelog/changelog.json'].map((path) => [path, path, Object.keys(groups)]),
  ]) check([path], title, selected);
});

test('failed intervening pushes, rename/deletion, ineligible refs and full retry preserve required work', (t) => {
  const f = fixture(t);
  f.git('mv', 'apps/ui/sources/session.ts', 'apps/cli/src/moved.ts');
  f.git('rm', 'apps/cli/src/session.ts');
  const failed = f.commit('rename across workspaces and delete CLI source');
  f.runs.unshift(f.run(43, failed, { conclusion: 'failure' }));
  f.write('docs/guide.md', 'docs');
  const sourceSha = f.commit('docs after the failed push');
  const { selected, outputs } = f.plan(sourceSha, 'dev', failed);
  assert.equal(outputs.affected_base_sha, f.baseSha);
  for (const key of ['run_ui', 'run_cli', 'run_e2e_core']) assert.equal(selected[key], true);
  assert.equal(selected.run_server, false);
  f.git('tag', 'cli-v0.2.16', f.baseSha);
  f.git('checkout', '-b', 'hotfix/from-tag', 'cli-v0.2.16');
  f.write('apps/cli/src/session.ts', 'stable fix');
  const hotfix = f.commit('stable hotfix');
  assert.equal(f.plan(hotfix, 'hotfix/from-tag', f.baseSha).outputs.affected_base_sha, undefined);
  assert.equal(Object.values(f.plan(sourceSha, 'dev', failed, '2').selected).every(Boolean), true);
  f.runs.length = 0;
  assert.equal(Object.values(f.plan(sourceSha, 'dev', failed).selected).every(Boolean), true);
});

test('dev release requires exact push and direct successful ancestor lanes irrespective of suite profile', async (t) => {
  const f = fixture(t);
  f.write('docs/guide.md', 'new docs');
  const head = f.commit('docs only');
  const { outputs } = f.plan(head);
  const selected = Object.fromEntries(Object.keys(workflow.jobs.ci_plan.outputs)
    .filter((name) => name.startsWith('run_')).map((name) => [name, outputs[name] ?? 'false']));
  // Exercise the existing summary collector with real planner output and Actions-shaped job results.
  const collect = workflow.jobs.ci_summary.steps.find((step) => step.id === 'summary').run;
  const needs = Object.fromEntries(Object.values(groups).flat().map((id) => [id, { result: 'skipped' }]));
  needs.ci_plan = { result: 'success', outputs: { ...selected, ...outputs, run_release_contracts: 'true' } };
  needs.trusted_ref_guard = { result: 'success' };
  needs['release-contracts'] = { result: 'success', outputs: {
    source_suite: 'release-contracts', source_sha: head, source_profile: 'stable', source_policy: 'production',
  } };
  const collected = spawnSync('bash', ['-e', '-c', collect], { cwd: f.root, encoding: 'utf8', env: {
    ...process.env, NEEDS_JSON: JSON.stringify(needs), CI_RUN_ID: '44', CI_SOURCE_SHA: head,
  } });
  assert.equal(collected.status, 0, collected.stderr);
  f.runs.push(f.run(44, head));
  f.summaries[44] = JSON.parse(readFileSync(join(f.root, 'ci-summary.json'), 'utf8'));
  const inherited = f.summaries[44].lanes.filter(lane => lane.evidence?.kind === 'inherited');
  assert.equal(inherited.length, Object.values(groups).flat().length);
  assert.ok(inherited.every(lane => lane.result === 'skipped' && lane.evidence.fromRunId === '42'));
  const verify = (releaseKind) => {
    f.sync();
    return verifyCanonicalCiEvidence({
      repoRoot: f.root, repository, sourceSha: head, sourceBranch: 'dev', runId: '44',
      requiredLanes: [...DEFAULT_RELEASE_CI_LANES], releaseKind, sourceProfile: 'stable',
    });
  };
  const exact = await verify('dev');
  assert.equal(exact.head_sha, head);
  assert.equal(exact.sourceSuiteReuse.source_contracts_production, 'success');
  f.git('remote', 'add', 'origin', f.root);
  const devRequest = {
    entry: 'hosted', environment: 'dev', profile: 'integrated', repoRoot: f.root, repository,
    sourceSha: head, controlSha: head, sourceBranch: 'dev', ciRunId: '44', risks: {},
  };
  const admitted = await admitRelease(devRequest, { devPlanningRefs: { head, rollingSources: [f.baseSha] } });
  assert.equal(admitted.ci.head_sha, head);
  assert.equal(admitted.sourceContractsResult, 'success');
  await assert.rejects(admitRelease({ ...devRequest, environment: 'production', profile: 'stable' }),
    { code: 'CI_INHERITANCE_FORBIDDEN' });
  const exactSuite = f.summaries[44].lanes.find(({ id }) => id === 'release-contracts');
  exactSuite.outputs.source_sha = f.baseSha;
  assert.equal((await verify('dev')).sourceSuiteReuse.source_contracts_production, '');
  await assert.rejects(admitRelease(devRequest, { devPlanningRefs: { head, rollingSources: [f.baseSha] } }),
    /exact-source release contract evidence is required/);
  exactSuite.outputs.source_sha = head;
  f.runs[1].conclusion = 'failure';
  await assert.rejects(verify('dev'), /successful canonical push CI/);
  f.runs[1].conclusion = 'success';
  f.summaries[44].lanes.find(({ id }) => id === 'ci_plan').outputs.run_typecheck = 'true';
  await assert.rejects(verify('dev'), /classifier-selected lane typecheck did not succeed/);
  f.summaries[44].lanes.find(({ id }) => id === 'ci_plan').outputs.run_typecheck = 'false';
  for (const kind of ['stable', 'hotfix']) {
    await assert.rejects(verify(kind), { code: 'CI_INHERITANCE_FORBIDDEN' });
  }
  f.write('apps/ui/sources/session.ts', 'a real UI change');
  const differentHead = f.commit('UI made the inherited UI lanes stale');
  f.runs.push(f.run(45, differentHead));
  f.summaries[45] = { ...f.summaries[44], runId: '45', sourceSha: differentHead };
  f.sync();
  await assert.rejects(verifyCanonicalCiEvidence({
    repoRoot: f.root, repository, sourceSha: differentHead, sourceBranch: 'dev', runId: '45',
    requiredLanes: [...DEFAULT_RELEASE_CI_LANES], releaseKind: 'dev', sourceProfile: 'stable',
  }), { code: 'CI_INHERITANCE_INVALID', message: /classification of the exact source range/ });
  for (const result of ['skipped', 'failure', 'inherited']) {
    const baseline = f.summary(42, f.baseSha, result === 'inherited' ? { typecheck: '41' } : {},
      result === 'inherited' ? { sha: 'b'.repeat(40), runId: '41' } : null);
    if (result !== 'inherited') {
      const lane = baseline.lanes.find(({ id }) => id === 'typecheck');
      delete lane.evidence;
      lane.result = result;
      baseline.lanes.find(({ id }) => id === 'ci_plan').outputs.run_typecheck = 'false';
    }
    f.summaries[42] = baseline;
    await assert.rejects(verify('dev'), { code: 'CI_INHERITANCE_INVALID' });
  }
  f.git('checkout', '--detach', f.baseSha);
  f.write('apps/ui/sources/session.ts', 'sibling');
  const unrelated = f.commit('sibling');
  f.runs[0] = f.run(42, unrelated);
  f.summaries[42] = f.summary(42, unrelated);
  f.summaries[44].base.sha = unrelated;
  await assert.rejects(verify('dev'), { code: 'CI_INHERITANCE_INVALID' });
});

test('notes-child exception requires a wholly executed baseline', async (t) => {
  const f = fixture(t);
  const notesPath = 'apps/ui/CHANGELOG.md';
  f.write(notesPath, readFileSync(join(f.root, notesPath), 'utf8') + '\nCorrected notes.\n');
  const sourceSha = f.commit('release notes');
  const input = { repoRoot: f.root, repository, sourceSha, sourceBranch: 'dev', baseSha: f.baseSha };
  f.sync();
  assert.equal((await resolveNotesOnlySourceCi(input)).notesOnly, true);
  f.summaries[42] = f.summary(42, f.baseSha, { typecheck: '41' }, { sha: 'b'.repeat(40), runId: '41' });
  f.sync();
  assert.equal((await resolveNotesOnlySourceCi(input)).notesOnly, false);
  assert.ok(Object.values(f.plan(sourceSha).selected).every(Boolean));

  // Looking only at the tested range could hide a push that reverts release
  // metadata to its baseline value. The materialization still runs full CI.
  f.write(notesPath, f.git('show', `${f.baseSha}:${notesPath}`) + '\n');
  f.write('docs/guide.md', 'new docs');
  const reverted = f.commit('materialize matching release notes');
  assert.ok(Object.values(f.plan(reverted, 'dev', sourceSha).selected).every(Boolean));
});
