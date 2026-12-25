// @ts-check

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

/**
 * Source-only Runner trust root, owned for every builder in one place.
 *
 * The app's one build-time variable: Expo inlines it at export, from the
 * builder's environment and from apps/ui/.env*. Every release and Stack UI
 * builder sets it to '' (an empty value also stops dotenv filling it in); only
 * the source web builder sets it, from the public-key file its option names.
 */
export const SOURCE_RUNNER_PUBLIC_KEY_EXPO_ENV = 'EXPO_PUBLIC_HAPPIER_SOURCE_RUNNER_PUBLIC_KEY';

/** The source builders' explicit option: a path to a minisign public key file, never the key itself. */
export const SOURCE_RUNNER_PUBLIC_KEY_FILE_OPTION = 'HAPPIER_BUILD_SOURCE_RUNNER_PUBLIC_KEY_FILE';

/**
 * Where build-runner-binaries.mjs writes archives and checksums (the source publication).
 * @param {string} repoRoot
 */
export function resolveRunnerReleaseAssetsDir(repoRoot) {
  return join(repoRoot, 'dist', 'release-assets', 'runner');
}

/**
 * @template {Record<string, string | undefined>} T
 * @param {T} env
 * @returns {T & { EXPO_PUBLIC_HAPPIER_SOURCE_RUNNER_PUBLIC_KEY: string }}
 */
export function withoutSourceRunnerPublicKey(env) {
  return { ...env, [SOURCE_RUNNER_PUBLIC_KEY_EXPO_ENV]: '' };
}

/**
 * Read the source public key named by the builder option. Returns null when the
 * option is unset. A file that is not exactly one minisign public key fails the
 * build without echoing its content, so a secret key never reaches a bundle or log.
 *
 * @param {Record<string, string | undefined>} env
 * @returns {Promise<string | null>}
 */
export async function readSourceRunnerPublicKey(env) {
  const path = String(env[SOURCE_RUNNER_PUBLIC_KEY_FILE_OPTION] ?? '').trim();
  if (!path) return null;
  const text = await readFile(path, 'utf8');
  // Loaded only when a source build asks for a key; release builds never import it.
  const { resolveRunnerArtifactTrustRoots } = await import('@happier-dev/release-runtime/releaseArtifactVerification');
  const key = resolveRunnerArtifactTrustRoots(text).sourcePublicKeyFile;
  if (!key) throw new Error(`[source-runner] ${SOURCE_RUNNER_PUBLIC_KEY_FILE_OPTION} must name a minisign public key file`);
  return key;
}

/**
 * esbuild defines for a source server build. Empty without the option, so the
 * server's own default (no key, no source publication) holds.
 *
 * @param {{ env: Record<string, string | undefined>; repoDir: string }} input
 * @returns {Promise<Record<string, string>>}
 */
export async function resolveSourceRunnerServerDefine({ env, repoDir }) {
  const key = await readSourceRunnerPublicKey(env);
  return key ? {
    __HAPPIER_SOURCE_RUNNER_PUBLIC_KEY__: JSON.stringify(key),
    __HAPPIER_SOURCE_RUNNER_PUBLICATION_DIR__: JSON.stringify(resolveRunnerReleaseAssetsDir(repoDir)),
  } : {};
}
