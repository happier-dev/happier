import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';
import { evaluate } from './releaseConditionsTestkit.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..');

async function loadWorkflow(name) {
  return readFile(join(repoRoot, '.github', 'workflows', name), 'utf8');
}

async function loadFile(rel) {
  return readFile(join(repoRoot, rel), 'utf8');
}

async function loadCanonicalUiInstallScope() {
  const easJson = JSON.parse(await loadFile('apps/ui/eas.json'));
  return String(easJson?.build?.base?.env?.HAPPIER_INSTALL_SCOPE ?? '');
}

test('desktop finalized recovery restores digest-bound assets without entering signing and preserves canonical verification', async () => {
  const { on, jobs } = YAML.parse(await loadWorkflow('build-tauri.yml'));
  for (const name of ['resume_desktop_artifacts', 'resume_desktop_finalized_artifacts', 'resume_desktop_run_number', 'resume_source_sha']) {
    assert.equal(on.workflow_call.inputs[name]?.type, 'string');
    assert.equal(on.workflow_dispatch.inputs[name], undefined, 'manual recovery still uses canonical origin admission');
  }
  const planner = jobs.resolve_source.steps.find((step) => step.id === 'plan');
  assert.match(planner.env.RESUME_FINALIZED_ARTIFACTS, /inputs\.resume_desktop_finalized_artifacts/);
  assert.match(planner.run, /--resume-finalized-artifacts-json "\$RESUME_FINALIZED_ARTIFACTS"/);
  assert.match(jobs.finalize.if, /finalize_needed == 'true'/);
  const reused = jobs.reuse_finalized;
  assert.equal(reused['timeout-minutes'], 45, 'restoration retains the released desktop artifact-consumer lifecycle budget');
  assert.match(reused.if, /reuse_needed == 'true'/);
  assert.equal(reused.environment, undefined);
  assert.deepEqual(reused.permissions, { contents: 'read', actions: 'read' });
  assert.doesNotMatch(JSON.stringify(reused), /secrets\.|tauri-sign|notarize/);
  assert.equal(reused.strategy.matrix, '${{ fromJSON(needs.resolve_source.outputs.reuse_matrix) }}');
  const checkout = reused.steps.find((step) => String(step.uses ?? '').startsWith('actions/checkout@'));
  assert.equal(checkout.with.ref, '${{ job.workflow_sha }}');
  assert.equal(checkout.with.repository, '${{ job.workflow_repository }}');
  const download = reused.steps.find((step) => /--mode download/.test(step.run ?? ''));
  assert.equal(download.env.ARTIFACT_ID, '${{ matrix.artifact_id }}');
  assert.equal(download.env.ARTIFACT_DIGEST, '${{ matrix.artifact_digest }}');
  assert.match(download.run, /--artifact-digest "\$ARTIFACT_DIGEST"/);
  assert.match(download.run, /unzip.*"\$ARCHIVE_PATH".*"\$ARTIFACT_DIR"/);
  const uploaded = reused.steps.find((step) => String(step.uses ?? '').startsWith('actions/upload-artifact@'));
  assert.equal(uploaded.with.name, jobs.finalize.steps.find((step) => String(step.uses ?? '').startsWith('actions/upload-artifact@')).with.name);
  assert.ok(jobs.prepare_assets.needs.includes('reuse_finalized'));
  const admitsPrepare = (finalizeNeeded, finalizeResult, reuseNeeded, reuseResult) => Function('needs', 'cancelled', 'inputs',
    `return ${jobs.prepare_assets.if.slice(3, -2)}`)({
      resolve_source: { result: 'success', outputs: { finalize_needed: finalizeNeeded, reuse_needed: reuseNeeded } },
      finalize: { result: finalizeResult }, reuse_finalized: { result: reuseResult },
    }, () => false, { preparation_only: false, publication_only: false });
  assert.equal(admitsPrepare('true', 'success', 'false', 'skipped'), true);
  assert.equal(admitsPrepare('false', 'skipped', 'true', 'success'), true);
  assert.equal(admitsPrepare('true', 'success', 'true', 'success'), true);
  for (const failed of ['failure', 'cancelled', 'skipped']) {
    assert.equal(admitsPrepare('true', failed, 'true', 'success'), false);
    assert.equal(admitsPrepare('true', 'success', 'true', failed), false);
  }
  const generate = jobs.prepare_assets.steps.find((step) => step.name === 'Generate latest.json');
  assert.equal(generate.env.GITHUB_RUN_NUMBER, '${{ needs.resolve_source.outputs.release_run_number }}');
  const verify = jobs.prepare_assets.steps.findIndex((step) => /verify-updater-manifest\.mjs/.test(step.run ?? ''));
  const publishUpload = jobs.prepare_assets.steps.findIndex((step) => String(step.uses ?? '').startsWith('actions/upload-artifact@'));
  assert.ok(verify >= 0 && verify < publishUpload);
});

test('desktop publication survives intentionally skipped resume/build ancestors but requires successful inputs', async () => {
  const { jobs } = YAML.parse(await loadWorkflow('build-tauri.yml'));
  // GitHub applies implicit success() across the dependency chain, including skipped
  // optional resume/build jobs. Each downstream gate must override that default
  // without allowing failed finalization or asset preparation to publish.
  for (const [jobId, requiredSuccess] of [
    ['prepare_web', ['resolve_source']],
    ['build', ['prepare_web']],
    ['finalize', ['resolve_source']],
    ['prepare_assets', ['resolve_source', 'finalize']],
    ['publish_rolling', ['resolve_source', 'prepare_assets']],
    ['publish_stable_release', ['resolve_source', 'prepare_assets']],
    ['promote_stable_feed', ['resolve_source']],
  ]) {
    const condition = String(jobs[jobId].if ?? '');
    assert.match(condition, /!cancelled\(\)/, `${jobId} must tolerate skipped ancestors without running after cancellation`);
    for (const prerequisite of requiredSuccess) {
      assert.ok(condition.includes(`needs.${prerequisite}.result == 'success'`), `${jobId} requires ${prerequisite}`);
    }
  }
});

test('desktop rolling channels share one publisher while preserving exact publication contracts', async () => {
  const { jobs } = YAML.parse(await loadWorkflow('build-tauri.yml'));
  const publishers = Object.values(jobs).filter(job => job.uses === './.github/workflows/publish-ui-release.yml' && job.with.rolling_tag);
  assert.equal(publishers.length, 1, 'rolling channel variants must not multiply the expanded release tree');
  const publish = publishers[0];
  const needs = { resolve_source: { result: 'success', outputs: { release_notes_github_markdown: 'approved notes' } },
    prepare_assets: { result: 'success', outputs: { target_sha: 'a'.repeat(40) } } };
  const render = (value, inputs) => typeof value === 'string'
    ? value.replace(/\$\{\{([\s\S]*?)\}\}/g, (_, expr) => evaluate(expr, inputs, needs)) : value;
  for (const [environment, title] of [['dev', 'Dev'], ['alpha', 'Alpha']]) {
    const inputs = { environment, publish_release: true, preparation_only: false };
    assert.equal(evaluate(publish.if, inputs, needs), true);
    assert.deepEqual(Object.fromEntries(Object.entries(publish.with).map(([key, value]) => [key, render(value, inputs)])), {
      tag: `ui-desktop-${environment}`, title: `Happier UI Desktop ${title}`, target_sha: 'a'.repeat(40),
      prerelease: true, rolling_tag: true, generate_notes: false, notes: 'approved notes',
      assets_artifact: `ui-desktop-assets-${environment}`, assets_artifact_path: 'dist/ui-desktop-assets',
      assets_dir: `dist/ui-desktop-assets/ui-desktop-${environment}`, clobber: true,
    });
    for (const overrides of [{ preparation_only: true }, { publish_release: false }]) {
      assert.equal(evaluate(publish.if, { ...inputs, ...overrides }, needs), false);
    }
    for (const id of ['resolve_source', 'prepare_assets']) {
      for (const result of ['failure', 'skipped', 'cancelled']) {
        assert.equal(evaluate(publish.if, inputs, { ...needs, [id]: { result } }), false);
      }
    }
  }
  for (const environment of ['production', 'preview', 'publicdev', '']) {
    assert.equal(evaluate(publish.if, { environment, publish_release: true }, needs), false);
  }
  assert.deepEqual(publish.needs, ['prepare_assets', 'resolve_source']);
  assert.equal(publish.secrets, 'inherit');
});

test('build-tauri keeps the public manual workflow surface on dev while retaining internal dev release tags', async () => {
  const raw = await loadWorkflow('build-tauri.yml');

  const { on } = YAML.parse(raw);
  assert.deepEqual(on.workflow_dispatch.inputs.environment.options, ['dev', 'alpha', 'production'], 'retired Preview has no desktop publication path');
  assert.equal(on.workflow_dispatch.inputs.environment.default, 'dev');
  assert.doesNotMatch(raw, /Environment — Controls config \(preview\|publicdev\|alpha\|production\)/);
  assert.doesNotMatch(raw, /^\s+- publicdev$/m);

  assert.match(raw, /publish_rolling:/);
  assert.doesNotMatch(raw, /publish_publicdev:/);
  assert.doesNotMatch(raw, /inputs\.environment\s*==\s*'publicdev'/);
});

test('build-tauri enables Expo Router web modal support for desktop UI builds', async () => {
  const raw = await loadWorkflow('build-tauri.yml');

  assert.match(raw, /EXPO_UNSTABLE_WEB_MODAL:\s*"1"/);
});

test('build-tauri latest.json generator uses ui-desktop-* release tags and publish assets are namespaced', async () => {
  const raw = await loadWorkflow('build-tauri.yml');
  const expectedScope = await loadCanonicalUiInstallScope();

  assert.match(raw, /node scripts\/pipeline\/run\.mjs tauri-prepare-assets/);
  const scopeMatches = [...raw.matchAll(/HAPPIER_INSTALL_SCOPE:\s*"([^"]+)"/g)];
  assert.ok(scopeMatches.length > 0, 'build-tauri.yml should define HAPPIER_INSTALL_SCOPE');
  for (const [, scope = ''] of scopeMatches) {
    assert.equal(scope, expectedScope);
  }

  const script = await loadFile('scripts/pipeline/tauri/prepare-publish-assets.mjs');
  assert.match(script, /ui-desktop-v\$\{uiVersion\}/);

  assert.match(script, /dist\/tauri\/publish/);
  assert.match(script, /ui-desktop-v/);
  assert.match(script, /createSignedReleaseAssetEnvelope/);

  assert.doesNotMatch(raw, /dist\/tauri\/publish\/ui-preview\b/);
  assert.doesNotMatch(raw, /dist\/tauri\/publish\/ui-v\b/);
  assert.doesNotMatch(raw, /dist\/tauri\/publish\/ui-stable\b/);

  assert.match(raw, /assets_dir:\s*dist\/ui-desktop-assets\/ui-desktop-v/);
  assert.doesNotMatch(raw, /assets_dir:\s*dist\/ui-desktop-assets\/ui-desktop-stable/);
});

test('build-tauri publishes the immutable production desktop envelope before the staged stable projection', async () => {
  const raw = await loadWorkflow('build-tauri.yml');

  assert.match(
    raw,
    /publish_stable_release:\n(?:.*\n){0,18}\s+rolling_tag:\s*false\b/,
  );
  assert.match(raw, /publish_stable_release:\n(?:.*\n){0,24}\s+clobber:\s*false\b/);
  assert.match(raw, /promote_stable_feed:/);
  assert.match(raw, /node --conditions=happier-source --import \.\/packages\/cli-common\/registerSourceRuntime\.mjs scripts\/pipeline\/github\/promote-rolling-release\.mjs/);
  assert.match(raw, /SOURCE_TAG:\s*ui-desktop-v\$\{\{[^\n]+\}\}/);
  assert.match(raw, /--source-tag\s+"\$SOURCE_TAG"/);
  assert.match(raw, /--rolling-tag\s+ui-desktop-stable\b/);
  assert.doesNotMatch(raw, /publish_stable_feed:/);
});

test('build-tauri uses approved candidate notes instead of generated GitHub notes', async () => {
  const raw = await loadWorkflow('build-tauri.yml');

  assert.match(raw, /release_message:/);
  assert.match(raw, /release_notes_github_markdown/);
  assert.match(raw, /publish_rolling:[\s\S]*?needs:\s*\[prepare_assets,\s*resolve_source\]/);
  assert.match(raw, /publish_stable_release:[\s\S]*?generate_notes:\s*false/);
  assert.match(raw, /publish_stable_release:[\s\S]*?notes:\s*\$\{\{\s*needs\.resolve_source\.outputs\.release_notes_github_markdown\s*\}\}/);
  assert.match(raw, /release_notes_github_markdown<<\$\{delimiter\}\\n\$\{value\}\\n\$\{delimiter\}\\n/);
  assert.match(raw, /promote-rolling-release\.mjs[\s\S]*?RELEASE_MESSAGE/);
});

test('build-tauri can reproject an exact immutable production version without running a new build', async () => {
  const raw = await loadWorkflow('build-tauri.yml');

  assert.match(raw, /retry_version:/);
  assert.match(raw, /RETRY_VERSION:\s*\$\{\{\s*inputs\.retry_version\s*\}\}/);
  assert.match(raw, /needs\.resolve_source\.outputs\.retry_version/);
  const { jobs } = YAML.parse(raw);
  assert.ok(jobs.prepare_web.if.includes("needs.resolve_source.outputs.retry_version == ''"));
  assert.ok(jobs.prepare_web.if.includes("needs.resolve_source.outputs.build_needed == 'true'"));
  assert.match(raw, /SOURCE_TAG:\s*ui-desktop-v\$\{\{\s*needs\.resolve_source\.outputs\.retry_version/);
  assert.doesNotMatch(raw, /retry_version must match apps\/ui\/package\.json version/);
  assert.match(raw, /retry_version must match exact immutable candidate apps\/ui version/);
  assert.match(raw, /inputs\.retry_version != ''[\s\S]*?ui-desktop-v/);
});

test('build-tauri automatically reuses an existing exact-source immutable production release', async () => {
  const raw = await loadWorkflow('build-tauri.yml');

  assert.match(raw, /PUBLISH_RELEASE:\s*\$\{\{\s*inputs\.publish_release\s*\}\}/);
  assert.match(raw, /GH_TOKEN:\s*\$\{\{\s*github\.token\s*\}\}/);
  assert.match(raw, /git ls-remote origin "refs\/tags\/\$tag"/);
  assert.match(raw, /tag_sha.*source_sha|source_sha.*tag_sha/s);
  assert.match(raw, /gh release view "\$tag"/);
  assert.match(raw, /retry_version="\$ui_version"/);
});

test('desktop preparation overlaps candidate verification and publication consumes its completed assets', async () => {
  const channel = YAML.parse(await loadWorkflow('release-channel.yml'));
  const promoter = YAML.parse(await loadWorkflow('promote-ui.yml'));
  const desktop = YAML.parse(await loadWorkflow('build-tauri.yml'));
  assert.equal(channel.on.workflow_call.inputs.shared_desktop_prepared.type, 'boolean');
  const prepare = channel.jobs.prepare_ui;
  assert.ok(!prepare.needs.includes('verify_candidates'), 'signing/setup must overlap candidate verification');
  assert.equal(prepare.with.preparation_only, true);
  assert.match(prepare.with.desktop_mode, /inputs\.shared_desktop_prepared/);
  const finalize = channel.jobs.finalize_ui;
  assert.ok(!finalize.needs.includes('verify_candidates'));
  assert.ok(finalize.needs.includes('publish_cli_binaries'));
  assert.ok(finalize.needs.includes('prepare_ui'));
  assert.equal(finalize.with.use_prepared, true);
  assert.equal(finalize.with.publish_release, false);
  const deploy = channel.jobs.deploy_ui;
  assert.ok(deploy.needs.includes('prepare_ui'));
  assert.ok(deploy.needs.includes('finalize_ui'));
  assert.ok(deploy.needs.includes('verify_candidates'));
  assert.match(deploy.if, /needs\.prepare_ui\.result == 'success'/);
  assert.match(deploy.if, /needs\.verify_candidates\.result == 'success'/);
  assert.equal(deploy.with.publication_only, "${{ needs.finalize_ui.result == 'success' }}");
  const channelNeeds = {
    plan: { result: 'success', outputs: { deploy_ui_desktop_mode: 'production', publish_cli_binaries_needed: 'true' } },
    trusted_decisions: { result: 'success', outputs: { deploy_ui_requested: 'true' } },
    prepare_ui: { result: 'success' }, finalize_ui: { result: 'success' },
    publish_cli_binaries: { result: 'success' }, verify_candidates: { result: 'success', outputs: {} },
  };
  const admitsChannelPhase = (job, needs = channelNeeds, cancelled = false) => Function('needs', 'inputs', 'cancelled', 'always',
    `return ${job.if.slice(3, -2)}`)(needs, { dry_run: false }, () => cancelled, () => true);
  assert.equal(admitsChannelPhase(finalize), true);
  assert.equal(admitsChannelPhase(deploy), true);
  for (const result of ['failure', 'cancelled', 'skipped']) {
    assert.equal(admitsChannelPhase(finalize, { ...channelNeeds, prepare_ui: { result } }), false);
    assert.equal(admitsChannelPhase(finalize, { ...channelNeeds, publish_cli_binaries: { result } }), false);
    assert.equal(admitsChannelPhase(deploy, { ...channelNeeds, finalize_ui: { result } }), false);
  }
  for (const result of ['failure', 'cancelled']) {
    assert.equal(admitsChannelPhase(deploy, { ...channelNeeds, verify_candidates: { result, outputs: {} } }), false);
    assert.equal(admitsChannelPhase(deploy, { ...channelNeeds, prepare_ui: { result } }), false);
  }
  assert.equal(admitsChannelPhase(finalize, channelNeeds, true), false);
  assert.equal(admitsChannelPhase(deploy, {
    ...channelNeeds, plan: { result: 'success', outputs: { deploy_ui_desktop_mode: 'none' } },
    prepare_ui: { result: 'skipped' }, finalize_ui: { result: 'skipped' },
    verify_candidates: { result: 'skipped', outputs: {} },
  }), true, 'web-only deployments do not require a desktop phase');
  assert.equal(promoter.jobs.desktop.with.preparation_only, '${{ inputs.preparation_only }}');
  assert.equal(promoter.jobs.desktop.with.publication_only, '${{ inputs.publication_only }}');
  const source = desktop.jobs.resolve_source.steps.find((step) => step.id === 'resolve');
  assert.equal(source.env.PREPARATION_ONLY, '${{ inputs.preparation_only }}');
  assert.equal(source.env.USE_PREPARED, '${{ inputs.use_prepared }}');

  for (const id of ['publish_hosted', 'promote', 'mobile_native', 'mobile_apk_release']) {
    if (promoter.jobs[id]) assert.match(promoter.jobs[id].if, /!inputs\.preparation_only/);
  }
  assert.ok(desktop.jobs.build.needs.includes('prepare_web'));
  assert.match(desktop.jobs.build.if, /needs\.prepare_web\.result == 'success'/);
  for (const id of ['prepare_web', 'finalize', 'reuse_finalized', 'desktop_setup']) {
    assert.match(desktop.jobs[id].if, /!inputs\.publication_only/, `${id} must not repeat during publication`);
  }
  const assets = desktop.jobs.prepare_assets;
  assert.match(assets.if, /inputs\.publication_only/);
  for (const step of assets.steps) assert.match(step.if, /!inputs\.publication_only/);
  const stable = desktop.jobs.publish_stable_release;
  assert.ok(stable.needs.includes('desktop_setup'));
  assert.match(stable.if, /needs\.desktop_setup\.result == 'success'/);
  const admit = (publicationOnly, setupResult, assetsResult = 'success') => Function('needs', 'inputs', 'cancelled',
    `return ${stable.if.slice(3, -2)}`)({
      resolve_source: { result: 'success', outputs: { retry_version: '' } },
      prepare_assets: { result: assetsResult }, desktop_setup: { result: setupResult },
    }, { preparation_only: false, publication_only: publicationOnly, publish_release: true, environment: 'production' }, () => false);
  assert.equal(admit(false, 'success'), true);
  assert.equal(admit(false, 'failure'), false);
  assert.equal(admit(true, 'skipped'), true);
  assert.equal(admit(true, 'skipped', 'failure'), false);
});
