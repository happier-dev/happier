import { randomBytes } from 'node:crypto';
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
import { prepareWorkflowRunDataKeyV1, resolveWorkflowRunDataKeyV1, runWorkflowRecipientKeyPreparationV1, withWorkflowRunOwnerKeyOpenerV1 } from './workflowRunDataKeyV1.js';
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
    await runWorkflowRecipientKeyPreparationV1({ runId: 'run-0', runCrypto: single.encryption.runCrypto, openedDataEncryptionKey: envelopes[0]!,
      randomBytes, homeId,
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
      await runWorkflowRecipientKeyPreparationV1({ runId: 'run', runCrypto: prepared.runCrypto, openedDataEncryptionKey: ownerKey,
        randomBytes, readCensus: async () => peerCensus,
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
    await expect(runWorkflowRecipientKeyPreparationV1({ runId: 'run', runCrypto: { mode: 'e2ee', runDataKey: previous.dataKey },
      openedDataEncryptionKey: previous.envelope, randomBytes,
      readCensus: async () => ({ runId: 'run', ownerAccountId: 'owner', access: 'owner', encryptionMode: 'e2ee', visibleTeamId: null,
        ownerAccountCurrentness: encryption.witness,
        dataEncryptionKey: ownerEnvelope, callerDataEncryptionKey: ownerEnvelope, recipients: [] }),
      commit: async () => { committed = true; return { appliedRecipientAccountIds: [], skippedRecipientAccountIds: [] }; },
    })).rejects.toMatchObject({ code: 'currentness_conflict' });
    expect(committed).toBe(false);
  });
});
