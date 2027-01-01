#!/usr/bin/env node

// @ts-check

import { spawnSync } from 'node:child_process';
import { appendFile, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';

import { resolveGitHubRepoSlug } from '../github/resolve-github-repo-slug.mjs';
import { resolveLatestProductionNativeBuildSources } from './resolve-release-resume.mjs';
import { compareMobileNativeRuntimeRefs } from '../expo/project-fingerprint.mjs';
import { resolveLatestStableReleaseBaseline } from './compute-versioned-component-changes.mjs';
import { resolveRemoteReleasePlanningRefs } from './lib/release-planning-remote-refs.mjs';
import { classifyChangedPaths, deriveVersionedComponentChanges, releaseTargets, versionedComponents } from './component-registry.mjs';
import { formatPublicReleaseChannel, normalizePublicReleaseChannel } from './lib/public-release-rings.mjs';
import { classifyReleaseValidationRisks, parseReleaseVerificationRisks } from '../release-validation/release-risk.mjs';
import { resolveAutomaticReleaseValidationExecution } from '../release-validation/registry.mjs';

/** Artifact scope is a projection of the existing component owner, never a second path classifier.
 * @param {readonly string[]} paths
 * @param {{storeBuildRequired: boolean} | undefined} nativeRuntime
 */
export function deriveHotfixScope(paths, nativeRuntime) {
  const classified = classifyChangedPaths(paths);
  const versioned = deriveVersionedComponentChanges(classified);
  const changed = { ...classified, ...versioned, ui: versioned.app };
  const deployTargets = releaseTargets.filter((target) => target !== 'server_runner' && Boolean(changed[target]));
  const desktopChanged = paths.some((path) => path.startsWith('apps/ui/src-tauri/'));
  const mobileChanged = Boolean(deriveVersionedComponentChanges(classifyChangedPaths(
    paths.filter((path) => !path.startsWith('apps/ui/src-tauri/')),
  )).app);
  const nativeSelection = !mobileChanged ? 'not-applicable'
    : nativeRuntime === undefined ? 'unavailable' : nativeRuntime.storeBuildRequired ? 'changed' : 'unchanged';
  return {
    deployTargets,
    uiExpoAction: !mobileChanged ? 'none' : nativeSelection === 'changed' ? 'full' : 'ota',
    desktopMode: desktopChanged ? 'build_and_publish' : 'none',
    publishUiWeb: mobileChanged,
    nativeSelection,
  };
}

/** Consume the analyzer result; explicit scope may add products, never remove an affected one. */
export function resolveHotfixReleasePlan(analysis, additionalTargets = [], additions = {}) {
  const scope = analysis.hotfixScope;
  if (!scope) throw new Error('Hotfix planning requires hotfix release analysis.');
  if (scope.nativeSelection === 'unavailable') {
    throw new Error('HOTFIX_NATIVE_BASELINE_UNAVAILABLE: The last store build native fingerprint is unavailable; compute the canonical native runtime comparison before planning this hotfix.');
  }
  const actions = [scope.uiExpoAction, additions.uiExpoAction ?? 'none'];
  const ota = actions.some((action) => action === 'ota' || action === 'full');
  const native = actions.some((action) => ['native', 'native_submit', 'full'].includes(action));
  const uiExpoAction = ota && native ? 'full' : ota ? 'ota'
    : actions.includes('native_submit') ? 'native_submit' : native ? 'native' : 'none';
  const desktopModes = [scope.desktopMode, additions.desktopMode ?? 'none'];
  const result = {
    deployTargets: [...new Set([...scope.deployTargets, ...additionalTargets])],
    uiExpoAction,
    desktopMode: desktopModes.includes('build_and_publish') ? 'build_and_publish' : desktopModes.includes('build_only') ? 'build_only' : 'none',
    publishUiWeb: scope.publishUiWeb || (additionalTargets.includes('ui') && !scope.deployTargets.includes('ui')),
  };
  if (additions.prepared && (result.deployTargets.some((target) => !additionalTargets.includes(target))
    || result.uiExpoAction !== (additions.uiExpoAction || 'none')
    || result.desktopMode !== (additions.desktopMode || 'none')
    || (result.publishUiWeb && additions.publishUiWeb !== true))) {
    throw Object.assign(new Error('HOTFIX_SCOPE_CHANGED: Required artifacts exceed the prepared release intent; prepare the hotfix again.'), {code: 'HOTFIX_SCOPE_CHANGED'});
  }
  return result;
}

/** Stable release-tag policy shared by public planning and hosted admission. */
export function validateHotfixBaseRef(baseRef) {
  const prefix = Object.values(versionedComponents).find((component) => baseRef.startsWith(component.baselineTagPrefix))?.baselineTagPrefix;
  if (!prefix || !/^\d+\.\d+\.\d+$/u.test(baseRef.slice(prefix.length))) {
    throw new Error('HOTFIX_BASE_INVALID: --hotfix-base-ref must name an immutable stable component release tag.');
  }
  return baseRef;
}

/** Resolve source changes against an immutable stable release, without checking out or mutating product source. */
export async function analyzeHotfixRelease({ repositoryRoot, baseRef, head, repository, capture }) {
  validateHotfixBaseRef(baseRef);
  const latest = resolveLatestStableReleaseBaseline({repositoryRoot, head, baseRef});
  git(['merge-base', '--is-ancestor', latest.sha, head], repositoryRoot);
  const paths = git(['diff', '--name-only', `${latest.sha}..${head}`], repositoryRoot).split('\n').filter(Boolean);
  let nativeRuntime;
  if (deriveHotfixScope(paths).nativeSelection === 'unavailable') {
    try {
      const baselines = await resolveLatestProductionNativeBuildSources({
        repository: repository || resolveGitHubRepoSlug({repoRoot: repositoryRoot, env: process.env}), capture,
      });
      // The baseline owner supplies exact source identities; the existing Git owner only materializes their objects.
      resolveRemoteReleasePlanningRefs({repoRoot: repositoryRoot, branchNames: [], tagPrefixes: [],
        objectIds: Object.values(baselines).map(({sourceSha}) => sourceSha)});
      nativeRuntime = await compareMobileNativeRuntimeRefs({repositoryRoot, head, baselines, capture});
    } catch (cause) {
      if (cause?.code === 'NATIVE_RUNTIME_BUMP_REQUIRED') throw cause;
      throw Object.assign(new Error(`HOTFIX_NATIVE_BASELINE_UNAVAILABLE: ${cause instanceof Error ? cause.message : String(cause)}`, {cause}),
        {code: 'HOTFIX_NATIVE_BASELINE_UNAVAILABLE'});
    }
  }
  return buildReleaseChangeAnalysis({
    base: latest.sha, head, releaseChannel: 'stable', paths, profileId: 'hotfix', nativeRuntime,
    hasCliCandidate: true, hasServerCandidate: true, hasPublishedRelayPredecessor: true,
  });
}

const FAST_SUITE_IDS = new Set(['artifact-verify', 'binary-smoke']);
const PUBLIC_API_COMPARISON_PACKAGES = Object.freeze([
  Object.freeze({
    component: 'plugin_sdk',
    profileId: 'plugin-sdk',
    packageName: '@happier-dev/plugin-sdk',
    packageRelDir: 'packages/plugin-sdk',
  }),
  Object.freeze({
    component: 'plugin_sdk',
    profileId: 'plugin-ui',
    packageName: '@happier-dev/plugin-ui',
    packageRelDir: 'packages/plugin-ui',
  }),
  Object.freeze({
    component: 'sdk',
    profileId: 'sdk',
    packageName: '@happier-dev/sdk',
    packageRelDir: 'packages/sdk',
  }),
]);

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function comparisonRequiresHumanReview(comparison) {
  if (!isRecord(comparison) || !isRecord(comparison.disposition)) return false;
  return comparison.disposition.humanReviewRequired === true;
}

function publicApiComparisonRequiresHumanReview(value) {
  if (!isRecord(value)) return false;
  return value.humanReviewRequired === true || comparisonRequiresHumanReview(value.comparison);
}

function publicApiComparisonRequiresReleaseApproval(value) {
  if (!isRecord(value)) return false;
  return value.externalPublicationRequiresApproval === true
    || value.sourcePosture === 'prepublish_hold'
    || publicApiComparisonRequiresHumanReview(value);
}

export function publicApiAdmissionFacts(publicApiComparisons, component) {
  const selected = publicApiComparisons.filter((value) => isRecord(value) && value.component === component);
  return Object.freeze({
    firstPublication: selected.length > 0 && selected.every((value) => value.comparison?.status === 'dormant_pre_baseline'),
    removedSymbols: selected.some((value) => Array.isArray(value.comparison?.facts?.removedSymbols)
      && value.comparison.facts.removedSymbols.length > 0),
    humanReviewRequired: selected.some(publicApiComparisonRequiresHumanReview),
  });
}

/**
 * Runs the public-package governance comparison while the release conductor
 * is still forming its editorial/version recommendation. The comparison's
 * source version is deliberately not a proposed release version.
 */
export async function analyzeReleasePublicApiComparisons({
  paths,
  repositoryRoot,
  releaseChannel,
  verifyCurrentRecords = true,
  analyzeCurrentPublicApiForEditorialImpl,
}) {
  const resolvedRepositoryRoot = resolve(repositoryRoot);
  const versionedChanges = deriveVersionedComponentChanges(classifyChangedPaths(paths));
  const comparisons = [];
  for (const candidate of PUBLIC_API_COMPARISON_PACKAGES) {
    if (!versionedChanges[candidate.component]) continue;
    const packageRoot = join(resolvedRepositoryRoot, candidate.packageRelDir);
    const manifest = JSON.parse(await readFile(join(packageRoot, 'package.json'), 'utf8'));
    if (manifest.name !== candidate.packageName || typeof manifest.version !== 'string') {
      throw new Error(`Invalid public package manifest for editorial comparison: ${candidate.packageRelDir}`);
    }
    const sourcePosture = manifest.happier?.publicSdkRelease?.posture;
    if (sourcePosture !== 'prepublish_hold' && sourcePosture !== 'developer_preview') {
      throw new Error(`Invalid public SDK release posture for editorial comparison: ${candidate.packageRelDir}`);
    }
    const comparePublicApi = analyzeCurrentPublicApiForEditorialImpl
      ?? (await import('./public-api-governance.mjs')).analyzeCurrentPublicApiForEditorial;
    const analysis = await comparePublicApi({
      profileId: candidate.profileId,
      packageName: candidate.packageName,
      packageRoot,
      sourceVersion: manifest.version,
      releaseChannel,
      verifyCurrentRecords,
      repositoryRoot: resolvedRepositoryRoot,
    });
    comparisons.push(Object.freeze({
      component: candidate.component,
      profileId: candidate.profileId,
      packageName: candidate.packageName,
      sourceVersion: analysis.sourceVersion,
      sourcePosture,
      externalPublicationRequiresApproval:
        manifest.happier?.publicSdkRelease?.externalPublicationRequiresApproval === true,
      releaseChannel: analysis.releaseChannel,
      humanReviewRequired: comparisonRequiresHumanReview(analysis.comparison),
      comparison: analysis.comparison,
    }));
  }
  return Object.freeze(comparisons);
}

/**
 * @param {{
 *   base: string;
 *   head: string;
 *   paths: readonly string[];
 *   profileId: string;
 *   nativeRuntime?: {storeBuildRequired: boolean};
 *   hasCliCandidate: boolean;
 *   hasServerCandidate: boolean;
 *   hasPublishedRelayPredecessor: boolean;
 *   releaseChannel: import('@happier-dev/release-runtime/releaseRings').PublicReleaseRingId;
 *   publicApiComparisons?: readonly unknown[];
 * }} input
 */
export function buildReleaseChangeAnalysis(input) {
  const risks = classifyReleaseValidationRisks(input.paths);
  const execution = resolveAutomaticReleaseValidationExecution(input.profileId, {
    hasCliCandidate: input.hasCliCandidate,
    hasServerCandidate: input.hasServerCandidate,
    hasPublishedRelayPredecessor: input.hasPublishedRelayPredecessor,
    risks,
  });
  const requiredFastSuites = execution.selectedSuiteIds.filter((id) => FAST_SUITE_IDS.has(id));
  const requiredHeavySuites = execution.selectedSuiteIds.filter((id) => !FAST_SUITE_IDS.has(id));
  if (input.hasServerCandidate && risks.mysqlContract) requiredHeavySuites.push('mysql-contract');
  if (risks.platformServices) requiredHeavySuites.push('platform-services');
  if (risks.trustRoots) requiredHeavySuites.push('trust-root-compatibility');
  const skippedHeavySuites = [
    ...execution.skippedSuiteIds.filter((id) => !FAST_SUITE_IDS.has(id)),
    ...(!input.hasServerCandidate || !risks.mysqlContract ? ['mysql-contract'] : []),
    ...(!risks.platformServices ? ['platform-services'] : []),
    ...(!risks.trustRoots ? ['trust-root-compatibility'] : []),
  ];
  const publicApiComparisons = input.publicApiComparisons ?? [];
  const publicSdkAdmissionFacts = Object.freeze({
    pluginSdk: publicApiAdmissionFacts(publicApiComparisons, 'plugin_sdk'),
    sdk: publicApiAdmissionFacts(publicApiComparisons, 'sdk'),
  });
  return {
    schemaVersion: 1,
    kind: 'happier.release-change-analysis.v1',
    base: input.base,
    head: input.head,
    releaseChannel: formatPublicReleaseChannel(input.releaseChannel),
    changedPaths: [...new Set(input.paths)].sort(),
    compatibilityAnalysisRequired: risks.compatibilityAnalysisRequired,
    publicApiHumanReviewRequired: publicApiComparisons.some(publicApiComparisonRequiresHumanReview),
    publicSdkReleaseApprovalRequired: publicApiComparisons.some(publicApiComparisonRequiresReleaseApproval),
    risks,
    requiredFastSuites,
    requiredHeavySuites: [...new Set(requiredHeavySuites)],
    skippedHeavySuites: [...new Set(skippedHeavySuites)],
    publicApiComparisons,
    publicSdkAdmissionFacts,
    deepCertification: 'manual',
    ...(input.profileId === 'hotfix' ? { hotfixScope: deriveHotfixScope(input.paths, input.nativeRuntime) } : {}),
  };
}

/** @param {ReturnType<typeof buildReleaseChangeAnalysis>} analysis */
export function renderReleaseChangeAnalysisGitHubOutput(analysis) {
  return [
    `verification_risks_json=${JSON.stringify(parseReleaseVerificationRisks(analysis.risks))}`,
    `compatibility_analysis_required=${analysis.compatibilityAnalysisRequired}`,
    `public_api_human_review_required=${analysis.publicApiHumanReviewRequired}`,
    `public_sdk_release_approval_required=${analysis.publicSdkReleaseApprovalRequired}`,
    `plugin_sdk_api_first_publication=${analysis.publicSdkAdmissionFacts.pluginSdk.firstPublication}`,
    `plugin_sdk_api_removed_symbols=${analysis.publicSdkAdmissionFacts.pluginSdk.removedSymbols}`,
    `plugin_sdk_api_human_review_required=${analysis.publicSdkAdmissionFacts.pluginSdk.humanReviewRequired}`,
    `sdk_api_first_publication=${analysis.publicSdkAdmissionFacts.sdk.firstPublication}`,
    `sdk_api_removed_symbols=${analysis.publicSdkAdmissionFacts.sdk.removedSymbols}`,
    `sdk_api_human_review_required=${analysis.publicSdkAdmissionFacts.sdk.humanReviewRequired}`,
    `risk_cli_upgrade=${analysis.risks.cliUpgrade}`,
    `risk_session_continuity=${analysis.risks.sessionContinuity}`,
    `risk_relay_upgrade=${analysis.risks.relayUpgrade}`,
    `risk_mysql_contract=${analysis.risks.mysqlContract}`,
    `risk_platform_services=${analysis.risks.platformServices}`,
    `risk_trust_roots=${analysis.risks.trustRoots}`,
    '',
  ].join('\n');
}

/** @param {ReturnType<typeof buildReleaseChangeAnalysis>} analysis */
export function renderPublicApiComparisonSummary(analysis) {
  const lines = ['## Public SDK API comparison', ''];
  if (analysis.publicApiComparisons.length === 0) return `${lines.join('\n')}No public SDK package is selected.\n`;
  for (const value of analysis.publicApiComparisons) {
    const comparison = value.comparison ?? {};
    const facts = comparison.facts ?? {};
    lines.push(`### ${value.packageName}`);
    lines.push(`- Previous: ${comparison.previousVersion ?? 'none (first publication)'}`);
    lines.push(`- Status: ${comparison.status ?? 'unknown'}`);
    lines.push(`- Added: ${Array.isArray(facts.addedSymbols) ? facts.addedSymbols.length : 0}`);
    lines.push(`- Removed: ${Array.isArray(facts.removedSymbols) ? facts.removedSymbols.length : 0}`);
    lines.push(`- Changed: ${Array.isArray(facts.changedSymbols) ? facts.changedSymbols.length : 0}`);
    lines.push(`- Human review required: ${publicApiComparisonRequiresHumanReview(value) ? 'yes' : 'no'}`);
    for (const [label, symbols] of [
      ['Added symbols', facts.addedSymbols],
      ['Removed symbols', facts.removedSymbols],
      ['Changed symbols', facts.changedSymbols],
    ]) {
      if (Array.isArray(symbols) && symbols.length > 0) lines.push(`- ${label}: ${symbols.join(', ')}`);
    }
    lines.push('');
  }
  return `${lines.join('\n')}\n`;
}

/** @param {string[]} args @param {string | undefined} cwd */
function git(args, cwd) {
  const result = spawnSync('git', args, { encoding: 'utf8', cwd, maxBuffer: Infinity });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(String(result.stderr || result.stdout || '').trim());
  return String(result.stdout ?? '');
}

/** @param {unknown} value @param {string} label */
function boolean(value, label) {
  if (value === 'true') return true;
  if (value === 'false') return false;
  throw new Error(`${label} must be true or false`);
}

/** @param {string[]} [argv] */
export async function main(argv = process.argv.slice(2)) {
  const { values } = parseArgs({
    args: argv,
    options: {
      base: { type: 'string' },
      head: { type: 'string' },
      profile: { type: 'string', default: 'integrated' },
      channel: { type: 'string' },
      'has-cli-candidate': { type: 'string', default: 'false' },
      'has-server-candidate': { type: 'string', default: 'false' },
      'has-published-relay-predecessor': { type: 'string', default: 'false' },
      'github-output': { type: 'string', default: '' },
      'summary-file': { type: 'string', default: '' },
      'repository-root': { type: 'string', default: '' },
      'trust-checked-in-governance': { type: 'string', default: 'false' },
    },
    allowPositionals: false,
  });
  const base = String(values.base ?? '').trim();
  const head = String(values.head ?? '').trim();
  if (!base || !head) throw new Error('--base and --head are required');
  const releaseChannel = normalizePublicReleaseChannel(values.channel);
  if (!releaseChannel) throw new Error('--channel must be stable, preview, or dev');
  const repositoryRoot = String(values['repository-root'] ?? '').trim() || undefined;
  const paths = git(['diff', '--name-only', `${base}..${head}`], repositoryRoot)
    .split('\n')
    .map((path) => path.trim())
    .filter(Boolean);
  const publicApiComparisons = await analyzeReleasePublicApiComparisons({
    paths,
    repositoryRoot: repositoryRoot ?? process.cwd(),
    releaseChannel,
    verifyCurrentRecords: !boolean(values['trust-checked-in-governance'], '--trust-checked-in-governance'),
  });
  const result = values.profile === 'hotfix'
    ? await analyzeHotfixRelease({repositoryRoot: repositoryRoot ?? process.cwd(), baseRef: base, head})
    : buildReleaseChangeAnalysis({
    base,
    head,
    paths,
    profileId: String(values.profile ?? ''),
    hasCliCandidate: boolean(values['has-cli-candidate'], '--has-cli-candidate'),
    hasServerCandidate: boolean(values['has-server-candidate'], '--has-server-candidate'),
    hasPublishedRelayPredecessor: boolean(values['has-published-relay-predecessor'], '--has-published-relay-predecessor'),
    releaseChannel,
    publicApiComparisons,
  });
  const githubOutput = String(values['github-output'] ?? '').trim();
  if (githubOutput) {
    await appendFile(githubOutput, renderReleaseChangeAnalysisGitHubOutput(result), 'utf8');
  } else {
    process.stdout.write(`${JSON.stringify(result)}\n`);
  }
  const summaryFile = String(values['summary-file'] ?? '').trim();
  if (summaryFile) await appendFile(summaryFile, renderPublicApiComparisonSummary(result), 'utf8');
  return result;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
