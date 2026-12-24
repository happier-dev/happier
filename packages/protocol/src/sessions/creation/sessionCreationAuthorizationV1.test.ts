import { describe, expect, it } from 'vitest';

import { deriveAccountMlDsa65PublicKey } from '../../crypto/accountMlDsa65.js';
import { createXWingDraft11Recipient } from '../../crypto/xWingDraft11.js';
import { deriveAccountSigningSeedV2 } from '../../crypto/keyDerivation.js';
import { signMachineInstallationBindingV1 } from '../../machines/identity/machineInstallationBindingV1.js';
import { openMachineInstallationDataKeyEnvelopeV1 } from '../../machines/identity/machineInstallationDataKeyV1.js';
import { encodeCanonicalBase64Url } from '../../machines/peer/mediation/strictBase64Url.js';
import { formatSharedSavedSecretRefV1 } from '../../account/settings/savedSecretReferenceV1.js';
import { openMachineSessionSecretGrantV1 } from '../../deployments/machineSessionSecretGrantV1.js';
import { readRestrictedSpawnConnectedServiceSelectionV1, readRestrictedSpawnSavedSecretSelectionV1, readRestrictedSpawnTeamDirectSelectionV1, sealRestrictedSpawnSelectedGrantsV1,
  sealRestrictedSpawnSessionDataKeyV1 } from './sessionCreationAuthorizationV1.js';

const randomBytes = (length: number) => globalThis.crypto.getRandomValues(new Uint8Array(length));

describe('Session start sealed to another person\'s installation', () => {
  it('accepts an unsigned registered key only from a Full installation', async () => {
    const installationXWing = await createXWingDraft11Recipient(new Uint8Array(32).fill(4));
    const binding = { actionId: 'session.spawn_new', accountEncryptionMode: 'e2ee' as const, accountId: 'requester',
      custodianAccountId: 'custodian', serverIdentityId: 'srv_sharedHome', machineId: 'machine', installationId: 'installation' };
    const registered = { installationId: 'installation', installationPublicKey: encodeCanonicalBase64Url(new Uint8Array(32).fill(3)),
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
        installationEd25519Pk: registered.installationPublicKey, installationXWingPk: registered.installationXWingPublicKey } });
    if (!installationBinding) throw new Error('Expected a signed installation');
    await expect(seal({ ...registered, accessClass: 'restricted' })).resolves.toBeNull();
    await expect(seal(registered)).resolves.toBeNull();
    await expect(seal({ ...registered, accessClass: 'restricted', installationBinding })).resolves.toBeNull();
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

  it('hands over the picked connected account only when the Home signed Full on both sides', () => {
    const connectedServices = { v: 2 as const, bindingsByServiceId: {
      'happier.agent.claude/claude': { source: 'connected' as const, selection: 'profile' as const, profileId: 'work' },
      'happier.agent.codex/codex': { source: 'native' as const },
    } };
    expect(readRestrictedSpawnConnectedServiceSelectionV1({ binding: { sessionCredentialGrants: true }, connectedServices }))
      .toEqual([{ serviceId: 'happier.agent.claude/claude', ...connected }]);
    // Restricted on either side: the Home leaves the field out, so no sign-in is handed over.
    expect(readRestrictedSpawnConnectedServiceSelectionV1({ binding: {}, connectedServices })).toEqual([]);
    // A Pool names several accounts, not the one picked for this start.
    expect(readRestrictedSpawnConnectedServiceSelectionV1({ binding: { sessionCredentialGrants: true }, connectedServices: { v: 2,
      bindingsByServiceId: { 'happier.agent.claude/claude': { source: 'connected', selection: 'group', groupId: 'pool' } } } })).toBeNull();
  });

  it('hands over a member\'s direct Team pick for a purpose with the shared account its service selection discloses', () => {
    const purpose = { consumer: { pluginId: 'happier.agent.codex', localId: 'codex' }, purpose: 'inference' };
    const member = { service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, accountId: 'shared-a' };
    const pick = { v: 1 as const, slot: { kind: 'connected_service_purpose' as const, purpose }, resourceId: 'resource-a',
      expectedResourceRevision: 3, deliveryMode: 'direct' as const, teamId: 'team-a' };
    const direct = (disclosedMember = member) => ({ source: 'team_resource' as const, resourceId: 'resource-a',
      deliveryMode: 'direct' as const, disclosedMember });
    const connectedServices = { v: 2 as const, bindingsByServiceId: { 'happier.agent.codex/openai-codex': direct() } };
    const read = (binding: { sessionCredentialGrants?: true }, picks: unknown[], services: unknown = connectedServices) =>
      readRestrictedSpawnTeamDirectSelectionV1({ binding, connectedServices: services as never, teamCredentialBindings: picks as never });
    expect(read({ sessionCredentialGrants: true }, [pick])).toEqual([{ pick, disclosedMember: member,
      credential: { kind: 'teamCredential', teamId: 'team-a', resourceId: 'resource-a', resourceRevision: 3 } }]);
    // Restricted on either side: no Team material goes to the other Machine.
    expect(read({}, [pick])).toEqual([]);
    // Brokered and Provider-model picks stay with their own routes.
    expect(read({ sessionCredentialGrants: true }, [{ ...pick, deliveryMode: 'brokered' },
      { ...pick, slot: { kind: 'provider_model' } }, { v: 1, slot: pick.slot, resourceId: null }])).toEqual([]);
    // A direct pick must name its Team and exactly one disclosed account.
    expect(read({ sessionCredentialGrants: true }, [{ ...pick, teamId: undefined }])).toBeNull();
    expect(read({ sessionCredentialGrants: true }, [pick], { v: 2, bindingsByServiceId: {} })).toBeNull();
    expect(read({ sessionCredentialGrants: true }, [pick], { v: 2, bindingsByServiceId: {
      'happier.agent.codex/openai-codex': direct(), 'happier.agent.codex/other': direct({ ...member, accountId: 'shared-b' }) } })).toBeNull();
  });

  it('seals each picked credential to the installation for this one Session, or nothing when one is unavailable', async () => {
    const seed = new Uint8Array(32).fill(5);
    const installationXWing = await createXWingDraft11Recipient(seed);
    const binding = { actionId: 'session.spawn_new', accountId: 'requester', custodianAccountId: 'custodian',
      serverIdentityId: 'srv_sharedHome', machineId: 'machine', installationId: 'installation' } as Parameters<typeof sealRestrictedSpawnSelectedGrantsV1>[0]['binding'];
    const installation = { installationId: 'installation', installationPublicKey: encodeCanonicalBase64Url(new Uint8Array(32).fill(3)),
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
});
