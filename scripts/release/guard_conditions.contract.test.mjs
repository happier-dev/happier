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
const channelGuard = workflows['release.yml'].jobs.release_preflight.steps.map(step => step.run ?? '').join('\n');
const releaseRefs = [...new Set([...channelGuard.matchAll(/workflows\/release.yml@(refs\/heads\/[\w.]+)/g)].map(match => match[1]))];
assert.ok(releaseRefs.length);
const deployRefs = ['preview', 'production'].flatMap(environment => ['ui', 'server', 'website', 'docs'].map(component => `refs/heads/deploy/${environment}/${component}`));
function github(caller, ref, event_name = caller === 'deploy-on-deploy-branch.yml' ? 'push' : 'workflow_dispatch', repository = 'happier-dev/happier') {
  return { event_name, repository, actor: 'maintainer', triggering_actor: 'maintainer', ref, ref_name: ref.replace('refs/heads/', ''), workflow_ref: `${repository}/.github/workflows/${caller}@${ref}` };
}
function callerRefs(parent) {
  return parent === 'deploy-on-deploy-branch.yml' ? deployRefs : parent === 'nightly-alpha.yml' ? ['refs/heads/v0.3'] : releaseRefs;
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
        const refs = callerRefs(parent);
        for (const ref of refs) for (const result of ['skipped', 'success', 'failure']) {
          needs.release_actor_guard.result = result;
          assert.equal(Boolean(evaluate(job.if, inputs, needs, github(parent, ref))), result === 'success' || (inherited && result === 'skipped'), `${file}/${id}: ${parent}@${ref}, guard ${result}`);
          evaluated++;
        }
        needs.release_actor_guard.result = 'skipped';
        for (const ref of ['refs/heads/untrusted', 'refs/tags/dev', ...releaseRefs.filter(ref => !callerRefs(parent).includes(ref))]) assert.equal(Boolean(evaluate(job.if, inputs, needs, github(parent, ref))), false, `${file}/${id} refuses skipped guard outside caller allowlist`);
      }
      if (file === 'tests.yml') continue; // Source CI has no control ref to admit.
      needs.release_actor_guard.result = 'skipped';
      needs.trusted_ref_guard.result = 'failure';
      assert.equal(Boolean(evaluate(job.if, inputs, needs, github(parents[0], callerRefs(parents[0])[0]))), false, `${file}/${id} refuses failed control admission`);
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
    const expression = guard.steps.find(step => step.uses === './.github/actions/release-actor-guard')?.if ?? guard.if;
    const { inputs, needs } = contexts(workflow)[0];
    for (const parent of parents) {
      const refs = callerRefs(parent);
      for (const ref of refs) assert.equal(Boolean(evaluate(expression, inputs, needs, github(parent, ref))), false, `${file} inherits ${parent}@${ref}`);
      for (const ref of ['refs/heads/untrusted', 'refs/tags/dev', ...releaseRefs.filter(ref => !callerRefs(parent).includes(ref))]) assert.equal(Boolean(evaluate(expression, inputs, needs, github(parent, ref))), true, `${file} requires actor admission outside allowlist`);
      const wrongEvent = github(parent, refs[0], 'pull_request');
      assert.equal(Boolean(evaluate(expression, inputs, needs, wrongEvent)), true, `${file} refuses wrong caller event`);
      const wrongRepository = { ...github(parent, refs[0]), workflow_ref: `other/repo/.github/workflows/${parent}@${refs[0]}` };
      assert.equal(Boolean(evaluate(expression, inputs, needs, wrongRepository)), true, `${file} refuses wrong caller repository`);
      if (parent === 'release.yml' || parent === 'nightly-alpha.yml') {
        const rerun = { ...github(parent, refs[0]), triggering_actor: 'different-actor' };
        assert.equal(Boolean(evaluate(expression, inputs, needs, rerun)), true, `${file} requires actor admission after a different actor reruns the caller`);
      }
    }
    assert.equal(Boolean(evaluate(expression, inputs, needs, github(file, releaseRefs[0]))), true, `${file} requires direct actor admission`);
  }
});
// Follow real reusable-workflow edges while preserving GitHub's original caller context.
function descendants(root, seen = new Set()) {
  if (seen.has(root)) return seen;
  seen.add(root);
  for (const job of Object.values(workflows[root]?.jobs ?? {})) {
    if (job.uses?.startsWith('./.github/workflows/')) descendants(job.uses.split('/').at(-1), seen);
  }
  return seen;
}
test('scheduled caller chains and direct desktop dispatch retain child admission and publishing', () => {
  const roots = ['release.yml', 'nightly-alpha.yml', 'release-build-dry-run.yml'];
  assert.ok(workflows['release.yml'].on.schedule);
  assert.ok(descendants('release.yml').has('publish-github-release.yml'), 'shared dev desktop chain reaches GitHub publisher');
  roots.push('build-tauri.yml');
  let evaluated = 0;
  for (const root of roots) {
    const event = workflows[root].on.schedule ? 'schedule' : 'workflow_dispatch';
    if (event === 'schedule') assert.ok(workflows[root].on.schedule, `${root} is scheduled`);
    for (const file of descendants(root)) {
      const workflow = workflows[file];
      if (!workflow?.jobs.release_actor_guard && file !== 'publish-github-release.yml') continue;
      if (file === root) continue;
      const context = github(root, root === 'nightly-alpha.yml' ? 'refs/heads/v0.3' : 'refs/heads/dev', event);
      const guard = workflow.jobs.release_actor_guard;
      const fixtures = contexts(workflow).map(fixture => ({ ...fixture, inputs: { ...fixture.inputs, build_only: false } }));
      const { inputs, needs } = fixtures[0];
      if (root === 'release-build-dry-run.yml' && file === 'publish-docker.yml') {
        const call = Object.values(workflows[root].jobs).find(job => job.uses === `./.github/workflows/${file}`);
        assert.equal(call.with.build_only, true, 'weekly call requests the non-publishing path');
        const buildInputs = { ...inputs, ...call.with };
        for (const result of ['skipped', 'success', 'failure']) {
          needs.release_actor_guard.result = result;
          needs.trusted_ref_guard.result = result;
          assert.equal(Boolean(evaluate(workflow.jobs.build_only.if, buildInputs, needs, context)), true, 'weekly build stays independent of publication guards');
        }
        evaluated++;
        continue;
      }
      const inherited = callers(workflow).includes(root);
      if (file !== 'tests.yml') {
        const refGuard = workflow.jobs.trusted_ref_guard;
        assert.ok(refGuard, `${root} -> ${file} retains control-ref admission`);
        assert.equal(Boolean(evaluate(refGuard.if ?? '${{ true }}', inputs, needs, context)), !inherited || refGuard.if === undefined, `${root} -> ${file} inherits control admission only from its admitted caller`);
      }
      assert.ok(guard, `${root} -> ${file} requires actor admission`);
      const actor = guard.steps.find(step => step.uses === './.github/actions/release-actor-guard');
      assert.ok(actor, file);
      const actorRuns = Boolean(evaluate(guard.if ?? '${{ true }}', inputs, needs, context)) && Boolean(evaluate(actor.if ?? '${{ true }}', inputs, needs, context));
      assert.equal(actorRuns, !inherited, `${root} -> ${file} inherits actor admission only from its admitted caller`);
      for (const [id, job] of Object.entries(workflow.jobs)) {
        if (!job.if?.includes("needs.release_actor_guard.result == 'skipped'")) continue;
        // Each job mutates guard results; keep its positive fixtures independent.
        const fixture = structuredClone(fixtures).find(({ inputs, needs }) => evaluate(job.if, inputs, needs, context));
        assert.ok(fixture, `${root} -> ${file}/${id} admits successful actor and ref guards`);
        for (const result of ['skipped', 'success', 'failure']) {
          fixture.needs.release_actor_guard.result = result;
          assert.equal(Boolean(evaluate(job.if, fixture.inputs, fixture.needs, context)), result === 'success' || (inherited && result === 'skipped'), `${root} -> ${file}/${id}: actor ${result}`);
        }
        evaluated++;
      }
      if (file === 'publish-github-release.yml') {
        needs.release_actor_guard.result = 'success';
        assert.equal(Boolean(evaluate(workflow.jobs.publish.if, inputs, needs, context)), true, `${root} publishes GitHub release`);
      }
    }
  }
  assert.ok(evaluated > 0);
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
