import { installationKeyPairFixture } from '../../machines/identity/installationRecipientV1.testkit.js';
import { describe, expect, it } from 'vitest';

import { deriveAccountMlDsa65PublicKey, signAccountMlDsa65 } from '../../crypto/accountMlDsa65.js';
import { createAccountRecoveryRotationPossessionSigningInputV1 } from '../../auth/accountRecoveryRotation.js';
import { AccountScopedContentRootRequiredError } from '../../crypto/accountScopedCipher.js';
import { decodeBase64, encodeBase64 } from '../../crypto/base64.js';
import { openSessionDataKeyBundleV0, sealSessionDataKeyBundleV0 } from '../../crypto/sessionDataKeyBundleWebCrypto.js';
import { createXWingDraft11Recipient, deriveAccountXWingDraft11PublicKey } from '../../crypto/xWingDraft11.js';
import { deriveAccountContentRootV2, deriveAccountSigningSeedV2 } from '../../crypto/keyDerivation.js';
import { signMachineInstallationBindingV1 } from '../../machines/identity/machineInstallationBindingV1.js';
import { openMachineInstallationDataKeyEnvelopeV1 } from '../../machines/identity/machineInstallationDataKeyV1.js';
import type { ExternalActionExecutionAuthorizationBindingV1, ExternalActionExecutionAuthorizationV1 } from '../../actions/externalActionApi.js';
import { encodeCanonicalBase64Url } from '../../machines/peer/mediation/strictBase64Url.js';
import { formatSharedSavedSecretRefV1 } from '../../account/settings/savedSecretReferenceV1.js';
import { CONNECTED_ACCOUNT_ACCESS_ONLY_EXPORT_CONTRACT_V1, CONNECTED_ACCOUNT_DIRECT_EXPORT_CONTRACT_V1 } from '../../connect/pluginConnectedAccountAuthenticationV2.js';
import { openMachineSessionSecretGrantV1 } from '../../deployments/machineSessionSecretGrantV1.js';
import { checkActionDeliveryInstallationRecipientV1, checkManagedFiniteWakeInstallationRecipientV1, checkRestrictedSpawnSessionRecipientV1, projectConnectedServiceSessionGrantContentV1, projectRestrictedSpawnPublicationFailureV1, publishRestrictedSpawnSessionV1, readBackgroundStartRecipientV1, readRestrictedSpawnConnectedServiceSelectionV1, readRestrictedSpawnSavedSecretSelectionV1, readRestrictedSpawnTeamSelectionV1, sealRestrictedSpawnSelectedGrantsV1,
  sealRestrictedSpawnSessionDataKeyV1, verifyRestrictedSpawnSessionRecipientV1 } from './sessionCreationAuthorizationV1.js';

const randomBytes = (length: number) => globalThis.crypto.getRandomValues(new Uint8Array(length));

describe('Session start sealed to another person\'s installation', () => {
  it("seals the Session key only to a confirmed plain owner's Full unsigned installation", async () => {
    const installationXWing = await createXWingDraft11Recipient(new Uint8Array(32).fill(4));
    const binding = { actionId: 'session.spawn_new', accountEncryptionMode: 'e2ee' as const, accountId: 'requester',
      custodianAccountId: 'custodian', serverIdentityId: 'srv_sharedHome', machineId: 'machine', installationId: 'installation' };
    const registered = { installationId: 'installation', installationMlDsa65PublicKey: encodeCanonicalBase64Url(new Uint8Array(1_952).fill(3)),
      installationXWingPublicKey: encodeCanonicalBase64Url(installationXWing.publicKey) };
    const dataKey = new Uint8Array(32).fill(9);
    const seal = (installation: Parameters<typeof sealRestrictedSpawnSessionDataKeyV1>[0]['installation'], actionId = binding.actionId) =>
      sealRestrictedSpawnSessionDataKeyV1({ binding: { ...binding, actionId }, installation, dataKey, sessionId: 'session', randomBytes });

    const envelope = await seal({ ...registered, accessClass: 'full' });
    if (!envelope) throw new Error('Expected a Full installation to receive the Session key');
    await expect(openMachineInstallationDataKeyEnvelopeV1({ envelope, installationXWing, scope: { purpose: 'session', sessionId: 'session' },
      recipient: { homeId: 'srv_sharedHome', accountId: 'custodian', machineId: 'machine', installationId: 'installation' } }))
      .resolves.toEqual(dataKey);
    // Only an Action that starts work under its own key gets one sealed.
    await expect(seal({ ...registered, accessClass: 'full' }, 'session.message.send')).resolves.toBeNull();

    const recoverySecret = new Uint8Array(32).fill(1);
    const installationBinding = await signMachineInstallationBindingV1({ recoverySecret, randomBytes,
      accountMlDsa65Pk: encodeCanonicalBase64Url(await deriveAccountMlDsa65PublicKey(deriveAccountSigningSeedV2(recoverySecret))),
      payload: { v: 1, homeId: 'srv_sharedHome', accountId: 'custodian', machineId: 'machine', installationId: 'installation',
        installationMlDsa65Pk: registered.installationMlDsa65PublicKey, installationXWingPk: registered.installationXWingPublicKey } });
    if (!installationBinding) throw new Error('Expected a signed installation');
    await expect(seal({ ...registered, accessClass: 'restricted' })).resolves.toBeNull();
    await expect(seal(registered)).resolves.toBeNull();
    await expect(seal({ ...registered, accessClass: 'restricted', installationBinding })).resolves.toBeNull();
  });

  it.each([
    { actionId: 'session.spawn_new' },
    { actionId: 'workflow.run.start', restrictedWorkflowStart: true },
    { actionId: 'execution.run.start', restrictedTarget: true },
    { actionId: 'review.start', restrictedTarget: true, restrictedReviewStartCodec: true },
    { actionId: 'session.spawn_new', enrolledWorkflowRunStep: { runId: 'run', creationKey: 'step', pressed: true } },
  ] as const)('accepts a Full computer paired without a signed binding and verifies present signatures for $actionId', async action => {
    const homeId = 'srv_sharedHome';
    const accountId = 'custodian';
    const recoverySecret = new Uint8Array(32).fill(1);
    const signingSeed = deriveAccountSigningSeedV2(recoverySecret);
    const bytes = (value: number) => encodeCanonicalBase64Url(new Uint8Array(32).fill(value));
    const owner = { v: 2 as const, homeId, accountId, ed25519Pk: bytes(2),
      mlDsa65Pk: encodeCanonicalBase64Url(await deriveAccountMlDsa65PublicKey(signingSeed)),
      xWingDraft11Pk: encodeCanonicalBase64Url(await deriveAccountXWingDraft11PublicKey(deriveAccountContentRootV2(recoverySecret))),
      previousBindingDigest: bytes(6), historyDigest: bytes(7), expectedPasswordRevision: null, passwordEnvelopeDigest: null };
    const custodianRecipient = { recipientEd25519Pk: owner.ed25519Pk, signedXWingRecipient: { binding: owner,
      possessionSignature: encodeCanonicalBase64Url(await signAccountMlDsa65(
        createAccountRecoveryRotationPossessionSigningInputV1(owner), signingSeed, randomBytes)) } };
    const binding = { ...action, accountEncryptionMode: 'e2ee' as const, accountId: 'guest',
      custodianAccountId: accountId, serverIdentityId: homeId, machineId: 'machine', installationId: 'installation' };
    const installationMlDsa65PublicKey = encodeCanonicalBase64Url(installationKeyPairFixture(new Uint8Array(32).fill(3)).publicKey);
    const installationXWingPublicKey = encodeCanonicalBase64Url((await createXWingDraft11Recipient(new Uint8Array(32).fill(4))).publicKey);
    const installation = { installationId: binding.installationId, installationMlDsa65PublicKey, installationXWingPublicKey, accessClass: 'full' as const };
    const verify = (candidate: Parameters<typeof verifyRestrictedSpawnSessionRecipientV1>[0]['installation']) =>
      verifyRestrictedSpawnSessionRecipientV1({ binding, installation: candidate });
    const installationBinding = await signMachineInstallationBindingV1({ recoverySecret, randomBytes, accountMlDsa65Pk: owner.mlDsa65Pk,
      payload: { v: 1, homeId, accountId, machineId: binding.machineId, installationId: binding.installationId,
        installationMlDsa65Pk: installationMlDsa65PublicKey, installationXWingPk: installationXWingPublicKey } });
    if (!installationBinding) throw new Error('Expected the encrypted custodian to sign its installation');

    await expect(verify(installation)).resolves.toMatchObject({ expected: { accountId, installationXWingPk: installationXWingPublicKey } });
    await expect(verify({ ...installation, accessClass: 'restricted' })).resolves.toBeNull();
    await expect(verify({ ...installation, custodianRecipient }), 'an enrolled owner can pair a Full computer without a binding')
      .resolves.toMatchObject({ expected: { accountId } });
    await expect(verify({ ...installation, accessClass: 'restricted', custodianRecipient })).resolves.toBeNull();
    await expect(verify({ ...installation, installationBinding }), 'a former binding survives an identical republish').resolves.not.toBeNull();
    const signed = { ...installation, custodianRecipient, installationBinding };
    await expect(verify(signed)).resolves.toMatchObject({ expected: { accountId } });
    await expect(checkRestrictedSpawnSessionRecipientV1({ binding, installation: { ...signed,
      installationMlDsa65PublicKey: encodeCanonicalBase64Url(installationKeyPairFixture(new Uint8Array(32).fill(5)).publicKey) },
    })).resolves.toEqual({ ok: false, reason: 'machine_key_changed' });
    if (action.actionId === 'workflow.run.start') {
      const wake = (proof: typeof installation & Partial<Pick<typeof signed, 'custodianRecipient' | 'installationBinding'>>): ExternalActionExecutionAuthorizationV1 => ({
        v: 1, token: 'home', binding: { v: 1, authentication: { kind: 'account', tokenEpoch: 0 },
          accountId: binding.accountId, accountEncryptionMode: 'e2ee', actionId: 'projects.script.run', serverIdentityId: homeId,
          custodianAccountId: 'guest-owner', machineId: 'guest-machine', installationId: 'guest-installation',
          requestId: 'request', requestEnvelopeDigest: bytes(1), target: { kind: 'machine', machineId: 'guest-machine' } },
        managedFiniteWake: { ...proof, requesterCredentialDisclosure: { accountId, displayName: 'Owner' },
          target: { homeId, managedId: 'managed', enrolledMachineId: 'guest-machine', expectedIntentRevision: 0,
            controller: { machineId: binding.machineId, installationId: binding.installationId },
            origin: { kind: 'finite-command', actionRequestId: 'request' }, reason: 'admitted-work' } },
      });
      const legacy = { ...signed, accessClass: 'restricted' as const };
      const { accessClass: _accessClass, ...unclassified } = legacy;
      const wrongKey = encodeCanonicalBase64Url(installationKeyPairFixture(new Uint8Array(32).fill(5)).publicKey);
      const signature = installationBinding.accountSignature;
      const wrongSignature = (signature.startsWith('A') ? 'B' : 'A') + signature.slice(1);
      for (const accountEncryptionMode of ['plain', 'e2ee'] as const) {
        for (const recipient of [legacy, unclassified]) {
          const check = (installationRecipient: ExternalActionExecutionAuthorizationV1['installationRecipient']) =>
            checkActionDeliveryInstallationRecipientV1({
              binding: { ...wake(installation).binding, ...binding, accountEncryptionMode },
              installationRecipient,
            });
          await expect(check(recipient)).resolves.toMatchObject({ ok: true });
          await expect(check({ ...recipient, installationBinding: undefined })).resolves.toMatchObject({ ok: true });
          await expect(check({ ...recipient, custodianRecipient: undefined })).resolves.toMatchObject({ ok: true });
          await expect(check({ ...recipient, installationMlDsa65PublicKey: wrongKey }))
            .resolves.toEqual({ ok: false, reason: 'admission_unavailable' });
          await expect(check({ ...recipient, installationBinding: { ...installationBinding, accountSignature: wrongSignature } }))
            .resolves.toEqual({ ok: false, reason: 'admission_unavailable' });
        }
      }
      await expect(checkManagedFiniteWakeInstallationRecipientV1(wake(installation))).resolves.toMatchObject({ ok: true });
      await expect(checkManagedFiniteWakeInstallationRecipientV1(wake(signed))).resolves.toMatchObject({ ok: true });
      await expect(checkManagedFiniteWakeInstallationRecipientV1(wake({ ...installation, custodianRecipient })))
        .resolves.toMatchObject({ ok: true });
      await expect(checkManagedFiniteWakeInstallationRecipientV1(wake({ ...signed, installationMlDsa65PublicKey:
        encodeCanonicalBase64Url(installationKeyPairFixture(new Uint8Array(32).fill(5)).publicKey) })))
        .resolves.toEqual({ ok: false, reason: 'machine_key_changed' });
    }
  });

  it('uses the Home’s named installation for a plain background start', async () => {
    const recoverySecret = new Uint8Array(32).fill(1);
    const signingSeed = deriveAccountSigningSeedV2(recoverySecret);
    const accountMlDsa65Pk = encodeCanonicalBase64Url(await deriveAccountMlDsa65PublicKey(signingSeed));
    const homeId = 'srv_sharedHome';
    const installationMlDsa65PublicKey = encodeCanonicalBase64Url(installationKeyPairFixture(new Uint8Array(32).fill(3)).publicKey);
    const xWing = async (value: number) => encodeCanonicalBase64Url((await createXWingDraft11Recipient(new Uint8Array(32).fill(value))).publicKey);
    const installationXWingPublicKey = await xWing(4);
    const installationBinding = await signMachineInstallationBindingV1({ recoverySecret, randomBytes, accountMlDsa65Pk,
      payload: { v: 1, homeId, accountId: 'custodian', machineId: 'machine', installationId: 'installation',
        installationMlDsa65Pk: installationMlDsa65PublicKey, installationXWingPk: installationXWingPublicKey } });
    if (!installationBinding) throw new Error('Expected a signed installation');
    const bytes = (value: number) => encodeCanonicalBase64Url(new Uint8Array(32).fill(value));
    const owner = { v: 2 as const, homeId, accountId: 'custodian', ed25519Pk: bytes(2), mlDsa65Pk: accountMlDsa65Pk,
      xWingDraft11Pk: encodeCanonicalBase64Url(await deriveAccountXWingDraft11PublicKey(deriveAccountContentRootV2(recoverySecret))),
      previousBindingDigest: bytes(6), historyDigest: bytes(7), expectedPasswordRevision: null, passwordEnvelopeDigest: null };
    const custodianRecipient = { recipientEd25519Pk: owner.ed25519Pk, signedXWingRecipient: { binding: owner,
      possessionSignature: encodeCanonicalBase64Url(await signAccountMlDsa65(
        createAccountRecoveryRotationPossessionSigningInputV1(owner), signingSeed, randomBytes)) } };
    const binding = { actionId: 'review.start', accountEncryptionMode: 'plain', accountId: 'guest', custodianAccountId: 'custodian',
      serverIdentityId: homeId, machineId: 'machine', installationId: 'installation' } as ExternalActionExecutionAuthorizationBindingV1;
    const named = { installationId: 'installation', installationMlDsa65PublicKey, installationXWingPublicKey, accessClass: 'restricted' as const };
    const read = async (installationRecipient: Parameters<typeof readBackgroundStartRecipientV1>[0]['installationRecipient']) => {
      const result = await readBackgroundStartRecipientV1({ binding, installationRecipient });
      return 'kind' in result ? result.kind : result;
    };

    const full = { ...named, accessClass: 'full' as const };
    await expect(read(full)).resolves.toBe('available');
    await expect(read(undefined)).resolves.toBe('missing');
    await expect(read(named)).resolves.toBe('available');
    // The binding was signed while the owner had encryption on. Their Account has no current key now.
    await expect(read({ ...named, installationBinding })).resolves.toBe('available');
    await expect(read({ ...full, installationBinding })).resolves.toBe('available');
    await expect(read({ ...full, installationBinding, custodianRecipient })).resolves.toBe('available');
    await expect(read({ ...named, installationBinding, custodianRecipient })).resolves.toBe('available');
    const wrongProof = { installationXWingPublicKey: await xWing(5), installationBinding, custodianRecipient };
    await expect(read({ ...named, ...wrongProof })).resolves.toBe('invalid');
    await expect(readBackgroundStartRecipientV1({ binding, installationRecipient: { ...full, ...wrongProof } }))
      .resolves.toMatchObject({ ok: false, errorCode: 'target_unavailable', failureCause: { errorCode: 'machine_key_changed' } });
  });

  it('seals for the same Account only a step of its enrolled Run or a start on its Restricted computer, and only to keys that Account signed', async () => {
    const recoverySecret = new Uint8Array(32).fill(1);
    const signingSeed = deriveAccountSigningSeedV2(recoverySecret);
    const homeId = 'srv_sharedHome';
    const bytes = (value: number) => encodeCanonicalBase64Url(new Uint8Array(32).fill(value));
    const owner = { v: 2 as const, homeId, accountId: 'person', ed25519Pk: bytes(2), mlDsa65Pk: encodeCanonicalBase64Url(await deriveAccountMlDsa65PublicKey(signingSeed)),
      xWingDraft11Pk: encodeCanonicalBase64Url(await deriveAccountXWingDraft11PublicKey(deriveAccountContentRootV2(recoverySecret))),
      previousBindingDigest: bytes(6), historyDigest: bytes(7), expectedPasswordRevision: null, passwordEnvelopeDigest: null };
    const signedXWingRecipient = { binding: owner, possessionSignature: encodeCanonicalBase64Url(
      await signAccountMlDsa65(createAccountRecoveryRotationPossessionSigningInputV1(owner), signingSeed, randomBytes)) };
    const payload = { v: 1 as const, homeId, accountId: 'person', machineId: 'machine', installationId: 'installation',
      installationMlDsa65Pk: encodeCanonicalBase64Url(new Uint8Array(1_952).fill(3)),
      installationXWingPk: encodeCanonicalBase64Url((await createXWingDraft11Recipient(new Uint8Array(32).fill(4))).publicKey) };
    const installationBinding = await signMachineInstallationBindingV1({ payload, recoverySecret, accountMlDsa65Pk: owner.mlDsa65Pk, randomBytes });
    if (!installationBinding) throw new Error('Expected a signed installation');
    const step = { runId: 'run', creationKey: 'step' };
    const custodianRecipient = { recipientEd25519Pk: owner.ed25519Pk, signedXWingRecipient };
    const complete = { installationId: 'installation', installationMlDsa65PublicKey: payload.installationMlDsa65Pk,
      installationXWingPublicKey: payload.installationXWingPk, accessClass: 'full' as const, installationBinding, custodianRecipient };
    const start = { actionId: 'session.spawn_new', accountEncryptionMode: 'e2ee' as const, accountId: 'person', custodianAccountId: 'person',
      serverIdentityId: homeId, machineId: 'machine', installationId: 'installation' };
    const verify = (installation: Parameters<typeof verifyRestrictedSpawnSessionRecipientV1>[0]['installation'], change: Partial<typeof start> = {}) =>
      verifyRestrictedSpawnSessionRecipientV1({ installation, binding: { ...start, enrolledWorkflowRunStep: step, ...change } });

    await expect(verify(complete)).resolves.not.toBeNull();
    const { installationBinding: _binding, ...withoutBinding } = complete;
    const { custodianRecipient: _recipient, ...withoutRecipient } = complete;
    await expect(verify(withoutBinding)).resolves.toBeNull();
    await expect(verify(withoutRecipient)).resolves.toBeNull();
    await expect(verify({ ...complete, installationXWingPublicKey: encodeCanonicalBase64Url((await createXWingDraft11Recipient(new Uint8Array(32).fill(5))).publicKey) }))
      .resolves.toBeNull();
    for (const actionId of ['review.start', 'workflow.run.start']) await expect(verify(complete, { actionId })).resolves.toBeNull();
    // The field never stands in for another person's own start.
    await expect(verify(complete, { accountId: 'somebody-else' })).resolves.toBeNull();
    // A Full computer holds this Account's key and takes the start as it is; a Restricted one doesn't.
    await expect(verifyRestrictedSpawnSessionRecipientV1({ installation: complete, binding: start })).resolves.toBeNull();
    const restricted = { ...complete, accessClass: 'restricted' as const };
    await expect(verifyRestrictedSpawnSessionRecipientV1({ installation: restricted, binding: start })).resolves.not.toBeNull();
    await expect(verifyRestrictedSpawnSessionRecipientV1({ installation: { ...withoutBinding, accessClass: 'restricted' }, binding: start })).resolves.toBeNull();
  });
});

describe('credentials a person picks for a start on another person\'s Machine', () => {
  const savedSecret = { name: 'PROVIDER_KEY', ref: formatSharedSavedSecretRefV1('secret-resource'),
    credential: { kind: 'savedSecret' as const, resourceId: 'secret-resource', resourceRevision: 7 } };
  const connected = { credential: { kind: 'connectedService' as const,
    service: { pluginId: 'happier.agent.claude', localId: 'claude' }, accountId: 'work' } };

  it('projects revision-pinned shared Saved Secrets with the grant each one becomes', () => {
    const overlay = (bindings: Record<string, { ref: string; revision?: number }>) => ({ v: 1 as const, bindings });
    expect(readRestrictedSpawnSavedSecretSelectionV1(overlay({ PROVIDER_KEY: { ref: savedSecret.ref, revision: 7 },
      SAME_KEY: { ref: savedSecret.ref, revision: 7 } })))
      .toEqual([savedSecret, { ...savedSecret, name: 'SAME_KEY' }]);
    // One Session holds one revision of a resource, and an unpinned pick can't be handed over.
    expect(readRestrictedSpawnSavedSecretSelectionV1(overlay({ PROVIDER_KEY: { ref: savedSecret.ref, revision: 7 },
      OLD_KEY: { ref: savedSecret.ref, revision: 6 } }))).toBeNull();
    expect(readRestrictedSpawnSavedSecretSelectionV1(overlay({ PROVIDER_KEY: { ref: savedSecret.ref } }))).toBeNull();
  });

  it('hands over exactly the connected account picked for the start', () => {
    const connectedServices = { v: 2 as const, bindingsByServiceId: {
      'happier.agent.claude/claude': { source: 'connected' as const, selection: 'profile' as const, profileId: 'work' },
      'happier.agent.codex/codex': { source: 'native' as const },
    } };
    expect(readRestrictedSpawnConnectedServiceSelectionV1({ connectedServices }))
      .toEqual([{ serviceId: 'happier.agent.claude/claude', ...connected }]);
    expect(readRestrictedSpawnConnectedServiceSelectionV1({ connectedServices: undefined })).toEqual([]);
    // A Pool names several accounts, not the one picked for this start.
    expect(readRestrictedSpawnConnectedServiceSelectionV1({ connectedServices: { v: 2,
      bindingsByServiceId: { 'happier.agent.claude/claude': { source: 'connected', selection: 'group', groupId: 'pool' } } } })).toBeNull();
  });

  it.each([
    { lent: 'the whole key', declaration: { directExport: { contractVersion: CONNECTED_ACCOUNT_DIRECT_EXPORT_CONTRACT_V1 } },
      values: { token: 'key', refresh: 'renews', until: '2000' }, secretValues: { clientSecret: 'client-secret' } },
    { lent: 'only its access token', declaration: { accessOnlyExport: { contractVersion: CONNECTED_ACCOUNT_ACCESS_ONLY_EXPORT_CONTRACT_V1,
      accessTokenKey: 'token', expiresAtMsKey: 'until', metadataKeys: [] } }, values: { token: 'key', until: '2000' }, secretValues: {} },
  ])('lends $lent of an account with its settings, secret ones only beside the whole key', ({ declaration, values, secretValues }) => {
    expect(projectConnectedServiceSessionGrantContentV1({ ...declaration, authenticationModeId: 'invented', credentialRevision: `csr_${'a'.repeat(22)}`,
      credential: { v: 1, values: { token: 'key', refresh: 'renews', until: '2000' } }, nowMs: 1000,
      configuration: { values: { region: 'eu' }, secretValues: { clientSecret: 'client-secret' } } }))
      .toEqual({ ok: true, content: { kind: 'connectedService', authenticationModeId: 'invented', credentialRevision: `csr_${'a'.repeat(22)}`,
        payload: { v: 1, values }, configuration: { values: { region: 'eu' }, secretValues } } });
  });

  it('hands over a member\'s direct Team pick for a purpose with the shared account its service selection discloses', () => {
    const purpose = { consumer: { pluginId: 'happier.agent.codex', localId: 'codex' }, purpose: 'inference' };
    const member = { service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, accountId: 'shared-a' };
    const pick = { v: 1 as const, slot: { kind: 'connected_service_purpose' as const, purpose }, resourceId: 'resource-a',
      expectedResourceRevision: 3, deliveryMode: 'direct' as const, teamId: 'team-a' };
    const direct = (disclosedMember = member) => ({ source: 'team_resource' as const, resourceId: 'resource-a',
      deliveryMode: 'direct' as const, disclosedMember });
    const connectedServices = { v: 2 as const, bindingsByServiceId: { 'happier.agent.codex/openai-codex': direct() } };
    const read = (picks: unknown[], services: unknown = connectedServices) =>
      readRestrictedSpawnTeamSelectionV1({ connectedServices: services as never, teamCredentialBindings: picks as never, modelSelection: undefined });
    expect(read([pick])).toEqual([{ pick, direct: { use: { slot: pick.slot, disclosedMember: member },
      credential: { kind: 'teamCredential', teamId: 'team-a', resourceId: 'resource-a', resourceRevision: 3 } } }]);
    // A brokered purpose has no route on another person's Machine.
    expect(read([{ ...pick, deliveryMode: 'brokered' }, { v: 1, slot: pick.slot, resourceId: null }])).toEqual([]);
    // A direct pick must name its Team and exactly one disclosed account.
    expect(read([{ ...pick, teamId: undefined }])).toBeNull();
    expect(read([pick], { v: 2, bindingsByServiceId: {} })).toBeNull();
    expect(read([pick], { v: 2, bindingsByServiceId: {
      'happier.agent.codex/openai-codex': direct(), 'happier.agent.codex/other': direct({ ...member, accountId: 'shared-b' }) } })).toBeNull();
  });

  it.each([
    { deliveryMode: 'direct' as const, handedOver: { direct: { use: { slot: { kind: 'provider_model' } },
      credential: { kind: 'teamCredential', teamId: 'team-a', resourceId: 'resource-a', resourceRevision: 3 } } } },
    // The Machine reaches a brokered model with the member's sign-in; no key goes there.
    { deliveryMode: 'brokered' as const, handedOver: {} },
  ])("names the member's $deliveryMode Team model once, however the start carries it", ({ deliveryMode, handedOver }) => {
    const model = { agentTargetKey: 'agent:happier.agent.codex/codex', modelId: 'team-model' };
    const pick = { v: 1 as const, slot: { kind: 'provider_model' as const }, teamId: 'team-a', resourceId: 'resource-a',
      expectedResourceRevision: 3, deliveryMode, providerModelSelection: model };
    const { slot: _slot, v: _v, providerModelSelection: _model, ...route } = pick;
    const modelSelection = { v: 2 as const, updatedAt: 1, ref: { source: 'team_resource' as const, ...route, ...model } };
    for (const start of [{ modelSelection, teamCredentialBindings: undefined }, { modelSelection, teamCredentialBindings: [pick] },
      { modelSelection: undefined, teamCredentialBindings: [pick] }]) {
      expect(readRestrictedSpawnTeamSelectionV1({ connectedServices: undefined, ...start })).toEqual([{ pick, ...handedOver }]);
    }
  });

  it('seals each picked credential to the installation for this one Session, or nothing when one is unavailable', async () => {
    const seed = new Uint8Array(32).fill(5);
    const installationXWing = await createXWingDraft11Recipient(seed);
    const binding = { actionId: 'session.spawn_new', accountId: 'requester', custodianAccountId: 'custodian',
      serverIdentityId: 'srv_sharedHome', machineId: 'machine', installationId: 'installation' } as Parameters<typeof sealRestrictedSpawnSelectedGrantsV1>[0]['binding'];
    const installation = { installationId: 'installation', installationMlDsa65PublicKey: encodeCanonicalBase64Url(new Uint8Array(1_952).fill(3)),
      installationXWingPublicKey: encodeCanonicalBase64Url(installationXWing.publicKey), accessClass: 'full' as const };
    const accountContent = { kind: 'connectedService' as const, authenticationModeId: 'token', credentialRevision: `csr_${'a'.repeat(22)}`,
      payload: { v: 1 as const, values: { token: 'member-token' } } };
    const selected = [
      { credential: savedSecret.credential, open: async () => ({ kind: 'savedSecret' as const, value: 'member-key' }) },
      { credential: connected.credential, open: async () => accountContent },
      // Two names for the same resource and revision become one grant.
      { credential: savedSecret.credential, open: async () => ({ kind: 'savedSecret' as const, value: 'member-key' }) },
    ] as Parameters<typeof sealRestrictedSpawnSelectedGrantsV1>[0]['selected'];
    const sealed = await sealRestrictedSpawnSelectedGrantsV1({ binding, installation, sessionId: 'session', selected, randomBytes, sessionCipher: null });
    if (!sealed) throw new Error('Expected both picked credentials to be sealed');
    expect(sealed).toMatchObject({ operation: 'set', sessionId: 'session', machineId: 'machine', installationId: 'installation' });
    const opened = await Promise.all(sealed.grants.map(grant => openMachineSessionSecretGrantV1({ sessionCipher: null, grant, machineId: 'machine',
      installationId: 'installation', sessionId: 'session', installationXWingSeed: seed,
      issuer: { homeId: 'srv_sharedHome', accountId: 'requester' } })));
    expect(opened).toEqual([{ kind: 'savedSecret', value: 'member-key' }, accountContent]);
    expect(sealed.grants.map(grant => grant.credential)).toEqual([savedSecret.credential, connected.credential]);

    await expect(sealRestrictedSpawnSelectedGrantsV1({ binding, installation, sessionId: 'session', randomBytes, sessionCipher: null,
      selected: [selected[0]!, { ...selected[1]!, open: async () => null }] })).resolves.toBeNull();
    // An encrypted Session's grants are never made without its key.
    await expect(sealRestrictedSpawnSelectedGrantsV1({ binding: { ...binding, accountEncryptionMode: 'e2ee' }, installation,
      sessionId: 'session', selected, randomBytes, sessionCipher: null })).resolves.toBeNull();
  });

  it.each([
    ['a grant the Home refuses', { grants: { status: 403, body: { ok: false, error: 'machine_unavailable' } } }, 'machine_unavailable'],
    ['a Session that is gone', { accessKey: { status: 404, body: { error: 'Session or machine not found' } } }, 'session_unavailable'],
    ['a pick that can no longer be opened', { open: async () => null }, 'grant_invalid'],
    ['a device without the current Account key', { open: async () => { throw new AccountScopedContentRootRequiredError(); } }, 're_link_required'],
    ['an answer lost behind a gateway', { grants: { status: 502, body: { error: 'bad_gateway' } } }, 'outcome_unknown'],
    ['a failed Home write', { accessKey: { status: 500, body: { error: 'Failed to create access key' } } }, 'outcome_unknown'],
    ['a dropped connection', { grants: Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }) }, 'outcome_unknown'],
  ] as const)('reports the cause when publication ends with %s, and unknown only for a lost answer', async (_name, step, errorCode) => {
    const recipient = await createXWingDraft11Recipient(new Uint8Array(32).fill(5));
    const authorization = { token: 'proof', binding: { actionId: 'session.spawn_new', accountEncryptionMode: 'plain', accountId: 'requester',
      custodianAccountId: 'custodian', serverIdentityId: 'srv_sharedHome', machineId: 'machine', installationId: 'installation' },
    } as unknown as Parameters<typeof publishRestrictedSpawnSessionV1>[0]['authorization'];
    const publication = publishRestrictedSpawnSessionV1({ authorization, sessionId: 'session', dataKey: undefined, randomBytes, checkCurrent: () => {},
      installation: { installationId: 'installation', accessClass: 'restricted', installationMlDsa65PublicKey: encodeCanonicalBase64Url(new Uint8Array(1_952).fill(3)),
        installationXWingPublicKey: encodeCanonicalBase64Url(recipient.publicKey) },
      createSessionCipher: () => { throw new Error('A plain Session has no key'); },
      selected: [{ credential: savedSecret.credential, open: 'open' in step ? step.open : async () => ({ kind: 'savedSecret', value: 'member-key' }) }],
      request: async (_method, path) => {
        const answer = path.startsWith('/v1/access-keys/')
          ? 'accessKey' in step ? step.accessKey : { status: 200, body: { success: true } }
          : 'grants' in step ? step.grants : { status: 200, body: { ok: true, grants: [] } };
        if (answer instanceof Error) throw answer;
        return { ...answer, ok: answer.status === 200 };
      } });
    const failure = await publication.then(() => { throw new Error('Expected a failed publication'); },
      (error: unknown) => projectRestrictedSpawnPublicationFailureV1(error, 'session'));
    expect(failure).toMatchObject({ ok: false, errorCode, failureCause: { phase: 'external_action.session_birth.publish' },
      ...(errorCode === 'outcome_unknown' ? {} : { effectAttempted: true, details: { sessionId: 'session' } }) });
  });

  it.each(['e2ee', 'plain'] as const)('keeps the required grant when an optional account cannot be opened (%s)', async accountEncryptionMode => {
    const seed = randomBytes(32);
    const recipient = await createXWingDraft11Recipient(seed);
    const key = randomBytes(32);
    const sessionCipher = accountEncryptionMode === 'plain' ? null : {
      seal: async (value: unknown) => encodeBase64(await sealSessionDataKeyBundleV0(value, key)),
      open: async (sealed: string) => openSessionDataKeyBundleV0(decodeBase64(sealed), key),
    };
    const binding = { actionId: 'session.spawn_new', accountEncryptionMode, accountId: 'requester',
      custodianAccountId: 'custodian', serverIdentityId: 'srv_sharedHome', machineId: 'machine', installationId: 'installation',
    } as Parameters<typeof sealRestrictedSpawnSelectedGrantsV1>[0]['binding'];
    const installation = { installationId: 'installation', accessClass: 'full' as const,
      installationMlDsa65PublicKey: encodeCanonicalBase64Url(randomBytes(1_952)),
      installationXWingPublicKey: encodeCanonicalBase64Url(recipient.publicKey) };
    const available = { ...connected.credential, accountId: 'available' };
    const sealed = await sealRestrictedSpawnSelectedGrantsV1({
      binding, installation, sessionId: 'session', randomBytes, sessionCipher,
      selected: [
        { credential: savedSecret.credential, open: async () => ({ kind: 'savedSecret', value: 'primary-value' }) },
        { credential: connected.credential, optional: true, open: async () => null },
        { credential: available, optional: true, open: async () => ({ kind: 'connectedService',
          authenticationModeId: 'token', credentialRevision: `csr_${'a'.repeat(22)}`,
          payload: { v: 1, values: { token: 'helper-value' } } }) },
      ],
    });
    expect(sealed?.optionalConnectedAccounts).toEqual([{ service: available.service, accountId: available.accountId }]);
    expect(sealed?.grants.map(grant => grant.credential)).toEqual([savedSecret.credential, available]);
    await expect(openMachineSessionSecretGrantV1({ sessionCipher, grant: sealed!.grants[1]!, machineId: 'machine',
      installationId: 'installation', sessionId: 'session', installationXWingSeed: seed,
      issuer: { homeId: 'srv_sharedHome', accountId: 'requester' } })).resolves.toMatchObject({
        kind: 'connectedService', payload: { values: { token: 'helper-value' } },
      });
  });
});
