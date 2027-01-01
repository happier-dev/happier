import { z } from '../zodRuntimePolicy.js';
import tweetnacl from 'tweetnacl';

import { RunnerPublicKeySchema, RunnerResourceIdSchema, RunnerSignatureSchema } from './activation.js';
import { RunnerActivationProgressPhaseV1Schema } from './progress.js';
import { createCanonicalJsonSigningInput } from '../crypto/canonicalJson.js';
import { encodeBase64 } from '../crypto/base64.js';
import { verifyEd25519Signature } from '../crypto/ed25519.js';
import { decodeCanonicalBase64UrlFixedLength } from '../machines/peer/mediation/strictBase64Url.js';

export const RunnerActivationProgressPayloadV1Schema = z.strictObject({
  v: z.literal(1),
  purpose: z.literal('happier.ephemeral-session-runner.activation-progress'),
  activationId: z.string().check(z.uuid()),
  sessionId: RunnerResourceIdSchema,
  machineId: RunnerResourceIdSchema,
  creatorTokenEpoch: z.number().check(z.int(), z.nonnegative(), z.int()),
  phase: RunnerActivationProgressPhaseV1Schema,
});

export const RunnerActivationProgressUpdateV1Schema = z.strictObject({
  payload: RunnerActivationProgressPayloadV1Schema,
  installationSignature: RunnerSignatureSchema,
});
export type RunnerActivationProgressUpdateV1 = z.infer<typeof RunnerActivationProgressUpdateV1Schema>;

export function signRunnerActivationProgressUpdateV1(params: Readonly<{
  payload: z.input<typeof RunnerActivationProgressPayloadV1Schema>;
  installationSecretKey: Uint8Array;
}>): RunnerActivationProgressUpdateV1 {
  const payload = RunnerActivationProgressPayloadV1Schema.parse(params.payload);
  const bytes = new TextEncoder().encode(createCanonicalJsonSigningInput(payload));
  return {
    payload,
    installationSignature: encodeBase64(tweetnacl.sign.detached(bytes, params.installationSecretKey), 'base64url'),
  };
}

export function verifyRunnerActivationProgressUpdateV1(params: Readonly<{
  update: unknown;
  expectedPayload: unknown;
  installationPublicKey: z.input<typeof RunnerPublicKeySchema>;
}>): RunnerActivationProgressUpdateV1 | null {
  const update = RunnerActivationProgressUpdateV1Schema.safeParse(params.update);
  const expected = RunnerActivationProgressPayloadV1Schema.safeParse(params.expectedPayload);
  const installationKey = RunnerPublicKeySchema.safeParse(params.installationPublicKey);
  if (!update.success || !expected.success || !installationKey.success
    || createCanonicalJsonSigningInput(update.data.payload) !== createCanonicalJsonSigningInput(expected.data)) return null;
  const bytes = new TextEncoder().encode(createCanonicalJsonSigningInput(update.data.payload));
  const signature = decodeCanonicalBase64UrlFixedLength(update.data.installationSignature, 64);
  const publicKey = decodeCanonicalBase64UrlFixedLength(installationKey.data, 32);
  if (!signature || !publicKey || !verifyEd25519Signature(bytes, signature, publicKey)) return null;
  return update.data;
}
