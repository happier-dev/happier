import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';
import { evaluate } from './releaseConditionsTestkit.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..');
const loadWorkflow = async name => YAML.parse(await readFile(join(repoRoot, '.github', 'workflows', name), 'utf8'));
const loadPlanning = async () => (await loadWorkflow('release-channel-plan.yml')).jobs.plan;

test('release resume consumes the original admitted risks after the target branch has advanced', async () => {
  const raw = await readFile(join(repoRoot, '.github', 'workflows', 'release-channel.yml'), 'utf8');
  const verification = YAML.parse(raw).jobs.verify_candidates.with;
  for (const risk of ['cli_upgrade', 'session_continuity', 'relay_upgrade']) {
    assert.match(String(verification[`risk_${risk}`]), /needs\.plan\.outputs\.risk_/);
    assert.doesNotMatch(String(verification[`risk_${risk}`]), /resume_run_id/);
    assert.equal(YAML.parse(raw).jobs.plan.outputs[`risk_${risk}`], '${{ fromJSON(inputs.shared_plan_json).risk_' + risk + ' }}');
    assert.match((await loadPlanning()).outputs[`risk_${risk}`], /steps\.resolve_resume\.outputs\.verification_risks_json/);
  }
});

test('release workflow verifies immutable candidates before promoting preview or production channels', async () => {
  const raw = await readFile(join(repoRoot, '.github', 'workflows', 'release-channel.yml'), 'utf8');
  const workflow = YAML.parse(raw);
  const candidateVerify = workflow.jobs.verify_release_candidates;
  const releaseVerify = workflow.jobs.release_verify;

  assert.equal(workflow.jobs.publish_cli_binaries.with.publish_rolling, false);
  assert.equal(workflow.jobs.publish_hstack_binaries.with.publish_rolling, false);
  assert.equal(workflow.jobs.publish_runner_binaries.with.publish_rolling, false);
  assert.equal(workflow.jobs.publish_server_runtime.with.publish_rolling, false);
  assert.equal(workflow.jobs.publish_ui_web.with.publish_rolling, false);
  assert.equal(candidateVerify.uses, undefined, 'aggregate consumes product results without re-downloading artifacts');
  for (const [product, publisher] of [['cli', 'cli_binaries'], ['stack', 'hstack_binaries'], ['server', 'server_runtime'], ['runner', 'runner_binaries'], ['ui_web', 'ui_web']]) {
    const verifier = workflow.jobs.verify_candidates;
    assert.equal(verifier.uses, './.github/workflows/release-verify.yml');
    assert.equal(verifier.with.candidate_source_sha, '${{ needs.plan.outputs.source_sha }}');
    assert.match(verifier.with[`candidate_${product}_version`], new RegExp(`needs\\.publish_${publisher}\\.outputs\\.version`));
    assert.ok(workflow.jobs[`promote_${publisher}`].needs.includes('verify_candidates'));
  }

  assert.equal(releaseVerify.uses, undefined, 'final signoff does not rerun tests.yml');
  const finalIdentity = releaseVerify.steps.find(step => step.name === 'Verify release candidate identity');
  assert.ok(releaseVerify.needs.includes('publish_runner_binaries'));
  assert.ok(releaseVerify.needs.includes('promote_runner_binaries'));
  assert.ok(releaseVerify.needs.includes('plan'), 'rolling completion facts require direct resume dependency');
  for (const product of ['cli', 'stack', 'runner', 'server', 'ui_web']) {
    assert.equal(finalIdentity.env['CANDIDATE_' + product.toUpperCase() + '_VERSION'], '', 'final verification must select rolling ' + product + ' refs');
  }
  assert.equal(finalIdentity.env.VERIFY_RUNNER_RELEASE, "${{ needs.plan.outputs.publish_runner_binaries_needed == 'true' }}");
  assert.match(
    releaseVerify.if,
    /needs\.promote_runner_binaries\.result == 'success' \|\| \(needs\.promote_runner_binaries\.result == 'skipped' && \(needs\.plan\.outputs\.publish_runner_binaries_needed != 'true' \|\| needs\.plan\.outputs\.resume_runner_rolling_complete == 'true'\)\)/,
  );
  assert.doesNotMatch(releaseVerify.if, /inputs\.checks_profile/);
  assert.match(
    releaseVerify.if,
    /needs\.promote_cli_binaries\.result == 'success' \|\| \(needs\.promote_cli_binaries\.result == 'skipped' && \(needs\.plan\.outputs\.publish_cli_binaries_needed != 'true' \|\| needs\.plan\.outputs\.resume_cli_rolling_complete == 'true'\)\)/,
  );
  assert.equal(finalIdentity.env.RELEASE_CHANNEL, '${{ inputs.environment }}', 'verification keeps the admitted channel, including dev and alpha');
  const steps = (await loadPlanning()).steps;
  const index = (id) => steps.findIndex((step) => step.id === id);
  assert.ok(index('request') >= 0 && index('request') < index('resolve_resume'));
  assert.ok(index('resolve_resume') < index('bump_plan'));
  assert.equal(workflow.jobs.plan['continue-on-error'], undefined);
  assert.deepEqual(workflow.jobs.sync_dev.needs, ['plan', 'trusted_decisions', 'promote_main', 'release_verify']);
  assert.match(workflow.jobs.sync_dev.if, /needs\.release_verify\.result == 'success'/);
  assert.doesNotMatch(
    workflow.jobs.sync_dev.if,
    /needs\.release_verify\.result == 'skipped'/,
    'production sync must not treat skipped post-publication verification as successful admission',
  );
});

test('issue-stage bookkeeping is best effort and never gates product publication', async () => {
  const raw = await readFile(join(repoRoot, '.github', 'workflows', 'release-channel.yml'), 'utf8');
  const workflow = YAML.parse(raw);
  const snapshot = workflow.jobs.snapshot_release_issues;
  const advance = workflow.jobs.advance_release_issues;

  assert.deepEqual(snapshot.needs, ['plan', 'trusted_decisions']);
  const snapshotStep = snapshot.steps.find((step) => step.id === 'snapshot');
  assert.equal(snapshotStep.env.CANDIDATE_SHA, '${{ inputs.authorized_promotion_source_sha }}');
  const dispatchAdmission = (await loadWorkflow('release.yml')).jobs.release_preflight.steps.find((step) => step.id === 'dispatch');
  assert.equal(dispatchAdmission.env.AUTHORIZED_PROMOTION_SOURCE_SHA, snapshotStep.env.CANDIDATE_SHA);
  assert.match(dispatchAdmission.run, /validate-release-dispatch\.mjs/);
  for (const line of snapshotStep.run.split('\n').filter((line) => line.includes('reconcile-issue-stage.mjs snapshot'))) {
    assert.match(line, /--candidate-sha "\$CANDIDATE_SHA"/);
  }
  assert.equal(snapshot.permissions.issues, 'read');
  assert.match(JSON.stringify(snapshot.steps), /reconcile-issue-stage\.mjs snapshot/);
  assert.match(JSON.stringify(snapshot.steps), /stage:source/);
  assert.match(JSON.stringify(snapshot.steps), /stage:dev/);
  assert.match(JSON.stringify(snapshot.steps), /stage:preview/);
  assert.match(JSON.stringify(snapshot.steps), /INCLUDE_DEVELOPMENT_STAGES/);
  assert.match(JSON.stringify(snapshot.steps), /inputs\.environment == 'preview'/);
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
  assert.ok(!(workflow.jobs.plan.needs ?? []).includes('snapshot_release_issues'));
  assert.equal(snapshot['continue-on-error'], true);
  assert.match(snapshot.if, /inputs\.combined_preview_production != true/);

  assert.deepEqual(advance.needs, ['snapshot_release_issues', 'release_verify', 'release_status']);
  assert.match(String(advance.if), /always\(\)/);
  assert.match(String(advance.if), /needs\.release_status\.result == 'success'/);
  assert.ok(!workflow.jobs.release_status.needs.includes('advance_release_issues'));
  assert.equal(workflow.on.workflow_call.outputs.release_complete.value, '${{ jobs.release_status.outputs.release_complete }}');
  assert.equal(workflow.jobs.release_status.outputs.release_complete, '${{ steps.admit.outputs.release_complete }}');
  const terminalAdmission = workflow.jobs.release_status.steps.find((step) => step.id === 'admit');
  assert.match(String(terminalAdmission?.run), /status\.terminal !== "complete" && status\.terminal !== "published"/);
  assert.match(String(terminalAdmission?.run), /release_complete=true/);
  assert.equal(advance.permissions.issues, 'write');
  assert.match(String(advance.if), /needs\.release_verify\.result == 'success'/);
  assert.equal(advance['continue-on-error'], true);
  assert.match(advance.if, /inputs\.combined_preview_production != true/);
  assert.match(JSON.stringify(advance.steps), /reconcile-issue-stage\.mjs advance/);
  assert.match(JSON.stringify(advance.steps), /stage:source/);
  assert.match(JSON.stringify(advance.steps), /stage:dev/);
  assert.match(JSON.stringify(advance.steps), /stage:preview/);
  assert.match(JSON.stringify(advance.steps), /inputs\.environment == 'production' && 'stage:stable' \|\| 'stage:preview'/);
  const root = YAML.parse(await readFile(join(repoRoot, '.github', 'workflows', 'release.yml'), 'utf8'));
  assert.deepEqual(root.jobs.advance_release_issues.needs, ['snapshot_release_issues', 'release_channels']);
  assert.match(root.jobs.advance_release_issues.if, /needs\.snapshot_release_issues\.outputs\.eligible == 'true'/);
  const advanceStep = root.jobs.advance_release_issues.steps.find(step => step.env?.TO_STAGE);
  assert.equal(advanceStep.if, "${{ steps.channel_status.outputs.to_stage != '' }}");
  assert.equal(advanceStep.env.TO_STAGE, '${{ steps.channel_status.outputs.to_stage }}');
});

test('post-promotion verification receives the selected server runtime probe URL', async () => {
  const workflow = YAML.parse(await readFile(join(repoRoot, '.github', 'workflows', 'release-channel.yml'), 'utf8'));
  assert.equal(
    workflow.jobs.release_verify.steps.find(step => step.name === 'Verify loaded server API revision').env.SERVER_API_VERSION_URL,
    "${{ inputs.environment == 'production' && vars.HAPPIER_SERVER_API_PRODUCTION_VERSION_URL || vars.HAPPIER_SERVER_API_PREVIEW_VERSION_URL }}",
  );
});

test('release validation delegates one risk-selected pre-publication platform gate while post-publication verification stays profile-bounded', async () => {
  const [raw, sourceValidationRaw, testsRaw] = await Promise.all([
    readFile(join(repoRoot, '.github', 'workflows', 'release-channel.yml'), 'utf8'),
    readFile(join(repoRoot, '.github', 'workflows', 'release-source-validation.yml'), 'utf8'),
    readFile(join(repoRoot, '.github', 'workflows', 'tests.yml'), 'utf8'),
  ]);
  const workflow = YAML.parse(raw);
  const sourceValidation = YAML.parse(sourceValidationRaw);
  const testsWorkflow = YAML.parse(testsRaw);
  const prePublicationGate = sourceValidation.jobs.platform.with.run_self_host_systemd;
  const root = YAML.parse(await readFile(join(repoRoot, '.github', 'workflows', 'release.yml'), 'utf8'));

  assert.equal(root.jobs.source_validation.uses, './.github/workflows/release-source-validation.yml');
  assert.equal(sourceValidation.jobs.platform.uses, './.github/workflows/tests.yml');
  assert.match(sourceValidation.jobs.platform.if, /needs\.source_plan\.outputs\.run_platform == 'true'/);

  for (const inputName of [
    'run_self_host_systemd',
    'run_self_host_launchd',
    'run_self_host_schtasks',
    'run_self_host_daemon',
  ]) {
    assert.equal(workflow.jobs.plan.with, undefined, 'release preflight must not dispatch another general CI matrix');
    const selection = sourceValidation.jobs.platform.with[inputName];
    for (const [proof, runSchtasks] of [[undefined, true], ['success', false]]) {
      const actual = typeof selection === 'string'
        ? Function('needs', `return (${selection.replace(/^\$\{\{\s*|\s*\}\}$/g, '')});`)({ ci: { outputs: { self_host_schtasks: proof } } })
        : selection;
      assert.equal(actual, inputName === 'run_self_host_schtasks' ? runSchtasks : prePublicationGate,
        'platform gates stay selected unless the exact source suite was already proved');
    }
    assert.equal(workflow.jobs.release_verify.with?.[inputName], undefined);
  }

  assert.equal(workflow.jobs.release_verify.uses, undefined, 'post-publication signoff runs references and loaded identity only');

  assert.equal(prePublicationGate, true);

  for (const [inputName, jobName, expectedRunner, expectedCommand] of [
    ['run_self_host_systemd', 'self-host-systemd-e2e', 'ubuntu-24.04', 'self_host_systemd.real.integration.test.mjs'],
    ['run_self_host_launchd', 'self-host-launchd-e2e', 'macos-26', 'self_host_launchd.real.integration.test.mjs'],
    ['run_self_host_schtasks', 'self-host-schtasks-e2e', 'windows-2022', 'self_host_schtasks.real.integration.test.mjs'],
  ]) {
    const job = testsWorkflow.jobs[jobName];
    assert.match(job.if, new RegExp(`inputs\\.${inputName}`), `${jobName} should be selected by the forwarded input`);
    assert.equal(job['runs-on'], expectedRunner, `${jobName} should run on its real platform`);
    assert.match(
      job.steps.map((step) => step.run ?? '').join('\n'),
      new RegExp(expectedCommand.replaceAll('.', '\\.')),
      `${jobName} should execute the existing real integration test`,
    );
  }

  const daemonJob = testsWorkflow.jobs['self-host-daemon-e2e'];
  assert.match(daemonJob.if, /inputs\.run_self_host_daemon/);
  assert.deepEqual(daemonJob.strategy.matrix.os, ['ubuntu-24.04', 'macos-26']);
  assert.match(
    daemonJob.steps.map((step) => step.run ?? '').join('\n'),
    /self_host_daemon\.real\.integration\.test\.mjs/,
    'self-host daemon validation should execute the existing real integration test',
  );
});

test('database-affecting server releases invoke the shared MySQL 8 source contract before release mutation', async () => {
  const [releaseRaw, sourceValidationRaw, extendedDbRaw] = await Promise.all([
    readFile(join(repoRoot, '.github', 'workflows', 'release-channel.yml'), 'utf8'),
    readFile(join(repoRoot, '.github', 'workflows', 'release-source-validation.yml'), 'utf8'),
    readFile(join(repoRoot, '.github', 'workflows', 'extended-db-tests.yml'), 'utf8'),
  ]);
  const release = YAML.parse(releaseRaw);
  const sourceValidation = YAML.parse(sourceValidationRaw);
  const extendedDb = YAML.parse(extendedDbRaw);
  const mysqlGate = sourceValidation.jobs.mysql;

  assert.equal(
    mysqlGate.uses,
    './.github/workflows/extended-db-tests.yml',
    'release should reuse the existing extended database workflow',
  );
  assert.match(mysqlGate.if, /needs\.source_plan\.outputs\.run_mysql == 'true'/);
  assert.match(mysqlGate.if, /inputs\.dry_run != true/);
  assert.deepEqual(
    mysqlGate.with,
    {
      checkout_sha: '${{ needs.source_plan.outputs.source_sha }}',
      run_e2e_postgres: false,
      run_e2e_mysql: false,
      run_db_contract_postgres: false,
      run_db_contract_mysql: true,
    },
    'the release invocation should run the material MySQL contract rather than the unrelated extended matrix',
  );

  assert.ok(
    mysqlGate.needs.includes('source_plan'),
    'MySQL validation should run after canonical source-gate planning',
  );
  for (const mutationJobName of ['promote_preview', 'promote_main']) {
    const mutationJob = release.jobs[mutationJobName];
    assert.ok(mutationJob.needs.includes('plan'));
    assert.match(
      mutationJob.if,
      /needs\.plan\.result == 'success'/,
      `${mutationJobName} should stop when canonical admission rejects the applicable gates`,
    );
  }
  const root = YAML.parse(await readFile(join(repoRoot, '.github', 'workflows', 'release.yml'), 'utf8'));
  assert.equal(release.jobs.source_validation, undefined, 'channel execution consumes source validation rather than dispatching it again');
  assert.deepEqual(release.jobs.trusted_decisions.needs, ['plan']);
  assert.equal(release.jobs.trusted_decisions.steps.find((step) => /risk-selected publication admission/.test(step.name)).env.MYSQL_GATE_RESULT, '${{ inputs.shared_mysql_result }}');
  for (const name of ['release_channels']) {
    assert.ok(root.jobs[name].needs.includes('source_validation'));
    assert.match(root.jobs[name].if, /needs\.source_validation\.result == 'success'/);
    assert.equal(root.jobs[name].with.shared_mysql_result, '${{ needs.source_validation.outputs.mysql_result }}');
  }

  for (const [inputName, jobName] of [
    ['run_e2e_postgres', 'e2e-postgres'],
    ['run_e2e_mysql', 'e2e-mysql'],
    ['run_db_contract_postgres', 'db-contract-postgres'],
    ['run_db_contract_mysql', 'db-contract-mysql'],
  ]) {
    assert.equal(
      extendedDb.on.workflow_call.inputs[inputName].default,
      true,
      `the reusable extended database workflow should preserve its default ${jobName} matrix coverage`,
    );
    assert.match(
      extendedDb.jobs[jobName].if,
      new RegExp(`github\\.event_name != 'workflow_call' \\|\\| inputs\\.${inputName}`),
      `${jobName} should remain active for schedule/manual runs and selectable for reusable calls`,
    );
  }
  assert.match(
    extendedDb.jobs['db-contract-mysql'].services.mysql.image,
    /^mysql:8\.4@sha256:[a-f0-9]{64}$/,
    'the release gate should remain backed by a pinned MySQL 8.4 service',
  );
  assert.match(
    extendedDb.jobs['db-contract-mysql'].steps
      .map((step) => step.run ?? '')
      .join('\n'),
    /test:mysql-voice-identity-upgrade-contract/,
    'the release gate should execute the existing Voice rolling-upgrade contract',
  );
});

test('detected and forced server or CLI publication cannot bypass canonical release gates', async () => {
  const raw = await readFile(join(repoRoot, '.github', 'workflows', 'release-channel.yml'), 'utf8');
  const workflow = YAML.parse(raw);
  const planOutputs = (await loadPlanning()).outputs;
  for (const product of ['server_runtime', 'cli_binaries']) {
    assert.equal(workflow.jobs.plan.outputs[`publish_${product}_needed`], '${{ fromJSON(inputs.shared_plan_json).publish_' + product + '_needed }}');
  }

  assert.match(planOutputs.publish_server_runtime_needed, /fromJSON\(steps\.request\.outputs\.request_json\)\.force_deploy == true/);
  assert.match(planOutputs.publish_server_runtime_needed, /steps\.plan\.outputs\.changed_ui == 'true'/);
  assert.match(planOutputs.publish_server_runtime_needed, /steps\.plan\.outputs\.changed_server == 'true'/);
  assert.match(planOutputs.publish_server_runtime_needed, /steps\.plan\.outputs\.changed_shared == 'true'/);
  assert.match(planOutputs.publish_server_runtime_needed, /steps\.bump_plan\.outputs\.publish_server == 'true'/);

  assert.match(planOutputs.publish_cli_binaries_needed, /fromJSON\(steps\.request\.outputs\.request_json\)\.force_deploy == true/);
  assert.match(planOutputs.publish_cli_binaries_needed, /steps\.plan\.outputs\.changed_cli == 'true'/);
  assert.match(planOutputs.publish_cli_binaries_needed, /steps\.plan\.outputs\.changed_cli_stack_shared == 'true'/);
  assert.match(planOutputs.publish_cli_binaries_needed, /steps\.plan\.outputs\.changed_shared == 'true'/);
  assert.match(planOutputs.publish_cli_binaries_needed, /steps\.bump_plan\.outputs\.publish_cli == 'true'/);

  assert.match(
    workflow.jobs.publish_server_runtime.if,
    /needs\.plan\.outputs\.publish_server_runtime_needed == 'true'/,
    'server publisher should consume the canonical server publication decision',
  );
  assert.match(
    workflow.jobs.publish_cli_binaries.if,
    /needs\.plan\.outputs\.publish_cli_binaries_needed == 'true'/,
    'CLI publisher should consume the canonical CLI publication decision',
  );

  assert.equal(workflow.jobs.mysql_db_contract, undefined);
  assert.equal(workflow.jobs.platform_service_validation, undefined);
  assert.equal(workflow.jobs.trust_root_validation, undefined);
  assert.match(
    JSON.stringify(YAML.parse(await readFile(join(repoRoot, '.github', 'workflows', 'release.yml'), 'utf8')).jobs.source_validation),
    /release-source-validation\.yml/,
    'source-gate applicability must have one reusable workflow owner',
  );
});

test('publication admission requires full stable checks and risk-selected server evidence', async () => {
  const raw = await readFile(join(repoRoot, '.github', 'workflows', 'release-channel.yml'), 'utf8');
  const workflow = YAML.parse(raw);
  const admission = workflow.jobs.trusted_decisions;
  const admissionScript = admission.steps.map((step) => step.run ?? '').join('\n');

  assert.ok(admission, 'release.yml should have one canonical release admission job');
  assert.deepEqual(admission.needs, ['plan']);
  const planning = await loadPlanning();
  assert.ok(planning.steps.findIndex((step) => step.id === 'request') < planning.steps.findIndex((step) => step.id === 'plan'));
  assert.equal(planning.steps.some(step => step.id === 'dispatch'), false, 'the channel consumes root admission without repeating dispatch validation');
  const root = YAML.parse(await readFile(join(repoRoot, '.github', 'workflows', 'release.yml'), 'utf8'));
  assert.equal(root.on.workflow_dispatch.inputs.approve_public_sdk_release.type, 'boolean');
  assert.equal(root.on.workflow_dispatch.inputs.public_sdk_release_approval.type, 'string');
  assert.equal(root.on.workflow_dispatch.inputs.public_sdk_release_approval.default, '{}');
  assert.equal(admission.steps.find((step) => /risk-selected publication admission/.test(step.name)).env.CI_GATE_RESULT, '${{ inputs.shared_ci_result }}');
  assert.equal(admission.steps.find((step) => /risk-selected publication admission/.test(step.name)).env.VALIDATED_SOURCE_SHA, '${{ inputs.shared_source_validation_sha }}');
  assert.equal(
    workflow.jobs.publish_npm.with.approve_public_sdk_release,
    '${{ inputs.approve_public_sdk_release }}',
    'the exact packed public SDK candidate must consume the reviewed maintainer decision',
  );
  assert.equal(workflow.jobs.trusted_decisions.steps.find((step) => /risk-selected publication admission/.test(step.name)).env.SDK_API_CLASSIFICATION,
    '${{ needs.plan.outputs.sdk_api_classification }}');
  assert.match(
    workflow.jobs.trusted_decisions.steps.map((step) => step.run ?? '').join('\n'),
    /scripts\/pipeline\/release\/admit-release\.mjs/u,
  );
  assert.equal(workflow.jobs.trusted_decisions.steps.find((step) => /risk-selected publication admission/.test(step.name)).env.SDK_API_HUMAN_REVIEW_REQUIRED,
    '${{ needs.plan.outputs.sdk_api_human_review_required }}');
  assert.equal(workflow.jobs.trusted_decisions.steps.find((step) => /risk-selected publication admission/.test(step.name)).env.PUBLISH_STACK, "${{ format('{0}', needs.plan.outputs.resume_stack_requested == 'true' || needs.plan.outputs.bump_plan_publish_stack == 'true') == 'true' }}");
  assert.match(
    admissionScript,
    /scripts\/pipeline\/release\/admit-release\.mjs/,
    'release mutation admission must delegate stable and risk-selected policy to the source owner',
  );
  assert.doesNotMatch(admissionScript, /RISK_TRUST_ROOTS.*TRUST_ROOT_GATE_RESULT.*success/s);

  const sourceValidation = YAML.parse(await readFile(join(repoRoot, '.github', 'workflows', 'release-source-validation.yml'), 'utf8'));
  const trustGate = sourceValidation.jobs.trust_roots;
  assert.match(trustGate.if, /needs\.source_plan\.outputs\.run_trust_roots == 'true'/);
  assert.equal(trustGate.steps[0].with.ref, '${{ needs.source_plan.outputs.source_sha }}');
  assert.match(
    trustGate.steps.map((step) => step.run ?? '').join('\n'),
    /installers_security\.test\.mjs[\s\S]*tauri-validate-updater-pubkey/,
  );
  assert.doesNotMatch(admissionScript, /server runtime publication requires checks_profile=full/);
  assert.doesNotMatch(
    admissionScript,
    /MYSQL_GATE_RESULT.*success|PLATFORM_GATE_RESULT.*success/s,
    'workflow YAML must pass gate facts to the source-owned admission policy without reimplementing it',
  );

  for (const jobName of [
    'promote_preview',
    'promote_main',
    'deploy_ui',
    'deploy_server',
    'publish_server_runtime',
    'publish_ui_web',
    'publish_cli_binaries',
    'publish_docker',
    'deploy_website',
    'deploy_docs',
    'publish_npm',
    'sync_dev',
  ]) {
    const job = workflow.jobs[jobName];
    assert.ok(job.needs.includes('plan'), `${jobName} must consume full release admission`);
    assert.match(
      job.if,
      /needs\.plan\.result == 'success'/,
      `${jobName} must fail closed when release admission does not pass`,
    );
  }
});

test('runtime consumers require the external signed Mutagen engine release gate', async () => {
  const raw = await readFile(join(repoRoot, '.github', 'workflows', 'release-channel.yml'), 'utf8');
  const workflow = YAML.parse(raw);
  const gateJobName = 'mutagen_engine_release_gate';
  const gateJobNames = Object.entries(workflow.jobs)
    .filter(([, job]) => (job.steps ?? []).some(
      (step) => step.env?.HAPPIER_TEST_MUTAGEN_ENGINE_LIVE_ACQUISITION === '1',
    ))
    .map(([name]) => name);
  assert.deepEqual(
    gateJobNames,
    [gateJobName],
    'release.yml must keep exactly one Mutagen managed-component preflight gate',
  );

  const gate = workflow.jobs[gateJobName];
  assert.deepEqual(gate.needs, ['plan', 'trusted_decisions'], 'the Mutagen gate must run after the release plan');
  assert.equal(gate.permissions?.contents, 'read');
  assert.match(gate.if, /inputs\.dry_run != true/);
  assert.match(gate.if, /publish_cli_binaries_needed/);
  const checkouts = gate.steps.filter((step) => String(step.uses ?? '').startsWith('actions/checkout'));
  assert.equal(checkouts.length, 1);
  assert.equal(
    checkouts[0].with.ref,
    '${{ needs.plan.outputs.source_sha }}',
    'the gate must acquire the exact source verified by the release plan, including dry runs',
  );
  assert.equal(checkouts[0].with.repository, '${{ github.repository }}');
  assert.equal(checkouts[0].with['persist-credentials'], false);

  const install = gate.steps.find((step) => String(step.uses ?? '').startsWith('./.github/actions/install-pnpm-dependencies'));
  assert.ok(install, 'the gate must install workspace dependencies through the existing shared action');
  const liveRuns = gate.steps.filter((step) => step.env?.HAPPIER_TEST_MUTAGEN_ENGINE_LIVE_ACQUISITION === '1');
  assert.equal(liveRuns.length, 1, 'the gate must run only the existing live acquisition test without duplicating its assertions');
  assert.match(
    liveRuns[0].run,
    /pnpm --filter @happier-dev\/cli-common run test:mutagen-engine:live:local/u,
  );
  assert.equal(liveRuns[0].env?.HAPPIER_TEST_MUTAGEN_ENGINE_LIVE_ACQUISITION, '1');
  assert.equal(liveRuns[0].env?.GITHUB_TOKEN, '${{ github.token }}', 'the live acquisition needs a token suitable for public release API access');

  assert.ok(!(workflow.jobs.plan.needs ?? []).includes(gateJobName));
  for (const job of ['publish_cli_binaries', 'publish_hstack_binaries', 'publish_server_runtime', 'publish_runner_binaries']) {
    assert.ok(workflow.jobs[job].needs.includes(gateJobName));
    assert.match(workflow.jobs[job].if, /needs\.mutagen_engine_release_gate\.result == 'success'/);
  }

  // The pinned engine release is now published, immutable and Minisign-signed, so CI may
  // verify the acquisition path users actually reach. It stays confined to the one required
  // Lane 08 lane that already owns real workspace-sync evidence: every other CI lane must
  // remain offline, and neither owner may grow a second spelling of the acquisition.
  const testsWorkflow = YAML.parse(await readFile(join(repoRoot, '.github', 'workflows', 'tests.yml'), 'utf8'));
  const ciConsumers = Object.entries(testsWorkflow.jobs).filter(([, job]) =>
    (job.steps ?? []).some((step) => step.env?.HAPPIER_TEST_MUTAGEN_ENGINE_LIVE_ACQUISITION === '1'),
  );
  assert.deepEqual(
    ciConsumers.map(([id]) => id),
    ['workspace-sync-real'],
    'only the required real workspace-sync lane may consume the external engine release in ordinary CI',
  );
  const ciRuns = ciConsumers[0][1].steps.filter((step) =>
    step.env?.HAPPIER_TEST_MUTAGEN_ENGINE_LIVE_ACQUISITION === '1',
  );
  assert.equal(ciRuns.length, 1);
  assert.match(ciRuns[0].run, /pnpm --filter @happier-dev\/cli-common run test:mutagen-engine:live/u);
  const cliCommonPackage = JSON.parse(await readFile(join(repoRoot, 'packages/cli-common/package.json'), 'utf8'));
  assert.equal(cliCommonPackage.scripts['test:mutagen-engine:live:local'], 'node scripts/runMutagenEngineLiveTest.mjs');
  assert.equal(ciRuns[0].env?.HAPPIER_TEST_MUTAGEN_ENGINE_LIVE_ACQUISITION, '1');
  assert.equal(ciRuns[0].env?.GITHUB_TOKEN, '${{ github.token }}');
  const rootPackage = JSON.parse(await readFile(join(repoRoot, 'package.json'), 'utf8'));
  assert.doesNotMatch(
    String(rootPackage.scripts['test:release:contracts']),
    /mutagen/u,
    'the general release-contracts lane must not run the live network acquisition test',
  );
});

test('one bound candidate identity flows through every publisher and post-publication verification', async () => {
  const raw = await readFile(join(repoRoot, '.github', 'workflows', 'release-channel.yml'), 'utf8');
  const workflow = YAML.parse(raw);
  const candidate = await loadPlanning();
  for (const fact of ['source_sha', 'build_run_id']) {
    assert.equal(workflow.jobs.plan.outputs[fact], '${{ fromJSON(inputs.shared_plan_json).' + fact + ' }}');
  }

  assert.ok(candidate, 'release.yml should prepare one exact release candidate');
  assert.equal(candidate.outputs.source_sha, '${{ steps.planning_source.outputs.source_sha }}');
  assert.equal(candidate.outputs.build_run_id, '${{ steps.identity.outputs.build_run_id }}');
  assert.match(
    candidate.steps.map((step) => step.run ?? '').join('\n'),
    /build_run_id=\$\{GITHUB_RUN_ID\}/,
  );

  for (const jobName of [
    'deploy_ui',
    'deploy_server',
    'publish_server_runtime',
    'publish_ui_web',
    'publish_cli_binaries',
    'publish_docker',
    'deploy_website',
    'deploy_docs',
    'publish_npm',
  ]) {
    const job = workflow.jobs[jobName];
    assert.ok(job.needs.includes('plan'), `${jobName} must consume the prepared candidate`);
    assert.match(
      JSON.stringify(job.with),
      /needs\.plan\.outputs\.source_sha/,
      `${jobName} must use the immutable candidate SHA rather than a mutable branch`,
    );
  }

  const verify = workflow.jobs.release_verify;
  for (const dependency of [
    'deploy_ui',
    'deploy_server',
    'deploy_website',
    'deploy_docs',
    'promote_cli_binaries',
    'promote_server_runtime',
    'promote_ui_web',
    'publish_docker',
    'publish_npm',
  ]) {
    assert.ok(verify.needs.includes(dependency), `release verification must wait for ${dependency}`);
  }
  const identity = verify.steps.find(step => step.name === 'Verify release candidate identity');
  assert.equal(
    identity.env.CANDIDATE_SOURCE_SHA,
    '${{ needs.plan.outputs.source_sha }}',
  );
  assert.equal(
    identity.env.CANDIDATE_BUILD_RUN_ID,
    '${{ needs.plan.outputs.build_run_id }}',
  );
  assert.equal(
    identity.env.CLI_CANDIDATE_BUILD_RUN_ID,
    '${{ inputs.candidate_run_id }}',
    'an exact prior CLI candidate should retain its original build run identity during verification',
  );
  assert.equal(identity.env.PUBLICATION_RUN_ID, '${{ github.run_id }}');
});

test('release workflow consumes the public validation profile, projects exact-candidate notes, and emits a terminal status artifact', async () => {
  const raw = await readFile(join(repoRoot, '.github', 'workflows', 'release-channel.yml'), 'utf8');
  const workflow = YAML.parse(raw);
  const root = YAML.parse(await readFile(join(repoRoot, '.github', 'workflows', 'release.yml'), 'utf8'));
  const inputs = root.on.workflow_dispatch.inputs;
  const plan = workflow.jobs.plan;
  const candidate = workflow.jobs.trusted_decisions;
  const candidateVerifier = workflow.jobs.verify_candidates;
  const status = workflow.jobs.release_status;
  const preflightScripts = root.jobs.release_preflight.steps.map((step) => step.run ?? '').join('\n');
  const sourceValidation = YAML.parse(await readFile(join(repoRoot, '.github', 'workflows', 'release-source-validation.yml'), 'utf8'));
  const ciScripts = sourceValidation.jobs.ci.steps.map((step) => step.run ?? '').join('\n');

  assert.deepEqual(inputs.validation_profile.options, ['auto', 'integrated', 'stable', 'hotfix']);
  assert.equal(inputs.validation_profile.default, 'auto');
  assert.equal(inputs.ci_run_id.required, false);
  assert.equal(inputs.ci_run_id.default, '');
  assert.equal(inputs.ci_run_id.type, 'string');
  assert.equal(inputs.checks_profile, undefined);
  assert.match(preflightScripts, /scripts\/pipeline\/release\/validate-release-dispatch\.mjs/);
  assert.doesNotMatch(preflightScripts, /scripts\/pipeline\/release\/verify-existing-ci\.mjs/);
  assert.match(ciScripts, /scripts\/pipeline\/release\/verify-existing-ci\.mjs/);
  assert.doesNotMatch(preflightScripts, /candidate_identity_count|Unknown confirmation phrase|Unknown deploy_targets entry/);
  assert.match(
    preflightScripts,
    /scripts\/pipeline\/release-validation\/resolve-profile\.mjs/,
    'release admission must validate the requested profile through the public contract owner',
  );
  assert.doesNotMatch(
    preflightScripts,
    /checksProfile|validationProfiles/,
    'workflow YAML must not reconstruct the selected profile contract',
  );
  assert.equal(
    plan.outputs.validation_profile,
    '${{ fromJSON(inputs.shared_plan_json).validation_profile }}',
  );
  assert.equal((await loadPlanning()).outputs.validation_profile, '${{ fromJSON(steps.request.outputs.request_json).validation_profile }}');
  assert.equal(
    candidateVerifier.with.validation_profile,
    '${{ needs.plan.outputs.validation_profile }}',
  );

  for (const environment of ['preview', 'production', 'dev', 'alpha']) {
    for (const [output, projection] of [['release_notes_github_markdown', 'github_markdown'], ['release_notes_expo_message', 'expo_message']]) {
      const projected = `projected-${projection}`;
      assert.equal(evaluate(candidate.outputs[output], { environment }, { plan: { outputs: { release_message: 'admitted rolling message' } } }, {},
        { release_notes: { outputs: { [projection]: projected } } }),
      ['dev', 'alpha'].includes(environment) ? 'admitted rolling message' : projected);
    }
  }
  assert.match(
    candidate.steps.map((step) => step.run ?? '').join('\n'),
    /project-release-notes\.mjs/,
    'notes must be projected from the exact checked-out candidate rather than supplied as another narrative',
  );
  assert.doesNotMatch(
    candidate.steps.map((step) => step.run ?? '').join('\n'),
    /node --input-type=module|require\('\.\/release-source\/apps\//,
    'workflow YAML must not parse or re-project release-note data',
  );
  for (const jobName of ['publish_cli_binaries', 'publish_hstack_binaries', 'publish_server_runtime', 'publish_ui_web']) {
    assert.equal(
      workflow.jobs[jobName].with.release_message,
      '${{ needs.trusted_decisions.outputs.release_notes_github_markdown }}',
      `${jobName} must pass the canonical GitHub/rolling notes projection`,
    );
  }
  assert.equal(
    workflow.jobs.deploy_ui.with.release_notes_id,
    '${{ inputs.release_notes_id }}',
    'the UI promoter must derive OTA copy from the approved release-notes identity',
  );
  assert.equal(
    workflow.jobs.deploy_ui.with.expo_update_message,
    undefined,
    'the release orchestrator must not introduce a second independently supplied OTA narrative',
  );

  assert.ok(status, 'release workflow must include a final status projection job');
  assert.equal(status.if, '${{ always() && inputs.dry_run != true }}');
  assert.ok(status.needs.includes('verify_release_candidates'));
  assert.ok(status.needs.includes('release_verify'));
  assert.ok(status.needs.includes('plan'));
  const projection = status.steps.find((step) => step.name === 'Project release status facts');
  assert.equal(projection.env.HMAINT_OPERATION_ID, '${{ inputs.hmaint_operation_id }}');
  assert.equal(projection.env.SOURCE_SHA, '${{ needs.plan.outputs.source_sha || inputs.authorized_promotion_source_sha }}');
  assert.match(
    projection.env.REQUEST_DOCKER,
    /needs\.plan\.outputs\.changed_iroh_relay == 'true'/u,
    'a relay-only Docker publication must be requested in the terminal projection so a failed publisher cannot appear not_requested',
  );
  assert.equal(projection.env.RELEASE_STATUS_MODE, 'standard');
  assert.match(projection.run, /project-release-status\.mjs[\s\S]*--mode \"\$\{RELEASE_STATUS_MODE\}\"/);
  assert.doesNotMatch(projection.run, /node --input-type=module|requested\(|candidate\(/);
  assert.match(
    JSON.stringify(status.steps),
    /actions\/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9/,
  );
  const artifactName = status.steps.find((step) => String(step.uses ?? '').startsWith('actions/upload-artifact@')).with.name;
  for (const environment of ['preview', 'production', 'dev', 'alpha']) {
    for (const combined_preview_production of [false, true]) {
      assert.equal(evaluate(artifactName, { environment, combined_preview_production }, {}),
        combined_preview_production || ['dev', 'alpha'].includes(environment) ? `happier-release-status-${environment}` : 'happier-release-status');
    }
  }
});

test('one channel verification resolves the selected product suite union once', async () => {
  const workflow = YAML.parse(await readFile(join(repoRoot, '.github/workflows/release-channel.yml'), 'utf8'));
  const verifiers = Object.values(workflow.jobs).filter((job) => job.uses === './.github/workflows/release-verify.yml');
  assert.equal(verifiers.length, 1, 'one admitted channel must resolve and run its artifact suite union once');
});

test('combined issue advancement selects only a completed channel from its terminal status artifacts', async () => {
  const root = await loadWorkflow('release.yml');
  const job = root.jobs.advance_release_issues;
  const selector = job.steps.find(step => step.id === 'channel_status');
  const download = job.steps.find(step => String(step.uses ?? '').startsWith('actions/download-artifact@'));
  assert.equal(download.with.pattern, 'happier-release-status-*');
  assert.equal(download.with['merge-multiple'], false);
  const directory = await mkdtemp(join(tmpdir(), 'release-completed-channel-'));
  try {
    for (const [preview, production, expected] of [
      [undefined, undefined, ''], ['failed', 'failed', ''], ['complete', 'failed', 'stage:preview'],
      ['published', undefined, 'stage:preview'], ['complete', 'complete', 'stage:stable'],
      [undefined, 'published', 'stage:stable'],
    ]) {
      const statuses = join(directory, 'statuses');
      await rm(statuses, { recursive: true, force: true });
      for (const [channel, terminal] of [['preview', preview], ['production', production]]) {
        if (terminal === undefined) continue;
        const artifact = join(statuses, `happier-release-status-${channel}`);
        await mkdir(artifact, { recursive: true });
        await writeFile(join(artifact, 'release-status.json'), JSON.stringify({ terminal }));
      }
      const output = join(directory, 'output');
      await writeFile(output, '');
      const result = spawnSync('bash', ['-e', '-o', 'pipefail', '-c', selector.run], {
        env: { ...process.env, STATUS_DIRECTORY: statuses, GITHUB_OUTPUT: output }, encoding: 'utf8',
      });
      assert.equal(result.status, 0, result.stderr);
      assert.equal(await readFile(output, 'utf8'), `to_stage=${expected}\n`);
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('canonical planning selects detected, forced and resumed publication while hotfix scope stays explicit', async () => {
  const plan = await loadPlanning();
  const decision = (product, request = {}, facts = {}, environment = 'production') => {
    const steps = {
      request: { outputs: { request_json: JSON.stringify({ validation_profile: 'integrated', deploy_targets: '', candidate_run_id: '', force_deploy: false, ...request }) } },
      resolve_resume: { outputs: facts.resume ?? {} },
      bump_plan: { outputs: facts.bump ?? {} },
      plan: { outputs: facts.changed ?? {} },
    };
    return evaluate(plan.outputs[`publish_${product}_needed`], { environment }, {}, {}, steps);
  };
  for (const [product, kind, component] of [
    ['server_runtime', 'changed', 'changed_ui'], ['server_runtime', 'changed', 'changed_server'],
    ['server_runtime', 'changed', 'changed_shared'], ['server_runtime', 'bump', 'publish_server'],
    ['server_runtime', 'resume', 'server_requested'], ['cli_binaries', 'changed', 'changed_cli'],
    ['cli_binaries', 'changed', 'changed_cli_stack_shared'], ['cli_binaries', 'changed', 'changed_shared'],
    ['cli_binaries', 'bump', 'publish_cli'], ['cli_binaries', 'resume', 'cli_requested'],
  ]) {
    assert.equal(decision(product), 'false', 'unrequested standard products stay out');
    assert.equal(decision(product, {}, { [kind]: { [component]: 'true' } }), 'true', `${product}: ${component}`);
  }
  for (const product of ['server_runtime', 'cli_binaries']) {
    assert.equal(decision(product, { force_deploy: true }), 'true');
    assert.equal(decision(product, { validation_profile: 'hotfix', force_deploy: true }, { changed: { changed_shared: 'true' } }), 'false',
      'hotfix publication requires its explicit target even when broader changes or force exist');
    assert.equal(decision(product, { validation_profile: 'hotfix', deploy_targets: product === 'server_runtime' ? 'server' : 'cli' }), 'true');
    for (const environment of ['dev', 'alpha']) assert.equal(decision(product, {}, {}, environment), 'true', 'rolling channels retain their admitted product set');
  }
  assert.equal(decision('cli_binaries', { candidate_run_id: '123' }), 'true');
});
