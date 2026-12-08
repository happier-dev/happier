#!/usr/bin/env bun

import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

import { buildBunBinary } from './buildBunBinary.mjs';

const requireFromServer = createRequire(new URL('../../../apps/server/package.json', import.meta.url));
const pgliteDir = dirname(requireFromServer.resolve('@electric-sql/pglite'));

// Bun flattens the bundle into its virtual root. PGlite opens these assets
// by filename at runtime, so they must be embedded with their original names.
await buildBunBinary({
  assets: ['pglite.data', 'pglite.wasm'].map((name) => join(pgliteDir, name)),
});
