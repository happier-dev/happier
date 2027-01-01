import { z } from '../zodRuntimePolicy.js';
import { createCanonicalJsonSigningInput } from '../crypto/canonicalJson.js';
import { signMlDsa65 } from '../crypto/mlDsa65.js';
import {
  signMachineInstallationMessage, signMachineInstallationStatement, verifyBasicMachineInstallationProof,
  verifyMachineInstallationStatement,
} from '../machines/identity/installationSignature.js';
import { MachineInstallationMlDsa65PublicKeySchema } from '../machines/identity/installationKeySchemas.js';
import { encodeCanonicalBase64Url } from '../machines/peer/mediation/strictBase64Url.js';
import { RunnerActivationBindingV1Schema } from './activation.js';
import {
  createRunnerBrokerReadinessSigningInputV1, RunnerBrokerReadinessFactsV1Schema, RunnerBrokerReadinessRequestV1Schema, readRunnerBrokerReadinessFactsV1,
  type RunnerBrokerReadinessFactsV1, type RunnerBrokerReadinessRequestV1,
} from './brokerReadinessRequestV1.js';
import { RunnerConsentPayloadV1Schema, RunnerConsentV1Schema, type RunnerConsentPayloadV1, type RunnerConsentV1 } from './consent.js';
import {
  RunnerClaimPayloadV1Schema, RunnerClaimV1Schema, RunnerEndpointFactsPayloadV1Schema, RunnerEndpointFactsV1Schema,
  type RunnerClaimPayloadV1, type RunnerClaimV1, type RunnerEndpointFactsPayloadV1, type RunnerEndpointFactsV1,
} from './endpoint.js';
import {
  RunnerEndpointProjectionProofPayloadV1Schema, RunnerEndpointProjectionRequestV1Schema, type RunnerEndpointProjectionRequestV1,
} from './endpointProjection.js';
import {
  readRunnerMachineContentKeyBindingSignedPayloadV1, RunnerMachineContentKeyBindingPayloadV1Schema, RunnerMachineContentKeyBindingV1Schema,
  type RunnerMachineContentKeyBindingPayloadV1, type RunnerMachineContentKeyBindingV1,
} from './machineContentKeyBindingSchema.js';
import {
  RunnerActivationProgressPayloadV1Schema, RunnerActivationProgressUpdateV1Schema, type RunnerActivationProgressUpdateV1,
} from './progressProof.js';
import { RunnerReadinessPayloadV1Schema, RunnerReadinessV1Schema, type RunnerReadinessPayloadV1, type RunnerReadinessV1 } from './readiness.js';

/**
 * What the activation key signs (the claim and the creator's two statements), everything a temporary computer signs after
 * its claim with the installation key the claim names, and the checks. Both keys are ML-DSA-65.
 * Not in the barrel: this file loads the ML-DSA library, which the App loads only when it checks.
 * The command line passes its runtime's own signer as `signMessage`, the App one with its own source of randomness.
 */
const encodePayload = (payload: unknown) => new TextEncoder().encode(createCanonicalJsonSigningInput(payload));
const encodeBrokerFacts = (facts: RunnerBrokerReadinessFactsV1) => new TextEncoder().encode(createRunnerBrokerReadinessSigningInputV1(facts));

/** `activationSecretKey` is the 32-byte seed that the package and the creator's device keep. */
export type SignRunnerActivationMessage = (message: Uint8Array, activationSecretKey: Uint8Array) => Uint8Array;

/** One statement by the activation key as all three carry it. */
export function signRunnerActivationStatementV1(message: Uint8Array, activationSecretKey: Uint8Array,
  signMessage: SignRunnerActivationMessage = signMlDsa65): string {
  return encodeCanonicalBase64Url(signMessage(message, activationSecretKey));
}

/** Any other form of key or signature is refused. */
export function verifyRunnerActivationStatementV1(message: Uint8Array, signature: string, activationSigningPublicKey: string): boolean {
  return verifyMachineInstallationStatement(message, signature, activationSigningPublicKey);
}

export function signRunnerClaimV1(params: Readonly<{
  payload: RunnerClaimPayloadV1;
  activationSecretKey: Uint8Array;
}>, signMessage: SignRunnerActivationMessage = signMlDsa65): RunnerClaimV1 {
  const payload = RunnerClaimPayloadV1Schema.parse(params.payload);
  return { payload, signature: signRunnerActivationStatementV1(encodePayload(payload), params.activationSecretKey, signMessage) };
}

/** The activation key signed this claim for the expected binding. Whoever accepts a claim uses `verifyRunnerClaimV1`. */
export function verifyRunnerClaimActivationSignatureV1(params: Readonly<{
  claim: unknown;
  expectedBinding: unknown;
}>): RunnerClaimV1 | null {
  const claim = RunnerClaimV1Schema.safeParse(params.claim);
  const expected = RunnerActivationBindingV1Schema.safeParse(params.expectedBinding);
  if (!claim.success || !expected.success) return null;
  if (createCanonicalJsonSigningInput(claim.data.payload.binding) !== createCanonicalJsonSigningInput(expected.data)) return null;
  return verifyRunnerActivationStatementV1(encodePayload(claim.data.payload), claim.data.signature, expected.data.activationSigningPublicKey)
    ? claim.data : null;
}

/**
 * Signs the binding with the creator-generated activation signing identity.
 *
 * The creator device generates that identity at package creation and retains
 * its private key device-locally through proof publication, so the proof needs
 * no Account signing private key: a DataKey or token-only creator credential
 * signs the same way.
 */
export function signRunnerMachineContentKeyBindingV1(params: Readonly<{
  payload: RunnerMachineContentKeyBindingPayloadV1;
  activationSigningSecretKey: Uint8Array;
}>, signMessage: SignRunnerActivationMessage = signMlDsa65): RunnerMachineContentKeyBindingV1 {
  const payload = RunnerMachineContentKeyBindingPayloadV1Schema.parse(params.payload);
  return {
    ...payload,
    accountSignatureBase64Url: signRunnerActivationStatementV1(encodePayload(payload), params.activationSigningSecretKey, signMessage),
  };
}

/**
 * Verifies the binding against an independently trusted signing identity.
 *
 * `expectedAccountSigningPublicKey` is the creator's activation signing public
 * key. It must come from the verifier's own trusted scope — the Runner's local
 * activation package, the Home's persisted activation row, or the creator's
 * device-local activation custody — and never from the Home-published Machine
 * row, so substituting verifier key, binding and an Account-openable envelope
 * together still fails.
 */
export function verifyRunnerMachineContentKeyBindingV1(params: Readonly<{
  binding: unknown;
  expectedPayload: unknown;
  /** Trusted creator activation signing public key; not a Home-published field. */
  expectedAccountSigningPublicKey: string;
}>): RunnerMachineContentKeyBindingV1 | null {
  const binding = RunnerMachineContentKeyBindingV1Schema.safeParse(params.binding);
  if (!binding.success) return null;
  // The sealed verifier fact rides beside the signature and is not signed, so
  // both sides are reduced to the exact payload the creator signed.
  const payload = readRunnerMachineContentKeyBindingSignedPayloadV1(binding.data);
  const expected = readRunnerMachineContentKeyBindingSignedPayloadV1(params.expectedPayload);
  if (!payload || !expected) return null;
  if (createCanonicalJsonSigningInput(payload) !== createCanonicalJsonSigningInput(expected)) return null;
  return verifyRunnerActivationStatementV1(encodePayload(payload), binding.data.accountSignatureBase64Url, params.expectedAccountSigningPublicKey)
    ? binding.data : null;
}

/** The expected binding comes from creator-local custody or the activation row, never the relayed claim. */
export function verifyRunnerClaimV1(params: Readonly<{
  claim: unknown;
  expectedBinding: unknown;
}>): RunnerClaimV1 | null {
  const claim = verifyRunnerClaimActivationSignatureV1(params);
  if (!claim) return null;
  const { binding, installation } = claim.payload;
  return verifyBasicMachineInstallationProof({
    payload: {
      version: 1,
      installationId: installation.installationId,
      machineId: binding.machineId,
      accountId: binding.creatorAccountId,
      installationXWingPublicKey: installation.installationXWingPublicKey,
    },
    proof: installation.proof,
    publicKey: installation.mlDsa65PublicKey,
  }) ? claim : null;
}

export function signRunnerEndpointFactsV1(params: Readonly<{
  payload: RunnerEndpointFactsPayloadV1;
  installationSecretKey: Uint8Array;
}>, signMessage = signMachineInstallationMessage): RunnerEndpointFactsV1 {
  const payload = RunnerEndpointFactsPayloadV1Schema.parse(params.payload);
  return { payload,
    installationSignature: signMachineInstallationStatement(encodePayload(payload), params.installationSecretKey, signMessage),
  };
}

/** The payload names the whole claim; only the installation in that claim can sign its facts. */
export function verifyRunnerEndpointFactsV1(params: Readonly<{
  endpointFacts: unknown;
  claim: unknown;
  expectedBinding: unknown;
}>): RunnerEndpointFactsV1 | null {
  const facts = RunnerEndpointFactsV1Schema.safeParse(params.endpointFacts);
  const claim = verifyRunnerClaimV1({ claim: params.claim, expectedBinding: params.expectedBinding });
  if (!facts.success || !claim) return null;
  if (createCanonicalJsonSigningInput(facts.data.payload.claim) !== createCanonicalJsonSigningInput(claim.payload)) return null;
  return verifyMachineInstallationStatement(encodePayload(facts.data.payload), facts.data.installationSignature, claim.payload.installation.mlDsa65PublicKey)
    ? facts.data : null;
}

export function signRunnerConsentV1(params: Readonly<{
  payload: RunnerConsentPayloadV1;
  installationSecretKey: Uint8Array;
}>, signMessage = signMachineInstallationMessage): RunnerConsentV1 {
  const payload = RunnerConsentPayloadV1Schema.parse(params.payload);
  return {
    payload,
    installationSignature: signMachineInstallationStatement(encodePayload(payload), params.installationSecretKey, signMessage),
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
  return verifyMachineInstallationStatement(encodePayload(consent.data.payload), consent.data.installationSignature, claim.payload.installation.mlDsa65PublicKey)
    ? consent.data : null;
}

export function signRunnerReadinessV1(params: Readonly<{ payload: RunnerReadinessPayloadV1; installationSecretKey: Uint8Array }>, signMessage = signMachineInstallationMessage): RunnerReadinessV1 {
  const payload = RunnerReadinessPayloadV1Schema.parse(params.payload);
  return { payload,
    installationSignature: signMachineInstallationStatement(encodePayload(payload), params.installationSecretKey, signMessage),
  };
}

export function verifyRunnerReadinessV1(params: Readonly<{ readiness: unknown; claim: unknown; expectedBinding: unknown; expectedLaunchManifestCommitment: string }>): RunnerReadinessV1 | null {
  const readiness = RunnerReadinessV1Schema.safeParse(params.readiness);
  const claim = verifyRunnerClaimV1({ claim: params.claim, expectedBinding: params.expectedBinding });
  if (!readiness.success || !claim || readiness.data.payload.launchManifestCommitment !== params.expectedLaunchManifestCommitment
    || createCanonicalJsonSigningInput(readiness.data.payload.claim) !== createCanonicalJsonSigningInput(claim.payload)) return null;
  const broker = readiness.data.payload.brokerReadinessRequest;
  const selection = readiness.data.payload.credentialSelectionBinding;
  if (broker.activationId !== claim.payload.binding.activationId
    || broker.homeServerIdentityId !== claim.payload.binding.homeServerIdentityId
    || broker.launchManifestCommitment !== readiness.data.payload.launchManifestCommitment
    || broker.initiator.installationId !== claim.payload.installation.installationId
    || broker.resourceId !== selection.resourceId
    || broker.target.machineId !== selection.brokerMachineId) return null;
  return verifyMachineInstallationStatement(encodePayload(readiness.data.payload), readiness.data.installationSignature, claim.payload.installation.mlDsa65PublicKey)
    ? readiness.data : null;
}

export function signRunnerBrokerReadinessRequestV1(input: Readonly<{
  facts: RunnerBrokerReadinessFactsV1;
  claim: z.input<typeof RunnerClaimV1Schema>;
  installationSecretKey: Uint8Array;
}>, signMessage = signMachineInstallationMessage): RunnerBrokerReadinessRequestV1 {
  const facts = RunnerBrokerReadinessFactsV1Schema.parse(input.facts);
  const claim = RunnerClaimV1Schema.parse(input.claim);
  if (
    facts.activationId !== claim.payload.binding.activationId
    || facts.homeServerIdentityId !== claim.payload.binding.homeServerIdentityId
    || facts.initiator.installationId !== claim.payload.installation.installationId
  ) throw new TypeError('Runner broker readiness facts do not match the verified claim');
  return RunnerBrokerReadinessRequestV1Schema.parse({
    ...facts,
    installationSignature: signMachineInstallationStatement(encodeBrokerFacts(facts), input.installationSecretKey, signMessage),
  });
}

export function verifyRunnerBrokerReadinessRequestV1(input: Readonly<{
  request: unknown;
  claim: unknown;
  expectedBinding: unknown;
  expectedFacts: unknown;
}>): RunnerBrokerReadinessRequestV1 | null {
  const request = RunnerBrokerReadinessRequestV1Schema.safeParse(input.request);
  const expectedFacts = RunnerBrokerReadinessFactsV1Schema.safeParse(input.expectedFacts);
  const claim = verifyRunnerClaimV1({ claim: input.claim, expectedBinding: input.expectedBinding });
  if (!request.success || !expectedFacts.success || !claim) return null;
  const facts = readRunnerBrokerReadinessFactsV1(request.data);
  if (
    createCanonicalJsonSigningInput(facts) !== createCanonicalJsonSigningInput(expectedFacts.data)
    || facts.activationId !== claim.payload.binding.activationId
    || facts.homeServerIdentityId !== claim.payload.binding.homeServerIdentityId
    || facts.initiator.installationId !== claim.payload.installation.installationId
  ) return null;
  return verifyMachineInstallationStatement(encodeBrokerFacts(facts), request.data.installationSignature, claim.payload.installation.mlDsa65PublicKey)
    ? request.data : null;
}

export function signRunnerActivationProgressUpdateV1(params: Readonly<{
  payload: z.input<typeof RunnerActivationProgressPayloadV1Schema>;
  installationSecretKey: Uint8Array;
}>, signMessage = signMachineInstallationMessage): RunnerActivationProgressUpdateV1 {
  const payload = RunnerActivationProgressPayloadV1Schema.parse(params.payload);
  return {
    payload,
    installationSignature: signMachineInstallationStatement(encodePayload(payload), params.installationSecretKey, signMessage),
  };
}

export function verifyRunnerActivationProgressUpdateV1(params: Readonly<{
  update: unknown;
  expectedPayload: unknown;
  installationMlDsa65PublicKey: string;
}>): RunnerActivationProgressUpdateV1 | null {
  const update = RunnerActivationProgressUpdateV1Schema.safeParse(params.update);
  const expected = RunnerActivationProgressPayloadV1Schema.safeParse(params.expectedPayload);
  const installationKey = MachineInstallationMlDsa65PublicKeySchema.safeParse(params.installationMlDsa65PublicKey);
  if (!update.success || !expected.success || !installationKey.success
    || createCanonicalJsonSigningInput(update.data.payload) !== createCanonicalJsonSigningInput(expected.data)) return null;
  return verifyMachineInstallationStatement(encodePayload(update.data.payload), update.data.installationSignature, installationKey.data)
    ? update.data : null;
}

export function signRunnerEndpointProjectionProofV1(params: Readonly<{
  payload: z.input<typeof RunnerEndpointProjectionProofPayloadV1Schema>;
  installationSecretKey: Uint8Array;
}>, signMessage = signMachineInstallationMessage): RunnerEndpointProjectionRequestV1 {
  const payload = RunnerEndpointProjectionProofPayloadV1Schema.parse(params.payload);
  return { payload,
    installationSignature: signMachineInstallationStatement(encodePayload(payload), params.installationSecretKey, signMessage),
  };
}

export function verifyRunnerEndpointProjectionProofV1(params: Readonly<{
  request: unknown;
  expectedPayload: unknown;
  installationMlDsa65PublicKey: string;
}>): RunnerEndpointProjectionRequestV1 | null {
  const request = RunnerEndpointProjectionRequestV1Schema.safeParse(params.request);
  const expected = RunnerEndpointProjectionProofPayloadV1Schema.safeParse(params.expectedPayload);
  const installationKey = MachineInstallationMlDsa65PublicKeySchema.safeParse(params.installationMlDsa65PublicKey);
  if (!request.success || !expected.success || !installationKey.success
    || createCanonicalJsonSigningInput(request.data.payload) !== createCanonicalJsonSigningInput(expected.data)) return null;
  return verifyMachineInstallationStatement(encodePayload(request.data.payload), request.data.installationSignature, installationKey.data)
    ? request.data : null;
}
