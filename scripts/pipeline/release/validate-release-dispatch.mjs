#!/usr/bin/env node
// @ts-check

import { resolveAuthorizedReleaseSource } from '../github/resolve-authorized-release-source.mjs';
import { appendFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { assertReleaseRingActive } from './lib/public-release-rings.mjs';
import { resolveRemoteReleasePlanningRefs } from './lib/release-planning-remote-refs.mjs';
import { analyzeHotfixRelease, resolveHotfixReleasePlan, validateHotfixBaseRef } from './analyze-release-change.mjs';
import { resolvePackagePublicationTargets } from './resolve-bump-plan.mjs';
import { releaseTargets } from './component-registry.mjs';
import { validateReleaseValidationRefinements } from '../release-validation/resolve-validation-plan.mjs';

export const RELEASE_CONTROL_BRANCHES = Object.freeze(['dev', 'preview', 'main']);

const SHA = /^[0-9a-f]{40}$/u;
const OPERATION = /^rel_[A-Za-z0-9_-]{8,80}$/u;
const ATTEMPT = /^attempt_[1-9][0-9]*$/u;
const RELEASE_NOTES = /^[a-z0-9][a-z0-9._-]*$/u;
const UI_EXPO_ACTIONS = new Set(['none', 'ota', 'native', 'native_submit', 'full']);
const DESKTOP_MODES = new Set(['none', 'build_only', 'build_and_publish']);
const OVERRIDE_REASON_MAX = 500;

/** @param {unknown} value */
const text = (value) => String(value ?? '').trim();

function csv(value, label) {
  const raw = text(value);
  if (!raw) return [];
  const values = raw.split(',').map((item) => item.trim());
  if (values.some((item) => !/^[a-z0-9-]+$/u.test(item)) || new Set(values).size !== values.length) {
    throw new Error(`${label} must be a unique comma-separated list of validation suite IDs.`);
  }
  return values;
}

/** Root dispatch policy: dev cannot carry standard-release intent or overrides.
 * @param {Record<string, unknown>} inputs
 */
export function validateReleaseEntryInputs(inputs) {
  if (inputs.channel !== 'dev') {
    if (text(inputs.channel) && inputs.channel !== 'production') throw new Error('Unsupported release channel.');
    if (!OPERATION.test(text(inputs.hmaint_operation_id)) || !ATTEMPT.test(text(inputs.hmaint_attempt_id))) {
      throw new Error('Non-dev dispatch requires hmaint operation and attempt fields.');
    }
    if (text(inputs.source_ref)) throw new Error('source_ref is only supported for dev.');
    return;
  }
  const allowed = new Set(['channel', 'source_ref', 'ci_run_id', 'resume_run_id']);
  const neutral = { validation_profile: 'integrated', ui_expo_action: 'none', desktop_mode: 'none' };
  for (const [key, value] of Object.entries(inputs)) {
    if (allowed.has(key) || value === '' || value === false || value == null || neutral[key] === value) continue;
    throw new Error(`Manual dev does not accept ${key}.`);
  }
  const source = text(inputs.source_ref), ci = text(inputs.ci_run_id), resume = text(inputs.resume_run_id);
  if (source && !SHA.test(source)) throw new Error('Dev source_ref must be an exact lowercase 40-character SHA.');
  if (source && !ci) throw new Error('Dev source_ref requires its canonical ci_run_id.');
  if (ci && !/^[1-9][0-9]*$/u.test(ci)) throw new Error('Dev ci_run_id must be a positive run ID.');
  if (resume && !/^[1-9][0-9]*$/u.test(resume)) throw new Error('Dev resume_run_id must be a positive run ID.');
}

/** @param {string} action */
export function resolveReleasePromotionSourceBranch(action) {
  return action === 'release preview to main' || action === 'reset main from preview' ? 'preview' : 'dev';
}

/** The public owner of release target/confirmation/source intent, shared by CLI and hosted admission. */
export function resolveReleasePromotionIntent({ environment, confirm }) {
  if (environment === 'preview' || environment === 'preview-and-production') assertReleaseRingActive('preview');
  const sourceBranch = resolveReleasePromotionSourceBranch(confirm);
  if (environment === 'dev' && confirm === 'release dev to dev') return { target: environment, sourceBranch, mode: 'dev_release' };
  if (environment === 'preview' && confirm === 'release dev to preview') return { target: environment, sourceBranch, mode: 'preview_release' };
  if (environment === 'preview-and-production' && confirm === 'release dev to preview and main') return { target: environment, sourceBranch, mode: 'combined_release' };
  if (environment === 'production') {
    const modes = new Map([
      ['release preview to main', 'promote_main_from_preview_fast_forward'],
      ['reset main from preview', 'promote_main_from_preview_reset'],
      ['release dev to main', 'promote_main_from_dev_fast_forward'],
      ['reset main from dev', 'promote_main_from_dev_reset'],
    ]);
    const mode = modes.get(confirm);
    if (mode) return { target: environment, sourceBranch, mode };
  }
  throw new Error(`Confirmation mismatch or unsupported release environment: ${environment} / ${confirm}`);
}

/** @param {boolean} waiveCi @param {boolean} publishCli */
export function assertCliCiWaiver(waiveCi, publishCli) {
  if (waiveCi && publishCli) throw new Error('waive_ci cannot be used when CLI is selected. Supply successful exact-SHA CI evidence.');
}

/** @param {unknown} reason @param {boolean} required */
export function validateReleaseOverrideReason(reason, required) {
  const overrideReason = text(reason);
  if (required && !overrideReason) {
    throw new Error('override_reason is required when CI or validation evidence is waived.');
  }
  if (overrideReason.length > OVERRIDE_REASON_MAX || /[\r\n]/u.test(overrideReason)) {
    throw new Error(`override_reason must be a single line of at most ${OVERRIDE_REASON_MAX} characters.`);
  }
  return overrideReason;
}

/** @param {{waiveCi: boolean, publishCli: boolean, validationProfile?: string, reason: string}} input */
export function resolveReleaseCiWaiver({ waiveCi, publishCli, validationProfile, reason }) {
  assertCliCiWaiver(waiveCi, publishCli);
  // Hotfixes always require their exact canonical push CI.
  if (waiveCi && validationProfile !== 'hotfix') return { status: 'WAIVED', reason };
}

/**
 * @param {{ authorizedPromotionSourceSha?: string; resumeRunId?: string; operationId?: string;
 * attemptId?: string; releaseNotesId?: string; confirm?: string;
 * deployTargets?: string; uiExpoAction?: string; desktopMode?: string;
 * validationProfile?: string; hotfixBaseRef?: string;
 * environment?: string; dryRun?: boolean; eventName?: string; refName?: string;
 * qualifiedV4ActivationApproval?: boolean; waiveCi?: boolean; includeValidationSuites?: string;
 * waiveValidationSuites?: string; overrideReason?: string }} input
 */
export function validateReleaseDispatch(input) {
  const authorizedSha = text(input.authorizedPromotionSourceSha);
  const resumeRunId = text(input.resumeRunId);
  const operationId = text(input.operationId);
  const attemptId = text(input.attemptId);
  const releaseNotesId = text(input.releaseNotesId);
  const confirm = text(input.confirm);
  const environment = text(input.environment);
  const dryRun = input.dryRun === true;
  const refinements = validateReleaseValidationRefinements({
    includeSuiteIds: csv(input.includeValidationSuites, 'include_validation_suites'),
    waiveSuiteIds: csv(input.waiveValidationSuites, 'waive_validation_suites'),
  });
  const waiveCi = input.waiveCi === true;
  const overrideReason = validateReleaseOverrideReason(input.overrideReason, waiveCi || refinements.waiveSuiteIds.length > 0);

  if (resumeRunId && !/^\d+$/u.test(resumeRunId)) throw new Error('Resume run ID must contain only decimal digits.');
  if (!dryRun && !authorizedSha) throw new Error('authorized_promotion_source_sha is required when dry_run is false.');
  if (authorizedSha && !SHA.test(authorizedSha)) throw new Error('authorized_promotion_source_sha must be exactly 40 lowercase hexadecimal characters.');
  if (operationId && !OPERATION.test(operationId)) throw new Error('hmaint_operation_id has an invalid format.');
  if (operationId && !ATTEMPT.test(attemptId)) throw new Error('hmaint_attempt_id must match attempt_<positive integer>.');
  if (!RELEASE_NOTES.test(releaseNotesId)) throw new Error('release_notes_id has an invalid format.');
  if (input.qualifiedV4ActivationApproval === true) throw new Error('Qualified V4 activation is not implemented on this release line.');

  if (!['preview', 'production'].includes(environment)) throw new Error(`Unsupported release environment: ${environment}`);
  const { mode, sourceBranch } = resolveReleasePromotionIntent({ environment, confirm });
  const hotfix = input.validationProfile === 'hotfix';
  if (hotfix && !authorizedSha) throw new Error('A hotfix requires the exact prepared source SHA, including dry runs.');
  if (hotfix && environment !== 'production') throw new Error('A hotfix uses the stable production channel.');
  const sourceRef = hotfix ? authorizedSha : sourceBranch;
  const baseRef = input.validationProfile === 'hotfix' ? validateHotfixBaseRef(text(input.hotfixBaseRef))
    : environment === 'production' ? 'main' : 'preview';
  const compareLabel = `${baseRef}..${sourceRef}`;

  if (input.eventName === 'workflow_dispatch' && !RELEASE_CONTROL_BRANCHES.includes(text(input.refName))) {
    throw new Error(`Refusing workflow_dispatch from untrusted ref '${text(input.refName)}'.`);
  }
  const deployTargets = text(input.deployTargets).toLowerCase().replaceAll(/\s/gu, '').split(',').filter(Boolean);
  for (const target of deployTargets) {
    if (!releaseTargets.includes(target)) throw new Error(`Unknown deploy_targets entry: '${target}'.`);
  }
  const ciWaiver = resolveReleaseCiWaiver({
    waiveCi, publishCli: resolvePackagePublicationTargets(deployTargets).publishCli,
    validationProfile: input.validationProfile, reason: overrideReason,
  });
  const uiExpoAction = text(input.uiExpoAction) || 'none';
  const desktopMode = text(input.desktopMode) || 'none';
  if (!UI_EXPO_ACTIONS.has(uiExpoAction)) throw new Error(`Unknown ui_expo_action: '${uiExpoAction}'.`);
  if (!DESKTOP_MODES.has(desktopMode)) throw new Error(`Unknown desktop_mode: '${desktopMode}'.`);
  if (!deployTargets.includes('ui') && uiExpoAction !== 'none') {
    throw new Error('ui_expo_action requires deploy_targets to include ui.');
  }
  if (!deployTargets.includes('ui') && desktopMode !== 'none') {
    throw new Error('desktop_mode requires deploy_targets to include ui.');
  }
  return {
    mode, sourceRef, ...(hotfix ? {sourceBranch} : {}), baseRef, compareLabel, deployTargets, uiExpoAction, desktopMode,
    ...(ciWaiver && { ciWaiver }),
    overrides: {
      waiveCi,
      includeValidationSuiteIds: refinements.includeSuiteIds,
      waiveValidationSuiteIds: refinements.waiveSuiteIds,
      reason: overrideReason,
    },
  };
}

/** @param {Record<string, string | undefined>} env */
export function validateReleaseDispatchFromEnvironment(env) {
  const result = validateReleaseDispatch({
    authorizedPromotionSourceSha: env.AUTHORIZED_PROMOTION_SOURCE_SHA,
    resumeRunId: env.RESUME_RUN_ID,
    operationId: env.HMAINT_OPERATION_ID,
    attemptId: env.HMAINT_ATTEMPT_ID,
    releaseNotesId: env.RELEASE_NOTES_ID,
    confirm: env.CONFIRM,
    deployTargets: env.DEPLOY_TARGETS,
    uiExpoAction: env.UI_EXPO_ACTION,
    desktopMode: env.DESKTOP_MODE,
    environment: env.ENVIRONMENT,
    validationProfile: env.VALIDATION_PROFILE,
    hotfixBaseRef: env.HOTFIX_BASE_REF,
    dryRun: env.DRY_RUN === 'true',
    eventName: env.GITHUB_EVENT_NAME,
    refName: env.GITHUB_REF_NAME,
    qualifiedV4ActivationApproval: env.QUALIFIED_V4_ACTIVATION_APPROVAL === 'true',
    waiveCi: env.WAIVE_CI === 'true',
    includeValidationSuites: env.INCLUDE_VALIDATION_SUITES,
    waiveValidationSuites: env.WAIVE_VALIDATION_SUITES,
    overrideReason: env.OVERRIDE_REASON,
  });
  return { ...result, forceDeploy: env.FORCE_DEPLOY === 'true',
    publishUiWeb: env.VALIDATION_PROFILE === 'hotfix' && env.RELEASE_DISPATCH_ADMITTED !== 'true'
      ? env.HOTFIX_PUBLISH_UI_WEB === 'true' : env.PUBLISH_UI_WEB !== 'false' };
}

/** Hosted admission uses the same canonical analysis as the public planner. */
export async function admitHostedReleaseDispatch(env, repositoryRoot = process.cwd()) {
  const result = validateReleaseDispatchFromEnvironment(env);
  if (env.VALIDATION_PROFILE !== 'hotfix' || env.RELEASE_DISPATCH_ADMITTED === 'true') return {
    ...result, baseSha: text(env.PLANNING_BASE_SHA) || (env.RELEASE_DISPATCH_ADMITTED === 'true' ? ''
      : resolveRemoteReleasePlanningRefs({repoRoot: repositoryRoot, branchNames: [result.baseRef], tagPrefixes: []}).branches[result.baseRef]),
    uiExpoAction: text(env.UI_EXPO_ACTION) || 'none',
    desktopMode: text(env.DESKTOP_MODE) || 'none',
  };
  const source = await resolveAuthorizedReleaseSource({
    repoRoot: repositoryRoot, remoteUrl: 'origin', sourceRef: result.sourceRef,
    authorizedSha: text(env.AUTHORIZED_PROMOTION_SOURCE_SHA), allowSourceAncestor: true,
  });
  const analysis = await analyzeHotfixRelease({ repositoryRoot, baseRef: result.baseRef, head: source.sha, repository: env.GITHUB_REPOSITORY });
  return { ...result, baseSha: analysis.base, ...resolveHotfixReleasePlan(analysis, result.deployTargets, {uiExpoAction: text(env.UI_EXPO_ACTION), desktopMode: text(env.DESKTOP_MODE),
    prepared: Boolean(text(env.HMAINT_OPERATION_ID)), publishUiWeb: result.publishUiWeb }) };
}

export async function main() {
  const result = await admitHostedReleaseDispatch(process.env);
  if (process.env.GITHUB_OUTPUT) {
    await appendFile(process.env.GITHUB_OUTPUT, [
      `mode=${result.mode}`, `source_ref=${result.sourceRef}`, `source_branch=${result.sourceBranch ?? result.sourceRef}`,
      `base_ref=${result.baseRef}`, `base_sha=${result.baseSha}`, `compare_label=${result.compareLabel}`,
      `deploy_targets=${result.deployTargets.join(',')}`, `ui_expo_action=${result.uiExpoAction}`,
      `desktop_mode=${result.desktopMode}`, `publish_ui_web=${result.publishUiWeb}`,
      `waive_ci=${Boolean(result.ciWaiver)}`, '',
    ].join('\n'), 'utf8');
  } else {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().catch((error) => { process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`); process.exitCode = 1; });
}
