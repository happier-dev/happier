import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, matchesGlob } from 'node:path';
import test from 'node:test';
import YAML from 'yaml';
import { evaluate } from './releaseConditionsTestkit.mjs';
import { resolveReleaseArtifactSmokeEligibility } from '../pipeline/release/publishing/artifact-smoke-compatibility.mjs';
import { resolvePreReleaseCheckPlan } from '../pipeline/release/resolve-source-validation-plan.mjs';
import { requiredReleaseCiLanes, validateCiLaneSummary } from '../pipeline/release/verify-existing-ci.mjs';
import { CLI_BINARY_TARGETS } from '../../packages/cli-common/src/componentArtifacts/targets.ts';

const workflow = YAML.parse(readFileSync(new URL('../../.github/workflows/tests.yml', import.meta.url), 'utf8'));
const dependencies = (job) => Array.isArray(job.needs) ? job.needs : [job.needs];
function admitted(job, outputs, eventName, explicit = false) {
  return Function('inputs', 'needs', 'github', `return (${job.if.replace(/^\$\{\{\s*|\s*\}\}$/g, '')});`)(
    { select_jobs_explicitly: explicit, run_self_host_schtasks: explicit },
    { ci_plan: { outputs } }, { event_name: eventName, ref_name: 'v0.3', base_ref: 'v0.3' });
}

test('source CI admits the release-only lanes before publication while keeping manual CI', () => {
  assert.equal(workflow.on.schedule, undefined);
  assert.ok('workflow_call' in workflow.on);
  const dispatch = YAML.parse(readFileSync(new URL('../../.github/workflows/tests-dispatch.yml', import.meta.url), 'utf8'));
  assert.ok('workflow_dispatch' in dispatch.on);
  assert.equal(dispatch.jobs.tests.uses, './.github/workflows/tests.yml');
  const planner = workflow.jobs.ci_plan;
  assert.ok(planner, 'source CI needs its canonical planner');
  const selection = planner.steps.find((step) => step.run?.includes('resolve-source-validation-plan.mjs --pre-release-checks'));
  assert.ok(selection, 'source CI must invoke the source-validation owner');
  assert.match(selection.env.CHANGED_PATHS_JSON, /steps\.changes\.outputs\.changed_files/);
  for (const [id, output] of [
    ['self-host-schtasks-e2e', 'run_self_host_schtasks'],
    ['pre-release-packaged-cli', 'run_packaged_cli'],
    ['pre-release-mobile-native', 'run_mobile_native'],
  ]) {
    assert.equal(planner.outputs[output], '${{ steps.pre_release.outputs.' + output + ' }}');
    const job = workflow.jobs[id];
    assert.ok(job, `${id} must execute selected work`);
    assert.ok(dependencies(job).includes('ci_plan'));
    for (const event of ['push', 'pull_request']) {
      assert.equal(admitted(job, { [output]: 'true' }, event), true, `${event} must run ${id}`);
      assert.equal(admitted(job, { [output]: 'false' }, event), false, `unselected ${id} must skip`);
    }
    assert.ok(dependencies(workflow.jobs.ci_summary).includes(id), `${id} must reach the CI verdict`);
    if (workflow.jobs.gate) assert.ok(dependencies(workflow.jobs.gate).includes(id), `${id} must reach the v0.3 Gate`);
  }
  assert.equal(admitted(workflow.jobs['self-host-schtasks-e2e'], {}, 'workflow_call', true), true,
    'existing explicit release verification remains supported');
});

test('packaged CLI CI builds and executes every published target on its native runner', () => {
  const job = workflow.jobs['pre-release-packaged-cli'];
  assert.ok(job, 'the native CLI build matrix must be reachable');
  const plan = resolvePreReleaseCheckPlan({ changedPaths: ['yarn.lock'] });
  const matrix = evaluate(job.strategy.matrix, {}, { ci_plan: { outputs: plan } });
  assert.deepEqual(matrix.include.map((entry) => entry.target).sort(),
    CLI_BINARY_TARGETS.map((entry) => `${entry.os}-${entry.arch}`).sort());
  assert.equal(matrix.include.find((entry) => entry.target === 'linux-arm64').runner, 'ubuntu-24.04-arm');
  const commands = job.steps.map((step) => step.run ?? '').join('\n');
  assert.match(commands, /build-cli-binaries/);
  assert.match(commands, /--targets "\$CLI_TARGET"/);
  assert.match(commands, /smokeTestArchive/);
  assert.doesNotMatch(commands, /--skip-smoke|--dry-run|publish-cli-binaries/);
  assert.equal(job.environment, undefined, 'pre-release builds must need no publication credentials');
});

test('packaged CLI CI restores the exact runner Node tool and seeds it only from a cold dev push', () => {
  const { steps } = workflow.jobs['pre-release-packaged-cli'];
  const restore = steps.find((step) => step.uses?.startsWith('actions/cache/restore@'));
  const setup = steps.find((step) => step.uses?.startsWith('actions/setup-node@'));
  const save = steps.find((step) => step.uses?.startsWith('actions/cache/save@'));
  assert.ok(restore && setup && save, 'packaged smoke needs a reusable Node tool before setup');
  assert.ok(steps.indexOf(restore) < steps.indexOf(setup));
  assert.ok(steps.indexOf(setup) < steps.indexOf(save));
  assert.ok(steps.indexOf(save) < steps.findIndex((step) => step.uses === './.github/actions/install-yarn-dependencies'));
  assert.equal(restore.with['restore-keys'], undefined, 'a different Node tool must never satisfy the pin');
  assert.equal(setup.with['node-version-file'], '.node-version');

  const locate = steps.find((step) => step.id === 'node_tool');
  const version = readFileSync(new URL('../../.node-version', import.meta.url), 'utf8').trim();
  const scratch = mkdtempSync(join(tmpdir(), 'packaged-node-tool-'));
  try {
    const output = join(scratch, 'outputs');
    for (const [os, arch, toolCache, toolArch] of [
      ['macOS', 'X64', '/Users/runner/hostedtoolcache', 'x64'],
      ['macOS', 'ARM64', '/Users/runner/hostedtoolcache', 'arm64'],
      ['Windows', 'X64', 'C:\\hostedtoolcache\\windows', 'x64'],
    ]) {
      const result = spawnSync('bash', ['-e', '-o', 'pipefail', '-c', locate.run], {
        cwd: new URL('../../', import.meta.url),
        env: { ...process.env, RUNNER_OS: os, RUNNER_ARCH: arch, RUNNER_TOOL_CACHE: toolCache, GITHUB_OUTPUT: output },
        encoding: 'utf8',
      });
      assert.equal(result.status, 0, result.stderr);
      const outputs = Object.fromEntries(readFileSync(output, 'utf8').trim().split('\n').map((line) => line.split('=')));
      const expectedPath = `${toolCache}/node/${version}/${toolArch}`;
      assert.equal(outputs.path, expectedPath);
      assert.equal(outputs.key, `packaged-cli-node-v1-${os}-${arch}-${version}`);
      rmSync(output);
    }

    const devPush = { event_name: 'push', ref: 'refs/heads/dev' };
    const canSave = (github, cacheHit) => evaluate(save.if, {}, {}, github, {
      [restore.id]: { outputs: { 'cache-hit': cacheHit } },
    });
    assert.equal(canSave(devPush, ''), true);
    assert.equal(canSave(devPush, 'true'), false);
    assert.equal(canSave({ ...devPush, event_name: 'pull_request' }, ''), false);
    assert.equal(canSave({ ...devPush, ref: 'refs/heads/another-branch' }, ''), false);
    assert.equal(save.with.path, restore.with.path, 'both operations include the tool and its completion marker');
    assert.deepEqual(restore.with.path.trim().split('\n'), [
      '${{ steps.node_tool.outputs.path }}',
      '${{ steps.node_tool.outputs.path }}.complete',
    ]);
    assert.equal(restore.with.key, '${{ steps.node_tool.outputs.key }}');
    assert.equal(save.with.key, '${{ steps.node_tool_cache.outputs.cache-primary-key }}');
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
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


test('workflow planner command writes the shared-input selection through GitHub outputs', () => {
  const scratch = mkdtempSync(join(tmpdir(), 'pre-release-plan-output-'));
  const output = join(scratch, 'github-output');
  try {
    const result = spawnSync(process.execPath, ['scripts/pipeline/release/resolve-source-validation-plan.mjs', '--pre-release-checks'], {
      cwd: new URL('../../', import.meta.url), encoding: 'utf8',
      env: { ...process.env, CHANGED_PATHS_JSON: '["yarn.lock"]', DEPLOY_TARGETS: '', GITHUB_OUTPUT: output },
    });
    assert.equal(result.status, 0, result.stderr);
    const actual = Object.fromEntries(readFileSync(output, 'utf8').trim().split('\n').map((line) => line.split('=')));
    for (const lane of ['run_self_host_schtasks', 'run_packaged_cli', 'run_mobile_native']) assert.equal(actual[lane], 'true');
  } finally { rmSync(scratch, { recursive: true, force: true }); }
});

test('mobile native CI follows the source workspace graph and keeps shared or unknown inputs', () => {
  const planner = workflow.jobs.ci_plan;
  const filters = YAML.parse(planner.steps.find((step) => step.id === 'changes').with.filters);
  const classifier = planner.steps.find((step) => step.id === 'unmatched');
  const nativePlan = planner.steps.find((step) => step.id === 'pre_release');
  const cwd = new URL('../../', import.meta.url);
  for (const [path, expected, classified = true] of [
    ['packages/relay-server/src/index.ts', false],
    ['packages/transfers/src/index.ts', true],
    ['packages/new-unregistered-workspace/src/index.ts', true],
    ['apps/ui/src-tauri/tauri.conf.json', false],
    ['apps/ui/sources/components/sessions/SessionView.tsx', false],
    ['apps/ui/package.json', true],
    ['apps/ui/appProjectConfig.cjs', true],
    ['apps/ui/sources/components/settings/appearance/appIcon/appIcons.json', true],
    ['packages/sherpa-native/scripts/resolve-sherpa-checksum.mjs', true],
    ['apps/ui/plugins/withAppIcons.js', true],
    ['apps/ui/modules/happier-crypto-worker/ios/HappierCryptoWorker.swift', true],
    ['apps/ui/modules/happier-crypto-worker/android/build.gradle', true],
    ['apps/ui/modules/happier-crypto-worker/expo-module.config.json', true],
    ['patches/some-dependency.patch', true],
    ['yarn.lock', true],
    ['apps/ui/app.config.js', true],
    ['scripts/pipeline/expo/resolve-eas-build-profile-env.mjs', true],
    ['.yarnrc', true],
    ['unclassified-build-input.js', true, false],
  ]) {
    const changedPaths = JSON.stringify([path]);
    const impact = spawnSync(process.execPath, classifier.run.split(' ').slice(1, 2), {
      cwd, encoding: 'utf8',
      env: {
        ...process.env, GITHUB_OUTPUT: '', CHANGED_PATHS_JSON: changedPaths, DOCUMENTATION_PATHS_JSON: '[]',
        CLASSIFIED_PATHS_TEST: classified ? changedPaths : '[]',
      },
    });
    assert.equal(impact.status, 0, impact.stderr);
    const outputs = Object.fromEntries(impact.stdout.trim().split('\n').map((line) => line.split('=')));
    const steps = {
      unmatched: { outputs },
      changes: { outputs: Object.fromEntries(Object.entries(filters).map(([name, globs]) => [
        name, String(globs.some((glob) => matchesGlob(path, glob))),
      ])) },
    };
    const inputs = Object.fromEntries(Object.entries(nativePlan.env)
      .filter(([key]) => !['REF_NAME', 'CHANGED_PATHS_JSON'].includes(key))
      .map(([key, value]) => [key, String(evaluate(value, {}, {}, {}, steps))]));
    const result = spawnSync(process.execPath, nativePlan.run.split(' ').slice(1), {
      cwd, encoding: 'utf8',
      env: { ...process.env, CHANGED_PATHS_JSON: changedPaths, GITHUB_OUTPUT: '', ...inputs },
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout).run_mobile_native, expected, path);
  }
});

test('hotfix planning skips redundant CLI-only work and keeps other selected evidence mandatory', () => {
  const planner = workflow.jobs.ci_plan;
  const selection = planner.steps.find((step) => step.id === 'pre_release');
  const classifier = planner.steps.find((step) => step.id === 'unmatched');
  const cwd = new URL('../../', import.meta.url);
  const packagedCli = workflow.jobs['pre-release-packaged-cli'];
  const filters = YAML.parse(planner.steps.find((step) => step.id === 'changes').with.filters);
  const cli = 'apps/cli/src/cli/commands/auth.ts';
  const allTargets = CLI_BINARY_TARGETS.map(({ os, arch }) => `${os}-${arch}`);
  const release = YAML.parse(readFileSync(new URL('../../.github/workflows/release.yml', import.meta.url), 'utf8'));
  assert.equal(release.jobs.release_node_darwin['runs-on'], 'macos-15');
  const signingRunner = { platform: 'darwin', arch: 'arm64' };
  const needsCiSmoke = allTargets.filter((target) => !resolveReleaseArtifactSmokeEligibility({
    archiveName: `happier-v1.2.3-${target}.tar.gz`,
    runner: signingRunner,
  }).eligible);
  assert.ok(needsCiSmoke.length < allTargets.length, 'the signing runner must execute the native archive');
  const sha = 'a'.repeat(40);
  const plans = [
    ['push', 'dev', [cli], allTargets.filter((target) => !target.startsWith('darwin-'))],
    ['push', 'main', [cli], allTargets],
    ['pull_request', 'fix/test', [cli], ['linux-x64']],
    ['pull_request', 'fix/test', ['packages/protocol/src/index.ts'], ['linux-x64']],
    ['pull_request', 'fix/test', [cli, 'packages/cli-common/src/service/windows.ts'], allTargets],
    ['pull_request', 'fix/test', ['apps/cli/package.json'], allTargets],
    ['pull_request', 'fix/test', [cli, 'scripts/pipeline/release/build-cli-binaries.mjs'], allTargets],
    ['pull_request', 'fix/test', [cli, 'yarn.lock'], allTargets],
    ['push', 'hotfix/test', [cli], needsCiSmoke],
    ['push', 'hotfix/test', [cli, 'apps/stack/package.json'], allTargets],
    ['push', 'hotfix/test', [cli, 'apps/ui/app.config.js'], allTargets],
    ['push', 'hotfix/test', [cli, 'yarn.lock'], allTargets],
  ];
  for (const [event, ref, paths, targets] of plans) {
    const github = { event_name: event, ref_name: ref };
    const changes = Object.fromEntries(Object.entries(filters).flatMap(([name, globs]) => {
      const matches = paths.filter((path) => globs.some((glob) => matchesGlob(path, glob)));
      return [[name, String(matches.length > 0)], [`${name}_files`, JSON.stringify(matches)]];
    }));
    const steps = { affected: { outputs: {} }, changes: { outputs: changes }, unmatched: { outputs: {} }, notes: { outputs: {} }, build_smoke: { outputs: { run: 'false' } }, affected_ui_e2e: { outputs: {} } };
    const classification = spawnSync(process.execPath, classifier.run.split(' ').slice(1, 2), {
      cwd, encoding: 'utf8',
      env: {
        ...process.env, GITHUB_OUTPUT: '',
        ...Object.fromEntries(Object.entries(classifier.env).map(([key, value]) => [key, String(evaluate(value, {}, {}, github, steps))])),
      },
    });
    assert.equal(classification.status, 0, classification.stderr);
    steps.unmatched.outputs = Object.fromEntries(classification.stdout.trim().split('\n').map((line) => line.split('=')));
    const result = spawnSync(process.execPath, selection.run.split(' ').slice(1), {
      cwd, encoding: 'utf8',
      env: {
        ...process.env, GITHUB_OUTPUT: '',
        ...Object.fromEntries(Object.entries(selection.env).map(([key, value]) => [key, String(evaluate(value, {}, {}, github, steps))])),
      },
    });
    assert.equal(result.status, 0, result.stderr);
    steps.pre_release = { outputs: Object.fromEntries(Object.entries(JSON.parse(result.stdout)).map(([key, value]) => [key, String(value)])) };
    const outputs = Object.fromEntries(Object.entries(planner.outputs).map(([key, value]) => [key, String(evaluate(value, {}, {}, github, steps) ?? '')]));
    const matrix = typeof packagedCli.strategy.matrix === 'string'
      ? evaluate(packagedCli.strategy.matrix, {}, { ci_plan: { outputs } })
      : packagedCli.strategy.matrix;
    assert.deepEqual(matrix.include.map(({ target }) => target).sort(), targets.slice().sort(), `${event} ${ref} ${paths}`);
    for (const { target, runner } of matrix.include) {
      if (target === 'darwin-x64') assert.equal(runner, 'macos-15-intel');
    }
    assert.equal(admitted(workflow.jobs['ui-e2e'], outputs, event), true, `${event} ${ref} ${paths}`);

    if (event !== 'push' || (ref !== 'dev' && !ref.startsWith('hotfix/'))) continue;
    const collector = workflow.jobs.ci_summary;
    const needs = Object.fromEntries(dependencies(collector).map((id) => [id, { result: 'success', outputs: {} }]));
    needs.ci_plan.outputs = outputs;
    for (const [lane, selector] of [
      ['pre-release-mobile-native', 'run_mobile_native'],
      ['self-host-schtasks-e2e', 'run_self_host_schtasks'],
    ]) {
      if (outputs[selector] !== 'true') needs[lane].result = 'skipped';
    }
    const scratch = mkdtempSync(join(tmpdir(), 'hotfix-ci-verdict-'));
    try {
      const collected = spawnSync('bash', ['-e', '-c', collector.steps.find(({ id }) => id === 'summary').run], {
        cwd: scratch, encoding: 'utf8',
        env: { ...process.env, NEEDS_JSON: JSON.stringify(needs), CI_RUN_ID: '42', CI_SOURCE_SHA: sha, SELECT_JOBS_EXPLICITLY: 'false', GITHUB_OUTPUT: '' },
      });
      assert.equal(collected.status, 0, collected.stderr);
      const summary = JSON.parse(readFileSync(join(scratch, 'ci-summary.json'), 'utf8'));
      const expected = { runId: '42', sourceSha: sha, requiredLanes: requiredReleaseCiLanes(ref === 'dev' ? 'integrated' : 'hotfix') };
      assert.doesNotThrow(() => validateCiLaneSummary(summary, expected));
      for (const id of ['cli-unit', ...(ref === 'dev' ? [] : ['release-contracts']), 'pre-release-packaged-cli', 'ui-e2e']) {
        const incomplete = { ...summary, lanes: summary.lanes.filter((lane) => lane.id !== id) };
        assert.throws(() => validateCiLaneSummary(incomplete, expected), new RegExp(id));
      }
    } finally { rmSync(scratch, { recursive: true, force: true }); }
  }
});

test('ordinary dev pushes select only the affected native platform, retaining shared-input coverage', () => {
  for (const [path, platforms] of [
    ['apps/ui/modules/happier-crypto-worker/android/build.gradle', ['android']],
    ['apps/ui/modules/happier-crypto-worker/ios/HappierCryptoWorker.swift', ['ios']],
    ['yarn.lock', ['android', 'ios']],
    ['apps/cli/src/index.ts', []],
  ]) {
    const plan = resolvePreReleaseCheckPlan({ changedPaths: [path], devPush: true });
    assert.equal(plan.run_mobile_native, platforms.length > 0, path);
    assert.deepEqual(JSON.parse(plan.mobile_native_matrix).include.map(({ platform }) => platform), platforms, path);
  }
});
