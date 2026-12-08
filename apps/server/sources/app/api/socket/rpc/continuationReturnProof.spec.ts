import { afterEach, describe, expect, it, vi } from 'vitest';

import { signSocketRpcContinuationReturn, verifySocketRpcContinuationReturn } from './continuationReturnProof';

const address = {
    returnTo: { socketId: 'caller', requestId: 'caller-request' },
    targetSocketId: 'target',
    targetRequestId: 'target-request',
};
const oldKey = { id: 'previous', secret: 'previous-auth-fixture-secret' };
const newKey = { id: 'current', secret: 'current-auth-fixture-secret' };

describe('continuation return proof signer rotation', () => {
    afterEach(() => vi.unstubAllEnvs());

    it('keeps in-flight legacy and previous-key replies valid through rotation', () => {
        vi.stubEnv('HANDY_MASTER_SECRET', 'legacy-continuation-fixture-secret');
        vi.stubEnv('HAPPIER_SERVER_AUTH_KEYRING', undefined);
        const legacy = signSocketRpcContinuationReturn(address);

        vi.stubEnv('HAPPIER_SERVER_AUTH_KEYRING', JSON.stringify({ active: oldKey }));
        const previous = signSocketRpcContinuationReturn(address);
        expect(previous.proof).not.toBe(legacy.proof);

        vi.stubEnv('HAPPIER_SERVER_AUTH_KEYRING', JSON.stringify({ active: newKey, previous: [oldKey] }));
        expect(verifySocketRpcContinuationReturn({ ...address, returnTo: legacy })).toBe(true);
        expect(verifySocketRpcContinuationReturn({ ...address, returnTo: previous })).toBe(true);
        expect(verifySocketRpcContinuationReturn({ ...address, returnTo: previous, targetSocketId: 'other' })).toBe(false);

        vi.stubEnv('HAPPIER_SERVER_AUTH_KEYRING', JSON.stringify({ active: newKey }));
        expect(verifySocketRpcContinuationReturn({ ...address, returnTo: previous })).toBe(false);
    });
});
