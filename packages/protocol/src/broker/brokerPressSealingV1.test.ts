import { describe, expect, it } from 'vitest';

import { DEPLOYMENT_BINDINGS_SET_ACTION_ID_V1, DEPLOYMENT_OBSERVATION_GET_ACTION_ID_V1 } from '../deployments/deploymentActionIdsV1.js';
import { brokerCanonicalBytesV1 } from './brokerEntryV1.js';
import { BrokerJobV1Schema, createBrokerPressSealContextV1, createBrokerPressSigningInputV1, type BrokerPressV1 } from './brokerJobV1.js';

const request = {
    v: 1,
    brokerId: 'broker',
    homeId: 'home',
    requester: { accountId: 'account', sessionId: null },
    operationId: 'b6f2c51a-1742-4cce-beca-a1ede4ad5f25',
    actionId: DEPLOYMENT_BINDINGS_SET_ACTION_ID_V1,
    issuedAt: 1000,
    expiresAt: 2000,
    entries: [{ entryDigest: 'A'.repeat(43) }],
    inputDigest: 'A'.repeat(42) + 'Q',
} satisfies BrokerPressV1;
const sealedInput = { keyId: 'fixture', ciphertext: 'Zml4dHVyZQ' };

describe('Broker owner press operands', () => {
    it('authenticates the ciphertext and wrapping key while retaining legacy signature bytes', () => {
        const unsealed = createBrokerPressSigningInputV1(request);
        expect(unsealed).toEqual(brokerCanonicalBytesV1({ domain: 'happier:broker:press:v1', request }));
        const signed = createBrokerPressSigningInputV1(request, sealedInput);
        expect(signed).not.toEqual(unsealed);
        expect(signed).not.toEqual(createBrokerPressSigningInputV1(request, { ...sealedInput, ciphertext: 'YW5vdGhlcg' }));
        expect(signed).not.toEqual(createBrokerPressSigningInputV1(request, { ...sealedInput, keyId: 'other' }));
    });

    it('binds ciphertext to the input digest, exact press, and installed wrapping key', () => {
        const context = createBrokerPressSealContextV1(request, sealedInput.keyId);
        expect(context).not.toEqual(createBrokerPressSealContextV1({ ...request, inputDigest: 'A'.repeat(42) + 'g' }, sealedInput.keyId));
        expect(context).not.toEqual(createBrokerPressSealContextV1({
            ...request, operationId: '18a49a87-8415-4259-a39d-04b4ea796ac5',
        }, sealedInput.keyId));
        expect(context).not.toEqual(createBrokerPressSealContextV1(request, 'other'));
    });

    it('reserves sealed owner operands for the deployment bindings action', () => {
        const job = { press: { request, signature: 'c2ln' }, input: {}, sealedInput };
        expect(BrokerJobV1Schema.safeParse(job).success).toBe(true);
        expect(BrokerJobV1Schema.safeParse({
            ...job, press: { ...job.press, request: { ...request, actionId: DEPLOYMENT_OBSERVATION_GET_ACTION_ID_V1 } },
        }).success).toBe(false);
    });
});
