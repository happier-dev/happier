// @ts-check

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import {
  formatPublicReleaseChannel,
  formatPublicReleaseChannelChoices,
  normalizePublicReleaseChannel,
  resolveRollingReleaseTagSuffix,
} from '../release/lib/public-release-rings.mjs';
import { signReleaseFile } from '../release/lib/minisign-sign.mjs';
import { createSignedReleaseAssetEnvelope } from '../release/lib/signed-asset-envelope.mjs';
import { findUpdaterArtifact } from './verify-updater-manifest.mjs';

function fail(message) {
  console.error(message);
  process.exit(1);
}

/**
 * @param {unknown} value
 * @param {string} name
 */
function parseBool(value, name) {
  const raw = String(value ?? '').trim().toLowerCase();
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  fail(`${name} must be 'true' or 'false' (got: ${value})`);
}

/**
 * @param {{ dryRun: boolean }} opts
 * @param {string} cmd
 * @param {string[]} args
 * @param {{ cwd?: string; stdio?: 'inherit' | 'pipe'; env?: Record<string, string> }} [extra]
 * @returns {string}
 */
function run(opts, cmd, args, extra) {
  const cwd = extra?.cwd ? path.resolve(extra.cwd) : process.cwd();
  const printable = `${cmd} ${args.map((a) => (a.includes(' ') ? JSON.stringify(a) : a)).join(' ')}`;
  if (opts.dryRun) {
    console.log(`[dry-run] (cwd: ${cwd}) ${printable}`);
    return '';
  }

  return execFileSync(cmd, args, {
    cwd,
    env: { ...process.env, ...(extra?.env ?? {}) },
    encoding: 'utf8',
    stdio: extra?.stdio ?? 'inherit',
    timeout: 30 * 60_000,
  });
}

/**
 * @param {string} repoRoot
 * @param {string} fromDir
 * @param {string} toDir
 * @param {{ dryRun: boolean }} opts
 */
function copyDir(repoRoot, fromDir, toDir, opts) {
  const src = path.resolve(repoRoot, fromDir);
  const dst = path.resolve(repoRoot, toDir);
  if (opts.dryRun) {
    console.log(`[dry-run] copy dir: ${path.relative(repoRoot, src)} -> ${path.relative(repoRoot, dst)}`);
    return;
  }
  fs.mkdirSync(dst, { recursive: true });
  fs.cpSync(src, dst, { recursive: true });
}

/**
 * @param {string} repoRoot
 * @param {string} fromDir
 * @param {string} toDir
 * @param {{ search: string; replacement: string }} replacement
 * @param {{ dryRun: boolean }} opts
 */
function copyDirFlattened(repoRoot, fromDir, toDir, opts) {
  const src = path.resolve(repoRoot, fromDir);
  const dst = path.resolve(repoRoot, toDir);
  if (opts.dryRun) {
    console.log(`[dry-run] copy dir: ${path.relative(repoRoot, src)} -> ${path.relative(repoRoot, dst)}`);
    return;
  }

  if (fs.existsSync(dst)) {
    fail(`Refusing to replace an existing immutable desktop asset directory: ${path.relative(repoRoot, dst)}`);
  }

  /** @type {Array<{ fromPath: string; name: string }>} */
  const files = [];
  const seenNames = new Set();
  const queue = [src];
  while (queue.length > 0) {
    const current = queue.pop();
    const entries = fs.readdirSync(current, { withFileTypes: true }).sort((left, right) => left.name.localeCompare(right.name));
    for (const entry of entries) {
      const fromPath = path.join(current, entry.name);
      if (entry.isDirectory()) {
        queue.push(fromPath);
        continue;
      }
      if (!entry.isFile()) continue;
      if (seenNames.has(entry.name)) {
        fail(`Cannot flatten desktop release assets with duplicate filename: ${entry.name}`);
      }
      seenNames.add(entry.name);
      files.push({ fromPath, name: entry.name });
    }
  }

  fs.mkdirSync(dst, { recursive: true });
  for (const { fromPath, name } of files) {
    fs.copyFileSync(fromPath, path.join(dst, name));
  }
}

/**
 * @param {string} repoRoot
 * @param {string} fromFile
 * @param {string} toFile
 * @param {{ dryRun: boolean }} opts
 */
function copyFile(repoRoot, fromFile, toFile, opts) {
  const src = path.resolve(repoRoot, fromFile);
  const dst = path.resolve(repoRoot, toFile);
  if (opts.dryRun) {
    console.log(`[dry-run] copy file: ${path.relative(repoRoot, src)} -> ${path.relative(repoRoot, dst)}`);
    return;
  }
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.copyFileSync(src, dst);
}

/**
 * Writes the feed of 0.3 and later apps: latest.json with a minisign 2 signature for each artifact.
 * latest.json itself keeps the signatures 0.2 apps check.
 *
 * @param {{ latestJson: string; latestV2Json: string; artifactsDir: string }} paths
 */
async function writeLatestV2Json({ latestJson, latestV2Json, artifactsDir }) {
  const feed = JSON.parse(fs.readFileSync(latestJson, 'utf8'));
  for (const entry of Object.values(feed.platforms)) {
    const artifact = findUpdaterArtifact(artifactsDir, entry);
    const signed = await signReleaseFile({ path: artifact, trustedComment: `file:${path.basename(artifact)}\tversion:${feed.version}` });
    if (!signed) throw new Error('MINISIGN_SECRET_KEY and MINISIGN2_SECRET_KEY are required to sign the desktop update feed.');
    entry.signature = fs.readFileSync(signed.signature2Path).toString('base64');
    // The feed carries the signature; neither file is published.
    fs.rmSync(signed.signaturePath);
    fs.rmSync(signed.signature2Path);
  }
  fs.writeFileSync(latestV2Json, `${JSON.stringify(feed, null, 2)}\n`);
}

/**
 * @param {string} uiVersion
 */
function normalizeBaseVersion(uiVersion) {
  const m = String(uiVersion ?? '').trim().match(/^(\d+)\.(\d+)\.(\d+)/);
  if (!m) fail(`Invalid ui version: ${uiVersion}`);
  return `${m[1]}.${m[2]}.${m[3]}`;
}

/**
 * @param {string} uiVersion
 * @param {string} suffix
 */
function computeRollingVersion(uiVersion, suffix) {
  const base = normalizeBaseVersion(uiVersion);
  const runNumberRaw = Number(process.env.GITHUB_RUN_NUMBER ?? '');
  const runNumber = Number.isFinite(runNumberRaw) ? Math.max(0, Math.floor(runNumberRaw)) : Math.floor(Date.now() / 1000);
  return `${base}-${suffix}.${runNumber}`;
}

async function main() {
  const repoRoot = path.resolve(process.cwd());
  const { values } = parseArgs({
    options: {
      environment: { type: 'string' },
      'ui-version': { type: 'string' },
      repo: { type: 'string' },
      'artifacts-dir': { type: 'string', default: 'dist/tauri/updates' },
      'publish-dir': { type: 'string', default: 'dist/tauri/publish' },
      'dry-run': { type: 'boolean', default: false },
    },
    allowPositionals: false,
  });

  const requestedEnvironment = String(values.environment ?? '').trim();
  if (!requestedEnvironment) fail('--environment is required');
  const normalizedChannel = normalizePublicReleaseChannel(requestedEnvironment);
  const environment = normalizedChannel === 'stable' ? 'production' : normalizedChannel;
  if (!environment) {
    fail(
      `--environment must be ${JSON.stringify(
        formatPublicReleaseChannelChoices({ stableAlias: 'production', preferredOrder: ['dev', 'preview', 'alpha', 'stable'] })
      )} (got: ${requestedEnvironment})`
    );
  }

  const uiVersion = String(values['ui-version'] ?? '').trim();
  if (!uiVersion) fail('--ui-version is required');
  const repo = String(values.repo ?? '').trim();
  if (!repo) fail('--repo is required (owner/repo)');

  const artifactsDir = String(values['artifacts-dir'] ?? '').trim() || 'dist/tauri/updates';
  const publishDir = String(values['publish-dir'] ?? '').trim() || 'dist/tauri/publish';
  const dryRun = values['dry-run'] === true;
  const opts = { dryRun };

  const rollingSuffix = normalizedChannel && normalizedChannel !== 'stable' ? resolveRollingReleaseTagSuffix(normalizedChannel) : '';
  const version = rollingSuffix ? computeRollingVersion(uiVersion, rollingSuffix) : uiVersion;
  const releaseTag = rollingSuffix ? `ui-desktop-${rollingSuffix}` : `ui-desktop-v${uiVersion}`;
  const notes = rollingSuffix ? `Rolling ${rollingSuffix} build.` : 'See the UI release notes for details.';
  const pubDate = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');

  console.log(
    `[pipeline] tauri publish assets: env=${formatPublicReleaseChannel(environment === 'production' ? 'stable' : environment, { stableAlias: 'production' })} ui_version=${uiVersion} version=${version} release_tag=${releaseTag}`
  );

  const latestJsonRel = path.join(publishDir, 'latest.json');
  const latestV2JsonRel = path.join(publishDir, 'latest-v2.json');

  run(
    opts,
    process.execPath,
    [
      'apps/ui/tools/tauri/make-latest-json.mjs',
      '--channel',
      environment,
      '--version',
      version,
      '--pub-date',
      pubDate,
      '--notes',
      notes,
      '--repo',
      repo,
      '--release-tag',
      releaseTag,
      '--artifacts-dir',
      artifactsDir,
      '--out',
      latestJsonRel,
    ],
    { cwd: repoRoot },
  );

  if (opts.dryRun) {
    console.log(`[dry-run] sign updater artifacts for ${latestV2JsonRel}`);
  } else {
    await writeLatestV2Json({
      latestJson: path.resolve(repoRoot, latestJsonRel),
      latestV2Json: path.resolve(repoRoot, latestV2JsonRel),
      artifactsDir: path.resolve(repoRoot, artifactsDir),
    });
  }

  // Assemble per-release payloads (folder names intentionally stable and public).
  // These are uploaded to GitHub Releases.
  if (rollingSuffix) {
    const rollingDir = path.join(publishDir, releaseTag);
    copyFile(repoRoot, latestJsonRel, path.join(rollingDir, 'latest.json'), opts);
    copyFile(repoRoot, latestV2JsonRel, path.join(rollingDir, 'latest-v2.json'), opts);
    copyDir(repoRoot, artifactsDir, rollingDir, opts);
  } else {
    const versionedDir = path.join(publishDir, 'ui-desktop-v');
    if (opts.dryRun) {
      console.log(`[dry-run] create signed immutable desktop envelope in ${path.relative(repoRoot, versionedDir)}`);
      return;
    }
    copyDirFlattened(repoRoot, artifactsDir, versionedDir, opts);
    copyFile(repoRoot, latestJsonRel, path.join(versionedDir, 'latest.json'), opts);
    copyFile(repoRoot, latestV2JsonRel, path.join(versionedDir, 'latest-v2.json'), opts);
    const assetNames = fs.readdirSync(versionedDir, { withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => entry.name)
      .sort((left, right) => left.localeCompare(right));
    await createSignedReleaseAssetEnvelope({
      assetsDir: versionedDir,
      product: 'happier-ui-desktop',
      version: uiVersion,
      assetNames,
      trustedComment: `happier-ui-desktop ${uiVersion} production`,
    });
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
