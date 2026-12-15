import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';

const repoRoot = fileURLToPath(new URL('../../', import.meta.url));

async function loadWorkflow(name) {
  const raw = await readFile(new URL(`../../.github/workflows/${name}`, import.meta.url), 'utf8');
  return { raw, workflow: YAML.parse(raw) };
}

test('CLI builds consume the exact-source launcher and native Linux ARM64 PTY outputs', async () => {
  const { RELEASE_NODES } = await import('../pipeline/release/release-graph.mjs');
  const nodes = Object.fromEntries(RELEASE_NODES.map((node) => [node.id, node]));
  assert.deepEqual(nodes['cli:build-windows-x64'].deps, ['shared:windows-launcher']);
  assert.deepEqual(nodes['cli:build-linux-arm64'].deps, ['cli:linux-arm64-pty']);
  assert.ok(nodes['npm:publish'].deps.includes('shared:windows-launcher'));
  const { workflow } = await loadWorkflow('release.yml');
  assert.equal(workflow.jobs.release_node_linux_arm64['runs-on'], 'ubuntu-24.04-arm');
  assert.equal(workflow.jobs.release_node_windows['runs-on'], 'windows-2022');
});

test('one protected macOS node signs both CLI Darwin leaves before publication', async () => {
  const { RELEASE_NODES } = await import('../pipeline/release/release-graph.mjs');
  const { workflow } = await loadWorkflow('release.yml');
  const sign = RELEASE_NODES.find(({ id }) => id === 'cli:sign-darwin');
  assert.deepEqual(new Set(sign.deps), new Set(['cli:build-darwin-arm64', 'cli:build-darwin-x64']));
  assert.ok(RELEASE_NODES.find(({ id }) => id === 'cli:publish').deps.includes(sign.id));
  const darwin = workflow.jobs.release_node_darwin;
  assert.equal(darwin['runs-on'], 'macos-15');
  assert.equal(darwin.environment, 'release-shared');
  assert.equal(darwin.strategy, undefined);
  assert.deepEqual(darwin.needs, ['admit_release_node']);
  assert.ok(darwin.steps.some((step) => step.uses === './.github/actions/setup-apple-codesigning'));
});

test('fresh Darwin finalizers prepare isolated trusted tooling before extraction', async () => {
  for (const name of ['publish-server-runtime.yml']) {
    const { workflow } = await loadWorkflow(name);
    const steps = workflow.jobs.finalize_darwin.steps;
    const install = steps.findIndex(step => step.uses === './.github/actions/install-signing-dependencies');
    assert.ok(install >= 0);
    assert.ok(steps.findIndex(step => String(step.run || '').includes('release-sign-darwin')) > install);
  }
});

for (const product of [
  {
    id: 'server',
    workflow: 'publish-server-runtime.yml',
    publishNeeds: ['trusted_ref_guard', 'prepare', 'build_candidate', 'finalize_darwin'],
  },
]) {
  test(`${product.id} publisher replaces both Darwin leaves with native Developer-ID signed and notarized archives before publication`, async () => {
    const { raw, workflow } = await loadWorkflow(product.workflow);
    const jobs = workflow.jobs;
    const darwin = jobs.finalize_darwin;
    const publish = jobs.finalize_publish;

    assert.ok(darwin, `${product.id} must have one Darwin finalization matrix`);
    assert.equal(darwin['runs-on'], 'macos-15');
    assert.equal(darwin.strategy, undefined);
    assert.equal(darwin.environment, 'release-shared');
    const source = JSON.stringify(darwin);
    assert.match(source, /\.\/\.github\/actions\/setup-apple-codesigning/);
    assert.match(source, /Checkout trusted workflow control bytes/);
    assert.match(source, /job\.workflow_sha/);
    assert.doesNotMatch(source, /Checkout exact source/);
    const controlCheckout = darwin.steps.find(
      (step) => step.name === 'Checkout trusted workflow control bytes',
    );
    assert.equal(controlCheckout?.with?.ref, '${{ job.workflow_sha }}');
    assert.equal(controlCheckout?.with?.path, undefined);
    assert.ok(darwin.steps.some(step => step.uses === './.github/actions/install-signing-dependencies'));
    assert.match(source, /APPLE_API_KEY_ID/);
    assert.match(source, /APPLE_API_ISSUER_ID/);
    assert.match(source, /APPLE_API_PRIVATE_KEY/);
    const steps = darwin.steps.filter(step => step.run?.includes('release-sign-darwin'));
    assert.equal(steps.length, product.id === 'server' ? 1 : 2);
    for (const step of steps) {
      assert.match(step.run, new RegExp(`run\\.mjs release-sign-darwin --product ${product.id}\\b`));
      assert.match(step.run, /--secrets-source env/);
    }
    assert.doesNotMatch(source, /notarize-standalone-binary|\bcodesign\s|\bnotarytool\s|node-archive\.mjs/);
    assert.match(source, /actions\/upload-artifact/);

    assert.deepEqual(publish.needs, product.publishNeeds);
    const publishSource = JSON.stringify(publish);
    assert.match(publishSource, /actions\/download-artifact/);
    assert.match(publishSource, /--prepared-artifacts/);
    assert.match(publishSource, new RegExp(`darwin-arm64\\.${product.id}\\.json`));
    assert.match(publishSource, new RegExp(`darwin-x64\\.${product.id}\\.json`));
    assert.doesNotMatch(
      publishSource,
      /--finalized-artifacts/,
      'publisher must generate the checksum and minisign envelope only after signed Darwin leaves are overlaid',
    );
    assert.match(raw, /setup-apple-codesigning/);
  });
}

test('standalone publishers pass all workflow and malicious free-form payloads through env boundaries', async () => {
  for (const workflowName of [
    'publish-server-runtime.yml',
  ]) {
    const { workflow } = await loadWorkflow(workflowName);
    const releaseMessageSteps = [];
    const sourceRefSteps = [];
    for (const [jobName, job] of Object.entries(workflow.jobs)) {
      for (const step of job.steps ?? []) {
        if (!step.run) continue;
        assert.doesNotMatch(
          String(step.run),
          /\$\{\{/,
          `${workflowName}/${jobName}/${step.name ?? '<unnamed>'} must pass workflow data through env instead of shell interpolation`,
        );
        if (String(step.run).includes('--release-message')) releaseMessageSteps.push(step);
        if (String(step.run).includes('--source-ref')) sourceRefSteps.push(step);
      }
    }
    assert.ok(releaseMessageSteps.length > 0);
    for (const step of releaseMessageSteps) {
      assert.equal(step.env?.RELEASE_MESSAGE, '${{ inputs.release_message }}');
      assert.match(String(step.run), /--release-message(?:=|\s+)"\$RELEASE_MESSAGE"/);
    }
    assert.ok(sourceRefSteps.some((step) => step.env?.SOURCE_REF), `${workflowName} must bind source_ref through env`);
  }
});

test('Apple certificate import and identity resolution have one reusable workflow owner', async () => {
  const action = await readFile(
    new URL('../../.github/actions/setup-apple-codesigning/action.yml', import.meta.url),
    'utf8',
  );
  assert.match(action, /security create-keychain/);
  assert.match(action, /security import/);
  assert.match(action, /Developer ID Application/);
  assert.match(action, /security find-identity -v -p codesigning "\$\{keychain_path\}"/);
  assert.match(action, /\^\[0-9A-Fa-f\]\{40\}\$/);
  assert.ok(
    action.indexOf('echo "keychain_path=${keychain_path}"') < action.indexOf('security import'),
    'cleanup paths must be published before certificate import can fail',
  );
  assert.ok(
    action.indexOf('echo "certificate_path=${cert_path}"') < action.indexOf('security import'),
    'certificate cleanup path must be published before certificate import can fail',
  );
  for (const [workflowName, actionPath] of [
    ['build-tauri.yml', './.github/actions/setup-apple-codesigning'],
    ['release.yml', './.github/actions/setup-apple-codesigning'],
    ['publish-server-runtime.yml', './.github/actions/setup-apple-codesigning'],
  ]) {
    const workflow = await readFile(
      new URL(`../../.github/workflows/${workflowName}`, import.meta.url),
      'utf8',
    );
    assert.match(workflow, new RegExp(actionPath.replaceAll('/', '\\/').replaceAll('.', '\\.')));
    assert.doesNotMatch(workflow, /security import "\$\{cert_path\}"/);
  }
  assert.ok(repoRoot.endsWith('/'));
});
