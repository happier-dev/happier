import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveSourceSuiteReuse } from './source-suite-evidence.mjs';
const expected = { runId: '123', sourceSha: 'a'.repeat(40), profile: 'integrated', policy: 'preview', suite: 'release-contracts' };
const summary = () => ({ schemaVersion: 1, runId: '123', sourceSha: expected.sourceSha, failures: [], lanes: [{ id: 'release-contracts', result: 'success', outputs: { source_suite: 'release-contracts', source_profile: 'integrated', source_policy: 'preview', source_sha: expected.sourceSha } }] });
test('exact source suite evidence is reusable only for its actual invocation profile and policy', () => {
  assert.equal(resolveSourceSuiteReuse(summary(), expected), true);
  for (const changed of [{ runId: '124' }, { sourceSha: 'b'.repeat(40) }, { profile: 'stable' }, { policy: 'production' }, { suite: 'binary-smoke' }]) {
    assert.equal(resolveSourceSuiteReuse(summary(), { ...expected, ...changed }), false);
  }
});
test('generic green, skipped command, missing Binary Smoke and failed summaries never substitute for suite evidence', () => {
  const generic = summary(); generic.lanes[0].outputs = {};
  assert.equal(resolveSourceSuiteReuse(generic, expected), false);
  const skipped = summary(); skipped.lanes[0].result = 'skipped';
  assert.equal(resolveSourceSuiteReuse(skipped, expected), false);
  const failed = summary(); failed.failures = ['other'];
  assert.equal(resolveSourceSuiteReuse(failed, expected), false);
  assert.equal(resolveSourceSuiteReuse(summary(), { ...expected, suite: 'binary-smoke' }), false);
  const smoke = summary(); smoke.lanes[0].outputs.source_suite = 'binary-smoke';
  assert.equal(resolveSourceSuiteReuse(smoke, { ...expected, suite: 'binary-smoke' }), true);
});


test('canonical verifier projects proof from its admitted run through the real download boundary', async (t) => {
  const childProcess = await import('node:child_process');
  const { syncBuiltinESMExports } = await import('node:module');
  const { mkdtemp, writeFile, readFile, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os'); const { join } = await import('node:path');
  const verifier = await import('./verify-existing-ci.mjs');
  const scratch = await mkdtemp(join(tmpdir(), 'happier-proof-verifier-'));
  t.after(() => rm(scratch, { recursive: true, force: true }));
  // Only GitHub's OS/process boundary is replaced; run and summary admission stay real.
  t.mock.method(childProcess.default, 'spawnSync', (command, args) => {
    if (args[0] === 'api') return { status: 0, stdout: JSON.stringify({
      id: 123, path: '.github/workflows/tests.yml', head_sha: expected.sourceSha,
      head_branch: 'dev', event: 'push', head_repository: { full_name: 'happier-dev/happier' },
      status: 'completed', conclusion: 'success' }), stderr: '' };
    const directory = args[args.indexOf('--dir') + 1];
    requireWrite(directory);
    return { status: 0, stdout: '', stderr: '' };
  });
  const { writeFileSync } = await import('node:fs');
  const requireWrite = (directory) => writeFileSync(join(directory, 'ci-summary.json'), JSON.stringify(summary()));
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  const output = join(scratch, 'output');
  const args = ['--repository', 'happier-dev/happier', '--source-sha', expected.sourceSha,
    '--source-branch', 'dev', '--run-id', '123', '--source-profile', 'integrated', '--github-output', output];
  if (verifier.DEFAULT_RELEASE_CI_LANES) args.push('--required-lanes', 'release-contracts');
  await verifier.main(args);
  const projected = await readFile(output, 'utf8');
  assert.match(projected, /^source_contracts_preview=success$/m);
  assert.match(projected, /^source_contracts_production=$/m);
  assert.match(projected, /^binary_smoke_preview=$/m);
});


test('dev CI producer supplies stable production contract proof, without granting binary smoke or another policy', async () => {
  const { readFile } = await import('node:fs/promises');
  const { parse } = await import('yaml');
  const workflow = parse(await readFile(new URL('../../../.github/workflows/tests.yml', import.meta.url), 'utf8'));
  const producer = workflow.jobs['release-contracts'];
  assert.equal(producer.env.HAPPIER_EMBEDDED_POLICY_ENV, 'production');
  assert.equal(producer.outputs.source_profile, 'stable');
  assert.equal(producer.outputs.source_policy, producer.env.HAPPIER_EMBEDDED_POLICY_ENV);
  const proof = summary();
  proof.lanes[0].outputs = { ...producer.outputs, source_sha: expected.sourceSha };
  const stable = { ...expected, profile: 'stable', policy: 'production' };
  assert.equal(resolveSourceSuiteReuse(proof, stable), true);
  assert.equal(resolveSourceSuiteReuse(proof, { ...stable, policy: 'preview' }), false);
  assert.equal(resolveSourceSuiteReuse(proof, { ...stable, suite: 'binary-smoke' }), false);
});

test('binary smoke CI records its real stable production invocation for source reuse', async () => {
  const { readFile } = await import('node:fs/promises');
  const { parse } = await import('yaml');
  const workflow = parse(await readFile(new URL('../../../.github/workflows/tests.yml', import.meta.url), 'utf8'));
  const producer = workflow.jobs['binary-smoke'];
  assert.equal(workflow.jobs['build-cli'].env.HAPPIER_EMBEDDED_POLICY_ENV, 'production', 'prepared binaries must be built under the policy the smoke proof records');
  assert.equal(producer.env.HAPPIER_EMBEDDED_POLICY_ENV, 'production');
  assert.equal(producer.outputs.source_profile, 'stable');
  assert.equal(producer.outputs.source_policy, 'production');
  const proof = summary(); proof.lanes[0].outputs = { ...producer.outputs, source_sha: expected.sourceSha };
  assert.equal(resolveSourceSuiteReuse(proof, { ...expected, suite: 'binary-smoke', profile: 'stable', policy: 'production' }), true);
});

test('hotfix consumes stable production proof and refuses absent source or seam proof', async () => {
  const { projectSourceSuiteReuse } = await import('./source-suite-evidence.mjs');
  const hotfix = { runId: expected.runId, sourceSha: expected.sourceSha, profile: 'hotfix' };
  const proof = summary();
  Object.assign(proof.lanes[0].outputs, { source_profile: 'stable', source_policy: 'production' });
  assert.equal(projectSourceSuiteReuse(proof, hotfix).source_contracts_production, 'success');
  assert.equal(projectSourceSuiteReuse(proof, hotfix).source_contracts_preview, '');
  for (const invalid of [summary(), null, { ...proof, sourceSha: 'b'.repeat(40) }]) {
    assert.throws(() => projectSourceSuiteReuse(invalid, hotfix), /Hotfix.*release-contracts.*stable.*production/);
  }
  for (const gate of ['mysql', 'platform', 'trust_roots']) {
    assert.throws(() => projectSourceSuiteReuse(proof, { ...hotfix, requiredGates: [gate] }), new RegExp(`Hotfix.*${gate}`));
  }
  for (const id of ['self-host-systemd-e2e', 'self-host-launchd-e2e', 'self-host-schtasks-e2e', 'self-host-daemon-e2e']) {
    proof.lanes.push({ id, result: 'success', outputs: {} });
  }
  assert.equal(projectSourceSuiteReuse(proof, { ...hotfix, requiredGates: ['platform'] }).platform_result, 'success');
  proof.lanes.at(-1).result = 'skipped';
  assert.throws(() => projectSourceSuiteReuse(proof, { ...hotfix, requiredGates: ['platform'] }), /Hotfix.*platform/);
});

test('hotfix verifier admits real stable production evidence and carries a required seam refusal', async (t) => {
  const childProcess = await import('node:child_process');
  const { syncBuiltinESMExports } = await import('node:module');
  const { mkdtemp, readFile, rm } = await import('node:fs/promises');
  const { writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os'); const { join } = await import('node:path');
  const verifier = await import('./verify-existing-ci.mjs');
  const scratch = await mkdtemp(join(tmpdir(), 'happier-hotfix-proof-'));
  t.after(() => rm(scratch, { recursive: true, force: true }));
  const proof = summary();
  Object.assign(proof.lanes[0].outputs, { source_profile: 'stable', source_policy: 'production' });
  t.mock.method(childProcess.default, 'spawnSync', (command, args) => {
    assert.equal(command, 'gh');
    if (args[0] === 'api') return { status: 0, stdout: JSON.stringify({
      id: 123, path: '.github/workflows/tests.yml', head_sha: expected.sourceSha,
      head_branch: 'dev', event: 'push', head_repository: { full_name: 'happier-dev/happier' },
      status: 'completed', conclusion: 'success' }), stderr: '' };
    writeFileSync(join(args[args.indexOf('--dir') + 1], 'ci-summary.json'), JSON.stringify(proof));
    return { status: 0, stdout: '', stderr: '' };
  });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  const output = join(scratch, 'output');
  const args = ['--repository', 'happier-dev/happier', '--source-sha', expected.sourceSha,
    '--source-branch', 'dev', '--run-id', '123', '--source-profile', 'hotfix', '--github-output', output];
  if (verifier.DEFAULT_RELEASE_CI_LANES) {
    const { parse } = await import('yaml');
    const { readFile } = await import('node:fs/promises');
    const workflow = parse(await readFile(new URL('../../../.github/workflows/tests.yml', import.meta.url), 'utf8'));
    const outputs = Object.fromEntries(Object.keys(workflow.jobs.ci_plan.outputs).filter(key => key.startsWith('run_')).map(key => [key, 'false']));
    for (const selector of verifier.HOTFIX_MINIMUM_CI_SELECTORS) outputs[selector] = 'true';
    proof.lanes.push(...verifier.requiredReleaseCiLanes('hotfix')
      .filter(id => id !== 'release-contracts')
      .map(id => ({ id, result: 'success', outputs: id === 'ci_plan' ? outputs : {} })));
  }
  await verifier.main(args);
  assert.match(await readFile(output, 'utf8'), /^source_contracts_production=success$/m);
  await assert.rejects(() => verifier.main([...args, '--require-mysql']), /Hotfix.*mysql/);
  proof.lanes[0].outputs = {};
  await assert.rejects(() => verifier.main(args), /Hotfix.*release-contracts/);
});
