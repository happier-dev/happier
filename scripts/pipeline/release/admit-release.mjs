#!/usr/bin/env node
import { getReleaseProduct } from './release-graph.mjs';
// @ts-check

import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { assertCleanWorktree } from '../git/ensure-clean-worktree.mjs';
import { resolveAuthorizedReleaseSource } from '../github/resolve-authorized-release-source.mjs';
import { resolvePublicReleaseSourceRef } from './lib/public-release-rings.mjs';
import { main as verifyExistingCi } from './verify-existing-ci.mjs';
import { ALPHA_ROLLING_VERSION_PATTERN } from './lib/rolling-version-allocation.mjs';
import { resolveRequiredSourceValidationGates } from './resolve-source-validation-plan.mjs';

/** @param {unknown} value */
const enabled = (value) => value === true || value === 'true';

const FULL_COMMIT_SHA = /^[0-9a-f]{40}$/u;
const PUBLIC_SDK_PREVIEW_VERSION = /^0\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)-preview\.(?:[1-9]\d*)(?:\.(?:[1-9]\d*))?$/u;

/**
 * Public SDK release decisions are ordinary inputs to the existing admission
 * choke point, not a separate packet or receipt. The comparator owns the facts;
 * the maintainer supplies only the judgment those facts cannot make.
 *
 * @param {{
 *   selected: boolean;
 *   alpha: boolean;
 *   label: string;
 *   version?: string;
 *   firstPublication: boolean;
 *   removedSymbols: boolean;
 *   humanReviewRequired: boolean;
 *   classification?: string;
 *   migrationNotes?: string;
 *   releaseNotesId: string;
 * }} input
 */
function admitPublicApiClassification(input) {
  if (!input.selected) return;
  const version = String(input.version ?? '').trim();
  const versionPattern = input.alpha ? ALPHA_ROLLING_VERSION_PATTERN : PUBLIC_SDK_PREVIEW_VERSION;
  if (!versionPattern.test(version)) {
    throw new Error(`${input.label} selected version must be a ${input.alpha ? '0.3.0 alpha' : '0.x preview'} version`);
  }
  const classification = String(input.classification ?? '').trim();
  if (input.firstPublication) {
    if (classification !== 'first_publication') {
      throw new Error(`${input.label} first publication requires classification=first_publication`);
    }
  } else if (input.removedSymbols) {
    if (classification !== 'breaking') throw new Error(`${input.label} removed public symbols require classification=breaking`);
  } else if (input.humanReviewRequired) {
    if (classification !== 'compatible' && classification !== 'breaking') {
      throw new Error(`${input.label} API comparison requires classification=compatible or breaking`);
    }
  } else if (classification !== 'compatible') {
    throw new Error(`${input.label} mechanically compatible API requires classification=compatible`);
  }
  const migrationNotes = String(input.migrationNotes ?? '').trim();
  if (classification === 'breaking') {
    if (!input.releaseNotesId || migrationNotes !== input.releaseNotesId) {
      throw new Error(`${input.label} breaking release requires migration notes in the approved release section`);
    }
  } else if (migrationNotes !== 'not_required' && migrationNotes !== input.releaseNotesId) {
    throw new Error(`${input.label} migration-notes decision must be not_required or the approved release ID`);
  }
}

/**
 * @param {{
 *   channel: string; npmTag: string; approved: boolean; ciWaived?: boolean; releaseNotesId: string;
 *   publishPluginSdk: boolean; pluginSdkReady: boolean; pluginSdkVersion?: string;
 *   pluginSdkFirstPublication: boolean; pluginSdkRemovedSymbols: boolean; pluginSdkHumanReviewRequired: boolean;
 *   pluginSdkClassification?: string; pluginSdkMigrationNotes?: string;
 *   publishSdk: boolean; sdkAuthReadiness?: string; sdkAuthWaiver?: string; sdkVersion?: string;
 *   sdkFirstPublication: boolean; sdkRemovedSymbols: boolean; sdkHumanReviewRequired: boolean;
 *   sdkClassification?: string; sdkMigrationNotes?: string;
 * }} input
 */
export function admitPublicSdkPublication(input) {
  if (!input.publishPluginSdk && !input.publishSdk) return { admitted: true };
  if (input.ciWaived === true) {
    throw new Error('public SDK publication cannot waive exact-SHA CI');
  }
  const alpha = input.channel === 'alpha' && input.npmTag === 'alpha';
  if (!alpha && (input.channel !== 'preview' || input.npmTag !== 'next')) {
    throw new Error('public SDK packages require preview with the next dist-tag or alpha with the alpha dist-tag');
  }
  if (!input.approved) throw new Error('public SDK publication requires explicit maintainer approval');
  if (input.publishPluginSdk && !input.pluginSdkReady) {
    throw new Error('plugin SDK publication requires explicit PEP RB-A, SDK-EU-17, and RB-B readiness');
  }
  if (input.publishSdk) {
    if (input.sdkAuthReadiness !== 'ready' && input.sdkAuthReadiness !== 'waived') {
      throw new Error('external SDK publication requires auth readiness or a named waiver');
    }
    if (input.sdkAuthReadiness === 'waived' && !String(input.sdkAuthWaiver ?? '').trim()) {
      throw new Error('external SDK auth waiver must be named');
    }
  }
  admitPublicApiClassification({
    selected: input.publishPluginSdk,
    alpha,
    label: 'plugin SDK pair',
    version: input.pluginSdkVersion,
    firstPublication: input.pluginSdkFirstPublication,
    removedSymbols: input.pluginSdkRemovedSymbols,
    humanReviewRequired: input.pluginSdkHumanReviewRequired,
    classification: input.pluginSdkClassification,
    migrationNotes: input.pluginSdkMigrationNotes,
    releaseNotesId: input.releaseNotesId,
  });
  admitPublicApiClassification({
    selected: input.publishSdk,
    alpha,
    label: 'external SDK',
    version: input.sdkVersion,
    firstPublication: input.sdkFirstPublication,
    removedSymbols: input.sdkRemovedSymbols,
    humanReviewRequired: input.sdkHumanReviewRequired,
    classification: input.sdkClassification,
    migrationNotes: input.sdkMigrationNotes,
    releaseNotesId: input.releaseNotesId,
  });
  return { admitted: true };
}

/**
 * Asks the admission above about SDK packages that are already packed. The alpha has no plan that could ask before,
 * and a refusal must not stop its other packages, so the reason is returned instead of thrown.
 *
 * @param {{
 *   channel: string; npmTag: string; approved: boolean;
 *   packages: ReadonlyArray<{ key: string; version: string; apiGovernance?: { status?: string; removedSymbolsAreBreaking?: boolean; humanReviewRequired?: boolean } | null }>;
 *   pluginSdk?: { ready?: boolean; apiClassification?: string; migrationNotes?: string };
 *   sdk?: { authReadiness?: string; authWaiver?: string; apiClassification?: string; migrationNotes?: string };
 * }} input
 */
export function resolvePackedSdkRefusal({ channel, npmTag, approved, packages, pluginSdk = {}, sdk = {} }) {
  const facts = (/** @type {string[]} */ keys) => {
    const selected = packages.filter(({ key }) => keys.includes(key));
    return { version: selected[0]?.version, selected: selected.length > 0,
      first: selected.length > 0 && selected.every(({ apiGovernance }) => apiGovernance?.status === 'dormant_pre_baseline'),
      removed: selected.some(({ apiGovernance }) => apiGovernance?.removedSymbolsAreBreaking === true),
      review: selected.some(({ apiGovernance }) => apiGovernance?.humanReviewRequired === true) };
  };
  const pair = facts(['plugin_sdk', 'plugin_ui']);
  const external = facts(['sdk']);
  try {
    admitPublicSdkPublication({
      channel, npmTag, approved, releaseNotesId: '',
      publishPluginSdk: pair.selected, pluginSdkReady: pluginSdk.ready === true, pluginSdkVersion: pair.version,
      pluginSdkFirstPublication: pair.first, pluginSdkRemovedSymbols: pair.removed, pluginSdkHumanReviewRequired: pair.review,
      pluginSdkClassification: pluginSdk.apiClassification, pluginSdkMigrationNotes: pluginSdk.migrationNotes,
      publishSdk: external.selected, sdkAuthReadiness: sdk.authReadiness, sdkAuthWaiver: sdk.authWaiver, sdkVersion: external.version,
      sdkFirstPublication: external.first, sdkRemovedSymbols: external.removed, sdkHumanReviewRequired: external.review,
      sdkClassification: sdk.apiClassification, sdkMigrationNotes: sdk.migrationNotes,
    });
    return '';
  } catch (error) {
    return (error instanceof Error ? error.message : String(error)).replace(/\s+/gu, ' ').trim();
  }
}

/**
 * Publication approval belongs to the actual release dispatch. API governance
 * may independently require a maintainer decision for a breaking public change.
 *
 * @param {{ sourcePosture?: string; externalPublicationRequiresApproval?: boolean; apiGovernance?: { humanReviewRequired?: boolean } | null }} input
 */
export function publicSdkReleaseApprovalRequired(input) {
  return input.externalPublicationRequiresApproval === true
    || input.sourcePosture === 'prepublish_hold'
    || input.apiGovernance?.humanReviewRequired === true;
}

/**
 * @param {{ packageName?: string; approvalRequired: boolean; approved: boolean }} input
 */
export function admitPublicSdkRelease(input) {
  if (input.approvalRequired && !input.approved) {
    const packageName = String(input.packageName ?? '').trim();
    throw new Error(
      `public SDK publication requires explicit maintainer approval at release dispatch${packageName ? ` (${packageName})` : ''}`,
    );
  }
  return { admitted: true };
}

/**
 * Admit one npm publication at the shared release boundary. Ordinary source
 * preparation stays unrestricted; real publication consumes the source identity
 * selected by the canonical release dispatch.
 *
 * @param {{
 *   mode: string;
 *   dryRun: boolean;
 *   authorizedSha?: string;
 *   checkedOutSha?: string;
 * }} input
 */
export function admitNpmPublication(input) {
  const mode = String(input.mode ?? '').trim();
  if (mode !== 'pack' && mode !== 'pack+publish') {
    throw new Error(`[release-admission] npm publication mode must be pack or pack+publish (got '${mode || '<empty>'}').`);
  }

  const dryRun = input.dryRun === true;
  const authorizedSha = String(input.authorizedSha ?? '').trim();
  const checkedOutSha = String(input.checkedOutSha ?? '').trim();
  const publishes = mode === 'pack+publish' && !dryRun;

  if (authorizedSha) {
    if (!FULL_COMMIT_SHA.test(authorizedSha)) {
      throw new Error('[release-admission] --authorized-sha must be exactly 40 lowercase hexadecimal characters.');
    }
    if (checkedOutSha) {
      if (!FULL_COMMIT_SHA.test(checkedOutSha)) {
        throw new Error('[release-admission] checked-out source must resolve to a full lowercase commit SHA.');
      }
      if (checkedOutSha !== authorizedSha) {
        throw new Error('[release-admission] release-dispatch source SHA does not match the checked-out source.');
      }
    }
  } else if (publishes) {
    throw new Error('[release-admission] npm publication requires a release-admitted exact source SHA (--authorized-sha).');
  }

  return { admitted: true, authorizedSha: authorizedSha || null };
}

/**
 * @param {{ checksProfile: string; environment: string; dryRun?: boolean; plannedSourceSha: string;
 * validatedSourceSha: string; ciResult: string; sourceChecksWaived?: boolean;
 * publishServerRuntimeNeeded: boolean; publishCliBinariesNeeded: boolean; publishStack?: boolean; publishRunner?: boolean;
 * risks: { mysqlContract: boolean; platformServices: boolean; trustRoots: boolean };
 * gates: { mysql: string; platform: string; trustRoots: string };
 * npmPublication?: Parameters<typeof admitNpmPublication>[0];
 * publicSdkPublication?: Parameters<typeof admitPublicSdkPublication>[0] }} input
 */
const RELEASE_ENVIRONMENTS = new Set(['dev', 'alpha', 'production']);

export function admitRelease(input) {
  // Channel expressions in release-channel.yml map anything other than dev/alpha to stable/main,
  // so an unknown environment is refused here before any of them is evaluated.
  if (!RELEASE_ENVIRONMENTS.has(input.environment)) {
    throw new Error(`release environment must be dev, alpha or production (got '${input.environment}')`);
  }
  if (input.dryRun === true) {
    return { admitted: true };
  }
  if (!input.plannedSourceSha || input.validatedSourceSha !== input.plannedSourceSha) {
    throw new Error('validated source SHA must exactly match the planned source SHA');
  }
  if (!input.sourceChecksWaived && input.ciResult !== 'success') {
    throw new Error('release publication requires successful exact-SHA CI evidence');
  }
  if (input.environment === 'production' && input.checksProfile !== 'full') {
    throw new Error('production releases require checks_profile=full');
  }
  const requiredSourceGates = resolveRequiredSourceValidationGates({
    serverRuntimeNeeded: input.publishServerRuntimeNeeded,
    cliBinariesNeeded: input.publishCliBinariesNeeded,
    stackNeeded: input.publishStack === true,
    runnerNeeded: input.publishRunner === true,
    risks: input.risks,
  });
  if (!input.sourceChecksWaived && requiredSourceGates.runMysql && input.gates.mysql !== 'success') {
    throw new Error('server runtime publication requires a successful MySQL gate');
  }
  if (!input.sourceChecksWaived && requiredSourceGates.runPlatform && input.gates.platform !== 'success') {
    throw new Error('server, CLI, stack, or Runner publication requires successful platform gates');
  }
  if (requiredSourceGates.runTrustRoots && input.gates.trustRoots !== 'success') {
    throw new Error('trust-root changes require successful installer and updater trust validation');
  }
  if (input.npmPublication) admitNpmPublication(input.npmPublication);
  if (input.publicSdkPublication) admitPublicSdkPublication(input.publicSdkPublication);
  return { admitted: true };
}

/**
 * @param {{ repoRoot: string; sourceSha: string; ciRunId?: string }} input
 */
export async function admitLocalAlphaRehearsal({ repoRoot, sourceSha, ciRunId }) {
  if (!FULL_COMMIT_SHA.test(sourceSha)) throw new Error('[release] --source-sha must be an exact lowercase commit SHA');
  const git = (/** @type {string[]} */ args) => execFileSync('git', args, { cwd: repoRoot, encoding: 'utf8' }).trim();
  if (git(['rev-parse', 'HEAD']) !== sourceSha) {
    throw new Error('[release] local rehearsal requires its exact source checked out as control');
  }
  assertCleanWorktree({ cwd: repoRoot, allowDirty: false });
  const repository = 'happier-dev/happier';
  const environment = /** @type {const} */ ('alpha');
  const sourceBranch = resolvePublicReleaseSourceRef(environment);
  const remote = await resolveAuthorizedReleaseSource({
    repoRoot, remoteUrl: `https://github.com/${repository}.git`, sourceRef: `refs/heads/${sourceBranch}`,
  });
  if (remote.sha !== sourceSha) {
    // The branch can advance while manual CI is running. Compare against the
    // observed remote commit without writing refs or fetching into this checkout.
    const relation = execFileSync('gh', ['api', `repos/${repository}/compare/${sourceSha}...${remote.sha}`, '--jq', '.status'],
      { cwd: repoRoot, encoding: 'utf8' }).trim();
    if (relation !== 'ahead') throw new Error(`[release] rehearsal source is outside origin/${sourceBranch}`);
  }
  const ci = await verifyExistingCi([
    '--repository', repository, '--source-branch', sourceBranch, '--source-sha', sourceSha, '--source-profile', 'stable',
    ...(ciRunId ? ['--run-id', ciRunId] : []),
  ]);
  return { sourceSha, controlSha: sourceSha, environment, rehearsal: true, selected: true, run: 'local', ciRunId: ci.runId };
}

/** @param {Record<string, string | undefined>} env */
export function admitReleaseFromEnvironment(env) {
  const publishPluginSdk = enabled(env.PUBLISH_PLUGIN_SDK);
  const publishSdk = enabled(env.PUBLISH_SDK);
  return admitRelease({
    checksProfile: String(env.CHECKS_PROFILE ?? ''),
    environment: String(env.DEPLOY_ENVIRONMENT ?? ''),
    dryRun: enabled(env.DRY_RUN),
    plannedSourceSha: String(env.PLANNED_SOURCE_SHA ?? ''),
    validatedSourceSha: String(env.VALIDATED_SOURCE_SHA ?? ''),
    ciResult: String(env.CI_GATE_RESULT ?? ''),
    publishServerRuntimeNeeded: enabled(env.PUBLISH_SERVER_RUNTIME_NEEDED),
    publishCliBinariesNeeded: enabled(env.PUBLISH_CLI_BINARIES_NEEDED),
    publishStack: enabled(env.PUBLISH_STACK),
    publishRunner: enabled(env.PUBLISH_RUNNER_BINARIES_NEEDED),
    sourceChecksWaived: enabled(env.WAIVE_SOURCE_CHECKS),
    risks: {
      mysqlContract: enabled(env.RISK_MYSQL_CONTRACT),
      platformServices: enabled(env.RISK_PLATFORM_SERVICES),
      trustRoots: enabled(env.RISK_TRUST_ROOTS),
    },
    gates: {
      mysql: String(env.MYSQL_GATE_RESULT ?? ''),
      platform: String(env.PLATFORM_GATE_RESULT ?? ''),
      trustRoots: String(env.TRUST_ROOT_GATE_RESULT ?? ''),
    },
    ...(!publishPluginSdk && !publishSdk ? {} : {
      publicSdkPublication: {
        channel: String(env.RELEASE_CHANNEL ?? ''),
        npmTag: String(env.NPM_TAG ?? ''),
        approved: enabled(env.APPROVE_PUBLIC_SDK_RELEASE),
        ciWaived: enabled(env.WAIVE_CI),
        releaseNotesId: String(env.RELEASE_NOTES_ID ?? ''),
        publishPluginSdk,
        pluginSdkReady: enabled(env.PLUGIN_SDK_READY),
        pluginSdkVersion: String(env.PLUGIN_SDK_VERSION ?? ''),
        pluginSdkFirstPublication: enabled(env.PLUGIN_SDK_API_FIRST_PUBLICATION),
        pluginSdkRemovedSymbols: enabled(env.PLUGIN_SDK_API_REMOVED_SYMBOLS),
        pluginSdkHumanReviewRequired: enabled(env.PLUGIN_SDK_API_HUMAN_REVIEW_REQUIRED),
        pluginSdkClassification: String(env.PLUGIN_SDK_API_CLASSIFICATION ?? ''),
        pluginSdkMigrationNotes: String(env.PLUGIN_SDK_MIGRATION_NOTES ?? ''),
        publishSdk,
        sdkAuthReadiness: String(env.SDK_AUTH_READINESS ?? ''),
        sdkAuthWaiver: String(env.SDK_AUTH_WAIVER ?? ''),
        sdkVersion: String(env.SDK_VERSION ?? ''),
        sdkFirstPublication: enabled(env.SDK_API_FIRST_PUBLICATION),
        sdkRemovedSymbols: enabled(env.SDK_API_REMOVED_SYMBOLS),
        sdkHumanReviewRequired: enabled(env.SDK_API_HUMAN_REVIEW_REQUIRED),
        sdkClassification: String(env.SDK_API_CLASSIFICATION ?? ''),
        sdkMigrationNotes: String(env.SDK_MIGRATION_NOTES ?? ''),
      },
    }),
  });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try { admitReleaseFromEnvironment(process.env); }
  catch (error) { process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`); process.exitCode = 1; }
}

/** Admission for the hosted release product graph. The channel planner and trusted gates supply
 * the exact prepared source and evidence. The graph carries their result across placements.
 * @param {Parameters<typeof admitRelease>[0] & {
 *   sourceSha: string; controlSha: string; selected: boolean; product?: string; phase?: 'candidate' | 'promote'; mutagenResult?: string; entry?: 'server-promotion';
 * }} input
 */
export function admitReleaseProduct(input) {
  const product = input.product ?? 'cli';
  const { signedEngine } = getReleaseProduct(product);
  if (input.phase !== undefined && !['candidate', 'promote'].includes(input.phase)) {
    throw new Error('[release] release product phase must be candidate or promote');
  }
  if (!FULL_COMMIT_SHA.test(input.sourceSha) || !FULL_COMMIT_SHA.test(input.controlSha)
      || input.sourceSha !== input.plannedSourceSha) {
    throw new Error('[release] product graph requires the exact admitted source and workflow control');
  }
  if (input.entry === 'server-promotion') {
    // The standalone server promotion validates its exact post-bump source in
    // validate_candidate, including the qualified-migration and contract gates.
    if (product !== 'server' || !['preview', 'production'].includes(input.environment)
        || input.validatedSourceSha !== input.sourceSha) {
      throw new Error('[release] server promotion requires its exact validated source');
    }
  } else {
    admitRelease({
      ...input,
      publishCliBinariesNeeded: input.publishCliBinariesNeeded || (product === 'cli' && input.selected),
      publishServerRuntimeNeeded: input.publishServerRuntimeNeeded || (product === 'server' && input.selected),
      publishStack: input.publishStack || (product === 'stack' && input.selected),
      publishRunner: input.publishRunner || (product === 'runner' && input.selected),
    });
  }
  if (signedEngine && input.selected && !input.dryRun && input.mutagenResult !== 'success') {
    throw new Error('[release] binary publication requires the signed Mutagen engine gate');
  }
  return input;
}
