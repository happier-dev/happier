// @ts-check

import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { rm } from 'node:fs/promises';

import { prepareMinisignSecretKeyFile } from './minisign-secret-key.mjs';

/** Every signed release file carries both: `.minisig` is what 0.2 reads, `.minisig2` is what 0.3 reads. */
export const RELEASE_SIGNATURES = Object.freeze([
  Object.freeze({ suffix: '.minisig', keyName: 'MINISIGN_SECRET_KEY', passphraseName: 'MINISIGN_PASSPHRASE' }),
  Object.freeze({ suffix: '.minisig2', keyName: 'MINISIGN2_SECRET_KEY', passphraseName: 'MINISIGN2_PASSPHRASE' }),
]);

/**
 * The one place that signs a release file. Without any key it returns null and leaves no
 * signature; with only one of the two keys, or when signing fails, it throws and leaves none.
 *
 * @param {{ path: string; trustedComment?: string; env?: Record<string, string | undefined> }} params
 * @returns {Promise<null | { signaturePath: string; signature2Path: string }>}
 */
export async function signReleaseFile({ path, trustedComment = '', env = process.env }) {
  const removeSignatures = async () => {
    await Promise.all(RELEASE_SIGNATURES.map(({ suffix }) => rm(`${path}${suffix}`, { force: true })));
  };
  await removeSignatures();
  const missing = RELEASE_SIGNATURES.filter(({ keyName }) => !String(env[keyName] ?? '').trim());
  if (missing.length === RELEASE_SIGNATURES.length) return null;
  if (missing.length > 0) {
    throw new Error(`[release] ${missing[0].keyName} is missing: a release file needs both signatures`);
  }
  try {
    for (const signature of RELEASE_SIGNATURES) await runMinisign({ path, trustedComment, env, ...signature });
  } catch (error) {
    await removeSignatures();
    throw error;
  }
  return { signaturePath: `${path}.minisig`, signature2Path: `${path}.minisig2` };
}

/**
 * @param {{ path: string; trustedComment: string; env: Record<string, string | undefined>;
 *   suffix: string; keyName: string; passphraseName: string }} params
 */
async function runMinisign({ path, trustedComment, env, suffix, keyName, passphraseName }) {
  const signaturePath = `${path}${suffix}`;
  const key = await prepareMinisignSecretKeyFile(String(env[keyName]), keyName);
  try {
    const result = spawnSync('minisign', [
      '-S', '-s', key.path, '-m', path, '-x', signaturePath,
      ...(trustedComment ? ['-t', trustedComment] : []),
    ], {
      env: { ...process.env, ...env },
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe'],
      // A present but empty passphrase is valid: always answer the prompt so minisign never waits.
      input: env[passphraseName] === undefined ? undefined : `${env[passphraseName]}\n`,
    });
    // An unencrypted key never reads the passphrase; the broken pipe that leaves is no failure.
    if (result.error && result.status === null) {
      throw /** @type {NodeJS.ErrnoException} */ (result.error).code === 'ENOENT'
        ? new Error('[release] minisign is required to sign release files')
        : result.error;
    }
    if (result.status !== 0) {
      const output = [result.stdout, result.stderr].map((text) => String(text ?? '').trim()).filter(Boolean).join('\n');
      throw new Error(`[release] minisign with ${keyName} exited with status ${result.status}${output ? `: ${output}` : ''}`);
    }
    if (!existsSync(signaturePath)) throw new Error(`[release] minisign did not create ${signaturePath}`);
  } finally {
    if (key.temp) await rm(key.cleanupPath ?? key.path, { recursive: true, force: true });
  }
}
