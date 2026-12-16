import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';

import YAML from 'yaml';

const repoRoot = new URL('../..', import.meta.url).pathname;

function loadWorkflow(name) {
  return YAML.parse(readFileSync(join(repoRoot, '.github', 'workflows', name), 'utf8'), { prettyErrors: true });
}

function needs(job) {
  if (job.needs === undefined) return [];
  return Array.isArray(job.needs) ? job.needs : [job.needs];
}

function admitWorkflowRef(step, { eventName, eventRef, workflowRef }) {
  return spawnSync('bash', ['-c', step.run], {
    encoding: 'utf8',
    env: {
      ...process.env,
      CALLER_REPOSITORY: 'happier-dev/happier',
      WORKFLOW_REPOSITORY: 'happier-dev/happier',
      WORKFLOW_FILE: 'tests.yml',
      EVENT_NAME: eventName,
      EVENT_REF: eventRef,
      WORKFLOW_REF: workflowRef,
    },
  });
}

test('ordinary pull requests admit only exact GitHub merge refs through the canonical trust guard', () => {
  const tests = loadWorkflow('tests.yml');
  const guard = tests.jobs.trusted_ref_guard;
  const admission = guard.steps.find((step) => step.name === 'Admit trusted workflow control ref');
  assert.ok(admission, 'trusted_ref_guard must own PR workflow-ref admission');

  const mergeRef = 'refs/pull/123/merge';
  const mergeWorkflowRef = `happier-dev/happier/.github/workflows/tests.yml@${mergeRef}`;
  const admitted = admitWorkflowRef(admission, {
    eventName: 'pull_request',
    eventRef: mergeRef,
    workflowRef: mergeWorkflowRef,
  });
  assert.equal(admitted.status, 0, admitted.stderr);
  assert.deepEqual(tests.permissions, { contents: 'read' });
  assert.deepEqual(tests.jobs.ci_plan.permissions, { contents: 'read', actions: 'read', 'pull-requests': 'read' });

  for (const rejected of [
    { eventName: 'workflow_dispatch', eventRef: mergeRef, workflowRef: mergeWorkflowRef },
    {
      eventName: 'pull_request',
      eventRef: mergeRef,
      workflowRef: 'happier-dev/happier/.github/workflows/tests.yml@refs/heads/dev',
    },
    {
      eventName: 'pull_request',
      eventRef: 'refs/pull/123/head',
      workflowRef: 'happier-dev/happier/.github/workflows/tests.yml@refs/pull/123/head',
    },
    {
      eventName: 'pull_request',
      eventRef: 'refs/pull/not-a-number/merge',
      workflowRef: 'happier-dev/happier/.github/workflows/tests.yml@refs/pull/not-a-number/merge',
    },
    {
      eventName: 'pull_request',
      eventRef: mergeRef,
      workflowRef: 'happier-dev/happier/.github/workflows/tests.yml@refs/pull/124/merge',
    },
    {
      eventName: 'workflow_call',
      eventRef: 'refs/heads/untrusted-branch',
      workflowRef: 'happier-dev/happier/.github/workflows/tests.yml@refs/heads/untrusted-branch',
    },
  ]) {
    const result = admitWorkflowRef(admission, rejected);
    assert.notEqual(result.status, 0, `must reject ${JSON.stringify(rejected)}`);
    assert.match(result.stderr, /Untrusted workflow control ref/);
  }

  const protectedWorkflowRef = 'happier-dev/happier/.github/workflows/tests.yml@refs/heads/dev';
  const protectedDispatch = admitWorkflowRef(admission, {
    eventName: 'workflow_dispatch',
    eventRef: 'refs/heads/dev',
    workflowRef: protectedWorkflowRef,
  });
  assert.equal(protectedDispatch.status, 0, protectedDispatch.stderr);
});

test('no workflow can select a usage-billed runner pool', () => {
  // Owner rule, 2026-12-16: these runners bill by the minute and their spend cannot be capped.
  const workflows = join(repoRoot, '.github', 'workflows');
  for (const name of readdirSync(workflows)) {
    assert.doesNotMatch(readFileSync(join(workflows, name), 'utf8'), /blacksmith|runner_pool/iu, name);
  }
});

test('persistent WSREPL execution stays with the actor-authorized manual dispatcher', () => {
  const dispatch = loadWorkflow('tests-dispatch.yml');
  const tests = loadWorkflow('tests.yml');
  assert.equal(tests.on.workflow_call.inputs.run_wsrepl_lima, undefined, 'arbitrary reusable callers must not select a persistent runner');
  assert.equal(tests.jobs['ui-e2e-wsrepl-lima'], undefined);
  const wsreplLima = dispatch.jobs['ui-e2e-wsrepl-lima'];
  assert.deepEqual(wsreplLima['runs-on'], ['self-hosted', 'macOS', 'wsrepl-lima']);
  assert.deepEqual(needs(wsreplLima), ['resolve', 'release_actor_guard']);
  assert.equal(wsreplLima.if, "${{ needs.resolve.outputs.run_wsrepl_lima == 'true' }}");
  assert.deepEqual(wsreplLima.steps.find((step) => step.name === 'Checkout').with, {
    repository: '${{ job.workflow_repository }}',
    ref: '${{ job.workflow_sha }}',
    'persist-credentials': false,
  });
});

test('prepared hotfix branches receive canonical push CI and pass its workflow ref guard', () => {
  const tests = loadWorkflow('tests.yml');
  assert.ok(tests.on.push.branches.includes('hotfix/**'));
  const admission = tests.jobs.trusted_ref_guard.steps.find((step) => step.name === 'Admit trusted workflow control ref');
  const eventRef = 'refs/heads/hotfix/0.2.28';
  const workflowRef = `happier-dev/happier/.github/workflows/tests.yml@${eventRef}`;
  assert.equal(admitWorkflowRef(admission, { eventName: 'push', eventRef, workflowRef }).status, 0);
  for (const invalid of [{ eventName: 'pull_request' }, { eventName: 'workflow_dispatch' }, { eventRef: 'refs/heads/dev' }]) {
    assert.notEqual(admitWorkflowRef(admission, { eventName: 'push', eventRef, workflowRef, ...invalid }).status, 0);
  }
});
