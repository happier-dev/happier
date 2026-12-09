import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import tweetnacl from 'tweetnacl';
import { signAccountContentKeyBindingV1 } from '../crypto/accountContentKeyBindingV1.js';
import { pqcWriterActivationEnabled } from '../crypto/pqcWriterActivation.js';
import { createAccountScopedCryptoMaterialSnapshotV1, resolveAccountContentSecretKey } from '../crypto/accountScopedCipher.js';
import { decodeBase64, encodeBase64 } from '../crypto/base64.js';
import { readEncryptedDataKeyEnvelopeV1Tag, sealEncryptedDataKeyEnvelopeV1 } from '../crypto/encryptedDataKeyEnvelopeV1.js';
import { ENCRYPTED_DATA_KEY_OTHER_TAG } from '../crypto/encryptedDataKeyEnvelopeFormatV1.js';
import { deriveAccountXWingDraft11PublicKey } from '../crypto/xWingDraft11.js';
import { convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1 } from '../account/encryptionKeyFingerprintV1.js';
import { computeContentPublicKeyFingerprint } from '../machines/identity/contentPublicKeyFingerprint.js';
import type { AvailableAutomationAccountEncryptionV1 } from '../automations/automationAccountCurrentnessV1.js';
import { prepareWorkflowRunDataKeyV1, resolveWorkflowRunDataKeyV1, runWorkflowRecipientKeyPreparationV1 } from './workflowRunDataKeyV1.js';
import type { WorkflowRunRecipientCensusResponseV1 } from './workflowRunKeyV1.js';

describe('Workflow run key lifecycle', () => {
  it('uses the admitted X-Wing owner and opens the Run without the retired classical secret', async () => {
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
    const prepared = await prepareWorkflowRunDataKeyV1({ accountId: 'owner', encryption, census: { ...census, recipients: [] }, randomBytes });
    const [owner] = prepared.recipientKeyEnvelopes;
    expect(readEncryptedDataKeyEnvelopeV1Tag(decodeBase64(owner.encryptedDataKey))).toBe(ENCRYPTED_DATA_KEY_OTHER_TAG);
    expect(owner.recipientContentPublicKeyFingerprint).toBe(fingerprint);
    const readCensus = { ...census, recipients: [], dataEncryptionKey: owner.encryptedDataKey, callerDataEncryptionKey: owner.encryptedDataKey };
    await expect(resolveWorkflowRunDataKeyV1({ encryption, census: readCensus })).resolves.toMatchObject({
      kind: 'available', encryption: { runCrypto: prepared.runCrypto },
    });
    const otherKey = await deriveAccountXWingDraft11PublicKey(randomBytes(32));
    await expect(prepareWorkflowRunDataKeyV1({ accountId: 'owner', encryption, census: { ...census, recipients: [],
      ownerWriteRecipient: { ...census.ownerWriteRecipient, publicKey: encodeBase64(otherKey) } }, randomBytes }))
      .rejects.toThrow('workflow_run_key_unavailable');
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
    expect(await resolveWorkflowRunDataKeyV1({ encryption, census: { ...census, dataEncryptionKey: null } }))
      .toEqual({ kind: 'unavailable', reason: 'history_not_readable' });
    const wrong = createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee',
      material: { type: 'legacy', secret: randomBytes(32) } });
    expect(await resolveWorkflowRunDataKeyV1({ encryption: { ...encryption, material: wrong }, census }))
      .toEqual({ kind: 'unavailable', reason: 'waiting_for_keys' });
  });

  it.runIf(pqcWriterActivationEnabled)('does not write a classical key to a Workflow teammate when activated', async () => {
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
