import { describe, expect, it } from 'vitest';

import { BrokerSignInCompletedV1Schema } from './brokerOAuthV1.js';

describe('Broker sign-in completion V1', () => {
    it.each([
        {
            provider: 'WorkOS',
            identity: {
                issuer: 'https://api.workos.com', subject: 'profile_123', displayName: 'Ada',
                login: 'ada@example.test', email: 'ada@example.test',
                organizationId: 'org_123', connectionId: 'conn_123', idpId: null,
            },
        },
        {
            provider: 'GitHub',
            identity: { issuer: 'https://github.com', subject: '123', login: 'ada', displayName: 'Ada' },
        },
    ])('accepts a $provider identity with no group evidence', ({ identity }) => {
        const answer = { ok: true, membership: 'allowed', identity };
        expect(BrokerSignInCompletedV1Schema.parse(answer)).toStrictEqual(answer);
    });
});
