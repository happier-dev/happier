import { expect, it } from 'vitest';

import { RPC_INTERNAL_METHOD_FAMILIES } from '@happier-dev/protocol/rpc/methodDescriptors';
import { resolveMachineRpcGovernance } from '@happier-dev/protocol/machines/peer/mediation/rpc/governanceV1';
import { INTERNAL_ONLY_RPC_METHODS } from './_internalAllowlist';

it('includes every declared internal RPC method in Action coverage and internal governance', () => {
    const coveredMethods = new Set(INTERNAL_ONLY_RPC_METHODS.map(row => row.method));
    for (const family of Object.values(RPC_INTERNAL_METHOD_FAMILIES)) {
        for (const method of family) {
            expect(coveredMethods.has(method), method).toBe(true);
            expect(resolveMachineRpcGovernance(method).rpcClassification, method).toBe('internal_only');
        }
    }
});
