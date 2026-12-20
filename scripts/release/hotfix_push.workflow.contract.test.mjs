import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { parse } from 'yaml';
import { evaluate } from './releaseConditionsTestkit.mjs';

const workflow = async name => parse(await readFile(new URL(`../../.github/workflows/${name}`, import.meta.url), 'utf8'));

test('hotfix pushes always produce contracts and classifier-selected source lanes while dev without ancestor proof keeps full coverage', async () => {
  const {jobs} = await workflow('tests.yml');
  const select = (branch, changes = {}, notesOnly = 'false') => {
    const steps = {affected: {outputs: {}}, notes: {outputs: {notes_only: notesOnly}}, changes: {outputs: changes}, unmatched: {outputs: {}}, pre_release: {outputs: {}}};
    return Object.fromEntries(Object.entries(jobs.ci_plan.outputs).filter(([key]) => key.startsWith('run_') && key !== 'run_build_smoke').map(([key, expression]) => [key, evaluate(expression, {}, {}, {event_name: 'push', ref_name: branch, ref: `refs/heads/${branch}`}, steps)]));
  };
  const website = select('hotfix/website', {changed: 'true'});
  assert.equal(website.run_release_contracts, true, 'code-only hotfix must carry stable production contracts proof');
  assert.equal(website.run_server, false);
  assert.equal(website.run_ui, false);
  assert.equal(website.run_cli, false);
  assert.equal(website.run_typecheck, false);
  assert.equal(website.run_e2e_core, false);
  const server = select('hotfix/server', {changed: 'true', server: 'true'});
  assert.equal(server.run_server, true);
  assert.equal(server.run_ui, false);
  assert.equal(server.run_stack, false);
  assert.equal(select('hotfix/shared', {all: 'true'}).run_ui, true, 'broadly classified changes preserve full coverage');
  assert.equal(select('hotfix/metadata', {}, 'true').run_release_contracts, true);
  assert.equal(select('dev').run_release_contracts, false);
  assert.equal(select('dev', {release_contracts: 'true'}).run_release_contracts, true);
  assert.equal(select('dev').run_ui, true);
  assert.equal(select('dev').run_server, true);
});

test('hotfix preflight prepares cached package-manager downloads before exact native comparison without a competing 15-minute cutoff', async () => {
  const {jobs} = await workflow('release.yml');
  const preflight = jobs.hotfix_analysis;
  assert.equal(preflight.steps.some(step => /^actions\/cache(?:@|\/save@)/u.test(step.uses ?? '')), false, 'admission may restore caches but must never persist snapshot writes');
  const dispatch = preflight.steps.findIndex(step => step.id === 'analyze');
  const corepack = preflight.steps.findIndex(step => step.uses === './.github/actions/enable-corepack-yarn');
  const cache = preflight.steps.findIndex(step => step.uses === './.github/actions/install-yarn-dependencies'
    && step.with['restore-only'] === 'true');
  assert.ok(corepack >= 0 && corepack < dispatch);
  assert.ok(cache > corepack && cache < dispatch);
  assert.equal(preflight['timeout-minutes'], undefined, 'independent exact snapshot installs use the containing hosted-job budget');
});


test('hotfix lane classifier diffs against the stable release even when dev contains an earlier failed hotfix push', async t => {
  const {jobs} = await workflow('tests.yml');
  const classifier = jobs.ci_plan.steps.find(step => step.id === 'changes');
  const tags = { hotfix_base: { outputs: { base_sha: 'stable-tag-sha' } }, affected: { outputs: {} } };
  assert.equal(evaluate(classifier.with.base, {}, {}, {}, tags), 'stable-tag-sha');
  const push = { event_name: 'push', ref_name: 'hotfix/server', sha: 'event-source-sha', run_attempt: 1 };
  assert.equal(evaluate(classifier.with.ref, {}, {}, push, tags), push.sha);
  const notes = jobs.ci_plan.steps.find(step => step.id === 'notes');
  assert.equal(evaluate(notes.if, {}, {}, push), false, 'hotfixes select against the stable base even on notes-only follow-up pushes');
  assert.equal(evaluate(notes.if, {}, {}, { ...push, ref_name: 'dev' }), true);
  const baseline = jobs.ci_plan.steps.find(step => step.id === 'hotfix_base');
  assert.ok(baseline, 'stable release owner must supply the classifier base');
  assert.equal(evaluate(baseline.if, {select_jobs_explicitly: false}, {}, {event_name: 'push', ref_name: 'hotfix/server'}), true);
  assert.equal(evaluate(baseline.if, {select_jobs_explicitly: false}, {}, {event_name: 'push', ref_name: 'dev'}), false);
  const root = await mkdtemp(join(tmpdir(), 'hf02-stable-base-'));
  t.after(() => rm(root, {recursive: true, force: true}));
  const git = (...args) => execFileSync('git', args, {cwd: root, encoding: 'utf8'}).trim();
  git('init', '-q');
  const commit = async name => {
    await writeFile(join(root, name), name);
    git('add', '.');
    git('-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', name);
    return git('rev-parse', 'HEAD');
  };
  await mkdir(join(root, 'scripts/pipeline/release'), {recursive: true});
  // Use the real owner from this worktree; only Git/remote history is a fixture.
  await writeFile(join(root, 'scripts/pipeline/release/compute-versioned-component-changes.mjs'),
    `export {resolveLatestStableReleaseBaseline} from ${JSON.stringify(new URL('../pipeline/release/compute-versioned-component-changes.mjs', import.meta.url).href)};`);
  const stable = await commit('stable');
  git('branch', 'main');
  git('tag', 'cli-v0.2.0');
  await mkdir(join(root, 'apps/ui'), {recursive: true});
  await commit('apps/ui/failed.ts');
  git('branch', 'dev');
  await mkdir(join(root, 'apps/server'), {recursive: true});
  const head = await commit('apps/server/fix.ts');
  git('clone', '--bare', '.', join(root, 'remote.git'));
  git('remote', 'add', 'origin', join(root, 'remote.git'));
  const output = join(root, 'output');
  execFileSync('bash', ['-c', baseline.run], {cwd: root, env: {...process.env, GITHUB_SHA: head, GITHUB_OUTPUT: output}});
  const base = (await readFile(output, 'utf8')).trim().split('=')[1];
  assert.equal(base, stable);
  assert.deepEqual(git('diff', '--name-only', base, head, '--', 'apps').split('\n'), ['apps/server/fix.ts', 'apps/ui/failed.ts']);
});
