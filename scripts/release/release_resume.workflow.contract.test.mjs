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

function evaluate(expression, { inputs = {}, needs = {}, steps = {}, github = {} } = {}) {
  return Function('inputs', 'needs', 'steps', 'github', 'fromJSON', 'format', 'always', 'cancelled',
    `return ${expression.replace(/^\$\{\{\s*|\s*\}\}$/g, '')};`)(
    inputs, needs, steps, github, JSON.parse,
    (template, ...args) => template.replace(/\{(\d+)\}/g, (_, index) => String(args[Number(index)])),
    () => true, () => false,
  );
}

test('one trusted reusable workflow resolves prior release candidates by exact run and fatal digest verification', () => {
  const parsed = workflow('resolve-release-resume.yml');
  assert.ok(parsed.on.workflow_call.inputs.origin_run_id);
  assert.ok(parsed.on.workflow_call.inputs.expected_workflow);
  assert.ok(parsed.on.workflow_call.inputs.expected_channel);
  for (const output of [
    'source_sha',
    'desktop_run_number',
    'desktop_origin_run_id',
    'desktop_artifacts',
    'desktop_finalized_artifacts',
    'cli_version',
    'stack_version',
    'server_version',
    'ui_web_version',
    'cli_requested',
    'stack_requested',
    'server_requested',
    'ui_web_requested',
    'deploy_ui_requested',
    'deploy_server_requested',
    'deploy_website_requested',
    'deploy_docs_requested',
    'docker_requested',
    'npm_requested',
    'deploy_ui_complete',
    'ui_ota_complete',
    'ui_native_ios_complete',
    'ui_native_android_complete',
    'ui_apk_complete',
    'deploy_server_complete',
    'deploy_website_complete',
    'deploy_docs_complete',
    'docker_complete',
    'npm_complete',
  ]) {
    assert.ok(parsed.on.workflow_call.outputs[output], `missing resume output ${output}`);
  }
  const resolveJob = parsed.jobs.resolve;
  assert.equal(resolveJob['timeout-minutes'], 15);
  assert.equal(resolveJob.permissions.actions, 'read');
  assert.equal(resolveJob.permissions.contents, 'read');
  const resolveStep = resolveJob.steps.find((step) => step.id === 'resolve');
  assert.equal(resolveStep.uses, './.github/actions/resolve-release-resume');
  for (const input of ['origin_run_id', 'expected_workflow', 'expected_channel', 'expected_source_sha', 'expected_operation_id', 'status_artifact_name']) {
    assert.equal(resolveStep.with[input], `\${{ inputs.${input} }}`);
  }
  const resolver = action('resolve-release-resume');
  assert.equal(resolver.outputs.desktop_origin_run_id.value, '${{ (steps.resume.outputs.desktop_origin_run_id || steps.empty.outputs.desktop_origin_run_id) }}');
  const source = resolver.runs.steps.map((step) => step.run ?? '').join('\n');
  assert.match(source, /resolve-release-resume\.mjs[\s\S]*--mode inspect/);
  assert.match(source, /resolve-release-resume\.mjs[\s\S]*--mode download/);
  assert.match(source, /--artifact-id "\$STATUS_ARTIFACT_ID"/);
  assert.match(source, /--artifact-digest "\$EXPECTED_DIGEST"/);
  assert.match(source, /resolve-release-resume\.mjs[\s\S]*--mode resolve/);
  assert.equal((source.match(/\/jobs\?filter=latest&per_page=50/g) ?? []).length, 1, 'one canonical origin retrieval owns nested completion evidence');
  assert.match(source, /--jobs-json "\$RUNNER_TEMP\/resume-jobs.json"/);
  const resolverStep = resolver.runs.steps.find((step) => /--mode resolve/.test(step.run ?? ''));
  // The resolver reads public releases and tags to recover legacy published candidates.
  assert.equal(resolverStep?.env?.GH_TOKEN, '${{ github.token }}', 'resolve step can call the GitHub API');
  // GitHub's run listing endpoints returned transient HTTP 502s three times on 2026-11-17.
  assert.match(source, /gh_api_paginate_retry\(\) \{[\s\S]*for attempt in 1 2 3/, 'origin retrieval retries transient GitHub API failures');
  assert.match(source, /gh_api_paginate_retry "repos\/\$\{GH_REPO\}\/actions\/runs\/\$\{ORIGIN_RUN_ID\}\/jobs\?filter=latest&per_page=50" "\$RUNNER_TEMP\/resume-jobs.json"/);
  assert.match(source, /gh_api_paginate_retry "repos\/\$\{GH_REPO\}\/actions\/runs\/\$\{ORIGIN_RUN_ID\}\/artifacts\?per_page=100" "\$RUNNER_TEMP\/resume-artifacts.json"/);

  const ui = workflow('promote-ui.yml');
  const mobile = workflow('build-ui-mobile-local.yml');
  for (const input of ['ui_ota_complete', 'ui_native_ios_complete', 'ui_native_android_complete', 'ui_apk_complete']) {
    assert.equal(ui.on.workflow_call.inputs[input]?.type, 'boolean');
    assert.equal(ui.on.workflow_call.inputs[input]?.default, false);
  }
  const evaluate = (expression, inputs) => Function('inputs', 'needs', 'cancelled', `return ${expression.replace(/^\$\{\{\s*|\s*\}\}$/g, '')};`)(
    inputs, { validate_candidate: { result: 'success' } }, () => false,
  );
  const fresh = { expo_action: 'full', ui_ota_complete: false, ui_native_ios_complete: false, ui_native_android_complete: false, ui_apk_complete: false };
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
  assert.equal(mobile.jobs.build_ios.name, 'Build (ios)');
  assert.equal(mobile.jobs.build_android.name, 'Build (android)');
  assert.equal(mobile.jobs.publish_android_apk.name, 'Sign and publish Android APK');
  for (const [job, names] of [
    [ui.jobs.validate_candidate, ['Prepare Android OTA artifact without credentials', 'Prepare iOS OTA artifact without credentials', 'Upload prepared OTA artifacts']],
    [ui.jobs.promote, ['Enable Corepack', 'Install trusted OTA publisher dependencies', 'Download prepared OTA artifacts', 'Publish Android OTA from validated bytes', 'Publish iOS OTA from validated bytes']],
  ]) {
    for (const name of names) {
      const steps = job.steps.filter((step) => step.name === name);
      assert.equal(steps.length, 1);
      assert.equal(evaluate(steps[0].if, fresh), true);
      assert.equal(evaluate(steps[0].if, complete), false, 'satisfied OTA does not export or republish');
    }
  }
});

for (const [name, buildJobs] of [
  ['publish-cli-binaries.yml', ['prepare', 'build_candidate', 'finalize_darwin', 'finalize_publish']],
  ['publish-hstack-binaries.yml', ['prepare', 'build_candidate', 'finalize_darwin', 'finalize_publish']],
  ['publish-server-runtime.yml', ['build_candidate', 'finalize_darwin', 'finalize_publish']],
  ['publish-ui-web.yml', ['prepare', 'build_candidate', 'publish']],
]) {
  test(`${name} reuses a verified immutable candidate without rebuilding or promoting it`, () => {
    const parsed = workflow(name);
    assert.ok(parsed.on.workflow_dispatch.inputs.resume_version);
    assert.ok(parsed.on.workflow_call.inputs.resume_version);
    const guardName = name === 'publish-runner-binaries.yml' ? 'release_actor_guard' : 'prepare';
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

test('scheduled dev consumes canonical resume source and risk facts and records independent delivery identities', () => {
  const parsed = workflow('release.yml');
  const channel = workflow('release-channel.yml');
  const plan = workflow('release-channel-plan.yml').jobs.plan;
  assert.ok(parsed.on.workflow_dispatch.inputs.resume_run_id);
  const inlineResume = parsed.jobs.prepare_release_candidate.steps.find(step => step.id === 'resolve');
  assert.equal(inlineResume.uses, './.github/actions/resolve-release-resume');
  assert.equal(inlineResume.with.expected_workflow, '.github/workflows/release.yml');
  assert.equal(inlineResume.with.expected_channel, 'dev');
  const admittedRisks = JSON.stringify({ cliUpgrade: false, sessionContinuity: true, relayUpgrade: false });
  const steps = {
    resolve_resume: { outputs: { verification_risks_json: admittedRisks } },
    dev_risk: { outputs: { verification_risks_json: 'different' } },
  };
  assert.equal(evaluate(plan.steps.find(step => step.id === 'dev_risk').if, { inputs: { environment: 'dev' }, steps }), false);
  assert.equal(evaluate(plan.outputs.verification_risks_json, { steps }), admittedRisks);
  const identity = parsed.jobs.prepare_release_candidate.steps.find((step) => step.id === 'identity');
  const sourceSha = 'a'.repeat(40);
  assert.equal(evaluate(identity.env.SOURCE, { inputs: {}, steps: { resolve: { outputs: { source_sha: sourceSha } } } }), sourceSha);
  assert.equal(evaluate(identity.env.SOURCE, { inputs: {}, steps: { resolve: { outputs: {} } } }), 'heads/dev');
  assert.equal(parsed.jobs.release_channels.uses, './.github/workflows/release-channel.yml');
  const statusProjection = channel.jobs.release_status.steps.find(step => step.env?.RELEASE_RUN);
  assert.match(statusProjection.run, /project-release-status\.mjs[\s\S]*--mode standard/);
  const facts = { source_sha: sourceSha, verification_risks_json: admittedRisks, ui_mobile_requested: 'true', ui_desktop_requested: 'true', resume_mobile_complete: 'true', resume_desktop_complete: 'false', resume_desktop_origin_run_id: '37' };
  const context = { inputs: { resume_run_id: '41' }, github: { run_id: '42' }, needs: { plan: { outputs: { value: JSON.stringify(facts) } } } };
  assert.equal(evaluate(statusProjection.env.SOURCE_SHA, context), sourceSha);
  assert.equal(evaluate(statusProjection.env.VERIFICATION_RISKS_JSON, context), admittedRisks);
  for (const surface of ['UI_MOBILE', 'UI_DESKTOP']) {
    assert.equal(evaluate(statusProjection.env[`REQUEST_${surface}`], context), true);
  }
  assert.equal(evaluate(statusProjection.env.UI_MOBILE_RESUME_COMPLETE, context), 'true');
  assert.equal(evaluate(statusProjection.env.UI_DESKTOP_RESUME_COMPLETE, context), 'false');
  assert.equal(evaluate(statusProjection.env.DESKTOP_ORIGIN_RUN_ID, context), '37', 'status retains the original candidate provenance across intermediate resumes');
});

test('full release resume binds the prior run to the same operation and authorized source', () => {
  const parsed = workflow('release-channel.yml');
  const plan = workflow('release-channel-plan.yml').jobs.plan;
  assert.ok(workflow('release.yml').on.workflow_dispatch.inputs.resume_run_id);
  const resume = plan.steps.find((step) => step.id === 'resolve_resume');
  assert.equal(resume.uses, './.github/actions/resolve-release-resume');
  assert.equal(parsed.on.workflow_call.inputs.combined_preview_production, undefined);
  assert.match(resume.with.expected_workflow, /release\.yml/);
  assert.equal(resume.with.expected_source_sha, '${{ fromJSON(steps.request.outputs.request_json).authorized_promotion_source_sha }}');
  assert.equal(resume.with.expected_operation_id, '${{ fromJSON(steps.request.outputs.request_json).hmaint_operation_id }}');
  assert.ok(plan.steps.indexOf(resume) < plan.steps.findIndex((step) => step.id === 'bump_plan'));
  assert.equal(resume['continue-on-error'], undefined, 'failed resume admission stops the merged plan');
  const resumeResolver = workflow('resolve-release-resume.yml');
  for (const output of ['cli_rolling_complete', 'stack_rolling_complete', 'server_rolling_complete', 'ui_web_rolling_complete']) {
    assert.ok(resumeResolver.on.workflow_call.outputs[output], `expected resume output ${output}`);
  }
  const bumpPlanStep = plan.steps.find((step) => step.id === 'bump_plan');
  assert.equal(bumpPlanStep.env.RESUME_CLI_VERSION, '${{ steps.resolve_resume.outputs.cli_version }}');
  assert.equal(bumpPlanStep.env.RESUME_STACK_VERSION, '${{ steps.resolve_resume.outputs.stack_version }}');
  assert.equal(bumpPlanStep.env.RESUME_SERVER_VERSION, '${{ steps.resolve_resume.outputs.server_version }}');
  assert.match(bumpPlanStep.run, /--resume-cli-version "\$\{RESUME_CLI_VERSION\}"/);
  assert.match(bumpPlanStep.run, /--resume-stack-version "\$\{RESUME_STACK_VERSION\}"/);
  assert.match(bumpPlanStep.run, /--resume-server-version "\$\{RESUME_SERVER_VERSION\}"/);
  for (const [jobName, output] of [
    ['publish_cli_binaries', 'cli_version'],
    ['publish_hstack_binaries', 'stack_version'],
    ['publish_server_runtime', 'server_version'],
    ['publish_ui_web', 'ui_web_version'],
  ]) {
    assert.ok(needs(parsed.jobs[jobName]).includes('plan'));
    const candidateFallback = jobName === 'publish_ui_web' ? " || fromJSON(needs.plan.outputs.value || '{}').reuse_ui_web_version" : '';
    assert.equal(parsed.jobs[jobName].with.resume_version, `\${{ fromJSON(needs.plan.outputs.value || '{}').resume_${output}${candidateFallback} }}`);
  }
  const statusProjection = parsed.jobs.release_status.steps.find((step) => String(step.name).includes('Project release status'));
  assert.match(statusProjection.run, /project-release-status\.mjs/);
  assert.equal(statusProjection.env.CLI_VERSION, '${{ needs.publish_cli_binaries.outputs.version }}');
  assert.equal(statusProjection.env.CLI_RESUME_VERIFIED, "${{ needs.verify_candidates.outputs.cli_verified == 'true' }}");
  assert.equal(statusProjection.env.IMMUTABLE_VERIFICATION_RESULT, '${{ needs.verify_release_candidates.result }}');
  assert.match(String(plan.outputs.publish_docker_needed), /steps\.resolve_resume\.outputs\.docker_requested == 'true'/);
  assert.match(String(plan.outputs.publish_docker_relay_needed), /docker_requested == 'true' && steps\.resolve_resume\.outputs\.server_requested == 'true'/);
  assert.match(String(plan.outputs.publish_docker_dev_box_needed), /docker_requested == 'true' && steps\.resolve_resume\.outputs\.cli_requested == 'true'/);
  assert.match(String(parsed.jobs.publish_docker.if), /fromJSON\(needs\.plan\.outputs\.value \|\| '\{\}'\)\.publish_docker_needed == 'true'/);
  assert.match(String(parsed.jobs.publish_docker.if), /fromJSON\(needs\.plan\.outputs\.value \|\| '\{\}'\)\.resume_docker_complete != 'true'/);
  assert.match(String(parsed.jobs.publish_docker.with.build_relay), /fromJSON\(needs\.plan\.outputs\.value \|\| '\{\}'\)\.publish_docker_relay_needed == 'true'/);
  assert.match(String(parsed.jobs.publish_docker.with.build_dev_box), /fromJSON\(needs\.plan\.outputs\.value \|\| '\{\}'\)\.publish_docker_dev_box_needed == 'true'/);
  assert.match(String(statusProjection.env.REQUEST_DOCKER), /fromJSON\(needs\.plan\.outputs\.value \|\| '\{\}'\)\.resume_docker_requested == 'true'/);
  for (const [jobName, output] of [
    ['promote_cli_binaries', 'cli_rolling_complete'],
    ['promote_hstack_binaries', 'stack_rolling_complete'],
    ['promote_server_runtime', 'server_rolling_complete'],
    ['promote_ui_web', 'ui_web_rolling_complete'],
  ]) {
    assert.ok(needs(parsed.jobs[jobName]).includes('plan'));
    assert.match(String(parsed.jobs[jobName].if), new RegExp(`fromJSON\\(needs\\.plan\\.outputs\\.value \\|\\| '\\{\\}'\\)\\.resume_${output} != 'true'`));
  }
  assert.equal(statusProjection.env.CLI_ROLLING_RESUME_COMPLETE, "${{ fromJSON(needs.plan.outputs.value || '{}').resume_cli_rolling_complete }}");
  assert.ok(needs(parsed.jobs.deploy_ui).includes('plan'));
  assert.match(String(plan.outputs.deploy_ui_requested), /steps\.resolve_resume\.outputs\.deploy_ui_requested == 'true'/);
  const resumedWeb = { resolve_resume: { outputs: { deploy_ui_web_requested: 'true', ui_web_requested: 'true' } }, bump_plan: { outputs: { publish_ui_web: 'false' } } };
  for (const environment of ['preview', 'production', 'dev']) {
    assert.equal(evaluate(plan.outputs.deploy_ui_web, { inputs: { environment }, steps: resumedWeb }), environment !== 'dev', 'dev delivery must not become a web/store deployment');
  }
  assert.match(String(parsed.jobs.deploy_ui.if), /fromJSON\(needs\.plan\.outputs\.value \|\| '\{\}'\)\.deploy_ui_requested == 'true'/);
  assert.match(String(parsed.jobs.deploy_ui.if), /fromJSON\(needs\.plan\.outputs\.value \|\| '\{\}'\)\.deploy_ui_resume_complete != 'true'/);
  assert.match(String(plan.outputs.deploy_ui_resume_complete), /steps\.resolve_resume\.outputs\.deploy_ui_complete == 'true'/);
  assert.match(String(plan.outputs.deploy_ui_resume_complete), /steps\.resolve_resume\.outputs\.deploy_ui_expo_action == fromJSON\(steps\.request\.outputs\.request_json\)\.ui_expo_action/);
  assert.match(String(plan.outputs.deploy_ui_resume_complete), /steps\.resolve_resume\.outputs\.deploy_ui_desktop_mode == fromJSON\(steps\.request\.outputs\.request_json\)\.desktop_mode/);
  assert.match(String(parsed.jobs.deploy_ui.with.desktop_mode), /fromJSON\(needs\.plan\.outputs\.value \|\| '\{\}'\)\.deploy_ui_desktop_mode/);
  const uiPromotion = workflow('promote-ui.yml');
  for (const [input, output] of [
    ['resume_desktop_artifacts', 'desktop_artifacts'],
    ['resume_desktop_finalized_artifacts', 'desktop_finalized_artifacts'],
    ['resume_desktop_run_number', 'desktop_run_number'],
    ['resume_source_sha', 'source_sha'],
  ]) {
    assert.equal(parsed.jobs.deploy_ui.with[input], `\${{ fromJSON(needs.plan.outputs.value || '{}').resume_${output} }}`);
    assert.equal(uiPromotion.on.workflow_call.inputs[input]?.type, 'string');
    assert.equal(uiPromotion.jobs.desktop.with[input], `\${{ inputs.${input} }}`);
  }
  for (const output of ['ui_ota_complete', 'ui_native_ios_complete', 'ui_native_android_complete', 'ui_apk_complete']) {
    assert.match(String(parsed.jobs.deploy_ui.with[output]), new RegExp(`fromJSON\\(needs\\.plan\\.outputs\\.value \\|\\| '\\{\\}'\\)\\.resume_${output} == 'true'`));
    assert.match(String(parsed.jobs.deploy_ui.with[output]), /fromJSON\(needs\.plan\.outputs\.value \|\| '\{\}'\)\.resume_deploy_ui_expo_action == inputs\.ui_expo_action/);
  }
  assert.match(String(statusProjection.env.REQUEST_DEPLOY_UI), /fromJSON\(needs\.plan\.outputs\.value \|\| '\{\}'\)\.resume_deploy_ui_requested == 'true'/);
  assert.match(String(statusProjection.env.REQUEST_DEPLOY_UI), /fromJSON\(needs\.plan\.outputs\.value \|\| '\{\}'\)\.deploy_ui_requested == 'true'/);
  for (const [jobName, outputName, requestEnv] of [
    ['deploy_server', 'deploy_server_requested', 'REQUEST_DEPLOY_SERVER'],
    ['deploy_website', 'deploy_website_requested', 'REQUEST_DEPLOY_WEBSITE'],
    ['deploy_docs', 'deploy_docs_requested', 'REQUEST_DEPLOY_DOCS'],
  ]) {
    assert.ok(needs(parsed.jobs[jobName]).includes('plan'));
    assert.match(String(plan.outputs[outputName]), new RegExp(`steps\\.resolve_resume\\.outputs\\.${outputName} == 'true'`));
    assert.match(String(parsed.jobs[jobName].if), new RegExp(`fromJSON\\(needs\\.plan\\.outputs\\.value \\|\\| '\\{\\}'\\)\\.${outputName} == 'true'`));
    assert.match(String(parsed.jobs[jobName].if), new RegExp(`fromJSON\\(needs\\.plan\\.outputs\\.value \\|\\| '\\{\\}'\\)\\.resume_${outputName.replace('_requested', '_complete')} != 'true'`));
    assert.match(String(statusProjection.env[requestEnv]), new RegExp(`fromJSON\\(needs\\.plan\\.outputs\\.value \\|\\| '\\{\\}'\\)\\.resume_${outputName} == 'true'`));
  }
  assert.match(String(statusProjection.env.REQUEST_NPM), /fromJSON\(needs\.plan\.outputs\.value \|\| '\{\}'\)\.resume_npm_requested == 'true'/);
  assert.match(String(parsed.jobs.publish_npm.if), /fromJSON\(needs\.plan\.outputs\.value \|\| '\{\}'\)\.resume_npm_complete != 'true'/);
  assert.ok(needs(parsed.jobs.publish_npm).includes('publish_cli_binaries'));
  assert.ok(needs(parsed.jobs.publish_npm).includes('publish_hstack_binaries'));
  assert.ok(needs(parsed.jobs.publish_npm).includes('publish_server_runtime'));
  assert.equal(parsed.jobs.publish_npm.with.cli_version, '${{ needs.publish_cli_binaries.outputs.version }}');
  assert.equal(parsed.jobs.publish_npm.with.stack_version, '${{ needs.publish_hstack_binaries.outputs.version }}');
  assert.equal(parsed.jobs.publish_npm.with.server_version, '${{ needs.publish_server_runtime.outputs.version }}');
  for (const name of ['DEPLOY_SERVER_RESUME_COMPLETE', 'DEPLOY_WEBSITE_RESUME_COMPLETE', 'DEPLOY_DOCS_RESUME_COMPLETE', 'DOCKER_RESUME_COMPLETE', 'NPM_RESUME_COMPLETE']) {
    assert.match(String(statusProjection.env[name]), /fromJSON\(needs\.plan\.outputs\.value \|\| '\{\}'\)\.resume_/, `${name} must preserve accepted resume evidence`);
  }
  assert.match(String(statusProjection.env.DEPLOY_UI_RESUME_COMPLETE), /fromJSON\(needs\.plan\.outputs\.value \|\| '\{\}'\)\.deploy_ui_resume_complete/);
});
test('shared candidate verification independently certifies successful immutable siblings for resume', () => {
  const verifier = workflow('verify-release-resume-candidates.yml');
  for (const output of ['cli_verified', 'stack_verified', 'server_verified', 'ui_web_verified']) {
    assert.ok(verifier.on.workflow_call.outputs[output], `missing per-product output ${output}`);
  }
  const verifyJob = verifier.jobs.verify;
  const productSteps = new Map(
    verifyJob.steps
      .filter((step) => String(step.id ?? '').startsWith('verify_'))
      .map((step) => [step.id, step]),
  );
  for (const id of ['verify_cli', 'verify_stack', 'verify_server', 'verify_ui_web']) {
    const step = productSteps.get(id);
    assert.ok(step, `missing independent ${id} step`);
    assert.equal(step['continue-on-error'], true);
    assert.equal(step.uses, './.release-control/.github/actions/verify-immutable-release-candidate');
    assert.match(step.if, /always\(\)/);
  }

  const owner = action('verify-immutable-release-candidate');
  const ownerSource = owner.runs.steps.map((step) => step.run ?? '').join('\n');
  assert.match(ownerSource, /verify-release-candidate-identity\.mjs/);
  assert.match(ownerSource, /download-release-assets\.mjs/);
  assert.doesNotMatch(ownerSource, /gh release download/);
  assert.match(ownerSource, /verify-artifacts\.mjs/);
  const downloadStep = owner.runs.steps.find((step) => step.id === 'download');
  const verifyStep = owner.runs.steps.find((step) => step.id === 'verify');
  assert.ok(downloadStep?.env.GH_TOKEN);
  assert.ok(downloadStep?.env.GITHUB_TOKEN);
  assert.equal('GH_TOKEN' in (verifyStep?.env ?? {}), false);
  assert.equal('GITHUB_TOKEN' in (verifyStep?.env ?? {}), false);

  const grouped = workflow('release-verify.yml').jobs.verify_candidate;
  for (const id of ['cli', 'stack', 'server', 'ui_web']) {
    const step = grouped.steps.find((candidate) => candidate.id === `verify_${id}`);
    assert.ok(step, `grouped verifier must delegate ${id} to the shared owner`);
    assert.equal(step.uses, './.release-control/.github/actions/verify-immutable-release-candidate');
    assert.match(step.if, /always\(\)/);
  }

  const parsed = workflow('release-channel.yml');
  const independent = parsed.jobs.verify_candidates;
  const candidates = ['publish_cli_binaries', 'publish_hstack_binaries', 'publish_server_runtime', 'publish_ui_web'];
  const results = Object.fromEntries(candidates.map(candidate => [candidate, { result: 'failure', outputs: { version: 'unverified' } }]));
  for (const [index, input] of ['candidate_cli_version', 'candidate_stack_version', 'candidate_server_version', 'candidate_ui_web_version'].entries()) {
    const candidate = candidates[index];
    assert.ok(needs(independent).includes(candidate));
    assert.equal(evaluate(independent.with[input], { needs: results }), '');
    assert.equal(evaluate(independent.with[input], { needs: { ...results, [candidate]: { result: 'success', outputs: { version: '1.2.3-dev.4' } } } }), '1.2.3-dev.4');
  }
  assert.match(independent.if, /always\(\)/);
  assert.ok(needs(parsed.jobs.release_status).includes('verify_candidates'));
});

test('scheduled idle runs replace the dev status artifact without competing with publish status', () => {
  const idle = workflow('release.yml').jobs.scheduled_idle_status;
  const upload = idle.steps.find((step) => step.with?.name === 'happier-release-status-dev');
  assert.ok(upload);
  assert.equal(upload.with.overwrite, true);
  for (const decision of ['publish', 'already_current', 'blocked_ci']) {
    assert.equal(evaluate(idle.if, { github: { event_name: 'schedule' }, needs: { prepare_release_candidate: { outputs: { decision } } } }), decision !== 'publish');
  }
});

test('release.yml defaults its replaceable status artifact to the canonical name', () => {
  const parsed = workflow('release-channel.yml');
  assert.equal(parsed.on.workflow_call.inputs.combined_preview_production, undefined);
  const upload = parsed.jobs.release_status.steps.find(
    (step) => String(step.with?.name).includes('happier-release-status-{0}'),
  );
  assert.ok(upload, 'release.yml must upload the selected release status artifact');
  assert.equal(upload.with.overwrite, true);
  for (const [environment, expected] of [
    ['dev', 'happier-release-status-dev'],
    ['production', 'happier-release-status'],
  ]) assert.equal(evaluate(upload.with.name, { inputs: { environment } }), expected);
});

test('a resumed release still deploys the server when an earlier attempt already promoted its runtime', () => {
  // Release rel_6f62b94c (2026-11-26): attempt 2 promoted the server runtime, then deploy_server failed on a transient
  // GitHub 404. Later attempts skipped promote_server_runtime as complete, and deploy_server required it to succeed in
  // the same attempt, so it never ran again and production's verification, promotion and Latest stayed skipped.
  const deployServer = workflow('release-channel.yml').jobs.deploy_server;
  const plan = { resume_server_rolling_complete: 'true', resume_server_version: '1.2.2', deploy_server_requested: 'true' };
  const context = {
    inputs: { dry_run: false },
    needs: {
      plan: { result: 'success', outputs: { value: JSON.stringify(plan) } },
      publish_server_runtime: { result: 'skipped', outputs: {} },
      verify_candidates: { result: 'skipped', outputs: {} },
    },
  };
  assert.equal(evaluate(deployServer.if, context), true, 'completed rolling evidence admits deployment without rerunning promotion');
  assert.equal(evaluate(deployServer.with.server_version, context), '1.2.2');
  context.needs.plan.outputs.value = JSON.stringify({ ...plan, resume_server_rolling_complete: 'false' });
  assert.equal(evaluate(deployServer.if, context), false, 'a skipped unverified runtime needs completed rolling evidence');
  context.needs.publish_server_runtime = { result: 'success', outputs: { version: '1.2.3' } };
  context.needs.verify_candidates = { result: 'success', outputs: { server_verified: 'true' } };
  assert.equal(evaluate(deployServer.if, context), true, 'a newly verified immutable runtime can deploy independently of rolling promotion');
  assert.equal(evaluate(deployServer.with.server_version, context), '1.2.3');
});

test('a resumed dev release rebuilds only the candidates its origin run did not finish', async () => {
  // The publishers reject a resumed version together with a prepared one, so rebuilding a resumed
  // product makes every dev resume fail.
  const { validatePublisherPhaseInputs } = await import('../pipeline/release/lib/release-arguments.mjs');
  const { jobs } = workflow('release.yml');
  const channelJobs = workflow('release-channel.yml').jobs;
  const products = {
    cli: 'publish_cli_binaries_needed', stack: 'publish_stack', server: 'publish_server_runtime_needed', ui_web: 'publish_ui_web_needed',
  };
  const github = { event_name: 'workflow_dispatch' };
  const inputs = { channel: 'dev', resume_run_id: '123', dry_run: false };
  for (const resumed of Object.keys(products)) {
    const plan = { reuse_ui_web_version: '' };
    for (const [product, selected] of Object.entries(products)) {
      plan[selected] = 'true';
      plan[`resume_${product}_version`] = product === resumed ? '0.2.1-dev.1' : '';
    }
    const jobNeeds = { plan_dev: { result: 'success', outputs: { plan_json: JSON.stringify(plan) } } };
    for (const product of Object.keys(products)) {
      const prepared = evaluate(jobs[`prepare_${product}_production`].if, { inputs, github, needs: jobNeeds });
      assert.equal(Boolean(prepared), product !== resumed, `${product} while ${resumed} is resumed`);
      const publisher = Object.values(channelJobs).find(job => job.with?.prepared_version === `\${{ inputs.shared_prepared_${product}_version }}`);
      const resumeVersion = evaluate(publisher.with.resume_version, { needs: { plan: { outputs: { value: JSON.stringify(plan) } } } });
      assert.doesNotThrow(() => validatePublisherPhaseInputs({
        preparedVersion: prepared ? '0.2.1-dev.2' : '', resumeVersion, authorizedSha: 'a'.repeat(40), channel: 'dev',
      }));
    }
  }
});
