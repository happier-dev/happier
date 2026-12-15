import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import YAML from 'yaml';
import { RELEASE_NODES } from '../pipeline/release/release-graph.mjs';

const repoRoot = resolve(new URL('../..', import.meta.url).pathname);

function workflow(name) {
  return YAML.parse(readFileSync(resolve(repoRoot, '.github/workflows', name), 'utf8'));
}

function reachableWorkflowNames(entrypoints) {
  const pending = [...entrypoints];
  const reachable = new Set();
  while (pending.length > 0) {
    const name = pending.shift();
    if (!name || reachable.has(name)) continue;
    reachable.add(name);
    for (const job of Object.values(workflow(name).jobs ?? {})) {
      const uses = typeof job?.uses === 'string' ? job.uses : '';
      const prefix = './.github/workflows/';
      if (uses.startsWith(prefix)) pending.push(uses.slice(prefix.length));
    }
  }
  return reachable;
}

function releaseWorkflowNames() {
  return reachableWorkflowNames(['release.yml', ...RELEASE_NODES.map(({ workflow }) => workflow).filter(Boolean)]);
}

test('every GitHub App token reachable from standard or scheduled release declares repository and permission scope', () => {
  const reachable = releaseWorkflowNames();
  for (const name of reachable) {
    const parsed = workflow(name);
    for (const [jobName, job] of Object.entries(parsed.jobs)) {
      for (const step of job.steps ?? []) {
        if (step.uses !== 'actions/create-github-app-token@d72941d797fd3113feb6b93fd0dec494b13a2547') continue;
        assert.ok(step.with?.owner, `${name}/${jobName}/${step.name} must scope owner`);
        assert.ok(step.with?.repositories, `${name}/${jobName}/${step.name} must scope repositories`);
        const permissions = Object.keys(step.with ?? {}).filter((key) => key.startsWith('permission-'));
        assert.ok(permissions.length > 0, `${name}/${jobName}/${step.name} must scope permissions`);
      }
    }
  }
});

test('release-path tokens use only the current-repository permissions their mutations require', () => {
  const expected = new Map([
    ['promote-website.yml/promote/Create GitHub App token', 'write'],
    ['promote-docs.yml/promote/Create GitHub App token', 'write'],
  ]);
  const workflowWriters = new Set([
    'promote-website.yml/promote/Create GitHub App token',
    'promote-docs.yml/promote/Create GitHub App token',
  ]);
  const reachable = releaseWorkflowNames();
  const observed = new Set();
  for (const name of reachable) {
    const parsed = workflow(name);
    for (const [jobName, job] of Object.entries(parsed.jobs)) {
      for (const step of job.steps ?? []) {
        const key = `${name}/${jobName}/${step.name}`;
        if (!expected.has(key)) continue;
        observed.add(key);
        assert.equal(step.uses, 'actions/create-github-app-token@d72941d797fd3113feb6b93fd0dec494b13a2547');
        assert.equal(step.with.owner, '${{ github.repository_owner }}');
        assert.equal(step.with.repositories, '${{ github.event.repository.name }}');
        assert.equal(step.with['permission-contents'], expected.get(key));
        assert.equal(step.with['permission-workflows'], workflowWriters.has(key) ? 'write' : undefined);
        assert.equal(step.with['permission-actions'], undefined);
        assert.deepEqual(
          Object.keys(step.with).filter((field) => field.startsWith('permission-')),
          [
            'permission-contents',
            ...(workflowWriters.has(key) ? ['permission-workflows'] : []),
          ],
          `${key} must not request additional App permissions`,
        );
      }
    }
  }
  assert.deepEqual(observed, new Set(expected.keys()));
});

test('npm publication does not own CLI GitHub immutable or rolling releases', () => {
  const parsed = workflow('release-npm.yml');
  for (const [id, job] of Object.entries(parsed.jobs)) {
    assert.equal(job.uses, undefined, `release-npm/${id} must not delegate publication to another workflow`);
    assert.notEqual(job.permissions?.contents ?? parsed.permissions?.contents, 'write', `release-npm/${id} must not write GitHub releases`);
  }
  assert.ok(parsed.jobs['publish-cli'], 'npm CLI package publication must remain active');
});

test('server recovery uses the graph instead of reinstating a standalone publisher', () => {
  const root = workflow('release.yml');
  assert.ok(root.on.workflow_dispatch.inputs.resume_run_id);
  assert.throws(() => workflow('publish-server-runtime.yml'), { code: 'ENOENT' });
});
