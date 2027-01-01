// @ts-check
// Proves the desktop auto-updater would accept what both feeds point at: every platform entry's
// signature must verify against the artifact the entry names, in latest-v2.json with the updater
// public key the app is built with, in latest.json with the one 0.2 apps carry. make-latest-json only
// checks that a signature is well-formed, and artifact-verify covers the CLI/hstack/server products,
// not the Tauri updater manifest.
//
// Verification is minisign's own (`minisign -V`): Tauri updater signatures are minisign signatures,
// and the prepare job already installs minisign to sign the release envelope. The current key is read
// from the checked-out Tauri configs (the job's trusted control checkout), which carry one updater key.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { normalizePublicReleaseChannel } from '../release/lib/public-release-rings.mjs';
import { verifyWithMinisign } from '../release/lib/minisign-verify.mjs';
import { resolveTauriChannelConfigFile } from './channel-config.mjs';

/** The updater public key of released 0.2 apps, which read latest.json. */
const UPDATER_PUBLIC_KEY_0_2 = 'RWTv8bDzGGLpq1HR3/oQAmnG9AXJGyhiGkm81fnFNtzAyYVPuMfVDVZy';

/**
 * The updater public key (minisign 2 key line) an environment's app embeds.
 * @param {{ tauriDir: string; environment: 'production' | 'preview' | 'publicdev' | 'alpha' }} params
 */
export function readUpdaterPublicKey({ tauriDir, environment }) {
  const read = (/** @type {string} */ name) => JSON.parse(fs.readFileSync(path.join(tauriDir, name), 'utf8'))?.plugins?.updater?.pubkey;
  const encoded = read(resolveTauriChannelConfigFile(environment)) ?? read('tauri.conf.json');
  if (typeof encoded !== 'string' || !encoded.trim()) throw new Error(`no updater pubkey configured for ${environment}`);
  const keyLine = Buffer.from(encoded, 'base64').toString('utf8').split(/\r?\n/u).map((line) => line.trim()).filter(Boolean).at(-1);
  const key = Buffer.from(keyLine ?? '', 'base64');
  if (!keyLine || key.length !== 42 || key.toString('latin1', 0, 2) !== 'SL') throw new Error(`updater pubkey for ${environment} is not a minisign 2 public key`);
  return keyLine;
}

/**
 * The one file under `root` that a feed entry's url names.
 * @param {string} root @param {{ url?: string }} entry
 */
export function findUpdaterArtifact(root, entry) {
  const name = decodeURIComponent(String(entry?.url ?? '').split('/').pop() ?? '');
  if (!name) throw new Error('an updater feed entry has no artifact url');
  const stack = [root];
  const found = [];
  while (stack.length) {
    const dir = /** @type {string} */ (stack.pop());
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) stack.push(full);
      else if (entry.isFile() && entry.name === name) found.push(full);
    }
  }
  if (found.length !== 1) throw new Error(`expected exactly one updater artifact named ${name} under ${root}, found ${found.length}`);
  return /** @type {string} */ (found[0]);
}

/**
 * @param {{
 *   latestJsonPath: string;
 *   artifactsDir: string;
 *   publicKey: string;
 *   verify?: typeof verifyWithMinisign;
 * }} params
 */
export function verifyUpdaterManifestSignatures({ latestJsonPath, artifactsDir, publicKey, verify = verifyWithMinisign }) {
  const feed = path.basename(latestJsonPath);
  const manifest = JSON.parse(fs.readFileSync(latestJsonPath, 'utf8'));
  const platforms = Object.entries(manifest?.platforms ?? {});
  if (platforms.length === 0) throw new Error(`${latestJsonPath} lists no platforms`);
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'happier-updater-verify-'));
  try {
    return platforms.map(([platform, entry]) => {
      const artifactPath = findUpdaterArtifact(artifactsDir, /** @type {{ url?: string }} */ (entry));
      const name = path.basename(artifactPath);
      const signatureFile = path.join(scratch, `${platform}.minisig`);
      fs.writeFileSync(signatureFile, Buffer.from(String(/** @type {{ signature?: string }} */ (entry)?.signature ?? ''), 'base64'));
      try {
        verify({ artifactPath, signatureFile, publicKey });
      } catch (error) {
        const detail = error instanceof Error ? error.message : error;
        throw new Error(`${feed} ${platform}: the updater would reject ${name} (signature does not verify with the configured key): ${detail}`);
      }
      return { platform, artifact: name };
    });
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

function main() {
  const { values } = parseArgs({
    options: {
      environment: { type: 'string' },
      'latest-json': { type: 'string', default: 'dist/tauri/publish/latest.json' },
      'artifacts-dir': { type: 'string', default: 'dist/tauri/updates' },
      'tauri-dir': { type: 'string', default: 'apps/ui/src-tauri' },
    },
    allowPositionals: false,
  });
  const ring = normalizePublicReleaseChannel(String(values.environment ?? '').trim());
  if (!ring) throw new Error(`--environment must be dev|preview|alpha|production (got: ${values.environment ?? '<empty>'})`);
  const environment = ring === 'stable' ? 'production' : ring;
  const latestJsonPath = path.resolve(String(values['latest-json']));
  for (const [feedPath, publicKey] of [
    [latestJsonPath, UPDATER_PUBLIC_KEY_0_2],
    [path.join(path.dirname(latestJsonPath), 'latest-v2.json'), readUpdaterPublicKey({ tauriDir: path.resolve(String(values['tauri-dir'])), environment })],
  ]) {
    const verified = verifyUpdaterManifestSignatures({ latestJsonPath: feedPath, artifactsDir: path.resolve(String(values['artifacts-dir'])), publicKey });
    console.log(`[pipeline] ${path.basename(feedPath)} updater signatures verified (${environment}): ${verified.map((entry) => entry.platform).join(', ')}`);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
