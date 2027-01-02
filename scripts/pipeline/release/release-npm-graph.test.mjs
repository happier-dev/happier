import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import test from 'node:test';
import { admitPublicSdkPublication } from './admit-release.mjs';
import { planGraph } from './release-graph.mjs';
import { selectNpmGraphTargets } from './release-npm-node.mjs';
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

test('npm packing prepares only the workspaces consumed by each step', async () => {
  const { parse } = await import('yaml');
  const { evaluate } = await import('../../release/releaseConditionsTestkit.mjs');
  const { jobs } = parse(await readFile(new URL('../../../.github/workflows/release-npm.yml', import.meta.url), 'utf8'));
  const step = (job, name) => jobs[job].steps.find((entry) => entry.name === name);
  const scope = (job) => step(job, 'Install dependencies').env.HAPPIER_INSTALL_SCOPE;
  assert.equal(scope('pack_cli'), 'cli');
  const needs = (plugin_sdk_version, channels_protocol_version) => ({ prepare: { outputs: { plugin_sdk_version, channels_protocol_version } } });
  assert.equal(evaluate(scope('pack_public_sdks'), {}, needs('0.1.0-alpha.1', '')), 'cli,plugin-sdk');
  assert.equal(evaluate(scope('pack_public_sdks'), {}, needs('', '0.1.0-alpha.1')), 'cli,plugin-sdk');
  assert.equal(evaluate(scope('pack_public_sdks'), {}, needs('', '')), 'cli');
  for (const id of ['prepare', 'pack_cli', 'pack_public_sdks']) {
    assert.equal(step(id, 'Install dependencies').with.args, '--frozen-lockfile');
    assert.match(step(id, 'Build npm release tooling').run, /ensureWorkspacePackagesBuiltCli[.]mjs --skip-plugin-publication @happier-dev[/]release-runtime/u);
  }
  assert.match(step('prepare', 'Build what the release contract tests read').run, /@happier-dev[/]cli-common @happier-dev[/]iroh-native/u);
  assert.match(step('pack_cli', 'Stage process custody archives (cli)').run, /--conditions=happier-source --import [.][/]packages[/]cli-common[/]registerSourceRuntime[.]mjs/u);
  assert.equal(scope('publish-plugins'), 'none');
  assert.match(JSON.stringify(jobs['publish-plugins']), /ensureWorkspacePackagesBuiltCli[.]mjs @happier-dev[/]protocol/u);
});

const alphaTargets = () => selectNpmGraphTargets({ plan: { source_ref: 'v0.3' }, environment: 'alpha' });
const alphaRequest = {
  sourceSha, environment: 'alpha', plan: { source_ref: 'v0.3' },
  candidates: { cli: { sourceSha, version: '0.3.0-alpha.4', verified: true } },
};
const integrity = 'sha512-YQ==';
const publishedResults = {
  cli_result: 'success', cli_version: '0.3.0-alpha.4', cli_integrity: integrity,
  plugin_sdk_result: 'success', plugin_sdk_version: '0.3.0-alpha.1', plugin_sdk_integrity: integrity,
  plugin_ui_result: 'success', plugin_ui_version: '0.3.0-alpha.1', plugin_ui_integrity: integrity,
  sdk_result: 'success', sdk_version: '0.3.0-alpha.1', sdk_integrity: integrity, plugins_json: '[]',
};

test('alpha publishes the SDK and the Plugin SDK pair with the version the npm job allocates; dev publishes neither', () => {
  const targets = alphaTargets();
  assert.equal(targets.publishSdk, true);
  assert.equal(targets.publishPluginSdk, true);
  assert.equal(targets.publish.cli, true);
  const inputs = operation.projectNpmGraphInputs(alphaRequest, targets);
  assert.equal(inputs.npmTag, 'alpha');
  assert.equal(inputs.sdkVersion, '');
  assert.equal(inputs.pluginSdkVersion, '');
  assert.equal(operation.admitNpmGraphResult(inputs, publishedResults), publishedResults);
  for (const missing of ['plugin_sdk', 'plugin_ui', 'sdk']) {
    assert.throws(() => operation.admitNpmGraphResult(inputs, { ...publishedResults, [`${missing}_result`]: 'failed' }),
      new RegExp(`npm ${missing} publication`, 'u'));
  }
  assert.equal(selectNpmGraphTargets({ plan: { resume_npm_complete: 'true' }, environment: 'alpha' }), null);

  const dev = selectNpmGraphTargets({ plan: { publish_sdk: 'true', publish_plugin_sdk: 'true' }, environment: 'dev' });
  assert.equal(dev.publishSdk, false);
  assert.equal(dev.publishPluginSdk, false);
});

// `gh` is the GitHub boundary: one earlier npm run that ended in failure, its saved files, and what is asked of it.
const ghStub = `#!/usr/bin/env node
const fs = require('node:fs');
const { join } = require('node:path');
const fixture = JSON.parse(fs.readFileSync(process.env.GH_FIXTURE, 'utf8'));
const args = process.argv.slice(2);
const line = args.join(' ');
const did = (effect) => fs.appendFileSync(process.env.GH_EFFECTS, effect + '\\n');
const run = 'repos/happier-dev/happier/actions/runs/';
if (args[0] === 'run' && args[1] === 'download') {
  const name = args[args.indexOf('--name') + 1];
  const rerun = fs.existsSync(process.env.GH_EFFECTS) && fs.readFileSync(process.env.GH_EFFECTS, 'utf8').includes('rerun');
  const body = name === 'release-node-identity' ? fixture.identity
    : args[2] === '900' && !rerun ? fixture.firstResults : fixture.finalResults;
  if (!body) { process.stderr.write('no valid artifacts found'); process.exit(1); }
  fs.writeFileSync(join(args[args.indexOf('--dir') + 1], name === 'release-node-identity' ? 'request.json' : 'npm.json'), JSON.stringify(body));
} else if (line.includes('/dispatches')) { did('dispatch'); process.stdout.write('{"workflow_run_id":901}');
} else if (line.includes(run + '900/rerun-failed-jobs')) { did('rerun 900');
} else if (line.includes('/workflows/release.yml/runs')) { process.stdout.write(JSON.stringify([{ workflow_runs: [fixture.prior] }]));
} else if (line.includes(run + '900/attempts/2') || line.includes(run + '901')) {
  process.stdout.write('HTTP/2.0 200 OK\\r\\n\\r\\n{"status":"completed","conclusion":"success","run_attempt":2}');
} else { process.stderr.write('unexpected gh ' + line); process.exit(2); }
`;

for (const [name, firstResults, expected] of [
  ['after the first packages were published finishes that run, so no package is published twice',
    { ...publishedResults, sdk_result: 'failed', sdk_version: '', sdk_integrity: '' }, 'rerun 900'],
  ['with an unknown outcome finishes that run as well', null, 'rerun 900'],
  ['before anything was published starts a fresh run with the current workflow',
    Object.fromEntries(Object.keys(publishedResults).map((key) => [key, key.endsWith('_result') ? 'failed' : ''])), 'dispatch'],
]) {
  test(`resuming an alpha npm publication that broke off ${name}`, { skip: process.platform === 'win32' }, async (t) => {
    const dir = await mkdtemp(join(tmpdir(), 'release-npm-resume-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    t.mock.method(globalThis, 'fetch', async (url) => Response.json(String(url).endsWith('/installation')
      ? { id: 7 } : { token: 'app-token-for-test', expires_at: '2999-01-01T00:00:00Z' }));
    const repository = 'happier-dev/happier';
    const oldControl = 'c'.repeat(40);
    const targets = alphaTargets();
    const slug = { full_name: repository };
    await writeFile(join(dir, 'gh'), ghStub, { mode: 0o700 });
    await writeFile(join(dir, 'fixture.json'), JSON.stringify({
      firstResults, finalResults: publishedResults,
      identity: { node: 'npm:publish', sourceSha, version: 'packages', environment: 'alpha', controlSha: oldControl,
        parentRunId: '23', npm: operation.projectNpmGraphInputs(alphaRequest, targets) },
      prior: { id: 900, run_attempt: 1, status: 'completed', conclusion: 'failure', head_sha: oldControl,
        display_title: `RELEASE node (23, cli-graph/npm:publish, ${sourceSha}, packages)`, event: 'workflow_dispatch',
        path: '.github/workflows/release.yml', actor: { login: 'happier-release-bot[bot]' }, repository: slug, head_repository: slug },
    }));
    const effects = join(dir, 'effects');
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const results = await operation.executeHostedNpm({
      ...alphaRequest, targets, plannedSourceSha: sourceSha, repository, controlSha: 'd'.repeat(40), controlRef: 'v0.3',
      parentRunId: '24', resumeRunId: '23',
    }, {
      ...process.env, PATH: dir + delimiter + process.env.PATH, GH_FIXTURE: join(dir, 'fixture.json'), GH_EFFECTS: effects,
      RELEASE_BOT_APP_ID: '1', RELEASE_BOT_PRIVATE_KEY: privateKey.export({ type: 'pkcs8', format: 'pem' }),
    });
    assert.deepEqual((await readFile(effects, 'utf8')).trim().split('\n'), [expected]);
    assert.deepEqual(results['npm:publish'].npm, publishedResults);
  });
}

const alphaApproval = {
  approved: true,
  pluginSdk: { ready: true, apiClassification: 'first_publication', migrationNotes: 'not_required' },
  sdk: { authReadiness: 'ready', authWaiver: '', apiClassification: 'first_publication', migrationNotes: 'not_required' },
};
const packedAlphaSdks = ['plugin_sdk', 'plugin_ui', 'sdk'].map((key) => ({ key, version: '0.3.0-alpha.4',
  apiGovernance: { status: 'dormant_pre_baseline', removedSymbolsAreBreaking: false, humanReviewRequired: false } }));

test('the alpha asks the existing SDK admission about the packages it packed', async () => {
  const { resolvePackedSdkRefusal } = await import('./admit-release.mjs');
  const ask = (change = {}) => resolvePackedSdkRefusal({ channel: 'alpha', npmTag: 'alpha', packages: packedAlphaSdks, ...alphaApproval, ...change });
  assert.equal(ask(), '');
  assert.match(ask({ approved: false }), /explicit maintainer approval/u);
  assert.match(ask({ pluginSdk: { ...alphaApproval.pluginSdk, ready: false } }), /readiness/u);
  assert.match(ask({ sdk: { ...alphaApproval.sdk, authReadiness: 'not_ready' } }), /auth readiness/u);
  const published = packedAlphaSdks.map((entry) => ({ ...entry,
    apiGovernance: { status: 'compared', removedSymbols: 2, removedSymbolsAreBreaking: true, humanReviewRequired: true } }));
  assert.match(ask({ packages: published }), /classification=breaking/u);
});

test('an SDK refusal leaves the CLI result standing, and a missing SDK result without one still fails', () => {
  const inputs = operation.projectNpmGraphInputs(alphaRequest, alphaTargets());
  const cliOnly = Object.fromEntries(Object.entries(publishedResults).map(([key, value]) =>
    [key, /^(plugin_sdk|plugin_ui|sdk)_/u.test(key) ? '' : value]));
  assert.throws(() => operation.admitNpmGraphResult(inputs, cliOnly), /npm plugin_sdk publication/u);
  const refused = { ...cliOnly, public_sdk_refusal: 'not approved' };
  assert.equal(operation.admitNpmGraphResult(inputs, refused), refused);
  assert.throws(() => operation.admitNpmGraphResult(inputs, { ...refused, cli_result: 'failed' }), /npm cli publication/u);
});

test('an SDK refusal stops only the SDK publishers and reaches the npm result', async () => {
  const { parse } = await import('yaml');
  const read = async (name) => parse(await readFile(new URL(`../../../.github/workflows/${name}`, import.meta.url), 'utf8'), { merge: true });
  const { on, jobs } = await read('release-npm.yml');
  for (const [id, { if: condition = '' }] of Object.entries(jobs)) {
    assert.equal(condition.includes("needs.release.outputs.public_sdk_refusal == ''"), ['publish-plugin-sdk-pair', 'publish-sdk'].includes(id), id);
  }
  assert.equal(on.workflow_call.outputs.public_sdk_refusal.value, '${{ jobs.release.outputs.public_sdk_refusal }}');
  const alpha = await read('nightly-alpha.yml');
  assert.equal(alpha.on.workflow_dispatch.inputs.approve_public_sdk_release.default, false);
});

test('npm pack jobs can run independently but all selected packs must succeed before publishing', async () => {
  const { parse } = await import('yaml');
  const { evaluate } = await import('../../release/releaseConditionsTestkit.mjs');
  const { jobs } = parse(await readFile(new URL('../../../.github/workflows/release-npm.yml', import.meta.url), 'utf8'));
  const cli = jobs['pack_cli'];
  const sdk = jobs['pack_public_sdks'];
  assert.ok(cli && sdk, 'CLI and public SDK artifacts need independent pack jobs');
  assert.ok(!cli.needs.includes('pack_public_sdks') && !sdk.needs.includes('pack_cli'));
  const metadata = (pack_cli, pack_public_sdks) => ({ result: 'success', outputs: { pack_cli, pack_public_sdks } });
  for (const [cliSelected, sdkSelected] of [[true, true], [true, false], [false, true], [false, false]]) {
    const prepare = metadata(String(cliSelected), String(sdkSelected));
    for (const cliResult of ['success', 'failure', 'cancelled', 'skipped']) {
      for (const sdkResult of ['success', 'failure', 'cancelled', 'skipped']) {
        const needs = { prepare, 'pack_cli': { result: cliResult }, 'pack_public_sdks': { result: sdkResult } };
        assert.equal(evaluate(jobs.release.if, {}, needs),
          cliResult === (cliSelected ? 'success' : 'skipped') && sdkResult === (sdkSelected ? 'success' : 'skipped'),
          JSON.stringify({ cliSelected, sdkSelected, cliResult, sdkResult }));
      }
    }
  }
  for (const [id, job] of Object.entries(jobs)) {
    if (!job.permissions?.['id-token']) continue;
    assert.ok(job.needs.includes('release'), id);
    assert.match(job.if, /needs[.]release[.]result == 'success'/u, id);
  }
  assert.equal(jobs.release.outputs.public_sdk_refusal, '${{ needs.pack_public_sdks.outputs.public_sdk_refusal }}');
});
