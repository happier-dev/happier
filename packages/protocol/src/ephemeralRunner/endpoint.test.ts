import { runnerActivationKeyFixture } from './runnerActivationKey.testkit.js';
import { signRunnerEndpointFactsV1, verifyRunnerClaimV1, verifyRunnerEndpointFactsV1, signRunnerActivationStatementV1, signRunnerClaimV1 } from './runnerStatements.js';
import { installationKeyPairFixture } from '../machines/identity/installationRecipientV1.testkit.js';
import { signMachineInstallationProof } from '../machines/identity/installationProof.js';
import { describe, expect, it } from 'vitest';
import tweetnacl from 'tweetnacl';

import { encodeBase64 } from '../crypto/base64.js';
import { createCanonicalJsonSigningInput } from '../crypto/canonicalJson.js';
import { openBoxBundleWithSecretKey, sealBoxBundle } from '../crypto/boxBundle.js';
import { signAccountContentKeyBindingV1 } from '../crypto/accountContentKeyBindingV1.js';
import { buildMachineInstallationProofPayloadBytes, computeContentPublicKeyFingerprint } from '../machines/identity/installationIdentity.js';
import { RunnerClaimPayloadV1Schema, RunnerClaimV1Schema, RunnerEndpointFactsContentV1Schema, RunnerEndpointFactsStoredContentV1Schema } from './endpoint.js';

const runnerXWingPublicKey = encodeBase64(new Uint8Array(1216).fill(69), 'base64url');

function claimFixture() {
  const activationKey = runnerActivationKeyFixture(new Uint8Array(32).fill(1));
  const installationKey = installationKeyPairFixture(new Uint8Array(32).fill(2));
  const binding = {
    activationId: '00000000-0000-4000-8000-000000000001',
    homeServerIdentityId: 'srv_runner_claim_test',
    creatorAccountId: 'creator-account',
    creatorTokenEpoch: 3,
    activationExpiresAt: null,
    workspace: { kind: 'choose_on_endpoint' as const },
    sessionId: 'reserved-session',
    machineId: 'reserved-machine',
    authoringCommitment: encodeBase64(new Uint8Array(32).fill(4), 'base64url'),
    activationSigningPublicKey: encodeBase64(activationKey.publicKey, 'base64url'),
    artifact: { product: 'happier-runner', version: '0.3.0', target: 'linux-x64', sha256: 'a'.repeat(64) },
    endpointFactsRecipient: { mode: 'plain', creatorAccountId: 'creator-account' },
  };
  const payload = {
    v: 1,
    purpose: 'happier.ephemeral-session-runner.claim',
    binding,
    installation: {
      installationId: 'runner-installation',
      publicKey: encodeBase64(installationKey.ed25519PublicKey, 'base64url'), mlDsa65PublicKey: encodeBase64(installationKey.publicKey, 'base64url'),
      installationXWingPublicKey: runnerXWingPublicKey,
      proof: signMachineInstallationProof({
        payload: { version: 1, installationXWingPublicKey: runnerXWingPublicKey, installationId: 'runner-installation', machineId: binding.machineId, accountId: binding.creatorAccountId },
        privateKey: installationKey.secretKey,
      }),
    },
    protocolEpoch: 1,
  };
  function sign(value: unknown) {
    return signRunnerActivationStatementV1(new TextEncoder().encode(createCanonicalJsonSigningInput(value)), activationKey.secretKey);
  }
  return { binding, payload, sign, activationKey, installationKey, claim: { payload, signature: sign(payload) } };
}

describe('Runner claim verification', () => {
  it('accepts a maximally escaped valid path and rejects a sealed bundle beyond the facts JSON bound', () => {
    const recipient = tweetnacl.box.keyPair();
    const content = {
      v: 1,
      directory: `/${'\u0001'.repeat(9_999)}`,
      machine: {
        host: 'runner.example.test',
        platform: 'linux',
        happyCliVersion: '0.3.0',
        happyHomeDir: `/${'\u0001'.repeat(9_999)}`,
        homeDir: `/${'\u0001'.repeat(9_999)}`,
      },
    };
    expect(RunnerEndpointFactsContentV1Schema.safeParse(content).success).toBe(true);
    const seal = (plaintext: Uint8Array) => sealBoxBundle({ plaintext, recipientPublicKey: recipient.publicKey, randomBytes: tweetnacl.randomBytes });
    const bundle = seal(new TextEncoder().encode(JSON.stringify(content)));
    expect(RunnerEndpointFactsStoredContentV1Schema.safeParse({ t: 'encrypted', c: encodeBase64(bundle, 'base64url') }).success).toBe(true);
    const opened = openBoxBundleWithSecretKey({ bundle, recipientSecretKey: recipient.secretKey });
    expect(opened && JSON.parse(new TextDecoder().decode(opened))).toEqual(content);
    // Every bounded path unit can require at most six JSON ASCII bytes.
    const oversized = seal(new Uint8Array(
      (10_000 * 3 + 255 + 191) * 6
        + JSON.stringify({ v: 1, directory: '', machine: { host: '', platform: 'linux', happyCliVersion: '', happyHomeDir: '', homeDir: '' } }).length
        + 1,
    ));
    expect(RunnerEndpointFactsStoredContentV1Schema.safeParse({ t: 'encrypted', c: encodeBase64(oversized, 'base64url') }).success).toBe(false);
  });
  it('requires strict endpoint-owned Machine facts instead of accepting creator placeholders', () => {
    const machine = {
      host: 'runner.example.test',
      platform: 'linux',
      happyCliVersion: '0.3.0',
      happyHomeDir: '/runner/home',
      homeDir: '/runner/home',
    } as const;
    expect(RunnerEndpointFactsContentV1Schema.safeParse({ v: 1, directory: '/work/project', machine }).success).toBe(true);
    expect(RunnerEndpointFactsContentV1Schema.safeParse({ v: 1, directory: '/work/project' }).success).toBe(false);
    expect(RunnerEndpointFactsContentV1Schema.safeParse({ v: 1, directory: '/work/project', machine: { ...machine, platform: 'freebsd' } }).success).toBe(false);
    expect(RunnerEndpointFactsContentV1Schema.safeParse({ v: 1, directory: '/work/project', machine: { ...machine, injected: true } }).success).toBe(false);
  });
  it('authenticates stored facts against the exact claim and rejects purpose, content and Home substitutions', () => {
    const { binding, payload, sign, claim, installationKey } = claimFixture();
    const facts = signRunnerEndpointFactsV1({ payload: {
      v: 1, purpose: 'happier.ephemeral-session-runner.endpoint-facts',
      claim: RunnerClaimPayloadV1Schema.parse(payload),
      content: { t: 'plain', v: { v: 1, directory: '/work/project', machine: {
        host: 'runner.example.test', platform: 'linux', happyCliVersion: '0.3.0',
        happyHomeDir: '/runner/home', homeDir: '/runner/home',
      } } },
    }, installationSecretKey: installationKey.secretKey });
    const verify = (endpointFacts: unknown) => verifyRunnerEndpointFactsV1({ endpointFacts, claim, expectedBinding: binding });
    expect(verify(facts)).toEqual(facts);
    const changedHome = signRunnerEndpointFactsV1({ payload: { ...facts.payload,
      claim: { ...facts.payload.claim, binding: { ...facts.payload.claim.binding, homeServerIdentityId: 'srv_substituted_home' } },
    }, installationSecretKey: installationKey.secretKey });
    expect(verify(changedHome)).toBeNull();
    for (const changed of [
      { ...facts, payload: { ...facts.payload, purpose: 'happier.ephemeral-session-runner.consent' } },
      { ...facts, payload: { ...facts.payload, content: { t: 'plain', v: { ...facts.payload.content.v, directory: '/work/substituted' } } } },
      { ...facts, payload: { ...facts.payload, unknown: true } },
      { ...facts, installationSignature: `${facts.installationSignature}=` },
      { ...facts, installationSignature: sign(facts.payload) },
      // Another computer with the same package signs the same facts.
      signRunnerEndpointFactsV1({ payload: facts.payload, installationSecretKey: installationKeyPairFixture(new Uint8Array(32).fill(6)).secretKey }),
    ]) expect(verify(changed)).toBeNull();
  });
  it('accepts the signed exact creator binding and rejects substituted Home, keys and installation custody', () => {
    const { binding, payload, claim, sign } = claimFixture();
    expect(verifyRunnerClaimV1({ claim, expectedBinding: binding })).toEqual(claim);

    for (const patch of [
      { homeServerIdentityId: 'srv_other_home' },
      { creatorAccountId: 'another-account' },
      { creatorTokenEpoch: 4 },
      { activationExpiresAt: 123 },
      { workspace: { kind: 'endpoint_home' } },
      { sessionId: 'another-session' },
      { machineId: 'another-machine' },
      { artifact: { ...binding.artifact, sha256: 'b'.repeat(64) } },
      { endpointFactsRecipient: { mode: 'plain', creatorAccountId: 'another-account' } },
    ]) {
      const changedPayload = { ...payload, binding: { ...binding, ...patch } };
      expect(verifyRunnerClaimV1({
        claim: { payload: changedPayload, signature: sign(changedPayload) }, expectedBinding: binding,
      })).toBeNull();
    }

    const substitutedRecipient = { ...payload, installation: { ...payload.installation,
      installationXWingPublicKey: encodeBase64(new Uint8Array(1216).fill(70), 'base64url') } };
    expect(verifyRunnerClaimV1({ claim: { ...claim, payload: substitutedRecipient }, expectedBinding: binding })).toBeNull();
    const substitutedInstallation = {
      ...payload,
      installation: { ...payload.installation, mlDsa65PublicKey: encodeBase64(installationKeyPairFixture().publicKey, 'base64url') },
    };
    expect(verifyRunnerClaimV1({
      claim: { payload: substitutedInstallation, signature: sign(substitutedInstallation) }, expectedBinding: binding,
    })).toBeNull();
  });

  it('requires the ML-DSA key of the computer as well as the activation key to bind the Runner X-Wing recipient', () => {
    const { binding, payload, installationKey, sign } = claimFixture();
    const installationXWingPublicKey = encodeBase64(new Uint8Array(1216).fill(70), 'base64url');
    const unsigned = { ...payload, installation: { ...payload.installation, installationXWingPublicKey } };
    expect(verifyRunnerClaimV1({ claim: { payload: unsigned, signature: sign(unsigned) }, expectedBinding: binding })).toBeNull();
    const proof = signMachineInstallationProof({ payload: {
      version: 1, installationId: payload.installation.installationId, machineId: binding.machineId,
      accountId: binding.creatorAccountId, installationXWingPublicKey,
    }, privateKey: installationKey.secretKey });
    const signed = { ...unsigned, installation: { ...unsigned.installation, proof } };
    // The key that only names the computer can't stand in for the one that signs.
    const named = { ...unsigned, installation: { ...unsigned.installation, proof: { version: 1, algorithm: 'ed25519',
      signature: encodeBase64(tweetnacl.sign.detached(buildMachineInstallationProofPayloadBytes({ version: 1,
        installationId: payload.installation.installationId, machineId: binding.machineId,
        accountId: binding.creatorAccountId, installationXWingPublicKey }), installationKey.secretKey), 'base64url') } } };
    expect(verifyRunnerClaimV1({ claim: { payload: named, signature: sign(named) }, expectedBinding: binding })).toBeNull();
    const claim = { payload: signed, signature: sign(signed) };
    expect(verifyRunnerClaimV1({ claim, expectedBinding: binding })).toEqual(claim);
  });

  it('rejects unknown fields, noncanonical or missing Runner keys and recipient mode confusion even when signed', () => {
    const { binding, payload, sign } = claimFixture();
    const canonicalKey = payload.installation.installationXWingPublicKey;
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    const noncanonicalKey = canonicalKey.slice(0, -1) + alphabet[alphabet.indexOf(canonicalKey.slice(-1)) + 1];
    const { installationXWingPublicKey: _key, ...installationWithoutKey } = payload.installation;
    const withKey = (installationXWingPublicKey: string) => ({ ...payload,
      installation: { ...payload.installation, installationXWingPublicKey } });
    const contentPublicKey = encodeBase64(tweetnacl.box.keyPair().publicKey, 'base64url');
    for (const changedPayload of [
      { ...payload, unknown: true },
      { ...payload, purpose: 'happier.ephemeral-session-runner.consent' },
      withKey(`${canonicalKey}=`),
      withKey(` ${canonicalKey}`),
      withKey(noncanonicalKey),
      { ...payload, installation: installationWithoutKey },
      { ...payload, installation: { ...payload.installation, proof: { ...payload.installation.proof, unknown: true } } },
      { ...payload, binding: { ...binding, endpointFactsRecipient: { ...binding.endpointFactsRecipient, contentPublicKey } } },
    ]) {
      expect(verifyRunnerClaimV1({
        claim: { payload: changedPayload, signature: sign(changedPayload) }, expectedBinding: binding,
      })).toBeNull();
    }
  });

  it('names only the signed current Account key as the E2EE endpoint-facts recipient', () => {
    const { binding, payload, sign } = claimFixture();
    const signature = encodeBase64(new Uint8Array(64).fill(1), 'base64url');
    const accountKey = encodeBase64(tweetnacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(4)).publicKey, 'base64url');
    const classicalKey = tweetnacl.box.keyPair.fromSecretKey(new Uint8Array(32).fill(5)).publicKey;
    const recipient = { mode: 'e2ee', creatorAccountId: binding.creatorAccountId, accountSigningPublicKey: accountKey };
    const accountRecipient = { recipientEd25519Pk: accountKey, signedXWingRecipient: {
      binding: { v: 1, homeId: binding.homeServerIdentityId, accountId: binding.creatorAccountId, ed25519Pk: accountKey,
        predecessorInstallations: [], mlDsa65Pk: encodeBase64(new Uint8Array(1952).fill(2), 'base64url'), xWingDraft11Pk: runnerXWingPublicKey },
      incumbentSignature: signature, possessionSignature: encodeBase64(new Uint8Array(3309).fill(3), 'base64url'),
    } };
    const classical = { contentPublicKey: encodeBase64(classicalKey, 'base64url'),
      contentPublicKeySignature: encodeBase64(signAccountContentKeyBindingV1({
        accountSigningSecretKey: tweetnacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(4)).secretKey, contentPublicKey: classicalKey,
      }), 'base64url'),
      contentPublicKeyFingerprint: computeContentPublicKeyFingerprint(classicalKey) };
    const verify = (endpointFactsRecipient: unknown) => {
      const expectedBinding = { ...binding, endpointFactsRecipient };
      const signedPayload = { ...payload, binding: expectedBinding };
      return verifyRunnerClaimV1({ claim: { payload: signedPayload, signature: sign(signedPayload) }, expectedBinding });
    };
    expect(verify({ ...recipient, accountRecipient })).not.toBeNull();
    expect(verify({ ...recipient, ...classical })).toBeNull();
    expect(verify({ ...recipient, ...classical, accountRecipient })).toBeNull();
  });

  it('refuses a claim signed by another key and one with an Ed25519 key and signature', () => {
    const { binding, payload, claim } = claimFixture();
    expect(verifyRunnerClaimV1({ claim, expectedBinding: binding })).toEqual(claim);
    const foreign = signRunnerClaimV1({ payload: RunnerClaimPayloadV1Schema.parse(payload), activationSecretKey: new Uint8Array(32).fill(2) });
    expect(RunnerClaimV1Schema.safeParse(foreign).success).toBe(true);
    expect(verifyRunnerClaimV1({ claim: foreign, expectedBinding: binding })).toBeNull();

    const ed25519 = tweetnacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(1));
    const ed25519Binding = { ...binding, activationSigningPublicKey: encodeBase64(ed25519.publicKey, 'base64url') };
    const ed25519Payload = { ...payload, binding: ed25519Binding };
    const ed25519Signature = (value: unknown) => encodeBase64(tweetnacl.sign.detached(
      new TextEncoder().encode(createCanonicalJsonSigningInput(value)), ed25519.secretKey), 'base64url');
    expect(verifyRunnerClaimV1({ claim: { payload: ed25519Payload, signature: ed25519Signature(ed25519Payload) },
      expectedBinding: ed25519Binding })).toBeNull();
    expect(verifyRunnerClaimV1({ claim: { payload, signature: ed25519Signature(payload) }, expectedBinding: binding })).toBeNull();
  });
});
