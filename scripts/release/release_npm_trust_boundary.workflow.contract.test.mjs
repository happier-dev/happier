import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import YAML from 'yaml';
import { evaluate } from './releaseConditionsTestkit.mjs';

const workflowPath = new URL('../../.github/workflows/release-npm.yml', import.meta.url);

async function loadWorkflow() {
  return YAML.parse(await readFile(workflowPath, 'utf8'));
}

test('opt-in plugin publishing is one generic matrix after the SDK pair with artifact-aggregated results', async () => {
  const workflow = await loadWorkflow();
  assert.equal(workflow.on.workflow_call.inputs.publish_plugins.default, '[]');
  const job = workflow.jobs['publish-plugins'];
  assert.ok(job);
  assert.ok(job.needs.includes('publish-plugin-sdk-pair'));
  assert.deepEqual(job.permissions, { contents: 'read', 'id-token': 'write' });
  assert.equal(job.strategy['fail-fast'], false);
  assert.match(job.strategy.matrix.plugin, /needs.release.outputs.publish_plugins/u);
  const publisher = job.steps.find(({ id }) => id === 'publish');
  assert.match(publisher.run, /trusted-control\/scripts\/pipeline\/npm\/publish-tarball\.mjs/u);
  const packer = job.steps.find(({ id }) => id === 'pack');
  assert.match(packer.run, /release-plugin\.mjs/u);
  assert.equal(packer.env.PLUGIN_SDK_VERSION, '${{ needs.publish-plugin-sdk-pair.outputs.plugin_sdk_version }}');
  assert.equal(packer.env.APPROVE_PUBLIC_SDK_RELEASE, '${{ inputs.approve_public_sdk_release }}');
  assert.doesNotMatch(JSON.stringify(packer), /secrets\.|NODE_AUTH_TOKEN|NPM_TOKEN/u);
  const upload = job.steps.find(({ uses }) => uses?.startsWith('actions/upload-artifact@'));
  assert.equal(upload.if, 'always()');
  assert.match(upload.with.name, /matrix.plugin/u);
  const aggregate = workflow.jobs['collect-plugin-results'];
  assert.match(aggregate.if, /always\(\)/u);
  assert.match(JSON.stringify(aggregate), /plugin-publish-status-\*/u);
  assert.equal(workflow.on.workflow_call.outputs.plugins_json.value, '${{ jobs.collect-plugin-results.outputs.plugins_json }}');
});

test('explicit plugin versions reach every release channel and the generic plugin packer', async () => {
  const npm = await loadWorkflow();
  const release = YAML.parse(await readFile(new URL('../../.github/workflows/release.yml', import.meta.url), 'utf8'));
  const channel = YAML.parse(await readFile(new URL('../../.github/workflows/release-channel.yml', import.meta.url), 'utf8'));
  assert.equal(release.on.workflow_dispatch.inputs.plugin_versions, undefined);
  assert.equal(release.jobs.release_preflight.outputs.plugin_versions, '${{ steps.dispatch.outputs.plugin_versions }}');
  assert.equal(channel.on.workflow_call.inputs.plugin_versions.default, '{}');
  assert.equal(npm.on.workflow_call.inputs.plugin_versions.default, '{}');
  const publication = release.jobs.release_channels;
  const approved = '{"sample":"1.0.0"}';
  for (const environment of ['preview', 'production', 'preview-and-production']) {
    for (const selected of environment === 'preview-and-production' ? ['preview', 'production'] : [environment]) {
      assert.equal(evaluate(publication.with.plugin_versions, { environment },
        { release_preflight: { outputs: { plugin_versions: approved } } }, {}, {}, {}, { channel: selected }),
      environment === 'preview-and-production' && selected === 'preview' ? '{}' : approved);
    }
  }
  assert.ok(publication.needs.includes('release_preflight'));
  assert.equal(channel.jobs.publish_npm.with.plugin_versions, '${{ inputs.plugin_versions }}');
  const selection = npm.jobs.release.steps.find(({ id }) => id === 'select_plugins');
  assert.equal(selection.env.INPUT_PLUGIN_VERSIONS, '${{ inputs.plugin_versions }}');
  assert.match(selection.run, /--versions "\$INPUT_PLUGIN_VERSIONS"/u);
  assert.equal(npm.jobs.release.outputs.plugin_versions, '${{ steps.select_plugins.outputs.plugin_versions }}');
  const pack = npm.jobs['publish-plugins'].steps.find(({ id }) => id === 'pack');
  assert.equal(pack.env.PLUGIN_VERSION, "${{ fromJSON(needs.release.outputs.plugin_versions)[matrix.plugin] || '' }}");
  assert.match(pack.run, /--version "\$PLUGIN_VERSION"/u);
  assert.ok(Object.keys(release.on.workflow_dispatch.inputs).length <= 25);
});

function checkoutSteps(job) {
  return (job?.steps ?? []).filter((step) => step?.uses === 'actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1');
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
  assert.deepEqual(candidate.permissions, { contents: 'read' });
  assert.equal(candidate.environment, undefined);
  const candidateWithoutTestIsolation = structuredClone(candidate);
  const contractTests = candidateWithoutTestIsolation.steps.find((step) => step.name === 'Run release contract tests');
  assert.ok(contractTests);
  const tempRoot = await mkdtemp(join(tmpdir(), 'happier-npm-contract-env-'));
  try {
    // pnpm is the external process boundary; execute the actual workflow shell unchanged.
    await writeFile(join(tempRoot, 'pnpm'), `#!/usr/bin/env node
process.stdout.write(JSON.stringify({
  args: process.argv.slice(2),
  nodeAuthTokenPresent: Object.hasOwn(process.env, 'NODE_AUTH_TOKEN'),
  npmTokenPresent: Object.hasOwn(process.env, 'NPM_TOKEN'),
}));
`, { mode: 0o755 });
    const result = spawnSync('bash', ['-e', '-o', 'pipefail', '-c', contractTests.run], {
      env: {
        ...process.env,
        NODE_AUTH_TOKEN: 'inherited-node-token-for-test',
        NPM_TOKEN: 'inherited-npm-token-for-test',
        ...contractTests.env,
        PATH: `${tempRoot}:${process.env.PATH ?? ''}`,
      },
      encoding: 'utf8',
    });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), {
      args: ['run', 'test:release:contracts'],
      nodeAuthTokenPresent: false,
      npmTokenPresent: false,
    });

    const setupNode = candidate.steps.find((step) => step.name === 'Setup Node');
    assert.ok(setupNode);
    const registryUrl = setupNode.with?.['registry-url'];
    const normalizedRegistry = registryUrl && `${registryUrl.replace(/\/$/, '')}/`;
    // setup-node@49933ea/src/authutil.ts exports this npmrc as NPM_CONFIG_USERCONFIG.
    const npmrc = join(tempRoot, '.npmrc');
    await writeFile(npmrc, normalizedRegistry
      ? `${normalizedRegistry.replace(/^\w+:/, '')}:_authToken=\${NODE_AUTH_TOKEN}\nregistry=${normalizedRegistry}\nalways-auth=false\n`
      : '');
    await writeFile(join(tempRoot, 'package.json'), JSON.stringify({
      private: true,
      scripts: {
        'test:release:contracts': `${JSON.stringify(process.execPath)} -e 'process.stdout.write(JSON.stringify({nodeAuthTokenPresent:Object.hasOwn(process.env,"NODE_AUTH_TOKEN"),npmTokenPresent:Object.hasOwn(process.env,"NPM_TOKEN")}))'`,
      },
    }));
    const configuredPnpm = spawnSync('bash', ['-e', '-o', 'pipefail', '-c', contractTests.run], {
      cwd: tempRoot,
      env: {
        ...process.env,
        NODE_AUTH_TOKEN: 'inherited-node-token-for-test',
        NPM_TOKEN: 'inherited-npm-token-for-test',
        NPM_CONFIG_USERCONFIG: npmrc,
        pnpm_config_store_dir: join(tempRoot, 'pnpm-store'),
      },
      encoding: 'utf8',
    });
    assert.equal(configuredPnpm.status, 0, configuredPnpm.stderr);
    assert.deepEqual(JSON.parse(configuredPnpm.stdout.trim().split('\n').at(-1)), {
      nodeAuthTokenPresent: false,
      npmTokenPresent: false,
    });
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
  assert.equal(contractTests.env, undefined);
  const unsetPrefix = 'unset NODE_AUTH_TOKEN NPM_TOKEN\n';
  assert.ok(contractTests.run.startsWith(unsetPrefix));
  contractTests.run = contractTests.run.slice(unsetPrefix.length);
  assert.doesNotMatch(
    JSON.stringify(candidateWithoutTestIsolation),
    /secrets\.|create-github-app-token|MINISIGN_|NODE_AUTH_TOKEN|NPM_TOKEN|id-token/,
  );

  const checkouts = checkoutSteps(candidate);
  assert.equal(checkouts.length, 3);
  assert.equal(checkouts[0].with?.repository, '${{ job.workflow_repository }}');
  assert.equal(checkouts[0].with?.ref, '${{ job.workflow_sha }}');
  assert.equal(checkouts[0].with?.['persist-credentials'], false);
  assert.equal(checkouts[1].with?.repository, undefined);
  assert.equal(checkouts[1].with?.ref, '${{ steps.release_inputs.outputs.authorized_sha }}');
  assert.equal(checkouts[1].with?.['persist-credentials'], false);
  assert.equal(checkouts[2].name, 'Checkout trusted npm release control');
  assert.equal(checkouts[2].with?.repository, '${{ job.workflow_repository }}');
  assert.equal(checkouts[2].with?.ref, '${{ job.workflow_sha }}');
  assert.equal(checkouts[2].with?.path, 'trusted-control');
  assert.equal(checkouts[2].with?.['persist-credentials'], false);
  const trustedCheckoutIndex = candidate.steps.findIndex((step) => step.name === 'Checkout trusted workflow control bytes');
  const resolveInputsIndex = candidate.steps.findIndex((step) => step.name === 'Resolve release inputs');
  const sourceCheckoutIndex = candidate.steps.findIndex((step) => step.name === 'Checkout source ref');
  assert.ok(trustedCheckoutIndex >= 0 && trustedCheckoutIndex < resolveInputsIndex);
  assert.ok(resolveInputsIndex < sourceCheckoutIndex);
  const metadataIndex = candidate.steps.findIndex((step) => step.name === 'Resolve release metadata');
  const recoveryControlIndex = candidate.steps.findIndex((step) => step.name === 'Checkout trusted npm release control');
  assert.ok(recoveryControlIndex > sourceCheckoutIndex && recoveryControlIndex < metadataIndex);
  const metadataRun = String(candidate.steps[metadataIndex]?.run ?? '');
  assert.match(metadataRun, /trusted-control\/scripts\/pipeline\/npm\/resolve-release-metadata\.mjs/);
  assert.match(metadataRun, /--repo-root "\$GITHUB_WORKSPACE"/);
  assert.match(JSON.stringify(candidate), /node scripts\/pipeline\/run\.mjs npm-release/);
});

test('every npm credential-bearing job executes workflow-SHA control and only publishes opaque tarballs', async () => {
  const workflow = await loadWorkflow();
  assertTrustedControlCheckout(workflow.jobs?.release_actor_guard, 'release_actor_guard');

  for (const jobName of ['publish-cli', 'publish-stack', 'publish-server-runner', 'publish-plugin-sdk-pair', 'publish-sdk', 'publish-channels-protocol']) {
    const setupNode = workflow.jobs?.[jobName]?.steps.find((step) => step.name === 'Setup Node (npm publish)');
    assert.equal(setupNode?.with?.['registry-url'], 'https://registry.npmjs.org', `${jobName} registry configuration`);
  }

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

    const source = JSON.stringify(job);
    assert.match(source, /scripts\/pipeline\/npm\/publish-tarball\.mjs/);
    assert.doesNotMatch(source, /scripts\/pipeline\/run\.mjs|install-pnpm-dependencies|npm-release/);
    assert.match(source, new RegExp(`npm-pack-${packageKey}-.*needs\\.release\\.outputs\\.sha.*needs\\.release\\.outputs\\.${packageKey === 'server' ? 'server_version' : `${packageKey}_version`}`));
    const download = job.steps.find((step) => step.uses === 'actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333');
    assert.equal(download?.with?.path, `dist/release-assets/${packageKey}`);
  }
});

test('npm pack artifacts are source-and-version-bound', async () => {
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
});

test('npm release workflow delegates release-ring validation and metadata emission to local owners', async () => {
  const workflow = await loadWorkflow();
  const inputResolution = workflow.jobs?.release?.steps?.find((step) => step.name === 'Resolve release inputs');
  const metadata = workflow.jobs?.release?.steps?.find((step) => step.name === 'Resolve release metadata');
  assert.match(String(inputResolution?.run ?? ''), /scripts\/pipeline\/release\/resolve-npm-release-inputs\.mjs/);
  assert.match(String(metadata?.run ?? ''), /scripts\/pipeline\/npm\/resolve-release-metadata\.mjs/);
  assert.doesNotMatch(String(inputResolution?.run ?? ''), /expected_tag=|source_ref=.*auto/);
  assert.doesNotMatch(String(metadata?.run ?? ''), /write_version_output|node --input-type=module|versions_json=/);
});

test('the reusable npm workflow consumes parent-admitted public SDK versions instead of reallocating', async () => {
  const workflow = await loadWorkflow();
  const inputs = workflow.on?.workflow_call?.inputs;

  assert.equal(inputs?.plugin_sdk_version?.type, 'string');
  assert.equal(inputs?.plugin_sdk_version?.default, '');
  assert.equal(inputs?.sdk_version?.type, 'string');
  assert.equal(inputs?.sdk_version?.default, '');

  const metadata = workflow.jobs?.release?.steps?.find((step) => step.name === 'Resolve release metadata');
  assert.equal(metadata?.env?.INPUT_PLUGIN_SDK_VERSION, '${{ inputs.plugin_sdk_version }}');
  assert.equal(metadata?.env?.INPUT_SDK_VERSION, '${{ inputs.sdk_version }}');
  const metadataRun = String(metadata?.run ?? '');
  assert.match(metadataRun, /--plugin-sdk-version "\$\{INPUT_PLUGIN_SDK_VERSION\}"/);
  assert.match(metadataRun, /--sdk-version "\$\{INPUT_SDK_VERSION\}"/);
});

test('npm publication is reusable-only and requires the caller-admitted candidate SHA', async () => {
  const workflow = await loadWorkflow();
  const reusable = workflow.on?.workflow_call;
  const candidate = workflow.jobs?.release;
  const inputs = reusable?.inputs;

  assert.equal(workflow.on?.workflow_dispatch, undefined, 'release-npm must not be directly dispatchable');
  assert.equal(inputs?.authorized_sha?.required, true, 'the reusable workflow requires a candidate SHA');
  assert.equal(inputs?.authorized_sha?.default, undefined, 'the candidate SHA must not fall back to a branch');

  const inputResolution = candidate?.steps?.find((step) => step.name === 'Resolve release inputs');
  assert.equal(inputResolution?.env?.INPUT_AUTHORIZED_SHA, '${{ inputs.authorized_sha }}');
  assert.match(String(inputResolution?.run ?? ''), /--authorized-sha "\$INPUT_AUTHORIZED_SHA"/);

  const sourceCheckout = candidate?.steps?.find((step) => step.name === 'Checkout source ref');
  assert.equal(sourceCheckout?.with?.ref, '${{ steps.release_inputs.outputs.authorized_sha }}');
  assert.equal(
    candidate?.steps?.find((step) => step.name === 'Enforce caller-authorized source SHA'),
    undefined,
    'workflows must not duplicate source admission logic',
  );
  const pack = candidate?.steps?.find((step) => step.name === 'npm pack (pipeline)');
  assert.equal(pack?.env?.AUTHORIZED_SHA, '${{ steps.release_inputs.outputs.authorized_sha }}');
  assert.match(String(pack?.run ?? ''), /--authorized-sha "\$\{AUTHORIZED_SHA\}"/);
});

test('every npm publisher receives the immutable admitted candidate identity', async () => {
  const workflow = await loadWorkflow();
  for (const [jobName, stepName] of [
    ['publish-cli', 'npm publish (cli tarball) (pipeline)'],
    ['publish-stack', 'npm publish (stack tarball) (pipeline)'],
    ['publish-server-runner', 'npm publish (server runner tarball) (pipeline)'],
    ['publish-plugin-sdk-pair', 'npm publish (plugin SDK lockstep pair) (pipeline)'],
    ['publish-sdk', 'npm publish (SDK tarball) (pipeline)'],
    ['publish-channels-protocol', 'npm publish (Channels protocol tarball) (pipeline)'],
  ]) {
    const step = workflow.jobs?.[jobName]?.steps?.find((candidate) => candidate.name === stepName);
    assert.equal(step?.env?.AUTHORIZED_SHA, '${{ needs.release.outputs.sha }}', jobName);
    assert.match(String(step?.run ?? ''), /--authorized-sha "\$\{AUTHORIZED_SHA\}"/, jobName);
  }
});

test('public SDK releases use one lockstep pair publisher and return per-package identities to the reusable caller', async () => {
  const workflow = await loadWorkflow();
  const candidate = workflow.jobs?.release;
  const reusable = workflow.on?.workflow_call;

  assert.equal(reusable?.inputs?.publish_plugin_sdk?.type, 'boolean');
  assert.equal(reusable?.inputs?.publish_sdk?.type, 'boolean');
  assert.match(String(candidate?.outputs?.plugin_sdk_version ?? ''), /steps\.meta\.outputs\.plugin_sdk_version/);
  assert.match(String(candidate?.outputs?.sdk_version ?? ''), /steps\.meta\.outputs\.sdk_version/);

  const pairArtifact = candidate?.steps?.find((step) => step.name === 'Upload npm pack artifact (plugin SDK pair)');
  assert.equal(
    pairArtifact?.with?.name,
    'npm-pack-plugin-sdk-${{ steps.meta.outputs.sha }}-${{ steps.meta.outputs.plugin_sdk_version }}',
  );
  assert.equal(pairArtifact?.with?.path, 'dist/release-assets/plugin-sdk');

  const pair = workflow.jobs?.['publish-plugin-sdk-pair'];
  assert.ok(pair);
  assert.equal(pair.environment, 'release-shared');
  assert.equal(pair.permissions?.['id-token'], 'write');
  assertTrustedControlCheckout(pair, 'publish-plugin-sdk-pair');
  assert.match(JSON.stringify(pair), /scripts\/pipeline\/npm\/publish-plugin-sdk-pair\.mjs/);
  assert.doesNotMatch(pair.steps.map((step) => String(step.run ?? '')).join('\n'), /\bnpm publish\b/);
  assert.equal(
    pair.steps.find((step) => step.uses === 'actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333')?.with?.path,
    'dist/release-assets/plugin-sdk',
  );
  assert.equal(workflow.jobs?.['publish-plugin-ui'], undefined, 'the UI half must not become an independent publisher');

  const sdk = workflow.jobs?.['publish-sdk'];
  assert.ok(sdk);
  assertTrustedControlCheckout(sdk, 'publish-sdk');
  assert.match(JSON.stringify(sdk), /scripts\/pipeline\/npm\/publish-tarball\.mjs/);
  assert.equal(
    sdk.steps.find((step) => step.uses === 'actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333')?.with?.path,
    'dist/release-assets/sdk',
  );

  assert.match(String(reusable?.outputs?.plugin_sdk_integrity?.value ?? ''), /publish-plugin-sdk-pair\.outputs\.plugin_sdk_integrity/);
  assert.match(String(reusable?.outputs?.plugin_ui_integrity?.value ?? ''), /publish-plugin-sdk-pair\.outputs\.plugin_ui_integrity/);
  assert.match(String(reusable?.outputs?.sdk_integrity?.value ?? ''), /publish-sdk\.outputs\.sdk_integrity/);

  // The pair publisher emits each package's verified result itself, so the
  // status projection reports Plugin SDK/UI independently during a partial
  // failure instead of failing both packages with the shared step outcome.
  const pairOutputs = pair.outputs ?? {};
  assert.equal(pairOutputs.plugin_sdk_result, "${{ steps.publish.outputs.plugin_sdk_result == 'success' && 'success' || 'failed' }}");
  assert.equal(pairOutputs.plugin_ui_result, "${{ steps.publish.outputs.plugin_ui_result == 'success' && 'success' || 'failed' }}");
  assert.doesNotMatch(JSON.stringify(pairOutputs), /steps\.publish\.outcome/);
});

test('the public Channels protocol is packed and published by the generic npm release owner', async () => {
  const workflow = await loadWorkflow();
  const candidate = workflow.jobs?.release;
  const reusable = workflow.on?.workflow_call;

  assert.equal(reusable?.inputs?.publish_channels_protocol?.type, 'boolean');
  assert.match(
    String(candidate?.outputs?.channels_protocol_version ?? ''),
    /steps\.meta\.outputs\.channels_protocol_version/,
  );

  const pack = candidate?.steps?.find((step) => step.name === 'npm pack (pipeline)');
  assert.match(String(pack?.if ?? ''), /inputs\.publish_channels_protocol/);
  assert.equal(pack?.env?.PUBLISH_CHANNELS_PROTOCOL, '${{ inputs.publish_channels_protocol }}');
  assert.match(String(pack?.run ?? ''), /--publish-channels-protocol "\$\{PUBLISH_CHANNELS_PROTOCOL\}"/);

  const artifact = candidate?.steps?.find((step) => step.name === 'Upload npm pack artifact (Channels protocol)');
  assert.equal(
    artifact?.with?.name,
    'npm-pack-channels-protocol-${{ steps.meta.outputs.sha }}-${{ steps.meta.outputs.channels_protocol_version }}',
  );
  assert.equal(artifact?.with?.path, 'dist/release-assets/channels-protocol');

  const job = workflow.jobs?.['publish-channels-protocol'];
  assert.ok(job, 'publish-channels-protocol');
  assert.equal(job.environment, 'release-shared');
  assert.equal(job.permissions?.['id-token'], 'write');
  assertTrustedControlCheckout(job, 'publish-channels-protocol');
  assert.match(JSON.stringify(job), /scripts\/pipeline\/npm\/publish-tarball\.mjs/);
  assert.doesNotMatch(
    JSON.stringify(job),
    /publish-plugin-sdk-pair/,
    'the Channels protocol has its own consumers and cadence; it never joins the lockstep pair publisher',
  );
  assert.equal(
    job.steps.find((step) => step.uses === 'actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333')?.with?.path,
    'dist/release-assets/channels-protocol',
  );
  assert.match(
    String(reusable?.outputs?.channels_protocol_integrity?.value ?? ''),
    /publish-channels-protocol\.outputs\.channels_protocol_integrity/,
  );
});
