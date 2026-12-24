// @happier-test-preparation source
import '../../../../../packages/cli-common/registerSourceRuntime.mjs';
import assert from 'node:assert/strict';
import { chmod, mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';

import { createTempFixture } from '../../testkit/core/temp_fixture.mjs';
import { readSourceCaptureBuildInputs } from '../../build/source_revision.mjs';
import { createDevServerReloadDescriptors } from '../dev/server.mjs';
import { captureBuildInputFiles, readBuildInputIdentity } from '../../../../../scripts/workspaces/buildInputConvergence.mjs';
import { createWorkspaceBuildInputIgnorePath, readSourceComponentBuildInputs, readSourcePluginUiBuildInputs, readSourcePluginUiBuildInputRecord, readWorkspaceBuildInputs, resolveWorkspaceBuildInputWatchPaths } from './workspaceBuildInputs.mjs';
import { SOURCE_UI_ASSET_OUTPUT_PATHS, SOURCE_UI_ASSET_RECORD_FILENAME } from '../../../../ui/scripts/sourceUiAssetPaths.mjs';
import { PUBLIC_SHARE_DECLARATIVE_VIEWER_PATH } from '../../../../server/scripts/publicRendererAssetPaths.mjs';

async function writeServerViewerFixture(t, viewer) {
  const fixture = await createTempFixture(t, { prefix: 'happier-public-viewer-source-' });
  for (const [path, content] of Object.entries({
    'package.json': '{"workspaces":["apps/*"]}',
    'pnpm-workspace.yaml': 'packages:\n  - apps/*\n',
    'apps/server/package.json': '{"name":"@happier-dev/server"}',
    'apps/server/scripts/buildPublicShareViewer.mjs': 'export {};',
    'apps/server/scripts/preparePublicRendererAssets.mjs': 'export {};',
    'apps/server/tsconfig.publicViewer.json': '{"compilerOptions":{"paths":{"@/*":["../ui/sources/*"]}}}',
    'apps/ui/sources/viewerText.ts': 'export const copy = "before";',
    'apps/server/generated/client.mjs': 'export const built = true;',
    [`apps/server/${PUBLIC_SHARE_DECLARATIVE_VIEWER_PATH}`]: viewer,
  })) {
    await mkdir(dirname(fixture.path(path)), { recursive: true });
    await writeFile(fixture.path(path), content);
  }
  return fixture;
}

test('pinned server capture uses its selected viewer membership and keeps host output', async t => {
  const fixture = await writeServerViewerFixture(t, 'export { copy } from "@/viewerText";');
  const viewer = `apps/server/${PUBLIC_SHARE_DECLARATIVE_VIEWER_PATH}`;
  const selected = { files: [viewer, 'apps/ui/sources/selectedText.ts'], workspaceDirs: ['apps/server'] };
  await unlink(fixture.path(viewer));
  const result = await readSourceCaptureBuildInputs({ repoDir: fixture.root, component: 'server', descriptor: {
    inputsByComponent: { server: selected },
    tree: Object.fromEntries([...selected.files, 'apps/ui/sources/viewerText.ts'].map(path => [path, {}])),
    overlay: {},
  } });
  assert.ok(result.files.includes('apps/ui/sources/selectedText.ts'));
  assert.ok(result.files.includes('apps/server/generated/client.mjs'));
  assert.equal(result.files.includes('apps/ui/sources/viewerText.ts'), false);
  assert.deepEqual(result.workspaceDirs, selected.workspaceDirs);
});

test('live server reload detects an edit confined to a public viewer app alias', async t => {
  const fixture = await writeServerViewerFixture(t, 'export { copy } from "@/viewerText";');
  const textPath = fixture.path('apps/ui/sources/viewerText.ts');
  const descriptors = await createDevServerReloadDescriptors({ serverDir: fixture.path('apps/server') });
  const watcher = descriptors.find(descriptor => descriptor.target === 'server' && descriptor.paths.includes(textPath));
  assert.ok(watcher, 'the server reload coordinator must watch the viewer app alias');
  const before = await watcher.readSignatureAsync();
  await writeFile(textPath, 'export const copy = "after the edit";');
  assert.notEqual(await watcher.readSignatureAsync(), before);
});

test('server inventory exposes inputs for repair when a viewer import is incomplete', async t => {
  const fixture = await writeServerViewerFixture(t, 'export { copy } from "@/viewerText"; import "./missing";');
  const { files } = await readSourceComponentBuildInputs({ repoDir: fixture.root, component: 'server' });
  assert.ok(files.includes('apps/ui/sources/viewerText.ts'));
});

// 2026-12-24: the repo-dev launcher read the inputs of three components on its own thread while it
// served the Home's proxy, and every connected daemon lost the Home for 47 s.
test('reading component inputs leaves the caller free to serve requests', async t => {
  const fixture = await writeServerViewerFixture(t, 'export { copy } from "@/viewerText";');
  const modules = Array.from({ length: 1_500 }, (_, index) => `apps/server/sources/many/module${index}.ts`);
  await mkdir(fixture.path('apps/server/sources/many'), { recursive: true });
  await Promise.all(modules.map((path, index) => writeFile(fixture.path(path),
    `import { value } from './module${(index + 1) % modules.length}';\n// import and require are only words here\n`.repeat(40))));
  const started = performance.now();
  let last = started;
  let longestStallMs = 0;
  const tick = () => { const now = performance.now(); longestStallMs = Math.max(longestStallMs, now - last); last = now; };
  const ticks = setInterval(tick, 5);
  const { files } = await readSourceComponentBuildInputs({ repoDir: fixture.root, component: 'server' })
    .finally(() => { clearInterval(ticks); tick(); });
  const elapsedMs = last - started;
  assert.ok(modules.every(path => files.includes(path)));
  assert.ok(longestStallMs < elapsedMs / 2,
    `the caller stood still for ${Math.round(longestStallMs)} of ${Math.round(elapsedMs)} ms`);
});

test('a component input failure keeps the type and code its caller decides on', async t => {
  const fixture = await writeServerViewerFixture(t, 'export { copy } from "@/viewerText";');
  await writeFile(fixture.path('apps/server/package.json'), '{"name":');
  await assert.rejects(readSourceComponentBuildInputs({ repoDir: fixture.root, component: 'server' }), SyntaxError);
  await unlink(fixture.path('apps/server/package.json'));
  await mkdir(fixture.path('apps/server/package.json'));
  await assert.rejects(readSourceComponentBuildInputs({ repoDir: fixture.root, component: 'server' }), { code: 'EISDIR' });
});

test('workspace capture retains declared testkit source exports and their local fixture closure', async t => {
  const fixture = await createTempFixture(t, { prefix: 'happier-exported-testkit-inputs-' });
  const root = fixture.path('package');
  const entry = 'src/triage/testkit/taskWrites.test-support.ts';
  const helper = 'src/triage/__fixtures__/taskValue.ts';
  const aliasedHelper = 'src/triage/__fixtures__/aliasedValue.ts';
  const privateSpec = 'src/triage/testkit/private.test.ts';
  const sources = {
    'package.json': JSON.stringify({ name: '@fixture/exported-testkit', files: ['src', 'dist'], exports: {
      './testkit': { 'happier-source': `./${entry}`, types: './dist/triage/testkit/taskWrites.test-support.d.ts',
        default: './dist/triage/testkit/taskWrites.test-support.js' },
    } }),
    [entry]: 'export { value } from "../__fixtures__/taskValue.js";',
    'tsconfig.json': JSON.stringify({ compilerOptions: { baseUrl: '.', paths: { '#fixture/*': ['src/triage/__fixtures__/*'] } } }),
    [helper]: 'export { value } from "#fixture/aliasedValue";',
    [aliasedHelper]: 'export const value: string = "before";',
    [privateSpec]: 'throw new Error("private test must not enter capture");',
  };
  for (const [path, source] of Object.entries(sources)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), source);
  }
  for (const includeShippedFiles of [false, true]) {
    const inputs = readWorkspaceBuildInputs(root, { includeShippedFiles });
    assert.ok(inputs.includes(entry), 'declared authored export must survive test-name filtering');
    assert.ok(inputs.includes(helper), 'the exported leaf needs its imported source fixture');
    assert.ok(inputs.includes(aliasedHelper), 'package-local aliases retain their consumed fixture');
    assert.equal(inputs.includes(privateSpec), false, 'unconsumed private tests stay excluded');
  }
  const ignore = createWorkspaceBuildInputIgnorePath(root);
  assert.equal(ignore(join(root, entry)), false);
  assert.equal(ignore(join(root, helper)), false);
  assert.equal(ignore(dirname(join(root, entry))), false, 'recursive watching must reach the admitted leaf');
  assert.equal(ignore(dirname(join(root, helper))), false);
  assert.equal(ignore(join(root, privateSpec)), true);
  const captureDir = fixture.path('capture');
  const captured = await captureBuildInputFiles({ sourceDir: root, captureDir,
    readPaths: () => readWorkspaceBuildInputs(root, { includeShippedFiles: true }) });
  assert.equal(await readFile(join(captureDir, helper), 'utf8'), sources[helper]);
  assert.equal(captured.files.includes(privateSpec), false);
  const initial = await readBuildInputIdentity({ sourceDir: root, files: captured.files });
  await writeFile(join(root, privateSpec), 'throw new Error("private edit");');
  assert.equal(await readBuildInputIdentity({ sourceDir: root, files: captured.files }), initial);
  await writeFile(join(root, aliasedHelper), 'export const value: string = "after";');
  assert.notEqual(await readBuildInputIdentity({ sourceDir: root, files: captured.files }), initial,
    'editing the consumed fixture must invalidate admission and capture identity');
});

test('workspace capture respects private null subpaths beneath wildcard source exports', async t => {
  const fixture = await createTempFixture(t, { prefix: 'happier-private-export-inputs-' });
  const root = fixture.path('package');
  await mkdir(join(root, 'src', '__fixtures__'), { recursive: true });
  await writeFile(join(root, 'package.json'), JSON.stringify({ exports: {
    './*': { 'happier-source': './src/*.ts', default: './dist/*.js' },
    './*.test': null,
    './__fixtures__/*': null,
  } }));
  await writeFile(join(root, 'src', 'public.ts'), 'export const value = true;');
  await writeFile(join(root, 'src', 'private.test.ts'), 'import "./__fixtures__/private.js";');
  await writeFile(join(root, 'src', '__fixtures__', 'private.ts'), 'throw new Error("private fixture");');
  const files = readWorkspaceBuildInputs(root, { includeShippedFiles: true });
  assert.ok(files.includes('src/public.ts'));
  assert.equal(files.includes('src/private.test.ts'), false, 'null export selection excludes the private spec');
  assert.equal(files.includes('src/__fixtures__/private.ts'), false, 'the excluded spec cannot admit its private fixture');
});

test('plugin UI inputs follow consumed workspace files instead of dependency package membership', async t => {
  const fixture = await createTempFixture(t, { prefix: 'happier-ui-graph-inputs-' });
  for (const [directory, manifest, sources] of [
    ['packages/plugins/fixture', { name: '@happier-dev/plugins-fixture',
      dependencies: { '@fixture/shared': '*' }, exports: { './manifest': './src/manifest.ts', './happier-plugin-ui/panel': './src/panel.ts' } },
    { 'src/panel.ts': 'import "./sideEffect.js"; export { value } from "@fixture/shared/ui"; export { host } from "@happier-dev/plugin-sdk";',
      'src/sideEffect.ts': 'globalThis.fixtureSideEffect = true;',
      'src/manifest.ts': 'export { host as PLUGIN_MANIFEST } from "@happier-dev/plugin-sdk";',
      'src/daemon.ts': 'export const backend = true;' }],
    ['packages/plugin-sdk', { name: '@happier-dev/plugin-sdk', exports: { '.': './src/index.ts' } },
    { 'src/index.ts': 'export const host = "provided by the app";' }],
    ['packages/shared', { name: '@fixture/shared', exports: {
      './ui': { 'happier-source': './src/ui.ts' } } },
    { 'src/ui.ts': 'export const value = true;', 'src/machines/managed/provisioners.ts': 'export const unrelated = true;' }],
  ]) {
    await mkdir(fixture.path(directory), { recursive: true });
    await writeFile(fixture.path(`${directory}/package.json`), JSON.stringify(manifest));
    for (const [path, source] of Object.entries(sources)) {
      await mkdir(dirname(fixture.path(`${directory}/${path}`)), { recursive: true });
      await writeFile(fixture.path(`${directory}/${path}`), source);
    }
  }
  const options = { repoDir: fixture.root, pluginDirectory: 'fixture' };
  const files = await readSourcePluginUiBuildInputs(options);
  assert.ok(files.includes('packages/shared/src/ui.ts'), 'a real shared UI input remains observable');
  assert.ok(files.includes('packages/shared/package.json'), 'consumed export resolution remains an input');
  assert.ok(files.includes('packages/plugins/fixture/src/panel.ts'), 'code-free reexport ancestors choose executable dependency targets');
  assert.ok(files.includes('packages/plugins/fixture/src/sideEffect.ts'), 'side-effect-only modules remain executable artifact inputs');
  assert.equal(files.includes('packages/plugin-sdk/src/index.ts'), false,
    'host-provided modules and evaluated manifest source are not compiled artifact inputs');
  assert.equal(files.includes('packages/shared/src/machines/managed/provisioners.ts'), false,
    'an unrelated file in a consumed package must not invalidate plugin UI');
  const inventory = await readSourcePluginUiBuildInputs({ ...options, inventory: true });
  assert.ok(inventory.includes('packages/plugins/fixture/src/manifest.ts'), 'inventory observation retains authored manifests');
  assert.ok(inventory.includes('packages/plugin-sdk/src/index.ts'), 'inventory observation retains evaluated manifest dependencies');
  const initial = await readBuildInputIdentity({ sourceDir: fixture.root, files });
  await writeFile(fixture.path('packages/plugins/fixture/src/daemon.ts'), 'export const backend = false;');
  const afterBackendEdit = await readSourcePluginUiBuildInputs(options);
  assert.equal(await readBuildInputIdentity({ sourceDir: fixture.root, files: afterBackendEdit }), initial,
    'a plugin daemon-only edit must not invalidate its unchanged UI graph');
  await writeFile(fixture.path('packages/shared/src/machines/managed/provisioners.ts'), 'export const unrelated = false;');
  assert.equal(await readBuildInputIdentity({ sourceDir: fixture.root, files }), initial);
  await writeFile(fixture.path('packages/shared/src/ui.ts'), 'export const value = false;');
  assert.notEqual(await readBuildInputIdentity({ sourceDir: fixture.root, files }), initial);
  const recordOptions = { repoDir: fixture.root, files };
  const beforeSeal = await readSourcePluginUiBuildInputRecord(recordOptions);
  const sharedUi = fixture.path('packages/shared/src/ui.ts');
  await chmod(sharedUi, 0o444);
  assert.equal((await readSourcePluginUiBuildInputRecord(recordOptions)).identity, beforeSeal.identity,
    'sealing an unchanged authored source tree preserves Plugin UI graph identity');
});

test('plugin UI compiler identity follows the artifact compiler without inventory-only dependencies', async t => {
  const fixture = await createTempFixture(t, { prefix: 'happier-ui-compiler-graph-' });
  const paths = {
    'packages/plugin-sdk/package.json': JSON.stringify({ name: '@happier-dev/plugin-sdk', sideEffects: ['./src/ui/build/policy.ts'] }),
    'apps/ui/package.json': JSON.stringify({ name: '@fixture/ui' }),
    'packages/plugin-sdk/src/ui/build/buildUniversalUiArtifacts.ts': 'export { compile } from "./barrel.js";',
    'packages/plugin-sdk/src/ui/build/barrel.ts': 'export { compile } from "./compiler.js"; export { unused } from "./unused.js"; export { policy } from "./policy.js"; export { optional } from "@fixture/potential-effects"; export { eliminated } from "@fixture/eliminated";',
    'packages/plugin-sdk/src/ui/build/unused.ts': 'export const unused = true;',
    'packages/plugin-sdk/src/ui/build/policy.ts': 'export const policy = true;',
    'packages/plugin-sdk/src/ui/build/compiler.ts': 'export const compile = true;',
    'apps/ui/scripts/prepareSourcePluginUiArtifacts.mjs': 'export { unrelated } from "./inventory-only.mjs";',
    'apps/ui/scripts/inventory-only.mjs': 'export const unrelated = true;',
    'apps/ui/scripts/sourcePluginUiGraph.mjs': 'export const graphPolicy = true;',
    'packages/potential-effects/package.json': JSON.stringify({ name: '@fixture/potential-effects', exports: { '.': './src/index.ts' } }),
    'packages/potential-effects/src/index.ts': 'export const optional = true;',
    'packages/eliminated/package.json': JSON.stringify({ name: '@fixture/eliminated', sideEffects: false, exports: { '.': './src/index.ts' } }),
    'packages/eliminated/src/index.ts': 'globalThis.fixtureIgnoredSideEffect = true; export const eliminated = true;',
  };
  for (const [path, source] of Object.entries(paths)) {
    await mkdir(dirname(fixture.path(path)), { recursive: true });
    await writeFile(fixture.path(path), source);
  }
  const files = await readSourcePluginUiBuildInputs({ repoDir: fixture.root, compiler: true });
  assert.ok(files.includes('packages/plugin-sdk/src/ui/build/compiler.ts'));
  assert.ok(files.includes('packages/plugin-sdk/src/ui/build/barrel.ts'), 'reexport ancestors remain resolver inputs');
  assert.equal(files.includes('packages/plugin-sdk/src/ui/build/unused.ts'), false, 'eliminated-only subtrees are not executable compiler inputs');
  assert.ok(files.includes('packages/potential-effects/src/index.ts'), 'unannotated modules remain inputs because edits can activate top-level effects');
  assert.ok(files.includes('packages/plugin-sdk/src/ui/build/policy.ts'), 'the resolver retains modules named by a sideEffects array');
  assert.equal(files.includes('packages/eliminated/src/index.ts'), false, 'positive resolver annotations permit unused workspace source to be excluded');
  assert.ok(files.includes('packages/eliminated/package.json'), 'eliminated workspace annotations still control executable membership');
  assert.equal(files.includes('apps/ui/scripts/inventory-only.mjs'), false,
    'declaration inventory changes do not rebuild compiler-identical artifact bytes');
  const retainedInputs = await readSourcePluginUiBuildInputRecord({ repoDir: fixture.root, files });
  assert.deepEqual(await readSourcePluginUiBuildInputs({ repoDir: fixture.root, compiler: true, retainedInputs }), files,
    'fresh and retained compiler membership have identical manifest closure');
  const inventory = await readSourcePluginUiBuildInputs({ repoDir: fixture.root, compiler: true, inventory: true });
  assert.ok(inventory.includes('apps/ui/scripts/inventory-only.mjs'), 'inventory observation retains declaration validation dependencies');
  const initial = await readBuildInputIdentity({ sourceDir: fixture.root, files });
  await writeFile(fixture.path('packages/potential-effects/src/index.ts'), 'globalThis.fixtureNewSideEffect = true; export const optional = true;');
  assert.notEqual(await readBuildInputIdentity({ sourceDir: fixture.root, files }), initial,
    'adding a top-level effect to a previously pure unannotated module invalidates reuse');
  await writeFile(fixture.path('packages/potential-effects/src/index.ts'), paths['packages/potential-effects/src/index.ts']);
  await writeFile(fixture.path('packages/eliminated/package.json'), JSON.stringify({ name: '@fixture/eliminated', exports: { '.': './src/index.ts' } }));
  assert.notEqual(await readBuildInputIdentity({ sourceDir: fixture.root, files }), initial,
    'removing a sideEffects annotation invalidates retained membership');
  await writeFile(fixture.path('packages/eliminated/package.json'), paths['packages/eliminated/package.json']);
  await writeFile(fixture.path('apps/ui/scripts/inventory-only.mjs'), 'export const unrelated = false;');
  assert.equal(await readBuildInputIdentity({ sourceDir: fixture.root, files }), initial);
  await writeFile(fixture.path('apps/ui/scripts/sourcePluginUiGraph.mjs'), 'export const graphPolicy = false;');
  assert.notEqual(await readBuildInputIdentity({ sourceDir: fixture.root, files }), initial,
    'the canonical graph policy invalidates retained membership without importing inventory validation');
  await writeFile(fixture.path('apps/ui/scripts/sourcePluginUiGraph.mjs'), paths['apps/ui/scripts/sourcePluginUiGraph.mjs']);
  await writeFile(fixture.path('packages/plugin-sdk/src/ui/build/compiler.ts'), 'export const compile = false;');
  assert.notEqual(await readBuildInputIdentity({ sourceDir: fixture.root, files }), initial);
});

test('server capture treats locally built viewer bytes as derived once the captured tree can prepare them', async t => {
  const fixture = await createTempFixture(t, { prefix: 'happier-browser-bundle-inputs-' });
  const rendererRoot = 'apps/server/sources/app/account/profile/render';
  const bundle = `${rendererRoot}/publicProfileRenderer.generated.mjs`;
  const declaration = `${rendererRoot}/publicProfileRenderer.generated.d.mts`;
  const authored = `${rendererRoot}/publicProfileRenderer.ts`;
  const preparation = 'apps/server/scripts/preparePublicRendererAssets.mjs';
  for (const [path, contents] of Object.entries({
    'package.json': '{}',
    'apps/server/package.json': '{"name":"@happier-dev/server"}',
    [bundle]: 'export const renderer = 1;',
    [declaration]: 'export declare const renderer: number;',
    [authored]: 'export const renderer = 1;',
  })) {
    await mkdir(dirname(fixture.path(path)), { recursive: true });
    await writeFile(fixture.path(path), contents);
  }

  const inputs = () => readSourceComponentBuildInputs({ repoDir: fixture.root, component: 'server' });
  assert.ok((await inputs()).files.includes(bundle), 'historical revisions still consume their checked-in bundle');

  await mkdir(dirname(fixture.path(preparation)), { recursive: true });
  await writeFile(fixture.path(preparation), 'export async function preparePublicRendererAssets() {}');
  const { files } = await inputs();
  assert.equal(files.includes(bundle), false, 'generated viewer bytes must never enter a new source capture');
  assert.ok(files.includes(declaration));
  assert.ok(files.includes(authored));
  assert.ok(files.includes(preparation));

  const fingerprint = () => readBuildInputIdentity({ sourceDir: fixture.root, files });
  const before = await fingerprint();
  await writeFile(fixture.path(bundle), 'export const renderer = 2;');
  assert.equal(await fingerprint(), before);
  await writeFile(fixture.path(authored), 'export const renderer = 2;');
  assert.notEqual(await fingerprint(), before);
});

test('server capture includes a declared viewer outside the package dependency closure', async t => {
  const fixture = await createTempFixture(t, { prefix: 'happier-viewer-inventory-' });
  const manifest = 'apps/cli/assets/bundled-plugin-manifests/design.json';
  const viewer = 'packages/plugins/design/src/render/designPreviewBrowser.ts';
  const entries = {
    'package.json': '{}',
    'apps/server/package.json': '{"name":"@happier-dev/server"}',
    'apps/server/scripts/buildPublicShareViewer.mjs': 'export {};',
    [manifest]: await readFile(new URL('../../../../cli/assets/bundled-plugin-manifests/design.json', import.meta.url), 'utf8'),
    [viewer]: 'export { default } from "./implementation.js";',
    'packages/plugins/design/src/render/implementation.ts': 'export default null;',
  };
  for (const [path, content] of Object.entries(entries)) {
    await mkdir(dirname(fixture.path(path)), { recursive: true });
    await writeFile(fixture.path(path), content);
  }

  const { files, watchPaths } = await readSourceComponentBuildInputs({ repoDir: fixture.root, component: 'server' });
  assert.ok(files.includes(viewer));
  assert.ok(files.includes('packages/plugins/design/src/render/implementation.ts'));
  assert.ok(watchPaths.includes(fixture.path(viewer)));
});

test('source web capture holds the bundled viewer manifests and entries its loader generator reads', async t => {
  const fixture = await createTempFixture(t, { prefix: 'happier-web-viewer-inventory-' });
  const manifest = 'apps/cli/assets/bundled-plugin-manifests/design.json';
  const viewer = 'packages/plugins/design/src/render/designPreviewBrowser.ts';
  const entries = {
    'package.json': '{}',
    'apps/ui/package.json': '{"name":"@happier-dev/ui"}',
    'apps/ui/scripts/generateArtifactReadOnlyViewerLoaders.mjs': 'export {};',
    [manifest]: await readFile(new URL('../../../../cli/assets/bundled-plugin-manifests/design.json', import.meta.url), 'utf8'),
    [viewer]: 'export { default } from "./implementation.js";',
    'packages/plugins/design/src/render/implementation.ts': 'export default null;',
  };
  for (const [path, content] of Object.entries(entries)) {
    await mkdir(dirname(fixture.path(path)), { recursive: true });
    await writeFile(fixture.path(path), content);
  }

  const { files, watchPaths } = await readSourceComponentBuildInputs({ repoDir: fixture.root, component: 'expo' });
  assert.ok(files.includes(manifest), 'the generator enumerates viewers from the bundled manifests');
  assert.ok(files.includes(viewer), 'Metro bundles each generated loader target');
  assert.ok(files.includes('packages/plugins/design/src/render/implementation.ts'));
  assert.ok(watchPaths.includes(fixture.path(viewer)));
});

test('component inventory follows undeclared source imports without admitting unrelated packages', async t => {
  const fixture = await createTempFixture(t, { prefix: 'happier-source-import-membership-' });
  await writeFile(fixture.path('package.json'), '{}');
  for (const [directory, name, contents] of [
    ['apps/server', '@happier-dev/server', 'export { marker } from "@happier-dev/added";'],
    ['packages/added', '@happier-dev/added', 'export { marker } from "@happier-dev/transitive";'],
    ['packages/transitive', '@happier-dev/transitive', 'export const marker = true;'],
    ['packages/unrelated', '@happier-dev/unrelated', 'export const unused = true;'],
  ]) {
    await mkdir(fixture.path(`${directory}/src`), { recursive: true });
    await writeFile(fixture.path(`${directory}/package.json`), JSON.stringify({ name,
      exports: { '.': { 'happier-source': './src/index.ts' } } }));
    await writeFile(fixture.path(`${directory}/src/index.ts`), contents, { mode: 0o600 });
  }
  await writeFile(fixture.path('packages/added/src/ignored.test.ts'), 'import "@happier-dev/unrelated";');
  const inputs = await readSourceComponentBuildInputs({ repoDir: fixture.root, component: 'server' });
  assert.ok(inputs.files.includes('packages/added/src/index.ts'));
  assert.ok(inputs.files.includes('packages/transitive/src/index.ts'));
  assert.equal(inputs.files.includes('packages/unrelated/src/index.ts'), false);
  assert.equal(inputs.files.includes('packages/added/src/ignored.test.ts'), false);
  assert.ok(inputs.workspaceDirs.includes('packages/added'));
  assert.ok(inputs.watchPaths.includes(fixture.path('packages/added/src')));
});

test('source build inputs capture and watch pnpm dependency resolution and policy', async t => {
  const fixture = await createTempFixture(t, { prefix: 'happier-pnpm-build-inputs-' });
  await writeFile(fixture.path('package.json'), '{}');
  for (const name of ['pnpm-lock.yaml', 'pnpm-workspace.yaml']) {
    await writeFile(fixture.path(name), '');
  }
  const inputs = await readSourceComponentBuildInputs({ repoDir: fixture.root, component: 'server' });
  for (const name of ['pnpm-lock.yaml', 'pnpm-workspace.yaml']) {
    assert.ok(inputs.files.includes(name), `${name} must be captured`);
    assert.ok(inputs.watchPaths.includes(join(fixture.root, name)), `${name} must be watched`);
  }
});

test('daemon capture retains the SEA Node pin and invalidates its identity on version changes', async t => {
  const fixture = await createTempFixture(t, { prefix: 'happier-sea-capture-input-' });
  const repoDir = fixture.path('repo');
  await mkdir(repoDir);
  await writeFile(join(repoDir, 'package.json'), '{}');
  await writeFile(join(repoDir, '.node-version'), '24.22.1\n');
  const inputs = await readSourceComponentBuildInputs({ repoDir, component: 'daemon' });
  const captureDir = fixture.path('capture');
  await captureBuildInputFiles({ sourceDir: repoDir, captureDir, readPaths: () => inputs.files });
  // The SEA producer reads this path relative to the captured repo, not the live checkout.
  assert.equal(await readFile(join(captureDir, '.node-version'), 'utf8'), '24.22.1\n');
  assert.ok(inputs.watchPaths.includes(join(repoDir, '.node-version')));
  const identity = await readBuildInputIdentity({ sourceDir: repoDir, files: inputs.files });
  await writeFile(join(repoDir, '.node-version'), '24.22.2\n');
  assert.notEqual(await readBuildInputIdentity({ sourceDir: repoDir, files: inputs.files }), identity);
  assert.equal(await readFile(join(captureDir, '.node-version'), 'utf8'), '24.22.1\n');
  for (const component of ['server', 'expo']) {
    const other = await readSourceComponentBuildInputs({ repoDir, component });
    assert.equal(other.files.includes('.node-version'), false, `${component} does not compile the CLI SEA`);
  }
});

test('source component tooling captures and watches the CLI test preparation policy', async t => {
  const fixture = await createTempFixture(t, { prefix: 'happier-tool-policy-inputs-' });
  await writeFile(fixture.path('package.json'), '{}');
  const policy = 'apps/cli/scripts/vitestPreparation.mjs';
  await mkdir(dirname(fixture.path(policy)), { recursive: true });
  await writeFile(fixture.path(policy), 'export const policy = true;');
  for (const component of ['expo', 'server', 'daemon']) {
    const inputs = await readSourceComponentBuildInputs({ repoDir: fixture.root, component });
    assert.ok(inputs.files.includes(policy), `${component} tooling imports the CLI test preparation policy`);
    assert.ok(inputs.watchPaths.includes(fixture.path(policy)), `${component} observes policy edits`);
  }
});

test('every component capture carries the canonical server Prisma layout that Stack loads on demand', async t => {
  const fixture = await createTempFixture(t, { prefix: 'happier-guest-prisma-layout-' });
  const repoDir = fixture.path('repo');
  await mkdir(repoDir);
  await writeFile(join(repoDir, 'package.json'), JSON.stringify({ workspaces: ['apps/*'] }));
  await mkdir(join(repoDir, 'apps/stack'), { recursive: true });
  await writeFile(join(repoDir, 'apps/stack/package.json'), JSON.stringify({ name: '@happier-dev/stack', type: 'module' }));
  const layout = 'apps/server/scripts/prismaInstallLayout.mjs';
  await mkdir(dirname(join(repoDir, layout)), { recursive: true });
  await writeFile(join(repoDir, layout), await readFile(new URL('../../../../server/scripts/prismaInstallLayout.mjs', import.meta.url)));
  // Server is deliberately outside the daemon package closure, as in the
  // guest workspace. Keep the real layout implementation.
  for (const component of ['daemon', 'server', 'expo']) {
    const inputs = await readSourceComponentBuildInputs({ repoDir, component });
    const captureDir = fixture.path(component);
    await captureBuildInputFiles({ sourceDir: repoDir, captureDir, readPaths: async () => inputs.files });
    const captured = await import(pathToFileURL(join(captureDir, layout)));
    assert.equal(typeof captured.resolveServerPrismaInstallLayout, 'function');
    assert.ok(inputs.watchPaths.includes(join(repoDir, layout)), `${component} observes layout edits`);
  }
});

test('daemon input identity includes the source producer that supplies its guest CLI metadata', async t => {
  const fixture = await createTempFixture(t, { prefix: 'happier-guest-metadata-input-' });
  await writeFile(fixture.path('package.json'), '{}');
  const producer = 'apps/stack/scripts/build/build_source_runtime.mjs';
  await mkdir(dirname(fixture.path(producer)), { recursive: true });
  await writeFile(fixture.path(producer), 'export const metadata = "first";');
  const inputs = await readSourceComponentBuildInputs({ repoDir: fixture.root, component: 'daemon' });
  const before = await readBuildInputIdentity({ sourceDir: fixture.root, files: inputs.files });
  await writeFile(fixture.path(producer), 'export const metadata = "next";');
  assert.notEqual(await readBuildInputIdentity({ sourceDir: fixture.root, files: inputs.files }), before);
  assert.ok(inputs.watchPaths.includes(fixture.path(producer)));
});

test('workspace observation retains manifest corrections while build input admission rejects malformed JSON', async t => {
  const fixture = await createTempFixture(t, { prefix: 'happier-malformed-watch-inputs-' });
  await mkdir(fixture.path('src'));
  await writeFile(fixture.path('package.json'), '{');
  assert.throws(() => readWorkspaceBuildInputs(fixture.root), SyntaxError);
  const paths = resolveWorkspaceBuildInputWatchPaths(fixture.root);
  assert.ok(paths.includes(fixture.path('src')));
  assert.ok(paths.includes(fixture.path('package.json')));
  await writeFile(fixture.path('package.json'), JSON.stringify({ scripts: { build: 'node ./build.mjs' } }));
  await writeFile(fixture.path('build.mjs'), 'export {};');
  assert.ok(resolveWorkspaceBuildInputWatchPaths(fixture.root).includes(fixture.path('build.mjs')));
});

test('a lane temporary tsconfig is not a build input, so deleting it mid-read cannot fail capture', async t => {
  // 12-07: H61 failed with ENOENT on apps/cli/tsconfig.<lane>.tmp.json created for a scoped compile.
  const fixture = await createTempFixture(t, { prefix: 'happier-tmp-tsconfig-inputs-' });
  await mkdir(fixture.path('src'));
  await writeFile(fixture.path('package.json'), JSON.stringify({ name: 'fixture', scripts: { build: 'tsc' } }));
  await writeFile(fixture.path('tsconfig.base.json'), JSON.stringify({ compilerOptions: { strict: true } }));
  await writeFile(fixture.path('tsconfig.json'), JSON.stringify({ extends: './tsconfig.base.json' }));
  await writeFile(fixture.path('tsconfig.lane-scoped.tmp.json'), JSON.stringify({ extends: './tsconfig.json', include: ['src/a.ts'] }));
  const inputs = readWorkspaceBuildInputs(fixture.root);
  assert.ok(inputs.includes('tsconfig.json'));
  assert.ok(inputs.includes('tsconfig.base.json'));
  assert.ok(!inputs.includes('tsconfig.lane-scoped.tmp.json'));
});

test('source web inputs retain dependency patches required by the captured UI preflight', async t => {
  const fixture = await createTempFixture(t, { prefix: 'happier-source-web-patch-inputs-' });
  await writeFile(fixture.path('package.json'), '{}');
  await mkdir(fixture.path('patches'));
  const patch = 'patches/dependency.patch';
  await writeFile(fixture.path('pnpm-workspace.yaml'), `patchedDependencies:\n  dependency@1.0.0: ${patch}\n`);
  await writeFile(fixture.path(patch), 'authored patch');
  const inputs = await readSourceComponentBuildInputs({ repoDir: fixture.root, component: 'expo' });
  assert.ok(inputs.files.includes(patch), 'the captured patch declaration must have its authored patch bytes');
  assert.ok(inputs.watchPaths.includes(fixture.path('patches')), 'new patch membership must invalidate preparation');
  const identity = await readBuildInputIdentity({ sourceDir: fixture.root, files: inputs.files });
  await writeFile(fixture.path(patch), 'changed authored patch');
  assert.notEqual(await readBuildInputIdentity({ sourceDir: fixture.root, files: inputs.files }), identity);
});

test('source UI input capture excludes prepared inventories while retaining their authored consumer', async t => {
  const fixture = await createTempFixture(t, { prefix: 'happier-source-ui-asset-inputs-' });
  await writeFile(fixture.path('package.json'), '{}');
  await writeFile(fixture.path('pnpm-workspace.yaml'), 'packages:\n  - apps/*\n');
  await mkdir(fixture.path('apps/ui'), { recursive: true });
  await writeFile(fixture.path('apps/ui/package.json'), JSON.stringify({ name: 'fixture-ui' }));
  const consumer = 'sources/text/localeBundleLoaders.web.ts';
  // Worker bundles and the worklet core are prepared from captured sources too;
  // a checkout copy may come from another lane's uncommitted worker edit.
  const outputs = [...new Set([...Object.values(SOURCE_UI_ASSET_OUTPUT_PATHS), `sources/${SOURCE_UI_ASSET_RECORD_FILENAME}`,
    'public/happier-crypto-worker.js', 'public/happier-password-kdf-worker.js', 'public/happier-atmosphere-worker.js',
    'sources/components/atmosphere/backdropWorkletCore.generated.js'])];
  for (const path of [consumer, ...outputs]) {
    await mkdir(dirname(fixture.path('apps/ui', path)), { recursive: true });
    await writeFile(fixture.path('apps/ui', path), 'export {};\n');
  }
  const inputs = await readSourceComponentBuildInputs({ repoDir: fixture.root, component: 'expo' });
  assert.ok(inputs.files.includes(`apps/ui/${consumer}`));
  for (const output of outputs) assert.equal(inputs.files.includes(`apps/ui/${output}`), false,
    'prepared references must be regenerated against the captured project before Expo resolves them');
});

test('source UI preparation captures compiler dependencies and invalidates reuse when they change', async t => {
  const fixture = await createTempFixture(t, { prefix: 'happier-ui-declaration-inputs-' });
  await writeFile(fixture.path('package.json'), '{}');
  for (const [owner, watchRoot] of [
    ['apps/cli/scripts/build-owned/bundledPlugins/uiDeclarations.mjs', 'apps/cli/scripts/build-owned/bundledPlugins/uiDeclarations.mjs'],
    ['scripts/workspaces/sourcePluginUiBuildOptions.mjs', 'scripts'],
  ]) {
    await mkdir(dirname(fixture.path(owner)), { recursive: true });
    await writeFile(fixture.path(owner), 'export const input = true;\n');
    const capture = await readSourceComponentBuildInputs({ repoDir: fixture.root, component: 'expo' });
    assert.ok(capture.files.includes(owner), `finite source UI captures ${owner}`);
    assert.ok(capture.watchPaths.includes(join(fixture.root, watchRoot)), `source UI observes ${owner} through ${watchRoot}`);
    const compiler = await readSourcePluginUiBuildInputs({ repoDir: fixture.root, compiler: true });
    assert.ok(compiler.includes(owner), `${owner} participates in the compiler input identity`);
    const identity = await readBuildInputIdentity({ sourceDir: fixture.root, files: compiler });
    await writeFile(fixture.path(owner), 'export const input = false;\n');
    assert.notEqual(await readBuildInputIdentity({ sourceDir: fixture.root, files: compiler }), identity);
  }
});

test('source plugin UI inputs admit shipped author Resources and exclude their generated publication outputs', async t => {
  const fixture = await createTempFixture(t, { prefix: 'happier-ui-resource-inputs-' });
  const root = fixture.path('packages/plugins/fixture');
  const manifest = { name: '@happier-dev/plugins-fixture', files: ['assets', 'dist', '.happier-plugin', '.happier-plugin-build', 'package.json'] };
  const paths = ['src/index.ts', 'assets/i18n/en.json', 'dist/happier-plugin-ui/locale.json.bundle',
    '.happier-plugin-build/daemon.js', '.happier-plugin-build/.happier-daemon-outputs.json',
    '.happier-plugin/plugin.json', '.happier-plugin/ui/generated.json', '.happier-plugin/ui/hosted-web/source.html'];
  await mkdir(root, { recursive: true });
  await writeFile(join(root, 'package.json'), JSON.stringify(manifest));
  for (const path of paths) { await mkdir(dirname(join(root, path)), { recursive: true }); await writeFile(join(root, path), '{}'); }
  const options = { repoDir: fixture.root, pluginDirectory: 'fixture', packages: new Map([[manifest.name, { root, manifest }]]) };
  const files = await readSourcePluginUiBuildInputs(options);
  const locale = 'packages/plugins/fixture/assets/i18n/en.json';
  assert.ok(files.includes(locale));
  const watchInputs = await readSourcePluginUiBuildInputs({ ...options, includeDirectories: true });
  assert.ok(watchInputs.includes('packages/plugins/fixture/assets/i18n'));
  assert.ok(files.includes('packages/plugins/fixture/.happier-plugin/ui/hosted-web/source.html'));
  assert.ok(watchInputs.every(path => path !== 'packages/plugins/fixture'
    && !path.startsWith('packages/plugins/fixture/dist')
    && (!path.startsWith('packages/plugins/fixture/.happier-plugin') || path.startsWith('packages/plugins/fixture/.happier-plugin/ui/hosted-web'))));
  const initial = await readBuildInputIdentity({ sourceDir: fixture.root, files });
  await writeFile(join(root, 'assets/i18n/en.json'), '{"label":"changed"}');
  const changed = await readBuildInputIdentity({ sourceDir: fixture.root, files });
  assert.notEqual(changed, initial);
  await writeFile(join(root, 'dist/happier-plugin-ui/locale.json.bundle'), 'generated-output-changed');
  await writeFile(join(root, '.happier-plugin/plugin.json'), 'generated-output-changed');
  await writeFile(join(root, '.happier-plugin-build/daemon.js'), 'daemon-output-changed');
  await writeFile(join(root, '.happier-plugin-build/.happier-daemon-outputs.json'), 'daemon-record-changed');
  assert.equal(await readBuildInputIdentity({ sourceDir: fixture.root, files }), changed);
});

test('daemon capture holds every declared Cargo workspace member of iroh-native, shipped or not', async t => {
  // 2026-11-16 (P03-LONG-TRANSCRIPT): a HEAD source tree lacked rust/happier-session-holder (a declared
  // member missing from the package's `files`), so the guest payload's cargo build refused with code 101.
  const fixture = await createTempFixture(t, { prefix: 'happier-cargo-member-inputs-' });
  await writeFile(fixture.path('package.json'), '{}');
  const files = {
    'apps/cli/package.json': JSON.stringify({ name: '@happier-dev/cli', dependencies: { '@happier-dev/iroh-native': 'workspace:*' } }),
    'apps/cli/src/index.ts': 'export {};',
    'packages/iroh-native/package.json': JSON.stringify({ name: '@happier-dev/iroh-native',
      files: ['rust/Cargo.toml', 'rust/shipped'] }),
    'packages/iroh-native/rust/Cargo.toml': '[workspace]\nmembers = ["shipped", "holder"]\nresolver = "2"\n',
    'packages/iroh-native/rust/shipped/Cargo.toml': '[package]\nname = "shipped"\n',
    'packages/iroh-native/rust/holder/Cargo.toml': '[package]\nname = "holder"\n',
    'packages/iroh-native/rust/holder/src/main.rs': 'fn main() {}\n',
  };
  for (const [path, contents] of Object.entries(files)) {
    await mkdir(dirname(fixture.path(path)), { recursive: true });
    await writeFile(fixture.path(path), contents);
  }
  const inputs = await readSourceComponentBuildInputs({ repoDir: fixture.root, component: 'daemon' });
  for (const path of ['packages/iroh-native/rust/shipped/Cargo.toml', 'packages/iroh-native/rust/holder/Cargo.toml',
    'packages/iroh-native/rust/holder/src/main.rs']) assert.ok(inputs.files.includes(path), `${path} must be captured`);
});

test('expo capture keeps the widget assets app.config reads at export time', async () => {
  // app.config.js lists apps/ui/widgets/native/assets while Expo evaluates the
  // config; a checkout-captured export without them fails with ENOENT.
  const repoDir = new URL('../../../../../', import.meta.url).pathname;
  const { files } = await readSourceComponentBuildInputs({ repoDir, component: 'expo' });
  assert.ok(files.includes('apps/ui/widgets/native/assets/happier-mark.svg'),
    'the expo capture must include the widget assets read by app.config.js');
});

test('server capture follows transitive relative imports from captured scripts across component boundaries', async t => {
  const fixture = await createTempFixture(t, { prefix: 'happier-server-relative-imports-' });
  for (const [path, contents] of Object.entries({
    'package.json': '{}',
    'apps/server/package.json': '{"name":"@happier-dev/server"}',
    'apps/server/scripts/preparePublicRendererAssets.mjs': 'import "../../../scripts/workspaces/helper.mjs";\n',
    'scripts/workspaces/helper.mjs': 'import "../../apps/cli/src/shared/format.mjs";\n',
    'apps/cli/src/shared/format.mjs': 'import "./leaf.mjs";\n',
    'apps/cli/src/shared/leaf.mjs': 'export const ok = true;\n',
    'apps/cli/src/unrelated.mjs': 'export const unused = true;\n',
  })) {
    await mkdir(dirname(fixture.path(path)), { recursive: true });
    await writeFile(fixture.path(path), contents);
  }
  const { files, watchPaths } = await readSourceComponentBuildInputs({ repoDir: fixture.root, component: 'server' });
  assert.ok(files.includes('apps/cli/src/shared/format.mjs'), 'direct relative import must be captured');
  assert.ok(files.includes('apps/cli/src/shared/leaf.mjs'), 'transitive relative import must be captured');
  assert.equal(files.includes('apps/cli/src/unrelated.mjs'), false, 'unrelated sibling must not be pulled in');
  assert.ok(watchPaths.includes(fixture.path('apps/cli/src/shared/format.mjs')));
});

test('source web capture follows relative imports of its build scripts outside the UI package closure', async t => {
  const fixture = await createTempFixture(t, { prefix: 'happier-source-web-relative-imports-' });
  for (const [path, contents] of Object.entries({
    'package.json': '{}',
    'apps/ui/package.json': '{"name":"@happier-dev/ui"}',
    'apps/cli/package.json': '{"name":"@happier-dev/cli"}',
    'apps/ui/scripts/generateArtifactReadOnlyViewerLoaders.mjs': 'import "../../../scripts/workspaces/collector.mjs";\n',
    'scripts/workspaces/collector.mjs': 'import "../../apps/cli/src/projection/assetFormat.mjs";\n',
    'apps/cli/src/projection/assetFormat.mjs': 'export const ok = true;\n',
    'apps/cli/src/unrelated.mjs': 'export const unused = true;\n',
  })) {
    await mkdir(dirname(fixture.path(path)), { recursive: true });
    await writeFile(fixture.path(path), contents);
  }
  const { files, watchPaths } = await readSourceComponentBuildInputs({ repoDir: fixture.root, component: 'expo' });
  assert.ok(files.includes('apps/cli/src/projection/assetFormat.mjs'), 'the collector\'s relative import must be captured');
  assert.equal(files.includes('apps/cli/src/unrelated.mjs'), false, 'unrelated CLI source must not be pulled in');
  assert.ok(watchPaths.includes(fixture.path('apps/cli/src/projection/assetFormat.mjs')));
});

test('server capture includes every transitive import and manifest needed by buildPublicShareViewer', async () => {
  const repoDir = new URL('../../../../../', import.meta.url).pathname;
  const { files, watchPaths } = await readSourceComponentBuildInputs({ repoDir, component: 'server' });
  for (const required of [
    'apps/cli/src/plugins/projection/registry/builtIn/declarationAssetFormat.mjs',
    'apps/cli/assets/bundled-plugin-manifests/design.json',
    'apps/ui/sources/components/workflows/flow/WorkflowReadOnlyViewer.ts',
    'apps/ui/sources/components/workflows/flow/readOnlyWorkflowMapBrowser.ts',
    'apps/ui/sources/components/artifacts/publicViewerTheme.ts',
  ]) {
    assert.ok(files.includes(required), `server capture must include ${required}`);
  }
  for (const required of [
    'apps/ui/sources/components/artifacts/publicViewerText.ts',
    'apps/ui/sources/components/workflows/triggers/lowerTriggerSentenceStart.ts',
    'apps/ui/sources/text/translations/workflowTranslations.shared.ts',
    'apps/ui/sources/sync/domains/workflows/workflowBlockLabel.ts',
  ]) {
    assert.ok(files.includes(required), `server capture must include ${required}`);
    assert.ok(watchPaths.includes(join(repoDir, required)), `server reload must watch ${required}`);
  }
  for (const appOnly of [
    'apps/ui/sources/components/ui/avatar/AvatarBrutalist.tsx',
    'apps/ui/sources/components/ui/icons/Icon.tsx',
    'apps/ui/sources/modal/index.ts',
    'apps/ui/sources/sync/ops/home/homeActionOutcome.ts',
    'apps/ui/sources/text/index.ts',
  ]) {
    assert.ok(!files.includes(appOnly), `server capture must skip app-only source ${appOnly}`);
    assert.ok(!watchPaths.includes(join(repoDir, appOnly)), `server reload must skip app-only source ${appOnly}`);
  }
});
