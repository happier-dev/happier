import { describe, expect, it } from 'vitest';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { deriveBoxPublicKeyFromSeed } from '@happier-dev/protocol/crypto/boxBundle';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveAccountXWingDraft11PublicKey, loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';

import { parseMachineBootstrapRows, resolveMachineProtectedActionMaterial, type ProtectedActionMaterial } from './machines.js';

describe('shared Machine protected Action material', () => {
  const actorMaterial = { type: 'dataKey' as const, machineKey: new Uint8Array(32).fill(17) };
  const machineKey = new Uint8Array(32).fill(23);
  const recipientEnvelope = encodeBase64(sealEncryptedDataKeyEnvelopeV1({
    purpose: 'machine',
    suite: 'legacy',
    dataKey: machineKey,
    recipientPublicKey: deriveBoxPublicKeyFromSeed(actorMaterial.machineKey),
    randomBytes: (length) => new Uint8Array(length).fill(31),
  }));

  function resolve(envelope: string | null, accessState = 'ready', material: ProtectedActionMaterial = actorMaterial) {
    return resolveMachineProtectedActionMaterial({
      rows: parseMachineBootstrapRows([{
        id: 'alice-machine', kind: 'persistent', active: true,
        revokedAt: null, replacedByMachineId: null, installationId: 'alice-installation',
        dataEncryptionKey: envelope,
        access: { custodian: { accountId: 'alice', displayName: 'Alice' },
          role: 'use', resourceMode: 'e2ee', accessState },
      }]),
      target: { kind: 'machine', machineId: 'alice-machine' },
      homeServerIdentityId: 'home', accountId: 'bob', accountE2eeCustody: 'active', accountMaterial: material,
    });
  }

  it('opens the exact target Machine key delivered to the actor', async () => {
    expect(await resolve(recipientEnvelope)).toEqual({ kind: 'machine', material: { type: 'dataKey', machineKey } });
  });

  it('opens the current Account recipient envelope published by a shared Machine', async () => {
    const contentRoot = new Uint8Array(32).fill(61);
    const envelope = encodeBase64(sealEncryptedDataKeyEnvelopeV1({
      purpose: 'machine',
      suite: 'other',
      dataKey: machineKey,
      recipientPublicKey: await deriveAccountXWingDraft11PublicKey(contentRoot),
      kem: await loadXWingDraft11(),
      randomBytes: length => new Uint8Array(length).fill(31),
    }));

    expect(await resolve(envelope, 'ready', { ...actorMaterial, contentRoot }))
      .toEqual({ kind: 'machine', material: { type: 'dataKey', machineKey } });
    expect(await resolve(envelope)).toEqual({ kind: 'unavailable' });
    expect(await resolve(envelope, 'ready', { ...actorMaterial, contentRoot: new Uint8Array(32).fill(7) }))
      .toEqual({ kind: 'unavailable' });
  });

  it.each([
    { caller: 'another person holding keys', accountId: 'bob', custody: 'active' as const, admitted: true },
    { caller: 'another person without keys', accountId: 'bob', custody: 'absent' as const, admitted: true },
    { caller: 'the owner without keys', accountId: 'alice', custody: 'absent' as const, admitted: true },
    { caller: 'the owner holding keys', accountId: 'alice', custody: 'active' as const, admitted: false },
  ])('admits a Machine the Home reports as Plain for $caller: $admitted', async ({ accountId, custody, admitted }) => {
    const rows = parseMachineBootstrapRows([{
      id: 'alice-machine', kind: 'persistent', active: true,
      revokedAt: null, replacedByMachineId: null, installationId: 'alice-installation',
      dataEncryptionKey: null,
      access: { custodian: { accountId: 'alice', displayName: 'Alice' },
        role: 'use', resourceMode: 'plain', accessState: 'ready' },
    }]);
    // No material is passed: at this first resolution the SDK has not fetched it yet.
    const resolution = resolveMachineProtectedActionMaterial({ rows,
      target: { kind: 'machine', machineId: 'alice-machine' },
      homeServerIdentityId: 'home', accountId, accountE2eeCustody: custody,
    });
    if (admitted) await expect(resolution).resolves.toEqual({ kind: 'plain' });
    else await expect(resolution).rejects.toMatchObject({ code: 'account_mode_downgrade_unverified' });
  });

  it('requests Account material only after selecting an E2EE resource', async () => {
    const rows = parseMachineBootstrapRows([{
      id: 'alice-machine', kind: 'persistent', active: true,
      revokedAt: null, replacedByMachineId: null, installationId: 'alice-installation',
      dataEncryptionKey: recipientEnvelope,
      access: { custodian: { accountId: 'alice', displayName: 'Alice' },
        role: 'use', resourceMode: 'e2ee', accessState: 'ready' },
    }]);
    expect(await resolveMachineProtectedActionMaterial({ rows,
      target: { kind: 'machine', machineId: 'alice-machine' }, homeServerIdentityId: 'home', accountId: 'bob', accountE2eeCustody: 'active',
    })).toEqual({ kind: 'needs_account_material' });
  });

  it('refuses a Plain resource projection carrying an encrypted envelope', async () => {
    const rows = parseMachineBootstrapRows([{
      id: 'alice-machine', kind: 'persistent', active: true,
      revokedAt: null, replacedByMachineId: null, installationId: 'alice-installation',
      dataEncryptionKey: recipientEnvelope,
      access: { custodian: { accountId: 'alice', displayName: 'Alice' },
        role: 'use', resourceMode: 'plain', accessState: 'ready' },
    }]);
    expect(await resolveMachineProtectedActionMaterial({ rows,
      target: { kind: 'machine', machineId: 'alice-machine' }, homeServerIdentityId: 'home', accountId: 'bob', accountE2eeCustody: 'active',
    })).toEqual({ kind: 'unavailable' });
  });

  it('never substitutes actor Account material for absent, stale or wrong-recipient shared material', async () => {
    expect(await resolve(null)).toEqual({ kind: 'unavailable' });
    expect(await resolve(recipientEnvelope, 'key_pending')).toEqual({ kind: 'unavailable' });
    const otherEnvelope = encodeBase64(sealEncryptedDataKeyEnvelopeV1({
      purpose: 'machine',
      suite: 'legacy',
      dataKey: machineKey,
      recipientPublicKey: deriveBoxPublicKeyFromSeed(new Uint8Array(32).fill(5)),
      randomBytes: (length) => new Uint8Array(length).fill(29),
    }));
    expect(await resolve(otherEnvelope)).toEqual({ kind: 'unavailable' });
  });
});
