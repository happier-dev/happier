import { readFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { runRelease } from '../pipeline/release/release-runner.mjs';
import { runReleaseOperation } from '../pipeline/release/run-release-operation.mjs';
import { assertTrustedReleaseWorkflow, hostedReleaseRequestFromEnvironment, prepareHostedRelease } from '../pipeline/release/prepare-hosted-release.mjs';

const root = new URL('../../', import.meta.url).pathname;

test('nightly skips while a coordinator is active or no dev CI has passed', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'nightly-admission-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bin = join(dir, 'gh');
  const log = join(dir, 'calls');
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test',
    '-c', 'commit.gpgsign=false', ...args], { cwd: dir, stdio: 'pipe' });
  git('init', '-b', 'dev');
  git('commit', '--allow-empty', '-m', 'dev head');
  git('remote', 'add', 'origin', dir);
  const env = { ...process.env, PATH: `${dir}:${process.env.PATH}`, TEST_LOG: log, INPUTS: '{}',
    GITHUB_EVENT_NAME: 'schedule', GITHUB_REPOSITORY: 'happier-dev/happier', GITHUB_RUN_ID: '42' };
  const request = hostedReleaseRequestFromEnvironment(env);
  for (const [runs, expected] of [
    [[{ id: 43, display_title: 'RELEASE — Publish (manual)' }], 'Nightly skipped because a release is in progress.'],
    [[{ display_title: 'RELEASE node (rel_fixture, npm-oidc)' }], 'Nightly skipped because no green dev source advances the rolling release.'],
  ]) {
    writeFileSync(log, '');
    writeFileSync(bin, `#!/usr/bin/env node
const { appendFileSync } = require('node:fs');
const route = process.argv.at(-1);
appendFileSync(process.env.TEST_LOG, route + '\\n');
if (route.includes('tests.yml')) console.log(JSON.stringify([{ workflow_runs: [] }]));
else console.log(JSON.stringify([{ workflow_runs: ${JSON.stringify(runs)} }]));
`, { mode: 0o755 });
    assert.equal((await prepareHostedRelease(request, { repoRoot: dir, env })).skip, expected);
    const calls = readFileSync(log, 'utf8');
    assert.match(calls, /status=in_progress/);
    assert.equal(calls.includes('tests.yml'), runs[0].display_title.startsWith('RELEASE node'));
  }
  writeFileSync(bin, '#!/bin/sh\nexit 91\n', { mode: 0o755 });
  await assert.rejects(prepareHostedRelease(request, { repoRoot: dir, env }), { status: 91 });
});

test('hosted dev admits green forward sources and never rewinds on resume', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'nightly-dev-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bin = join(dir, 'gh');
  const repoRoot = join(dir, 'source');
  mkdirSync(repoRoot);
  const repository = 'happier-dev/happier';
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test',
    ...args], { cwd: repoRoot, encoding: 'utf8' }).trim();
  git('init', '-qb', 'dev');
  git('remote', 'add', 'origin', repoRoot);
  git('commit', '-qm', 'previous', '--allow-empty');
  const previous = git('rev-parse', 'HEAD');
  for (const product of ['cli', 'stack', 'server', 'ui-web']) git('tag', `${product}-dev`);
  git('commit', '-qm', 'current', '--allow-empty');
  const current = git('rev-parse', 'HEAD');
  t.mock.method(console, 'log', () => {});
  const env = { ...process.env, PATH: `${dir}:${process.env.PATH}`, GITHUB_RUN_ID: '42', GITHUB_RUN_ATTEMPT: '1',
    GITHUB_EVENT_NAME: 'schedule', GITHUB_REPOSITORY: repository, INPUTS: '{}' };
  const ci = (id, sha) => ({ id, head_sha: sha, head_branch: 'dev', event: 'push', status: 'completed', conclusion: 'success' });
  function serve(runs) {
    writeFileSync(bin, `#!/usr/bin/env node
const route = process.argv.at(-1);
const result = route.includes('tests.yml') ? [{ workflow_runs: ${JSON.stringify(runs)} }]
  : route.includes('/compare/') ? { status: route.endsWith('${current}') ? 'ahead' : 'behind' }
  : process.argv.some(arg => arg.includes('/artifacts?')) ? [{ artifacts: [] }] : [{ workflow_runs: [] }];
console.log(JSON.stringify(result));
`, { mode: 0o755 });
  }
  const nightly = hostedReleaseRequestFromEnvironment(env);
  const manualEnv = { ...env, GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_REF_NAME: 'dev',
    INPUTS: JSON.stringify({ channel: 'dev', source_ref: previous, ci_run_id: '30' }) };
  const manual = hostedReleaseRequestFromEnvironment(manualEnv);
  for (const [runs, request, expected] of [
    [[ci(30, previous), ci(31, current)], nightly, { sourceSha: current, ciRunId: '31' }],
    [[ci(30, previous)], nightly, { sourceSha: previous, decision: 'already_current' }],
    [[ci(30, previous), ci(31, current)], manual,
      { sourceSha: previous, ciRunId: '30' }],
  ]) {
    serve(runs);
    const prepared = await prepareHostedRelease(request, { repoRoot, env: request === nightly ? env : manualEnv });
    for (const [key, value] of Object.entries(expected)) assert.equal(prepared[key], value, key);
  }
  for (const product of ['cli', 'stack', 'server', 'ui-web']) git('tag', '-f', `${product}-dev`, current);
  serve([ci(31, current)]);
  assert.equal((await prepareHostedRelease(nightly, { repoRoot, env })).decision, 'already_current');
  await t.test('local and hosted operation resumes reject an older source after a later promotion', async (t) => {
    const oldPath = process.env.PATH;
    process.env.PATH = env.PATH;
    t.after(() => { process.env.PATH = oldPath; });
    const operationId = 'rel_dev_resume_fixture';
    const request = { repository, environment: 'dev', profile: 'integrated',
      sourceSha: previous, controlSha: current, ciRunId: '30', operationId };
    for (const mode of ['local', 'hosted']) {
      await t.test(mode, async () => {
        const operationDir = join(dir, mode);
        await runRelease({
          mode, platform: 'darwin', operationDir, admittedNodeIds: ['cli:build-darwin-arm64'],
          admit: () => ({ ...request, versions: { cli: '1.2.3-dev.1' } }),
          execute: async () => ({ sourceSha: previous }),
          dispatch: async (nodes) => Object.fromEntries(nodes.map(({ id }) => [id, { sourceSha: previous }])),
        });
        const hostedInputs = { channel: 'dev', source_ref: previous, ci_run_id: '30' };
        const resumed = mode === 'hosted' ? { ...request, inputs: hostedInputs } : request;
        await assert.rejects(runReleaseOperation(resumed, { repoRoot, mode, operationDir,
          resumeOperation: operationId }), /non-forward dev promotion/u);
      });
    }
  });

  await t.test('a no-op nightly writes a verdict without a resumable checkpoint', async () => {
    serve([]);
    const operationDir = join(dir, 'operation');
    const overrides = { PATH: env.PATH, GITHUB_RUN_ID: '42', GITHUB_RUN_ATTEMPT: '1', GITHUB_EVENT_NAME: 'schedule' };
    for (const [key, value] of Object.entries(overrides)) {
      const old = process.env[key];
      t.after(() => { if (old === undefined) delete process.env[key]; else process.env[key] = old; });
      process.env[key] = value;
    }
    for (const attempt of ['1', '2']) {
      process.env.GITHUB_RUN_ATTEMPT = attempt;
      await runReleaseOperation(nightly, { repoRoot, mode: 'hosted', operationDir });
      assert.ok(existsSync(join(operationDir, 'public', 'release-status.json')));
      assert.equal(existsSync(join(operationDir, 'release-status.json')), false, 'idle status is not a checkpoint');
    }
  });
});

test('release control binds the trusted repository, release workflow ref and approved SHA', () => {
  const trusted = {
    GITHUB_REPOSITORY: 'happier-dev/happier', WORKFLOW_REPOSITORY: 'happier-dev/happier',
    WORKFLOW_REF: 'happier-dev/happier/.github/workflows/release.yml@refs/heads/dev',
    REQUESTED_CONTROL_SHA: 'a'.repeat(40), CONTROL_SHA: 'a'.repeat(40),
  };
  assert.doesNotThrow(() => assertTrustedReleaseWorkflow(trusted));
  for (const [input, error] of [
    [{ GITHUB_REPOSITORY: 'other/happier' }, /untrusted/u],
    [{ WORKFLOW_REPOSITORY: 'other/happier' }, /untrusted/u],
    [{ WORKFLOW_REF: trusted.WORKFLOW_REF.replace('/dev', '/feature') }, /untrusted/u],
    [{ WORKFLOW_REF: trusted.WORKFLOW_REF.replace('release.yml', 'tests.yml') }, /untrusted/u],
    [{ CONTROL_SHA: 'b'.repeat(40) }, /approved workflow control/u],
  ]) assert.throws(() => assertTrustedReleaseWorkflow({ ...trusted, ...input }), error);
});

test('credential-bearing signing tooling uses the repository frozen dependency lock', () => {
  const installerPath=`${root}/scripts/pipeline/release/install-signing-dependencies.mjs`;
  const source=readFileSync(installerPath,'utf8');
  assert.match(source,/--frozen-lockfile/);
  assert.doesNotMatch(source,/execFileSync\('npm'/);
});
