import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { parse } from 'yaml';
import { evaluate } from './releaseConditionsTestkit.mjs';

const publishers = {
  'cli-binaries': ['build_native'],
  'hstack-binaries': ['build_windows_service_launcher', 'build_candidate'],
  'runner-binaries': ['build_candidate'],
  'server-runtime': ['prepare_ui', 'build_native'],
  'ui-web': ['build_candidate'],
};
for (const [product, unsigned] of Object.entries(publishers)) {
  const w = () => parse(readFileSync(new URL(`../../.github/workflows/publish-${product}.yml`, import.meta.url), 'utf8'));
  const inputs = { preparation_only: false, prepared_version: '', candidate_only: false, candidate_run_id: '', candidate_version: '', candidate_source_sha: '', retry_version: '', resume_version: '' };
  test(`${product}: unsigned preparation leaves attestation, signing and publication to the proof-gated consumer`, () => {
    const workflow = w();
    assert.equal(workflow.on.workflow_dispatch.inputs.preparation_only, undefined);
    assert.equal(workflow.on.workflow_dispatch.inputs.prepared_version, undefined);
    assert.equal(workflow.on.workflow_call.inputs.preparation_only.default, false);
    assert.equal(workflow.on.workflow_call.inputs.prepared_version.default, '');
    const needs = Object.fromEntries(Object.keys(workflow.jobs).map(id => [id, { result: 'success', outputs: { version: '0.3.0-dev.7' } }]));
    for (const id of unsigned) {
      const job = workflow.jobs[id];
      assert.equal(job.environment, undefined, `${id} must not acquire a release environment`);
      assert.deepEqual(job.permissions, {}, `${id} must remain without repository authority`);
      assert.doesNotMatch(JSON.stringify(job.steps), /secrets\./, `${id} must not receive signing secrets`);
    }
    for (const [id, job] of Object.entries(workflow.jobs)) {
      if (['prepare', 'trusted_ref_guard'].includes(id)) continue;
      assert.equal(Boolean(evaluate(job.if, { ...inputs, preparation_only: true }, needs)), unsigned.includes(id), `${id} must be unsigned-only`);
    }
    assert.equal(evaluate(workflow.on.workflow_call.outputs.version.value.replaceAll("jobs.", "needs."), { ...inputs, preparation_only: true }, {
      ...needs, publish: { outputs: {} }, finalize_publish: { outputs: {} },
    }), '0.3.0-dev.7');
  });
  test(`${product}: finalization consumes the exact prepared version and existing leaves without recompiling`, () => {
    const workflow = w();
    const needs = Object.fromEntries(Object.keys(workflow.jobs).map(id => [id, { result: unsigned.includes(id) ? 'skipped' : 'success', outputs: {} }]));
    const prepared = { ...inputs, prepared_version: '0.3.0-dev.7' };
    for (const id of unsigned) assert.equal(Boolean(evaluate(workflow.jobs[id].if, prepared, needs)), false, id);
    for (const id of ['attest_native', 'finalize_darwin', 'admit_publication', 'finalize_publish', 'publish']) {
      if (workflow.jobs[id]) assert.equal(Boolean(evaluate(workflow.jobs[id].if, prepared, needs)), true, id);
    }
    const version = workflow.jobs.prepare.steps.find(step => step.id === 'version');
    assert.equal(version.env.PREPARED_VERSION, '${{ inputs.prepared_version }}');
    const scratch = mkdtempSync(join(tmpdir(), 'happier-prepared-version-'));
    try {
      const output = join(scratch, 'output');
      writeFileSync(output, '');
      // Version allocation is the external process boundary; a prepared result must not allocate again.
      writeFileSync(join(scratch, 'node'), '#!/bin/sh\nexit 33\n', { mode: 0o755 });
      const result = spawnSync('bash', ['-c', version.run], { encoding: 'utf8', env: { ...process.env, PATH: `${scratch}:${process.env.PATH}`, PREPARED_VERSION: prepared.prepared_version, GITHUB_OUTPUT: output, PROMOTE_CANDIDATE_VERSION: '' } });
      assert.equal(result.status, 0, result.stderr);
      assert.equal(readFileSync(output, 'utf8'), `version=${prepared.prepared_version}\n`);
    } finally { rmSync(scratch, { recursive: true, force: true }); }
    for (const step of workflow.jobs.prepare.steps.filter(step => /^(Package|Upload) exact candidate source/.test(step.name))) {
      assert.equal(Boolean(evaluate(step.if, prepared, needs)), false, step.name);
    }
  });
}
