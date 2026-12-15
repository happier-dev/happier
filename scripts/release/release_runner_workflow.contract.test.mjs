import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { resolveReleaseValidationPlan } from '../pipeline/release-validation/resolve-validation-plan.mjs';
import { evaluate } from './releaseConditionsTestkit.mjs';
import { projectHostedReleaseStatus } from '../pipeline/release/run-release-operation.mjs';
import { RELEASE_NODES } from '../pipeline/release/release-graph.mjs';

const workflow = (name) => parse(readFileSync(new URL(`../../.github/workflows/${name}.yml`, import.meta.url), 'utf8'));

test('F2 the release dispatch has an independent node lane for each graph placement', () => {
  const release = workflow('release');
  assert.ok(release.on.workflow_dispatch.inputs.nodes);
  const group = (ids) => evaluate(release.concurrency.group, {
    hmaint_operation_id: 'rel_fixture', placement: 'linux-untrusted', nodes: JSON.stringify({ ids }),
  }, {});
  assert.notEqual(group('server:build'), group('ui-web:build'));
  assert.equal(group('server:build'), group('server:build'));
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
  const cli = workflow('release-graph');
  assert.equal(release.jobs.prepare_cli_production, undefined);
  assert.equal(channel.jobs.promote_cli_binaries, undefined);
  assert.doesNotMatch(channel.jobs.release_graph.if, /publish_cli_binaries_needed/u);
  assert.equal(cli.on.workflow_dispatch, undefined);
  assert.ok(Object.values(cli.jobs).flatMap((job) => job.steps ?? []).some((step) => step.run?.includes('release --run hosted')));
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

test('F2 pending stable CLI npm holds terminal promotion without holding product publication', () => {
  const { jobs } = workflow('release-channel');
  const wait = jobs.await_release_npm;
  assert.ok(wait);
  assert.match(wait.if, /environment != 'dev'/u);
  assert.match(wait.if, /outputs\.npm_result == 'pending'/u);
  assert.ok(jobs.release_verify.needs.includes('await_release_npm'));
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
