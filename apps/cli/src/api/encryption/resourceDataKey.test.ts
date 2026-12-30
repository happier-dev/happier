import { randomBytes } from 'node:crypto';
import tweetnacl from 'tweetnacl';
import { normalizeActionExecutorThrownError } from '@happier-dev/protocol/actions/executor/resultProjection';

import { requireAccountEncryptionCredentials } from '@/api/client/encryptionKey';
import { resolvePublishedMachineEncryptionContext } from '@/api/machine/machineDataEncryptionKey';
import { requireAccountSettingsEncryptionCredentials } from '@/settings/accountSettings/accountSettingsEncryptionMaterial';
import { describe, expect, expectTypeOf, it, vi } from 'vitest';
import { createResourceDataKeyRead } from './resourceDataKeyRead';

import { createResourceDataKey, openOwnResourceDataKeyEnvelope, openResourceDataKey, requireOwnAccountSealRecipient } from './resourceDataKey';
import type { AdmittedAccountSealRecipient } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { computeContentPublicKeyFingerprint } from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';
import { deriveKey } from '@/utils/deriveKey';
import { openSessionDataEncryptionKey } from '@/api/client/openSessionDataEncryptionKey';
import { decodeEncryptedDataKeyEnvelopeV1Base64, openEncryptedDataKeyEnvelopeV1, readEncryptedDataKeyEnvelopeV1Tag, sealOwnResourceDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { ENCRYPTED_DATA_KEY_SELF_TAG } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import { createFirstAccountPqEnrollmentFromRecoverySecretV1 } from '@happier-dev/protocol/crypto/accountPqEnrollment';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { createRecoverySelectedResealHistoryReader, openAccountRecoveryHistoryV1, sealAccountRecoveryHistoryV1 } from '@happier-dev/protocol/auth/recoveryHistoryV1';
import { deriveBoxPublicKeyFromSeed } from '@happier-dev/protocol/crypto/boxBundle';

describe('resource data key envelopes', () => {
  const credentials = {
    token: 'owner', encryption: { type: 'legacy' as const, secret: new Uint8Array(32).fill(7) },
  };

  it('opens released Box envelopes with native key agreement and the same acceptance rules', () => {
    const secret = randomBytes(32);
    const dataKey = randomBytes(32);
    const keyPair = tweetnacl.box.keyPair.fromSecretKey(secret);
    const direct = sealOwnResourceDataKeyEnvelopeV1({ purpose: 'artifact', dataKey, randomBytes,
      predecessorPublicKey: keyPair.publicKey });
    const seed = sealOwnResourceDataKeyEnvelopeV1({ purpose: 'artifact', dataKey, randomBytes,
      predecessorPublicKey: deriveBoxPublicKeyFromSeed(secret) });
    const lowOrder = direct.slice();
    lowOrder.fill(0, 1, 1 + keyPair.publicKey.length);
    const tampered = direct.slice();
    tampered[tampered.length - 1] ^= 1;
    const cases = [
      { envelope: direct, key: secret, accepted: true },
      { envelope: seed, key: secret, accepted: true },
      { envelope: lowOrder, key: secret, accepted: false },
      { envelope: direct.subarray(0, -1), key: secret, accepted: false },
      { envelope: Uint8Array.from([...direct, 0]), key: secret, accepted: false },
      { envelope: direct, key: secret.subarray(1), accepted: false },
      { envelope: tampered, key: secret, accepted: false },
    ];
    const expected = cases.map(({ envelope, key, accepted }) => {
      const opened = openEncryptedDataKeyEnvelopeV1({ envelope, recipientSecretKeyOrSeed: key });
      expect(opened ? Buffer.from(opened) : null).toEqual(accepted ? dataKey : null);
      return opened;
    });
    const jsBoxOpen = vi.spyOn(tweetnacl.box, 'open');
    try {
      const actual = cases.map(({ envelope, key }) => openOwnResourceDataKeyEnvelope({
        envelope, credentials: { encryption: { type: 'dataKey', publicKey: keyPair.publicKey, machineKey: key } },
      }));
      expect(actual).toEqual(expected);
      for (const opened of actual) {
        if (opened) expect([opened.byteOffset, opened.buffer.byteLength]).toEqual([0, dataKey.length]);
      }
      expect(jsBoxOpen).not.toHaveBeenCalled();
    } finally { jsBoxOpen.mockRestore(); }
  });

  it('requires exactly one source of recipient custody at compilation', () => {
    type BirthInput = Parameters<typeof createResourceDataKey>[0];
    type BirthBase = Pick<BirthInput, 'credentials' | 'mode' | 'purpose'>;
    expectTypeOf<BirthBase>().not.toMatchTypeOf<BirthInput>();
    expectTypeOf<BirthBase & { suite: 'self'; accountRecipient: AdmittedAccountSealRecipient }>()
      .not.toMatchTypeOf<BirthInput>();
  });

  it('creates a pre-ID SELF Session key and opens it through the ordinary Session reader', async () => {
    const born = await createResourceDataKey({ suite: 'self', purpose: 'session', credentials, mode: 'e2ee' });
    expect(born.mode).toBe('e2ee');
    if (born.mode !== 'e2ee') throw new Error('Expected encrypted Session');
    const envelope = decodeEncryptedDataKeyEnvelopeV1Base64(born.dataEncryptionKey);
    expect(envelope && readEncryptedDataKeyEnvelopeV1Tag(envelope)).toBe(ENCRYPTED_DATA_KEY_SELF_TAG);
    expect(openSessionDataEncryptionKey({ credential: credentials, encryptedDataEncryptionKeyBase64: born.dataEncryptionKey }))
      .toEqual(born.dataKey);
    await expect(openResourceDataKey({ credentials, mode: 'e2ee', purpose: 'machine', dataEncryptionKey: born.dataEncryptionKey }))
      .rejects.toMatchObject({ code: 'resource_encryption_material_unavailable' });
  });

  it.each(['current', 'predecessor'] as const)('carries Account authorship after opening %s SELF custody', async custody => {
    const saved = await createResourceDataKey({ suite: 'self', purpose: 'artifact', credentials, mode: 'e2ee' });
    const read = { mode: 'e2ee' as const, purpose: 'artifact' as const, dataEncryptionKey: saved.dataEncryptionKey };
    if (custody === 'current') {
      const current = await openResourceDataKey({ ...read, credentials });
      expect(current.mode === 'e2ee' ? current.authoredBy : undefined).toBe('account');
      expect(current.dataKey).toEqual(saved.dataKey);
      return;
    }
    const latest = { encryption: { type: 'legacy' as const, secret: new Uint8Array(32).fill(8) } };
    const scope = { homeId: 'home', accountId: 'owner', locator: randomBytes(32) };
    const capsule = sealAccountRecoveryHistoryV1({ scope, recoverySecret: latest.encryption.secret,
      legacyContentKey: randomBytes(32), predecessorContentRoots: [deriveAccountContentRootV2(credentials.encryption.secret)],
      legacySecretboxKey: credentials.encryption.secret, randomBytes });
    const history = createRecoverySelectedResealHistoryReader(async () =>
      openAccountRecoveryHistoryV1({ scope, contentRoot: deriveAccountContentRootV2(latest.encryption.secret), capsule }));
    try {
      const retained = await openResourceDataKey({ ...read, credentials: latest, history });
      expect(retained.mode === 'e2ee' ? retained.authoredBy : undefined).toBe('account');
      expect(retained.mode === 'e2ee' && retained.historical).toBe(true);
      expect(retained.dataKey).toEqual(saved.dataKey);
      await expect(openResourceDataKey({ ...read, credentials: latest }))
        .rejects.toMatchObject({ code: 'resource_encryption_material_unavailable' });
    } finally { history.dispose(); }
  });

  it('opens a recipient-addressed resource without giving it Account authorship', async () => {
    const homeId = 'srv_12345678901234567890123456789012';
    const accountId = 'owner';
    const signedXWingRecipient = await createFirstAccountPqEnrollmentFromRecoverySecretV1({
      homeId, accountId, recoverySecret: credentials.encryption.secret, randomBytes,
    });
    const accountRecipient = await requireOwnAccountSealRecipient({ credentials, homeId, accountId, signedXWingRecipient });
    const saved = await createResourceDataKey({ accountRecipient, purpose: 'artifact', credentials, mode: 'e2ee' });
    const opened = await openResourceDataKey({ credentials, mode: 'e2ee', purpose: 'artifact', dataEncryptionKey: saved.dataEncryptionKey });
    expect(opened.dataKey).toEqual(saved.dataKey);
    expect(opened).not.toHaveProperty('authoredBy');
  });

  it('tries current custody and then the predecessor exactly once for one binding', async () => {
    const homeId = 'srv_12345678901234567890123456789012';
    const accountId = 'owner';
    const signedXWingRecipient = await createFirstAccountPqEnrollmentFromRecoverySecretV1({
      homeId, accountId, recoverySecret: credentials.encryption.secret, randomBytes,
    });
    const accountRecipient = await requireOwnAccountSealRecipient({ credentials, homeId, accountId, signedXWingRecipient });
    const saved = await createResourceDataKey({ accountRecipient, purpose: 'artifact', credentials, mode: 'e2ee' });
    const predecessor = deriveAccountContentRootV2(credentials.encryption.secret);
    const current = new Uint8Array(32).fill(81);
    const history = createResourceDataKeyRead(async () => ({
      legacyContentKey: new Uint8Array(32), predecessorContentRoots: [predecessor],
    }));
    const openAtRoot = vi.fn(history.openAtRoot);
    try {
      const result = await openResourceDataKey({ credentials: { encryption: { type: 'rotatedContent', contentRoot: current, recoveryLocator: new Uint8Array(32) } },
        mode: 'e2ee', dataEncryptionKey: saved.dataEncryptionKey, bindings: [{ purpose: 'artifact' }],
        history: { read: history.read, openAtRoot } });
      expect(result).toMatchObject({ dataKey: saved.dataKey, historical: true });
      expect(openAtRoot.mock.calls.map(call => call[2])).toEqual([current, predecessor]);

      openAtRoot.mockClear();
      await expect(openResourceDataKey({
        credentials: { encryption: { type: 'rotatedContent', contentRoot: current, recoveryLocator: new Uint8Array(32) } },
        mode: 'e2ee', dataEncryptionKey: saved.dataEncryptionKey,
        bindings: [{ purpose: 'review' }, { purpose: 'artifact' }],
        history: { read: history.read, openAtRoot },
      })).resolves.toMatchObject({ dataKey: saved.dataKey, historical: true });
      expect(openAtRoot.mock.calls.map(([, binding, root]) => [root, typeof binding === 'string' ? binding : binding.purpose])).toEqual([
        [current, 'review'], [current, 'artifact'], [predecessor, 'review'], [predecessor, 'artifact'],
      ]);
    } finally { history.dispose(); }
  });

  it('requests a relink when predecessor requester credentials need a SELF key', async () => {
    const requester = { encryption: { type: 'dataKey' as const, publicKey: new Uint8Array(32).fill(8),
      machineKey: new Uint8Array(32).fill(7) } };
    const born = await createResourceDataKey({ suite: 'self', purpose: 'session', credentials, mode: 'e2ee' });
    await expect(openResourceDataKey({ credentials: requester, mode: 'e2ee', purpose: 'session',
      dataEncryptionKey: born.dataEncryptionKey })).rejects.toMatchObject({ code: 're_link_required' });
  });

  it('opens each independent resource key only for its actual recipient', async () => {
    const first = await createResourceDataKey({ suite: 'legacy', purpose: 'session', credentials, mode: 'e2ee',
      expectedContentPublicKeyFingerprint: computeContentPublicKeyFingerprint(deriveBoxPublicKeyFromSeed(
        await deriveKey(credentials.encryption.secret, 'Happy EnCoder', ['content']),
      )),
    });
    const second = await createResourceDataKey({ suite: 'legacy', purpose: 'session', credentials, mode: 'e2ee' });
    expect(first.dataKey).not.toEqual(second.dataKey);
    await expect(openResourceDataKey({ credentials, mode: 'e2ee', purpose: 'session', dataEncryptionKey: first.dataEncryptionKey }))
      .resolves.toEqual(first);
    await expect(openResourceDataKey({
      credentials: { encryption: { type: 'legacy', secret: new Uint8Array(32).fill(8) } },
      mode: 'e2ee', purpose: 'session', dataEncryptionKey: first.dataEncryptionKey,
    })).rejects.toMatchObject({ code: 'resource_encryption_material_unavailable' });
    await expect(openResourceDataKey({
      credentials: { encryption: null }, mode: 'e2ee', purpose: 'session', dataEncryptionKey: first.dataEncryptionKey,
    })).rejects.toMatchObject({ code: 'resource_encryption_material_unavailable' });
  });

  it('preserves the key owners’ refusals when projecting a thrown Action failure', async () => {
    const keyless = { token: 'plain', encryption: null };
    const owners = [
      ['resource_encryption_material_unavailable', () => openResourceDataKey({
        credentials: keyless, mode: 'e2ee', purpose: 'session', dataEncryptionKey: null,
      })],
      ['encryption_material_unavailable', () => requireAccountEncryptionCredentials(keyless)],
      ['machine_content_key_unavailable', () => resolvePublishedMachineEncryptionContext({
        credentials: keyless, machineId: 'offline-machine', publishedDataEncryptionKey: null, expectedAccountMode: 'e2ee',
      })],
      ['ACCOUNT_SETTINGS_ENCRYPTION_MATERIAL_UNAVAILABLE', () => requireAccountSettingsEncryptionCredentials(keyless)],
    ] as const;
    const failures = await Promise.allSettled(owners.map(async ([, use]) => use()));
    expect(failures.map(failure => {
      if (failure.status !== 'rejected') throw new Error('Expected the key owner to refuse');
      const projected = normalizeActionExecutorThrownError(failure.reason);
      if (projected.errorCode === 'resource_encryption_material_unavailable') {
        expect(projected.error).toMatch(/in your App/i);
      }
      return { code: projected.errorCode, keepsMessage: projected.error === failure.reason.message };
    })).toEqual(owners.map(([code]) => ({ code, keepsMessage: true })));
  });

  it('keeps explicit plain resources keyless and rejects mode/envelope disagreement', async () => {
    const keyless = { token: 'plain', encryption: null };
    const plain = { mode: 'plain', dataKey: null, dataEncryptionKey: null };
    await expect(createResourceDataKey({ suite: 'legacy', purpose: 'session', credentials: keyless, mode: 'plain' })).resolves.toEqual(plain);
    await expect(openResourceDataKey({ credentials: keyless, mode: 'plain', purpose: 'session', dataEncryptionKey: null }))
      .resolves.toEqual(plain);
    await expect(openResourceDataKey({ credentials, mode: 'plain', purpose: 'session', dataEncryptionKey: 'not-plain' }))
      .rejects.toMatchObject({ code: 'resource_encryption_material_unavailable' });
    await expect(openResourceDataKey({ credentials, mode: 'e2ee', purpose: 'session', dataEncryptionKey: null }))
      .rejects.toMatchObject({ code: 'resource_encryption_material_unavailable' });
  });

  it('rejects a stale owner binding before creating a resource envelope', async () => {
    await expect(createResourceDataKey({ suite: 'legacy', purpose: 'session', credentials, mode: 'e2ee',
      ...{ expectedContentPublicKeyFingerprint: 'a'.repeat(64) },
    })).rejects.toMatchObject({ code: 'resource_encryption_material_unavailable' });
  });
});
