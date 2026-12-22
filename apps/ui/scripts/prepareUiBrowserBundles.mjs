import { existsSync, realpathSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { generateArtifactReadOnlyViewerLoaders } from './generateArtifactReadOnlyViewerLoaders.mjs';
import { UI_BROWSER_BUNDLE_PATHS } from './sourceUiAssetPaths.mjs';
import { resolveUiPostinstallTasks } from '../tools/resolveUiPostinstallTasks.mjs';
import { vendorMonaco } from '../tools/postinstall/vendorMonaco.mjs';

export async function prepareHostedHtmlGuest(uiPackageDir) {
  const repoRoot = resolve(uiPackageDir, '../..');
  const { buildHostedHtmlGuestBootstrap } = await import('../../../packages/plugin-sdk/scripts/buildHostedHtmlGuestBootstrap.mjs');
  await buildHostedHtmlGuestBootstrap({
    packageRoot: resolve(repoRoot, 'packages/plugin-sdk'),
    outputFile: resolve(uiPackageDir, UI_BROWSER_BUNDLE_PATHS.hostedGuest),
    // Hosted HTML draws plugin-ui's controls from plugin-ui's own metrics.
    presentationKit: resolve(repoRoot, 'packages/plugin-ui/src/hostedHtml/hostedHtmlKit.ts'),
  });
}

export async function prepareUiBrowserBundles({
  uiPackageDir = resolve(dirname(fileURLToPath(import.meta.url)), '..'),
  env = process.env,
} = {}) {
  // A finite source checkout can borrow node_modules without running postinstall.
  if (resolveUiPostinstallTasks({ env }).includes('vendor-monaco')) {
    vendorMonaco({ expoAppDir: uiPackageDir });
  }
  await prepareHostedHtmlGuest(uiPackageDir);
  const { buildStreamWebViewBundle } = await import('../tools/stream/buildStreamWebViewBundle.mjs');
  await buildStreamWebViewBundle({ expoAppDir: uiPackageDir });
  await generateArtifactReadOnlyViewerLoaders(uiPackageDir);
}

// Node resolves the module URL through aliases such as macOS /var but preserves argv.
if (process.argv[1] && existsSync(process.argv[1])
    && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  await prepareUiBrowserBundles();
}
