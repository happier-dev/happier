import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { resolveHotfixReleasePlan } from './analyze-release-change.mjs';
import { buildReleaseChangeAnalysis } from './analyze-release-change.mjs';
import { renderReleaseChangeAnalysisGitHubOutput } from './analyze-release-change.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

test('release change analysis separates fast admission from seam-selected heavy validation', () => {
  const analysis = buildReleaseChangeAnalysis({
    base: 'a'.repeat(40),
    head: 'b'.repeat(40),
    releaseChannel: 'preview',
    paths: ['apps/server/prisma/migrations/20260811_account/migration.sql'],
    profileId: 'integrated',
    hasCliCandidate: false,
    hasServerCandidate: true,
    hasPublishedRelayPredecessor: true,
  });

  assert.equal(analysis.kind, 'happier.release-change-analysis.v1');
  assert.equal(analysis.releaseChannel, 'preview');
  assert.equal(analysis.publicApiHumanReviewRequired, false);
  assert.equal(analysis.publicSdkReleaseApprovalRequired, false);
  assert.deepEqual(analysis.publicApiComparisons, []);
  assert.equal(analysis.compatibilityAnalysisRequired, true);
  assert.deepEqual(analysis.requiredFastSuites, ['binary-smoke']);
  assert.deepEqual(analysis.requiredHeavySuites, ['docker-release-assets', 'mysql-contract']);
  assert.equal(analysis.risks.sessionContinuity, false);
});

test('release change analysis does not charge a UI-only release for relay upgrade scenarios', () => {
  const analysis = buildReleaseChangeAnalysis({
    base: 'a'.repeat(40),
    head: 'b'.repeat(40),
    releaseChannel: 'stable',
    paths: ['apps/ui/sources/components/SessionCard.tsx'],
    profileId: 'stable',
    hasCliCandidate: false,
    hasServerCandidate: true,
    hasPublishedRelayPredecessor: true,
  });

  assert.equal(analysis.compatibilityAnalysisRequired, false);
  assert.deepEqual(analysis.requiredFastSuites, ['binary-smoke']);
  assert.deepEqual(analysis.requiredHeavySuites, []);
  assert.ok(analysis.skippedHeavySuites.includes('docker-release-assets'));
});

test('release change analysis projects workflow risk outputs from the canonical analysis', () => {
  const analysis = buildReleaseChangeAnalysis({
    base: 'base',
    head: 'head',
    releaseChannel: 'dev',
    paths: ['apps/cli/src/daemon/service/install.ts'],
    profileId: 'integrated',
    hasCliCandidate: true,
    hasServerCandidate: false,
    hasPublishedRelayPredecessor: false,
  });
  const output = renderReleaseChangeAnalysisGitHubOutput(analysis);
  assert.match(output, /risk_cli_upgrade=true/);
  assert.match(output, /risk_session_continuity=false/);
  assert.match(output, /compatibility_analysis_required=true/);
  const snapshot = output.split('\n').find(line => line.startsWith('verification_risks_json='));
  assert.ok(snapshot, 'the admitted risk snapshot must survive nightly status and resume');
  assert.deepEqual(JSON.parse(snapshot.slice('verification_risks_json='.length)), {
    cliUpgrade: analysis.risks.cliUpgrade,
    sessionContinuity: analysis.risks.sessionContinuity,
    relayUpgrade: analysis.risks.relayUpgrade,
  });
});

test('release analyze CLI accepts a channel and emits the strict hmaint v1 envelope', () => {
  const output = execFileSync(
    process.execPath,
    [
      resolve(repoRoot, 'scripts', 'pipeline', 'run.mjs'),
      'release-analyze',
      '--base', 'HEAD',
      '--head', 'HEAD',
      '--channel', 'preview',
      '--profile', 'integrated',
      '--has-cli-candidate', 'false',
      '--has-server-candidate', 'false',
      '--has-published-relay-predecessor', 'false',
      '--repository-root', repoRoot,
    ],
    { cwd: repoRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
  );
  const analysis = JSON.parse(output);

  assert.equal(analysis.releaseChannel, 'preview');
  assert.equal(analysis.publicApiHumanReviewRequired, false);
  assert.equal(analysis.publicSdkReleaseApprovalRequired, false);
  assert.deepEqual(analysis.publicApiComparisons, []);
});

test('release analyze CLI preserves the advertised legacy v1 envelope when channel is omitted', () => {
  const output = execFileSync(
    process.execPath,
    [
      resolve(repoRoot, 'scripts', 'pipeline', 'run.mjs'),
      'release-analyze',
      '--base', 'HEAD',
      '--head', 'HEAD',
      '--profile', 'integrated',
      '--has-cli-candidate', 'false',
      '--has-server-candidate', 'false',
      '--has-published-relay-predecessor', 'false',
      '--repository-root', repoRoot,
    ],
    { cwd: repoRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
  );
  const analysis = JSON.parse(output);

  assert.deepEqual(Object.keys(analysis).sort(), [
    'base',
    'changedPaths',
    'compatibilityAnalysisRequired',
    'deepCertification',
    'head',
    'kind',
    'requiredFastSuites',
    'requiredHeavySuites',
    'risks',
    'schemaVersion',
    'skippedHeavySuites',
  ]);
});


test('hotfix analysis derives single and multiple artifact scopes from canonical changed components', () => {
  const analyze = (paths, extra = {}) => buildReleaseChangeAnalysis({
    base: 'stable-tag', head: 'fix-sha', releaseChannel: 'stable', paths,
    profileId: 'hotfix', hasCliCandidate: false, hasServerCandidate: false,
    hasPublishedRelayPredecessor: true, ...extra,
  });
  assert.deepEqual(analyze(['apps/server/sources/server.ts']).hotfixScope, {
    deployTargets: ['server'], uiExpoAction: 'none', desktopMode: 'none', publishUiWeb: false, nativeSelection: 'not-applicable',
  });
  assert.deepEqual(analyze(['apps/ui/sources/components/Card.tsx', 'apps/cli/src/client.ts'], {
    nativeRuntime: { storeBuildRequired: false },
  }).hotfixScope, {
    deployTargets: ['ui', 'cli'], uiExpoAction: 'ota', desktopMode: 'none', publishUiWeb: true, nativeSelection: 'unchanged',
  });
  assert.deepEqual(analyze(['apps/ui/src-tauri/src/main.rs']).hotfixScope, {
    deployTargets: ['ui'], uiExpoAction: 'none', desktopMode: 'build_and_publish', publishUiWeb: false, nativeSelection: 'not-applicable',
  });
  assert.deepEqual(analyze(['apps/ui/src-tauri/src/main.rs', 'apps/server/sources/server.ts']).hotfixScope, {
    deployTargets: ['ui', 'server'], uiExpoAction: 'none', desktopMode: 'build_and_publish', publishUiWeb: false, nativeSelection: 'not-applicable',
  });
  assert.equal(analyze(['apps/ui/sources/components/Card.tsx']).hotfixScope.nativeSelection, 'unavailable');
  assert.equal(analyze(['apps/ui/app.config.js'], { nativeRuntime: { storeBuildRequired: true } }).hotfixScope.uiExpoAction, 'full');
});


test('hotfix planning consumes analysis, permits scope additions and refuses missing store runtime evidence', () => {
  const analysis = buildReleaseChangeAnalysis({ base: 'ui-web-v0.2.27', head: 'a'.repeat(40),
    releaseChannel: 'stable', paths: ['apps/server/sources/server.ts'], profileId: 'hotfix',
    hasCliCandidate: false, hasServerCandidate: true, hasPublishedRelayPredecessor: true });
  assert.deepEqual(resolveHotfixReleasePlan(analysis, ['website']), {
    deployTargets: ['server', 'website'], uiExpoAction: 'none', desktopMode: 'none', publishUiWeb: false,
  });
  assert.throws(() => resolveHotfixReleasePlan({ ...analysis, hotfixScope: {
    deployTargets: ['ui'], uiExpoAction: 'ota', desktopMode: 'none', nativeSelection: 'unavailable',
  } }, []), /last store build.*fingerprint/i);
});

 test('explicit hotfix additions schedule additional UI artifacts and cannot narrow required publication', () => {
  const analysis = {hotfixScope: {deployTargets: ['server'], uiExpoAction: 'none', desktopMode: 'none', publishUiWeb: false, nativeSelection: 'not-applicable'}};
  assert.deepEqual(resolveHotfixReleasePlan(analysis, ['ui'], {uiExpoAction: 'ota', desktopMode: 'build_and_publish'}), {
    deployTargets: ['server', 'ui'], uiExpoAction: 'ota', desktopMode: 'build_and_publish', publishUiWeb: true,
  });
  const required = {...analysis, hotfixScope: {...analysis.hotfixScope, deployTargets: ['ui'], uiExpoAction: 'full', desktopMode: 'build_and_publish'}};
  const plan = resolveHotfixReleasePlan(required, [], {uiExpoAction: 'ota', desktopMode: 'none'});
  assert.equal(plan.uiExpoAction, 'full');
  assert.equal(plan.desktopMode, 'build_and_publish');
 });


test('prepared hotfix admission refuses a newly required artifact instead of widening approval', () => {
  const analysis = {hotfixScope: {deployTargets: ['ui'], uiExpoAction: 'full', desktopMode: 'none', publishUiWeb: true, nativeSelection: 'changed'}};
  assert.throws(() => resolveHotfixReleasePlan(analysis, ['ui'], {uiExpoAction: 'ota', desktopMode: 'none', publishUiWeb: true, prepared: true}), /HOTFIX_SCOPE_CHANGED/);
  assert.throws(() => resolveHotfixReleasePlan(analysis, ['server'], {uiExpoAction: 'full', desktopMode: 'none', publishUiWeb: true, prepared: true}), /HOTFIX_SCOPE_CHANGED/);
  assert.throws(() => resolveHotfixReleasePlan(analysis, ['ui'], {uiExpoAction: 'full', desktopMode: 'none', publishUiWeb: false, prepared: true}), /HOTFIX_SCOPE_CHANGED/);
  assert.equal(resolveHotfixReleasePlan(analysis, ['ui'], {uiExpoAction: 'full', desktopMode: 'none', publishUiWeb: true, prepared: true}).uiExpoAction, 'full');
  assert.equal(resolveHotfixReleasePlan(analysis).uiExpoAction, 'full', 'fresh manual admission derives its scope');
});
