import { createRequire } from 'node:module';
import { dirname } from 'node:path';

const requireUi = createRequire(new URL('../../../apps/ui/package.json', import.meta.url));
const packageRoot = (name) => dirname(requireUi.resolve(`${name}/package.json`));

export const browserFixtureResolution = {
  resolveExtensions: ['.web.tsx', '.web.ts', '.web.jsx', '.web.js', '.tsx', '.ts', '.jsx', '.js', '.css', '.json'],
  alias: {
    react: packageRoot('react'),
    'react-dom': packageRoot('react-dom'),
    'react-native': packageRoot('react-native-web'),
    'react-native-svg': requireUi.resolve('react-native-svg/lib/module/elements.web.js'),
    '@react-native/assets-registry/registry': requireUi.resolve('react-native-web/dist/modules/AssetRegistry/index.js'),
  },
  plugins: [{
    name: 'browser-svg-native-sound',
    setup(build) {
      // The dependency loads this module only when Platform.OS is android.
      build.onResolve({ filter: /NativeSvgSoundModule$/ }, ({ importer }) => {
        if (importer.startsWith(packageRoot('react-native-svg'))) {
          return { path: 'svg-native-sound', namespace: 'browser-fixture' };
        }
      });
      build.onLoad({ filter: /^svg-native-sound$/, namespace: 'browser-fixture' }, () => ({
        contents: 'export default undefined;',
      }));
    },
  }],
};
