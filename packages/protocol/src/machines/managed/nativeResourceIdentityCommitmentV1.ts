import { hmac } from '@noble/hashes/hmac';
import { sha256 } from '@noble/hashes/sha2';
import { z } from '../../zodRuntimePolicy.js';
import { decodeBase64, encodeBase64 } from '../../crypto/base64.js';
import { createCanonicalJsonSigningInput } from '../../crypto/canonicalJson.js';
import { deriveKey } from '../../crypto/keyDerivation.js';
import { MachineInstallationPrivateKeySchema } from '../identity/installationKeySchemas.js';

/** Equality only within one controller installation; Home never receives the native ID or signing key. */
export const ManagedNativeResourceIdentityCommitmentV1Schema = z.string().check(z.regex(/^[A-Za-z0-9_-]{43}$/u));

export function computeManagedNativeResourceIdentityCommitmentV1(input: Readonly<{
  privateKey: string | Uint8Array;
  provider: Readonly<{ pluginId: string; localId: string }>;
  nativeId: string | number;
}>): string {
  const secret = typeof input.privateKey === 'string'
    ? decodeBase64(MachineInstallationPrivateKeySchema.parse(input.privateKey), 'base64url') : input.privateKey;
  if (secret.length !== 64 || typeof input.nativeId === 'number' && !Number.isFinite(input.nativeId)) {
    throw new Error('Invalid managed native resource identity material');
  }
  const key = deriveKey(secret, 'Happier Managed Native Resource Identity', ['commitment', 'v1']);
  try {
    return encodeBase64(hmac(sha256, key, createCanonicalJsonSigningInput({
      provider: input.provider, nativeId: input.nativeId,
    })), 'base64url');
  } finally {
    key.fill(0);
  }
}
