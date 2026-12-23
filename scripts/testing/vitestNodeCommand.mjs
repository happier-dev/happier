import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';

const require = createRequire(import.meta.url);

// Only the directly admitted wrapper owns this handoff. Keep its byte and
// compute reservations until exit, even if the broker cannot release the writer.
export async function yieldVitestWriterAfterSetup() {
  if (!process.env.HAPPIER_VITEST_YIELD_AFTER_SETUP) return;
  delete process.env.HAPPIER_VITEST_YIELD_AFTER_SETUP;
  try {
    const { setCommitAdmissionDiskIdle } = await import('../../apps/stack/scripts/utils/proc/admission_client.mjs');
    await setCommitAdmissionDiskIdle(process.env, true);
  } catch (error) {
    console.warn('Vitest could not yield its disk writer after setup:', error.message);
  }
}

export function resolveVitestNodeCommand(packageRoot) {
  const manifestPath = require.resolve('vitest/package.json', { paths: [packageRoot] });
  const cli = JSON.parse(readFileSync(manifestPath, 'utf8')).bin?.vitest;
  if (typeof cli !== 'string') throw new Error(`Vitest at ${manifestPath} has no vitest binary.`);
  return {
    command: process.execPath,
    argsPrefix: [resolve(dirname(manifestPath), cli)],
  };
}
