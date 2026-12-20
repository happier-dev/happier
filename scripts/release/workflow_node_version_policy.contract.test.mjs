import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';
import { evaluate } from './releaseConditionsTestkit.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..');
const workflowsDir = join(repoRoot, '.github', 'workflows');
const actionsDir = join(repoRoot, '.github', 'actions');
// Gate consumers reuse the exact Node the gate preparer installed from `.node-version`.
const gateObservedNodeVersion = '${{ needs.gate-prepare.outputs.node_version }}';
// Container images that run repository code in CI or release validation follow the same Node major.
const nodeImageFiles = [
  'Dockerfile',
  'scripts/release/release-assets-e2e/Dockerfile',
  'scripts/release/release-assets-e2e/Dockerfile.remote-host',
  'scripts/release/release-assets-e2e/Dockerfile.remote-host-systemd',
  'scripts/release/release-assets-e2e/compose.dockerhub.yml',
  'dagger/src/index.ts',
  'packages/tests/src/testkit/stress/targets/startFullComposeStressTarget.ts',
];

async function readNodeVersionPin() {
  const raw = await readFile(join(repoRoot, '.node-version'), 'utf8');
  const match = /^(\d+)\.\d+\.\d+\n$/.exec(raw);
  assert.ok(match, '.node-version must hold one exact Node version such as 24.0.0');
  return { version: raw.trim(), major: Number(match[1]) };
}

async function listWorkflowFiles() {
  const workflows = (await readdir(workflowsDir))
    .filter((name) => name.endsWith('.yml'))
    .map((name) => join(workflowsDir, name));
  const actions = [];
  for (const entry of await readdir(actionsDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    for (const name of ['action.yml', 'action.yaml']) {
      try {
        await readFile(join(actionsDir, entry.name, name), 'utf8');
        actions.push(join(actionsDir, entry.name, name));
      } catch {}
    }
  }
  return [...workflows, ...actions];
}

function setupNodeBlocks(raw) {
  const lines = raw.split('\n');
  const blocks = [];
  for (let index = 0; index < lines.length; index += 1) {
    const usesColumn = lines[index].search(/uses:\s*actions\/setup-node@/);
    if (usesColumn < 0) continue;
    const stepIndent = lines[index].trimStart().startsWith('- ') ? lines[index].indexOf('-') : usesColumn - 2;
    const block = [];
    for (let next = index + 1; next < lines.length; next += 1) {
      const line = lines[next];
      if (line.trim() === '') continue;
      const indent = line.length - line.trimStart().length;
      if (indent <= stepIndent) break;
      block.push(line.trim());
    }
    blocks.push({ line: index + 1, block });
  }
  return blocks;
}

test('.node-version is the single exact Node 24+ LTS pin', async () => {
  const { major } = await readNodeVersionPin();
  assert.ok(major >= 24 && major % 2 === 0, '.node-version must pin an even (LTS) Node major of 24 or newer');
});

test('every setup-node step reads .node-version instead of repeating a version', async () => {
  const files = await listWorkflowFiles();
  let setupNodeSteps = 0;
  for (const file of files) {
    const raw = await readFile(file, 'utf8');
    const label = file.slice(repoRoot.length + 1);
    assert.ok(!/^\s*NODE_VERSION:/m.test(raw), `${label} must not define a NODE_VERSION env; use .node-version`);
    for (const { line, block } of setupNodeBlocks(raw)) {
      setupNodeSteps += 1;
      const literal = block.find((entry) => entry.startsWith('node-version:'));
      if (literal) {
        assert.equal(literal, `node-version: ${gateObservedNodeVersion}`, `${label}:${line} must not pin node-version; use node-version-file`);
        continue;
      }
      const fileEntry = block.find((entry) => entry.startsWith('node-version-file:'));
      assert.ok(fileEntry, `${label}:${line} must set node-version-file`);
      const path = fileEntry.slice('node-version-file:'.length).trim();
      const match = /^(?:([\w.-]+)\/)?\.node-version$/.exec(path);
      assert.ok(match, `${label}:${line} must read the repository .node-version (got ${path})`);
      if (match[1]) {
        assert.ok(new RegExp(`\\bpath:\\s*${match[1].replace(/\./g, '\\.')}\\s*$`, 'm').test(raw), `${label}:${line} reads ${path} but checks nothing out at ${match[1]}`);
      }
    }
  }
  assert.ok(setupNodeSteps > 0, 'expected setup-node steps in the workflows');
});

test('CI and release container images use the .node-version major', async () => {
  const { version, major } = await readNodeVersionPin();
  const root = await readFile(join(repoRoot, 'Dockerfile'), 'utf8');
  for (const [imageArg, variant] of [['NODE_ALPINE_IMAGE', 'alpine'], ['NODE_DEBIAN_IMAGE', 'bookworm']]) {
    const image = new RegExp(`^ARG ${imageArg}=node:([0-9.]+)-${variant}@sha256:[a-f0-9]{64}$`, 'm').exec(root);
    assert.equal(image?.[1], version, `Dockerfile must pin its ${variant} base image to Node ${version} by digest`);
  }
  for (const file of nodeImageFiles) {
    const raw = await readFile(join(repoRoot, file), 'utf8');
    for (const [, imageMajor] of raw.matchAll(/\bnode:(\d+)\b/g)) {
      assert.equal(Number(imageMajor), major, `${file} must use node:${major} images`);
    }
  }
});

// 0.3-only jobs with no 0.2 counterpart bound and no measured duration yet; GitHub's 360-minute default applies.
// Bound each from a measured run before removing it here.
const UNMEASURED_RUNNER_JOBS = new Set([
  // SDK compilation has no measured containing deadline; retain GitHub's platform bound.
  'build-webkit-sdk.yml/build',
  'build-ui-mobile-local.yml/resolve_existing_apk',
  'performance-release.yml/performance',
  'performance.yml/performance',
  'promote-server.yml/promote',
  // These graph coordinators await native/signing placements under GitHub's job deadline.
  'release-channel.yml/publish_cli_binaries',
  'release-channel.yml/promote_cli_binaries',
  'nightly-alpha.yml/candidates',
  'nightly-alpha.yml/finalize',
  'release.yml/cli_node_build_native',
  'release.yml/cli_node_attest_native',
  'release.yml/cli_node_admit_publication',
  'release.yml/cli_node_publish_or_promote',
  'release.yml/cli_node_verify',
  'publish-server-runtime.yml/prepare',
  'publish-server-runtime.yml/build_native',
  'release-channel.yml/resolve_validation_profile',
  'release-channel.yml/release_notes_admission',
  'release-channel.yml/verify_release_candidates',
  'release-channel.yml/promote_github_latest',
  'release-npm.yml/publish-plugin-sdk-pair',
  'release-npm.yml/publish-plugins',
  'release-npm.yml/collect-plugin-results',
  'release-npm.yml/publish-sdk',
  'release-npm.yml/publish-channels-protocol',
  'release-source-validation.yml/source_contracts',
  'release-verify.yml/verify_candidate_identity',
  'release.yml/resolve_validation_profile',
  // Admission installs historical snapshots; use the containing hosted-job deadline.
  'release.yml/release_preflight',
  'tests.yml/gate-unit',
  'tests.yml/gate-protocol',
  'tests.yml/gate-ui-smoke',
  'tests.yml/voice-visual-mit-only',
  'tests.yml/journey-agents',
  'tests.yml/journey-providers',
  'tests.yml/cliproxyapi-managed-runtime',
  'tests.yml/action-map-drift',
  'tests.yml/process-identity-windows',
  'tests.yml/plugin-workspaces-unit',
  'tests.yml/pre-release-packaged-cli',
  'tests.yml/pre-release-mobile-native',
  // ORCH-INFRA-1213 r1241: job owners will set bounds after measuring their jobs.
  'crypto-golden.yml/crypto-golden',
  'release-build-server.yml/build_native',
  'release-channel.yml/trusted_decisions',
  'release-channel.yml/release_verify',
  'release-product.yml/run',
  'release.yml/release_node_verify',
  'release.yml/product_node_prepare',
  'release.yml/release_node_npm_result',
  'release.yml/release_node_docker_result',
  'release.yml/release_node_hosted_deploy',
  'supporter-label.yml/label',
  'tests.yml/gate-source-policy',
  'tests.yml/native-runtime-policy',
]);

test('every workflow runner job declares a positive timeout bound', async () => {
  // A hung runner job otherwise holds its runner for GitHub's 360-minute default.
  const unbounded = [];
  for (const file of (await readdir(workflowsDir)).filter((name) => name.endsWith('.yml')).sort()) {
    const workflow = YAML.parse(await readFile(join(workflowsDir, file), 'utf8'));
    for (const [jobName, job] of Object.entries(workflow.jobs ?? {})) {
      if (!job?.['runs-on'] || UNMEASURED_RUNNER_JOBS.has(`${file}/${jobName}`)) continue;
      const timeout = job['timeout-minutes'];
      const limits = file === 'release-source-validation.yml' && jobName === 'ci' && typeof timeout === 'string'
        ? [false, true].map((nightly) => evaluate(timeout, { nightly }, {}))
        : [timeout];
      if (limits.some((limit) => !Number.isInteger(limit) || limit <= 0)) unbounded.push(`${file}/${jobName}`);
    }
  }
  assert.deepEqual(unbounded, []);
});
