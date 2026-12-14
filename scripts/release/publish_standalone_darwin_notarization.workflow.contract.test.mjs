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
  for (const name of ['publish-hstack-binaries.yml', 'publish-server-runtime.yml']) {
    const { workflow } = await loadWorkflow(name);
    const steps = workflow.jobs.finalize_darwin.steps;
    const install = steps.findIndex(step => step.uses === './.github/actions/install-signing-dependencies');
    assert.ok(install >= 0);
    assert.ok(steps.findIndex(step => String(step.run || '').includes('release-sign-darwin')) > install);
  }
});

for (const product of [
  {
    id: 'hstack',
    workflow: 'publish-hstack-binaries.yml',
    publishNeeds: ['prepare', 'build_candidate', 'finalize_darwin'],
  },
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

for (const product of [
  { id: 'hstack', workflow: 'publish-hstack-binaries.yml', sourceArtifactPrefix: 'hstack-source-' },
]) {
  test(`${product.id} finalizer resolves the candidate version when its base differs from trusted control`, async () => {
    const { workflow } = await loadWorkflow(product.workflow);
    const controlManifest = JSON.parse(await readFile(join(repoRoot, `apps/stack/package.json`), 'utf8'));
    const [major, minor, patch] = controlManifest.version.split('.').map(Number);
    const candidateBase = `${major}.${minor}.${patch + 1}`;
    const directory = await mkdtemp(join(tmpdir(), 'publish-candidate-base-'));
    try {
      const context = {
        'inputs.channel': 'preview',
        'inputs.allow_stable': 'false',
        'inputs.release_message': '',
        'steps.candidate_base.outputs.base_version': candidateBase,
        'github.repository': 'happier-dev/happier',
      };
      const resolveValue = (value) => context[String(value).replace(/^\$\{\{\s*|\s*\}\}$/g, '')] ?? '';
      const stepEnv = (step) => Object.fromEntries(Object.entries(step.env ?? {}).map(([key, value]) => [key, resolveValue(value)]));
      const allocation = workflow.jobs.prepare.steps.find((step) => step.id === 'version');
      const allocationOutput = join(directory, 'allocation');
      const boundaryEnv = {
        ...process.env,
        GH_TOKEN: '',
        GITHUB_TOKEN: '',
        MINISIGN_SECRET_KEY: '',
        MINISIGN_PASSPHRASE: '',
        HAPPIER_RELEASE_PUBLISHED_VERSIONS_JSON: JSON.stringify({ github: {}, npm: {} }),
      };
      execFileSync('bash', ['-c', allocation.run], {
        cwd: repoRoot,
        env: { ...boundaryEnv, ...stepEnv(allocation), GITHUB_OUTPUT: allocationOutput },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      const version = (await readFile(allocationOutput, 'utf8')).trim().split('=')[1];
      assert.equal(version, `${candidateBase}-preview.1`);
      context['needs.prepare.outputs.version'] = version;
      context['needs.prepare.outputs.base_version'] = resolveValue(workflow.jobs.prepare.outputs.base_version);
      context['needs.prepare.outputs.source_sha'] = '0123456789abcdef0123456789abcdef01234567';
      const finalizer = workflow.jobs.finalize_publish.steps.find((step) => step.run?.includes(`release/publish-hstack-binaries.mjs`));
      const finalOutput = join(directory, 'final');
      // Stop at the real publisher's version resolution before any artifact or publication effects.
      execFileSync('bash', ['-c', `${finalizer.run.trimEnd()} \\\n  --resolve-version-only --github-output "$GITHUB_OUTPUT" --dry-run`], {
        cwd: repoRoot,
        env: { ...boundaryEnv, ...stepEnv(finalizer), PUBLISH_PHASE: 'publish-immutable', GITHUB_OUTPUT: finalOutput },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      assert.equal((await readFile(finalOutput, 'utf8')).trim(), `version=${version}`);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  test(`${product.id} fresh publisher keeps candidate source inert until a permissionless builder`, async () => {
    const { workflow } = await loadWorkflow(product.workflow);
    const prepare = workflow.jobs.prepare;
    const build = workflow.jobs.build_candidate;
    const prepareCheckouts = prepare.steps.filter((step) => step.uses === 'actions/checkout@11d5960a326750d5838078e36cf38b85af677262');

    assert.equal(prepareCheckouts.length, 2);
    assert.equal(prepareCheckouts[0].with.path, undefined, 'trusted workflow control must own the job root');
    assert.equal(prepareCheckouts[0].with.ref, '${{ job.workflow_sha }}');
    assert.equal(prepareCheckouts[1].with.path, '.candidate-source');
    assert.match(JSON.stringify(prepare), /normalizeRollingBaseVersion/);
    assert.match(
      String(prepare.steps.find((step) => step.id === 'version')?.run ?? ''),
      /--base-version "\$CANDIDATE_BASE_VERSION"/,
    );
    assert.match(JSON.stringify(prepare), new RegExp(product.sourceArtifactPrefix));

    assert.deepEqual(build.permissions, {});
    assert.equal(
      build.steps.filter((step) => step.uses === 'actions/checkout@11d5960a326750d5838078e36cf38b85af677262').length,
      0,
      'candidate source must arrive as inert transport, not a repository checkout with authority',
    );
    assert.match(JSON.stringify(build), new RegExp(product.sourceArtifactPrefix));
    assert.doesNotMatch(JSON.stringify(build), /github\.token|GH_TOKEN|GITHUB_TOKEN/);
  });

}

test('standalone publishers pass all workflow and malicious free-form payloads through env boundaries', async () => {
  for (const workflowName of [
    'publish-hstack-binaries.yml',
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

test('artifact finalizers do not rediscover source-contract failures after signing', async () => {
  for (const [workflowName, jobName] of [
    ['publish-hstack-binaries.yml', 'finalize_publish'],
    ['publish-ui-web.yml', 'publish'],
  ]) {
    const { workflow } = await loadWorkflow(workflowName);
    const source = JSON.stringify(workflow.jobs?.[jobName]);
    assert.match(source, /--run-contracts(?:\\\"|\s)+false/, `${workflowName} finalizer must leave source contracts to CI`);
    assert.match(source, /--check-installers(?:\\\"|\s)+(?:\\\")?true/, `${workflowName} finalizer must retain installer checks`);
    assert.match(source, /--prepared-artifacts/, `${workflowName} finalizer must retain exact artifact validation`);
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
    ['publish-hstack-binaries.yml', './.github/actions/setup-apple-codesigning'],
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
