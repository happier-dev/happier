import { randomBytes } from 'node:crypto';
import { DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1 } from '../account/settings/sessionAgentSpawnPolicyV1.js';
import { DEFAULT_SESSION_AGENT_START_ALLOW_LISTS_V1 } from '../account/settings/sessionAgentStartAllowListsV1.js';
import { describe, expect, it } from 'vitest';
import tweetnacl from 'tweetnacl';
import { signAccountContentKeyBindingV1 } from '../crypto/accountContentKeyBindingV1.js';
import { createAccountScopedCryptoMaterialSnapshotV1, resolveAccountContentSecretKey } from '../crypto/accountScopedCipher.js';
import { decodeBase64, encodeBase64 } from '../crypto/base64.js';
import { readEncryptedDataKeyEnvelopeV1Tag, sealEncryptedDataKeyEnvelopeV1 } from '../crypto/encryptedDataKeyEnvelopeV1.js';
import { ENCRYPTED_DATA_KEY_OTHER_TAG, ENCRYPTED_DATA_KEY_SELF_TAG } from '../crypto/encryptedDataKeyEnvelopeFormatV1.js';
import { deriveAccountXWingDraft11PublicKey, loadXWingDraft11 } from '../crypto/xWingDraft11.js';
import { deriveAccountContentRootV2 } from '../crypto/keyDerivation.js';
import { createFirstAccountPqEnrollmentFromRecoverySecretV1 } from '../crypto/accountPqEnrollment.js';
import { projectVerifiedOtherResourceRecipientV1 } from '../teams/resourceRecipientKeyPreparationV1.js';
import { convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1 } from '../account/encryptionKeyFingerprintV1.js';
import { computeContentPublicKeyFingerprint } from '../machines/identity/contentPublicKeyFingerprint.js';
import type { AvailableAutomationAccountEncryptionV1 } from '../automations/automationAccountCurrentnessV1.js';
import { admitHeldWorkflowRunEncryptionV1, prepareWorkflowRunDataKeyV1, resolveWorkflowRunDataKeyV1, runWorkflowRecipientKeyPreparationV1, withWorkflowRunOwnerKeyOpenerV1 } from './workflowRunDataKeyV1.js';
import type { WorkflowRunRecipientCensusResponseV1 } from './workflowRunKeyV1.js';

async function xwingOwner() {
  const root = randomBytes(32);
  const publicKey = await deriveAccountXWingDraft11PublicKey(root);
  const fingerprint = computeContentPublicKeyFingerprint(publicKey);
  const material = createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee',
    material: { type: 'legacy', secret: randomBytes(32), contentRoot: root } });
  const encryption: AvailableAutomationAccountEncryptionV1 = { kind: 'available', witness: { mode: 'e2ee', version: 1,
    contentKeyFingerprint: convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(material.contentPublicKeyFingerprint) }, material };
  const census = { runId: 'run', ownerAccountId: 'owner', access: 'owner', encryptionMode: 'e2ee', visibleTeamId: null,
    ownerAccountCurrentness: encryption.witness, dataEncryptionKey: null, callerDataEncryptionKey: null, recipients: [],
    ownerWriteRecipient: { kind: 'other', publicKey: encodeBase64(publicKey), bindingFingerprint: fingerprint },
  } as const;
  return { census, encryption, publicKey, fingerprint };
}

describe('Workflow run key lifecycle', () => {
  it('uses the admitted X-Wing owner and opens the Run without the retired classical secret', async () => {
    const { census, encryption, fingerprint } = await xwingOwner();
    const prepared = await prepareWorkflowRunDataKeyV1({ accountId: 'owner', encryption, census: { ...census, recipients: [] }, randomBytes });
    const [owner] = prepared.recipientKeyEnvelopes;
    expect(readEncryptedDataKeyEnvelopeV1Tag(decodeBase64(owner.encryptedDataKey))).toBe(ENCRYPTED_DATA_KEY_SELF_TAG);
    expect(owner.recipientContentPublicKeyFingerprint).toBe(fingerprint);
    const readCensus = { ...census, recipients: [], dataEncryptionKey: owner.encryptedDataKey, callerDataEncryptionKey: owner.encryptedDataKey };
    await expect(resolveWorkflowRunDataKeyV1({ encryption, census: readCensus })).resolves.toMatchObject({
      kind: 'available', encryption: { runCrypto: prepared.runCrypto },
    });
    const otherKey = await deriveAccountXWingDraft11PublicKey(randomBytes(32));
    await expect(prepareWorkflowRunDataKeyV1({ accountId: 'owner', encryption, census: { ...census, recipients: [],
      ownerWriteRecipient: { ...census.ownerWriteRecipient, publicKey: encodeBase64(otherKey) } }, randomBytes }))
      .rejects.toMatchObject({ code: 'recipient_key_unavailable', reason: 'encryption_inconsistent' });
  });

  it("keeps the key a guest's device chose for its Run, on a computer without the guest's Account keys", async () => {
    const root = randomBytes(32), runDataKey = randomBytes(32);
    const publicKey = await deriveAccountXWingDraft11PublicKey(root);
    const material = createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee',
      material: { type: 'legacy', secret: randomBytes(32), contentRoot: root } });
    const witness = { mode: 'e2ee' as const, version: 1,
      contentKeyFingerprint: convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(material.contentPublicKeyFingerprint) };
    const dataEncryptionKey = encodeBase64(sealEncryptedDataKeyEnvelopeV1({ suite: 'self', purpose: 'workflow-run',
      contentRoot: root, dataKey: runDataKey, randomBytes }));
    const held = admitHeldWorkflowRunEncryptionV1({ kind: 'retry', witness }, { runId: 'run', birth: { dataEncryptionKey, runDataKey: encodeBase64(runDataKey),
      launchFacts: { policy: DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, workDepthLimit: 3, allowLists: DEFAULT_SESSION_AGENT_START_ALLOW_LISTS_V1 } } });
    if (held.kind !== 'available') throw new Error('Missing the held Run key');
    const census: WorkflowRunRecipientCensusResponseV1 = { runId: 'run', ownerAccountId: 'guest', access: 'owner', encryptionMode: 'e2ee',
      visibleTeamId: null, ownerAccountCurrentness: witness, dataEncryptionKey: null, callerDataEncryptionKey: null, recipients: [],
      ownerWriteRecipient: { kind: 'other', publicKey: encodeBase64(publicKey), bindingFingerprint: computeContentPublicKeyFingerprint(publicKey) } };
    const prepared = await prepareWorkflowRunDataKeyV1({ accountId: 'guest', encryption: held, census, randomBytes });
    expect(prepared).toMatchObject({ runCrypto: { mode: 'e2ee', runDataKey: new Uint8Array(runDataKey) }, recipientKeyEnvelopes: [{ recipientAccountId: 'guest',
      encryptedDataKey: dataEncryptionKey, recipientContentPublicKeyFingerprint: computeContentPublicKeyFingerprint(publicKey) }] });
    const stored = { ...census, ownerWriteRecipient: undefined, dataEncryptionKey, callerDataEncryptionKey: dataEncryptionKey };
    const opened = { kind: 'available', encryption: { runCrypto: { mode: 'e2ee', runDataKey: new Uint8Array(runDataKey) } } };
    await expect(resolveWorkflowRunDataKeyV1({ encryption: held, census: stored })).resolves.toMatchObject(opened);
    // The key belongs to this Run alone, for reading and for a new one.
    const otherRun = { ...stored, runId: 'other-run' };
    await expect(resolveWorkflowRunDataKeyV1({ encryption: held, census: otherRun })).resolves.toEqual({ kind: 'unavailable', reason: 'waiting_for_keys' });
    await expect(prepareWorkflowRunDataKeyV1({ accountId: 'guest', encryption: held, census: { ...census, runId: 'other-run' }, randomBytes }))
      .rejects.toThrow('workflow_run_key_unavailable');
    // The guest's device sealed an encrypted Run, so a Home that calls the Account or the Run plain gets nothing in clear.
    const plainWitness = { mode: 'plain' as const, version: 2, contentKeyFingerprint: null };
    expect.soft(admitHeldWorkflowRunEncryptionV1({ kind: 'available', witness: plainWitness }, held.heldRun)).toEqual({ kind: 'unavailable' });
    expect.soft(await resolveWorkflowRunDataKeyV1({ encryption: held, census: { ...stored, encryptionMode: 'plain',
      ownerAccountCurrentness: plainWitness, dataEncryptionKey: null, callerDataEncryptionKey: null } })).toMatchObject({ kind: 'unavailable' });
    // The key goes to nobody else the Home lists. The guest's own device shares the Run later.
    const homeId = 'srv_12345678901234567890123456789012';
    const listed = await createFirstAccountPqEnrollmentFromRecoverySecretV1({ homeId, accountId: 'listed', recoverySecret: randomBytes(32), randomBytes });
    const recipients: WorkflowRunRecipientCensusResponseV1['recipients'] = [{ recipientAccountId: 'listed',
      contentKey: { status: 'unavailable', reason: 'encryption_setup_required' }, signedXWingRecipient: listed, recipientEd25519Pk: listed.binding.ed25519Pk,
      contentPublicKeyFingerprint: projectVerifiedOtherResourceRecipientV1(listed.binding).bindingFingerprint, encryptedDataKey: null, recipientContentPublicKeyFingerprint: null }];
    const listing = await prepareWorkflowRunDataKeyV1({ accountId: 'guest', encryption: held, census: { ...census, visibleTeamId: 'team', recipients },
      visibleTeamId: 'team', homeId, randomBytes });
    expect.soft(listing.recipientKeyEnvelopes.map(({ recipientAccountId }) => recipientAccountId)).toEqual(['guest']);
    const reopened = await resolveWorkflowRunDataKeyV1({ encryption: held, census: stored });
    if (reopened.kind !== 'available') throw new Error('Missing the held Run key');
    for (const runCrypto of [listing.runCrypto, reopened.encryption.runCrypto]) {
      const sent: string[] = [];
      await runWorkflowRecipientKeyPreparationV1({ runId: 'run', readActor: () => ({ accountId: 'guest' }), runCrypto, openedDataEncryptionKey: dataEncryptionKey, homeId, randomBytes,
        readSealedTeamId: () => 'team', readCensus: async () => ({ ...stored, visibleTeamId: 'team', recipients }), commit: async ({ recipientKeyEnvelopes }) => {
          sent.push(...recipientKeyEnvelopes.map(({ recipientAccountId }) => recipientAccountId));
          return { appliedRecipientAccountIds: sent, skippedRecipientAccountIds: [] };
        } });
      expect.soft(sent).toEqual([]);
    }
    // The guest's own device opens what it sealed, alone and across one page; another Account's key doesn't.
    const own = { kind: 'available' as const, witness, material };
    await expect(resolveWorkflowRunDataKeyV1({ encryption: own, census: stored })).resolves.toMatchObject(opened);
    await expect(withWorkflowRunOwnerKeyOpenerV1(own, openOwnerKey => resolveWorkflowRunDataKeyV1({ encryption: own, census: stored, openOwnerKey })))
      .resolves.toMatchObject(opened);
    const stranger = { ...own, material: createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee',
      material: { type: 'legacy', secret: randomBytes(32), contentRoot: randomBytes(32) } }) };
    await expect(resolveWorkflowRunDataKeyV1({ encryption: stranger, census: stored })).resolves.toMatchObject({ kind: 'unavailable' });
  });

  it('continues without a person only a Run whose key the Account made', async () => {
    const { census, encryption, publicKey, fingerprint } = await xwingOwner();
    const prepared = await prepareWorkflowRunDataKeyV1({ accountId: 'owner', encryption, census: { ...census, recipients: [] }, randomBytes });
    const ownKey = prepared.recipientKeyEnvelopes[0].encryptedDataKey;
    const readCensus = { ...census, recipients: [], dataEncryptionKey: ownKey, callerDataEncryptionKey: ownKey };
    // Home knows only the Account's public key. What it seals there stays readable, but starts nothing.
    const fromHome = await prepareWorkflowRunDataKeyV1({ accountId: 'owner', randomBytes,
      targetAccountRecipient: { recipientAccountId: 'owner', publicKey, bindingFingerprint: fingerprint } });
    const homeKey = fromHome.recipientKeyEnvelopes[0].encryptedDataKey;
    expect(readEncryptedDataKeyEnvelopeV1Tag(decodeBase64(homeKey))).toBe(ENCRYPTED_DATA_KEY_OTHER_TAG);
    const homeCensus = { ...readCensus, dataEncryptionKey: homeKey, callerDataEncryptionKey: homeKey };
    await expect(resolveWorkflowRunDataKeyV1({ encryption, census: homeCensus })).resolves.toMatchObject({ kind: 'available' });
    const strangersKey = encodeBase64(sealEncryptedDataKeyEnvelopeV1({ suite: 'self', purpose: 'workflow-run',
      contentRoot: randomBytes(32), dataKey: randomBytes(32), randomBytes }));
    const plainCensus = { ...readCensus, encryptionMode: 'plain' as const,
      ownerAccountCurrentness: { mode: 'plain' as const, version: 1, contentKeyFingerprint: null } };
    for (const refused of [homeCensus, plainCensus, { ...readCensus, dataEncryptionKey: strangersKey, callerDataEncryptionKey: strangersKey }]) {
      await expect(resolveWorkflowRunDataKeyV1({ encryption, census: refused, accountMadeOnly: true }))
        .resolves.toEqual({ kind: 'unavailable', reason: 'waiting_for_keys' });
    }
    await expect(resolveWorkflowRunDataKeyV1({ encryption, census: readCensus, accountMadeOnly: true })).resolves.toMatchObject({
      kind: 'available', encryption: { runCrypto: prepared.runCrypto },
    });
    await expect(resolveWorkflowRunDataKeyV1({ encryption: { kind: 'available', witness: plainCensus.ownerAccountCurrentness },
      census: plainCensus, accountMadeOnly: true })).resolves.toMatchObject({ kind: 'available' });
  });

  it('opens the owner envelope using existing legacy Account material and locks absent or wrong material', async () => {
    const material = createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee',
      material: { type: 'legacy', secret: randomBytes(32) } });
    const encryption: AvailableAutomationAccountEncryptionV1 = { kind: 'available', witness: { mode: 'e2ee', version: 1,
      contentKeyFingerprint: convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(material.contentPublicKeyFingerprint) }, material };
    const runDataKey = randomBytes(32);
    const ownerSecret = resolveAccountContentSecretKey(material.material);
    const ownerEnvelope = encodeBase64(sealEncryptedDataKeyEnvelopeV1({ purpose: 'workflow-run', suite: 'legacy',
      dataKey: runDataKey, recipientPublicKey: tweetnacl.box.keyPair.fromSecretKey(ownerSecret).publicKey, randomBytes }));
    const census: WorkflowRunRecipientCensusResponseV1 = { runId: 'run', ownerAccountId: 'owner', access: 'owner',
      encryptionMode: 'e2ee', visibleTeamId: null, ownerAccountCurrentness: encryption.witness,
      dataEncryptionKey: ownerEnvelope, callerDataEncryptionKey: ownerEnvelope, recipients: [] };
    const opened = await resolveWorkflowRunDataKeyV1({ encryption, census });
    expect(opened).toMatchObject({ kind: 'available', encryption: { runCrypto: { mode: 'e2ee', runDataKey: new Uint8Array(runDataKey) } } });
    expect(await resolveWorkflowRunDataKeyV1({ encryption: { kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }, census }))
      .toEqual({ kind: 'unavailable', reason: 'encryption_setup_required' });
    expect(await resolveWorkflowRunDataKeyV1({ encryption, census: { ...census, dataEncryptionKey: null, callerDataEncryptionKey: null } }))
      .toEqual({ kind: 'unavailable', reason: 'history_not_readable' });
    const wrong = createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee',
      material: { type: 'legacy', secret: randomBytes(32) } });
    expect(await resolveWorkflowRunDataKeyV1({ encryption: { ...encryption, material: wrong }, census }))
      .toEqual({ kind: 'unavailable', reason: 'waiting_for_keys' });
  });

  it('opens Runs from before a recovery-key replacement with one history read and passes their key to a new person', async () => {
    const homeId = 'srv_12345678901234567890123456789012';
    const currentRoot = randomBytes(32), earlierRoot = randomBytes(32), legacyContentKey = randomBytes(32);
    const material = createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee',
      material: { type: 'contentRoot', contentRoot: currentRoot } });
    const encryption = { witness: { mode: 'e2ee' as const, version: 1, contentKeyFingerprint: 'f'.repeat(64) }, material };
    const runKeys = [randomBytes(32), randomBytes(32)] as const;
    const kem = await loadXWingDraft11();
    const envelopes = [
      encodeBase64(sealEncryptedDataKeyEnvelopeV1({ purpose: 'workflow-run', suite: 'other', dataKey: runKeys[0], kem,
        recipientPublicKey: await deriveAccountXWingDraft11PublicKey(earlierRoot), randomBytes })),
      encodeBase64(sealEncryptedDataKeyEnvelopeV1({ purpose: 'workflow-run', suite: 'legacy', dataKey: runKeys[1],
        recipientPublicKey: tweetnacl.box.keyPair.fromSecretKey(legacyContentKey).publicKey, randomBytes })),
    ];
    const census = (index: number): WorkflowRunRecipientCensusResponseV1 => ({ runId: `run-${index}`, ownerAccountId: 'owner', access: 'owner',
      encryptionMode: 'e2ee', visibleTeamId: 'team', ownerAccountCurrentness: encryption.witness,
      dataEncryptionKey: envelopes[index]!, callerDataEncryptionKey: envelopes[index]!, recipients: [] });
    expect(await resolveWorkflowRunDataKeyV1({ encryption, census: census(0) })).toEqual({ kind: 'unavailable', reason: 'waiting_for_keys' });

    let historyReads = 0;
    const withHistory = { ...encryption, readPredecessorHistory: async () => {
      historyReads++;
      // Real copies: the reader wipes what it is given.
      return { legacyContentKey: new Uint8Array(legacyContentKey), predecessorContentRoots: [randomBytes(32), new Uint8Array(earlierRoot)] };
    } };
    const opened = await withWorkflowRunOwnerKeyOpenerV1(withHistory, openOwnerKey => Promise.all([0, 1].map(index =>
      resolveWorkflowRunDataKeyV1({ encryption: withHistory, census: census(index), openOwnerKey }))));
    expect(historyReads).toBe(1);
    expect(opened.map(result => result.kind === 'available' && result.encryption.runCrypto.mode === 'e2ee' ? encodeBase64(result.encryption.runCrypto.runDataKey) : null))
      .toEqual(runKeys.map(key => encodeBase64(key)));

    const single = await resolveWorkflowRunDataKeyV1({ encryption: withHistory, census: census(0) });
    if (single.kind !== 'available') throw new Error('Expected the older Run to open');
    const peerSecret = randomBytes(32);
    const peerEnrollment = await createFirstAccountPqEnrollmentFromRecoverySecretV1({ homeId, accountId: 'peer', recoverySecret: peerSecret, randomBytes });
    const peerRecipient = projectVerifiedOtherResourceRecipientV1(peerEnrollment.binding);
    let delivered: string | undefined;
    await runWorkflowRecipientKeyPreparationV1({ runId: 'run-0', readActor: () => ({ accountId: 'owner' }), runCrypto: single.encryption.runCrypto, openedDataEncryptionKey: envelopes[0]!,
      randomBytes, homeId, readSealedTeamId: () => 'team',
      readCensus: async () => ({ ...census(0), recipients: [{ recipientAccountId: 'peer', contentKey: { status: 'unavailable', reason: 'encryption_setup_required' },
        signedXWingRecipient: peerEnrollment, recipientEd25519Pk: peerEnrollment.binding.ed25519Pk,
        contentPublicKeyFingerprint: peerRecipient.bindingFingerprint, encryptedDataKey: null, recipientContentPublicKeyFingerprint: null }] }),
      commit: async input => {
        delivered = input.recipientKeyEnvelopes[0]?.encryptedDataKey;
        return { appliedRecipientAccountIds: ['peer'], skippedRecipientAccountIds: [] };
      } });
    const peerMaterial = createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee',
      material: { type: 'contentRoot', contentRoot: deriveAccountContentRootV2(peerSecret) } });
    expect(await resolveWorkflowRunDataKeyV1({ encryption: { witness: encryption.witness, material: peerMaterial },
      census: { ...census(0), access: 'view', callerDataEncryptionKey: delivered! } }))
      .toMatchObject({ kind: 'available', encryption: { runCrypto: { runDataKey: new Uint8Array(runKeys[0]) } } });
  });

  it('does not write a classical key to a Workflow teammate when activated', async () => {
    const contentRoot = randomBytes(32);
    const publicKey = await deriveAccountXWingDraft11PublicKey(contentRoot);
    const material = createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee',
      material: { type: 'legacy', secret: randomBytes(32), contentRoot } });
    const encryption: AvailableAutomationAccountEncryptionV1 = { kind: 'available',
      witness: { mode: 'e2ee', version: 1,
        contentKeyFingerprint: convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(material.contentPublicKeyFingerprint) },
      material };
    const peerSigningKey = tweetnacl.sign.keyPair();
    const peerContentKey = tweetnacl.box.keyPair().publicKey;
    const ownerCensus: WorkflowRunRecipientCensusResponseV1 = { runId: 'run', ownerAccountId: 'owner', access: 'owner',
      encryptionMode: 'e2ee', visibleTeamId: 'team', ownerAccountCurrentness: encryption.witness,
      dataEncryptionKey: null, callerDataEncryptionKey: null,
      ownerWriteRecipient: { kind: 'other', publicKey: encodeBase64(publicKey), bindingFingerprint: computeContentPublicKeyFingerprint(publicKey) },
      recipients: [] };
    const prepared = await prepareWorkflowRunDataKeyV1({ accountId: 'owner', encryption, census: ownerCensus, randomBytes });
    const ownerKey = prepared.recipientKeyEnvelopes[0].encryptedDataKey;
    const peerCensus: WorkflowRunRecipientCensusResponseV1 = {
      ...ownerCensus, dataEncryptionKey: ownerKey, callerDataEncryptionKey: ownerKey,
      recipients: [{
        recipientAccountId: 'peer',
        contentKey: {
          status: 'available',
          accountSigningPublicKey: Buffer.from(peerSigningKey.publicKey).toString('hex'),
          contentPublicKey: encodeBase64(peerContentKey),
          contentPublicKeySignature: encodeBase64(signAccountContentKeyBindingV1({
            accountSigningSecretKey: peerSigningKey.secretKey, contentPublicKey: peerContentKey,
          })),
        },
        contentPublicKeyFingerprint: computeContentPublicKeyFingerprint(peerContentKey),
        encryptedDataKey: null, recipientContentPublicKeyFingerprint: null,
      }],
    };
    const committed: string[] = [];
    let failure: unknown;
    try {
      await runWorkflowRecipientKeyPreparationV1({ runId: 'run', readActor: () => ({ accountId: 'owner' }), runCrypto: prepared.runCrypto, openedDataEncryptionKey: ownerKey,
        randomBytes, readSealedTeamId: () => 'team', readCensus: async () => peerCensus,
        commit: async input => {
          committed.push(...input.recipientKeyEnvelopes.map(envelope => envelope.encryptedDataKey));
          return { appliedRecipientAccountIds: ['peer'], skippedRecipientAccountIds: [] };
        } });
    } catch (error) {
      failure = error;
    }
    expect(committed.map(envelope => readEncryptedDataKeyEnvelopeV1Tag(decodeBase64(envelope)))).toEqual([]);
    expect(failure).toMatchObject({ code: expect.any(String) });
  });

  it('does not prepare an old opened key against a replacement owner key', async () => {
    const material = createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee',
      material: { type: 'legacy', secret: randomBytes(32) } });
    const encryption: AvailableAutomationAccountEncryptionV1 = { kind: 'available', witness: { mode: 'e2ee', version: 1,
      contentKeyFingerprint: convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(material.contentPublicKeyFingerprint) }, material };
    const recipientPublicKey = tweetnacl.box.keyPair.fromSecretKey(resolveAccountContentSecretKey(material.material)).publicKey;
    const key = () => {
      const dataKey = randomBytes(32);
      return { dataKey, envelope: encodeBase64(sealEncryptedDataKeyEnvelopeV1({ purpose: 'workflow-run', suite: 'legacy',
        dataKey, recipientPublicKey, randomBytes })) };
    };
    const previous = key();
    const ownerEnvelope = key().envelope;
    let committed = false;
    await expect(runWorkflowRecipientKeyPreparationV1({ runId: 'run', readActor: () => ({ accountId: 'owner' }), runCrypto: { mode: 'e2ee', runDataKey: previous.dataKey },
      openedDataEncryptionKey: previous.envelope, randomBytes, readSealedTeamId: () => undefined,
      readCensus: async () => ({ runId: 'run', ownerAccountId: 'owner', access: 'owner', encryptionMode: 'e2ee', visibleTeamId: null,
        ownerAccountCurrentness: encryption.witness,
        dataEncryptionKey: ownerEnvelope, callerDataEncryptionKey: ownerEnvelope, recipients: [] }),
      commit: async () => { committed = true; return { appliedRecipientAccountIds: [], skippedRecipientAccountIds: [] }; },
    })).rejects.toMatchObject({ code: 'currentness_conflict' });
    expect(committed).toBe(false);
  });
});
