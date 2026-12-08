// @ts-check

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import { downloadReleaseAssetWithRetry } from './lib/release-asset-transfer.mjs';

// Keep the candidate verifier's immutable snapshot and asset-ID binding here;
// every network read uses the shared transfer retry owner.
const { values } = parseArgs({ options: {
  repository: { type: 'string' }, tag: { type: 'string' }, directory: { type: 'string' },
} });
const repository = String(values.repository ?? '').trim();
const tag = String(values.tag ?? '').trim();
const directory = path.resolve(String(values.directory ?? ''));
if (!/^[\w.-]+\/[\w.-]+$/u.test(repository) || !tag || !values.directory) {
  throw new Error('--repository, --tag and --directory are required');
}

/** @param {string} endpoint */
async function readSnapshot(endpoint) {
  const release = await downloadReleaseAssetWithRetry({ name: tag, download: (timeoutMs) =>
    JSON.parse(execFileSync('gh', ['api', endpoint], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: timeoutMs })),
  });
  if (!Number.isSafeInteger(release.id) || release.id < 1 || release.tag_name !== tag || release.draft !== false || !Array.isArray(release.assets) || release.assets.length === 0) {
    throw new Error(`Immutable release ${tag} returned invalid release identity or no downloadable assets`);
  }
  const names = new Set();
  const assets = release.assets.map((/** @type {{ id: number; name: string }} */ asset) => {
    if (!Number.isSafeInteger(asset.id) || asset.id < 1 || typeof asset.name !== 'string' || !asset.name || asset.name === '.' || asset.name === '..' || /[/\\]/u.test(asset.name) || names.has(asset.name)) {
      throw new Error(`Immutable release ${tag} returned an invalid or duplicate asset row`);
    }
    names.add(asset.name);
    return { id: asset.id, name: asset.name };
  });
  return { id: release.id, tag: release.tag_name, draft: release.draft, assets };
}

const snapshot = await readSnapshot(`repos/${repository}/releases/tags/${encodeURIComponent(tag)}`);
fs.mkdirSync(directory, { recursive: true });
const scratch = fs.mkdtempSync(path.join(path.dirname(directory), '.happier-asset-'));
try {
  for (const asset of snapshot.assets) {
    const partial = path.join(scratch, String(asset.id));
    await downloadReleaseAssetWithRetry({ name: asset.name, download(timeoutMs) {
      const descriptor = fs.openSync(partial, 'w');
      try {
        execFileSync('gh', ['api', `repos/${repository}/releases/assets/${asset.id}`, '-H', 'Accept: application/octet-stream'], {
          stdio: ['ignore', descriptor, 'pipe'], timeout: timeoutMs,
        });
      } finally {
        fs.closeSync(descriptor);
      }
    } });
    fs.renameSync(partial, path.join(directory, asset.name));
  }
  const current = await readSnapshot(`repos/${repository}/releases/${snapshot.id}`);
  if (JSON.stringify(current) !== JSON.stringify(snapshot)) {
    throw new Error(`Immutable release ${tag} changed while its assets were being downloaded`);
  }
} finally {
  fs.rmSync(scratch, { recursive: true, force: true });
}
