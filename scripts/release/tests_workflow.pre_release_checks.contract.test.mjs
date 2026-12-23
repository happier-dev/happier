import { evaluate } from './releaseConditionsTestkit.mjs';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { spawnSync, execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import YAML from 'yaml';
import { CLI_BINARY_TARGETS } from '../../packages/cli-common/src/componentArtifacts/targets.ts';

const workflow = YAML.parse(readFileSync(new URL('../../.github/workflows/tests.yml', import.meta.url), 'utf8'));
const dependencies = (job) => Array.isArray(job.needs) ? job.needs : [job.needs];
function admitted(job, outputs, eventName, explicit = false) {
  return evaluate(job.if,
    { select_jobs_explicitly: explicit, run_self_host_schtasks: explicit },
    { ci_plan: { outputs } }, { event_name: eventName, ref_name: 'v0.3', base_ref: 'v0.3' });
}

test('source CI admits the release-only lanes before publication and on the nightly event', () => {
  assert.ok(workflow.on.schedule?.length, 'the existing Tests workflow must have a nightly trigger');
  const planner = workflow.jobs.ci_plan;
  assert.ok(planner, 'source CI needs its canonical planner');
  const selection = planner.steps.find((step) => step.run?.includes('resolve-source-validation-plan.mjs --pre-release-checks'));
  assert.ok(selection, 'source CI must invoke the source-validation owner');
  assert.equal(selection.env.EVENT_NAME, '${{ github.event_name }}');
  assert.equal(selection.env.BASE_SHA, '${{ steps.baseline.outputs.base_sha }}');
  for (const [id, output] of [
    ['self-host-schtasks-e2e', 'run_self_host_schtasks'],
    ['pre-release-packaged-cli', 'run_packaged_cli'],
    ['pre-release-mobile-native', 'run_mobile_native'],
  ]) {
    assert.equal(planner.outputs[output], '${{ steps.pre_release.outputs.' + output + ' }}');
    const job = workflow.jobs[id];
    assert.ok(job, `${id} must execute selected work`);
    assert.ok(dependencies(job).includes('ci_plan'));
    for (const event of ['push', 'pull_request', 'schedule']) {
      assert.equal(admitted(job, { [output]: 'true' }, event), true, `${event} must run ${id}`);
      assert.equal(admitted(job, { [output]: 'false' }, event), false, `unselected ${id} must skip`);
    }
    assert.ok(dependencies(workflow.jobs.ci_summary).includes(id), `${id} must reach the CI verdict`);
    if (workflow.jobs.gate) assert.ok(dependencies(workflow.jobs.gate).includes(id), `${id} must reach the v0.3 Gate`);
  }
  assert.equal(admitted(workflow.jobs['self-host-schtasks-e2e'], {}, 'workflow_call', true), true,
    'existing explicit release verification remains supported');
});

test('source policy fails the release Gate independently of shared preparation and its consumers', () => {
  const policyId = 'gate-source-policy';
  const preparation = workflow.jobs['gate-prepare'];
  const policy = workflow.jobs[policyId];
  assert.ok(policy, 'source policy needs an independent job');
  assert.equal(policy.if, preparation.if);
  assert.equal(policy['continue-on-error'], undefined);
  const check = policy.steps.find((step) => step.run === 'pnpm run test:policy');
  assert.ok(check, 'the independent job must enforce the canonical policy');
  assert.equal(check.if, undefined);
  assert.equal(check['continue-on-error'], undefined);
  assert.ok(!preparation.steps.some((step) => step.run?.includes('test:policy')));
  const consumers = Object.entries(workflow.jobs).filter(([, job]) => dependencies(job).includes(policyId));
  assert.deepEqual(consumers.map(([id]) => id), ['gate']);

  const gate = workflow.jobs.gate;
  const script = gate.steps.find((step) => step.name === 'Require every selected check to succeed').run;
  const needs = Object.fromEntries(dependencies(gate).map((id) => [id, { result: 'success', outputs: {} }]));
  needs['gate-prepare'].outputs = { packages: '["cli"]', metadata_only: 'false' };
  for (const result of ['success', 'failure', 'skipped']) {
    needs[policyId].result = result;
    const verdict = spawnSync('bash', ['-e', '-o', 'pipefail', '-c', script], {
      encoding: 'utf8',
      env: { ...process.env, NEEDS_JSON: JSON.stringify(needs) },
    });
    assert.equal(verdict.status, result === 'success' ? 0 : 1, verdict.stderr);
    if (result !== 'success') assert.match(verdict.stderr, new RegExp(`${policyId}: ${result}`));
  }
});

test('packaged CLI CI builds and executes every published target on its native runner', () => {
  const job = workflow.jobs['pre-release-packaged-cli'];
  assert.ok(job, 'the native CLI build matrix must be reachable');
  assert.deepEqual(job.strategy.matrix.include.map((entry) => entry.target).sort(),
    CLI_BINARY_TARGETS.map((entry) => `${entry.os}-${entry.arch}`).sort());
  assert.equal(job.strategy.matrix.include.find((entry) => entry.target === 'linux-arm64').runner, 'ubuntu-24.04-arm');
  const commands = job.steps.map((step) => step.run ?? '').join('\n');
  assert.match(commands, /build-cli-binaries/);
  assert.match(commands, /--targets "\$CLI_TARGET"/);
  assert.match(commands, /smokeTestArchive/);
  assert.doesNotMatch(commands, /--skip-smoke|--dry-run|publish-cli-binaries/);
  assert.equal(job.environment, undefined, 'pre-release builds must need no publication credentials');
});


test('every CI verdict rejects a selected pre-release failure or skip and accepts an irrelevant skip', () => {
  for (const collectorId of ['ci_summary', ...(workflow.jobs.gate ? ['gate'] : [])]) {
    const collector = workflow.jobs[collectorId];
    const script = collector.steps.find((step) => /Collect every lane conclusion|Require every selected check to succeed/.test(step.name)).run;
    const run = (job, output, result, selected) => {
      const needs = Object.fromEntries(dependencies(collector).map((id) => [id, { result: 'success', outputs: {} }]));
      needs.ci_plan.outputs = { run_packaged_cli: 'false', run_mobile_native: 'false', run_self_host_schtasks: 'false', [output]: String(selected) };
      needs[job].result = result;
      if (needs['gate-prepare']) needs['gate-prepare'].outputs = { packages: '[]', metadata_only: 'false', server_db_contract: 'false' };
      const scratch = mkdtempSync(join(tmpdir(), 'pre-release-ci-verdict-'));
      try {
        const executable = script.replace("'./scripts/release/ciSummaryCollector.mjs'",
          JSON.stringify(new URL('./ciSummaryCollector.mjs', import.meta.url).href));
        return spawnSync('bash', ['-e', '-o', 'pipefail', '-c', executable], {
          cwd: scratch,
          encoding: 'utf8',
          env: { ...process.env, NEEDS_JSON: JSON.stringify(needs), CI_INPUTS_JSON: '{}', SELECT_JOBS_EXPLICITLY: 'false' },
        });
      } finally { rmSync(scratch, { recursive: true, force: true }); }
    };
    for (const [job, output] of [
      ['pre-release-packaged-cli', 'run_packaged_cli'],
      ['pre-release-mobile-native', 'run_mobile_native'],
      ['self-host-schtasks-e2e', 'run_self_host_schtasks'],
    ]) {
      for (const result of ['success', 'failure', 'skipped']) {
        const actual = run(job, output, result, true);
        assert.equal(actual.status, result === 'success' ? 0 : 1, `${collectorId} selected ${job} ${result}: ${actual.stderr}`);
      }
      const irrelevant = run(job, output, 'skipped', false);
      assert.equal(irrelevant.status, 0, `${collectorId} irrelevant ${job} skip: ${irrelevant.stderr}`);
    }
  }
});


test('workflow planner command writes the nightly selection through GitHub outputs', () => {
  const scratch = mkdtempSync(join(tmpdir(), 'pre-release-plan-output-'));
  const output = join(scratch, 'github-output');
  try {
    const result = spawnSync(process.execPath, ['scripts/pipeline/release/resolve-source-validation-plan.mjs', '--pre-release-checks'], {
      cwd: new URL('../../', import.meta.url), encoding: 'utf8',
      env: { ...process.env, EVENT_NAME: 'schedule', DEPLOY_TARGETS: '', GITHUB_OUTPUT: output },
    });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(Object.fromEntries(readFileSync(output, 'utf8').trim().split('\n').map((line) => line.split('='))), {
      run_self_host_schtasks: 'true', run_packaged_cli: 'true', run_mobile_native: 'true',
    });
  } finally { rmSync(scratch, { recursive: true, force: true }); }
});

// Exercise the workflow's real Git-to-planner pipe without relying on the host checkout.
test('pre-release selection streams only paths changed since the admitted baseline', () => {
  const scratch = mkdtempSync(join(tmpdir(), 'pre-release-git-'));
  const git = (...args) => execFileSync('git', args, { cwd: scratch, encoding: 'utf8' }).trim();
  const output = join(scratch, 'output');
  try {
    git('init', '-q');
    git('config', 'user.name', 'Release Fixture');
    git('config', 'user.email', 'release-fixture@example.invalid');
    mkdirSync(join(scratch, 'apps/ui'), { recursive: true });
    writeFileSync(join(scratch, 'apps/ui/screen.ts'), 'base');
    git('add', '.'); git('commit', '-qm', 'base');
    const base = git('rev-parse', 'HEAD');
    mkdirSync(join(scratch, 'apps/cli'), { recursive: true });
    writeFileSync(join(scratch, 'apps/cli/index.ts'), 'changed');
    git('add', '.'); git('commit', '-qm', 'cli change');
    const selection = workflow.jobs.ci_plan.steps.find((step) => step.id === 'pre_release');
    const command = selection.run.replace('scripts/pipeline/release/resolve-source-validation-plan.mjs',
      JSON.stringify(new URL('../pipeline/release/resolve-source-validation-plan.mjs', import.meta.url).pathname));
    const result = spawnSync('bash', ['-e', '-o', 'pipefail', '-c', command], {
      cwd: scratch, encoding: 'utf8', env: { ...process.env, BASE_SHA: base, EVENT_NAME: 'push', GITHUB_OUTPUT: output },
    });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(Object.fromEntries(readFileSync(output, 'utf8').trim().split('\n').map((line) => line.split('='))), {
      run_self_host_schtasks: 'false', run_packaged_cli: 'true', run_mobile_native: 'false',
    });
  } finally { rmSync(scratch, { recursive: true, force: true }); }
});

test('only v0.3 source test dispatches refresh generated Protocol exports; releases and other refs verify them', () => {
  const refreshes = (github) => evaluate(workflow.env.HAPPIER_PROTOCOL_EXPORTS_REFRESH, {}, {},
    { event_name: 'workflow_dispatch', ref: 'refs/heads/v0.3', workflow: 'CI — Tests', ...github });
  assert.equal(refreshes({}), '1');
  assert.equal(refreshes({ workflow: 'CI — Tests (manual dispatch)' }), '1');
  assert.equal(refreshes({ workflow: 'RELEASE — Verify artifacts (post-build)' }), '0');
  assert.equal(refreshes({ ref: 'refs/heads/dev' }), '0');
  assert.equal(refreshes({ event_name: 'push' }), '0');
  const archive = workflow.jobs['gate-prepare'].steps.find((step) => step.name?.startsWith('Archive the current run'));
  for (const file of ['hostProvidedProtocolSubpaths', 'hostProvidedProtocolModules', 'hostProvidedProtocolModuleLoaders']) {
    assert.ok(archive.run.includes(`packages/protocol/src/plugins/ui/${file}.generated.ts`),
      `consumers of the prepared workspace need the refreshed ${file}`);
  }
});

test('the Docker release check builds the native addon before it packs the npm packages that declare it', () => {
  const steps = workflow.jobs['release-assets-docker'].steps;
  const native = steps.findIndex((step) => step.run?.includes('@happier-dev/iroh-native run build:native'));
  const validation = steps.findIndex((step) => step.run?.includes('--suite docker-release-assets'));
  assert.ok(native >= 0 && native < validation);
});

test('a newer push replaces an approved contributor run, while a push rerun keeps its own result', () => {
  const group = (run) => workflow.concurrency.group.replace(/\$\{\{.*?\}\}/g, (expression) =>
    evaluate(expression, { artifact_namespace: '' }, {}, { workflow: 'Tests', event_name: 'push', ref: 'refs/heads/dev', ...run }));
  assert.notEqual(group({ run_attempt: '1', run_id: '20' }), group({ run_attempt: '2', run_id: '20' }));
  // Approving a contributor's run counts as attempt 2.
  const pullRequest = { event_name: 'pull_request', ref: 'refs/pull/7/merge' };
  assert.equal(group({ ...pullRequest, run_attempt: '2', run_id: '30' }), group({ ...pullRequest, run_attempt: '1', run_id: '31' }));
});

test('manual test runs do not wait for each other', () => {
  const dispatch = YAML.parse(readFileSync(new URL('../../.github/workflows/tests-dispatch.yml', import.meta.url), 'utf8'));
  const group = (run_id) => {
    const github = { workflow: 'Tests (manual)', event_name: 'workflow_dispatch', ref: 'refs/heads/v0.3', run_attempt: '1', run_id };
    const artifact_namespace = evaluate(dispatch.jobs.tests.with.artifact_namespace, {}, {}, github);
    return workflow.concurrency.group.replace(/\$\{\{.*?\}\}/g, (expression) => evaluate(expression, { artifact_namespace }, {}, github));
  };
  assert.notEqual(group('40'), group('41'));
});
