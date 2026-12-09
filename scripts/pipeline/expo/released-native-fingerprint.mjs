// @ts-check
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { resolveEasBuildProfileEnv } from './resolve-eas-build-profile-env.mjs';
import { normalizeMobileReleaseEnvironment, resolveMobileReleaseMetadata } from './mobile-release-environments.mjs';

/** @param {{ platform: string; profile: string }} input */
export function nativeFingerprintAssetName({ platform, profile }) {
  return `native-fingerprint-${platform}-${profile}.json`;
}

/** @param {{ platform: string; profile: string; fingerprintHash: string; runtimeVersion: string }} input */
export function createNativeFingerprintMetadata({ platform, profile, fingerprintHash, runtimeVersion }) {
  if (!['android', 'ios'].includes(platform) || !/^[a-z][a-z0-9-]*$/.test(profile) || !/^[0-9a-f]{40}$/.test(fingerprintHash) || typeof runtimeVersion !== 'string' || !runtimeVersion) {
    throw new Error('Invalid completed native build fingerprint metadata');
  }
  return { version: 1, platform, profile, fingerprintHash, runtimeVersion };
}

/**
 * A baseline belongs to the published rolling release, never to an attempted local build.
 * Releases predating metadata bootstrap with one native build; transfer failures remain errors.
 * @param {{ environment: import('./mobile-release-environments.mjs').MobileReleaseEnvironment; platform: string; profile: string; capture: (command: string, args: string[]) => string }} input
 */
export function readReleasedNativeFingerprint({ environment, platform, profile, capture }) {
  const release = resolveMobileReleaseMetadata({ environment, appVersion: '' });
  if (!release.publish || !release.rollingTag) return null;
  let response;
  try {
    response = capture('gh', ['api', `repos/{owner}/{repo}/releases/tags/${release.tag}`]);
  } catch (error) {
    const failure = /** @type {{ stderr?: unknown; message?: unknown }} */ (error);
    if (/\(HTTP 404\)/.test(String(failure.stderr ?? failure.message ?? ''))) return null;
    throw error;
  }
  const published = JSON.parse(response);
  if (!Array.isArray(published.assets)) throw new Error('Invalid rolling native release assets');
  const asset = published.assets.find((entry) => entry.name === nativeFingerprintAssetName({ platform, profile }));
  if (!asset) return null;
  if (!Number.isSafeInteger(asset.id) || asset.id <= 0) throw new Error('Invalid rolling native fingerprint asset id');
  const metadata = JSON.parse(capture('gh', ['api', `repos/{owner}/{repo}/releases/assets/${asset.id}`, '-H', 'Accept: application/octet-stream']));
  if (metadata.version !== 1 || metadata.platform !== platform || metadata.profile !== profile) {
    throw new Error('Published native fingerprint metadata does not match the requested platform/profile');
  }
  return createNativeFingerprintMetadata(metadata);
}

/**
 * Publish only after the submit owner has observed a successful, waited upload.
 * Existing releases keep their APK, tag, notes and other platform baselines.
 * @param {{ environment: import('./mobile-release-environments.mjs').MobileReleaseEnvironment; buildJson: string; repoRoot: string }} input
 */
export function publishUploadedIosFingerprint({ environment, buildJson, repoRoot }) {
  const metadata = readCompletedNativeFingerprint({ environment, buildJson, repoRoot, platform: 'ios' });
  const release = resolveMobileReleaseMetadata({ environment, appVersion: '' });
  if (!release.publish || !release.rollingTag) return;
  const run = (args) => execFileSync('gh', args, { cwd: repoRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    run(['api', `repos/{owner}/{repo}/releases/tags/${release.tag}`]);
  } catch (error) {
    if (!/\(HTTP 404\)/.test(String(error.stderr ?? error.message))) throw error;
    const sha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoRoot, encoding: 'utf8' }).trim();
    run(['release', 'create', release.tag, '--target', sha, '--title', release.title, '--notes', release.notes, '--latest=false', ...(release.prerelease ? ['--prerelease'] : [])]);
  }
  const assetPath = path.join(path.dirname(path.resolve(repoRoot, buildJson)), nativeFingerprintAssetName(metadata));
  fs.writeFileSync(assetPath, `${JSON.stringify(metadata, null, 2)}\n`);
  run(['release', 'upload', release.tag, assetPath, '--clobber']);
}

/**
 * @param {{ environment: import('./mobile-release-environments.mjs').MobileReleaseEnvironment; platform: string; buildJson: string; repoRoot: string }} input
 */
export function readCompletedNativeFingerprint({ environment, platform, buildJson, repoRoot }) {
  const build = JSON.parse(fs.readFileSync(path.resolve(repoRoot, buildJson), 'utf8'));
  if (build.mode !== 'local' || build.skipped === true || build.platform !== platform) {
    throw new Error(`Native fingerprint metadata requires a completed local ${platform} build.`);
  }
  const metadata = createNativeFingerprintMetadata(build);
  const profileEnv = resolveEasBuildProfileEnv({ easJsonPath: path.join(repoRoot, 'apps/ui/eas.json'), profileId: metadata.profile });
  if (normalizeMobileReleaseEnvironment(profileEnv.APP_ENV) !== environment) {
    throw new Error('Native fingerprint build profile does not match the release environment.');
  }
  return metadata;
}
