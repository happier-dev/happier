import { createRequire } from 'node:module';
import { resolve } from 'node:path';

/** Prepare a headless build with the installed Expo SDK's platform resolver and file map. */
export async function prepareExpoMetro(uiDir, { isExporting } = { isExporting: true }) {
  const projectRequire = createRequire(resolve(uiDir, 'package.json'));
  const sdkRequire = createRequire(projectRequire.resolve('expo/package.json'));
  const { getConfig } = sdkRequire('@expo/config');
  const { loadMetroConfigAsync } = sdkRequire('@expo/cli/build/src/start/server/metro/instantiateMetro.js');
  const { replaceMetroFileMap } = sdkRequire('@expo/cli/build/src/start/server/metro/createFileMap-fork.js');
  const { runMetro } = projectRequire('metro');
  const { exp } = getConfig(uiDir, { skipSDKVersionRequirement: true });
  let metro;
  const { config: resolvedConfig } = await loadMetroConfigAsync(uiDir, {}, {
    exp, isExporting, getMetroBundler: () => metro.getBundler().getBundler(),
  });
  const config = {
    ...resolvedConfig,
    resolver: { ...resolvedConfig.resolver },
    serializer: { ...resolvedConfig.serializer },
    server: { ...resolvedConfig.server },
    transformer: { ...resolvedConfig.transformer },
  };
  return {
    config,
    webExportOptions(entryFile) {
      const { getMetroDirectBundleOptionsForExpoConfig } = sdkRequire('@expo/cli/build/src/start/server/middleware/metroOptions.js');
      return getMetroDirectBundleOptionsForExpoConfig(uiDir, exp, {
        mainModuleName: entryFile, platform: 'web', mode: 'production', environment: 'client',
        output: 'static', splitChunks: true, isExporting: true, includeSourceMaps: false,
      });
    },
    async start() {
      await replaceMetroFileMap(async () => {
        metro = await runMetro(config, { watch: false, waitForBundler: true });
        return { metro };
      });
      return metro;
    },
  };
}
