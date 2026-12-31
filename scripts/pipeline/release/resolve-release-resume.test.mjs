import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';

import {
  inspectReleaseResumeOrigin,
  main,
  resolveReleaseResume,
} from './resolve-release-resume.mjs';
import { projectReleaseStatus } from './project-release-status.mjs';

const SOURCE_SHA = 'a'.repeat(40);
const DIGEST = `sha256:${'b'.repeat(64)}`;
const REPOSITORY = 'happier-dev/happier';
const RUN_ID = 31495263783;

function originRun(overrides = {}) {
  return {
    id: RUN_ID,
    run_number: 337,
    path: '.github/workflows/nightly-dev.yml',
    event: 'workflow_dispatch',
    status: 'completed',
    conclusion: 'failure',
    head_sha: SOURCE_SHA,
    head_branch: 'dev',
    html_url: `https://github.com/${REPOSITORY}/actions/runs/${RUN_ID}`,
    repository: { full_name: REPOSITORY },
    head_repository: { full_name: REPOSITORY },
    ...overrides,
  };
}

function statusArtifact(overrides = {}) {
  return {
    id: 1234,
    name: 'happier-release-status',
    expired: false,
    digest: DIGEST,
    workflow_run: { id: RUN_ID, head_sha: SOURCE_SHA },
    ...overrides,
  };
}

function status(overrides = {}) {
  return {
    schemaVersion: 1,
    kind: 'happier.release-status.v1',
    run: {
      id: RUN_ID,
      url: `https://github.com/${REPOSITORY}/actions/runs/${RUN_ID}`,
      name: 'NIGHTLY — Dev Releases',
    },
    channel: 'dev',
    sourceSha: SOURCE_SHA,
    surfaces: [
      {
        id: 'cli-immutable-candidate',
        requested: true,
        required: true,
        evidence: 'verified',
        state: 'complete',
        result: 'success',
        identity: {
          verified: true,
          product: 'cli',
          sourceSha: SOURCE_SHA,
          version: '0.2.10-dev.73',
        },
      },
      {
        id: 'server-immutable-candidate',
        requested: true,
        required: true,
        evidence: 'verified',
        state: 'failed',
        result: 'failed',
      },
    ],
    terminal: 'failed',
    ...overrides,
  };
}

const expected = {
  repository: REPOSITORY,
  workflowPath: '.github/workflows/nightly-dev.yml',
  channel: 'dev',
};

test('canonical dev recovery translates historical nightly origins without losing runner or exact source proof', () => {
  const policy = { profileId: 'integrated', includeSuiteIds: [], waiveSuiteIds: [] };
  const releaseStatus = projectReleaseStatus('nightly', {
    RELEASE_RUN: String(RUN_ID), RELEASE_RUN_URL: originRun().html_url, RELEASE_RUN_NAME: 'NIGHTLY dev',
    RELEASE_CHANNEL: 'dev', SOURCE_SHA, CANDIDATE_RESULT: 'success', IMMUTABLE_VERIFICATION_RESULT: 'success',
    RUNNER_CANDIDATE_RESULT: 'success', RUNNER_CANDIDATE_VERSION: '0.3.0-dev.73', VERIFICATION_PROFILE: 'integrated',
    MOBILE_RESULT: 'success', DESKTOP_RESULT: 'failure',
    SOURCE_PLATFORM_RESULT: 'success', SOURCE_MYSQL_RESULT: 'skipped', SOURCE_TRUST_ROOTS_RESULT: 'success',
  });
  const input = { originRun: originRun({ head_branch: 'v0.3' }), artifacts: [statusArtifact()],
    downloadedDigest: DIGEST, status: releaseStatus,
    expected: { ...expected, workflowPath: '.github/workflows/release.yml', sourceSha: SOURCE_SHA, verificationPolicy: policy } };
  const resumed = resolveReleaseResume(input);
  assert.equal(resumed.verifiedVersions.runner, '0.3.0-dev.73');
  assert.equal(resumed.requested.uiMobile, true);
  assert.equal(resumed.completed.uiMobile, true);
  assert.equal(resumed.completed.uiDesktop, false);
  assert.deepEqual(resumed.sourceValidationGates, { platform: true, mysql: false, trustRoots: true });
  assert.deepEqual(resumed.desktop, { artifacts: {} });
  assert.throws(() => resolveReleaseResume({ ...input, expected: { ...input.expected, sourceSha: 'f'.repeat(40) } }), /source SHA/u);
  assert.throws(() => inspectReleaseResumeOrigin({ ...input, expected: { ...input.expected, channel: 'production' } }), /workflow path/u);
  assert.throws(() => inspectReleaseResumeOrigin({ ...input, originRun: originRun({ path: '.github/workflows/tests.yml' }) }), /workflow path/u);
});

test('new dev recovery requires scoped status and preserves completed delivery across chained resumes', async (t) => {
  const input = { originRun: originRun({ path: '.github/workflows/release.yml', event: 'schedule' }),
    artifacts: [statusArtifact({ name: 'happier-release-status-dev' })], downloadedDigest: DIGEST,
    status: projectReleaseStatus('standard', {
      RELEASE_RUN: String(RUN_ID), RELEASE_RUN_URL: originRun().html_url, RELEASE_RUN_NAME: 'RELEASE dev',
      RELEASE_CHANNEL: 'dev', SOURCE_SHA, CANDIDATE_RESULT: 'success', IMMUTABLE_VERIFICATION_RESULT: 'success',
      REQUEST_RUNNER: 'true', RUNNER_CANDIDATE_RESULT: 'success', RUNNER_VERSION: '0.3.0-dev.73', VERIFICATION_PROFILE: 'integrated',
      REQUEST_UI_MOBILE: 'true', MOBILE_RESULT: 'success', REQUEST_UI_DESKTOP: 'true',
      DESKTOP_RESULT: 'skipped', UI_DESKTOP_RESUME_COMPLETE: 'true', DESKTOP_ORIGIN_RUN_ID: String(RUN_ID - 1),
      SOURCE_PLATFORM_RESULT: 'success', SOURCE_MYSQL_RESULT: 'skipped', SOURCE_TRUST_ROOTS_RESULT: 'success',
    }), expected: { ...expected, workflowPath: '.github/workflows/release.yml', sourceSha: SOURCE_SHA,
      verificationPolicy: { profileId: 'integrated', includeSuiteIds: [], waiveSuiteIds: [] } } };
  const resolved = resolveReleaseResume(input);
  assert.equal(resolved.verifiedVersions.runner, '0.3.0-dev.73');
  assert.equal(resolved.completed.uiDesktop, true);
  assert.equal(resolved.desktopOriginRunId, RUN_ID - 1);
  assert.equal(resolved.desktop, undefined, 'completed desktop is not rebuilt from a later run');
  assert.equal(resolved.sourceValidationGates.platform, true);
  assert.doesNotThrow(() => resolveReleaseResume({ ...input, originRun: { ...input.originRun, event: 'workflow_dispatch' } }));
  assert.throws(() => inspectReleaseResumeOrigin({ ...input, artifacts: [statusArtifact()] }), /ambiguous/u);
  assert.throws(() => inspectReleaseResumeOrigin({ ...input, artifacts: [] }), /exactly one happier-release-status-dev/u);
  assert.throws(() => inspectReleaseResumeOrigin({ ...input, expected: { ...input.expected, channel: 'production' } }), /event and channel/u);
  const wrongMobile = { ...input.status, surfaces: input.status.surfaces.map(surface => surface.id === 'ui_mobile'
    ? { ...surface, identity: { ...surface.identity, sourceSha: 'f'.repeat(40) } } : surface) };
  assert.throws(() => resolveReleaseResume({ ...input, status: wrongMobile }), /source SHA/u);
  const unfinishedDesktop = { ...input.status, surfaces: input.status.surfaces.map(surface => surface.id === 'ui_desktop'
    ? { ...surface, state: 'failed', result: 'failed' } : surface) };
  assert.throws(() => resolveReleaseResume({ ...input, status: unfinishedDesktop }), /original desktop candidate run/u);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'shared-dev-resume-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const [file, value] of Object.entries({ run: input.originRun, artifacts: input.artifacts, status: input.status })) {
    fs.writeFileSync(path.join(root, `${file}.json`), JSON.stringify(value));
  }
  await main(['--mode', 'resolve', '--origin-run-json', path.join(root, 'run.json'),
    '--artifacts-json', path.join(root, 'artifacts.json'), '--status-json', path.join(root, 'status.json'),
    '--downloaded-digest', DIGEST, '--expected-repository', REPOSITORY, '--expected-workflow', input.expected.workflowPath,
    '--expected-channel', 'dev', '--expected-source-sha', SOURCE_SHA, '--verification-profile', 'integrated',
    '--github-output', path.join(root, 'outputs')]);
  const outputs = Object.fromEntries(fs.readFileSync(path.join(root, 'outputs'), 'utf8').trim().split('\n').map(line => {
    const separator = line.indexOf('=');
    return [line.slice(0, separator), line.slice(separator + 1)];
  }));
  assert.equal(outputs.runner_version, '0.3.0-dev.73');
  assert.equal(outputs.ui_mobile_requested, 'true');
  assert.equal(outputs.ui_mobile_complete, 'true');
  assert.equal(outputs.ui_desktop_requested, 'true');
  assert.equal(outputs.ui_desktop_complete, 'true');
  assert.equal(outputs.desktop_origin_run_id, String(RUN_ID - 1));
});

test('alpha resume accepts its current scoped status and historical unscoped status only on its own workflow', () => {
  const input = { originRun: originRun({ path: '.github/workflows/nightly-alpha.yml', head_branch: 'v0.3', display_title: 'NIGHTLY — Alpha Releases' }),
    expected: { ...expected, workflowPath: '.github/workflows/nightly-alpha.yml', channel: 'alpha' } };
  assert.equal(inspectReleaseResumeOrigin({ ...input, artifacts: [statusArtifact({ name: 'happier-release-status-alpha' })] }).artifactId, 1234);
  assert.equal(inspectReleaseResumeOrigin({ ...input, artifacts: [statusArtifact()] }).artifactId, 1234);
  assert.throws(() => inspectReleaseResumeOrigin({ ...input, artifacts: [statusArtifact(), statusArtifact({ id: 2, name: 'happier-release-status-alpha' })] }), /ambiguous/u);
  assert.throws(() => inspectReleaseResumeOrigin({ ...input, expected: { ...input.expected, workflowPath: '.github/workflows/release.yml' },
    artifacts: [statusArtifact({ name: 'happier-release-status-alpha' })] }), /workflow path/u);
});

test('a completed alpha origin can be inspected only in its own mode', () => {
  const artifacts = [statusArtifact({ name: 'happier-release-status-alpha' })];
  const workflowPath = '.github/workflows/nightly-alpha.yml';
  for (const rehearsal of [false, true]) {
    const run = originRun({ path: workflowPath, head_branch: 'v0.3', conclusion: 'cancelled',
      display_title: rehearsal ? 'Alpha rehearsal' : 'NIGHTLY — Alpha Releases' });
    const input = { originRun: run, artifacts, expected: { ...expected, workflowPath, channel: 'alpha', rehearsal } };
    assert.equal(inspectReleaseResumeOrigin(input).artifactId, artifacts[0].id);
    assert.throws(() => inspectReleaseResumeOrigin({ ...input, expected: { ...input.expected, rehearsal: !rehearsal } }), /rehearsal mode/u);
  }
  assert.throws(() => inspectReleaseResumeOrigin({
    originRun: originRun({ path: workflowPath, display_title: undefined }), artifacts,
    expected: { ...expected, workflowPath, channel: 'alpha' },
  }), /rehearsal mode/u);
});

for (const channel of ['dev', 'alpha']) test(`${channel} nightly replays real source and complete policy proof across chained resumes`, () => {
  const workflowPath = `.github/workflows/nightly-${channel}.yml`;
  const policy = { profileId: 'integrated', includeSuiteIds: [], waiveSuiteIds: [] };
  const env = { RELEASE_RUN: String(RUN_ID), RELEASE_RUN_URL: originRun().html_url,
    RELEASE_RUN_NAME: `NIGHTLY ${channel}`, RELEASE_CHANNEL: channel, SOURCE_SHA,
    VERIFICATION_PROFILE: 'integrated', IMMUTABLE_VERIFICATION_RESULT: 'success',
    CLI_CANDIDATE_RESULT: 'success', CLI_CANDIDATE_VERSION: `0.3.0-${channel}.73`,
    RUNNER_CANDIDATE_RESULT: 'success', RUNNER_CANDIDATE_VERSION: `0.3.0-${channel}.73`,
    SOURCE_PLATFORM_RESULT: 'success', SOURCE_MYSQL_RESULT: 'skipped', SOURCE_TRUST_ROOTS_RESULT: 'success' };
  const input = { originRun: originRun({ path: workflowPath, ...(channel === 'alpha' && { display_title: 'NIGHTLY — Alpha Releases' }) }),
    artifacts: [statusArtifact()], downloadedDigest: DIGEST,
    status: projectReleaseStatus('nightly', env), expected: { repository: REPOSITORY, workflowPath, channel, sourceSha: SOURCE_SHA, verificationPolicy: policy } };
  const first = resolveReleaseResume(input);
  assert.equal(first.verifiedVersions.cli, env.CLI_CANDIDATE_VERSION);
  assert.equal(first.verifiedVersions.runner, env.RUNNER_CANDIDATE_VERSION);
  assert.deepEqual(first.sourceValidationGates, { platform: true, mysql: false, trustRoots: true });
  const later = resolveReleaseResume({ ...input, status: projectReleaseStatus('nightly', { ...env,
    SOURCE_PLATFORM_RESULT: first.sourceValidationGates.platform ? 'success' : 'failed' }) });
  assert.deepEqual(later.verifiedVersions, first.verifiedVersions);
  assert.deepEqual(later.sourceValidationGates, first.sourceValidationGates);
  for (const overrides of [{ VERIFICATION_PROFILE: '' }, { VERIFICATION_PROFILE: 'stable' },
    { IMMUTABLE_VERIFICATION_RESULT: 'failure', CLI_RESUME_VERIFIED: 'true', RUNNER_RESUME_VERIFIED: 'true' }]) {
    const resolved = resolveReleaseResume({ ...input, status: projectReleaseStatus('nightly', { ...env, ...overrides }) });
    assert.equal(resolved.versions.cli, env.CLI_CANDIDATE_VERSION, 'candidate bytes remain reusable for fresh verification');
    assert.equal(resolved.verifiedVersions.cli, '', 'identity-only or missing policy proof must not waive suites');
  }
  const jobs = [
    ['Project exact source-validation evidence', 'Verify and project source-validation results'],
    ['Platform service validation / CI result summary (all lanes)', 'Collect every lane conclusion'],
  ].map(([name, step], i) => ({ id: i + 1, run_id: RUN_ID, head_sha: SOURCE_SHA,
    status: 'completed', conclusion: 'success', name: `Validate exact nightly source once / ${name}`,
    steps: [{ name: step, status: 'completed', conclusion: 'success' }] }));
  const historical = { ...input, jobs, status: projectReleaseStatus('nightly', { ...env,
    SOURCE_PLATFORM_RESULT: undefined, SOURCE_MYSQL_RESULT: undefined, SOURCE_TRUST_ROOTS_RESULT: undefined }) };
  assert.equal(resolveReleaseResume(historical).sourceValidationGates.platform, true);
  assert.equal(resolveReleaseResume({ ...historical, jobs: jobs.map(job => ({ ...job, run_id: RUN_ID + 1 })) }).sourceValidationGates.platform, false);
  assert.equal(resolveReleaseResume({ ...historical, expected: { ...input.expected, sourceSha: '' } }).sourceValidationGates.platform, false);
});

function standardInput(surfaces = [], extra = {}) {
  const operationId = 'rel_resumeports37';
  return {
    originRun: originRun({ path: '.github/workflows/release.yml' }),
    artifacts: [statusArtifact()], downloadedDigest: DIGEST,
    status: status({ channel: 'preview', operationId,
      run: { ...status().run, name: `RELEASE ${operationId}` },
      surfaces: [{ ...status().surfaces[0], identity: { ...status().surfaces[0].identity, version: '0.3.0-preview.73' } }, ...surfaces] }),
    expected: { repository: REPOSITORY, workflowPath: '.github/workflows/release.yml', channel: 'preview', sourceSha: SOURCE_SHA, operationId },
    ...extra,
  };
}

test('resume reuses successful source gates only from the admitted exact origin and source', () => {
  const gateJob = (name, step) => ({ id: 123, run_id: RUN_ID, head_sha: SOURCE_SHA,
    status: 'completed', conclusion: 'success', name: `Validate shared exact source once / ${name}`,
    steps: [{ name: step, status: 'completed', conclusion: 'success' }] });
  const jobs = [gateJob('Project exact source-validation evidence', 'Verify and project source-validation results'),
    gateJob('Platform service validation / CI result summary (all lanes)', 'Collect every lane conclusion'),
    gateJob('Installer and updater trust-root validation', 'Validate installer and updater trust roots')];
  const input = standardInput([], { jobs });
  assert.deepEqual(resolveReleaseResume(input).sourceValidationGates, { platform: true, mysql: false, trustRoots: true });
  for (const drift of [{ run_id: RUN_ID + 1 }, { head_sha: 'f'.repeat(40) }, { conclusion: 'failure' },
    { steps: [] }]) {
    const changed = jobs.map((job, index) => index === 1 ? { ...job, ...drift } : job);
    assert.equal(resolveReleaseResume({ ...input, jobs: changed }).sourceValidationGates.platform, false);
  }
  assert.equal(resolveReleaseResume({ ...input, jobs: [...jobs, jobs[1]] }).sourceValidationGates.platform, false);
  assert.equal(resolveReleaseResume({ ...input, jobs: jobs.slice(1) }).sourceValidationGates.platform, false);
  assert.deepEqual(resolveReleaseResume({ ...input, jobs: undefined }).sourceValidationGates,
    { platform: false, mysql: false, trustRoots: false });
});

test('resume distinguishes verified immutable proof from published candidates still needing verification', () => {
  const input = standardInput([{ id: 'server-immutable-candidate', requested: true, state: 'partial', result: 'success',
    identity: { verified: false, product: 'server', sourceSha: SOURCE_SHA, version: '0.3.0-preview.74' } }]);
  const policy = { profileId: 'integrated', includeSuiteIds: [], waiveSuiteIds: [] };
  input.expected.verificationPolicy = policy;
  input.status = projectReleaseStatus('standard', {
    HMAINT_OPERATION_ID: input.expected.operationId, SOURCE_SHA, RELEASE_CHANNEL: 'preview',
    RELEASE_RUN: String(RUN_ID), RELEASE_RUN_URL: input.originRun.html_url, RELEASE_RUN_NAME: input.status.run.name,
    CANDIDATE_RESULT: 'success', IMMUTABLE_VERIFICATION_RESULT: 'failure',
    REQUEST_CLI: 'true', CLI_CANDIDATE_RESULT: 'success', CLI_VERSION: '0.3.0-preview.73', CLI_RESUME_VERIFIED: 'true',
    REQUEST_SERVER: 'true', SERVER_CANDIDATE_RESULT: 'success', SERVER_VERSION: '0.3.0-preview.74',
    VERIFICATION_PROFILE: 'integrated', INCLUDE_VALIDATION_SUITES: '', WAIVE_VALIDATION_SUITES: '',
  });
  const resolved = resolveReleaseResume(input);
  assert.deepEqual(resolved.verifiedVersions, { cli: '', stack: '', server: '', runner: '', 'ui-web': '' },
    'identity-only sibling proof cannot waive the failed policy suites');
  assert.equal(resolved.versions.server, '0.3.0-preview.74');
  input.status = projectReleaseStatus('standard', {
    HMAINT_OPERATION_ID: input.expected.operationId, SOURCE_SHA, RELEASE_CHANNEL: 'preview',
    RELEASE_RUN: String(RUN_ID), RELEASE_RUN_URL: input.originRun.html_url, RELEASE_RUN_NAME: input.status.run.name,
    IMMUTABLE_VERIFICATION_RESULT: 'success', REQUEST_CLI: 'true', CLI_CANDIDATE_RESULT: 'success',
    CLI_VERSION: '0.3.0-preview.73', VERIFICATION_PROFILE: 'integrated',
  });
  assert.equal(resolveReleaseResume(input).verifiedVersions.cli, '0.3.0-preview.73');
  for (const verificationPolicy of [undefined, { ...policy, profileId: 'stable' },
    { ...policy, includeSuiteIds: ['session-continuity'] }, { ...policy, waiveSuiteIds: ['session-continuity'] }]) {
    assert.equal(resolveReleaseResume({ ...input, expected: { ...input.expected, verificationPolicy } }).verifiedVersions.cli, '');
  }
});

test('a later resume consumes source gate proof carried by the real status producer', () => {
  const input = standardInput();
  const produced = projectReleaseStatus('standard', {
    HMAINT_OPERATION_ID: input.expected.operationId, SOURCE_SHA, RELEASE_CHANNEL: 'preview',
    RELEASE_RUN: String(RUN_ID), RELEASE_RUN_URL: input.originRun.html_url, RELEASE_RUN_NAME: input.status.run.name,
    CANDIDATE_RESULT: 'success', IMMUTABLE_VERIFICATION_RESULT: 'failure',
    REQUEST_CLI: 'true', CLI_CANDIDATE_RESULT: 'success', CLI_VERSION: '0.3.0-preview.73', CLI_RESUME_VERIFIED: 'true',
    SOURCE_PLATFORM_RESULT: 'success', SOURCE_MYSQL_RESULT: 'skipped', SOURCE_TRUST_ROOTS_RESULT: 'success',
  });
  assert.deepEqual(resolveReleaseResume({ ...input, status: produced }).sourceValidationGates,
    { platform: true, mysql: false, trustRoots: true });
});

test('resume without built candidates starts fresh for the same prepared operation', (t) => {
  const operationId = 'rel_resumeports37';
  const input = standardInput([{ id: 'deploy_ui', requested: true, state: 'failed', result: 'failed',
    identity: { sourceSha: SOURCE_SHA, verified: false, deployWeb: true, expoAction: 'none', desktopMode: 'none' } }]);
  assert.equal(resolveReleaseResume(input).versions.cli, '0.3.0-preview.73');
  input.status.surfaces[0] = { id: 'cli-immutable-candidate', requested: true, state: 'failed', result: 'failed' };
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'resume-fresh-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const args = ['--mode', 'resolve'];
  for (const [option, value] of Object.entries({ 'origin-run-json': input.originRun,
    'artifacts-json': input.artifacts, 'status-json': input.status })) {
    const file = path.join(root, `${option}.json`);
    fs.writeFileSync(file, JSON.stringify(value));
    args.push(`--${option}`, file);
  }
  const output = path.join(root, 'outputs');
  args.push('--downloaded-digest', DIGEST, '--expected-repository', REPOSITORY,
    '--expected-workflow', input.expected.workflowPath, '--expected-channel', 'preview',
    '--expected-source-sha', SOURCE_SHA, '--expected-operation-id', operationId, '--github-output', output);
  const child = spawnSync(process.execPath, [new URL('./resolve-release-resume.mjs', import.meta.url).pathname, ...args], { encoding: 'utf8' });
  assert.equal(child.status, 0, child.stderr);
  const outputs = Object.fromEntries(fs.readFileSync(output, 'utf8').trim().split('\n').map(line => line.split('=')));
  assert.equal(outputs.source_sha, SOURCE_SHA);
  for (const key of ['cli_version', 'stack_version', 'server_version', 'runner_version', 'ui_web_version']) assert.equal(outputs[key], '');
  assert.equal(outputs.deploy_ui_requested, 'true');
  assert.equal(outputs.deploy_ui_web_requested, 'true');
  assert.equal(outputs.deploy_ui_complete, 'false');
  assert.equal(outputs.npm_complete, 'false');
  assert.equal(child.stderr.trim().split('\n').length, 1);
  assert.match(child.stderr, /no.*candidates.*fresh run/i);
});

test('resume retains exact downstream completion, UI intent, Runner rolling state, and SDK integrity obligations', () => {
  const accepted = ['deploy_ui', 'deploy_server', 'deploy_website', 'deploy_docs', 'docker', 'npm'].map((id) => ({
    id, requested: true, state: 'published', result: 'accepted',
    identity: { sourceSha: SOURCE_SHA, verified: false,
      ...(id === 'deploy_ui' ? { deployWeb: true, expoAction: 'full', desktopMode: 'build_and_publish' } : {}) },
  }));
  const rolling = ['cli_rolling_release', 'hstack_rolling_release', 'server_rolling_release', 'runner_rolling_release', 'ui_web_rolling_release'].map((id) => ({
    id, requested: true, state: 'complete', result: 'success', identity: { sourceSha: SOURCE_SHA, verified: true },
  }));
  const input = standardInput([...accepted, ...rolling]);
  const resolved = resolveReleaseResume(input);
  assert.deepEqual(resolved.completed, {
    cliRolling: true, stackRolling: true, serverRolling: true, runnerRolling: true, uiWebRolling: true,
    deployUi: true, deployServer: true, deployWebsite: true, deployDocs: true, docker: true, npm: true,
  });
  assert.equal(resolved.requestedDeployUi, true);
  assert.equal(resolved.uiIntentRecorded, true);
  assert.deepEqual(resolved.resumeInputs.deployUi, { deployWeb: true, expoAction: 'full', desktopMode: 'build_and_publish' });
  for (const id of ['npm_plugin_sdk', 'npm_plugin_ui', 'npm_sdk', 'npm_plugin:asciinema']) {
    assert.equal(resolveReleaseResume(standardInput([...accepted, { id, requested: true }])).completed.npm, false);
  }
  for (const bad of [
    [...accepted, accepted[4]], [...rolling, rolling[3]],
    [{ ...accepted[4], identity: { sourceSha: 'c'.repeat(40), verified: false } }],
    [{ ...accepted[4], identity: { sourceSha: SOURCE_SHA, verified: true } }],
    [{ ...rolling[3], identity: { sourceSha: SOURCE_SHA, verified: false } }],
    [{ ...accepted[0], identity: { ...accepted[0].identity, desktopMode: 'invalid' } }],
  ]) assert.throws(() => resolveReleaseResume(standardInput(bad)), /duplicate|source SHA|verified|desktopMode/);
  const oldUi = { ...accepted[0], state: 'failed', result: 'failed', identity: { sourceSha: SOURCE_SHA, verified: false, expoAction: 'native_submit' } };
  const old = resolveReleaseResume(standardInput([oldUi]));
  assert.equal(old.uiIntentRecorded, false);
  assert.equal(old.uiExpoAction, 'native_submit');
});

test('resume CLI emits admitted channel completion and full saved UI intent to workflow outputs', async (t) => {
  const input = standardInput([{ id: 'deploy_ui', requested: true, state: 'published', result: 'accepted',
    identity: { sourceSha: SOURCE_SHA, verified: false, deployWeb: true, expoAction: 'native_submit', desktopMode: 'build_and_publish' } },
    { id: 'runner_rolling_release', requested: true, state: 'complete', result: 'success', identity: { sourceSha: SOURCE_SHA, verified: true } }]);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'resume-outputs-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const [name, value] of [['run', input.originRun], ['artifacts', input.artifacts], ['status', input.status]]) {
    fs.writeFileSync(path.join(root, `${name}.json`), JSON.stringify(value));
  }
  const output = path.join(root, 'outputs');
  await main(['--mode', 'resolve', '--origin-run-json', path.join(root, 'run.json'), '--artifacts-json', path.join(root, 'artifacts.json'),
    '--status-json', path.join(root, 'status.json'), '--downloaded-digest', DIGEST, '--expected-repository', REPOSITORY,
    '--expected-workflow', '.github/workflows/release.yml', '--expected-channel', 'preview', '--expected-source-sha', SOURCE_SHA,
    '--expected-operation-id', input.expected.operationId, '--github-output', output]);
  const outputs = Object.fromEntries(fs.readFileSync(output, 'utf8').trim().split('\n').map((line) => {
    const index = line.indexOf('=');
    return [line.slice(0, index), line.slice(index + 1)];
  }));
  assert.equal(outputs.deploy_ui_complete, 'true');
  assert.equal(outputs.runner_rolling_complete, 'true');
  assert.equal(outputs.deploy_ui_requested, 'true');
  assert.equal(outputs.deploy_ui_intent_recorded, 'true');
  assert.equal(outputs.deploy_ui_web_requested, 'true');
  assert.equal(outputs.deploy_ui_expo_action, 'native_submit');
  assert.equal(outputs.deploy_ui_desktop_mode, 'build_and_publish');
  assert.equal(outputs.desktop_artifacts, '{}');
});

test('combined resume selects one channel artifact and exact matching UI job names from the sole release authority', () => {
  const ui = { id: 'deploy_ui', requested: true, state: 'failed', result: 'failed',
    identity: { sourceSha: SOURCE_SHA, verified: false, deployWeb: false, expoAction: 'native_submit', desktopMode: 'none' } };
  const input = standardInput([ui]);
  const job = (name) => ({ id: 77, run_id: RUN_ID, head_sha: SOURCE_SHA, name, status: 'completed', conclusion: 'success',
    steps: [{ name: 'EAS build (local runner) (pipeline)', status: 'completed', conclusion: 'success' }] });
  const suffix = 'deploy_ui / Mobile native (local runner) / Build (ios)';
  const scoped = { ...input, artifacts: [statusArtifact({ name: 'happier-release-status-preview' }),
    statusArtifact({ id: 5678, name: 'happier-release-status-production' })],
    expected: { ...input.expected, statusArtifactName: 'happier-release-status-preview' },
    jobs: [job(`Release preview channel / ${suffix}`), job(`Release production channel / ${suffix}`)] };
  assert.equal(resolveReleaseResume(scoped).uiCompleted.nativeIos, true);
  const parallel = job('Release preview channel / Publish native store builds / Build (ios)');
  assert.equal(resolveReleaseResume({...scoped, jobs: [parallel]}).uiCompleted.nativeIos, true);
  assert.equal(resolveReleaseResume({...scoped, jobs: [job('Release single channel / Publish native store builds / Build (ios)')]}).uiCompleted.nativeIos, false);
  const apk = { ...job('Release preview channel / deploy_ui / Mobile APK release (local runner) / Sign and publish Android APK'),
    id: 78, steps: [{ name: 'Sign and publish APK with trusted control', status: 'completed', conclusion: 'success' }] };
  assert.equal(resolveReleaseResume({ ...scoped, jobs: [...scoped.jobs, apk] }).uiCompleted.apk, true);
  for (const name of [
    'Release preview channel / deploy_ui / Mobile native (local runner) / Sign and publish Android APK',
    'Release preview channel / Publish native store builds / Sign and publish Android APK',
  ]) {
    const combined = { ...apk, name };
    assert.equal(resolveReleaseResume({ ...scoped, jobs: [...scoped.jobs, combined] }).uiCompleted.apk, true);
    assert.equal(resolveReleaseResume({ ...scoped, jobs: [...scoped.jobs, { ...combined, conclusion: 'failure' }] }).uiCompleted.apk, false);
    assert.equal(resolveReleaseResume({ ...scoped, jobs: [...scoped.jobs, { ...combined, steps: [{ ...combined.steps[0], conclusion: 'failure' }] }] }).uiCompleted.apk, false);
  }
  assert.equal(resolveReleaseResume({ ...scoped, jobs: [...scoped.jobs,
    job('Release preview channel / deploy_ui / Mobile APK release (local runner) / Build (android)')] }).uiCompleted.apk, false);
  assert.equal(resolveReleaseResume({ ...scoped, jobs: [scoped.jobs[1]] }).uiCompleted.nativeIos, false);
  assert.equal(resolveReleaseResume({ ...scoped, jobs: [...scoped.jobs, scoped.jobs[0]] }).uiCompleted.nativeIos, false);
  assert.throws(() => resolveReleaseResume({ ...scoped,
    expected: { ...scoped.expected, statusArtifactName: 'happier-release-status-production' } }), /artifact.*channel/);
  assert.throws(() => resolveReleaseResume({ ...scoped, originRun: { ...input.originRun, path: '.github/workflows/release-preview-and-production.yml' },
    expected: { ...scoped.expected, workflowPath: '.github/workflows/release-preview-and-production.yml' } }), /event|workflow/);
  assert.equal(resolveReleaseResume({ ...input, jobs: [job(`Release single channel / ${suffix}`)] }).uiCompleted.nativeIos, true);
  assert.equal(resolveReleaseResume({ ...input, jobs: [job(`Release preview channel / ${suffix}`)] }).uiCompleted.nativeIos, true,
    'the current matrix caller uses channel names even for an unscoped single-channel status');
  assert.equal(resolveReleaseResume({ ...input, jobs: [parallel] }).uiCompleted.nativeIos, true);
  assert.equal(resolveReleaseResume({ ...input, jobs: [job(`Release production channel / ${suffix}`)] }).uiCompleted.nativeIos, false);
  assert.equal(resolveReleaseResume({ ...input, jobs: [job(`Release preview channel / ${suffix}`),
    job(`Release single channel / ${suffix}`)] }).uiCompleted.nativeIos, false);
  assert.equal(resolveReleaseResume({ ...input, jobs: [job(suffix), job(`Release single channel / ${suffix}`)] }).uiCompleted.nativeIos, false);
});

test('standard release resume retains successful mobile flows only under their saved exact Expo action', () => {
  const operationId = 'rel_mobilereuse37';
  const releaseStatus = (expoAction) => projectReleaseStatus('standard', {
    SOURCE_SHA, RELEASE_RUN: String(RUN_ID), RELEASE_RUN_URL: originRun().html_url,
    RELEASE_RUN_NAME: `RELEASE ${operationId}`, RELEASE_CHANNEL: 'preview', HMAINT_OPERATION_ID: operationId,
    REQUEST_CLI: 'true', CLI_CANDIDATE_RESULT: 'success', CLI_VERSION: '0.2.10-preview.73',
    IMMUTABLE_VERIFICATION_RESULT: 'success', REQUEST_DEPLOY_UI: 'true', DEPLOY_UI_RESULT: 'failure',
    DEPLOY_UI_EXPO_ACTION: expoAction,
  });
  const flows = [
    ['promote', ['Publish Android OTA from validated bytes', 'Publish iOS OTA from validated bytes']],
    ['Mobile native (local runner) / Build (ios)', ['EAS build (local runner) (pipeline)']],
    ['Mobile native (local runner) / Build (android)', ['EAS build (local runner) (pipeline)']],
    ['Mobile APK release (local runner) / Build (android)', ['EAS build (local runner) (pipeline)']],
  ];
  const jobs = flows.map(([name, steps], index) => ({
    id: 2000 + index, run_id: RUN_ID, head_sha: SOURCE_SHA,
    name: `deploy_ui / ${name}`, status: 'completed', conclusion: 'success',
    steps: steps.map((name) => ({ name, status: 'completed', conclusion: 'success' })),
  }));
  const input = {
    originRun: originRun({ path: '.github/workflows/release.yml' }), artifacts: [statusArtifact()], downloadedDigest: DIGEST,
    status: releaseStatus('native_submit'), jobs: [{ jobs }],
    expected: { repository: REPOSITORY, workflowPath: '.github/workflows/release.yml', channel: 'preview', sourceSha: SOURCE_SHA, operationId },
  };
  const nativeComplete = { ota: false, nativeIos: true, nativeAndroid: true, apk: true };
  const incomplete = { ota: false, nativeIos: false, nativeAndroid: false, apk: false };
  assert.equal(input.status.surfaces.find((surface) => surface.id === 'deploy_ui').identity.expoAction, 'native_submit');
  assert.equal(resolveReleaseResume(input).uiExpoAction, 'native_submit');
  assert.deepEqual(resolveReleaseResume(input).uiCompleted, nativeComplete);
  assert.equal(resolveReleaseResume({ ...input, status: releaseStatus('native') }).uiExpoAction, 'native', 'build-only evidence retains its original mode');
  assert.deepEqual(resolveReleaseResume({ ...input, status: releaseStatus('ota') }).uiCompleted, { ...incomplete, ota: true });
  assert.deepEqual(resolveReleaseResume({ ...input, status: releaseStatus('full'), jobs: jobs.slice(0, 2) }).uiCompleted,
    { ota: true, nativeIos: true, nativeAndroid: false, apk: false }, 'full resumes only its completed components');
  assert.deepEqual(resolveReleaseResume({ ...input, status: releaseStatus(undefined) }).uiCompleted, incomplete, 'old statuses cannot prove the requested submit mode');
  assert.deepEqual(resolveReleaseResume({ ...input, status: releaseStatus('unsupported') }).uiCompleted, incomplete);
  assert.deepEqual(resolveReleaseResume({ ...input, jobs: undefined }).uiCompleted, incomplete);
  for (const patch of [{ conclusion: 'failure' }, { conclusion: 'skipped' }, { run_id: RUN_ID + 1 }, { head_sha: 'c'.repeat(40) },
    { name: 'Publish preview channel / deploy_ui / Mobile native (local runner) / Build (ios)' },
    { steps: [{ ...jobs[1].steps[0], conclusion: 'skipped' }] }]) {
    assert.deepEqual(resolveReleaseResume({ ...input, jobs: [jobs[0], { ...jobs[1], ...patch }, ...jobs.slice(2)] }).uiCompleted,
      { ...nativeComplete, nativeIos: false });
  }
  assert.deepEqual(resolveReleaseResume({ ...input, jobs: [...jobs, jobs[1]] }).uiCompleted, { ...nativeComplete, nativeIos: false });
  assert.deepEqual(resolveReleaseResume({ ...input, expected: { ...input.expected, sourceSha: '' } }).uiCompleted, incomplete);
  for (const combined of [false, true]) {
    const workflowSha = 'c'.repeat(40);
    const pinnedJobs = jobs.map((job, index) => ({ ...job, head_sha: workflowSha,
      name: `${combined ? 'Release preview channel' : 'Release single channel'} / deploy_ui / ${index === 3
        ? 'Mobile APK release (local runner) / Sign and publish Android APK' : flows[index][0]}`,
      ...(index === 3 ? { steps: [{ name: 'Sign and publish APK with trusted control', status: 'completed', conclusion: 'success' }] } : {}),
    }));
    const pinned = { ...input,
      originRun: { ...input.originRun, head_sha: workflowSha },
      artifacts: [statusArtifact({ name: combined ? 'happier-release-status-preview' : 'happier-release-status',
        workflow_run: { id: RUN_ID, head_sha: workflowSha } })],
      expected: { ...input.expected, ...(combined ? { statusArtifactName: 'happier-release-status-preview' } : {}) },
      jobs: pinnedJobs,
    };
    assert.deepEqual(resolveReleaseResume(pinned).uiCompleted, nativeComplete,
      'candidate-bound status and successful origin steps retain native completion under a different control SHA');
    assert.throws(() => resolveReleaseResume({ ...pinned, expected: { ...pinned.expected, sourceSha: workflowSha } }), /authorized source SHA/);
    for (const patch of [{ run_id: RUN_ID + 1 }, { head_sha: SOURCE_SHA },
      { steps: [{ ...pinnedJobs[1].steps[0], conclusion: 'skipped' }] }]) {
      assert.deepEqual(resolveReleaseResume({ ...pinned, jobs: pinnedJobs.map((job, index) => index === 1 ? { ...job, ...patch } : job) }).uiCompleted,
        { ...nativeComplete, nativeIos: false }, 'different control still requires exact-origin successful native steps');
    }
  }
});

test('standard release desktop recovery admits finalized artifacts from only the requested channel and exact origin', () => {
  const operationId = 'rel_desktopreuse37';
  const releaseStatus = projectReleaseStatus('standard', {
    SOURCE_SHA, RELEASE_RUN: String(RUN_ID), RELEASE_RUN_URL: originRun().html_url,
    RELEASE_RUN_NAME: `RELEASE ${operationId}`, RELEASE_CHANNEL: 'preview', HMAINT_OPERATION_ID: operationId,
    REQUEST_CLI: 'true', CLI_CANDIDATE_RESULT: 'success', CLI_VERSION: '0.2.10-preview.73',
    IMMUTABLE_VERIFICATION_RESULT: 'success', REQUEST_DEPLOY_UI: 'true', DEPLOY_UI_RESULT: 'failure',
  });
  const input = { originRun: originRun({ path: '.github/workflows/release.yml' }),
    downloadedDigest: DIGEST, status: releaseStatus,
    expected: { repository: REPOSITORY, workflowPath: '.github/workflows/release.yml', channel: 'preview', sourceSha: SOURCE_SHA, operationId },
    artifacts: [statusArtifact(), statusArtifact({ id: 101, name: 'tauri-updates-preview-linux-x86_64' }),
      statusArtifact({ id: 102, name: 'tauri-updates-production-linux-x86_64' }),
      statusArtifact({ id: 103, name: 'tauri-updates-preview-darwin-aarch64', expired: true }),
      statusArtifact({ id: 104, name: 'tauri-candidate-preview-windows-x86_64' })],
  };
  assert.deepEqual(resolveReleaseResume(input).desktop, { runNumber: 337,
    artifacts: { 'windows-x86_64': { id: 104, digest: DIGEST } },
    finalizedArtifacts: { 'linux-x86_64': { id: 101, digest: DIGEST } } });
  for (const extra of [
    statusArtifact({ id: 105, name: 'tauri-updates-preview-linux-x86_64' }),
    statusArtifact({ id: 105, name: 'tauri-updates-preview-unknown' }),
    statusArtifact({ id: 105, name: 'tauri-updates-preview-darwin-x86_64', workflow_run: { id: RUN_ID + 1, head_sha: SOURCE_SHA } }),
    statusArtifact({ id: 105, name: 'tauri-updates-preview-darwin-x86_64', digest: 'invalid' }),
    statusArtifact({ id: 105, name: 'tauri-updates-linux-x86_64' }),
  ]) assert.throws(() => resolveReleaseResume({ ...input, artifacts: [...input.artifacts, extra] }), /desktop|artifact/);
  const absentUi = { ...releaseStatus, surfaces: releaseStatus.surfaces.map((surface) => surface.id === 'deploy_ui'
    ? { ...surface, requested: false } : surface) };
  assert.equal(resolveReleaseResume({ ...input, status: absentUi }).desktop, undefined);
});

test('resume artifact download preserves binary bytes and fails on digest mismatch or failed GitHub download', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'resume-download-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const bytes = Buffer.from([0x50, 0x4b, 0, 0xff, 0x80, 1]);
  const archivePath = path.join(root, 'artifact.zip');
  // GitHub's process boundary is faked; the downloader and digest policy remain real.
  fs.writeFileSync(path.join(root, 'gh'), `#!/usr/bin/env node\nprocess.stdout.write(Buffer.from(${JSON.stringify([...bytes])}));process.exitCode=Number(process.env.FAKE_GH_EXIT || 0);\n`, { mode: 0o755 });
  const download = (digest, exit = '0') => spawnSync(process.execPath, [
    new URL('./resolve-release-resume.mjs', import.meta.url).pathname, '--mode', 'download',
    '--expected-repository', REPOSITORY, '--artifact-id', '1234', '--artifact-digest', digest, '--archive-path', archivePath,
  ], { env: { ...process.env, PATH: `${root}${path.delimiter}${process.env.PATH}`, FAKE_GH_EXIT: exit }, encoding: 'utf8' });
  const digest = `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
  const downloaded = download(digest);
  assert.equal(downloaded.status, 0, downloaded.stderr);
  assert.deepEqual(fs.readFileSync(archivePath), bytes);
  const corrupt = download(DIGEST);
  assert.notEqual(corrupt.status, 0);
  assert.match(corrupt.stderr, /digest.*match/);
  assert.notEqual(download(digest, '1').status, 0);
  fs.writeFileSync(path.join(root, 'gh'), `#!/usr/bin/env node
const fs = require('node:fs');
const marker = ${JSON.stringify(path.join(root, 'retried'))};
if (!fs.existsSync(marker)) {
  fs.writeFileSync(marker, 'failed');
  process.stdout.write(Buffer.alloc(100, 0xff));
  process.stderr.write('gh: Service Unavailable (HTTP 503)');
  process.exitCode = 1;
} else {
  process.stdout.write(Buffer.from(${JSON.stringify([...bytes])}));
}
`, { mode: 0o755 });
  const retried = download(digest);
  assert.equal(retried.status, 0, retried.stderr);
  assert.match(retried.stderr, /retrying/);
  assert.deepEqual(fs.readFileSync(archivePath), bytes, 'retry replaces all partial archive bytes');
});

test('resume inspection binds one unexpired status artifact to the exact origin run and source', () => {
  assert.deepEqual(inspectReleaseResumeOrigin({
    originRun: originRun(),
    artifacts: [statusArtifact()],
    expected,
  }), {
    artifactDigest: DIGEST,
    artifactId: 1234,
    workflowSha: SOURCE_SHA,
    statusArtifactName: 'happier-release-status',
  });
});

test('combined releases select the channel-specific status artifact from the shared run', async (t) => {
  const combinedExpected = {
    repository: REPOSITORY,
    workflowPath: '.github/workflows/release.yml',
    channel: 'preview',
    statusArtifactName: 'happier-release-status-preview',
  };
  assert.deepEqual(inspectReleaseResumeOrigin({
    originRun: originRun({
      path: combinedExpected.workflowPath,
      event: 'workflow_dispatch',
    }),
    artifacts: [
      statusArtifact(),
      statusArtifact({ id: 5678, name: combinedExpected.statusArtifactName }),
    ],
    expected: combinedExpected,
  }), {
    artifactDigest: DIGEST,
    artifactId: 5678,
    workflowSha: SOURCE_SHA,
    statusArtifactName: 'happier-release-status-preview',
  });
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'resume-scoped-inspect-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, 'run.json'), JSON.stringify(originRun({ path: combinedExpected.workflowPath })));
  fs.writeFileSync(path.join(root, 'artifacts.json'), JSON.stringify([
    statusArtifact({ id: 5678, name: 'happier-release-status-preview' }),
    statusArtifact({ id: 9012, name: 'happier-release-status-production' }),
  ]));
  const result = await main(['--mode', 'inspect', '--origin-run-json', path.join(root, 'run.json'),
    '--artifacts-json', path.join(root, 'artifacts.json'), '--expected-repository', REPOSITORY,
    '--expected-workflow', combinedExpected.workflowPath, '--expected-channel', 'preview',
    '--github-output', path.join(root, 'outputs')]);
  assert.equal(result.artifactId, 5678, 'the CLI default delegates selection to canonical channel admission');
  assert.match(fs.readFileSync(path.join(root, 'outputs'), 'utf8'), /^artifact_id=5678$/m);
});

test('automatic status selection fails closed on missing channel, ambiguous topology, or invalid scoped status', () => {
  const expected = { repository: REPOSITORY, workflowPath: '.github/workflows/release.yml', channel: 'preview' };
  const origin = originRun({ path: expected.workflowPath });
  const preview = statusArtifact({ name: 'happier-release-status-preview' });
  const production = statusArtifact({ id: 5678, name: 'happier-release-status-production' });
  const inspect = (artifacts, expectation = expected) => inspectReleaseResumeOrigin({ originRun: origin, artifacts, expected: expectation });
  for (const artifacts of [[production], [preview, preview], []]) {
    assert.throws(() => inspect(artifacts), /exactly one/);
  }
  for (const artifacts of [[preview, statusArtifact()], [production, statusArtifact()]]) {
    assert.throws(() => inspect(artifacts), /ambiguous/);
  }
  assert.throws(() => inspect([{ ...preview, expired: true }]), /expired/);
  assert.throws(() => inspect([{ ...preview, workflow_run: { id: RUN_ID + 1, head_sha: SOURCE_SHA } }]), /exact origin/);
  assert.throws(() => inspect([preview], { ...expected, statusArtifactName: production.name }), /workflow and channel/);
  assert.throws(() => inspectReleaseResumeOrigin({ originRun: originRun(), artifacts: [preview], expected: {
    repository: REPOSITORY, workflowPath: '.github/workflows/nightly-dev.yml', channel: 'dev',
  } }), /exactly one happier-release-status artifact/);
});

test('resume resolution reuses only successful verified immutable candidates', () => {
  assert.deepEqual(resolveReleaseResume({
    originRun: originRun(),
    artifacts: [statusArtifact()],
    downloadedDigest: DIGEST,
    status: status(),
    expected,
  }), {
    sourceSha: SOURCE_SHA,
    verificationRisks: { cliUpgrade: true, sessionContinuity: true, relayUpgrade: true },
    verifiedVersions: { cli: '', stack: '', server: '', runner: '', 'ui-web': '' },
    sourceValidationGates: { platform: false, mysql: false, trustRoots: false },
    uiExpoAction: '',
    uiCompleted: { ota: false, nativeIos: false, nativeAndroid: false, apk: false },
    // No reusable desktop bytes: no inherited run number, so rebuilt candidates carry the new run's own number
    // and a later resume from that run binds the number they actually contain (0.2 67ffab8a7f3).
    desktop: { artifacts: {} },
    versions: {
      cli: '0.2.10-dev.73',
      stack: '',
      server: '',
      runner: '',
      'ui-web': '',
    },
    requested: {
      cli: true,
      stack: false,
      server: true,
      runner: false,
      'ui-web': false,
    },
    completed: {
      cliRolling: false, stackRolling: false, serverRolling: false, runnerRolling: false, uiWebRolling: false,
      deployUi: false, deployServer: false, deployWebsite: false, deployDocs: false, docker: false, npm: false,
    },
  });
});

test('nightly desktop resume admits exact unsigned artifacts independently of missing or expired siblings', () => {
  const workflowSha = 'c'.repeat(40);
  const desktopArtifact = (platform, id, overrides = {}) => statusArtifact({
    id, name: `tauri-candidate-dev-${platform}`, workflow_run: { id: RUN_ID, head_sha: workflowSha }, ...overrides,
  });
  const input = {
    originRun: originRun({ head_sha: workflowSha }),
    artifacts: [statusArtifact({ workflow_run: { id: RUN_ID, head_sha: workflowSha } }),
      desktopArtifact('darwin-aarch64', 101), desktopArtifact('darwin-x86_64', 102),
      desktopArtifact('linux-x86_64', 103), desktopArtifact('windows-x86_64', 104)],
    downloadedDigest: DIGEST, status: status(), expected,
  };
  assert.deepEqual(resolveReleaseResume(input).desktop, {
    runNumber: 337,
    artifacts: Object.fromEntries(['darwin-aarch64', 'darwin-x86_64', 'linux-x86_64', 'windows-x86_64']
      .map((platform, index) => [platform, { id: index + 101, digest: DIGEST }])),
  });
  const legacy = desktopArtifact('linux-x86_64', 103, { name: 'tauri-candidate-linux-x86_64' });
  assert.deepEqual(resolveReleaseResume({ ...input, artifacts: [input.artifacts[0], legacy] }).desktop.artifacts,
    { 'linux-x86_64': { id: 103, digest: DIGEST } }, 'predecessor single-channel nightly artifacts remain recoverable');
  assert.throws(() => resolveReleaseResume({ ...input, artifacts: [...input.artifacts, legacy] }), /duplicate desktop/);
  const desktopStatus = (candidateOriginRunId) => status({ surfaces: [...status().surfaces,
    { id: 'ui_desktop', state: 'failed', result: 'failed', identity: { sourceSha: SOURCE_SHA, verified: false, candidateOriginRunId } }] });
  assert.deepEqual(resolveReleaseResume({ ...input, status: desktopStatus(RUN_ID) }).desktop, resolveReleaseResume(input).desktop);
  assert.throws(() => resolveReleaseResume({ ...input, status: desktopStatus(RUN_ID - 1) }), new RegExp(`original desktop candidate run ${RUN_ID - 1}`));
  assert.throws(() => resolveReleaseResume({ ...input, status: desktopStatus('337\\nother=true') }), /origin run ID/);
  assert.deepEqual(resolveReleaseResume({ ...input, artifacts: [input.artifacts[0],
    desktopArtifact('darwin-aarch64', 101), desktopArtifact('linux-x86_64', 103, { expired: true })] }).desktop,
  { runNumber: 337, artifacts: { 'darwin-aarch64': { id: 101, digest: DIGEST } } });

  for (const artifacts of [
    [desktopArtifact('linux-x86_64', 103), desktopArtifact('linux-x86_64', 105)],
    [desktopArtifact('unknown', 103)],
    [desktopArtifact('linux-x86_64', 103, { name: 'tauri-candidate-preview-linux-x86_64' })],
    [desktopArtifact('linux-x86_64', 103, { workflow_run: { id: RUN_ID + 1, head_sha: workflowSha } })],
    [desktopArtifact('linux-x86_64', 103, { workflow_run: { id: RUN_ID, head_sha: SOURCE_SHA } })],
    [desktopArtifact('linux-x86_64', -1)],
    [desktopArtifact('linux-x86_64', 103, { digest: 'invalid' })],
    [desktopArtifact('linux-x86_64', 103, { expired: 'false' })],
  ]) {
    assert.throws(() => resolveReleaseResume({ ...input, artifacts: [input.artifacts[0], ...artifacts] }), /desktop|artifact/);
  }
  assert.throws(() => resolveReleaseResume({ ...input, originRun: { ...input.originRun, run_number: '337\nother=true' } }), /run number/);
});

test('resume fails closed for workflow, source, artifact, channel, or duplicate-product drift', () => {
  assert.throws(() => inspectReleaseResumeOrigin({
    originRun: originRun({ path: '.github/workflows/release.yml' }),
    artifacts: [statusArtifact()],
    expected,
  }), /workflow path/);

  assert.throws(() => inspectReleaseResumeOrigin({
    originRun: originRun(),
    artifacts: [statusArtifact({ expired: true })],
    expected,
  }), /expired/);

  assert.throws(() => resolveReleaseResume({
    originRun: originRun(),
    artifacts: [statusArtifact()],
    downloadedDigest: `sha256:${'c'.repeat(64)}`,
    status: status(),
    expected,
  }), /digest/);

  assert.throws(() => resolveReleaseResume({
    originRun: originRun(),
    artifacts: [statusArtifact()],
    downloadedDigest: DIGEST,
    status: status({ channel: 'preview' }),
    expected,
  }), /channel/);

  assert.throws(() => resolveReleaseResume({
    originRun: originRun(),
    artifacts: [statusArtifact()],
    downloadedDigest: DIGEST,
    status: status({
      surfaces: [status().surfaces[0], { ...status().surfaces[0], id: 'duplicate-cli' }],
    }),
    expected,
  }), /duplicate.*cli/);
});

test('release resume binds the conductor operation and authorized source when supplied', () => {
  const workflowSha = 'c'.repeat(40);
  const releaseExpected = {
    repository: REPOSITORY,
    workflowPath: '.github/workflows/release.yml',
    channel: 'preview',
    sourceSha: SOURCE_SHA,
    operationId: 'rel_release_20260810',
  };
  const releaseRun = originRun({ path: '.github/workflows/release.yml', head_sha: workflowSha });
  const releaseArtifact = statusArtifact({ workflow_run: { id: RUN_ID, head_sha: workflowSha } });
  const releaseStatus = status({
    operationId: 'rel_release_20260810',
    channel: 'preview',
    run: { ...status().run, name: 'RELEASE — Publish (rel_release_20260810)' },
    surfaces: [{
      ...status().surfaces[0],
      identity: { ...status().surfaces[0].identity, version: '0.2.10-preview.73' },
    }],
  });

  assert.equal(resolveReleaseResume({
    originRun: releaseRun,
    artifacts: [releaseArtifact],
    downloadedDigest: DIGEST,
    status: releaseStatus,
    expected: releaseExpected,
  }).sourceSha, SOURCE_SHA);

  assert.throws(() => resolveReleaseResume({
    originRun: releaseRun,
    artifacts: [releaseArtifact],
    downloadedDigest: DIGEST,
    status: { ...releaseStatus, operationId: 'rel_other_20260810' },
    expected: releaseExpected,
  }), /operation/);
});


test('resume accepts the named v0.3 control branch without changing source identity', () => {
  assert.deepEqual(inspectReleaseResumeOrigin({
    originRun: originRun({ path: '.github/workflows/release.yml', head_branch: 'v0.3' }),
    artifacts: [statusArtifact({ name: 'happier-release-status-dev' })],
    expected: { ...expected, workflowPath: '.github/workflows/release.yml' },
  }), {
    artifactDigest: DIGEST, artifactId: 1234, workflowSha: SOURCE_SHA,
    statusArtifactName: 'happier-release-status-dev',
  });
});

test('published partial candidates bind their version without completing rolling verification', () => {
  for (const product of ['cli', 'stack', 'server', 'runner', 'ui-web']) {
    const candidate = {
      id: `${product === 'stack' ? 'hstack' : product}-immutable-candidate`, requested: true,
      state: 'partial', result: 'success',
      identity: { product, version: '0.2.21-dev.1', sourceSha: SOURCE_SHA, verified: false },
    };
    const input = { originRun: originRun(), artifacts: [statusArtifact()], downloadedDigest: DIGEST,
      status: status({ surfaces: [candidate] }), expected };
    assert.equal(resolveReleaseResume(input).versions[product], '0.2.21-dev.1');
    assert.equal(Object.values(resolveReleaseResume(input).completed).some(Boolean), false);
    assert.throws(() => resolveReleaseResume({ ...input, status: status({ surfaces: [
      { ...candidate, identity: { ...candidate.identity, sourceSha: 'c'.repeat(40) } },
    ] }) }), /source SHA/);
    assert.throws(() => resolveReleaseResume({ ...input, status: status({ surfaces: [
      { ...candidate, identity: { ...candidate.identity, product: product === 'cli' ? 'server' : 'cli' } },
    ] }) }), /does not match its surface/);
  }
});

for (const mode of ['standard', 'nightly']) test(`${mode} resume carries admitted verification risks through the real status producer and retains legacy recovery`, () => {
  const risks = { cliUpgrade: false, sessionContinuity: true, relayUpgrade: false };
  const projected = projectReleaseStatus(mode, {
    RELEASE_RUN: String(RUN_ID), RELEASE_RUN_URL: originRun().html_url,
    RELEASE_RUN_NAME: 'RELEASE', RELEASE_CHANNEL: 'preview', SOURCE_SHA,
    VERIFICATION_RISKS_JSON: JSON.stringify(risks),
  });
  const admission = projected.surfaces.find(surface => surface.id === 'immutable_candidate_verification');
  const input = standardInput([admission]);
  assert.deepEqual(resolveReleaseResume(input).verificationRisks, risks);
  admission.identity.verificationRisks = { ...risks, cliUpgrade: 'false' };
  assert.throws(() => resolveReleaseResume(input), /verification risk cliUpgrade must be boolean/);
  delete admission.identity.verificationRisks;
  assert.deepEqual(resolveReleaseResume(input).verificationRisks,
    { cliUpgrade: true, sessionContinuity: true, relayUpgrade: true });
});
