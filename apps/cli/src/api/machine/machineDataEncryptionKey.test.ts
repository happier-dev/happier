import { signRunnerMachineContentKeyBindingV1 } from '@happier-dev/protocol/ephemeralRunner/runnerStatements';
import { runnerActivationKeyFixture } from '../../../../../packages/protocol/src/ephemeralRunner/runnerActivationKey.testkit';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { describe, expect, it } from 'vitest';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { deriveAccountContentRootV2, deriveAccountXWingSeedV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { createXWingDraft11Recipient, loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { computeRunnerMachineContentKeyFingerprintV1, sealRunnerMachineContentKeyVerifierFactV1 } from '@happier-dev/protocol';
import { resolvePublishedMachineEncryptionContext } from './machineDataEncryptionKey';
import { createMachineContentCodec } from './machineStoredContent';
import { decodeBase64, encodeBase64 } from '../encryption';
import tweetnacl from 'tweetnacl';
import predecessor from './machineLegacyContent.predecessor.fixture.json';

describe('published Machine mode authority', async () => {
  it.each(predecessor.rows)('opens actual predecessor $credentialKind metadata and state', async fixture => {
    const secret = decodeBase64(fixture.accountSecret);
    const context = await resolvePublishedMachineEncryptionContext({
      credentials: { token: 'synthetic', encryption: fixture.credentialKind === 'legacy'
        ? { type: 'legacy', secret }
        : { type: 'dataKey', machineKey: secret, publicKey: decodeBase64(fixture.accountPublicKey!) } },
      machineId: fixture.machine.id, expectedAccountMode: 'e2ee',
      publishedDataEncryptionKey: fixture.machine.dataEncryptionKey,
    });
    const codec = createMachineContentCodec(context);
    expect(codec.decodeStored(fixture.machine.metadata)).toEqual(predecessor.openedMetadata);
    expect(codec.decodeStored(fixture.machine.daemonState)).toEqual(predecessor.openedDaemonState);
  });
  it.each(['predecessor', 'retained', 'current-only'] as const)('opens a Runner Machine with %s Account material', async accountMaterial => {
    const currentSecret = new Uint8Array(32).fill(19);
    const contentRoot = deriveAccountContentRootV2(currentSecret);
    const machineKey = new Uint8Array(32).fill(7);
    const dataKey = new Uint8Array(32).fill(23);
    const randomBytes = (size: number) => new Uint8Array(size).fill(27);
    const publicKey = tweetnacl.box.keyPair.fromSecretKey(machineKey).publicKey;
    const signer = runnerActivationKeyFixture(new Uint8Array(32).fill(31));
    const expectedRunnerMachineContentKeyBinding = { machineId: 'runner', creatorAccountId: 'creator', homeServerIdentityId: 'home' };
    const payload = {
      v: 1 as const, purpose: 'happier.ephemeral-runner.machine-content-key' as const,
      ...expectedRunnerMachineContentKeyBinding, installationId: 'installation',
      activationId: '11111111-1111-4111-8111-111111111111',
      machineContentKeyFingerprint: computeRunnerMachineContentKeyFingerprintV1(dataKey),
    };
    const currentOnly = accountMaterial === 'current-only';
    const runnerContentKeyBinding = {
      ...signRunnerMachineContentKeyBindingV1({ payload, activationSigningSecretKey: signer.secretKey }),
      creatorVerifierFactCiphertext: sealRunnerMachineContentKeyVerifierFactV1({
        payload: { v: 1, activationId: payload.activationId, machineId: payload.machineId,
          activationSigningPublicKey: encodeBase64(signer.publicKey, 'base64url') },
        material: currentOnly ? { type: 'contentRoot', contentRoot } : { type: 'dataKey', machineKey },
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: currentOnly ? 1 : null }),
        randomBytes,
      }),
    };
    const publishedDataEncryptionKey = encodeBase64(sealEncryptedDataKeyEnvelopeV1(currentOnly ? {
      suite: 'other', purpose: 'machine', kem: await loadXWingDraft11(),
      recipientPublicKey: (await createXWingDraft11Recipient(deriveAccountXWingSeedV1(contentRoot))).publicKey,
      dataKey, randomBytes,
    } : { suite: 'self', purpose: 'machine', contentRoot, dataKey, randomBytes }));
    await expect(resolvePublishedMachineEncryptionContext({
      machineId: payload.machineId, machineKind: 'ephemeral_session_runner',
      installationId: payload.installationId, expectedAccountMode: 'e2ee', publishedDataEncryptionKey, runnerContentKeyBinding,
      expectedRunnerMachineContentKeyBinding,
      credentials: { token: 'synthetic', encryption: accountMaterial === 'predecessor'
        ? { type: 'dataKey', machineKey, publicKey, contentRoot }
        : { type: 'legacy', secret: currentSecret, recoveryLocator: new Uint8Array(32).fill(37),
          ...(currentOnly ? {} : { legacyContentKey: machineKey }) } },
    })).resolves.toEqual({ encryptionMode: 'e2ee', encryptionVariant: 'dataKey', encryptionKey: dataKey });
  });

  it('opens the independently pinned SELF envelope using the Machine purpose and stored content root', async () => {
    const contentRoot = Buffer.from('d73e3d7f874f0386583e2f9f8b2c7e447ebe5a07c54d233fac32e68381ffb7da', 'hex');
    const envelope = Buffer.from(
      '01000102030405060708090a0b0c0d0e0f1011121314151617d1b30d40fd322c905d615304993c52d4712aa2049846a19521a4f2637d8f77f01fa13c41bbf9398d6861212bcd8f34bc',
      'hex',
    );
    const encryption = { type: 'dataKey' as const, publicKey: new Uint8Array(32), machineKey: new Uint8Array(32) };
    const input = {
      machineId: 'machine-self', expectedAccountMode: 'e2ee' as const,
      publishedDataEncryptionKey: envelope.toString('base64'),
    };
    await expect(resolvePublishedMachineEncryptionContext({
      ...input, credentials: { token: 't', encryption: { ...encryption, contentRoot } },
    })).resolves.toEqual({
      encryptionMode: 'e2ee', encryptionVariant: 'dataKey',
      encryptionKey: Uint8Array.from({ length: 32 }, (_, index) => index),
    });
    await expect(resolvePublishedMachineEncryptionContext({
      ...input, credentials: { token: 't', encryption },
    })).rejects.toThrow(expect.objectContaining({ code: 're_link_required' }));
  });

  it('opens OTHER for the admitted recipient and refuses the same key sealed for another purpose', async () => {
    const contentRoot = new Uint8Array(32).fill(42);
    const recipient = await createXWingDraft11Recipient(deriveAccountXWingSeedV1(contentRoot));
    const kem = await loadXWingDraft11();
    const dataKey = new Uint8Array(32).fill(76);
    const envelopeFor = (purpose: 'machine' | 'artifact') => Buffer.from(sealEncryptedDataKeyEnvelopeV1({
      suite: 'other', purpose, kem, recipientPublicKey: recipient.publicKey, dataKey,
      randomBytes: length => new Uint8Array(length).fill(102),
    })).toString('base64');
    const read = (publishedDataEncryptionKey: string) => resolvePublishedMachineEncryptionContext({
      machineId: 'machine-other', expectedAccountMode: 'e2ee', publishedDataEncryptionKey,
      credentials: { token: 't', encryption: { type: 'dataKey', publicKey: new Uint8Array(32),
        machineKey: new Uint8Array(32), contentRoot } },
    });
    await expect(read(envelopeFor('machine'))).resolves.toMatchObject({ encryptionKey: dataKey });
    await expect(read(envelopeFor('artifact'))).rejects.toMatchObject({ code: 'machine_content_key_unavailable' });
  });

  it('reads Plain under persisted Account mode when this computer keeps its keys only as history', async () => {
    await expect(resolvePublishedMachineEncryptionContext({
      credentials: { token: 't', encryption: { type: 'legacy', secret: new Uint8Array(32) }, accountE2eeCustody: 'historical' },
      machineId: 'plain', expectedAccountMode: 'plain', publishedDataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER,
    })).resolves.toEqual({ encryptionMode: 'plain' });
  });

  it('refuses a Home-reported Plain own Machine while this computer holds active Account keys', async () => {
    // Own rows carry the Account mode, so the row's plain passes the same admission as the Account reader.
    const token = `h.${Buffer.from(JSON.stringify({ sub: 'bob' })).toString('base64url')}.s`;
    const credentials = { token, encryption: { type: 'legacy' as const, secret: new Uint8Array(32) } };
    const own = { custodian: { accountId: 'bob', displayName: 'Bob' }, role: 'manage', resourceMode: 'plain', accessState: 'ready' };
    for (const access of [undefined, own]) {
      await expect(resolvePublishedMachineEncryptionContext({
        credentials, machineId: 'own', expectedAccountMode: 'plain', access, publishedDataEncryptionKey: null,
      })).rejects.toThrow(expect.objectContaining({ code: 'account_mode_downgrade_unverified' }));
    }
    // A foreign custodian's resource mode is that custodian's, not this Account's.
    await expect(resolvePublishedMachineEncryptionContext({
      credentials, machineId: 'shared', expectedAccountMode: 'e2ee', publishedDataEncryptionKey: null,
      access: { ...own, custodian: { accountId: 'alice', displayName: 'Alice' }, role: 'use' },
    })).resolves.toEqual({ encryptionMode: 'plain' });
  });

  it('refuses E2EE without material and refuses malformed-present envelopes without legacy fallback', async () => {
    for (const publishedDataEncryptionKey of [null, MACHINE_PLAIN_DATA_KEY_MARKER, 'malformed']) {
      await expect(resolvePublishedMachineEncryptionContext({
        credentials: { token: 't', encryption: null }, machineId: 'locked', expectedAccountMode: 'e2ee',
        publishedDataEncryptionKey,
      })).rejects.toThrow(expect.objectContaining({ code: 'machine_content_key_unavailable' }));
    }
    await expect(resolvePublishedMachineEncryptionContext({
      credentials: { token: 't', encryption: { type: 'legacy', secret: new Uint8Array(32) } },
      machineId: 'locked', expectedAccountMode: 'e2ee', publishedDataEncryptionKey: 'malformed',
    })).rejects.toThrow(expect.objectContaining({ code: 'machine_content_key_unavailable' }));
  });
});
