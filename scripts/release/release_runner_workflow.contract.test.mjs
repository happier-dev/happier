import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { resolveReleaseValidationPlan } from '../pipeline/release-validation/resolve-validation-plan.mjs';
import { RELEASE_NODES } from '../pipeline/release/release-graph.mjs';

const workflow = (name) => parse(readFileSync(new URL(`../../.github/workflows/${name}.yml`, import.meta.url), 'utf8'));

test('F2 the release dispatch has an independent node lane for each graph placement', () => {
  const release = workflow('release');
  assert.ok(release.on.workflow_dispatch.inputs.nodes);
  assert.match(release.concurrency.group, /inputs\.hmaint_operation_id/u);
  assert.match(release.concurrency.group, /inputs\.placement/u);
  for (const placement of new Set(RELEASE_NODES.filter((node) => !node.workflow).map((node) => node.placement))) {
    const jobs = Object.values(release.jobs).filter((job) => job.if?.includes(`inputs.placement == '${placement}'`));
    assert.equal(jobs.length, 1, placement);
    assert.deepEqual(jobs[0].needs, ['admit_release_node']);
  }
  assert.ok(release.jobs.admit_release_node.steps.some((step) => step.uses?.endsWith('/release-actor-guard')));
});

test('F2 the hosted channel delegates CLI decisions to the shared runner', () => {
  const release = workflow('release');
  const channel = workflow('release-channel');
  const cli = workflow('publish-cli-binaries');
  assert.equal(release.jobs.prepare_cli_production, undefined);
  assert.equal(channel.jobs.promote_cli_binaries, undefined);
  assert.doesNotMatch(channel.jobs.publish_cli_binaries.if, /publish_cli_binaries_needed/u);
  assert.equal(cli.on.workflow_dispatch, undefined);
  assert.ok(Object.values(cli.jobs).flatMap((job) => job.steps ?? []).some((step) => step.run?.includes('release --run hosted')));
});

test('F2 the coordinator links every recorded hosted placement, including pending npm', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'release-coordinator-summary-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const summary = join(directory, 'summary');
  const output = join(directory, 'output');
  const operation = join(directory, 'cli-operation');
  mkdirSync(operation);
  const buildUrl = 'https://github.com/happier-dev/happier/actions/runs/10';
  const npmUrl = 'https://github.com/happier-dev/happier/actions/runs/11';
  writeFileSync(join(operation, 'release-status.json'), JSON.stringify({ surfaces: [
    { id: 'cli:build-darwin-arm64', result: 'success', identity: { hostedRun: { url: buildUrl } } },
    { id: 'cli:build-darwin-x64', result: 'success', identity: { hostedRun: { url: buildUrl } } },
    { id: 'npm:publish', result: 'pending', identity: { hostedRun: { url: npmUrl } } },
  ] }));
  const { run } = workflow('publish-cli-binaries').jobs.coordinator.steps.find((step) =>
    step.run?.includes('/cli-operation/release-status.json'));
  const result = spawnSync('bash', ['-e', '-c', run], {
    encoding: 'utf8',
    env: { ...process.env, RUNNER_TEMP: directory, GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: summary },
  });
  assert.equal(result.status, 0, result.stderr);
  const lines = readFileSync(summary, 'utf8').trim().split('\n');
  assert.equal(lines.filter((line) => line.includes(buildUrl)).length, 1);
  assert.ok(lines.some((line) => line.includes(buildUrl) && line.includes('cli:build-darwin-arm64') && line.includes('cli:build-darwin-x64')));
  assert.ok(lines.some((line) => line.includes(npmUrl) && line.includes('npm:publish') && line.includes('pending')));
});

test('F2 pending stable CLI npm holds terminal promotion without holding product publication', () => {
  const { jobs } = workflow('release-channel');
  const wait = jobs.await_cli_npm;
  assert.ok(wait);
  assert.match(wait.if, /environment != 'dev'/u);
  assert.match(wait.if, /outputs\.npm_result == 'pending'/u);
  assert.ok(jobs.release_verify.needs.includes('await_cli_npm'));
  assert.ok(jobs.promote_main.needs.includes('release_verify'));
  assert.ok(jobs.promote_github_latest.needs.includes('promote_main'));
  assert.ok(jobs.advance_release_issues.needs.includes('release_status'));
  assert.ok(!jobs.publish_docker.needs.includes('release_verify'));
  assert.ok(!jobs.publish_homebrew_tap.needs.includes('release_verify'));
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

test('a dispatched immutable CLI verification fails when a selected suite has no evidence', (t) => {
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
  const verify = (suiteResults, directDispatch) => spawnSync('bash', ['-e', '-c', run], {
    cwd: directory,
    encoding: 'utf8',
    env: { ...process.env, GITHUB_OUTPUT: output, REQUIRE_CLI_RESULT: String(directDispatch),
      VERIFICATION_INPUTS: JSON.stringify({ channel: 'dev', validation_profile: 'integrated', risk_cli_upgrade: true }),
      CANDIDATE_RESULTS: '{"cli_verified":"true"}', SUITE_RESULTS: JSON.stringify(suiteResults) },
  });
  const failed = verify(incomplete, true);
  assert.notEqual(failed.status, 0);
  assert.match(failed.stderr, /CLI candidate verification is incomplete/u);
  const passed = verify(selectedSuites, true);
  assert.equal(passed.status, 0, passed.stderr);
  assert.match(readFileSync(output, 'utf8'), /cli_verified=true/u);
  assert.equal(verify(incomplete, false).status, 0);
});
