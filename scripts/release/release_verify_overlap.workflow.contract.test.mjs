import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import YAML from 'yaml';

const root = fileURLToPath(new URL('../..', import.meta.url));
const workflow = YAML.parse(await readFile(join(root, '.github/workflows/release-verify.yml'), 'utf8'));
const identityId = workflow.jobs.verify_candidate ? 'verify_candidate' : 'verify_candidate_identity';
const needs = job => [].concat(job.needs ?? []);

test('candidate signatures and selected suites overlap before their shared product-result join', () => {
  function ancestors(id) {
    return new Set(needs(workflow.jobs[id]).flatMap(parent => [parent, ...ancestors(parent)]));
  }
  assert.ok(!ancestors('verify').has(identityId), 'suites must not wait for immutable artifact verification');
  assert.ok(!ancestors(identityId).has('verify'), 'immutable artifact verification must not wait for suites');
  assert.ok(ancestors('product_results').has(identityId), 'no product is promotable before its signed candidate result');
  assert.ok(ancestors('product_results').has('verify'), 'no product is promotable before its selected suites settle');
});

test('overlapped verification still refuses failed signatures and missing or failed suite evidence', async t => {
  const scratch = await mkdtemp(join(tmpdir(), 'release-verify-overlap-'));
  t.after(() => rm(scratch, { recursive: true, force: true }));
  await symlink(root, join(scratch, '.release-control'), 'dir');
  const project = workflow.jobs.product_results.steps.find(step => step.id === 'products');
  const input = { validation_profile: 'integrated', channel: 'production', source_binary_smoke_validated: false };
  for (const [label, candidate, suites, expected] of [
    ['valid', 'true', { run_binary_smoke: true }, true],
    ['bad-signature', 'false', { run_binary_smoke: true }, false],
    ['failed-suite', 'true', { run_binary_smoke: false }, false],
    ['missing-suite', 'true', {}, false],
  ]) {
    const output = join(scratch, label);
    const result = spawnSync('bash', ['-c', project.run], { cwd: scratch, encoding: 'utf8', env: {
      ...process.env, GITHUB_OUTPUT: output, VERIFICATION_INPUTS: JSON.stringify(input),
      CANDIDATE_RESULTS: JSON.stringify({ cli_verified: candidate }), SUITE_RESULTS: JSON.stringify(suites),
    } });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(await readFile(output, 'utf8'), `cli_verified=${expected}\n`, label);
  }
});

test('resume proof still skips suites only for exact admitted immutable versions', async t => {
  const scratch = await mkdtemp(join(tmpdir(), 'release-verify-overlap-reuse-'));
  t.after(() => rm(scratch, { recursive: true, force: true }));
  await symlink(root, join(scratch, '.release-control'), 'dir');
  const profile = workflow.jobs.resolve_validation_profile;
  const proof = profile.steps.find(step => step.id === 'resume_proof');
  assert.ok(proof, 'the lightweight planning job consumes the existing admission before starting both verification paths');
  const evaluate = (expression, steps, inputs = {}) => Function('steps', 'inputs', `return (${expression.replace(/^\$\{\{\s*|\s*\}\}$/g, '')});`)(steps, inputs);
  for (const [label, admitted, mutable, stackVersion, shouldVerify, graphVersions, graphVerified] of [
    ['exact-immutable', { cli: '1.2.3' }, false, '', false],
    ['partial-immutable', { cli: '1.2.3' }, false, '1.2.4', true],
    ['different-version', { cli: '1.2.2' }, false, '', true],
    ['mutable-refs', { cli: '1.2.3' }, true, '', true],
    ['graph-exact-keeps-suites', {}, false, '1.2.4', true, { stack: '1.2.4' }, true],
    ['graph-wrong-version', {}, false, '1.2.4', true, { stack: '1.2.3' }, false],
    ['graph-cannot-prove-current-refs', {}, true, '1.2.4', true, { stack: '1.2.4' }, false],
  ]) {
    const output = join(scratch, label);
    const result = spawnSync('bash', ['-c', proof.run], { cwd: scratch, encoding: 'utf8', env: {
      ...process.env, GITHUB_OUTPUT: output, ADMITTED_VERSIONS: JSON.stringify(admitted),
      GRAPH_VERIFIED_VERSIONS: JSON.stringify(graphVersions ?? {}),
      CLI_VERSION: '1.2.3', STACK_VERSION: stackVersion, SERVER_VERSION: '', RUNNER_VERSION: '', UI_WEB_VERSION: '',
      VERIFY_CURRENT_REFS: String(mutable),
    } });
    assert.equal(result.status, 0, result.stderr);
    const outputs = Object.fromEntries((await readFile(output, 'utf8')).trim().split('\n').map(line => line.split('=')));
    assert.equal(outputs.needs_verification, String(shouldVerify), label);
    assert.equal(outputs.stack_graph_verified, String(graphVerified ?? false), label);
    assert.equal(evaluate(profile.steps.find(step => step.id === 'profile').if, { resume_proof: { outputs } }), shouldVerify, label);
    assert.equal(evaluate(profile.steps.find(step => step.id === 'profile').env.CANDIDATE_CLI_VERSION,
      { resume_proof: { outputs } }, { candidate_cli_version: '1.2.3' }), outputs.cli_reused === 'true' ? '' : '1.2.3',
    'a reused CLI must not select its suites again when another product needs verification');
  }
});
