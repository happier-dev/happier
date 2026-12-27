import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { build } from 'esbuild';
import { expect, it } from 'vitest';

import { withTempDir } from '@/testkit/fs/tempDir';

it('finds the Expo class when the SDK is a split chunk, as in the packaged program', async () => {
  await withTempDir('happier-expo-chunk-', async outdir => {
    const source = fileURLToPath(new URL('..', import.meta.url));
    await build({ entryPoints: [join(source, 'api/expoSdk.ts')], outdir, bundle: true, splitting: true, format: 'esm',
      platform: 'node', outExtension: { '.js': '.mjs' }, alias: { '@': source.replace(/[\\/]$/u, '') }, logLevel: 'silent',
      banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" } });
    const packaged = await import(pathToFileURL(join(outdir, 'expoSdk.mjs')).href) as typeof import('./expoSdk');

    const { Expo } = await packaged.loadExpoSdk();
    expect(Expo.isExpoPushToken('ExponentPushToken[abc]')).toBe(true);
  });
});
