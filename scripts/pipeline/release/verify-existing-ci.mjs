#!/usr/bin/env node
// @ts-check

import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { appendFile, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { projectSourceSuiteReuse } from './source-suite-evidence.mjs';
import { getPublicReleaseRingEntry } from './lib/public-release-rings.mjs';

export const CANONICAL_RELEASE_CI_WORKFLOW = 'tests.yml';
const PUBLIC_RELEASE_PROMOTION_BRANCHES = Object.freeze(
  ['publicdev', 'preview', 'stable'].map((ring) => getPublicReleaseRingEntry(ring).sourceBranch),
);

export const DEFAULT_RELEASE_CI_LANES = Object.freeze([
  'ci_plan', 'trusted_ref_guard',
  'ui-unit', 'ui-integration', 'ui', 'shared-packages-unit',
  'server', 'cli', 'stack', 'typecheck', 'e2e-core',
]);

// Ordinary hotfix pushes select these jobs even for unrelated paths. Release
// admission reads the same selectors through the workflow's lane groups.
export const HOTFIX_MINIMUM_CI_SELECTORS = Object.freeze([
  'run_typecheck', 'run_e2e_core', 'run_ui_e2e', 'run_release_contracts',
]);

// These selectors were introduced outside the original summary contract.
const PENDING_CI_STATES = new Set(['queued', 'in_progress', 'pending', 'requested', 'waiting']);

const OPTIONAL_HISTORICAL_SELECTORS = new Set([
  'run_self_host_schtasks', 'run_packaged_cli', 'run_mobile_native', 'run_shared_packages',
  'run_network_transfer', 'run_build_smoke',
]);

export function readClassifierLaneGroups() {
  // Admission runs before dependencies are installed. Read the collector's
  // JSON declaration from the trusted workflow without executing it.
  const workflow = readFileSync(new URL('../../../.github/workflows/' + CANONICAL_RELEASE_CI_WORKFLOW, import.meta.url), 'utf8');
  const declaration = workflow.match(/^[ \t]+const classifierLaneGroups = (\{\r?\n[\s\S]*?^ +\});/m);
  if (!declaration) throw new Error('Tests workflow is missing the classifier lane groups');
  return /** @type {Record<string, string[]>} */ (JSON.parse(declaration[1]));
}

/**
 * @param {unknown} value
 * @returns {Record<string, unknown>}
 */
function requireRecord(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('CI evidence must be an object');
  return /** @type {Record<string, unknown>} */ (value);
}

/**
 * CI is source evidence, so an exact-SHA successful push stays valid as that
 * commit moves forward through the public dev -> preview -> main promotion
 * chain. Branch mutation and source binding remain owned by release admission.
 *
 * @param {unknown} runBranch
 * @param {string} sourceBranch
 */
function isAllowedPromotionChainCiBranch(runBranch, sourceBranch) {
  const runIndex = PUBLIC_RELEASE_PROMOTION_BRANCHES.indexOf(String(runBranch));
  const sourceIndex = PUBLIC_RELEASE_PROMOTION_BRANCHES.indexOf(sourceBranch);
  return runIndex >= 0 && sourceIndex >= 0 && runIndex <= sourceIndex;
}

/**
 * @param {unknown} runValue
 * @param {{ repository: string; sourceSha: string; sourceBranch: string; runId: string; sourceProfile?: string }} expected
 * @param {{ allowPending?: boolean }} options
 */
export function validateCanonicalCiRun(runValue, expected, { allowPending = false } = {}) {
  const run = requireRecord(runValue);
  if (
    String(run.id ?? '') !== expected.runId
    || run.path !== `.github/workflows/${CANONICAL_RELEASE_CI_WORKFLOW}`
    || run.head_sha !== expected.sourceSha
    || !(isAllowedPromotionChainCiBranch(run.head_branch, expected.sourceBranch)
      || (expected.sourceProfile === 'hotfix' && typeof run.head_branch === 'string'
        && run.head_branch.startsWith('hotfix/') && run.head_branch.length > 'hotfix/'.length))
    || run.event !== 'push'
    || requireRecord(run.head_repository).full_name !== expected.repository
    || !((run.status === 'completed' && run.conclusion === 'success')
      || (allowPending && isCiRunPending(run)))
  ) {
    throw new Error(`CI run ${expected.runId} is not a successful canonical push CI for the requested source`);
  }
  return run;
}

/** @param {{ status?: unknown; conclusion?: unknown }} run */
export function isCiRunPending(run) {
  return typeof run.status === 'string' && PENDING_CI_STATES.has(run.status) && run.conclusion == null;
}

/** @param {{ repository: string; sourceSha: string; sourceBranch: string; runId: string; sourceProfile?: string }} expected */
export function readPendingOrSuccessfulCanonicalCiRun(expected) {
  return validateCanonicalCiRun(JSON.parse(runGh(['api', `repos/${expected.repository}/actions/runs/${expected.runId}`])),
    expected, { allowPending: true });
}

class CiInheritanceError extends Error {
  constructor(code, message, cause) {
    super(`${code}: ${message}. Re-run all jobs in the canonical push CI for the exact SHA.`, { cause });
    this.code = code;
  }
}

function invalidInheritance(message, cause) {
  return new CiInheritanceError('CI_INHERITANCE_INVALID', message, cause);
}

/**
 * @param {unknown} summaryValue
 * @param {{ runId: string; sourceSha: string; requiredLanes: string[]; allowNotesOnly?: boolean; releaseKind?: string; requireRan?: boolean }} expected
 */
export function validateCiLaneSummary(summaryValue, expected) {
  const summary = requireRecord(summaryValue);
  if (summary.schemaVersion !== 1) throw new Error('CI lane summary has an unsupported schema version');
  if (String(summary.runId ?? '') !== expected.runId) throw new Error('CI lane summary run ID does not match the admitted run');
  if (summary.sourceSha !== expected.sourceSha) throw new Error('CI lane summary source SHA does not match the admitted source');
  if (!Array.isArray(summary.lanes)) throw new Error('CI lane summary is missing lanes');
  if (!Array.isArray(summary.failures)) throw new Error('CI lane summary is missing failures');
  if (summary.failures.length > 0) throw new Error('CI lane summary reports failed lanes');

  const lanes = new Map();
  const inherited = new Set();
  const base = summary.base;
  const describesExecution = Object.hasOwn(summary, 'base');
  // A baseline or suite-only reader can validate the artifact and consume
  // directly executed lanes without trusting the artifact's own inheritance.
  const canReadInheritance = expected.releaseKind === 'dev' || expected.requireRan === true;
  if (base != null && !canReadInheritance) {
    throw new CiInheritanceError('CI_INHERITANCE_FORBIDDEN', 'This release requires freshly executed source CI');
  }
  if (base != null && (typeof base.sha !== 'string'
    || !/^[0-9a-f]{40}$/u.test(base.sha) || base.sha === expected.sourceSha
    || typeof base.runId !== 'string' || !/^[1-9][0-9]*$/u.test(base.runId) || base.runId === expected.runId)) {
    throw invalidInheritance('Invalid CI baseline identity');
  }
  for (const laneValue of summary.lanes) {
    const lane = requireRecord(laneValue);
    if (typeof lane.id !== 'string' || lanes.has(lane.id)) throw new Error('CI lane summary contains an invalid or duplicate lane ID');
    if (lane.result !== 'success' && lane.result !== 'skipped') throw new Error(`CI lane summary lane ${lane.id} has an invalid result`);
    if (describesExecution) {
      if (lane.evidence?.kind === 'inherited') {
        if (!canReadInheritance) {
          throw new CiInheritanceError('CI_INHERITANCE_FORBIDDEN', 'This release requires freshly executed source CI');
        }
        if (!base || lane.result !== 'skipped' || lane.evidence.fromRunId !== base.runId) {
          throw invalidInheritance(`Invalid inheritance pointer for ${lane.id}`);
        }
        inherited.add(lane.id);
      } else if (lane.result === 'success' ? lane.evidence?.kind !== 'ran' : lane.evidence !== undefined) {
        throw invalidInheritance(`Invalid execution evidence for ${lane.id}`);
      }
    }
    lanes.set(lane.id, lane);
  }
  if (Boolean(base) !== (inherited.size > 0)) throw invalidInheritance('The baseline must cover inherited lanes');
  const planOutputs = lanes.get('ci_plan')?.outputs;
  const classifierLaneGroups = expected.requiredLanes.includes('ci_plan') ? readClassifierLaneGroups() : {};
  const notesOnly = expected.allowNotesOnly !== false
    && expected.requiredLanes.length === DEFAULT_RELEASE_CI_LANES.length
    && DEFAULT_RELEASE_CI_LANES.every((lane) => expected.requiredLanes.includes(lane))
    && planOutputs?.notes_only === 'true';
  if (notesOnly) {
    if (inherited.size > 0) throw invalidInheritance('Metadata-only CI requires a fully executed baseline');
    const outputs = requireRecord(planOutputs);
    if (typeof outputs.notes_base_sha !== 'string' || !/^[0-9a-f]{40}$/u.test(outputs.notes_base_sha)
      || outputs.notes_base_sha === expected.sourceSha || !/^[1-9][0-9]*$/u.test(String(outputs.notes_base_run_id))
      || String(outputs.notes_base_run_id) === expected.runId
      || Object.keys(classifierLaneGroups).some((selection) => !OPTIONAL_HISTORICAL_SELECTORS.has(selection) && outputs[selection] !== 'false')) {
      throw new Error('CI notes-only source basis is invalid');
    }
    if (outputs.run_build_smoke !== 'true' || lanes.get('build-smoke')?.result !== 'success') {
      throw new Error('CI metadata child requires successful versioned build-smoke');
    }
  }
  for (const laneId of notesOnly ? ['ci_plan', 'trusted_ref_guard'] : expected.requiredLanes) {
    if (lanes.get(laneId)?.result === 'success' || (!expected.requireRan && inherited.has(laneId))) continue;
    if (base) throw invalidInheritance(`Required CI lane ${laneId} has no usable execution evidence`);
    throw new Error(`CI lane summary required lane ${laneId} did not succeed`);
  }
  if (expected.requiredLanes.includes('ci_plan')) {
    const outputs = requireRecord(lanes.get('ci_plan')?.outputs);
    for (const [selection, laneIds] of Object.entries(classifierLaneGroups)) {
      const selected = outputs[selection];
      if (selected === undefined && OPTIONAL_HISTORICAL_SELECTORS.has(selection)) continue;
      if (selected !== 'true' && selected !== 'false') throw new Error(`CI lane summary classifier output ${selection} is invalid`);
      if (selected !== 'true') continue;
      let requiredIds = laneIds;
      // Preserve historical combined CLI evidence and UI summaries that
      // predate the separate shared-package selector.
      if (selection === 'run_cli' && summary.cliLaneFormat !== 'split' && !laneIds.slice(1).some((id) => lanes.has(id))) {
        requiredIds = laneIds.slice(0, 1);
      } else if (selection === 'run_ui' && outputs.run_shared_packages === undefined) {
        requiredIds = [...laneIds, 'shared-packages-unit'];
      }
      for (const laneId of requiredIds) {
        if (lanes.get(laneId)?.result !== 'success') throw new Error(`CI lane summary classifier-selected lane ${laneId} did not succeed`);
      }
    }
  }
  return summary;
}

export function runGh(args) {
  const result = spawnSync('gh', args, { encoding: 'utf8', env: process.env, maxBuffer: Infinity });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(String(result.stderr || result.stdout || '').trim());
  return String(result.stdout ?? '');
}

export function requiredReleaseCiLanes(sourceProfile, selected = []) {
  if (sourceProfile === 'hotfix') {
    const groups = readClassifierLaneGroups();
    return ['ci_plan', 'trusted_ref_guard', ...HOTFIX_MINIMUM_CI_SELECTORS.flatMap(selector => groups[selector])];
  }
  return selected.length ? selected : [...DEFAULT_RELEASE_CI_LANES];
}

/** Read the verified canonical artifact without following its pointers. */
export async function readCanonicalCiEvidence(expected, candidateRun) {
  const run = candidateRun ?? JSON.parse(runGh(['api', `repos/${expected.repository}/actions/runs/${expected.runId}`]));
  validateCanonicalCiRun(run, expected);
  const evidenceRoot = await mkdtemp(join(tmpdir(), 'happier-ci-evidence-'));
  try {
    runGh(['run', 'download', expected.runId, '--repo', expected.repository, '--name', 'ci-lane-summary', '--dir', evidenceRoot]);
    return { run, summary: JSON.parse(await readFile(join(evidenceRoot, 'ci-summary.json'), 'utf8')) };
  } finally {
    await rm(evidenceRoot, { recursive: true, force: true });
  }
}

/** Verify the existing exact-run artifact, without selecting a different source.
 * @param {{repository: string; sourceSha: string; sourceBranch: string; runId: string; requiredLanes: string[]; allowNotesOnly?: boolean; sourceProfile?: string; requiredGates?: string[]; repoRoot?: string; releaseKind?: string}} expected
 * @param {unknown} [candidateRun]
 */
export async function verifyCanonicalCiEvidence(expected, candidateRun) {
  const { run, summary } = await readCanonicalCiEvidence(expected, candidateRun);
  validateCiLaneSummary(summary, expected);
  if (summary.base) {
    try {
      const { readFirstParentAncestors, resolveAffectedSourceRange } = await import('../../ci/classify-source-ci-paths.mjs');
      const repoRoot = expected.repoRoot ?? process.cwd();
      const { sha: baseSha, runId } = summary.base;
      if (run.head_branch !== 'dev' || !readFirstParentAncestors(repoRoot, expected.sourceSha).includes(baseSha)) {
        throw new Error('The CI baseline must be on the dev push first-parent history');
      }
      const plan = await resolveAffectedSourceRange({ repoRoot, baseSha, sourceSha: expected.sourceSha });
      const inherited = summary.lanes.filter(lane => lane.evidence?.kind === 'inherited').map(lane => lane.id).sort();
      const outputs = summary.lanes.find(lane => lane.id === 'ci_plan')?.outputs;
      if (!plan || JSON.stringify(inherited) !== JSON.stringify(plan.inherited)
        || Object.entries(plan.selected).some(([key, run]) => outputs?.[key] !== String(run))
        || (plan.runUiE2e && outputs?.run_ui_e2e !== 'true')) {
        throw new Error('Inherited lanes differ from the classification of the exact source range');
      }
      const baseExpected = { repository: expected.repository, sourceBranch: 'dev', sourceSha: baseSha, runId };
      const { summary: baseline } = await readCanonicalCiEvidence(baseExpected);
      validateCiLaneSummary(baseline, {
        ...baseExpected, requiredLanes: ['ci_plan', 'trusted_ref_guard', ...inherited],
        allowNotesOnly: false, requireRan: true,
      });
    } catch (error) {
      throw invalidInheritance(error.message, error);
    }
  }
  if (!expected.sourceProfile) return run;
  const sourceSuiteReuse = projectSourceSuiteReuse(summary, { ...expected, profile: expected.sourceProfile, requiredGates: expected.requiredGates });
  return { ...run, sourceSuiteReuse };
}

export async function main(argv = process.argv.slice(2)) {
  const { values } = parseArgs({
    args: argv,
    options: {
      repository: { type: 'string' },
      'source-sha': { type: 'string' },
      'source-branch': { type: 'string' },
      'run-id': { type: 'string' },
      'required-lanes': { type: 'string', default: '' },
      'github-output': { type: 'string', default: '' },
      'release-kind': { type: 'string' },
      'source-profile': { type: 'string', default: '' },
      'require-mysql': { type: 'boolean', default: false },
      'require-platform': { type: 'boolean', default: false },
      'require-trust-roots': { type: 'boolean', default: false },
    },
    allowPositionals: false,
  });
  const sourceProfile = String(values['source-profile'] ?? '').trim();
  if (sourceProfile && !['integrated', 'stable', 'hotfix'].includes(sourceProfile)) throw new Error('Unsupported source validation profile');
  const requiredGates = ['mysql', 'platform', 'trust_roots'].filter((gate) => values[`require-${gate.replaceAll('_', '-')}`] === true);
  const repository = String(values.repository ?? '').trim();
  const sourceSha = String(values['source-sha'] ?? '').trim();
  const sourceBranch = String(values['source-branch'] ?? '').trim();
  const runId = String(values['run-id'] ?? '').trim();
  const selectedRequiredLanes = String(values['required-lanes'] ?? '').split(',').map((value) => value.trim()).filter(Boolean);
  const requiredLanes = requiredReleaseCiLanes(sourceProfile, selectedRequiredLanes);
  if (!/^[^/\s]+\/[^/\s]+$/u.test(repository)) throw new Error('--repository must be owner/repo');
  if (!/^[0-9a-f]{40}$/u.test(sourceSha)) throw new Error('--source-sha must be a full lowercase commit ID');
  if (!PUBLIC_RELEASE_PROMOTION_BRANCHES.includes(sourceBranch)) throw new Error('--source-branch must be dev, preview, or main');
  if (!runId) throw new Error('--run-id is required; releases consume an explicit completed CI attestation');
  if (!/^[1-9][0-9]*$/u.test(runId)) throw new Error('--run-id must be a positive integer');
  if (new Set(requiredLanes).size !== requiredLanes.length) throw new Error('--required-lanes must not contain duplicates');

  const run = await verifyCanonicalCiEvidence({ repository, sourceSha, sourceBranch, runId, requiredLanes, sourceProfile, requiredGates, releaseKind: values['release-kind'] });

  const sourceSuiteReuse = sourceProfile ? requireRecord(run).sourceSuiteReuse : {};
  const output = { runId: Number(runId), runUrl: String(requireRecord(run).html_url ?? ''), sourceSha, sourceBranch };
  const githubOutput = String(values['github-output'] ?? '').trim();
  if (githubOutput) await appendFile(githubOutput, `ci_run_id=${output.runId}\nci_run_url=${output.runUrl}\n${Object.entries(sourceSuiteReuse).map(([key, value]) => `${key}=${value}\n`).join('')}`, 'utf8');
  else process.stdout.write(`${JSON.stringify(output)}\n`);
  return output;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
