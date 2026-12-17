import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sidecarCliLoggerBoundary } from './sourceRuntimeEntries.mjs';

const esbuild = createRequire(import.meta.url)('esbuild');

// A sidecar can reach CLI modules that import any runtime export of the logger,
// not only `logger`; the boundary must keep the bundle resolvable without the logger's closure.
test('sidecar logger boundary keeps every runtime logger export importable without its closure', async () => {
  const root = await mkdtemp(join(tmpdir(), 'sidecar-logger-'));
  try {
    await mkdir(join(root, 'apps/cli/src/ui'), { recursive: true });
    await writeFile(join(root, 'apps/cli/src/ui/logger.ts'), [
      "import { heavy } from './heavyClosure';",
      'export type LogFileInfo = { path: string };',
      'export class Logger { debug() { heavy(); } }',
      'export let logger = new Logger();',
      'export function bindProcessLogger() { return () => undefined; }',
      'export async function listDaemonLogFiles(limit = 50) { heavy(); return []; }',
      'export const getLatestDaemonLog = async () => null;',
    ].join('\n'));
    await writeFile(join(root, 'entry.mjs'), [
      "import { logger, listDaemonLogFiles, getLatestDaemonLog, bindProcessLogger, Logger } from './apps/cli/src/ui/logger.ts';",
      'logger.debug("x");',
      'export const out = [typeof listDaemonLogFiles, typeof getLatestDaemonLog, typeof bindProcessLogger, typeof Logger];',
    ].join('\n'));
    const result = await esbuild.build({ absWorkingDir: root, entryPoints: [join(root, 'entry.mjs')], bundle: true,
      platform: 'node', format: 'esm', write: false, logLevel: 'silent', metafile: true, plugins: [sidecarCliLoggerBoundary] });
    assert.equal(Object.keys(result.metafile.inputs).some((path) => path.includes('heavyClosure')), false);
    const url = `data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`;
    assert.deepEqual((await import(url)).out, ['function', 'function', 'function', 'function']);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
