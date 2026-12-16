import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import * as resume from './resolve-release-resume.mjs';
import { summarizeReleaseStatus } from './summarize-release-status.mjs';
import { runRelease } from './release-runner.mjs';

const repository = 'happier-dev/happier';

function origin(id, platforms, { sourceSha = 'a'.repeat(40), jobSourceSha = 'c'.repeat(40), expoAction = 'full', corruptDigest = false, corruptStatusSource = false, failedPlatform = '' } = {}) {
  const run = { id, run_number: id, path: '.github/workflows/release.yml', event: 'workflow_dispatch', status: 'completed',
    conclusion: 'success', head_branch: 'dev', head_sha: jobSourceSha,
    html_url: `https://github.com/${repository}/actions/runs/${id}`, repository: { full_name: repository }, head_repository: { full_name: repository } };
  const operationId = `rel_native_source_${id}`;
  const status = summarizeReleaseStatus({
    operationId, run: { id, url: run.html_url, name: `RELEASE (${operationId})` }, channel: 'production', sourceSha,
    requestedSurfaces: ['deploy_docs', 'deploy_server', 'deploy_ui', 'deploy_website', 'docker', 'npm']
      .map((id) => ({ id, requested: id === 'deploy_ui', required: id === 'deploy_ui', evidence: 'accepted' })),
    surfaces: [{ id: 'deploy_ui', result: 'skipped', identity: { sourceSha, verified: false,
      expoAction, deployWeb: true, desktopMode: 'none' } }],
  });
  if (corruptStatusSource) status.surfaces.find(s => s.id === 'deploy_ui').identity.sourceSha = 'e'.repeat(40);
  const archive = Buffer.from(JSON.stringify(status));
  const digest = `sha256:${createHash('sha256').update(archive).digest('hex')}`;
  const artifacts = [{ id: id * 10, name: 'happier-release-status-production', expired: false,
    digest: corruptDigest ? `sha256:${'0'.repeat(64)}` : digest, workflow_run: { id, head_sha: jobSourceSha } },
    ...platforms.map((platform, index) => ({ id: id * 10 + index + 1, name: `ui-mobile-production-${platform}-production`,
      expired: false, digest, workflow_run: { id, head_sha: jobSourceSha } }))];
  const jobs = platforms.map((platform, index) => ({ id: id * 100 + index, run_id: id, head_sha: jobSourceSha,
    name: `Release production channel / deploy_ui / Mobile native (local runner) / Build (${platform})`, status: 'completed', conclusion: failedPlatform === platform ? 'failure' : 'success',
    steps: [{ name: 'EAS build (pipeline)', status: 'completed', conclusion: 'success' }] }));
  return { run, artifacts, jobs, archive, sourceSha };
}

// Only the OS subprocess boundary is substituted: real status projection, origin/digest admission,
// resume resolution, native-job matching, pagination and platform selection execute unchanged.
function github(pages) {
  const requests = [];
  const all = pages.flat();
  const capture = (command, args, options) => {
    const output = respond(command, args, options);
    // Node ends a child whose output passes maxBuffer, which defaults to 1 MiB.
    if (Buffer.byteLength(output) > (options.maxBuffer ?? 1024 * 1024)) throw new Error(`spawnSync ${command} ENOBUFS`);
    return output;
  };
  const respond = (command, args, options) => {
    requests.push([command, ...args]);
    if (command === 'unzip') return all.find(entry => entry.archive.equals(lastArchive)).archive.toString();
    assert.equal(command, 'gh');
    assert.equal(args[0], 'api');
    const endpoint = args[1];
    if (endpoint.includes('/actions/workflows/release.yml/runs?')) {
      const page = Number(new URL(`https://api.github.com/${endpoint}`).searchParams.get('page'));
      return JSON.stringify({ workflow_runs: (pages[page - 1] ?? []).map(entry => entry.run) });
    }
    const match = endpoint.match(/\/actions\/runs\/(\d+)\/(artifacts|jobs)/);
    if (match) {
      const entry = all.find(entry => entry.run.id === Number(match[1]));
      return JSON.stringify([{ [match[2]]: entry[match[2]] }]);
    }
    const zip = endpoint.match(/\/actions\/artifacts\/(\d+)\/zip$/);
    assert.ok(zip, endpoint);
    const entry = all.find(entry => entry.artifacts[0].id === Number(zip[1]));
    lastArchive = entry.archive;
    writeFileSync(options.stdio[1], lastArchive);
    return '';
  };
  let lastArchive;
  return { capture, requests };
}

test('latest production native sources paginate past OTA/APK-only runs and retain each platform latest source', async () => {
  const ota = origin(40, [], { expoAction: 'ota' });
  ota.artifacts.push({ ...ota.artifacts[0], id: 401, name: 'ui-mobile-production-android-production-apk' });
  const android = origin(30, ['android'], { sourceSha: 'b'.repeat(40) });
  const ios = origin(20, ['ios']);
  const boundary = github([[ota, android], [ios]]);
  assert.deepEqual(await resume.resolveLatestProductionNativeBuildSources({ repository, capture: boundary.capture }), {
    android: { sourceSha: android.sourceSha, runId: 30 }, ios: { sourceSha: ios.sourceSha, runId: 20 },
  });
  assert.equal(boundary.requests.filter(args => args[2]?.endsWith('/zip')).length, 2);
  assert.ok(boundary.requests.some(args => args[2]?.includes('page=2')));
  assert.ok(!boundary.requests.some(args => args[2]?.includes('page=3')));
});

test('a legacy build-only native run is not an eligible store baseline', async () => {
  const builtButUnsubmitted = origin(40, ['android', 'ios'], { sourceSha: 'f'.repeat(40), expoAction: 'native' });
  const submitted = origin(30, ['android', 'ios'], { expoAction: 'native_submit' });
  const boundary = github([[builtButUnsubmitted, submitted]]);
  assert.deepEqual(await resume.resolveLatestProductionNativeBuildSources({ repository, capture: boundary.capture }), {
    android: { sourceSha: submitted.sourceSha, runId: 30 }, ios: { sourceSha: submitted.sourceSha, runId: 30 },
  });
});

// GitHub stops listing the seven-day native archives, while status and job proof last for months.
test('native sources stay discoverable after the native archives expire', async () => {
  const both = origin(30, ['android', 'ios']);
  both.artifacts = both.artifacts.filter(artifact => !artifact.name.startsWith('ui-mobile-'));
  const boundary = github([[origin(40, [], { expoAction: 'ota' }), both]]);
  assert.deepEqual(await resume.resolveLatestProductionNativeBuildSources({ repository, capture: boundary.capture }), {
    android: { sourceSha: both.sourceSha, runId: 30 }, ios: { sourceSha: both.sourceSha, runId: 30 },
  });
});

// GitHub returned 1.5 MB for one page of release runs on 2026-12-12.
test('native sources resolve from a run history larger than the default process buffer', async () => {
  const both = origin(30, ['android', 'ios']);
  const other = origin(40, [], { expoAction: 'ota' });
  other.run.display_title = 'x'.repeat(1_600_000);
  const boundary = github([[other, both]]);
  const sources = await resume.resolveLatestProductionNativeBuildSources({ repository, capture: boundary.capture });
  assert.deepEqual([sources.android.runId, sources.ios.runId], [30, 30]);
});

test('successful run and native artifact cannot replace failed native job proof', async () => {
  const boundary = github([[origin(30, ['android', 'ios'], { failedPlatform: 'ios' })]]);
  await assert.rejects(() => resume.resolveLatestProductionNativeBuildSources({ repository, capture: boundary.capture }),
    error => error.code === 'HOTFIX_NATIVE_BASELINE_UNAVAILABLE' && /ios/.test(error.message));
});

for (const corrupt of ['corruptDigest', 'corruptStatusSource']) test(`native source discovery refuses ${corrupt} at exact-origin admission`, async () => {
  const boundary = github([[origin(30, ['android', 'ios'], { [corrupt]: true })]]);
  await assert.rejects(() => resume.resolveLatestProductionNativeBuildSources({ repository, capture: boundary.capture }),
    error => error.code === 'HOTFIX_NATIVE_BASELINE_UNAVAILABLE');
});

test('native baseline uses the hosted graph checkpoint without historical job names', async (t) => {
  const operationDir = await mkdtemp(join(tmpdir(), 'release-native-baseline-'));
  t.after(() => rm(operationDir, { recursive: true, force: true }));
  const graph = origin(40, [], { sourceSha: 'd'.repeat(40) });
  const historical = origin(30, ['ios']);
  const builtButUnsubmitted = origin(50, [], { sourceSha: 'f'.repeat(40) });
  const operationId = 'rel_native_source_40';
  async function produceCheckpoint(entry, uiExpoAction) {
    const status = await runRelease({
      mode: 'hosted', operationDir,
      execute: async ({ id }) => { assert.equal(id, 'terminal:verify'); return {}; },
      admit: async () => ({
        operationId, repository, environment: 'production', sourceSha: entry.sourceSha, controlSha: entry.run.head_sha,
        ciRunId: '23', cliVersion: '1.2.3', uiVersion: '1.2.3',
        run: { id: entry.run.id, url: entry.run.html_url, name: operationId, controlSha: entry.run.head_sha, ciRunId: '23' },
        dispatch: { deployTargets: ['ui'], uiExpoAction, desktopMode: 'none' },
      }),
      dispatch: async (nodes) => Object.fromEntries(nodes.map(({ id }) => [id, {
        sourceSha: entry.sourceSha, skipped: id.endsWith('-ios'),
      }])),
    });
    entry.archive = Buffer.from(JSON.stringify(status));
    Object.assign(entry.artifacts[0], {
      name: 'cli-release-operation-production',
      digest: `sha256:${createHash('sha256').update(entry.archive).digest('hex')}`,
    });
  }
  await produceCheckpoint(graph, 'native_submit');
  await produceCheckpoint(builtButUnsubmitted, 'native');
  const boundary = github([[builtButUnsubmitted, graph, historical]]);
  assert.deepEqual(await resume.resolveLatestProductionNativeBuildSources({ repository, capture: boundary.capture }), {
    android: { sourceSha: graph.sourceSha, runId: 40 }, ios: { sourceSha: historical.sourceSha, runId: 30 },
  });
  assert.equal(boundary.requests.some(args => args[2]?.includes('/runs/40/jobs')), false);
});
