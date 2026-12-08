import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import YAML from 'yaml';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..');

test('rolling-only promotion jobs prepare artifact verifier dependencies before touching releases', async () => {
  for (const [workflowFile, jobIds] of [
    ['publish-cli-binaries.yml', ['promote_existing']],
    ['publish-hstack-binaries.yml', ['promote_existing']],
    ['publish-server-runtime.yml', ['promote_existing', 'promote_existing_fresh_runner_retry']],
    ['publish-ui-web.yml', ['promote_existing']],
    ['build-tauri.yml', ['promote_stable_feed']],
  ]) {
    const raw = await readFile(join(repoRoot, '.github', 'workflows', workflowFile), 'utf8');
    const workflow = YAML.parse(raw, { prettyErrors: true });
    for (const jobId of jobIds) {
      const steps = workflow.jobs[jobId]?.steps ?? [];
      const corepackIndex = steps.findIndex((step) => step.uses === './.github/actions/enable-corepack-yarn');
      const isolatedIndex = steps.findIndex((step) => step.uses === './.github/actions/install-signing-dependencies');
      const installIndex = isolatedIndex >= 0 ? isolatedIndex : steps.findIndex((step) => step.uses === './.github/actions/install-yarn-dependencies');
      const promoteIndex = steps.findIndex((step) => /Re-promote exact verified immutable release bytes|Recover rolling projection from immutable bytes|Promote verified immutable desktop release/.test(String(step.name ?? '')));
      assert.ok(installIndex > 0 && installIndex < promoteIndex, `${workflowFile}:${jobId} must install verifier dependencies before promotion`);
      if (isolatedIndex >= 0) {
        const action = YAML.parse(await readFile(join(repoRoot, '.github/actions/install-signing-dependencies/action.yml'), 'utf8'));
        const setup = action.runs.steps.findIndex((step) => step.uses === './.github/actions/enable-corepack-yarn');
        const install = action.runs.steps.findIndex((step) => step.run === 'node scripts/pipeline/release/install-signing-dependencies.mjs');
        assert.ok(setup >= 0 && setup < install, 'isolated installer must enable Yarn before installing verifier dependencies');
      } else {
        assert.ok(corepackIndex >= 0 && corepackIndex < installIndex, `${workflowFile}:${jobId} must enable Yarn before dependency installation`);
        assert.deepEqual(new Set(String(steps[installIndex].env?.HAPPIER_INSTALL_SCOPE ?? '').split(',')), new Set(['protocol', 'agents', 'release-runtime', 'cli-common']));
      }
      assert.equal(steps[installIndex].env?.GH_TOKEN, undefined);
    }
  }
});

test('release-verify resolves one public profile with explicit suite refinements', async () => {
  const raw = await readFile(join(repoRoot, '.github', 'workflows', 'release-verify.yml'), 'utf8');
  const workflow = YAML.parse(raw, { prettyErrors: true });

  assert.deepEqual(
    workflow.on.workflow_dispatch.inputs.validation_profile.options,
    ['integrated', 'stable'],
    'manual verification should expose only normal public release profiles',
  );
  assert.equal(workflow.on.workflow_call.inputs.validation_profile.default, '');
  assert.ok(workflow.jobs.resolve_validation_profile, 'one resolver must own automatic suite selection');
  assert.match(String(workflow.jobs.resolve_validation_profile.steps?.at(-1)?.run ?? ''), /resolve-validation-plan\.mjs/);
  assert.ok(workflow.jobs.verify.needs.includes('resolve_validation_profile'));

  const verifyBlock = raw.slice(raw.indexOf('\n  verify:'), raw.indexOf('\n  product_results:'));
  assert.equal(
    (verifyBlock.match(/^    if:/gm) ?? []).length,
    1,
    'the nested reusable verification job must have exactly one condition key',
  );

  assert.equal(workflow.on.workflow_dispatch.inputs.run_cli_update_continuity, undefined);
  assert.equal(workflow.on.workflow_call.inputs.run_cli_update_continuity, undefined);
  assert.ok(workflow.on.workflow_dispatch.inputs.include_validation_suites);
  assert.ok(workflow.on.workflow_dispatch.inputs.waive_validation_suites);

  for (const inputName of [
    'run_installers_smoke',
    'run_binary_smoke',
    'run_cli_update_continuity',
    'run_daemon_continuity',
    'run_session_continuity',
    'run_release_assets_docker',
    'run_self_host_systemd',
    'run_self_host_launchd',
    'run_self_host_schtasks',
    'run_self_host_daemon',
  ]) {
    assert.equal(
      workflow.jobs.verify.with?.[inputName],
      '${{ fromJSON(needs.resolve_validation_profile.outputs.' + inputName + ') }}',
      `release-verify should convert resolver-owned ${inputName} to a boolean before calling tests.yml`,
    );
  }

  const resolver = workflow.jobs.resolve_validation_profile.steps.find((step) => step.id === 'profile');
  assert.doesNotMatch(String(resolver.run), /legacy-run-/);
  assert.match(String(resolver.run), /--include-suites/);
  assert.match(String(resolver.run), /--waive-suites/);
  assert.equal(resolver.env.CANDIDATE_CLI_VERSION, "${{ needs.verify_candidate.outputs.cli_verified == 'true' && inputs.candidate_cli_version || '' }}");
  assert.equal(resolver.env.CANDIDATE_SERVER_VERSION, "${{ needs.verify_candidate.outputs.server_verified == 'true' && inputs.candidate_server_version || '' }}");
  assert.equal(resolver.env.RELEASE_CHANNEL, '${{ inputs.channel }}');
  assert.match(resolver.run, /--has-cli-candidate/);
  assert.match(resolver.run, /--has-server-candidate/);
  assert.match(resolver.run, /--has-published-relay-predecessor/);
  assert.match(resolver.run, /--risk-cli-upgrade/);
  assert.match(resolver.run, /--risk-session-continuity/);
  assert.match(resolver.run, /--risk-relay-upgrade/);
  // desktop-setup gates the desktop build in build-tauri.yml; release verification never runs it.
  assert.equal(workflow.jobs.verify.with.run_desktop_setup, undefined);

  assert.equal(
    workflow.jobs.verify.with.checkout_sha,
    '${{ inputs.candidate_source_sha }}',
    'every automatic source-built suite must run against the exact candidate checkout',
  );
});

test('release-verify workflow supports dev channel and maps installer channel per release lane', async () => {
  const raw = await readFile(join(repoRoot, '.github', 'workflows', 'release-verify.yml'), 'utf8');

  assert.match(
    raw,
    /options:\n(?:\s+- .*\n)*\s+- dev\n(?:\s+- .*\n)*\s+- preview\n(?:\s+- .*\n)*\s+- production/m,
    'release-verify workflow_dispatch should allow dev/preview/production channels',
  );
  assert.match(
    raw,
    /installers_channel:\s*\$\{\{\s*inputs\.channel == 'production' && 'stable' \|\| inputs\.channel == 'dev' && 'dev' \|\| 'preview'\s*\}\}/,
    'release-verify should map production->stable, dev->dev, preview->preview when forwarding installer channel',
  );
});

test('release candidate verification runs trusted workflow control bytes under token', async () => {
  const raw = await readFile(join(repoRoot, '.github', 'workflows', 'release-verify.yml'), 'utf8');
  const workflow = YAML.parse(raw, { prettyErrors: true });
  const job = workflow.jobs.verify_candidate;
  assert.ok(job && Array.isArray(job.steps), 'verify_candidate must remain a step-based job');

  const checkoutSteps = job.steps.filter((step) => String(step?.uses ?? '').startsWith('actions/checkout@'));
  assert.equal(checkoutSteps.length, 1, 'candidate verification must have one control checkout');
  assert.equal(checkoutSteps[0].with?.repository, '${{ job.workflow_repository }}');
  assert.equal(checkoutSteps[0].with?.ref, '${{ job.workflow_sha }}');
  assert.equal(checkoutSteps[0].with?.path, '.release-control');
  assert.equal(checkoutSteps[0].with?.['persist-credentials'], false);

  assert.equal(
    job.steps.some((step) => String(step?.uses ?? '').startsWith('./.github/actions/')),
    false,
    'candidate-root local actions must not run in the verification gate',
  );
  assert.equal(
    job.steps.some((step) => /candidate source/i.test(String(step?.name ?? '')) && String(step?.uses ?? '').startsWith('actions/checkout@')),
    false,
    'candidate source must remain metadata rather than executable checkout bytes',
  );

  const delegatedVerifiers = job.steps.filter(
    (step) => step?.uses === './.release-control/.github/actions/verify-immutable-release-candidate',
  );
  assert.equal(delegatedVerifiers.length, 4, 'all candidate products must share one trusted verification owner');

  const ownerRaw = await readFile(
    join(repoRoot, '.github', 'actions', 'verify-immutable-release-candidate', 'action.yml'),
    'utf8',
  );
  const owner = YAML.parse(ownerRaw, { prettyErrors: true });
  const privilegedSteps = owner.runs.steps.filter((step) => step?.env?.GITHUB_TOKEN || step?.env?.GH_TOKEN);
  assert.equal(privilegedSteps.length, 1, 'exactly one step should receive the repository token');
  const privileged = privilegedSteps[0];
  assert.match(String(privileged.run ?? ''), /control_dir="\$GITHUB_WORKSPACE\/\.release-control"/);
  assert.match(
    String(privileged.run ?? ''),
    /\$control_dir\/scripts\/pipeline\/release\/verify-release-candidate-identity\.mjs/,
  );
  assert.doesNotMatch(String(privileged.run ?? ''), /node\s+scripts\/pipeline\//);
  assert.doesNotMatch(String(privileged.run ?? ''), /gh\s+release\s+download/);
  assert.match(String(privileged.run ?? ''), /download-release-assets\.mjs/);
  assert.doesNotMatch(String(privileged.run ?? ''), /\$\{\{\s*inputs\./);

  for (const [name, expression] of Object.entries({
    REPOSITORY: '${{ inputs.repository }}',
    RELEASE_CHANNEL: '${{ inputs.channel }}',
    CANDIDATE_SOURCE_SHA: '${{ inputs.candidate_source_sha }}',
    CANDIDATE_PRODUCT: '${{ inputs.product }}',
    CANDIDATE_VERSION: '${{ inputs.version }}',
  })) {
    assert.equal(privileged.env?.[name], expression, `${name} must enter the shell through env`);
  }

  const artifactVerification = owner.runs.steps.find((step) => /Verify downloaded signed artifacts/.test(String(step?.name ?? '')));
  assert.ok(artifactVerification, 'downloaded artifacts must be verified in a separate step');
  assert.equal(artifactVerification.env?.GITHUB_TOKEN, undefined);
  assert.equal(artifactVerification.env?.GH_TOKEN, undefined);
  assert.match(
    String(artifactVerification.run ?? ''),
    /\$control_dir\/scripts\/pipeline\/release\/verify-artifacts\.mjs/,
  );
  assert.match(
    String(artifactVerification.run ?? ''),
    /\$control_dir\/scripts\/pipeline\/release\/lib\/immutable-release-candidate\.mjs/,
  );
  assert.doesNotMatch(String(artifactVerification.run ?? ''), /\$\{\{\s*inputs\./);
});

test('grouped and independent candidate verifiers install trusted control dependencies before artifact checks', async () => {
  for (const [workflowFile, jobName] of [
    ['release-verify.yml', 'verify_candidate'],
    ['verify-release-resume-candidates.yml', 'verify'],
  ]) {
    const workflow = YAML.parse(
      await readFile(join(repoRoot, '.github', 'workflows', workflowFile), 'utf8'),
      { prettyErrors: true },
    );
    const steps = workflow.jobs[jobName].steps;
    const firstVerifierIndex = steps.findIndex(
      (step) => step?.uses === './.release-control/.github/actions/verify-immutable-release-candidate',
    );
    const corepackIndex = steps.findIndex((step) => step?.name === 'Enable trusted control Yarn');
    const installIndex = steps.findIndex((step) => step?.name === 'Install trusted verification dependencies');

    assert.ok(firstVerifierIndex > 0, `${workflowFile} must invoke the shared artifact verifier`);
    assert.ok(corepackIndex >= 0 && corepackIndex < installIndex, `${workflowFile} must enable Yarn before installation`);
    assert.ok(installIndex < firstVerifierIndex, `${workflowFile} must install dependencies before artifact verification`);
    assert.equal(steps[installIndex]['working-directory'], '.release-control');
    if (steps[installIndex].run === 'node scripts/pipeline/release/install-signing-dependencies.mjs') {
      assert.equal(steps[corepackIndex]['working-directory'], '.release-control');
    } else {
      assert.match(steps[installIndex].run, /scripts\/ci\/yarn-install-with-retry\.sh/);
      assert.deepEqual(new Set(String(steps[installIndex].env.HAPPIER_INSTALL_SCOPE).split(',')), new Set(['protocol', 'agents', 'release-runtime', 'cli-common']));
    }
    assert.equal(steps[installIndex].env?.GH_TOKEN, undefined);
    assert.equal(steps[installIndex].env?.GITHUB_TOKEN, undefined);
  }
});

test('release-verify proves a deployed server loaded the exact candidate revision', async () => {
  const raw = await readFile(join(repoRoot, '.github', 'workflows', 'release-verify.yml'), 'utf8');
  const workflow = YAML.parse(raw, { prettyErrors: true });
  assert.equal(workflow.on.workflow_call.inputs.server_api_version_url.type, 'string');
  assert.equal(workflow.on.workflow_call.inputs.verify_deploy_server.type, 'boolean');

  const step = workflow.jobs.verify_candidate.steps.find(
    (candidate) => candidate.name === 'Verify loaded server API revision',
  );
  assert.ok(step);
  assert.equal(step.if, '${{ inputs.verify_deploy_server }}');
  assert.equal(step.env.SERVER_API_VERSION_URL, '${{ inputs.server_api_version_url }}');
  assert.equal(step.env.CANDIDATE_SOURCE_SHA, '${{ inputs.candidate_source_sha }}');
  assert.match(step.run, /test -n "\$SERVER_API_VERSION_URL"/);
  assert.match(step.run, /verify-loaded-release-revision\.mjs/);
});


test('release verification skips an empty suite call and rejects unexpected skips or failures', async () => {
  const { evaluate } = await import('./releaseConditionsTestkit.mjs');
  const { main } = await import('../pipeline/release-validation/resolve-validation-plan.mjs');
  const { mkdtemp, readFile: read, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const workflow = YAML.parse(await readFile(join(repoRoot, '.github/workflows/release-verify.yml'), 'utf8'));
  const dir = await mkdtemp(join(tmpdir(), 'empty-verification-'));
  try {
    for (const [extra, expected] of [[[], 'false'], [['--include-suites', 'installers-smoke'], 'true']]) {
      const output = join(dir, expected);
      await main(['--profile', 'integrated', '--has-cli-candidate', 'true', '--source-binary-smoke-validated', 'true', '--github-output', output, ...extra]);
      assert.match(await read(output, 'utf8'), new RegExp(`^any_suite_selected=${expected}$`, 'm'));
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
  assert.equal(workflow.jobs.resolve_validation_profile.outputs.any_suite_selected, '${{ steps.profile.outputs.any_suite_selected }}');
  for (const selected of ['true', 'false', '']) {
    for (const result of ['success', 'failure', 'skipped', 'cancelled']) {
      const needs = {
        verify_candidate: { result: 'success', outputs: {} },
        resolve_validation_profile: { result: 'success', outputs: { any_suite_selected: selected } },
        verify: { result, outputs: {} },
      };
      assert.equal(evaluate(workflow.jobs.verify.if, {}, needs), selected === 'true');
      assert.equal(evaluate(workflow.jobs.product_results.if, {}, needs), result === 'success' || result === 'failure' || (result === 'skipped' && selected === 'false'));
      needs.resolve_validation_profile.result = 'failure';
      assert.equal(evaluate(workflow.jobs.product_results.if, {}, needs), false);
    }
  }
});
