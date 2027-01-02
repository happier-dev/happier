import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import YAML from 'yaml';
import { evaluate } from './releaseConditionsTestkit.mjs';
import { planSelectedCoreSlowParts } from '../ci/planSelectedCoreSlowParts.mjs';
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
    // A journey that builds the CLI with its type check used up the 16 GB machine, and the part was lost.
    assert.equal(consumer.env.HAPPIER_WORKSPACE_BUILD_MODE, 'source-dev', id);
  }
  for (const id of ['gate', 'ci_summary']) assert.ok(workflow.jobs[id].needs.includes('e2e-core-prepare'), id);
});

test('the eight CLI parts reuse both prepared Iroh addons and rebuild only missing files', (t) => {
  const producer = workflow.jobs['gate-prepare'];
  const { cli } = workflow.jobs;
  const fallback = cli.steps.find(step => step.run?.includes('build-node-addon.mjs --test-relay-fixture'));
  const root = mkdtempSync(join(tmpdir(), 'happier-iroh-workspace-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const regular = 'packages/iroh-native/native/happier-iroh-native-lifecycle.linux-x64.node';
  const fixture = cli.steps.find(step => step.name === 'Run integration tests')
    .env.HAPPIER_TEST_IROH_NODE_ADDON_PATH.replace('${{ github.workspace }}/', '');
  for (const artifact of [regular, fixture]) mkdirSync(join(root, artifact, '..'), { recursive: true });
  const log = join(root, 'builds');
  writeFileSync(join(root, 'node'), [
    '#!/bin/sh',
    'set -eu',
    'case "$2" in',
    '  --addon-only) output="$REGULAR";;',
    '  --test-relay-fixture) output="$FIXTURE";;',
    '  *) exit 99;;',
    'esac',
    'printf "%s\\n" "$2" >> "$BUILD_LOG"',
    'printf "%s" rebuilt > "$output"',
  ].join('\n') + '\n', { mode: 0o755 });
  const run = (step, artifact = '') => {
    writeFileSync(log, '');
    const result = spawnSync('bash', ['-e', '-o', 'pipefail', '-c', step.run], {
      cwd: root,
      env: { ...process.env, PATH: `${root}:${process.env.PATH}`, BUILD_LOG: log, REGULAR: regular, FIXTURE: fixture, IROH_ARTIFACT: artifact },
      encoding: 'utf8',
    });
    assert.equal(result.status, 0, result.stderr);
    return readFileSync(log, 'utf8').trim().split('\n').filter(Boolean);
  };
  writeFileSync(join(root, regular), 'prepared');
  writeFileSync(join(root, fixture), 'prepared');
  for (const part of cli.strategy.matrix.part) {
    assert.deepEqual(run(fallback), [], `CLI part ${part} must reuse the prepared files`);
  }
  for (const artifact of [regular, fixture]) assert.equal(readFileSync(join(root, artifact), 'utf8'), 'prepared');

  rmSync(join(root, fixture));
  assert.deepEqual(run(fallback), ['--test-relay-fixture'], 'a workspace missing only the fixture');
  rmSync(join(root, regular));
  assert.deepEqual(run(fallback), ['--addon-only'], 'a workspace missing only the ordinary addon');
  for (const artifact of [regular, fixture]) rmSync(join(root, artifact));
  assert.deepEqual(run(fallback), ['--addon-only', '--test-relay-fixture'], 'no handoff');

  const upload = producer.steps.find(step => step.uses?.startsWith('actions/upload-artifact@')
    && step.with.path?.includes(fixture));
  const download = cli.steps.find(step => step.id === 'iroh-addons-download');
  assert.ok(cli.needs.includes('gate-prepare'));
  assert.equal(producer['runs-on'], cli['runs-on']);
  assert.deepEqual(upload.with.path.trim().split('\n'), [regular, fixture]);
  assert.equal(download.env.IROH_ARTIFACT_NAME, upload.with.name);
  assert.match(download.run, /gh run download "\$GITHUB_RUN_ID".*--name "\$IROH_ARTIFACT_NAME"/);
  assert.equal(download['continue-on-error'], true);
  assert.equal(fallback.if, undefined);
  const artifact = join(root, 'artifact');
  for (const file of [regular, fixture]) {
    const member = join(artifact, file.replace('packages/iroh-native/', ''));
    mkdirSync(join(member, '..'), { recursive: true });
    writeFileSync(member, 'gate');
    rmSync(join(root, file));
  }
  for (const part of cli.strategy.matrix.part) {
    assert.deepEqual(run(fallback, artifact), [], `CLI part ${part} must use the downloaded files`);
    for (const file of [regular, fixture]) {
      assert.equal(readFileSync(join(root, file), 'utf8'), 'gate');
      rmSync(join(root, file));
    }
  }
  rmSync(join(artifact, fixture.replace('packages/iroh-native/', '')));
  assert.deepEqual(run(fallback, artifact), ['--test-relay-fixture'], 'download contains only the ordinary addon');
  assert.equal(readFileSync(join(root, regular), 'utf8'), 'gate');
  assert.equal(evaluate(fallback.env.IROH_ARTIFACT.replaceAll('steps.iroh-addons-download', "steps['iroh-addons-download']"), {}, {}, {}, {
    'iroh-addons-download': { outcome: 'failure', outputs: { path: artifact } },
  }), '', 'failed transfer cannot install partially downloaded files');

  const gate = (whole_tree) => ({
    ci_plan: { result: 'success', outputs: { whole_tree } },
    'gate-prepare': { result: 'failure' },
    'e2e-core-prepare': { result: 'success' },
  });
  const selected = (condition, wholeTree, hit, outcome = 'success') => evaluate(
    condition.replaceAll('steps.iroh-native-cache.outputs.cache-hit', "steps['iroh-native-cache'].outputs['cache-hit']")
      .replaceAll('steps.iroh-relay-fixture', "steps['iroh-relay-fixture']"),
    {}, gate(wholeTree), { event_name: 'workflow_dispatch', ref_name: 'v0.3' },
    { 'iroh-native-cache': { outputs: { 'cache-hit': hit } }, 'iroh-relay-fixture': { outcome } },
  );
  const prepare = producer.steps.find(step => step.id === 'iroh-relay-fixture');
  const restore = producer.steps.find(step => step.id === 'iroh-native-cache');
  const save = producer.steps.find(step => step.name === 'Save the canonical Iroh native outputs');
  const key = producer.steps.find(step => step.id === 'iroh-native-key');
  assert.match(producer.steps[producer.steps.indexOf(prepare) - 1].run, /iroh-native run build:native$/);
  assert.ok(producer.steps.indexOf(prepare) < producer.steps.indexOf(upload));
  assert.deepEqual(run(prepare), ['--test-relay-fixture']);
  assert.equal(selected(prepare.if, 'true', 'false'), true);
  assert.equal(selected(prepare.if, 'true', 'true'), false);
  assert.equal(selected(prepare.if, 'false', 'false'), false);
  assert.equal(selected(cli.if, 'true', 'false'), true, 'failed Gate must not cancel the full CLI matrix');
  for (const transfer of [upload, download]) {
    assert.equal(selected(transfer.if, 'true', 'true'), true);
    assert.equal(selected(transfer.if, 'false', 'false'), false);
  }
  assert.equal(restore.with.path, save.with.path);
  assert.equal(restore.with.key, save.with.key);
  assert.match(restore.with.path, /whole_tree == 'true' && 'packages\/iroh-native\/native-test'/);
  assert.equal(selected(key.env.IROH_CACHE_VERSION, 'false', 'false'), 'v1');
  assert.equal(selected(key.env.IROH_CACHE_VERSION, 'true', 'true'), 'v2');
  assert.match(key.run, /gate-iroh-native-\$\{IROH_CACHE_VERSION\}-ubuntu-24.04-/);
  assert.equal(selected(save.if, 'true', 'false', 'failure'), false, 'a failed fixture must never populate the full cache');
  const standaloneCache = cli.steps.find(step => step.id === 'iroh-addons');
  assert.equal(selected(standaloneCache.if, 'true', 'true'), false);
  assert.equal(selected(standaloneCache.if, 'false', 'true'), true);
});

test('a CLI part takes the core preparation\'s packages, and installs and builds them itself without it', () => {
  const { cli } = workflow.jobs;
  const upload = workflow.jobs['e2e-core-prepare'].steps.find(step => step.uses?.startsWith('actions/upload-artifact@'));
  const admitted = needs => Function('needs', 'inputs', 'github', 'cancelled', `return (${cli.if.replace(/^\$\{\{\s*|\s*\}\}$/g, '')});`)(
    needs, { select_jobs_explicitly: false }, { event_name: 'workflow_dispatch', ref_name: 'v0.3' }, () => false);
  const plan = { result: 'success', outputs: { whole_tree: 'true' } };
  for (const result of ['success', 'failure', 'skipped']) assert.equal(admitted({ ci_plan: plan, 'e2e-core-prepare': { result } }), true, result);
  assert.equal(admitted({ ci_plan: { result: 'failure', outputs: {} }, 'e2e-core-prepare': { result: 'success' } }), false);
  assert.ok(cli.needs.includes('e2e-core-prepare'));

  const at = name => cli.steps.findIndex(step => step.name === name);
  const restore = cli.steps[at('Restore the packages the core preparation built')];
  assert.equal(restore.with['prepared-artifact'], upload.with.name);
  assert.equal(restore['continue-on-error'], true);
  assert.equal(cli.steps[at('Install dependencies')].if, `\${{ steps.${restore.id}.outcome != 'success' }}`);
  assert.ok(at('Install dependencies') < at('Build the packages and plugin pages a few tests load'));
  assert.equal(cli.steps[at('Build the packages and plugin pages a few tests load')].if, `\${{ steps.${restore.id}.outcome != 'success' }}`);
  // The CLI's own dependency closure leaves out this one, and its tests load the built files.
  const build = workflow.jobs['e2e-core-prepare'].steps.find(step => step.id === 'workspace-build');
  assert.match(build.run, /ensureWorkspacePackagesBuiltCli\.mjs @happier-dev\/support --for-component=apps\/cli/);
});

test('Core E2E keeps the fast shards and downstream journeys runnable within independent jobs', () => {
  const job = workflow.jobs['e2e-core'];
  const matrix = job.strategy?.matrix;
  assert.ok(matrix, 'follow-up journeys need a job independent from the fast suite');
  const regressions = { part: 'regressions', fast_shard: 0 };
  const makeParts = (slowFiles, whole_tree) => {
    const core_slow_parts = slowFiles ? JSON.stringify(planSelectedCoreSlowParts(slowFiles)) : '';
    const needs = { ci_plan: { outputs: { whole_tree } }, 'journey-select': { outputs: { core_slow_parts } } };
    const expression = matrix.include.replaceAll('needs.journey-select', "needs['journey-select']").replace(/^\$\{\{\s*|\s*\}\}$/g, '');
    const followUps = Function('needs', 'fromJSON', 'return (' + expression + ');')(needs, JSON.parse);
    return [...matrix.fast_shard.map(fast_shard => ({ fast_shard })), ...followUps];
  };
  assert.deepEqual(makeParts(undefined, 'false').at(-1), regressions);
  assert.equal(job.strategy['fail-fast'], false);
  assert.equal(job['timeout-minutes'], 120);

  const steps = job.steps.filter(step => step.name?.startsWith('Run '));
  const select = (matrix, event_name, outputs = {}, whole_tree = 'false', result = 'success') => {
    const needs = { 'journey-select': { result, outputs: { fast: '', ...outputs } }, ci_plan: { outputs: { whole_tree } } };
    const github = { event_name };
    return steps.filter(step => {
      const condition = step.if?.replaceAll('needs.journey-select', "needs['journey-select']").replace(/^\$\{\{\s*|\s*\}\}$/g, '') ?? 'true';
      return Function('matrix', 'needs', 'github', 'cancelled', 'return (' + condition + ');')(matrix, needs, github, () => false);
    }).map(step => step.name);
  };
  const expectedFast = ['Run core e2e suite'];
  const full = makeParts(undefined, 'true').filter(part => select(part, 'workflow_dispatch', {}, 'true').includes(expectedFast[0]));
  assert.deepEqual(full.map(part => part.fast_shard), Array.from({ length: full.length }, (_, i) => i + 1));
  assert.equal(Number(steps.find(step => step.name === expectedFast[0]).env.FAST_SHARD_COUNT), full.length);
  for (const part of full) {
    assert.deepEqual(select(part, 'workflow_dispatch', {}, 'true'), expectedFast);
    assert.deepEqual(select(part, 'push', { fast: 'selected.test.ts' }), expectedFast);
    assert.deepEqual(select(part, 'push'), []);
    assert.deepEqual(select(part, 'push', {}, 'false', 'skipped'), expectedFast);
  }
  const summaries = (event, outputs, wholeTree = 'false') => makeParts(outputs.slow, wholeTree)
    .filter(part => part.fast_shard === 0).flatMap(part => select(part, event, outputs, wholeTree));
  const triage = 'Run Triage regression journeys (PostgreSQL)';
  const telemetry = 'Run native deployment telemetry journey (Postgres, Plain and E2EE)';
  const fin = 'Run FIN Workflow regression journeys (nightly)';
  const slow = 'Run selected slow core e2e files';
  assert.deepEqual(summaries('schedule', {}, 'true'), [telemetry, triage, fin]);
  assert.deepEqual(summaries('push', { slow: ['selected.slow.e2e.test.ts'], dbw_native_deployment: 'true' }), [telemetry, triage, slow]);
  assert.deepEqual(summaries('push', { slow: ['selected.slow.e2e.test.ts'] }, 'true'), [triage]);
  const longFiles = [
    'suites/core-e2e/session.encryptedGuestSignIn.slow.e2e.test.ts',
    'suites/core-e2e/machines.restrictedAppStart.slow.e2e.test.ts',
  ];
  const selected = makeParts(longFiles, 'false').filter(part => part.slow_files);
  assert.equal(selected.length, 2, 'over-budget selections get independent runners');
  assert.deepEqual(selected.flatMap(part => part.slow_files.split(' ')).sort(), longFiles.sort());
  assert.match(job.steps.find(step => step.uses?.startsWith('actions/upload-artifact@')).with.name, /matrix\.part/);
});

test('Core E2E provisions Chromium before starting the fast browser journeys', () => {
  const steps = workflow.jobs['e2e-core'].steps;
  const installBrowser = steps.findIndex(step => step.uses === './.github/actions/install-ci-chromium');
  const runFastJourneys = steps.findIndex(step => step.run?.includes('pnpm run test:e2e:core:fast'));
  assert.ok(runFastJourneys >= 0);
  assert.ok(installBrowser >= 0 && installBrowser < runFastJourneys, 'the fast suite must start with Chromium installed');
});

test('the affected gate runs the real UI integration command on every UI partition', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'happier-gate-ui-integration-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const log = join(root, 'pnpm.log');
  writeFileSync(join(root, 'pnpm'), '#!/bin/sh\nprintf "%s\\n" "$*" >> "$PNPM_LOG"\n', { mode: 0o755 });

  const step = workflow.jobs['gate-unit'].steps.find((candidate) => candidate.env?.GATE_PACKAGES && candidate.run?.includes('run test:integration'));
  assert.ok(step);
  const expression = step.if.replace(/^\$\{\{\s*|\s*\}\}$/g, '').replaceAll('steps.gate-unit-install', "steps['gate-unit-install']");
  const selected = Function('matrix', 'steps', 'cancelled', `return (${expression});`);
  for (const part of [1, 2]) {
    assert.equal(selected({ part }, { 'gate-unit-install': { outcome: 'success' } }, () => false), true);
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


const wholeTreeJobs = ['server', 'cli', 'stack', 'shared-packages-unit', 'plugin-workspaces-unit', 'e2e-core-slow'];

test('a manual v0.3 run without a baseline spreads the whole tree over the partitioned jobs and requires each of them', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'happier-whole-tree-gate-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const { jobs } = workflow;
  const manual = { event_name: 'workflow_dispatch', ref_name: 'v0.3' };
  const inputs = { select_jobs_explicitly: false };
  // The first green run becomes the baseline; until then nothing is selected away.
  const wholeTree = (github, base_sha) => String(evaluate(jobs.ci_plan.outputs.whole_tree.replaceAll('steps.baseline', "steps['baseline']"),
    inputs, {}, github, { baseline: { outputs: { base_sha } } }));
  assert.equal(wholeTree(manual, ''), 'true');
  assert.equal(wholeTree(manual, 'a'.repeat(40)), 'false');
  assert.equal(wholeTree({ event_name: 'push', ref_name: 'hotfix/0.3.1' }, ''), 'false');
  for (const id of wholeTreeJobs) {
    const admitted = (whole_tree) => evaluate(jobs[id].if, inputs, { ci_plan: { result: 'success', outputs: { whole_tree } } }, manual);
    assert.ok(jobs[id].needs.includes('ci_plan') && jobs.gate.needs.includes(id), id);
    assert.equal(admitted('true'), true, id);
    assert.equal(admitted('false'), false, id);
  }
  // Only the App stays in the unit matrix, and the slow journeys leave the fast core job.
  const select = jobs['gate-prepare'].steps.find(step => step.id === 'select');
  assert.equal(select.env.WHOLE_TREE, '${{ needs.ci_plan.outputs.whole_tree }}');
  const slow = jobs['e2e-core'].steps.find(step => step.name === 'Run selected slow core e2e files');
  assert.ok(jobs['e2e-core'].needs.includes('ci_plan'));
  assert.match(slow.if, /needs\.ci_plan\.outputs\.whole_tree != 'true'/);
  // What only the grouped host job ran keeps running.
  const text = (id) => jobs[id].steps.map(step => step.run ?? '').join('\n');
  for (const command of ['agentIsolation.real.integration.test.ts', 'generationStore.nativeAccess.test.ts']) assert.ok(text('cli').includes(command), command);
  const harness = jobs['gate-unit'].steps.find(step => step.env?.GATE_SELECTED).run.match(/for suite in (.+); do/)[1].split(' ');
  const shared = readFileSync(new URL('../testing/lib/sharedPackageTestCommands.ts', import.meta.url), 'utf8') + text('shared-packages-unit');
  // test:plugin-platform:source starts with the contracts suite.
  for (const suite of harness.filter(suite => suite !== 'test:plugin-platform:contracts')) assert.ok(shared.includes(suite), suite);

  const script = jobs.gate.steps.find((step) => step.env?.NEEDS_JSON).run;
  const needs = Object.fromEntries(jobs.gate.needs.map((id) => [id, { result: 'success', outputs: {} }]));
  needs['gate-prepare'].outputs = { metadata_only: 'false', packages: '["cli","ui"]', unit_matrix: '{"include":[{}]}', server_db_contract: 'true' };
  const run = () => spawnSync('bash', ['-c', script], { encoding: 'utf8', cwd: root,
    env: { ...process.env, MANUAL_GATE: 'true', NEEDS_JSON: JSON.stringify(needs), CI_RUN_ID: '43', CI_SOURCE_SHA: 'a'.repeat(40) } });
  needs.ci_plan.outputs = { whole_tree: 'true' };
  assert.equal(run().status, 0, run().stderr);
  // One red part makes its whole matrix job red, which is what `needs` reports.
  for (const id of [...wholeTreeJobs, 'gate-unit', 'e2e-core']) {
    for (const result of ['failure', 'cancelled', 'skipped']) {
      needs[id].result = result;
      assert.notEqual(run().status, 0, `${id}: ${result}`);
    }
    needs[id].result = 'success';
  }
  needs.ci_plan.outputs = { whole_tree: 'false' };
  for (const id of wholeTreeJobs) needs[id].result = 'skipped';
  assert.equal(run().status, 0, 'a run with a baseline keeps its affected selection');
  needs.server.result = 'failure';
  assert.notEqual(run().status, 0);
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
  for (const id of ['gate-source-policy', 'process-identity-windows', 'session-holder-windows', 'release-contracts']) {
    assert.ok(!jobs[id].needs?.includes('gate-prepare'), id);
  }
  for (const id of ['gate-compiler', 'gate-build-artifacts', 'gate-ui-smoke', 'journey-select',
    'voice-visual-mit-only', 'pre-release-packaged-cli', 'native-runtime-policy',
    'installers-smoke-windows', 'self-host-schtasks-e2e', 'server-db-contract', 'e2e-core']) {
    const job = jobs[id];
    assert.ok(job.needs?.includes('gate-prepare'), id);
    if (!job.if?.includes('cancelled()')) continue;
    const needs = { 'gate-prepare': { result: 'failure', outputs: {} },
      ci_plan: { outputs: { run_mobile_native: 'true', run_packaged_cli: 'true', run_self_host_schtasks: 'true' } } };
    assert.equal(evaluate(job.if.replaceAll('needs.gate-prepare', "needs['gate-prepare']"), {}, needs,
      { event_name: 'workflow_dispatch', ref_name: 'v0.3' }), false, id);
  }
});
