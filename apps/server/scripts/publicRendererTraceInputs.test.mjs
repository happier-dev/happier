import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { preparePublicRendererAssets } from './preparePublicRendererAssets.mjs';

// The source-runtime producer digests every traced input by reading it, so a
// traced path must be a real file, never an esbuild virtual entry such as
// "(disabled):crypto" for a module the browser build stubs out.
test('public renderer trace returns only readable source files', async () => {
  const inputs = await preparePublicRendererAssets({ traceInputs: true });
  assert.ok(inputs.length > 0);
  const missing = inputs.filter((path) => !existsSync(path));
  assert.deepEqual(missing, []);
  const bundledFonts = fileURLToPath(new URL('../../ui/sources/constants/bundledFonts.ts', import.meta.url));
  assert.ok(!inputs.some((path) => resolve(path) === bundledFonts), 'public renderers must exclude the app font loader');
});
