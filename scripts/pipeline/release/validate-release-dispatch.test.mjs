import test from 'node:test';
import assert from 'node:assert/strict';

import { publishablePlugins } from './component-registry.mjs';
import { validateReleaseDispatch, validateReleaseEntryInputs } from './validate-release-dispatch.mjs';

const sha = 'a'.repeat(40);

test('manual environment=dev admits CI and resume intent while rejecting standard release overrides', () => {
  const inputs = { environment: 'dev', ci_run_id: '123', resume_run_id: '456',
    validation_profile: 'integrated', ui_expo_action: 'none', desktop_mode: 'none',
    public_sdk_release_approval: '{}', dry_run: false, approve_public_sdk_release: false };
  assert.doesNotThrow(() => validateReleaseEntryInputs(inputs));
  assert.doesNotThrow(() => validateReleaseEntryInputs({ ...inputs, validation_profile: 'auto' }));
  assert.doesNotThrow(() => validateReleaseEntryInputs({ environment: 'dev' }));
  for (const extra of [{ validation_profile: 'stable' }, { waive_ci: true }, { dry_run: true },
    { deploy_targets: 'cli' }, { source_ref: sha }, { channel: 'dev' }, { authorized_promotion_source_sha: sha }, { hmaint_operation_id: 'rel_abcdefgh' },
    { public_sdk_release_approval: '{"sdk":{"authReadiness":"ready"}}' },
    { public_sdk_release_approval: '{"pluginSdk":{}}' }, { approve_public_sdk_release: true }]) {
    assert.throws(() => validateReleaseEntryInputs({ ...inputs, ...extra }), /Manual dev does not accept/u);
  }
  for (const extra of [{ ci_run_id: '0' }, { resume_run_id: '-1' }]) {
    assert.throws(() => validateReleaseEntryInputs({ ...inputs, ...extra }), /Dev (ci_run_id|resume_run_id)/u);
  }
});

test('standard entry admission retains conductor identity and refuses dev-only source selectors', () => {
  const inputs = { environment: 'production', hmaint_operation_id: 'rel_abcdefgh', hmaint_attempt_id: 'attempt_1' };
  assert.doesNotThrow(() => validateReleaseEntryInputs(inputs));
  for (const extra of [{ hmaint_operation_id: '' }, { hmaint_attempt_id: '' }]) {
    assert.throws(() => validateReleaseEntryInputs({ ...inputs, ...extra }), /hmaint/u);
  }

});

function valid(overrides = {}) {
  return {
    authorizedPromotionSourceSha: sha,
    candidateRunId: '',
    candidateVersion: '',
    candidateSourceSha: '',
    resumeRunId: '',
    operationId: 'rel_abcdefgh',
    attemptId: 'attempt_1',
    releaseNotesId: '2026.08.11-preview',
    bump: 'none',
    confirm: 'release dev to main',
    deployTargets: 'ui,server,cli',
    environment: 'production',
    dryRun: false,
    eventName: 'workflow_dispatch',
    refName: 'dev',
    waiveCi: false,
    includeValidationSuites: '',
    waiveValidationSuites: '',
    overrideReason: '',
    publicSdkReleaseApproval: '{}',
    ...overrides,
  };
}

test('validates a materialized stable release and resolves planning facts', () => {
  assert.deepEqual(validateReleaseDispatch(valid()), {
    mode: 'promote_main_from_dev_fast_forward',
    sourceRef: 'v0.3',
    baseRef: 'main',
    compareLabel: 'main..v0.3',
    deployTargets: ['ui', 'server', 'cli'],
    overrides: { waiveCi: false, includeValidationSuiteIds: [], waiveValidationSuiteIds: [], reason: '' },
    publicSdkReleaseApproval: {
      pluginSdk: { ready: false, apiClassification: 'unreviewed', migrationNotes: 'not_required' },
      sdk: { authReadiness: 'not_ready', authWaiver: '', apiClassification: 'unreviewed', migrationNotes: 'not_required' },
    },
  });
});

test('dispatch admission accepts an independently selected publishable plugin', { skip: publishablePlugins.length === 0 && 'checkout has no opted-in plugins' }, () => {
  const target = `plugin:${publishablePlugins[0].id}`;
  assert.deepEqual(validateReleaseDispatch(valid({ deployTargets: target })).deployTargets, [target]);
});

test('normalizes the grouped public SDK approval with fail-closed structured input validation', () => {
  const result = validateReleaseDispatch(valid({
    publicSdkReleaseApproval: JSON.stringify({
      pluginSdk: { ready: true, apiClassification: 'compatible', migrationNotes: 'not_required' },
      sdk: { authReadiness: 'waived', authWaiver: 'preview-auth-review', apiClassification: 'breaking', migrationNotes: '2026.08.11-preview' },
    }),
  }));
  assert.deepEqual(result.publicSdkReleaseApproval, {
    pluginSdk: { ready: true, apiClassification: 'compatible', migrationNotes: 'not_required' },
    sdk: { authReadiness: 'waived', authWaiver: 'preview-auth-review', apiClassification: 'breaking', migrationNotes: '2026.08.11-preview' },
  });

  for (const publicSdkReleaseApproval of [
    '{',
    '[]',
    '{"pluginSdk":{"ready":"true"}}',
    '{"pluginSdk":{"unknown":true}}',
    '{"sdk":{"authReadiness":"maybe"}}',
    '{"extra":true}',
  ]) {
    assert.throws(
      () => validateReleaseDispatch(valid({ publicSdkReleaseApproval })),
      /public_sdk_release_approval/u,
    );
  }
});

test('grouped release approval carries exact plugin versions without weakening strict SDK fields', () => {
  const result = validateReleaseDispatch(valid({ publicSdkReleaseApproval: JSON.stringify({ pluginVersions: { asciinema: '0.3.1' } }) }));
  assert.deepEqual(result.publicSdkReleaseApproval.pluginVersions, { asciinema: '0.3.1' });
  for (const pluginVersions of [[], null, { asciinema: 31 }]) {
    assert.throws(() => validateReleaseDispatch(valid({ publicSdkReleaseApproval: JSON.stringify({ pluginVersions }) })), /plugin_versions/u);
  }
});

test('accepts only explicit reasoned maintainer overrides and keeps them distinct from passing evidence', () => {
  const result = validateReleaseDispatch(valid({
    waiveCi: true,
    includeValidationSuites: 'installers-smoke',
    waiveValidationSuites: 'docker-release-assets,session-continuity',
    overrideReason: 'Maintainer accepted the bounded release risk for this exact candidate.',
  }));
  assert.deepEqual(result.overrides, {
    waiveCi: true,
    includeValidationSuiteIds: ['installers-smoke'],
    waiveValidationSuiteIds: ['docker-release-assets', 'session-continuity'],
    reason: 'Maintainer accepted the bounded release risk for this exact candidate.',
  });
  assert.throws(() => validateReleaseDispatch(valid({ waiveCi: true })), /override_reason is required/);
  assert.throws(() => validateReleaseDispatch(valid({ waiveValidationSuites: 'docker-release-assets' })), /override_reason is required/);
});

test('rejects unknown and identity-critical suite waivers before release mutation', () => {
  assert.throws(() => validateReleaseDispatch(valid({
    waiveValidationSuites: 'unknown-suite',
    overrideReason: 'Maintainer accepted the bounded release risk.',
  })), /Unknown release validation suite/);
  assert.throws(() => validateReleaseDispatch(valid({
    waiveValidationSuites: 'artifact-verify',
    overrideReason: 'Maintainer accepted the bounded release risk.',
  })), /cannot be waived/);
});

test('validates production from preview without a release-time bump decision', () => {
  const production = validateReleaseDispatch(valid({
    environment: 'production',
    confirm: 'release preview to main',
    refName: 'preview',
  }));
  assert.equal(production.sourceRef, 'preview');
  assert.equal(production.baseRef, 'main');
});

test('rejects partial candidate identity, resume conflicts, and untrusted dispatch refs', () => {
  assert.throws(() => validateReleaseDispatch(valid({ candidateRunId: '42' })), /requires run ID, version, and source SHA together/);
  assert.throws(() => validateReleaseDispatch(valid({
    candidateRunId: '42', candidateVersion: '1.2.3', candidateSourceSha: sha, resumeRunId: '77',
  })), /cannot combine/);
  assert.throws(() => validateReleaseDispatch(valid({ refName: 'feature/release' })), /untrusted ref/);
});

test('v0.3 control admits the named source while historical dev confirmation wording remains supported', () => {
  assert.equal(validateReleaseDispatch(valid({ refName: 'v0.3' })).sourceRef, 'v0.3');
  assert.equal(validateReleaseDispatch(valid({ refName: 'v0.3', environment: 'production', confirm: 'reset main from preview' })).sourceRef, 'preview');
});


test('hotfix dispatch consumes the stable analysis base through the canonical release workflow', () => {
  const result = validateReleaseDispatch(valid({ validationProfile: 'hotfix', hotfixBaseRef: 'server-v0.3.0' }));
  assert.equal(result.baseRef, 'server-v0.3.0');
  assert.throws(() => validateReleaseDispatch(valid({ validationProfile: 'hotfix', hotfixBaseRef: 'server-v0.3.0-alpha.1' })), /immutable stable/);
});


test('hotfix pins its prepared candidate independently of the unreleased development branch', () => {
  const input = valid({ validationProfile: 'hotfix', hotfixBaseRef: 'server-v0.2.0' });
  const result = validateReleaseDispatch(input);
  assert.equal(result.sourceRef, sha);
  assert.equal(result.sourceBranch, 'v0.3');
  assert.throws(() => validateReleaseDispatch({ ...input, authorizedPromotionSourceSha: '', dryRun: true }), /hotfix.*exact.*SHA/i);
});


test('hosted admission exports its effective source and artifact scope to workflow consumers', async () => {
  const { mkdtemp, readFile, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { spawnSync } = await import('node:child_process');
  const root = await mkdtemp(join(tmpdir(), 'hotfix-hosted-output-'));
  try {
    const output = join(root, 'outputs');
    const result = spawnSync(process.execPath, [new URL('./validate-release-dispatch.mjs', import.meta.url).pathname], {
      encoding: 'utf8', env: { ...process.env, GITHUB_OUTPUT: output, RELEASE_DISPATCH_ADMITTED: 'true',
        AUTHORIZED_PROMOTION_SOURCE_SHA: sha, VALIDATION_PROFILE: 'hotfix', HOTFIX_BASE_REF: 'server-v0.2.0',
        PUBLIC_SDK_RELEASE_APPROVAL: '{}', RELEASE_NOTES_ID: 'hotfix-fixture', CONFIRM: 'release dev to main',
        ENVIRONMENT: 'production', DEPLOY_TARGETS: 'server', UI_EXPO_ACTION: 'none', DESKTOP_MODE: 'none',
        PUBLISH_UI_WEB: 'false', GITHUB_EVENT_NAME: 'workflow_call', DRY_RUN: 'false' },
    });
    assert.equal(result.status, 0, result.stderr);
    const outputs = Object.fromEntries((await readFile(output, 'utf8')).trim().split('\n').map(line => {
      const separator = line.indexOf('='); return [line.slice(0, separator), line.slice(separator + 1)];
    }));
    assert.equal(outputs.source_ref, sha);
    assert.equal(outputs.source_branch, 'v0.3');
    assert.equal(outputs.deploy_targets, 'server');
    assert.equal(outputs.ui_expo_action, 'none');
    assert.equal(outputs.desktop_mode, 'none');
    assert.equal(outputs.publish_ui_web, 'false');
  } finally { await rm(root, {recursive: true, force: true}); }
});


test('hosted preflight imports and admits server scope without installed workspace dependencies', async () => {
  const { mkdtemp, writeFile, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { spawnSync } = await import('node:child_process');
  const root = await mkdtemp(join(tmpdir(), 'hotfix-no-dependencies-'));
  try {
    const loader = join(root, 'resolver.mjs');
    await writeFile(loader, `export function resolve(specifier, context, next) {
      if (!/^(node:|file:|\\.|\\/)/u.test(specifier)) throw new Error('Workspace dependencies unavailable: ' + specifier);
      return next(specifier, context);
    }`);
    const result = spawnSync(process.execPath, ['--loader', loader, new URL('./validate-release-dispatch.mjs', import.meta.url).pathname], {
      encoding: 'utf8', env: { ...process.env, GITHUB_OUTPUT: '', RELEASE_DISPATCH_ADMITTED: 'true',
        AUTHORIZED_PROMOTION_SOURCE_SHA: sha, VALIDATION_PROFILE: 'hotfix', HOTFIX_BASE_REF: 'server-v0.2.0',
        RELEASE_NOTES_ID: 'hotfix-fixture', CONFIRM: 'release dev to main', ENVIRONMENT: 'production',
        DEPLOY_TARGETS: 'server', UI_EXPO_ACTION: 'none', DESKTOP_MODE: 'none', PUBLIC_SDK_RELEASE_APPROVAL: '{}',
        GITHUB_EVENT_NAME: 'workflow_call', DRY_RUN: 'false' },
    });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout).deployTargets, ['server']);
  } finally { await rm(root, {recursive: true, force: true}); }
});
