#!/usr/bin/env node
// @ts-check

import { spawnSync } from 'node:child_process';
import { appendFile, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { isAlphaSourceBranch } from './lib/public-release-rings.mjs';
import { projectSourceSuiteReuse, resolveSourceSuiteReuse } from './source-suite-evidence.mjs';

const CANONICAL_CI_WORKFLOW = 'tests.yml';

/** @param {{sourceBranch: string; sourceProfile?: string}} expected */
function releaseCiEvent(expected) {
  return isAlphaSourceBranch(expected.sourceBranch) && expected.sourceProfile !== 'hotfix'
    ? 'workflow_dispatch'
    : 'push';
}

function isAdmittedCiBranch(runBranch, expected) {
  return runBranch === expected.sourceBranch
    || (expected.sourceProfile === 'hotfix' && typeof runBranch === 'string'
      && runBranch.startsWith('hotfix/') && runBranch.length > 'hotfix/'.length);
}

/**
 * @param {unknown[]} runs
 * @param {{ repository: string; sourceSha: string; sourceBranch: string; sourceProfile?: string }} expected
 * @param {string} event
 */
export function selectExactCanonicalCiRun(runs, expected, event = releaseCiEvent(expected)) {
  const matches = runs.filter((value) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
    const run = /** @type {Record<string, any>} */ (value);
    return run.head_sha === expected.sourceSha
      && isAdmittedCiBranch(run.head_branch, expected)
      && run.path === `.github/workflows/${CANONICAL_CI_WORKFLOW}`
      && run.event === event
      && run.head_repository?.full_name === expected.repository;
  }).sort((left, right) => Number(/** @type {any} */ (right).id) - Number(/** @type {any} */ (left).id));
  if (matches.length === 0) {
    throw new Error(`No exact-SHA canonical CI exists for ${expected.repository}@${expected.sourceSha} on ${expected.sourceBranch}`);
  }
  return /** @type {Record<string, any>} */ (matches[0]);
}

export function selectExactSuccessfulCiRun(runs, expected, event = releaseCiEvent(expected)) {
  const run = selectExactCanonicalCiRun(runs, expected, event);
  if (run.status !== 'completed' || run.conclusion !== 'success') {
    throw new Error(`Exact-SHA canonical CI ${run.id} is ${run.status}/${run.conclusion ?? 'pending'}, not completed/success`);
  }
  return run;
}

export function buildWorkflowRunsEndpoint(repository, workflow, sourceBranch, sourceSha, sourceProfile = '') {
  const branchQuery = sourceProfile === 'hotfix' ? '' : `branch=${encodeURIComponent(sourceBranch)}&`;
  return `repos/${repository}/actions/workflows/${workflow}/runs?${branchQuery}head_sha=${encodeURIComponent(sourceSha)}&per_page=100`;
}

function fetchWorkflowRun(repository, runId) {
  const result = spawnSync('gh', ['api', 'repos/' + repository + '/actions/runs/' + runId], { encoding: 'utf8', env: process.env });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(String(result.stderr || result.stdout || '').trim());
  return JSON.parse(String(result.stdout ?? ''));
}

function fetchWorkflowRuns(repository, workflow, sourceBranch, sourceSha, sourceProfile) {
  const endpoint = buildWorkflowRunsEndpoint(repository, workflow, sourceBranch, sourceSha, sourceProfile);
  const result = spawnSync('gh', ['api', endpoint], { encoding: 'utf8', env: process.env });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(String(result.stderr || result.stdout || '').trim());
  const parsed = JSON.parse(String(result.stdout ?? ''));
  if (!Array.isArray(parsed.workflow_runs)) throw new Error('GitHub workflow-runs response is missing workflow_runs');
  return parsed.workflow_runs;
}

/**
 * @param {{ repository: string; sourceSha: string; sourceBranch: string; runId: string; sourceProfile?: string }} expected
 * @param {string} event
 */
function verifyCanonicalCiRun(expected, event = releaseCiEvent(expected)) {
  const run = fetchWorkflowRun(expected.repository, expected.runId);
  const refusal = `CI run ${expected.runId} is not a successful canonical ${event} CI for the requested source`;
  if (String(run.id) !== expected.runId) throw new Error(refusal);
  try { return selectExactSuccessfulCiRun([run], expected, event); }
  catch (cause) { throw new Error(refusal, { cause }); }
}

/** @param {{ repository: string; sourceSha: string; runId: string; sourceProfile: string; requiredGates?: string[]; manualCi?: boolean }} expected */
async function readCanonicalSourceSuiteEvidence(expected) {
  const root = await mkdtemp(join(tmpdir(), 'happier-source-suites-'));
  try {
    const download = spawnSync('gh', ['run', 'download', expected.runId, '--repo', expected.repository, '--name', 'ci-lane-summary', '--dir', root], { encoding: 'utf8' });
    if (download.error || download.status !== 0) throw new Error('Source suite summary unavailable');
    const summary = JSON.parse(await readFile(join(root, 'ci-summary.json'), 'utf8'));
    if (expected.manualCi) {
      for (const id of ['gate-prepare', 'gate-source-policy', 'gate-compiler', 'gate-build-artifacts', 'gate-protocol', 'gate-ui-smoke', 'e2e-core']) {
        const lanes = Array.isArray(summary?.lanes) ? summary.lanes.filter(lane => lane?.id === id) : [];
        if (lanes.length !== 1 || lanes[0].result !== 'success') throw new Error(`Missing successful manual CI lane: ${id}`);
      }
      // tests.yml records this invocation for the release-contracts job.
      const contract = { ...summary, lanes: Array.isArray(summary?.lanes)
        ? summary.lanes.filter((lane) => lane?.id === 'release-contracts')
        : [] };
      if (!resolveSourceSuiteReuse(contract, {
        runId: expected.runId, sourceSha: expected.sourceSha,
        profile: 'stable', policy: 'production', suite: 'release-contracts',
      })) throw new Error('admitted run lacks a successful stable production release-contracts job');
    }
    return projectSourceSuiteReuse(summary, {
      runId: expected.runId, sourceSha: expected.sourceSha, profile: expected.sourceProfile, requiredGates: expected.requiredGates,
    });
  } finally { await rm(root, { recursive: true, force: true }); }
}

/** Source-contract reuse for a metadata child consumes historical push CI.
 * @param {{ repository: string; sourceSha: string; sourceBranch: string; runId: string; sourceProfile: string }} expected
 */
export async function verifyCanonicalSourceSuiteEvidence(expected) {
  verifyCanonicalCiRun(expected, 'push');
  return readCanonicalSourceSuiteEvidence(expected);
}

/** A metadata child may consume source evidence only from a non-metadata gate.
 * @param {{repository: string; sourceSha: string; sourceBranch: string; runId: string}} expected
 */
export async function verifyCanonicalGateBaseline(expected) {
  const run = verifyCanonicalCiRun(expected, 'push');
  const root = await mkdtemp(join(tmpdir(), 'happier-gate-baseline-'));
  try {
    const download = spawnSync('gh', ['run', 'download', expected.runId, '--repo', expected.repository, '--name', 'ci-lane-summary', '--dir', root], { encoding: 'utf8' });
    if (download.error) throw download.error;
    if (download.status !== 0) throw new Error('Cannot download gate baseline evidence');
    const summary = JSON.parse(await readFile(join(root, 'ci-summary.json'), 'utf8'));
    if (summary.schemaVersion !== 1 || String(summary.runId) !== expected.runId || summary.sourceSha !== expected.sourceSha
      || !Array.isArray(summary.failures) || summary.failures.length || !Array.isArray(summary.lanes)) throw new Error('Invalid gate baseline summary');
    const lanes = new Map(summary.lanes.map((lane) => [lane.id, lane]));
    const outputs = lanes.get('gate-prepare')?.outputs;
    if (outputs?.metadata_only !== 'false') throw new Error('Baseline must contain original source gates');
    const packages = JSON.parse(outputs.packages);
    for (const id of ['gate-prepare', 'release-contracts', 'gate-build-artifacts', 'installers-smoke-windows']) {
      if (lanes.get(id)?.result !== 'success') throw new Error(`Baseline ${id} did not succeed`);
    }
    if (lanes.get('gate-compiler')?.result !== 'success'
      && !(Array.isArray(packages) && !packages.includes('ui')
        && lanes.get('gate-compiler')?.result === 'skipped')) throw new Error('Baseline UI compiler did not succeed');
    if (lanes.get('gate-unit')?.result !== 'success' && !(outputs.packages === '[]' && lanes.get('gate-unit')?.result === 'skipped')) throw new Error('Baseline source units did not succeed');
    if (lanes.get('server-db-contract')?.result !== 'success' && !(outputs.server_db_contract === 'false' && lanes.get('server-db-contract')?.result === 'skipped')) throw new Error('Baseline database contract did not succeed');
  } finally { await rm(root, { recursive: true, force: true }); }
  return run;
}

export async function main(argv = process.argv.slice(2)) {
  const { values } = parseArgs({
    args: argv,
    options: {
      repository: { type: 'string' }, workflow: { type: 'string', default: CANONICAL_CI_WORKFLOW },
      'source-sha': { type: 'string' }, 'source-branch': { type: 'string' },
      'run-id': { type: 'string', default: '' },
      'github-output': { type: 'string', default: '' },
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
  const workflow = String(values.workflow ?? '').trim();
  const sourceSha = String(values['source-sha'] ?? '').trim();
  const sourceBranch = String(values['source-branch'] ?? '').trim();
  if (!/^[^/\s]+\/[^/\s]+$/u.test(repository)) throw new Error('--repository must be owner/repo');
  if (!/^[0-9a-f]{40}$/u.test(sourceSha)) throw new Error('--source-sha must be a full lowercase commit ID');
  if (!isAlphaSourceBranch(sourceBranch) && !['dev', 'preview', 'main'].includes(sourceBranch)) {
    throw new Error('--source-branch must be v0.3, candidate/*, dev, preview, or main');
  }
  if (workflow !== CANONICAL_CI_WORKFLOW) throw new Error('Release source evidence requires canonical tests.yml');
  const expected = { repository, sourceSha, sourceBranch, sourceProfile };
  const requestedRunId = String(values['run-id'] ?? '').trim();
  let run;
  if (requestedRunId) {
    if (!/^[1-9][0-9]*$/u.test(requestedRunId)) throw new Error('--run-id must be a positive integer');
    run = verifyCanonicalCiRun({ ...expected, runId: requestedRunId });
  } else {
    let runs = fetchWorkflowRuns(repository, workflow, sourceBranch, sourceSha, sourceProfile);
    const observed = selectExactCanonicalCiRun(runs, expected);
    if (observed.status !== 'completed') {
      // The exact source's CI is still running: wait for it to settle instead of refusing the release.
      process.stderr.write(`Waiting for exact-SHA CI ${observed.id} (${observed.status})...\n`);
      const watched = spawnSync('gh', ['run', 'watch', String(observed.id), '--repo', repository, '--exit-status', '--interval', '60'], { stdio: 'inherit', env: process.env });
      if (watched.error) throw watched.error;
      if (watched.status !== 0) throw new Error(`Exact-SHA CI ${observed.id} did not complete successfully`);
      runs = fetchWorkflowRuns(repository, workflow, sourceBranch, sourceSha, sourceProfile);
    }
    run = selectExactSuccessfulCiRun(runs, expected);
  }
  let sourceSuiteReuse = {};
  const manualCi = run.event === 'workflow_dispatch';
  if (sourceProfile || manualCi) {
    try {
      sourceSuiteReuse = await readCanonicalSourceSuiteEvidence({
        repository, runId: String(run.id), sourceSha, sourceProfile, requiredGates, manualCi,
      });
    } catch (error) {
      if (manualCi) {
        throw new Error('Manual CI release-contracts proof unavailable for the requested source', { cause: error });
      }
      if (sourceProfile === 'hotfix') {
        throw new Error(`Hotfix source evidence unavailable: ${error instanceof Error ? error.message : String(error)}`);
      }
      // Older CI remains valid ordinary evidence; absent suite proof runs the suite.
      sourceSuiteReuse = projectSourceSuiteReuse(null, { runId: String(run.id), sourceSha, profile: sourceProfile, requiredGates });
    }
  }
  const output = { runId: Number(run.id), runUrl: String(run.html_url ?? ''), sourceSha, sourceBranch };
  const githubOutput = String(values['github-output'] ?? '').trim();
  if (githubOutput) await appendFile(githubOutput, `ci_run_id=${output.runId}\nci_run_url=${output.runUrl}\n${Object.entries(sourceSuiteReuse).map(([key, value]) => `${key}=${value}\n`).join('')}`, 'utf8');
  else process.stdout.write(`${JSON.stringify(output)}\n`);
  return output;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().catch((error) => { process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`); process.exitCode = 1; });
}
