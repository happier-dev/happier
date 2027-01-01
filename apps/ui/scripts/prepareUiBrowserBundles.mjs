import { existsSync, realpathSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { generateArtifactReadOnlyViewerLoaders, readArtifactViewerLoaderInputs } from './generateArtifactReadOnlyViewerLoaders.mjs';
import { buildPageEditPreviewBundle } from './buildPageEditPreviewBundle.mjs';
import { UI_BROWSER_BUNDLE_PATHS } from './sourceUiAssetPaths.mjs';
import { resolveUiPostinstallTasks } from '../tools/resolveUiPostinstallTasks.mjs';
import { vendorMonaco } from '../tools/postinstall/vendorMonaco.mjs';

export async function prepareHostedHtmlGuest(uiPackageDir, {
  outputFile = resolve(uiPackageDir, UI_BROWSER_BUNDLE_PATHS.hostedGuest), metafile = false,
} = {}) {
  const repoRoot = resolve(uiPackageDir, '../..');
  const { buildHostedHtmlGuestBootstrap } = await import('../../../packages/plugin-sdk/scripts/buildHostedHtmlGuestBootstrap.mjs');
  return await buildHostedHtmlGuestBootstrap({
    packageRoot: resolve(repoRoot, 'packages/plugin-sdk'),
    outputFile, metafile, includePageClient: true,
    // Hosted HTML draws plugin-ui's controls from plugin-ui's own metrics.
    presentationKit: resolve(repoRoot, 'packages/plugin-ui/src/hostedHtml/hostedHtmlKit.ts'),
  });
}

// The Node resolver imports these source modules, without serving Monaco's public files.
// Use the same producers as the full browser build, with their actual esbuild working directories.
export async function readSourceBrowserSpecs(uiPackageDir) {
  const { readBuildInputPaths } = await import('../tools/sourceAsset.mjs');
  const { buildStreamWebViewBundle } = await import('../tools/stream/buildStreamWebViewBundle.mjs');
  const inputs = await readArtifactViewerLoaderInputs(uiPackageDir);
  const tool = path => fileURLToPath(new URL(path, import.meta.url));
  const moduleSpec = (source, absWorkingDir, compiler, build) => ({
    source, candidate: basename(source), requiresResolution: true,
    generate: async ({ outputPath, publicationPath }) => {
      const result = await build(outputPath, publicationPath);
      return { outputPath, assetPaths: result.assetPaths ?? [], inputPaths: [tool(compiler), tool('../tools/sourceAsset.mjs'),
        ...readBuildInputPaths({ ...result, absWorkingDir }, { metafile: result.callerMetafile, absWorkingDir })] };
    },
  });
  return [
    moduleSpec(UI_BROWSER_BUNDLE_PATHS.hostedGuest, resolve(uiPackageDir, '../..'),
      '../../../packages/plugin-sdk/scripts/buildHostedHtmlGuestBootstrap.mjs',
      outputFile => prepareHostedHtmlGuest(uiPackageDir, { outputFile, metafile: true })),
    moduleSpec(UI_BROWSER_BUNDLE_PATHS.stream, uiPackageDir, '../tools/stream/buildStreamWebViewBundle.mjs',
      (outputFile, publicationPath) => buildStreamWebViewBundle({ expoAppDir: uiPackageDir, outputFile, publicationPath, metafile: true })),
    moduleSpec(UI_BROWSER_BUNDLE_PATHS.pageEditPreview, uiPackageDir, './buildPageEditPreviewBundle.mjs',
      outputFile => buildPageEditPreviewBundle({ uiPackageDir, outputFile, metafile: true })),
    { source: UI_BROWSER_BUNDLE_PATHS.artifactViewerLoaders, candidate: basename(UI_BROWSER_BUNDLE_PATHS.artifactViewerLoaders),
      inputOptions: [inputs],
      generate: ({ outputPath }) => generateArtifactReadOnlyViewerLoaders(uiPackageDir, { outputPath, inputs }) },
  ].map(spec => ({ ...spec, pairedOnly: true, entryPaths: [fileURLToPath(import.meta.url), tool('./sourceUiAssetPaths.mjs')] }));
}

export async function prepareUiBrowserBundles({
  uiPackageDir = resolve(dirname(fileURLToPath(import.meta.url)), '..'),
  env = process.env,
  testAssets = false,
} = {}) {
  // A finite source checkout can borrow node_modules without running postinstall.
  if (resolveUiPostinstallTasks({ env }).includes('vendor-monaco')) {
    vendorMonaco({ expoAppDir: uiPackageDir });
  }
  await prepareHostedHtmlGuest(uiPackageDir);
  const { buildStreamWebViewBundle } = await import('../tools/stream/buildStreamWebViewBundle.mjs');
  await buildStreamWebViewBundle({ expoAppDir: uiPackageDir });
  await buildPageEditPreviewBundle({ uiPackageDir });
  await generateArtifactReadOnlyViewerLoaders(uiPackageDir);
  if (testAssets) await prepareUiTestAssets(uiPackageDir);
}

async function prepareUiTestAssets(uiPackageDir) {
  const repoRoot = resolve(uiPackageDir, '../..');
  const { EMBEDDED_FEATURE_POLICIES_OUTPUT, writeEmbeddedFeaturePolicies } =
    await import('../../../packages/protocol/scripts/generate-embedded-feature-policies.mjs');
  if (!existsSync(resolve(repoRoot, EMBEDDED_FEATURE_POLICIES_OUTPUT))) {
    await writeEmbeddedFeaturePolicies({ repoRoot });
  }

  const { generateBundledPluginUiArtifacts, resolveBundledPluginUiArtifactsOutputPath } =
    await import('./generateBundledPluginUiArtifacts.mjs');
  const inventoryPath = resolveBundledPluginUiArtifactsOutputPath(repoRoot);
  if (!existsSync(inventoryPath)) {
    await generateBundledPluginUiArtifacts({ repoRoot, publicationMode: 'source' });
  }

  const { prepareSourceUiAssets, resolveSourceUiAssetsRecordPath } = await import('./prepareSourceUiAssets.mjs');
  await prepareSourceUiAssets({
    uiPackageDir,
    outputDir: resolve(uiPackageDir, '.expo/hstack/source-assets'),
    recordPath: resolveSourceUiAssetsRecordPath(inventoryPath),
    includePublicBrowserWorkers: false,
  });
}

// Node resolves the module URL through aliases such as macOS /var but preserves argv.
if (process.argv[1] && existsSync(process.argv[1])
    && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  await prepareUiBrowserBundles({ testAssets: process.argv.includes('--test-assets') });
}
