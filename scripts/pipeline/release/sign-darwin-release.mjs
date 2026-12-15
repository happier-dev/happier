// @ts-check

import { execFileSync, spawn } from 'node:child_process';
import { copyFile, mkdir, rm } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { allowlistReleaseBuildEnv } from '../secrets/load-secrets.mjs';

const targets = /** @type {const} */ (['darwin-arm64', 'darwin-x64']);
const products = {
  cli: ['happier', 'happier-memory-runtime', 'happier-difftastic'],
  hstack: ['hstack'],
  server: ['happier-server'],
};
const notarizer = fileURLToPath(new URL('./notarize-standalone-binary.mjs', import.meta.url));
const smokeModule = new URL('./verify-artifacts.mjs', import.meta.url).href;
const appleKeys = /** @type {const} */ (['APPLE_API_KEY_ID', 'APPLE_API_ISSUER_ID', 'APPLE_API_PRIVATE_KEY']);

/** @param {string[]} argv @param {NodeJS.ProcessEnv} env */
async function runNodeCommand(argv, env) {
  await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, argv, { env, stdio: 'inherit' });
    child.once('error', reject);
    child.once('close', (status, signal) => {
      if (status === 0) resolve(undefined);
      else reject(new Error(`[release] Darwin finalization child failed with ${signal ?? `exit ${status}`}`));
    });
  });
}

/** @param {NodeJS.ProcessEnv} env */
function installedDeveloperId(env) {
  const identities = execFileSync('security', ['find-identity', '-v', '-p', 'codesigning'], {
    env,
    encoding: 'utf8',
  });
  const matches = [...identities.matchAll(/^\s*\d+\) ([A-Fa-f0-9]{40}) "Developer ID Application: .+"$/gm)];
  if (matches.length !== 1) {
    throw new Error('[release] Install one Developer ID Application identity or select one explicitly with --identity.');
  }
  return matches[0][1];
}

/**
 * @param {string[]} argv
 * @param {{env?: NodeJS.ProcessEnv; runNode?: typeof runNodeCommand}} options
 */
export async function releaseSignDarwin(argv, { env = process.env, runNode = runNodeCommand } = {}) {
  const { values } = parseArgs({
    args: argv,
    options: {
      product: { type: 'string' },
      version: { type: 'string' },
      in: { type: 'string' },
      out: { type: 'string' },
      target: { type: 'string' },
      identity: { type: 'string' },
    },
  });
  const { product, version, target } = values;
  if (product !== 'cli' && product !== 'hstack' && product !== 'server') {
    throw new Error('[release] --product must be cli, hstack, or server');
  }
  if (!version || !/^\d+\.\d+\.\d+(?:[-+][\w.+-]+)?$/u.test(version)) {
    throw new Error('[release] --version must be a release version');
  }
  if (!values.in || !values.out) throw new Error('[release] --in and --out are required');
  if (target && !targets.some((value) => value === target)) {
    throw new Error('[release] --target must be darwin-arm64 or darwin-x64');
  }

  const input = resolve(values.in);
  const out = resolve(values.out);
  const buildEnv = allowlistReleaseBuildEnv(env);
  const identity = values.identity ?? installedDeveloperId(buildEnv);
  const notaryEnv = { ...buildEnv };
  for (const key of appleKeys) {
    if (!env[key]?.trim()) throw new Error(`[release] ${key} is required`);
    notaryEnv[key] = env[key];
  }

  const selectedTargets = targets.filter((value) => !target || value === target);
  await mkdir(join(out, 'notary'), { recursive: true });
  const results = await Promise.allSettled(selectedTargets.map(async (architecture) => {
    const binaries = await Promise.allSettled(products[product].map(async (binary) => {
      const payload = `${binary}-v${version}-${architecture}`;
      const archive = join(input, `${payload}.tar.gz`);
      const suffix = binary === 'happier' ? 'cli' : binary === 'happier-server' ? 'server' : binary;
      const evidence = join(out, 'notary', `${architecture}.${suffix}.json`);
      const args = [notarizer, '--archive', archive, '--expected-payload', payload, '--identity', identity, '--out', evidence];
      if (binary === 'happier') args.push('--refresh-cli-runtime-asset-manifest');
      // The archive finalizer re-extracts and verifies notarization evidence
      // before replacing the input archive with the final bytes.
      await runNode(args, notaryEnv);
      if (product === 'cli') {
        await runNode([
          '--input-type=module', '-e',
          `import { smokeTestArchive } from ${JSON.stringify(smokeModule)}; await smokeTestArchive({ archivePath: process.argv[1] });`,
          archive,
        ], buildEnv);
      }
      return [archive, evidence, ...(product === 'server' ? [] : [`${evidence}.notary-log.json`])];
    }));
    const files = binaries.flatMap((result) => {
      if (result.status === 'rejected') throw result.reason;
      return result.value;
    });
    return { architecture, files };
  }));
  const leaves = results.map((result) => {
    if (result.status === 'rejected') throw result.reason;
    return result.value;
  });
  for (const { architecture, files } of leaves) {
    const leaf = join(out, architecture);
    // A reused --out must not hand stale archives from an earlier version to the leaf.
    await rm(leaf, { recursive: true, force: true });
    await mkdir(leaf, { recursive: true });
    await Promise.all(files.map((file) => copyFile(file, join(leaf, basename(file)))));
  }
  return leaves.map(({ architecture }) => join(out, architecture));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  releaseSignDarwin(process.argv.slice(2)).then((leaves) => {
    console.log(JSON.stringify({ leaves }));
  }).catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
