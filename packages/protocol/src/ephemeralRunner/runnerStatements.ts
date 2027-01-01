import { z } from '../zodRuntimePolicy.js';
import { createCanonicalJsonSigningInput } from '../crypto/canonicalJson.js';
import {
  signMachineInstallationMessage, signMachineInstallationStatement, verifyBasicMachineInstallationProof,
  verifyMachineInstallationStatement,
} from '../machines/identity/installationSignature.js';
import { MachineInstallationMlDsa65PublicKeySchema } from '../machines/identity/installationKeySchemas.js';
import {
  createRunnerBrokerReadinessSigningInputV1, RunnerBrokerReadinessFactsV1Schema, RunnerBrokerReadinessRequestV1Schema, readRunnerBrokerReadinessFactsV1,
  type RunnerBrokerReadinessFactsV1, type RunnerBrokerReadinessRequestV1,
} from './brokerReadinessRequestV1.js';
import { RunnerConsentPayloadV1Schema, RunnerConsentV1Schema, type RunnerConsentPayloadV1, type RunnerConsentV1 } from './consent.js';
import {
  RunnerClaimV1Schema, RunnerEndpointFactsPayloadV1Schema, RunnerEndpointFactsV1Schema, verifyRunnerClaimActivationSignatureV1,
  type RunnerClaimV1, type RunnerEndpointFactsPayloadV1, type RunnerEndpointFactsV1,
} from './endpoint.js';
import {
  RunnerEndpointProjectionProofPayloadV1Schema, RunnerEndpointProjectionRequestV1Schema, type RunnerEndpointProjectionRequestV1,
} from './endpointProjection.js';
import {
  RunnerActivationProgressPayloadV1Schema, RunnerActivationProgressUpdateV1Schema, type RunnerActivationProgressUpdateV1,
} from './progressProof.js';
import { RunnerReadinessPayloadV1Schema, RunnerReadinessV1Schema, type RunnerReadinessPayloadV1, type RunnerReadinessV1 } from './readiness.js';

/**
 * Everything a temporary computer signs after its claim, and the checks, with the installation key the claim names.
 * Not in the barrel: this file loads the ML-DSA library, which the App loads only when it checks.
 * The command line passes its runtime's own signer as `signMessage`.
 */
const encodePayload = (payload: unknown) => new TextEncoder().encode(createCanonicalJsonSigningInput(payload));
const encodeBrokerFacts = (facts: RunnerBrokerReadinessFactsV1) => new TextEncoder().encode(createRunnerBrokerReadinessSigningInputV1(facts));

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
