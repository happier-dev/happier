import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';

import { createXWingDraft11Recipient } from './xWingDraft11.js';

describe('private broker credential custody', () => {
    it('opens only with the matching private key and authenticated enrollment binding', async () => {
        const { openPrivateBrokerCredentialV1, sealPrivateBrokerCredentialV1 } = await import('./xWingBoxV1.js');
        const { publicKey, secretKey: privateKey } = await createXWingDraft11Recipient(randomBytes(32));
        const binding = {
            brokerId: 'private-broker', homeId: 'home', accountId: 'account-a',
            tenantId: 'tenant', projectId: 'project', resourceId: 'credential', resourceRevision: 1,
        };
        const keyId = 'broker-key-v1';
        const envelope = await sealPrivateBrokerCredentialV1(
            { keyId, publicKey }, binding, 'synthetic-provider-token', randomBytes,
        );

        expect(await openPrivateBrokerCredentialV1({ keyId, publicKey, privateKey }, binding, envelope)).toBe('synthetic-provider-token');
        expect(await openPrivateBrokerCredentialV1({ keyId, publicKey, privateKey: publicKey }, binding, envelope)).toBeNull();
        expect(await openPrivateBrokerCredentialV1({ keyId, publicKey, privateKey }, { ...binding, resourceRevision: 2 }, envelope)).toBeNull();
        expect(await openPrivateBrokerCredentialV1({ keyId, publicKey, privateKey }, { ...binding, accountId: 'account-b' }, envelope)).toBeNull();
    });
});
