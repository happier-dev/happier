import { fileURLToPath } from 'node:url';
import { isSvgAndroidTouchSoundImport } from '../../../packages/plugin-sdk/src/ui/build/isSvgAndroidTouchSoundImport.ts';

const stubPath = fileURLToPath(new URL('./publicRendererNativeOnlyStub.mjs', import.meta.url));

/**
 * react-native-svg 15.16 lazily requires an Android-only touch-sound TurboModule.
 * react-native-web has no TurboModuleRegistry, so esbuild rejects the import even
 * though web never executes that branch. Resolve it to a real stub file so the
 * source-runtime producer can still digest every traced input.
 */
export const publicRendererNativeOnlyPlugin = {
  name: 'public-renderer-native-only',
  setup({ onResolve }) {
    onResolve({ filter: /NativeSvgSoundModule/ }, ({ path, importer }) =>
      isSvgAndroidTouchSoundImport(path, importer) ? { path: stubPath } : undefined);
  },
};
