import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..');

test('release-verify forwards canonical continuity and update suites from the resolved profile', async () => {
  const raw = await readFile(join(repoRoot, '.github', 'workflows', 'release-verify.yml'), 'utf8');
  const workflow = YAML.parse(raw);
  const profile = workflow.jobs.resolve_validation_profile;
  const verify = workflow.jobs.verify;

  for (const inputName of ['risk_cli_upgrade', 'risk_session_continuity', 'risk_relay_upgrade']) {
    assert.equal(workflow.on.workflow_dispatch.inputs[inputName].default, false);
    assert.equal(workflow.on.workflow_dispatch.inputs[inputName].type, 'boolean');
    assert.equal(workflow.on.workflow_call.inputs[inputName].default, false);
    assert.equal(workflow.on.workflow_call.inputs[inputName].type, 'boolean');
  }
  for (const inputName of ['include_validation_suites', 'waive_validation_suites']) {
    assert.equal(workflow.on.workflow_dispatch.inputs[inputName].default, '');
    assert.equal(workflow.on.workflow_call.inputs[inputName].default, '');
  }
  for (const outputName of [
    'run_cli_update_continuity',
    'run_daemon_continuity',
    'run_session_continuity',
    'run_release_assets_docker',
  ]) {
    assert.equal(
      profile.outputs[outputName],
      `\${{ steps.profile.outputs.${outputName} }}`,
      `resolved validation profile should own ${outputName}`,
    );
    assert.equal(
      verify.with[outputName],
      `\${{ fromJSON(needs.resolve_validation_profile.outputs.${outputName}) }}`,
      `release-verify should forward ${outputName} to tests.yml`,
    );
  }
  assert.match(profile.steps.find((step) => step.id === 'profile').run, /resolve-validation-plan\.mjs/);
});

test('release-verify proves a deployed server loaded the exact candidate revision', async () => {
  const raw = await readFile(join(repoRoot, '.github', 'workflows', 'release-verify.yml'), 'utf8');
  const workflow = YAML.parse(raw);
  assert.equal(workflow.on.workflow_call.inputs.server_api_version_url.type, 'string');

  const step = workflow.jobs.verify_candidate_identity.steps.find(
    (candidate) => candidate.name === 'Verify loaded server API revision',
  );
  assert.ok(step);
  assert.equal(step.if, "${{ inputs.verify_deploy_server && inputs.server_api_version_url != '' }}");
  assert.equal(step.env.SERVER_API_VERSION_URL, '${{ inputs.server_api_version_url }}');
  assert.equal(step.env.CANDIDATE_SOURCE_SHA, '${{ inputs.candidate_source_sha }}');
  assert.match(step.run, /verify-loaded-release-revision\.mjs/);
  // An environment without a configured API version URL records an unobserved runtime instead of failing.
  const unobserved = workflow.jobs.verify_candidate_identity.steps.find(
    (candidate) => candidate.name === 'Record unobserved server runtime',
  );
  assert.equal(unobserved?.if, "${{ inputs.verify_deploy_server && inputs.server_api_version_url == '' }}");
  assert.match(unobserved.run, /unobserved/);
});

test('release-verify executes every automatic profile suite against the exact candidate checkout', async () => {
  const raw = await readFile(join(repoRoot, '.github', 'workflows', 'release-verify.yml'), 'utf8');
  const workflow = YAML.parse(raw);
  const profile = workflow.jobs.resolve_validation_profile;
  const verify = workflow.jobs.verify;

  assert.equal(profile.outputs.run_artifact_verify, '${{ steps.profile.outputs.run_artifact_verify }}');
  assert.match(profile.steps.find((step) => step.id === 'profile').run, /resolve-validation-plan\.mjs/);
  assert.equal(verify.with.run_artifact_verify, '${{ fromJSON(needs.resolve_validation_profile.outputs.run_artifact_verify) }}');
  assert.equal(verify.with.checkout_sha, '${{ inputs.candidate_source_sha }}');
  assert.equal(
    verify.with.run_release_assets_docker,
    '${{ fromJSON(needs.resolve_validation_profile.outputs.run_release_assets_docker) }}',
  );
});

test('release-verify selects expensive candidate checks only for affected immutable components', async () => {
  const raw = await readFile(join(repoRoot, '.github', 'workflows', 'release-verify.yml'), 'utf8');
  const workflow = YAML.parse(raw);
  const resolver = workflow.jobs.resolve_validation_profile.steps.find((step) => step.id === 'profile');

  assert.equal(resolver.env.CANDIDATE_CLI_VERSION, "${{ steps.resume_proof.outputs.cli_reused != 'true' && inputs.candidate_cli_version || '' }}");
  assert.equal(resolver.env.CANDIDATE_SERVER_VERSION, "${{ steps.resume_proof.outputs.server_reused != 'true' && inputs.candidate_server_version || '' }}");
  assert.equal(resolver.env.RELEASE_CHANNEL, '${{ inputs.channel }}');
  assert.match(resolver.run, /resolve-validation-plan\.mjs/);
  assert.doesNotMatch(resolver.run, /resolveAutomaticReleaseValidationExecution|node --input-type=module -e/);
  assert.match(resolver.run, /--risk-cli-upgrade/);
  assert.match(resolver.run, /--risk-session-continuity/);
  assert.match(resolver.run, /--risk-relay-upgrade/);
});

test('release-verify computes published relay predecessor with explicit boolean grouping', async () => {
  const raw = await readFile(join(repoRoot, '.github', 'workflows', 'release-verify.yml'), 'utf8');
  assert.ok(
    raw.includes('--has-published-relay-predecessor "$(if [[ "$RELEASE_CHANNEL" == preview || "$RELEASE_CHANNEL" == production ]]; then echo true; else echo false; fi)"'),
    'preview and production must both select a published relay predecessor',
  );
  assert.doesNotMatch(
    raw,
    /--has-published-relay-predecessor "\$\(\[ "\$RELEASE_CHANNEL" = preview \] \|\| \[ "\$RELEASE_CHANNEL" = production/,
    'release-channel boolean selection must not rely on ambiguous &&/|| precedence',
  );
});

test('release-verify dispatch maps each supported release channel to its installer channel', async () => {
  const raw = await readFile(join(repoRoot, '.github', 'workflows', 'release-verify.yml'), 'utf8');
  const workflow = YAML.parse(raw);
  const expectedChannels = { alpha: 'alpha', dev: 'dev', preview: 'preview', production: 'stable' };
  const expression = workflow.jobs.verify.with.installers_channel.replace(/^\$\{\{\s*|\s*\}\}$/g, '');
  const installerChannel = Function('inputs', `return (${expression});`);

  assert.deepEqual(workflow.on.workflow_dispatch.inputs.channel.options.toSorted(), Object.keys(expectedChannels).toSorted());
  for (const [channel, expected] of Object.entries(expectedChannels)) {
    assert.equal(installerChannel({ channel }), expected, channel);
  }
});

test('release-verify forwards real platform and service validation from the resolved profile', async () => {
  const raw = await readFile(join(repoRoot, '.github', 'workflows', 'release-verify.yml'), 'utf8');
  const workflow = YAML.parse(raw);
  const profile = workflow.jobs.resolve_validation_profile;
  const verify = workflow.jobs.verify;

  for (const inputName of [
    'run_self_host_systemd',
    'run_self_host_launchd',
    'run_self_host_schtasks',
    'run_self_host_daemon',
  ]) {
    assert.equal(
      profile.outputs[inputName],
      `\${{ steps.profile.outputs.${inputName} }}`,
      `resolved validation profile should own ${inputName}`,
    );
    assert.equal(
      verify.with[inputName],
      `\${{ fromJSON(needs.resolve_validation_profile.outputs.${inputName}) }}`,
      `release-verify should forward ${inputName} to tests.yml`,
    );
  }
  assert.match(profile.steps.find((step) => step.id === 'profile').run, /resolve-validation-plan\.mjs/);
});

test('release-verify requires and checks the exact candidate and distinct build/publication run identities', async () => {
  const raw = await readFile(join(repoRoot, '.github', 'workflows', 'release-verify.yml'), 'utf8');
  const workflow = YAML.parse(raw);

  for (const inputName of [
    'candidate_source_sha',
    'candidate_build_run_id',
    'publication_run_id',
  ]) {
    assert.equal(workflow.on.workflow_call.inputs[inputName].required, true);
    assert.equal(workflow.on.workflow_call.inputs[inputName].type, 'string');
  }
  assert.deepEqual(workflow.on.workflow_call.inputs.cli_candidate_build_run_id, {
    required: false,
    default: '',
    type: 'string',
  });
  assert.equal(workflow.on.workflow_dispatch.inputs.cli_candidate_build_run_id.required, false);
  assert.equal(workflow.on.workflow_dispatch.inputs.cli_candidate_build_run_id.default, '');
  assert.equal(workflow.on.workflow_dispatch.inputs.cli_candidate_build_run_id.type, 'string');

  const identity = workflow.jobs.verify_candidate_identity;
  assert.ok(identity, 'release verification should have an explicit identity assertion job');
  assert.match(
    identity.steps.map((step) => step.run ?? '').join('\n'),
    /verify-release-candidate-identity\.mjs/,
  );
  assert.equal(
    identity.steps.find((step) => /verify-release-candidate-identity/.test(step.run ?? '')).env.CANDIDATE_BUILD_RUN_ID,
    '${{ inputs.candidate_build_run_id }}',
  );
  assert.equal(
    identity.steps.find((step) => /verify-release-candidate-identity/.test(step.run ?? '')).env.CLI_CANDIDATE_BUILD_RUN_ID,
    '${{ inputs.cli_candidate_build_run_id }}',
  );
  assert.equal(
    identity.steps.find((step) => /verify-release-candidate-identity/.test(step.run ?? '')).env.PUBLICATION_RUN_ID,
    '${{ inputs.publication_run_id }}',
  );
  assert.equal(
    identity.steps.find((step) => /verify-release-candidate-identity/.test(step.run ?? '')).env.CURRENT_RUN_ID,
    '${{ github.run_id }}',
  );
  assert.match(
    identity.steps.map((step) => step.run ?? '').join('\n'),
    /--current-run-id "\$CURRENT_RUN_ID"/,
    'release verification must bind publication identity to the workflow run actually performing verification',
  );
  assert.match(
    identity.steps.map((step) => step.run ?? '').join('\n'),
    /--cli-candidate-build-run-id "\$CLI_CANDIDATE_BUILD_RUN_ID"/,
    'release verification should pass the optional CLI-only build identity to the canonical verifier',
  );
  assert.match(
    identity.steps.map((step) => step.run ?? '').join('\n'),
    /--derive-targets true/,
    'the canonical verifier must derive refs, tags, and manifests from release facts',
  );
  assert.doesNotMatch(
    identity.steps.map((step) => step.run ?? '').join('\n'),
    /(?:source_branch|release_suffix|cli_tag|stack_tag|server_tag|ui_web_tag)=/,
    'workflow YAML must not duplicate release-channel or product target mapping',
  );
  assert.equal(workflow.on.workflow_call.inputs.verify_stack_release.default, false);
  for (const inputName of [
    'verify_cli_release',
    'verify_stack_release',
    'verify_server_release',
    'verify_ui_web_release',
  ]) {
    assert.equal(
      workflow.on.workflow_dispatch.inputs[inputName].default,
      true,
      `manual verification must explicitly select ${inputName} without leaking caller event context`,
    );
    assert.equal(
      identity.steps.find((step) => /verify-release-candidate-identity/.test(step.run ?? '')).env[
        inputName.toUpperCase()
      ],
      `\${{ inputs.${inputName} }}`,
    );
    assert.match(
      identity.steps.find((step) => /verify-release-candidate-identity/.test(step.run ?? '')).run,
      new RegExp(`--${inputName.replaceAll('_', '-')} "\\$${inputName.toUpperCase()}"`),
      `${inputName} must be passed to the script-owned verification mapping`,
    );
  }
  assert.ok(workflow.jobs.product_results.needs.includes('verify_candidate_identity'));
});

test('release-verify executes candidate identity verification only from trusted workflow-control bytes', async () => {
  const raw = await readFile(join(repoRoot, '.github', 'workflows', 'release-verify.yml'), 'utf8');
  const workflow = YAML.parse(raw);
  const identity = workflow.jobs.verify_candidate_identity;

  const controlCheckout = identity.steps.find(
    (step) => step.name === 'Checkout trusted workflow control bytes',
  );
  assert.equal(
    controlCheckout?.uses,
    'actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1',
    'workflow control checkout must use the repository-approved immutable checkout identity',
  );
  assert.equal(controlCheckout.with.repository, '${{ job.workflow_repository }}');
  assert.equal(controlCheckout.with.ref, '${{ job.workflow_sha }}');
  assert.equal(controlCheckout.with.path, '.release-control');
  assert.equal(controlCheckout.with['persist-credentials'], false);
  assert.equal(
    identity.steps.filter((step) => String(step.uses ?? '').startsWith('actions/checkout@')).length,
    1,
    'the identity job must not materialize candidate-controlled source bytes',
  );
  assert.ok(
    identity.steps.every((step) => step.with?.ref !== '${{ inputs.candidate_source_sha }}'),
    'candidate identity is remote evidence, not a local executable checkout',
  );

  const setupNode = identity.steps.find((step) => step.name === 'Setup Node');
  assert.equal(
    setupNode?.uses,
    'actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce',
    'verifier runtime setup must use the repository-approved immutable action identity',
  );

  const verifierStep = identity.steps.find(
    (step) => /verify-release-candidate-identity/.test(step.run ?? ''),
  );
  assert.ok(verifierStep, 'identity verification must have one executable verifier step');
  assert.match(
    verifierStep.run,
    /(?:^|\n)\s*node(?: --conditions=happier-source --import "\$GITHUB_WORKSPACE\/\.release-control\/packages\/cli-common\/registerSourceRuntime\.mjs")? "\$GITHUB_WORKSPACE\/\.release-control\/scripts\/pipeline\/release\/verify-release-candidate-identity\.mjs"/,
    'candidate-modified root verifier bytes must never select the release verification decision',
  );
  assert.doesNotMatch(
    verifierStep.run,
    /(?:^|\n)\s*node (?:\.\/)?scripts\/pipeline\/release\/verify-release-candidate-identity\.mjs/,
    'candidate source checkout must not supply the verifier entrypoint',
  );
});

test('release-verify passes candidate-controlled identity data through env without shell interpolation', async () => {
  const raw = await readFile(join(repoRoot, '.github', 'workflows', 'release-verify.yml'), 'utf8');
  const workflow = YAML.parse(raw);
  const verifierStep = workflow.jobs.verify_candidate_identity.steps.find(
    (step) => /verify-release-candidate-identity/.test(step.run ?? ''),
  );
  assert.ok(verifierStep, 'identity verification must have one executable verifier step');

  const expectedEnv = {
    RELEASE_CHANNEL: '${{ inputs.channel }}',
    CANDIDATE_SOURCE_SHA: '${{ inputs.candidate_source_sha }}',
    CANDIDATE_BUILD_RUN_ID: '${{ inputs.candidate_build_run_id }}',
    CLI_CANDIDATE_BUILD_RUN_ID: '${{ inputs.cli_candidate_build_run_id }}',
    PUBLICATION_RUN_ID: '${{ inputs.publication_run_id }}',
    CANDIDATE_CLI_VERSION: '${{ inputs.candidate_cli_version }}',
    CANDIDATE_STACK_VERSION: '${{ inputs.candidate_stack_version }}',
    CANDIDATE_SERVER_VERSION: '${{ inputs.candidate_server_version }}',
    CANDIDATE_UI_WEB_VERSION: '${{ inputs.candidate_ui_web_version }}',
  };
  for (const [key, value] of Object.entries(expectedEnv)) {
    assert.equal(verifierStep.env[key], value, `${key} must cross the workflow boundary through env`);
  }

  assert.doesNotMatch(
    verifierStep.run,
    /\$\{\{\s*inputs\./,
    'candidate-controlled workflow inputs must never be expression-interpolated into the privileged shell',
  );
  for (const [flag, variable] of [
    ['--channel', 'RELEASE_CHANNEL'],
    ['--candidate-source-sha', 'CANDIDATE_SOURCE_SHA'],
    ['--candidate-cli-version', 'CANDIDATE_CLI_VERSION'],
    ['--candidate-stack-version', 'CANDIDATE_STACK_VERSION'],
    ['--candidate-server-version', 'CANDIDATE_SERVER_VERSION'],
    ['--candidate-ui-web-version', 'CANDIDATE_UI_WEB_VERSION'],
  ]) {
    assert.match(
      verifierStep.run,
      new RegExp(`${flag} "\\$${variable}"`),
      `${flag} must consume its quoted environment value`,
    );
  }
});

test('release-verify delegates immutable bytes to one exact-download tokenless-verification owner', async () => {
  const workflow = YAML.parse(await readFile(
    join(repoRoot, '.github', 'workflows', 'release-verify.yml'),
    'utf8',
  ));
  const identity = workflow.jobs.verify_candidate_identity;
  for (const id of ['cli', 'stack', 'server', 'ui_web']) {
    const step = identity.steps.find((candidate) => candidate.id === `verify_${id}`);
    assert.ok(step, `missing shared immutable verification for ${id}`);
    assert.equal(step.uses, './.release-control/.github/actions/verify-immutable-release-candidate');
  }
  const owner = YAML.parse(await readFile(
    join(repoRoot, '.github', 'actions', 'verify-immutable-release-candidate', 'action.yml'),
    'utf8',
  ));
  const tokened = owner.runs.steps.filter((step) => step.env?.GH_TOKEN || step.env?.GITHUB_TOKEN);
  assert.equal(tokened.length, 1);
  assert.match(tokened[0].run, /download-release-assets\.mjs/);
  const tokenless = owner.runs.steps.find((step) => step.id === 'verify');
  assert.ok(tokenless);
  assert.equal(tokenless.env?.GH_TOKEN, undefined);
  assert.equal(tokenless.env?.GITHUB_TOKEN, undefined);
  assert.match(tokenless.run, /verify-artifacts\.mjs/);
  assert.match(tokenless.run, /--checksums/);
  assert.doesNotMatch(tokenless.run, /--public-key/, 'the release key built into release-runtime decides');
});

test('shared verification retains independent run provenance and signed artifact verdicts', async () => {
  const workflow = YAML.parse(await readFile(join(repoRoot, '.github', 'workflows', 'release-verify.yml'), 'utf8'));
  const candidate = workflow.jobs.verify_candidate_identity;
  for (const product of ['cli', 'stack', 'server', 'runner', 'ui_web']) {
    const identity = candidate.steps.find(step => step.id === `identity_${product}`);
    assert.ok(identity, `${product} retains its full manifest and build/publication run check`);
    assert.match(identity.run, /verify-release-candidate-identity\.mjs/);
    assert.equal(identity.env.CANDIDATE_BUILD_RUN_ID, '${{ inputs.candidate_build_run_id }}');
    assert.equal(identity.env.PUBLICATION_RUN_ID, product === 'cli'
      ? '${{ inputs.cli_publication_run_id || inputs.publication_run_id }}' : '${{ inputs.publication_run_id }}');
    assert.equal(identity.env[`CANDIDATE_${product.toUpperCase()}_VERSION`], `\${{ inputs.candidate_${product}_version }}`);
    for (const other of ['cli', 'stack', 'server', 'runner', 'ui_web']) {
      assert.equal(identity.env[`VERIFY_${other.toUpperCase()}_RELEASE`], product === other ? `\${{ inputs.verify_${product}_release }}` : 'false');
    }
    assert.match(identity.if, /always\(\)/, 'a failed sibling cannot skip this check');
    assert.equal(identity['continue-on-error'], undefined, 'real provenance failure still fails the workflow');
    const verdict = candidate.outputs[`${product}_verified`];
    const evaluate = (identityResult, artifactResult) => Function('steps', 'needs', `return (${verdict.replace(/^\$\{\{\s*|\s*\}\}$/g, '')});`)({
      [`identity_${product}`]: { outcome: identityResult }, [`verify_${product}`]: { outcome: artifactResult },
    }, { resolve_validation_profile: { outputs: {} } });
    assert.equal(evaluate('success', 'success'), true);
    assert.equal(evaluate('failure', 'success'), false);
    assert.equal(evaluate('success', 'failure'), false);
  }
  assert.match(workflow.jobs.verify.if, /!cancelled\(\)/);
  assert.match(workflow.jobs.product_results.if, /!cancelled\(\)/);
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
        verify_candidate_identity: { result: 'success', outputs: {} },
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
