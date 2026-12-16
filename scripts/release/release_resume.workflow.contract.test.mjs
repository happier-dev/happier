import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';
import YAML from 'yaml';

const repoRoot = resolve(new URL('../..', import.meta.url).pathname);

function workflow(name) {
  return YAML.parse(readFileSync(resolve(repoRoot, '.github/workflows', name), 'utf8'));
}

function action(name) {
  return YAML.parse(readFileSync(resolve(repoRoot, '.github/actions', name, 'action.yml'), 'utf8'));
}

function needs(job) {
  return Array.isArray(job.needs) ? job.needs : job.needs ? [job.needs] : [];
}

test('reusable resume wrapper carries requested policy and admitted immutable versions through its declared seam', () => {
  const parsed = workflow('resolve-release-resume.yml');
  const input = parsed.on.workflow_call.inputs.verification_profile;
  assert.equal(input?.type, 'string');
  assert.equal(input?.required, false);
  assert.equal(input?.default, '');
  const resolveJob = parsed.jobs.resolve;
  assert.equal(resolveJob.steps.find(step => step.id === 'resolve').with.verification_profile,
    '${{ inputs.verification_profile }}');
  assert.equal(resolveJob.outputs.verified_versions_json, '${{ steps.resolve.outputs.verified_versions_json }}');
  assert.equal(parsed.on.workflow_call.outputs.verified_versions_json?.value,
    '${{ jobs.resolve.outputs.verified_versions_json }}');
});

test('immutable verification consumes admitted version proof without exposing a manual proof override', () => {
  const parsed = workflow('release-verify.yml');
  assert.equal(parsed.on.workflow_dispatch.inputs.resume_verified_versions_json, undefined);
  assert.equal(parsed.on.workflow_call.inputs.resume_verified_versions_json.default, '{}');
  const identity = parsed.jobs.verify_candidate_identity;
  const profile = parsed.jobs.resolve_validation_profile;
  const admission = profile.steps.find(step => step.id === 'resume_proof');
  assert.match(admission?.run ?? '', /resolveReleaseVerificationReuse/);
  assert.match(admission.env.VERIFY_CURRENT_REFS, /inputs\.verify_channel_ref/);
  for (const product of ['cli', 'stack', 'server', 'runner', 'ui_web']) {
    for (const id of [`identity_${product}`, `verify_${product}`]) {
      assert.match(identity.steps.find(step => step.id === id).if,
        new RegExp(`needs\\.resolve_validation_profile\\.outputs\\.${product}_reused != 'true'`));
    }
  }
  assert.match(profile.steps.find(step => step.id === 'profile').if, /steps\.resume_proof\.outputs\.needs_verification != 'false'/);
  assert.match(parsed.jobs.product_results.if, /needs\.verify_candidate_identity\.outputs\.needs_verification == 'false'/);
  const channel = workflow('release-channel.yml');
  assert.equal(channel.jobs.verify_candidates.with.resume_verified_versions_json, '${{ needs.plan.outputs.resume_verified_versions_json }}');
  const finalVerification = channel.jobs.release_verify.steps.find(step => step.name === 'Verify release candidate identity');
  assert.match(finalVerification.run, /verify-release-candidate-identity\.mjs/,
    'mutable final rolling/ref verification always runs normally');
});

test('one trusted reusable workflow resolves prior release candidates by exact run and fatal digest verification', () => {
  const parsed = workflow('resolve-release-resume.yml');
  assert.ok(parsed.on.workflow_call.inputs.origin_run_id);
  assert.ok(parsed.on.workflow_call.inputs.expected_workflow);
  assert.ok(parsed.on.workflow_call.inputs.expected_channel);
  assert.equal(parsed.on.workflow_call.inputs.status_artifact_name.default, '');
  for (const output of [
    'source_sha',
    'desktop_run_number',
    'desktop_artifacts',
    'desktop_finalized_artifacts',
    'cli_version',
    'stack_version',
    'server_version',
    'runner_version',
    'ui_web_version',
    'cli_requested',
    'stack_requested',
    'server_requested',
    'runner_requested',
    'ui_web_requested',
    'ui_ota_complete',
    'ui_native_ios_complete',
    'ui_native_android_complete',
    'ui_apk_complete',
    'deploy_ui_expo_action',
    'deploy_ui_requested', 'deploy_ui_intent_recorded', 'deploy_ui_web_requested', 'deploy_ui_desktop_mode',
    'deploy_ui_complete', 'deploy_server_complete', 'deploy_website_complete', 'deploy_docs_complete',
    'docker_complete', 'npm_complete', 'cli_rolling_complete', 'stack_rolling_complete',
    'server_rolling_complete', 'runner_rolling_complete', 'ui_web_rolling_complete',
  ]) {
    assert.ok(parsed.on.workflow_call.outputs[output], `missing resume output ${output}`);
  }
  const resolveJob = parsed.jobs.resolve;
  assert.equal(resolveJob.permissions.actions, 'read');
  assert.equal(resolveJob.permissions.contents, 'read');
  const resolveStep = resolveJob.steps.find((step) => step.id === 'resolve');
  assert.equal(resolveStep.uses, './.github/actions/resolve-release-resume');
  for (const input of ['origin_run_id', 'expected_workflow', 'expected_channel', 'expected_source_sha', 'expected_operation_id', 'status_artifact_name']) {
    assert.equal(resolveStep.with[input], `\${{ inputs.${input} }}`);
  }
  const resolver = action('resolve-release-resume');
  const source = resolver.runs.steps.map((step) => step.run ?? '').join('\n');
  assert.match(source, /resolve-release-resume\.mjs[\s\S]*--mode inspect/);
  assert.match(source, /resolve-release-resume\.mjs[\s\S]*--mode download/);
  assert.match(source, /--artifact-id "\$STATUS_ARTIFACT_ID"/);
  assert.match(source, /--artifact-digest "\$EXPECTED_DIGEST"/);
  assert.match(source, /resolve-release-resume\.mjs[\s\S]*--mode resolve/);
  // 100-job pages of a full combined release run returned HTTP 502 deterministically; 50-job pages did not.
  assert.equal((source.match(/\/jobs\?filter=latest&per_page=50/g) ?? []).length, 1);
  assert.match(source, /--jobs-json "\$RUNNER_TEMP\/resume-jobs.json"/);
  // GitHub's run listing endpoints return transient HTTP 502s; a failed paginated read restarts from page one.
  assert.match(source, /gh_api_paginate_retry\(\) \{[\s\S]*for attempt in 1 2 3/);
  assert.match(source, /gh_api_paginate_retry "repos\/\$\{GH_REPO\}\/actions\/runs\/\$\{ORIGIN_RUN_ID\}\/jobs\?filter=latest&per_page=50" "\$RUNNER_TEMP\/resume-jobs.json"/);
  assert.match(source, /gh_api_paginate_retry "repos\/\$\{GH_REPO\}\/actions\/runs\/\$\{ORIGIN_RUN_ID\}\/artifacts\?per_page=100" "\$RUNNER_TEMP\/resume-artifacts.json"/);
  for (const mode of ['Inspect exact origin run and status artifact', 'Resolve verified reusable candidate versions']) {
    const step = resolver.runs.steps.find((entry) => entry.name === mode);
    assert.equal(step.env.STATUS_ARTIFACT_NAME, '${{ inputs.status_artifact_name }}');
    assert.match(step.run, /--status-artifact-name "\$STATUS_ARTIFACT_NAME"/);
  }
  const ui = workflow('promote-ui.yml');
  const mobile = workflow('build-ui-mobile-local.yml');
  for (const input of ['ui_ota_complete', 'ui_native_ios_complete', 'ui_native_android_complete', 'ui_apk_complete']) {
    assert.equal(ui.on.workflow_call.inputs[input]?.type, 'boolean');
    assert.equal(ui.on.workflow_call.inputs[input]?.default, false);
  }
  const evaluate = (expression, inputs) => Function('inputs', 'needs', 'cancelled', `return ${expression.replace(/^\$\{\{\s*|\s*\}\}$/g, '')};`)(
    inputs, { validate_candidate: { result: 'success' } }, () => false,
  );
  const fresh = { expo_action: 'native_submit', ui_ota_complete: false, ui_native_ios_complete: false, ui_native_android_complete: false, ui_apk_complete: false };
  const complete = { ...fresh, ui_ota_complete: true, ui_native_ios_complete: true, ui_native_android_complete: true, ui_apk_complete: true };
  assert.equal(evaluate(ui.jobs.mobile_native.if, fresh), true);
  assert.equal(evaluate(ui.jobs.mobile_native.if, complete), false);
  assert.equal(evaluate(ui.jobs.mobile_apk_release.if, fresh), true);
  assert.equal(evaluate(ui.jobs.mobile_apk_release.if, { ...fresh, ui_native_android_complete: true }), true);
  assert.equal(evaluate(ui.jobs.mobile_apk_release.if, complete), false);
  assert.equal(evaluate(ui.jobs.mobile_native.with.platform, fresh), 'all');
  assert.equal(evaluate(ui.jobs.mobile_native.with.platform, { ...fresh, ui_native_ios_complete: true }), 'android');
  assert.equal(evaluate(ui.jobs.mobile_native.with.platform, { ...fresh, ui_native_android_complete: true }), 'ios');
  assert.equal(ui.jobs.mobile_native.name, 'Mobile native (local runner)');
  assert.equal(ui.jobs.mobile_apk_release.name, 'Mobile APK release (local runner)');
  assert.equal(mobile.jobs.build_android.name, 'Build (android)');
  assert.equal(mobile.jobs.build_ios.name, 'Build (ios)');
  assert.equal(ui.jobs.mobile_apk_release.with.publish_apk_release, 'true');
  assert.match(mobile.jobs.build_android.steps.find((step) => step.name === 'EAS build (local runner) (pipeline)').run, /--publish-apk-release false/);
  const apkPublisher = mobile.jobs.publish_android_apk;
  assert.equal(apkPublisher.name, 'Sign and publish Android APK');
  const publication = apkPublisher.steps.find((step) => step.name === 'Sign and publish APK with trusted control');
  assert.match(publication.run, /publish-apk-release\.mjs/);
  assert.equal(publication.env.AUTHORIZED_SHA, '${{ needs.build_android.outputs.candidate_sha }}');
  for (const job of [ui.jobs.validate_candidate, ui.jobs.promote]) {
    for (const step of job.steps.filter((step) => /^(Prepare .* OTA artifact without credentials|Upload prepared OTA artifacts|Download prepared OTA artifacts|Publish .* OTA from validated bytes)$/.test(step.name))) {
      assert.equal(evaluate(step.if, { ...fresh, expo_action: 'ota' }), true);
      assert.equal(evaluate(step.if, { ...complete, expo_action: 'ota' }), false);
    }
  }
});

for (const [name, buildJobs] of [
  ['publish-hstack-binaries.yml', ['prepare', 'build_candidate', 'finalize_darwin', 'finalize_publish']],
  ['publish-runner-binaries.yml', ['prepare', 'build_candidate', 'finalize_publish']],
  ['publish-server-runtime.yml', ['build_native', 'finalize_darwin', 'finalize_publish']],
  ['publish-ui-web.yml', ['prepare', 'build_candidate', 'publish']],
]) {
  test(`${name} reuses a verified immutable candidate without rebuilding or promoting it`, () => {
    const parsed = workflow(name);
    assert.ok(parsed.on.workflow_dispatch.inputs.resume_version);
    assert.ok(parsed.on.workflow_call.inputs.resume_version);
    const guardName = 'prepare';
    const guard = parsed.jobs[guardName];
    const guardSource = guard.steps.map((step) => step.run ?? '').join('\n');
    assert.match(guardSource, /verify-release-candidate-identity\.mjs/);
    assert.match(guardSource, /RESUME_VERSION/);
    for (const jobName of buildJobs) {
      if (jobName === guardName) {
        const effects = guard.steps.filter((step) => ['source', 'version', 'channel_meta'].includes(step.id));
        assert.ok(effects.length > 0, 'merged preparation retains guarded build-source effects');
        for (const step of effects) assert.match(step.if, /inputs\.resume_version == ''/);
      } else {
        assert.match(parsed.jobs[jobName].if, /inputs\.resume_version == ''/);
      }
    }
    assert.match(parsed.jobs.promote_existing.if, /inputs\.resume_version == ''/);
    assert.match(parsed.on.workflow_call.outputs.version.value, new RegExp(`${guardName}\\.outputs\\.(?:resume_version|version)`));
  });
}

test('shared dev resume pins the prior source, reuses candidates, and records future resume identities', () => {
  const root = workflow('release.yml');
  const channel = workflow('release-channel.yml');
  const planner = workflow('release-channel-plan.yml').jobs.plan;
  assert.ok(root.on.workflow_dispatch.inputs.resume_run_id);
  const admission = root.jobs.prepare_release_candidate.steps.find(step => step.id === 'resolve');
  assert.equal(admission.uses, './.github/actions/resolve-release-resume');
  assert.equal(admission.with.expected_workflow, '.github/workflows/release.yml');
  assert.equal(admission.with.expected_channel, 'dev');
  const identity = root.jobs.prepare_release_candidate.steps.find(step => step.id === 'identity');
  assert.match(identity.env.SOURCE, /steps\.resolve\.outputs\.source_sha/);
  assert.match(identity.run, /gh api/);
  assert.equal(root.jobs.plan_dev.with.admission_json, '${{ toJSON(needs.prepare_release_candidate.outputs) }}');
  assert.equal(root.jobs.release_channels.with.shared_plan_json, "${{ needs[format('plan_{0}', matrix.channel)].outputs.plan_json }}");
  for (const [jobName, output] of [
    ['publish_hstack_binaries', 'stack_version'],
    ['publish_server_runtime', 'server_version'], ['publish_runner_binaries', 'runner_version'],
  ]) {
    assert.equal(channel.jobs[jobName].with.resume_version, `\${{ needs.plan.outputs.resume_${output} }}`);
    assert.equal(channel.jobs[jobName].with.authorized_sha, '${{ needs.plan.outputs.source_sha }}');
  }
  assert.equal(channel.jobs.finalize_ui.with.resume_source_sha, '${{ needs.plan.outputs.resume_source_sha }}');
  const risk = planner.steps.find(step => step.id === 'rolling_risk');
  assert.equal(risk['working-directory'], 'release-source');
  assert.match(risk.run, /ui-web-\$\{RELEASE_CHANNEL\}\^\{commit\}[\s\S]*analyze-release-change\.mjs/);
  assert.match(risk.run, /node \.\.\/scripts\/pipeline\/release\/analyze-release-change\.mjs/);
  assert.match(risk.run, /--channel "\$RELEASE_CHANNEL"/);
  assert.doesNotMatch(risk.run, /node scripts\//, 'candidate checkout remains inert during risk selection');
  for (const riskName of ['cli_upgrade', 'session_continuity', 'relay_upgrade']) {
    assert.equal(channel.jobs.verify_candidates.with[`risk_${riskName}`], `\${{ needs.plan.outputs.risk_${riskName} == 'true' }}`);
  }
  const projection = channel.jobs.release_status.steps.find(step => step.name === 'Project release status facts');
  assert.equal(projection.env.CLI_RESUME_VERIFIED, "${{ needs.verify_candidates.outputs.cli_verified == 'true' }}");
  assert.equal(projection.env.HSTACK_RESUME_VERIFIED, "${{ needs.verify_candidates.outputs.stack_verified == 'true' }}");
  assert.equal(projection.env.RUNNER_RESUME_VERIFIED, "${{ needs.verify_candidates.outputs.runner_verified == 'true' }}");
});

test('full release resume binds the prior run to the same operation and authorized source', () => {
  const root = workflow('release.yml');
  const parsed = workflow('release-channel.yml');
  assert.ok(root.on.workflow_dispatch.inputs.resume_run_id);
  const planner = workflow('release-channel-plan.yml').jobs.plan;
  const resume = planner.steps.find((step) => step.id === 'resolve_resume');
  assert.equal(resume.uses, './.github/actions/resolve-release-resume');
  assert.equal(
    resume.with.expected_workflow,
    "${{ inputs.environment == 'alpha' && '.github/workflows/nightly-alpha.yml' || '.github/workflows/release.yml' }}",
  );
  assert.equal(resume.with.expected_source_sha, '${{ fromJSON(steps.request.outputs.request_json).authorized_promotion_source_sha }}');
  assert.equal(resume.with.expected_operation_id, '${{ fromJSON(steps.request.outputs.request_json).hmaint_operation_id }}');
  assert.ok(planner.steps.indexOf(resume) < planner.steps.findIndex((step) => step.id === 'bump_plan'));
  assert.equal(resume['continue-on-error'], undefined, 'failed resume admission stops the merged plan');
  assert.match(planner.outputs.publish_cli_binaries_needed, /steps\.resolve_resume\.outputs\.cli_requested/);
  assert.match(planner.outputs.publish_stack, /steps\.resolve_resume\.outputs\.stack_requested/);
  assert.match(planner.outputs.publish_server_runtime_needed, /steps\.resolve_resume\.outputs\.server_requested/);
  assert.match(planner.outputs.publish_runner_binaries_needed, /steps\.resolve_resume\.outputs\.runner_requested/);
  assert.match(planner.outputs.publish_runner_binaries_needed, /steps\.bump_plan\.outputs\.publish_runner_binaries/);
  assert.match(planner.outputs.publish_ui_web_needed, /steps\.resolve_resume\.outputs\.ui_web_requested/);
  // Production planning reruns on resume after main may already equal the candidate.
  const bumpPlanStep = planner.steps.find((step) => step.id === 'bump_plan');
  for (const product of ['cli', 'stack', 'server']) {
    const name = `RESUME_${product.toUpperCase()}_VERSION`;
    assert.equal(bumpPlanStep.env[name], `\${{ steps.resolve_resume.outputs.${product}_version }}`);
    assert.match(bumpPlanStep.run, new RegExp(`--resume-${product}-version "\\$\\{${name}\\}"`));
  }
  assert.match(parsed.jobs.publish_ui_web.if, /needs\.plan\.outputs\.publish_ui_web_needed/);
  assert.ok(needs(parsed.jobs.deploy_ui).includes('plan'));
  const cliRequest = parsed.jobs.publish_cli_binaries.steps.find(step => step.id === 'run').env.CLI_RELEASE_REQUEST;
  assert.match(cliRequest, /"resumeVersion": .*needs\.plan\.outputs\.resume_cli_version/);
  assert.match(cliRequest, /"resumeRunId": .*inputs\.resume_run_id/);
  const uiPromotion = workflow('promote-ui.yml');
  for (const [input, output] of [
    ['resume_desktop_artifacts', 'desktop_artifacts'],
    ['resume_desktop_finalized_artifacts', 'desktop_finalized_artifacts'],
    ['resume_desktop_run_number', 'desktop_run_number'],
    ['resume_source_sha', 'source_sha'],
  ]) {
    assert.equal(parsed.jobs.deploy_ui.with[input], `\${{ needs.plan.outputs.resume_${output} }}`);
    assert.equal(uiPromotion.on.workflow_call.inputs[input]?.type, 'string');
    assert.equal(uiPromotion.jobs.desktop.with[input], `\${{ inputs.${input} }}`);
  }
  for (const output of ['ui_ota_complete', 'ui_native_ios_complete', 'ui_native_android_complete', 'ui_apk_complete']) {
    assert.match(String(parsed.jobs.deploy_ui.with[output]), new RegExp(`needs\\.plan\\.outputs\\.resume_${output} == 'true'`));
    assert.match(String(parsed.jobs.deploy_ui.with[output]), /needs\.plan\.outputs\.resume_deploy_ui_expo_action == needs\.plan\.outputs\.deploy_ui_expo_action/);
  }
  for (const [jobName, output] of [
    ['publish_hstack_binaries', 'stack_version'],
    ['publish_server_runtime', 'server_version'],
    ['publish_runner_binaries', 'runner_version'],
    ['publish_ui_web', 'ui_web_version'],
  ]) {
    assert.ok(needs(parsed.jobs[jobName]).includes('plan'));
    const candidateFallback = jobName === 'publish_ui_web' ? ' || needs.plan.outputs.reuse_ui_web_version' : '';
    assert.equal(parsed.jobs[jobName].with.resume_version, `\${{ needs.plan.outputs.resume_${output}${candidateFallback} }}`);
  }
  assert.equal(parsed.jobs.publish_npm.with.cli_version, '${{ needs.publish_cli_binaries.outputs.version }}');
  assert.equal(parsed.jobs.publish_npm.with.stack_version, '${{ needs.publish_hstack_binaries.outputs.version }}');
  assert.equal(parsed.jobs.publish_npm.with.server_version, '${{ needs.publish_server_runtime.outputs.version }}');
  for (const product of ['cli', 'stack', 'server', 'runner', 'ui_web']) {
    assert.equal(parsed.jobs.verify_candidates.with[`verify_${product}_release`], `\${{ needs.publish_${{ cli: 'cli_binaries', stack: 'hstack_binaries', server: 'server_runtime', runner: 'runner_binaries', ui_web: 'ui_web' }[product]}.result == 'success' }}`);
  }
  const statusSource = parsed.jobs.release_status.steps.map((step) => step.run ?? '').join('\n');
  assert.match(statusSource, /project-release-status\.mjs[\s\S]*--mode "\$\{RELEASE_STATUS_MODE\}"/);
  const projection = parsed.jobs.release_status.steps.find((step) => String(step.name).includes('Project release status facts'));
  assert.equal(projection.env.RELEASE_STATUS_MODE, 'standard');
  assert.equal(projection.env.CLI_RESUME_VERIFIED, "${{ needs.verify_candidates.outputs.cli_verified == 'true' }}");
  assert.equal(projection.env.SERVER_RESUME_VERIFIED, "${{ needs.verify_candidates.outputs.server_verified == 'true' }}");
  assert.equal(projection.env.RUNNER_RESUME_VERIFIED, "${{ needs.verify_candidates.outputs.runner_verified == 'true' }}");
});

test('failed aggregate verification independently certifies successful immutable siblings for resume', () => {
  const verifier = workflow('verify-release-resume-candidates.yml');
  for (const output of ['cli_verified', 'stack_verified', 'server_verified', 'runner_verified', 'ui_web_verified']) {
    assert.ok(verifier.on.workflow_call.outputs[output], `missing per-product output ${output}`);
  }
  const verifyJob = verifier.jobs.verify;
  for (const id of ['verify_cli', 'verify_stack', 'verify_server', 'verify_runner', 'verify_ui_web']) {
    const step = verifyJob.steps.find((candidate) => candidate.id === id);
    assert.ok(step, `missing independent ${id} step`);
    assert.equal(step['continue-on-error'], true);
    assert.equal(step.uses, './.release-control/.github/actions/verify-immutable-release-candidate');
    assert.match(step.if, /always\(\)/);
  }
  const outputSource = verifyJob.steps.find((step) => step.id === 'outputs')?.run ?? '';
  for (const id of ['cli', 'stack', 'server', 'runner', 'ui_web']) {
    assert.match(outputSource, new RegExp(`emit_result ${id} `));
  }

  const owner = action('verify-immutable-release-candidate');
  const ownerSource = owner.runs.steps.map((step) => step.run ?? '').join('\n');
  assert.match(ownerSource, /verify-release-candidate-identity\.mjs/);
  assert.match(ownerSource, /download-release-assets\.mjs/);
  assert.match(ownerSource, /verify-artifacts\.mjs/);
  const downloadStep = owner.runs.steps.find((step) => step.id === 'download');
  const verifyStep = owner.runs.steps.find((step) => step.id === 'verify');
  assert.ok(downloadStep?.env.GH_TOKEN);
  assert.ok(downloadStep?.env.GITHUB_TOKEN);
  assert.equal('GH_TOKEN' in (verifyStep?.env ?? {}), false);
  assert.equal('GITHUB_TOKEN' in (verifyStep?.env ?? {}), false);

  const grouped = workflow('release-verify.yml').jobs.verify_candidate_identity;
  assert.ok(
    grouped.steps.some((step) => /--candidate-build-run-id "\$CANDIDATE_BUILD_RUN_ID"[\s\S]*--publication-run-id "\$PUBLICATION_RUN_ID"[\s\S]*--derive-targets true/.test(step.run ?? '')),
    'aggregate run provenance and release targets must remain owned by the canonical verifier',
  );
  for (const id of ['cli', 'stack', 'server', 'runner', 'ui_web']) {
    const step = grouped.steps.find((candidate) => candidate.id === `verify_${id}`);
    assert.ok(step, `aggregate verifier must delegate ${id} artifact verification to the shared owner`);
    assert.equal(step.uses, './.release-control/.github/actions/verify-immutable-release-candidate');
    assert.match(step.if, /always\(\)/);
  }

  const channel = workflow('release-channel.yml');
  const independent = channel.jobs.verify_candidates;
  for (const [product, candidate, promotion] of [
    ['cli', 'publish_cli_binaries', 'promote_cli_binaries'],
    ['stack', 'publish_hstack_binaries', 'promote_hstack_binaries'],
    ['server', 'publish_server_runtime', 'promote_server_runtime'],
    ['runner', 'publish_runner_binaries', 'promote_runner_binaries'],
    ['ui_web', 'publish_ui_web', 'promote_ui_web'],
  ]) {
    assert.ok(needs(independent).includes(candidate), `${product} must receive candidate provenance`);
    assert.equal(independent.with[`candidate_${product}_version`], `\${{ needs.${candidate}.result == 'success' && needs.${candidate}.outputs.version || '' }}`);
    assert.match(channel.jobs[promotion].if, new RegExp(`needs\\.verify_candidates\\.outputs\\.${product}_verified == 'true'`));
    assert.doesNotMatch(channel.jobs[promotion].if, /needs\.verify_candidates\.result == 'success'/,
      'a failed sibling cannot suppress an independently verified promotion');
  }
  assert.ok(needs(channel.jobs.release_status).includes('verify_candidates'));
});

test('a resumed dev release rebuilds only the candidates its origin run did not finish', async () => {
  // The publishers reject a resumed version together with a prepared one, so rebuilding a resumed
  // product makes every dev resume fail.
  const { validatePublisherPhaseInputs } = await import('../pipeline/release/lib/release-arguments.mjs');
  const { jobs } = workflow('release.yml');
  const channelJobs = workflow('release-channel.yml').jobs;
  const products = {
    cli: 'publish_cli_binaries_needed', stack: 'publish_stack', server: 'publish_server_runtime_needed',
    runner: 'publish_runner_binaries_needed', ui_web: 'publish_ui_web_needed',
  };
  const evaluate = (expression, { inputs = {}, needs: jobNeeds = {}, github = {} }) => Function(
    'inputs', 'needs', 'github', 'fromJSON', 'cancelled',
    `return ${expression.replace(/^\$\{\{\s*|\s*\}\}$/g, '')};`,
  )(inputs, jobNeeds, github, JSON.parse, () => false);
  const github = { event_name: 'workflow_dispatch' };
  const inputs = { environment: 'dev', resume_run_id: '123', dry_run: false };
  for (const resumed of Object.keys(products)) {
    const plan = { reuse_ui_web_version: '' };
    for (const [product, selected] of Object.entries(products)) {
      plan[selected] = 'true';
      plan[`resume_${product}_version`] = product === resumed ? '0.3.0-dev.1' : '';
    }
    const jobNeeds = { plan_dev: { result: 'success', outputs: { plan_json: JSON.stringify(plan) } } };
    for (const product of Object.keys(products).filter(product => product !== 'cli')) {
      const prepared = evaluate(jobs[`prepare_${product}_production`].if, { inputs, github, needs: jobNeeds });
      assert.equal(Boolean(prepared), product !== resumed, `${product} while ${resumed} is resumed`);
      const publisher = Object.values(channelJobs).find(job => job.with?.prepared_version === `\${{ inputs.shared_prepared_${product}_version }}`);
      const resumeVersion = evaluate(publisher.with.resume_version, { needs: { plan: { outputs: plan } } });
      assert.doesNotThrow(() => validatePublisherPhaseInputs({
        preparedVersion: prepared ? '0.3.0-dev.2' : '', resumeVersion, authorizedSha: 'a'.repeat(40), channel: 'dev',
      }));
    }
  }
});
