import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { evaluate as evaluateCondition } from './releaseConditionsTestkit.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..');

async function workflow(name) {
  return parse(await readFile(join(repoRoot, '.github', 'workflows', name), 'utf8'));
}

test('active release selections share one channel tree and exact source evidence', async () => {
  const [root, channel] = await Promise.all([workflow('release.yml'), workflow('release-channel.yml')]);
  const publish = root.jobs.release_channels;
  assert.equal(publish.uses, './.github/workflows/release-channel.yml');
  assert.equal(Object.values(root.jobs).filter(job => job.uses === publish.uses).length, 1);
  assert.equal(publish.strategy['fail-fast'], false);
  assert.equal(publish.with.confirm, '${{ inputs.confirm }}');
  for (const environment of ['production', 'dev']) {
    const inputs = { environment };
    const channels = '["' + environment + '"]';
    const needs = { schedule_admission: { outputs: { channels: '' } }, release_preflight: { outputs: { channels } } };
    assert.deepEqual(evaluateCondition(publish.strategy.matrix.channel, inputs, needs), [environment]);
  }
  const sourceSha = 'a'.repeat(40);
  const needs = { source_validation: { outputs: { source_sha: sourceSha } },
    release_preflight: { outputs: { source_sha: sourceSha, plugin_versions: '{"sample":"1.0.0"}' } },
    prepare_release_candidate: { outputs: {} } };
  assert.equal(evaluateCondition(publish.with.shared_source_validation_sha, {}, needs), sourceSha);
  assert.equal(evaluateCondition(publish.with.authorized_promotion_source_sha, {}, needs), sourceSha);
  assert.deepEqual(Object.keys(publish.with).filter(name => !channel.on.workflow_call.inputs[name]), [], 'every forwarded value is declared by the channel');
  const channelSource = JSON.stringify([channel.jobs, channel.concurrency]);
  const unread = Object.keys(channel.on.workflow_call.inputs).filter(name => !channelSource.includes(`inputs.${name}`)
    && !/^shared_(?:source_contracts|binary_smoke)_/.test(name));
  assert.deepEqual(unread, [], 'the channel declares only values it reads; planning facts arrive in shared_plan_json');
  assert.equal(channel.on.workflow_dispatch, undefined);
  assert.equal(channel.concurrency.group, 'release-channel-${{ inputs.environment }}');
  assert.equal(channel.on.workflow_call.inputs.combined_preview_production, undefined);
});

test('active channel issue advancement requires successful terminal evidence', async () => {
  const channel = await workflow('release-channel.yml');
  const advance = channel.jobs.advance_release_issues;
  const step = advance.steps.find(step => step.env?.TO_STAGE);
  const good = { plan: { outputs: { value: JSON.stringify({source_sha: 'a'.repeat(40), source_head_sha: 'a'.repeat(40)}) } }, release_verify: { result: 'success' }, release_status: { result: 'success' },
    snapshot_release_issues: { outputs: { eligible: 'true' } } };
  for (const [environment, stage] of [['dev', 'stage:dev'], ['production', 'stage:stable']]) {
    assert.equal(evaluateCondition(advance.if, { environment }, good), true);
    assert.equal(evaluateCondition(step.env.TO_STAGE, { environment }, good), stage);
    for (const id of environment === 'dev' ? ['release_verify'] : ['release_verify', 'release_status']) {
      for (const result of ['failure', 'skipped', 'cancelled']) {
        assert.equal(evaluateCondition(advance.if, { environment }, { ...good, [id]: { result } }), false);
      }
    }
    assert.equal(evaluateCondition(advance.if, { environment }, { ...good,
      snapshot_release_issues: { outputs: { eligible: 'false' } } }), false);
  }
  assert.equal(step.env.INCLUDE_PREVIEW_STAGE, "${{ inputs.environment == 'production' }}");
  assert.match(step.run, /--from-stage "stage:preview"/u);
});

test('the statically expanded release tree stays within the approved expansion budget', async () => {
  async function expandedCalls(name, ancestors = []) {
    assert.ok(!ancestors.includes(name), `recursive workflow call: ${[...ancestors, name].join(' -> ')}`);
    const { jobs } = await workflow(name);
    let calls = 0;
    for (const job of Object.values(jobs)) {
      if (!job.uses?.startsWith('./.github/workflows/')) continue;
      calls += 1 + await expandedCalls(job.uses.slice('./.github/workflows/'.length), [...ancestors, name]);
    }
    return calls;
  }
  const count = await expandedCalls('release.yml');
  assert.ok(count <= 94, `${count} expanded reusable calls exceed the proven release loader budget (94 worked; 151 failed)`);
});


test('the reusable channel retains the canonical top-level OIDC caller identity', async () => {
  const [root, channel] = await Promise.all([workflow('release.yml'), workflow('release-channel.yml')]);
  assert.equal(root.permissions['id-token'], 'write');
  assert.equal(root.jobs.release_channels.permissions['id-token'], 'write');
  const env = { ...process.env, CALLER_REPOSITORY: 'happier-dev/happier', WORKFLOW_REPOSITORY: 'happier-dev/happier',
    WORKFLOW_REF: 'happier-dev/happier/.github/workflows/release-channel.yml@refs/heads/dev',
    CALLER_WORKFLOW_REF: 'happier-dev/happier/.github/workflows/release.yml@refs/heads/dev' };
  const admitted = overrides => evaluateCondition(channel.jobs.plan.if, {}, {}, {
    repository: overrides.CALLER_REPOSITORY ?? env.CALLER_REPOSITORY,
    workflow_ref: overrides.CALLER_WORKFLOW_REF ?? env.CALLER_WORKFLOW_REF,
    event_name: 'workflow_dispatch', ref: 'refs/heads/dev',
  });
  assert.equal(admitted({}), true);
  for (const caller of ['release-channel.yml', 'release-preview-and-production.yml']) {
    assert.equal(admitted({ CALLER_WORKFLOW_REF: `happier-dev/happier/.github/workflows/${caller}@refs/heads/dev` }), false);
  }
  assert.equal(admitted({ CALLER_REPOSITORY: 'fork/happier' }), false);

});


test('canonical source admission and channel publication have a schedulable dependency graph', async () => {
  for (const name of ['release.yml', 'release-channel.yml']) {
    const { jobs } = await workflow(name);
    const active = new Set();
    const completed = new Set();
    const visit = name => {
      assert.ok(jobs[name], `dependency ${name} must exist`);
      assert.ok(!active.has(name), `dependency cycle reaches ${name}`);
      if (completed.has(name)) return;
      active.add(name);
      const needs = jobs[name].needs;
      for (const dependency of Array.isArray(needs) ? needs : needs ? [needs] : []) visit(dependency);
      active.delete(name);
      completed.add(name);
    };
    for (const name of Object.keys(jobs)) visit(name);
  }
});
