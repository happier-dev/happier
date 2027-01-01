import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';

import {
  openAccountScopedBlobCiphertext,
  sealAccountScopedBlobCiphertext,
  type AccountScopedContentCryptoMaterial,
  type AdmittedAccountWritePolicy,
} from '../crypto/accountScopedCipher.js';
import { createStoredReadSchema } from '../json/storedReadSchema.js';
import {
  RUNNER_MACHINE_CONTENT_KEY_FINGERPRINT_PREFIX,
  RunnerMachineContentKeyBindingPayloadV1Schema,
  RunnerMachineContentKeyBindingV1Schema,
  RunnerMachineContentKeyVerifierFactPayloadV1Schema,
  readRunnerMachineContentKeyBindingSignedPayloadV1,
  type RunnerMachineContentKeyBindingPayloadV1,
  type RunnerMachineContentKeyBindingV1,
  type RunnerMachineContentKeyVerifierFactPayloadV1,
} from './machineContentKeyBindingSchema.js';

export {
  RUNNER_MACHINE_CONTENT_KEY_FINGERPRINT_PREFIX,
  RunnerMachineContentKeyBindingPayloadV1Schema,
  RunnerMachineContentKeyBindingV1Schema,
  RunnerMachineContentKeyVerifierFactPayloadV1Schema,
  readRunnerMachineContentKeyBindingSignedPayloadV1,
  type RunnerMachineContentKeyBindingPayloadV1,
  type RunnerMachineContentKeyBindingV1,
  type RunnerMachineContentKeyVerifierFactPayloadV1,
};

const RUNNER_MACHINE_CONTENT_KEY_VERIFIER_BLOB_KIND = 'runner_machine_content_key_verifier' as const;

/**
 * Seals the creator's activation verifier identity for every authorized reader
 * of the same Account.
 *
 * The creator is the only party that knows the activation identity is genuine,
 * and it already holds Account E2EE material. Sealing the fact under the
 * incumbent Account-scoped cipher hands the same non-secret verifier to a
 * second device or a daemon without giving the Home anything it can forge: the
 * Home holds no Account material, so it can neither produce nor alter the blob.
 * The activation and Machine identities travel inside the sealed payload, so a
 * fact lifted from another Runner cannot be replayed onto this Machine row.
 */
export function sealRunnerMachineContentKeyVerifierFactV1(params: Readonly<{
  payload: RunnerMachineContentKeyVerifierFactPayloadV1;
  material: AccountScopedContentCryptoMaterial;
  writePolicy: AdmittedAccountWritePolicy;
  randomBytes: (length: number) => Uint8Array;
}>): string {
  return sealAccountScopedBlobCiphertext({
    writePolicy: params.writePolicy,
    kind: RUNNER_MACHINE_CONTENT_KEY_VERIFIER_BLOB_KIND,
    material: params.material,
    payload: RunnerMachineContentKeyVerifierFactPayloadV1Schema.parse(params.payload),
    randomBytes: params.randomBytes,
  });
}

/**
 * Recovers the verifier identity a reader without creator device custody must
 * use, or `null` when the fact is absent, unopenable or names another Runner.
 */
export function openRunnerMachineContentKeyVerifierFactV1(params: Readonly<{
  ciphertext: string | null | undefined;
  material: AccountScopedContentCryptoMaterial;
  expectedActivationId: string;
  expectedMachineId: string;
}>): string | null {
  if (typeof params.ciphertext !== 'string' || params.ciphertext.length === 0) return null;
  const opened = openAccountScopedBlobCiphertext({
    kind: RUNNER_MACHINE_CONTENT_KEY_VERIFIER_BLOB_KIND,
    material: params.material,
    ciphertext: params.ciphertext,
  });
  if (!opened || opened.format === 'legacy_secretbox') return null;
  const fact = createStoredReadSchema(RunnerMachineContentKeyVerifierFactPayloadV1Schema).safeParse(opened.value);
  if (!fact.success
    || fact.data.activationId !== params.expectedActivationId
    || fact.data.machineId !== params.expectedMachineId) return null;
  return fact.data.activationSigningPublicKey;
}

export function computeRunnerMachineContentKeyFingerprintV1(key: Uint8Array): string {
  if (key.length !== 32) throw new Error('Runner Machine content key must contain exactly 32 bytes');
  return `${RUNNER_MACHINE_CONTENT_KEY_FINGERPRINT_PREFIX}${bytesToHex(sha256(key))}`;
}
