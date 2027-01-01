import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';

import { createCanonicalJsonSigningInput } from '../crypto/canonicalJson.js';
import { encodeBase64 } from '../crypto/base64.js';
import { signEd25519Message, verifyEd25519Signature } from '../crypto/ed25519.js';
import { decodeCanonicalBase64UrlFixedLength } from '../machines/peer/mediation/strictBase64Url.js';
import { RunnerSha256CommitmentSchema, RunnerSignatureSchema } from './activation.js';
import { RunnerClaimPayloadV1Schema, verifyRunnerClaimV1 } from './endpoint.js';

export const RunnerConsentPayloadV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  purpose: z.literal('happier.ephemeral-session-runner.consent'),
  allow: z.literal(true),
  claim: RunnerClaimPayloadV1Schema,
  launchManifestCommitment: RunnerSha256CommitmentSchema,
}));
export type RunnerConsentPayloadV1 = z.infer<typeof RunnerConsentPayloadV1Schema>;

export const RunnerConsentV1Schema = lazyZodSchema(() => z.strictObject({
  payload: RunnerConsentPayloadV1Schema,
  installationSignature: RunnerSignatureSchema,
}));
export type RunnerConsentV1 = z.infer<typeof RunnerConsentV1Schema>;

export function signRunnerConsentV1(params: Readonly<{
  payload: RunnerConsentPayloadV1;
  installationSecretKey: Uint8Array;
}>): RunnerConsentV1 {
  const payload = RunnerConsentPayloadV1Schema.parse(params.payload);
  const bytes = new TextEncoder().encode(createCanonicalJsonSigningInput(payload));
  return {
    payload,
    installationSignature: encodeBase64(signEd25519Message(bytes, params.installationSecretKey), 'base64url'),
  };
}

/** Verifies cryptographic authorization; the activation transaction owns state, expiry and Account currentness. */
export function verifyRunnerConsentV1(params: Readonly<{
  consent: unknown;
  claim: unknown;
  expectedBinding: unknown;
  expectedLaunchManifestCommitment: string;
}>): RunnerConsentV1 | null {
  const consent = RunnerConsentV1Schema.safeParse(params.consent);
  const claim = verifyRunnerClaimV1({ claim: params.claim, expectedBinding: params.expectedBinding });
  if (!consent.success || !claim) return null;
  if (consent.data.payload.launchManifestCommitment !== params.expectedLaunchManifestCommitment) return null;
  if (createCanonicalJsonSigningInput(consent.data.payload.claim) !== createCanonicalJsonSigningInput(claim.payload)) return null;

  const bytes = new TextEncoder().encode(createCanonicalJsonSigningInput(consent.data.payload));
  const signature = decodeCanonicalBase64UrlFixedLength(consent.data.installationSignature, 64);
  const publicKey = decodeCanonicalBase64UrlFixedLength(claim.payload.installation.publicKey, 32);
  if (!signature || !publicKey || !verifyEd25519Signature(bytes, signature, publicKey)) return null;
  return consent.data;
}
