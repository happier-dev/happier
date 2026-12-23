import { describe, expect, it } from 'vitest';
import tweetnacl from 'tweetnacl';

import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveAccountMachineKeyFromRecoverySecret } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { sealPrivateLabelV1 } from '@happier-dev/protocol/crypto/privateLabelV1';
import { computeContentPublicKeyFingerprint } from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';
import { MachinePoolListOutputV1Schema } from '@happier-dev/protocol/machines/pools/v1';
import { readMachineReferenceCensusV1 } from '@happier-dev/protocol/machines/machineReferenceCensusV1';
import { resolveVerifiedResourceRecipientV1, sealAccountRecipientDataKey } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';

import { withCliReadRecoveryHistory } from '@/api/client/accountKvJsonTransport';

import type { StoredCredentials } from '@/persistence';
import { createTwiceReplacedRecoveryAccount, startReplacedRecoveryHome } from '@/testkit/auth/rotatedRecoveryAccount';
import { openCliMachineReferencePoolList } from './machineReferences';

const credentials = { token: 'interactive', encryption: null } satisfies StoredCredentials;
const pool = {
  pool: {
    id: '12345678-1234-4234-8234-123456789abc',
    name: { kind: 'available' as const, label: { content: { t: 'plain' as const, v: 'Private builders' }, recipientEnvelope: null } },
    description: null,
    revision: 1,
    createdAt: 1,
    updatedAt: 1,
    members: [{ machineId: 'machine-1', priorityTier: 0, enabled: true, state: 'connected' as const }],
  },
  availability: { state: 'known' as const, connectedCount: 1, enabledCount: 1 },
};

describe('CLI managed Machine reference Pool labels', () => {
  it('opens the complete raw Pool list before the reference census can consume a name', async () => {
    const raw = MachinePoolListOutputV1Schema.parse({ pools: [pool] });
    expect(await openCliMachineReferencePoolList({ raw, credentials, accountContentEncryptionMode: 'plain' })).toMatchObject({
      pools: [{ pool: { name: 'Private builders' } }],
    });
  });

  it('withholds the Pool source when its display label cannot be opened', async () => {
    const raw = MachinePoolListOutputV1Schema.parse({ pools: [{
      ...pool,
      pool: { ...pool.pool, name: { kind: 'unavailable' } },
    }] });
    expect(await openCliMachineReferencePoolList({ raw, credentials, accountContentEncryptionMode: 'plain' })).toBeNull();
  });

  it('uses the captured Account policy for private Pools without applying it to Team Pool labels', async () => {
    const privatePool = MachinePoolListOutputV1Schema.parse({ pools: [pool] });
    expect(await openCliMachineReferencePoolList({
      raw: privatePool,
      credentials,
      accountContentEncryptionMode: 'e2ee',
    })).toBeNull();

    const teamPool = MachinePoolListOutputV1Schema.parse({ pools: [{
      ...pool,
      pool: { ...pool.pool, audience: { kind: 'team', teamId: 'team-1' } },
    }] });
    expect(await openCliMachineReferencePoolList({
      raw: teamPool,
      credentials,
      accountContentEncryptionMode: 'e2ee',
    })).toMatchObject({ pools: [{ pool: { name: 'Private builders' } }] });
  });

  it('opens an E2EE Pool name with the stored Account material before census', async () => {
    const recoverySecret = new Uint8Array(32).fill(17);
    const accountKey = deriveAccountMachineKeyFromRecoverySecret(recoverySecret);
    const recipientPublicKey = tweetnacl.box.keyPair.fromSecretKey(accountKey).publicKey;
    const dataKey = new Uint8Array(32).fill(23);
    try {
      const envelope = sealEncryptedDataKeyEnvelopeV1({
        purpose: 'machine',
        suite: 'legacy',
        dataKey,
        recipientPublicKey,
        randomBytes: (length) => new Uint8Array(length).fill(29),
      });
      const stored = sealPrivateLabelV1({
        mode: 'e2ee',
        binding: { entity: 'machine_pool', field: 'name', id: pool.pool.id },
        value: 'Encrypted builders',
        dataKey,
        recipients: [{
          accountId: 'account-1',
          envelope: {
            encryptedDataKey: encodeBase64(envelope, 'base64'),
            recipientContentPublicKeyFingerprint: computeContentPublicKeyFingerprint(recipientPublicKey),
          },
        }],
        randomBytes: (length) => new Uint8Array(length).fill(31),
      });
      const raw = MachinePoolListOutputV1Schema.parse({ pools: [{
        ...pool,
        pool: {
          ...pool.pool,
          name: {
            kind: 'available',
            label: { content: stored.content, recipientEnvelope: stored.recipients[0]!.envelope },
          },
        },
      }] });

      expect(await openCliMachineReferencePoolList({
        raw,
        credentials: { token: 'interactive', encryption: { type: 'legacy', secret: recoverySecret } },
        accountContentEncryptionMode: 'e2ee',
      })).toMatchObject({ pools: [{ pool: { name: 'Encrypted builders' } }] });
    } finally {
      dataKey.fill(0);
      accountKey.fill(0);
    }
  });

  it('shows a Team Pool name sealed before the member replaced their recovery key twice', async () => {
    const homeId = 'srv_team_pool_recovery';
    const accountId = 'team-pool-member';
    const account = await createTwiceReplacedRecoveryAccount({ homeId, accountId });
    const recipient = await resolveVerifiedResourceRecipientV1({ ...account.originalCurrentness, homeId, accountId });
    if (!recipient) throw new Error('Expected the signed predecessor recipient');
    const dataKey = tweetnacl.randomBytes(32);
    const envelope = await sealAccountRecipientDataKey({
      recipient: { kind: 'other', recipient }, purpose: 'private-label', dataKey, randomBytes: tweetnacl.randomBytes,
    });
    const label = sealPrivateLabelV1({
      mode: 'e2ee',
      binding: { entity: 'machine_pool', field: 'name', id: pool.pool.id },
      value: 'Shared builders',
      dataKey,
      recipients: [{ accountId, envelope: {
        encryptedDataKey: envelope.encryptedDataKey,
        recipientContentPublicKeyFingerprint: envelope.recipientContentPublicKeyFingerprint,
      } }],
      randomBytes: tweetnacl.randomBytes,
    });
    dataKey.fill(0);
    const raw = MachinePoolListOutputV1Schema.parse({ pools: [{
      ...pool,
      pool: {
        ...pool.pool,
        audience: { kind: 'team', teamId: 'team-1' },
        name: { kind: 'available', label: { content: label.content, recipientEnvelope: label.recipients[0]!.envelope } },
      },
    }] });
    const token = `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.sig`;
    const credentials = { token, encryption: { type: 'rotatedContent', contentRoot: account.contentRoot,
      recoveryLocator: account.locator } } as const satisfies StoredCredentials;
    const home = await startReplacedRecoveryHome({ homeId, accountId, account });
    try {
      await expect(withCliReadRecoveryHistory({
        credentials, serverBaseUrl: home.origin, admittedCurrentness: account.currentness,
      }, history => openCliMachineReferencePoolList({
        raw, credentials, accountContentEncryptionMode: 'e2ee', history,
      }))).resolves.toMatchObject({ pools: [{ pool: { name: 'Shared builders' } }] });
    } finally {
      await home.close();
    }
  });

  it('lets the real reference census display only an opened Pool name', async () => {
    const raw = MachinePoolListOutputV1Schema.parse({ pools: [pool] });
    const census = async (readPools: () => Promise<ReturnType<typeof openCliMachineReferencePoolList>>) =>
      await readMachineReferenceCensusV1({ homeId: 'home', machineId: 'machine-1' }, {
        artifacts: { list: async () => ({ coverage: 'complete' as const, items: [] }), read: async () => null, readMany: async () => [] },
        readSettings: async () => { throw new Error('profiles_not_needed'); },
        readPools: async () => {
          const opened = await readPools();
          if (!opened) throw new Error('machine_pool_private_label_unavailable');
          return opened;
        },
        readAssignments: async () => ({ automations: [], nextCursor: null }),
      });

    await expect(census(async () => openCliMachineReferencePoolList({
      raw,
      credentials,
      accountContentEncryptionMode: 'plain',
    }))).resolves.toMatchObject({
      references: [{ kind: 'machine_pool', id: pool.pool.id, name: 'Private builders' }],
      unavailable: expect.not.arrayContaining(['pools']),
    });
    const unavailable = MachinePoolListOutputV1Schema.parse({ pools: [{
      ...pool,
      pool: { ...pool.pool, name: { kind: 'unavailable' } },
    }] });
    await expect(census(async () => openCliMachineReferencePoolList({
      raw: unavailable,
      credentials,
      accountContentEncryptionMode: 'plain',
    }))).resolves.toMatchObject({
      references: [],
      unavailable: expect.arrayContaining(['pools']),
    });
  });
});
