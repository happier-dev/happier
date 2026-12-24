// @happier-test-preparation source-condition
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
import { finalizeFrozenCommit } from './commitGate.mjs';
import { publicationRenderScope } from './commitTreeEntryLoads.mjs';
import { withCommittedCommitGate } from './commitGateBootstrap.mjs';
import { isWorkspaceBundleLockActive } from './workspaceBundleLock.mjs';
import { acquireCommitPreparation, commitGateLockPath, withCommitLock, withCommitPreparation } from './commitWriterLock.mjs';

const gate = fileURLToPath(new URL('./commitGate.mjs', import.meta.url));
const privateIndex = fileURLToPath(new URL('../git/commitFromPrivateIndex.mjs', import.meta.url));
const lockModule = new URL('./commitWriterLock.mjs', import.meta.url);

function runPublisher(repo, candidate, ref = 'refs/heads/main', env = process.env) {
  return spawnSync(process.execPath, [gate, '--candidate=' + candidate, '--ref=' + ref], { cwd: repo, env, encoding: 'utf8' });
}

function allowFixtureCapture(t, availableKiB = () => 67108864) {
  const nativeSpawnSync = childProcess.spawnSync;
  const disk = t.mock.method(childProcess, 'spawnSync', (command, args, options) => command === 'df'
    ? { status: 0, stdout: `fixture 67108864 0 ${availableKiB()} 0% /\n` }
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
  const message = 'fix(tooling): publish\n\nLane: FIXTURE\nSecurity-Review: none\n';
  const commit = (name, bytes, commitMessage = message) => {
    write(name, bytes);
    git('add', '--', name);
    return git('commit-tree', git('write-tree'), '-p', base, '-m', commitMessage);
  };
  const publish = (candidate, ref) => runPublisher(repo, candidate, ref);
  return { repo, git, base, migration, commit, publish };
}

for (const [label, source, entry, output] of [
  ['ordinary Settings change', 'apps/ui/sources/text/translations/en.ts',
    'apps/ui/scripts/generateSettingsDiscoveryEnglish.ts', 'packages/protocol/src/actions/settings/settingsDiscoveryEnglish.generated.ts'],
  ['Protocol schema change', 'packages/protocol/src/plugins/manifest/fixture.ts',
    'apps/website/scripts/generate-plugin-manifest-schema.mjs', 'apps/website/public/schemas/plugin-manifest-v2.json'],
]) test('source-first publication lands only authored files for ' + label, async t => {
  allowFixtureCapture(t);
  const marker = join(mkdtempSync(join(tmpdir(), 'happier-source-first-')), 'rendered');
  t.after(() => rmSync(dirname(marker), { recursive: true, force: true }));
  const { repo, git, base, commit } = fixture(t, {
    [source]: 'export const schema = "before";',
    [output]: 'export const projected = "before";',
    [entry]: `
      import { writeFileSync } from 'node:fs';
      writeFileSync(${JSON.stringify(marker)}, 'renderer ran');
      throw new Error('ordinary source publication started its registered renderer');
    `,
    'packages/cli-common/package.json': '{"name":"@happier-dev/cli-common"}',
    'packages/cli-common/registerSourceRuntime.mjs': 'export {};',
    'packages/protocol/package.json': '{"name":"@happier-dev/protocol"}',
    'packages/protocol/scripts/generate-embedded-feature-policies.mjs': 'export function writeEmbeddedFeaturePolicies() {}',
  });
  const ref = 'refs/heads/v0.3';
  git('update-ref', ref, base);
  commit(source, 'export const schema = "after";');
  const candidate = commit(output, 'export const projected = "from the lane";');
  const result = await finalizeFrozenCommit({ repo, candidate, ref });
  assert.ok(result.commit, JSON.stringify(result));
  assert.equal(git('diff', '--name-only', base, ref), source);
  assert.equal(git('show', ref + ':' + output), 'export const projected = "before";');
  assert.equal(existsSync(marker), false);
});

test('a database schema change lands with its generated provider schemas', async t => {
  allowFixtureCapture(t);
  const schema = 'apps/server/prisma/schema.prisma';
  const copies = ['apps/server/prisma/sqlite/schema.prisma', 'apps/server/prisma/mysql/schema.prisma'];
  const { repo, git, base, commit } = fixture(t, Object.fromEntries([schema, ...copies].map(path => [path, 'model Before {}\n'])));
  const ref = 'refs/heads/v0.3';
  git('update-ref', ref, base);
  let candidate;
  for (const path of [schema, ...copies]) candidate = commit(path, 'model After {}\n');
  const result = await finalizeFrozenCommit({ repo, candidate, ref });
  assert.ok(result.commit, JSON.stringify(result));
  for (const path of [schema, ...copies]) assert.equal(git('show', ref + ':' + path), 'model After {}');
});

for (const missing of ['export', 'module']) {
  test('source-first publication renders a registered output needed by its newly authored ' + missing + ' import', async t => {
    allowFixtureCapture(t);
    const output = 'packages/sdk/src/actions/generated.ts';
    const consumer = 'packages/sdk/src/actions/consumer.ts';
    const { repo, git, base, commit } = fixture(t, {
      ...(missing === 'export' ? { [output]: 'export const previous = 1;' } : {}),
      [consumer]: 'export const local = 1;',
      'packages/sdk/scripts/generateActions.ts': `
        import { writeFileSync } from 'node:fs';
        writeFileSync(${JSON.stringify(output)}, 'export const previous = 1; export const generated = 2;');
      `,
      'packages/cli-common/package.json': '{"name":"@happier-dev/cli-common"}',
      'packages/cli-common/registerSourceRuntime.mjs': 'export {};',
      'packages/protocol/package.json': '{"name":"@happier-dev/protocol"}',
      'packages/protocol/scripts/generate-embedded-feature-policies.mjs': 'export function writeEmbeddedFeaturePolicies() {}',
    });
    const ref = 'refs/heads/v0.3';
    git('update-ref', ref, base);
    const candidate = commit(consumer, "export { generated } from './generated.js';");
    const result = await finalizeFrozenCommit({ repo, candidate, ref });
    assert.ok(result.commit, JSON.stringify(result));
    assert.equal(git('diff', '--name-only', base, ref), [consumer, output].join('\n'));
    assert.equal(git('show', ref + ':' + output), 'export const previous = 1; export const generated = 2;');
  });
}

test('source-first publication renders a newly authored Protocol package alias needed by its own import', async t => {
  allowFixtureCapture(t);
  const manifest = 'packages/protocol/package.json';
  const aliases = 'packages/protocol/export-aliases.json';
  const consumer = 'apps/server/sources/fixture.ts';
  const { repo, git, base, commit } = fixture(t, {
    [manifest]: JSON.stringify({ name: '@happier-dev/protocol', exports: { './*': { 'happier-source': './src/*.ts' } } }),
    [aliases]: '{}',
    'packages/protocol/src/existing.ts': 'export const present = 1;',
    'packages/protocol/scripts/generate-exports.mjs': `
      import { readFileSync, writeFileSync } from 'node:fs';
      const manifest = JSON.parse(readFileSync(${JSON.stringify(manifest)}));
      const aliases = JSON.parse(readFileSync(${JSON.stringify(aliases)}));
      manifest.exports = { './*': { 'happier-source': './src/*.ts' } };
      for (const [exportName, path] of Object.entries(aliases)) manifest.exports[exportName] = { 'happier-source': path };
      writeFileSync(${JSON.stringify(manifest)}, JSON.stringify(manifest));
    `,
    'packages/protocol/scripts/hostProvidedModules.mjs': `
      export const HOST_PROVIDED_SUBPATHS_FILE = 'src/subpaths.ts';
      export const HOST_PROVIDED_MODULES_FILE = 'src/modules.ts';
      export const HOST_PROVIDED_MODULE_LOADERS_FILE = 'src/loaders.ts';
    `,
    'packages/protocol/scripts/generate-embedded-feature-policies.mjs': 'export function writeEmbeddedFeaturePolicies() {}',
    'packages/cli-common/package.json': '{"name":"@happier-dev/cli-common"}',
    'packages/cli-common/registerSourceRuntime.mjs': 'export {};',
  });
  const ref = 'refs/heads/v0.3';
  git('update-ref', ref, base);
  commit(aliases, '{"./new-alias":"./src/existing.ts"}');
  const candidate = commit(consumer, "export { present } from '@happier-dev/protocol/new-alias';");
  const result = await finalizeFrozenCommit({ repo, candidate, ref });
  assert.ok(result.commit, JSON.stringify(result));
  assert.deepEqual(JSON.parse(git('show', `${ref}:${manifest}`)).exports['./new-alias'], { 'happier-source': './src/existing.ts' });
  assert.equal(git('diff', '--name-only', base, ref), [consumer, aliases, manifest].join('\n'));

  git('symbolic-ref', 'HEAD', ref);
  const { rollingGenerated } = await import('./commitPackageTypecheck.mjs');
  assert.equal(await rollingGenerated(repo), 0);
  const proofRef = 'refs/p03/generated-current';
  const firstProof = git('rev-parse', proofRef);
  assert.equal(git('rev-parse', `${firstProof}^`), result.commit);
  git('read-tree', result.commit);
  commit(aliases, '{}');
  const removal = git('commit-tree', git('write-tree'), '-p', result.commit,
    '-m', 'fix: remove the Protocol alias\n\nLane: FIXTURE');
  const source = await finalizeFrozenCommit({ repo, candidate: removal, ref });
  assert.ok(source.commit, JSON.stringify(source));
  assert.equal(git('diff', '--name-only', result.commit, source.commit), aliases);
  const notices = [];
  assert.equal(await rollingGenerated(repo, { post: entry => notices.push(entry) }), 75);
  assert.equal(git('rev-parse', proofRef), firstProof);
  assert.equal(git('rev-parse', 'HEAD'), source.commit);
  assert.ok(notices.some(entry => entry.includes(consumer) && entry.includes('@happier-dev/protocol/new-alias')), notices.join('\n'));
});

function deletedModuleFixture(t, files = {}) {
  allowFixtureCapture(t);
  const table = 'packages/protocol/src/plugins/ui/hostProvidedProtocolModules.generated.ts';
  const removed = 'packages/protocol/src/removed.ts';
  const reader = 'packages/protocol/src/reader.ts';
  const { repo, git, base, commit } = fixture(t, {
    'packages/protocol/package.json': JSON.stringify({ name: '@happier-dev/protocol', exports: { './*': { 'happier-source': './src/*.ts' } } }),
    'packages/protocol/export-aliases.json': '{}',
    'packages/protocol/src/kept.ts': 'export const kept = 1;',
    [removed]: 'export const removed = 1;',
    [reader]: "export { removed } from './removed.js';",
    [table]: "export const modules = { kept: () => import('../../kept.js'), removed: () => import('../../removed.js') };\n",
    'packages/protocol/scripts/generate-exports.mjs': `
      import { existsSync, writeFileSync } from 'node:fs';
      const names = ['kept', 'removed'].filter(name => existsSync('packages/protocol/src/' + name + '.ts'));
      writeFileSync(${JSON.stringify(table)}, 'export const modules = { '
        + names.map(name => name + ": () => import('../../" + name + ".js')").join(', ') + ' };\\n');
    `,
    'packages/protocol/scripts/hostProvidedModules.mjs': `
      export const HOST_PROVIDED_SUBPATHS_FILE = 'src/plugins/ui/hostProvidedProtocolSubpaths.generated.ts';
      export const HOST_PROVIDED_MODULES_FILE = 'src/plugins/ui/hostProvidedProtocolModules.generated.ts';
      export const HOST_PROVIDED_MODULE_LOADERS_FILE = 'src/plugins/ui/hostProvidedProtocolModuleLoaders.generated.ts';
    `,
    'packages/protocol/scripts/generate-embedded-feature-policies.mjs': 'export function writeEmbeddedFeaturePolicies() {}',
    'packages/cli-common/package.json': '{"name":"@happier-dev/cli-common"}',
    'packages/cli-common/registerSourceRuntime.mjs': 'export {};',
    ...files,
  });
  const ref = 'refs/heads/v0.3';
  git('update-ref', ref, base);
  const deletion = (...paths) => {
    git('read-tree', base);
    git('rm', '-q', '--cached', '--', ...paths);
    return git('commit-tree', git('write-tree'), '-p', base, '-m', 'fix: remove a module\n\nLane: FIXTURE');
  };
  return { repo, git, base, commit, ref, table, removed, reader, deletion };
}

test('source-first publication renders the generated table that still imports a deleted module', async t => {
  const { repo, git, base, ref, table, removed, reader, deletion } = deletedModuleFixture(t);
  // An authored reader still needs the module, so rendering the table cannot make this packet valid.
  const refused = await finalizeFrozenCommit({ repo, candidate: deletion(removed), ref });
  assert.equal(refused.gate?.check, 'local import closure', JSON.stringify(refused));
  assert.ok(refused.gate.findings.some(finding => finding.includes(reader)), JSON.stringify(refused));
  assert.equal(git('rev-parse', ref), base);

  const result = await finalizeFrozenCommit({ repo, candidate: deletion(removed, reader), ref });
  assert.ok(result.commit, JSON.stringify(result));
  assert.equal(git('diff', '--name-only', base, ref), [table, reader, removed].join('\n'));
  assert.equal(git('show', ref + ':' + table), "export const modules = { kept: () => import('../../kept.js') };");
});

test('a repaired table keeps its render when an unrelated landing imports the same package', async t => {
  const { repo, git, base, commit, ref, removed, reader, deletion } = deletedModuleFixture(t, {
    'packages/plugin-sdk/package.json': '{"name":"@happier-dev/plugin-sdk"}',
    'packages/plugin-sdk/scripts/generateActionTypeMap.mjs': "throw new Error('the table does not need this writer');",
  });
  const { publishDependencyRefreshMarker } = await import('../../apps/stack/scripts/utils/proc/dependency_refresh.mjs');
  mkdirSync(join(repo, 'node_modules'), { recursive: true });
  await publishDependencyRefreshMarker({ installDir: repo, identity: 'fixture' });
  const candidate = deletion(removed, reader);
  git('read-tree', base);
  const parent = commit('apps/example/consumer.ts', "export { kept } from '@happier-dev/protocol/kept';\n");
  const logs = [];
  t.mock.method(console, 'error', line => logs.push(String(line)));
  let moved = false;
  const result = await finalizeFrozenCommit({ repo, candidate, ref }, undefined, (options, run) => {
    if (!moved && logs.some(line => line.includes('"segment":"runtime-generated"'))) {
      moved = true;
      git('update-ref', ref, parent, base);
    }
    return withCommitLock(options, run);
  });
  assert.ok(result.commit, JSON.stringify(result));
  assert.equal(git('rev-parse', ref + '^'), parent);
  assert.equal(logs.filter(line => line.includes('"segment":"runtime-generated"')).length, 1, logs.join('\n'));
  assert.equal(logs.filter(line => line.includes('"check":"local import closure"')).length, 2, 'the finished import check must be kept');
});

test('a second table render holds back a landing that would invalidate it again', async t => {
  const { repo, git, base, commit, ref, table, removed, reader, deletion } = deletedModuleFixture(t);
  const candidate = deletion(removed, reader);
  git('read-tree', base);
  const parent = commit('packages/protocol/src/kept.ts', 'export const kept = 2;');
  const competing = commit('packages/protocol/src/later.ts', 'export const later = 1;');
  const logs = [];
  let peer;
  t.mock.method(console, 'error', line => {
    logs.push(String(line));
    if (String(line).includes('"segment":"render-protection-started"')) {
      peer = finalizeFrozenCommit({ repo, candidate: competing, ref });
    }
  });
  let moved = false;
  const result = await finalizeFrozenCommit({ repo, candidate, ref }, undefined, (options, run) => {
    if (!moved && logs.some(line => line.includes('"segment":"runtime-generated"'))) {
      moved = true;
      git('update-ref', ref, parent, base);
    }
    return withCommitLock(options, run);
  });
  assert.ok(peer, logs.join('\n'));
  const later = await peer;
  assert.ok(result.commit, JSON.stringify(result));
  assert.ok(later.commit, JSON.stringify(later));
  assert.equal(git('rev-parse', result.commit + '^'), parent);
  assert.equal(git('rev-parse', later.commit + '^'), result.commit);
  assert.equal(git('show', ref + ':' + table), "export const modules = { kept: () => import('../../kept.js') };");
});

test('a removed default export is found through its package subpath but not through other subpaths', async t => {
  const { repo, git, base, commit } = fixture(t, {
    'packages/protocol/package.json': JSON.stringify({ name: '@happier-dev/protocol', exports: {
      '.': { 'happier-source': './src/index.ts' }, './public-name': { 'happier-source': './src/inner.ts' },
      './kit/*': { 'happier-source': './src/kit/*/entry.ts' }, './*': { 'happier-source': './src/*.ts' },
    } }),
    'packages/protocol/src/kit/tools/entry.ts': 'export default 1; export const other = 1;',
    'apps/example/kit.ts': "import value from '@happier-dev/protocol/kit/tools'; export const read = value;",
    'packages/protocol/src/index.ts': 'export default 1;',
    'packages/protocol/src/inner.ts': 'export default 1; export const other = 1;',
    'apps/example/subpath.ts': "import value from '@happier-dev/protocol/public-name'; export const read = value;",
    'apps/example/root.ts': "import value from '@happier-dev/protocol'; export const read = value;",
  });
  for (const [path, consumer, other] of [
    ['inner', 'apps/example/subpath.ts', 'apps/example/root.ts'],
    ['index', 'apps/example/root.ts', 'apps/example/subpath.ts'],
    ['kit/tools/entry', 'apps/example/kit.ts', 'apps/example/root.ts'],
  ]) {
    git('read-tree', base);
    const candidate = commit(`packages/protocol/src/${path}.ts`, 'export const other = 1;');
    const { commitLocalImportClosure } = await import('./commitProducerClosure.mjs');
    const observe = { files: new Set(), missingDirectories: new Set(), reverseTerms: new Set(), workingSources: new Map(), memberProbes: new Map() };
    const { findings } = commitLocalImportClosure({ repo, base, tree: candidate + '^{tree}', observe });
    assert.equal(findings.length, 1, findings.join('\n'));
    assert.ok(findings[0].includes(consumer), findings[0]);
    assert.equal(observe.files.has(other), false, 'an importer of another subpath must not be read');
  }
});

test('source-first publication assigns only Protocol package exports to the rolling owner', async t => {
  const manifest = 'packages/protocol/package.json';
  const original = { name: '@happier-dev/protocol', description: 'before', exports: { './previous': './src/previous.ts' } };
  const authored = { ...original, description: 'authored', exports: { './lane': './src/lane.ts' } };
  const { repo, git, base, commit } = fixture(t, { [manifest]: JSON.stringify(original, null, 2) + '\n' });
  const ref = 'refs/heads/v0.3';
  git('update-ref', ref, base);
  const candidate = commit(manifest, JSON.stringify(authored, null, 2) + '\n');
  const published = await finalizeFrozenCommit({ repo, candidate, ref });
  assert.ok(published.commit, JSON.stringify(published));
  assert.deepEqual(JSON.parse(git('show', ref + ':' + manifest)), { ...authored, exports: original.exports });

  const guarded = { repo, ref, rollingGeneratedOutputs: true,
    rollingGeneratedInputs: ['packages/protocol/scripts/generate-exports.mjs'] };
  const proposal = (updated, message) => {
    commit(manifest, JSON.stringify(updated, null, 2) + '\n');
    return git('commit-tree', git('write-tree'), '-p', published.commit, '-m', message + '\n\nLane: FIXTURE');
  };
  const unrelated = await finalizeFrozenCommit({ ...guarded,
    candidate: proposal({ ...authored, description: 'incorrect' }, 'fix: adjust unrelated package field') });
  assert.equal(unrelated.gate?.check, 'rolling generated outputs', JSON.stringify(unrelated));
  assert.equal(git('rev-parse', ref), published.commit);

  const projection = await finalizeFrozenCommit({ ...guarded,
    candidate: proposal(authored, 'fix: update generated package exports') });
  assert.ok(projection.commit, JSON.stringify(projection));
  assert.deepEqual(JSON.parse(git('show', ref + ':' + manifest)), authored);
});

test('source-first publication preserves Website slice topology and defers copied body edits', async t => {
  const root = 'apps/website/src/i18n/generated/slices/en/';
  const kept = root + 'kept.json';
  const removed = root + 'removed.json';
  const added = root + 'added.json';
  const routes = root + '_routes.json';
  const { repo, git, base, commit } = fixture(t, {
    [kept]: '{"message":"before"}',
    [removed]: '{"message":"removed"}',
    [routes]: '["kept","removed"]',
  });
  const ref = 'refs/heads/v0.3';
  git('update-ref', ref, base);
  git('update-index', '--force-remove', '--', removed);
  commit(kept, '{"message":"lane draft"}');
  commit(added, '{"message":"added"}');
  const candidate = commit(routes, '["kept","added"]');
  const result = await finalizeFrozenCommit({ repo, candidate, ref });
  assert.ok(result.commit, JSON.stringify(result));
  assert.deepEqual(git('diff', '--name-status', base, ref).split('\n').sort(),
    [`A\t${added}`, `D\t${removed}`, `M\t${routes}`].sort());
  assert.equal(git('show', ref + ':' + kept), '{"message":"before"}');

  const unpublished = root + 'not-in-routes.json';
  git('read-tree', result.commit);
  commit(unpublished, '{"message":"extra"}');
  const extraSlice = git('commit-tree', git('write-tree'), '-p', result.commit, '-m', 'chore: refresh slices\n\nLane: FIXTURE');
  const unrelated = await finalizeFrozenCommit({ repo, ref, rollingGeneratedOutputs: true,
    rollingGeneratedInputs: ['apps/website/scripts/i18n-slice-overlays.mjs'], candidate: extraSlice });
  assert.equal(unrelated.gate?.check, 'rolling generated outputs', JSON.stringify(unrelated));
  assert.equal(git('rev-parse', ref), result.commit);
});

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
  const manifestBytes = version => renderIndexedBundledDeclaration({
    summary: { v: 1, manifest: {}, inputHintsByActionId: {},
      declarationDigest: version, canonicalDeclarationDigest: version },
    inputSchema: { valuesByActionId: {} }, resultSchema: { valuesByActionId: {} },
  });
  const manifestWriter = `
    import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
    import { dirname, join } from 'node:path';
    import { writeBundledPluginPublicationFailures } from ${JSON.stringify(failureWriter)};
    const output = process.argv[process.argv.indexOf('--daemon-output-root') + 1];
    const source = readFileSync('packages/plugins/design/src/manifest.ts', 'utf8');
    const file = join(output, ${JSON.stringify(manifestAsset)});
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, source.includes('updated')
      ? ${JSON.stringify(manifestBytes('updated'))} : ${JSON.stringify(manifestBytes('original'))});
    writeBundledPluginPublicationFailures(output, []);
  `;
  const { repo, git, base, commit } = fixture(t, {
    [generator]: body('before'),
    [projection]: 'export default "before";\n',
    'apps/cli/package.json': '{"name":"@fixture/cli"}',
    'packages/plugins/design/package.json': '{"name":"@happier-dev/plugins-design"}',
    'packages/plugins/design/src/manifest.ts': 'export const manifestVersion = "original";',
    'apps/cli/src/plugins/projection/registry/builtIn/declarationAssetFormat.mjs': readFileSync(new URL(
      '../../apps/cli/src/plugins/projection/registry/builtIn/declarationAssetFormat.mjs', import.meta.url)),
    [manifestGenerator]: manifestWriter,
    [manifestAsset]: manifestBytes('original'),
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
  const nextPacket = git('commit-tree', git('write-tree'), '-p', followup,
    '-m', 'fix: independently update SDK and plugin inputs\n\nLane: FIXTURE');
  const nextSource = await finalizeFrozenCommit({ repo, candidate: nextPacket });
  assert.ok(nextSource.commit, JSON.stringify(nextSource));
  assert.deepEqual(git('diff', '--name-only', followup, 'HEAD').split('\n'), [generator, manifestSource]);
  assert.equal(git('show', `HEAD:${manifestAsset}`), manifestBytes('original').trim());

  assert.equal(await rollingGenerated(repo), 0);
  const refreshed = git('rev-parse', 'HEAD');
  assert.equal(git('rev-parse', 'HEAD^'), nextSource.commit);
  assert.deepEqual(git('diff', '--name-only', nextSource.commit, refreshed).split('\n'), [manifestAsset, projection]);
  assert.equal(git('show', `HEAD:${projection}`), 'export default "independent";');
  assert.equal(git('show', `HEAD:${manifestAsset}`), manifestBytes('updated').trim());
  assert.equal(git('ls-remote', 'origin', 'refs/heads/v0.3').split('\t')[0], refreshed);
  const proof = git('ls-remote', 'origin', 'refs/p03/generated-current').split('\t')[0];
  assert.equal(git('rev-parse', `${proof}^`), nextSource.commit);
  assert.equal(git('rev-parse', `${proof}^{tree}`), git('rev-parse', `${refreshed}^{tree}`));
});

test('the private-index writer publishes Action source and leaves generated copies to rolling', async t => {
  allowFixtureCapture(t);
  const policy = 'packages/protocol/src/actions/actionSpecs.ts';
  const output = 'packages/protocol/src/actions/actionSpecFamilies.generated.ts';
  const catalogWriter = 'packages/plugin-sdk/scripts/projectCatalogMetadata.mjs';
  const previous = 'export const actionId = "fixture.old";\n';
  const submitted = 'export const actionId = "fixture.new";\n';
  const draft = previous + 'export const draft = true;\n';
  const { repo, git, base, commit } = fixture(t, {
    [policy]: 'export const safety = "safe";\n',
    [output]: previous,
    [catalogWriter]: 'export function projectCatalogMetadata() { throw new Error("ordinary writer rendered"); }',
    'packages/plugin-sdk/package.json': '{"name":"@happier-dev/plugin-sdk"}',
    'packages/protocol/package.json': '{"name":"@happier-dev/protocol"}',
    'packages/cli-common/package.json': '{"name":"@happier-dev/cli-common"}',
    'packages/cli-common/registerSourceRuntime.mjs': 'export {};',
    'packages/protocol/scripts/generate-embedded-feature-policies.mjs': 'export function writeEmbeddedFeaturePolicies() {}',
  });
  git('branch', '-m', 'v0.3');
  commit(policy, 'export const safety = "require_approval";\n');
  commit(output, submitted);
  const patchFile = join(repo, '.git', 'source.patch');
  const messageFile = join(repo, '.git', 'message');
  writeFileSync(patchFile, git('diff', '--cached', base) + '\n');
  writeFileSync(messageFile, 'fix: update Action policy\n\nLane: FIXTURE\n');
  git('read-tree', base);
  writeFileSync(join(repo, output), draft);
  const { commitFromPrivateIndex } = await import('../git/commitFromPrivateIndex.mjs');
  const landed = await commitFromPrivateIndex({ cwd: repo, patchFile, messageFile, laneBase: base });
  assert.equal(git('diff', '--name-only', base, landed), policy);
  assert.equal(git('show', landed + ':' + output), previous.trim());
  assert.equal(git('show', ':' + output), previous.trim());
  assert.equal(readFileSync(join(repo, output), 'utf8'), draft);
});

test('publish-first rolling certifies each capture despite recurrent runtime input changes', async t => {
  allowFixtureCapture(t);
  const control = mkdtempSync(join(tmpdir(), 'happier-rolling-runtime-fixture-'));
  t.after(() => rmSync(control, { recursive: true, force: true }));
  const move = join(control, 'move.json');
  const calls = join(control, 'calls');
  const proofs = join(control, 'proofs');
  const source = 'packages/protocol/src/actions/actionSpecs.ts';
  const result = value => `export const actionId = ${JSON.stringify(value)};\n`;
  const approval = 'packages/protocol/src/tools/autoApprovedNames.generated.ts';
  const dtoMap = 'packages/plugin-sdk/src/actions/actionTypeMap.generated.ts';
  const actionFamiliesOutputs = [
    'packages/protocol/src/actions/actionSpecFamilies.generated.ts',
    'packages/protocol/src/actions/actionSpecFamiliesAsync.generated.ts',
    'packages/protocol/src/actions/actionRpcRegistrations.generated.ts',
  ];
  const outputs = [...actionFamiliesOutputs, dtoMap, approval].sort();
  const { repo, git, base, commit } = fixture(t, {
    [source]: result('before'),
    ...Object.fromEntries(outputs.map(path => [path, result('before')])),
    'packages/plugin-sdk/package.json': '{"name":"@happier-dev/plugin-sdk"}',
    'packages/plugin-sdk/scripts/projectCatalogMetadata.mjs': 'throw Error("metadata belongs to the selected DTO writer");',
    'packages/plugin-sdk/scripts/generateActionTypeMap.mjs': `
      import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
      import { resolve } from 'node:path';
      const fromRoot = path => resolve('..', '..', path);
      const bytes = readFileSync(fromRoot(${JSON.stringify(source)}), 'utf8');
      const outputs = ${JSON.stringify([dtoMap, approval])}.map(fromRoot);
      for (const file of outputs) writeFileSync(file, bytes);
      mkdirSync('node_modules/.cache', { recursive: true });
      writeFileSync('node_modules/.cache/happier-action-type-map.json', JSON.stringify({
        version: 1, outputPath: outputs[0], outputDigests: outputs.map(path => [path, 'fixture']),
      }));
    `,
    'packages/cli-common/package.json': '{"name":"@happier-dev/cli-common"}',
    'packages/cli-common/registerSourceRuntime.mjs': 'export {};',
    'packages/protocol/package.json': '{"name":"@happier-dev/protocol"}',
    'packages/protocol/scripts/generate-embedded-feature-policies.mjs': 'export function writeEmbeddedFeaturePolicies() {}',
    'packages/protocol/scripts/generateActionSpecFamilies.mjs': `
      import { execFileSync } from 'node:child_process';
      import { appendFileSync, existsSync, readFileSync } from 'node:fs';
      import { fileURLToPath } from 'node:url';
      export function renderCatalogOutputs() {
        const root = new URL('../../../', import.meta.url);
        const text = readFileSync(new URL(${JSON.stringify(source)}, root), 'utf8');
        appendFileSync(${JSON.stringify(calls)}, text);
        const move = ${JSON.stringify(move)};
        if (existsSync(move)) {
          const { repo, advances } = JSON.parse(readFileSync(move, 'utf8'));
          const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
          const from = git('rev-parse', 'HEAD');
          const to = advances[from];
          appendFileSync(${JSON.stringify(proofs)}, JSON.stringify({ from, proof: git('ls-remote', '--refs', 'origin', 'refs/p03/generated-current').split('\t')[0] }) + '\\n');
          if (to) {
            git('update-ref', 'HEAD', to, from);
            git('push', '-q', 'origin', 'HEAD');
          }
        }
        return new Map(${JSON.stringify(actionFamiliesOutputs)}.map(path => [fileURLToPath(new URL(path, root)), text]));
      }
    `,
  });
  git('branch', '-m', 'v0.3');
  const origin = join(repo, 'fixture-origin.git');
  git('init', '--bare', '-qb', 'v0.3', origin);
  git('remote', 'add', 'origin', origin);
  git('push', '-q', 'origin', 'HEAD');
  const packet = commit(source, result('queued'));
  const published = await finalizeFrozenCommit({ repo, candidate: packet });
  assert.ok(published.commit, JSON.stringify(published));
  assert.equal(git('diff', '--name-only', base, 'HEAD'), source);
  assert.equal(existsSync(calls), false);
  git('read-tree', published.commit);
  commit(source, result('winner'));
  const winner = git('commit-tree', git('write-tree'), '-p', published.commit, '-m', 'fix: concurrent Action input\n\nLane: FIXTURE');
  commit(source, result('latest'));
  const latest = git('commit-tree', git('write-tree'), '-p', winner, '-m', 'fix: another Action input\n\nLane: FIXTURE');
  commit('readme.md', 'independent authored packet');
  const unrelated = git('commit-tree', git('write-tree'), '-p', latest, '-m', 'docs: independent packet\n\nLane: FIXTURE');
  writeFileSync(move, JSON.stringify({ repo, advances: { [published.commit]: winner, [winner]: latest, [latest]: unrelated } }));
  writeFileSync(join(origin, 'hooks', 'update'), `#!/bin/sh
if [ "$1" = refs/heads/v0.3 ] && git log -1 --format=%s "$3" | grep -q '^chore(generated):'; then exit 1; fi
`, { mode: 0o755 });
  const { rollingGenerated } = await import('./commitPackageTypecheck.mjs');
  const posts = [];
  assert.equal(await rollingGenerated(repo, { post: entry => posts.push(entry) }), 0, posts.join('\n'));
  assert.equal(git('rev-parse', 'HEAD'), unrelated);
  for (const path of outputs) assert.equal(git('show', `HEAD:${path}`), result('before').trim());
  assert.equal(readFileSync(calls, 'utf8'), result('queued') + result('winner') + result('latest') + result('latest'));
  const observed = readFileSync(proofs, 'utf8').trim().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(observed.map(({ from }) => from), [published.commit, winner, latest, unrelated]);
  for (const [index, expectedBytes] of [[1, 'queued'], [2, 'winner'], [3, 'latest']]) {
    const proof = observed[index].proof;
    assert.ok(proof, `capture ${expectedBytes} must be proven before the next render`);
    const captured = observed[index - 1].from;
    assert.equal(git('rev-parse', `${proof}^`), captured);
    assert.deepEqual(git('diff', '--name-only', captured, proof).split('\n'), outputs);
    for (const path of outputs) assert.equal(git('show', `${proof}:${path}`), result(expectedBytes).trim());
  }
  const latestProof = git('ls-remote', '--refs', 'origin', 'refs/p03/generated-current').split('\t')[0];
  assert.equal(git('rev-parse', `${latestProof}^`), unrelated);
  assert.deepEqual(git('diff', '--name-only', unrelated, latestProof).split('\n'), outputs);
  assert.equal(git('show', `${latestProof}:readme.md`), 'independent authored packet');
  for (const path of outputs) assert.equal(git('show', `${latestProof}:${path}`), result('latest').trim());
  assert.deepEqual(posts, []);
});

test('generated copies land on a branch whose inputs moved during the render', async t => {
  allowFixtureCapture(t);
  const source = 'packages/protocol/src/actions/actionSpecs.ts';
  const output = 'packages/protocol/src/actions/actionSpecFamilies.generated.ts';
  const other = 'packages/protocol/src/actions/actionRpcRegistrations.generated.ts';
  const lazy = 'packages/protocol/src/actions/actionSpecFamiliesAsync.generated.ts';
  const result = value => `export const actionId = ${JSON.stringify(value)};\n`;
  const control = mkdtempSync(join(tmpdir(), 'happier-rolling-refresh-fixture-'));
  t.after(() => rmSync(control, { recursive: true, force: true }));
  const move = join(control, 'move.json');
  const { repo, git, base, commit } = fixture(t, {
    [source]: result('captured'),
    ...Object.fromEntries([output, lazy, other].map(path => [path, result('before')])),
    'packages/cli-common/package.json': '{"name":"@happier-dev/cli-common"}',
    'packages/cli-common/registerSourceRuntime.mjs': 'export {};',
    'packages/protocol/package.json': '{"name":"@happier-dev/protocol"}',
    'packages/protocol/scripts/generate-embedded-feature-policies.mjs': 'export function writeEmbeddedFeaturePolicies() {}',
    'packages/protocol/scripts/generateActionSpecFamilies.mjs': `
      import { execFileSync } from 'node:child_process';
      import { existsSync, readFileSync, rmSync } from 'node:fs';
      import { fileURLToPath } from 'node:url';
      export function renderCatalogOutputs() {
        const root = new URL('../../../', import.meta.url);
        const text = readFileSync(new URL(${JSON.stringify(source)}, root), 'utf8');
        const move = ${JSON.stringify(move)};
        if (existsSync(move)) {
          const { repo, from, to } = JSON.parse(readFileSync(move, 'utf8'));
          rmSync(move);
          execFileSync('git', ['update-ref', 'refs/heads/v0.3', to, from], { cwd: repo });
          execFileSync('git', ['push', '-q', 'origin', 'v0.3'], { cwd: repo });
        }
        return new Map(${JSON.stringify([output, lazy, other])}.map(path => [fileURLToPath(new URL(path, root)), text]));
      }
    `,
  });
  git('branch', '-m', 'v0.3');
  const origin = join(repo, 'fixture-origin.git');
  git('init', '--bare', '-qb', 'v0.3', origin);
  git('remote', 'add', 'origin', origin);
  git('push', '-q', 'origin', 'HEAD');
  commit(source, result('moved'));
  const moved = commit(other, result('landed with its source'));
  commit(source, result('moved again'));
  const later = git('commit-tree', git('write-tree'), '-p', moved, '-m', 'fix: input during the landing\n\nLane: FIXTURE');
  git('read-tree', base);
  // The first check of the refresh packet is when another input change lands.
  const report = console.error;
  let raced = false;
  t.mock.method(console, 'error', (...line) => {
    if (!raced && String(line[0]).includes('"segment":"replay-check"')) {
      raced = true;
      git('update-ref', 'refs/heads/v0.3', later, moved);
      git('push', '-q', 'origin', 'v0.3');
    }
    report(...line);
  });
  writeFileSync(move, JSON.stringify({ repo, from: base, to: moved }));
  const { rollingGenerated } = await import('./commitPackageTypecheck.mjs');
  const log = [];
  await rollingGenerated(repo, { post: () => {}, log: entry => log.push(entry) });
  const refresh = git('rev-list', '--reverse', '--first-parent', `${later}..refs/heads/v0.3`).split('\n')[0];
  assert.ok(refresh, 'the finished render must land although its input moved\n' + log.join('\n'));
  assert.ok(raced);
  assert.equal(git('rev-parse', refresh + '^'), later);
  assert.deepEqual(git('diff', '--name-only', later, refresh).split('\n').sort(), [output, lazy].sort());
  assert.equal(git('show', `${refresh}:${output}`), result('captured').trim());
});

test('an unrelated broken import does not hold back the generated proof', async t => {
  allowFixtureCapture(t);
  const { repo, git, base, commit } = fixture(t, {
    'scripts/fixture/producer.mjs': 'export function required() {}\n',
    'scripts/fixture/importer.mjs': 'import { required } from "./producer.mjs"; required();\n',
    'scripts/fixture/caller.mjs': 'import { other } from "./missing.mjs"; import "./producer.mjs"; required();\n',
  });
  git('branch', '-m', 'v0.3');
  const origin = join(repo, 'fixture-origin.git');
  git('init', '--bare', '-qb', 'v0.3', origin);
  git('remote', 'add', 'origin', origin);
  git('push', '-q', 'origin', 'HEAD');
  const proof = () => git('ls-remote', '--refs', 'origin', 'refs/p03/generated-current').split('\t')[0];
  const { rollingGenerated } = await import('./commitPackageTypecheck.mjs');
  const notices = [];
  const run = () => rollingGenerated(repo, { post: entry => notices.push(entry), log: () => {} });
  // The first proof has no earlier ref to compare with.
  assert.equal(await run(), 0, notices.join('\n'));
  assert.equal(git('rev-parse', `${proof()}^`), base);
  const broken = commit('scripts/fixture/producer.mjs', 'export function replacement() {}\n');
  git('update-ref', 'HEAD', broken, base);
  git('push', '-q', 'origin', 'HEAD');
  assert.equal(await run(), 0, notices.join('\n'));
  assert.equal(git('rev-parse', `${proof()}^`), broken);
  assert.deepEqual(notices, []);
});

for (const [label, specifier, file] of [
  ['a file name', '../generated/agentIds.js', 'packages/agents/src/catalog/reader.ts'],
  ['a package export', '@happier-dev/agents/ids', 'apps/cli/src/reader.ts'],
  ['a package export through a barrel', '@happier-dev/agents', 'apps/cli/src/reader.ts'],
]) test('the generated proof refuses a removed generated export still imported by ' + label, async t => {
  allowFixtureCapture(t);
  const output = 'packages/agents/src/generated/agentIds.ts';
  const { repo, git, base, commit } = fixture(t, {
    [output]: 'export const agentIds = 1; export const retired = 2;\n',
    [file]: `import { retired } from '${specifier}';\nexport const value = retired;\n`,
    'packages/agents/src/index.ts': "export * from './generated/agentIds.js';\n",
    'packages/agents/package.json': JSON.stringify({ name: '@happier-dev/agents', exports: {
      '.': { 'happier-source': './src/index.ts' }, './ids': { 'happier-source': './src/generated/agentIds.ts' } } }),
    'apps/cli/package.json': '{"name":"@happier-dev/cli","dependencies":{"@happier-dev/agents":"workspace:*"}}',
    'pnpm-workspace.yaml': 'packages:\n  - apps/*\n  - packages/*\n',
  });
  git('update-ref', 'refs/heads/v0.3', base);
  const { validateRollingGeneratedProof } = await import('./commitGate.mjs');
  const prove = candidate => validateRollingGeneratedProof({ repo, candidate, ref: 'refs/heads/v0.3', rollingGeneratedInputs: [output] });
  const kept = await prove(commit(output, 'export const agentIds = 3; export const retired = 2;\n'));
  assert.equal(kept.gate.verdict, 'pass', JSON.stringify(kept));
  const { gate } = await prove(commit(output, 'export const agentIds = 3;\n'));
  assert.equal(gate.check, 'local import closure', JSON.stringify(gate));
  assert.ok(gate.findings.join('\n').includes(file) && gate.findings.join('\n').includes('retired'), gate.findings.join('\n'));
  if (specifier === '@happier-dev/agents') return;
  // Outputs that this render leaves alone are judged as well.
  git('read-tree', base);
  const stale = git('commit-tree', git('rev-parse', commit(output, 'export const agentIds = 3;\n') + '^{tree}'), '-m', 'base');
  const unchanged = git('commit-tree', stale + '^{tree}', '-p', stale, '-m', 'chore(generated): fixture\n\nLane: FIXTURE');
  assert.equal((await prove(unchanged)).gate.check, 'local import closure');
});

test('the generated proof accepts a Protocol subpath that Git ignores and refuses one that is gone', async t => {
  allowFixtureCapture(t);
  const consumer = 'apps/cli/src/reader.ts';
  const { repo, git, base } = fixture(t, {
    [consumer]: "import { policies } from '@happier-dev/protocol/policies.generated';\nexport const value = policies;\n",
    'packages/protocol/package.json': JSON.stringify({ name: '@happier-dev/protocol',
      exports: { './*': { 'happier-source': './src/*.ts' } } }),
    'packages/protocol/src/policies.generated.ts': 'export const policies = 1;\n',
    'apps/cli/package.json': '{"name":"@happier-dev/cli","dependencies":{"@happier-dev/protocol":"workspace:*"}}',
    'pnpm-workspace.yaml': 'packages:\n  - apps/*\n  - packages/*\n',
    '.gitignore': 'packages/protocol/src/policies.generated.ts\n',
  });
  assert.equal(git('ls-files', 'packages/protocol/src'), '');
  mkdirSync(join(repo, 'apps/cli/node_modules/@happier-dev'), { recursive: true });
  symlinkSync(join(repo, 'packages/protocol'), join(repo, 'apps/cli/node_modules/@happier-dev/protocol'), 'junction');
  git('update-ref', 'refs/heads/v0.3', base);
  const { validateRollingGeneratedProof } = await import('./commitGate.mjs');
  const candidate = git('commit-tree', base + '^{tree}', '-p', base, '-m', 'chore(generated): fixture\n\nLane: FIXTURE');
  const prove = () => validateRollingGeneratedProof({ repo, candidate, ref: 'refs/heads/v0.3', rollingGeneratedInputs: [] });
  const ignored = await prove();
  assert.equal(ignored.gate.verdict, 'pass', JSON.stringify(ignored));
  rmSync(join(repo, 'packages/protocol/src/policies.generated.ts'));
  const { gate } = await prove();
  assert.equal(gate.check, 'local import closure', JSON.stringify(gate));
  assert.ok(gate.findings.join('\n').includes(consumer), gate.findings.join('\n'));
});

test('a finished generated proof publishes its capture when tooling lands during the check', async t => {
  allowFixtureCapture(t);
  const { repo, git, base, commit } = fixture(t);
  git('branch', '-m', 'v0.3');
  const origin = join(repo, 'fixture-origin.git');
  git('init', '--bare', '-qb', 'v0.3', origin);
  git('remote', 'add', 'origin', origin);
  git('push', '-q', 'origin', 'HEAD');
  const gatePath = 'scripts/workspaces/commitGate.mjs';
  const replacement = commit(gatePath, 'export const updated = true;');
  const nativeExec = childProcess.execFileSync;
  let landed = false;
  // The comparison before the check is the first to look for the gate in Git.
  const land = t.mock.method(childProcess, 'execFileSync', (command, args, options) => {
    const result = nativeExec(command, args, options);
    if (!landed && command === 'git' && args.includes('ls-tree') && args.includes(gatePath)) {
      landed = true;
      git('update-ref', 'refs/heads/v0.3', replacement, base);
      git('push', '-q', 'origin', 'HEAD');
    }
    return result;
  });
  syncBuiltinESMExports();
  t.after(() => { land.mock.restore(); syncBuiltinESMExports(); });
  const { rollingGenerated } = await import('./commitPackageTypecheck.mjs');
  // The next capture starts with outdated tools, so this process must refuse it.
  assert.equal(await rollingGenerated(repo, { post: () => {}, log: () => {} }), 75);
  assert.ok(landed);
  const proof = git('ls-remote', '--refs', 'origin', 'refs/p03/generated-current').split('\t')[0];
  assert.ok(proof, 'the finished check must publish its proof');
  assert.equal(git('rev-parse', proof + '^'), base);
});

test('publish-first rolling loses the older sibling proof lease to a newer capture', async t => {
  allowFixtureCapture(t);
  const { repo, git, base, commit } = fixture(t);
  git('branch', '-m', 'v0.3');
  const origin = join(repo, 'fixture-origin.git');
  git('init', '--bare', '-qb', 'v0.3', origin);
  git('remote', 'add', 'origin', origin);
  git('push', '-q', 'origin', 'HEAD');
  const { rollingGenerated } = await import('./commitPackageTypecheck.mjs');
  assert.equal(await rollingGenerated(repo), 0);
  const proofRef = 'refs/p03/generated-current';
  const prior = git('rev-parse', proofRef);
  const candidate = commit('readme.md', 'older capture');
  commit('readme.md', 'newer capture');
  const latest = git('commit-tree', git('write-tree'), '-p', candidate, '-m', 'docs: newer capture\n\nLane: FIXTURE');
  git('update-ref', 'HEAD', latest, base);
  git('push', '-q', 'origin', 'HEAD');

  const peer = join(repo, 'peer');
  git('clone', '-q', origin, peer);
  for (const [key, value] of [['name', 'Commit Fixture'], ['email', 'commit@example.invalid']]) git('-C', peer, 'config', 'user.' + key, value);
  git('-C', peer, 'fetch', '-q', 'origin', `${proofRef}:${proofRef}`);
  git('-C', peer, 'remote', 'remove', 'origin');
  assert.equal(await rollingGenerated(peer), 0);
  const winner = git('-C', peer, 'rev-parse', proofRef);
  assert.equal(git('-C', peer, 'rev-parse', `${winner}^`), latest);
  git('--git-dir', origin, 'fetch', '-q', '--no-write-fetch-head', peer, proofRef);
  git('update-ref', 'HEAD', candidate, latest);

  let raced = false;
  const nativeExec = childProcess.execFileSync;
  const concurrentPublish = t.mock.method(childProcess, 'execFileSync', (command, args, options) => {
    if (!raced && command === 'git' && options?.cwd === repo && args[0] === 'push'
      && args.some(arg => arg.endsWith(`:${proofRef}`))) {
      raced = true;
      nativeExec('git', ['--git-dir', origin, 'update-ref', proofRef, winner, prior]);
    }
    return nativeExec(command, args, options);
  });
  syncBuiltinESMExports();
  try {
    assert.equal(await rollingGenerated(repo), 0);
  } finally {
    concurrentPublish.mock.restore();
    syncBuiltinESMExports();
  }
  assert.equal(raced, true);
  assert.equal(git('ls-remote', '--refs', 'origin', proofRef).split('\t')[0], winner);
  assert.equal(git('rev-parse', proofRef), winner);
  assert.equal(git('rev-parse', 'HEAD'), candidate);
});

test('publish-first bootstraps the proof only after refreshing tracked website slices', async t => {
  allowFixtureCapture(t);
  const sliceRoot = 'apps/website/src/i18n/generated/slices/fr';
  const slice = `${sliceRoot}/plansCopy.json`;
  const overlay = 'apps/website/src/i18n/messages/overlays/fr.json';
  const websiteScripts = ['i18n-slice-overlays.mjs', 'writeChangedFile.mjs'];
  const localized = '{"plansCopy.title":"Après"}';
  const { repo, git, base, commit } = fixture(t, {
    [slice]: '{"plansCopy.title":"Avant"}',
    [`${sliceRoot}/_routes.json`]: '{"plans":["plansCopy"]}',
    [overlay]: localized,
    ...Object.fromEntries(websiteScripts.map(file => {
      const path = `apps/website/scripts/${file}`;
      return [path, readFileSync(new URL(`../../${path}`, import.meta.url))];
    })),
    'apps/website/package.json': '{"name":"@fixture/website"}',
    'apps/website/scripts/generate-actions-catalog.mjs': 'export {};',
    'packages/protocol/package.json': '{"name":"@happier-dev/protocol"}',
    'packages/protocol/scripts/generate-embedded-feature-policies.mjs': 'export function writeEmbeddedFeaturePolicies() {}',
    'packages/cli-common/package.json': '{"name":"@happier-dev/cli-common"}',
    'packages/cli-common/registerSourceRuntime.mjs': 'export {};',
  });
  git('branch', '-m', 'v0.3');
  const origin = join(repo, 'fixture-origin.git');
  git('init', '--bare', '-qb', 'v0.3', origin);
  git('remote', 'add', 'origin', origin);
  git('push', '-q', 'origin', 'HEAD');
  const { rollingGenerated } = await import('./commitPackageTypecheck.mjs');
  const posts = [];
  assert.equal(await rollingGenerated(repo, { post: entry => posts.push(entry) }), 0, posts.join('\n'));
  assert.equal(git('diff', '--name-only', base, 'HEAD'), slice);
  assert.equal(git('show', `HEAD:${slice}`), localized);
  const proof = () => git('ls-remote', '--refs', 'origin', 'refs/p03/generated-current').split('\t')[0];
  const refreshed = git('rev-parse', 'HEAD');
  const lastGoodProof = proof();
  assert.equal(git('rev-parse', `${lastGoodProof}^`), base);
  assert.equal(git('rev-parse', `${lastGoodProof}^{tree}`), git('rev-parse', `${refreshed}^{tree}`));
  assert.deepEqual(posts, []);

  commit(overlay, '{}');
  const invalid = git('commit-tree', git('write-tree'), '-p', refreshed,
    '-m', 'fix: remove required translation namespace\n\nLane: WEBSITE-AUTHOR');
  commit('readme.md', 'parallel source packet');
  const next = git('commit-tree', git('write-tree'), '-p', invalid,
    '-m', 'docs: independent author\n\nLane: OTHER-AUTHOR');
  git('update-ref', 'HEAD', next, refreshed);
  git('push', '-q', 'origin', 'HEAD');
  assert.equal(await rollingGenerated(repo, { post: entry => posts.push(entry) }), 75);
  assert.equal(proof(), lastGoodProof);
  assert.equal(git('rev-parse', 'HEAD'), next);
  assert.equal(posts.length, 1);
  assert.match(posts[0], /→ WEBSITE-AUTHOR — URGENT — Rolling generated outputs RED/u);
  assert.doesNotMatch(posts[0], /OTHER-AUTHOR/u);
});

test('rolling generated isolates a refused workflow generator from a successful SDK author', async t => {
  allowFixtureCapture(t);
  const projection = 'packages/plugin-sdk/API.md';
  const source = 'packages/plugin-sdk/src/example.ts';
  const starter = 'apps/website/scripts/generate-workflow-starters.mjs';
  const trace = mkdtempSync(join(tmpdir(), 'happier-rolling-refusal-'));
  t.after(() => rmSync(trace, { recursive: true, force: true }));
  const laterWriterRan = join(trace, 'sdk-writer');
  const { repo, git, base, commit } = fixture(t, {
    [projection]: 'export type Example = false;',
    [source]: 'export type Example = false;',
    [starter]: 'export {};',
    'apps/website/scripts/generate-actions-catalog.mjs': 'export {};',
    'packages/cli-common/package.json': '{"name":"@happier-dev/cli-common"}',
    'packages/cli-common/registerSourceRuntime.mjs': 'export {};',
    'packages/protocol/package.json': '{"name":"@happier-dev/protocol"}',
    'packages/protocol/scripts/generate-embedded-feature-policies.mjs': 'export function writeEmbeddedFeaturePolicies() {}',
    'packages/plugin-sdk/package.json': '{"name":"@happier-dev/plugin-sdk"}',
    'packages/plugin-sdk/scripts/apiSurfaceCli.mjs': `
      import { copyFileSync, writeFileSync } from 'node:fs';
      writeFileSync(${JSON.stringify(laterWriterRan)}, 'ran');
      copyFileSync(${JSON.stringify(source)}, ${JSON.stringify(projection)});
    `,
    'apps/website/package.json': '{"name":"@fixture/website"}',
  });
  git('branch', '-m', 'v0.3');
  const origin = join(repo, 'fixture-origin.git');
  git('init', '--bare', '-qb', 'v0.3', origin);
  git('remote', 'add', 'origin', origin);
  git('push', '-q', 'origin', 'HEAD');
  const { rollingGenerated } = await import('./commitPackageTypecheck.mjs');
  const posts = [];
  const noticeObservations = [];
  const post = entry => {
    noticeObservations.push({ head: git('rev-parse', 'HEAD'), laterWriterRan: existsSync(laterWriterRan) });
    posts.push(entry);
  };
  assert.equal(await rollingGenerated(repo, { post }), 0);
  rmSync(laterWriterRan, { force: true });
  const workflow = commit(starter, "throw new Error('fixture workflow failed');", 'fix: starters\n\nLane: WORKFLOW-AUTHOR');
  commit(source, 'export type Example = true;');
  const api = git('commit-tree', git('write-tree'), '-p', workflow, '-m', 'fix: SDK input\n\nLane: SDK-AUTHOR');
  git('update-ref', 'HEAD', api, base);
  assert.equal(await rollingGenerated(repo, { post }), 75);
  assert.equal(git('show', 'HEAD:' + projection), 'export type Example = true;');
  assert.equal(posts.length, 1);
  assert.deepEqual(noticeObservations, [{ head: api, laterWriterRan: false }],
    'the source author hears before the independent writer runs');
  assert.match(posts[0], /→ WORKFLOW-AUTHOR — URGENT — Rolling generated outputs RED/u);
  assert.ok(posts[0].includes(workflow.slice(0, 12)));
  assert.doesNotMatch(posts[0], /SDK-AUTHOR/u);
});

for (const change of ['keyboard', 'keyboard with pending catalog edits', 'keyboard and Protocol tests', 'keyboard and SDK']) {
  test('rolling API publication checks the newer catalog and renders only changed SDK inputs after edits to ' + change, async t => {
    const sdkChanged = change === 'keyboard and SDK';
    allowFixtureCapture(t);
    const projection = 'packages/plugin-sdk/API.md';
    const source = 'packages/plugin-sdk/src/example.ts';
    const keyboard = 'apps/ui/sources/keyboard/rollingFixture.txt';
    const catalog = 'apps/website/src/r11/generated/actions-catalog.js';
    const { repo, git, base, commit } = fixture(t, {
      [projection]: 'before',
      [source]: 'export type Example = true;',
      [keyboard]: 'export default "before";',
      [catalog]: change === 'keyboard with pending catalog edits' ? 'export default "outdated";' : 'export default "before";',
      'packages/cli-common/package.json': '{"name":"@happier-dev/cli-common"}',
      'packages/cli-common/registerSourceRuntime.mjs': 'export {};',
      'packages/protocol/package.json': '{"name":"@happier-dev/protocol"}',
      'packages/protocol/scripts/generate-embedded-feature-policies.mjs': 'export function writeEmbeddedFeaturePolicies() {}',
      'packages/plugin-sdk/package.json': '{"name":"@happier-dev/plugin-sdk"}',
      'packages/plugin-sdk/scripts/apiSurfaceCli.mjs': `
        import { execFileSync } from 'node:child_process';
        import { appendFileSync, copyFileSync } from 'node:fs';
        const { ROLLING_FIXTURE_REPO: cwd, ROLLING_FIXTURE_PARENT: parent, ROLLING_FIXTURE_NEXT: next } = process.env;
        const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
        if (git('rev-parse', 'HEAD') === parent) git('update-ref', 'HEAD', next, parent);
        appendFileSync(cwd + '/renders', 'api\\n');
        copyFileSync(${JSON.stringify(source)}, ${JSON.stringify(projection)});
      `,
      'apps/website/package.json': '{"name":"@fixture/website"}',
      'apps/website/scripts/generate-actions-catalog.mjs': `
        import { copyFileSync } from 'node:fs';
        copyFileSync(${JSON.stringify(keyboard)}, ${JSON.stringify(catalog)});
      `,
    });
    git('branch', '-m', 'v0.3');
    const origin = join(repo, 'fixture-origin.git');
    git('init', '--bare', '-qb', 'v0.3', origin);
    git('remote', 'add', 'origin', origin);
    git('push', '-q', 'origin', 'HEAD');
    if (change === 'keyboard and Protocol tests') commit('packages/protocol/src/actions/example.test.ts', 'export {};');
    if (sdkChanged) commit(source, 'export type Example = false;');
    const winner = commit(keyboard, 'export default "new";');
    const { rollingGenerated } = await import('./commitPackageTypecheck.mjs');
    assert.equal(await rollingGenerated(repo, { env: { ...process.env, ROLLING_FIXTURE_REPO: repo,
      ROLLING_FIXTURE_PARENT: base, ROLLING_FIXTURE_NEXT: winner } }), 0);
    assert.equal(git('show', 'HEAD:' + projection), git('show', winner + ':' + source));
    assert.equal(git('show', 'HEAD:' + catalog), 'export default "new";');
    assert.equal(readFileSync(join(repo, 'renders'), 'utf8'), 'api\n'.repeat(sdkChanged ? 2 : 1));
    assert.equal(git('ls-remote', 'origin', 'refs/heads/v0.3').split('\t')[0], git('rev-parse', 'HEAD'));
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

test('the rolling publisher refuses a removed DTO export still imported by an unchanged consumer', async t => {
  const generator = 'packages/plugin-sdk/scripts/generateActionTypeMap.mjs';
  const projection = 'packages/plugin-sdk/src/actions/dtos/pluginActionDtoShapes.generated.ts';
  const consumer = 'packages/plugin-sdk/src/actions/dtos/sessionPresetsActionDtos.generated.ts';
  const { repo, git, base, commit } = fixture(t, {
    [projection]: 'export type PresetInput = string;\n',
    [consumer]: "import type { PresetInput } from './pluginActionDtoShapes.generated.js';\nexport type Input = PresetInput;\n",
  });
  const ref = 'refs/heads/v0.3';
  git('update-ref', ref, base);
  const broken = commit(projection, 'export type Replacement = string;\n');
  const publish = candidate => finalizeFrozenCommit({ repo, candidate, ref, rollingGeneratedOutputs: true,
    rollingGeneratedInputs: [generator] });
  const rejected = await publish(broken);
  assert.equal(rejected.gate?.check, 'local import closure', JSON.stringify(rejected));
  assert.ok(rejected.gate.findings.some(finding => finding.includes(consumer) && finding.includes('PresetInput')));
  assert.equal(git('rev-parse', ref), base);

  const fixed = commit(consumer, "import type { Replacement } from './pluginActionDtoShapes.generated.js';\nexport type Input = Replacement;\n");
  const accepted = await publish(fixed);
  assert.equal(accepted.commit, fixed, JSON.stringify(accepted));
  assert.equal(git('rev-parse', ref), fixed);
});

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

async function publishAcrossTwoWriters({ repo, git, base, candidate, commit, ref }, repair) {
  git('read-tree', base);
  const first = commit('other.txt', 'first writer');
  const next = repair ? commit(...repair) : commit('other.txt', 'second writer');
  const parent = git('commit-tree', next + '^{tree}', '-p', first, '-m', 'second writer');
  let turns = 0;
  const result = await finalizeFrozenCommit({ repo, candidate, ref }, undefined, async (_, run) => {
    if (++turns === 1) git('update-ref', ref, first, base);
    else if (turns === 2) git('update-ref', ref, parent, first);
    return await run();
  });
  return { result, turns, parent };
}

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
  const candidate = commit('packages/plugin-sdk/src/consumer.ts', "export { newName } from './index.browser';\n");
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
    // A moved input lands the proven copy first, then the new render.
    assert.equal(git('rev-parse', intervening === 'generator source' ? 'HEAD^^' : 'HEAD^'), after);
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
  let diskAvailable = true;
  allowFixtureCapture(t, () => diskAvailable ? 67108864 : 1);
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
      if (next) {
        const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
        if (git('rev-parse', 'HEAD') !== parent) process.exit(0);
        git('update-ref', 'HEAD', next, parent);
        git('push', '-q', 'origin', 'HEAD');
      }
      if (fail) throw new Error('fixture catalog generator failed');
    `,
  });
  git('branch', '-m', 'v0.3');
  const origin = join(repo, 'fixture-origin.git');
  git('init', '--bare', '-qb', 'v0.3', origin);
  git('remote', 'add', 'origin', origin);
  git('push', '-q', 'origin', 'HEAD');
  const proofRef = 'refs/p03/generated-current';
  const proof = () => git('ls-remote', '--refs', 'origin', proofRef).split('\t')[0];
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

  // The committed keyboard result is already correct for this generator edit.
  const writer = 'apps/website/scripts/generate-actions-catalog.mjs';
  const noOpRevision = () => {
    const parent = git('rev-parse', 'HEAD');
    git('read-tree', parent);
    commit(writer, git('show', `${parent}:${writer}`) + '\n// refreshed generator\n');
    return git('commit-tree', git('write-tree'), '-p', parent, '-m', 'chore: refresh writer\n\nLane: FIXTURE');
  };
  const unchanged = noOpRevision();
  git('update-ref', 'HEAD', unchanged, followup);
  git('push', '-q', 'origin', 'HEAD');
  assert.equal(await rollingGenerated(repo, { env: { ...process.env, ROLLING_FIXTURE_LOG: renderLog } }), 0);
  assert.equal(readFileSync(renderLog, 'utf8'), 'render\nrender\n');
  assert.equal(git('rev-parse', `${proofRef}^`), unchanged);
  assert.equal(git('rev-parse', 'HEAD'), unchanged);
  assert.equal(git('rev-parse', `${proof()}^`), unchanged);
  assert.equal(git('diff', '--name-only', unchanged, proof()), '');

  const nextInput = (value, lane = 'FIXTURE') => {
    const parent = git('rev-parse', 'HEAD');
    git('read-tree', parent);
    commit(keyboard, `export default "${value}";\n`);
    return git('commit-tree', git('write-tree'), '-p', parent, '-m', 'fix: concurrent keyboard input\n\nLane: ' + lane);
  };
  const beforeRace = noOpRevision();
  git('update-ref', 'HEAD', beforeRace, unchanged);
  git('push', '-q', 'origin', 'HEAD');
  const proofLog = join(origin, 'proof-updates');
  writeFileSync(join(origin, 'hooks', 'update'), `#!/bin/sh\nif [ "$1" = ${proofRef} ]; then printf '%s\\n' "$3" >> proof-updates; fi\n`, { mode: 0o755 });
  const winner = nextInput('after race');
  assert.equal(await rollingGenerated(repo, { env: { ...process.env, ROLLING_FIXTURE_REPO: repo,
    ROLLING_FIXTURE_PARENT: beforeRace, ROLLING_FIXTURE_NEXT: winner } }), 0);
  assert.equal(git('rev-parse', 'HEAD^'), winner);
  assert.equal(git('show', `HEAD:${catalog}`), 'export default "after race";');
  const beforeDiskRefusal = git('rev-parse', 'HEAD');
  assert.equal(git('ls-remote', 'origin', 'refs/heads/v0.3').split('\t')[0], beforeDiskRefusal);
  const afterRaceProof = proof();
  assert.equal(git('rev-parse', `${afterRaceProof}^`), winner);
  const raceProofs = readFileSync(proofLog, 'utf8').trim().split('\n');
  assert.deepEqual(raceProofs.map(proof => git('rev-parse', `${proof}^`)), [beforeRace, winner]);

  const staleRepo = join(repo, 'stale-controller');
  git('clone', '-q', '--branch', 'v0.3', origin, staleRepo);
  for (const [key, value] of [['name', 'Commit Fixture'], ['email', 'commit@example.invalid']]) git('-C', staleRepo, 'config', 'user.' + key, value);
  git('-C', staleRepo, 'update-ref', 'HEAD', unchanged, beforeDiskRefusal);
  assert.equal(await rollingGenerated(staleRepo), 0);
  assert.equal(proof(), afterRaceProof);
  assert.equal(readFileSync(proofLog, 'utf8'), raceProofs.join('\n') + '\n');

  const blocked = nextInput('low disk');
  git('update-ref', 'HEAD', blocked, beforeDiskRefusal);
  git('push', '-q', 'origin', 'HEAD');
  const newest = nextInput('disk recovered');
  const state = join(repo, 'fixture-disk-state');
  const diskPosts = [];
  const diskLogs = [];
  diskAvailable = false;
  t.mock.timers.enable({ apis: ['setTimeout'] });
  try {
    assert.equal(await rollingGenerated(repo, {
      env: { ...process.env, HAPPIER_COMMIT_TYPECHECK_DIR: state },
      post: entry => diskPosts.push(entry),
      log: line => {
        diskLogs.push(line);
        if (!line.includes('ROLLING-GENERATED-NOT-RUN')) return;
        assert.equal(git('rev-parse', 'HEAD'), blocked);
        assert.equal(git('show', `HEAD:${catalog}`), 'export default "after race";');
        queueMicrotask(() => {
          diskAvailable = true;
          git('update-ref', 'HEAD', newest, blocked);
          git('push', '-q', 'origin', 'HEAD');
          t.mock.timers.tick(60_000);
        });
      },
    }), 0, diskLogs.join('\n'));
  } finally {
    t.mock.timers.reset();
  }
  assert.deepEqual(diskPosts, []);
  const lastGood = git('rev-parse', 'HEAD');
  const lastGoodProof = proof();
  assert.equal(git('rev-parse', `${lastGoodProof}^`), newest);
  assert.equal(git('rev-parse', 'HEAD^'), newest);
  assert.equal(git('show', `HEAD:${catalog}`), 'export default "disk recovered";');
  assert.match(readFileSync(join(state, 'verdicts.log'), 'utf8'), new RegExp(`ROLLING-GENERATED-NOT-RUN head=${blocked}.*COMMIT_GATE_DISK_LOW`, 'u'));
  assert.doesNotMatch(readFileSync(join(state, 'verdicts.log'), 'utf8'), /ROLLING-GENERATED-RED/u);

  assert.equal(await rollingGenerated(repo), 0);
  const earlierInput = nextInput('another input', 'EARLIER');
  git('update-ref', 'HEAD', earlierInput, lastGood);
  const failedInput = nextInput('generator failure');
  git('update-ref', 'HEAD', failedInput, earlierInput);
  git('push', '-q', 'origin', 'HEAD');
  const posts = [];
  const failureEnv = { ...process.env, ROLLING_FIXTURE_FAIL: '1' };
  const post = entry => posts.push(entry);
  assert.equal(await rollingGenerated(repo, { env: failureEnv, post: () => { throw new Error('board unavailable'); } }), 75);
  // A 37-minute gap between observations must not downgrade an undelivered, still blocking RED.
  const failedAt = Number(git('show', '-s', '--format=%ct', failedInput)) * 1000;
  const clock = t.mock.method(Date, 'now', () => failedAt + 37 * 60_000);
  try {
    assert.equal(await rollingGenerated(repo, { env: failureEnv, post }), 75);
  } finally { clock.mock.restore(); }
  assert.equal(git('rev-parse', 'HEAD'), failedInput);
  assert.equal(git('ls-remote', 'origin', 'refs/heads/v0.3').split('\t')[0], failedInput);
  assert.equal(posts.length, 1);
  assert.equal(proof(), lastGoodProof);
  assert.match(posts[0], /→ P03 ORCH — URGENT — Rolling generated outputs RED/u);
  assert.match(posts[0], /fixture catalog generator failed/u);
  const nextFailedInput = nextInput('still failing');
  git('update-ref', 'HEAD', nextFailedInput, failedInput);
  git('push', '-q', 'origin', 'HEAD');
  assert.equal(await rollingGenerated(repo, { env: failureEnv, post }), 75);
  assert.equal(posts.length, 1, 'a continuous failure should only post once');
  for (const [lane, commit] of [['EARLIER', earlierInput], ['FIXTURE', failedInput]]) {
    assert.ok(posts[0].includes(commit.slice(0, 12) + ' ' + lane), posts[0]);
  }
  assert.ok(!posts[0].includes(lastGood.slice(0, 12)));
  assert.equal(await rollingGenerated(repo), 0);
  const recovered = git('rev-parse', 'HEAD');
  const failedAgain = nextInput('new failure after recovery');
  git('update-ref', 'HEAD', failedAgain, recovered);
  git('read-tree', failedAgain);
  commit('shared.txt', 'unrelated publication');
  const unrelated = git('commit-tree', git('write-tree'), '-p', failedAgain, '-m', 'docs: unrelated\n\nLane: OTHER');
  git('update-ref', 'HEAD', unrelated, failedAgain);
  git('push', '-q', 'origin', 'HEAD');
  const corrected = nextInput('fixed during the failed render');
  // The first refusal itself can also arrive late, as in the multi-hour DTO outage.
  const oldHead = Number(git('show', '-s', '--format=%ct', unrelated)) * 1000;
  t.mock.method(Date, 'now', () => oldHead + (4 * 60 + 42) * 60_000);
  const status = await rollingGenerated(repo, { post, env: { ...failureEnv, ROLLING_FIXTURE_REPO: repo,
    ROLLING_FIXTURE_PARENT: unrelated, ROLLING_FIXTURE_NEXT: corrected } });
  assert.equal(status, 0, 'a correction published while the failed writer held the lock must not need another kick');
  assert.equal(posts.length, 2, 'a new failure after recovery should post again');
  assert.match(posts[1], /→ FIXTURE — URGENT — Rolling generated outputs RED/u);
  assert.ok(posts[1].includes(failedAgain.slice(0, 12)));
  assert.ok(!posts[1].includes(unrelated.slice(0, 12)));
  assert.equal(git('rev-parse', 'HEAD^'), corrected);
  assert.equal(git('show', `HEAD:${catalog}`), 'export default "fixed during the failed render";');
  assert.equal(git('ls-remote', 'origin', 'refs/heads/v0.3').split('\t')[0], git('rev-parse', 'HEAD'));

  // The generator's own code can be what a commit repairs. This process keeps the old code for as long as it runs.
  const parent = git('rev-parse', 'HEAD');
  const refused = nextInput('refused by the old generator');
  git('update-ref', 'HEAD', refused, parent);
  git('push', '-q', 'origin', 'HEAD');
  const repaired = nextInput('needs the new generator');
  const handOvers = [];
  await rollingGenerated(repo, { post, env: { ...failureEnv, ROLLING_FIXTURE_REPO: repo,
    ROLLING_FIXTURE_PARENT: refused, ROLLING_FIXTURE_NEXT: repaired },
  toolingChanged: () => git('rev-parse', 'HEAD') === repaired,
  handOver: () => handOvers.push(isWorkspaceBundleLockActive(join(state, 'rolling-generated.lock'))) });
  assert.deepEqual(handOvers, [false], 'the successor must find the lock free');
  assert.equal(git('rev-parse', 'HEAD'), repaired, 'the old generator must leave the newer commit to its successor');
});

test('publication refuses a stale website catalog when its checker also warns about an unmapped family', async t => {
  allowFixtureCapture(t);
  const input = 'apps/ui/sources/keyboard/publicationFixture.txt';
  const catalog = 'apps/website/src/r11/generated/actions-catalog.js';
  const { repo, git, base, commit } = fixture(t, {
    [input]: 'before\n',
    [catalog]: 'before\n',
    'apps/website/package.json': '{"name":"@fixture/website"}',
    'packages/cli-common/package.json': '{"name":"@happier-dev/cli-common"}',
    'packages/cli-common/registerSourceRuntime.mjs': 'export {};',
    'packages/protocol/package.json': '{"name":"@happier-dev/protocol"}',
    'packages/protocol/scripts/generate-embedded-feature-policies.mjs': 'export function writeEmbeddedFeaturePolicies() {}',
    'apps/website/scripts/generate-actions-catalog.mjs': `
      import { readFileSync } from 'node:fs';
      if (!process.argv.includes('--check')) throw new Error('expected catalog check mode');
      const source = readFileSync(${JSON.stringify(input)}, 'utf8');
      if (source.trim() === 'broken') {
        console.error('fixture catalog generator failed');
        process.exit(1);
      }
      if (source !== readFileSync(${JSON.stringify(catalog)}, 'utf8')) {
        console.warn('Action families without a browsing area (filed under App): fixture');
        console.error('Stale generated website data: ${catalog.slice('apps/website/'.length)}. Run \`pnpm run generate:actions\`.');
        process.exit(1);
      }
    `,
  });
  const broken = commit(input, 'broken\n');
  await assert.rejects(finalizeFrozenCommit({ repo, candidate: broken }), /Website actions catalog did not complete/u);
  const stale = commit(input, 'after\n');
  const refused = await finalizeFrozenCommit({ repo, candidate: stale });
  assert.equal(refused.gate?.verdict, 'refused', JSON.stringify(refused));
  assert.equal(refused.gate.check, 'generated output freshness');
  assert.deepEqual(refused.gate.findings, [catalog]);
  assert.equal(git('rev-parse', 'HEAD'), base);

  const corrected = commit(catalog, 'after\n');
  const published = await finalizeFrozenCommit({ repo, candidate: corrected });
  assert.equal(published.commit, corrected, JSON.stringify(published));
});

test('a newly declared Embed placeholder input participates in scoped preparation', async t => {
  const { publicationRenderScope } = await import('./commitTreeEntryLoads.mjs');
  const entry = 'apps/ui/scripts/generateEmbedPlaceholderTheme.mjs';
  const declaration = 'apps/ui/scripts/embedPlaceholderThemeInputs.json';
  const newInput = 'apps/ui/sources/theme/embedFixtureSurface.ts';
  const { repo, git, base, commit } = fixture(t, {
    [entry]: 'export {};',
    [declaration]: JSON.stringify(['apps/ui/sources/theme/index.ts']),
    [newInput]: 'export const shade = 0;',
  });
  const scope = (before, after) => publicationRenderScope({
    repo, base: before, tree: git('rev-parse', after + '^{tree}'),
    paths: git('diff', '--name-only', before, after).split('\n'),
  });
  assert.equal(await scope(base, commit(newInput, 'export const shade = 1;')), 'none');
  commit(newInput, 'export const shade = 0;');
  const declared = commit(declaration, JSON.stringify(['apps/ui/sources/theme/index.ts', newInput]));
  assert.equal(await scope(declared, commit(newInput, 'export const shade = 1;')), 'scoped');
});

test('a UI source change shares quick preparation only for one standalone projection', async t => {
  const { publicationRenderScope } = await import('./commitTreeEntryLoads.mjs');
  const locale = 'apps/ui/sources/text/translations/en.ts';
  const page = 'apps/ui/sources/components/reviews/Review.tsx';
  const font = 'apps/ui/sources/assets/fonts/Inter-Regular.ttf';
  const kv = 'apps/server/sources/app/kv/userKvKeyStorage.ts';
  const { repo, git, base } = fixture(t, {
    'apps/server/scripts/schemaSync.ts': 'export {};',
    'apps/ui/scripts/generateSettingsDiscoveryEnglish.ts': 'export {};',
    'apps/ui/scripts/generateEmbedPlaceholderTheme.mjs': 'export {};',
    'apps/ui/scripts/embedPlaceholderThemeInputs.json': '["apps/ui/sources/theme/index.ts"]',
    'apps/server/scripts/generatePublicProfileFontCoverage.mjs': 'export {};',
  });
  const tree = git('rev-parse', base + '^{tree}');
  const scope = paths => publicationRenderScope({ repo, base, tree, paths });
  assert.equal(await scope([page, locale]), 'scoped');
  assert.equal(await scope([page, locale, 'apps/cli/src/deployments/targets/managedPostgresBackup.ts']), 'scoped');
  assert.equal(await scope([page, locale, 'apps/docs/content/docs/organize/session-organization.mdx']), 'scoped');
  assert.equal(await scope([page, locale, 'apps/server/sources/app/billing/registerSupporterRoutes.ts']), 'scoped');
  assert.equal(await scope([locale, 'apps/ui/scripts/generateSettingsDiscoveryEnglish.ts']), 'full');
  const theme = 'apps/ui/sources/theme/index.ts';
  assert.equal(await scope([page, theme]), 'scoped');
  assert.equal(await scope([theme, 'packages/embed/src/placeholderTheme.ts']), 'scoped');
  assert.equal(await scope([theme, locale]), 'full');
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

test('bundled plugin source publishes without starting its renderer', async t => {
  allowFixtureCapture(t);
  const input = 'packages/plugins/design/src/manifest.ts';
  const output = 'apps/ui/sources/agents/registry/generatedBundledPluginEntries.ts';
  const before = 'export const title = "Design";';
  const after = 'export const title = "Updated Design";';
  const { repo, git, base, commit } = fixture(t, {
    [input]: before,
    [output]: before,
    'apps/cli/package.json': '{"name":"@fixture/cli"}',
    'packages/plugins/design/package.json': '{"name":"@happier-dev/plugins-design"}',
    'apps/cli/scripts/build-owned/generateBundledPluginEntries.ts': 'throw new Error("ordinary publication rendered");',
    'packages/cli-common/package.json': '{"name":"@happier-dev/cli-common"}',
    'packages/cli-common/registerSourceRuntime.mjs': 'export {};',
    'packages/protocol/scripts/generate-embedded-feature-policies.mjs': 'export function writeEmbeddedFeaturePolicies() {}',
  });
  const ref = 'refs/heads/v0.3';
  git('update-ref', ref, base);
  commit(input, after);
  const candidate = commit(output, after);
  const result = await finalizeFrozenCommit({ repo, candidate, ref });
  assert.ok(result.commit, JSON.stringify(result));
  assert.equal(git('diff', '--name-only', base, result.commit), input);
  assert.equal(git('show', result.commit + ':' + input), after);
  assert.equal(git('show', result.commit + ':' + output), before);
});

test('only a single bundled plugin source change can share quick preparation capacity', async t => {
  const { publicationRenderScope } = await import('./commitTreeEntryLoads.mjs');
  const source = 'packages/plugins/design/src/view.ts';
  const manifest = 'packages/plugins/design/package.json';
  const asset = 'apps/cli/assets/bundled-plugin-manifests/design.json';
  const { repo, git, base } = fixture(t, {
    [manifest]: '{"name":"@happier-dev/plugins-design"}',
    'apps/cli/scripts/build-owned/generateBundledPluginEntries.ts': 'export {};',
    'packages/protocol/scripts/generate-exports.mjs': 'export {};',
    'packages/plugins/draft/package.json': JSON.stringify({
      name: '@happier-dev/plugins-draft', happier: { pluginScaffold: { shipping: 'reservation_only' } },
    }),
  });
  const tree = git('rev-parse', base + '^{tree}');
  const scope = paths => publicationRenderScope({ repo, base, tree, paths });
  const harness = 'packages/plugins/design/vitest.config.ts';
  assert.equal(await scope([harness]), 'none');
  assert.equal(await scope([harness, 'packages/plugins/design/vitest.rnw.config.ts']), 'none');
  assert.equal(await scope([harness, manifest]), 'full');
  assert.equal(await scope([harness, asset]), 'full');
  assert.equal(await scope(['packages/plugins/design/src/vitest.config.ts']), 'scoped');
  assert.equal(await scope([source, source.replace('.ts', '.test.ts')]), 'scoped');
  assert.equal(await scope([source, asset]), 'scoped', 'the source and supplied manifest share one renderer');
  assert.equal(await scope([source, asset.replace('design', 'other')]), 'full');
  assert.equal(await scope([source, asset, manifest]), 'full');
  assert.equal(await scope([source, 'docs/triage-sources.md']), 'scoped');
  assert.equal(await scope([source, 'apps/server/sources/app/automations/automationCrudService.ts']), 'scoped');
  assert.equal(await scope([source, 'apps/cli/src/agent/runtime/bridges/executionRun/runtime/create.ts']), 'scoped');
  assert.equal(await scope([source, 'apps/cli/src/plugins/runtime/lifecycle/activation/configuration.ts']), 'full');
  assert.equal(await scope([source, 'apps/cli/scripts/build-owned/generateBundledPluginEntries.ts']), 'full');
  assert.equal(await scope([source, manifest]), 'full');
  assert.equal(await scope([source, source.replace('design', 'other')]), 'full');
  assert.equal(await scope([source, 'packages/protocol/src/index.ts']), 'full');
  assert.equal(await scope(['packages/agents/src/manifest.ts']), 'scoped');
  assert.equal(await scope(['apps/cli/src/plugins/runtime/lifecycle/activation/configuration.ts']), 'scoped');
  assert.equal(await scope(['apps/cli/src/plugins/projection/registry/builtIn/declarationAssetFormat.mjs']), 'full');
  assert.equal(await scope([source.replace('design', 'draft')]), 'full');
  assert.equal(await scope([source.replace('design', 'retired')]), 'full');
  assert.equal(await scope(['apps/ui/sources/views/example.ts']), 'none');
});

test('commit publication refuses a bundled manifest with stale section lengths in the candidate tree', async t => {
  allowFixtureCapture(t);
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
  const { repo, base, git, commit } = fixture(t, {
    'apps/cli/package.json': '{"name":"@fixture/cli"}',
    'packages/cli-common/package.json': '{"name":"@happier-dev/cli-common"}',
    'packages/cli-common/registerSourceRuntime.mjs': 'export {};',
    'apps/cli/scripts/build-owned/generateBundledPluginEntries.ts': 'export {};',
    [codec]: readFileSync(new URL('../../' + codec, import.meta.url)),
    'apps/cli/assets/bundled-plugin-manifests/untouched.json': malformed,
  });
  const candidate = commit(manifest, malformed);
  const control = commit(manifest, valid);
  assert.equal(readFileSync(join(repo, manifest), 'utf8'), valid);

  const refusal = await finalizeFrozenCommit({ repo, candidate });
  assert.equal(refusal.gate?.check, 'bundled plugin declaration assets', JSON.stringify(refusal));
  assert.match(refusal.gate.findings.join('\n'), /scm-github\.json: Invalid bundled plugin declaration section lengths/u);
  assert.equal(git('rev-parse', 'HEAD'), base);

  writeFileSync(join(repo, manifest), malformed);
  const accepted = await finalizeFrozenCommit({ repo, candidate: control });
  assert.equal(accepted.commit, control, JSON.stringify(accepted));
  assert.equal(git('rev-parse', 'HEAD'), control);
});

test('commit publication refuses a validly indexed stale asset until the packet supplies fresh bytes', async t => {
  allowFixtureCapture(t);
  const codec = 'apps/cli/src/plugins/projection/registry/builtIn/declarationAssetFormat.mjs';
  const asset = 'apps/cli/assets/bundled-plugin-manifests/design.json';
  const source = 'packages/plugins/design/src/manifest.ts';
  const render = title => renderIndexedBundledDeclaration({
    summary: { v: 1, manifest: { title }, inputHintsByActionId: {},
      declarationDigest: title, canonicalDeclarationDigest: title },
    inputSchema: { valuesByActionId: {} }, resultSchema: { valuesByActionId: {} },
  });
  const old = render('old');
  const fresh = render('fresh');
  const { repo, base, git, commit } = fixture(t, {
    'apps/cli/package.json': '{"name":"@fixture/cli"}',
    'packages/cli-common/package.json': '{"name":"@happier-dev/cli-common"}',
    'packages/cli-common/registerSourceRuntime.mjs': 'export {};',
    'packages/protocol/package.json': '{"name":"@happier-dev/protocol"}',
    'packages/plugins/design/package.json': '{"name":"@happier-dev/plugins-design"}',
    [source]: 'export const title = "old";',
    [codec]: readFileSync(new URL('../../' + codec, import.meta.url)),
    [asset]: old,
    'apps/cli/scripts/build-owned/generateBundledPluginEntries.ts': `
      import { readFileSync } from 'node:fs';
      if (!process.argv.includes('check')) throw new Error('expected manifest check mode');
      const source = readFileSync(${JSON.stringify(source)}, 'utf8');
      const projected = source.includes('"fresh"') ? ${JSON.stringify(fresh)} : ${JSON.stringify(old)};
      if (readFileSync(${JSON.stringify(asset)}, 'utf8') !== projected) {
        class BundledManifestDriftError extends Error {
          name = 'BundledManifestDriftError';
        }
        throw new BundledManifestDriftError(${JSON.stringify(asset)});
      }
    `,
  });
  const stale = commit(asset, fresh);
  const refused = await finalizeFrozenCommit({ repo, candidate: stale });
  assert.equal(refused.gate?.verdict, 'refused', JSON.stringify(refused));
  assert.equal(refused.gate.check, 'bundled plugin manifest freshness');
  assert.match(refused.gate.findings.join('\n'), /design\.json/u);
  assert.equal(git('rev-parse', 'HEAD'), base);

  commit(source, 'export const title = "fresh";');
  const corrected = commit(asset, fresh);
  const published = await finalizeFrozenCommit({ repo, candidate: corrected });
  assert.equal(published.commit, corrected, JSON.stringify(published));
  assert.equal(git('show', 'HEAD:' + asset), fresh.trim());
});

for (const [file, rule, stale] of [
  ['actionApprovalPolicy.ts', "    : args.requiredByPolicy === true || (credentialRequiresApproval && args.approvalOwner !== 'receiver') ? true", '    : args.requiredByPolicy === true ? true'],
  ['approvalProfiles.ts', '    ...(credentialRequiresApproval ? { credentialRequiresApproval: true } : {})', '    ...{}'],
]) test(`credential Ask-first survives publication of ${file}`, async t => {
  const path = 'packages/protocol/src/actions/' + file;
  const source = line => file === 'actionApprovalPolicy.ts'
    ? `export function route(args, credentialRequiresApproval) { return args.skip ? false\n${line}\n    : false; }\n`
    : `export function profile(credentialRequiresApproval) { return {\n${line}\n}; }\n`;
  const { repo, base, git, commit } = fixture(t, { [path]: source(rule) });
  const control = commit(path, 'export const updated = true;\n' + source(rule.trim()));
  const accepted = await finalizeFrozenCommit({ repo, candidate: control, dry: true });
  assert.equal(accepted.commit, control, JSON.stringify(accepted));
  const result = await finalizeFrozenCommit({ repo, candidate: commit(path, source(stale)) });
  assert.equal(result.gate?.check, 'credential Ask-first', JSON.stringify(result));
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

function committedToolingFixture(t, files = {}) {
  const { repo, git } = fixture(t);
  const wrapperPath = '.project/scripts/p03/cw-head/commit-partial.sh';
  const source = fileURLToPath(new URL('../..', import.meta.url));
  const archive = execFileSync('git', ['archive', 'HEAD', 'scripts/workspaces',
    'scripts/board', 'scripts/git', 'scripts/plugins', 'scripts/testing/lib', 'apps/stack/scripts/utils', 'apps/stack/scripts/perf/entry-graphs.mjs',
    'apps/ui/scripts', 'apps/cli/scripts', 'packages/cli-common',
    'apps/stack/scripts', 'apps/server/scripts', 'packages/tests/src/testkit', 'scripts/testing'],
    { cwd: source, maxBuffer: 64 * 1024 * 1024 });
  execFileSync('tar', ['-xf', '-'], { cwd: repo, input: archive });
  // The fixture's published tooling is the version under test.
  const actionInputs = 'scripts/workspaces/actionDtoCommitInputs.mjs';
  const treeLoader = 'scripts/workspaces/commitTreeEntryLoads.mjs';
  for (const path of [gatePath, bootstrapPath, actionInputs, treeLoader, 'scripts/git/commitFromPrivateIndex.mjs', 'scripts/board/postBoardEntry.mjs',
    'scripts/workspaces/commitProducerClosure.mjs',
    'scripts/workspaces/commitGateStatus.mjs', 'scripts/workspaces/commitWriterLock.mjs', 'scripts/workspaces/commitCheckoutHunks.mjs',
    'scripts/workspaces/commitCheckoutHolds.mjs']) {
    const file = join(source, path);
    if (existsSync(file)) writeFileSync(join(repo, path), readFileSync(file));
  }
  // Git no longer tracks the positional shell entry. It only forwards its arguments.
  mkdirSync(dirname(join(repo, wrapperPath)), { recursive: true });
  writeFileSync(join(repo, wrapperPath), `#!/usr/bin/env bash
set -euo pipefail
trap '' PIPE
root=$(cd -- "$(dirname "$(readlink -f "$0")")/../../../.." && pwd -P)
exec node "$root/scripts/git/commitFromPrivateIndex.mjs" --partial "$@"
`);
  for (const [path, content] of Object.entries(files)) {
    const target = join(repo, path);
    if (content === null) rmSync(target, { force: true });
    else {
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, content);
    }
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
  return { repo, git, base, commit: freeze, freeze, origin, attachOrigin, wrapperPath };
}

for (const render of [true, false]) {
  const cut = render ? 'source-first cut' : 'quick capacity increase';
  test(`a queued packet publishes through the same handle after the ${cut}`, async t => {
    allowFixtureCapture(t);
    const toolingPath = render ? gatePath : 'scripts/workspaces/commitWriterLock.mjs';
    const current = readFileSync(new URL('../../' + toolingPath, import.meta.url), 'utf8');
    const previous = render
      ? current.replace("  let scope = 'none';\n  let render = false;", "  let scope = 'full';\n  let render = true;")
      : current.replace(/^const QUICK_PREPARATIONS = \d+;$/mu, 'const QUICK_PREPARATIONS = 2;');
    assert.notEqual(previous, current);
    const source = 'apps/ui/sources/text/translations/en.ts';
    const output = 'packages/protocol/src/actions/settings/settingsDiscoveryEnglish.generated.ts';
    const { repo, git, base, freeze } = committedToolingFixture(t, {
      [toolingPath]: previous,
      [source]: 'export const copy = "before";',
      [output]: 'export const copy = "old projection";',
      'apps/ui/scripts/generateSettingsDiscoveryEnglish.ts': 'throw new Error("old renderer ran");',
      'packages/protocol/package.json': '{"name":"@happier-dev/protocol"}',
      'packages/protocol/scripts/generate-embedded-feature-policies.mjs': 'export function writeEmbeddedFeaturePolicies() {}',
    });
    symlinkSync(new URL('../../node_modules', import.meta.url), join(repo, 'node_modules'), 'junction');
    const authored = 'export const copy = "authored";';
    const candidate = freeze(source, authored);
    const successor = freeze(toolingPath, current);
    const held = [await acquireCommitPreparation({ repo, render }), await acquireCommitPreparation({ repo, render })];
    const queued = Promise.withResolvers();
    let published;
    const attempts = [];
    const checks = [];
    t.mock.method(console, 'error', line => {
      if (typeof line !== 'string' || !line.startsWith('HAPPIER_COMMIT_PUBLICATION_SEGMENT\t')) return;
      const event = JSON.parse(line.slice(line.indexOf('\t') + 1));
      if (event.candidate !== candidate) return;
      if (event.segment === 'preparation-queued') queued.resolve(event);
      if (event.segment === 'replay-check') checks.push(event.check);
    });
    const result = withCommittedCommitGate({ repo, toolingRepo: repo }, async (gate, verifyTooling, publication) => {
      const attempt = { publication, seatAtStart: publication.releasePreparation };
      attempts.push(attempt);
      const result = await gate.finalizeFrozenCommit({ repo, ref, candidate, verifyTooling, publication }, () => {
        attempt.seatAtPublish = publication.releasePreparation;
      });
      attempt.seatAtEnd = publication.releasePreparation;
      attempt.failure = result.gate?.reason?.code;
      return result;
    }).then(value => {
      published = value;
      return value;
    });

    try {
      const first = await Promise.race([queued.promise, result]);
      assert.equal(first.render, render, JSON.stringify(first));
      git('update-ref', ref, successor, base);
      assert.equal(attempts.length, 1);
      assert.equal(published, undefined);
      held.shift()();
      const settled = await result;
      assert.ok(settled.commit, JSON.stringify(settled));
      assert.equal(attempts.length, 2);
      assert.equal(attempts[1].publication, attempts[0].publication);
      if (!render) {
        assert.equal(attempts[0].failure, 'stale_publication_tooling');
        assert.equal(typeof attempts[0].seatAtEnd, 'function');
        assert.equal(attempts[1].seatAtStart, attempts[0].seatAtEnd);
        assert.equal(attempts[1].seatAtPublish, attempts[0].seatAtEnd);
        assert.equal(attempts[1].seatAtEnd, undefined);
        assert.deepEqual(checks.filter(check => check === 'syntax'), ['syntax']);
      }
      assert.equal(git('rev-parse', ref + '^'), successor);
      assert.equal(git('show', ref + ':' + source), authored);
      assert.equal(git('show', ref + ':' + output), 'export const copy = "old projection";');
    } finally {
      held.forEach(release => release());
      await result;
    }
  });
}

test('committed bundled renderer custody cannot execute an unpublished process launcher', {
  skip: process.platform === 'win32',
}, async t => {
  const proc = 'apps/stack/scripts/utils/proc/proc.mjs';
  const current = name => readFileSync(new URL('../../' + name, import.meta.url));
  const { repo } = committedToolingFixture(t, {
    [proc]: current(proc),
    'apps/stack/scripts/perf/host-cpu.mjs': current('apps/stack/scripts/perf/host-cpu.mjs'),
    'apps/stack/scripts/utils/proc/runtimeImportProbe.mjs': current('apps/stack/scripts/utils/proc/runtimeImportProbe.mjs'),
    'scripts/workspaces/workerRowsProgress.mjs': current('scripts/workspaces/workerRowsProgress.mjs'),
    [gatePath]: current(gatePath) + `
      export { probeRuntimeImport } from '../../apps/stack/scripts/utils/proc/runtimeImportProbe.mjs';
      export { watchBundledRenderer } from './workerRowsProgress.mjs';
    `,
  });
  writeFileSync(join(repo, proc), 'throw new Error("unpublished process launcher");');
  const entrypoint = join(repo, 'render.mjs');
  writeFileSync(entrypoint, 'import { writeFileSync } from "node:fs"; writeFileSync("rendered", "ok");');
  const result = await withCommittedCommitGate({ repo, toolingRepo: repo }, gate =>
    gate.probeRuntimeImport({ entrypoint, cwd: repo, watchChild: gate.watchBundledRenderer }));
  assert.equal(result.status, 'passed', result.loadError?.message);
  assert.equal(readFileSync(join(repo, 'rendered'), 'utf8'), 'ok');
});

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

test('stale tooling during repeated preparation retains admission across bootstrap', {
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
  assert.equal(turns, 5, 'reloaded tooling must recheck the last moved parent before publishing');
});

test('a generated proof reloads tooling that landed before its check', async t => {
  const { repo, git, base, freeze } = committedToolingFixture(t);
  symlinkSync(new URL('../../node_modules', import.meta.url), join(repo, 'node_modules'), 'junction');
  const candidate = git('commit-tree', base + '^{tree}', '-p', base, '-m', 'chore(generated): fixture\n\nLane: FIXTURE');
  const current = readFileSync(join(repo, gatePath), 'utf8');
  const successor = freeze(gatePath, current + '\nexport const reloaded = true;\n');
  const attempts = [];
  const result = await withCommittedCommitGate({ repo, ref, toolingRepo: repo }, async (loaded, verifyTooling) => {
    if (!attempts.length) git('update-ref', ref, successor, base);
    attempts.push(loaded.reloaded === true);
    return await loaded.validateRollingGeneratedProof({ repo, candidate, ref, verifyTooling, rollingGeneratedInputs: [] });
  });
  assert.deepEqual(attempts, [false, true]);
  assert.equal(result.gate?.verdict, 'pass', JSON.stringify(result));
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

test('publication waiting for its lock detects a gate replacement before publishing', t => {
  const gatePath = 'scripts/workspaces/commitGate.mjs';
  const { repo, base, git, commit } = fixture(t, { [gatePath]: readFileSync(gate) });
  const candidate = commit('additional.txt', 'queued candidate\n');
  git('read-tree', base);
  const newer = commit(gatePath, '// published replacement gate\n');
  git('update-ref', 'refs/heads/v0.3', base);

  // The legacy publisher compares its loaded functions to Git. Run it in
  // native Node because the suite's TypeScript loader rewrites dynamic imports.
  execFileSync(process.execPath, ['--input-type=module', '-e', `
    import assert from 'node:assert/strict';
    import { execFileSync } from 'node:child_process';
    import { finalizeFrozenCommit } from ${JSON.stringify(new URL('./commitGate.mjs', import.meta.url).href)};
    const [, candidate, newer, base] = process.argv;
    const ref = 'refs/heads/v0.3';
    const result = await finalizeFrozenCommit({ repo: process.cwd(), candidate, ref }, undefined, async (_, publish) => {
      execFileSync('git', ['update-ref', ref, newer, base]);
      return await publish();
    });
    assert.equal(result.gate?.verdict, 'incomplete', JSON.stringify(result));
    assert.equal(result.gate?.reason?.code, 'stale_publication_tooling');
    assert.equal(result.gate.reason.head, newer);
  `, candidate, newer, base], { cwd: repo });
  assert.equal(git('rev-parse', 'refs/heads/v0.3'), newer);
});

for (const accepted of [true, false]) {
  test('v0.3 publication with known origin ' + (accepted ? 'already containing the packet' : 'ahead of an invalid packet'), async t => {
    const { repo, base, git, commit } = fixture(t);
    const ref = 'refs/heads/v0.3';
    git('update-ref', ref, base);
    git('symbolic-ref', 'HEAD', ref);
    const origin = join(repo, 'origin.git');
    git('init', '--bare', '-q', origin);
    git('remote', 'add', 'origin', origin);
    const candidate = accepted ? commit('shared.txt', 'accepted\n') : commit('invalid.ts', 'export const value = ;\n');
    git('read-tree', base);
    const upstream = accepted ? candidate : commit('shared.txt', 'upstream\n');
    git('push', '-q', 'origin', upstream + ':' + ref);
    git('read-tree', base);
    writeFileSync(join(repo, 'shared.txt'), accepted ? 'new edit\n' : 'original\n');
    const result = await finalizeFrozenCommit({ repo, candidate, ref });
    if (accepted) {
      assert.equal(result.commit, candidate, JSON.stringify(result));
      assert.equal(readFileSync(join(repo, 'shared.txt'), 'utf8'), 'new edit\n');
    } else {
      assert.equal(result.gate?.check, 'syntax');
      assert.equal(readFileSync(join(repo, 'shared.txt'), 'utf8'), 'original\n');
    }
    assert.equal(git('rev-parse', ref), accepted ? candidate : base);
    assert.equal(git('write-tree'), git('rev-parse', (accepted ? candidate : base) + '^{tree}'));
    assert.equal(git('--git-dir', origin, 'rev-parse', ref), upstream);
  });
}

for (const outcome of ['disjoint', 'matching addition', 'matching addition only', 'conflicting', 'staged', 'duplicated insertion', 'untracked collision', 'directory collision', 'ignored collision']) {
  test('v0.3 publication catches up with a dirty checkout — ' + outcome, async t => {
    const original = 'one\ntwo\nthree\nfour\nfive\n';
    const { repo, base, git, commit } = fixture(t, { 'draft.txt': original });
    const ref = 'refs/heads/v0.3';
    git('update-ref', ref, base);
    git('symbolic-ref', 'HEAD', ref);
    const origin = join(repo, 'origin.git');
    git('init', '--bare', '-q', origin);
    git('remote', 'add', 'origin', origin);
    const candidate = commit('controller.txt', 'controller change\n');
    git('read-tree', base);
    const duplicate = outcome === 'duplicated insertion';
    const incoming = duplicate ? 'same block\n' + original : original.replace('one', 'upstream');
    commit('draft.txt', incoming);
    const upstream = commit('worker.txt', 'new upstream file\n');
    git('read-tree', base);
    const matching = outcome.startsWith('matching addition');
    if (!matching) rmSync(join(repo, 'worker.txt'));
    if (outcome === 'directory collision') {
      mkdirSync(join(repo, 'worker.txt'));
      writeFileSync(join(repo, 'worker.txt', 'private'), 'kept');
    }
    if (outcome === 'ignored collision') writeFileSync(join(repo, '.gitignore'), 'worker.txt\n');
    if (outcome === 'untracked collision' || outcome === 'ignored collision') writeFileSync(join(repo, 'worker.txt'), 'private\n');
    const local = outcome === 'matching addition only' ? original : duplicate ? original + 'same block\n'
      : original.replace(outcome === 'conflicting' ? 'one' : 'five', 'draft');
    writeFileSync(join(repo, 'draft.txt'), local);
    if (outcome === 'staged') git('add', '--', 'draft.txt');
    let pushed = false;
    const result = await finalizeFrozenCommit({ repo, candidate }, () => {
      if (pushed) return;
      git('push', '-q', 'origin', upstream + ':' + ref);
      pushed = true;
    });
    // Another person's draft never stops this landing, whatever it contains.
    assert.ok(result.commit, JSON.stringify(result));
    assert.equal(git('rev-parse', 'HEAD^'), upstream);
    assert.equal(git('--git-dir', origin, 'rev-parse', ref), result.commit);
    assert.equal(git('show', 'HEAD:draft.txt'), incoming.trim());
    const draftHeld = ['conflicting', 'staged', 'duplicated insertion'].includes(outcome);
    const workerHeld = outcome.endsWith(' collision');
    assert.equal(readFileSync(join(repo, 'draft.txt'), 'utf8'), draftHeld ? local
      : outcome === 'matching addition only' ? incoming : incoming.replace('five', 'draft'));
    if (outcome === 'directory collision') assert.equal(readFileSync(join(repo, 'worker.txt', 'private'), 'utf8'), 'kept');
    else assert.equal(readFileSync(join(repo, 'worker.txt'), 'utf8'), workerHeld ? 'private\n' : 'new upstream file\n');
    if (outcome !== 'staged') assert.equal(git('write-tree'), git('rev-parse', 'HEAD^{tree}'));

    // A held file cannot land its old lines over the change it lacks.
    const { checkoutHoldFindings } = await import('./commitCheckoutHolds.mjs');
    const findings = (path, bytes, merged) => {
      git('read-tree', 'HEAD');
      git('update-index', '--add', '--cacheinfo', '100644,' + execFileSync('git', ['hash-object', '-w', '--stdin'],
        { cwd: repo, input: bytes, encoding: 'utf8' }).trim() + ',' + path);
      return checkoutHoldFindings({ repo, base: git('rev-parse', 'HEAD'), tree: git('write-tree'), paths: [path], merged });
    };
    assert.equal(findings('draft.txt', local).length, draftHeld ? 1 : 0);
    if (draftHeld) {
      assert.deepEqual(findings('draft.txt', incoming + 'draft\n'), []);
      assert.deepEqual(findings('draft.txt', local, ['draft.txt']), []);
    }
  });
}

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

test('the frozen commit gate carries a patch conflict rank into the corrected candidate', async t => {
  const { repo, git, base, commit } = fixture(t);
  const ref = 'refs/heads/v0.3';
  const message = 'fix(tooling): update shared file\n\nLane: FIXTURE';
  const original = commit('shared.txt', 'original packet\n', message);
  git('read-tree', base);
  const moved = commit('shared.txt', 'concurrent correction\n');
  git('update-ref', ref, moved);
  writeFileSync(join(repo, 'shared.txt'), 'corrected packet\n');
  git('add', 'shared.txt');
  const corrected = git('commit-tree', git('write-tree'), '-p', moved, '-m', message);
  const nativeExec = childProcess.execFileSync;
  const queries = [];
  const trace = t.mock.method(childProcess, 'execFileSync', (command, args, options) => {
    if (command === 'git' && args.includes('--diff-filter=U')) {
      queries.push(Boolean(options.env?.GIT_INDEX_FILE && args.includes('--cached')));
    }
    return nativeExec(command, args, options);
  });
  syncBuiltinESMExports();
  t.after(() => { trace.mock.restore(); syncBuiltinESMExports(); });
  const refused = await finalizeFrozenCommit({ repo, candidate: original, ref });
  assert.deepEqual(queries, [true], 'inspect conflict names only in the private index');
  assert.equal(refused.gate?.check, 'stale_base', JSON.stringify(refused));
  assert.match(refused.gate.findings[0], /Patch conflicts with HEAD in: shared\.txt/u);

  // The quick pool is full. A newer packet reaches its head before the
  // author resubmits, and must observe that correction's publication first.
  const holders = await Promise.all(Array.from({ length: 16 }, () =>
    acquireCommitPreparation({ repo, render: false })));
  const waiting = Promise.withResolvers();
  const newer = withCommitPreparation({ repo, render: false, onWait: waiting.resolve }, async () => {
    return git('rev-parse', ref);
  });
  let retry;
  const queued = Promise.withResolvers();
  const originalError = console.error;
  const notices = t.mock.method(console, 'error', (...args) => {
    if (args.some(line => line.includes('preparation-queued') && line.includes(corrected))) queued.resolve();
    originalError(...args);
  });
  try {
    await waiting.promise;
    retry = finalizeFrozenCommit({ repo, candidate: corrected, ref });
    await Promise.race([queued.promise, retry]);
    holders[0]();
    const result = await retry;
    assert.ok(result.commit, JSON.stringify(result));
    assert.equal(await newer, result.commit);
    assert.equal(git('show', result.commit + ':shared.txt'), 'corrected packet');
  } finally {
    notices.mock.restore();
    for (const release of holders) release();
    await Promise.allSettled([newer, retry]);
  }
});

for (const upgradeWriter of [false, true]) {
  const turn = upgradeWriter ? 'a writer upgrade' : 'a current writer';
  test(`publication refuses an SDK API census made stale by a concurrent parent with ${turn}`, async t => {
    allowFixtureCapture(t);
    const first = 'packages/plugin-sdk/scripts/publicationSpecFirst.mjs';
    const second = 'packages/plugin-sdk/scripts/publicationSpecSecond.mjs';
    const output = 'packages/plugin-sdk/API.md';
    const generator = 'packages/plugin-sdk/scripts/apiSurfaceCli.mjs';
    const writer = (legacy = false) => `
        import { readFileSync, writeFileSync } from 'node:fs';
        const read = name => readFileSync(new URL(name, import.meta.url), 'utf8').match(/= (\\d+)/u)[1];
        const target = new URL('../API.md', import.meta.url);
        const second = read('./publicationSpecSecond.mjs');
        const first = ${legacy} || second === '0' ? '0' : read('./publicationSpecFirst.mjs');
        const census = first + ' ' + second + '\\n';
        if (process.argv.includes('--write-source-projections')) {
          writeFileSync(target, census);
        } else if (process.argv.includes('--check-source-projections')) {
          if (readFileSync(target, 'utf8') !== census) {
            console.error('SdkGeneratedOutputDriftError: ' + Buffer.from(${JSON.stringify(output)}).toString('hex'));
            process.exitCode = 1;
          }
        } else {
          throw new Error('expected SDK API census mode');
        }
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
      [generator]: writer(upgradeWriter),
    });
    const firstChange = 'export const first = 1;\n';
    const queued = commit(first, firstChange);
    git('read-tree', base);
    if (upgradeWriter) commit(generator, writer());
    commit(second, 'export const second = 2;\n');
    const winner = commit(output, '0 2\n');
    const dirtyOutput = 'local uncommitted content\n';
    writeFileSync(join(repo, output), dirtyOutput);
    const result = await finalizeFrozenCommit({ repo, candidate: queued }, undefined, async (_, publish) => {
      if (git('rev-parse', 'HEAD') === base) git('update-ref', 'HEAD', winner, base);
      return await publish();
    });

    assert.equal(result.gate?.verdict, 'refused', JSON.stringify(result));
    assert.equal(result.gate.check, 'generated output freshness');
    assert.deepEqual(result.gate.findings, [output]);
    assert.equal(git('rev-parse', 'HEAD'), winner);
    assert.equal(git('show', 'HEAD:' + output), '0 2');
    assert.equal(readFileSync(join(repo, output), 'utf8'), dirtyOutput);

    git('read-tree', winner);
    commit(first, firstChange);
    commit(output, '1 2\n');
    const corrected = git('commit-tree', git('write-tree'), '-p', winner,
      '-m', 'fix(tooling): refresh SDK API census\n\nLane: FIXTURE');
    writeFileSync(join(repo, output), dirtyOutput);
    const published = await finalizeFrozenCommit({ repo, candidate: corrected });
    assert.equal(published.commit, corrected, JSON.stringify(published));
    assert.equal(git('rev-parse', 'HEAD^'), winner);
    assert.equal(git('show', 'HEAD:' + output), '1 2');
    assert.equal(readFileSync(join(repo, output), 'utf8'), dirtyOutput);
  });
}

for (const scenario of ['unrelated move', 'changed implementation', 'concurrent export removal', 'initially missing export']) {
  test('rolling source publication ' + scenario, async t => {
    const missing = scenario === 'initially missing export';
    const consumer = 'packages/plugin-sdk/scripts/publicationSpecConsumer.mjs';
    const producer = 'packages/plugin-sdk/scripts/producer.mjs';
    const { repo, base, git, commit } = fixture(t, {
      'packages/plugin-sdk/scripts/apiSurfaceCli.mjs': 'export {};',
      [consumer]: 'export {};\n',
      [producer]: missing ? 'export const other = 1;' : 'export const originalName = 1;\n',
    });
    const candidate = commit(consumer, "export { originalName } from './producer.mjs';\n");
    git('read-tree', base);
    const parent = scenario === 'unrelated move'
      ? commit('unrelated.txt', 'first concurrent writer')
      : commit(producer, scenario === 'concurrent export removal' ? 'export const renamed = 1;\n' : 'export const originalName = 2;\n');
    const ref = 'refs/heads/v0.3';
    git('update-ref', ref, base);
    const log = t.mock.method(console, 'error');
    let turns = 0;
    const result = await finalizeFrozenCommit({ repo, candidate, ref }, undefined, async (_options, run) => {
      if (turns++ === 0) git('update-ref', ref, parent, base);
      return await run();
    });
    assert.ok(result.commit, JSON.stringify(result));
    assert.equal(turns, missing ? 2 : 1);
    assert.equal(git('rev-parse', ref + '^'), parent);
    assert.equal(git('show', ref + ':' + consumer), git('show', candidate + ':' + consumer));
    assert.equal(git('show', ref + ':' + producer), git('show', parent + ':' + producer));
    const checks = log.mock.calls.map(({ arguments: [line] }) => String(line))
      .filter(line => line.includes('"segment":"replay-check"') && line.includes('"check":"local import closure"'))
      .map(line => JSON.parse(line.slice(line.indexOf('\t') + 1)).head);
    assert.deepEqual(checks, missing ? [base, parent] : [base]);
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

test('a packet that already lost one replay to the time budget finishes the next one', async t => {
  const { repo, base, git, commit } = fixture(t, { 'before.txt': 'before' });
  const candidate = commit('candidate.txt', 'candidate');
  git('read-tree', base);
  const first = commit('first.txt', 'first');
  git('read-tree', first);
  const second = git('commit-tree', git('write-tree'), '-p', first, '-m', 'second');
  const ref = 'refs/heads/twice-moved-replay';
  git('update-ref', ref, base);
  const nativeExec = childProcess.execFileSync;
  let locked = false;
  let turns = 0;
  // A large packet: every bounded comparison under the lock takes too long.
  const injected = t.mock.method(childProcess, 'execFileSync', (command, args, options) => {
    if (locked && command === 'git' && args[0] === 'diff-tree' && options.timeout > 0) {
      throw Object.assign(new Error('simulated Git timeout'), { code: 'ETIMEDOUT' });
    }
    return nativeExec(command, args, options);
  });
  syncBuiltinESMExports();
  t.after(() => { injected.mock.restore(); syncBuiltinESMExports(); });
  const result = await finalizeFrozenCommit({ repo, candidate, ref }, undefined, async (_, run) => {
    turns += 1;
    if (turns === 1) git('update-ref', ref, first, base);
    if (turns === 2) git('update-ref', ref, second, first);
    locked = true;
    try {
      return await run();
    } finally {
      locked = false;
    }
  });
  assert.equal(turns, 2);
  assert.equal(git('rev-parse', result.commit + '^'), second);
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

// A packet is checked against its captured parent. The rolling types pass reports a pair that only conflicts together.
test('publication leaves an importer that lands beside a removed export to the rolling types pass', async t => {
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
  assert.ok(result.commit, JSON.stringify(result));
  assert.equal(git('rev-parse', ref + '^'), parent);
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

const migrationRoots = ['apps/server/prisma/migrations', 'apps/server/prisma/sqlite/migrations', 'apps/server/prisma/mysql/migrations'];
const oneByOne = '20261209110000_one_by_one';
const merged = '20261210110000_merged';
const released = '20261208110000_first';
for (const [label, expected, change] of [
  ['lands when every root replaces whole folders', 0, {}],
  ['is refused without the approval', 10, { trailer: '' }],
  ['is refused with another value', 10, { trailer: 'Migration-Consolidation: pending\n' }],
  ['is refused for a changed file', 10, { edit: [`${migrationRoots[0]}/${released}/migration.sql`, 'SELECT 9;\n'] }],
  ['is refused for a partly removed folder', 10, { keep: `${migrationRoots[1]}/${oneByOne}/notes.sql` }],
  ['is refused for a renamed file', 10, { edit: [`${migrationRoots[1]}/${oneByOne}/renamed.sql`, 'SELECT 1;\n'] }],
  ['is refused when one root is left behind', 10, { roots: migrationRoots.slice(0, 2) }],
  ['is refused when one root gains no folder', 10, { mergedRoots: migrationRoots.slice(0, 2) }],
  ['is refused for a released folder', 10, { remove: [oneByOne, released] }],
  ['is refused without the released tag', 75, { tag: false }],
]) test('a migration consolidation ' + label, t => {
  const files = Object.fromEntries(migrationRoots.flatMap(root => [
    [`${root}/${released}/migration.sql`, 'SELECT 1;\n'],
    [`${root}/${oneByOne}/migration.sql`, 'SELECT 1;\n'],
    [`${root}/${oneByOne}/notes.sql`, 'SELECT 1;\n'],
  ]));
  const { git, commit, publish, base: singleSteps } = fixture(t, files);
  if (change.tag !== false) {
    git('rm', '-rq', '--cached', '--', ...migrationRoots.map(root => `${root}/${oneByOne}`));
    git('tag', 'server-v0.2.9', git('commit-tree', git('write-tree'), '-m', 'release'));
    git('read-tree', singleSteps);
  }
  for (const root of change.roots ?? migrationRoots) {
    for (const folder of change.remove ?? [oneByOne]) git('rm', '-rq', '--cached', '--', `${root}/${folder}`);
  }
  if (change.keep) git('add', '--', change.keep);
  const message = 'feat(server): merge\n\nLane: FIXTURE\nSecurity-Review: none\n'
    + (change.trailer ?? 'Migration-Consolidation: approved\n');
  let candidate;
  if (change.edit) commit(...change.edit);
  for (const root of change.mergedRoots ?? change.roots ?? migrationRoots) {
    candidate = commit(`${root}/${merged}/migration.sql`, 'SELECT 1;\n', message);
  }
  const result = publish(candidate);
  assert.equal(result.status, expected, result.stdout + result.stderr);
  if (expected) {
    assert.match(result.stderr, change.tag === false ? /no stable server-v0\.2/ : /existing migration directory is immutable|three migration roots/);
    assert.equal(git('rev-parse', 'HEAD'), singleSteps);
  }
  else assert.equal(git('ls-tree', '--name-only', 'HEAD:' + migrationRoots[1]), `${released}\n${merged}`);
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

test('the partial writer rejects board files in patches and whole-file entries', t => {
  const { repo, git, base, commit } = fixture(t);
  const name = '.project/fixture.md';
  const candidate = commit(name, 'board coordination\n');
  git('read-tree', base);
  writeFileSync(join(repo, 'packet'), git('diff', '--full-index', base, candidate) + '\n');
  writeFileSync(join(repo, 'message'), 'fix: board fixture\n');
  writeFileSync(join(repo, 'whole-files'), name + '\n');
  for (const args of [['-', 'packet'], ['whole-files']]) {
    const result = spawnSync(process.execPath, [privateIndex, '--partial', 'message', ...args], { cwd: repo, encoding: 'utf8' });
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

  const result = spawnSync(process.execPath, [privateIndex, '--partial', 'message', '-', 'packet'], {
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

function protectedRenderFixture(t, { refuses = false, availableKiB, importsGenerated = true } = {}) {
  allowFixtureCapture(t, availableKiB);
  const input = 'packages/protocol/src/actions/specs/example.ts';
  const dto = 'packages/plugin-sdk/src/actions/dtos/example.generated.ts';
  const map = 'packages/plugin-sdk/src/actions/actionTypeMap.generated.ts';
  const source = value => 'export type Example = ' + JSON.stringify(value) + ';';
  const { repo, git, base, commit } = fixture(t, {
    'apps/example/policy.ts': 'export const original = 1;',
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
  const expected = source('after') + '\nexport type Fresh = 1;';
  const sourceCandidate = commit(input, expected);
  const candidate = importsGenerated ? commit('packages/plugin-sdk/src/consumer.ts',
    "export type { Fresh } from './actions/dtos/example.generated';") : sourceCandidate;
  const ref = 'refs/heads/v0.3';
  git('update-ref', ref, base);
  return { repo, git, base, commit, candidate, ref, dto, expected };
}

test('a missing authored export returns before render admission and a producer on the new parent repairs it', async t => {
  const { repo, git, base, commit, ref } = protectedRenderFixture(t, { refuses: true, importsGenerated: false });
  const candidate = commit('apps/example/consumer.ts', "export { freshness } from './policy';");
  const { gate } = await finalizeFrozenCommit({ repo, candidate, ref });
  assert.equal(gate?.check, 'local import closure');
  assert.match(gate.findings.join('\n'), /freshness/u);
  assert.equal(git('rev-parse', ref), base);
  git('read-tree', base);
  const parent = commit('apps/example/policy.ts', 'export const original = 1; export const freshness = 2;');
  git('update-ref', ref, parent, base);
  const result = await finalizeFrozenCommit({ repo, candidate, ref });
  assert.ok(result.commit, JSON.stringify(result));
});

test('a missing authored export also stops a retained render seat before an expensive generator runs', async t => {
  const { repo, commit, ref } = protectedRenderFixture(t, { refuses: true });
  const candidate = commit('apps/example/consumer.ts', "export { freshness } from './policy';");
  const { acquireCommitPreparation } = await import('./commitWriterLock.mjs');
  const releasePreparation = await acquireCommitPreparation({ repo, render: true });
  t.after(releasePreparation);
  const { gate } = await finalizeFrozenCommit({ repo, candidate, ref, publication: { releasePreparation } });
  assert.equal(gate?.check, 'local import closure');
  assert.match(gate.findings.join('\n'), /freshness/u);
});

test('render admission lets a generator supply a named export through an authored barrel', async t => {
  const { repo, git, commit, ref, dto } = protectedRenderFixture(t);
  commit('packages/protocol/src/actions/specs/example.ts', 'export type Example = true; export type Fresh = 1;');
  commit('packages/plugin-sdk/src/barrel.ts', "export * from './actions/dtos/example.generated';");
  const candidate = commit('packages/plugin-sdk/src/consumer.ts', "export type { Fresh } from './barrel';");
  const result = await finalizeFrozenCommit({ repo, candidate, ref });
  assert.ok(result.commit, JSON.stringify(result));
  assert.match(git('show', ref + ':' + dto), /Fresh/u);
});

for (const fixed of [false, true]) {
  test('a source-first import refusal ' + (fixed ? 'recovers when the producer lands' : 'survives unrelated parent movement without repeating work'), async t => {
    const { repo, git, base, commit, ref, dto } = protectedRenderFixture(t, { importsGenerated: false });
    const candidate = commit('apps/example/consumer.mjs', "export { missing } from './producer.mjs';\n");
    const logs = [];
    t.mock.method(console, 'error', line => logs.push(String(line)));
    const { result, turns, parent } = await publishAcrossTwoWriters({ repo, git, base, candidate, commit, ref },
      fixed && ['apps/example/producer.mjs', 'export const missing = 1;\n']);
    assert.equal(turns, fixed ? 3 : 2);
    if (fixed) {
      assert.ok(result.commit, JSON.stringify(result));
      assert.equal(git('rev-parse', ref + '^'), parent);
      assert.equal(git('show', ref + ':' + dto), git('show', base + ':' + dto));
    } else {
      assert.equal(result.gate?.check, 'local import closure', JSON.stringify(result));
      assert.match(result.gate.findings.join('\n'), /producer/u);
      assert.equal(git('rev-parse', ref), parent);
    }
    assert.equal(logs.filter(line => line.includes('"segment":"runtime-generated"')).length, 0, 'authored imports should be checked without a renderer');
    assert.equal(logs.filter(line => line.includes('"check":"local import closure"')).length, fixed ? 2 : 1);
    const retry = logs.find(line => line.includes('"refusedCheck":"local import closure"'));
    const detail = JSON.parse(retry.split('\t')[1]);
    assert.match(detail.importFinding, /apps\/example\/consumer\.mjs -> \.\/producer\.mjs/u);
  });
}

for (const dry of [false, true]) test('a missing name in authored source refuses a rendering packet before admission (' + (dry ? 'dry' : 'publish') + ')', async t => {
  const { repo, git, base, commit, ref } = protectedRenderFixture(t, { refuses: true });
  const candidate = commit('apps/example/consumer.ts', 'export const start = () => createControlContext();');
  const { gate } = await finalizeFrozenCommit({ repo, candidate, ref, dry });
  assert.equal(gate?.check, 'missing names');
  assert.match(gate.findings.join('\n'), /createControlContext/u);
  assert.equal(git('rev-parse', ref), base);
});

test('a gate replaced during generation yields before running obsolete import checks', async t => {
  const { repo, git, base, commit, candidate, ref } = protectedRenderFixture(t);
  git('read-tree', base);
  const successor = commit('scripts/workspaces/commitGate.mjs', 'export const updated = true;');
  const checks = [];
  t.mock.method(console, 'error', line => {
    if (!String(line).startsWith('HAPPIER_COMMIT_PUBLICATION_SEGMENT\t')) return;
    const event = JSON.parse(line.split('\t')[1]);
    if (event.segment === 'runtime-generated') git('update-ref', ref, successor, base);
    if (event.segment === 'replay-check') checks.push(event.check);
  });
  const result = await finalizeFrozenCommit({ repo, candidate, ref });
  assert.equal(result.gate?.reason?.code, 'stale_publication_tooling');
  assert.equal(git('rev-parse', ref), successor);
  assert.equal(checks.filter(check => check === 'local import closure').length, 1, JSON.stringify(checks));
});

test('a refused import after two writers defers to changed gate tooling', async t => {
  const { repo, git, base, commit } = fixture(t);
  const ref = 'refs/heads/v0.3';
  git('update-ref', ref, base);
  const candidate = commit('consumer.mjs', "export { missing } from './producer.mjs';\n");
  const { result, parent } = await publishAcrossTwoWriters({ repo, git, base, candidate, commit, ref },
    ['scripts/workspaces/commitGate.mjs', 'export const updated = true;']);
  assert.equal(result.gate?.reason?.code, 'stale_publication_tooling', JSON.stringify(result));
  assert.equal(git('rev-parse', ref), parent);
});

test('a DTO carried by both the candidate and the new parent is rendered from the replayed source', async t => {
  const { repo, git, base, commit, ref, dto, expected } = protectedRenderFixture(t);
  const candidate = commit(dto, expected);
  git('read-tree', base);
  const renderer = 'packages/plugin-sdk/scripts/generateActionTypeMap.mjs';
  commit(renderer, `${git('show', `${base}:${renderer}`)}
    for (const file of outputs) {
      writeFileSync(file, readFileSync(file, 'utf8').replace('Example', 'FromParent'));
    }
  `);
  const parent = commit(dto, 'export type FromParent = "before";');
  git('update-ref', ref, parent, base);

  const result = await finalizeFrozenCommit({ repo, candidate, ref });

  assert.ok(result.commit, JSON.stringify(result));
  assert.equal(git('rev-parse', ref + '^'), parent);
  assert.equal(git('show', ref + ':' + dto), expected.replace('Example', 'FromParent'));
});

test('a supplied DTO does not overwrite the newer generated bytes during ordinary replay', async t => {
  const { repo, git, base, commit, ref, dto } = protectedRenderFixture(t, {
    refuses: true,
    importsGenerated: false,
  });
  const candidate = commit(dto, 'export type Example = "stale";');
  git('read-tree', base);
  const generated = 'export type Example = "concurrent output";';
  const parent = commit(dto, generated);
  git('update-ref', ref, parent, base);
  const result = await finalizeFrozenCommit({ repo, candidate, ref });
  assert.ok(result.commit, JSON.stringify(result));
  assert.equal(git('rev-parse', ref + '^'), parent);
  assert.match(git('show', result.commit + ':packages/protocol/src/actions/specs/example.ts'), /Fresh/u);
  assert.equal(git('show', result.commit + ':' + dto), generated);
});

const protectedRenderTest = (outcome, refuses, unrelated = false) => test('after two moved parents a rendering packet ' + outcome, async t => {
  const { repo, git, base, commit, candidate, ref, dto, expected } = protectedRenderFixture(t, { refuses });
  git('read-tree', base);
  const parents = [];
  let parent = base;
  for (let round = 1; round <= 3; round++) {
    const tree = git('rev-parse', commit(unrelated ? 'notes.txt' : 'packages/protocol/src/actions/specs/competing.ts', `export type Competing = ${round};\n`) + '^{tree}');
    parent = git('commit-tree', tree, '-p', parent, '-m', 'Competing writer ' + round);
    parents.push(parent);
  }
  let turns = 0;
  const lockedChecks = [];
  const logs = [];
  const report = t.mock.method(console, 'error', line => logs.push(String(line)));
  const result = await finalizeFrozenCommit({ repo, candidate, ref }, undefined, (options, run) => {
    const competing = parents[turns++];
    if (competing) git('update-ref', ref, competing);
    return withCommitLock(options, async lock => {
      const start = logs.length;
      const result = await run(lock);
      lockedChecks.push(...logs.slice(start));
      return result;
    });
  });
  report.mock.restore();
  if (!refuses) {
    assert.ok(!lockedChecks.some(line => line.includes('"segment":"runtime-generated"')),
      'a render must never run under the ref lock, even after three invalidations');
    assert.equal(logs.filter(line => line.includes('"segment":"runtime-generated"')).length, 2,
      'a render must not start for a parent that already moved');
    assert.equal(logs.filter(line => line.includes('"segment":"render-protection-started"')).length, 1);
  }
  // A completed render also takes the lock to reserve its next attempt. A refused one has no inputs to reserve.
  assert.equal(turns, unrelated ? 2 : refuses ? 4 : 5, 'the packet must retry and then settle on the newest parent');
  if (refuses) {
    assert.equal(result.gate?.verdict, 'refused');
    assert.match(result.gate?.findings.join(' '), /fixture renderer refused/u);
    assert.equal(git('rev-parse', ref), parents[unrelated ? 1 : 2]);
  } else {
    assert.ok(result.commit, JSON.stringify(result));
    assert.equal(git('rev-parse', result.commit + '^'), parents[2]);
    assert.equal(git('show', result.commit + ':' + dto), expected);
  }
});

protectedRenderTest('renders outside the ref lock and publishes on the newest parent', false);
protectedRenderTest('returns its renderer refusal for the newest parent', true);
protectedRenderTest('stops after the same refusal twice across unrelated edits', true, true);

test('a dry publication reports the rendered candidate on the checked parent when the ref moves', async t => {
  let moved = false;
  const { repo, git, base, commit, candidate, ref, dto, expected } = protectedRenderFixture(t, { availableKiB: () => {
    if (!moved) {
      git('update-ref', ref, competing, base);
      moved = true;
    }
    return 67108864;
  } });
  git('read-tree', base);
  const competing = commit('packages/protocol/src/actions/specs/competing.ts', 'export type Competing = true;\n');

  const result = await finalizeFrozenCommit({ repo, candidate, ref, dry: true });
  assert.equal(git('rev-parse', ref), competing);
  assert.equal(result.head, base);
  assert.equal(git('rev-parse', result.commit + '^'), base);
  assert.equal(git('show', result.commit + ':' + dto), expected);
});

test('a dry publication reports low disk without waiting or moving the ref', async t => {
  const { repo, git, base, candidate, ref } = protectedRenderFixture(t, { availableKiB: () => 1 });
  const { gate } = await finalizeFrozenCommit({ repo, candidate, ref, dry: true });
  assert.equal(gate.check, 'runtime generated outputs');
  assert.match(gate.findings.join(' '), /COMMIT_GATE_DISK_LOW/u);
  assert.equal(git('rev-parse', ref), base);
});

test('a publisher keeps its preparation seat through low disk and resumes on the newer parent outside the ref lock', async t => {
  let low = true;
  const { repo, git, base, candidate, ref, dto, expected } = protectedRenderFixture(t, { availableKiB: () => low ? 1 : 67108864 });
  const parent = git('commit-tree', base + '^{tree}', '-p', base, '-m', 'concurrent commit');
  const publication = {};
  const { promise: waiting, resolve: reportWaiting } = Promise.withResolvers();
  t.mock.method(console, 'error', line => {
    if (String(line).includes('COMMIT_GATE_DISK_LOW')) reportWaiting(true);
  });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const pending = finalizeFrozenCommit({ repo, candidate, ref, publication });
    assert.equal(await Promise.race([waiting, pending]), true);
    const release = publication.releasePreparation;
    assert.equal(typeof release, 'function');
    await withCommitLock({ repo }, () => git('update-ref', ref, parent, base));
    low = false;
    t.mock.timers.tick(60_000);
    const result = await pending;
    assert.equal(publication.releasePreparation, release);
    assert.ok(result.commit, JSON.stringify(result));
    assert.equal(git('rev-parse', result.commit + '^'), parent);
    assert.equal(git('show', result.commit + ':' + dto), expected);
  } finally {
    publication.releasePreparation?.();
    t.mock.timers.reset();
  }
});

function dependencyRefreshPublicationTest(title, phase) {
  test(title, async t => {
    const { repo, git, candidate, ref, dto, expected } = protectedRenderFixture(t);
    const { markDependencyMutation, withDependencyRefreshLock } = await import('../../apps/stack/scripts/utils/proc/dependency_refresh.mjs');
    const options = { installDir: repo };
    const markPrisma = () => markDependencyMutation({ ...options, output: 'server-generated-client:prisma' });
    if (phase === 'repair' || phase === 'abandoned') {
      await assert.rejects(withDependencyRefreshLock(options, async () => {
        await markPrisma();
        throw new Error('fixture Prisma publication was interrupted');
      }), /fixture Prisma publication was interrupted/u);
    }
    const { promise: acquired, resolve: reportAcquired } = Promise.withResolvers();
    const { promise: release, resolve: releaseWriter } = Promise.withResolvers();
    const invocationId = '1234567890abcdef1234567890abcdef';
    const writer = phase === 'abandoned' ? undefined
      : withDependencyRefreshLock({ ...options, admitReaders: phase !== 'exclusive', env: { ...process.env, INVOCATION_ID: invocationId } }, async () => {
        reportAcquired();
        await release;
        if (phase === 'repair') await markPrisma();
      });
    const publication = {};
    const notice = process.env.HAPPIER_WORKSPACE_BUILD_NOTICE_AFTER_MS;
    let refLockHeld = false;
    const waits = [];
    const write = process.stderr.write.bind(process.stderr);
    const stderr = t.mock.method(process.stderr, 'write', (chunk, ...args) => {
      if (String(chunk).includes('waiting for dependency refresh lock')) {
        waits.push({ line: String(chunk), refLockHeld });
        releaseWriter();
      }
      return write(chunk, ...args);
    });
    process.env.HAPPIER_WORKSPACE_BUILD_NOTICE_AFTER_MS = '0';
    try {
      if (writer) await Promise.race([acquired, writer]);
      const result = await finalizeFrozenCommit({ repo, candidate, ref, publication }, undefined,
        (options, run) => withCommitLock(options, async () => {
          refLockHeld = true;
          try {
            return await run();
          } finally {
            refLockHeld = false;
          }
        }));
      if (!writer) {
        assert.equal(result.gate?.check, 'runtime generated outputs');
        assert.match(result.gate.findings.join(' '), /unfinished-installation/u);
        assert.equal(git('rev-parse', ref), git('rev-parse', candidate + '^'));
        assert.deepEqual(waits, []);
        return;
      }
      assert.ok(result.commit, JSON.stringify(result));
      if (phase === 'staging') assert.deepEqual(waits, []);
      else assert.ok(waits.some(({ line }) => line.includes('invocation=' + invocationId)));
      assert.ok(waits.every(wait => !wait.refLockHeld));
      assert.equal(git('show', ref + ':' + dto), expected);
    } finally {
      releaseWriter();
      await writer;
      publication.releasePreparation?.();
      stderr.mock.restore();
      if (notice === undefined) delete process.env.HAPPIER_WORKSPACE_BUILD_NOTICE_AFTER_MS;
      else process.env.HAPPIER_WORKSPACE_BUILD_NOTICE_AFTER_MS = notice;
    }
  });
}

dependencyRefreshPublicationTest('v0.3 preparation waits for dependency refresh outside the ref lock', 'exclusive');
dependencyRefreshPublicationTest('v0.3 preparation reads a healthy generation while its replacement stages', 'staging');
dependencyRefreshPublicationTest('v0.3 preparation waits for an active Prisma-only repair outside the ref lock', 'repair');
dependencyRefreshPublicationTest('v0.3 preparation refuses an interrupted Prisma-only publication without a writer', 'abandoned');

test('two people land from two folders and nothing of either is lost', t => {
  allowFixtureCapture(t);
  const value = 'packages/protocol/src/value.ts';
  const reader = 'packages/protocol/src/reader.ts';
  const text = 'packages/protocol/notes.txt';
  const lines = 'one\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine\n';
  const { repo, git, origin, attachOrigin } = committedToolingFixture(t, {
    'packages/protocol/package.json': '{"name":"@happier-dev/protocol","type":"module"}',
    [value]: 'export const value = 1;\n',
    [reader]: "import { value } from './value.js';\nexport const read = () => value;\n",
    [text]: lines,
  });
  attachOrigin();
  const folder = name => {
    const at = join(repo, name);
    execFileSync('git', ['clone', '-q', '--branch', 'v0.3', origin, at]);
    const run = (...args) => execFileSync('git', args, { cwd: at, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    run('config', 'user.name', 'Fixture Author');
    run('config', 'user.email', 'fixture@example.invalid');
    run('config', 'happier.rolling', 'false');
    symlinkSync(new URL('../../node_modules', import.meta.url), join(at, 'node_modules'), 'junction');
    return { at, git: run, read: path => readFileSync(join(at, path), 'utf8'), write: (path, bytes) => writeFileSync(join(at, path), bytes) };
  };
  const clean = folder('clean');
  const old = folder('old');
  clean.git('config', '--add', 'happier.peerCheckout', old.at);
  const message = join(repo, 'message.txt');
  writeFileSync(message, 'fix(protocol): fixture\n\nLane: FIXTURE\n');
  const land = (from, ...args) => spawnSync(process.execPath, ['scripts/git/commitFromPrivateIndex.mjs', '--message-file', message, ...args],
    { cwd: from.at, encoding: 'utf8', env: { ...process.env, NODE_TEST_CONTEXT: '' } });
  const tip = () => git('--git-dir', origin, 'rev-parse', ref);
  const landed = path => git('--git-dir', origin, 'show', `${ref}:${path}`) + '\n';
  const own = (path, before, after) => {
    // An agent names only its own hunks of a file somebody else edits too.
    const patch = join(repo, 'own.patch');
    const scratch = join(repo, 'own');
    mkdirSync(join(scratch, 'a'), { recursive: true });
    mkdirSync(join(scratch, 'b'), { recursive: true });
    writeFileSync(join(scratch, 'a/f'), before);
    writeFileSync(join(scratch, 'b/f'), after);
    const diff = spawnSync('git', ['diff', '--no-index', '--no-prefix', 'a/f', 'b/f'], { cwd: scratch, encoding: 'utf8' }).stdout;
    writeFileSync(patch, diff.replaceAll('a/f', 'a/' + path).replaceAll('b/f', 'b/' + path));
    return patch;
  };

  // Two agents edit different parts of one file in the clean folder.
  const first = lines.replace('one', 'ONE');
  clean.write(text, first.replace('nine', 'NINE'));
  // Somebody in the old folder has a draft on the first line and one elsewhere.
  old.write(text, lines.replace('one', 'draft'));
  let result = land(clean, '--patch-file', own(text, lines, first));
  assert.equal(result.status, 0, result.stderr);
  assert.equal(landed(text), first, 'only the named hunk lands');
  assert.equal(clean.read(text), first.replace('nine', 'NINE'), 'the other edit stays');
  // The old folder followed and kept the conflicting draft.
  assert.equal(old.git('rev-parse', 'HEAD'), tip());
  assert.equal(old.read(text), lines.replace('one', 'draft'));
  assert.match(result.stderr, /1 file\(s\) keep an unlanded edit that conflicts/);

  // The held draft cannot undo the landed line until its author merges both.
  result = land(old, '--', text);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /would undo a landed change[\s\S]*--merged packages\/protocol\/notes\.txt/);
  assert.equal(landed(text), first);

  // The second agent lands the rest of the file.
  result = land(clean, '--', text);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(landed(text), first.replace('nine', 'NINE'));

  // A reader of an unlanded export is stopped, and lands together with it.
  clean.write(value, 'export const value = 1;\nexport const helper = 2;\n');
  clean.write(reader, "import { helper } from './value.js';\nexport const read = () => helper;\n");
  const before = tip();
  result = land(clean, '--', reader);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /helper/);
  assert.equal(tip(), before);
  result = land(clean, '--', reader, value);
  assert.equal(result.status, 0, result.stderr);

  // The old folder can land over a commit it has not seen.
  old.write(text, first.replace('nine', 'NINE').replace('one', 'draft').replace('ONE', 'ONE draft'));
  clean.write(value, 'export const value = 3;\nexport const helper = 2;\n');
  clean.git('config', '--unset-all', 'happier.peerCheckout');
  assert.equal(land(clean, '--', value).status, 0);
  result = land(old, '--merged', text, '--', text);
  assert.equal(result.status, 0, result.stderr);
  assert.match(landed(text), /^ONE draft\n[\s\S]*NINE\n$/);
  assert.equal(landed(value), 'export const value = 3;\nexport const helper = 2;\n');
  assert.deepEqual(readdirSync(join(old.at, '.git/p03-checkout-holds')), []);
});
