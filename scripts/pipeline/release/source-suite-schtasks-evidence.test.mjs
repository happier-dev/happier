import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { parse } from 'yaml';
import { projectSourceSuiteReuse } from './source-suite-evidence.mjs';

const sourceSha = 'a'.repeat(40);
const expected = { runId: '123', sourceSha, profile: 'stable' };
const sourceWorkflow = () => readFile(new URL('../../../.github/workflows/release-source-validation.yml', import.meta.url), 'utf8').then(parse);

async function producerProof() {
  const workflow = parse(await readFile(new URL('../../../.github/workflows/tests.yml', import.meta.url), 'utf8'));
  const producer = workflow.jobs['self-host-schtasks-e2e'];
  assert.equal(producer['runs-on'], 'windows-2022');
  assert.equal(producer.env?.HAPPIER_EMBEDDED_POLICY_ENV, 'preview');
  assert.equal(producer.outputs.source_suite, 'self-host-schtasks');
  assert.equal(producer.outputs.source_profile, 'integrated');
  assert.equal(producer.outputs.source_policy, producer.env?.HAPPIER_EMBEDDED_POLICY_ENV);
  assert.equal(producer.outputs.source_sha, "${{ inputs.checkout_sha != '' && inputs.checkout_sha || github.sha }}");
  assert.ok(producer.steps.some((step) => step.run?.includes('node --test apps/stack/scripts/self_host_schtasks.real.integration.test.mjs')));
  return {
    schemaVersion: 1, runId: expected.runId, sourceSha, failures: [],
    lanes: [{ id: 'self-host-schtasks-e2e', result: 'success', outputs: { ...producer.outputs, source_sha: sourceSha } }],
  };
}

test('release consumes the actual Windows source fixture proof independent of release candidate policy', async () => {
  const proof = await producerProof();
  assert.equal(projectSourceSuiteReuse(proof, expected).self_host_schtasks, 'success');
  assert.equal(projectSourceSuiteReuse(proof, { ...expected, profile: 'integrated' }).self_host_schtasks, 'success');
  assert.equal(projectSourceSuiteReuse(proof, expected).source_contracts_production, '');
  const workflow = await sourceWorkflow();
  assert.equal(workflow.jobs.ci.outputs.self_host_schtasks, '${{ steps.existing_ci.outputs.self_host_schtasks }}');
  assert.equal(workflow.jobs.platform.with.run_self_host_schtasks, "${{ needs.ci.outputs.self_host_schtasks != 'success' }}");
});

test('missing, skipped, failed or mismatched Windows source proof preserves release suite execution', async () => {
  const proof = await producerProof();
  const variants = [null, { ...proof, runId: '124' }, { ...proof, sourceSha: 'b'.repeat(40) }, { ...proof, failures: ['other'] }];
  for (const change of [{ result: 'skipped' }, { result: 'failure' }, { outputs: {} },
    { outputs: { ...proof.lanes[0].outputs, source_sha: 'b'.repeat(40) } },
    { outputs: { ...proof.lanes[0].outputs, source_policy: 'production' } },
    { outputs: { ...proof.lanes[0].outputs, source_profile: 'stable' } }]) {
    variants.push({ ...proof, lanes: [{ ...proof.lanes[0], ...change }] });
  }
  for (const invalid of variants) assert.equal(projectSourceSuiteReuse(invalid, expected).self_host_schtasks, '');
});
