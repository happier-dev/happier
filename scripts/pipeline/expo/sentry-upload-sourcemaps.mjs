// @ts-check

import { existsSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

/**
 * Resolve the exact uploader owned by the UI workspace rather than downloading
 * and executing a mutable package while the Sentry token is present.
 */
function resolveSentryExpoUploaderScript(uiDir) {
  const requireFromUi = createRequire(path.join(path.resolve(uiDir), 'package.json'));
  return requireFromUi.resolve('@sentry/react-native/scripts/expo-upload-sourcemaps.js');
}

async function runUpload(uiDir, distDir, env) {
  const script = resolveSentryExpoUploaderScript(uiDir);
  const child = spawn(process.execPath, [script, distDir], { cwd: uiDir, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let attempted = false;
  let completed = false;
  let count;
  async function forward(input, output) {
    for await (const line of createInterface({ input, crlfDelay: Infinity })) {
      output.write(`${line}\n`);
      // The pinned Expo uploader exits zero even with no matches, and its
      // success summary for a fully uploaded directory omits the count.
      if (line.includes(' bundle and sourcemap...') && line.includes('Uploading ')) attempted = true;
      if (line.includes('Uploaded bundles and sourcemaps to Sentry successfully.')) completed = true;
      const partial = line.match(/Uploaded (\d+) of \d+ bundles and sourcemaps/u);
      if (partial) count = Number(partial[1]);
    }
  }
  const [[code, signal]] = await Promise.all([
    once(child, 'close'), forward(child.stdout, process.stdout), forward(child.stderr, process.stderr),
  ]);
  if (code !== 0) throw new Error(`uploader ended with ${signal ?? `exit ${code}`}`);
  return count === undefined ? attempted && completed : count > 0;
}

/**
 * @param {{ dryRun: boolean; uiDir: string; distDir: string; env: NodeJS.ProcessEnv }} input
 * @returns {Promise<{ status: 'uploaded' | 'skipped' | 'failed'; reason?: string }>}
 */
export async function maybeUploadSentryExpoSourceMaps({ dryRun, uiDir, distDir, env }) {
  if (!env.SENTRY_AUTH_TOKEN?.trim()) return { status: 'skipped', reason: 'missing SENTRY_AUTH_TOKEN' };
  const dist = path.resolve(uiDir, distDir);
  if (!existsSync(dist)) return { status: 'skipped', reason: `missing dist at ${dist}` };
  if (dryRun) return { status: 'skipped', reason: 'dry run' };

  let reason;
  try {
    if (await runUpload(uiDir, dist, env)) return { status: 'uploaded' };
    reason = 'no bundles and source maps were uploaded';
  } catch (error) {
    reason = error instanceof Error ? error.message : String(error);
  }
  console.warn(`[release] Sentry source-map upload failed: ${reason}`);
  return { status: 'failed', reason };
}

function parseArgs(argv) {
  const values = new Map();
  for (let index = 0; index < argv.length; index += 1) {
    const key = argv[index];
    const value = argv[index + 1];
    if (!key?.startsWith('--') || !value || value.startsWith('--')) continue;
    values.set(key, value);
    index += 1;
  }
  return values;
}

export async function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  const uiDir = String(args.get('--ui-dir') ?? '').trim();
  const distDir = String(args.get('--dist-dir') ?? '').trim();
  if (!uiDir || !distDir) {
    throw new Error('Sentry source-map upload requires --ui-dir and --dist-dir');
  }
  const result = await maybeUploadSentryExpoSourceMaps({ dryRun: false, uiDir, distDir, env: process.env });
  console.log(JSON.stringify(result));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
