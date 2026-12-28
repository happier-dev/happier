import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import YAML from 'yaml';
import { evaluate } from './releaseConditionsTestkit.mjs';
import { planGateUnitMatrix } from '../ci/selectAffectedGatePackages.mjs';

const workflow = YAML.parse(readFileSync(new URL('../../.github/workflows/tests.yml', import.meta.url), 'utf8'));

test('ordinary source CI admits core E2E and routes UI integration through the affected gate on v0.3', () => {
  for (const [id, flag] of [['e2e-core', 'run_e2e_core'], ['ui-integration', 'run_ui']]) {
    const expression = workflow.jobs[id].if.replace(/^\$\{\{\s*|\s*\}\}$/g, '');
    const admitted = (inputs, github) => evaluate(expression, inputs, {}, github);
    for (const event_name of ['push', 'pull_request', 'schedule', 'workflow_dispatch']) {
      for (const branch of ['v0.3', 'dev', 'hotfix/0.3.1']) {
        const github = { event_name, ref_name: branch, base_ref: branch };
        const affectedGate = (branch === 'v0.3' && event_name === 'workflow_dispatch')
          || (branch.startsWith('hotfix/') && event_name === 'push');
        const jobId = affectedGate && id === 'ui-integration' ? 'gate-unit' : id;
        assert.equal(admitted({ select_jobs_explicitly: false }, github), jobId === id, `${id}: ${event_name} ${branch}`);
        for (const dependency of workflow.jobs[jobId].needs ?? []) {
          if (dependency === 'journey-select' || (dependency === 'gate-prepare' && !affectedGate)) continue; // Optional for full and explicit fast suites.
          const dependencyExpression = workflow.jobs[dependency].if?.replace(/^\$\{\{\s*|\s*\}\}$/g, '') ?? 'true';
          const prerequisiteAdmitted = Function('inputs', 'github', `const cancelled = () => false; const startsWith = (value, prefix) => value.startsWith(prefix); return (${dependencyExpression});`);
          assert.equal(prerequisiteAdmitted({ select_jobs_explicitly: false }, github), true, `${id}: ${dependency} must run`);
        }
        for (const selected of [false, true]) {
          assert.equal(admitted({ select_jobs_explicitly: true, [flag]: selected }, github), selected);
        }
      }
    }
  }
});

test('both core suites start from one prepared workspace and wait for it', () => {
  const producer = workflow.jobs['e2e-core-prepare'];
  const archiveOf = job => job.steps.find(step => step.run?.includes('tar --create'));
  assert.deepEqual(archiveOf(producer), archiveOf(workflow.jobs['gate-prepare']), 'one archive format and inventory');
  const upload = producer.steps.find(step => step.uses?.startsWith('actions/upload-artifact@'));
  assert.equal(upload.with['if-no-files-found'], 'error');
  for (const id of ['e2e-core', 'e2e-core-slow']) {
    const consumer = workflow.jobs[id];
    assert.ok(consumer.needs.includes('e2e-core-prepare'), id);
    // Without always() or a cancelled()-only condition, a failed preparation keeps the suite from starting.
    assert.ok(!/cancelled\(\)/.test(consumer.if) || consumer.if.includes('!failure()'), id);
    assert.equal(consumer['runs-on'], producer['runs-on'], 'native dependencies need the same runner image');
    const restore = consumer.steps.find(step => step.with?.['prepared-artifact']);
    assert.equal(restore.with['prepared-artifact'], upload.with.name, id);
    assert.ok(!consumer.steps.some(step => step.run?.includes('ensureWorkspacePackagesBuiltCli.mjs')), id);
  }
  for (const id of ['gate', 'ci_summary']) assert.ok(workflow.jobs[id].needs.includes('e2e-core-prepare'), id);
});

test('Core E2E provisions Chromium before starting the fast browser journeys', () => {
  const steps = workflow.jobs['e2e-core'].steps;
  const installBrowser = steps.findIndex(step => step.uses === './.github/actions/install-ci-chromium');
  const runFastJourneys = steps.findIndex(step => step.run?.includes('pnpm run test:e2e:core:fast'));
  assert.ok(runFastJourneys >= 0);
  assert.ok(installBrowser >= 0 && installBrowser < runFastJourneys, 'the fast suite must start with Chromium installed');
});

test('the affected gate runs the real UI integration command on the first UI partition', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'happier-gate-ui-integration-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const log = join(root, 'pnpm.log');
  writeFileSync(join(root, 'pnpm'), '#!/bin/sh\nprintf "%s\\n" "$*" >> "$PNPM_LOG"\n', { mode: 0o755 });

  const step = workflow.jobs['gate-unit'].steps.find((candidate) => candidate.env?.GATE_PACKAGES && candidate.run?.includes('run test:integration'));
  assert.ok(step);
  const expression = step.if.replace(/^\$\{\{\s*|\s*\}\}$/g, '').replaceAll('steps.gate-unit-install', "steps['gate-unit-install']");
  const selected = Function('matrix', 'steps', 'cancelled', `return (${expression});`);
  for (const part of [1, 2]) {
    assert.equal(selected({ part }, { 'gate-unit-install': { outcome: 'success' } }, () => false), part === 1);
  }

  const { include } = planGateUnitMatrix({
    packages: ['cli', 'ui'], integrationPackages: ['cli', 'ui'],
    directories: { cli: ['apps/cli'], ui: ['apps/ui'] },
    units: { 'apps/ui': { full: false, files: [], total: 10 } },
    uiWeights: new Map(),
  });
  const ui = include.find((row) => row.package === 'ui');
  assert.equal(selected(ui, { 'gate-unit-install': { outcome: 'success' } }, () => false), true);
  const result = spawnSync('bash', ['-c', step.run], {
    cwd: fileURLToPath(new URL('../../', import.meta.url)),
    env: { ...process.env, GATE_PACKAGES: ui.packages.join(' '), PATH: `${root}:${process.env.PATH}`, PNPM_LOG: log },
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(readFileSync(log, 'utf8').trim().split('\n'), ['--dir apps/ui run test:integration']);
});

test('automatic metadata child keeps artifact gates and only permits the source compiler to skip with admitted metadata', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'happier-metadata-gate-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const gate = workflow.jobs.gate;
  const script = gate.steps.find((step) => step.env?.NEEDS_JSON).run;
  const needs = Object.fromEntries(gate.needs.map((id) => [id, { result: 'success', outputs: {} }]));
  needs['gate-prepare'].outputs = { metadata_only: 'true', packages: '[]', unit_matrix: '{"include":[]}', server_db_contract: 'false' };
  needs['gate-unit'].result = 'skipped';
  needs['gate-compiler'].result = 'skipped';
  needs['server-db-contract'].result = 'skipped';
  // Run the hosted aggregate's actual script at its process boundary.
  const run = () => spawnSync('bash', ['-c', script], { encoding: 'utf8', env: { ...process.env, NEEDS_JSON: JSON.stringify(needs), CI_RUN_ID: '43', CI_SOURCE_SHA: 'a'.repeat(40) }, cwd: root });
  assert.equal(run().status, 0);
  needs['gate-build-artifacts'].result = 'skipped';
  assert.notEqual(run().status, 0, 'metadata cannot skip packaging');
  needs['gate-build-artifacts'].result = 'success';
  needs['gate-prepare'].outputs.metadata_only = 'false';
  needs['gate-prepare'].outputs.packages = '["ui"]';
  assert.notEqual(run().status, 0, 'UI source cannot skip its compiler');
  assert.match(workflow.jobs['gate-compiler'].if, /metadata_only/);
  assert.ok(workflow.jobs['gate-prepare'].steps.some((step) => step.run?.includes('release_notes_projection.contract.test.mjs')));
});


test('default v0.3 CI enforces plugin import policy after dependencies without a compiler prerequisite', () => {
  const policy = workflow.jobs['gate-source-policy'];
  assert.ok(workflow.jobs.gate.needs.includes('gate-source-policy'));
  assert.deepEqual(policy.needs ?? [], []);
  const policyIndex = policy.steps.findIndex(step => /(?:^|[\s;&])pnpm run test:policy(?:$|[\s;&])/.test(step.run ?? ''));
  const dependencyIndex = policy.steps.findIndex(step => step.uses === './.github/actions/install-pnpm-dependencies');
  assert.ok(dependencyIndex >= 0 && policyIndex > dependencyIndex);
  assert.equal(policy.steps[policyIndex].if, undefined);
  assert.notEqual(policy.steps[policyIndex]['continue-on-error'], true);
});

test('the required Gate permits empty journey selection but rejects selected journey failures and skips', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'happier-journey-gate-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const gate = workflow.jobs.gate;
  const script = gate.steps.find((step) => step.env?.NEEDS_JSON).run;
  const needs = Object.fromEntries(gate.needs.map((id) => [id, { result: 'success', outputs: {} }]));
  const journeys = ['journey-ui', 'journey-agents', 'journey-providers', 'e2e-core'];
  assert.ok(['journey-select', ...journeys].every((id) => Object.hasOwn(needs, id)));
  needs['gate-prepare'].outputs = { metadata_only: 'false', packages: '["ui"]', server_db_contract: 'false' };
  const outputs = { agent_files: '[]', provider_matrix: '{"include":[]}', ui_matrix: '{"include":[]}' };
  needs['journey-select'].outputs = outputs;
  const run = () => spawnSync('bash', ['-c', script], {
    cwd: root, encoding: 'utf8',
    env: { ...process.env, NEEDS_JSON: JSON.stringify(needs), CI_RUN_ID: '43', CI_SOURCE_SHA: 'a'.repeat(40) },
  });
  for (const id of journeys.slice(0, 3)) needs[id].result = 'skipped';
  assert.equal(run().status, 0);
  outputs.ui_matrix = '{"include":[{"shard":1}]}';
  assert.equal(run().status, 1);
  needs['journey-ui'].result = 'success';
  assert.equal(run().status, 0);
  needs['e2e-core'].result = 'failure';
  assert.equal(run().status, 1);
});

test('the affected group keeps harness checks without replaying the journeys owned by Core E2E', () => {
  const step = workflow.jobs['gate-unit'].steps.find(candidate => candidate.env?.GATE_SELECTED);
  const result = spawnSync('bash', ['-c', 'pnpm() { echo "$*"; }\n' + step.run], {
    env: { ...process.env, GATE_PACKAGES: 'packages/tests packages/sdk', GATE_SELECTED: 'false' },
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr);
  const manifest = JSON.parse(readFileSync(new URL('../../packages/tests/package.json', import.meta.url), 'utf8'));
  const scripts = [...manifest.scripts['test:local'].matchAll(/pnpm --silent run (\S+?)(?= |;)/g)].map(match => match[1]);
  assert.ok(scripts.includes('test:core'));
  assert.deepEqual(result.stdout.trim().split('\n'), [
    ...scripts.filter(name => name !== 'test:core').map(name => '--dir packages/tests run ' + name),
    '--dir packages/sdk run test',
  ]);
});

test('a failed shared build stops dist consumers while keeping source checks independent', () => {
  const jobs = workflow.jobs;
  const prepare = jobs['gate-prepare'];
  const build = prepare.steps.find(step => step.id === 'workspace-build');
  const failure = prepare.steps.find(step => step.if?.includes("steps.workspace-build.outcome == 'failure'"));
  const upload = prepare.steps.find(step => step.with?.name === 'gate-prepared-workspace');
  assert.ok(prepare.steps.indexOf(build) < prepare.steps.indexOf(upload));
  assert.ok(prepare.steps.indexOf(upload) < prepare.steps.indexOf(failure));
  for (const id of ['gate-unit', 'gate-protocol']) {
    const outputs = { source_artifact: '123', unit_matrix: '{"include":[{}]}' };
    const admitted = () => evaluate(jobs[id].if.replaceAll('needs.gate-prepare', "needs['gate-prepare']"),
      {}, { 'gate-prepare': { result: 'failure', outputs } }, { event_name: 'workflow_dispatch' });
    assert.equal(admitted(), true, id);
    outputs.source_artifact = '';
    assert.equal(admitted(), false, id);
  }
  assert.equal(spawnSync('bash', ['-c', failure.run]).status, 1);
  assert.ok(jobs.gate.needs.includes('gate-prepare'));
  for (const id of ['gate-source-policy', 'process-identity-windows', 'session-holder-windows']) {
    assert.ok(!jobs[id].needs?.includes('gate-prepare'), id);
  }
  for (const id of ['gate-compiler', 'gate-build-artifacts', 'gate-ui-smoke', 'journey-select',
    'voice-visual-mit-only', 'pre-release-packaged-cli', 'native-runtime-policy',
    'installers-smoke-windows', 'self-host-schtasks-e2e', 'server-db-contract', 'e2e-core', 'release-contracts']) {
    const job = jobs[id];
    assert.ok(job.needs?.includes('gate-prepare'), id);
    if (!job.if?.includes('cancelled()')) continue;
    const needs = { 'gate-prepare': { result: 'failure', outputs: {} },
      ci_plan: { outputs: { run_mobile_native: 'true', run_packaged_cli: 'true', run_self_host_schtasks: 'true' } } };
    assert.equal(evaluate(job.if.replaceAll('needs.gate-prepare', "needs['gate-prepare']"), {}, needs,
      { event_name: 'workflow_dispatch', ref_name: 'v0.3' }), false, id);
  }
});
