import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import YAML from 'yaml';

const workflowPath = new URL('../../.github/workflows/release-npm.yml', import.meta.url);

async function loadWorkflow() {
  return YAML.parse(await readFile(workflowPath, 'utf8'));
}

function checkoutSteps(job) {
  return (job?.steps ?? []).filter((step) => step?.uses === 'actions/checkout@11d5960a326750d5838078e36cf38b85af677262');
}

function assertTrustedControlCheckout(job, label) {
  const checkouts = checkoutSteps(job);
  assert.equal(checkouts.length, 1, `${label} must have one control checkout`);
  assert.equal(checkouts[0].with?.repository, '${{ job.workflow_repository }}', `${label} repository`);
  assert.equal(checkouts[0].with?.ref, '${{ job.workflow_sha }}', `${label} ref`);
  assert.equal(checkouts[0].with?.['persist-credentials'], false, `${label} credentials`);
  assert.equal(checkouts[0].with?.path, undefined, `${label} control checkout must own the workspace root`);
}

test('npm candidate packing is permission-minimized and secret-free', async () => {
  const workflow = await loadWorkflow();
  const candidate = workflow.jobs?.release;
  assert.ok(candidate);
  assert.equal(workflow.permissions?.contents, 'read');
  assert.deepEqual(candidate.permissions, { contents: 'read', actions: 'read' });
  assert.equal(candidate.environment, undefined);
  assert.doesNotMatch(
    JSON.stringify(candidate),
    /secrets\.|create-github-app-token|MINISIGN_|NODE_AUTH_TOKEN|NPM_TOKEN|id-token/,
  );

  const checkouts = checkoutSteps(candidate);
  assert.equal(checkouts.length, 2);
  const sourceCheckout = checkouts.find((step) => step.name === 'Checkout source ref');
  const controlCheckout = checkouts.find((step) => step.name === 'Checkout trusted npm release control');
  assert.equal(sourceCheckout?.with?.['persist-credentials'], false);
  assert.notEqual(sourceCheckout?.with?.ref, '${{ job.workflow_sha }}');
  assert.equal(controlCheckout?.with?.repository, '${{ job.workflow_repository }}');
  assert.equal(controlCheckout?.with?.ref, '${{ job.workflow_sha }}');
  assert.equal(controlCheckout?.with?.path, 'trusted-control');
  assert.equal(controlCheckout?.with?.['persist-credentials'], false);
  assert.match(JSON.stringify(candidate), /trusted-control\/scripts\/pipeline\/npm\/release-packages\.mjs/);
});

test('npm release accepts the dev channel with the dev dist-tag', async () => {
  const workflow = await loadWorkflow();
  assert.equal(workflow.on?.workflow_dispatch, undefined);
  assert.equal(workflow.on?.workflow_call?.inputs?.channel?.type, 'string');
  assert.equal(workflow.on?.workflow_call?.inputs?.npm_tag?.type, 'string');
  const validation = String(workflow.jobs?.release?.steps?.find((step) => step.name === 'Validate inputs')?.run ?? '');
  assert.match(validation, /if \[ "\$\{INPUT_CHANNEL\}" = "dev" \]/);
  const metadata = String(workflow.jobs?.release?.steps?.find((step) => step.name === 'Release metadata')?.run ?? '');
  assert.match(metadata, /if \[ "\$\{INPUT_CHANNEL\}" = "dev" \]/);
});

test('an authorized npm candidate is verified against its admitted promotion source before packing', async () => {
  const workflow = await loadWorkflow();
  const candidate = workflow.jobs?.release;
  assert.equal(workflow.on?.workflow_call?.inputs?.authorized_sha?.default, '');
  const steps = candidate.steps ?? [];
  const checkoutIndex = steps.findIndex((step) => step.name === 'Checkout source ref');
  const verificationIndex = steps.findIndex((step) => step.name === 'Verify admitted publication source');
  assert.ok(checkoutIndex >= 0);
  assert.ok(verificationIndex > checkoutIndex, 'canonical branch recheck must run after exact-SHA checkout');
  assert.equal(steps[verificationIndex].env.PROMOTION_SOURCE_REF, '${{ inputs.promotion_source_ref }}');
  const packIndex = steps.findIndex((step) => step.name === 'npm pack (pipeline)');
  assert.ok(packIndex > verificationIndex, 'admitted source verification precedes packing');
});

test('every npm credential-bearing job executes workflow-SHA control and only publishes opaque tarballs', async () => {
  const workflow = await loadWorkflow();
  assertTrustedControlCheckout(workflow.jobs?.release_actor_guard, 'release_actor_guard');

  for (const [jobName, packageKey] of [
    ['publish-cli', 'cli'],
    ['publish-stack', 'stack'],
    ['publish-server-runner', 'server'],
  ]) {
    const job = workflow.jobs?.[jobName];
    assert.ok(job, jobName);
    assert.equal(job.environment, 'release-shared', `${jobName} environment`);
    assert.equal(job.permissions?.['id-token'], 'write', `${jobName} provenance permission`);
    assertTrustedControlCheckout(job, jobName);
    const setupNode = job.steps.find((step) => step.name === 'Setup Node (npm publish)');
    assert.ok(setupNode, `${jobName} sets up Node`);

    const source = JSON.stringify(job);
    assert.match(source, /scripts\/pipeline\/npm\/publish-tarball\.mjs/);
    assert.doesNotMatch(source, /scripts\/pipeline\/run\.mjs|install-yarn-dependencies|npm-release/);
    assert.match(source, new RegExp(`npm-pack-${packageKey}-.*needs\\.release\\.outputs\\.sha.*needs\\.release\\.outputs\\.${packageKey === 'server' ? 'server_version' : `${packageKey}_version`}`));
    const download = job.steps.find((step) => step.uses === 'actions/download-artifact@d3f86a106a0bac45b974a628896c90dbdf5c8093');
    assert.equal(download?.with?.path, `dist/release-assets/${packageKey}`);
  }
});

test('npm pack artifacts are source-and-version-bound and shell scripts receive inputs through env', async () => {
  const workflow = await loadWorkflow();
  const candidate = workflow.jobs?.release;

  for (const [label, packageKey, versionOutput] of [
    ['Upload npm pack artifact (cli)', 'cli', 'cli_version'],
    ['Upload npm pack artifact (stack)', 'stack', 'stack_version'],
    ['Upload npm pack artifact (server runner)', 'server', 'server_version'],
  ]) {
    const step = candidate.steps.find((entry) => entry.name === label);
    assert.ok(step, label);
    assert.equal(
      step.with?.name,
      `npm-pack-${packageKey}-\${{ steps.meta.outputs.sha }}-\${{ steps.meta.outputs.${versionOutput} }}`,
    );
  }

  for (const [jobName, job] of Object.entries(workflow.jobs ?? {})) {
    for (const step of job.steps ?? []) {
      if (typeof step.run !== 'string') continue;
      assert.doesNotMatch(step.run, /\$\{\{\s*inputs\./, `${jobName}/${step.name} interpolates an input into shell`);
    }
  }
});

test('npm release metadata rejects newline output forgery before emitting package versions', async () => {
  const workflow = await loadWorkflow();
  const metadata = workflow.jobs?.release?.steps?.find((step) => step.name === 'Release metadata');
  const source = String(metadata?.run ?? '');
  assert.match(source, /rawVersion\.includes\('\\n'\)/);
  assert.match(source, /production:\s*\/\^/);
  assert.match(source, /preview:\s*\/\^/);
  assert.doesNotMatch(source, /import .*scripts\//);
  assert.match(source, /printf '%s=%s\\n' "\$output_name" "\$raw_version" >> "\$GITHUB_OUTPUT"/);
  assert.doesNotMatch(source, /echo "(?:cli|stack|server)_version=/);

  const helper = source.match(/write_version_output\(\) \{[\s\S]*?\n\}\n(?=\nsha=)/)?.[0];
  assert.ok(helper, 'metadata output helper');
  const tempRoot = await mkdtemp(join(tmpdir(), 'happier-npm-metadata-output-'));
  try {
    const githubOutput = join(tempRoot, 'github-output');
    const maliciousVersion = '1.2.3-preview.7\nsha=attacker-controlled';
    const result = spawnSync(
      'bash',
      ['-c', `set -euo pipefail\n${helper}\nwrite_version_output cli_version cli "$MALICIOUS_VERSION"`],
      {
        cwd: new URL('../../', import.meta.url),
        env: {
          ...process.env,
          GITHUB_OUTPUT: githubOutput,
          INPUT_CHANNEL: 'preview',
          MALICIOUS_VERSION: maliciousVersion,
        },
        encoding: 'utf8',
      },
    );
    assert.notEqual(result.status, 0, 'malicious version must fail before output');
    const emitted = await readFile(githubOutput, 'utf8').catch(() => '');
    assert.equal(emitted, '', 'malicious version must not forge any GitHub output');
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }

  const { validateCandidateVersions } = await import(
    '../pipeline/release/verify-release-candidate-identity.mjs'
  );
  for (const productId of ['cli', 'stack', 'server']) {
    assert.throws(
      () => validateCandidateVersions({
        channel: 'preview',
        versions: { [productId]: '1.2.3-preview.7\nsha=attacker-controlled' },
      }),
      /Invalid version|must match/,
      `${productId} metadata must reject a forged output line`,
    );
  }
});

test('preview npm metadata extractors execute as valid JavaScript for every product', async () => {
  const workflow = await loadWorkflow();
  const metadata = workflow.jobs?.release?.steps?.find((step) => step.name === 'Release metadata');
  const source = String(metadata?.run ?? '');
  const versions = {
    cli: '0.2.11-preview.1',
    stack: '0.2.11-preview.2',
    server: '0.2.11-preview.3',
  };

  for (const [productId, expected] of Object.entries(versions)) {
    const assignment = new RegExp(
      `${productId}_version="\\$\\(node -e '([^']+)' "\\$\\{versions_json\\}"\\)"`,
    ).exec(source);
    assert.ok(assignment, `missing ${productId} preview version extractor`);
    const result = spawnSync(process.execPath, ['-e', assignment[1], JSON.stringify(versions)], {
      encoding: 'utf8',
    });
    assert.equal(result.status, 0, `${productId} extractor failed: ${result.stderr}`);
    assert.equal(result.stdout, expected);
  }
});

test('F5 npm rejects a tag or version that differs from the admitted immutable candidate', async () => {
  const { admitNpmRelease } = await import('../pipeline/release/admit-release.mjs');
  const sourceSha = 'a'.repeat(40);
  const request = {
    repository: 'happier-dev/happier', environment: 'dev', sourceSha,
    versions: { cli: '0.2.21-dev.4' }, tag: 'dev',
  };
  // The HTTP resolver is the external immutable Release boundary.
  const calls = [];
  const resolveCandidate = async (input) => {
    calls.push(input);
    return input.version === '0.2.21-dev.4' ? { version: input.version, sourceSha, tag: 'cli-v0.2.21-dev.4' } : null;
  };
  await assert.rejects(admitNpmRelease({ ...request, tag: 'latest' }, { resolveCandidate }), /dist-tag/u);
  assert.equal(calls.length, 0);
  await assert.rejects(admitNpmRelease({ ...request, versions: { cli: '0.2.21-dev.5' } }, { resolveCandidate }), /immutable/u);
  const admitted = await admitNpmRelease(request, { resolveCandidate });
  assert.equal(admitted.versions.cli, '0.2.21-dev.4');
  assert.equal(admitted.tag, 'dev');
  assert.equal(calls.at(-1).sourceSha, sourceSha);
});

test('node-mode npm packs the admitted candidate after its promotion branch has advanced', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'happier-npm-source-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const git = (...args) => {
    const result = spawnSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', '-c', 'commit.gpgsign=false', ...args], { cwd: root, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  git('init', '-b', 'candidate');
  git('commit', '--allow-empty', '-m', 'admitted');
  const sha = git('rev-parse', 'HEAD');
  git('commit', '--allow-empty', '-m', 'later');
  git('branch', 'dev');
  git('branch', 'main');
  git('update-ref', 'refs/heads/candidate', sha);
  git('remote', 'add', 'origin', root);
  const control = join(root, 'trusted-control/scripts/pipeline/github');
  await mkdir(control, { recursive: true });
  await copyFile(new URL('../pipeline/github/resolve-authorized-release-source.mjs', import.meta.url),
    join(control, 'resolve-authorized-release-source.mjs'));
  const release = YAML.parse(await readFile(new URL('../../.github/workflows/release.yml', import.meta.url), 'utf8'));
  const inheritedRef = release.jobs.release_node_npm.with.promotion_source_ref;
  const step = (await loadWorkflow()).jobs.release.steps.find(({ name }) => name === 'Verify admitted publication source');
  for (const [channel, admittedRef] of [['dev', 'dev'], ['production', 'dev'], ['production', sha]]) {
    const result = spawnSync('bash', ['-c', step.run], {
      cwd: root, encoding: 'utf8', env: { ...process.env, GITHUB_WORKSPACE: root,
        AUTHORIZED_SHA: sha, CANONICAL_REF: channel === 'dev' ? 'dev' : 'main',
        PROMOTION_SOURCE_REF: inheritedRef === '${{ needs.admit_release_node.outputs.promotion_source_ref }}' ? admittedRef : '',
      },
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout).sha, sha);
  }
});

test('npm publication authenticates only through trusted publishing, never a long-lived token', async () => {
  const { readdir } = await import('node:fs/promises');
  const dir = new URL('../../.github/workflows/', import.meta.url);
  for (const name of await readdir(dir)) {
    if (!/\.ya?ml$/.test(name)) continue;
    const workflow = YAML.parse(await readFile(new URL(name, dir), 'utf8'));
    assert.doesNotMatch(JSON.stringify(workflow), /secrets\.NPM_TOKEN|NODE_AUTH_TOKEN/, `${name} injects an npm token`);
  }
  const publishJobs = Object.entries((await loadWorkflow()).jobs ?? {}).filter(([id]) => id.startsWith('publish'));
  assert.ok(publishJobs.length > 0);
  for (const [id, job] of publishJobs) {
    assert.equal(job.permissions?.['id-token'], 'write', `${id} needs OIDC`);
    // setup-node's registry-url exports a placeholder NODE_AUTH_TOKEN that the publisher would treat as a token.
    for (const step of job.steps ?? []) assert.equal(step.with?.['registry-url'], undefined, `${id}: ${step.name ?? step.uses}`);
  }
});
