import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import YAML from 'yaml';
import { evaluate } from './releaseConditionsTestkit.mjs';
import { validateCiLaneSummary } from '../pipeline/release/verify-existing-ci.mjs';
import { projectSourceSuiteReuse } from '../pipeline/release/source-suite-evidence.mjs';
import { resolveVitestIsolationPlan, resolveVitestShardCount, resolveVitestShardRange } from '../../apps/cli/scripts/runVitestShards.mjs';

function jobIds(raw) {
  const jobs = raw.slice(raw.indexOf('\njobs:'));
  return [...jobs.matchAll(/^  ([A-Za-z0-9_-]+):$/gm)].map((m) => m[1]).filter((id) => id !== 'ci_summary');
}

test('tests workflow summary covers every top-level CI lane', async () => {
  const raw = await readFile(join(process.cwd(), '.github/workflows/tests.yml'), 'utf8');
  const summary = raw.match(/\n  ci_summary:[\s\S]*?\n  [A-Za-z0-9_-]+:/)?.[0] ?? raw.slice(raw.indexOf('\n  ci_summary:'));
  const needs = summary.match(/needs: \[([^\]]+)\]/)?.[1]?.split(',').map((id) => id.trim()).filter(Boolean) ?? [];
  assert.ok(needs.length > 0, 'ci_summary must declare its lane dependencies');
  assert.deepEqual(new Set(needs), new Set(jobIds(raw)), 'ci_summary.needs must stay synchronized with every top-level CI lane');
  assert.match(raw, /result !== 'success' && result !== 'skipped'/, 'collector must fail closed for every non-success lane result');
  assert.doesNotMatch(raw, /\["failure","cancelled"\]\.includes\(v\.result\)/, 'collector must not ignore timeout/startup/stale conclusions');
  assert.match(raw, /ci-summary\.json/, 'collector must write a machine-readable summary artifact');
  assert.match(
    summary,
    /CI_SOURCE_SHA:\s*\$\{\{ inputs\.checkout_sha != '' && inputs\.checkout_sha \|\| github\.sha \}\}/,
    'the summary must bind the exact requested checkout rather than the reusable caller SHA',
  );
  assert.match(raw, /name: Upload machine-readable CI summary[\s\S]*?if: always\(\)/, 'summary artifact must upload even when a lane fails');
});

test('selected owner jobs collect every independent diagnostic before failing', async () => {
  const raw = await readFile(join(process.cwd(), '.github/workflows/tests.yml'), 'utf8');
  const workflow = YAML.parse(raw);

  const expectedChecks = {
    'cli-unit': ['unit-tests', 'import-cycles'],
    cli: ['cli-common-dist', 'integration-tests', 'slow-tests'],
    'release-contracts': ['release-contracts', 'release-sync-installers'],
    typecheck: [
      'wiring-self',
      'policy-self',
      'wiring-validator',
      'inventory',
      'migration-inventory',
      'workspace-typecheck',
    ],
  };

  for (const [jobId, expectedIds] of Object.entries(expectedChecks)) {
    const steps = workflow.jobs[jobId].steps;
    const outcomeSteps = steps.filter((step) => expectedIds.includes(step.id));
    assert.deepEqual(
      outcomeSteps.map((step) => step.id),
      expectedIds,
      `${jobId} must expose each independent diagnostic as its own outcome-bearing step`,
    );
    for (const step of outcomeSteps) {
      assert.equal(step['continue-on-error'], true, `${jobId}.${step.id} must not hide reachable sibling failures`);
    }
    for (const step of outcomeSteps.slice(1)) {
      assert.match(String(step.if), /!cancelled\(\)/, `${jobId}.${step.id} must run after a sibling failure`);
    }

    const assertion = steps.at(-1);
    assert.equal(String(assertion.if), 'always()', `${jobId} must end with an always-run owner assertion`);
    for (const expectedId of expectedIds) {
      assert.ok(
        Object.values(assertion.env ?? {}).includes(`\${{ steps.${expectedId}.outcome }}`),
        `${jobId} final assertion must consume ${expectedId}.outcome`,
      );
    }
  }
});

test('CLI unit work starts from trusted admission without a build, and integration waits for the artifact', async () => {
  const { jobs } = YAML.parse(await readFile(join(process.cwd(), '.github/workflows/tests.yml'), 'utf8'));
  const unit = jobs['cli-unit'];
  assert.ok(unit, 'CLI unit jobs must start independently of the artifact producer');
  assert.deepEqual(unit.needs, ['ci_plan', 'trusted_ref_guard']);
  for (const [job, needs] of [[unit, {}], [jobs.cli, { 'build-cli': { result: 'success' } }]]) {
    const condition = job.if.slice(3, -2).replaceAll('needs.build-cli', "needs['build-cli']");
    const admitted = Function('needs', 'inputs', 'cancelled', 'always', 'return (' + condition + ')');
    const plan = { result: 'success', outputs: { run_cli: 'true' } };
    const guard = { result: 'success' };
    const ready = { ...needs, ci_plan: plan, trusted_ref_guard: guard };
    assert.equal(admitted(ready, {}, () => false, () => true), true);
    assert.equal(admitted(ready, {select_jobs_explicitly: true, run_cli: true}, () => false, () => true), true);
    assert.equal(admitted({ ...ready, trusted_ref_guard: { result: 'failure' } }, {}, () => false, () => true), false);
    if (job === jobs.cli) {
      assert.equal(admitted({ ...ready, 'build-cli': { result: 'failure' } }, {}, () => false, () => true), false);
    }
  }
  assert.ok(!unit.steps.some((step) => step.uses === './.github/actions/download-ci-cli-build'));
  const downloadIndex = jobs.cli.steps.findIndex((step) => step.uses === './.github/actions/download-ci-cli-build');
  assert.ok(downloadIndex >= 0);
  assert.notEqual(jobs.cli.steps[downloadIndex]['continue-on-error'], true);
  for (const name of ['Run integration tests', 'Run slow tests', 'Test root CLI common dist admission owner']) {
    assert.ok(jobs.cli.steps.findIndex((step) => step.name === name) > downloadIndex, name);
  }
  assert.equal(unit.steps.filter((step) => step.run?.includes('test:unit:vitest')).length, 1);
  assert.match(unit.steps.find((step) => step.run?.includes('test:import-cycles')).if, /matrix\.part == 1/);
  assert.equal(unit.strategy['fail-fast'], false);
});

test('CLI artifact checks attempt the other suites after a test failure and reject an unsuccessful result', async () => {
  const { jobs } = YAML.parse(await readFile(join(process.cwd(), '.github/workflows/tests.yml'), 'utf8'));
  const outcomes = ['CLI_COMMON_DIST_OUTCOME', 'INTEGRATION_TESTS_OUTCOME', 'SLOW_TESTS_OUTCOME'];
  const assertion = jobs.cli.steps.at(-1);
  const baseEnv = { ...process.env, ...Object.fromEntries(outcomes.map((key) => [key, 'success'])) };
  for (const [overrides, expected] of [[{}, 0], ...outcomes.map((key) => [{ [key]: 'failure' }, 1])]) {
    const result = spawnSync('bash', ['-e', '-c', assertion.run], { env: { ...baseEnv, ...overrides }, encoding: 'utf8' });
    assert.equal(result.status, expected, JSON.stringify({ overrides, stderr: result.stderr }));
  }
});

test('CI summary attributes skipped binary consumers to the failed build while retaining independent failures', async () => {
  const workflow = YAML.parse(await readFile(join(process.cwd(), '.github/workflows/tests.yml'), 'utf8'));
  const collector = workflow.jobs.ci_summary.steps[0].run.match(/<<'NODE'\n([\s\S]*?)\nNODE/)[1];
  const consumers = ['cli', 'binary-smoke', 'installers-smoke-linux', 'installers-smoke-macos', 'installers-smoke-windows', 'e2e-core', 'e2e-core-slow', 'cli-daemon-e2e'];
  const needs = {
    ci_plan: { result: 'success' },
    trusted_ref_guard: { result: 'success' },
    'build-cli': { result: 'failure' },
    'cli-unit': { result: 'failure' },
    ...Object.fromEntries(consumers.map((id) => [id, { result: 'skipped' }])),
  };
  const cwd = await mkdtemp(join(tmpdir(), 'ci-02-summary-'));
  try {
    const result = spawnSync(process.execPath, ['--input-type=module'], {
      input: collector,
      cwd,
      encoding: 'utf8',
      env: {
        ...process.env,
        NEEDS_JSON: JSON.stringify(needs),
        SELECT_JOBS_EXPLICITLY: 'true',
        REQUEST_RUN_CLI: 'true',
        REQUEST_RUN_BINARY_SMOKE: 'true',
        REQUEST_RUN_INSTALLERS_SMOKE: 'true',
        REQUEST_RUN_E2E_CORE: 'true',
        REQUEST_RUN_E2E_CORE_SLOW: 'true',
        REQUEST_RUN_CLI_DAEMON_E2E: 'true',
      },
    });
    assert.equal(result.status, 1, result.stderr);
    const summary = JSON.parse(await readFile(join(cwd, 'ci-summary.json'), 'utf8'));
    assert.ok(summary.failures.some((lane) => lane.id === 'build-cli' && lane.result === 'failure'));
    assert.ok(summary.failures.some((lane) => lane.id === 'cli-unit' && lane.result === 'failure'));
    for (const id of ['cli', 'cli-unit']) {
      const output = spawnSync(process.execPath, ['--input-type=module'], {
        input: collector, cwd, encoding: 'utf8',
        env: {
          ...process.env, GITHUB_OUTPUT: join(cwd, 'github-output'),
          NEEDS_JSON: JSON.stringify({ ci_plan: { result: 'success' }, trusted_ref_guard: { result: 'success' },
            cli: { result: 'success' }, 'cli-unit': { result: 'success' }, [id]: { result: 'skipped' } }),
          SELECT_JOBS_EXPLICITLY: 'true', REQUEST_RUN_CLI: 'true',
        },
      });
      assert.equal(output.status, 1, output.stderr);
      const data = await readFile(join(cwd, 'github-output'), 'utf8');
      assert.equal(JSON.parse(data.trim().split('suite_results=').at(-1)).run_cli, false);
    }
    for (const id of consumers) {
      assert.equal(summary.failures.find((lane) => lane.id === id).reason, 'blocked by build-cli (failure)');
    }
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

test('installer smoke reports abandoned execution separately and withholds attestation until all platforms pass', async (t) => {
  const { jobs } = YAML.parse(await readFile(join(process.cwd(), '.github/workflows/tests.yml'), 'utf8'));
  const collector = jobs.ci_summary.steps[0].run.match(/<<'NODE'\n([\s\S]*?)\nNODE/)[1];
  const cwd = await mkdtemp(join(tmpdir(), 'ci-installer-smoke-summary-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const githubOutput = join(cwd, 'github-output');
  const expected = { runId: '42', sourceSha: 'a'.repeat(40), requiredLanes: ['installers-smoke-macos'] };

  for (const macosResult of ['success', 'abandoned', 'failure', 'cancelled']) {
    const result = spawnSync(process.execPath, ['--input-type=module'], {
      input: collector,
      cwd,
      encoding: 'utf8',
      env: {
        ...process.env,
        GITHUB_OUTPUT: githubOutput,
        NEEDS_JSON: JSON.stringify({
          ci_plan: { result: 'success' },
          trusted_ref_guard: { result: 'success' },
          'installers-smoke-linux': { result: 'success' },
          'installers-smoke-windows': { result: 'success' },
          'installers-smoke-macos': { result: macosResult },
        }),
        SELECT_JOBS_EXPLICITLY: 'true',
        REQUEST_RUN_INSTALLERS_SMOKE: 'true',
        CI_RUN_ID: expected.runId,
        CI_SOURCE_SHA: expected.sourceSha,
      },
    });
    const passed = macosResult === 'success';
    const summary = JSON.parse(await readFile(join(cwd, 'ci-summary.json'), 'utf8'));
    const output = await readFile(githubOutput, 'utf8');
    assert.equal(result.status, passed ? 0 : 1, result.stderr);
    assert.equal(JSON.parse(output.trim().split('suite_results=').at(-1)).run_installers_smoke, passed);
    if (passed) {
      assert.deepEqual(summary.failures, []);
      assert.doesNotThrow(() => validateCiLaneSummary(summary, expected));
      continue;
    }

    assert.equal(summary.failures.length, 1);
    const failure = summary.failures[0];
    assert.equal(failure.id, 'installers-smoke-macos');
    assert.equal(failure.result, macosResult);
    assert.equal(failure.evidence, undefined);
    if (macosResult === 'abandoned') {
      assert.match(failure.reason, /rerun/i);
    } else {
      assert.equal(failure.reason, undefined);
    }
    assert.throws(() => validateCiLaneSummary(summary, expected), /reports failed lanes/);
  }
});

test('release admission requires both selected CLI lanes in the published split summary', async (t) => {
  const workflowPath = '.github/workflows/tests.yml';
  const raw = await readFile(join(process.cwd(), workflowPath), 'utf8');
  const { jobs } = YAML.parse(raw);
  const collector = jobs.ci_summary.steps[0].run.match(/<<'NODE'\n([\s\S]*?)\nNODE/)[1];
  const cwd = await mkdtemp(join(tmpdir(), 'ci-split-cli-summary-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const runId = '42';
  const sourceSha = 'a'.repeat(40);
  const requiredLanes = ['ci_plan', 'trusted_ref_guard'];
  const outputs = Object.fromEntries(Object.keys(jobs.ci_plan.outputs)
    .filter((name) => name.startsWith('run_'))
    .map((name) => [name, String(name === 'run_cli')]));
  const collect = async (input, unitLane) => {
    const result = spawnSync(process.execPath, ['--input-type=module'], {
      input,
      cwd,
      encoding: 'utf8',
      env: {
        ...process.env,
        SELECT_JOBS_EXPLICITLY: 'false',
        CI_RUN_ID: runId,
        CI_SOURCE_SHA: sourceSha,
        NEEDS_JSON: JSON.stringify({
          ci_plan: { result: 'success', outputs },
          trusted_ref_guard: { result: 'success' },
          cli: { result: 'success' },
          [unitLane]: { result: 'success' },
          'release-contracts': { result: 'success', outputs: {
            source_suite: 'release-contracts', source_sha: sourceSha,
            source_profile: 'integrated', source_policy: 'preview',
          } },
        }),
      },
    });
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(await readFile(join(cwd, 'ci-summary.json'), 'utf8'));
  };
  const summary = await collect(collector, 'cli-unit');
  const validate = (value) => validateCiLaneSummary(value, { runId, sourceSha, requiredLanes });
  assert.doesNotThrow(() => validate(summary));
  assert.equal(projectSourceSuiteReuse(summary, { runId, sourceSha, profile: 'integrated' }).source_contracts_preview, 'success');

  const historical = structuredClone(summary);
  delete historical.cliLaneFormat;
  historical.lanes = historical.lanes.filter((lane) => lane.id !== 'cli-unit');
  assert.doesNotThrow(() => validate(historical));
  for (const id of ['cli', 'cli-unit']) {
    await t.test(id, () => {
      const missing = { ...summary, lanes: summary.lanes.filter((lane) => lane.id !== id) };
      const skipped = { ...summary, lanes: summary.lanes.map((lane) => lane.id === id ? { ...lane, result: 'skipped', evidence: undefined } : lane) };
      for (const invalid of [missing, skipped]) {
        assert.throws(() => validate(invalid), new RegExp(`classifier-selected lane ${id} did not succeed`));
      }
    });
  }
  await t.test('a lane renamed in the workflow is required even if its row is missing', async () => {
    const unitLane = 'cli-unit-renamed';
    const workflow = raw.replaceAll('cli-unit', unitLane);
    const renamed = await collect(collector.replaceAll('cli-unit', unitLane), unitLane);
    const verifierPath = 'scripts/pipeline/release/verify-existing-ci.mjs';
    for (const path of [
      verifierPath,
      'scripts/pipeline/release/source-suite-evidence.mjs',
      'scripts/pipeline/release/lib/public-release-rings.mjs',
      'packages/release-runtime/releaseRings.cjs',
    ]) {
      const target = join(cwd, path);
      await mkdir(dirname(target), { recursive: true });
      await copyFile(join(process.cwd(), path), target);
    }
    await mkdir(dirname(join(cwd, workflowPath)), { recursive: true });
    await writeFile(join(cwd, workflowPath), workflow);
    const verifier = await import(pathToFileURL(join(cwd, verifierPath)).href);
    const validateRenamed = (value) => verifier.validateCiLaneSummary(value, { runId, sourceSha, requiredLanes });
    assert.throws(
      () => validateRenamed({ ...renamed, lanes: renamed.lanes.filter((lane) => lane.id !== unitLane) }),
      /classifier-selected lane cli-unit-renamed did not succeed/,
    );
    assert.doesNotThrow(() => validateRenamed(renamed));
  });
});

test('the CLI matrix partitions all unit work and runs all integration shards once', async () => {
  const { jobs } = YAML.parse(await readFile(join(process.cwd(), '.github/workflows/tests.yml'), 'utf8'));
  const unit = jobs['cli-unit'];
  assert.ok(unit?.strategy.matrix.part.length > 2, 'CLI units must use more than two partitions');
  const config = 'vitest.config.ts';
  const shardCount = resolveVitestShardCount({}, config);
  const shards = [];
  const isolated = [];
  for (const part of unit.strategy.matrix.part) {
    const range = resolveVitestShardRange({ ...unit.env, HAPPIER_CLI_VITEST_PART: String(part) }, shardCount);
    for (let shard = range.start; shard <= range.end; shard += 1) shards.push(shard);
    isolated.push(...resolveVitestIsolationPlan(config, range).runs);
  }
  assert.deepEqual(shards.sort((a, b) => a - b), Array.from({ length: shardCount }, (_, index) => index + 1));
  assert.deepEqual(isolated.map((run) => JSON.stringify(run)).sort(), resolveVitestIsolationPlan(config).runs.map((run) => JSON.stringify(run)).sort());
  assert.equal(jobs.cli.strategy?.matrix, undefined);
  const integration = jobs.cli.steps.find((step) => step.name === 'Run integration tests');
  assert.equal(integration.run.trim(), 'yarn workspace @happier-dev/cli test:integration');
  const integrationShards = resolveVitestShardCount({}, 'vitest.integration.config.ts');
  const range = resolveVitestShardRange({ ...jobs.cli.env, ...integration.env }, integrationShards);
  assert.deepEqual([range.start, range.end], [1, integrationShards]);
});

test('hotfix pushes split the required fast Core E2E suite across two runners', async () => {
  const { jobs } = YAML.parse(await readFile(join(process.cwd(), '.github/workflows/tests.yml'), 'utf8'));
  const core = jobs['e2e-core'];
  const hotfix = { event_name: 'push', ref_name: 'hotfix/fixture' };
  const parts = (github, inputs = {}) => core.strategy?.matrix?.part
    ? evaluate(core.strategy.matrix.part, inputs, {}, github) : [1];
  const hotfixParts = parts(hotfix);
  assert.deepEqual(hotfixParts, [1, 2]);
  const step = core.steps.find(({ name }) => name === 'Run core e2e suite');
  const args = hotfixParts.map((part) => {
    const shard = evaluate(step.env.CORE_E2E_SHARD.replaceAll('strategy.job-total', String(hotfixParts.length)),
      {}, {}, hotfix, {}, {}, { part });
    const result = spawnSync('bash', ['-e', '-c', 'yarn() { printf "%s\\n" "$@"; };\n' + step.run], {
      encoding: 'utf8', env: { ...process.env, CORE_E2E_SHARD: shard },
    });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim().split('\n');
  });
  assert.deepEqual(args, [['test:e2e:core:fast', '--shard=1/2'], ['test:e2e:core:fast', '--shard=2/2']]);
  assert.deepEqual(parts({ ...hotfix, ref_name: 'dev' }), [1]);
  assert.deepEqual(parts(hotfix, { select_jobs_explicitly: true }), [1]);
  assert.equal(core.strategy['fail-fast'], false);
  assert.ok(jobs.ci_summary.needs.includes('e2e-core'));
});

test('consumers of a skip-tolerant job declare explicit admission', async () => {
  const workflow = YAML.parse(await readFile(join(process.cwd(), '.github/workflows/tests.yml'), 'utf8'));
  const needsOf = (id) => [workflow.jobs[id]?.needs ?? []].flat();
  // A job that admits a skipped need can succeed above a skipped ancestor. GitHub's implicit
  // success() on a consumer without a status function still sees that skip and drops the lane.
  const skipTolerant = new Set(Object.keys(workflow.jobs).filter((id) => /result == 'skipped'/.test(String(workflow.jobs[id].if ?? ''))));
  const statusFunction = /\b(?:always|success|failure|cancelled)\(\)/;
  const implicit = Object.keys(workflow.jobs).filter((id) => (
    id !== 'ci_summary'
    && needsOf(id).some((parent) => skipTolerant.has(parent))
    && !statusFunction.test(String(workflow.jobs[id].if ?? ''))
  ));
  assert.ok(skipTolerant.has('build-cli'), 'build-cli admits the optional launcher skip');
  assert.deepEqual(implicit, [], 'an optional ancestor skip must not silently skip a requested lane');
});
