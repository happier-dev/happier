import test from 'node:test';
import assert from 'node:assert/strict';

import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { analyzeReleasePublicApiComparisons, buildReleaseChangeAnalysis, resolveHotfixReleasePlan } from './analyze-release-change.mjs';
import { renderPublicApiComparisonSummary, renderReleaseChangeAnalysisGitHubOutput } from './analyze-release-change.mjs';

test('release change analysis separates fast admission from seam-selected heavy validation', () => {
  const analysis = buildReleaseChangeAnalysis({
    base: 'a'.repeat(40),
    head: 'b'.repeat(40),
    paths: ['apps/server/prisma/migrations/20260811_account/migration.sql'],
    profileId: 'integrated',
    hasCliCandidate: false,
    hasServerCandidate: true,
    hasPublishedRelayPredecessor: true,
    releaseChannel: 'preview',
  });

  assert.equal(analysis.kind, 'happier.release-change-analysis.v1');
  assert.equal(analysis.compatibilityAnalysisRequired, true);
  assert.deepEqual(analysis.requiredFastSuites, ['binary-smoke']);
  assert.deepEqual(analysis.requiredHeavySuites, ['docker-release-assets', 'mysql-contract']);
  assert.equal(analysis.risks.sessionContinuity, false);
});

test('release change analysis does not charge a UI-only release for relay upgrade scenarios', () => {
  const analysis = buildReleaseChangeAnalysis({
    base: 'a'.repeat(40),
    head: 'b'.repeat(40),
    paths: ['apps/ui/sources/components/SessionCard.tsx'],
    profileId: 'stable',
    hasCliCandidate: false,
    hasServerCandidate: true,
    hasPublishedRelayPredecessor: true,
    releaseChannel: 'stable',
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
    paths: ['apps/cli/src/daemon/service/install.ts'],
    profileId: 'integrated',
    hasCliCandidate: true,
    hasServerCandidate: false,
    hasPublishedRelayPredecessor: false,
    releaseChannel: 'preview',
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

test('release change analysis carries owner-produced public API comparison facts for editorial classification', () => {
  const publicApiComparisons = [{
    component: 'plugin_sdk',
    packageName: '@happier-dev/plugin-sdk',
    sourceVersion: '0.0.0',
    sourcePosture: 'developer_preview',
    comparison: {
      status: 'comparison',
      facts: { removedSymbols: ['oldName'] },
      disposition: { humanReviewRequired: true },
    },
  }];
  const analysis = buildReleaseChangeAnalysis({
    base: 'base',
    head: 'head',
    paths: ['packages/plugin-sdk/src/index.ts'],
    profileId: 'integrated',
    hasCliCandidate: false,
    hasServerCandidate: false,
    hasPublishedRelayPredecessor: false,
    releaseChannel: 'preview',
    publicApiComparisons,
  });

  assert.deepEqual(analysis.publicApiComparisons, publicApiComparisons);
  assert.deepEqual(analysis.publicSdkAdmissionFacts.pluginSdk, {
    firstPublication: false,
    removedSymbols: true,
    humanReviewRequired: true,
  });
  assert.equal(analysis.publicApiHumanReviewRequired, true);
  assert.equal(analysis.publicSdkReleaseApprovalRequired, true);
  assert.match(renderReleaseChangeAnalysisGitHubOutput(analysis), /public_api_human_review_required=true/);
  assert.match(renderReleaseChangeAnalysisGitHubOutput(analysis), /public_sdk_release_approval_required=true/);
  assert.match(renderReleaseChangeAnalysisGitHubOutput(analysis), /plugin_sdk_api_removed_symbols=true/u);
  assert.match(renderPublicApiComparisonSummary(analysis), /Removed symbols: oldName/u);
});

test('prepublish-hold packages require explicit first-publication approval without treating additions as breaking', () => {
  const analysis = buildReleaseChangeAnalysis({
    base: 'base',
    head: 'head',
    paths: ['packages/plugin-sdk/src/index.ts'],
    profileId: 'integrated',
    hasCliCandidate: false,
    hasServerCandidate: false,
    hasPublishedRelayPredecessor: false,
    releaseChannel: 'preview',
    publicApiComparisons: [{
      component: 'plugin_sdk',
      packageName: '@happier-dev/plugin-sdk',
      sourceVersion: '0.0.0',
      sourcePosture: 'prepublish_hold',
      humanReviewRequired: false,
      comparison: { status: 'dormant_pre_baseline', disposition: { humanReviewRequired: false } },
    }],
  });

  assert.equal(analysis.publicApiHumanReviewRequired, false);
  assert.equal(analysis.publicSdkReleaseApprovalRequired, true);
});

test('release analysis prepares comparisons for every public package whose candidate bytes are affected', async () => {
  const root = await mkdtemp(join(tmpdir(), 'release-analysis-public-api-'));
  try {
    for (const [directory, manifest] of [
      ['packages/plugin-sdk', { name: '@happier-dev/plugin-sdk', version: '0.0.0', happier: { publicSdkRelease: { posture: 'prepublish_hold' } } }],
      ['packages/plugin-ui', { name: '@happier-dev/plugin-ui', version: '0.0.0', happier: { publicSdkRelease: { posture: 'prepublish_hold' } } }],
      ['packages/sdk', { name: '@happier-dev/sdk', version: '0.0.0', happier: { publicSdkRelease: { posture: 'developer_preview' } } }],
    ]) {
      await mkdir(join(root, directory), { recursive: true });
      await writeFile(join(root, directory, 'package.json'), JSON.stringify(manifest));
    }
    const observed = [];
    const comparisons = await analyzeReleasePublicApiComparisons({
      paths: ['packages/cli-common/src/firstPartyRuntime/installVersionedPayload.ts'],
      repositoryRoot: root,
      releaseChannel: 'preview',
      verifyCurrentRecords: false,
      analyzeCurrentPublicApiForEditorialImpl: async (input) => {
        observed.push(input);
        return {
          sourceVersion: input.sourceVersion,
          releaseChannel: input.releaseChannel,
          comparison: {
            status: 'comparison',
            disposition: { humanReviewRequired: input.profileId === 'plugin-sdk' },
          },
        };
      },
    });

    assert.deepEqual(observed.map((input) => input.profileId), ['plugin-sdk', 'plugin-ui']);
    assert.deepEqual(observed.map((input) => input.releaseChannel), ['preview', 'preview']);
    assert.deepEqual(observed.map((input) => input.verifyCurrentRecords), [false, false]);
    assert.deepEqual(comparisons.map((comparison) => comparison.packageName), [
      '@happier-dev/plugin-sdk',
      '@happier-dev/plugin-ui',
    ]);
    assert.deepEqual(comparisons.map((comparison) => comparison.humanReviewRequired), [true, false]);
    assert.deepEqual(comparisons.map((comparison) => comparison.sourcePosture), ['prepublish_hold', 'prepublish_hold']);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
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


test('hotfix scope follows public SDK and dynamic plugin release targets on 0.3', async () => {
  const { deriveHotfixScope } = await import('./analyze-release-change.mjs');
  const { publishablePlugins } = await import('./component-registry.mjs');
  const sdk = deriveHotfixScope(['packages/sdk/src/index.ts']);
  assert.ok(sdk.deployTargets.includes('sdk'));
  for (const plugin of publishablePlugins) {
    const scope = deriveHotfixScope([`packages/plugins/${plugin.id}/package.json`]);
    assert.ok(scope.deployTargets.includes(`plugin:${plugin.id}`));
  }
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
