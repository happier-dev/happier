// @happier-test-preparation source
import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { createTempFixture } from '../../testkit/core/temp_fixture.mjs';
import { prepareRemoteValidationWorkspace } from './remote_validation_preparation.mjs';
import { resolveDirectVitestConfig, resolvePackageCommandPolicy, resolveRemoteCommandPolicy } from './remote_commands.mjs';
import { DEV_TARGET_MUTAGEN_IGNORE_PATHS } from './mutagen_ignore_paths.mjs';
import { SOURCE_UI_ASSET_OUTPUT_PATHS, UI_BROWSER_BUNDLE_PATHS } from '../../../../ui/scripts/sourceUiAssetPaths.mjs';

/** The glyph typeface producer reads the real mono face; the fixture carries a copy. */
function writeGlyphFace(ui) {
  const face = 'sources/assets/fonts/IBMPlexMono-Regular.ttf';
  mkdirSync(dirname(join(ui, face)), { recursive: true });
  cpSync(fileURLToPath(new URL(`../../../../ui/${face}`, import.meta.url)), join(ui, face));
}

test('UI suite preparation publishes usable source assets on cold, warm and missing-bundle entries', async t => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-ui-source-assets-' });
  const ui = fixture.path('apps/ui');
  const write = (path, contents) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, contents);
  };
  write(join(ui, 'package.json'), '{"name":"@fixture/ui","type":"module"}');
  write(fixture.path('package.json'), '{"private":true,"type":"module"}');
  write(join(ui, 'sources/text/_all.ts'), "export const SUPPORTED_LANGUAGE_CODES = ['en', 'fr'];");
  write(join(ui, 'sources/text/translations/fr.ts'), "export const fr = { greeting: 'bonjour' };");
  write(join(ui, 'sources/text/bundledPluginTranslations/fr.generated.ts'), 'export const BUNDLED_PLUGIN_TRANSLATIONS = {};');
  // Worker entries: the prepared public workers come from these sources.
  const workerEntries = { 'public/happier-crypto-worker.js': 'sources/sync/encryption/nativeCryptoWorker/webCryptoWorker.ts',
    'public/happier-password-kdf-worker.js': 'sources/auth/password/passwordKdf.worker.ts',
    'public/happier-shiki-worker.js': 'sources/components/ui/code/highlighting/shiki/shiki.worker.ts',
    'public/happier-atmosphere-worker.js': 'sources/components/atmosphere/atmosphere.worker.ts' };
  const writeWorkers = marker => {
    for (const [output, entry] of Object.entries(workerEntries)) write(join(ui, entry), `globalThis.workerMarker = ${JSON.stringify(`${output}:${marker}`)};`);
  };
  writeGlyphFace(ui);
  writeWorkers('first');
  // Forward to the real compiler owner; installed Shiki and esbuild remain real.
  write(join(ui, 'scripts/prepareSourceUiAssets.mjs'),
    `export * from ${JSON.stringify(new URL('../../../../ui/scripts/prepareSourceUiAssets.mjs', import.meta.url).href)};`);
  symlinkSync(fileURLToPath(new URL('../../../../../node_modules', import.meta.url)), join(ui, 'node_modules'), 'dir');
  // Classification reads the selected config's real source-resolver declaration.
  for (const config of ['vitest.config.ts', 'vitest.gesture-web.config.ts']) {
    cpSync(fileURLToPath(new URL(`../../../../ui/${config}`, import.meta.url)), join(ui, config));
  }
  const policy = resolveRemoteCommandPolicy(['pnpm', 'exec', 'vitest', 'run',
    '--config', 'vitest.gesture-web.config.ts', 'sources/components/sessions/shell/SessionListRow.gestureWeb.real.integration.test.tsx'],
    { cwd: ui, repoRoot: fixture.root });
  assert.equal(policy.kind, 'source-test');
  const prepare = () => prepareRemoteValidationWorkspace({ repoDir: fixture.root,
    componentRelativeDir: policy.component, validationKind: policy.kind, uiAssetPreparation: policy.uiAssetPreparation });
  const output = join(ui, SOURCE_UI_ASSET_OUTPUT_PATHS.locales);
  await prepareRemoteValidationWorkspace({ repoDir: fixture.root, componentRelativeDir: 'apps/cli', validationKind: 'source-test' });
  assert.equal(existsSync(output), false, 'non-UI tests do not publish UI assets');
  const nodePolicy = resolveRemoteCommandPolicy(['pnpm', 'exec', 'vitest', 'run', 'sources/sessionHost.test.tsx'],
    { cwd: ui, repoRoot: fixture.root });
  await prepareRemoteValidationWorkspace({ repoDir: fixture.root, componentRelativeDir: nodePolicy.component,
    validationKind: nodePolicy.kind, uiAssetPreparation: nodePolicy.uiAssetPreparation });
  assert.ok(existsSync(output), 'without a confirmed focused resolver, keep both locale maps');
  assert.deepEqual(Object.keys(workerEntries).filter(path => existsSync(join(ui, path))), []);
  await prepare();
  const contents = readFileSync(output, 'utf8');
  const bundle = join(dirname(output), /require\("([^"\n]+)"\)/u.exec(contents)[1]);
  assert.match(readFileSync(bundle, 'utf8'), /bonjour/);
  const shiki = join(ui, SOURCE_UI_ASSET_OUTPUT_PATHS.shiki);
  assert.match(readFileSync(shiki, 'utf8'), /SHIKI_LANGUAGE_ASSETS/);
  for (const output of Object.keys(workerEntries)) assert.match(readFileSync(join(ui, output), 'utf8'), new RegExp(`${output}:first`));
  assert.match(readFileSync(join(ui, 'sources/components/atmosphere/backdropWorkletCore.generated.js'), 'utf8'), /createAtmosphereWorkletCore/);
  const before = statSync(output).mtimeMs;
  const workersBefore = Object.keys(workerEntries).map(path => statSync(join(ui, path)).mtimeMs);
  await prepare();
  assert.equal(statSync(output).mtimeMs, before, 'warm preparation preserves unchanged publication');
  assert.deepEqual(Object.keys(workerEntries).map(path => statSync(join(ui, path)).mtimeMs), workersBefore, 'warm preparation preserves unchanged workers');
  writeWorkers('second');
  await prepare();
  for (const output of Object.keys(workerEntries)) assert.match(readFileSync(join(ui, output), 'utf8'), new RegExp(`${output}:second`));
  unlinkSync(bundle);
  await prepare();
  assert.match(readFileSync(bundle, 'utf8'), /bonjour/, 'missing worker-local bundle is regenerated');
  write(join(ui, 'sources/text/translations/fr.ts'), "export const fr = { greeting: 'salut' };");
  await prepare();
  const updatedBundle = join(dirname(output), /require\("([^"\n]+)"\)/u.exec(readFileSync(output, 'utf8'))[1]);
  assert.match(readFileSync(updatedBundle, 'utf8'), /salut/);
});

test('focused UI Vitest restores browser modules and Shiki across checkout cleanup without web-only assets', async t => {
  const retained = await createTempFixture(t, { prefix: 'hstack-ui-focused-retained-' });
  const fixture = await createTempFixture(t, { prefix: 'hstack-ui-focused-' });
  const ui = fixture.path('apps/ui');
  const write = (path, contents) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, contents);
  };
  write(fixture.path('package.json'), '{"private":true,"type":"module"}');
  write(join(ui, 'package.json'), '{"name":"@fixture/ui","type":"module"}');
  cpSync(fileURLToPath(new URL('../../../../ui/vitest.config.ts', import.meta.url)), join(ui, 'vitest.config.ts'));
  for (const script of ['prepareSourceUiAssets.mjs', 'prepareUiBrowserBundles.mjs']) {
    write(join(ui, 'scripts', script), `export * from ${JSON.stringify(new URL('../../../../ui/scripts/' + script, import.meta.url).href)};`);
  }
  write(fixture.path('node_modules/monaco-editor/package.json'), '{}');
  write(fixture.path('node_modules/monaco-editor/min/vs/loader.js'), 'window.monaco = true;');
  symlinkSync(fileURLToPath(new URL('../../../../../node_modules/shiki', import.meta.url)), fixture.path('node_modules/shiki'), 'junction');
  writeGlyphFace(ui);
  write(fixture.path('packages/plugin-sdk/src/ui/hostedHtmlGuestEntry.ts'), 'window.fixtureGuest = true;');
  const manifests = fixture.path('apps/cli/assets/bundled-plugin-manifests');
  mkdirSync(manifests, { recursive: true });
  const kit = fixture.path('packages/plugin-ui/src/hostedHtml/hostedHtmlKit.ts');
  write(kit, 'export function installHappierHtmlKit(w) { w.fixtureKit = 1; }');
  const stream = join(ui, 'sources/components/stream/renderers/webview');
  write(join(stream, 'entry.tsx'), "import './helper';");
  write(join(stream, 'helper.ts'), 'window.fixtureStream = 1;');
  mkdirSync(join(ui, 'sources/components/artifacts'), { recursive: true });
  const guest = join(ui, UI_BROWSER_BUNDLE_PATHS.hostedGuest);
  mkdirSync(dirname(guest), { recursive: true });
  const policy = resolveRemoteCommandPolicy(['pnpm', 'exec', 'vitest', 'run', 'sources/sessionHost.test.tsx'],
    { cwd: ui, repoRoot: fixture.root });
  assert.equal(policy.uiAssetPreparation, 'source-modules-authored');
  const counts = [];
  t.mock.method(console, 'log', (...values) => {
    const match = /phase=source-asset-input-reuse compiled=(\d+)/u.exec(values.join(' '));
    if (match) counts.push(Number(match[1]));
  });
  // Both checkout locations report their exact authored inputs to one Git object store.
  const repository = retained.path('objects.git');
  execFileSync('git', ['init', '--bare', '--quiet', repository]);
  write(join(ui, 'sources/sessionHost.test.tsx'), 'export const original = true;');
  write(fixture.path('.gitignore'), 'node_modules/\n.expo/\npublic/\n*.generated.*\ngeneratedShikiGrammarAssets.js\n');
  const prepare = async (label, { retain = false, installIdentity = 'first', profile = policy.uiAssetPreparation,
    paired = true, directory = retained.root, previousDirectory, repoDir = fixture.root, proveTree = true } = {}) => {
    const git = (...args) => execFileSync('git', ['--git-dir', repository, '--work-tree', repoDir, ...args],
      { cwd: repoDir, encoding: 'utf8' }).trim();
    git('add', '--all', '--', '.');
    const tree = proveTree ? git('write-tree') : undefined;
    const start = performance.now();
    const result = await prepareRemoteValidationWorkspace({ repoDir, componentRelativeDir: policy.component,
      validationKind: policy.kind, uiAssetPreparation: profile, focusedTest: true, vitestConfig: 'vitest.config.ts',
      pairedUiAssets: paired ? { directory, installIdentity, retain, previousDirectory, tree, repository } : undefined });
    t.diagnostic(`${label} compiled=${counts.at(-1)} elapsedMs=${Math.round(performance.now() - start)}`);
    return result;
  };
  const monaco = join(ui, 'public/monaco/vs/loader.js');
  const record = join(ui, '.expo/hstack/source-assets/source-assets.json');
  const reset = () => {
    const { outputPaths, assetPaths } = JSON.parse(readFileSync(record, 'utf8'));
    for (const path of new Set([...outputPaths, ...assetPaths])) unlinkSync(path);
    rmSync(join(ui, '.expo'), { recursive: true, force: true });
  };
  await prepare('cold', { retain: true });
  assert.match(readFileSync(guest, 'utf8'), /fixtureGuest/);
  const captured = JSON.parse(readFileSync(join(retained.root, 'source-assets.json'), 'utf8'));
  const files = captured.groups.flatMap(group => [group.outputPath, ...group.assetPaths]);
  t.diagnostic(`retained outputs=${files.length} bytes=${files.reduce((sum, path) => sum + statSync(path).size, 0)}`);
  assert.ok(captured.groups.find(group => group.outputPath === guest)?.inputPaths.includes(kit));
  assert.equal(existsSync(monaco), false, 'the Node resolver never serves Monaco');
  const outputs = [...Object.values(UI_BROWSER_BUNDLE_PATHS), SOURCE_UI_ASSET_OUTPUT_PATHS.shiki,
    'sources/components/artifacts/artifactReadOnlyViewerLoaders.generated.d.ts',
    'sources/components/artifacts/artifactReadOnlyViewerIds.generated.ts'];
  const readOutputs = () => outputs.map(path => readFileSync(join(ui, path), 'utf8'));
  const expected = readOutputs();
  // A package build publishes B without updating the focused preparation's record for A.
  const { prepareUiBrowserBundles } = await import('../../../../ui/scripts/prepareUiBrowserBundles.mjs');
  for (const paired of [false, true]) {
    write(join(stream, 'helper.ts'), 'window.fixtureStream = 2;');
    await prepareUiBrowserBundles({ uiPackageDir: ui, env: { HAPPIER_UI_VENDOR_WEB_ASSETS: '0' } });
    assert.match(readFileSync(join(ui, UI_BROWSER_BUNDLE_PATHS.stream), 'utf8'), /fixtureStream=2/);
    write(join(stream, 'helper.ts'), 'window.fixtureStream = 1;');
    await prepare(paired ? 'paired rollback' : 'unpaired rollback', { paired });
    assert.match(readFileSync(join(ui, UI_BROWSER_BUNDLE_PATHS.stream), 'utf8'), /fixtureStream=1/);
    assert.equal(counts.at(-1), paired ? 0 : Object.keys(UI_BROWSER_BUNDLE_PATHS).length);
  }
  reset();
  write(join(ui, 'sources/sessionHost.test.tsx'), 'export {};');
  assert.ok((await prepare('unrelated'))?.ok);
  assert.deepEqual(readOutputs(), expected);
  assert.equal(counts.at(-1), 0);
  assert.equal(existsSync(monaco), false);
  reset();
  // esbuild resolves the extensionless import to a new sibling before the
  // previously captured helper.ts, even though no old input changed.
  write(join(stream, 'helper.tsx'), 'window.fixtureStream = 9;');
  await prepareUiBrowserBundles({ uiPackageDir: ui, env: { HAPPIER_UI_VENDOR_WEB_ASSETS: '0' } });
  const selected = readFileSync(join(ui, UI_BROWSER_BUNDLE_PATHS.stream), 'utf8');
  assert.match(selected, /fixtureStream=9/);
  unlinkSync(join(ui, UI_BROWSER_BUNDLE_PATHS.stream));
  await prepare('new resolution candidate');
  assert.equal(readFileSync(join(ui, UI_BROWSER_BUNDLE_PATHS.stream), 'utf8'), selected);
  reset();
  await prepare('missing tree proof', { proveTree: false });
  assert.equal(readFileSync(join(ui, UI_BROWSER_BUNDLE_PATHS.stream), 'utf8'), selected);
  reset();
  unlinkSync(join(stream, 'helper.tsx'));
  // A new invocation gets a clean checkout and a previous capture outside the payload's tree.
  const custody = await createTempFixture(t, { prefix: 'hstack-ui-next-' });
  const clean = await createTempFixture(t, { prefix: 'hstack-ui-clean-' });
  cpSync(fixture.root, clean.root, { recursive: true, verbatimSymlinks: true });
  const next = custody.path('next');
  const changed = custody.path('changed');
  await prepare('carry unchanged', { repoDir: clean.root, previousDirectory: retained.root, directory: next, retain: true });
  assert.equal(counts.at(-1), 0);
  const localShiki = clean.path('apps/ui', SOURCE_UI_ASSET_OUTPUT_PATHS.shiki);
  const realShiki = readFileSync(localShiki, 'utf8');
  write(localShiki, 'throw new Error("payload edit");');
  write(clean.path('apps/ui/sources/components/stream/renderers/webview/helper.ts'), 'window.fixtureStream = 3;');
  await prepare('carry edit', { repoDir: clean.root, previousDirectory: next, directory: changed, retain: true });
  assert.equal(counts.at(-1), 1);
  assert.equal(readFileSync(localShiki, 'utf8'), realShiki, 'the previous capture owns reusable bytes');
  const streamModule = join('apps/ui', UI_BROWSER_BUNDLE_PATHS.stream);
  assert.match(readFileSync(join(next, streamModule), 'utf8'), /fixtureStream=1/, 'the previous capture stays intact');
  assert.match(readFileSync(join(changed, streamModule), 'utf8'), /fixtureStream=3/);
  await clean.cleanup();
  write(join(stream, 'helper.ts'), 'window.fixtureStream = 3;');
  await prepare('after retired checkout', { directory: changed });
  assert.equal(counts.at(-1), 0);
  assert.match(readFileSync(fixture.path(streamModule), 'utf8'), /fixtureStream=3/);
  reset();
  unlinkSync(join(changed, streamModule));
  await prepare('missing prior file', { previousDirectory: changed, directory: custody.path('repaired'), retain: true });
  assert.equal(counts.at(-1), 1);
  assert.match(readFileSync(custody.path('repaired', streamModule), 'utf8'), /fixtureStream=3/);
  reset();
  write(custody.path('unusable/source-assets.json'), '{');
  await prepare('unreadable capture', { previousDirectory: custody.path('unusable'), directory: custody.path('fresh'), retain: true });
  assert.equal(counts.at(-1), counts[0]);
  assert.match(readFileSync(custody.path('fresh', streamModule), 'utf8'), /fixtureStream=3/);
  reset();
  write(join(stream, 'helper.ts'), 'window.fixtureStream = 2;');
  await prepare('admitted edit');
  assert.match(readFileSync(join(ui, UI_BROWSER_BUNDLE_PATHS.stream), 'utf8'), /fixtureStream=2/);
  assert.equal(counts.at(-1), 1);
  reset();
  assert.equal(existsSync(monaco), false);
  write(kit, 'export function installHappierHtmlKit(w) { w.fixtureKit = 2; }');
  write(join(stream, 'helper.ts'), 'window.fixtureStream = 1;');
  await prepare('guest edit');
  assert.match(readFileSync(guest, 'utf8'), /fixtureKit=2/);
  assert.equal(counts.at(-1), 1);
  reset();
  write(kit, 'export function installHappierHtmlKit(w) { w.fixtureKit = 1; }');
  const { renderIndexedBundledDeclaration } = await import('../../../../cli/src/plugins/projection/registry/builtIn/declarationAssetFormat.mjs');
  const publish = openableContentViewers => write(join(manifests, 'fixture.json'), renderIndexedBundledDeclaration({
    summary: { v: 1, inputHintsByActionId: {}, declarationDigest: 'a', canonicalDeclarationDigest: 'b',
      manifest: { id: 'fixture', contributes: { openableContentViewers } } },
    inputSchema: { valuesByActionId: {} }, resultSchema: { valuesByActionId: {} },
  }));
  publish([]);
  await prepare('unrelated manifest');
  assert.equal(counts.at(-1), 2, 'new paths invalidate browser resolution but leave the viewer loader current');
  reset();
  publish([{ id: 'sample', artifactKinds: ['fixture-kind'], browserEntry: './sample.ts' }]);
  await prepare('viewer added');
  assert.match(readFileSync(join(ui, UI_BROWSER_BUNDLE_PATHS.artifactViewerLoaders), 'utf8'), /fixture-kind/);
  assert.equal(counts.at(-1), 3);
  reset();
  await prepare('admitted installation', { installIdentity: 'second' });
  assert.equal(counts.at(-1), counts[0]);
  write(join(ui, 'sources/text/_all.ts'), "export const SUPPORTED_LANGUAGE_CODES = ['en', 'fr'];");
  write(join(ui, 'sources/text/translations/fr.ts'), "export const fr = { greeting: 'bonjour' };");
  write(join(ui, 'sources/text/bundledPluginTranslations/fr.generated.ts'), 'export const BUNDLED_PLUGIN_TRANSLATIONS = {};');
  await prepare('platform override', { profile: 'source-modules' });
  assert.equal(existsSync(monaco), true, 'other browser preparation retains the postinstall contract');
  assert.equal(existsSync(join(ui, SOURCE_UI_ASSET_OUTPUT_PATHS.locales)), true);
});

test('ordinary UI unit preparation leaves browser bundles to the package script', async t => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-ui-test-bundle-' });
  const ui = fixture.path('apps/ui');
  const bundles = join(ui, 'scripts/prepareUiBrowserBundles.mjs');
  mkdirSync(dirname(bundles), { recursive: true });
  for (const file of ['package.json', 'vitest.config.ts']) {
    cpSync(fileURLToPath(new URL(`../../../../ui/${file}`, import.meta.url)), join(ui, file));
  }
  // Launch the real producer through an alias, as on macOS (/var → /private/var).
  const alias = fixture.path('linked-ui');
  symlinkSync(ui, alias, 'junction');
  cpSync(fileURLToPath(new URL('../../../../ui/scripts/prepareUiBrowserBundles.mjs', import.meta.url)), bundles);
  for (const file of ['apps/ui/scripts/sourceUiAssetPaths.mjs', 'apps/ui/scripts/generateArtifactReadOnlyViewerLoaders.mjs',
    'apps/ui/tools/resolveUiPostinstallTasks.mjs', 'apps/ui/tools/postinstall/vendorMonaco.mjs',
    'apps/ui/tools/stream/buildStreamWebViewBundle.mjs', 'packages/plugin-sdk/scripts/buildHostedHtmlGuestBootstrap.mjs']) {
    mkdirSync(dirname(fixture.path(file)), { recursive: true });
    writeFileSync(fixture.path(file), `export * from ${JSON.stringify(new URL('../../../../../' + file, import.meta.url).href)};`);
  }
  for (const [file, contents] of [
    ['packages/plugin-sdk/src/ui/hostedHtmlGuestEntry.ts', 'window.fixtureGuest = true;'],
    ['packages/plugin-ui/src/hostedHtml/hostedHtmlKit.ts', 'export function installHappierHtmlKit() {}'],
    ['apps/ui/sources/components/stream/renderers/webview/entry.tsx', 'window.fixtureStream = true;'],
  ]) {
    mkdirSync(dirname(fixture.path(file)), { recursive: true });
    writeFileSync(fixture.path(file), contents);
  }
  const guest = join(ui, UI_BROWSER_BUNDLE_PATHS.hostedGuest);
  mkdirSync(dirname(guest), { recursive: true });
  mkdirSync(join(ui, 'sources/components/artifacts'), { recursive: true });
  const policy = await resolvePackageCommandPolicy(['pnpm', 'run', 'test:unit:local'],
    { cwd: ui, repoRoot: fixture.root });
  await prepareRemoteValidationWorkspace({ repoDir: fixture.root, componentRelativeDir: policy.component,
    validationKind: policy.kind, uiAssetPreparation: policy.uiAssetPreparation, focusedTest: true });
  assert.equal(existsSync(guest), false, 'the preparation must leave the build to the package command');
  execFileSync(process.execPath, [join(alias, 'scripts/prepareUiBrowserBundles.mjs')], { cwd: ui });
  assert.match(readFileSync(guest, 'utf8'), /fixtureGuest/);
  assert.match(readFileSync(join(ui, UI_BROWSER_BUNDLE_PATHS.stream), 'utf8'), /fixtureStream/);
});

test('source sync preserves usable worker-local UI assets while updating their authored inputs', async t => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-ui-asset-sync-' });
  const source = fixture.path('source');
  const mirror = fixture.path('mirror');
  const write = (path, contents) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, contents);
  };
  mkdirSync(source, { recursive: true });
  execFileSync('git', ['init', '--quiet', source]);
  write(join(source, '.gitignore'), `${DEV_TARGET_MUTAGEN_IGNORE_PATHS.join('\n')}\n`);
  write(fixture.path('empty-excludes'), '');
  const sourceFiles = [];
  const outputs = [];
  for (const [kind, output] of Object.entries(SOURCE_UI_ASSET_OUTPUT_PATHS)) {
    const outputPath = `apps/ui/${output}`;
    const assetPath = host => `apps/ui/.expo/hstack/${kind}/${host}.bundle`;
    for (const [root, host] of [[source, 'controller'], [mirror, 'worker']]) {
      const specifier = relative(dirname(outputPath), assetPath(host)).replaceAll('\\', '/');
      write(join(root, outputPath), `export const asset = require(${JSON.stringify(specifier)});\n`);
      write(join(root, assetPath(host)), `${kind} ${host} bundle`);
    }
    sourceFiles.push(outputPath, assetPath('controller'));
    outputs.push(outputPath);
    const declaration = outputPath.replace(/\.js$/u, '.d.ts');
    write(join(source, declaration), 'export declare const asset: number;\n');
    sourceFiles.push(declaration);
  }
  const translation = 'apps/ui/sources/text/translations/fr.ts';
  write(join(source, translation), "export const fr = { greeting: 'salut' };\n");
  sourceFiles.push(translation);
  // Mutagen uses Git-style ignores; let Git select the actual copy set, as in
  // mutagen_project.test.mjs, rather than duplicating its matcher in this test.
  const ignored = new Set(execFileSync('git', ['-C', source, '-c', `core.excludesFile=${fixture.path('empty-excludes')}`,
    'check-ignore', '--no-index', '--stdin', '-z'], {
    input: `${sourceFiles.join('\0')}\0`, encoding: 'utf8',
  }).split('\0').filter(Boolean));
  const copied = sourceFiles.filter(path => !ignored.has(path));
  for (const path of copied) {
    mkdirSync(dirname(join(mirror, path)), { recursive: true });
    cpSync(join(source, path), join(mirror, path));
  }
  for (const output of outputs) {
    const reference = /require\("([^"\n]+)"\)/u.exec(readFileSync(join(mirror, output), 'utf8'))[1];
    const bundle = join(dirname(join(mirror, output)), reference);
    assert.ok(existsSync(bundle), 'source sync must not replace worker references with absent controller bundles');
    assert.match(readFileSync(bundle, 'utf8'), /worker bundle/);
  }
  assert.equal(copied.length, outputs.length + 1, 'only authored declarations and the changed translation synchronize');
  assert.match(readFileSync(join(mirror, translation), 'utf8'), /salut/);
  for (const output of outputs) assert.ok(existsSync(join(mirror, output.replace(/\.js$/u, '.d.ts'))));
  assert.equal(existsSync(join(mirror, 'apps/ui/.expo/hstack/locales/controller.bundle')), false,
    'controller Expo output remains excluded');
});

// P03 ORCH 2026-11-16: each prepared asset is keyed by its own inputs (the
// bundler's dependency list), so an edit outside its import closure (another
// lane's temp tsconfig, Metro config) never forces a rebuild.
test('a focused rerun with unchanged asset inputs compiles nothing, even after unrelated package edits', async t => {
  if (!process.execArgv.includes('--experimental-test-module-mocks')) {
    // Node gates interception of the external compiler behind this process flag.
    t.diagnostic(execFileSync(process.execPath, ['--experimental-test-module-mocks', '--conditions=happier-source',
      '--test', '--test-name-pattern=' + t.name, fileURLToPath(import.meta.url)],
      { encoding: 'utf8', env: { ...process.env, NODE_TEST_CONTEXT: undefined } }));
    return;
  }
  t.mock.property(process, 'env', { ...process.env, HAPPIER_UI_VENDOR_WEB_ASSETS: '1' });
  delete process.env.HAPPIER_UI_POSTINSTALL_TASKS;
  delete process.env.HAPPIER_UI_POSTINSTALL_DEPENDENCIES_ONLY;
  const fixture = await createTempFixture(t, { prefix: 'hstack-ui-asset-closure-' });
  const ui = fixture.path('apps/ui');
  const write = (path, contents) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, contents);
  };
  write(join(ui, 'package.json'), '{"name":"@fixture/ui","type":"module"}');
  write(fixture.path('package.json'), '{"private":true,"type":"module"}');
  write(join(ui, 'sources/text/_all.ts'), "export const SUPPORTED_LANGUAGE_CODES = ['en', 'fr', 'zh-Hans'];");
  write(join(ui, 'sources/text/shared.ts'), "export const shared = 'shared';");
  for (const [language, host] of [['fr', 'fr'], ['zh-Hans', 'zhHans']]) {
    write(join(ui, 'sources/text/translations', language + '.ts'),
      `import { shared } from '../shared'; export const ${host} = { greeting: '${language}', shared };`);
    write(join(ui, 'sources/text/bundledPluginTranslations', language + '.generated.ts'),
      `export const BUNDLED_PLUGIN_TRANSLATIONS = { greeting: 'plugin-${language}' };`);
  }
  for (const entry of ['sources/sync/encryption/nativeCryptoWorker/webCryptoWorker.ts', 'sources/auth/password/passwordKdf.worker.ts',
    'sources/components/ui/code/highlighting/shiki/shiki.worker.ts', 'sources/components/atmosphere/atmosphere.worker.ts']) {
    write(join(ui, entry), 'globalThis.workerMarker = 1;');
  }
  writeGlyphFace(ui);
  write(join(ui, 'scripts/prepareSourceUiAssets.mjs'),
    `export * from ${JSON.stringify(new URL('../../../../ui/scripts/prepareSourceUiAssets.mjs', import.meta.url).href)};`);
  symlinkSync(fileURLToPath(new URL('../../../../../node_modules', import.meta.url)), join(ui, 'node_modules'), 'dir');
  // Files another lane edits all the time; none is read by an asset compiler.
  write(join(ui, 'tsconfig.lane.tmp.json'), '{"include":["a"]}');
  write(join(ui, 'metro.config.js'), 'export default {};');
  const workerEntry = join(ui, 'sources/components/atmosphere/atmosphere.worker.ts');
  const worker = join(ui, SOURCE_UI_ASSET_OUTPUT_PATHS.atmosphereWorker);
  const worklet = join(ui, SOURCE_UI_ASSET_OUTPUT_PATHS.atmosphereWorklet);
  // Observe real esbuild invocations and edit the input after the compiler has consumed it.
  const uiRequire = createRequire(new URL('../../../../ui/package.json', import.meta.url));
  const esbuildUrl = pathToFileURL(uiRequire.resolve('esbuild'));
  const esbuild = await import(esbuildUrl);
  const builds = { worklet: 0, worker: 0 };
  let sharedLocaleCompilations = 0;
  let editDuringBuild = true;
  const build = async options => {
    const result = await esbuild.build(options);
    if (result.metafile?.inputs['sources/text/shared.ts']) sharedLocaleCompilations++;
    if (options.stdin?.sourcefile === 'atmosphere-worklet-entry.js') builds.worklet++;
    if (options.entryPoints?.includes(workerEntry)) {
      builds.worker++;
      if (editDuringBuild) {
        editDuringBuild = false;
        write(workerEntry, 'globalThis.workerMarker = 3;');
      }
    }
    return result;
  };
  t.mock.module(esbuildUrl, { exports: { ...esbuild, build, default: { ...esbuild.default, build } } });
  const counts = [];
  t.mock.method(console, 'log', (...values) => {
    const match = /phase=source-asset-input-reuse compiled=(\d+)/u.exec(values.join(' '));
    if (match) counts.push(Number(match[1]));
  });
  const prepare = () => prepareRemoteValidationWorkspace({ repoDir: fixture.root, componentRelativeDir: 'apps/ui',
    validationKind: 'source-test', focusedTest: true });
  await prepare();
  assert.ok(counts[0] > 0, 'the cold run compiles its assets');
  for (const output of [SOURCE_UI_ASSET_OUTPUT_PATHS.locales, SOURCE_UI_ASSET_OUTPUT_PATHS.localesWeb]) {
    const map = join(ui, output);
    const entries = [...readFileSync(map, 'utf8').matchAll(/"([^"]+)": require\("([^"]+)"\)/gu)];
    assert.deepEqual(entries.map(([, language]) => language), ['fr', 'zh-Hans']);
    for (const [, language, specifier] of entries) {
      const source = readFileSync(join(dirname(map), specifier), 'utf8');
      assert.ok(source.includes('plugin-' + language), 'each standalone bundle includes its plugin translations');
    }
  }
  assert.equal(sharedLocaleCompilations, 2, 'compile shared locale inputs once for native and once for web');
  assert.deepEqual(builds, { worklet: 1, worker: 1 }, 'each cold atmosphere target compiles once');
  assert.match(readFileSync(worklet, 'utf8'), /createAtmosphereWorkletCore/);
  assert.match(readFileSync(worker, 'utf8'), /workerMarker=1/);
  await prepare();
  assert.match(readFileSync(worker, 'utf8'), /workerMarker=3/, 'the cold build must not certify bytes from before an edit');
  assert.deepEqual(builds, { worklet: 1, worker: 2 }, 'a worker edit keeps the unchanged worklet');
  await prepare();
  assert.equal(counts.at(-1), 0, 'a rerun with unchanged inputs does no preparation');
  write(join(ui, 'tsconfig.lane.tmp.json'), '{"include":["b"]}');
  write(join(ui, 'metro.config.js'), 'export default { changed: true };');
  await prepare();
  assert.equal(counts.at(-1), 0, 'edits outside every asset import closure keep the prepared assets');
  write(join(ui, 'sources/text/translations/fr.ts'), "export const fr = { greeting: 'salut' };");
  await prepare();
  assert.ok(counts.at(-1) > 0, 'an edit inside an asset import closure rebuilds it');
  assert.deepEqual(builds, { worklet: 1, worker: 2 }, 'warm and unrelated edits reuse both outputs');
  const removeOutput = output => {
    unlinkSync(output);
    unlinkSync(join(ui, '.expo/hstack/source-assets/source-assets', basename(output)));
  };
  for (const output of [worker, worklet]) {
    const before = readFileSync(output, 'utf8');
    removeOutput(output);
    await prepare();
    assert.equal(readFileSync(output, 'utf8'), before, 'a single missing output is restored');
  }
  assert.deepEqual(builds, { worklet: 2, worker: 3 }, 'each missing output recompiles independently');
  write(workerEntry, 'globalThis.workerMarker = 2;');
  editDuringBuild = true;
  await prepare();
  assert.match(readFileSync(worker, 'utf8'), /workerMarker=2/);
  await prepare();
  assert.match(readFileSync(worker, 'utf8'), /workerMarker=3/, 'the next preparation picks up an edit during compilation');
  assert.deepEqual(builds, { worklet: 2, worker: 5 }, 'the two worker edits reuse the worklet');
  removeOutput(worklet);
  process.env.HAPPIER_UI_VENDOR_WEB_ASSETS = '0';
  await prepare();
  assert.deepEqual(builds, { worklet: 3, worker: 5 }, 'native-only preparation omits the worker');
  process.env.HAPPIER_UI_VENDOR_WEB_ASSETS = '1';
  write(workerEntry, 'globalThis.workerMarker = 4;');
  editDuringBuild = true;
  await prepare();
  assert.match(readFileSync(worker, 'utf8'), /workerMarker=4/);
  await prepare();
  assert.match(readFileSync(worker, 'utf8'), /workerMarker=3/, 'new web inputs are observed before compilation');
  assert.deepEqual(builds, { worklet: 3, worker: 7 });
});

test('focused Node configs use authored translations while retaining generated UI imports', async t => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-node-locale-demand-' });
  const ui = fixture.path('apps/ui');
  const put = (path, contents) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, contents);
  };
  t.mock.property(process, 'env', { ...process.env, HAPPIER_UI_POSTINSTALL_TASKS: '["prepare-atmosphere-renderers","vendor-password-kdf-worker"]',
    HAPPIER_UI_VENDOR_WEB_ASSETS: '1', HAPPIER_UI_POSTINSTALL_DEPENDENCIES_ONLY: '0' });
  put(fixture.path('package.json'), '{"private":true,"type":"module"}');
  put(join(ui, 'package.json'), '{"name":"@fixture/ui","type":"module"}');
  symlinkSync(fileURLToPath(new URL('../../../../../node_modules', import.meta.url)), join(ui, 'node_modules'), 'dir');
  writeGlyphFace(ui);
  put(join(ui, 'sources/auth/password/passwordKdf.worker.ts'), 'globalThis.workerMarker = 1;');
  put(join(ui, 'sources/components/atmosphere/atmosphere.worker.ts'), 'globalThis.workerMarker = 2;');
  const publicWorker = join(ui, SOURCE_UI_ASSET_OUTPUT_PATHS.passwordKdfWorker);
  put(join(ui, 'scripts/prepareSourceUiAssets.mjs'),
    `export * from ${JSON.stringify(new URL('../../../../ui/scripts/prepareSourceUiAssets.mjs', import.meta.url).href)};`);
  const cli = 'apps/cli';
  const core = 'packages/tests';
  const unit = 'vitest.config.ts';
  const integration = 'vitest.source.integration.config.ts';
  const slow = 'vitest.core.slow.config.ts';
  const fast = 'vitest.core.fast.config.ts';
  for (const [component, config] of [[cli, unit], [cli, integration], [core, slow], [core, fast], ['apps/ui', unit]]) {
    put(fixture.path(component, config), readFileSync(new URL(`../../../../../${component}/${config}`, import.meta.url)));
  }
  const prepare = async (componentRelativeDir, args, env = process.env) => prepareRemoteValidationWorkspace({
    repoDir: fixture.root, componentRelativeDir, validationKind: 'source-test', focusedTest: true,
    vitestConfig: resolveDirectVitestConfig(args, componentRelativeDir),
    uiAssetPreparation: (await resolvePackageCommandPolicy(args, {
      repoRoot: fixture.root, cwd: fixture.path(componentRelativeDir), env,
    })).uiAssetPreparation,
  });
  const map = join(ui, SOURCE_UI_ASSET_OUTPUT_PATHS.locales);
  put(join(ui, 'sources/text/_all.ts'), "export const SUPPORTED_LANGUAGE_CODES = ['en', 'fr'];");
  put(join(ui, 'sources/text/translations/fr.ts'), "export const fr = { greeting: 'bonjour' };");
  put(join(ui, 'sources/text/bundledPluginTranslations/fr.generated.ts'), 'export const BUNDLED_PLUGIN_TRANSLATIONS = {};');
  // Node consumes the worklet and grammar inventory alongside authored copy.
  for (const [component, args] of [
    ['apps/ui', ['pnpm', 'exec', 'vitest', 'run', '--maxWorkers=1', 'sources/text/i18n.integrity.test.ts']],
    [cli, ['pnpm', 'exec', 'vitest', 'run', 'src/daemon/agentRuntime/nativeSessionMessaging.composed.test.ts']],
    [cli, ['vitest', 'run', '--config', integration]],
    [core, ['node', 'scripts/run-vitest-with-heartbeat.mjs', '--config=./' + slow]],
    [core, ['pnpm', 'exec', 'vitest', 'run', '--config', fast]],
  ]) {
    await prepare(component, args);
    assert.equal(existsSync(map), false);
    assert.equal(existsSync(join(ui, SOURCE_UI_ASSET_OUTPUT_PATHS.localesWeb)), false);
    if (component !== core) assert.equal(existsSync(publicWorker), false, 'Node tests do not serve public workers');
    assert.match(readFileSync(join(ui, SOURCE_UI_ASSET_OUTPUT_PATHS.atmosphereWorklet), 'utf8'), /createAtmosphereWorkletCore/);
    assert.match(readFileSync(join(ui, SOURCE_UI_ASSET_OUTPUT_PATHS.shiki), 'utf8'), /SHIKI_LANGUAGE_ASSETS/);
  }
  for (const [component, args] of [
    [core, ['sh', '-c', 'vitest run']],
    [cli, ['vitest', 'run', '--root=elsewhere']],
    [cli, ['pnpm', '--dir', '../other', 'exec', 'vitest', 'run']],
    [cli, ['vitest', 'run', '--config=../other/vitest.config.ts']],
    ['apps/ui', ['vitest', 'run', '--config=vitest.gesture-web.config.ts']],
  ]) {
    await prepare(component, args);
    const bundle = join(dirname(map), /require\("([^"\n]+)"\)/u.exec(readFileSync(map, 'utf8'))[1]);
    assert.match(readFileSync(bundle, 'utf8'), /bonjour/);
    assert.match(readFileSync(publicWorker, 'utf8'), /workerMarker=1/);
    unlinkSync(publicWorker);
    unlinkSync(map);
  }
  unlinkSync(join(ui, SOURCE_UI_ASSET_OUTPUT_PATHS.localesWeb));
  for (const [command, env] of [
    [['env', 'HAPPIER_UI_TEST_NATIVE_PLATFORM=ios', 'vitest', 'run']],
    [['vitest', 'run'], { HAPPIER_UI_TEST_REAL_EXPO_ROUTER: '1' }],
  ]) {
    await prepare('apps/ui', command, env);
    assert.match(readFileSync(map, 'utf8'), /locale\.bundle/);
    assert.match(readFileSync(join(ui, SOURCE_UI_ASSET_OUTPUT_PATHS.localesWeb), 'utf8'), /web\.locale\.bundle/);
    unlinkSync(map);
    unlinkSync(join(ui, SOURCE_UI_ASSET_OUTPUT_PATHS.localesWeb));
  }
});
