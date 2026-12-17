// @ts-check

import { existsSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

/**
 * @param {string} uiDir
 * @param {string} distDir
 * @param {NodeJS.ProcessEnv} env
 */
async function uploadWithPinnedSentry(uiDir, distDir, env) {
  const requireFromUi = createRequire(path.join(uiDir, 'package.json'));
  const uploader = requireFromUi.resolve('@sentry/react-native/scripts/expo-upload-sourcemaps.js');
  const child = spawn(process.execPath, [uploader, distDir], { cwd: uiDir, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let attempted = false;
  let completed = false;
  /** @type {number | undefined} */
  let count;
  /** @param {NodeJS.ReadableStream} input @param {NodeJS.WritableStream} output */
  async function forward(input, output) {
    for await (const line of createInterface({ input, crlfDelay: Infinity })) {
      output.write(`${line}\n`);
      // The pinned Expo uploader exits zero even when it finds no matching source maps.
      if (line.includes('Uploading ') && line.endsWith(' bundle and sourcemap...')) attempted = true;
      if (line.includes('Uploaded bundles and sourcemaps to Sentry successfully.')) completed = true;
      const partial = line.match(/Uploaded (\d+) of \d+ bundles and sourcemaps/u);
      if (partial) count = Number(partial[1]);
    }
  }

  const [[code, signal]] = await Promise.all([
    once(child, 'close'),
    forward(child.stdout, process.stdout),
    forward(child.stderr, process.stderr),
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
  const uiRoot = path.resolve(uiDir);
  const dist = path.resolve(uiRoot, distDir);
  if (!existsSync(dist)) return { status: 'skipped', reason: `missing dist at ${dist}` };
  if (dryRun) return { status: 'skipped', reason: 'dry run' };

  let reason;
  try {
    if (await uploadWithPinnedSentry(uiRoot, dist, env)) return { status: 'uploaded' };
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
  if (!uiDir || !distDir) throw new Error('Sentry source-map upload requires --ui-dir and --dist-dir');
  const result = await maybeUploadSentryExpoSourceMaps({
    dryRun: false,
    uiDir,
    distDir,
    env: process.env,
  });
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
