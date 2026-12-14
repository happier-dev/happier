import { describe, expect, it } from 'vitest';
import { AutomationArmingGrantV1Schema } from '@happier-dev/protocol/automations/automationApiV3';

import { initEncrypt } from '@/modules/encrypt';
import type { Tx } from '@/storage/inTx';

import { prepareArmedWorkflowGrantInTx } from './automationArmingGrant';

describe('a Home without a storage sealing keyring', () => {
  it('refuses to hold any Workflow arm with its own cause, before it reads the database', async () => {
    await initEncrypt('test-only-legacy-key', undefined, {});
    const grant = AutomationArmingGrantV1Schema.parse({
      v: 1,
      homeId: 'srv_home',
      automationId: 'automation',
      templateVersion: 1,
      armingGrantId: '39a83d13-855f-48ae-be88-d67404f2f47d',
      issuerMode: 'hosted_escrow',
      resources: [],
      hostedDelivery: {
        dataViewId: 'view',
        dataViewRevision: 1,
        connectionId: 'connection',
        connectionRevision: 1,
        destinationDigest: 'a'.repeat(64),
      },
      hostedMaterial: { condition: { kind: 'fixture' } },
    });
    // The database boundary: any read fails the test, since the Home's own fact decides first.
    const tx = new Proxy(
      {},
      {
        get: () => {
          throw new Error('read the database');
        },
      },
    ) as Tx;
    await expect(
      prepareArmedWorkflowGrantInTx(tx, {
        accountId: 'account',
        automationId: 'automation',
        enabled: true,
        scopeSessionId: null,
        templateCiphertext: '',
        templateVersion: 1,
        cloudDataView: { dataViewId: 'view', revision: 1 },
        grant,
      }),
    ).rejects.toMatchObject({
      message: 'automation_hosted_escrow_not_supported',
      statusCode: 400,
    });
  });
});
