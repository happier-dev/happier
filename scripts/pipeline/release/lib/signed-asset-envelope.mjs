// @ts-check

import { existsSync } from 'node:fs';
import { rm, stat, writeFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';

import { fileSha256 } from './artifact-checksums.mjs';
import { signReleaseFile } from './minisign-sign.mjs';

function fail(message) {
  throw new Error(`[release] ${message}`);
}

/**
 * @param {unknown} value
 * @param {string} label
 */
function requireFilenameSegment(value, label) {
  const segment = String(value ?? '').trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9._+-]*$/.test(segment)) {
    fail(`${label} must be a safe release filename segment.`);
  }
  return segment;
}

/**
 * @param {unknown} value
 */
function requireFlatAssetName(value) {
  const name = String(value ?? '').trim();
  if (!name || basename(name) !== name || name === '.' || name === '..') {
    fail(`release asset name must be a non-empty flat filename: ${name || '<empty>'}`);
  }
  return name;
}

/**
 * Create a checksum manifest and its two minisign signatures for one flat GitHub Release asset set.
 *
 * The declared paths are the complete release envelope payload. Callers retain ownership of
 * constructing their surface-specific artifacts; this helper only binds those exact bytes.
 *
 * @param {{
 *   assetsDir: string;
 *   product: string;
 *   version: string;
 *   assetNames: readonly string[];
 *   trustedComment: string;
 *   env?: NodeJS.ProcessEnv;
 * }} params
 */
export async function createSignedReleaseAssetEnvelope(params) {
  const assetsDir = resolve(String(params.assetsDir ?? '').trim());
  const product = requireFilenameSegment(params.product, 'product');
  const version = requireFilenameSegment(params.version, 'version');
  const assetNames = [...new Set(params.assetNames.map(requireFlatAssetName))].sort((left, right) => left.localeCompare(right));
  if (assetNames.length !== params.assetNames.length) {
    fail('release asset names must be unique.');
  }
  if (assetNames.length === 0) fail('release asset envelope requires at least one asset.');

  const stats = await Promise.all(assetNames.map(async (name) => {
    const assetPath = join(assetsDir, name);
    const info = await stat(assetPath).catch(() => null);
    if (!info?.isFile()) fail(`declared release asset is missing or not a file: ${name}`);
    return { name, path: assetPath };
  }));

  const checksumsName = `checksums-${product}-v${version}.txt`;
  const signatureName = `${checksumsName}.minisig`;
  const signature2Name = `${checksumsName}.minisig2`;
  const checksumsPath = join(assetsDir, checksumsName);
  if ([checksumsName, signatureName, signature2Name].some((name) => existsSync(join(assetsDir, name)))) {
    fail(`release asset envelope already exists for ${product} v${version}; reuse the immutable release instead of replacing it.`);
  }

  const checksumLines = await Promise.all(stats.map(async ({ name, path }) => `${await fileSha256(path)}  ${name}`));
  await writeFile(checksumsPath, `${checksumLines.join('\n')}\n`, 'utf8');

  try {
    const signed = await signReleaseFile({
      path: checksumsPath,
      trustedComment: String(params.trustedComment ?? '').trim(),
      env: { ...process.env, ...(params.env ?? {}) },
    });
    if (!signed) fail('MINISIGN_SECRET_KEY and MINISIGN2_SECRET_KEY are required to sign a release asset envelope.');
  } catch (error) {
    await rm(checksumsPath, { force: true });
    throw error;
  }

  return { checksumsName, signatureName, signature2Name };
}
