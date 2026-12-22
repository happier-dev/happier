// @happier-test-preparation source-condition
import assert from 'node:assert/strict';
import childProcess, { execFileSync, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, watch, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { renderIndexedBundledDeclaration } from '../../apps/cli/src/plugins/projection/registry/builtIn/declarationAssetFormat.mjs';
import { finalizeFrozenCommit } from './commitGate.mjs';
import { checkRollingGeneratedFreshness, publicationRenderScope } from './commitTreeEntryLoads.mjs';
import { withCommittedCommitGate } from './commitGateBootstrap.mjs';
import { acquireCommitPreparation, commitGateLockPath, withCommitLock, withCommitPreparation } from './commitWriterLock.mjs';

const gate = fileURLToPath(new URL('./commitGate.mjs', import.meta.url));
const privateIndex = fileURLToPath(new URL('../git/commitFromPrivateIndex.mjs', import.meta.url));
const lockModule = new URL('./commitWriterLock.mjs', import.meta.url);
const wrapper = fileURLToPath(new URL('../../.project/scripts/p03/cw-head/commit-partial.sh', import.meta.url));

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

for (const outcome of ['passes', 'renderer removes a row', 'authored syntax fails', 'generated syntax fails', 'generator fails', 'publishing is interrupted', 'unrelated parent change', 'renderer input change', 'known origin advance overlaps local edits']) {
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
      assert.equal(readFileSync(join(repo, supplied), 'utf8'), current);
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
    if (outcome === 'known origin advance overlaps local edits') {
      git('symbolic-ref', 'HEAD', ref);
      git('read-tree', base);
      const origin = join(repo, 'origin.git');
      git('init', '--bare', '-q', origin);
      git('remote', 'add', 'origin', origin);
      const copy = commit('shared.txt', 'new upstream bytes\n');
      // A different writer moves the advertised branch without updating our tracking ref.
      git('push', '-q', 'origin', ref);
      git('push', '-q', origin, copy + ':' + ref);
      const upstream = git('-c', 'user.name=External', '-c', 'user.email=external@example.invalid', '--git-dir', origin, 'commit-tree', copy + '^{tree}', '-p', copy, '-m', 'external');
      git('--git-dir', origin, 'update-ref', ref, upstream, copy);
      assert.equal(git('rev-parse', 'refs/remotes/origin/v0.3'), base);
      git('read-tree', base);
      writeFileSync(join(repo, 'shared.txt'), 'unfinished edit\n');
      const log = t.mock.method(console, 'error');
      const renders = () => log.mock.calls.filter(({ arguments: [line] }) =>
        String(line).includes('"segment":"runtime-generated"')).length;
      const publication = {};
      t.after(() => publication.releasePreparation?.());
      const blocked = await finalizeFrozenCommit({ repo, candidate, ref, publication });
      assert.equal(publication.releasePreparation, undefined, 'a confirmed conflict must not occupy a render seat');
      assert.equal(blocked.gate?.reason?.code, 'origin_fast_forward_failed');
      assert.match(blocked.gate.reason.message, /shared\.txt/);
      assert.equal(git('rev-parse', ref), base);
      assert.equal(git('rev-parse', 'refs/remotes/origin/v0.3'), base);
      assert.throws(() => git('cat-file', '-e', upstream));
      assert.equal(git('write-tree'), git('rev-parse', base + '^{tree}'));
      assert.equal(readFileSync(join(repo, 'shared.txt'), 'utf8'), 'unfinished edit\n');
      assert.equal(renders(), 0, 'known checkout conflict should precede generation');

      writeFileSync(join(repo, 'shared.txt'), 'original\n');
      const recovered = await finalizeFrozenCommit({ repo, candidate, ref, publication });
      assert.ok(recovered.commit, JSON.stringify(recovered));
      assert.equal(git('rev-parse', 'HEAD^'), upstream);
      assert.equal(git('--git-dir', origin, 'rev-parse', ref), recovered.commit);
      assert.equal(git('show', 'HEAD:' + approval), 'export const autoApprovedNames = [];');
      assert.equal(renders(), 1);
      return;
    }
    const interrupted = outcome === 'publishing is interrupted';
    const publish = () => finalizeFrozenCommit({ repo, candidate, ref }, interrupted
      ? () => { throw new Error('fixture publication interrupted'); }
      : undefined);
    if (outcome === 'authored syntax fails' || outcome === 'generated syntax fails') {
      const result = await publish();
      assert.equal(result.gate?.check, 'syntax');
      assert.equal(existsSync(commitGateLockPath(repo) + '.prepare'), outcome === 'generated syntax fails',
        'only syntax errors introduced by generation should consume preparation admission');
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

test('rolling generated isolates a refused workflow generator from a successful SDK author', async t => {
  allowFixtureCapture(t);
  const projection = 'packages/plugin-sdk/API.md';
  const source = 'packages/plugin-sdk/src/example.ts';
  const starter = 'apps/website/scripts/generate-workflow-starters.mjs';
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
      import { copyFileSync } from 'node:fs';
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
  const post = entry => posts.push(entry);
  assert.equal(await rollingGenerated(repo, { post }), 0);
  const workflow = commit(starter, "throw new Error('fixture workflow failed');", 'fix: starters\n\nLane: WORKFLOW-AUTHOR');
  commit(source, 'export type Example = true;');
  const api = git('commit-tree', git('write-tree'), '-p', workflow, '-m', 'fix: SDK input\n\nLane: SDK-AUTHOR');
  git('update-ref', 'HEAD', api, base);
  assert.equal(await rollingGenerated(repo, { post }), 75);
  assert.equal(git('show', 'HEAD:' + projection), 'export type Example = true;');
  assert.equal(posts.length, 1);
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

for (const change of ['add', 'delete', 'refresh']) {
  test('Protocol source ' + change + ' repeats the export check only after dependency replacement', async t => {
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
    const { publishDependencyRefreshMarker } = await import('../../apps/stack/scripts/utils/proc/dependency_refresh.mjs');
    await publishDependencyRefreshMarker({ installDir: repo, identity: 'original' });
    git('branch', '-m', 'v0.3');
    if (change === 'delete') git('update-index', '--force-remove', '--', path);
    const candidate = change !== 'delete' ? commit(path, 'export const added = 1;')
      : git('commit-tree', git('write-tree'), '-p', base, '-m', 'fix: remove Protocol module\n\nLane: FIXTURE');
    git('read-tree', base);
    const winner = commit('elsewhere.md', 'unrelated source publication');
    let turns = 0;
    const result = await finalizeFrozenCommit({ repo, candidate }, undefined, async (_, publish) => {
      if (++turns === 1) {
        git('update-ref', 'HEAD', winner, base);
        if (change === 'refresh') await publishDependencyRefreshMarker({ installDir: repo, identity: 'replaced' });
      }
      return await publish();
    });
    assert.ok(result.commit, JSON.stringify(result));
    assert.equal(turns, change === 'refresh' ? 2 : 1);
    assert.equal(git('rev-parse', 'HEAD^'), winner);
    assert.equal(git('diff', '--name-status', 'HEAD^', 'HEAD'), (change !== 'delete' ? 'A' : 'D') + '\t' + path);
  });
}

for (const parentMove of ['unread CLI source', 'new importer', 'incomplete observation', 'parent movement before obsolete checks', 'parent movement during a dry run']) {
  test('a byte-identical bundled render replays across ' + parentMove, async t => {
    allowFixtureCapture(t);
    const shared = 'packages/plugin-sdk/src/sharedReplay.mjs';
    const design = 'packages/plugins/design/src/manifest.mjs';
    const peer = 'packages/plugins/peer/src/manifest.mjs';
    const cli = 'apps/cli/src/unrelated/commands.mjs';
    const output = 'apps/ui/sources/agents/registry/generatedBundledPluginEntries.ts';
    const bytes = 'export const entries = "baseline";\n';
    const changed = 'export const entries = "baseline new parent reader";\n';
    const plugin = value => `import { shared } from '../../../plugin-sdk/src/sharedReplay.mjs';\nexport const ${value} = shared > 0 ? 'baseline' : 'different';`;
    const dry = parentMove === 'parent movement during a dry run';
    const movesDuringRender = dry || parentMove === 'parent movement before obsolete checks';
    const incomplete = movesDuringRender || parentMove === 'incomplete observation';
    const { repo, git, base, commit } = fixture(t, {
      'apps/cli/package.json': '{"name":"@fixture/cli"}',
      'apps/ui/package.json': '{"name":"@fixture/ui"}',
      'packages/plugins/design/package.json': '{"name":"@happier-dev/plugins-design"}',
      'packages/plugins/peer/package.json': '{"name":"@happier-dev/plugins-peer"}',
      'packages/cli-common/package.json': '{"name":"@happier-dev/cli-common"}',
      'packages/cli-common/registerSourceRuntime.mjs': 'export {};',
      'packages/protocol/package.json': '{"name":"@happier-dev/protocol"}',
      'packages/protocol/scripts/generate-embedded-feature-policies.mjs': 'export function writeEmbeddedFeaturePolicies() {}',
      'packages/plugin-sdk/package.json': '{"name":"@happier-dev/plugin-sdk"}',
      [shared]: 'export const shared = 1;',
      [design]: plugin('design'),
      [peer]: plugin('peer'),
      [cli]: 'export const cli = "new parent reader";',
      [output]: bytes,
      'apps/cli/scripts/build-owned/generateBundledPluginEntries.ts': `
        import { writeFileSync } from 'node:fs';
        import { design } from '../../../../packages/plugins/design/src/manifest.mjs';
        import { peer } from '../../../../packages/plugins/peer/src/manifest.mjs';
        ${incomplete ? "import { shared } from '../../../../packages/plugin-sdk/src/sharedReplay.mjs';" : ''}
        const rendered = design === peer ${incomplete ? '&& shared > 0' : ''} ? peer : design + ' ' + peer;
        writeFileSync(${JSON.stringify(output)}, 'export const entries = ' + JSON.stringify(rendered) + ';\\n');
      `,
    });
    const candidate = commit(shared, 'export const shared = 2;');
    git('read-tree', base);
    const parent = parentMove === 'new importer'
      ? commit(peer, `import { cli } from '../../../../apps/cli/src/unrelated/commands.mjs';\nexport const peer = cli;`)
      : commit(cli, 'export const cli = "parent change";');
    const ref = 'refs/heads/v0.3';
    git('update-ref', ref, base);
    let moved = false;
    const log = t.mock.method(console, 'error', line => {
      if (!moved && movesDuringRender && String(line).includes('"segment":"runtime-generated"')) {
        git('update-ref', ref, parent, base);
        moved = true;
      }
    });
    const result = await finalizeFrozenCommit({ repo, candidate, ref, dry }, undefined,
      (options, run) => withCommitLock(options, grant => {
        if (!moved && !movesDuringRender) {
          git('update-ref', ref, parent, base);
          moved = true;
        }
        return run(grant);
      }));
    assert.ok(result.commit, JSON.stringify(result));
    assert.equal(git('rev-parse', result.commit + '^'), dry ? base : parent);
    assert.equal(git('rev-parse', ref), dry ? parent : result.commit);
    assert.equal(git('show', result.commit + ':' + output), (parentMove === 'new importer' ? changed : bytes).trimEnd());
    if (dry) return;
    assert.deepEqual(git('diff', '--name-only', parent, result.commit).split('\n'), parentMove === 'new importer'
      ? [output, shared] : [shared]);
    const segments = log.mock.calls.map(({ arguments: [line] }) => String(line)).filter(line => line.includes('\t{'))
      .map(line => JSON.parse(line.split('\t')[1]));
    assert.equal(segments.some(({ segment }) => segment === 'lock-replayed'), parentMove === 'unread CLI source',
      'only complete unchanged writer observations can replay under the ref lock');
    if (movesDuringRender) assert.ok(!segments.some(({ head, check }) => head === base && check === 'local import closure'),
      'a newer parent was already visible before the old candidate import check');
  });
}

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

for (const outcome of ['unrelated writers', 'repaired spec', 'missing file']) {
  test('a repeated SDK spec refusal with ' + outcome, async t => {
    const repaired = outcome === 'repaired spec';
    allowFixtureCapture(t);
    const producer = 'packages/plugin-sdk/src/machineSetup.ts';
    const spec = 'packages/plugin-sdk/src/actions/index.public.ts';
    const parser = new URL('../../packages/plugin-sdk/scripts/publicationSpecExports.mjs', import.meta.url);
    const { repo, git, base, commit } = fixture(t, {
      [producer]: 'export const original = 1;',
      [spec]: "export { x } from 'foreign-package';",
      'apps/ui/sources/text/bundledPluginTranslationKeys.generated.ts': 'export {};',
      'apps/cli/scripts/build-owned/generateBundledPluginEntries.ts': 'export {};',
      'packages/plugins/example/src/other.ts': 'export const value = 1;',
      'packages/plugin-sdk/package.json': '{"name":"@happier-dev/plugin-sdk"}',
      'packages/plugin-sdk/src/index.browser.ts': 'export {};',
      'packages/plugin-sdk/scripts/apiSurfaceCli.mjs': `
        import { readFileSync } from 'node:fs';
        import { readPublicationSpecExports } from ${JSON.stringify(parser.href)};
        export async function projectTrackedBrowserSource() {
          if (${outcome === 'missing file'}) readFileSync('missing-spec.ts');
          const contents = readFileSync(new URL('../src/actions/index.public.ts', import.meta.url), 'utf8');
          await readPublicationSpecExports({ contents, sourceModule: 'src/actions/index.public.ts' }, {});
          return 'export {};';
        }
      `,
    });
    const ref = 'refs/heads/v0.3';
    git('update-ref', ref, base);
    const candidate = commit(producer, 'export const changed = 1;');
    const { result, turns, parent } = await publishAcrossTwoWriters({ repo, git, base, candidate, commit, ref },
      repaired ? [spec, 'export {};'] : ['packages/plugins/example/src/other.ts', 'export const value = 2;']);
    if (repaired) {
      assert.ok(result.commit, JSON.stringify(result));
      assert.equal(git('rev-parse', ref + '^'), parent);
    } else {
      assert.equal(turns, outcome === 'missing file' ? 3 : 2);
      assert.match(result.gate.findings.join(' '), outcome === 'missing file' ? /ENOENT/u : /foreign-package/u);
      assert.equal(git('rev-parse', ref), parent);
    }
  });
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
      }
      if (fail) throw new Error('fixture catalog generator failed');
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

  const nextInput = (value, lane = 'FIXTURE') => {
    const parent = git('rev-parse', 'HEAD');
    git('read-tree', parent);
    commit(keyboard, `export default "${value}";\n`);
    return git('commit-tree', git('write-tree'), '-p', parent, '-m', 'fix: concurrent keyboard input\n\nLane: ' + lane);
  };
  const beforeRace = nextInput('before race');
  git('update-ref', 'HEAD', beforeRace, followup);
  const winner = nextInput('after race');
  assert.equal(await rollingGenerated(repo, { env: { ...process.env, ROLLING_FIXTURE_REPO: repo,
    ROLLING_FIXTURE_PARENT: beforeRace, ROLLING_FIXTURE_NEXT: winner } }), 0);
  assert.equal(git('rev-parse', 'HEAD^'), winner);
  assert.equal(git('show', `HEAD:${catalog}`), 'export default "after race";');
  const beforeDiskRefusal = git('rev-parse', 'HEAD');
  assert.equal(git('ls-remote', 'origin', 'refs/heads/v0.3').split('\t')[0], beforeDiskRefusal);

  const blocked = nextInput('low disk');
  git('update-ref', 'HEAD', blocked, beforeDiskRefusal);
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
          t.mock.timers.tick(60_000);
        });
      },
    }), 0, diskLogs.join('\n'));
  } finally {
    t.mock.timers.reset();
  }
  assert.deepEqual(diskPosts, []);
  const lastGood = git('rev-parse', 'HEAD');
  assert.equal(git('rev-parse', 'HEAD^'), newest);
  assert.equal(git('show', `HEAD:${catalog}`), 'export default "disk recovered";');
  assert.match(readFileSync(join(state, 'verdicts.log'), 'utf8'), new RegExp(`ROLLING-GENERATED-NOT-RUN head=${blocked}.*COMMIT_GATE_DISK_LOW`, 'u'));
  assert.doesNotMatch(readFileSync(join(state, 'verdicts.log'), 'utf8'), /ROLLING-GENERATED-RED/u);

  assert.equal(await rollingGenerated(repo), 0);
  const earlierInput = nextInput('another input', 'EARLIER');
  git('update-ref', 'HEAD', earlierInput, lastGood);
  const failedInput = nextInput('generator failure');
  git('update-ref', 'HEAD', failedInput, earlierInput);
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
  assert.equal(git('ls-remote', 'origin', 'refs/heads/v0.3').split('\t')[0], lastGood);
  assert.equal(posts.length, 1);
  assert.match(posts[0], /→ P03 ORCH — URGENT — Rolling generated outputs RED/u);
  assert.match(posts[0], /fixture catalog generator failed/u);
  const nextFailedInput = nextInput('still failing');
  git('update-ref', 'HEAD', nextFailedInput, failedInput);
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

test('publication times a plugin render that writes no files and skips timing for unrelated source', async t => {
  allowFixtureCapture(t);
  const input = 'packages/plugins/design/src/manifest.ts';
  const marker = join(mkdtempSync(join(tmpdir(), 'happier-render-timing-')), 'runs');
  t.after(() => rmSync(dirname(marker), { recursive: true, force: true }));
  const { repo, git, base, commit } = fixture(t, {
    [input]: 'export const title = "Design";',
    'apps/cli/package.json': '{"name":"@fixture/cli"}',
    'packages/plugins/design/package.json': '{"name":"@happier-dev/plugins-design"}',
    'apps/ui/sources/agents/registry/generatedBundledPluginEntries.ts': 'export const title = "Design";',
    'apps/cli/scripts/build-owned/generateBundledPluginEntries.ts': `
      import { appendFileSync } from 'node:fs';
      appendFileSync(${JSON.stringify(marker)}, 'render\\n');
    `,
    'packages/cli-common/package.json': '{"name":"@happier-dev/cli-common"}',
    'packages/cli-common/registerSourceRuntime.mjs': 'export {};',
    'packages/protocol/scripts/generate-embedded-feature-policies.mjs': 'export function writeEmbeddedFeaturePolicies() {}',
  });
  const ref = 'refs/heads/v0.3';
  git('update-ref', ref, base);
  const log = t.mock.method(console, 'error');
  const unrelated = commit('shared.txt', 'unrelated');
  const first = await finalizeFrozenCommit({ repo, candidate: unrelated, ref });
  assert.ok(first.commit, JSON.stringify(first));
  git('read-tree', base);
  const candidate = commit(input, 'export const title = "Design";\n');
  const result = await finalizeFrozenCommit({ repo, candidate, ref });
  assert.ok(result.commit, JSON.stringify(result));
  assert.equal(git('diff', '--name-only', first.commit, result.commit), input);
  assert.equal(readFileSync(marker, 'utf8'), 'render\n');
  const renders = log.mock.calls.map(({ arguments: [line] }) => String(line))
    .filter(line => line.includes('"segment":"runtime-generated"'))
    .map(line => JSON.parse(line.slice(line.indexOf('\t') + 1)));
  assert.deepEqual(renders.map(row => row.candidate), [candidate]);
  assert.equal(renders[0].entryCount, 0);
  const { elapsedMs, bundledMs, inlineMs, registeredMs, protocolReused } = renders[0];
  assert.ok(bundledMs >= 0 && inlineMs >= 0 && registeredMs >= 0);
  assert.equal(bundledMs + inlineMs + registeredMs, elapsedMs);
  assert.equal(protocolReused, false);
});

test('a scoped packet keeps its ordinary render seat through a stale tooling reload', async t => {
  const { repo, git, base, commit } = fixture(t, {
    'packages/plugins/design/package.json': '{"name":"@happier-dev/plugins-design"}',
    'apps/cli/scripts/build-owned/generateBundledPluginEntries.ts': 'export {};',
  });
  const candidate = commit('packages/plugins/design/src/view.ts', 'export {};');
  git('update-ref', ref, base);
  const publication = {};
  t.after(() => publication.releasePreparation?.());
  const seats = () => readdirSync(commitGateLockPath(repo) + '.prepare').filter(name => name.startsWith('active-'));
  let original;
  for (let attempt = 0; attempt < 2; attempt++) {
    const result = await finalizeFrozenCommit({ repo, candidate, ref, publication, verifyTooling: () => {
      original ??= seats()[0];
      return false;
    } });
    assert.equal(result.gate.reason.code, 'stale_publication_tooling');
    assert.ok(original && !original.endsWith('-0'));
    assert.deepEqual(seats(), [original], 'a reload must not send the admitted packet to the FIFO tail');
  }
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

for (const scenario of ['source only', 'shared dependency', 'new workspace importer', 'new workspace importer after deletion', 'stale copies', 'reuse bundle', 'rerender bundle', 'membership changed',
  'same viewer input', 'changed viewer input', 'expanded viewer input', 'refused viewer input', 'verified manifest', 'conflicting manifest', 'changed decoder',
  'unrelated CLI source', 'unrelated Stack source', 'reload unrelated Stack source', 'reload imported CLI source',
  'reload publication gate source',
  'unrelated fixture source', 'read fixture source', 'reload workspace planner', 'packaging-only source', 'also imported tooling source',
  'reload packaging only', 'reload packaging with eager import', 'reload packaging with lockfile',
  'reload packaging with manifest', 'reload packaging with plugin input',
  'unrelated plugin source', 'packet-imported plugin source', 'unselected reader of CLI source',
  'unrelated SDK declaration source', 'packet-imported SDK declaration source',
  'unrelated database source', 'packet-imported database source',
  'unrelated publication launcher source', 'packet-imported publication launcher source',
  'lazy CLI source', 'plugin reads lazy CLI source', 'eager and lazy CLI source', 'imported CLI source', 'packet-imported CLI source']) {
  test('a source packet must publish or name an outdated product declaration and plugin entry (' + scenario + ')', async t => {
    const staleCopy = scenario === 'stale copies';
    const viewerReplay = scenario.endsWith('viewer input');
    const changedViewer = scenario === 'changed viewer input';
    const expandedViewer = scenario === 'expanded viewer input';
    const refusedViewer = scenario === 'refused viewer input';
    const conflictingManifest = scenario === 'conflicting manifest';
    const suppliedManifest = scenario === 'verified manifest' || scenario === 'changed decoder' || conflictingManifest;
    const appSourceReplay = scenario.endsWith(' source');
    const pluginReplay = scenario.endsWith(' plugin source');
    const sdkReplay = scenario.endsWith(' SDK declaration source');
    const databaseReplay = scenario.endsWith(' database source');
    const launcherReplay = scenario.endsWith(' publication launcher source');
    const packetImportsSource = scenario.startsWith('packet-imported ');
    const packagingReload = scenario.startsWith('reload packaging ');
    const eagerPackagingImport = scenario === 'reload packaging with eager import';
    const committedReload = packagingReload || scenario === 'reload workspace planner';
    const alsoImported = scenario === 'also imported tooling source' || eagerPackagingImport;
    const packaging = scenario === 'packaging-only source' || alsoImported || packagingReload;
    const eagerCommand = scenario === 'eager and lazy CLI source';
    const lazyCommand = scenario.endsWith('lazy CLI source');
    const fixtureReplay = scenario.endsWith(' fixture source');
    const readFixture = scenario === 'read fixture source';
    const reload = scenario.startsWith('reload ');
    const importedCliSource = scenario.endsWith('imported CLI source') || packetImportsSource || alsoImported || eagerCommand || readFixture;
    const newImporter = scenario.startsWith('new workspace importer');
    const retry = newImporter || suppliedManifest || viewerReplay || appSourceReplay || reload
      || scenario === 'reuse bundle' || scenario === 'rerender bundle' || scenario === 'membership changed';
    allowFixtureCapture(t);
    const shared = scenario === 'shared dependency';
    const input = shared || newImporter ? 'packages/protocol/src/shared.ts' : 'packages/plugins/design/src/manifest.ts';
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
    const unrelatedCli = 'apps/cli/src/unrelated/command.mjs';
    const unrelatedStack = 'apps/stack/scripts/utils/dev_targets/remote_dependency_bootstrap.mjs';
    const fixturePath = 'packages/tests/src/testkit/liveQa/fixtures/example/plugin-package.json';
    const compiler = 'scripts/workspaces/commitPackageTypecheck.mjs';
    const workspaceBuilder = 'scripts/workspaces/ensureWorkspacePackagesBuilt.mjs';
    const importedCli = 'apps/cli/src/unrelated/generatorInput.mjs';
    const packetInput = sdkReplay ? 'packages/plugin-sdk/src/actions/dtos/example.generated.ts'
      : launcherReplay ? 'scripts/git/commitFromPrivateIndex.mjs'
      : databaseReplay ? 'packages/databases/src/connection/postgresql.mjs'
      : pluginReplay ? 'packages/plugins/other/src/provider.mjs' : 'apps/cli/src/unrelated/packetInput.mjs';
    const renderLog = join(mkdtempSync(join(tmpdir(), 'happier-bundle-replay-')), 'runs');
    t.after(() => rmSync(dirname(renderLog), { recursive: true, force: true }));
    const source = title => 'export const title = ' + JSON.stringify(title) + ';';
    const [, , , schemaOutputs] = standaloneProductFixtures.find(([family]) => family === 'server schema');
    const [, viewerWriter, , viewerOutputs] = standaloneProductFixtures.find(([family]) => family === 'artifact viewers');
    const entrySource = title => 'export const bundledTitle = ' + JSON.stringify(title) + ';';
    const files = {
      [input]: source('before'),
      ...(newImporter && {
        'packages/protocol/src/unused.ts': 'export {};',
        'pnpm-workspace.yaml': 'packages:\n  - apps/*\n  - packages/*\n  - packages/plugins/other\n',
        'packages/plugins/other/package.json': '{"name":"@happier-dev/plugins-other"}',
        'packages/plugins/other/src/manifest.ts': 'export {};',
      }),
      ...((shared || newImporter) && { 'packages/plugins/design/src/manifest.ts': 'export { title } from "../../../protocol/src/shared.ts";' }),
      [schema]: 'original',
      [pluginMetadata]: scenario === 'plugin reads lazy CLI source'
        ? 'import "../../../../apps/cli/src/cli/commandDescriptors.ts"; export const label = "initial";'
        : 'export const label = "initial";',
      [unrelatedCli]: 'export const unrelated = 0;',
      ...((scenario === 'unselected reader of CLI source' || scenario === 'rerender bundle') && {
        'packages/plugins/other/package.json': '{"name":"@happier-dev/plugins-other"}',
        'packages/plugins/other/src/manifest.ts': 'export * from "../../../../' + unrelatedCli + '";',
      }),
      ...(lazyCommand && {
        'apps/cli/src/cli/commandDescriptors.ts': `
          import './firstClassSessionCommands.ts';
          const lazyCommandHandler = load => async () => (await load()).run();
          export const handler = lazyCommandHandler(async () => import('./handler.mjs'));
          ${eagerCommand ? 'export { suffix } from "./handler.mjs";' : 'export const suffix = "";'}
        `,
        'apps/cli/src/cli/firstClassSessionCommands.ts': `
          export function delegateToCompiledActionCliCommand() {
            return async () => (await import('./handler.mjs')).run();
          }
        `,
        'apps/cli/src/cli/handler.mjs': 'export { suffix } from "../unrelated/generatorInput.mjs"; export function run() {}',
      }),
      [unrelatedStack]: 'export const unrelated = 0;',
      ...(scenario === 'reload publication gate source' && {
        'scripts/workspaces/commitGate.mjs': 'export const previous = true;',
        'scripts/workspaces/commitPublication.integration.test.mjs': 'export const original = true;',
      }),
      ...(packaging && {
        [compiler]: 'export const suffix = "";',
        [workspaceBuilder]: 'export { suffix } from "./commitPackageTypecheck.mjs";',
        'apps/cli/scripts/build-owned/bundledPlugins/runtimeWorkspaces.mjs': `
          export async function prepareCanonicalRuntimeWorkspacePackages() {
            return await import("../../../../../${workspaceBuilder}");
          }
          ${eagerPackagingImport ? 'export { suffix } from "../../../../../' + workspaceBuilder + '";' : ''}
        `,
      }),
      [importedCli]: 'export const suffix = "";',
      ...(sdkReplay && { 'packages/plugin-sdk/package.json': '{"name":"@happier-dev/plugin-sdk"}',
        'packages/plugin-sdk/API.md': 'previous census' }),
      [packetInput]: sdkReplay && !packetImportsSource ? 'export type Result = string;' : 'export const suffix = "";',
      ...(pluginReplay && { 'packages/plugins/other/package.json': '{"name":"@happier-dev/plugins-other"}' }),
      'apps/server/scripts/schemaSync.ts': 'export {};',

      ...(viewerReplay && {
        [viewerWriter]: `
          import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
          appendFileSync(${JSON.stringify(renderLog + '.viewer')}, 'render\\n');
          if (${refusedViewer}) throw new Error('viewer writer refused');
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
      'apps/cli/package.json': JSON.stringify({ name: '@fixture/cli',
        ...(databaseReplay && { dependencies: { '@fixture/databases': '*' } }),
        ...(fixtureReplay && { devDependencies: { '@fixture/tests': '*' } }) }),
      ...(databaseReplay && { 'packages/databases/package.json': '{"name":"@fixture/databases"}' }),
      ...(fixtureReplay && { 'packages/tests/package.json': '{"name":"@fixture/tests"}', [fixturePath]: '""' }),
      'apps/ui/package.json': '{"name":"@fixture/ui"}',
      'packages/plugins/design/package.json': '{"name":"@happier-dev/plugins-design"}',
      ...(scenario === 'reload packaging with lockfile' && { 'pnpm-lock.yaml': "lockfileVersion: '9.0'\n" }),
      'packages/cli-common/package.json': '{"name":"@happier-dev/cli-common"}',
      'packages/cli-common/registerSourceRuntime.mjs': 'export {};',
      'packages/protocol/package.json': '{"name":"@happier-dev/protocol"}',
      'packages/protocol/scripts/generate-embedded-feature-policies.mjs': 'export function writeEmbeddedFeaturePolicies() {}',
      'apps/cli/scripts/build-owned/generateBundledPluginEntries.ts': `
        import { appendFileSync, writeFileSync } from 'node:fs';
        import { pathToFileURL } from 'node:url';
        ${packaging && !eagerPackagingImport ? 'import "./bundledPlugins/runtimeWorkspaces.mjs";' : ''}
        ${readFixture ? `import { readFileSync } from 'node:fs'; const suffix = JSON.parse(readFileSync(${JSON.stringify(fixturePath)}, 'utf8'));` : ''}
        import { suffix as ${readFixture ? 'unusedSuffix' : 'suffix'} } from '${eagerPackagingImport ? './bundledPlugins/runtimeWorkspaces.mjs'
          : alsoImported ? '../../../../' + workspaceBuilder
          : lazyCommand ? '../../src/cli/commandDescriptors.ts' : '../../src/unrelated/generatorInput.mjs'}';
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
        const { title: sourceTitle, packetSuffix = '' } = await import(pathToFileURL(${JSON.stringify(newImporter ? 'packages/plugins/design/src/manifest.ts' : input)}).href);
        const title = (${changedViewer} && label !== 'initial' ? sourceTitle + label : sourceTitle) + suffix + packetSuffix;
        writeFileSync(${JSON.stringify(asset)}, renderIndexedBundledDeclaration({
          summary: { v: 1, manifest: { title }, inputHintsByActionId: {},
            declarationDigest: title, canonicalDeclarationDigest: title },
          inputSchema: { valuesByActionId: {} }, resultSchema: { valuesByActionId: {} },
        }));
        writeFileSync(${JSON.stringify(entry)}, 'export const bundledTitle = ' + JSON.stringify((label === 'initial' ? sourceTitle : sourceTitle + label) + suffix + packetSuffix) + ';');
      `,
    };
    const { repo, git, base, commit } = committedReload
      ? committedToolingFixture(t, { ...files, [viewerWriter]: null }) : fixture(t, files);
    if (committedReload) symlinkSync(new URL('../../node_modules', import.meta.url), join(repo, 'node_modules'), 'junction');
    const ref = 'refs/heads/v0.3';
    git('update-ref', ref, base);
    if (shared) {
      git('symbolic-ref', 'HEAD', ref);
      const { rollingGenerated } = await import('./commitPackageTypecheck.mjs');
      assert.equal(await rollingGenerated(repo), 0);
    }
    const contribution = packetImportsSource
      ? 'export { suffix as packetSuffix } from "../../../../' + packetInput + '";\n' + source('after')
      : source('after');
    if (scenario === 'new workspace importer after deletion') git('update-index', '--force-remove', 'packages/protocol/src/unused.ts');
    let candidate = commit(input, contribution);
    // A single plugin and its own manifest use scoped admission. Move a
    // second plugin in the packet to exercise the full replay reservation.
    if (scenario === 'rerender bundle') commit('packages/plugins/other/src/manifest.ts', source('second'));
    if (suppliedManifest || scenario === 'rerender bundle') candidate = commit(asset, encoded('after'));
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
      if (newImporter) parent = commit('pnpm-workspace.yaml', 'packages:\n  - apps/*\n  - packages/*\n  - packages/plugins/*\n');
      else if (scenario === 'verified manifest') parent = commit('shared.txt', 'unrelated parent change');
      else if (conflictingManifest) {
        commit(importedCli, 'export const suffix = " latest";');
        parent = commit(asset, encoded('before latest'));
        git('update-ref', ref, parent, base);
      }
      else if (scenario === 'changed decoder') {
        const decoder = git('show', base + ':' + codec).replace('function decodeIndexedBundledDeclarationManifest(bytes) {',
          'function decodeIndexedBundledDeclarationManifest(bytes) { throw new Error("new decoder rejects the asset");');
        parent = commit(codec, decoder);
      } else if (scenario === 'reload publication gate source') {
        commit('scripts/workspaces/commitPublication.integration.test.mjs', 'export const original = false;');
        parent = commit('scripts/workspaces/commitGate.mjs', 'export const previous = false;');
      } else if (committedReload) {
        const planner = 'scripts/workspaces/commitTreeEntryLoads.mjs';
        const diskPolicy = 'apps/stack/scripts/utils/dev_targets/worker_disk_budget.mjs';
        if (packagingReload) {
          const builderChange = commit(workspaceBuilder, 'export const suffix = " latest";');
          parent = commit(diskPolicy, readFileSync(join(repo, diskPolicy), 'utf8') + '\n// changed disk policy\n', builderChange);
          if (scenario === 'reload packaging with lockfile') {
            parent = commit('pnpm-lock.yaml', "lockfileVersion: '9.0'\nsettings:\n  autoInstallPeers: false\n", parent);
          }
          if (scenario === 'reload packaging with manifest') {
            parent = commit('packages/plugins/design/package.json',
              '{"name":"@happier-dev/plugins-design","version":"1.0.1"}', parent);
          }
          if (scenario === 'reload packaging with plugin input') {
            parent = commit(pluginMetadata, 'export const label = " latest";', parent);
          }
        } else {
          parent = commit(planner, readFileSync(join(repo, planner), 'utf8') + '\n// changed workspace planner\n');
        }
      } else if (fixtureReplay) {
        commit(fixturePath + '.txt', 'new source fixture');
        parent = commit(fixturePath, '" latest"');
      } else if (sdkReplay && !packetImportsSource) {
        commit('packages/plugin-sdk/API.md', 'updated census');
        parent = commit(packetInput, 'export type Result = number;');
      } else if (appSourceReplay) {
        const path = packaging ? compiler : packetImportsSource || pluginReplay || databaseReplay || launcherReplay ? packetInput : importedCliSource || lazyCommand ? importedCli
          : scenario === 'unrelated CLI source' || scenario === 'unselected reader of CLI source' ? unrelatedCli : unrelatedStack;
        parent = commit(path, importedCliSource || lazyCommand ? 'export const suffix = " latest";' : 'export const unrelated = 1;');
      } else if (!viewerReplay) parent = commit(schema, 'new parent');
      // The bundle repairs the parent's manifest back to the exact previous
      // bytes. Its presence in the output delta newly selects the viewer.
      if (expandedViewer) commit(asset, encoded('before'));
      if (refusedViewer) parent = commit('shared.txt', 'unrelated parent change');
      else if (viewerReplay || scenario === 'rerender bundle') parent = commit(pluginMetadata, 'export const label = " latest";');
      if (scenario === 'membership changed') parent = commit('packages/plugins/design/package.json',
        '{"name":"@happier-dev/plugins-design","happier":{"pluginScaffold":{"shipping":"reservation_only"}}}');
    }
    const releases = [];
    const anotherParent = refusedViewer ? git('commit-tree', commit('shared.txt', 'another unrelated change') + '^{tree}',
      '-p', parent, '-m', 'another writer') : undefined;
    if (scenario === 'membership changed') {
      const { acquireCommitPreparation, commitGateLockPath } = await import(lockModule);
      writeFileSync(renderLog + '.holders', commitGateLockPath(repo) + '.prepare');
      for (let i = 0; i < 2; i++) releases.push(await acquireCommitPreparation({ repo, render: true }));
      t.after(() => releases.forEach(release => release()));
    }
    const publication = {};
    t.after(() => publication.releasePreparation?.());
    let waitingRender;
    const publish = (finalize, verifyTooling, attemptPublication = publication) => finalize({ repo, candidate, ref,
      publication: attemptPublication, verifyTooling }, undefined, async (options, run) => {
      releases.splice(0).forEach(release => release());
      if (turns++ === 0 && parent && !conflictingManifest) git('update-ref', ref, parent, base);
      else if (turns === 2 && anotherParent) git('update-ref', ref, anotherParent, parent);
      if (turns === 2 && scenario === 'rerender bundle') {
        const { withCommitPreparation } = await import(lockModule);
        const first = Promise.withResolvers();
        waitingRender = withCommitPreparation({ repo, render: true, onWait: () => first.resolve('queued') },
          async () => { first.resolve('started'); return 'finished'; });
        assert.equal(await first.promise, 'queued', 'another full render must not continually displace the retry');
        assert.equal(await withCommitPreparation({ repo, render: false }, async () => 'quick'), 'quick');
      }
      return withCommitLock(options, run);
    });
    let result;
    if (committedReload) {
      let attempts = 0;
      result = await withCommittedCommitGate({ repo, toolingRepo: repo, ref }, (tooling, verifyTooling, attemptPublication) => {
        attempts++;
        return publish(tooling.finalizeFrozenCommit, verifyTooling, attemptPublication);
      });
      assert.equal(attempts, 2, JSON.stringify(result));
    } else {
      if (reload) {
        const first = await publish(finalizeFrozenCommit, head => head === base);
        assert.equal(first.gate?.reason?.code, 'stale_publication_tooling');
      }
      result = await publish(finalizeFrozenCommit, reload ? head => head === parent : undefined);
    }
    if (waitingRender) {
      publication.releasePreparation?.();
      delete publication.releasePreparation;
      assert.equal(await waitingRender, 'finished');
    }
    if (staleCopy) {
      assert.equal(result.gate?.verdict, 'refused', JSON.stringify(result));
      assert.ok(result.gate.findings.some(finding => finding.includes(asset)));
      assert.ok(result.gate.findings.some(finding => finding.includes(entry)));
      assert.equal(git('rev-parse', ref), base);
    } else if (refusedViewer) {
      assert.equal(result.gate?.check, 'runtime generated outputs', JSON.stringify(result));
      assert.equal(git('rev-parse', ref), anotherParent);
      assert.deepEqual(readFileSync(renderLog + '.viewer', 'utf8').trim().split('\n'), ['render', 'render', 'render'],
        'an unclassified process failure must retry even when its diagnostic repeats');
      assert.deepEqual(readFileSync(renderLog, 'utf8').trim().split('\n'), ['render'],
        'retry the failing writer without discarding its unchanged upstream bundle');
    } else if (scenario === 'changed decoder') {
      assert.equal(result.gate?.check, 'bundled plugin declaration assets', JSON.stringify(result));
      assert.match(result.gate.findings.join(' '), /new decoder rejects the asset/u);
      assert.equal(git('rev-parse', ref), parent);
    } else {
      assert.ok(result.commit, JSON.stringify(result));
      if (scenario === 'verified manifest') {
        assert.equal(turns, 1, 'a verified manifest should publish at the first ref lock');
        assert.equal(git('show', result.commit + ':shared.txt'), 'unrelated parent change');
      }
      const manifestTitle = changedViewer || importedCliSource || conflictingManifest ? 'after latest' : 'after';
      assert.equal(git('show', result.commit + ':' + asset), encoded(manifestTitle).trim());
      if (viewerReplay) {
        for (const output of viewerOutputs) assert.equal(git('show', result.commit + ':' + output), entrySource(manifestTitle));
        assert.equal(readFileSync(renderLog + '.viewer', 'utf8').trim().split('\n').length, changedViewer ? 2 : 1);
      }
      assert.equal(git('show', result.commit + ':' + entry), entrySource(
        viewerReplay || importedCliSource || conflictingManifest || scenario === 'rerender bundle'
          || scenario === 'reload packaging with plugin input' ? 'after latest' : 'after'));
      if (shared) {
        const { rollingGenerated } = await import('./commitPackageTypecheck.mjs');
        assert.equal(await rollingGenerated(repo), 0);
        assert.equal(git('rev-parse', ref), result.commit);
        assert.deepEqual(readFileSync(renderLog, 'utf8').trim().split('\n'), ['render'],
          'rolling must not rebuild a runtime bundle already published with shared source');
      }
      if (retry) {
        assert.equal(result.head, parent);
        const runs = readFileSync(renderLog, 'utf8').trim().split('\n');
        assert.equal(runs.length, newImporter || suppliedManifest || scenario === 'reuse bundle' || scenario === 'reload packaging only'
          || (appSourceReplay && !importedCliSource) ? 1 : 2,
          'a parent move only reruns the bundle when it changes an input');
      }
    }
  });
}

for (const mode of ['source only', 'rolling declarations', 'stale copies', 'generated-only repair', 'workspace test', 'workspace helper',
  'catalog and rolling DTO', 'catalog and compiler edit', 'catalog and SDK lock edit',
  'plugin parent', 'plugin and unrelated UI', 'plugin dependency', 'plugin and new SDK writer']) {
  test('an Action source packet publishes its generated DTO and type map or names stale copies (' + mode + ')', async t => {
    allowFixtureCapture(t);
    const input = 'packages/protocol/src/actions/specs/example.ts';
    const dto = 'packages/plugin-sdk/src/actions/dtos/example.generated.ts';
    const catalogReplay = mode.startsWith('catalog and ');
    const rolling = mode === 'rolling declarations' || catalogReplay;
    const approval = 'packages/protocol/src/tools/autoApprovedNames.generated.ts';
    const placement = 'packages/protocol/src/actions/clientRoutedActionIds.generated.ts';
    const helper = 'scripts/workspaces/lock.mjs';
    const testFile = 'scripts/workspaces/lock.test.mjs';
    const plugin = 'packages/plugins/design/src/manifest.ts';
    const pluginParent = mode.startsWith('plugin ');
    const readsPlugin = mode === 'plugin dependency';
    const newWriter = mode === 'plugin and new SDK writer';
    const sdkOutput = 'packages/sdk/src/actions/generated.ts';
    const replay = mode.startsWith('workspace ') || pluginParent || catalogReplay;
    const routingLog = replay && join(mkdtempSync(join(tmpdir(), 'happier-routing-')), 'runs');
    if (replay) t.after(() => rmSync(dirname(routingLog), { recursive: true, force: true }));
    const map = 'packages/plugin-sdk/src/actions/actionTypeMap.generated.ts';
    const source = value => 'export type Example = ' + JSON.stringify(value) + ';';
    const { repo, git, base, commit } = fixture(t, {
      [input]: source(mode === 'generated-only repair' ? 'after' : 'before'),
      ...(rolling && {
        [approval]: 'export const names = ["before"];',
        [placement]: source('before'),
        'packages/plugin-sdk/scripts/projectCatalogMetadata.mjs': `
          import { readFileSync } from 'node:fs';
          import { join } from 'node:path';
          export function projectCatalogMetadata({ repoRoot }) {
            const value = readFileSync(join(repoRoot, ${JSON.stringify(input)}), 'utf8').includes('after') ? 'after' : 'before';
            return { outputs: new Map([
              [join(repoRoot, ${JSON.stringify(approval)}), 'export const names = ' + JSON.stringify([value]) + ';'],
              [join(repoRoot, ${JSON.stringify(placement)}), 'export type Example = ' + JSON.stringify(value) + ';'],
            ]) };
          }
        `,
      }),
      [dto]: source('before'),
      [map]: source('before'),
      'packages/cli-common/package.json': '{"name":"@happier-dev/cli-common"}',
      'packages/cli-common/registerSourceRuntime.mjs': 'export {};',
      'packages/protocol/package.json': JSON.stringify({ name: '@happier-dev/protocol',
        ...(readsPlugin && { dependencies: { '@happier-dev/plugins-design': '0.0.0' } }) }),
      'packages/protocol/scripts/generate-embedded-feature-policies.mjs': 'export function writeEmbeddedFeaturePolicies() {}',
      'packages/plugin-sdk/package.json': '{"name":"@happier-dev/plugin-sdk"}',
      ...(pluginParent && {
        [plugin]: ' /* original */',
        'packages/plugins/design/package.json': '{"name":"@happier-dev/plugins-design"}',
        'apps/cli/scripts/build-owned/generateBundledPluginEntries.ts': 'throw Error("unexpected plugin generation");',
        'apps/ui/sources/text/bundledPluginTranslationKeys.generated.ts': 'export {};',
      }),
      ...(newWriter && { [sdkOutput]: source('before') }),
      ...(catalogReplay && {
        [sdkOutput]: source('before'),
        'scripts/workspaces/workspaceBundleLock.mjs': 'export const suffix = "";',
        'packages/sdk/scripts/generateActions.ts': `
          import { readFileSync, writeFileSync } from 'node:fs';
          import { suffix } from '../../../scripts/workspaces/workspaceBundleLock.mjs';
          writeFileSync('${sdkOutput}', readFileSync('${input}', 'utf8') + suffix);
        `,
      }),
      ...(replay && {
        ...Object.fromEntries(actionFamiliesOutputs.map(path => [path, source('before')])),
        [actionFamiliesWriter]: `
          import { appendFileSync, readFileSync } from 'node:fs';
          import { fileURLToPath } from 'node:url';
          const path = file => fileURLToPath(new URL('../../../' + file, import.meta.url));
          export function renderCatalogOutputs() {
            appendFileSync(${JSON.stringify(routingLog)}, 'render\\n');
            const bytes = readFileSync(path(${JSON.stringify(input)}), 'utf8');
            const plugin = ${readsPlugin} ? readFileSync(path(${JSON.stringify(plugin)}), 'utf8') : '';
            return new Map(${JSON.stringify(actionFamiliesOutputs)}.map(file => [path(file), bytes + plugin]));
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
        const outputs = ${JSON.stringify(rolling ? [dto, map, placement] : [dto, map])}.map(path => resolve('..', '..', path));
        for (const file of outputs) writeFileSync(file, bytes);
        mkdirSync('node_modules/.cache', { recursive: true });
        writeFileSync('node_modules/.cache/happier-action-type-map.json',
          JSON.stringify({ version: 1, outputPath: outputs[1], outputDigests: outputs.map(path => [path, 'fixture']) }));
      `,
    });
    const ref = 'refs/heads/v0.3';
    if (rolling) {
      git('branch', '-m', 'v0.3');
      const origin = join(repo, 'fixture-origin.git');
      git('init', '--bare', '-qb', 'v0.3', origin);
      git('remote', 'add', 'origin', origin);
      git('push', '-q', 'origin', 'HEAD');
    }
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
      if (catalogReplay) {
        if (mode === 'catalog and rolling DTO') parent = commit(dto, source('rolling'));
        if (mode === 'catalog and compiler edit') parent = commit('scripts/workspaces/commitPackageTypecheck.mjs', 'export {};');
        if (mode === 'catalog and SDK lock edit') parent = commit('scripts/workspaces/workspaceBundleLock.mjs', 'export const suffix = " /* updated */";');
      } else if (pluginParent) {
        parent = commit(plugin, ' /* revised */');
        if (mode === 'plugin and unrelated UI') parent = commit('apps/ui/sources/board/BoardTitle.tsx', 'export const title = "Board";');
        if (newWriter) parent = commit('packages/sdk/scripts/generateActions.ts', `
          import { copyFileSync } from 'node:fs';
          copyFileSync('${input}', '${sdkOutput}');
        `);
      } else {
        parent = mode === 'workspace test'
          ? commit(testFile, 'export const sample = 2;')
          : commit(helper, 'export const suffix = " /* updated */";');
      }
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
      if (rolling) {
        assert.equal(git('show', 'HEAD:' + approval), 'export const names = ["after"];');
        if (catalogReplay) {
          const lockChanged = mode === 'catalog and SDK lock edit';
          assert.equal(git('show', result.commit + ':' + dto), source(mode === 'catalog and rolling DTO' ? 'rolling' : 'before'));
          assert.equal(git('show', result.commit + ':' + sdkOutput), source('after') + (lockChanged ? ' /* updated */' : ''));
          assert.equal(readFileSync(routingLog, 'utf8'), 'render\n'.repeat(lockChanged ? 2 : 1));
          return;
        }
        for (const path of [dto, map, placement]) assert.equal(git('show', 'HEAD:' + path), source('before'));
        const { rollingGenerated } = await import('./commitPackageTypecheck.mjs');
        // Observe the real Git boundary. All three declarations belong to one SDK render.
        const exec = childProcess.execFileSync;
        let indexUpdates = 0;
        const trace = t.mock.method(childProcess, 'execFileSync', (command, args, options) => {
          if (command === 'git' && args[0] === 'update-index' &&
            options?.env?.GIT_INDEX_FILE?.includes('happier-rolling-generated-')) indexUpdates++;
          return exec(command, args, options);
        });
        syncBuiltinESMExports();
        t.after(() => { trace.mock.restore(); syncBuiltinESMExports(); });
        assert.equal(await rollingGenerated(repo), 0);
        assert.equal(git('rev-parse', 'HEAD^'), result.commit);
        assert.deepEqual(git('diff', '--name-only', 'HEAD^', 'HEAD').split('\n'), [map, dto, placement]);
        for (const path of [dto, map, placement]) assert.equal(git('show', 'HEAD:' + path), source('after'));
        assert.equal(indexUpdates, 1, 'one private index update per SDK render, not per output');
        return;
      }
      const suffix = mode === 'workspace helper' ? ' /* updated */' : '';
      for (const path of [dto, map]) assert.equal(git('show', result.commit + ':' + path), source('after') + suffix);
      if (replay) {
        const renders = log.mock.calls.filter(({ arguments: [line] }) => String(line).includes('"segment":"runtime-generated"'));
        assert.equal(renders.length, mode === 'workspace test' ? 1 : 2);
        for (const path of actionFamiliesOutputs) {
          assert.equal(git('show', result.commit + ':' + path), source('after') + (readsPlugin ? ' /* revised */' : ''));
        }
        if (newWriter) assert.equal(git('show', result.commit + ':' + sdkOutput), source('after'));
        assert.equal(readFileSync(routingLog, 'utf8'), 'render\n'.repeat(readsPlugin || newWriter ? 2 : 1));
      }
    }
  });
}

for (const change of ['host dependency only', 'unrelated compiler edit', 'same host projection', 'different host bytes', 'host projection added', 'host projection withdrawn', 'SDK support added', 'SDK support removed']) {
  test('Action DTO replay after ' + change, async t => {
    allowFixtureCapture(t);
    const log = join(mkdtempSync(join(tmpdir(), 'happier-product-replay-')), 'runs');
    t.after(() => rmSync(dirname(log), { recursive: true, force: true }));
    const spec = 'packages/protocol/src/actions/specs/example.ts';
    const hostInput = 'packages/tests/src/testkit/example.ts';
    const compiler = 'scripts/workspaces/commitPackageTypecheck.mjs';
    const hostOutput = 'packages/protocol/src/plugins/ui/hostProvidedProtocolModules.generated.ts';
    const support = 'packages/plugin-sdk/src/support.ts';
    const output = 'packages/plugin-sdk/src/actions/actionTypeMap.generated.ts';
    const obsolete = 'packages/plugin-sdk/src/actions/dtos/obsolete.generated.ts';
    const source = value => 'export const value = ' + value + ';';
    const { repo, git, base, commit } = fixture(t, {
      [spec]: source(0),
      [hostInput]: source(change === 'different host bytes' ? 3 : change === 'host projection withdrawn' || change === 'same host projection' ? 1 : 0),
      [compiler]: source(0),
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
        const input = readFileSync(${JSON.stringify(hostInput)}, 'utf8').trim();
        if (input === '${source(1)}' || input === '${source(3)}') {
          writeFileSync(${JSON.stringify(hostOutput)}, input);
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
    if (change === 'unrelated compiler edit') commit(compiler, source(1));
    if (change === 'SDK support removed') git('update-index', '--force-remove', '--', support);
    const changedHost = ['host projection added', 'same host projection', 'different host bytes'].includes(change);
    const parent = commit(hostInput, source(changedHost ? 1 : 2) + '\n');
    let turns = 0;
    const result = await finalizeFrozenCommit({ repo, candidate, ref }, undefined, (_, run) => {
      if (++turns === 1) git('update-ref', ref, parent, base);
      return run();
    });
    assert.ok(result.commit, JSON.stringify(result));
    assert.equal(result.head, parent);
    assert.equal(git('show', result.commit + ':' + hostOutput), source(changedHost ? 1 : 0));
    assert.equal(git('show', result.commit + ':' + output), source(changedHost ? 3 : change === 'SDK support added' ? 5 : 1));
    assert.equal(git('ls-tree', result.commit, '--', obsolete), '');
    const reuse = change === 'host dependency only' || change === 'unrelated compiler edit' || change === 'same host projection';
    assert.equal(readFileSync(log, 'utf8'), reuse ? 'host\ndto\nhost\n' : 'host\ndto\nhost\ndto\n');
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
  ['embed token ids', 'packages/embed/scripts/generateThemeTokenIds.mjs', 'packages/protocol/src/account/settings/themeProfileTokens.ts', [
    'packages/embed/src/themeTokenIds.ts',
  ]],
  ['embed placeholder', 'apps/ui/scripts/generateEmbedPlaceholderTheme.mjs', 'apps/ui/sources/theme/navigationCanvas.json', [
    'packages/embed/src/placeholderTheme.ts',
  ], { 'apps/ui/scripts/embedPlaceholderThemeInputs.json': '["apps/ui/sources/theme/navigationCanvas.json"]' }],
];

for (const [family, entry, input, outputs, dependencies] of standaloneProductFixtures) {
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
      ...dependencies,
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

for (const [family, entry, output, first, second] of [
  ['website plugin schema', 'apps/website/scripts/generate-plugin-manifest-schema.mjs',
    'apps/website/public/schemas/plugin-manifest-v2.json', 'packages/protocol/src/plugins/manifest/first.ts',
    'packages/protocol/src/plugins/manifest/second.ts'],
  ['Settings English projection', 'apps/ui/scripts/generateSettingsDiscoveryEnglish.ts',
    'packages/protocol/src/actions/settings/settingsDiscoveryEnglish.generated.ts',
    'apps/ui/sources/text/translations/first.ts', 'apps/ui/sources/text/translations/second.ts'],
]) test(`publication regenerates a conflicting ${family} from both authors and preserves source conflicts`, async t => {
  allowFixtureCapture(t);
  const { repo, git, base, commit } = fixture(t, {
    [entry]: `
      import { readFileSync, writeFileSync } from 'node:fs';
      writeFileSync('${output}', JSON.stringify(['${first}', '${second}'].map(path => Number(readFileSync(path, 'utf8')))));
    `,
    'packages/cli-common/package.json': '{"name":"@happier-dev/cli-common"}',
    'packages/cli-common/registerSourceRuntime.mjs': 'export {};',
    'packages/protocol/package.json': '{"name":"@happier-dev/protocol"}',
    'packages/protocol/scripts/generate-embedded-feature-policies.mjs': 'export function writeEmbeddedFeaturePolicies() {}',
    [first]: '0', [second]: '0', [output]: '[0,0]',
  });
  const ref = 'refs/heads/v0.3';
  commit(first, '1');
  const candidate = commit(output, '[1,0]');
  const stale = commit(output, '[9,9]');
  assert.equal(await publicationRenderScope({
    repo, base: candidate, tree: git('rev-parse', stale + '^{tree}'), paths: [output],
  }), 'scoped', 'this output-only correction should not wait behind multi-plugin generation');
  commit(first, '0');
  commit(second, '2');
  const parent = commit(output, '[0,2]');
  git('update-ref', ref, parent);
  const result = await finalizeFrozenCommit({ repo, candidate, ref });
  assert.ok(result.commit, JSON.stringify(result));
  assert.equal(git('show', result.commit + ':' + first), '1');
  assert.equal(git('show', result.commit + ':' + second), '2');
  assert.equal(git('show', result.commit + ':' + output), '[1,2]');
  const conflict = commit(first, '3');
  const publication = {};
  t.after(() => publication.releasePreparation?.());
  const marker = commitGateLockPath(repo) + '.cutover';
  writeFileSync(marker, 'paused');
  await assert.rejects(finalizeFrozenCommit({ repo, candidate: conflict, ref, publication }),
    { code: 'publication_intake_closed' });
  rmSync(marker);
  const refused = await finalizeFrozenCommit({ repo, candidate: conflict, ref, publication });
  assert.equal(refused.gate?.check, 'stale_base');
  assert.equal(publication.releasePreparation, undefined, 'an existing source conflict must not acquire a render seat');
  git('update-ref', ref, base);
  assert.equal((await finalizeFrozenCommit({ repo, candidate: stale, ref })).gate?.check, 'runtime generated outputs');

  commit(first, '0');
  git('rm', '--', entry);
  const withoutRenderer = commit(output, '[0,2]');
  git('update-ref', ref, withoutRenderer);
  const unverified = await finalizeFrozenCommit({ repo, candidate, ref });
  assert.equal(unverified.gate?.check, 'runtime generated outputs');
  assert.deepEqual(unverified.gate.findings, [`${output}: no owning renderer verified this change`]);
  assert.equal(git('rev-parse', ref), withoutRenderer);
});

test('Website i18n publication verifies the English catalogue and existing translated slices', async t => {
  allowFixtureCapture(t);
  const website = 'apps/website';
  const copy = `${website}/src/data/plansCopy.ts`;
  const generated = `${website}/src/i18n/generated`;
  const english = `${generated}/en.json`;
  const dnt = `${generated}/dnt.json`;
  const slice = `${generated}/slices/fr/plansCopy.json`;
  const manifest = `${generated}/slices/fr/_routes.json`;
  const overlay = `${website}/src/i18n/messages/overlays/fr.json`;
  const fragment = `${website}/src/i18n/messages/overlays/.parts/fr.plans-open.json`;
  const format = (englishCopy, translatedCopy) => ({
    [copy]: JSON.stringify(englishCopy),
    [english]: JSON.stringify({ 'plansCopy.title': englishCopy }) + '\n',
    [dnt]: '{}\n',
    [overlay]: JSON.stringify({ 'plansCopy.title': translatedCopy, 'other.title': 'Autre' }),
    [slice]: JSON.stringify({ 'plansCopy.title': translatedCopy }),
  });
  const { repo, git, base, commit } = fixture(t, {
    ...format('Before', 'Avant'),
    [`${website}/scripts/i18n-dump-route-meta.mjs`]: `
      import { writeFileSync } from 'node:fs';
      writeFileSync('${generated}/routeMeta.en.json', '{}');
      writeFileSync('${website}/src/data/routeMetaI18n.ts', 'export {};');
    `,
    [`${generated}/routeMeta.en.json`]: '{}',
    [`${website}/src/data/routeMetaI18n.ts`]: 'export {};',
    [manifest]: JSON.stringify({ plans: ['plansCopy'] }),
    [`${website}/package.json`]: '{"name":"@fixture/website"}',
    [`${website}/scripts/i18n-extract.mjs`]: `
      import { readFileSync, writeFileSync } from 'node:fs';
      const source = JSON.parse(readFileSync(${JSON.stringify(copy)}, 'utf8'));
      writeFileSync(${JSON.stringify(english)}, JSON.stringify({ 'plansCopy.title': source }) + '\\n');
      writeFileSync(${JSON.stringify(dnt)}, '{}\\n');
    `,
    ...Object.fromEntries(['i18n-slice-overlays.mjs', 'writeChangedFile.mjs'].map(file => {
      const path = `${website}/scripts/${file}`;
      return [path, readFileSync(new URL(`../../${path}`, import.meta.url))];
    })),
    'packages/cli-common/package.json': '{"name":"@happier-dev/cli-common"}',
    'packages/cli-common/registerSourceRuntime.mjs': 'export {};',
  });
  const ref = 'refs/heads/v0.3';
  git('update-ref', ref, base);
  const updated = format('After', 'Après');
  commit(fragment, updated[overlay]);
  commit(overlay, updated[overlay]);
  const localized = commit(slice, updated[slice]);
  assert.equal(await publicationRenderScope({ repo, base, tree: localized, paths: [fragment, overlay, slice] }), 'scoped');
  const localizedResult = await finalizeFrozenCommit({ repo, candidate: localized, ref });
  assert.ok(localizedResult.commit, JSON.stringify(localizedResult));
  git('update-ref', ref, base);
  let fresh;
  for (const [path, value] of Object.entries(updated)) fresh = commit(path, value);
  assert.equal(await publicationRenderScope({ repo, base, tree: fresh, paths: Object.keys(updated) }), 'full');
  const published = await finalizeFrozenCommit({ repo, candidate: fresh, ref });
  assert.ok(published.commit, JSON.stringify(published));
  assert.equal(git('show', `${published.commit}:${slice}`), '{"plansCopy.title":"Après"}');
  git('update-ref', ref, base);

  const staleSlice = commit(slice, '{"plansCopy.title":"Stale"}');
  const refused = await finalizeFrozenCommit({ repo, candidate: staleSlice, ref });
  assert.equal(refused.gate?.verdict, 'refused', JSON.stringify(refused));
  assert.deepEqual(refused.gate.findings, [`${slice}: prepared copy differs from the owning renderer`]);
  assert.equal(git('rev-parse', ref), base);

  commit(slice, '{"plansCopy.title":"Après"}');
  const staleEnglish = commit(english, '{"plansCopy.title":"Stale"}\n');
  const staleCatalogue = await finalizeFrozenCommit({ repo, candidate: staleEnglish, ref });
  assert.equal(staleCatalogue.gate?.verdict, 'refused', JSON.stringify(staleCatalogue));
  assert.deepEqual(staleCatalogue.gate.findings, [`${english}: prepared copy differs from the owning renderer`]);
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
    'scripts/workspaces/commitProducerClosure.mjs',
    'scripts/workspaces/commitGateStatus.mjs', 'scripts/workspaces/commitWriterLock.mjs', 'scripts/workspaces/commitCheckoutHunks.mjs']) {
    const file = join(source, path);
    if (existsSync(file)) writeFileSync(join(repo, path), readFileSync(file));
  }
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

function queuedPluginFixture(t) {
  allowFixtureCapture(t);
  const selector = 'scripts/workspaces/commitTreeEntryLoads.mjs';
  const current = readFileSync(new URL('./commitTreeEntryLoads.mjs', import.meta.url), 'utf8');
  const supplied = ' && !publication.outputs.includes(path)';
  const prior = current.replace(supplied, '');
  assert.notEqual(prior, current);
  const source = 'packages/plugins/design/src/view.ts';
  const asset = 'apps/cli/assets/bundled-plugin-manifests/design.json';
  const assetWithTitle = title => renderIndexedBundledDeclaration({
    summary: { v: 1, manifest: { title }, inputHintsByActionId: {},
      declarationDigest: title, canonicalDeclarationDigest: title },
    inputSchema: { valuesByActionId: {} }, resultSchema: { valuesByActionId: {} },
  });
  const { repo, git, base, freeze } = committedToolingFixture(t, {
    [selector]: prior,
    [source]: 'export const title = "Before";',
    [asset]: assetWithTitle('Before'),
    'apps/ui/scripts/generateArtifactReadOnlyViewerLoaders.mjs': null,
    'apps/cli/package.json': '{"name":"@fixture/cli"}',
    'apps/ui/package.json': '{"name":"@fixture/ui"}',
    'apps/cli/src/plugins/projection/registry/builtIn/declarationAssetFormat.mjs': readFileSync(new URL(
      '../../apps/cli/src/plugins/projection/registry/builtIn/declarationAssetFormat.mjs', import.meta.url)),
    'packages/plugins/design/package.json': '{"name":"@happier-dev/plugins-design"}',
    'packages/plugins/design/src/manifest.ts': 'export const id = "happier.design";',
    'apps/cli/scripts/build-owned/generateBundledPluginEntries.ts': 'export {};',
    'apps/ui/sources/agents/registry/generatedBundledPluginEntries.ts': 'export {};',
    'packages/cli-common/package.json': '{"name":"@happier-dev/cli-common"}',
    'packages/cli-common/registerSourceRuntime.mjs': 'export {};',
    'packages/protocol/package.json': '{"name":"@happier-dev/protocol"}',
    'packages/protocol/scripts/generate-embedded-feature-policies.mjs': 'export function writeEmbeddedFeaturePolicies() {}',
  });
  symlinkSync(new URL('../../node_modules', import.meta.url), join(repo, 'node_modules'), 'junction');
  const sourceEdit = freeze(source, 'export const title = "After";');
  const withManifest = freeze(asset, assetWithTitle('After'), sourceEdit);
  const candidate = git('commit-tree', withManifest + '^{tree}', '-p', base,
    '-m', 'fix: Draw source and its manifest\n\nLane: FIXTURE');
  const successor = freeze(selector, current);
  const unrelated = freeze('unrelated.txt', 'an ordinary concurrent change\n');
  return { repo, git, base, candidate, successor, unrelated, source, asset, sourceAfter: 'export const title = "After";',
    assetAfter: assetWithTitle('After').trim() };
}

for (const toolingMoves of [true, false]) {
  const scenario = toolingMoves ? 'a new selector' : 'an unrelated parent';
  test(`full preparation checks committed tooling before queueing after ${scenario} lands during preflight`, async t => {
    const { repo, git, base, candidate, successor, unrelated, source, asset, sourceAfter, assetAfter } = queuedPluginFixture(t);
    const parent = toolingMoves ? successor : unrelated;
    const holders = [await acquireCommitPreparation({ repo, render: true }),
      await acquireCommitPreparation({ repo, render: true })];
    const queued = Promise.withResolvers();
    const arrivals = [];
    const segments = [];
    let advanced = false;
    t.mock.method(console, 'error', line => {
      if (typeof line !== 'string' || !line.startsWith('HAPPIER_COMMIT_PUBLICATION_SEGMENT\t')) return;
      const row = JSON.parse(line.slice(line.indexOf('\t') + 1));
      if (row.candidate !== candidate) return;
      segments.push(row);
      if (row.check === 'authored-exports' && !advanced) {
        git('update-ref', ref, parent, base);
        advanced = true;
      }
      if (row.segment === 'preparation-queued') queued.resolve(row);
    });
    const attempt = withCommittedCommitGate({ repo, toolingRepo: repo }, (gate, verifyTooling, publication) => {
      arrivals.push(publication.arrivedAt);
      return gate.finalizeFrozenCommit({ repo, candidate, verifyTooling, publication });
    });
    let queuedBeforeSettlement;
    try {
      queuedBeforeSettlement = await Promise.race([queued.promise, attempt.then(() => undefined)]);
    } finally {
      holders.forEach(release => release());
    }
    const settled = await attempt;
    assert.ok(advanced);
    assert.ok(settled.commit, JSON.stringify(settled));
    assert.equal(git('rev-parse', ref + '^'), parent);
    assert.equal(git('show', ref + ':' + source), sourceAfter);
    assert.equal(git('show', ref + ':' + asset), assetAfter);
    assert.equal(segments.filter(row => row.segment === 'runtime-generated').length, 1);
    if (toolingMoves) {
      assert.equal(queuedBeforeSettlement, undefined, 'the current selector can use a scoped seat without joining the obsolete full queue');
      assert.deepEqual(arrivals, [arrivals[0], arrivals[0]], 'in-place tooling reload keeps the submitted time');
    } else {
      assert.equal(queuedBeforeSettlement?.scoped, false, 'unrelated ref movement keeps the existing full scope');
      assert.equal(arrivals.length, 1);
      assert.equal(segments.filter(row => row.check === 'authored-exports').length, 1);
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
    const index = git('write-tree');
    let pushed = false;
    const result = await finalizeFrozenCommit({ repo, candidate }, () => {
      if (pushed) return;
      git('push', '-q', 'origin', upstream + ':' + ref);
      pushed = true;
    });
    if (outcome === 'disjoint' || matching) {
      assert.ok(result.commit, JSON.stringify(result));
      assert.equal(git('rev-parse', 'HEAD^'), upstream);
      assert.equal(git('--git-dir', origin, 'rev-parse', ref), result.commit);
      assert.equal(git('write-tree'), git('rev-parse', 'HEAD^{tree}'));
      assert.equal(git('show', 'HEAD:draft.txt'), incoming.trim());
      assert.equal(readFileSync(join(repo, 'draft.txt'), 'utf8'), outcome === 'matching addition only' ? incoming : incoming.replace('five', 'draft'));
      assert.equal(readFileSync(join(repo, 'worker.txt'), 'utf8'), 'new upstream file\n');
    } else {
      assert.equal(result.gate?.reason?.code, 'origin_fast_forward_failed', JSON.stringify(result));
      if (outcome === 'conflicting') {
        assert.match(result.gate.reason.message, /draft\.txt/);
        assert.doesNotMatch(result.gate.reason.message, /worker\.txt/);
      }
      assert.equal(git('rev-parse', 'HEAD'), base);
      assert.equal(git('write-tree'), index);
      assert.equal(readFileSync(join(repo, 'draft.txt'), 'utf8'), local);
      if (outcome === 'untracked collision' || outcome === 'ignored collision') assert.equal(readFileSync(join(repo, 'worker.txt'), 'utf8'), 'private\n');
      else if (outcome === 'directory collision') assert.equal(readFileSync(join(repo, 'worker.txt', 'private'), 'utf8'), 'kept');
      else assert.equal(existsSync(join(repo, 'worker.txt')), false);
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
  const refused = await finalizeFrozenCommit({ repo, candidate: original, ref });
  assert.equal(refused.gate?.check, 'stale_base', JSON.stringify(refused));
  assert.match(refused.gate.findings[0], /Patch conflicts with HEAD in: shared\.txt/u);

  // The quick pool is full. A newer packet reaches its head before the
  // author resubmits, and must observe that correction's publication first.
  const holders = await Promise.all([
    acquireCommitPreparation({ repo, render: false }),
    acquireCommitPreparation({ repo, render: false }),
  ]);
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

function protectedRenderFixture(t, refuses = false, availableKiB) {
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
  const expected = source('after');
  const candidate = commit(input, expected);
  const ref = 'refs/heads/v0.3';
  git('update-ref', ref, base);
  return { repo, git, base, commit, candidate, ref, dto, expected };
}

test('a missing authored export returns before render admission and a producer on the new parent repairs it', async t => {
  const { repo, git, base, commit, ref } = protectedRenderFixture(t);
  const candidate = commit('apps/example/consumer.ts', "export { freshness } from './policy';");
  const { gate } = await finalizeFrozenCommit({ repo, candidate, ref });
  assert.equal(gate?.check, 'local import closure');
  assert.match(gate.findings.join('\n'), /freshness/u);
  assert.equal(existsSync(commitGateLockPath(repo) + '.prepare'), false);
  assert.equal(git('rev-parse', ref), base);
  git('read-tree', base);
  const parent = commit('apps/example/policy.ts', 'export const original = 1; export const freshness = 2;');
  git('update-ref', ref, parent, base);
  const result = await finalizeFrozenCommit({ repo, candidate, ref });
  assert.ok(result.commit, JSON.stringify(result));
});

test('a missing authored export also stops a retained render seat before an expensive generator runs', async t => {
  const { repo, commit, ref } = protectedRenderFixture(t, true);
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
  test('a refused import after rendering ' + (fixed ? 'recovers when the producer lands' : 'survives unrelated parent movement without repeating work'), async t => {
    const { repo, git, base, commit, ref, dto, expected } = protectedRenderFixture(t);
    const candidate = commit('apps/example/consumer.mjs', "export { missing } from './producer.mjs';\n");
    const logs = [];
    t.mock.method(console, 'error', line => logs.push(String(line)));
    const { result, turns, parent } = await publishAcrossTwoWriters({ repo, git, base, candidate, commit, ref },
      fixed && ['apps/example/producer.mjs', 'export const missing = 1;\n']);
    assert.equal(turns, fixed ? 3 : 2);
    if (fixed) {
      assert.ok(result.commit, JSON.stringify(result));
      assert.equal(git('rev-parse', ref + '^'), parent);
      assert.equal(git('show', ref + ':' + dto), expected);
    } else {
      assert.equal(result.gate?.check, 'local import closure', JSON.stringify(result));
      assert.match(result.gate.findings.join('\n'), /producer/u);
      assert.equal(git('rev-parse', ref), parent);
    }
    assert.equal(logs.filter(line => line.includes('"segment":"runtime-generated"')).length, 1, 'one render for unchanged generator inputs');
    assert.equal(logs.filter(line => line.includes('"check":"local import closure"')).length, fixed ? 2 : 1);
    const retry = logs.find(line => line.includes('"refusedCheck":"local import closure"'));
    const detail = JSON.parse(retry.split('\t')[1]);
    assert.match(detail.importFinding, /apps\/example\/consumer\.mjs -> \.\/producer\.mjs/u);
  });
}

for (const dry of [false, true]) test('a missing name in authored source refuses a rendering packet before admission (' + (dry ? 'dry' : 'publish') + ')', async t => {
  const { repo, git, base, commit, ref } = protectedRenderFixture(t, true);
  const candidate = commit('apps/example/consumer.ts', 'export const start = () => createControlContext();');
  const { gate } = await finalizeFrozenCommit({ repo, candidate, ref, dry });
  assert.equal(gate?.check, 'missing names');
  assert.match(gate.findings.join('\n'), /createControlContext/u);
  assert.equal(existsSync(commitGateLockPath(repo) + '.prepare'), false);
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
  assert.ok(!checks.includes('local import closure'), JSON.stringify(checks));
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
  assert.equal(git('show', ref + ':' + dto), 'export type FromParent = "after";');
});

test('a stale supplied DTO stays refused across unrelated publication without repeating the writer', async t => {
  const { repo, git, base, commit, ref, dto } = protectedRenderFixture(t);
  const candidate = commit(dto, 'export type Example = "stale";');
  git('read-tree', base);
  const parent = commit('unrelated.txt', 'concurrent writer');
  const logs = [];
  t.mock.method(console, 'error', line => logs.push(String(line)));
  let turns = 0;
  const result = await finalizeFrozenCommit({ repo, candidate, ref }, undefined, async (_, run) => {
    if (turns++ === 0) git('update-ref', ref, parent, base);
    return await run();
  });
  assert.equal(result.gate?.check, 'runtime generated outputs', JSON.stringify(result));
  assert.deepEqual(result.gate.findings, [dto + ': prepared copy differs from the owning renderer']);
  assert.equal(git('rev-parse', ref), parent);
  assert.equal(logs.filter(line => line.includes('"segment":"runtime-generated-reused"')).length, 1,
    'unchanged renderer inputs should reuse output without treating stale packet bytes as verified');
  assert.ok(logs.some(line => line.includes('"segment":"prepare-retry"') && line.includes('"refusedCheck":"runtime generated outputs"')));
});

const protectedRenderTest = (outcome, refuses, unrelated = false) => test('after two moved parents a rendering packet ' + outcome, async t => {
  const { repo, git, base, commit, candidate, ref, dto, expected } = protectedRenderFixture(t, refuses);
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
    return withCommitLock(options, async () => {
      const start = logs.length;
      const result = await run();
      lockedChecks.push(...logs.slice(start));
      return result;
    });
  });
  report.mock.restore();
  if (!refuses) {
    assert.ok(!lockedChecks.some(line => line.includes('"segment":"runtime-generated"')),
      'a render must never run under the ref lock, even after three invalidations');
    assert.equal(logs.filter(line => line.includes('"segment":"runtime-generated"')).length, 4,
      'each change to an action source must invalidate the previous render');
  }
  assert.equal(turns, unrelated ? 2 : 4, 'the packet must retry and then settle on the newest parent');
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

function bundledReplayProtectionTest(description, { moveAtGrant, refuse, broaden, broadenAfterNarrowReplay, capturedIndependent, prioritizedScoped } = {}) {
  test(description, { skip: process.platform === 'win32' || spawnSync('flock', ['--version']).status !== 0 }, async t => {
    allowFixtureCapture(t);
    const control = mkdtempSync(join(tmpdir(), 'happier-publication-overlap-'));
    t.after(() => rmSync(control, { recursive: true, force: true }));
    const started = join(control, 'started');
    const released = join(control, 'released');
    const runs = join(control, 'runs');
    const input = 'apps/cli/src/unrelated/rendererInput.mjs';
    const independentSource = 'apps/cli/src/unrelated/standaloneCommand.ts';
    const authored = prioritizedScoped ? 'packages/protocol/src/authoredReplay.ts'
      : 'packages/plugins/design/src/manifest.ts';
    const peer = 'packages/plugins/peer/src/manifest.ts';
    const peerInput = 'apps/cli/src/unrelated/rendererPeerInput.mjs';
    const output = 'apps/ui/sources/agents/registry/generatedBundledPluginEntries.ts';
    const shared = 'packages/plugin-sdk/src/sharedReplay.ts';
    const { repo, git, base, commit } = fixture(t, {
      'apps/cli/package.json': '{"name":"@fixture/cli"}',
      'apps/ui/package.json': '{"name":"@fixture/ui"}',
      'packages/plugins/design/package.json': '{"name":"@happier-dev/plugins-design"}',
      'packages/plugins/peer/package.json': '{"name":"@happier-dev/plugins-peer"}',
      'packages/cli-common/package.json': '{"name":"@happier-dev/cli-common"}',
      'packages/cli-common/registerSourceRuntime.mjs': 'export {};',
      'packages/protocol/package.json': '{"name":"@happier-dev/protocol"}',
      'packages/protocol/scripts/generate-embedded-feature-policies.mjs': 'export function writeEmbeddedFeaturePolicies() {}',
      'packages/plugin-sdk/package.json': '{"name":"@happier-dev/plugin-sdk"}',
      [shared]: 'export const name = "base";',
      [input]: 'export const suffix = "base";',
      [independentSource]: 'export const command = "base";',
      [authored]: 'export const title = "base";',
      [peer]: 'export const peerTitle = "base";',
      [peerInput]: 'export const peerSuffix = "base";',
      [output]: 'export const bundledTitle = "base";',
      'apps/cli/scripts/build-owned/generateBundledPluginEntries.ts': `
        import { appendFileSync, existsSync, readFileSync, renameSync, watch, writeFileSync } from 'node:fs';
        import { pathToFileURL } from 'node:url';
        import { suffix } from '../../src/unrelated/rendererInput.mjs';
        import { peerSuffix } from '../../src/unrelated/rendererPeerInput.mjs';
        const { title } = await import(pathToFileURL(${JSON.stringify(authored)}).href);
        const { peerTitle } = await import(pathToFileURL(${JSON.stringify(peer)}).href);
        const scope = process.argv.filter((_, index) => process.argv[index - 1] === '--workspace').sort();
        appendFileSync(${JSON.stringify(runs)}, JSON.stringify(scope) + '\\n');
        if (readFileSync(${JSON.stringify(runs)}, 'utf8').trimEnd().split('\\n').length === ${broadenAfterNarrowReplay ? 3 : 2}) {
          await new Promise(resolve => {
            const watcher = watch(${JSON.stringify(control)}, () => {
              if (existsSync(${JSON.stringify(released)})) { watcher.close(); resolve(); }
            });
            writeFileSync(${JSON.stringify(started + '.tmp')}, suffix);
            renameSync(${JSON.stringify(started + '.tmp')}, ${JSON.stringify(started)});
          });
        }
        if (${Boolean(refuse)} && existsSync(${JSON.stringify(released)})) throw new Error('fixture refused replay');
        writeFileSync(${JSON.stringify(output)}, 'export const bundledTitle = ' + JSON.stringify(title + '/' + suffix + '/' + peerTitle + '/' + peerSuffix) + ';');
      `,
    });
    const authoredTree = commit(authored, 'export const title = "protected";');
    const changesSharedInput = broaden || broadenAfterNarrowReplay;
    const companion = changesSharedInput ? shared : peer;
    const render = prioritizedScoped ? authoredTree
      : commit(companion, changesSharedInput ? 'export const name = "peer";' : 'export const peerTitle = "peer";');
    const paths = prioritizedScoped ? [authored] : [authored, companion];
    assert.equal(await publicationRenderScope({ repo, base, tree: render, paths }), prioritizedScoped ? 'scoped' : 'full');
    git('read-tree', base);
    const introducePeer = () => commit(peer, 'import { name } from "../../../plugin-sdk/src/sharedReplay.ts"; export const peerTitle = name;');
    if (broaden) introducePeer();
    const moved = commit(input, 'export const suffix = "first";');
    const parent = broadenAfterNarrowReplay ? introducePeer()
      : moveAtGrant ? commit(input, 'export const suffix = "at grant";') : moved;
    const pending = [[input, 'export const suffix = "overlap";'], [peerInput, 'export const peerSuffix = "overlap";']]
      .map(([path, bytes]) => {
        git('read-tree', parent);
        const tree = git('rev-parse', commit(path, bytes) + '^{tree}');
        return git('commit-tree', tree, '-p', parent, '-m', 'edit input\n\nLane: OVERLAP');
      });
    git('read-tree', base);
    const independent = capturedIndependent ? commit(independentSource, 'export const command = "moved";')
      : commit('independent.txt', 'independent');
    const ref = 'refs/heads/v0.3';
    git('update-ref', ref, base);

    const waiting = Promise.withResolvers();
    const watcher = watch(control, () => { if (existsSync(started)) waiting.resolve(); });
    let turns = 0;
    const protectedRun = finalizeFrozenCommit({ repo, candidate: render, ref, queueFirst: prioritizedScoped }, undefined, (options, run) =>
      withCommitLock(options, grant => {
        turns += 1;
        if (turns === 1) git('update-ref', ref, moved, base);
        if (turns === 2 && (broadenAfterNarrowReplay || moveAtGrant) && grant) git('update-ref', ref, parent, moved);
        return run(grant);
      }));
    const overlapping = [];
    try {
      await Promise.race([waiting.promise, protectedRun.then(result => {
        throw new Error('The protected publisher settled before replay: ' + JSON.stringify(result));
      })]);
      if (moveAtGrant) assert.equal(readFileSync(started, 'utf8'), 'at grant');
      // Both quick seats have a writer with a valid edit of a protected input.
      // Once each reaches the real ref writer, an unrelated third must still publish.
      const overlapTurns = pending.map(candidate => {
        const turn = Promise.withResolvers();
        const publication = finalizeFrozenCommit({ repo, candidate, ref }, undefined,
          (options, run) => withCommitLock(options, async () => {
            try {
              return await run();
            } finally {
              turn.resolve();
            }
          }));
        overlapping.push(publication);
        return Promise.race([turn.promise, publication]);
      });
      await Promise.all(overlapTurns);
      assert.equal(git('rev-parse', ref), parent, 'an overlapping writer moved the input while the protected replay was rendering');
      const unrelated = refuse ? undefined : await finalizeFrozenCommit({ repo, candidate: independent, ref });
      if (unrelated) {
        assert.ok(unrelated.commit, JSON.stringify(unrelated));
        assert.equal(git('rev-parse', unrelated.commit + '^'), parent);
      }
      writeFileSync(released, '');
      const protectedResult = await protectedRun;
      if (refuse) {
        assert.equal(protectedResult.gate?.verdict, 'refused', JSON.stringify(protectedResult));
        assert.equal(protectedResult.gate?.check, 'runtime generated outputs');
      } else {
        assert.ok(protectedResult.commit, JSON.stringify(protectedResult));
        assert.equal(git('rev-parse', protectedResult.commit + '^'), unrelated.commit);
        assert.equal(git('show', protectedResult.commit + ':' + output),
          `export const bundledTitle = "protected/${moveAtGrant ? 'at grant' : 'first'}/${prioritizedScoped ? 'base' : 'peer'}/base";`);
      }
      const settled = await Promise.all(overlapping);
      assert.ok(settled.every(result => result.commit), JSON.stringify(settled));
      assert.deepEqual(new Set(git('rev-list', (protectedResult.commit ?? parent) + '..' + ref).split('\n')),
        new Set(settled.map(result => result.commit)));
      const scopes = readFileSync(runs, 'utf8').trimEnd().split('\n').map(line => JSON.parse(line));
      assert.equal(scopes.length, broadenAfterNarrowReplay ? 3 : 2);
      if (changesSharedInput) {
        const narrow = ['plugins-design'];
        const broad = ['plugins-design', 'plugins-peer'];
        assert.deepEqual(scopes, broadenAfterNarrowReplay ? [narrow, narrow, broad] : [narrow, broad]);
      }
      assert.deepEqual(readdirSync(commitGateLockPath(repo) + '.prepare').filter(name => name.startsWith('active-')), []);
    } finally {
      watcher.close();
      writeFileSync(released, '');
      await Promise.allSettled([protectedRun, ...overlapping]);
    }
  });
}

bundledReplayProtectionTest('one bundled replay lets an independent publisher pass while input writers wait');
bundledReplayProtectionTest('one bundled replay uses the current parent before spending protection', { moveAtGrant: true });
bundledReplayProtectionTest('one bundled replay releases input writers after a renderer refusal', { refuse: true });

bundledReplayProtectionTest('one bundled replay promotes a narrow renderer without leaving its old reservation', { broaden: true });

bundledReplayProtectionTest('one bundled replay protects the broad render after a narrow replay', { broadenAfterNarrowReplay: true });

bundledReplayProtectionTest('one bundled replay keeps checked render outputs across an independent captured source edit', { capturedIndependent: true });

bundledReplayProtectionTest('a prioritized scoped packet protects a bundled replay on its full seat', { prioritizedScoped: true });

test('a dry publication reports the rendered candidate on the checked parent when the ref moves', async t => {
  let moved = false;
  const { repo, git, base, commit, candidate, ref, dto, expected } = protectedRenderFixture(t, false, () => {
    if (!moved) {
      git('update-ref', ref, competing, base);
      moved = true;
    }
    return 67108864;
  });
  git('read-tree', base);
  const competing = commit('packages/protocol/src/actions/specs/competing.ts', 'export type Competing = true;\n');

  const result = await finalizeFrozenCommit({ repo, candidate, ref, dry: true });
  assert.equal(git('rev-parse', ref), competing);
  assert.equal(result.head, base);
  assert.equal(git('rev-parse', result.commit + '^'), base);
  assert.equal(git('show', result.commit + ':' + dto), expected);
});

test('a dry publication reports low disk without waiting or moving the ref', async t => {
  const { repo, git, base, candidate, ref } = protectedRenderFixture(t, false, () => 1);
  const { gate } = await finalizeFrozenCommit({ repo, candidate, ref, dry: true });
  assert.equal(gate.check, 'runtime generated outputs');
  assert.match(gate.findings.join(' '), /COMMIT_GATE_DISK_LOW/u);
  assert.equal(git('rev-parse', ref), base);
});

test('a publisher keeps its preparation seat through low disk and resumes on the newer parent outside the ref lock', async t => {
  let low = true;
  const { repo, git, base, candidate, ref, dto, expected } = protectedRenderFixture(t, false, () => low ? 1 : 67108864);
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
