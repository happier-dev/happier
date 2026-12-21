// @happier-test-preparation source
import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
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
  for (const [component, config] of [[cli, unit], [cli, integration], [core, slow], ['apps/ui', unit]]) {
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
