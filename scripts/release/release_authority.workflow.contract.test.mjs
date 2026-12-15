import { readFileSync as readChannelPlanFile } from 'node:fs';
import { parse as parseChannelPlan } from 'yaml';
const channelPlan = parseChannelPlan(readChannelPlanFile(new URL('../../.github/workflows/release-channel-plan.yml', import.meta.url), 'utf8')).jobs.plan;
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import YAML from 'yaml';
import { evaluate } from './releaseConditionsTestkit.mjs';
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

function needs(job) {
  if (Array.isArray(job?.needs)) return job.needs;
  return job?.needs ? [job.needs] : [];
}

test('the full hosted release binds one exact candidate SHA', () => {
  const release = workflow('release-channel.yml');
  const candidate = channelPlan;
  assert.ok(candidate, 'release workflow must bind the post-promotion candidate source once');
  assert.ok(candidate.outputs.source_sha);

  const coordinator = release.jobs.release_graph;
  assert.deepEqual(needs(coordinator), ['plan']);
  assert.equal(coordinator.with.request, '${{ needs.plan.outputs.value }}');
});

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
    ['promote-branch.yml/promote/Create GitHub App token', 'write'],
    ['promote-website.yml/promote/Create GitHub App token', 'write'],
    ['promote-docs.yml/promote/Create GitHub App token', 'write'],
  ]);
  const workflowWriters = new Set([
    'promote-branch.yml/promote/Create GitHub App token',
    'promote-website.yml/promote/Create GitHub App token',
    'promote-docs.yml/promote/Create GitHub App token',
  ]);
  // Hosted deploys dispatch deploy.yml on the protected deploy ref and watch that run.
  const actionsWriters = new Set([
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
        assert.equal(step.with['permission-actions'], actionsWriters.has(key) ? 'write' : undefined);
        assert.deepEqual(
          Object.keys(step.with).filter((field) => field.startsWith('permission-')),
          [
            'permission-contents',
            ...(workflowWriters.has(key) ? ['permission-workflows'] : []),
            ...(actionsWriters.has(key) ? ['permission-actions'] : []),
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
  const mirrorJobs = Object.entries(parsed.jobs).filter(([, job]) =>
    job?.uses === './.github/workflows/publish-github-release.yml',
  );
  assert.deepEqual(
    mirrorJobs,
    [],
    'release-npm must publish npm packages only; CLI GitHub tags/assets belong to publish-cli-binaries',
  );
  assert.ok(parsed.jobs['publish-cli'], 'npm CLI package publication must remain active');
});

test('server recovery uses the graph instead of reinstating a standalone publisher', () => {
  const root = workflow('release.yml');
  assert.ok(root.on.workflow_dispatch.inputs.resume_run_id);
  assert.throws(() => workflow('publish-server-runtime.yml'), { code: 'ENOENT' });
});
