import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';

const require = createRequire(import.meta.url);

export function resolveVitestNodeCommand(packageRoot) {
  const manifestPath = require.resolve('vitest/package.json', { paths: [packageRoot] });
  const cli = JSON.parse(readFileSync(manifestPath, 'utf8')).bin?.vitest;
  if (typeof cli !== 'string') throw new Error(`Vitest at ${manifestPath} has no vitest binary.`);
  return {
    command: process.execPath,
    argsPrefix: [resolve(dirname(manifestPath), cli)],
  };
}
