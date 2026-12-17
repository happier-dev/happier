#!/usr/bin/env node
// @ts-check

import { execFileSync } from 'node:child_process';
import { awaitHostedRun } from '../deploy/dispatch-and-await-run.mjs';
import { assertCleanWorktree } from '../git/ensure-clean-worktree.mjs';
import { resolveAuthorizedReleaseSource } from '../github/resolve-authorized-release-source.mjs';
import { assertApprovedReleaseIntent } from './approved-release-intent.mjs';
import { buildReleaseNotesBundle, RELEASE_NOTES_SOURCE_PATH } from './release-notes/project-release-notes.mjs';
import { analyzeHotfixRelease } from './analyze-release-change.mjs';
import { computeChangedComponents } from './compute-changed-components.mjs';
import { resolveSourceBumpPlan } from './resolve-bump-plan.mjs';
import { RELEASE_PRODUCT_MANIFESTS, resolveReleaseGraphProducts } from './release-graph.mjs';
import { releaseTargets } from './component-registry.mjs';
import { selectsMobileNative } from './lib/ui-release-selection.mjs';
import { resolveDevReleasePlanningRefs } from './lib/release-planning-remote-refs.mjs';
import { resolvePublishedCandidate, validateCandidateVersions } from './verify-release-candidate-identity.mjs';
import { admitPreparedHotfix, assertCliCiWaiver, resolveReleaseCiWaiver, validateReleaseDispatchFromEnvironment, validateReleaseEntryInputs, validateReleaseOverrideReason } from './validate-release-dispatch.mjs';
import { isCiRunPending, readPendingOrSuccessfulCanonicalCiRun, requiredReleaseCiLanes, verifyCanonicalCiEvidence } from './verify-existing-ci.mjs';
import { classifyReleaseValidationRisks } from '../release-validation/release-risk.mjs';
import { resolveNormalReleaseProfile } from '../release-validation/resolve-profile.mjs';
import { defaultDistTagForChannel } from '../npm/dist-tag.mjs';

/** @param {unknown} value */
const enabled = (value) => value === true || value === 'true';

/**
 * @param {{ checksProfile: string; environment: string; publishServerRuntimeNeeded: boolean;
 * publishCliBinariesNeeded: boolean; publishStack: boolean; sourceChecksWaived: boolean;
 * risks: { mysqlContract: boolean; platformServices: boolean; trustRoots: boolean };
 * gates: { mysql: string; platform: string; trustRoots: string };
 * sourceSha: string; validatedSourceSha: string; ciGateResult: string }} input
 */
const RELEASE_ENVIRONMENTS = new Set(['dev', 'alpha', 'production']);

export function admitRelease(input, boundaries) {
  if (input.entry) return admitExactRelease(input, boundaries);
  return admitSourceEvidence(input);
}

function admitSourceEvidence(input) {
  if (!RELEASE_ENVIRONMENTS.has(input.environment)) {
    throw new Error(`release environment must be dev, alpha or production (got '${input.environment}')`);
  }
  if (!/^[0-9a-f]{40}$/u.test(input.sourceSha) || input.sourceSha !== input.validatedSourceSha) {
    throw new Error('shared source validation must match the exact planned source SHA');
  }
  if (!input.sourceChecksWaived && input.ciGateResult !== 'success') {
    throw new Error('shared exact-source CI gate must succeed');
  }
  if (input.environment === 'production' && input.checksProfile !== 'full') {
    throw new Error('production releases require checks_profile=full');
  }
  if (!input.sourceChecksWaived && input.publishServerRuntimeNeeded && input.risks.mysqlContract && input.gates.mysql !== 'success') {
    throw new Error('server runtime publication requires a successful MySQL gate');
  }
  if (!input.sourceChecksWaived && input.risks.platformServices && (input.publishServerRuntimeNeeded || input.publishCliBinariesNeeded || input.publishStack) && input.gates.platform !== 'success') {
    throw new Error('server, CLI, or stack publication requires successful platform gates');
  }
  if (input.risks.trustRoots && input.gates.trustRoots !== 'success') {
    throw new Error('trust-root changes require successful installer and updater trust validation');
  }
  return { admitted: true };
}

const SHA = /^[0-9a-f]{40}$/u;

export function assertLocalReleaseControl({ repoRoot, controlSha, hotfixBranch }) {
  const git = (...args) => execFileSync('git', args, { cwd: repoRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  assertCleanWorktree({ cwd: repoRoot, allowDirty: false });
  if (!SHA.test(controlSha) || git('rev-parse', 'HEAD') !== controlSha) {
    throw new Error('[release] HEAD must match the admitted control SHA');
  }
  return assertPushedReleaseControl({ repoRoot, controlSha, hotfixBranch });
}

export function assertPushedReleaseControl({ repoRoot, controlSha, hotfixBranch }) {
  if (!SHA.test(controlSha)) throw new Error('[release] control SHA must be a full lowercase commit SHA');
  const git = (...args) => execFileSync('git', args, { cwd: repoRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const branches = ['dev', 'main'];
  if (hotfixBranch) {
    if (!hotfixBranch.startsWith('hotfix/')) throw new Error('[release] invalid admitted hotfix branch');
    git('check-ref-format', `refs/heads/${hotfixBranch}`);
    branches.push(hotfixBranch);
  }
  const tips = git('ls-remote', '--heads', 'origin', ...branches.map((branch) => `refs/heads/${branch}`))
    .split('\n').map((line) => line.split(/\s+/u)[0]).filter((sha) => SHA.test(sha));
  if (tips.includes(controlSha)) return controlSha;
  if (tips.length) {
    const history = git('rev-parse', '--is-shallow-repository') === 'true' ? ['--unshallow'] : [];
    git('fetch', '--no-tags', ...history, 'origin', ...tips);
  }
  for (const tip of tips) {
    try {
      git('merge-base', '--is-ancestor', controlSha, tip);
      return controlSha;
    } catch (error) {
      if (error.status !== 1) throw error;
    }
  }
  throw new Error('[release] admitted control SHA must be reachable from origin/dev, origin/main or the admitted hotfix branch');
}

function assertNoHostedCoordinator(repository, environment) {
  const titles = execFileSync('gh', [
    'api', '--paginate', `repos/${repository}/actions/workflows/release.yml/runs?status=in_progress`,
    '--jq', '.workflow_runs[].display_title',
  ], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim().split('\n');
  const overlap = titles.some((title) => title.startsWith('RELEASE — Publish')
    && (environment === 'dev' ? title.endsWith('(dev)') : !title.endsWith('(dev)')));
  if (overlap) throw new Error(`[release] a hosted coordinator is already running for ${environment}`);
}

async function admitExactRelease(input, {
  dispatchSourceValidation, deferSourceEvidence = false, unsignedBuildOnly = false, devPlanningRefs, canonicalCiRunnerRetry,
} = {}) {
  const { entry, repository, environment, sourceSha, repoRoot, controlSha } = input;
  const ciRunId = String(input.ciRunId ?? '');
  if (!/^[\w.-]+\/[\w.-]+$/u.test(repository) || !SHA.test(sourceSha)) {
    throw new Error('[release] admission requires a repository and exact source SHA');
  }
  if (!['local', 'hosted', 'node'].includes(entry) || !['dev', 'production'].includes(environment)
      || !(environment === 'dev' ? input.profile === 'integrated' : ['stable', 'hotfix'].includes(input.profile))) {
    throw new Error('[release] unsupported release entry, environment or validation profile');
  }
  const dev = environment === 'dev';
  const nodeIngress = entry === 'node';
  let dispatch = input.dispatch;
  if (entry === 'local' && !dev) {
    if (!input.approvedIntent) throw new Error('[release] production requires a hmaint-approved operation');
    assertApprovedReleaseIntent(input.dispatchPlan, input.approvedIntent, ciRunId, input.resumeBindings);
    const approvedTransport = input.dispatchPlan.hostedDispatch;
    const grant = approvedTransport.inputs;
    if (repository !== approvedTransport.repository || environment !== grant.environment
      || input.profile !== grant.validation_profile || sourceSha !== grant.authorized_promotion_source_sha
      || controlSha !== grant.workflow_control_sha || input.operationId !== grant.hmaint_operation_id) {
      throw new Error('[release] local request differs from the approved release binding');
    }
    dispatch = validateReleaseDispatchFromEnvironment(Object.fromEntries(
      Object.entries(grant).map(([key, value]) => [key.toUpperCase(), value]),
    ));
  }
  if (entry === 'local' && dev) {
    const unsupported = input.deployTargets?.find((target) => !releaseTargets.includes(target));
    if (unsupported !== undefined) throw new Error(`--deploy-targets contains unsupported target '${unsupported}' (supported: ${releaseTargets.join(',')})`);
  }
  const hotfix = input.profile === 'hotfix';
  const waiveCi = dispatch ? dispatch.overrides.waiveCi : input.sourceChecksWaived === true;
  const planned = { ...input, dispatch };
  const sourceProfile = dev ? 'stable' : input.profile;
  let selection = nodeIngress || dispatch ? null : resolveReleaseGraphProducts(planned);
  if (waiveCi && dev) throw new Error('[release] only production releases may waive CI');
  const resumesCli = input.resumeNodeIds?.some((id) => id.startsWith('cli:')) === true;
  if (dispatch) assertCliCiWaiver(waiveCi, resumesCli || input.resumeNpmProducts?.includes('cli') === true || Boolean(input.resumeVersions?.cli));
  const ciWaiver = dispatch ? dispatch.ciWaiver : resolveReleaseCiWaiver({
    waiveCi,
    publishCli: nodeIngress ? input.publishCliBinariesNeeded
      : selection.products.cli || selection.npmProducts.cli || resumesCli,
    validationProfile: input.profile,
    reason: validateReleaseOverrideReason(input.overrideReason, waiveCi),
  });
  if (!ciWaiver && !/^[1-9][0-9]*$/u.test(ciRunId)) {
    throw new Error('[release] admission requires a canonical CI run ID');
  }
  if (dev && !nodeIngress) {
    validateReleaseEntryInputs({ channel: 'dev', source_ref: sourceSha, ci_run_id: ciRunId });
  }
  const sourceBranch = dispatch?.sourceBranch ?? dispatch?.sourceRef ?? input.sourceBranch ?? 'dev';
  const promotionSourceRef = hotfix ? sourceSha : sourceBranch;
  if (entry === 'local' && !hotfix) assertLocalReleaseControl({ repoRoot, controlSha });
  const source = await resolveAuthorizedReleaseSource({
    repoRoot, remoteUrl: 'origin', sourceRef: hotfix ? promotionSourceRef : `refs/heads/${promotionSourceRef}`,
    authorizedSha: sourceSha, allowSourceAncestor: true,
  });
  if (dev && !nodeIngress) {
    const { head, rollingSources } = devPlanningRefs ?? resolveDevReleasePlanningRefs(repoRoot);
    for (const sha of new Set(rollingSources.filter(Boolean))) {
      if (sha === source.sha) continue;
      try {
        execFileSync('git', ['merge-base', '--is-ancestor', sha, source.sha], { cwd: repoRoot, stdio: 'pipe' });
      } catch (error) {
        if (error.status !== 1) throw error;
        throw new Error(`[release] refusing a non-forward dev promotion from ${sha} to ${source.sha}`);
      }
    }
    const baseline = rollingSources.at(-1) ?? execFileSync('git', ['rev-list', '--max-parents=0', source.sha], {
      cwd: repoRoot, encoding: 'utf8',
    }).trim().split('\n').at(-1);
    const risks = input.risks ?? computeChangedComponents({ repoRoot, head: source.sha, baseRefs: [baseline] }).risks;
    Object.assign(planned, {
      devHeadSha: head, risks: { ...risks, mysqlContract: false, platformServices: false },
      releaseMessage: 'Automated nightly dev release.', expoReleaseMessage: 'Automated nightly dev release.',
    });
  }
  const ciExpected = {
    repoRoot, repository, sourceSha: source.sha, sourceBranch, runId: ciRunId,
    releaseKind: hotfix ? 'hotfix' : environment,
    sourceProfile, requiredLanes: requiredReleaseCiLanes(input.profile), requiredGates: input.requiredGates,
  };
  const pinnedDev = dev && (!input.inputs || input.nightly || input.inputs.source_ref || input.resumeNodeIds);
  const allowPendingCi = (hotfix || pinnedDev) && (nodeIngress ? unsignedBuildOnly : deferSourceEvidence);
  const ciRun = !ciWaiver && allowPendingCi
    ? readPendingOrSuccessfulCanonicalCiRun(ciExpected) : undefined;
  const ciPending = ciRun && isCiRunPending(ciRun);
  const ci = ciWaiver || ciPending ? null : await verifyCanonicalCiEvidence(ciExpected, ciRun);
  const ciBranch = (ciRun ?? ci)?.head_branch;
  const hotfixBranch = hotfix && typeof ciBranch === 'string' && ciBranch.startsWith('hotfix/') ? ciBranch : undefined;
  if (entry === 'local') {
    if (hotfix) {
      assertLocalReleaseControl({ repoRoot, controlSha, hotfixBranch });
      const { base, head, hotfixScope } = await analyzeHotfixRelease({
        repositoryRoot: repoRoot, baseRef: dispatch.baseRef, head: source.sha, repository,
      });
      dispatch = planned.dispatch = admitPreparedHotfix(dispatch, {
        base, head, hotfixScope, baseRef: dispatch.baseRef,
      });
    }
    if (!dev && (selectsMobileNative(dispatch.uiExpoAction) || input.resumeNodeIds?.some((id) => /^mobile:(build|submit|testflight|publish-app-store|publish-apk)/u.test(id)))) {
      throw new Error('[release] production native releases require the hosted coordinator for store baseline evidence');
    }
    assertNoHostedCoordinator(repository, environment);
  }
  if (dispatch && !input.resumeNodeIds) {
    const facts = resolveSourceBumpPlan({ repoRoot, environment, sourceSha: source.sha, dispatch, resumeVersions: input.resumeVersions });
    Object.assign(planned, facts, {
      bumpPlan: { ...facts.bumpPlan, ...input.bumpPlan },
      resumeVersions: { ...facts.resumeVersions, ...input.resumeVersions },
      risks: { ...facts.risks, ...input.risks },
    });
  }
  if (nodeIngress) {
    // The guard ran on the protected workflow ref. Execution can use an older
    // admitted commit after proving it belongs to a release control branch.
    if (execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoRoot, encoding: 'utf8' }).trim() !== controlSha) {
      assertPushedReleaseControl({ repoRoot, controlSha, hotfixBranch });
    }
    if (!ciWaiver || unsignedBuildOnly) return {
      ...input, sourceSha: source.sha, promotionSourceRef, ci, ciWaiver, ciRunId: ciWaiver ? undefined : ciRunId,
      sourceContractsResult: input.context.sourceContractsResult, trustRootsResult: input.context.trustRootsResult,
    };
  }
  const { checksProfile } = resolveNormalReleaseProfile(input.profile);
  let risks = planned.risks ?? {};
  if (!planned.risks && !dev) {
    const base = await resolveAuthorizedReleaseSource({ repoRoot, remoteUrl: 'origin', sourceRef: dispatch?.baseRef ?? 'main' });
    execFileSync('git', ['fetch', '--no-tags', 'origin', base.sha], { cwd: repoRoot, stdio: 'pipe' });
    const paths = execFileSync('git', ['diff', '--name-only', base.sha, source.sha], { cwd: repoRoot, encoding: 'utf8' });
    risks = classifyReleaseValidationRisks(paths.split('\n'));
  }
  if (!nodeIngress) selection ??= resolveReleaseGraphProducts(planned);
  const products = selection?.products ?? {};
  if (dispatch && input.releaseNotesId && !input.dryRun) {
    const readSource = (path) => execFileSync('git', ['show', `${source.sha}:${path}`], {
      cwd: repoRoot, encoding: 'utf8', maxBuffer: Infinity,
    });
    const components = { ui: RELEASE_PRODUCT_MANIFESTS.mobile, cli: RELEASE_PRODUCT_MANIFESTS.cli,
      stack: RELEASE_PRODUCT_MANIFESTS.stack, server: RELEASE_PRODUCT_MANIFESTS.server };
    const notes = buildReleaseNotesBundle(readSource(RELEASE_NOTES_SOURCE_PATH), {
      releaseId: input.releaseNotesId, sourceSha: source.sha,
      componentVersions: Object.fromEntries(Object.entries(components).map(([id, path]) => [id, JSON.parse(readSource(path)).version])),
    });
    planned.releaseMessage = notes.projections.github.markdown;
    planned.expoReleaseMessage = notes.projections.expo.message;
  }
  const request = { ...planned, sourceBranch, sourceSha: source.sha, promotionSourceRef,
    risks, ciWaiver, ciRunId: ciWaiver ? undefined : ciRunId };
  const bindSourceEvidence = (evidence) => {
    if (evidence && evidence.validatedSourceSha !== source.sha) {
      throw new Error('shared source validation must match the exact planned source SHA');
    }
    return evidence;
  };
  const suppliedEvidence = bindSourceEvidence(input.sourceValidation);

  async function startSourceValidation(verifiedCi) {
    const reuse = verifiedCi?.sourceSuiteReuse ?? {};
    const needs = {
      contracts: reuse.source_contracts_production !== 'success',
      mysql: !ciWaiver && risks.mysqlContract && products.server && reuse.mysql_result !== 'success',
      platform: !ciWaiver && risks.platformServices && (products.cli || products.stack || products.server) && reuse.platform_result !== 'success',
      trustRoots: risks.trustRoots && reuse.trust_roots_result !== 'success',
    };
    const accept = (evidence) => {
      const checkedContracts = evidence?.sourceContractsResult === 'success' ? 'success' : reuse.source_contracts_production;
      const sourceContractsResult = nodeIngress ? input.context.sourceContractsResult : checkedContracts;
      // A waived node inherits the coordinator's hosted source-validation result.
      if (sourceContractsResult !== 'success' && !(ciWaiver && nodeIngress)) {
        throw new Error('[release] exact-source release contract evidence is required');
      }
      const trustRootsResult = nodeIngress ? input.context.trustRootsResult : evidence?.gates?.trustRoots ?? reuse.trust_roots_result;
      admitSourceEvidence({
        ...input, risks, checksProfile,
        publishCliBinariesNeeded: products.cli, publishStack: products.stack, publishServerRuntimeNeeded: products.server,
        validatedSourceSha: source.sha, sourceChecksWaived: Boolean(ciWaiver), ciGateResult: verifiedCi ? 'success' : 'WAIVED',
        gates: {
          mysql: evidence?.gates?.mysql ?? reuse.mysql_result,
          platform: evidence?.gates?.platform ?? reuse.platform_result,
          trustRoots: trustRootsResult,
        },
      });
      return { ci: verifiedCi, sourceContractsResult, trustRootsResult,
        sourceBinarySmokeValidated: !ciWaiver && (input.sourceBinarySmokeValidated ?? reuse.binary_smoke_production === 'success') };
    };
    if (!suppliedEvidence && dispatchSourceValidation && !nodeIngress && Object.values(needs).some(Boolean)) {
      const awaitEvidence = await dispatchSourceValidation({
        sourceSha: source.sha, sourceBranch, profile: sourceProfile, needs, reuse,
      });
      return { verifySource: async () => accept(bindSourceEvidence(await awaitEvidence())) };
    }
    return accept(suppliedEvidence);
  }

  if (ciPending) {
    const run = { id: Number(ciRunId), url: `https://github.com/${repository}/actions/runs/${ciRunId}` };
    return { ...request, verifySource: async () => {
      console.log(`[release] Canonical CI ${run.url}`);
      await awaitHostedRun(run, { repository, runnerRetry: canonicalCiRunnerRetry });
      // Re-read the completed run and its artifact through the strict verifier.
      const evidence = await startSourceValidation(await verifyCanonicalCiEvidence(ciExpected));
      return evidence.verifySource ? evidence.verifySource() : evidence;
    } };
  }
  const evidence = await startSourceValidation(ci);
  return { ...request, ...(evidence.verifySource && !deferSourceEvidence ? await evidence.verifySource() : evidence) };
}

export async function admitNpmRelease(input, { resolveCandidate = resolvePublishedCandidate } = {}) {
  const tag = defaultDistTagForChannel(input.environment);
  if (input.tag !== undefined && input.tag !== tag) {
    throw new Error(`[release] npm dist-tag must be ${tag} for ${input.environment}`);
  }
  const products = ['cli', 'stack', 'server'];
  if (Object.keys(input.versions).some((id) => !products.includes(id))) {
    throw new Error('[release] npm requested an unsupported candidate');
  }
  const { versions } = validateCandidateVersions({ channel: input.environment, versions: input.versions });
  const selected = products.filter((product) => versions[product]);
  if (!selected.length) throw new Error('[release] npm requires an immutable candidate');
  await Promise.all(selected.map(async (product) => {
    const candidate = await resolveCandidate({
      product, repository: input.repository, channel: input.environment, version: versions[product], sourceSha: input.sourceSha,
    });
    if (candidate?.version !== versions[product] || candidate?.sourceSha !== input.sourceSha) {
      throw new Error(`[release] npm version ${product}@${versions[product]} has no matching verified immutable candidate`);
    }
  }));
  return { tag, versions };
}
