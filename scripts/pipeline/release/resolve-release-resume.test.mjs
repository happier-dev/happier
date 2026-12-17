import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';

import {
  downloadReleaseResumeArtifact,
  inspectReleaseResumeOrigin,
  readHostedReleaseOperationStatus,
  readHostedReleaseResume,
  resolveReleaseResume,
} from './resolve-release-resume.mjs';
import { applyLegacyResume, writeHostedReleaseStatus } from './run-release-operation.mjs';
import { planGraph } from './release-graph.mjs';
import { runRelease } from './release-runner.mjs';
import { projectPublicReleaseStatus } from './summarize-release-status.mjs';
import { awaitHostedRun, readHostedRun } from '../deploy/dispatch-and-await-run.mjs';

const SOURCE_SHA = 'a'.repeat(40);
const DIGEST = `sha256:${'b'.repeat(64)}`;
const REPOSITORY = 'happier-dev/happier';
const RUN_ID = 31495263783;
const STANDARD_OPTIONAL_SURFACE_IDS = ['deploy_ui', 'deploy_server', 'deploy_website', 'deploy_docs', 'docker', 'npm'];

test('shared scheduled dev recovery binds scoped status and exact candidate SHA while preserving successful siblings', () => {
  const controlSha = 'c'.repeat(40);
  const projected = historicalDevStatus();
  const input = {
    originRun: originRun({ path: '.github/workflows/release.yml', event: 'schedule', head_sha: controlSha }),
    artifacts: [statusArtifact({ name: 'happier-release-status-dev', workflow_run: { id: RUN_ID, head_sha: controlSha } }),
      statusArtifact({ id: 5678, name: 'tauri-candidate-dev-linux-x86_64', workflow_run: { id: RUN_ID, head_sha: controlSha } })],
    downloadedDigest: DIGEST, status: projected,
    expected: { repository: REPOSITORY, workflowPath: '.github/workflows/release.yml', channel: 'dev', sourceSha: SOURCE_SHA },
  };
  const resolved = resolveReleaseResume(input);
  assert.equal(resolved.versions.cli, '0.2.10-dev.73');
  assert.equal(resolved.versions.server, '');
  assert.equal(resolved.completed.cliRolling, true);
  assert.equal(resolved.completed.uiMobile, true);
  assert.equal(resolved.completed.uiDesktop, false);
  assert.equal(resolved.requested.uiDesktop, true);
  assert.equal(resolved.desktop.artifacts['linux-x86_64'].id, 5678);
  assert.equal(resolved.desktopOriginRunId, RUN_ID);
  assert.throws(() => resolveReleaseResume({ ...input, expected: { ...input.expected, sourceSha: controlSha } }), /source SHA/);
  assert.throws(() => resolveReleaseResume({ ...input, expected: { ...input.expected, channel: 'production' } }), /channel|schedule/);
  assert.throws(() => resolveReleaseResume({ ...input, artifacts: [statusArtifact({ workflow_run: { id: RUN_ID, head_sha: controlSha } })] }), /status/);
  assert.equal(resolveReleaseResume({ ...input, originRun: { ...input.originRun, event: 'workflow_dispatch' } }).sourceSha, SOURCE_SHA);
  assert.throws(() => resolveReleaseResume({ ...input, originRun: { ...input.originRun, path: '.github/workflows/arbitrary.yml' } }), /workflow/);
  assert.throws(() => resolveReleaseResume({ ...input, artifacts: [input.artifacts[0], { ...input.artifacts[1], name: 'tauri-candidate-linux-x86_64' }] }), /channel-scoped/);
  const completedDesktop = structuredClone(projected);
  Object.assign(completedDesktop.surfaces.find(surface => surface.id === 'ui_desktop'), {
    state: 'published', result: 'accepted', identity: { sourceSha: SOURCE_SHA, verified: false, candidateOriginRunId: RUN_ID - 1 },
  });
  const completed = resolveReleaseResume({ ...input, status: completedDesktop });
  assert.equal(completed.completed.uiDesktop, true, 'an accepted sibling survives another partial resume without reopening its old candidate origin');
  assert.equal(completed.desktop, undefined);
  assert.equal(completed.desktopOriginRunId, RUN_ID - 1, 'completion retains the actual candidate origin rather than the intervening status run');
});

test('canonical dev recovery translates actual historical nightly status and unscoped desktop artifacts only at the resolver', () => {
  const projected = historicalDevStatus({ nightly: true });
  const input = {
    originRun: originRun({ event: 'schedule' }),
    artifacts: [statusArtifact(), statusArtifact({ id: 5678, name: 'tauri-candidate-linux-x86_64' })],
    downloadedDigest: DIGEST, status: projected,
    expected: { repository: REPOSITORY, workflowPath: '.github/workflows/release.yml', channel: 'dev', sourceSha: SOURCE_SHA },
  };
  const resolved = resolveReleaseResume(input);
  assert.equal(resolved.versions.cli, '0.2.10-dev.73');
  assert.equal(resolved.completed.uiMobile, true);
  assert.equal(resolved.completed.npm, true);
  assert.equal(resolved.desktop.artifacts['linux-x86_64'].id, 5678);
  assert.deepEqual(resolved.resumeInputs.npm, { publishCli: true, publishStack: false, publishServer: false });
  assert.throws(() => resolveReleaseResume({ ...input, expected: { ...input.expected, channel: 'production' } }), /workflow|channel/);
  assert.throws(() => resolveReleaseResume({ ...input, status: { ...projected, sourceSha: 'd'.repeat(40) } }), /source SHA/);
});

function originRun(overrides = {}) {
  return {
    id: RUN_ID,
    run_number: 337,
    path: '.github/workflows/nightly-dev.yml',
    event: 'workflow_dispatch',
    status: 'completed',
    conclusion: 'failure',
    head_branch: 'dev',
    head_sha: SOURCE_SHA,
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

// Released v1 surfaces from the retired status producer at a7f795208e5.
function historicalDevStatus({ nightly = false } = {}) {
  const base = status();
  const accepted = (id, identity = {}) => ({ id, requested: true, required: false, evidence: 'accepted',
    state: 'published', result: 'accepted', identity: { sourceSha: SOURCE_SHA, verified: false, ...identity } });
  return { ...base, surfaces: [
    ...base.surfaces, ...standardOptionalSurfaces(false).filter(({ id }) => !nightly || id !== 'npm'),
    { id: 'cli_rolling_release', requested: true, required: true, evidence: 'verified',
      state: 'complete', result: 'success', identity: { sourceSha: SOURCE_SHA, verified: true } },
    accepted('ui_mobile'),
    { ...accepted('ui_desktop', { candidateOriginRunId: RUN_ID }), state: 'failed', result: 'failed' },
    ...(nightly ? [accepted('npm', { publishCli: true, publishStack: false, publishServer: false })] : []),
  ] };
}

function previewCliCandidate() {
  return {
    ...status().surfaces[0],
    identity: { ...status().surfaces[0].identity, version: '0.2.10-preview.73' },
  };
}

function standardOptionalSurfaces(requested) {
  return STANDARD_OPTIONAL_SURFACE_IDS.map((id) => ({
    id,
    requested,
    required: id === 'deploy_ui' ? requested : false,
    evidence: 'accepted',
    state: requested ? 'failed' : 'not_requested',
    ...(requested ? { result: 'failed' } : {}),
    ...(requested && id === 'deploy_ui' ? {
      identity: {
        sourceSha: SOURCE_SHA,
        verified: false,
        deployWeb: true,
        expoAction: 'none',
        desktopMode: 'none',
      },
    } : {}),
    ...(requested && id === 'npm' ? {
      identity: {
        sourceSha: SOURCE_SHA,
        verified: false,
        publishCli: true,
        publishStack: false,
        publishServer: false,
      },
    } : {}),
  }));
}

test('combined release resume selects the channel-specific status artifact from the combined workflow run', () => {
  const combinedRun = originRun({ path: '.github/workflows/release-preview-and-production.yml' });
  const inspected = inspectReleaseResumeOrigin({
    originRun: combinedRun,
    artifacts: [
      statusArtifact(),
      statusArtifact({ id: 5678, name: 'happier-release-status-preview' }),
    ],
    expected: {
      repository: REPOSITORY,
      workflowPath: '.github/workflows/release-preview-and-production.yml',
      channel: 'preview',
      statusArtifactName: 'happier-release-status-preview',
    },
  });

  assert.equal(inspected.artifactId, 5678);
});

const expected = {
  repository: REPOSITORY,
  workflowPath: '.github/workflows/nightly-dev.yml',
  channel: 'dev',
};

test('historical resume reads verification risks from the released aggregate', () => {
  const risks = { cliUpgrade: false, sessionContinuity: true, relayUpgrade: false };
  const admission = { id: 'immutable_candidate_verification', requested: true,
    identity: { sourceSha: SOURCE_SHA, verificationRisks: risks } };
  const input = {
    originRun: originRun({ path: '.github/workflows/release.yml' }),
    artifacts: [statusArtifact()], downloadedDigest: DIGEST,
    status: status({ channel: 'preview', surfaces: [previewCliCandidate(), ...standardOptionalSurfaces(false), admission] }),
    expected: { repository: REPOSITORY, workflowPath: '.github/workflows/release.yml', channel: 'preview' },
  };
  assert.deepEqual(resolveReleaseResume(input).verificationRisks, risks);
  admission.identity.verificationRisks = { ...risks, cliUpgrade: 'false' };
  assert.throws(() => resolveReleaseResume(input), /verification risk cliUpgrade must be boolean/);
  delete admission.identity.verificationRisks;
  assert.deepEqual(resolveReleaseResume(input).verificationRisks,
    { cliUpgrade: true, sessionContinuity: true, relayUpgrade: true });
});

test('combined release resume reuses only exact-source, channel-scoped successful mobile and OTA flows', () => {
  const workflowPath = '.github/workflows/release-preview-and-production.yml';
  const surfaces = [previewCliCandidate(), ...standardOptionalSurfaces(true)];
  surfaces.find((surface) => surface.id === 'deploy_ui').identity.expoAction = 'full';
  const prefix = 'Publish preview channel / deploy_ui / ';
  const flows = [
    ['promote', ['Publish Android OTA from validated bytes', 'Publish iOS OTA from validated bytes']],
    ['Mobile native (local runner) / Build (ios)', ['EAS build (pipeline)']],
    ['Mobile native (local runner) / Build (android)', ['EAS build (pipeline)']],
    ['Mobile APK release (local runner) / Sign and publish Android APK', ['Sign and publish APK with trusted control']],
  ];
  const jobs = flows.map(([name, steps], index) => ({
    id: 2000 + index, run_id: RUN_ID, head_sha: SOURCE_SHA,
    name: `${prefix}${name}`, status: 'completed', conclusion: 'success',
    steps: steps.map((name) => ({ name, status: 'completed', conclusion: 'success' })),
  }));
  const input = {
    originRun: originRun({ path: workflowPath }), artifacts: [statusArtifact()], downloadedDigest: DIGEST,
    status: status({ channel: 'preview', operationId: 'current-release', surfaces }),
    expected: { repository: REPOSITORY, workflowPath, channel: 'preview', sourceSha: SOURCE_SHA, operationId: 'current-release' },
    jobs: [{ jobs: jobs.slice(0, 2) }, { jobs: jobs.slice(2) }],
  };
  const complete = { ota: true, nativeIos: true, nativeAndroid: true, apk: true };
  const incomplete = { ota: false, nativeIos: false, nativeAndroid: false, apk: false };
  assert.deepEqual(resolveReleaseResume(input).uiCompleted, complete);
  const parallelJobs = jobs.map((job) => ({ ...job, name: job.name
    .replace('deploy_ui / Mobile native (local runner) / ', 'Publish native store builds / ')
    .replace('deploy_ui / Mobile APK release (local runner) / ', 'Publish native APK / ') }));
  assert.deepEqual(resolveReleaseResume({ ...input, jobs: parallelJobs }).uiCompleted, complete);
  for (const combinedJobs of [jobs, parallelJobs]) {
    const combined = combinedJobs.map((job, index) => index === 3 ? { ...job, name: job.name
      .replace('Mobile APK release (local runner)', 'Mobile native (local runner)')
      .replace('Publish native APK', 'Publish native store builds') } : job);
    assert.deepEqual(resolveReleaseResume({ ...input, jobs: combined }).uiCompleted, complete);
    const failedSigner = combined.map((job, index) => index === 3 ? { ...job, conclusion: 'failure' } : job);
    assert.equal(resolveReleaseResume({ ...input, jobs: failedSigner }).uiCompleted.apk, false);
  }

  assert.equal(resolveReleaseResume(input).resumeInputs.deployUi.expoAction, 'full', 'reuse does not reduce the approved release intent');
  assert.deepEqual(resolveReleaseResume({ ...input, jobs: undefined }).uiCompleted, incomplete);
  for (const patch of [
    { conclusion: 'failure' }, { conclusion: 'skipped' }, { status: 'in_progress' },
    { run_id: RUN_ID + 1 }, { head_sha: 'c'.repeat(40) },
    { name: 'Publish production channel / deploy_ui / promote' },
    { steps: jobs[0].steps.map((step) => ({ ...step, conclusion: 'skipped' })) },
    { steps: [...jobs[0].steps, jobs[0].steps[0]] },
  ]) {
    assert.deepEqual(resolveReleaseResume({ ...input, jobs: [{ ...jobs[0], ...patch }, ...jobs.slice(1)] }).uiCompleted,
      { ...complete, ota: false }, 'unproven OTA completion must not suppress publishing');
  }
  assert.deepEqual(resolveReleaseResume({ ...input, jobs: [...jobs, jobs[0]] }).uiCompleted, { ...complete, ota: false }, 'duplicate job evidence is ambiguous');
  assert.deepEqual(resolveReleaseResume({ ...input, jobs: jobs.filter((job) => !job.name.endsWith('Build (ios)')) }).uiCompleted,
    { ...complete, nativeIos: false }, 'a missing native platform remains scheduled');
  assert.deepEqual(resolveReleaseResume({ ...input, expected: { ...input.expected, sourceSha: '' } }).uiCompleted, incomplete);
  assert.deepEqual(resolveReleaseResume({ ...input, originRun: originRun({ path: workflowPath, head_sha: 'c'.repeat(40) }),
    artifacts: [statusArtifact({ workflow_run: { id: RUN_ID, head_sha: 'c'.repeat(40) } })] }).uiCompleted, incomplete,
  'control head alone cannot prove a different candidate checkout');
  for (const workflowPath of ['.github/workflows/release-preview-and-production.yml', '.github/workflows/release.yml']) {
    const workflowSha = 'c'.repeat(40);
    const prefix = workflowPath.endsWith('release-preview-and-production.yml') ? 'Publish preview channel / deploy_ui / ' : 'deploy_ui / ';
    const pinnedInput = {
      ...input,
      originRun: originRun({ path: workflowPath, head_sha: workflowSha }),
      artifacts: [statusArtifact({ workflow_run: { id: RUN_ID, head_sha: workflowSha } })],
      expected: { ...input.expected, workflowPath },
      jobs: jobs.map((job, index) => ({ ...job, head_sha: workflowSha, name: `${prefix}${flows[index][0]}` })),
    };
    assert.deepEqual(resolveReleaseResume(pinnedInput).uiCompleted, complete,
      'candidate-bound status and successful origin steps retain native completion under a different control SHA');
    assert.throws(() => resolveReleaseResume({ ...pinnedInput, expected: { ...pinnedInput.expected, sourceSha: workflowSha } }), /authorized source SHA/);
    for (const patch of [
      { run_id: RUN_ID + 1 }, { head_sha: SOURCE_SHA },
      { steps: [{ name: 'EAS build (pipeline)', status: 'completed', conclusion: 'skipped' }] },
    ]) {
      assert.deepEqual(resolveReleaseResume({ ...pinnedInput, jobs: pinnedInput.jobs.map((job, index) => index === 1 ? { ...job, ...patch } : job) }).uiCompleted,
        { ...complete, nativeIos: false }, 'different control must still require exact-origin successful native steps');
    }
  }
});

test('resume artifact download preserves binary bytes and fails on digest mismatch or failed GitHub download', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'resume-download-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const bytes = Buffer.from([0x50, 0x4b, 0, 0xff, 0x80, 1]);
  const archivePath = path.join(root, 'artifact.zip');
  // GitHub's process boundary is faked; the downloader and digest policy remain real.
  fs.writeFileSync(path.join(root, 'gh'), `#!/usr/bin/env node\nprocess.stdout.write(Buffer.from(${JSON.stringify([...bytes])}));process.exitCode=Number(process.env.FAKE_GH_EXIT || 0);\n`, { mode: 0o755 });
  const download = (digest, exit = '0') => downloadReleaseResumeArtifact({
    repository: REPOSITORY, artifactId: 1234, digest, archivePath,
    capture(command, args, options) {
      assert.equal(command, 'gh');
      return execFileSync(path.join(root, 'gh'), args, { ...options, env: { ...process.env, FAKE_GH_EXIT: exit } });
    },
  });
  const digest = `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
  await download(digest);
  assert.deepEqual(fs.readFileSync(archivePath), bytes);
  await assert.rejects(download(DIGEST), /digest.*match/);
  await assert.rejects(download(digest, '1'));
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
  await download(digest);
  assert.deepEqual(fs.readFileSync(archivePath), bytes, 'retry replaces all partial archive bytes');
});

test('resume without built candidates starts fresh for the same prepared operation', () => {
  const operationId = 'rel_fresh_resume37';
  const input = {
    originRun: originRun({ path: '.github/workflows/release.yml' }),
    artifacts: [statusArtifact()], downloadedDigest: DIGEST,
    status: status({ channel: 'preview', operationId,
      run: { ...status().run, name: `RELEASE ${operationId}` },
      surfaces: [previewCliCandidate(), ...standardOptionalSurfaces(true)] }),
    expected: { repository: REPOSITORY, workflowPath: '.github/workflows/release.yml',
      channel: 'preview', sourceSha: SOURCE_SHA, operationId },
  };
  assert.equal(resolveReleaseResume(input).versions.cli, previewCliCandidate().identity.version);
  input.status.surfaces[0] = { id: 'cli-immutable-candidate', requested: true, state: 'failed', result: 'failed' };
  const resumed = resolveReleaseResume(input);
  assert.equal(resumed.sourceSha, SOURCE_SHA);
  assert.deepEqual(resumed.versions, { cli: '', stack: '', server: '', 'ui-web': '' });
  assert.equal(resumed.requested.deployUi, true);
  assert.equal(resumed.resumeInputs.deployUi.deployWeb, true);
  assert.equal(resumed.completed.deployUi, false);
  assert.equal(resumed.completed.npm, false);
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
    workflowPath: expected.workflowPath,
    statusArtifactName: 'happier-release-status',
  });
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
    uiCompleted: { ota: false, nativeIos: false, nativeAndroid: false, apk: false },
    // No reusable desktop bytes: no inherited run number, so rebuilt candidates carry the new run's own number
    // and a later resume from that run binds the number they actually contain (2026-11-26, preview .229 vs .230).
    desktop: { artifacts: {} },
    versions: {
      cli: '0.2.10-dev.73',
      stack: '',
      server: '',
      'ui-web': '',
    },
    requested: {
      deployDocs: false,
      deployServer: false,
      deployUi: false,
      deployWebsite: false,
      docker: false,
      npm: false,
      uiMobile: false,
      uiDesktop: false,
    },
    completed: {
      cliRolling: false,
      deployDocs: false,
      deployServer: false,
      deployUi: false,
      deployWebsite: false,
      docker: false,
      serverRolling: false,
      stackRolling: false,
      npm: false,
      uiWebRolling: false,
      uiMobile: false,
      uiDesktop: false,
    },
  });
});

test('nightly desktop resume admits exact unsigned artifacts independently of missing or expired siblings', () => {
  const workflowSha = 'c'.repeat(40);
  const desktopArtifact = (platform, id, overrides = {}) => statusArtifact({
    id, name: `tauri-candidate-${platform}`, workflow_run: { id: RUN_ID, head_sha: workflowSha }, ...overrides,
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
  const desktopStatus = (candidateOriginRunId) => status({ surfaces: [...status().surfaces,
    { id: 'ui_desktop', requested: true, state: 'failed', result: 'failed', identity: { sourceSha: SOURCE_SHA, verified: false, candidateOriginRunId } }] });
  assert.deepEqual(resolveReleaseResume({ ...input, status: desktopStatus(RUN_ID) }).desktop, resolveReleaseResume(input).desktop);
  assert.throws(() => resolveReleaseResume({ ...input, status: desktopStatus(RUN_ID - 1) }), new RegExp(`original desktop candidate run ${RUN_ID - 1}`));
  assert.throws(() => resolveReleaseResume({ ...input, status: desktopStatus('337\\nother=true') }), /origin run ID/);
  assert.deepEqual(resolveReleaseResume({ ...input, artifacts: [input.artifacts[0],
    desktopArtifact('darwin-aarch64', 101), desktopArtifact('linux-x86_64', 103, { expired: true })] }).desktop,
  { runNumber: 337, artifacts: { 'darwin-aarch64': { id: 101, digest: DIGEST } } });

  for (const artifacts of [
    [desktopArtifact('linux-x86_64', 103), desktopArtifact('linux-x86_64', 105)],
    [desktopArtifact('unknown', 103)],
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

test('nightly desktop resume selects channel-scoped artifacts and retains unambiguous legacy single-channel recovery', () => {
  const input = {
    originRun: originRun(), downloadedDigest: DIGEST, status: status(), expected,
    artifacts: [statusArtifact(),
      statusArtifact({ id: 101, name: 'tauri-candidate-dev-linux-x86_64' }),
      statusArtifact({ id: 102, name: 'tauri-candidate-preview-linux-x86_64' }),
      statusArtifact({ id: 103, name: 'tauri-candidate-production-linux-x86_64' })],
  };
  assert.deepEqual(resolveReleaseResume(input).desktop.artifacts, { 'linux-x86_64': { id: 101, digest: DIGEST } });
  assert.deepEqual(resolveReleaseResume({ ...input, artifacts: [input.artifacts[0], ...input.artifacts.slice(2)] }).desktop.artifacts, {});
  const legacy = statusArtifact({ id: 104, name: 'tauri-candidate-linux-x86_64' });
  assert.deepEqual(resolveReleaseResume({ ...input, artifacts: [input.artifacts[0], legacy] }).desktop.artifacts,
    { 'linux-x86_64': { id: 104, digest: DIGEST } });
  assert.throws(() => resolveReleaseResume({ ...input, artifacts: [...input.artifacts, legacy] }), /duplicate desktop/);
  assert.throws(() => resolveReleaseResume({ ...input, artifacts: [input.artifacts[0], input.artifacts[1], input.artifacts[1]] }), /duplicate desktop/);
});

test('standard and combined release recovery admit only exact channel finalized desktop artifacts for the requested desktop intent', () => {
  for (const workflowPath of ['.github/workflows/release.yml', '.github/workflows/release-preview-and-production.yml']) {
    const optional = standardOptionalSurfaces(true);
    optional.find((surface) => surface.id === 'deploy_ui').identity.desktopMode = 'build_and_publish';
    const input = {
      originRun: originRun({ path: workflowPath }), downloadedDigest: DIGEST,
      expected: { repository: REPOSITORY, workflowPath, channel: 'preview', sourceSha: SOURCE_SHA, operationId: 'operation-37' },
      status: status({ channel: 'preview', operationId: 'operation-37', surfaces: [previewCliCandidate(), ...optional] }),
      artifacts: [statusArtifact(),
        statusArtifact({ id: 101, name: 'tauri-updates-preview-linux-x86_64' }),
        statusArtifact({ id: 102, name: 'tauri-updates-production-linux-x86_64' }),
        statusArtifact({ id: 103, name: 'tauri-updates-preview-darwin-aarch64', expired: true }),
        statusArtifact({ id: 104, name: 'tauri-candidate-preview-windows-x86_64' })],
    };
    const desktop = resolveReleaseResume(input).desktop;
    assert.deepEqual(desktop, { runNumber: 337,
      artifacts: { 'windows-x86_64': { id: 104, digest: DIGEST } },
      finalizedArtifacts: { 'linux-x86_64': { id: 101, digest: DIGEST } } });
    for (const extra of [
      statusArtifact({ id: 105, name: 'tauri-updates-preview-linux-x86_64' }),
      statusArtifact({ id: 105, name: 'tauri-updates-preview-unknown' }),
      statusArtifact({ id: 105, name: 'tauri-updates-preview-darwin-x86_64', workflow_run: { id: RUN_ID + 1, head_sha: SOURCE_SHA } }),
      statusArtifact({ id: 105, name: 'tauri-updates-preview-darwin-x86_64', digest: 'invalid' }),
      statusArtifact({ id: 105, name: 'tauri-updates-linux-x86_64' }),
    ]) assert.throws(() => resolveReleaseResume({ ...input, artifacts: [...input.artifacts, extra] }), /desktop|artifact/);
    assert.throws(() => resolveReleaseResume({ ...input, expected: { ...input.expected, operationId: 'other' } }), /operation/);
    assert.throws(() => resolveReleaseResume({ ...input, expected: { ...input.expected, sourceSha: 'c'.repeat(40) } }), /source SHA/);
    const noDesktopStatus = { ...input.status, surfaces: input.status.surfaces.map((surface) => surface.id === 'deploy_ui'
      ? { ...surface, identity: { ...surface.identity, desktopMode: 'none' } } : surface) };
    assert.equal(resolveReleaseResume({ ...input, status: noDesktopStatus }).desktop, undefined);
  }
});

test('release resume preserves originally requested optional publication surfaces', () => {
  const releaseExpected = {
    repository: REPOSITORY,
    workflowPath: '.github/workflows/release.yml',
    channel: 'preview',
  };
  const releaseRun = originRun({ path: '.github/workflows/release.yml' });
  const releaseStatus = status({
    channel: 'preview',
    surfaces: [
      previewCliCandidate(),
      ...standardOptionalSurfaces(true),
    ],
  });

  assert.deepEqual(resolveReleaseResume({
    originRun: releaseRun,
    artifacts: [statusArtifact()],
    downloadedDigest: DIGEST,
    status: releaseStatus,
    expected: releaseExpected,
  }).requested, {
    deployDocs: true,
    deployServer: true,
    deployUi: true,
    deployWebsite: true,
    docker: true,
    npm: true,
  });
});

test('release resume preserves exact completed downstream publications without rerunning siblings', () => {
  const optionalSurfaces = standardOptionalSurfaces(true).map((surface) => ({
    ...surface,
    state: 'published',
    result: 'accepted',
    identity: {
      sourceSha: SOURCE_SHA,
      verified: false,
      ...(surface.identity ?? {}),
    },
  }));
  const resolved = resolveReleaseResume({
    originRun: originRun({ path: '.github/workflows/release.yml' }),
    artifacts: [statusArtifact()],
    downloadedDigest: DIGEST,
    status: status({
      channel: 'preview',
      surfaces: [previewCliCandidate(), ...optionalSurfaces],
    }),
    expected: {
      repository: REPOSITORY,
      workflowPath: '.github/workflows/release.yml',
      channel: 'preview',
    },
  });

  assert.deepEqual(resolved.completed, {
    cliRolling: false,
    deployDocs: true,
    deployServer: true,
    deployUi: true,
    deployWebsite: true,
    docker: true,
    serverRolling: false,
    stackRolling: false,
    npm: true,
    uiWebRolling: false,
  });
});

test('release resume preserves exact verified rolling projections without mutating them again', () => {
  const rollingSurfaces = [
    ['cli_rolling_release', 'cliRolling'],
    ['hstack_rolling_release', 'stackRolling'],
    ['server_rolling_release', 'serverRolling'],
    ['ui_web_rolling_release', 'uiWebRolling'],
  ].map(([id]) => ({
    id,
    requested: true,
    required: true,
    evidence: 'verified',
    state: 'complete',
    result: 'success',
    identity: { sourceSha: SOURCE_SHA, verified: true },
  }));
  const resolved = resolveReleaseResume({
    originRun: originRun({ path: '.github/workflows/release.yml' }),
    artifacts: [statusArtifact()],
    downloadedDigest: DIGEST,
    status: status({
      channel: 'preview',
      surfaces: [previewCliCandidate(), ...rollingSurfaces, ...standardOptionalSurfaces(false)],
    }),
    expected: {
      repository: REPOSITORY,
      workflowPath: '.github/workflows/release.yml',
      channel: 'preview',
    },
  });

  assert.equal(resolved.completed.cliRolling, true);
  assert.equal(resolved.completed.stackRolling, true);
  assert.equal(resolved.completed.serverRolling, true);
  assert.equal(resolved.completed.uiWebRolling, true);
});

test('release resume rejects rolling completion evidence without exact verified source identity', () => {
  const invalidRolling = {
    id: 'cli_rolling_release',
    requested: true,
    required: true,
    evidence: 'verified',
    state: 'complete',
    result: 'success',
    identity: { sourceSha: 'f'.repeat(40), verified: true },
  };
  assert.throws(() => resolveReleaseResume({
    originRun: originRun({ path: '.github/workflows/release.yml' }),
    artifacts: [statusArtifact()],
    downloadedDigest: DIGEST,
    status: status({
      channel: 'preview',
      surfaces: [previewCliCandidate(), invalidRolling, ...standardOptionalSurfaces(false)],
    }),
    expected: {
      repository: REPOSITORY,
      workflowPath: '.github/workflows/release.yml',
      channel: 'preview',
    },
  }), /cli_rolling_release source SHA/);
});

test('release resume rejects completed downstream evidence bound to another source', () => {
  const optionalSurfaces = standardOptionalSurfaces(false);
  optionalSurfaces[0] = {
    id: 'deploy_ui',
    requested: true,
    required: false,
    evidence: 'accepted',
    state: 'published',
    result: 'accepted',
    identity: {
      sourceSha: 'f'.repeat(40),
      verified: false,
      deployWeb: true,
      expoAction: 'none',
      desktopMode: 'none',
    },
  };

  assert.throws(() => resolveReleaseResume({
    originRun: originRun({ path: '.github/workflows/release.yml' }),
    artifacts: [statusArtifact()],
    downloadedDigest: DIGEST,
    status: status({ channel: 'preview', surfaces: [previewCliCandidate(), ...optionalSurfaces] }),
    expected: {
      repository: REPOSITORY,
      workflowPath: '.github/workflows/release.yml',
      channel: 'preview',
    },
  }), /deploy_ui source SHA/);
});

test('release resume preserves an explicitly requested UI no-op publication intent', () => {
  const releaseExpected = {
    repository: REPOSITORY,
    workflowPath: '.github/workflows/release.yml',
    channel: 'preview',
  };
  const optionalSurfaces = standardOptionalSurfaces(false);
  const deployUiIndex = optionalSurfaces.findIndex((surface) => surface.id === 'deploy_ui');
  optionalSurfaces[deployUiIndex] = {
    id: 'deploy_ui',
    requested: true,
    required: false,
    evidence: 'accepted',
    state: 'partial',
    result: 'skipped',
    identity: {
      sourceSha: SOURCE_SHA,
      verified: false,
      deployWeb: false,
      expoAction: 'none',
      desktopMode: 'none',
    },
  };

  const resolved = resolveReleaseResume({
    originRun: originRun({ path: '.github/workflows/release.yml' }),
    artifacts: [statusArtifact()],
    downloadedDigest: DIGEST,
    status: status({
      channel: 'preview',
      surfaces: [previewCliCandidate(), ...optionalSurfaces],
    }),
    expected: releaseExpected,
  });

  assert.equal(resolved.requested.deployUi, true);
  assert.deepEqual(resolved.resumeInputs.deployUi, {
    deployWeb: false,
    expoAction: 'none',
    desktopMode: 'none',
  });
});

for (const workflowPath of ['.github/workflows/release.yml', '.github/workflows/release-preview-and-production.yml']) {
test(`${workflowPath} resume preserves full UI publication intent for exact recovery`, () => {
  const optionalSurfaces = standardOptionalSurfaces(false);
  const deployUiIndex = optionalSurfaces.findIndex((surface) => surface.id === 'deploy_ui');
  optionalSurfaces[deployUiIndex] = {
    id: 'deploy_ui',
    requested: true,
    required: true,
    evidence: 'accepted',
    state: 'failed',
    result: 'failed',
    identity: {
      sourceSha: SOURCE_SHA,
      verified: false,
      deployWeb: true,
      expoAction: 'full',
      desktopMode: 'build_and_publish',
    },
  };

  const resolved = resolveReleaseResume({
    originRun: originRun({ path: workflowPath }),
    artifacts: [statusArtifact()],
    downloadedDigest: DIGEST,
    status: status({
      channel: 'production',
      surfaces: [{
        ...previewCliCandidate(),
        identity: { ...previewCliCandidate().identity, version: '0.2.11' },
      }, ...optionalSurfaces],
    }),
    expected: {
      repository: REPOSITORY,
      workflowPath,
      channel: 'production',
    },
  });

  assert.deepEqual(resolved.resumeInputs.deployUi, {
    deployWeb: true,
    expoAction: 'full',
    desktopMode: 'build_and_publish',
  });
});
}

test('release resume fails closed when the origin status omits optional request intent', () => {
  assert.throws(() => resolveReleaseResume({
    originRun: originRun({ path: '.github/workflows/release.yml' }),
    artifacts: [statusArtifact()],
    downloadedDigest: DIGEST,
    status: status({
      channel: 'preview',
      surfaces: [previewCliCandidate()],
    }),
    expected: {
      repository: REPOSITORY,
      workflowPath: '.github/workflows/release.yml',
      channel: 'preview',
    },
  }), /missing requested surface/);
});

test('resume rejects a status that cannot skip any completed candidate work', () => {
  assert.throws(() => resolveReleaseResume({
    originRun: originRun(),
    artifacts: [statusArtifact()],
    downloadedDigest: DIGEST,
    status: status({ surfaces: [] }),
    expected,
  }), /no verified immutable candidates/);
});

test('resume fails closed for workflow, source, artifact, channel, or duplicate-product drift', () => {
  assert.throws(() => inspectReleaseResumeOrigin({
    originRun: originRun({ path: '.github/workflows/release.yml' }),
    artifacts: [statusArtifact()],
    expected,
  }), /workflow path/);

  assert.throws(() => inspectReleaseResumeOrigin({
    originRun: originRun({ head_branch: 'feature/untrusted-control' }),
    artifacts: [statusArtifact()],
    expected,
  }), /control branch/);

  assert.throws(() => inspectReleaseResumeOrigin({
    originRun: originRun({ event: 'pull_request' }),
    artifacts: [statusArtifact()],
    expected,
  }), /event/);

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
    surfaces: [previewCliCandidate(), ...standardOptionalSurfaces(false)],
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

  assert.throws(() => resolveReleaseResume({
    originRun: releaseRun,
    artifacts: [releaseArtifact],
    downloadedDigest: DIGEST,
    status: releaseStatus,
    expected: { ...releaseExpected, operationId: '' },
  }), /operation/, 'an emergency manual resume must not silently adopt a conductor-owned run');
});


test('canonical combined resume selects its channel status while accepting the historical combined origin', () => {
  for (const channel of ['preview', 'production']) {
    const inspected = inspectReleaseResumeOrigin({
      originRun: originRun({ path: '.github/workflows/release.yml' }),
      artifacts: [statusArtifact({ name: 'happier-release-status-preview' }), statusArtifact({ id: 5678, name: 'happier-release-status-production' })],
      expected: { repository: REPOSITORY, workflowPath: '.github/workflows/release.yml', channel },
    });
    assert.equal(inspected.artifactId, channel === 'preview' ? statusArtifact().id : 5678);
  }
  assert.equal(inspectReleaseResumeOrigin({
    originRun: originRun({ path: '.github/workflows/release-preview-and-production.yml' }),
    artifacts: [statusArtifact(), statusArtifact({ id: 5678, name: 'happier-release-status-preview' })],
    expected: { repository: REPOSITORY, workflowPath: '.github/workflows/release.yml', channel: 'preview' },
  }).artifactId, 5678);
});

test('canonical combined resume binds successful OTA evidence to the selected channel prefix', () => {
  const surfaces = [previewCliCandidate(), ...standardOptionalSurfaces(true)];
  surfaces.find(surface => surface.id === 'deploy_ui').identity.expoAction = 'ota';
  const input = {
    originRun: originRun({ path: '.github/workflows/release.yml' }),
    artifacts: [statusArtifact({ name: 'happier-release-status-preview' })], downloadedDigest: DIGEST,
    status: status({ channel: 'preview', operationId: 'current-release', surfaces }),
    expected: { repository: REPOSITORY, workflowPath: '.github/workflows/release.yml', channel: 'preview', sourceSha: SOURCE_SHA, operationId: 'current-release' },
    jobs: [{ id: 2000, run_id: RUN_ID, head_sha: SOURCE_SHA, name: 'Release preview channel / deploy_ui / promote', status: 'completed', conclusion: 'success',
      steps: ['Publish Android OTA from validated bytes', 'Publish iOS OTA from validated bytes'].map(name => ({ name, status: 'completed', conclusion: 'success' })) }],
  };
  assert.equal(resolveReleaseResume(input).uiCompleted.ota, true);
  assert.equal(resolveReleaseResume({ ...input, jobs: [{ ...input.jobs[0], name: 'Release production channel / deploy_ui / promote' }] }).uiCompleted.ota, false);
});

test('single-channel matrix resume accepts its channel job name and retains historical origins', () => {
  const surfaces = [previewCliCandidate(), ...standardOptionalSurfaces(true)];
  surfaces.find(surface => surface.id === 'deploy_ui').identity.expoAction = 'ota';
  const input = {
    originRun: originRun({ path: '.github/workflows/release.yml' }),
    artifacts: [statusArtifact()], downloadedDigest: DIGEST,
    status: status({ channel: 'preview', operationId: 'current-release', surfaces }),
    expected: { repository: REPOSITORY, workflowPath: '.github/workflows/release.yml', channel: 'preview', sourceSha: SOURCE_SHA, operationId: 'current-release' },
    jobs: [{ id: 2000, run_id: RUN_ID, head_sha: SOURCE_SHA, name: 'Release preview channel / deploy_ui / promote', status: 'completed', conclusion: 'success',
      steps: ['Publish Android OTA from validated bytes', 'Publish iOS OTA from validated bytes'].map(name => ({ name, status: 'completed', conclusion: 'success' })) }],
  };
  for (const prefix of ['Release preview channel', 'Release single channel', '']) {
    const name = `${prefix ? `${prefix} / ` : ''}deploy_ui / promote`;
    assert.equal(resolveReleaseResume({ ...input, jobs: [{ ...input.jobs[0], name }] }).uiCompleted.ota, true, name);
  }
  assert.equal(resolveReleaseResume({ ...input, jobs: [{ ...input.jobs[0], name: 'Release production channel / deploy_ui / promote' }] }).uiCompleted.ota, false);
});

test('published partial candidates bind their version without completing rolling verification', () => {
  for (const product of ['cli', 'stack', 'server', 'ui-web']) {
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
  }
});

test('legacy published partial candidate recovers only a unique public release tagged at its source', () => {
  const candidate = { id: 'server-immutable-candidate', requested: true, state: 'partial', result: 'success',
    identity: { sourceSha: SOURCE_SHA, verified: false } };
  const input = { originRun: originRun(), artifacts: [statusArtifact()], downloadedDigest: DIGEST,
    status: status({ surfaces: [status().surfaces[0], candidate] }), expected,
    publishedReleases: [{ tag_name: 'server-v0.2.21-dev.1', draft: false }],
    tagRefs: [{ ref: 'refs/tags/server-v0.2.21-dev.1', object: { type: 'commit', sha: SOURCE_SHA } }],
  };
  assert.equal(resolveReleaseResume(input).versions.server, '0.2.21-dev.1');
  for (const change of [
    { publishedReleases: [] },
    { publishedReleases: [{ ...input.publishedReleases[0], draft: true }] },
    { tagRefs: [{ ...input.tagRefs[0], object: { type: 'commit', sha: 'c'.repeat(40) } }] },
    { publishedReleases: [...input.publishedReleases, { tag_name: 'server-v0.2.21-dev.2', draft: false }],
      tagRefs: [...input.tagRefs, { ref: 'refs/tags/server-v0.2.21-dev.2', object: { type: 'commit', sha: SOURCE_SHA } }] },
  ]) assert.throws(() => resolveReleaseResume({ ...input, ...change }), /unique published server candidate/);
  assert.throws(() => resolveReleaseResume({ ...input, status: status({ surfaces: [
    { ...candidate, identity: { ...candidate.identity, sourceSha: 'c'.repeat(40) } },
  ] }) }), /source SHA/);
});

test('F4 local operation resumes an in-progress hosted node by exact run without rebuilding a published CLI candidate', () => {
  const operationId = 'rel_local_fixture';
  const published = { id: 'cli:publish', result: 'success', state: 'published', identity: { version: '0.2.21-dev.4' } };
  const pending = { id: 'npm:publish', result: 'pending', state: 'partial',
    identity: { hostedRun: { id: RUN_ID, url: `https://github.com/${REPOSITORY}/actions/runs/${RUN_ID}` } } };
  const status = {
    schemaVersion: 1, kind: 'happier.release-status.v1', channel: 'dev', sourceSha: SOURCE_SHA, operationId,
    run: { origin: 'local', name: operationId, controlSha: SOURCE_SHA, ciRunId: '23' },
    surfaces: [published, pending],
  };
  const { completed, hostedRuns } = resolveReleaseResume({
    operationOrigin: true, status, expected: { operationId, sourceSha: SOURCE_SHA, channel: 'dev', repository: REPOSITORY },
  });
  assert.equal(completed['cli:publish'].version, published.identity.version);
  assert.deepEqual(hostedRuns['npm:publish'], pending.identity.hostedRun);
  assert.throws(() => resolveReleaseResume({ operationOrigin: true, status,
    expected: { operationId, channel: 'dev', repository: 'another/repository' } }), /run URL/u);
});

test('a failed-job rerun reads the current run checkpoint while it is in progress', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rerun-checkpoint-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const run = originRun({ path: '.github/workflows/release.yml', status: 'in_progress', run_attempt: 2 });
  const checkpoint = {
    ...status(), run: { id: run.id, url: run.html_url, controlSha: run.head_sha, ciRunId: '23' },
  };
  fs.writeFileSync(path.join(root, 'release-status.json'), JSON.stringify(checkpoint));
  const zipped = spawnSync('zip', ['-q', '-', 'release-status.json'], { cwd: root });
  assert.equal(zipped.status, 0, zipped.stderr.toString());
  const artifact = statusArtifact({
    name: 'cli-release-operation-production',
    digest: `sha256:${createHash('sha256').update(zipped.stdout).digest('hex')}`,
  });
  const capture = (command, args, options) => {
    if (command === 'unzip') return spawnSync(command, args, options).stdout;
    if (args[1].endsWith('/zip')) return fs.writeFileSync(options.stdio[1], zipped.stdout);
    return JSON.stringify(args[1].includes('/artifacts?') ? { artifacts: [artifact] } : run);
  };
  const origin = { repository: REPOSITORY, channel: 'production', runId: RUN_ID, capture };
  await assert.rejects(readHostedReleaseOperationStatus(origin), /origin run must be completed/);
  await assert.rejects(readHostedReleaseOperationStatus({ ...origin, rerun: { id: RUN_ID, attempt: 3 } }), /origin run must be completed/);
  await assert.rejects(readHostedReleaseOperationStatus({ ...origin, rerun: { id: RUN_ID + 1, attempt: 2 } }), /origin run must be completed/);
  assert.deepEqual(await readHostedReleaseOperationStatus({ ...origin, rerun: { id: RUN_ID, attempt: 2 } }), checkpoint);
});

function serveHostedOrigin(t, run, artifactName, checkpoint, jobs = [], includeAggregate = false) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'release-origin-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, 'release-status.json'), JSON.stringify(checkpoint));
  const zipped = spawnSync('zip', ['-q', '-', 'release-status.json'], { cwd: root });
  assert.equal(zipped.status, 0, zipped.stderr.toString());
  const artifact = statusArtifact({
    name: artifactName, digest: `sha256:${createHash('sha256').update(zipped.stdout).digest('hex')}`,
  });
  return (command, args, options) => {
    if (command === 'unzip') return spawnSync(command, args, options).stdout;
    if (args[1].endsWith('/zip')) return fs.writeFileSync(options.stdio[1], zipped.stdout);
    if (args[1].includes('/artifacts?')) return JSON.stringify([{ artifacts: [artifact, ...(includeAggregate
      ? [{ ...artifact, id: artifact.id + 1, name: 'happier-release-status' }] : [])] }]);
    if (args[1].includes('/jobs?')) return JSON.stringify([{ jobs }]);
    assert.ok(args[1].endsWith(`/runs/${RUN_ID}`), args.join(' '));
    return JSON.stringify(run);
  };
}

test('F4 an admission-only hmaint status restarts fresh after checking origin, source and operation', async (t) => {
  const run = originRun({ path: '.github/workflows/release.yml', conclusion: 'failure' });
  const operationId = 'rel_failed_hotfix';
  const operationDir = fs.mkdtempSync(path.join(os.tmpdir(), 'release-admission-resume-'));
  t.after(() => fs.rmSync(operationDir, { recursive: true, force: true }));
  await writeHostedReleaseStatus({ operationDir, env: {
    GITHUB_REPOSITORY: REPOSITORY, GITHUB_RUN_ID: String(run.id), GITHUB_EVENT_NAME: 'workflow_dispatch',
    INPUTS: JSON.stringify({ environment: 'production', authorized_promotion_source_sha: SOURCE_SHA,
      hmaint_operation_id: operationId, hmaint_attempt_id: 'attempt_1' }),
  } });
  const summary = JSON.parse(fs.readFileSync(path.join(operationDir, 'public', 'release-status.json'), 'utf8'));
  assert.equal(summary.terminal, 'failed');
  assert.deepEqual(summary.surfaces.map(({ id }) => id), ['source_ci_admission']);
  const request = { repository: REPOSITORY, channel: 'production', runId: RUN_ID, sourceSha: SOURCE_SHA, operationId };
  const capture = serveHostedOrigin(t, run, 'happier-release-status', summary);
  assert.deepEqual(await readHostedReleaseResume({ ...request, capture }), {});
  await assert.rejects(readHostedReleaseResume({ ...request, capture, sourceSha: 'b'.repeat(40) }), /source SHA/u);
  await assert.rejects(readHostedReleaseResume({ ...request, capture, operationId: 'rel_other_hotfix' }), /requested operation/u);
  await assert.rejects(readHostedReleaseResume({ ...request,
    capture: serveHostedOrigin(t, run, 'happier-release-status', { ...summary, run: { ...summary.run, id: run.id + 1 } }),
  }), /run identity/u);
});

test('F4 cancelled hosted origin resumes from the runner checkpoint and reattaches to the exact npm run', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'release-checkpoint-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const run = originRun({ path: '.github/workflows/release.yml', conclusion: 'cancelled' });
  const operationId = 'rel_hosted_cancelled';
  const version = '0.2.21';
  const request = {
    repository: REPOSITORY, environment: 'production', profile: 'hotfix', sourceSha: SOURCE_SHA,
    operationId, verificationRisks: { cliUpgrade: true }, versions: { cli: version }, bumpPlan: { publish_cli: true, publish_cli_binaries: true },
    run: { id: run.id, url: run.html_url, controlSha: SOURCE_SHA, ciRunId: '23', name: operationId },
  };
  const npmRun = { id: RUN_ID + 1, url: `https://github.com/${REPOSITORY}/actions/runs/${RUN_ID + 1}` };
  const result = () => ({ sourceSha: SOURCE_SHA, version });
  await assert.rejects(runRelease({
    mode: 'hosted', operationDir: root, admit: () => request,
    execute: async ({ id }) => { assert.equal(id, 'terminal:verify'); return result(); },
    async dispatch(nodes, { onRun }) {
      if (nodes[0].id === 'npm:publish') {
        onRun(npmRun);
        throw new Error('Coordinator lost its connection');
      }
      return Object.fromEntries(nodes.map(({ id }) => [id, result()]));
    },
  }), /lost its connection/);
  const checkpoint = JSON.parse(fs.readFileSync(path.join(root, 'release-status.json'), 'utf8'));
  const { graph, legacy } = await readHostedReleaseResume({
    repository: REPOSITORY, channel: 'production', runId: RUN_ID, sourceSha: SOURCE_SHA, operationId,
    capture: serveHostedOrigin(t, run, 'cli-release-operation-production', checkpoint),
  });
  assert.equal(legacy, undefined);
  const withAggregate = await readHostedReleaseResume({
    repository: REPOSITORY, channel: 'production', runId: RUN_ID, sourceSha: SOURCE_SHA, operationId,
    capture: serveHostedOrigin(t, run, 'cli-release-operation-production', checkpoint, [], true),
  });
  assert.deepEqual(withAggregate, { graph });
  assert.equal(projectPublicReleaseStatus(graph).terminal, 'partial');
  const resume = resolveReleaseResume({ operationOrigin: true, status: graph,
    expected: { repository: REPOSITORY, operationId, channel: 'production', sourceSha: SOURCE_SHA } });
  assert.deepEqual(resume.hostedRuns['npm:publish'], npmRun);
  assert.equal(resume.verificationRisks.cliUpgrade, true);
  assert.equal(resume.completed['cli:publish'].version, version);

  const observed = [];
  const completed = await runRelease({
    mode: 'hosted', operationDir: root, admit: () => ({ ...request, resumeNpmProducts: ['cli'] }),
    resume, inspectCandidate: result,
    inspectHostedRun: async () => ({ status: 'in_progress', conclusion: null }),
    async reattach(run, nodes) {
      assert.deepEqual(run, npmRun);
      assert.deepEqual(nodes.map(({ id }) => id), ['npm:publish']);
      observed.push('npm:publish');
      return { 'npm:publish': result() };
    },
    async dispatch(nodes) {
      for (const { id } of nodes) {
        assert.match(id, /^terminal:(main|latest|issues)$/u);
        observed.push(id);
      }
      return Object.fromEntries(nodes.map(({ id }) => [id, result()]));
    },
  });
  assert.deepEqual(observed, ['npm:publish', 'terminal:main', 'terminal:latest', 'terminal:issues']);
  assert.equal(completed.terminal, 'complete');
});

test('F4 a placement run that failed after checkpointing is dispatched under the resumed control', async (t) => {
  const nodeId = 'mobile:build-android';
  const operationId = 'rel_stale_placement';
  const controlSha = 'c'.repeat(40);
  const origin = originRun({ path: '.github/workflows/release.yml', conclusion: 'failure' });
  const hostedRun = (id) => ({ id, url: `https://github.com/${REPOSITORY}/actions/runs/${id}` });
  const stale = hostedRun(RUN_ID + 1);
  const replacement = hostedRun(RUN_ID + 2);
  const command = async (args) => {
    assert.deepEqual(args, ['api', `repos/${REPOSITORY}/actions/runs/${stale.id}`, '--include']);
    return 'HTTP/2 200 OK\r\n\r\n{"status":"completed","conclusion":"failure"}';
  };
  const expected = { repository: REPOSITORY, operationId, channel: 'dev', sourceSha: SOURCE_SHA };

  for (const mode of ['hosted', 'local']) {
    await t.test(mode, async (t) => {
      const operationDir = fs.mkdtempSync(path.join(os.tmpdir(), 'release-stale-placement-'));
      t.after(() => fs.rmSync(operationDir, { recursive: true, force: true }));
      const run = mode === 'hosted' ? { ...hostedRun(origin.id), name: operationId, controlSha: origin.head_sha, ciRunId: '23' } : undefined;
      const request = { ...expected, environment: expected.channel, run, ciRunId: '23', controlSha: origin.head_sha };
      const options = { mode, platform: 'darwin', env: {}, operationDir };
      await assert.rejects(runRelease({
        ...options, admit: () => request, admittedNodeIds: [nodeId],
        dispatch: async (nodes, { onRun }) => {
          assert.deepEqual(nodes.map(({ id }) => id), [nodeId]);
          onRun(stale);
          throw new Error('Coordinator lost its connection');
        },
      }), /lost its connection/u);
      const checkpoint = JSON.parse(fs.readFileSync(path.join(operationDir, 'release-status.json'), 'utf8'));
      const status = mode === 'hosted' ? (await readHostedReleaseResume({
        ...expected, runId: origin.id, capture: serveHostedOrigin(t, origin, 'cli-release-operation-dev', checkpoint),
      })).graph : checkpoint;
      const resume = resolveReleaseResume({ operationOrigin: true, status, expected });
      assert.equal(resume.observed[nodeId].result, 'pending');
      assert.deepEqual(resume.hostedRuns[nodeId], stale);

      const result = await runRelease({
        ...options, resume, admit: () => ({ ...request, controlSha, run: run && { ...run, ...hostedRun(RUN_ID + 3), controlSha } }),
        inspectHostedRun: (run) => readHostedRun(run, { repository: REPOSITORY, command }),
        reattach: (run) => awaitHostedRun(run, { repository: REPOSITORY, command }),
        dispatch: async (nodes, { admitted, onRun }) => {
          assert.deepEqual(nodes.map(({ id }) => id), [nodeId]);
          assert.equal(admitted.controlSha, controlSha);
          onRun(replacement);
          return { [nodeId]: { hostedRun: replacement, sourceSha: admitted.sourceSha } };
        },
      });
      assert.equal(result.terminal, 'complete');
      assert.equal(result.surfaces[0].result, 'success');
      assert.deepEqual(result.surfaces[0].identity.hostedRun, replacement);
    });
  }
});

test('a migration checkpoint without the release tail or historical aggregate names the refused origin', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'release-pre-tail-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const run = originRun({ path: '.github/workflows/release.yml', conclusion: 'cancelled' });
  const operationId = 'rel_missing_tail';
  // The cutover's predecessor coordinator planned only the explicitly admitted node set.
  const checkpoint = await runRelease({
    mode: 'hosted', operationDir: root, admittedNodeIds: ['cli:verify'],
    admit: () => ({ environment: 'production', profile: 'hotfix', sourceSha: SOURCE_SHA,
      operationId, run: { id: run.id, url: run.html_url, controlSha: SOURCE_SHA, ciRunId: '23', name: operationId } }),
    async dispatch(nodes) { return Object.fromEntries(nodes.map(({ id }) => [id, {}])); },
  });
  await assert.rejects(readHostedReleaseResume({
    repository: REPOSITORY, channel: 'production', runId: RUN_ID, sourceSha: SOURCE_SHA, operationId,
    capture: serveHostedOrigin(t, run, 'cli-release-operation-production', checkpoint),
  }), new RegExp(`origin run ${RUN_ID}.*tail`, 'u'));
});

test('F4 pre-graph hosted origin preserves the published candidate and honors historical native job evidence', async (t) => {
  const run = originRun({ path: '.github/workflows/release.yml' });
  const operationId = 'rel_legacy_production';
  const version = '0.2.21';
  const releaseStatus = status({ channel: 'production', operationId, surfaces: [
    { ...status().surfaces[0], id: 'server-immutable-candidate', identity: { verified: true, product: 'server', sourceSha: SOURCE_SHA, version } },
    { id: 'server_rolling_release', requested: true, required: true, evidence: 'verified',
      state: 'complete', result: 'success', identity: { sourceSha: SOURCE_SHA, verified: true } },
    ...standardOptionalSurfaces(false).filter(({ id }) => id !== 'deploy_ui'),
    { id: 'deploy_ui', requested: true, required: true, evidence: 'accepted',
      state: 'failed', result: 'failed', identity: { sourceSha: SOURCE_SHA, verified: false,
        expoAction: 'full', deployWeb: false, desktopMode: 'none' } },
  ] });
  const steps = ['Publish Android OTA from validated bytes', 'Publish iOS OTA from validated bytes']
    .map(name => ({ name, status: 'completed', conclusion: 'success' }));
  const jobs = [{ id: 2000, run_id: RUN_ID, head_sha: SOURCE_SHA, name: 'Release production channel / deploy_ui / promote',
    status: 'completed', conclusion: 'success', steps }, {
    id: 2001, run_id: RUN_ID, head_sha: SOURCE_SHA,
    name: 'Release production channel / Publish native store builds / Build (ios)', status: 'completed', conclusion: 'success',
    steps: [{ name: 'EAS build (pipeline)', status: 'completed', conclusion: 'success' }],
  }];
  const { legacy } = await readHostedReleaseResume({
    repository: REPOSITORY, channel: 'production', runId: RUN_ID, sourceSha: SOURCE_SHA, operationId,
    capture: serveHostedOrigin(t, run, 'happier-release-status-production', releaseStatus, jobs),
  });
  assert.equal(legacy.uiCompleted.ota, true);
  assert.equal(legacy.uiCompleted.nativeIos, true);
  assert.equal(legacy.versions.server, version);
  const dispatch = { deployTargets: [], uiExpoAction: 'none', desktopMode: 'none' };
  const resumed = applyLegacyResume({ environment: 'production', profile: 'hotfix', dispatch }, legacy);
  const ids = planGraph(resumed).map(({ id }) => id);
  assert.equal(resumed.sourceSha, SOURCE_SHA);
  assert.ok(ids.includes('server:verify'));
  assert.ok(ids.includes('mobile:build-apk'));
  for (const id of ['server:build', 'server:sign-darwin', 'server:publish', 'server:promote',
    'mobile:prepare-ota', 'mobile:publish-ota', 'mobile:submit-ios', 'deploy:ui']) assert.ok(!ids.includes(id), id);
});
