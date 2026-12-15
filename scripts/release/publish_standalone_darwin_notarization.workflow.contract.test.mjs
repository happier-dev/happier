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
  assert.ok(darwin.steps.findIndex(step => step.id === 'admit') < darwin.steps.findIndex(step => step.id === 'apple_id'));
  assert.ok(darwin.steps.some((step) => step.uses === './.github/actions/setup-apple-codesigning'));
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
    ['release.yml', './.github/actions/setup-apple-codesigning'],
    ['release.yml', './.github/actions/setup-apple-codesigning'],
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
