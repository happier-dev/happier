import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..');

for (const channel of ['dev', 'alpha']) test(`${channel} nightly consumes canonical exact-source and immutable resume proofs`, async () => {
  const workflow = YAML.parse(await readFile(join(repoRoot, '.github', 'workflows', `nightly-${channel}.yml`), 'utf8'));
  const resume = workflow.jobs.resolve_resume;
  if (resume.uses) {
    assert.equal(resume.uses, './.github/workflows/resolve-release-resume.yml');
    assert.equal(resume.with.verification_profile, 'integrated');
  } else {
    assert.equal(resume.steps.find(step => step.id === 'resolve').with.verification_profile, 'integrated');
    assert.equal(resume.outputs.verified_versions_json, '${{ steps.resolve.outputs.verified_versions_json }}');
  }
  const source = workflow.jobs.verify_source_ci;
  assert.equal(source.with.resume_run_id, '${{ inputs.resume_run_id }}');
  assert.equal(source.with.resume_workflow, `.github/workflows/nightly-${channel}.yml`);
  assert.equal(source.with.resume_channel, channel);
  assert.equal(workflow.jobs.release_verify.with.resume_verified_versions_json, '${{ needs.resolve_resume.outputs.verified_versions_json }}');
  const status = workflow.jobs.release_status;
  assert.ok(status.needs.includes('verify_source_ci'));
  const env = status.steps.find(step => step.name === 'Project nightly release status facts').env;
  assert.equal(env.VERIFICATION_PROFILE, 'integrated');
  for (const gate of ['platform', 'mysql', 'trust_roots']) assert.equal(env[`SOURCE_${gate.toUpperCase()}_RESULT`], `\${{ needs.verify_source_ci.outputs.${gate}_result }}`);
  assert.equal(workflow.jobs.verify_promoted.with?.resume_verified_versions_json, undefined, 'mutable references consume no immutable skip');
});

for (const name of ['nightly-dev.yml', 'nightly-alpha.yml']) test(`${name} replays admitted risk instead of a moved rolling baseline`, async () => {
  const workflow = YAML.parse(await readFile(join(repoRoot, '.github', 'workflows', name), 'utf8'));
  const risk = workflow.jobs.resolve_validation_risk;
  const evaluate = (expression, admitted) => Function('needs', 'steps', 'fromJSON',
    `return (${expression.replace(/^\$\{\{\s*|\s*\}\}$/g, '')});`)(
    { resolve_resume: { outputs: { verification_risks_json: admitted } } },
    { risk: { outputs: { risk_cli_upgrade: 'true', risk_session_continuity: 'true' } } }, JSON.parse,
  );
  for (const admitted of [false, true]) {
    const proof = JSON.stringify({ cliUpgrade: admitted, sessionContinuity: admitted, relayUpgrade: false });
    assert.equal(evaluate(risk.outputs.risk_cli_upgrade, proof), String(admitted));
    assert.equal(evaluate(risk.outputs.risk_session_continuity, proof), String(admitted));
    const analyze = risk.steps.find(step => step.id === 'risk');
    assert.equal(evaluate(analyze.if, proof), false, 'resume must not analyze a newly moved baseline');
  }
  assert.equal(evaluate(risk.outputs.risk_cli_upgrade, ''), 'true', 'fresh runs use current analysis');
  assert.equal(evaluate(risk.steps.find(step => step.id === 'risk').if, ''), true);
  assert.ok(risk.needs.includes('resolve_resume'));
});

test('nightly-dev verifies exact immutable candidates before promoting any user-consumed dev reference', async () => {
  const [raw, releaseVerifyRaw] = await Promise.all([
    readFile(join(repoRoot, '.github', 'workflows', 'nightly-dev.yml'), 'utf8'),
    readFile(join(repoRoot, '.github', 'workflows', 'release-verify.yml'), 'utf8'),
  ]);
  const workflow = YAML.parse(raw);
  const releaseVerifyWorkflow = YAML.parse(releaseVerifyRaw);

  assert.deepEqual(workflow.jobs.release_verify.needs, ['prepare_release_candidate', 'cli', 'hstack', 'runner', 'server_runtime', 'ui_web', 'resolve_validation_risk', 'resolve_resume', 'verify_source_ci']);
  assert.match(
    raw,
    /release_verify:[\s\S]*?channel:\s*dev/,
    'nightly-dev should validate the dev channel through release-verify',
  );
  assert.match(
    raw,
    /permissions:\s*[\s\S]*?actions:\s*read/,
    'nightly-dev should grant actions: read because the reusable release-verify workflow requires it',
  );
  assert.match(
    raw,
    /release_verify:[\s\S]*?secrets:\s*inherit/,
    'nightly-dev should inherit secrets for the reusable release-verify workflow',
  );
  assert.match(
    raw,
    /release_verify:[\s\S]*?validation_profile:\s*integrated/,
    'nightly-dev should select the bounded integrated profile rather than a parallel toggle fleet',
  );

  const candidate = workflow.jobs.prepare_release_candidate;
  assert.ok(candidate, 'nightly must bind its requested source ref once before parallel publication');
  assert.equal(candidate.outputs.source_sha, '${{ steps.identity.outputs.source_sha }}');
  assert.equal(candidate.outputs.release_message, '${{ steps.identity.outputs.release_message }}');
  assert.equal(candidate.outputs.release_needed, '${{ steps.release_needed.outputs.release_needed }}');
  assert.doesNotMatch(
    JSON.stringify(candidate.steps),
    /project-release-notes\.mjs/,
    'automatic nightlies must not require a human-authored canonical release-note entry',
  );
  assert.match(JSON.stringify(candidate.steps), /Automated nightly dev release\./);

  const exactSha = '${{ needs.prepare_release_candidate.outputs.source_sha }}';
  for (const jobName of ['cli', 'hstack', 'runner', 'server_runtime', 'ui_web']) {
    const job = workflow.jobs[jobName];
    assert.ok(job.needs.includes('prepare_release_candidate'), `${jobName} must wait for the exact nightly candidate`);
    assert.ok(job.needs.includes('verify_source_ci'), `${jobName} must wait for ordinary CI on the exact source`);
    assert.equal(job.if, "${{ needs.prepare_release_candidate.outputs.release_needed == 'true' }}");
    assert.equal(job.with.source_ref, exactSha, `${jobName} must consume the exact nightly candidate SHA`);
  }

  const npm = workflow.jobs.publish_npm;
  assert.ok(npm, 'nightly must publish the promoted CLI candidate to npm');
  assert.equal(npm.uses, './.github/workflows/release-npm.yml');
  assert.deepEqual(npm.needs, ['prepare_release_candidate', 'cli', 'promote_cli', 'release_verify']);
  assert.equal(npm.with.channel, 'dev');
  assert.equal(npm.with.npm_tag, 'dev');
  assert.equal(npm.with.source_ref, 'dev');
  assert.equal(npm.with.authorized_sha, exactSha);
  assert.equal(npm.with.cli_version, '${{ needs.cli.outputs.version }}');
  assert.equal(npm.with.publish_cli, true);
  assert.equal(npm.with.publish_stack, false);
  assert.equal(npm.with.publish_server, false);
  assert.match(String(npm.if), /needs\.release_verify\.result == 'success'/);
  assert.match(String(npm.if), /needs\.promote_cli\.result == 'success'/);
  assert.equal(npm.permissions?.['id-token'], 'write', 'npm provenance needs the caller to grant the OIDC token');
  assert.ok(!workflow.jobs.verify_promoted.needs.includes('publish_npm'), 'an npm failure must not skip post-promotion verification');
  for (const jobName of ['cli', 'hstack', 'runner', 'server_runtime', 'ui_web', 'docker']) {
    assert.equal(
      workflow.jobs[jobName].with.authorized_sha,
      exactSha,
      `${jobName} must enforce the caller-authorized nightly candidate SHA`,
    );
  }
  for (const jobName of ['cli', 'hstack', 'runner', 'server_runtime', 'ui_web']) {
    assert.equal(workflow.jobs[jobName].with.publish_rolling, false, `${jobName} must stop after immutable publication`);
  }

  const releaseVerify = workflow.jobs.release_verify;
  for (const [inputName, input] of Object.entries(releaseVerifyWorkflow.on.workflow_call.inputs)) {
    if (input.required === true) {
      assert.ok(
        Object.hasOwn(releaseVerify.with, inputName),
        `nightly release verification must supply required reusable input ${inputName}`,
      );
    }
  }
  assert.equal(releaseVerify.with.candidate_source_sha, exactSha);
  assert.equal(releaseVerify.with.candidate_build_run_id, '${{ github.run_id }}');
  assert.equal(releaseVerify.with.publication_run_id, '${{ github.run_id }}');
  assert.equal(releaseVerify.with.candidate_cli_version, '${{ needs.cli.outputs.version }}');
  assert.equal(releaseVerify.with.candidate_stack_version, '${{ needs.hstack.outputs.version }}');
  assert.equal(releaseVerify.with.candidate_server_version, '${{ needs.server_runtime.outputs.version }}');
  assert.equal(releaseVerify.with.candidate_runner_version, '${{ needs.runner.outputs.version }}');
  assert.equal(releaseVerify.with.candidate_ui_web_version, '${{ needs.ui_web.outputs.version }}');
  assert.equal(releaseVerify.with.verify_cli_release, "${{ needs.resolve_resume.outputs.cli_version == '' }}");
  assert.equal(releaseVerify.with.verify_stack_release, "${{ needs.resolve_resume.outputs.stack_version == '' }}");
  assert.equal(releaseVerify.with.verify_server_release, "${{ needs.resolve_resume.outputs.server_version == '' }}");
  assert.equal(releaseVerify.with.verify_runner_release, "${{ needs.resolve_resume.outputs.runner_version == '' }}");
  assert.equal(releaseVerify.with.verify_ui_web_release, "${{ needs.resolve_resume.outputs.ui_web_version == '' }}");

  const orderedPromotions = ['promote_server', 'promote_hstack', 'promote_cli', 'promote_ui_web'];
  const requiredPredecessor = {
    promote_server: 'release_verify',
    promote_hstack: 'release_verify',
    promote_cli: 'release_verify',
    promote_ui_web: 'release_verify',
  };
  const immutableVersionSource = {
    promote_server: '${{ needs.server_runtime.outputs.version }}',
    promote_hstack: '${{ needs.hstack.outputs.version }}',
    promote_cli: '${{ needs.cli.outputs.version }}',
    promote_ui_web: '${{ needs.ui_web.outputs.version }}',
  };
  for (const jobName of orderedPromotions) {
    const job = workflow.jobs[jobName];
    assert.ok(
      job.needs.includes('prepare_release_candidate'),
      `${jobName} must directly depend on the exact-candidate notes producer`,
    );
    assert.ok(job.needs.includes(requiredPredecessor[jobName]), `${jobName} must follow the safe promotion order`);
    assert.equal(job.with.retry_version, immutableVersionSource[jobName]);
  }
  assert.ok(workflow.jobs.promote_runner.needs.includes('prepare_release_candidate'));
  assert.ok(workflow.jobs.promote_runner.needs.includes('release_verify'));
  assert.equal(workflow.jobs.promote_runner.with.retry_version, '${{ needs.runner.outputs.version }}');

  assert.ok(workflow.jobs.ui_mobile.needs.includes('release_verify'));
  assert.ok(workflow.jobs.ui_desktop.needs.includes('release_verify'));
  assert.ok(workflow.jobs.docker.needs.includes('release_verify'));
  assert.ok(workflow.jobs.verify_promoted.needs.includes('docker'));
  assert.ok(workflow.jobs.verify_promoted.needs.includes('ui_mobile'));
  assert.ok(workflow.jobs.verify_promoted.needs.includes('ui_desktop'));
  assert.ok(workflow.jobs.verify_promoted.needs.includes('promote_runner'));
  assert.equal(workflow.jobs.verify_promoted.uses, undefined);
  assert.match(JSON.stringify(workflow.jobs.verify_promoted.steps), /runner-dev/);

  const status = workflow.jobs.release_status;
  assert.ok(status, 'nightly must project terminal release status even when upstream work fails');
  assert.equal(status.if, "${{ always() && needs.prepare_release_candidate.outputs.release_needed != 'false' }}");
  const projection = status.steps.find((step) => step.name === 'Project nightly release status facts');
  assert.equal(projection.env.RELEASE_RUN_URL, 'https://github.com/${{ github.repository }}/actions/runs/${{ github.run_id }}');
  assert.match(projection.run, /project-release-status\.mjs/);
  assert.equal(projection.env.CLI_RESUME_VERIFIED, '${{ needs.verify_resume_candidates.outputs.cli_verified }}');
  assert.equal(projection.env.RUNNER_RESUME_VERIFIED, '${{ needs.verify_resume_candidates.outputs.runner_verified }}');
  assert.equal(projection.env.IMMUTABLE_VERIFICATION_RESULT, '${{ needs.release_verify.result }}');
  assert.match(JSON.stringify(status.steps), /actions\/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9/);
  assert.equal(
    status.steps.find((step) => String(step.uses ?? '').startsWith('actions/upload-artifact@')).with.name,
    'happier-release-status',
  );
});

test('scheduled nightlies require exact-SHA CI and safely no-op only after a complete matching nightly', async () => {
  const raw = await readFile(join(repoRoot, '.github', 'workflows', 'nightly-dev.yml'), 'utf8');
  const workflow = YAML.parse(raw);
  const candidate = workflow.jobs.prepare_release_candidate;
  const verify = workflow.jobs.verify_source_ci;
  const noOp = workflow.jobs.nightly_noop;

  assert.equal(candidate.permissions.actions, 'read');
  assert.match(JSON.stringify(candidate.steps), /gh run list/);
  assert.match(JSON.stringify(candidate.steps), /--status success/);
  for (const tag of ['server-dev', 'stack-dev', 'cli-dev', 'runner-dev', 'ui-web-dev']) {
    assert.match(JSON.stringify(candidate.steps), new RegExp(tag));
  }
  assert.equal(verify.permissions.actions, 'read');
  assert.deepEqual(verify.needs, ['prepare_release_candidate']);
  assert.equal(verify.if, "${{ needs.prepare_release_candidate.outputs.release_needed == 'true' }}");
  assert.equal(verify.uses, './.github/workflows/release-source-validation.yml');
  assert.equal(verify.with.source_sha, '${{ needs.prepare_release_candidate.outputs.source_sha }}');
  assert.equal(verify.with.source_branch, 'dev');
  assert.equal(verify.with.ci_run_id, '${{ inputs.ci_run_id }}');
  assert.equal(noOp.if, "${{ needs.prepare_release_candidate.outputs.release_needed == 'false' }}");
  assert.match(JSON.stringify(noOp.steps), /already completed successfully/);
});

test('ordinary nightlies advance the pre-bound source issue snapshot only after dev promotion is verified', async () => {
  const raw = await readFile(join(repoRoot, '.github', 'workflows', 'nightly-dev.yml'), 'utf8');
  const workflow = YAML.parse(raw);
  const snapshot = workflow.jobs.snapshot_source_issues;
  const advance = workflow.jobs.advance_source_issues_to_dev;

  assert.deepEqual(snapshot.needs, ['resolve_resume']);
  assert.equal(snapshot.permissions.issues, 'read');
  assert.match(JSON.stringify(snapshot.steps), /reconcile-issue-stage\.mjs snapshot/);
  assert.match(JSON.stringify(snapshot.steps), /stage:source/);
  assert.ok(workflow.jobs.prepare_release_candidate.needs.includes('snapshot_source_issues'));

  assert.deepEqual(advance.needs, ['snapshot_source_issues', 'verify_promoted']);
  assert.equal(advance.permissions.issues, 'write');
  assert.match(String(advance.if), /needs\.verify_promoted\.result == 'success'/);
  assert.match(JSON.stringify(advance.steps), /reconcile-issue-stage\.mjs advance/);
  assert.match(JSON.stringify(advance.steps), /stage:source/);
  assert.match(JSON.stringify(advance.steps), /stage:dev/);
});

// REL-NIGHTLY-ALIGN-1208: callers must conform before GitHub can start a run.
for (const name of ['nightly-dev.yml', 'nightly-alpha.yml']) test(`${name} passes only declared reusable workflow inputs and all required inputs`, async () => {
  const workflow = YAML.parse(await readFile(join(repoRoot, '.github/workflows', name), 'utf8'));
  for (const [id, job] of Object.entries(workflow.jobs)) {
    if (!job.uses?.startsWith('./.github/workflows/')) continue;
    const called = YAML.parse(await readFile(join(repoRoot, job.uses), 'utf8'));
    const inputs = called.on.workflow_call.inputs ?? {};
    for (const input of Object.keys(job.with ?? {})) assert.ok(Object.hasOwn(inputs, input), `${name}/${id}: undeclared ${input}`);
    for (const [input, schema] of Object.entries(inputs)) if (schema.required) assert.ok(Object.hasOwn(job.with ?? {}, input), `${name}/${id}: missing ${input}`);
  }
  assert.equal(workflow.jobs.publish_npm.with.promotion_source_ref, name === 'nightly-dev.yml' ? 'dev' : '${{ inputs.source_ref }}');
});

for (const name of ['nightly-dev.yml', 'nightly-alpha.yml']) test(`${name} promotes verified products concurrently without repeating candidate verification`, async () => {
  const workflow = YAML.parse(await readFile(join(repoRoot, '.github/workflows', name), 'utf8'));
  const jobs = workflow.jobs;
  for (const [id, job] of Object.entries(jobs)) {
    if (!id.startsWith('promote_')) continue;
    assert.ok(job.needs.includes('release_verify'), `${id} must retain candidate verification`);
    assert.equal(job.needs.some(dep => dep.startsWith('promote_')), false, `${id} must not wait on another product`);
    assert.ok(jobs.verify_promoted.needs.includes(id), `${id} must join post-promotion verification`);
  }
  assert.equal(jobs.verify_promoted.uses, undefined, 'post-promotion check must not rerun release-verify');
  assert.ok(jobs.verify_promoted.steps.some(step => /resolve_tag_commit/.test(step.run ?? '')));
  if (name === 'nightly-dev.yml') for (const product of ['desktop']) {
    const prepare = jobs[`prepare_ui_${product}`];
    assert.ok(prepare.needs.includes('verify_source_ci'));
    assert.equal(prepare.needs.includes('release_verify'), false);
    assert.equal(prepare.with.preparation_only, true);
    assert.equal(jobs[`ui_${product}`].with.use_prepared, true);
    assert.ok(jobs[`ui_${product}`].needs.includes('release_verify'));
  }
});
