import assert from 'node:assert/strict';
import { readFileSync, readdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { parse } from 'yaml';
import { evaluate } from './releaseConditionsTestkit.mjs';

const directory = new URL('../../.github/workflows/', import.meta.url);
const workflows = Object.fromEntries(readdirSync(directory).filter(file => /\.yml$/.test(file))
  .map(file => [file, parse(readFileSync(new URL(file, directory), 'utf8'))]));
if (process.env.GUARD_DEPLOY_WORKFLOW) workflows['deploy.yml'] = parse(readFileSync(process.env.GUARD_DEPLOY_WORKFLOW, 'utf8'));
// The existing channel admission owns the supported release control branches.
const channelGuard = workflows['release-channel.yml'].jobs.trusted_ref_guard.steps.map(step => step.run ?? '').join('\n');
const releaseRefs = [...new Set([...channelGuard.matchAll(/workflows\/release.yml@(refs\/heads\/[\w.]+)/g)].map(match => match[1]))];
assert.ok(releaseRefs.length);
const deployRefs = ['preview', 'production'].flatMap(environment => ['ui', 'server', 'website', 'docs'].map(component => `refs/heads/deploy/${environment}/${component}`));
function github(caller, ref, event_name = caller === 'deploy-on-deploy-branch.yml' ? 'push' : 'workflow_dispatch', repository = 'happier-dev/happier') {
  return { event_name, repository, ref, ref_name: ref.replace('refs/heads/', ''), workflow_ref: `${repository}/.github/workflows/${caller}@${ref}` };
}
function contexts(workflow) {
  const inputs = Object.fromEntries(Object.entries(workflow.on.workflow_call?.inputs ?? {}).map(([key, spec]) => [key, spec.type === 'boolean' ? true : spec.default ?? '']));
  const needs = Object.fromEntries(Object.keys(workflow.jobs).map(id => [id, { result: 'success', outputs: { retry_version: '', has_apk: 'true' } }]));
  return ['', '123'].flatMap(resume_run_id => ['', '1.2.3'].flatMap(retry_version =>
    ['build_and_submit', 'retry_android_store_submit', 'retry_store_publication', 'retry_testflight_distribution', 'ota'].map(action =>
      ({ inputs: { ...inputs, resume_run_id, retry_version, action, environment: 'production', platform: 'all' }, needs: structuredClone(needs) }))));
}
function callers(workflow) {
  const guard = workflow.jobs.release_actor_guard;
  return [...new Set([...String([guard?.if, ...(guard?.steps ?? []).map(step => step.if)]).matchAll(/workflows\/([\w-]+\.yml)@/g)].map(match => match[1]))];
}
function verifyJobs(corpus) {
  let evaluated = 0;
  // Deploy first so RED identifies the incident, rather than a neighboring refusal.
  for (const [file, workflow] of Object.entries(corpus).sort(([a], [b]) => Number(b === 'deploy.yml') - Number(a === 'deploy.yml'))) {
    const parents = callers(workflow);
    if (!parents.length) continue;
    for (const [id, job] of Object.entries(workflow.jobs)) {
      if (!job.if?.includes("needs.release_actor_guard.result == 'skipped'")) continue;
      const fixture = contexts(workflow).find(({ inputs, needs }) => evaluate(job.if, inputs, needs, github(file, releaseRefs[0])));
      assert.ok(fixture, `${file}/${id} needs a positive fixture`);
      const { inputs, needs } = fixture;
      for (const parent of [file, ...parents]) {
        const inherited = parent !== file;
        const refs = parent === 'deploy-on-deploy-branch.yml' ? deployRefs : releaseRefs;
        for (const ref of refs) for (const result of ['skipped', 'success', 'failure']) {
          needs.release_actor_guard.result = result;
          assert.equal(Boolean(evaluate(job.if, inputs, needs, github(parent, ref))), result === 'success' || (inherited && result === 'skipped'), `${file}/${id}: ${parent}@${ref}, guard ${result}`);
          evaluated++;
        }
        needs.release_actor_guard.result = 'skipped';
        for (const ref of ['refs/heads/untrusted', 'refs/tags/dev']) assert.equal(Boolean(evaluate(job.if, inputs, needs, github(parent, ref))), false, `${file}/${id} refuses skipped guard outside caller allowlist`);
      }
      needs.release_actor_guard.result = 'skipped';
      needs.trusted_ref_guard.result = 'failure';
      assert.equal(Boolean(evaluate(job.if, inputs, needs, github(parents[0], parents[0] === 'deploy-on-deploy-branch.yml' ? deployRefs[0] : releaseRefs[0]))), false, `${file}/${id} refuses failed control admission`);
    }
  }
  assert.ok(evaluated > 0);
}
test('admitted job conditions evaluate direct and guarded callers with skipped, success and failure guards', () => verifyJobs(workflows));

test('every actor-skip condition refuses callers outside the admitted ref, event and repository identity', () => {
  for (const [file, workflow] of Object.entries(workflows)) {
    const parents = callers(workflow);
    if (!parents.length) continue;
    const guard = workflow.jobs.release_actor_guard;
    const expression = guard.if ?? guard.steps.find(step => step.uses === './.github/actions/release-actor-guard').if;
    const { inputs, needs } = contexts(workflow)[0];
    for (const parent of parents) {
      const refs = parent === 'deploy-on-deploy-branch.yml' ? deployRefs : releaseRefs;
      for (const ref of refs) assert.equal(Boolean(evaluate(expression, inputs, needs, github(parent, ref))), false, `${file} inherits ${parent}@${ref}`);
      for (const ref of ['refs/heads/untrusted', 'refs/tags/dev']) assert.equal(Boolean(evaluate(expression, inputs, needs, github(parent, ref))), true, `${file} requires actor admission outside allowlist`);
      const wrongEvent = github(parent, refs[0], 'pull_request');
      assert.equal(Boolean(evaluate(expression, inputs, needs, wrongEvent)), true, `${file} refuses wrong caller event`);
      const wrongRepository = { ...github(parent, refs[0]), workflow_ref: `other/repo/.github/workflows/${parent}@${refs[0]}` };
      assert.equal(Boolean(evaluate(expression, inputs, needs, wrongRepository)), true, `${file} refuses wrong caller repository`);
    }
    assert.equal(Boolean(evaluate(expression, inputs, needs, github(file, releaseRefs[0]))), true, `${file} requires direct actor admission`);
  }
});
test('GitHub release publisher requires the admitted root caller', () => {
  const expression = workflows['publish-github-release.yml'].jobs.trusted_ref_guard.if;
  assert.ok(expression, 'publisher must restrict its caller before running trusted-ref admission');
  for (const ref of releaseRefs) assert.equal(evaluate(expression, {}, {}, github('release.yml', ref)), true);
  for (const caller of ['release.yml', 'publish-github-release.yml', 'nightly.yml']) for (const ref of ['refs/heads/untrusted', 'refs/tags/dev']) assert.equal(evaluate(expression, {}, {}, github(caller, ref)), false);
  assert.equal(evaluate(expression, {}, {}, github('nightly.yml', releaseRefs[0])), false);
});
test('OS-temp deploy regression control rejects the old trailing successful-guard requirement', () => {
  const scratch = mkdtempSync(join(tmpdir(), 'guard-deploy-condition-'));
  try {
    const workflow = structuredClone(workflows['deploy.yml']);
    workflow.jobs.deploy.if = workflow.jobs.deploy.if.replace(/\s*}}$/, " && (needs.release_actor_guard.result == 'success') }}");
    const path = join(scratch, 'deploy.json');
    writeFileSync(path, JSON.stringify(workflow));
    assert.throws(() => verifyJobs({ 'deploy.yml': parse(readFileSync(path, 'utf8')) }), /deploy.yml\/deploy: .*guard skipped/);
  } finally { rmSync(scratch, { recursive: true, force: true }); }
});
