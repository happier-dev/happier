import { randomBytes } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';

const spies = vi.hoisted(() => ({
  derivedSeeds: [] as Uint8Array[],
  createdSecrets: [] as Uint8Array[],
  failNextKemLoad: false,
  deriveCalls: 0,
  createCalls: 0,
}));

vi.mock('../crypto/keyDerivation.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../crypto/keyDerivation.js')>();
  return {
    ...actual,
    deriveAccountXWingSeedV1: (...args: Parameters<typeof actual.deriveAccountXWingSeedV1>) => {
      spies.deriveCalls += 1;
      const seed = actual.deriveAccountXWingSeedV1(...args);
      spies.derivedSeeds.push(seed);
      return seed;
    },
  };
});

vi.mock('../crypto/xWingDraft11.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../crypto/xWingDraft11.js')>();
  return {
    ...actual,
    loadXWingDraft11: async () => {
      if (spies.failNextKemLoad) {
        spies.failNextKemLoad = false;
        throw new Error('pq_load_failed');
      }
      return actual.loadXWingDraft11();
    },
    createXWingDraft11Recipient: async (...args: Parameters<typeof actual.createXWingDraft11Recipient>) => {
      spies.createCalls += 1;
      const recipient = await actual.createXWingDraft11Recipient(...args);
      spies.createdSecrets.push(recipient.secretKey);
      return recipient;
    },
  };
});

import { convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1 } from '../account/encryptionKeyFingerprintV1.js';
import type { AvailableAutomationAccountEncryptionV1 } from '../automations/automationAccountCurrentnessV1.js';
import { createAccountScopedCryptoMaterialSnapshotV1 } from '../crypto/accountScopedCipher.js';
import { decodeBase64, encodeBase64 } from '../crypto/base64.js';
import { deriveAccountXWingDraft11PublicKey } from '../crypto/xWingDraft11.js';
import { computeContentPublicKeyFingerprint } from '../machines/identity/contentPublicKeyFingerprint.js';
import { prepareWorkflowRunDataKeyV1, withWorkflowRunOwnerKeyOpenerV1 } from './workflowRunDataKeyV1.js';

describe('withWorkflowRunOwnerKeyOpenerV1 key zeroing', () => {
  it('zeroes the derived X-Wing seed immediately after recipient creation and skips derivation when KEM loading fails', async () => {
    const contentRoot = randomBytes(32);
    const publicKey = await deriveAccountXWingDraft11PublicKey(contentRoot);
    const fingerprint = computeContentPublicKeyFingerprint(publicKey);
    const material = createAccountScopedCryptoMaterialSnapshotV1({
      accountEncryptionMode: 'e2ee',
      material: { type: 'legacy', secret: randomBytes(32), contentRoot },
    });
    const encryption: AvailableAutomationAccountEncryptionV1 = {
      kind: 'available',
      witness: {
        mode: 'e2ee',
        version: 1,
        contentKeyFingerprint: convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(
          material.contentPublicKeyFingerprint,
        ),
      },
      material,
    };
    const prepared = await prepareWorkflowRunDataKeyV1({
      accountId: 'owner',
      encryption,
      census: {
        runId: 'run',
        ownerAccountId: 'owner',
        access: 'owner',
        encryptionMode: 'e2ee',
        visibleTeamId: null,
        ownerAccountCurrentness: encryption.witness,
        dataEncryptionKey: null,
        callerDataEncryptionKey: null,
        recipients: [],
        ownerWriteRecipient: { kind: 'other', publicKey: encodeBase64(publicKey), bindingFingerprint: fingerprint },
      },
      randomBytes,
    });
    const envelope = decodeBase64(prepared.recipientKeyEnvelopes[0]!.encryptedDataKey);

    // Reset counters after test fixture setup.
    spies.derivedSeeds.length = 0;
    spies.createdSecrets.length = 0;
    spies.deriveCalls = 0;
    spies.createCalls = 0;

    let seedZeroedDuringPage = false;
    const opened = await withWorkflowRunOwnerKeyOpenerV1(encryption, async (openOwnerKey) => {
      const result = await openOwnerKey(envelope, material);
      seedZeroedDuringPage = spies.derivedSeeds.length === 1 && spies.derivedSeeds[0]!.every((byte) => byte === 0);
      return result;
    });

    expect(prepared.runCrypto.mode).toBe('e2ee');
    if (prepared.runCrypto.mode === 'e2ee') {
      expect(opened).toEqual(prepared.runCrypto.runDataKey);
    }
    expect(seedZeroedDuringPage).toBe(true);
    expect(spies.createdSecrets).toHaveLength(1);
    expect(spies.createdSecrets[0]!.every((byte) => byte === 0)).toBe(true);

    // When loadXWingDraft11() fails, neither seed derivation nor recipient keygen runs.
    spies.deriveCalls = 0;
    spies.createCalls = 0;
    spies.failNextKemLoad = true;
    await expect(
      withWorkflowRunOwnerKeyOpenerV1(encryption, async (openOwnerKey) => openOwnerKey(envelope, material)),
    ).rejects.toThrow('pq_load_failed');
    expect(spies.deriveCalls).toBe(0);
    expect(spies.createCalls).toBe(0);
  });
});
