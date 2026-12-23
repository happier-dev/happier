import { hostname } from 'node:os';
import nacl from 'tweetnacl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { deriveAccountXWingSeedV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { xWingDraft11Kem } from '@happier-dev/protocol/crypto/xWingDraft11Kem';
import { createEncryptedOwnerMachine } from '@/daemon/testkit/encryptedOwnerMachineFixture';

afterEach(() => { vi.restoreAllMocks(); });

type OwnerMachine = Awaited<ReturnType<typeof createEncryptedOwnerMachine>>;
async function publishOtherKey(f: OwnerMachine, suite: 'legacy' | 'other') {
  const key = nacl.randomBytes(32);
  f.publishOtherKey(key, encodeBase64(suite === 'legacy'
    ? sealEncryptedDataKeyEnvelopeV1({ purpose: 'machine', suite, dataKey: key, recipientPublicKey: f.ownerContentPublicKey, randomBytes: nacl.randomBytes })
    : sealEncryptedDataKeyEnvelopeV1({ purpose: 'machine', suite, dataKey: key, kem: xWingDraft11Kem, randomBytes: nacl.randomBytes,
      recipientPublicKey: (await createXWingDraft11Recipient(deriveAccountXWingSeedV1(f.contentRoot))).publicKey })));
  return key;
}

describe.skipIf(process.platform === 'win32')('the Machine key this computer has on record', () => {
  it('serves its owner under the recorded key and changes nothing', async () => {
    const f = await createEncryptedOwnerMachine();
    await f.refresh();
    expect(await f.shell(f.machineKey, 'owner')).toBe('ran');
    expect(f.keyChanges).toEqual([]);
  });

  it('serves the owner of an older Machine without a key envelope', async () => {
    const f = await createEncryptedOwnerMachine({ wrapperless: true });
    await f.refresh();
    expect(await f.shell(f.machineKey, 'owner', 'legacy')).toBe('ran');
    expect(f.keyChanges).toEqual([]);
  });

  it.each(['legacy', 'other'] as const)('replaces another key on the row once and works under its own (%s)', async suite => {
    const f = await createEncryptedOwnerMachine();
    const other = await publishOtherKey(f, suite);
    await f.refresh();
    expect(await f.shell(other, 'owner')).toBe('refused');
    expect(f.keyChanges).toHaveLength(1);
    expect(await f.shell(await f.readCurrentKey(), 'owner')).toBe('ran');
  });

  it('keeps serving its owner after another of the owner\'s devices changed the key', async () => {
    const f = await createEncryptedOwnerMachine({ wrapperless: true });
    await f.changeKeyOnOwnerDevice();
    await f.refresh();
    expect(f.keyChanges).toHaveLength(2);
    expect(await f.shell(await f.readCurrentKey(), 'owner')).toBe('ran');
    await f.refresh();
    expect(f.keyChanges).toHaveLength(2);
  });

  it('starts closed, with its own refusal, when the recorded key differs and cannot be replaced', async () => {
    const f = await createEncryptedOwnerMachine({ recordedKey: nacl.randomBytes(32) });
    expect(await f.shell(f.machineKey, 'owner')).toBe('refused');
    expect(await f.callOwner()).toMatchObject({ errorCode: 'machine_key_unconfirmed' });
  });

  it('takes no unencrypted calls when its row names another owner and plain content', async () => {
    const f = await createEncryptedOwnerMachine();
    expect(await f.plainShell()).toBe('refused');
    f.publishPlainRow('other-owner');
    await f.refresh();
    expect(await f.plainShell()).toBe('refused');
  });

  it('takes no unencrypted calls when its row is plain and names nobody', async () => {
    const f = await createEncryptedOwnerMachine();
    f.publishPlainRow('without-access');
    await f.refresh();
    expect(await f.plainShell()).toBe('refused');
    expect(await f.shell(f.machineKey, 'owner')).toBe('refused');
  });

  it('takes no unencrypted calls over its connected socket when its row names another owner', async () => {
    const f = await createEncryptedOwnerMachine();
    const connected = await f.connect();
    expect((await connected.plainShell()).shell).toBe('refused');
    f.publishPlainRow('other-owner');
    await connected.announceRow();
    const { shell, answer } = await connected.plainShell();
    expect(shell, JSON.stringify({ answer, requests: f.homeRequests })).toBe('refused');
    expect(answer).toMatchObject({ errorCode: 'machine_key_unconfirmed' });
  }, 60_000);

  it('closes remote calls instead of replacing again when the row changes after a replacement', async () => {
    const f = await createEncryptedOwnerMachine();
    await publishOtherKey(f, 'other');
    await f.refresh();
    const replaced = await f.readCurrentKey();
    const again = await publishOtherKey(f, 'other');
    await f.refresh();
    await f.refresh();
    expect(f.keyChanges).toHaveLength(1);
    expect(await f.shell(again, 'owner')).toBe('refused');
    expect(await f.shell(replaced, 'owner')).toBe('refused');
    expect(await f.callOwner()).toMatchObject({ errorCode: 'machine_key_unconfirmed', effectAttempted: false,
      error: expect.stringContaining(hostname()) });
  });
});
