import assert from 'node:assert/strict';
import childProcess, { execFileSync, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { renderIndexedBundledDeclaration } from '../../apps/cli/src/plugins/projection/registry/builtIn/declarationAssetFormat.mjs';
import { finalizeFrozenCommit, runCommitGate } from './commitGate.mjs';
import { checkCommitGeneratedOutputFreshness, checkRollingGeneratedFreshness, renderRegisteredGeneratedOutputs } from './commitTreeEntryLoads.mjs';
import { withCommittedCommitGate } from './commitGateBootstrap.mjs';
import { commitGateLockPath, withCommitLock } from './commitWriterLock.mjs';

const gate = fileURLToPath(new URL('./commitGate.mjs', import.meta.url));
const privateIndex = fileURLToPath(new URL('../git/commitFromPrivateIndex.mjs', import.meta.url));
const lockModule = new URL('./commitWriterLock.mjs', import.meta.url);
const wrapper = fileURLToPath(new URL('../../.project/scripts/p03/cw-head/commit-partial.sh', import.meta.url));

function runPublisher(repo, candidate, ref = 'refs/heads/main', env = process.env) {
  return spawnSync(process.execPath, [gate, '--candidate=' + candidate, '--ref=' + ref], { cwd: repo, env, encoding: 'utf8' });
}

function allowFixtureCapture(t) {
  const nativeSpawnSync = childProcess.spawnSync;
  const disk = t.mock.method(childProcess, 'spawnSync', (command, args, options) => command === 'df'
    ? { status: 0, stdout: 'fixture 67108864 0 67108864 0% /\n' }
    : nativeSpawnSync(command, args, options));
  syncBuiltinESMExports();
  t.after(() => { disk.mock.restore(); syncBuiltinESMExports(); });
}

function fixture(t, files = {}) {
  const repo = mkdtempSync(join(tmpdir(), 'happier-publication-'));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  const write = (name, bytes) => {
    mkdirSync(dirname(join(repo, name)), { recursive: true });
    writeFileSync(join(repo, name), bytes);
  };
  git('init', '-qb', 'main');
  git('config', 'user.name', 'Commit Fixture');
  git('config', 'user.email', 'commit@example.invalid');
  const migration = 'apps/server/prisma/migrations/20261208110000_first/migration.sql';
  write(migration, 'SELECT 1;\n');
  write('shared.txt', 'original\n');
  for (const [name, bytes] of Object.entries(files)) write(name, bytes);
  git('add', '--all');
  git('commit', '-qm', 'base');
  const base = git('rev-parse', 'HEAD');
  const message = 'fix(tooling): publish\n\nLane: FIXTURE\n';
  const commit = (name, bytes, commitMessage = message) => {
    write(name, bytes);
    git('add', '--', name);
    return git('commit-tree', git('write-tree'), '-p', base, '-m', commitMessage);
  };
  const publish = (candidate, ref) => runPublisher(repo, candidate, ref);
  return { repo, git, base, migration, commit, publish };
}

test('SDK projections follow source publication without a publication worker', async t => {
  allowFixtureCapture(t);
  const generator = 'packages/plugin-sdk/scripts/apiSurfaceCli.mjs';
  const projection = 'packages/plugin-sdk/API.md';
  const body = value => `
    import { writeFileSync } from 'node:fs';
    writeFileSync(${JSON.stringify(projection)}, ${JSON.stringify(`export default "${value}";\n`)});
  `;
  const manifestGenerator = 'apps/cli/scripts/build-owned/generateBundledPluginEntries.ts';
  const failureWriter = new URL('./bundledPluginPublicationFailure.mjs', import.meta.url).href;
  const manifestAsset = 'apps/cli/assets/bundled-plugin-manifests/design.json';
  const manifestBytes = renderIndexedBundledDeclaration({
    summary: { v: 1, manifest: {}, inputHintsByActionId: {},
      declarationDigest: 'fixture', canonicalDeclarationDigest: 'fixture' },
    inputSchema: { valuesByActionId: {} }, resultSchema: { valuesByActionId: {} },
  });
  const manifestWriter = broken => `
    import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
    import { dirname, join } from 'node:path';
    import { writeBundledPluginPublicationFailures } from ${JSON.stringify(failureWriter)};
    const output = process.argv[process.argv.indexOf('--daemon-output-root') + 1];
    if (!process.argv.includes('--daemon-output-root')) {
      const source = readFileSync('packages/plugins/design/src/manifest.ts', 'utf8');
      if (source.includes('updated')) {
        class BundledManifestDriftError extends Error {
          name = 'BundledManifestDriftError';
        }
        throw new BundledManifestDriftError('generated manifest is stale: ${manifestAsset}');
      }
    } else if (${broken}) {
      writeBundledPluginPublicationFailures(output, [{
        packageName: '@happier-dev/plugins-design', pluginId: 'happier.design',
        diagnostic: { code: 'plugin_manifest_invalid', message: 'Fixture manifest failure' },
      }]);
    } else {
      const file = join(output, ${JSON.stringify(manifestAsset)});
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, ${JSON.stringify(manifestBytes)});
      writeBundledPluginPublicationFailures(output, []);
    }
  `;
  const { repo, git, base, commit } = fixture(t, {
    [generator]: body('before'),
    [projection]: 'export default "before";\n',
    'apps/cli/package.json': '{"name":"@fixture/cli"}',
    'packages/plugins/design/package.json': '{"name":"@happier-dev/plugins-design"}',
    'packages/plugins/design/src/manifest.ts': 'export const manifestVersion = "original";',
    'apps/cli/src/plugins/projection/registry/builtIn/declarationAssetFormat.mjs': readFileSync(new URL(
      '../../apps/cli/src/plugins/projection/registry/builtIn/declarationAssetFormat.mjs', import.meta.url)),
    [manifestGenerator]: manifestWriter(false),
    [manifestAsset]: manifestBytes,
    'packages/plugin-sdk/package.json': '{"name":"@happier-dev/plugin-sdk"}',
    'packages/cli-common/package.json': '{"name":"@happier-dev/cli-common"}',
    'packages/cli-common/registerSourceRuntime.mjs': 'export {};',
    'packages/protocol/package.json': '{"name":"@happier-dev/protocol"}',
    'packages/protocol/scripts/generate-embedded-feature-policies.mjs': 'export function writeEmbeddedFeaturePolicies() {}',
  });
  git('branch', '-m', 'v0.3');
  const origin = join(repo, 'fixture-origin.git');
  git('init', '--bare', '-qb', 'v0.3', origin);
  git('remote', 'add', 'origin', origin);
  git('push', '-q', 'origin', 'HEAD');
  commit(generator, body('after'));
  commit(projection, 'export default "lane copy";\n');
  const packet = git('commit-tree', git('write-tree'), '-p', base,
    '-m', 'fix: SDK API input\n\nLane: FIXTURE');
  let workerCalls = 0;
  const published = await finalizeFrozenCommit({ repo, candidate: packet }, undefined, undefined, async () => {
    workerCalls++;
    return { generated: [] };
  });
  assert.equal(workerCalls, 0, 'ordinary publication must not render SDK outputs');
  assert.ok(published.commit, JSON.stringify(published));
  assert.equal(git('diff', '--name-only', base, 'HEAD'), generator);
  assert.equal(git('show', `HEAD:${projection}`), 'export default "before";');

  git('read-tree', 'HEAD');
  writeFileSync(join(repo, projection), 'export default "before";\n');
  const { rollingGenerated } = await import('./commitPackageTypecheck.mjs');
  assert.equal(await rollingGenerated(repo), 0);
  const followup = git('rev-parse', 'HEAD');
  assert.equal(git('rev-parse', 'HEAD^'), published.commit);
  assert.equal(git('diff', '--name-only', 'HEAD^', 'HEAD'), projection);
  assert.equal(git('show', `HEAD:${projection}`), 'export default "after";');
  assert.equal(git('ls-remote', 'origin', 'refs/heads/v0.3').split('\t')[0], followup);
  assert.equal(await rollingGenerated(repo), 0);
  assert.equal(git('rev-parse', 'HEAD'), followup);

  git('read-tree', followup);
  const manifestSource = 'packages/plugins/design/src/manifest.ts';
  commit(manifestSource, 'export const manifestVersion = "updated";');
  commit(generator, body('independent'));
  const historical = git('commit-tree', git('write-tree'), '-p', followup,
    '-m', 'fix: independently update SDK and plugin inputs\n\nLane: FIXTURE');
  // Simulate a source publication predating inline product generation.
  git('update-ref', 'HEAD', historical, followup);
  git('push', '-q', 'origin', 'HEAD');

  assert.equal(await rollingGenerated(repo), 0);
  const informational = git('rev-parse', 'HEAD');
  assert.equal(git('rev-parse', 'HEAD^'), historical);
  assert.equal(git('diff', '--name-only', historical, informational), projection);
  assert.equal(git('show', `HEAD:${projection}`), 'export default "independent";');

  const productReport = await checkRollingGeneratedFreshness({ repo, base: followup, tree: historical,
    paths: [manifestSource, generator], env: process.env, rollingOwnsOutputs: true });
  assert.deepEqual(productReport, { check: 'bundled plugin manifest freshness',
    findings: [`generated manifest is stale: ${manifestAsset}`] });
  assert.equal(git('ls-remote', 'origin', 'refs/heads/v0.3').split('\t')[0], informational);
});

const actionFamiliesWriter = 'packages/protocol/scripts/generateActionSpecFamilies.mjs';
const actionFamiliesOutputs = [
  'packages/protocol/src/actions/actionSpecFamilies.generated.ts',
  'packages/protocol/src/actions/actionSpecFamiliesAsync.generated.ts',
  'packages/protocol/src/actions/actionRpcRegistrations.generated.ts',
];

for (const outcome of ['passes', 'renderer removes a row', 'authored syntax fails', 'generated syntax fails', 'generator fails', 'publishing is interrupted', 'unrelated parent change', 'renderer input change']) {
  test('local runtime projections when ' + outcome, async t => {
    allowFixtureCapture(t);
    const policy = 'packages/protocol/src/actions/actionSpecs.ts';
    const approval = 'packages/protocol/src/tools/autoApprovedNames.generated.ts';
    const authored = 'packages/plugin-sdk/src/machineSetup.ts';
    const browser = 'packages/plugin-sdk/src/index.browser.ts';
    const toolchain = 'packages/plugin-sdk/src/ui/build/publicToolchainCompatibility.generated.ts';
    const toolchainWriter = 'packages/plugin-sdk/scripts/generatePublicToolchainCompatibility.mjs';
    const toolchainInput = 'packages/protocol/src/plugins/publicToolchainFactsV1.ts';
    const catalogWriter = 'packages/plugin-sdk/scripts/projectCatalogMetadata.mjs';
    const browserWriter = 'packages/plugin-sdk/scripts/apiSurfaceCli.mjs';
    const removing = outcome === 'renderer removes a row';
    const current = 'export const actionId = "fixture.added";\n';
    const previous = removing ? current + 'export const retired = true;\n' : 'export const actionId = "fixture.old";\n';
    const { repo, git, base, commit } = fixture(t, {
      [policy]: 'export const safety = "safe";\n',
      [approval]: 'export const autoApprovedNames = ["fixture"];\n',
      [authored]: 'export const originalName = 1;\n',
      [browser]: "export { originalName } from './machineSetup.js';\n",
      ...Object.fromEntries(actionFamiliesOutputs.map(path => [path, previous])),
      [actionFamiliesWriter]: `
        import { readFileSync } from 'node:fs';
        import { fileURLToPath } from 'node:url';
        export function renderCatalogOutputs() {
          const policy = readFileSync(new URL('../src/actions/actionSpecs.ts', import.meta.url), 'utf8');
          const id = policy.includes('require_approval') ? 'fixture.added' : 'fixture.old';
          return new Map(${JSON.stringify(actionFamiliesOutputs)}.map(path => [
            fileURLToPath(new URL('../' + path.substring('packages/protocol/'.length), import.meta.url)),
            'export const actionId = ' + JSON.stringify(id) + ';\\n',
          ]));
        }
      `,
      [toolchainInput]: 'export const version = 1;\n',
      [toolchain]: 'export const version = 1;\n',
      [toolchainWriter]: `
        import { readFileSync, writeFileSync } from 'node:fs';
        const path = relative => new URL('../../../' + relative, import.meta.url);
        if (!process.argv.includes('--write-source-output')) process.exit(1);
        writeFileSync(path(${JSON.stringify(toolchain)}), readFileSync(path(${JSON.stringify(toolchainInput)})));
      `,
      [browserWriter]: `
        import { readFileSync } from 'node:fs';
        import { join } from 'node:path';
        export async function projectTrackedBrowserSource({ packageRoot }) {
          const authored = readFileSync(join(packageRoot, 'src/machineSetup.ts'), 'utf8');
          const name = authored.includes('newName') ? 'newName' : 'originalName';
          return "export { " + name + " } from './machineSetup.js';\\n";
        }
      `,
      [catalogWriter]: `
        import { readFileSync } from 'node:fs';
        import { join } from 'node:path';
        export async function projectCatalogMetadata({ repoRoot }) {
          const policy = readFileSync(join(repoRoot, ${JSON.stringify(policy)}), 'utf8');
          if (policy.includes('unrenderable')) throw new Error('fixture Action catalog failure');
          if (policy.includes('malformed')) return { outputs: new Map([[join(repoRoot, ${JSON.stringify(approval)}), 'export const broken = ;']]) };
          const output = policy.includes('"safe"') ? '["fixture"]' : '[]';
          return { outputs: new Map([[join(repoRoot, ${JSON.stringify(approval)}),
            'export const autoApprovedNames = ' + output + ';\\n']]) };
        }
      `,
      'packages/plugin-sdk/package.json': '{"name":"@happier-dev/plugin-sdk"}',
      'packages/protocol/package.json': '{"name":"@happier-dev/protocol"}',
      'packages/cli-common/package.json': '{"name":"@happier-dev/cli-common"}',
      'packages/cli-common/registerSourceRuntime.mjs': 'export {};',
      'packages/protocol/scripts/generate-embedded-feature-policies.mjs': 'export function writeEmbeddedFeaturePolicies() {}',
    });
    const ref = 'refs/heads/v0.3';
    if (removing) {
      const [clean, dirty, supplied] = actionFamiliesOutputs;
      git('branch', '-m', 'v0.3');
      commit(policy, 'export const safety = "require_approval";\n');
      commit(supplied, current);
      const patchFile = join(repo, '.git', 'source.patch');
      const messageFile = join(repo, '.git', 'message');
      writeFileSync(patchFile, git('diff', '--cached', base) + '\n');
      writeFileSync(messageFile, 'fix: remove retired Action\n\nLane: FIXTURE\n');
      git('read-tree', base);
      writeFileSync(join(repo, supplied), previous);
      const draft = previous + 'export const draft = true;\n';
      writeFileSync(join(repo, dirty), draft);
      const { commitFromPrivateIndex } = await import('../git/commitFromPrivateIndex.mjs');
      const landed = await commitFromPrivateIndex({ cwd: repo, patchFile, messageFile, laneBase: base });
      for (const path of actionFamiliesOutputs) {
        assert.equal(git('show', landed + ':' + path), current.trim());
        assert.equal(git('show', ':' + path), current.trim());
      }
      assert.equal(readFileSync(join(repo, dirty), 'utf8'), draft);
      assert.equal(readFileSync(join(repo, supplied), 'utf8'), previous);
      assert.equal(readFileSync(join(repo, clean), 'utf8'), current);
      return;
    }
    git('update-ref', ref, base);
    const safety = outcome === 'generator fails' || outcome === 'authored syntax fails' ? 'unrenderable'
      : outcome === 'generated syntax fails' ? 'malformed' : 'require_approval';
    commit(policy, 'export const safety = ' + JSON.stringify(safety) + ';\n');
    commit(toolchainInput, 'export const version = 2;\n');
    if (outcome === 'authored syntax fails') commit('apps/ui/fixture.test.tsx', "import { t } from './one';\nimport { t } from './two';\n");
    const candidate = commit(authored, 'export const newName = 1;\n');
    const interrupted = outcome === 'publishing is interrupted';
    const publish = () => finalizeFrozenCommit({ repo, candidate, ref }, interrupted
      ? () => { throw new Error('fixture publication interrupted'); }
      : undefined);
    if (outcome === 'authored syntax fails' || outcome === 'generated syntax fails') {
      const result = await publish();
      assert.equal(result.gate?.check, 'syntax');
      assert.ok(result.gate.findings.some(finding => finding.includes(
        outcome === 'authored syntax fails' ? 'Duplicate import binding: t' : approval)));
      assert.equal(git('rev-parse', ref), base);
      return;
    }
    if (outcome === 'generator fails') {
      const result = await publish();
      assert.equal(result.gate?.check, 'runtime generated outputs');
      assert.match(result.gate.findings.join('\n'), /fixture Action catalog failure/u);
      assert.equal(git('rev-parse', ref), base);
      return;
    }
    if (interrupted) {
      await assert.rejects(publish, /fixture publication interrupted/u);
      assert.equal(git('rev-parse', ref), base);
    }
    let expectedParent = base;
    let turns = 0;
    const log = t.mock.method(console, 'error');
    if (outcome === 'unrelated parent change' || outcome === 'renderer input change') {
      git('read-tree', base);
      expectedParent = outcome === 'unrelated parent change'
        ? commit('unrelated/tsconfig.json', '{"compilerOptions":{"strict":true}}')
        : commit('packages/protocol/scripts/generate-embedded-feature-policies.mjs', 'export function writeEmbeddedFeaturePolicies() { return; }');
    }
    const result = await finalizeFrozenCommit({ repo, candidate, ref }, undefined, async (_, run) => {
      if (++turns === 1 && expectedParent !== base) git('update-ref', ref, expectedParent, base);
      return await run();
    });
    assert.ok(result.commit, JSON.stringify(result));
    assert.equal(git('rev-parse', ref + '^'), expectedParent);
    if (expectedParent !== base) {
      const segments = log.mock.calls.map(({ arguments: [line] }) => String(line))
        .filter(line => line.startsWith('HAPPIER_COMMIT_PUBLICATION_SEGMENT'))
        .map(line => JSON.parse(line.slice(line.indexOf('\t') + 1)));
      assert.equal(turns, 2, 'new compiler config requires an outside replay');
      assert.equal(segments.filter(row => row.segment === 'runtime-generated').length,
        outcome === 'unrelated parent change' ? 1 : 2);
      assert.equal(segments.filter(row => row.check === 'local import closure').length,
        outcome === 'unrelated parent change' ? 2 : 1);
      assert.equal(segments.filter(row => row.check === 'syntax').length, 1);
      assert.equal(segments.filter(row => row.check === 'missing names').length, 1);
    }
    assert.equal(git('show', ref + ':' + approval), 'export const autoApprovedNames = [];');
    for (const path of actionFamiliesOutputs) {
      assert.equal(git('show', ref + ':' + path), 'export const actionId = "fixture.added";');
    }
    assert.equal(git('show', ref + ':' + toolchain), 'export const version = 2;');
    assert.equal(git('show', ref + ':' + browser), "export { newName } from './machineSetup.js';");
  });
}

test('rolling generated publication keeps its first lock turn after unrelated HEAD movement', async t => {
  const projection = 'packages/plugin-sdk/API.md';
  const { repo, git, base, commit } = fixture(t, { [projection]: 'old docs' });
  git('branch', '-m', 'v0.3');
  const generated = commit(projection, 'new docs');
  git('read-tree', base);
  const winner = commit('elsewhere.md', 'unrelated source publication');
  let turns = 0;
  const result = await finalizeFrozenCommit({ repo, candidate: generated, rollingGeneratedOutputs: true,
    rollingGeneratedInputs: ['packages/plugin-sdk/scripts/apiSurfaceCli.mjs'] }, undefined, async (_, publish) => {
    if (++turns === 1) git('update-ref', 'HEAD', winner, base);
    return await publish();
  });
  assert.equal(turns, 1);
  assert.ok(result.commit, JSON.stringify(result));
  assert.equal(git('rev-parse', 'HEAD^'), winner);
  assert.equal(git('show', 'HEAD:' + projection), 'new docs');
});

for (const change of ['add', 'delete']) {
  test('Protocol source ' + change + ' reuses the export check on its first publication turn', async t => {
    allowFixtureCapture(t);
    const path = 'packages/protocol/src/actions/fixture.ts';
    const { repo, git, base, commit } = fixture(t, {
      ...(change === 'delete' ? { [path]: 'export const original = 1;' } : {}),
      'packages/protocol/package.json': '{"name":"@happier-dev/protocol"}',
      'packages/cli-common/package.json': '{"name":"@happier-dev/cli-common"}',
      'packages/cli-common/registerSourceRuntime.mjs': 'export {};',
      'packages/protocol/scripts/generate-embedded-feature-policies.mjs': 'export function writeEmbeddedFeaturePolicies() {}',
      'packages/protocol/scripts/generate-exports.mjs': 'export {};',
      'packages/protocol/scripts/hostProvidedModules.mjs': `
        export const HOST_PROVIDED_SUBPATHS_FILE = 'src/plugins/ui/hostProvidedProtocolSubpaths.generated.ts';
        export const HOST_PROVIDED_MODULES_FILE = 'src/plugins/ui/hostProvidedProtocolModules.generated.ts';
        export const HOST_PROVIDED_MODULE_LOADERS_FILE = 'src/plugins/ui/hostProvidedProtocolModuleLoaders.generated.ts';
      `,
    });
    git('branch', '-m', 'v0.3');
    if (change === 'delete') git('update-index', '--force-remove', '--', path);
    const candidate = change === 'add' ? commit(path, 'export const added = 1;')
      : git('commit-tree', git('write-tree'), '-p', base, '-m', 'fix: remove Protocol module\n\nLane: FIXTURE');
    git('read-tree', base);
    const winner = commit('elsewhere.md', 'unrelated source publication');
    let turns = 0;
    const result = await finalizeFrozenCommit({ repo, candidate }, undefined, async (_, publish) => {
      if (++turns === 1) git('update-ref', 'HEAD', winner, base);
      return await publish();
    });
    assert.ok(result.commit, JSON.stringify(result));
    assert.equal(turns, 1);
    assert.equal(git('rev-parse', 'HEAD^'), winner);
    assert.equal(git('diff', '--name-status', 'HEAD^', 'HEAD'), (change === 'add' ? 'A' : 'D') + '\t' + path);
  });
}

test('the rolling publisher names a runtime file submitted with informational output', async t => {
  const map = 'packages/plugin-sdk/src/actions/actionTypeMap.generated.ts';
  const api = 'packages/plugin-sdk/API.md';
  const { repo, git, base, commit } = fixture(t, { [map]: 'export type Before = string;', [api]: 'old docs' });
  const ref = 'refs/heads/v0.3';
  git('update-ref', ref, base);
  commit(map, 'export type After = string;');
  const candidate = commit(api, 'sound docs');
  const result = await finalizeFrozenCommit({ repo, candidate, ref, rollingGeneratedOutputs: true });
  assert.equal(result.gate?.verdict, 'refused', JSON.stringify(result));
  assert.ok(result.gate.findings.some(finding => finding.includes(map)));
  assert.equal(git('rev-parse', ref), base);
});

test('a public SDK rename can land with its required generated browser export', async t => {
  allowFixtureCapture(t);
  const producer = 'packages/plugin-sdk/src/machineSetup.ts';
  const browser = 'packages/plugin-sdk/src/index.browser.ts';
  const { repo, git, base, commit } = fixture(t, {
    [producer]: 'export const originalName = 1;\n',
    [browser]: "export { originalName } from './machineSetup.js';\n",
    'packages/plugin-sdk/package.json': '{"name":"@happier-dev/plugin-sdk"}',
    'packages/plugin-sdk/scripts/apiSurfaceCli.mjs': `
      import { readFileSync } from 'node:fs';
      import { join } from 'node:path';
      export function projectTrackedBrowserSource({ packageRoot }) {
        const name = /export const (\\w+)/u.exec(readFileSync(join(packageRoot, 'src/machineSetup.ts'), 'utf8'))[1];
        return "export { " + name + " } from './machineSetup.js';\\n";
      }
    `,
  });
  const ref = 'refs/heads/v0.3';
  git('update-ref', ref, base);
  commit(producer, 'export const newName = 1;\n');
  const candidate = commit(browser, "export { newName } from './machineSetup.js';\n");
  git('read-tree', base);
  const parent = commit('unrelated.txt', 'first concurrent writer');
  let turns = 0;
  const result = await finalizeFrozenCommit({ repo, candidate, ref }, undefined, async (_options, run) => {
    if (turns++ === 0) git('update-ref', ref, parent, base);
    return await run();
  });
  assert.ok(result.commit, JSON.stringify(result));
  assert.equal(turns, 1);
  assert.equal(git('rev-parse', ref + '^'), parent);
  assert.equal(git('show', ref + ':' + browser), "export { newName } from './machineSetup.js';");
});

for (const intervening of ['unrelated file', 'generator source', 'archive attributes']) {
  test('rolling generated bytes after HEAD changes ' + intervening, async t => {
    allowFixtureCapture(t);
    const generator = 'packages/plugin-sdk/scripts/apiSurfaceCli.mjs';
    const archiveInput = 'packages/plugin-sdk/archive-input.txt';
    const projection = 'packages/plugin-sdk/API.md';
    const { repo, git, base, commit } = fixture(t, {
      [generator]: 'export {};',
      [archiveInput]: 'present\n',
      [projection]: 'before\n',
      'packages/plugin-sdk/package.json': '{"name":"@happier-dev/plugin-sdk"}',
      'packages/cli-common/package.json': '{"name":"@happier-dev/cli-common"}',
      'packages/cli-common/registerSourceRuntime.mjs': 'export {};',
      'packages/protocol/package.json': '{"name":"@happier-dev/protocol"}',
      'packages/protocol/scripts/generate-embedded-feature-policies.mjs': 'export function writeEmbeddedFeaturePolicies() {}',
    });
    const calls = join(repo, 'rendered');
    const advance = join(repo, 'advance');
    const body = [
      "import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';",
      "import { execFileSync } from 'node:child_process';",
      'const calls = ' + JSON.stringify(calls) + ';',
      'const advance = ' + JSON.stringify(advance) + ';',
      'if (!existsSync(calls)) {',
      '  const { before, after } = JSON.parse(readFileSync(advance, "utf8"));',
      '  execFileSync("git", ["update-ref", "refs/heads/v0.3", after, before], { cwd: ' + JSON.stringify(repo) + ' });',
      '}',
      'appendFileSync(calls, "rendered\\n");',
      'const output = existsSync(' + JSON.stringify(archiveInput) + ') ? "after" : "after-archive-move";',
      'writeFileSync(new URL("../API.md", import.meta.url), output + "\\n");',
    ].join('\n');
    const source = commit(generator, body);
    if (intervening === 'generator source') commit(generator, body.replace('"after"', '"after-input-move"'));
    else if (intervening === 'archive attributes') commit('.gitattributes', '/' + archiveInput + ' export-ignore\n');
    else {
      writeFileSync(join(repo, 'shared.txt'), 'unrelated concurrent edit\n');
      git('add', '--', 'shared.txt');
    }
    const after = git('commit-tree', git('write-tree'), '-p', source, '-m', 'Concurrent unrelated change');
    writeFileSync(advance, JSON.stringify({ before: source, after }));
    git('branch', '-m', 'v0.3');
    git('update-ref', 'HEAD', source, base);
    git('read-tree', source);
    const { rollingGenerated } = await import('./commitPackageTypecheck.mjs');
    assert.equal(await rollingGenerated(repo, { post: () => {} }), 0);
    const unchanged = intervening === 'unrelated file';
    assert.equal(readFileSync(calls, 'utf8'), 'rendered\n'.repeat(unchanged ? 1 : 2));
    assert.equal(git('rev-parse', 'HEAD^'), after);
    const output = {
      'unrelated file': 'after',
      'generator source': 'after-input-move',
      'archive attributes': 'after-archive-move',
    }[intervening];
    assert.equal(git('show', 'HEAD:' + projection), output);
    if (unchanged) assert.equal(git('show', 'HEAD:shared.txt'), 'unrelated concurrent edit');
  });
}

test('website Action catalog follows source publication without a publication worker', async t => {
  allowFixtureCapture(t);
  const keyboard = 'apps/ui/sources/keyboard/rollingFixture.txt';
  const catalog = 'apps/website/src/r11/generated/actions-catalog.js';
  const { repo, git, base, commit } = fixture(t, {
    [keyboard]: 'export default "before";\n',
    [catalog]: 'export default "before";\n',
    'apps/website/package.json': '{"name":"@fixture/website"}',
    'packages/cli-common/package.json': '{"name":"@happier-dev/cli-common"}',
    'packages/cli-common/registerSourceRuntime.mjs': 'export {};',
    'packages/protocol/package.json': '{"name":"@happier-dev/protocol"}',
    'packages/protocol/scripts/generate-embedded-feature-policies.mjs': 'export function writeEmbeddedFeaturePolicies() {}',
    'apps/website/scripts/generate-actions-catalog.mjs': `
      import { execFileSync } from 'node:child_process';
      import { appendFileSync, copyFileSync } from 'node:fs';
      copyFileSync(${JSON.stringify(keyboard)}, ${JSON.stringify(catalog)});
      if (process.env.ROLLING_FIXTURE_LOG) appendFileSync(process.env.ROLLING_FIXTURE_LOG, 'render\\n');
      const { ROLLING_FIXTURE_REPO: repo, ROLLING_FIXTURE_PARENT: parent, ROLLING_FIXTURE_NEXT: next,
        ROLLING_FIXTURE_FAIL: fail } = process.env;
      if (fail) throw new Error('fixture catalog generator failed');
      if (next) {
        const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
        if (git('rev-parse', 'HEAD') === parent) git('update-ref', 'HEAD', next, parent);
      }
    `,
  });
  git('branch', '-m', 'v0.3');
  const origin = join(repo, 'fixture-origin.git');
  git('init', '--bare', '-qb', 'v0.3', origin);
  git('remote', 'add', 'origin', origin);
  git('push', '-q', 'origin', 'HEAD');
  const candidate = commit(keyboard, 'export default "first";\n');
  commit(catalog, 'export default "lane copy";\n');
  const packet = git('commit-tree', git('write-tree'), '-p', base, '-m', 'fix: keyboard input\n\nLane: FIXTURE');
  let workerCalls = 0;
  const published = await finalizeFrozenCommit({ repo, candidate: packet }, undefined, undefined, async () => {
    workerCalls++;
    return { generated: [] };
  });
  assert.ok(published.commit, JSON.stringify(published));
  assert.equal(workerCalls, 0);
  assert.equal(git('show', `HEAD:${catalog}`), 'export default "before";');
  assert.equal(git('rev-parse', 'HEAD^'), base);
  assert.equal(git('show', `HEAD:${keyboard}`), git('show', `${candidate}:${keyboard}`));

  const { rollingGenerated } = await import('./commitPackageTypecheck.mjs');
  git('read-tree', 'HEAD');
  writeFileSync(join(repo, catalog), 'export default "before";\n');
  const renderLog = join(repo, 'fixture-renders');
  assert.equal(await rollingGenerated(repo, { env: { ...process.env, ROLLING_FIXTURE_LOG: renderLog } }), 0);
  assert.equal(readFileSync(join(repo, catalog), 'utf8'), 'export default "first";\n');
  assert.equal(readFileSync(renderLog, 'utf8'), 'render\n');
  const followup = git('rev-parse', 'HEAD');
  assert.equal(git('rev-parse', 'HEAD^'), published.commit);
  assert.equal(git('diff', '--name-only', 'HEAD^', 'HEAD'), catalog);
  assert.equal(git('show', `HEAD:${catalog}`), git('show', `HEAD:${keyboard}`));
  assert.equal(git('ls-remote', 'origin', 'refs/heads/v0.3').split('\t')[0], followup);
  assert.equal(await rollingGenerated(repo), 0);
  assert.equal(git('rev-parse', 'HEAD'), followup);

  const nextInput = value => {
    const parent = git('rev-parse', 'HEAD');
    git('read-tree', parent);
    commit(keyboard, `export default "${value}";\n`);
    return git('commit-tree', git('write-tree'), '-p', parent, '-m', 'fix: concurrent keyboard input\n\nLane: FIXTURE');
  };
  const beforeRace = nextInput('before race');
  git('update-ref', 'HEAD', beforeRace, followup);
  const winner = nextInput('after race');
  assert.equal(await rollingGenerated(repo, { env: { ...process.env, ROLLING_FIXTURE_REPO: repo,
    ROLLING_FIXTURE_PARENT: beforeRace, ROLLING_FIXTURE_NEXT: winner } }), 0);
  assert.equal(git('rev-parse', 'HEAD^'), winner);
  assert.equal(git('show', `HEAD:${catalog}`), 'export default "after race";');
  const lastGood = git('rev-parse', 'HEAD');
  assert.equal(git('ls-remote', 'origin', 'refs/heads/v0.3').split('\t')[0], lastGood);

  const failedInput = nextInput('generator failure');
  git('update-ref', 'HEAD', failedInput, lastGood);
  const posts = [];
  assert.equal(await rollingGenerated(repo, { env: { ...process.env, ROLLING_FIXTURE_FAIL: '1' },
    post: entry => posts.push(entry) }), 75);
  assert.equal(git('rev-parse', 'HEAD'), failedInput);
  assert.equal(git('ls-remote', 'origin', 'refs/heads/v0.3').split('\t')[0], lastGood);
  assert.equal(posts.length, 1);
  assert.match(posts[0], /P03 ORCH.*Rolling generated outputs RED/u);
  assert.match(posts[0], /fixture catalog generator failed/u);
  const nextFailedInput = nextInput('still failing');
  git('update-ref', 'HEAD', nextFailedInput, failedInput);
  const failureEnv = { ...process.env, ROLLING_FIXTURE_FAIL: '1' };
  const post = entry => posts.push(entry);
  assert.equal(await rollingGenerated(repo, { env: failureEnv, post }), 75);
  assert.equal(posts.length, 1, 'a continuous failure should only post once');
  assert.doesNotMatch(posts[0], /FIXTURE \(act\)/u);
  assert.equal(await rollingGenerated(repo), 0);
  const recovered = git('rev-parse', 'HEAD');
  const failedAgain = nextInput('new failure after recovery');
  git('update-ref', 'HEAD', failedAgain, recovered);
  assert.equal(await rollingGenerated(repo, { env: failureEnv, post }), 75);
  assert.equal(posts.length, 2, 'a new failure after recovery should post again');
});

for (const [indirect, staleCopy] of [[false, false], [true, false], [false, true]]) {
  test('a bundled plugin locale edit (' + (indirect ? 'manifest import' : 'Resource') + ') publishes both product outputs or reports stale bytes (' + staleCopy + ')', async t => {
    allowFixtureCapture(t);
    const input = indirect ? 'packages/plugins/design/src/copy.ts' : 'packages/plugins/design/src/i18n/en.json';
    const moduleSource = value => indirect ? 'export default ' + value + ';' : value;
    const map = 'apps/ui/sources/text/bundledPluginTranslations/en.generated.ts';
    const keys = 'apps/ui/sources/text/bundledPluginTranslationKeys.generated.ts';
    const { repo, git, base, commit } = fixture(t, {
      [input]: moduleSource('{"design.before":"Old"}'),
      [map]: 'export const BUNDLED_PLUGIN_TRANSLATIONS = { "design.before": "Old" };',
      [keys]: 'export const BUNDLED_PLUGIN_TRANSLATION_KEYS = ["design.before"];',
      'apps/cli/package.json': '{"name":"@fixture/cli"}',
      'apps/ui/package.json': '{"name":"@fixture/ui"}',
      'packages/plugins/design/package.json': '{"name":"@happier-dev/plugins-design"}',
      'packages/plugins/design/src/manifest.ts': indirect
        ? 'export { default as PLUGIN_MANIFEST } from "./copy.js";'
        : 'export const PLUGIN_MANIFEST = {};',
      'packages/cli-common/package.json': '{"name":"@happier-dev/cli-common"}',
      'packages/cli-common/registerSourceRuntime.mjs': 'export {};',
      'packages/protocol/package.json': '{"name":"@happier-dev/protocol"}',
      'packages/protocol/scripts/generate-embedded-feature-policies.mjs': 'export function writeEmbeddedFeaturePolicies() {}',
      'apps/cli/scripts/build-owned/generateBundledPluginEntries.ts': `
        import { readFileSync, writeFileSync } from 'node:fs';
        import { pathToFileURL } from 'node:url';
        const input = ${JSON.stringify(input)};
        const messages = input.endsWith('.ts')
          ? (await import(pathToFileURL(input).href)).default
          : JSON.parse(readFileSync(input, 'utf8'));
        writeFileSync(${JSON.stringify(map)}, 'export const BUNDLED_PLUGIN_TRANSLATIONS = ' + JSON.stringify(messages) + ';');
        writeFileSync(${JSON.stringify(keys)}, 'export const BUNDLED_PLUGIN_TRANSLATION_KEYS = ' + JSON.stringify(Object.keys(messages)) + ';');
      `,
    });
    const ref = 'refs/heads/v0.3';
    git('update-ref', ref, base);
    let candidate = commit(input, moduleSource('{"design.after":"New"}'));
    if (staleCopy) candidate = commit(map, 'export const BUNDLED_PLUGIN_TRANSLATIONS = {};');
    const result = await finalizeFrozenCommit({ repo, candidate, ref });
    if (staleCopy) {
      assert.equal(result.gate?.verdict, 'refused', JSON.stringify(result));
      assert.ok(result.gate.findings.some(finding => finding.includes(map)));
      assert.equal(git('rev-parse', ref), base);
      return;
    }
    assert.ok(result.commit, JSON.stringify(result));
    assert.deepEqual(git('diff', '--name-only', base, result.commit).split('\n'), [keys, map, input].sort());
    assert.match(git('show', result.commit + ':' + map), /"design.after":"New"/u);
    assert.match(git('show', result.commit + ':' + keys), /\["design.after"\]/u);
  });
}

test('a UI translation change shares quick preparation only for the standalone Settings projection', async t => {
  const { publicationRenderScope } = await import('./commitTreeEntryLoads.mjs');
  const locale = 'apps/ui/sources/text/translations/en.ts';
  const page = 'apps/ui/sources/components/reviews/Review.tsx';
  const font = 'apps/ui/sources/assets/fonts/Inter-Regular.ttf';
  const kv = 'apps/server/sources/app/kv/userKvKeyStorage.ts';
  const { repo, git, base } = fixture(t, {
    'apps/server/scripts/schemaSync.ts': 'export {};',
    'apps/ui/scripts/generateSettingsDiscoveryEnglish.ts': 'export {};',
    'apps/server/scripts/generatePublicProfileFontCoverage.mjs': 'export {};',
  });
  const tree = git('rev-parse', base + '^{tree}');
  const scope = paths => publicationRenderScope({ repo, base, tree, paths });
  assert.equal(await scope([page, locale]), 'scoped');
  assert.equal(await scope([page, locale, 'apps/docs/content/docs/organize/session-organization.mdx']), 'scoped');
  assert.equal(await scope([page, locale, 'apps/server/sources/app/billing/registerSupporterRoutes.ts']), 'scoped');
  assert.equal(await scope([locale, 'apps/ui/scripts/generateSettingsDiscoveryEnglish.ts']), 'full');
  assert.equal(await scope([page]), 'none');
  assert.equal(await scope([locale, font]), 'full');
  assert.equal(await scope([locale, kv]), 'full');
  assert.equal(await scope(['apps/ui/sources/.gitattributes']), 'full');
  assert.equal(await scope([locale, 'packages/plugins/design/src/view.ts']), 'full');
});

test('a newly available font generator returns the borrowed Settings seat before generation', async t => {
  allowFixtureCapture(t);
  const { publicationRenderScope, renderRuntimeGeneratedOutputs } = await import('./commitTreeEntryLoads.mjs');
  const output = 'packages/protocol/src/actions/settings/settingsDiscoveryEnglish.generated.ts';
  const { repo, git, base, commit } = fixture(t, {
    'packages/cli-common/package.json': '{"name":"@happier-dev/cli-common"}',
    'packages/cli-common/registerSourceRuntime.mjs': 'export {};',
    'packages/protocol/package.json': '{"name":"@happier-dev/protocol"}',
    'packages/protocol/scripts/generate-embedded-feature-policies.mjs': 'export function writeEmbeddedFeaturePolicies() {}',
    [output]: 'before',
    'apps/ui/scripts/generateSettingsDiscoveryEnglish.ts':
      `import { writeFileSync } from 'node:fs'; writeFileSync('${output}', 'after');`,
  });
  const paths = ['apps/ui/sources/text/translations/en.ts', 'apps/ui/sources/assets/fonts/Inter-Regular.ttf'];
  assert.equal(await publicationRenderScope({ repo, base, tree: base, paths }), 'scoped');
  const render = head => renderRuntimeGeneratedOutputs({
    repo, base, tree: git('rev-parse', head + '^{tree}'), paths, env: process.env, scopedOnly: true,
  });
  assert.deepEqual((await render(base)).files, [[output, 'after']]);
  const head = commit('apps/server/scripts/generatePublicProfileFontCoverage.mjs',
    'throw new Error("unexpected font generation");');
  assert.equal((await render(head)).requiresFullPreparation, true);
});

test('only a single bundled plugin source change can share quick preparation capacity', async t => {
  const { publicationRenderScope } = await import('./commitTreeEntryLoads.mjs');
  const source = 'packages/plugins/design/src/view.ts';
  const manifest = 'packages/plugins/design/package.json';
  const { repo, git, base } = fixture(t, {
    [manifest]: '{"name":"@happier-dev/plugins-design"}',
    'apps/cli/scripts/build-owned/generateBundledPluginEntries.ts': 'export {};',
    'packages/plugins/draft/package.json': JSON.stringify({
      name: '@happier-dev/plugins-draft', happier: { pluginScaffold: { shipping: 'reservation_only' } },
    }),
  });
  const tree = git('rev-parse', base + '^{tree}');
  const scope = paths => publicationRenderScope({ repo, base, tree, paths });
  assert.equal(await scope([source, source.replace('.ts', '.test.ts')]), 'scoped');
  assert.equal(await scope([source, manifest]), 'full');
  assert.equal(await scope([source, source.replace('design', 'other')]), 'full');
  assert.equal(await scope([source, 'packages/protocol/src/index.ts']), 'full');
  assert.equal(await scope([source.replace('design', 'draft')]), 'full');
  assert.equal(await scope([source.replace('design', 'retired')]), 'full');
  assert.equal(await scope(['apps/ui/sources/views/example.ts']), 'none');
});

for (const scenario of ['source only', 'stale copies', 'reuse bundle', 'rerender bundle', 'membership changed',
  'same viewer input', 'changed viewer input', 'expanded viewer input']) {
  test('a source packet must publish or name an outdated product declaration and plugin entry (' + scenario + ')', async t => {
    const staleCopy = scenario === 'stale copies';
    const viewerReplay = scenario.endsWith('viewer input');
    const changedViewer = scenario === 'changed viewer input';
    const expandedViewer = scenario === 'expanded viewer input';
    const retry = viewerReplay || scenario === 'reuse bundle' || scenario === 'rerender bundle' || scenario === 'membership changed';
    allowFixtureCapture(t);
    const input = 'packages/plugins/design/src/manifest.ts';
    const asset = 'apps/cli/assets/bundled-plugin-manifests/design.json';
    const entry = 'apps/ui/sources/agents/registry/generatedBundledPluginEntries.ts';
    const codec = 'apps/cli/src/plugins/projection/registry/builtIn/declarationAssetFormat.mjs';
    const encoded = title => renderIndexedBundledDeclaration({
      summary: { v: 1, manifest: { title }, inputHintsByActionId: {},
        declarationDigest: title, canonicalDeclarationDigest: title },
      inputSchema: { valuesByActionId: {} }, resultSchema: { valuesByActionId: {} },
    });
    const schema = 'apps/server/prisma/schema.prisma';
    const pluginMetadata = 'packages/plugins/design/src/metadata.mjs';
    const renderLog = join(mkdtempSync(join(tmpdir(), 'happier-bundle-replay-')), 'runs');
    t.after(() => rmSync(dirname(renderLog), { recursive: true, force: true }));
    const source = title => 'export const title = ' + JSON.stringify(title) + ';';
    const [, , , schemaOutputs] = standaloneProductFixtures.find(([family]) => family === 'server schema');
    const [, viewerWriter, , viewerOutputs] = standaloneProductFixtures.find(([family]) => family === 'artifact viewers');
    const entrySource = title => 'export const bundledTitle = ' + JSON.stringify(title) + ';';
    const { repo, git, base, commit } = fixture(t, {
      [input]: source('before'),
      [schema]: 'original',
      [pluginMetadata]: 'export const label = "initial";',
      'apps/server/scripts/schemaSync.ts': 'export {};',

      ...(viewerReplay && {
        [viewerWriter]: `
          import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
          appendFileSync(${JSON.stringify(renderLog + '.viewer')}, 'render\\n');
          const asset = readFileSync(${JSON.stringify(asset)}, 'utf8');
          const title = asset.includes('after latest') ? 'after latest' : 'after';
          for (const file of ${JSON.stringify(viewerOutputs)}) {
            writeFileSync(file, 'export const bundledTitle = ' + JSON.stringify(title) + ';');
          }
        `,
        ...Object.fromEntries(viewerOutputs.map(path => [path, entrySource('before')])),
      }),
      ...(expandedViewer && {
        'apps/server/scripts/schemaSync.ts': `
          import { writeFileSync } from 'node:fs';
          for (const file of ${JSON.stringify(schemaOutputs)}) writeFileSync(file, 'export const copy = 1;');
        `,
        ...Object.fromEntries(schemaOutputs.map(path => [path, 'export const copy = 0;'])),
      }),
      [asset]: encoded(expandedViewer ? 'after' : 'before'),
      [codec]: readFileSync(new URL('../../' + codec, import.meta.url)),
      [entry]: entrySource('before'),
      'apps/cli/package.json': '{"name":"@fixture/cli"}',
      'apps/ui/package.json': '{"name":"@fixture/ui"}',
      'packages/plugins/design/package.json': '{"name":"@happier-dev/plugins-design"}',
      'packages/cli-common/package.json': '{"name":"@happier-dev/cli-common"}',
      'packages/cli-common/registerSourceRuntime.mjs': 'export {};',
      'packages/protocol/package.json': '{"name":"@happier-dev/protocol"}',
      'packages/protocol/scripts/generate-embedded-feature-policies.mjs': 'export function writeEmbeddedFeaturePolicies() {}',
      'apps/cli/scripts/build-owned/generateBundledPluginEntries.ts': `
        import { appendFileSync, writeFileSync } from 'node:fs';
        import { pathToFileURL } from 'node:url';
        const { renderIndexedBundledDeclaration } = await import(pathToFileURL(${JSON.stringify(codec)}).href);
        if (${scenario === 'membership changed'} && !process.argv.includes('--workspace')) {
          const { readdirSync, readFileSync } = await import('node:fs');
          const holders = readdirSync(readFileSync(${JSON.stringify(renderLog)} + '.holders', 'utf8'));
          if (holders.some(name => name.startsWith('active-') && name.endsWith('-0'))) {
            throw new Error('full publication used a quick seat');
          }
        } else if (!process.argv.includes('--workspace') || !process.argv.includes('plugins-design')) {
          throw new Error('plugin declaration producer requires the changed workspace');
        }
        appendFileSync(${JSON.stringify(renderLog)}, 'render\\n');
        const { label } = await import(pathToFileURL(${JSON.stringify(pluginMetadata)}).href);
        const { title: sourceTitle } = await import(pathToFileURL(${JSON.stringify(input)}).href);
        const title = ${changedViewer} && label !== 'initial' ? sourceTitle + label : sourceTitle;
        writeFileSync(${JSON.stringify(asset)}, renderIndexedBundledDeclaration({
          summary: { v: 1, manifest: { title }, inputHintsByActionId: {},
            declarationDigest: title, canonicalDeclarationDigest: title },
          inputSchema: { valuesByActionId: {} }, resultSchema: { valuesByActionId: {} },
        }));
        writeFileSync(${JSON.stringify(entry)}, 'export const bundledTitle = ' + JSON.stringify(label === 'initial' ? sourceTitle : sourceTitle + label) + ';');
      `,
    });
    const ref = 'refs/heads/v0.3';
    git('update-ref', ref, base);
    let candidate = commit(input, source('after'));
    if (scenario === 'same viewer input') candidate = commit(viewerOutputs[0], entrySource('after'));
    if (expandedViewer) candidate = commit(schema, 'new schema');
    if (staleCopy) {
      commit(asset, encoded('stale packet'));
      candidate = commit(entry, entrySource('stale packet'));
    }
    let turns = 0;
    let parent;
    if (retry) {
      git('read-tree', base);
      if (!viewerReplay) parent = commit(schema, 'new parent');
      // The bundle repairs the parent's manifest back to the exact previous
      // bytes. Its presence in the output delta newly selects the viewer.
      if (expandedViewer) commit(asset, encoded('before'));
      if (viewerReplay || scenario === 'rerender bundle') parent = commit(pluginMetadata, 'export const label = " latest";');
      if (scenario === 'membership changed') parent = commit('packages/plugins/design/package.json',
        '{"name":"@happier-dev/plugins-design","happier":{"pluginScaffold":{"shipping":"reservation_only"}}}');
    }
    const releases = [];
    if (scenario === 'membership changed') {
      const { acquireCommitPreparation, commitGateLockPath } = await import(lockModule);
      writeFileSync(renderLog + '.holders', commitGateLockPath(repo) + '.prepare');
      for (let i = 0; i < 2; i++) releases.push(await acquireCommitPreparation({ repo, render: true }));
      t.after(() => releases.forEach(release => release()));
    }
    const result = await finalizeFrozenCommit({ repo, candidate, ref }, undefined, (options, run) => {
      releases.splice(0).forEach(release => release());
      if (turns++ === 0 && parent) git('update-ref', ref, parent, base);
      return withCommitLock(options, run);
    });
    if (staleCopy) {
      assert.equal(result.gate?.verdict, 'refused', JSON.stringify(result));
      assert.ok(result.gate.findings.some(finding => finding.includes(asset)));
      assert.ok(result.gate.findings.some(finding => finding.includes(entry)));
      assert.equal(git('rev-parse', ref), base);
    } else {
      assert.ok(result.commit, JSON.stringify(result));
      const manifestTitle = changedViewer ? 'after latest' : 'after';
      assert.equal(git('show', result.commit + ':' + asset), encoded(manifestTitle).trim());
      if (viewerReplay) {
        for (const output of viewerOutputs) assert.equal(git('show', result.commit + ':' + output), entrySource(manifestTitle));
        assert.equal(readFileSync(renderLog + '.viewer', 'utf8').trim().split('\n').length, changedViewer ? 2 : 1);
      }
      assert.equal(git('show', result.commit + ':' + entry), entrySource(
        viewerReplay || scenario === 'rerender bundle' ? 'after latest' : 'after'));
      if (retry) {
        assert.equal(result.head, parent);
        const runs = readFileSync(renderLog, 'utf8').trim().split('\n');
        assert.equal(runs.length, scenario === 'reuse bundle' ? 1 : 2);
      }
    }
  });
}

for (const mode of ['source only', 'stale copies', 'generated-only repair', 'workspace test', 'workspace helper']) {
  test('an Action source packet publishes its generated DTO and type map or names stale copies (' + mode + ')', async t => {
    allowFixtureCapture(t);
    const input = 'packages/protocol/src/actions/specs/example.ts';
    const dto = 'packages/plugin-sdk/src/actions/dtos/example.generated.ts';
    const helper = 'scripts/workspaces/lock.mjs';
    const testFile = 'scripts/workspaces/lock.test.mjs';
    const replay = mode.startsWith('workspace ');
    const routingLog = replay && join(mkdtempSync(join(tmpdir(), 'happier-routing-')), 'runs');
    if (replay) t.after(() => rmSync(dirname(routingLog), { recursive: true, force: true }));
    const map = 'packages/plugin-sdk/src/actions/actionTypeMap.generated.ts';
    const source = value => 'export type Example = ' + JSON.stringify(value) + ';';
    const { repo, git, base, commit } = fixture(t, {
      [input]: source(mode === 'generated-only repair' ? 'after' : 'before'),
      [dto]: source('before'),
      [map]: source('before'),
      'packages/cli-common/package.json': '{"name":"@happier-dev/cli-common"}',
      'packages/cli-common/registerSourceRuntime.mjs': 'export {};',
      'packages/protocol/package.json': '{"name":"@happier-dev/protocol"}',
      'packages/protocol/scripts/generate-embedded-feature-policies.mjs': 'export function writeEmbeddedFeaturePolicies() {}',
      'packages/plugin-sdk/package.json': '{"name":"@happier-dev/plugin-sdk"}',
      ...(replay && {
        ...Object.fromEntries(actionFamiliesOutputs.map(path => [path, source('before')])),
        [actionFamiliesWriter]: `
          import { appendFileSync, readFileSync } from 'node:fs';
          import { fileURLToPath } from 'node:url';
          const path = file => fileURLToPath(new URL('../../../' + file, import.meta.url));
          export function renderCatalogOutputs() {
            appendFileSync(${JSON.stringify(routingLog)}, 'render\\n');
            const bytes = readFileSync(path(${JSON.stringify(input)}), 'utf8');
            return new Map(${JSON.stringify(actionFamiliesOutputs)}.map(file => [path(file), bytes]));
          }
        `,
      }),
      [helper]: 'export const suffix = "";',
      [testFile]: 'export const sample = 1;',
      'apps/stack/scripts/utils/proc/jsonOwnerFileLock.mjs': 'export { suffix } from "../../../../../scripts/workspaces/lock.mjs";',
      'packages/plugin-sdk/scripts/generateActionTypeMap.mjs': `
        import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
        import { resolve } from 'node:path';
        import { suffix } from '../../../apps/stack/scripts/utils/proc/jsonOwnerFileLock.mjs';
        const bytes = readFileSync(resolve('..', '..', ${JSON.stringify(input)}), 'utf8') + suffix;
        const outputs = [${JSON.stringify(dto)}, ${JSON.stringify(map)}].map(path => resolve('..', '..', path));
        for (const file of outputs) writeFileSync(file, bytes);
        mkdirSync('node_modules/.cache', { recursive: true });
        writeFileSync('node_modules/.cache/happier-action-type-map.json',
          JSON.stringify({ version: 1, outputPath: outputs[1], outputDigests: outputs.map(path => [path, 'fixture']) }));
      `,
    });
    const ref = 'refs/heads/v0.3';
    git('update-ref', ref, base);
    let candidate;
    if (mode === 'generated-only repair') {
      commit(dto, source('after'));
      candidate = commit(map, source('after'));
    } else {
      candidate = commit(input, source('after'));
      if (mode === 'stale copies') {
        commit(dto, source('stale packet'));
        candidate = commit(map, source('stale packet'));
      }
    }
    let parent = base;
    if (replay) {
      git('read-tree', base);
      parent = mode === 'workspace test'
        ? commit(testFile, 'export const sample = 2;')
        : commit(helper, 'export const suffix = " /* updated */";');
    }
    const log = t.mock.method(console, 'error');
    let turns = 0;
    const result = await finalizeFrozenCommit({ repo, candidate, ref }, undefined, (_, run) => {
      if (++turns === 1 && replay) git('update-ref', ref, parent, base);
      return run();
    });
    if (mode === 'stale copies') {
      assert.equal(result.gate?.verdict, 'refused', JSON.stringify(result));
      for (const path of [dto, map]) assert.ok(result.gate.findings.some(finding => finding.includes(path)));
      assert.equal(git('rev-parse', ref), base);
    } else {
      assert.ok(result.commit, JSON.stringify(result));
      assert.equal(result.head, parent);
      const suffix = mode === 'workspace helper' ? ' /* updated */' : '';
      for (const path of [dto, map]) assert.equal(git('show', result.commit + ':' + path), source('after') + suffix);
      if (replay) {
        const renders = log.mock.calls.filter(({ arguments: [line] }) => String(line).includes('"segment":"runtime-generated"'));
        assert.equal(renders.length, mode === 'workspace helper' ? 2 : 1);
        for (const path of actionFamiliesOutputs) assert.equal(git('show', result.commit + ':' + path), source('after'));
        assert.equal(readFileSync(routingLog, 'utf8'), 'render\n', 'DTO helper changes must not repeat Action routing');
      }
    }
  });
}

for (const change of ['host dependency only', 'host projection added', 'host projection withdrawn', 'SDK support added', 'SDK support removed']) {
  test('Action DTO replay after ' + change, async t => {
    allowFixtureCapture(t);
    const log = join(mkdtempSync(join(tmpdir(), 'happier-product-replay-')), 'runs');
    t.after(() => rmSync(dirname(log), { recursive: true, force: true }));
    const spec = 'packages/protocol/src/actions/specs/example.ts';
    const hostInput = 'packages/tests/src/testkit/example.ts';
    const hostOutput = 'packages/protocol/src/plugins/ui/hostProvidedProtocolModules.generated.ts';
    const support = 'packages/plugin-sdk/src/support.ts';
    const output = 'packages/plugin-sdk/src/actions/actionTypeMap.generated.ts';
    const obsolete = 'packages/plugin-sdk/src/actions/dtos/obsolete.generated.ts';
    const source = value => 'export const value = ' + value + ';';
    const { repo, git, base, commit } = fixture(t, {
      [spec]: source(0),
      [hostInput]: source(change === 'host projection withdrawn' ? 1 : 0),
      [hostOutput]: source(0),
      [output]: source(0),
      [obsolete]: source(0),
      ...(change === 'SDK support removed' && { [support]: source(1) }),
      'apps/cli/package.json': '{"name":"@fixture/cli","bundledDependencies":["@happier-dev/plugins-example"]}',
      'packages/plugins/example/package.json': '{"name":"@happier-dev/plugins-example","devDependencies":{"@happier-dev/tests":"0.0.0"}}',
      'packages/tests/package.json': '{"name":"@happier-dev/tests"}',
      'packages/cli-common/package.json': '{"name":"@happier-dev/cli-common"}',
      'packages/cli-common/registerSourceRuntime.mjs': '',
      'packages/protocol/package.json': '{"name":"@happier-dev/protocol"}',
      'packages/protocol/scripts/generate-embedded-feature-policies.mjs': 'export function writeEmbeddedFeaturePolicies() {}',
      'packages/protocol/scripts/hostProvidedModules.mjs': "export const HOST_PROVIDED_MODULES_FILE = 'src/plugins/ui/hostProvidedProtocolModules.generated.ts';",
      'packages/protocol/scripts/generate-exports.mjs': `
        import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
        appendFileSync(${JSON.stringify(log)}, 'host\\n');
        if (readFileSync(${JSON.stringify(hostInput)}, 'utf8') === '${source(1)}') {
          writeFileSync(${JSON.stringify(hostOutput)}, '${source(1)}');
        }
      `,
      'packages/plugin-sdk/package.json': '{"name":"@happier-dev/plugin-sdk"}',
      'packages/plugin-sdk/scripts/generateActionTypeMap.mjs': `
        import { appendFileSync, existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
        import { resolve } from 'node:path';
        appendFileSync(${JSON.stringify(log)}, 'dto\\n');
        const path = file => resolve('../..', file);
        const outputPath = path(${JSON.stringify(output)});
        const value = file => readFileSync(path(file), 'utf8') === '${source(1)}' ? 1 : 0;
        const id = value(${JSON.stringify(spec)}) + 2 * value(${JSON.stringify(hostOutput)}) + 4 * existsSync(path(${JSON.stringify(support)}));
        writeFileSync(outputPath, 'export const value = ' + id + ';');
        unlinkSync(path(${JSON.stringify(obsolete)}));
        mkdirSync('node_modules/.cache', { recursive: true });
        writeFileSync('node_modules/.cache/happier-action-type-map.json',
          JSON.stringify({ version: 1, outputPath, outputDigests: [[outputPath, 'fixture']] }));
      `,
    });
    const ref = 'refs/heads/v0.3';
    git('update-ref', ref, base);
    const candidate = commit(spec, source(1));
    git('read-tree', base);
    if (change === 'SDK support added') commit(support, source(1));
    if (change === 'SDK support removed') git('update-index', '--force-remove', '--', support);
    const parent = commit(hostInput, source(change === 'host projection added' ? 1 : 2));
    let turns = 0;
    const result = await finalizeFrozenCommit({ repo, candidate, ref }, undefined, (_, run) => {
      if (++turns === 1) git('update-ref', ref, parent, base);
      return run();
    });
    assert.ok(result.commit, JSON.stringify(result));
    assert.equal(result.head, parent);
    const changedHost = change === 'host projection added';
    assert.equal(git('show', result.commit + ':' + hostOutput), source(changedHost ? 1 : 0));
    assert.equal(git('show', result.commit + ':' + output), source(changedHost ? 3 : change === 'SDK support added' ? 5 : 1));
    assert.equal(git('ls-tree', result.commit, '--', obsolete), '');
    assert.equal(readFileSync(log, 'utf8'), change === 'host dependency only' ? 'host\ndto\nhost\n' : 'host\ndto\nhost\ndto\n');
  });
}

const standaloneProductFixtures = [
  ['server schema', 'apps/server/scripts/schemaSync.ts', 'apps/server/prisma/schema.prisma', [
    'apps/server/prisma/sqlite/schema.prisma', 'apps/server/prisma/mysql/schema.prisma',
    'apps/server/sources/storage/enums.generated.ts',
  ]],
  ['SDK methods', 'packages/sdk/scripts/generateActions.ts', 'packages/protocol/src/actions/sample.ts', [
    'packages/sdk/src/actions/generated.ts',
  ]],
  ['artifact viewers', 'apps/ui/scripts/generateArtifactReadOnlyViewerLoaders.mjs',
    'packages/protocol/src/plugins/openableContentViewerV1.ts', [
      'apps/ui/sources/components/artifacts/artifactReadOnlyViewerLoaders.generated.d.ts',
      'apps/ui/sources/components/artifacts/artifactReadOnlyViewerIds.generated.ts',
    ]],
  ['Settings English', 'apps/ui/scripts/generateSettingsDiscoveryEnglish.ts', 'apps/ui/sources/text/translations/en.ts', [
    'packages/protocol/src/actions/settings/settingsDiscoveryEnglish.generated.ts',
  ]],
  ['public profile font coverage', 'apps/server/scripts/generatePublicProfileFontCoverage.mjs',
    'apps/ui/sources/assets/fonts/Inter-Regular.ttf', [
      'apps/server/sources/app/account/profile/render/publicProfileFontCoverage.generated.ts',
    ]],
];

for (const [family, entry, input, outputs] of standaloneProductFixtures) {
  test('registered product copy follows its source and refuses stale submitted bytes: ' + family, async t => {
    allowFixtureCapture(t);
    const authored = value => JSON.stringify(value) + ';';
    const projection = value => 'export const copy = ' + JSON.stringify(value) + ';';
    const { repo, git, base, commit } = fixture(t, {
      [entry]: `
        import { readFileSync, writeFileSync } from 'node:fs';
        const value = JSON.parse(readFileSync(${JSON.stringify(input)}, 'utf8').slice(0, -1));
        for (const path of ${JSON.stringify(outputs)}) {
          writeFileSync(path, 'export const copy = ' + JSON.stringify(value) + ';');
        }
      `,
      [input]: authored('before'),
      ...Object.fromEntries(outputs.map(path => [path, projection('before')])),
      'packages/cli-common/package.json': '{"name":"@happier-dev/cli-common"}',
      'packages/cli-common/registerSourceRuntime.mjs': 'export {};',
      'packages/protocol/package.json': '{"name":"@happier-dev/protocol"}',
      'packages/protocol/scripts/generate-embedded-feature-policies.mjs': 'export function writeEmbeddedFeaturePolicies() {}',
    });
    const ref = 'refs/heads/v0.3';
    git('update-ref', ref, base);
    const sourceOnly = commit(input, authored('after'));
    let stale = sourceOnly;
    for (const path of outputs) stale = commit(path, projection('stale packet'));
    const refused = await finalizeFrozenCommit({ repo, candidate: stale, ref });
    assert.equal(refused.gate?.verdict, 'refused', JSON.stringify(refused));
    assert.deepEqual(refused.gate.findings.map(finding => finding.split(':')[0]).sort(), [...outputs].sort());
    assert.equal(git('rev-parse', ref), base);

    const published = await finalizeFrozenCommit({ repo, candidate: sourceOnly, ref });
    assert.ok(published.commit, JSON.stringify(published));
    for (const path of outputs) assert.equal(git('show', published.commit + ':' + path), projection('after'));
  });
}

test('commit publication refuses a bundled manifest with stale section lengths in the candidate tree', t => {
  const codec = 'apps/cli/src/plugins/projection/registry/builtIn/declarationAssetFormat.mjs';
  const manifest = 'apps/cli/assets/bundled-plugin-manifests/scm-github.json';
  const valid = renderIndexedBundledDeclaration({
    summary: {
      v: 1, manifest: {}, inputHintsByActionId: {},
      declarationDigest: 'declaration', canonicalDeclarationDigest: 'canonical',
    },
    inputSchema: { valuesByActionId: {} },
    resultSchema: { valuesByActionId: {} },
  });
  const malformed = valid.replace('"sectionBytes":{"inputSchema":2', '"sectionBytes":{"inputSchema":3');
  const { repo, base, git, commit, publish } = fixture(t, {
    [codec]: readFileSync(new URL('../../' + codec, import.meta.url)),
    'apps/cli/assets/bundled-plugin-manifests/untouched.json': malformed,
  });
  const candidate = commit(manifest, malformed);
  const control = commit(manifest, valid);
  assert.equal(readFileSync(join(repo, manifest), 'utf8'), valid);

  const refusal = publish(candidate);
  assert.equal(refusal.status, 10, refusal.stdout + refusal.stderr);
  assert.match(refusal.stderr, /scm-github\.json: Invalid bundled plugin declaration section lengths/u);
  assert.equal(git('rev-parse', 'HEAD'), base);

  writeFileSync(join(repo, manifest), malformed);
  const accepted = publish(control);
  assert.equal(accepted.status, 0, accepted.stdout + accepted.stderr);
  assert.equal(git('rev-parse', 'HEAD'), control);
});

test('commit publication refuses a validly indexed asset with an invalid declaration from the writer', t => {
  const codec = 'apps/cli/src/plugins/projection/registry/builtIn/declarationAssetFormat.mjs';
  const asset = 'apps/cli/assets/bundled-plugin-manifests/design.json';
  const source = 'packages/plugins/design/src/manifest.ts';
  const failureWriter = new URL('./bundledPluginPublicationFailure.mjs', import.meta.url).href;
  const diagnostic = 'contributes.registrySources.0.kinds.0: unsupported registry kind';
  const render = kind => renderIndexedBundledDeclaration({
    summary: {
      v: 1, manifest: { contributes: { registrySources: [{ kinds: [kind] }] } }, inputHintsByActionId: {},
      declarationDigest: kind, canonicalDeclarationDigest: kind,
    },
    inputSchema: { valuesByActionId: {} }, resultSchema: { valuesByActionId: {} },
  });
  const { base, git, commit, publish } = fixture(t, {
    'apps/cli/package.json': '{"name":"@fixture/cli"}',
    'packages/cli-common/package.json': '{"name":"@happier-dev/cli-common"}',
    'packages/cli-common/registerSourceRuntime.mjs': 'export {};',
    'packages/protocol/package.json': '{"name":"@happier-dev/protocol"}',
    'packages/protocol/scripts/generate-embedded-feature-policies.mjs': 'export function writeEmbeddedFeaturePolicies() {}',
    'packages/plugins/design/package.json': '{"name":"@happier-dev/plugins-design"}',
    [source]: 'export const kind = "app";',
    [codec]: readFileSync(new URL('../../' + codec, import.meta.url)),
    [asset]: render('app'),
    'apps/cli/scripts/build-owned/generateBundledPluginEntries.ts': `
      import { writeBundledPluginPublicationFailures } from ${JSON.stringify(failureWriter)};
      const output = process.argv[process.argv.indexOf('--daemon-output-root') + 1];
      writeBundledPluginPublicationFailures(output, [{
        packageName: '@happier-dev/plugins-design', pluginId: 'happier.design',
        diagnostic: { code: 'plugin_manifest_invalid', message: ${JSON.stringify(diagnostic)} },
      }]);
    `,
  });
  commit(source, 'export const kind = "asset";');
  const candidate = commit(asset, render('asset'));
  const result = publish(candidate);
  assert.equal(result.status, 10, result.stdout + result.stderr);
  assert.match(result.stderr, /bundled manifest generation/u);
  assert.ok(result.stderr.includes(diagnostic), result.stderr);
  assert.equal(git('rev-parse', 'HEAD'), base);
});

test('existing migrations are immutable, including adding a sibling file in an existing directory', t => {
  const { base, git, migration, commit, publish } = fixture(t);
  const result = publish(commit(dirname(migration) + '/extra.sql', 'SELECT 2;\n'));
  assert.equal(result.status, 10, result.stdout + result.stderr);
  assert.match(result.stderr, /migration/i);
  assert.equal(git('rev-parse', 'HEAD'), base);
});

test('a different migration directory cannot reuse an existing migration timestamp', t => {
  const { base, git, migration, commit, publish } = fixture(t);
  const result = publish(commit(migration.replace('_first/', '_second/'), 'SELECT 2;\n'));
  assert.equal(result.status, 10, result.stdout + result.stderr);
  assert.match(result.stderr, /timestamp/i);
  assert.equal(git('rev-parse', 'HEAD'), base);
});

const gatePath = 'scripts/workspaces/commitGate.mjs';
const bootstrapPath = 'scripts/workspaces/commitGateBootstrap.mjs';
const ref = 'refs/heads/v0.3';

function committedToolingFixture(t) {
  const { repo, git } = fixture(t);
  const wrapperPath = '.project/scripts/p03/cw-head/commit-partial.sh';
  const source = fileURLToPath(new URL('../..', import.meta.url));
  const archive = execFileSync('git', ['archive', 'HEAD', wrapperPath, 'scripts/workspaces',
    'scripts/board', 'scripts/git', 'scripts/plugins', 'scripts/testing/lib', 'apps/stack/scripts/utils', 'apps/stack/scripts/perf/entry-graphs.mjs',
    'apps/ui/scripts', 'apps/cli/scripts', 'packages/cli-common',
    'apps/stack/scripts', 'apps/server/scripts', 'packages/tests/src/testkit', 'scripts/testing'],
    { cwd: source, maxBuffer: 64 * 1024 * 1024 });
  execFileSync('tar', ['-xf', '-'], { cwd: repo, input: archive });
  // The fixture's published tooling is the version under test.
  const actionInputs = 'scripts/workspaces/actionDtoCommitInputs.mjs';
  const treeLoader = 'scripts/workspaces/commitTreeEntryLoads.mjs';
  for (const path of [gatePath, wrapperPath, bootstrapPath, actionInputs, treeLoader, 'scripts/git/commitFromPrivateIndex.mjs',
    'scripts/workspaces/commitGateStatus.mjs', 'scripts/workspaces/commitWriterLock.mjs']) {
    const file = join(source, path);
    if (existsSync(file)) writeFileSync(join(repo, path), readFileSync(file));
  }
  git('add', '--all');
  git('commit', '-qm', 'publish gate tooling');
  git('branch', '-m', 'v0.3');
  const base = git('rev-parse', 'HEAD');
  const freeze = (path, bytes, parent = base) => {
    const staged = join(repo, '.git', 'fixture-index');
    const packet = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8',
      env: { ...process.env, GIT_INDEX_FILE: staged } }).trim();
    const blob = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: repo, input: bytes, encoding: 'utf8' }).trim();
    packet('read-tree', parent);
    packet('update-index', '--add', '--cacheinfo', '100644', blob, path);
    return packet('commit-tree', packet('write-tree'), '-p', parent, '-m', 'fix: frozen fixture\n\nLane: FIXTURE');
  };
  const origin = join(repo, 'origin.git');
  const attachOrigin = () => {
    git('init', '--bare', '-qb', 'v0.3', origin);
    git('remote', 'add', 'origin', origin);
    git('push', '-q', 'origin', ref);
  };
  return { repo, git, base, freeze, origin, attachOrigin, wrapperPath };
}

test('commit-partial uses committed tooling while the shared gate has an unpublished edit', {
  skip: process.platform === 'win32',
}, t => {
  const { repo, git, base, wrapperPath } = committedToolingFixture(t);
  const gateFile = join(repo, gatePath);
  const publishedGate = readFileSync(gateFile, 'utf8');
  const dirtyGate = publishedGate.replace("label = 'commit-partial'", "label = 'unpublished gate edit'");
  assert.notEqual(dirtyGate, publishedGate);
  writeFileSync(gateFile, dirtyGate);
  writeFileSync(join(repo, 'shared.txt'), 'packet change\n');
  writeFileSync(join(repo, 'packet.patch'), git('diff', '--', 'shared.txt') + '\n');
  writeFileSync(join(repo, 'message'), 'fix: publish fixture\n\nLane: FIXTURE\n');

  const result = spawnSync('bash', [join(repo, wrapperPath), 'message', '-', 'packet.patch'], {
    cwd: repo, encoding: 'utf8', env: { ...process.env, DRY: '', P03_COMMIT_KICK: 'true' },
  });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(git('rev-parse', 'HEAD^'), base);
  assert.equal(git('show', 'HEAD:shared.txt'), 'packet change');
  assert.equal(readFileSync(gateFile, 'utf8'), dirtyGate);
});

for (const policy of ['accept', 'refuse', 'bootstrap']) {
  test(`stale-tooling bootstrap settles a queued attempt when the new revision says ${policy}`, {
    skip: process.platform === 'win32' || spawnSync('flock', ['--version']).status !== 0,
  }, async t => {
    const { repo, git, base, freeze, origin, attachOrigin } = committedToolingFixture(t);
    attachOrigin();
    const authorPath = 'queued.txt';
    const candidate = freeze(authorPath, 'selected\n');
    const toolingPath = policy === 'bootstrap' ? bootstrapPath : gatePath;
    let tooling = readFileSync(join(repo, toolingPath), 'utf8');
    if (policy === 'refuse') {
      const marker = '  const paths = commitChangedPaths({ repo, base, tree, git });';
      assert.ok(tooling.includes(marker));
      tooling = tooling.replace(marker, `${marker}
  if (paths.some(({ path }) => path === '${authorPath}')) return refusal('fixture policy', ['queued path refused']);`);
    }
    const successor = freeze(toolingPath, tooling + '\n// newer tooling\n');
    const scratchAtStart = new Set(readdirSync(tmpdir()).filter(path => path.startsWith('happier-commit-replay-')));
    let attempts = 0;
    let originalSeat;
    const activeSeats = () => readdirSync(commitGateLockPath(repo) + '.prepare').filter(name => name.startsWith('active-'));
    const result = await withCommittedCommitGate({ repo, toolingRepo: repo }, async (tooling, verifyTooling, publication) => {
      attempts++;
      if (attempts === 2) {
        assert.deepEqual(activeSeats(), [originalSeat]);
        assert.equal(git('--git-dir', origin, 'rev-parse', ref), successor);
        assert.equal(existsSync(commitGateLockPath(repo) + '.holder'), false);
        assert.equal(spawnSync('flock', ['-n', commitGateLockPath(repo), 'true']).status, 0);
        assert.deepEqual(readdirSync(tmpdir()).filter(path => path.startsWith('happier-commit-replay-')
          && !scratchAtStart.has(path)), []);
      }
      return await tooling.finalizeFrozenCommit({ repo, candidate, verifyTooling, publication }, undefined,
        (options, publish) => withCommitLock(options, async () => {
          if (attempts === 1) {
            [originalSeat] = activeSeats();
            assert.ok(originalSeat);
            assert.equal(git('--git-dir', origin, 'rev-parse', ref), base);
            git('push', '-q', 'origin', `${successor}:${ref}`);
            git('update-ref', ref, successor, base);
          }
          return await publish();
        }));
    });
    assert.deepEqual(activeSeats(), []);
    const remote = git('--git-dir', origin, 'rev-parse', ref);
    if (policy === 'accept') {
      assert.equal(attempts, 2, JSON.stringify(result));
      assert.equal(remote, result.commit);
      assert.equal(git('rev-list', '--count', `${successor}..${remote}`), '1');
      assert.equal(git('show', `${remote}:${authorPath}`), 'selected');
    } else {
      assert.equal(attempts, policy === 'refuse' ? 2 : 1, JSON.stringify(result));
      assert.equal(result.gate?.reason?.code ?? result.gate?.check,
        policy === 'refuse' ? 'fixture policy' : 'stale_publication_tooling');
      assert.equal(remote, successor);
    }
  });
}

test('stale tooling during protected preparation preserves the next writer turn across bootstrap', {
  skip: process.platform === 'win32' || spawnSync('flock', ['--version']).status !== 0,
}, async t => {
  const { repo, git, freeze } = committedToolingFixture(t);
  const candidate = freeze('queued.txt', 'selected\n');
  // Compiler changes require a fresh preparation even for a text packet.
  const first = freeze('tsconfig.json', '{}\n');
  const second = freeze('tsconfig.json', '{}\n\n', first);
  const successor = freeze(gatePath, readFileSync(join(repo, gatePath), 'utf8') + '\n// newer tooling\n', second);
  const latest = freeze('tsconfig.json', '{}\n\n\n', successor);
  const parents = [first, second, successor, latest];
  let turns = 0;
  let attempts = 0;
  const result = await withCommittedCommitGate({ repo, toolingRepo: repo }, (tooling, verifyTooling, publication) => {
    attempts++;
    return tooling.finalizeFrozenCommit({ repo, candidate, verifyTooling, publication }, undefined,
      (options, run) => withCommitLock(options, () => {
        const parent = parents[turns++];
        if (parent) git('update-ref', ref, parent);
        return run();
      }));
  });
  assert.equal(attempts, 2);
  assert.ok(result.commit, JSON.stringify(result));
  assert.equal(git('rev-parse', result.commit + '^'), latest);
  assert.equal(turns, 4, 'reloaded tooling must publish on its first turn despite another moved parent');
});

test('stale-tooling bootstrap returns a stale result at an unchanged tip', async t => {
  const { repo, base, freeze } = committedToolingFixture(t);
  const candidate = freeze('unchanged-tooling.txt', 'selected\n');
  let publishAttempts = 0;
  const published = await withCommittedCommitGate({ repo, toolingRepo: repo }, (tooling, verifyTooling) => {
    publishAttempts += 1;
    return tooling.finalizeFrozenCommit({ repo, candidate, verifyTooling });
  });
  assert.equal(published.commit, candidate);
  assert.equal(publishAttempts, 1);

  const stale = { gate: { verdict: 'incomplete', reason: { code: 'stale_publication_tooling', head: candidate } } };
  let attempts = 0;
  const result = await withCommittedCommitGate({ repo, toolingRepo: repo }, () => {
    assert.equal(++attempts, 1);
    return stale;
  });
  assert.equal(result, stale);
});

test('stale-tooling bootstrap preserves an error thrown after origin accepted the packet', async t => {
  const { repo, git, base, freeze, origin, attachOrigin } = committedToolingFixture(t);
  attachOrigin();
  const candidate = freeze('queued.txt', 'selected\n');
  const successor = freeze(gatePath, readFileSync(join(repo, gatePath), 'utf8') + '\n// newer tooling\n', candidate);
  const afterPush = new Error('injected error after origin accepted the packet');
  await assert.rejects(withCommittedCommitGate({ repo, toolingRepo: repo }, (tooling, verifyTooling) =>
    tooling.finalizeFrozenCommit({ repo, candidate, verifyTooling }, undefined, async (_, publish) => {
      assert.equal((await publish()).commit, candidate);
      assert.equal(git('--git-dir', origin, 'rev-parse', ref), candidate);
      git('update-ref', ref, successor, candidate);
      throw afterPush;
    })), error => error === afterPush);
  assert.equal(git('--git-dir', origin, 'rev-parse', ref), candidate);
  assert.equal(git('rev-list', '--count', `${base}..${candidate}`), '1');
});

for (const writer of ['shell', 'private index']) {
  for (const policy of writer === 'shell' ? ['accept', 'refuse', 'bootstrap', 'error'] : ['accept']) {
    test(`stale-tooling bootstrap through the ${writer} writer with ${policy} at the new tip`, {
      skip: process.platform === 'win32' || spawnSync('flock', ['--version']).status !== 0,
      timeout: 45_000,
    }, async t => {
      const { repo, git, base, freeze, origin, attachOrigin, wrapperPath } = committedToolingFixture(t);
      attachOrigin();
      const target = writer === 'shell' ? join(repo, 'target') : repo;
      if (target !== repo) {
        git('clone', '--shared', '-q', '--branch', 'v0.3', origin, target);
        git('-C', target, 'config', 'user.name', 'Commit Fixture');
        git('-C', target, 'config', 'user.email', 'commit@example.invalid');
        // The shell pins the separate tooling checkout's HEAD throughout.
        assert.equal(git('rev-parse', 'HEAD'), base);
      }
      const targetGit = (...args) => git('-C', target, ...args);
      const path = policy === 'bootstrap' ? bootstrapPath : gatePath;
      let replacement = readFileSync(join(repo, path), 'utf8') + '\n// changed tooling\n';
      if (path === gatePath) replacement = replacement.replace(
        "label = 'commit-partial'", "label = 'newly committed gate'");
      if (policy === 'refuse') {
        const marker = '  const paths = commitChangedPaths({ repo, base, tree, git });';
        assert.ok(replacement.includes(marker));
        replacement = replacement.replace(marker, `${marker}
  if (paths.some(({ path }) => path === 'shared.txt')) return refusal('fixture policy', ['declined']);`);
      }
      if (policy === 'error') replacement += "\nthrow new Error('injected tooling import failure');\n";
      const successor = freeze(path, replacement);
      writeFileSync(join(target, 'shared.txt'), 'selected\n');
      writeFileSync(join(target, 'message'), 'fix: selected packet\n\nLane: FIXTURE\n');
      writeFileSync(join(target, 'packet.patch'), targetGit('diff', '--', 'shared.txt') + '\n');
      const [program, ...args] = writer === 'shell'
        ? ['bash', join(repo, wrapperPath), 'message', '-', 'packet.patch']
        : [process.execPath, join(repo, 'scripts/git/commitFromPrivateIndex.mjs'), '--message-file', 'message', '--', 'shared.txt'];
      let stdout = '';
      let stderr = '';
      let settled;
      await withCommitLock({ repo: target }, async () => {
        const child = spawn(program, args, { cwd: target,
          env: { ...process.env, DRY: '', P03_COMMIT_KICK: 'true' } });
        t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill(); });
        child.stdout.on('data', chunk => { stdout += chunk; });
        settled = once(child, 'close');
        const waiting = new Promise(resolve => {
          child.stderr.on('data', chunk => {
            stderr += chunk;
            if (stderr.includes('Waiting for commit publication lock')) resolve(true);
          });
        });
        assert.equal(await Promise.race([waiting, settled.then(() => false)]), true, stdout + stderr);
        assert.equal(git('--git-dir', origin, 'rev-parse', ref), base);
        git('push', '-q', 'origin', `${successor}:${ref}`);
        targetGit('fetch', '-q', 'origin', ref);
        targetGit('update-ref', ref, successor, base);
      });
      const [status] = await settled;
      assert.equal(status, { accept: 0, refuse: 1, bootstrap: 11, error: 75 }[policy], stdout + stderr);
      const remote = git('--git-dir', origin, 'rev-parse', ref);
      if (policy === 'accept') {
        assert.equal(targetGit('show', `${remote}:shared.txt`), 'selected');
        assert.equal(targetGit('rev-list', '--count', `${successor}..${remote}`), '1');
      } else {
        assert.equal(remote, successor);
        assert.match(stderr, { refuse: /fixture policy/u, bootstrap: /stale_publication_tooling/u,
          error: /injected tooling import failure/u }[policy]);
      }
    });
  }
}

test('publication with superseded gate code returns a replay status before judging the candidate', t => {
  const gatePath = 'scripts/workspaces/commitGate.mjs';
  const { base, git, commit, publish } = fixture(t, { [gatePath]: '// published replacement gate\n' });
  const candidate = commit('apps/cli/assets/bundled-plugin-manifests/design.json', 'invalid JSON');
  git('update-ref', 'refs/heads/v0.3', base);

  const result = publish(candidate, 'refs/heads/v0.3');
  assert.equal(result.status, 11, result.stderr);
  assert.match(result.stderr, /replay on current tooling/i);
  assert.equal(git('rev-parse', 'refs/heads/v0.3'), base);
});

test('publication waiting for its lock detects a gate replacement before publishing', async t => {
  const gatePath = 'scripts/workspaces/commitGate.mjs';
  const { repo, base, git, commit } = fixture(t, { [gatePath]: readFileSync(gate) });
  const candidate = commit('additional.txt', 'queued candidate\n');
  git('read-tree', base);
  const newer = commit(gatePath, '// published replacement gate\n');
  git('update-ref', 'refs/heads/v0.3', base);

  const result = await finalizeFrozenCommit({
    repo, candidate, ref: 'refs/heads/v0.3',
  }, undefined, async (_, publish) => {
    git('update-ref', 'refs/heads/v0.3', newer, base);
    return await publish();
  });
  assert.equal(result.gate?.verdict, 'incomplete', JSON.stringify(result));
  assert.equal(result.gate?.check, 'publication tooling');
  assert.equal(git('rev-parse', 'refs/heads/v0.3'), newer);
});

test('v0.3 publication includes a worker push that wins while the controller packet is pending', async t => {
  const { repo, base, git, commit } = fixture(t);
  const ref = 'refs/heads/v0.3';
  git('update-ref', ref, base);
  git('symbolic-ref', 'HEAD', ref);
  const origin = join(repo, 'origin.git');
  git('init', '--bare', '-q', origin);
  git('remote', 'add', 'origin', origin);
  git('push', '-q', 'origin', ref);
  const worker = commit('worker.txt', 'worker change\n');
  git('read-tree', base);
  rmSync(join(repo, 'worker.txt'));
  const candidate = commit('controller.txt', 'controller change\n');
  git('read-tree', base);
  writeFileSync(join(repo, 'shared.txt'), 'unrelated working bytes\n');

  let pushed = false;
  const result = await finalizeFrozenCommit({ repo, candidate }, () => {
    if (pushed) return;
    git('push', '-q', 'origin', `${worker}:${ref}`);
    pushed = true;
  });

  assert.ok(result.commit, JSON.stringify(result));
  assert.equal(git('--git-dir', origin, 'rev-parse', ref), result.commit);
  assert.equal(git('rev-parse', 'HEAD'), result.commit);
  assert.equal(git('rev-parse', 'HEAD^'), worker);
  assert.equal(git('show', 'HEAD:controller.txt'), 'controller change');
  assert.equal(readFileSync(join(repo, 'worker.txt'), 'utf8'), 'worker change\n');
  assert.equal(readFileSync(join(repo, 'shared.txt'), 'utf8'), 'unrelated working bytes\n');
  assert.equal(git('diff', '--cached', '--name-only'), '');
});

test('v0.3 publication preserves the controller ref when origin cannot accept the packet', async t => {
  const { repo, base, git, commit } = fixture(t);
  git('update-ref', 'refs/heads/v0.3', base);
  git('symbolic-ref', 'HEAD', 'refs/heads/v0.3');
  git('remote', 'add', 'origin', join(repo, 'unreachable.git'));
  const candidate = commit('controller.txt', 'controller change\n');

  const result = await finalizeFrozenCommit({ repo, candidate });

  assert.equal(result.gate?.verdict, 'incomplete', JSON.stringify(result));
  assert.equal(git('rev-parse', 'HEAD'), base);
});

test('a queued candidate replays from Git objects onto a new parent and conflicts settle as stale_base', t => {
  const { git, base, commit, publish } = fixture(t);
  const disjoint = commit('disjoint.txt', 'landed\n');
  git('read-tree', base);
  const stale = commit('shared.txt', 'stale\n');
  git('read-tree', base);
  git('update-ref', 'HEAD', commit('shared.txt', 'newer\n'), base);
  const valid = publish(disjoint);
  assert.equal(valid.status, 0, valid.stdout + valid.stderr);
  const head = git('rev-parse', 'HEAD');
  assert.equal(git('show', 'HEAD:shared.txt'), 'newer');
  assert.equal(git('show', 'HEAD:disjoint.txt'), 'landed');
  const invalid = publish(stale);
  assert.equal(invalid.status, 10, invalid.stdout + invalid.stderr);
  assert.match(invalid.stderr, /stale_base/);
  assert.match(invalid.stderr, /shared\.txt/u);
  assert.equal(git('rev-parse', 'HEAD'), head);
});

for (const alreadySupportsWrite of [true, false]) {
  const turn = alreadySupportsWrite ? 'a current writer' : 'a packet from before the writer upgrade';
  test(`publication regenerates the SDK API census with ${turn}`, async t => {
    allowFixtureCapture(t);
    const first = 'packages/plugin-sdk/scripts/publicationSpecFirst.mjs';
    const second = 'packages/plugin-sdk/scripts/publicationSpecSecond.mjs';
    const output = 'packages/plugin-sdk/API.md';
    const generator = 'packages/plugin-sdk/scripts/apiSurfaceCli.mjs';
    const sourceWriter = `
        import { readFileSync, writeFileSync } from 'node:fs';
        if (!process.argv.includes('--write-source-projections')) throw new Error('expected source projection write');
        const read = name => readFileSync(new URL(name, import.meta.url), 'utf8').match(/= (\\d+)/u)[1];
        writeFileSync(new URL('../API.md', import.meta.url),
          read('./publicationSpecFirst.mjs') + ' ' + read('./publicationSpecSecond.mjs') + '\\n');
    `;
    const { repo, base, git, commit } = fixture(t, {
      'packages/cli-common/package.json': '{"name":"@happier-dev/cli-common"}',
      'packages/cli-common/registerSourceRuntime.mjs': '',
      'packages/protocol/package.json': '{"name":"@happier-dev/protocol"}',
      'packages/protocol/scripts/generate-embedded-feature-policies.mjs': 'export function writeEmbeddedFeaturePolicies() {}',
      'packages/plugin-sdk/package.json': '{"name":"@happier-dev/plugin-sdk"}',
      [first]: 'export const first = 0;\n',
      [second]: 'export const second = 0;\n',
      [output]: '0 0\n',
      [generator]: alreadySupportsWrite ? sourceWriter : "throw new Error('unknown source census write mode');",
    });
    const makePacket = (source, content, census) => {
      git('read-tree', base);
      commit(source, content);
      return commit(output, census);
    };
    const queued = makePacket(first, 'export const first = 1;\n', '1 0\n');
    const refreshed = makePacket(second, 'export const second = 2;\n', '0 2\n');
    const winner = alreadySupportsWrite ? refreshed : commit(generator, sourceWriter);
    writeFileSync(join(repo, output), 'local uncommitted content\n');
    const result = await finalizeFrozenCommit({ repo, candidate: queued }, undefined, async (_, publish) => {
      if (git('rev-parse', 'HEAD') === base) git('update-ref', 'HEAD', winner, base);
      return await publish();
    });

    assert.ok(result.commit, JSON.stringify(result));
    assert.equal(git('rev-parse', 'HEAD^'), winner);
    assert.equal(git('show', `HEAD:${output}`), '1 2');
    assert.equal(readFileSync(join(repo, output), 'utf8'), 'local uncommitted content\n');
  });
}

for (const inputChanged of [false, true]) {
  const scenario = inputChanged ? 'refuses a changed import input after yielding the first turn' : 'publishes on the first turn after unrelated HEAD movement';
  test('rolling source publication ' + scenario, async t => {
    const consumer = 'packages/plugin-sdk/scripts/publicationSpecConsumer.mjs';
    const producer = 'packages/plugin-sdk/scripts/producer.mjs';
    const { repo, base, git, commit } = fixture(t, {
      'packages/plugin-sdk/scripts/apiSurfaceCli.mjs': 'export {};',
      [consumer]: 'export {};\n',
      [producer]: 'export const originalName = 1;\n',
    });
    const candidate = commit(consumer, "export { originalName } from './producer.mjs';\n");
    git('read-tree', base);
    const parent = inputChanged
      ? commit(producer, 'export const renamed = 1;\n')
      : commit('unrelated.txt', 'first concurrent writer');
    const ref = 'refs/heads/v0.3';
    git('update-ref', ref, base);
    const log = t.mock.method(console, 'error');
    let turns = 0;
    const result = await finalizeFrozenCommit({ repo, candidate, ref }, undefined, async (_options, run) => {
      if (turns++ === 0) git('update-ref', ref, parent, base);
      return await run();
    });
    if (inputChanged) {
      assert.equal(result.gate?.check, 'local import closure', JSON.stringify(result));
      assert.match(result.gate.findings.join('\n'), /originalName/u);
      assert.equal(turns, 2);
      assert.equal(git('rev-parse', ref), parent);
    } else {
      assert.ok(result.commit, JSON.stringify(result));
      assert.equal(turns, 1);
      assert.equal(git('rev-parse', ref + '^'), parent);
    }
    const checks = log.mock.calls.map(({ arguments: [line] }) => String(line))
      .filter(line => line.includes('"segment":"replay-check"') && line.includes('"check":"local import closure"'))
      .map(line => JSON.parse(line.slice(line.indexOf('\t') + 1)).head);
    assert.deepEqual(checks, inputChanged ? [base, parent] : [base]);
  });
}

test('a timed-out publication replay releases the lock and retries outside it', async t => {
  const { repo, base, git, commit } = fixture(t, { 'before.txt': 'before' });
  const candidate = commit('candidate.txt', 'candidate');
  git('read-tree', base);
  const parent = commit('next.txt', 'next');
  const ref = 'refs/heads/timed-out-replay';
  git('update-ref', ref, base);
  const log = t.mock.method(console, 'error');
  const nativeExec = childProcess.execFileSync;
  let locked = false;
  let bounded = false;
  let turns = 0;
  const injected = t.mock.method(childProcess, 'execFileSync', (command, args, options) => {
    if (locked && turns === 1 && command === 'git' && args[0] === 'diff-tree' && options.timeout > 0) {
      bounded = options.killSignal === 'SIGKILL';
      throw Object.assign(new Error('simulated Git timeout'), { code: 'ETIMEDOUT' });
    }
    return nativeExec(command, args, options);
  });
  syncBuiltinESMExports();
  t.after(() => { injected.mock.restore(); syncBuiltinESMExports(); });
  const result = await finalizeFrozenCommit({ repo, candidate, ref }, undefined, async (_, run) => {
    if (turns++ === 0) git('update-ref', ref, parent, base);
    locked = true;
    try {
      return await run();
    } finally {
      locked = false;
    }
  });
  assert.equal(bounded, true);
  assert.equal(turns, 2);
  assert.ok(log.mock.calls.some(({ arguments: [line] }) => String(line).includes('"segment":"lock-yield"')));
  assert.equal(git('rev-parse', result.commit + '^'), parent);
});

for (const scenario of ['unrelated commit', 'new importer', 'conflicting edit']) {
  test(`a worker-free writer handles a moved HEAD (${scenario})`, async t => {
    const producer = 'apps/example/producer.mjs';
    const importer = 'apps/example/importer.mjs';
    const { repo, base, git, commit } = fixture(t, { [producer]: 'export const original = 1;\n' });
    const candidate = commit(producer, 'export const replacement = 2;\n');
    git('read-tree', base);
    const parent = scenario === 'new importer'
      ? commit(importer, "export { original } from './producer.mjs';\n")
      : scenario === 'conflicting edit'
        ? commit(producer, 'export const original = 3;\n')
        : commit('apps/example/unrelated.mjs', 'export const unrelated = 4;\n');
    const ref = 'refs/heads/worker-free-writer';
    git('update-ref', ref, base);
    const { withCommitLock } = await import(lockModule);
    let turns = 0;
    let headAtFirstRelease;
    let heldMs;
    const result = await finalizeFrozenCommit({ repo, candidate, ref }, undefined, (options, run) => {
      if (turns++ === 0) git('update-ref', ref, parent, base);
      return withCommitLock(options, async () => {
        const start = performance.now();
        try {
          return await run();
        } finally {
          if (turns === 1) {
            heldMs = performance.now() - start;
            headAtFirstRelease = git('rev-parse', ref);
          }
        }
      });
    }, () => assert.fail('an app-only packet must never request a publication worker'));

    if (scenario === 'unrelated commit') {
      assert.equal(turns, 1);
      assert.ok(result.commit, JSON.stringify(result));
      assert.equal(headAtFirstRelease, result.commit);
      assert.equal(git('rev-parse', `${result.commit}^`), parent);
      t.diagnostic(`first writer turn held for ${heldMs.toFixed(1)} ms`);
    } else if (scenario === 'new importer') {
      assert.equal(turns, 2);
      assert.equal(result.gate?.check, 'local import closure');
      assert.match(result.gate.findings.join('\n'), /importer\.mjs.*original/u);
      assert.equal(headAtFirstRelease, parent);
    } else {
      assert.ok(turns > 1, 'release the first turn before preparing again');
      assert.equal(result.gate?.check, 'stale_base');
      assert.match(result.gate.findings.join('\n'), /Patch conflicts.*producer\.mjs/u);
      assert.equal(headAtFirstRelease, parent);
    }
  });
}

for (const scenario of ['dirty producer edit', 'committed producer edit', 'committed export removal']) {
  test(`a worker-free writer rechecks a moving shared import outside the lock (${scenario})`, async t => {
    const producer = 'apps/example/shared.mjs';
    const consumer = 'apps/example/journey.mjs';
    const { repo, base, git, commit } = fixture(t, {
      [producer]: 'export const shared = 0;\n',
      [consumer]: 'export const journey = 0;\n',
    });
    const candidate = commit(consumer, "export { shared as journey } from './shared.mjs';\n");
    git('read-tree', base);
    const parent = scenario === 'dirty producer edit'
      ? commit('unrelated.txt', 'current writer\n')
      : commit(producer, `export const ${scenario === 'committed export removal' ? 'renamed' : 'shared'} = 1;\n`);
    git('read-tree', base);
    writeFileSync(join(repo, producer), 'export const shared = 2;\n');
    const ref = 'refs/heads/worker-free-first-turn';
    git('update-ref', ref, base);
    let turns = 0;
    const result = await finalizeFrozenCommit({ repo, candidate, ref }, undefined, async (_, run) => {
      if (turns++ === 0) {
        git('update-ref', ref, parent, base);
        if (scenario === 'dirty producer edit') writeFileSync(join(repo, producer), 'export const shared = 3;\n');
      }
      return await run();
    }, () => assert.fail('an app-only packet must never request a publication worker'));
    assert.equal(turns, scenario === 'dirty producer edit' ? 1 : 2, JSON.stringify(result));
    if (scenario === 'committed export removal') {
      assert.equal(result.gate?.check, 'local import closure');
      assert.match(result.gate.findings.join('\n'), /journey\.mjs.*shared/u);
      assert.equal(git('rev-parse', ref), parent);
    } else {
      assert.ok(result.commit, JSON.stringify(result));
      assert.equal(git('rev-parse', `${result.commit}^`), parent);
    }
  });
}

test('a worker-free writer rechecks unchanged reverse importers when a shared export changes', async t => {
  const producer = 'apps/example/primary.mjs';
  const fallback = 'apps/example/fallback.mjs';
  const { repo, base, git, commit } = fixture(t, {
    'apps/example/binding.mjs': 'export const shared = 1;\n',
    [producer]: "export { shared } from './binding.mjs';\n",
    [fallback]: "export { shared } from './binding.mjs';\n",
    'apps/example/barrel.mjs': "export * from './primary.mjs';\nexport * from './fallback.mjs';\n",
    'apps/example/journey.mjs': "export { shared } from './barrel.mjs';\n",
  });
  const candidate = commit(producer, 'export {};\n');
  git('read-tree', base);
  const parent = commit(fallback, 'export {};\n');
  const ref = 'refs/heads/worker-free-reverse';
  git('update-ref', ref, base);
  let turns = 0;
  const result = await finalizeFrozenCommit({ repo, candidate, ref }, undefined, async (_, run) => {
    if (turns++ === 0) git('update-ref', ref, parent, base);
    return await run();
  }, () => assert.fail('an app-only packet must never request a publication worker'));
  assert.equal(turns, 2);
  assert.equal(result.gate?.check, 'local import closure', JSON.stringify(result));
  assert.match(result.gate.findings.join('\n'), /journey\.mjs.*shared/u);
  assert.equal(git('rev-parse', ref), parent);
});

test('a queued lockfile is rechecked when archive attributes change', async t => {
  const { repo, base, git, commit } = fixture(t, {
    'package.json': '{"name":"fixture"}\n',
    'pnpm-lock.yaml': "lockfileVersion: '9.0'\n",
  });
  const dependency = 'examples/leaf/package.json';
  const candidate = commit(dependency, '{"name":"leaf"}\n');
  git('read-tree', base);
  const parent = commit('.gitattributes', '/package.json export-ignore\n');
  const ref = 'refs/heads/lockfile-with-archive-attributes';
  git('update-ref', ref, base);
  const nativeSpawnSync = childProcess.spawnSync;
  const pnpm = t.mock.method(childProcess, 'spawnSync', (command, args, options) => {
    if (command !== 'pnpm') return nativeSpawnSync(command, args, options);
    return !existsSync(join(options.cwd, dependency)) || existsSync(join(options.cwd, 'package.json'))
      ? { status: 0 }
      : { status: 1, stdout: '', stderr: 'ERR_PNPM_OUTDATED_LOCKFILE' };
  });
  syncBuiltinESMExports();
  t.after(() => { pnpm.mock.restore(); syncBuiltinESMExports(); });
  let turns = 0;
  const result = await finalizeFrozenCommit({ repo, candidate, ref }, undefined, async (_, run) => {
    if (turns++ === 0) git('update-ref', ref, parent, base);
    return await run();
  });
  assert.equal(result.gate?.check, 'lockfile');
  assert.equal(git('rev-parse', ref), parent);
  assert.equal(turns, 2);
});

test('publication rechecks a removed export when the parent adds an importer', async t => {
  const producer = 'packages/plugin-sdk/scripts/publicationSpecProducer.mjs';
  const importer = 'packages/plugin-sdk/scripts/publicationSpecImporter.mjs';
  const { repo, base, git, commit } = fixture(t, { [producer]: 'export const removed = 1;\n' });
  const candidate = commit(producer, 'export {};\n');
  git('read-tree', base);
  const parent = commit(importer, "export { removed } from './publicationSpecProducer.mjs';\n");
  const ref = 'refs/heads/v0.3';
  git('update-ref', ref, base);
  const result = await finalizeFrozenCommit({ repo, candidate, ref }, undefined, async (_options, run) => {
    git('update-ref', ref, parent);
    return await run();
  }, async () => ({ generated: [] }));
  assert.equal(result.gate?.check, 'local import closure', JSON.stringify(result));
  assert.match(result.gate.findings.join('\n'), /publicationSpecImporter.*removed/u);
  assert.equal(git('rev-parse', ref), parent);
});

test('publication validates a bundled manifest against replayed transitive workspace inputs', async t => {
  // The tiny committed fixture exercises Git and generation, independent of
  // the developer worker's production scratch-space admission threshold.
  allowFixtureCapture(t);
  const input = 'packages/database-protocol/src/actionIds.ts';
  const companion = 'packages/protocol/src/actionNames.ts';
  const asset = 'apps/cli/assets/bundled-plugin-manifests/klipy.json';
  const codec = 'apps/cli/src/plugins/projection/registry/builtIn/declarationAssetFormat.mjs';
  const failureWriter = new URL('./bundledPluginPublicationFailure.mjs', import.meta.url).href;
  const render = id => renderIndexedBundledDeclaration({
    summary: { v: 1, manifest: {}, inputHintsByActionId: {},
      declarationDigest: id, canonicalDeclarationDigest: id },
    inputSchema: { valuesByActionId: {} }, resultSchema: { valuesByActionId: {} },
  });
  const { repo, git, base, commit } = fixture(t, {
    'apps/cli/package.json': '{"name":"@fixture/cli","dependencies":{"@happier-dev/protocol":"workspace:*"}}',
    'packages/cli-common/package.json': '{"name":"@happier-dev/cli-common"}',
    'packages/cli-common/registerSourceRuntime.mjs': 'export {};',
    'packages/protocol/package.json': '{"name":"@happier-dev/protocol"}',
    'packages/database-protocol/package.json': '{"name":"@happier-dev/database-protocol"}',
    'packages/protocol/scripts/generate-embedded-feature-policies.mjs': 'export function writeEmbeddedFeaturePolicies() {}',
    'packages/plugins/klipy/package.json': '{"name":"@happier-dev/plugins-klipy","dependencies":{"@happier-dev/database-protocol":"workspace:*"}}',
    'packages/plugins/klipy/src/manifest.ts': 'export {};',
    [codec]: readFileSync(new URL('../../' + codec, import.meta.url)),
    [input]: 'export const id = "old";\n',
    [companion]: 'export const name = "initial";\n',
    [asset]: render('old-initial'),
    'apps/cli/scripts/build-owned/generateBundledPluginEntries.ts': `
      import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
      import { dirname, join } from 'node:path';
      import { writeBundledPluginPublicationFailures } from ${JSON.stringify(failureWriter)};
      const output = process.argv[process.argv.indexOf('--daemon-output-root') + 1];
      const read = path => readFileSync(path, 'utf8').split('"')[1];
      const id = read(${JSON.stringify(input)}) + '-' + read(${JSON.stringify(companion)});
      if (id === 'revised-initial') {
        writeBundledPluginPublicationFailures(output, [{
          packageName: '@happier-dev/plugins-klipy', pluginId: 'happier.klipy',
          diagnostic: { code: 'plugin_manifest_invalid', message: 'Unrecognized key packageContent' },
        }]);
      } else {
        const asset = join(output, ${JSON.stringify(asset)});
        mkdirSync(dirname(asset), { recursive: true });
        writeFileSync(asset, ${JSON.stringify(render('revised-newer'))});
        writeBundledPluginPublicationFailures(output, []);
      }
    `,
  });
  const candidate = commit(input, 'export const id = "revised";\n');
  git('read-tree', base);
  const unrelated = commit('shared.txt', 'unrelated newer commit\n');
  git('read-tree', base);
  const winner = commit(companion, 'export const name = "newer";\n');
  writeFileSync(join(repo, input), 'export const id = "dirty";\n');
  git('update-ref', 'HEAD', unrelated, base);
  const invalid = await finalizeFrozenCommit({ repo, candidate, dry: true });
  assert.equal(invalid.gate.check, 'bundled manifest generation');
  assert.match(invalid.gate.findings.join('\n'), /Unrecognized key packageContent/u);
  assert.equal(git('rev-parse', 'HEAD'), unrelated);
  git('update-ref', 'HEAD', winner, unrelated);
  const replay = await finalizeFrozenCommit({ repo, candidate, dry: true });
  assert.ok(replay.commit, JSON.stringify(replay));
  assert.equal(git('show', `${replay.tree}:${asset}`), render('revised-newer').trim());
  git('update-ref', 'HEAD', base, winner);
  let publicationTurns = 0;
  const result = await finalizeFrozenCommit({ repo, candidate }, undefined, async (_, publish) => {
    publicationTurns += 1;
    if (git('rev-parse', 'HEAD') === base) git('update-ref', 'HEAD', winner, base);
    return await publish();
  });
  assert.ok(result.commit, JSON.stringify(result));
  assert.equal(publicationTurns, 2, 'the stale render is discarded before publishing the replacement');
  assert.equal(git('rev-parse', 'HEAD^'), winner);
  assert.equal(git('show', `HEAD:${asset}`), render('revised-newer').trim());
  assert.equal(readFileSync(join(repo, input), 'utf8'), 'export const id = "dirty";\n');
});

test('publication leaves gate-owned projections fresh after an Action edit and dependency refresh on the published tip', async t => {
  allowFixtureCapture(t);
  const actions = 'packages/protocol/src/actions/specs/fixture.ts';
  const output = 'packages/protocol/src/tools/autoApprovedNames.generated.ts';
  const map = 'packages/plugin-sdk/src/actions/actionTypeMap.generated.ts';
  const website = 'apps/website/src/r11/generated/actions-catalog-entries.js';
  const workflow = 'apps/website/src/r11/generated/workflow-starters.js';
  const protocol = 'packages/protocol/src/plugins/ui/hostProvidedProtocolSubpaths.generated.ts';
  const toolchain = 'packages/plugin-sdk/src/ui/build/publicToolchainCompatibility.generated.ts';
  const census = 'packages/plugin-sdk/API.md';
  const browser = 'packages/plugin-sdk/src/index.browser.ts';
  const workflowInput = 'packages/protocol/src/workflows/builtins/fixture.ts';
  const toolchainInput = 'packages/protocol/src/plugins/publicToolchainFactsV1.ts';
  const sdkInput = 'packages/plugin-sdk/src/fixture.ts';
  const companion = 'packages/protocol/src/actions/specs/companion.ts';
  const ancestor = 'export const extra = [];\n';
  const winnerInput = 'export const extra = ["fixture.latest"];\n';
  const original = 'export const names = ["fixture.read"];\n';
  const updated = 'export const names = ["fixture.read", "fixture.add"];\n';
  // These subprocess fixtures implement each generator's real write/check mode.
  const generator = ({ outputs, command, report }) => `
    import { readFileSync, writeFileSync } from 'node:fs';
    const fromRoot = path => new URL('../../../' + path, import.meta.url);
    const value = readFileSync(fromRoot(${JSON.stringify(actions)}), 'utf8')
      + readFileSync(fromRoot(${JSON.stringify(companion)}), 'utf8');
    const outputs = ${JSON.stringify(outputs)};
    if (${command ? `process.argv.includes(${JSON.stringify(command)})` : '!process.argv.includes("--check")'}) {
      for (const path of outputs) writeFileSync(fromRoot(path), value);
    } else if (outputs.some(path => readFileSync(fromRoot(path), 'utf8') !== value)) {
      console.error(${report});
      process.exitCode = 1;
    }
  `;
  const sdkDrift = outputs => JSON.stringify('SdkGeneratedOutputDriftError: '
    + outputs.map(path => Buffer.from(path).toString('hex')).join(','));
  const { repo, git, commit } = fixture(t, {
    'packages/cli-common/package.json': '{"name":"@happier-dev/cli-common"}',
    'packages/cli-common/registerSourceRuntime.mjs': '',
    'packages/protocol/package.json': '{"name":"@happier-dev/protocol"}',
    'packages/protocol/scripts/generate-embedded-feature-policies.mjs': 'export function writeEmbeddedFeaturePolicies() {}',
    'packages/plugin-sdk/package.json': '{"name":"@happier-dev/plugin-sdk","dependencies":{"@happier-dev/protocol":"workspace:*"}}',
    [actions]: original,
    [companion]: ancestor,
    [output]: original,
    [map]: original,
    [website]: original,
    [workflow]: original,
    [protocol]: original,
    [toolchain]: original,
    [census]: original,
    [browser]: original,
    [workflowInput]: original,
    [toolchainInput]: original,
    [sdkInput]: original,
    'apps/website/package.json': '{"name":"@happier-dev/website"}',
    'apps/website/scripts/generate-actions-catalog.mjs': generator({
      outputs: [website],
      report: JSON.stringify('Stale generated website data: src/r11/generated/actions-catalog-entries.js. Run `pnpm run generate:actions`.'),
    }),
    'apps/website/scripts/generate-workflow-starters.mjs': generator({
      outputs: [workflow],
      report: JSON.stringify('Stale generated workflow starter files: workflow-starters.js. Re-run the generator.'),
    }),
    'packages/plugin-sdk/scripts/apiSurfaceCli.mjs': generator({
      outputs: [census, browser], command: '--write-source-projections', report: sdkDrift([census, browser]),
    }),
    'packages/plugin-sdk/scripts/generatePublicToolchainCompatibility.mjs': generator({
      outputs: [toolchain], command: '--write-source-output', report: sdkDrift([toolchain]),
    }),
    'packages/protocol/scripts/generate-exports.mjs': generator({
      outputs: [protocol], command: '--write',
      report: JSON.stringify('Protocol exports are stale (package.json exports or the generated Plugin UI host modules). Run pnpm --filter @happier-dev/protocol generate:exports.'),
    }),
    'packages/protocol/scripts/hostProvidedModules.mjs': `
      export const HOST_PROVIDED_SUBPATHS_FILE = ${JSON.stringify(protocol.slice('packages/protocol/'.length))};
      export const HOST_PROVIDED_MODULES_FILE = 'src/plugins/ui/hostProvidedProtocolModules.generated.ts';
      export const HOST_PROVIDED_MODULE_LOADERS_FILE = 'src/plugins/ui/hostProvidedProtocolModuleLoaders.generated.ts';
    `,
    'packages/plugin-sdk/scripts/generateActionTypeMap.mjs': `
      import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
      import { dirname } from 'node:path';
      import { fileURLToPath } from 'node:url';
      const file = path => fileURLToPath(new URL('../../../' + path, import.meta.url));
      const source = readFileSync(file(${JSON.stringify(actions)}), 'utf8')
        + readFileSync(file(${JSON.stringify(companion)}), 'utf8');
      if (process.argv.includes('--write')) {
        const paths = [file(${JSON.stringify(output)}), file(${JSON.stringify(map)})];
        for (const path of paths) writeFileSync(path, source);
        const cache = file('packages/plugin-sdk/node_modules/.cache/happier-action-type-map.json');
        mkdirSync(dirname(cache), { recursive: true });
        writeFileSync(cache, JSON.stringify({ version: 1, outputPath: paths[1], outputDigests: paths.map(path => [path, 'fixture']) }));
      } else if (source !== readFileSync(file(${JSON.stringify(output)}), 'utf8')) {
        console.error('ActionDtoDriftError: is stale ' + Buffer.from('${output}').toString('hex'));
        process.exitCode = 1;
      }
    `,
  });
  git('update-index', '--chmod=+x', website);
  git('commit', '-qm', 'website catalog is executable');
  const base = git('rev-parse', 'HEAD');
  for (const scenario of ['authored', 'generated', 'refresh']) {
    const withFixedOutput = scenario === 'generated';
    git('read-tree', base);
    commit(toolchainInput, updated);
    commit(workflowInput, updated);
    commit(sdkInput, updated);
    const authored = commit(actions, updated);
    const queued = withFixedOutput ? commit(output, updated + ancestor) : authored;
    git('read-tree', base);
    commit(companion, winnerInput);
    const winner = commit(output, original + winnerInput);
    if (scenario === 'refresh') {
      git('update-ref', 'HEAD', winner);
      const { withDependencyRefreshLock } = await import('../../apps/stack/scripts/utils/proc/dependency_refresh.mjs');
      const { promise: acquired, resolve: reportAcquired } = Promise.withResolvers();
      const { promise: released, resolve: releaseWriter } = Promise.withResolvers();
      const invocationId = '1234567890abcdef1234567890abcdef';
      const writer = withDependencyRefreshLock({ installDir: repo, env: { ...process.env, INVOCATION_ID: invocationId } }, async () => {
        reportAcquired();
        await released;
      });
      await Promise.race([acquired, writer]);
      const notice = process.env.HAPPIER_WORKSPACE_BUILD_NOTICE_AFTER_MS;
      process.env.HAPPIER_WORKSPACE_BUILD_NOTICE_AFTER_MS = '0';
      const output = process.stderr.write.bind(process.stderr);
      let waitNotice;
      let refLockHeld = false;
      let waitedUnderRefLock = false;
      const stderr = t.mock.method(process.stderr, 'write', (chunk, ...args) => {
        if (String(chunk).includes('waiting for dependency refresh lock')) {
          waitNotice = String(chunk);
          waitedUnderRefLock ||= refLockHeld;
          releaseWriter();
        }
        return output(chunk, ...args);
      });
      const publication = { lostWriterTurns: 2, preparationMs: 2000 };
      try {
        const result = await finalizeFrozenCommit({ repo, candidate: queued, publication }, undefined,
          (options, run) => withCommitLock(options, async () => {
            refLockHeld = true;
            try { return await run(); }
            finally { refLockHeld = false; }
          }));
        assert.ok(result.commit, JSON.stringify(result));
        assert.ok(waitNotice, 'the busy dependency writer was observed');
        assert.ok(waitNotice.includes(`invocation=${invocationId}`), waitNotice);
        assert.equal(waitedUnderRefLock, false, 'the dependency writer can finish with the ref unlocked');
      } finally {
        releaseWriter();
        await writer;
        publication.releasePreparation?.();
        stderr.mock.restore();
        if (notice === undefined) delete process.env.HAPPIER_WORKSPACE_BUILD_NOTICE_AFTER_MS;
        else process.env.HAPPIER_WORKSPACE_BUILD_NOTICE_AFTER_MS = notice;
      }
      assert.equal(git('show', `HEAD:${map}`), (updated + winnerInput).trim());
      continue;
    }
    let publicationTurns = 0;
    const result = await finalizeFrozenCommit({ repo, candidate: queued }, undefined, async (_, publish) => {
      publicationTurns += 1;
      git('update-ref', 'HEAD', winner);
      return await publish();
    });
    assert.ok(result.commit, JSON.stringify(result));
    assert.equal(publicationTurns, 2);
    assert.equal(git('rev-parse', 'HEAD^'), winner);
    assert.equal(git('show', `HEAD:${output}`), (updated + winnerInput).trim());
    assert.equal(git('show', `HEAD:${map}`), (updated + winnerInput).trim());
    for (const path of [workflow, protocol, toolchain, census, browser]) {
      assert.equal(git('show', `HEAD:${path}`), (updated + winnerInput).trim(), path);
    }
    assert.equal(git('show', `HEAD:${website}`), original.trim());
    assert.match(git('ls-tree', 'HEAD', '--', website), /^100755 blob /u);
    const paths = git('diff', '--name-only', 'HEAD^', 'HEAD').split('\n');
    assert.deepEqual(await checkCommitGeneratedOutputFreshness({
      repo, tree: result.tree, paths, env: process.env,
    }), [website]);
  }
});

test('a queued migration checks the new parent for a timestamp collision', t => {
  const { base, git, migration, commit, publish } = fixture(t);
  const original = '20261208110000_first';
  const next = '20261208110100';
  const candidate = commit(migration.replace(original, next + '_candidate'), 'SELECT 2;\n');
  git('read-tree', base);
  const winner = commit(migration.replace(original, next + '_winner'), 'SELECT 3;\n');
  git('update-ref', 'HEAD', winner, base);
  const result = publish(candidate);
  assert.equal(result.status, 10, result.stdout + result.stderr);
  assert.match(result.stderr, /duplicate migration timestamp/);
  assert.equal(git('rev-parse', 'HEAD'), winner);
});

test('the v0.3 publisher requires a Lane trailer', t => {
  const { git, base, commit, publish } = fixture(t);
  git('update-ref', 'refs/heads/v0.3', base);
  const result = publish(commit('lane.txt', 'selected\n', 'missing trailer'), 'refs/heads/v0.3');
  assert.equal(result.status, 10, result.stdout + result.stderr);
  assert.match(result.stderr, /Lane:/);
  assert.equal(git('rev-parse', 'refs/heads/v0.3'), base);
});

test('publication refuses a multi-file pnpm patch with a missing Git file header', t => {
  const { base, git, commit, publish } = fixture(t);
  const candidate = commit('patches/vendor.patch', [
    'diff --git a/first.js b/first.js',
    '--- a/first.js',
    '+++ b/first.js',
    '@@ -1 +1 @@',
    '-original',
    '+changed',
    '--- a/second.js',
    '+++ b/second.js',
    '@@ -1 +1 @@',
    '-original',
    '+changed',
    '',
  ].join('\n'));
  const result = publish(candidate);
  assert.equal(result.status, 10, result.stdout + result.stderr);
  assert.match(result.stderr, /patches\/vendor\.patch.*diff --git/);
  assert.equal(git('rev-parse', 'HEAD'), base);
});

test('publication accepts a single plain patch and Git file headers outside patch hunks', async t => {
  const patch = [
    '--- a/first.js',
    '+++ b/first.js',
    '@@ -1 +1 @@',
    '--- old code',
    '+++ new code',
    '',
  ].join('\n');
  await t.test('single plain patch', t => {
    const { commit, publish } = fixture(t);
    const result = publish(commit('patches/vendor.patch', patch));
    assert.equal(result.status, 0, result.stdout + result.stderr);
  });
  await t.test('multiple Git file sections', t => {
    const { commit, publish } = fixture(t);
    const bytes = 'diff --git a/first.js b/first.js\n' + patch
      + 'diff --git a/second.js b/second.js\nold mode 100644\nnew mode 100755\n';
    const result = publish(commit('patches/vendor.patch', bytes));
    assert.equal(result.status, 0, result.stdout + result.stderr);
  });
});

test('a queued lockfile cannot add an importer whose manifest the new parent removed', t => {
  const { repo, git } = fixture(t);
  mkdirSync(join(repo, 'packages', 'leaf'), { recursive: true });
  writeFileSync(join(repo, 'package.json'), '{}\n');
  writeFileSync(join(repo, 'packages', 'leaf', 'package.json'), '{"name":"leaf"}\n');
  writeFileSync(join(repo, 'pnpm-workspace.yaml'), 'packages:\n  - packages/*\n');
  git('add', '--all');
  git('commit', '-qm', 'manifest workspace');
  const base = git('rev-parse', 'HEAD');
  const lock = 'pnpm-lock.yaml';
  writeFileSync(join(repo, lock), "lockfileVersion: '9.0'\n\nimporters:\n  .: {}\n  packages/leaf:\n    dependencies: {}\n");
  git('add', lock);
  const candidate = git('commit-tree', git('write-tree'), '-p', base, '-m', 'add pnpm lockfile');
  git('read-tree', base);
  git('rm', 'packages/leaf/package.json');
  git('commit', '-qm', 'remove leaf');
  const head = git('rev-parse', 'HEAD');
  const result = runPublisher(repo, candidate);
  assert.equal(result.status, 10, result.stdout + result.stderr);
  assert.match(result.stderr, /lockfile importer without a tracked package.json/);
  assert.equal(git('rev-parse', 'HEAD'), head);
});

test('a killed writer can rerun after another packet publishes and repair the shared index', {
  timeout: 15_000, skip: process.platform === 'win32',
}, t => {
  const { repo, git, base, commit } = fixture(t);
  const candidate = commit('shared.txt', 'selected\n');
  git('read-tree', base);
  const later = commit('later.txt', 'later\n');
  git('read-tree', base);
  const gitBin = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();
  const bin = join(repo, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'git'), `#!/bin/sh
if [ "$1" = update-ref ]; then
  kill -KILL "$PPID"
  exit 1
fi
exec "$FIXTURE_GIT" "$@"
`, { mode: 0o755 });
  const killed = runPublisher(repo, candidate, 'refs/heads/main', {
    ...process.env, PATH: bin + delimiter + process.env.PATH, FIXTURE_GIT: gitBin,
  });
  assert.equal(killed.signal, 'SIGKILL', killed.stdout + killed.stderr);
  assert.equal(git('rev-parse', 'HEAD'), base);

  const first = runPublisher(repo, later);
  assert.equal(first.status, 0, first.stdout + first.stderr);
  const published = runPublisher(repo, candidate);
  assert.equal(published.status, 0, published.stdout + published.stderr);
  assert.equal(git('rev-parse', 'HEAD^'), later);
  assert.equal(git('show', 'HEAD:shared.txt'), 'selected');
  assert.equal(git('show', 'HEAD:later.txt'), 'later');
  assert.equal(git('diff', '--cached', '--name-only'), '');
});

test('a publisher killed just after CAS leaves an actionable index recovery command', {
  skip: process.platform === 'win32',
}, t => {
  const { repo, git, base, commit } = fixture(t);
  const candidate = commit('shared.txt', 'selected\n');
  git('read-tree', base);
  const gitBin = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();
  const bin = join(repo, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'git'), `#!/bin/sh
if [ "$1" = update-ref ]; then
  "$FIXTURE_GIT" "$@" || exit $?
  kill -KILL "$PPID"
  exit 0
fi
exec "$FIXTURE_GIT" "$@"
`, { mode: 0o755 });
  const result = runPublisher(repo, candidate, 'refs/heads/main', {
    ...process.env, PATH: bin + delimiter + process.env.PATH, FIXTURE_GIT: gitBin,
  });
  assert.equal(result.signal, 'SIGKILL', result.stdout + result.stderr);
  assert.equal(git('rev-parse', 'HEAD'), candidate);
  assert.equal(git('show', ':shared.txt'), 'original');
  assert.ok(result.stderr.includes('node scripts/git/commitFromPrivateIndex.mjs --sync-commit ' + candidate), result.stderr);
  execFileSync(process.execPath, [privateIndex, '--sync-commit', candidate], { cwd: repo });
  assert.equal(git('diff', '--cached', '--name-only'), '');
});

test('the shell writer rejects board files in patches and whole-file entries', t => {
  const { repo, git, base, commit } = fixture(t);
  const name = '.project/fixture.md';
  const candidate = commit(name, 'board coordination\n');
  git('read-tree', base);
  writeFileSync(join(repo, 'packet'), git('diff', '--full-index', base, candidate) + '\n');
  writeFileSync(join(repo, 'message'), 'fix: board fixture\n');
  writeFileSync(join(repo, 'whole-files'), name + '\n');
  for (const args of [['-', 'packet'], ['whole-files']]) {
    const result = spawnSync('bash', [wrapper, 'message', ...args], { cwd: repo, encoding: 'utf8' });
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stderr, /Never stage \.project paths/);
    assert.equal(git('rev-parse', 'HEAD'), base);
  }
});

test('the authorized partial writer reconciles exact dependency preimages and preserves foreign work', t => {
  const clean = 'patches/retired.patch';
  const dirty = 'patches/active.patch';
  const stagedOnly = 'patches/staged.patch';
  const cleanBytes = 'retired dependency patch\n';
  const dirtyBytes = 'active dependency patch\n';
  const stagedOnlyBytes = 'staged dependency patch\n';
  const { repo, git, base } = fixture(t, {
    [clean]: cleanBytes,
    [dirty]: dirtyBytes,
    [stagedOnly]: stagedOnlyBytes,
  });
  const paths = [clean, dirty, stagedOnly];
  for (const name of paths) rmSync(join(repo, name));
  const packet = git('diff', '--full-index', '--binary', base, '--', ...paths);
  writeFileSync(join(repo, 'packet'), packet + '\n');
  writeFileSync(join(repo, 'message'), 'fix: remove retired dependency patches\n');
  writeFileSync(join(repo, clean), cleanBytes);
  writeFileSync(join(repo, dirty), dirtyBytes + 'foreign disk change\n');
  writeFileSync(join(repo, stagedOnly), 'foreign staged patch\n');
  git('add', '--', stagedOnly);
  const staged = git('ls-files', '--stage', '--', stagedOnly);
  writeFileSync(join(repo, stagedOnly), stagedOnlyBytes);

  const result = spawnSync('bash', [wrapper, 'message', '-', 'packet'], {
    cwd: repo,
    encoding: 'utf8',
    env: { ...process.env, P03_CP_EXACT_PREIMAGE: '1', P03_COMMIT_KICK: 'true' },
  });

  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(git('ls-tree', 'HEAD', '--', ...paths), '');
  assert.equal(existsSync(join(repo, clean)), false);
  assert.equal(readFileSync(join(repo, dirty), 'utf8'), dirtyBytes + 'foreign disk change\n');
  assert.equal(readFileSync(join(repo, stagedOnly), 'utf8'), stagedOnlyBytes);
  assert.equal(git('ls-files', '--stage', '--', stagedOnly), staged);
  assert.match(result.stderr, /unproven-preimage/);
});

test('an exclusive holder is visible and a blocked writer reports its wait once', {
  timeout: 10_000, skip: process.platform === 'win32' || spawnSync('flock', ['--version']).status !== 0,
}, async t => {
  const { repo } = fixture(t);
  const code = `
    import { withCommitLock } from '${lockModule}';
    await withCommitLock({ repo: process.cwd(), lane: process.argv[1] }, async () => {
      process.send('locked');
      if (process.argv[1] === 'HOLDER') await new Promise(resolve => process.once('message', resolve));
      process.disconnect();
    });
  `;
  const start = lane => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', code, lane], {
      cwd: repo, stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
    });
    t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill(); });
    return child;
  };
  const holder = start('HOLDER');
  await once(holder, 'message');
  const marker = join(repo, '.git', 'p03-commit-partial.lock.holder');
  const details = JSON.parse(readFileSync(marker, 'utf8'));
  assert.equal(details.pid, holder.pid);
  assert.equal(details.lane, 'HOLDER');
  assert.ok(Number.isFinite(Date.parse(details.startedAt)));

  const waiter = start('WAITER');
  const closed = once(waiter, 'close');
  let output = '';
  await new Promise(resolve => {
    waiter.stderr.setEncoding('utf8').on('data', chunk => {
      output += chunk;
      if (output.includes('Waiting for commit publication lock')) resolve();
    });
  });
  assert.match(output, /HOLDER/);
  holder.send('release');
  assert.equal((await closed)[0], 0);
  assert.equal(output.match(/Waiting for commit publication lock/g)?.length, 1);
  assert.equal(existsSync(marker), false);
});

const protectedRenderTest = (outcome, refuses) => test('after two moved parents a rendering packet ' + outcome, async t => {
  allowFixtureCapture(t);
  const input = 'packages/protocol/src/actions/specs/example.ts';
  const dto = 'packages/plugin-sdk/src/actions/dtos/example.generated.ts';
  const map = 'packages/plugin-sdk/src/actions/actionTypeMap.generated.ts';
  const source = value => 'export type Example = ' + JSON.stringify(value) + ';';
  const { repo, git, base, commit } = fixture(t, {
    [input]: source('before'),
    [dto]: source('before'),
    [map]: source('before'),
    'packages/cli-common/package.json': '{"name":"@happier-dev/cli-common"}',
    'packages/cli-common/registerSourceRuntime.mjs': 'export {};',
    'packages/protocol/package.json': '{"name":"@happier-dev/protocol"}',
    'packages/protocol/scripts/generate-embedded-feature-policies.mjs': 'export function writeEmbeddedFeaturePolicies() {}',
    'packages/plugin-sdk/package.json': '{"name":"@happier-dev/plugin-sdk"}',
    'packages/plugin-sdk/scripts/generateActionTypeMap.mjs': `
      import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
      import { resolve } from 'node:path';
      if (${refuses}) throw new Error('fixture renderer refused');
      const outputs = [${JSON.stringify(dto)}, ${JSON.stringify(map)}].map(path => resolve('..', '..', path));
      for (const file of outputs) writeFileSync(file, readFileSync('../../${input}'));
      mkdirSync('node_modules/.cache', { recursive: true });
      writeFileSync('node_modules/.cache/happier-action-type-map.json',
        JSON.stringify({ version: 1, outputPath: outputs[1], outputDigests: outputs.map(path => [path, 'fixture']) }));
    `,
  });
  const candidate = commit(input, source('after'));
  git('read-tree', base);
  const ref = 'refs/heads/v0.3';
  const parents = [];
  let parent = base;
  for (let round = 1; round <= 3; round++) {
    const tree = git('rev-parse', commit('tsconfig.json', '{}'+ '\n'.repeat(round)) + '^{tree}');
    parent = git('commit-tree', tree, '-p', parent, '-m', 'Competing writer ' + round);
    parents.push(parent);
  }
  git('update-ref', ref, base);
  let turns = 0;
  let protectedChecks;
  const logs = [];
  const report = t.mock.method(console, 'error', line => logs.push(String(line)));
  const result = await finalizeFrozenCommit({ repo, candidate, ref }, undefined, (options, run) => {
    const competing = parents[turns++];
    if (competing) git('update-ref', ref, competing);
    return withCommitLock(options, async () => {
      const start = logs.length;
      const result = await run();
      if (turns === 3) protectedChecks = logs.slice(start);
      return result;
    });
  });
  report.mock.restore();
  assert.equal(turns, 3, logs.filter(line => line.includes('progress-turn') || line.includes('lock-yield')).join('\n'));
  if (refuses) {
    assert.equal(result.gate?.verdict, 'refused');
    assert.match(result.gate?.findings.join(' '), /fixture renderer refused/u);
    assert.equal(git('rev-parse', ref), parents[2]);
  } else {
    assert.ok(result.commit, JSON.stringify(result));
    assert.equal(git('rev-parse', result.commit + '^'), parents[2]);
    assert.equal(git('show', result.commit + ':' + dto), source('after'));
  }
  assert.ok(protectedChecks.some(line => line.includes('"segment":"progress-turn"')));
  assert.ok(protectedChecks.every(line => !line.includes('"check":"syntax"')));
});

protectedRenderTest('prepares and publishes in its next turn', false);
protectedRenderTest('returns its renderer refusal in its next turn', true);
