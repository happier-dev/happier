import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { resolveReleaseValidationPlan } from '../pipeline/release-validation/resolve-validation-plan.mjs';
import { evaluate } from './releaseConditionsTestkit.mjs';
import { projectHostedReleaseNodeInputs, projectHostedReleaseStatus } from '../pipeline/release/run-release-operation.mjs';
import { runRelease } from '../pipeline/release/release-runner.mjs';
import { RELEASE_NODES } from '../pipeline/release/release-graph.mjs';

const workflows = new URL('../../.github/workflows/', import.meta.url);
const workflow = (name) => parse(readFileSync(new URL(`../../.github/workflows/${name}.yml`, import.meta.url), 'utf8'));

test('F2 the release dispatch has an independent node lane for each graph placement', () => {
  const release = workflow('release');
  assert.ok(release.on.workflow_dispatch.inputs.nodes);
  const group = (ids) => evaluate(release.concurrency.group, {
    hmaint_operation_id: 'rel_fixture', placement: 'linux-untrusted', nodes: JSON.stringify({ ids }),
  }, {});
  assert.notEqual(group('server:build'), group('ui-web:build'));
  assert.equal(group('server:build'), group('server:build'));
  for (const placement of new Set(RELEASE_NODES.filter((node) => !node.workflow && node.placement !== 'coordinator').map((node) => node.placement))) {
    const jobs = Object.values(release.jobs).filter((job) => job.if?.includes(`inputs.placement == '${placement}'`)
      || (job.if?.includes('inputs.placement') && job.if.includes(JSON.stringify(placement))));
    assert.equal(jobs.length, 1, placement);
    assert.deepEqual(jobs[0].needs, ['admit_release_node']);
  }
  assert.ok(release.jobs.admit_release_node.steps.some((step) => step.uses?.endsWith('/release-actor-guard')));
  for (const [, output] of JSON.stringify(release.jobs).matchAll(/needs\.admit_release_node\.outputs\.(\w+)/gu)) {
    assert.ok(Object.hasOwn(release.jobs.admit_release_node.outputs, output), `undeclared release node output: ${output}`);
  }
});

test('F2 the release trigger enters one coordinator and has no legacy channel scheduler', async () => {
  const { jobs, on } = parse(await readFile(new URL('release.yml', workflows), 'utf8'));
  assert.ok(on.schedule.length);
  assert.ok(on.workflow_dispatch);
  assert.deepEqual(Object.keys(jobs).filter((id) => !id.startsWith('release_node_')), [
    'coordinator', 'admit_release_node',
  ]);
  assert.ok(jobs.coordinator.steps.some(({ run }) => run?.startsWith('node scripts/pipeline/run.mjs release --run hosted ')));
  for (const [id, job] of Object.entries(jobs)) {
    assert.ok(!JSON.stringify(job).includes('release-channel'), id);
    if (id.startsWith('release_node_')) assert.deepEqual([job.needs].flat(), ['admit_release_node'], id);
    if (job.uses) assert.equal(job.uses, './.github/workflows/release-npm.yml', id);
    for (const { run } of job.steps ?? []) {
      if (!run) continue;
      assert.match(run, /^(?:node scripts\/pipeline\/|bash scripts\/ci\/native-build-cache-inputs\.sh|echo "path=\$\(yarn cache dir\)|if \[ "\$\(uname -m\)"|security delete-keychain |set -euo pipefail\ntest -d "\$JAVA_HOME_17_X64"|call "%ProgramFiles%\\Microsoft Visual Studio)/u, id);
      assert.doesNotMatch(run, /gh (?:api|run|workflow|release) |git (?:push|merge)|node -[ep] /u, id);
    }
  }
  const sourceLeaf = workflow('release-source-validation');
  assert.deepEqual(Object.keys(sourceLeaf.on), ['workflow_dispatch']);
  for (const [id, job] of Object.entries(sourceLeaf.jobs)) {
    assert.match(job.if, /github\.actor == 'happier-release-bot\[bot\]' && inputs\./u, id);
    assert.ok(!job.needs, id);
    for (const { run } of job.steps ?? []) if (run) assert.match(run, /^node /u, id);
  }
  for (const name of ['release-channel.yml', 'release-channel-plan.yml', 'release-graph.yml']) {
    await assert.rejects(readFile(new URL(name, workflows)), { code: 'ENOENT' });
  }
});

test('F2 the coordinator links every recorded hosted placement, including pending npm', () => {
  const buildUrl = 'https://github.com/happier-dev/happier/actions/runs/10';
  const npmUrl = 'https://github.com/happier-dev/happier/actions/runs/11';
  const { fields, summary } = projectHostedReleaseStatus({ surfaces: [
    { id: 'cli:build-darwin-arm64', result: 'success', identity: { hostedRun: { url: buildUrl } } },
    { id: 'cli:build-darwin-x64', result: 'success', identity: { hostedRun: { url: buildUrl } } },
    { id: 'npm:publish', result: 'pending', identity: { hostedRun: { id: 11, url: npmUrl }, products: ['cli'] } },
    { id: 'server:publish', result: 'success', identity: { version: '1.2.3' } },
    { id: 'server:validate', result: 'failed', identity: { version: '1.2.3' } },
  ] }, 'failure');
  const lines = summary.trim().split('\n');
  assert.equal(lines.filter((line) => line.includes(buildUrl)).length, 1);
  assert.ok(lines.some((line) => line.includes(buildUrl) && line.includes('cli:build-darwin-arm64') && line.includes('cli:build-darwin-x64')));
  assert.ok(lines.some((line) => line.includes(npmUrl) && line.includes('npm:publish') && line.includes('pending')));
  assert.equal(fields.npm_run_id, 11);
  assert.equal(fields.npm_result, 'pending');
  assert.deepEqual(JSON.parse(fields.products).server, {
    requested: true, verified: false, version: '1.2.3', candidate_result: 'success', rolling_result: 'skipped',
  });
  assert.equal(fields.candidates_verified, false);
});

test('F2 the coordinator leaves product outputs empty when admission failed before recording status', () => {
  assert.deepEqual(projectHostedReleaseStatus(undefined, 'failure'), { fields: {}, summary: '' });
  assert.equal(projectHostedReleaseStatus(undefined, 'success').fields.candidates_verified, true);
});

test('stable terminal issue writes use the hosted issue-label identity after npm succeeds', () => {
  const identity = RELEASE_NODES.find(({ id }) => id === 'terminal:issues');
  const main = RELEASE_NODES.find(({ id }) => id === 'terminal:main');
  assert.ok(identity.deps.includes(main.id));
  assert.ok(main.deps.includes('npm:publish'));
  const jobs = Object.values(workflow('release').jobs);
  const writer = jobs.find((job) => job.if?.includes(`inputs.placement == '${identity.placement}'`));
  assert.equal(writer.permissions.issues, 'write');
  assert.equal(writer.permissions.contents, 'read');
  assert.equal(writer.environment, undefined);
});

test('a dispatched CLI verification records a false verdict when a selected suite has no evidence', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'release-candidate-verification-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  symlinkSync(fileURLToPath(new URL('../../', import.meta.url)), join(directory, '.release-control'), 'junction');
  const output = join(directory, 'output');
  const { run } = workflow('release-verify').jobs.product_results.steps.find(
    (step) => step.run?.includes('resolveReleaseValidationProductResults'));
  const risks = { cliUpgrade: true };
  const suitePlan = resolveReleaseValidationPlan({ profileId: 'integrated', hasCliCandidate: true, risks });
  const selectedSuites = Object.fromEntries(Object.entries(suitePlan)
    .filter(([name, value]) => name.startsWith('run_') && value === 'true').map(([name]) => [name, true]));
  assert.equal(selectedSuites.run_cli_update_continuity, true);
  const { run_cli_update_continuity: omittedEvidence, ...incomplete } = selectedSuites;
  assert.equal(omittedEvidence, true);
  const verify = (suiteResults) => spawnSync('bash', ['-e', '-c', run], {
    cwd: directory,
    encoding: 'utf8',
    env: { ...process.env, GITHUB_OUTPUT: output, RUNNER_TEMP: directory,
      VERIFICATION_INPUTS: JSON.stringify({ channel: 'dev', validation_profile: 'integrated', risk_cli_upgrade: true }),
      CANDIDATE_RESULTS: '{"cli_verified":"true"}', SUITE_RESULTS: JSON.stringify(suiteResults) },
  });
  const failed = verify(incomplete);
  assert.equal(failed.status, 0, failed.stderr);
  const verdictFile = join(directory, 'release-validation-results.json');
  assert.equal(JSON.parse(readFileSync(verdictFile, 'utf8')).cli, false);
  rmSync(verdictFile);
  const passed = verify(selectedSuites);
  assert.equal(passed.status, 0, passed.stderr);
  assert.equal(JSON.parse(readFileSync(verdictFile, 'utf8')).cli, true);
});

test('parallel CLI, desktop, APK and OTA chains keep their active release runner slots', async (t) => {
  const operationDir = mkdtempSync(join(tmpdir(), 'release-concurrency-'));
  t.after(() => rmSync(operationDir, { recursive: true, force: true }));
  const release = workflow('release');
  const sourceSha = 'a'.repeat(40);
  const admit = () => ({
    repository: 'happier-dev/happier', environment: 'dev', operationId: 'rel_concurrency_fixture',
    sourceSha, controlSha: 'b'.repeat(40), ciRunId: '42', deployTargets: ['cli', 'ui'],
    uiExpoAction: 'full', desktopMode: 'build_and_publish',
  });
  const held = new Map();
  const reserved = new Set(['cli:publish', 'desktop:publish', 'mobile:publish-apk', 'mobile:publish-ota']);
  const active = new Set();
  const otaDispatched = Promise.withResolvers();
  await runRelease({
    mode: 'hosted', operationDir, admit,
    async dispatch(nodes, { admitted, out, onRun, detach }) {
      const fields = projectHostedReleaseNodeInputs(nodes, admitted, out);
      const group = evaluate(release.concurrency.group, fields, {});
      assert.ok(!active.has(group), `GitHub would supersede a pending run in ${group}`);
      const result = Object.fromEntries(nodes.map(({ id }) => [id, { sourceSha }]));
      // Desktop waits on CLI verification, so hold both mobile publications across that chain.
      const id = nodes[0].id;
      if (id === 'mobile:build-apk') await otaDispatched.promise;
      if (id === 'mobile:publish-ota') otaDispatched.resolve();
      if (reserved.has(id)) {
        assert.match(group, /linux-release-shared/u);
        active.add(group);
        held.set(id, group);
        if (held.size === reserved.size) active.clear();
      }
      if (detach) {
        onRun({ id: 21, url: 'https://github.com/happier-dev/happier/actions/runs/21' });
        return null;
      }
      return result;
    },
  });
  assert.deepEqual(new Set(held.keys()), reserved);
  assert.equal(new Set(held.values()).size, reserved.size);
});
