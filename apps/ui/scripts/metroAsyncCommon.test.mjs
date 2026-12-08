// @happier-test-preparation source
// Uses installed Expo/Metro sources and synthetic module graphs.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';

const require = createRequire(import.meta.url);
const { graphToSerialAssetsAsync } = require('@expo/metro-config/build/serializer/serializeChunks');
const { transformSync } = require('esbuild');
const { transformSync: transformFlow } = require('@babel/core');
const expoRoot = path.dirname(require.resolve('expo/package.json'));
const runtimeSource = transformFlow(readFileSync(require.resolve('metro-runtime/src/polyfills/require.js'), 'utf8'), {
  babelrc: false, configFile: false, plugins: [require.resolve('@babel/plugin-transform-flow-strip-types')],
}).code;

function makeModule(name, dependencies = [], body = 'exports.value = 41;') {
  const source = `__d(function(global, require, importDefault, importAll, module, exports, dependencies) { ${body} });`;
  return {
    path: `/serializer-fixture/${name}.js`,
    dependencies: new Map(dependencies.map(([name, asyncType = null], index) => [String(index), {
      absolutePath: `/serializer-fixture/${name}.js`, data: { name, data: { asyncType } },
    }])),
    output: [{ type: 'js/module', data: { code: source, lineCount: 1, map: [] } }],
    getSource: () => Buffer.from(source),
  };
}

function makeFixture({ nested = false, worker = false, sync = false } = {}) {
  const opening = 'exports.openA = () => global.asyncRequire(dependencies[0], dependencies.paths); exports.openB = () => global.asyncRequire(dependencies[1], dependencies.paths);';
  return [
    makeModule('index', nested ? [['library', 'async']] : [['a', 'async'], ['b', 'async'],
      ...(worker ? [['worker', 'worker']] : []), ...(sync ? [['shared']] : [])], nested
      ? 'exports.openLibrary = () => global.asyncRequire(dependencies[0], dependencies.paths);' : opening),
    ...(nested ? [makeModule('library', [['a', 'async'], ['b', 'async']], opening)] : []),
    makeModule('a', [['shared']], 'exports.value = require(dependencies[0]).value + 1;'),
    makeModule('b', [['shared']], 'exports.value = require(dependencies[0]).value + 2;'),
    makeModule('shared'),
    ...(worker ? [makeModule('worker', [['shared']], 'global.workerValue = require(dependencies[0]).value;')] : []),
  ];
}

async function serialize(modules) {
  const ids = new Map();
  const graph = { dependencies: new Map(modules.map(module => [module.path, module])),
    transformOptions: { platform: 'web', dev: false, customTransformOptions: { baseUrl: '/app' } } };
  const options = {
    projectRoot: '/serializer-fixture', serverRoot: '/serializer-fixture', dev: false,
    runModule: true, modulesOnly: false, includeAsyncPaths: false,
    processModuleFilter: () => true, shouldAddToIgnoreList: () => false,
    createModuleId: file => { if (!ids.has(file)) ids.set(file, ids.size); return ids.get(file); },
    getRunModuleStatement: id => `globalThis.entry = __r(${JSON.stringify(id)});`,
    serializerOptions: { splitChunks: true, exporting: true, includeSourceMaps: false },
  };
  const scripts = (await graphToSerialAssetsAsync({}, { includeSourceMaps: false, splitChunks: true },
    modules[0].path, [], graph, options)).artifacts.filter(asset => asset.type === 'js');
  // Emitted lazy-load maps are keyed by module id.
  return Object.assign(scripts, { moduleIds: ids });
}

function loadExpoModule(relativePath, runtimeRequire) {
  const source = transformSync(readFileSync(path.join(expoRoot, relativePath), 'utf8'), {
    loader: 'ts', format: 'cjs', target: 'es2022',
  }).code;
  const module = { exports: {} };
  vm.runInNewContext(`(function(module, exports, require) { ${source}\n})`, {
    __DEV__: false, __METRO_GLOBAL_PREFIX__: '',
  })(module, module.exports, runtimeRequire);
  return module.exports;
}

function makeRuntime(scripts, { failCommonOnce = false } = {}) {
  const context = vm.createContext({ __DEV__: false, __METRO_GLOBAL_PREFIX__: '', console });
  context.global = context;
  vm.runInContext(runtimeSource, context);
  const loads = [];
  let commonFailures = failCommonOnce ? 1 : 0;
  const boundary = { loadBundleAsync: async url => {
    loads.push(url);
    if (url.includes('__common') && commonFailures > 0) {
      commonFailures -= 1;
      throw new Error('fixture transport failed');
    }
    const artifact = scripts.find(asset => `/app/${asset.filename}` === url);
    assert.ok(artifact, `requested chunk must exist: ${url}`);
    vm.runInContext(artifact.source, context);
  } };
  const { buildAsyncRequire } = loadExpoModule('src/async-require/buildAsyncRequire.ts', name => {
    assert.equal(name, './loadBundle');
    return boundary;
  });
  context.__loadBundleAsync = buildAsyncRequire();
  // Use the real Expo import/prefetch entry and real Metro module registry;
  // only network delivery is replaced by the in-memory artifact boundary.
  const asyncSource = transformSync(readFileSync(path.join(expoRoot, 'src/async-require/asyncRequireModule.ts'), 'utf8'), {
    loader: 'ts', format: 'cjs', target: 'es2022',
  }).code;
  const asyncModule = { exports: {} };
  context.asyncModule = asyncModule;
  vm.runInContext(`(function(module, exports, require) { ${asyncSource}\n})(asyncModule, asyncModule.exports, __r);`, context);
  context.asyncRequire = asyncModule.exports;
  const loaded = new Set();
  function eagerLoad(artifact) {
    if (loaded.has(artifact.filename)) return;
    for (const filename of artifact.metadata.requires ?? []) eagerLoad(scripts.find(asset => asset.filename === filename));
    vm.runInContext(artifact.source, context);
    loaded.add(artifact.filename);
  }
  for (const artifact of scripts.filter(asset => !asset.metadata.isAsync)) eagerLoad(artifact);
  return { context, loads };
}

for (const nested of [false, true]) {
  test(`shared-only updates keep immutable cached chunks valid (nested=${nested})`, async () => {
    const before = await serialize(makeFixture({ nested }));
    const changed = makeFixture({ nested });
    const shared = changed.find(module => module.path.endsWith('/shared.js'));
    shared.output[0].data.code = shared.output[0].data.code.replace('41', '99');
    const after = await serialize(changed);
    const previousByFilename = new Map(before.map(asset => [asset.filename, asset]));
    for (const asset of after) {
      const previous = previousByFilename.get(asset.filename);
      if (previous) assert.equal(asset.source, previous.source,
        'an immutable chunk filename must never identify different bytes');
    }
    const cached = after.map(asset => previousByFilename.get(asset.filename) ?? asset);
    const runtime = makeRuntime(cached);
    const entry = nested ? await runtime.context.entry.openLibrary() : runtime.context.entry;
    assert.equal((await entry.openA()).value, 100);
    assert.equal(runtime.loads.filter(url => url.includes('__common')).length, 1);
  });

  test(`async-only shared code downloads once on demand before concurrent consumers (nested=${nested})`, async () => {
    const scripts = await serialize(makeFixture({ nested }));
    const eagerShared = scripts.filter(asset => !asset.metadata.isAsync)
      .flatMap(asset => asset.metadata.modulePaths).filter(file => file.endsWith('/shared.js'));
    assert.equal(eagerShared.length, 0, 'cold entry must download zero async-only shared modules');
    const runtime = makeRuntime(scripts);
    assert.equal(runtime.loads.length, 0, 'cold entry does not fetch lazy chunks');
    const entry = nested ? await runtime.context.entry.openLibrary() : runtime.context.entry;
    if (nested) assert.equal(runtime.loads.some(url => url.includes('__common')), false);
    const [a, b] = await Promise.all([entry.openA(), entry.openB()]);
    assert.equal(a.value, 42);
    assert.equal(b.value, 43);
    assert.equal(runtime.loads.filter(url => url.includes('__common')).length, 1,
      'two consumers download their shared code once');
    await entry.openA();
    assert.equal(runtime.loads.filter(url => url.includes('__common')).length, 1);
  });
}

test('failed common download rejects before consumer download and a user retry succeeds', async () => {
  const scripts = await serialize(makeFixture());
  const runtime = makeRuntime(scripts, { failCommonOnce: true });
  await assert.rejects(runtime.context.entry.openA(), /fixture transport failed/);
  assert.equal(runtime.loads.length, 1, 'consumer is not downloaded after its prerequisite failed');
  assert.equal((await runtime.context.entry.openA()).value, 42);
  assert.equal(runtime.loads.filter(url => url.includes('__common')).length, 2);
});

test('worker URLs stay strings and worker synchronous dependencies remain in its own realm', async () => {
  const scripts = await serialize(makeFixture({ worker: true }));
  const worker = scripts.find(asset => asset.metadata.modulePaths.includes('/serializer-fixture/worker.js'));
  assert.ok(worker.metadata.modulePaths.includes('/serializer-fixture/shared.js'));
  assert.equal(worker.metadata.requires.some(filename => filename.includes('__common')), false);
  const entry = scripts.find(asset => asset.metadata.modulePaths.includes('/serializer-fixture/index.js'));
  const workerMapping = Object.values(entry.metadata.paths).flatMap(paths => Object.values(paths))
    .find(value => typeof value === 'string' && value.endsWith(worker.filename));
  assert.equal(typeof workerMapping, 'string');
  const isolated = makeRuntime([]).context;
  vm.runInContext(worker.source, isolated);
  assert.equal(isolated.workerValue, 41);
});

test('genuinely synchronous shared modules remain eager and ordinary lazy mappings stay strings', async () => {
  const scripts = await serialize(makeFixture({ sync: true }));
  assert.equal(scripts.filter(asset => !asset.metadata.isAsync).flatMap(asset => asset.metadata.modulePaths)
    .filter(file => file.endsWith('/shared.js')).length, 1);
  for (const script of scripts) for (const paths of Object.values(script.metadata.paths)) {
    for (const value of Object.values(paths)) assert.equal(typeof value, 'string');
  }
  const runtime = makeRuntime(scripts);
  assert.equal((await runtime.context.entry.openA()).value, 42);
});

/** Code above any shared-chunk size floor, so each consumer-set group is its own chunk. */
const paddedBody = (tag) => `exports.value = 1; exports.pad = ${JSON.stringify(tag.repeat(Math.ceil(4_000_000 / tag.length)))};`;
const sharedSplitFixture = () => [
  makeModule('index', [['_layout', 'async'], ['a', 'async'], ['b', 'async'], ['c', 'async']],
    'exports.openLayout = () => global.asyncRequire(dependencies[0], dependencies.paths);'
    + ' exports.openA = () => global.asyncRequire(dependencies[1], dependencies.paths);'
    + ' exports.openB = () => global.asyncRequire(dependencies[2], dependencies.paths);'
    + ' exports.openC = () => global.asyncRequire(dependencies[3], dependencies.paths);'),
  makeModule('_layout', [['chrome']], 'exports.value = require(dependencies[0]).value;'),
  makeModule('a', [['chrome'], ['ab']], 'exports.value = require(dependencies[0]).value + require(dependencies[1]).value;'),
  makeModule('b', [['ab'], ['bc']], 'exports.value = require(dependencies[0]).value + require(dependencies[1]).value;'),
  makeModule('c', [['bc']], 'exports.value = require(dependencies[0]).value;'),
  makeModule('chrome', [], paddedBody('chrome')),
  makeModule('ab', [], paddedBody('ab')),
  makeModule('bc', [], paddedBody('bc')),
];
const chunkOf = (scripts, name) => scripts.find(asset => asset.metadata.modulePaths.includes(`/serializer-fixture/${name}.js`));

test('an async chunk downloads only the shared code its own modules use, each shared module in one chunk', async () => {
  const scripts = await serialize(sharedSplitFixture());
  const definitions = scripts.flatMap(asset => asset.metadata.modulePaths);
  assert.equal(new Set(definitions).size, definitions.length, 'no module is emitted twice');
  const runtime = makeRuntime(scripts);
  assert.equal((await runtime.context.entry.openA()).value, 2);
  assert.equal(runtime.loads.some(url => url.endsWith(chunkOf(scripts, 'bc').filename)), false,
    'a route never downloads code only other routes share');
  assert.equal((await runtime.context.entry.openB()).value, 2);
  assert.equal(runtime.loads.filter(url => url.endsWith(chunkOf(scripts, 'ab').filename)).length, 1,
    'shared code a route already loaded is not downloaded again');
});

/**
 * A route opened lazily that other routes also import synchronously: its module lands in a shared chunk, and its own
 * code requires a second shared chunk with a different consumer set (cut 71: a Session route's provider).
 */
const lazySharedTargetFixture = () => [
  makeModule('index', [['a', 'async'], ['b', 'async'], ['t', 'async'], ['c', 'async']],
    'exports.openA = () => global.asyncRequire(dependencies[0], dependencies.paths);'
    + ' exports.openB = () => global.asyncRequire(dependencies[1], dependencies.paths);'
    + ' exports.openT = () => global.asyncRequire(dependencies[2], dependencies.paths);'
    + ' exports.openC = () => global.asyncRequire(dependencies[3], dependencies.paths);'),
  makeModule('a', [['t']], 'exports.value = require(dependencies[0]).value;'),
  makeModule('b', [['t']], 'exports.value = require(dependencies[0]).value;'),
  makeModule('c', [['v']], 'exports.value = require(dependencies[0]).value;'),
  makeModule('t', [['v']], `exports.value = require(dependencies[0]).value + 1; exports.pad = ${JSON.stringify('t'.repeat(4_000_000))};`),
  makeModule('v', [], paddedBody('v')),
];

/**
 * Every lazy load the serializer emitted must fetch, with the scripts the document already ran, every chunk that
 * defines a module its target requires synchronously, transitively. Walks each emitted async path against the
 * emitted chunk map.
 */
function assertEveryAsyncLoadDefinesItsClosure(modules, scripts) {
  const byPath = new Map(modules.map(module => [module.path, module]));
  const base = filename => filename.slice(filename.lastIndexOf('/') + 1);
  // A worker keeps its own copy of shared modules (its own realm), so a module may be defined by several chunks.
  const chunksByModule = new Map();
  for (const asset of scripts) for (const file of asset.metadata.modulePaths) {
    chunksByModule.set(file, [...(chunksByModule.get(file) ?? []), base(asset.filename)]);
  }
  const documentChunks = scripts.filter(asset => !asset.metadata.isAsync).map(asset => base(asset.filename));
  const pathById = new Map([...scripts.moduleIds].map(([file, id]) => [String(id), file]));
  let edges = 0;
  for (const script of scripts) for (const mapping of Object.values(script.metadata.paths ?? {})) {
    for (const [targetId, value] of Object.entries(mapping)) {
      const target = pathById.get(targetId) ?? targetId;
      const fetched = (Array.isArray(value) ? value : [value]).map(base);
      const loaded = new Set([...documentChunks, base(script.filename), ...fetched]);
      const pending = [target];
      const seen = new Set();
      while (pending.length) {
        const file = pending.pop();
        if (seen.has(file)) continue;
        seen.add(file);
        assert.ok((chunksByModule.get(file) ?? []).some(chunk => loaded.has(chunk)),
          `loading ${target} from ${script.filename} fetches ${fetched.join(', ')} but ${file} is defined in ${chunksByModule.get(file)}`);
        assert.ok(byPath.has(file), `emitted lazy load names unknown module ${file}`);
        for (const dependency of byPath.get(file).dependencies.values()) {
          if (!dependency.data.data.asyncType) pending.push(dependency.absolutePath);
        }
      }
      edges += 1;
    }
  }
  return edges;
}

test('a lazily opened route that other routes import synchronously loads every shared chunk its code requires', async () => {
  const scripts = await serialize(lazySharedTargetFixture());
  const runtime = makeRuntime(scripts);
  assert.equal((await runtime.context.entry.openT()).value, 2);
  assert.equal((await runtime.context.entry.openA()).value, 2);
});

test('every emitted lazy load fetches the chunks defining its whole synchronous closure', async () => {
  const fixtures = [makeFixture(), makeFixture({ nested: true }), makeFixture({ worker: true }), makeFixture({ sync: true }),
    sharedSplitFixture(), lazySharedTargetFixture()];
  for (const modules of fixtures) {
    assert.ok(assertEveryAsyncLoadDefinesItsClosure(modules, await serialize(modules)) > 0);
  }
});

test('production SPA HTML preloads the shared code route layouts require without eagerly executing it', async () => {
  const { serializeHtmlWithAssets } = require('@expo/cli/build/src/start/server/metro/serializeHtml');
  const resources = await serialize(sharedSplitFixture());
  const chrome = chunkOf(resources, 'chrome');
  const routeOnly = chunkOf(resources, 'bc');
  assert.ok(chrome && routeOnly && chrome !== routeOnly);
  const params = { resources, template: '<html><head></head><body></body></html>', baseUrl: '/app' };
  const html = serializeHtmlWithAssets({ ...params, isExporting: true });
  const chromeUrl = `/app/${chrome.filename}`;
  assert.match(html.slice(0, html.indexOf('</head>')), /<link rel="preload" [^>]+as="script"/);
  assert.ok(html.includes(`href="${chromeUrl}"`));
  assert.ok(!html.includes(`<script src="${chromeUrl}"`));
  assert.ok(!html.includes(`href="/app/${routeOnly.filename}"`), 'shared code only some routes use is not preloaded');
  assert.ok(!serializeHtmlWithAssets({ ...params, isExporting: false, devBundleUrl: '/index.bundle' }).includes(chromeUrl));
});

/** The fixture graph through the app's configured serializer: the same path an export takes, plugins included. */
async function serializeThroughAppConfig({ platform, dev = false }) {
  const { serializer } = require('../metro.config.js');
  const modules = [makeModule('index', [['a', 'async'], ['worker', 'worker']], 'global.entryRan = true;'),
    makeModule('a', [['shared']]), makeModule('shared'), makeModule('worker', [['shared']])];
  const ids = new Map();
  const graph = { dependencies: new Map(modules.map(module => [module.path, module])), entryPoints: new Set([modules[0].path]),
    transformOptions: { platform, dev, customTransformOptions: { baseUrl: '/app' } } };
  const { artifacts } = await serializer.customSerializer(modules[0].path, [], graph, {
    projectRoot: '/serializer-fixture', serverRoot: '/serializer-fixture', dev,
    runModule: true, modulesOnly: false, includeAsyncPaths: false,
    processModuleFilter: () => true, shouldAddToIgnoreList: () => false,
    createModuleId: file => { if (!ids.has(file)) ids.set(file, ids.size); return ids.get(file); },
    getRunModuleStatement: id => `__r(${JSON.stringify(id)});`,
    sourceMapUrl: 'https://app.test/app/index.js.map',
    serializerOptions: { output: 'static', splitChunks: true, exporting: true, includeSourceMaps: true },
  });
  return artifacts.filter(asset => asset.type === 'js');
}

/** Runs one emitted script the way a document does; resolves whether its entry module ran before the script returned. */
function runScript(script, { url, document }) {
  // Development web scripts open with Expo's environment prelude.
  const context = vm.createContext({ __DEV__: false, __METRO_GLOBAL_PREFIX__: '', console, queueMicrotask, document, process: { env: {} } });
  context.global = context;
  vm.runInContext(runtimeSource, context);
  vm.runInContext(script.source, context, { filename: url });
  return { context, ranAtTopLevel: context.entryRan === true };
}

const debugIdOf = script => script.source.match(/^\/\/# debugId=(.+)$/m)?.[1];

test('an exported web entry evaluates its modules from a microtask; native and development entries stay at top level', async () => {
  const entryOf = scripts => scripts.find(script => script.metadata.modulePaths.includes('/serializer-fixture/index.js'));
  const web = runScript(entryOf(await serializeThroughAppConfig({ platform: 'web' })), { url: 'evaluator.js' });
  assert.equal(web.ranAtTopLevel, false, 'the web entry must not evaluate modules under its own top-level frame');
  await null;
  assert.equal(web.context.entryRan, true, 'the deferred entry runs before any other task');

  for (const variant of [{ platform: 'ios' }, { platform: 'android' }, { platform: 'web', dev: true }]) {
    const entry = entryOf(await serializeThroughAppConfig(variant));
    assert.equal(runScript(entry, { url: 'evaluator.js' }).ranAtTopLevel, true, JSON.stringify(variant));
  }
});

test('every exported web script registers its debug id under the URL Sentry resolves for its frames; native keeps the Sentry registration', async t => {
  const sentryRequire = createRequire(require.resolve('@sentry/react-native/package.json'));
  const { getFilenameToDebugIdMap } = sentryRequire('@sentry/core');
  const { defaultStackParser } = sentryRequire('@sentry/react');
  const { createDebugIdSnippet } = require('@sentry/react-native/dist/js/tools/utils');
  t.after(() => { delete globalThis._sentryDebugIds; });

  const scripts = await serializeThroughAppConfig({ platform: 'web' });
  assert.ok(scripts.length >= 3, 'fixture emits entry, lazy and worker scripts');
  const expected = {};
  globalThis._sentryDebugIds = {};
  for (const script of scripts) {
    const url = `https://app.test/app/${script.filename}`;
    assert.ok(debugIdOf(script), `${script.filename} carries the debug id its source map is uploaded under`);
    expected[url] = debugIdOf(script);
    // A worker has no script element; there the registration keeps the captured stack, whose frame is its own URL.
    const isWorker = script.metadata.modulePaths.includes('/serializer-fixture/worker.js');
    const { context } = runScript(script, isWorker ? { url } : { url: 'evaluator.js', document: { currentScript: { src: url } } });
    Object.assign(globalThis._sentryDebugIds, context._sentryDebugIds);
  }
  assert.deepEqual(getFilenameToDebugIdMap(defaultStackParser), expected);

  for (const script of await serializeThroughAppConfig({ platform: 'ios' })) {
    assert.ok(script.source.includes(createDebugIdSnippet(debugIdOf(script))), `${script.filename} keeps Sentry's own registration`);
  }
});

test('production web export narrows document script preloads to root/group layouts and omits nested feature layouts (W24-D)', async () => {
  const { serializer } = require('../metro.config.js');
  const { serializeHtmlWithAssets } = require('@expo/cli/build/src/start/server/metro/serializeHtml');
  const modules = [
    makeModule('index', [
      ['sources/app/_layout', 'async'],
      ['sources/app/(app)/_layout', 'async'],
      ['sources/app/(app)/settings/_layout', 'async'],
      ['sources/app/(app)/dev/_layout', 'async'],
      ['sources/app/(app)/settings/page', 'async'],
      ['sources/app/(app)/dev/page', 'async'],
      ['sources/app/(app)/home', 'async'],
    ], 'global.entryRan = true;'),
    makeModule('sources/app/_layout', [['rootShared']]),
    makeModule('sources/app/(app)/_layout', [['shellShared']]),
    makeModule('sources/app/(app)/home', [['rootShared'], ['shellShared']]),
    makeModule('sources/app/(app)/settings/_layout', [['settingsShared']]),
    makeModule('sources/app/(app)/settings/page', [['settingsShared']]),
    makeModule('sources/app/(app)/dev/_layout', [['devShared']]),
    makeModule('sources/app/(app)/dev/page', [['devShared']]),
    makeModule('rootShared', [], paddedBody('rootShared')),
    makeModule('shellShared', [], paddedBody('shellShared')),
    makeModule('settingsShared', [], paddedBody('settingsShared')),
    makeModule('devShared', [], paddedBody('devShared')),
  ];
  const ids = new Map();
  const graph = {
    dependencies: new Map(modules.map((module) => [module.path, module])),
    entryPoints: new Set([modules[0].path]),
    transformOptions: { platform: 'web', dev: false, customTransformOptions: { baseUrl: '/app' } },
  };
  const { artifacts } = await serializer.customSerializer(modules[0].path, [], graph, {
    projectRoot: '/serializer-fixture', serverRoot: '/serializer-fixture', dev: false,
    runModule: true, modulesOnly: false, includeAsyncPaths: false,
    processModuleFilter: () => true, shouldAddToIgnoreList: () => false,
    createModuleId: (file) => { if (!ids.has(file)) ids.set(file, ids.size); return ids.get(file); },
    getRunModuleStatement: (id) => `__r(${JSON.stringify(id)});`,
    sourceMapUrl: 'https://app.test/app/index.js.map',
    serializerOptions: { output: 'static', splitChunks: true, exporting: true, includeSourceMaps: false },
  });
  const jsAssets = artifacts.filter((asset) => asset.type === 'js');
  const rootShared = chunkOf(jsAssets, 'rootShared');
  const shellShared = chunkOf(jsAssets, 'shellShared');
  const settingsShared = chunkOf(jsAssets, 'settingsShared');
  const devShared = chunkOf(jsAssets, 'devShared');
  assert.ok(rootShared && shellShared && settingsShared && devShared);

  const html = serializeHtmlWithAssets({
    resources: jsAssets,
    template: '<html><head></head><body></body></html>',
    baseUrl: '/app',
    isExporting: true,
  });
  const head = html.slice(0, html.indexOf('</head>'));
  assert.ok(head.includes(`href="/app/${rootShared.filename}"`), 'root _layout shared chunk stays preloaded');
  assert.ok(head.includes(`href="/app/${shellShared.filename}"`), 'app group (app)/_layout shared chunk stays preloaded');
  assert.ok(!head.includes(`href="/app/${settingsShared.filename}"`), 'nested settings/_layout shared chunk must NOT be preloaded on cold boot');
  assert.ok(!head.includes(`href="/app/${devShared.filename}"`), 'nested dev/_layout shared chunk must NOT be preloaded on cold boot');
});
