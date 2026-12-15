import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import YAML from 'yaml';
import { evaluate } from './releaseConditionsTestkit.mjs';
const workflow = file => YAML.parse(readFileSync(new URL(`../../.github/workflows/${file}`, import.meta.url), 'utf8'));
test('reusable children skip duplicate trusted-ref runners only for the admitted release root', () => {
  const seen = new Set();
  function visit(file) {
    if (seen.has(file)) return;
    seen.add(file);
    for (const job of Object.values(workflow(file).jobs ?? {})) if (job.uses?.startsWith('./.github/workflows/')) visit(job.uses.split('/').at(-1));
  }
  visit('release.yml');
  const checked = new Set();
  for (const file of readdirSync(new URL('../../.github/workflows/', import.meta.url))) {
    const w = workflow(file);
    if (!seen.has(file) || !w.jobs?.trusted_ref_guard) continue;
    const producer = w.jobs.trusted_ref_guard;
    if (file === 'tests.yml' && !producer.steps.some(step => step.name === 'Admit trusted workflow control ref')) {
      assert.equal(producer.if, undefined);
      assert.equal(producer.steps.find(step => step.id === 'runner_pool').if, undefined, 'runner outputs must survive nested calls');
      checked.add(file);
      continue;
    }
    const guard = file === 'tests.yml' ? producer.steps.find(step => step.name === 'Admit trusted workflow control ref') : producer;
    assert.ok(guard.if.includes('github.triggering_actor == github.actor'), file);
    const github = { repository: 'happier-dev/happier', event_name: 'workflow_dispatch', actor: 'admin', triggering_actor: 'admin', ref: 'refs/heads/dev', workflow_ref: 'happier-dev/happier/.github/workflows/release.yml@refs/heads/dev' };
    assert.equal(Boolean(evaluate(guard.if, {}, {}, github)), false, file);
    for (const changed of [{ triggering_actor: 'other-person' }, { repository: 'fork/happier', workflow_ref: 'fork/happier/.github/workflows/release.yml@refs/heads/dev' }, { workflow_ref: 'other/repo/.github/workflows/release.yml@refs/heads/dev' }, { event_name: 'pull_request' }, { ref: 'refs/heads/untrusted' }, { workflow_ref: `happier-dev/happier/.github/workflows/${file}@refs/heads/dev` }]) assert.equal(Boolean(evaluate(guard.if, {}, {}, { ...github, ...changed })), true, file);
    checked.add(file);
  }
  assert.deepEqual(checked, new Set([...seen].filter(file => workflow(file).jobs?.trusted_ref_guard)));
});

test('descendants of skipped ref admission use explicit dependency results', () => {
  for (const file of readdirSync(new URL('../../.github/workflows/', import.meta.url))) {
    const { jobs = {} } = workflow(file);
    if (!jobs.trusted_ref_guard?.if) continue;
    const ancestors = id => {
      const needs = [jobs[id].needs ?? []].flat();
      return [...needs, ...needs.flatMap(ancestors)];
    };
    for (const [id, job] of Object.entries(jobs)) {
      if (!ancestors(id).includes('trusted_ref_guard') || /^\$\{\{ !\(/.test(job.if ?? '')) continue;
      assert.match(job.if ?? '', /(?:!cancelled|always)\(\)/, `${file}:${id}: explicit status function`);
      assert.match(job.if, /needs\.[\w]+\.result\s*==\s*'success'/, `${file}:${id}: successful dependency required`);
    }
  }
});
