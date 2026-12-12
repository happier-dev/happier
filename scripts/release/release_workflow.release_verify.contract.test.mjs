import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';
import { evaluate } from './releaseConditionsTestkit.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..');

async function loadPlan() {
  return YAML.parse(await readFile(join(repoRoot, '.github/workflows/release-channel-plan.yml'), 'utf8')).jobs.plan;
}

test('one channel verification resolves the selected product suite union once', async () => {
  const workflow = YAML.parse(await readFile(join(repoRoot, '.github/workflows/release-channel.yml'), 'utf8'));
  const verifiers = Object.values(workflow.jobs).filter((job) => job.uses === './.github/workflows/release-verify.yml');
  assert.equal(verifiers.length, 1, 'one admitted channel must resolve and run its artifact suite union once');
});

test('release workflow verifies immutable candidates before promoting preview or production channels', async () => {
  const raw = await readFile(join(repoRoot, '.github', 'workflows', 'release-channel.yml'), 'utf8');

  const workflow = YAML.parse(raw);
  assert.equal(workflow.on.workflow_call.inputs.ci_run_id.type, 'string');
  assert.equal(workflow.on.workflow_call.inputs.ci_run_id.default, '');
  const sourceRaw = await readFile(join(repoRoot, '.github/workflows/release-source-validation.yml'), 'utf8');
  assert.match(sourceRaw, /CI_RUN_ID:\s*\$\{\{ inputs\.ci_run_id \}\}/);
  assert.match(sourceRaw, /--run-id "\$CI_RUN_ID"/);
  assert.doesNotMatch(sourceRaw, /format\(\x27--run-id \{0\}\x27/);


  assert.match(
    raw,
    /publish_server_runtime:[\s\S]*?publish_rolling:\s*false/,
    'server artifacts must remain immutable candidates until verification succeeds',
  );
  assert.match(
    raw,
    /publish_ui_web:[\s\S]*?publish_rolling:\s*false/,
    'UI artifacts must remain immutable candidates until verification succeeds',
  );
  assert.match(
    raw,
    /publish_cli_binaries:[\s\S]*?publish_rolling:\s*false/,
    'CLI artifacts must remain immutable candidates until verification succeeds',
  );
  for (const [product, publisher] of [['cli', 'cli_binaries'], ['stack', 'hstack_binaries'], ['server', 'server_runtime'], ['ui_web', 'ui_web']]) {
    const verifier = workflow.jobs.verify_candidates;
    assert.equal(verifier.uses, './.github/workflows/release-verify.yml');
    assert.equal(verifier.with.candidate_source_sha, "${{ fromJSON(needs.plan.outputs.value || '{}').source_sha }}");
    assert.match(verifier.with[`candidate_${product}_version`], new RegExp(`needs\\.publish_${publisher}\\.outputs\\.version`));
    const promotion = workflow.jobs[`promote_${publisher}`];
    assert.ok(promotion.needs.includes('verify_candidates'));
    assert.equal(promotion.with.retry_version, `\${{ needs.publish_${publisher}.outputs.version }}`);
  }

  for (const job of ['promote_hstack_binaries', 'promote_cli_binaries', 'promote_server_runtime', 'promote_ui_web']) {
    assert.ok(workflow.jobs.release_verify.needs.includes(job));
  }
  for (const optionalJob of ['deploy_ui', 'deploy_website', 'deploy_docs', 'publish_docker', 'publish_npm']) {
    assert.ok(workflow.jobs.release_verify.needs.includes(optionalJob), `${optionalJob} must settle before channel promotion`);
  }
  assert.match(JSON.stringify(workflow.jobs.release_verify.steps), /Verify rolling references bind the candidate SHA/);
  const plan = await loadPlan();
  assert.ok(plan.steps.findIndex((step) => step.id === 'resolve_resume') < plan.steps.findIndex((step) => step.id === 'bump_plan'));
  assert.equal(workflow.jobs.plan['continue-on-error'], undefined);
  assert.deepEqual(workflow.jobs.sync_dev.needs, ['plan', 'promote_main', 'release_verify']);
  assert.match(workflow.jobs.sync_dev.if, /needs\.release_verify\.result == 'success'/);
});

test('release resume consumes the original admitted risks after the target branch has advanced', async () => {
  const raw = await readFile(join(repoRoot, '.github', 'workflows', 'release-channel.yml'), 'utf8');
  const workflow = YAML.parse(raw);
  const verification = workflow.jobs.verify_candidates.with;
  const plan = await loadPlan();
  for (const risk of ['cli_upgrade', 'session_continuity', 'relay_upgrade']) {
    assert.match(String(verification[`risk_${risk}`]), /fromJSON\(needs\.plan\.outputs\.value \|\| '\{\}'\)\.risk_/);
    assert.doesNotMatch(String(verification[`risk_${risk}`]), /resume_run_id/);
    assert.match(plan.outputs[`risk_${risk}`], /steps\.resolve_resume\.outputs\.verification_risks_json/);
  }
});

test('post-promotion verification receives the selected server runtime probe URL', async () => {
  const workflow = YAML.parse(await readFile(join(repoRoot, '.github', 'workflows', 'release-channel.yml'), 'utf8'));
  assert.ok(workflow.jobs.release_verify.needs.includes('deploy_server'));
  const serverProbe = workflow.jobs.release_verify.steps.find((step) => step.name === 'Verify loaded server API revision');
  assert.ok(serverProbe, 'the short signoff must retain the deployed-server identity check');
  assert.equal(serverProbe.env.CANDIDATE_SOURCE_SHA, "${{ fromJSON(needs.plan.outputs.value || '{}').source_sha }}");
  assert.equal(serverProbe.env.SERVER_API_VERSION_URL, "${{ inputs.environment == 'production' && vars.HAPPIER_SERVER_API_PRODUCTION_VERSION_URL || vars.HAPPIER_SERVER_API_PREVIEW_VERSION_URL }}");
  assert.match(
    String(serverProbe.if),
    /vars\.HAPPIER_SERVER_API_(?:PRODUCTION|PREVIEW)_VERSION_URL != ''/,
    'a loaded-runtime check may only run when the selected deployment exposes a canonical probe URL',
  );
  const unobservable = workflow.jobs.release_verify.steps.find((step) => step.name === 'Record unavailable server runtime observation');
  assert.ok(unobservable, 'an unobservable loaded runtime must be reported explicitly instead of failing or claiming verification');
  assert.match(String(unobservable.if), /vars\.HAPPIER_SERVER_API_(?:PRODUCTION|PREVIEW)_VERSION_URL == ''/);
  assert.doesNotMatch(JSON.stringify(workflow.jobs.release_verify), /run_installers_smoke|run_binary_smoke|run_session_continuity/);
});

test('active releases advance a pre-promotion issue snapshot only after release verification', async () => {
  const raw = await readFile(join(repoRoot, '.github', 'workflows', 'release-channel.yml'), 'utf8');
  const workflow = YAML.parse(raw);
  const snapshot = workflow.jobs.snapshot_release_issues;
  const advance = workflow.jobs.advance_release_issues;

  assert.ok(snapshot.needs.includes('plan'));
  assert.equal(snapshot.permissions.issues, 'read');
  assert.match(JSON.stringify(snapshot.steps), /reconcile-issue-stage\.mjs snapshot/);
  assert.match(JSON.stringify(snapshot.steps), /stage:source/);
  assert.match(JSON.stringify(snapshot.steps), /stage:dev/);
  assert.match(JSON.stringify(snapshot.steps), /stage:preview/);
  assert.match(JSON.stringify(snapshot.steps), /INCLUDE_DEVELOPMENT_STAGES/);
  assert.match(JSON.stringify(snapshot.steps), /release dev to main/);
  assert.match(JSON.stringify(snapshot.steps), /reset main from dev/);
  assert.equal(snapshot.steps.find((step) => step.id === 'snapshot').env.INCLUDE_PREVIEW_STAGE, "${{ inputs.environment == 'production' }}", 'stable releases retain historical preview corrections after preview retirement');
  assert.equal(advance.steps.find((step) => step.env?.INCLUDE_PREVIEW_STAGE).env.INCLUDE_PREVIEW_STAGE, "${{ inputs.environment == 'production' }}");
  const snapshotRun = String(snapshot.steps.find((step) => step.id === 'snapshot')?.run ?? '');
  assert.match(
    snapshotRun,
    /source_issues_json="\[\]"[\s\S]*?dev_issues_json="\[\]"[\s\S]*?if \[ "\$INCLUDE_DEVELOPMENT_STAGES" = "true" \]; then[\s\S]*?stage:source[\s\S]*?stage:dev[\s\S]*?fi/,
    'source/dev queues must only be captured when the selected candidate comes from dev',
  );
  assert.equal(snapshot['continue-on-error'], true);
  assert.ok(!(workflow.jobs.plan.needs ?? []).includes('snapshot_release_issues'));

  for (const dependency of ['snapshot_release_issues', 'release_verify', 'release_status']) assert.ok(advance.needs.includes(dependency), dependency);
  assert.equal(advance['continue-on-error'], true);
  assert.equal(advance.permissions.issues, 'write');
  assert.match(String(advance.if), /needs\.release_verify\.result == 'success'/);
  assert.match(String(advance.if), /always\(\)/, 'resumed releases with skipped transitive jobs still evaluate verified advancement');
  assert.match(String(advance.if), /needs\.release_status\.result == 'success'/, 'partial channel releases cannot advance availability');
  assert.ok(!workflow.jobs.release_status.needs.includes('advance_release_issues'), 'terminal status must precede optional issue reconciliation');
  assert.equal(workflow.on.workflow_call.outputs.release_complete.value, '${{ jobs.release_status.outputs.release_complete }}');
  assert.equal(workflow.jobs.release_status.outputs.release_complete, '${{ steps.admit.outputs.release_complete }}');
  const terminalAdmission = workflow.jobs.release_status.steps.find((step) => step.id === 'admit');
  assert.match(String(terminalAdmission?.run), /status\.terminal !== "complete" && status\.terminal !== "published"/);
  assert.match(String(terminalAdmission?.run), /release_complete=true/);
  assert.match(JSON.stringify(advance.steps), /reconcile-issue-stage\.mjs advance/);
  assert.match(JSON.stringify(advance.steps), /stage:source/);
  assert.match(JSON.stringify(advance.steps), /stage:dev/);
  assert.match(JSON.stringify(advance.steps), /stage:preview/);
  const toStage = advance.steps.find(step => step.env?.TO_STAGE).env.TO_STAGE;
  for (const [environment, stage] of [['production', 'stage:stable'], ['dev', 'stage:dev']]) assert.equal(evaluate(toStage, { environment }, {}), stage);
});

test('release workflow binds admitted notes and source before products and moves the channel last', async () => {
  const raw = await readFile(join(repoRoot, '.github', 'workflows', 'release-channel.yml'), 'utf8');
  const { jobs } = YAML.parse(raw);
  const plan = await loadPlan();
  const source = plan.steps.find((step) => step.id === 'planning_source');
  const notes = plan.steps.find((step) => step.id === 'release_notes');
  assert.ok(plan.steps.indexOf(source) < plan.steps.indexOf(notes));
  assert.equal(plan.outputs.source_sha, '${{ steps.planning_source.outputs.source_sha }}');
  assert.equal(source.env.PREFLIGHT_SOURCE_SHA, '${{ fromJSON(steps.request.outputs.request_json).authorized_promotion_source_sha }}');
  assert.match(source.run, /checkout_sha.*PREFLIGHT_SOURCE_SHA/s);
  assert.equal(notes.env.SOURCE_SHA, '${{ steps.planning_source.outputs.source_sha }}');
  for (const id of ['promote_main']) {
    assert.ok(jobs[id].needs.includes('plan'));
    assert.ok(jobs[id].needs.includes('release_verify'));
    assert.equal(jobs[id].with.source_sha, "${{ fromJSON(needs.plan.outputs.value || '{}').source_sha }}");
  }
  assert.ok(!(plan.needs ?? []).includes('promote_main'));
  assert.ok(!(plan.needs ?? []).includes('promote_preview'));
});

test('release deploy planning compares deploy branches against the exact prepared candidate', async () => {
  const raw = await readFile(join(repoRoot, '.github', 'workflows', 'release-channel.yml'), 'utf8');
  const plan = await loadPlan();
  const deployPlan = plan.steps.find((step) => step.id === 'deploy_plan');
  const sourceIndex = plan.steps.findIndex((step) => step.id === 'planning_source');
  assert.ok(sourceIndex >= 0 && sourceIndex < plan.steps.indexOf(deployPlan));
  assert.equal(deployPlan.env.SOURCE_SHA, '${{ steps.planning_source.outputs.source_sha }}');
  assert.match(deployPlan.run, /--source-ref "\$\{SOURCE_SHA\}"/);
  assert.doesNotMatch(JSON.stringify(deployPlan), /inputs\.environment == 'production' && 'main' \|\| 'preview'/);
});

test('release workflow derives validation, notes, and terminal status from the exact bound candidate', async () => {
  const raw = await readFile(join(repoRoot, '.github', 'workflows', 'release-channel.yml'), 'utf8');
  const candidateVerification = raw.slice(raw.indexOf('\n  verify_candidates:'), raw.indexOf('\n  promote_server_runtime:'));
  const releaseStatus = raw.slice(raw.indexOf('\n  release_status:'), raw.indexOf('\n  sync_dev:'));

  const plan = await loadPlan();
  assert.equal(plan.steps.find((step) => step.id === 'profile'), undefined, 'the channel consumes the admitted standard profile');
  const steps = {
    request: { outputs: { request_json: JSON.stringify({ validation_profile: 'hotfix', checks_profile: 'full' }) } },
    release_notes: { outputs: { github_markdown: 'Approved exact-source notes.', expo_message: 'Approved exact-source Expo notes.' } },
  };
  assert.equal(evaluate(plan.outputs.validation_profile, { environment: 'production' }, {}, {}, steps), 'hotfix');
  assert.equal(evaluate(plan.outputs.checks_profile, { environment: 'production' }, {}, {}, steps), 'full');
  assert.doesNotMatch(raw, /inputs\.checks_profile/);
  const checkout = plan.steps.find((step) => step.with?.path === 'release-source');
  assert.equal(checkout.with.ref, '${{ fromJSON(steps.request.outputs.request_json).authorized_promotion_source_sha }}');
  const notes = plan.steps.find((step) => step.id === 'release_notes');
  assert.match(notes.run, /project-release-notes\.mjs/);
  assert.equal(evaluate(plan.outputs.release_notes_github_markdown, { environment: 'production' }, {}, {}, steps), steps.release_notes.outputs.github_markdown);
  assert.equal(evaluate(plan.outputs.release_notes_expo_message, { environment: 'production' }, {}, {}, steps), steps.release_notes.outputs.expo_message);
  assert.match(candidateVerification, /validation_profile:\s*\$\{\{\s*fromJSON\(needs\.plan\.outputs\.value \|\| '\{\}'\)\.validation_profile\s*\}\}/);
  assert.doesNotMatch(raw, /release_verify:[\s\S]*?fromJSON\(needs\.plan\.outputs\.value \|\| '\{\}'\)\.checks_profile == 'full'/);
  assert.doesNotMatch(candidateVerification, /run_(?:installers_smoke|binary_smoke|cli_update_continuity|daemon_continuity|session_continuity):/);

  for (const job of [
    'publish_server_runtime',
    'publish_ui_web',
    'publish_cli_binaries',
    'publish_hstack_binaries',
    'promote_server_runtime',
    'promote_ui_web',
    'promote_cli_binaries',
    'promote_hstack_binaries',
    'publish_npm',
  ]) {
    assert.equal(
      YAML.parse(raw).jobs[job].with.release_message,
      "${{ fromJSON(needs.plan.outputs.value || '{}').release_notes_github_markdown }}",
      job + ' must consume the canonical GitHub note projection',
    );
  }

  assert.doesNotMatch(
    raw,
    /deploy_ui:[\s\S]*?expo_update_message:/,
    'promote-ui must derive Expo metadata from the exact approved release ID instead of accepting a second note input',
  );
  assert.match(releaseStatus, /if:\s*\$\{\{\s*always\(\)\s*&&\s*inputs\.dry_run != true\s*\}\}/);
  assert.doesNotMatch(raw, /supported_old_relay_compatibility/);
  assert.match(releaseStatus, /REQUEST_CLI:\s*\$\{\{[\s\S]*?fromJSON\(needs\.plan\.outputs\.value \|\| '\{\}'\)\.publish_cli_binaries_needed == 'true'[\s\S]*?\}\}/);
  assert.match(releaseStatus, /IMMUTABLE_VERIFICATION_RESULT:\s*\$\{\{\s*needs\.verify_release_candidates\.result\s*\}\}/);
  assert.match(releaseStatus, /CLI_RESUME_VERIFIED:\s*\$\{\{\s*needs\.verify_candidates\.outputs\.cli_verified == 'true'\s*\}\}/);
  assert.match(releaseStatus, /project-release-status\.mjs/);
  assert.match(releaseStatus, /GITHUB_STEP_SUMMARY/);
  assert.equal(YAML.parse(raw).on.workflow_call.inputs.combined_preview_production, undefined);
  assert.match(
    releaseStatus,
    /actions\/upload-artifact@[\s\S]*?name:\s*\$\{\{[\s\S]*?happier-release-status-\{0\}[\s\S]*?happier-release-status[\s\S]*?\}\}/,
  );
});

test('server releases admit the focused MySQL contract and stable platform evidence before branch mutation', async () => {
  const [releaseRaw, extendedDbRaw, sourceValidationRaw] = await Promise.all([
    readFile(join(repoRoot, '.github', 'workflows', 'release-channel.yml'), 'utf8'),
    readFile(join(repoRoot, '.github', 'workflows', 'extended-db-tests.yml'), 'utf8'),
    readFile(join(repoRoot, '.github', 'workflows', 'release-source-validation.yml'), 'utf8'),
  ]);
  const release = YAML.parse(releaseRaw);
  const extendedDb = YAML.parse(extendedDbRaw);
  const sourceValidation = YAML.parse(sourceValidationRaw);
  const mysqlGate = sourceValidation.jobs.mysql;
  const platformGate = sourceValidation.jobs.platform;
  const admission = release.jobs.plan;

  assert.equal(mysqlGate.uses, './.github/workflows/extended-db-tests.yml');
  assert.match(mysqlGate.if, /needs\.source_plan\.outputs\.run_mysql == 'true'/);
  assert.match(mysqlGate.if, /inputs\.waive_ci != true/);
  assert.doesNotMatch(mysqlGate.if, /checks_profile/);
  assert.deepEqual(mysqlGate.with, {
    checkout_sha: '${{ needs.source_plan.outputs.source_sha }}',
    select_jobs_explicitly: true,
    run_e2e_postgres: false,
    run_e2e_mysql: false,
    run_db_contract_postgres: false,
    run_db_contract_mysql: true,
  });

  assert.equal(platformGate.uses, './.github/workflows/tests.yml');
  assert.match(platformGate.if, /needs\.source_plan\.outputs\.run_platform == 'true'/);
  assert.match(platformGate.if, /inputs\.waive_ci != true/);
  assert.equal(platformGate.with.checkout_sha, '${{ needs.source_plan.outputs.source_sha }}');
  assert.equal(platformGate.with.select_jobs_explicitly, true);
  assert.equal(platformGate.with.run_self_host_systemd, true);
  assert.equal(platformGate.with.run_self_host_launchd, true);
  const schtasksSelection = platformGate.with.run_self_host_schtasks;
  const selectSchtasks = Function('needs', `return (${schtasksSelection.replace(/^\$\{\{\s*|\s*\}\}$/g, '')});`);
  for (const [proof, expected] of [[undefined, true], ['success', false]]) {
    assert.equal(selectSchtasks({ ci: { outputs: { self_host_schtasks: proof } } }), expected,
      'release runs the Windows source fixture only when matching CI proof is absent');
  }
  assert.equal(platformGate.with.run_self_host_daemon, true);

  const planning = await loadPlan();
  assert.ok(planning.steps.some((step) => step.id === 'release_notes'));
  assert.equal(admission.outputs.value, '${{ inputs.shared_plan_json }}', 'late admission replays the plan that bound notes and source');
  const root = YAML.parse(await readFile(join(repoRoot, '.github/workflows/release.yml'), 'utf8'));
  for (const environment of ['dev', 'production']) {
    assert.equal(root.jobs[`plan_${environment}`].uses, './.github/workflows/release-channel-plan.yml');
    assert.ok(root.jobs.release_channels.needs.includes(`plan_${environment}`), 'the note-bound plan settles before publication admission');
  }
  assert.equal(root.jobs.release_channels.with.shared_plan_json, "${{ needs[format('plan_{0}', matrix.channel)].outputs.plan_json }}");
  // admit-release.mjs owns the CI gate (including the maintainer waiver); the job condition must not re-decide it.
  assert.doesNotMatch(String(admission.if), /shared_ci_result/);
  const admissionScript = admission.steps.map((step) => step.run ?? '').join('\n');
  assert.match(admissionScript, /admit-release\.mjs/);
  const admissionStep = admission.steps.find((step) => String(step.name).includes('risk-selected publication admission'));
  assert.equal(admissionStep.env.RISK_MYSQL_CONTRACT, '${{ fromJSON(inputs.shared_plan_json).risk_mysql_contract }}');
  assert.equal(admissionStep.env.RISK_PLATFORM_SERVICES, '${{ fromJSON(inputs.shared_plan_json).risk_platform_services }}');
  assert.equal(admissionStep.env.RISK_TRUST_ROOTS, '${{ fromJSON(inputs.shared_plan_json).risk_trust_roots }}');
  assert.equal(admissionStep.env.PUBLISH_STACK, '${{ fromJSON(inputs.shared_plan_json).publish_stack }}');
  assert.equal(admissionStep.env.WAIVE_SOURCE_CHECKS, '${{ inputs.waive_ci }}');

  for (const jobName of ['promote_main']) {
    assert.ok(release.jobs[jobName].needs.includes('plan'));
    assert.match(String(release.jobs[jobName].if), /needs\.plan\.result == 'success'/);
  }

  for (const [inputName, jobName] of [
    ['run_e2e_postgres', 'e2e-postgres'],
    ['run_e2e_mysql', 'e2e-mysql'],
    ['run_db_contract_postgres', 'db-contract-postgres'],
    ['run_db_contract_mysql', 'db-contract-mysql'],
  ]) {
    assert.equal(extendedDb.on.workflow_call.inputs[inputName].default, true);
    assert.equal(
      extendedDb.jobs[jobName].if,
      `\${{ !inputs.select_jobs_explicitly || inputs.${inputName} }}`,
    );
  }
  assert.equal(extendedDb.jobs['db-contract-mysql'].services.mysql.image, 'mysql:8.0');
});

test('remote release uses one publication decision for publishers and their admission gates', async () => {
  const workflow = YAML.parse(await readFile(join(repoRoot, '.github', 'workflows', 'release-channel.yml'), 'utf8'));
  const plan = await loadPlan();
  const outputs = plan.outputs;

  for (const [output, planOutput] of [
    ['publish_server_runtime_needed', 'publish_server_runtime'],
    ['publish_cli_binaries_needed', 'publish_cli_binaries'],
    ['publish_ui_web_needed', 'publish_ui_web'],
    ['publish_docker_relay_needed', 'publish_docker_relay'],
    ['publish_docker_dev_box_needed', 'publish_docker_dev_box'],
  ]) {
    assert.match(outputs[output], new RegExp(`steps\\.bump_plan\\.outputs\\.${planOutput} == 'true'`));
    assert.doesNotMatch(outputs[output], /steps\.plan\.outputs\.changed_|fromJSON\(steps\.request\.outputs\.request_json\)\.force_deploy/);
  }
  const planner = plan.steps.find((step) => step.id === 'bump_plan');
  assert.equal(planner.env.FORCE_DEPLOY, '${{ fromJSON(steps.request.outputs.request_json).force_deploy }}');
  assert.match(planner.run, /--force-deploy "\$\{FORCE_DEPLOY\}"/);
  assert.match(workflow.jobs.publish_server_runtime.if, /fromJSON\(needs\.plan\.outputs\.value \|\| '\{\}'\)\.publish_server_runtime_needed == 'true'/);
  assert.match(workflow.jobs.publish_cli_binaries.if, /fromJSON\(needs\.plan\.outputs\.value \|\| '\{\}'\)\.publish_cli_binaries_needed == 'true'/);
  assert.doesNotMatch(JSON.stringify(workflow.jobs.plan.steps.find((step) => /risk-selected publication admission/.test(step.name))), /deploy_targets/);
});

test('dev verification binds the rolling mobile tag only when this run published an APK', async () => {
  const workflowsDir = join(repoRoot, '.github', 'workflows');
  const channel = YAML.parse(await readFile(join(workflowsDir, 'release-channel.yml'), 'utf8'));
  const verifyStep = channel.jobs.release_verify.steps.find((step) => /Verify rolling references bind the candidate SHA/.test(step.name));
  const mobilePromoted = verifyStep.env.MOBILE_PROMOTED;
  const needs = (published) => ({
    plan: { result: 'success', outputs: { value: '{}' } },
    publish_ui_mobile: { result: 'success', outputs: { android_apk_published: published } },
  });
  // An unchanged native fingerprint ships OTA only, so the rolling APK tag legitimately stays at the last native build.
  assert.equal(evaluate(mobilePromoted, { environment: 'dev' }, needs('')), false);
  assert.equal(evaluate(mobilePromoted, { environment: 'dev' }, needs('true')), true);

  const devPublisher = YAML.parse(await readFile(join(workflowsDir, 'publish-ui-mobile-dev.yml'), 'utf8'));
  assert.match(devPublisher.on.workflow_call.outputs.android_apk_published.value, /jobs\.android_local\.outputs\.android_apk_published/);
  const localBuild = YAML.parse(await readFile(join(workflowsDir, 'build-ui-mobile-local.yml'), 'utf8'));
  assert.match(localBuild.on.workflow_call.outputs.android_apk_published.value, /jobs\.publish_android_apk\.outputs\.published/);
  const publishJob = localBuild.jobs.publish_android_apk;
  const publishStep = publishJob.steps.find((step) => step.id === 'publish_apk');
  assert.match(publishJob.outputs.published, /steps\.publish_apk\.outputs\.published/);
  assert.match(publishStep.run, /publish-apk-release\.mjs[\s\S]*published=true/);
});
