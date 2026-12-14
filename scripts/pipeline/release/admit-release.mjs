#!/usr/bin/env node
// @ts-check

import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { assertCleanWorktree } from '../git/ensure-clean-worktree.mjs';
import { resolveAuthorizedReleaseSource } from '../github/resolve-authorized-release-source.mjs';
import { assertApprovedReleaseIntent } from './approved-release-intent.mjs';
import { resolvePublishedCandidate, validateCandidateVersions } from './verify-release-candidate-identity.mjs';
import { validateReleaseDispatchFromEnvironment, validateReleaseEntryInputs } from './validate-release-dispatch.mjs';
import { requiredReleaseCiLanes, verifyCanonicalCiEvidence } from './verify-existing-ci.mjs';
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

export function admitRelease(input) {
  if (input.entry) return admitExactRelease(input);
  return admitSourceEvidence(input);
}

function admitSourceEvidence(input) {
  // Channel expressions in release-channel.yml map anything other than dev/alpha to stable/main,
  // so an unknown environment is refused here before any of them is evaluated.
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
  if (tips.length) git('fetch', '--no-tags', 'origin', ...tips);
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

async function admitExactRelease(input) {
  const { entry, repository, environment, sourceSha, ciRunId, repoRoot, controlSha } = input;
  const legacyWaiver = entry === 'hosted' && environment === 'production' && input.legacyTail === true
    && input.sourceChecksWaived === true && !ciRunId;
  if (!/^[\w.-]+\/[\w.-]+$/u.test(repository) || !SHA.test(sourceSha)
      || (!legacyWaiver && !/^[1-9][0-9]*$/u.test(String(ciRunId)))) {
    throw new Error('[release] admission requires a repository, exact source SHA and canonical CI run ID');
  }
  if (!['local', 'hosted', 'node'].includes(entry) || !['dev', 'production'].includes(environment)
      || !(environment === 'dev' ? input.profile === 'integrated' : ['stable', 'hotfix'].includes(input.profile))) {
    throw new Error('[release] unsupported release entry, environment or validation profile');
  }
  if (legacyWaiver) {
    // The existing channel already admitted the exact source. The graph can
    // consume this projection only when it selects no executable nodes.
    const { checksProfile } = resolveNormalReleaseProfile(input.profile);
    admitSourceEvidence({
      ...input, checksProfile,
      validatedSourceSha: input.sourceValidation?.validatedSourceSha,
      gates: input.sourceValidation?.gates,
    });
    return { ...input, ci: null };
  }
  const dev = environment === 'dev';
  const nodeIngress = entry === 'node';
  let dispatch;
  if (entry === 'local' && !dev) {
    if (!input.approvedIntent) throw new Error('[release] production requires a hmaint-approved operation');
    assertApprovedReleaseIntent(input.dispatchPlan, input.approvedIntent, String(ciRunId), input.resumeBindings);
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
  } else if (dev && !nodeIngress) {
    validateReleaseEntryInputs({ channel: 'dev', source_ref: sourceSha, ci_run_id: String(ciRunId) });
  }
  const sourceBranch = dispatch?.sourceBranch ?? dispatch?.sourceRef ?? input.sourceBranch ?? 'dev';
  const hotfix = input.profile === 'hotfix';
  const promotionSourceRef = hotfix ? sourceSha : sourceBranch;
  if (entry === 'local' && !hotfix) assertLocalReleaseControl({ repoRoot, controlSha });
  const source = await resolveAuthorizedReleaseSource({
    repoRoot, remoteUrl: 'origin', sourceRef: hotfix ? promotionSourceRef : `refs/heads/${promotionSourceRef}`,
    authorizedSha: sourceSha, allowSourceAncestor: true,
  });
  const ci = await verifyCanonicalCiEvidence({
    repository, sourceSha: source.sha, sourceBranch, runId: String(ciRunId),
    sourceProfile: input.profile, requiredLanes: requiredReleaseCiLanes(input.profile), requiredGates: input.requiredGates,
  });
  const hotfixBranch = hotfix && ci.head_branch?.startsWith('hotfix/') ? ci.head_branch : undefined;
  if (entry === 'local') {
    if (hotfix) assertLocalReleaseControl({ repoRoot, controlSha, hotfixBranch });
    assertNoHostedCoordinator(repository, environment);
  }
  if (nodeIngress) {
    // The guard ran on the protected workflow ref. Execution can use an older
    // admitted commit after proving it belongs to a release control branch.
    if (execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoRoot, encoding: 'utf8' }).trim() !== controlSha) {
      assertPushedReleaseControl({ repoRoot, controlSha, hotfixBranch });
    }
    return { ...input, sourceSha: source.sha, promotionSourceRef, ci };
  }
  const policy = dev ? 'preview' : 'production';
  const { checksProfile } = resolveNormalReleaseProfile(input.profile);
  let risks = input.risks ?? {};
  if (!input.risks && !dev) {
    const base = await resolveAuthorizedReleaseSource({ repoRoot, remoteUrl: 'origin', sourceRef: dispatch?.baseRef ?? 'main' });
    execFileSync('git', ['fetch', '--no-tags', 'origin', base.sha], { cwd: repoRoot, stdio: 'pipe' });
    const paths = execFileSync('git', ['diff', '--name-only', base.sha, source.sha], { cwd: repoRoot, encoding: 'utf8' });
    risks = classifyReleaseValidationRisks(paths.split('\n'));
  }
  const publishCliBinariesNeeded = dev || input.bumpPlan?.publish_cli_binaries === 'true' || (dispatch?.deployTargets ?? input.deployTargets ?? []).includes('cli');
  const evidence = input.sourceValidation;
  const reuse = ci.sourceSuiteReuse ?? {};
  const shared = evidence?.validatedSourceSha === source.sha ? evidence : undefined;
  if (reuse[`source_contracts_${policy}`] !== 'success' && shared?.sourceContractsResult !== 'success') {
    throw new Error('[release] exact-source release contract evidence is required');
  }
  admitSourceEvidence({
    ...input, risks, checksProfile, publishCliBinariesNeeded,
    validatedSourceSha: source.sha, ciGateResult: 'success',
    gates: {
      mysql: shared?.gates?.mysql ?? reuse.mysql_result,
      platform: shared?.gates?.platform ?? reuse.platform_result,
      trustRoots: shared?.gates?.trustRoots ?? reuse.trust_roots_result,
    },
  });
  return { ...input, dispatch, sourceBranch, sourceSha: source.sha, sourceContractsResult: 'success', risks,
    sourceBinarySmokeValidated: input.sourceBinarySmokeValidated ?? reuse[`binary_smoke_${policy}`] === 'success', ci };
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

/** @param {Record<string, string | undefined>} env */
export function admitReleaseFromEnvironment(env) {
  return admitRelease({
    sourceSha: String(env.PLANNED_SOURCE_SHA ?? ''),
    validatedSourceSha: String(env.VALIDATED_SOURCE_SHA ?? ''),
    ciGateResult: String(env.CI_GATE_RESULT ?? ''),
    checksProfile: String(env.CHECKS_PROFILE ?? ''),
    environment: String(env.DEPLOY_ENVIRONMENT ?? ''),
    publishServerRuntimeNeeded: enabled(env.PUBLISH_SERVER_RUNTIME_NEEDED),
    publishCliBinariesNeeded: enabled(env.PUBLISH_CLI_BINARIES_NEEDED),
    publishStack: enabled(env.PUBLISH_STACK),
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
  });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try { admitReleaseFromEnvironment(process.env); }
  catch (error) { process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`); process.exitCode = 1; }
}
