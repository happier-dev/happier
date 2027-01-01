import { runnerActivationKeyFixture } from './runnerActivationKey.testkit.js';
import { signRunnerActivationStatementV1, verifyRunnerConsentV1, signRunnerClaimV1 } from './runnerStatements.js';
import { installationKeyPairFixture } from '../machines/identity/installationRecipientV1.testkit.js';
import { signMachineInstallationProof } from '../machines/identity/installationProof.js';
import { signMachineInstallationMessage, signMachineInstallationStatement } from '../machines/identity/installationSignature.js';
import { describe, expect, it } from 'vitest';

import { encodeBase64 } from '../crypto/base64.js';
import { createCanonicalJsonSigningInput } from '../crypto/canonicalJson.js';
import { type RunnerClaimPayloadV1 } from './endpoint.js';

const runnerXWingPublicKey = encodeBase64(new Uint8Array(1216).fill(69), 'base64url');

describe('Runner consent verification', () => {
  it('requires the claimed installation to consent to the same reviewed commitment and exact authenticated claim', () => {
    const activationKey = runnerActivationKeyFixture(new Uint8Array(32).fill(11));
    const installationKey = installationKeyPairFixture(new Uint8Array(32).fill(12));
    const claimPayload = {
      v: 1,
      purpose: 'happier.ephemeral-session-runner.claim',
      binding: {
        activationId: '00000000-0000-4000-8000-000000000011',
        homeServerIdentityId: 'srv_consent_test',
        creatorAccountId: 'creator',
        creatorTokenEpoch: 2,
        activationExpiresAt: null,
        workspace: { kind: 'choose_on_endpoint' as const },
        sessionId: 'session',
        machineId: 'machine',
        authoringCommitment: encodeBase64(new Uint8Array(32).fill(4), 'base64url'),
        activationSigningPublicKey: encodeBase64(activationKey.publicKey, 'base64url'),
        artifact: { product: 'happier-runner', version: '0.3.0', target: 'linux-x64', sha256: 'a'.repeat(64) },
        endpointFactsRecipient: { mode: 'plain', creatorAccountId: 'creator' },
      },
      installation: {
        installationId: 'installation',
        publicKey: encodeBase64(installationKey.ed25519PublicKey, 'base64url'), mlDsa65PublicKey: encodeBase64(installationKey.publicKey, 'base64url'),
        installationXWingPublicKey: runnerXWingPublicKey,
        proof: signMachineInstallationProof({
          payload: { version: 1, installationXWingPublicKey: runnerXWingPublicKey, installationId: 'installation', machineId: 'machine', accountId: 'creator' },
          privateKey: installationKey.secretKey,
        }),
      },
      protocolEpoch: 1,
    } satisfies RunnerClaimPayloadV1;
    const claim = signRunnerClaimV1({ payload: claimPayload, activationSecretKey: activationKey.secretKey });
    const payload = {
      v: 1,
      purpose: 'happier.ephemeral-session-runner.consent',
      allow: true,
      claim: claim.payload,
      launchManifestCommitment: encodeBase64(new Uint8Array(32).fill(21), 'base64url'),
    };
    function sign(value: unknown, secretKey: Uint8Array) {
      return signMachineInstallationStatement(
        new TextEncoder().encode(createCanonicalJsonSigningInput(value)), secretKey, signMachineInstallationMessage,
      );
    }
    const consent = {
      payload,
      installationSignature: sign(payload, installationKey.secretKey),
    };
    const expected = {
      claim,
      expectedBinding: claim.payload.binding,
      expectedLaunchManifestCommitment: payload.launchManifestCommitment,
    };
    expect(verifyRunnerConsentV1({ consent, ...expected })).toEqual(consent);

    const changedCommitment = encodeBase64(new Uint8Array(32).fill(22), 'base64url');
    expect(verifyRunnerConsentV1({ consent, ...expected, expectedLaunchManifestCommitment: changedCommitment })).toBeNull();
    for (const changedPayload of [
      { ...payload, allow: false },
      { ...payload, unknown: true },
      { ...payload, purpose: 'happier.ephemeral-session-runner.projection' },
      { ...payload, launchManifestCommitment: changedCommitment },
      { ...payload, claim: { ...claim.payload, binding: { ...claim.payload.binding, machineId: 'another-machine' } } },
      { ...payload, claim: { ...claim.payload, binding: { ...claim.payload.binding, activationId: '00000000-0000-4000-8000-000000000012' } } },
    ]) {
      expect(verifyRunnerConsentV1({
        ...expected,
        consent: {
          payload: changedPayload,
          installationSignature: sign(changedPayload, installationKey.secretKey),
        },
      })).toBeNull();
    }
    expect(verifyRunnerConsentV1({ ...expected, consent: { ...consent, installationSignature: signRunnerActivationStatementV1(
      new TextEncoder().encode(createCanonicalJsonSigningInput(payload)), activationKey.secretKey) } })).toBeNull();
    expect(verifyRunnerConsentV1({ ...expected, consent: { ...consent, installationSignature: `${consent.installationSignature}=` } })).toBeNull();
  });
});
