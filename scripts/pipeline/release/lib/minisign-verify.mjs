// @ts-check

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

/** The public key 0.2 programs and the installers carry. */
const RELEASE_PUBLIC_KEY_0_2 = new URL('../../../release/installers/happier-release.pub', import.meta.url);

/**
 * Checks a signature with minisign's own program and throws its words when it is refused.
 * @param {{ artifactPath: string; signatureFile: string; publicKey: string }} params `publicKey` is the key line.
 */
export function verifyWithMinisign({ artifactPath, signatureFile, publicKey }) {
  try {
    execFileSync('minisign', ['-V', '-q', '-P', publicKey, '-m', artifactPath, '-x', signatureFile], { stdio: ['ignore', 'ignore', 'pipe'] });
  } catch (error) {
    const { code, stderr, message } = /** @type {NodeJS.ErrnoException & { stderr?: Buffer }} */ (error);
    if (code === 'ENOENT') throw new Error('minisign is required to check a signature');
    throw new Error(String(stderr ?? '').trim() || message);
  }
}

/** Checks the `.minisig` beside a release file as 0.2 does. 0.3 programs never read that file. @param {string} path */
export function verifyReleaseSignature02(path) {
  const publicKey = readFileSync(RELEASE_PUBLIC_KEY_0_2, 'utf8').trim().split(/\r?\n/u).at(-1) ?? '';
  verifyWithMinisign({ artifactPath: path, signatureFile: `${path}.minisig`, publicKey });
}
