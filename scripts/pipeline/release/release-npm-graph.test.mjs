import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { admitPublicSdkPublication } from './admit-release.mjs';
import { planGraph } from './release-graph.mjs';
import * as operation from './run-release-operation.mjs';
import { resolvePluginSdkVersion } from '../npm/release-plugin.mjs';

const sourceSha = 'a'.repeat(40);
const request = {
  sourceSha, environment: 'production', product: 'npm', selected: true,
  plan: { publish_cli: 'true', publish_server: 'true' },
  candidates: {
    cli: { sourceSha, version: '0.3.1', verified: true },
    server: { sourceSha, version: '0.3.2', verified: true },
  },
};

test('npm graph consumes verified candidate versions and the channel tag', () => {
  assert.deepEqual(planGraph(request).map(({ id }) => id), ['npm:publish']);
  const inputs = operation.projectNpmGraphInputs(request);
  assert.equal(inputs.cliVersion, '0.3.1');
  assert.equal(inputs.serverVersion, '0.3.2');
  assert.equal(inputs.npmTag, 'latest');
  assert.throws(() => operation.projectNpmGraphInputs({
    ...request, candidates: { ...request.candidates, cli: { ...request.candidates.cli, sourceSha: 'b'.repeat(40) } },
  }), /exact verified cli/u);
});

test('approved SDK pair supplies the same-run identity and plugin-only uses the admitted channel', async () => {
  const pkg = '@happier-dev/plugin-sdk@latest';
  const base = { ...request, plan: { publish_plugins: '["fixture"]' } };
  const pluginOnly = operation.projectNpmGraphInputs(base);
  assert.deepEqual(pluginOnly.publishPlugins, ['fixture']);
  assert.equal(pluginOnly.publishPluginSdk, false);
  assert.equal(await resolvePluginSdkVersion({
    channel: pluginOnly.channel, readPublishedVersion: (spec) => {
      assert.equal(spec, pkg);
      return '0.3.5';
    },
  }), '0.3.5');

  const approval = {
    channel: 'preview', npmTag: 'next', publishPluginSdk: true,
    pluginSdkVersion: '0.3.0-preview.7', pluginSdkReady: true, pluginSdkFirstPublication: true,
    pluginSdkClassification: 'first_publication', pluginSdkMigrationNotes: 'not_required',
  };
  assert.throws(() => admitPublicSdkPublication(approval), /approval/u);
  assert.throws(() => admitPublicSdkPublication({
    ...approval, approved: true, pluginSdkFirstPublication: false, pluginSdkRemovedSymbols: true,
  }), /removed public symbols/u);
  const admitted = admitPublicSdkPublication({ ...approval, approved: true });
  assert.equal(admitted.admitted, true);
  const pair = operation.projectNpmGraphInputs({
    ...base, environment: 'preview', approvePublicSdkRelease: true,
    plan: { ...base.plan, publish_plugin_sdk: 'true', plugin_sdk_version: approval.pluginSdkVersion },
  });
  assert.equal(pair.publishPluginSdk, true);
  const results = operation.admitNpmGraphResult(pair, {
    plugin_sdk_result: 'success', plugin_ui_result: 'success',
    plugin_sdk_version: pair.pluginSdkVersion, plugin_ui_version: pair.pluginSdkVersion,
    plugin_sdk_integrity: 'sha512-YQ==', plugin_ui_integrity: 'sha512-Yg==',
    plugins_json: JSON.stringify([{ id: 'fixture', result: 'success', version: '0.3.0-preview.5', integrity: 'sha512-Yw==' }]),
  });
  assert.equal(await resolvePluginSdkVersion({
    channel: pair.channel, sdkVersion: results.plugin_sdk_version,
    readPublishedVersion: () => assert.fail('same-run pair is already authoritative'),
  }), '0.3.0-preview.7');
  assert.throws(() => operation.admitNpmGraphResult(pair, { ...results, plugin_ui_integrity: '' }), /plugin_ui/u);
});

test('the only automatic npm publisher runs from the admitted release.yml node', async () => {
  const workflow = (name) => readFile(new URL(`../../../.github/workflows/${name}.yml`, import.meta.url), 'utf8');
  const [entry, channel, publisher] = await Promise.all(['release', 'release-channel', 'release-npm'].map(workflow));
  assert.doesNotMatch(channel, /uses: .*release-npm\.yml/u);
  assert.match(entry, /npm:publish[^]*uses: .*release-npm\.yml/u);
  assert.match(entry, /product_node_publish_or_promote:[^]*?binaryProduct == true/u);
  const oidcJobs = publisher.slice(publisher.indexOf('  publish-cli:'), publisher.indexOf('  publish-plugin-sdk-pair:'));
  assert.doesNotMatch(oidcJobs, /NODE_AUTH_TOKEN|registry-url/u);
  assert.equal((oidcJobs.match(/id-token: write/gu) ?? []).length, 3);
  assert.match(publisher.slice(publisher.indexOf('  publish-plugin-sdk-pair:')), /NODE_AUTH_TOKEN:.*secrets\.NPM_TOKEN/u);
});

test('completed binary npm publication leaves a selected plugin eligible', () => {
  const resumed = { ...request, plan: { ...request.plan, resume_npm_complete: 'true' } };
  assert.equal(operation.projectNpmGraphInputs(resumed), null);
  const pluginOnly = operation.projectNpmGraphInputs({
    ...resumed, plan: { ...resumed.plan, publish_plugins: '["fixture"]' },
    pluginVersions: { fixture: '0.3.8' },
  });
  assert.deepEqual(pluginOnly.publishPlugins, ['fixture']);
  assert.equal(pluginOnly.publishCli, false);
  assert.throws(() => operation.admitNpmGraphResult(pluginOnly, {
    plugins_json: JSON.stringify([{ id: 'fixture', result: 'success', version: '0.3.7', integrity: 'sha512-YQ==' }]),
  }), /admitted version and integrity/u);
});

test('npm node dispatch admits the exact source and refuses another actor', () => {
  const controlSha = 'c'.repeat(40);
  const repository = 'happier-dev/happier';
  const env = {
    GITHUB_REPOSITORY: repository, WORKFLOW_REPOSITORY: repository,
    WORKFLOW_REF: repository + '/.github/workflows/release.yml@refs/heads/v0.3',
    GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_ACTOR: 'happier-release-bot[bot]',
    GITHUB_TRIGGERING_ACTOR: 'happier-release-bot[bot]', CONTROL_SHA: controlSha,
  };
  const [node] = planGraph(request);
  const inputs = operation.projectNodeDispatch(node, {
    ...request, npm: operation.projectNpmGraphInputs(request), controlSha, parentRunId: '23', version: 'packages',
  });
  const admitted = operation.admitNodeDispatch(inputs, env);
  assert.equal(admitted.npm.cliVersion, '0.3.1');
  assert.equal(admitted.binaryProduct, false);
  assert.throws(() => operation.admitNodeDispatch(inputs, { ...env, GITHUB_TRIGGERING_ACTOR: 'another-user' }), /release App actor/u);
  assert.throws(() => operation.admitNodeDispatch({ ...inputs, authorized_promotion_source_sha: 'd'.repeat(40) }, env), /admitted source/u);
});
