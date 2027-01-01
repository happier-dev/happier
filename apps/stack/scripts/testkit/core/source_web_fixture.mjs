import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { captureBuildInputFiles, mountCapturedWorkspaceDependencies } from '../../../../../scripts/workspaces/buildInputConvergence.mjs';
import { readSourceComponentBuildInputs } from '../../utils/fs/workspaceBuildInputs.mjs';

/** Relocate owner imports, leaving generated source templates untouched.
 * A null replacement keeps an existing fixture-owned external boundary. */
export function relocateSourceOwnerImports(source, sourceUrl, replacements = new Map()) {
  const target = (specifier) => replacements.get(specifier) ?? new URL(specifier, sourceUrl);
  return source.replace(/^(import|export) (\{[^}]*\}|[^\n]*) from '(\.[^'\n]+)'/gm, (match, declaration, clause, specifier) => {
    if (replacements.get(specifier) === null) return match;
    return `${declaration} ${clause} from ${JSON.stringify(target(specifier).href)}`;
  }).replace(/import\('(\.[^'\n$]+)'\)/g, (match, specifier) => {
    if (replacements.get(specifier) === null) return match;
    return `import(${JSON.stringify(target(specifier).href)})`;
  });
}

// Read the actual generated module. Metro's app-only alias is used by lazy
// declaration readers, while the tests use the artifact paths directly.
export function readFiniteSourceWebArtifacts(inventoryPath) {
  const { transformSync } = createRequire(import.meta.url)('esbuild');
  const { code } = transformSync(readFileSync(inventoryPath, 'utf8'), { format: 'cjs' });
  const module = { exports: {} };
  runInNewContext(code, { module, exports: module.exports, require: path => path.startsWith('@/') ? {} : path });
  return module.exports.BUNDLED_PLUGIN_UI_APP_ARTIFACTS;
}

export async function prepareFiniteSourceWebFixture({
  sourceRepo, repoDir, includeBundledPluginSources = true, includeAppBrowserSources = true,
}) {
  const { files, workspaceDirs } = await readSourceComponentBuildInputs({ repoDir: sourceRepo, component: 'expo' });
  // This fixture authors its own app below and has no native modules. Copy
  // the real compiler/tooling, without first copying the app it replaces. The
  // other UI sources stay: the real asset owner (prepareSourceUiAssets) compiles
  // the web workers and the atmosphere worklet from them.
  // The capture-only case authors its complete plugin set below. Other fixtures
  // retain the checkout's plugin sources for their broader compiler assertions.
  const includeWorkspace = path => includeBundledPluginSources || !path.startsWith('packages/plugins/');
  // The capture-only app has no checkout components or browser bundles.
  // Keep the remaining sources for the real plugin and source asset tools.
  const includeAppSource = path => includeAppBrowserSources
    || (!path.startsWith('apps/ui/sources/components/')
      && path !== 'apps/ui/scripts/prepareUiBrowserBundles.mjs'
      && path !== 'apps/ui/scripts/generateArtifactReadOnlyViewerLoaders.mjs');
  await captureBuildInputFiles({ sourceDir: sourceRepo, captureDir: repoDir,
    readPaths: async () => files.filter(path => includeWorkspace(path) && includeAppSource(path)
      && !path.startsWith('apps/ui/sources/app/') && !path.startsWith('apps/ui/modules/')) });
  await mountCapturedWorkspaceDependencies({ sourceDir: sourceRepo, captureDir: repoDir,
    workspaceDirs: workspaceDirs.filter(includeWorkspace) });
  // Keep the real captured compiler/tooling, but author one small app/plugin.
  // The separate whole-app export case exercises the complete plugin census.
  const pluginName = '@happier-dev/plugins-source-web-fixture';
  await writeFile(join(repoDir, 'apps/cli/package.json'), JSON.stringify({ name: '@happier-dev/cli',
    type: 'module', bundledDependencies: [pluginName] }));
  const uiManifestPath = join(repoDir, 'apps/ui/package.json');
  const { happierExpoRuntimeVersion } = JSON.parse(await readFile(uiManifestPath, 'utf8'));
  await writeFile(uiManifestPath, JSON.stringify({ name: '@happier-dev/ui', happierExpoRuntimeVersion,
    dependencies: { [pluginName]: '0.0.0' } }));
  await writeFile(join(repoDir, 'apps/ui/app.config.js'), 'module.exports = { name: "Web fixture", slug: "web-fixture", platforms: ["web"] };\n');
  await mkdir(join(repoDir, 'apps/ui/sources/app'), { recursive: true });
  const uiInput = join(repoDir, 'apps/ui/sources/app/_layout.tsx');
  const uiSource = 'export const sourceWebInput = "captured-ui-input";';
  await writeFile(uiInput, uiSource);
  // The tiny app still goes through the real source asset generators.
  await mkdir(join(repoDir, 'apps/ui/sources/text'), { recursive: true });
  await writeFile(join(repoDir, 'apps/ui/sources/text/_all.ts'), 'export const DEFAULT_LANGUAGE = "en"; export const SUPPORTED_LANGUAGE_CODES = ["en"] as const;');
  if (!includeBundledPluginSources) {
    await mkdir(join(repoDir, 'packages/plugins/design/src/registry'), { recursive: true });
    await writeFile(join(repoDir, 'packages/plugins/design/src/registry/illustrations.json'), '{"items":[]}');
  }
  const pluginRoot = join(repoDir, 'packages/plugins/source-web-fixture');
  await mkdir(join(pluginRoot, 'src'), { recursive: true });
  await writeFile(join(pluginRoot, 'package.json'), JSON.stringify({ name: pluginName, version: '0.0.0',
    type: 'module', exports: { './manifest': './src/manifest.ts', './happier-plugin-ui/panel': './src/panel.ts' } }));
  await writeFile(join(pluginRoot, 'src/manifest.ts'), `export const PLUGIN_MANIFEST = ${JSON.stringify({
    schemaVersion: 2, id: 'happier.source-web-fixture', version: '0.0.0', displayName: 'Source web fixture',
    contributes: { ui: {
      renderers: [{ id: 'panel', kind: 'reactNative', artifact: 'panel' }],
    } },
  })};`);
  const pluginInput = join(pluginRoot, 'src/panel.ts');
  await writeFile(pluginInput, 'export function renderSurface() { return "captured-plugin-input"; }');
  const toolInput = 'apps/ui/scripts/prepareSourcePluginUiArtifacts.mjs';
  const toolDigest = createHash('sha256').update(await readFile(join(repoDir, toolInput))).digest('hex');
  return { uiInput, uiSource, pluginInput, toolInput, toolDigest };
}
