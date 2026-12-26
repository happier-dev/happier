import { describe, expect, it } from 'vitest';

import type { Machine } from '@/api/types';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';

import { ApiMachineClient } from './apiMachine';

function createMachine(): Machine {
    return {
        id: 'machine_1',
        encryptionKey: new Uint8Array(32).fill(7),
        encryptionVariant: 'legacy',
        metadata: null,
        metadataVersion: 0,
        daemonState: null,
        daemonStateVersion: 0,
    };
}

describe('ApiMachineClient peer mediation RPC invoker', () => {
    it('registers installation access-loss custody without giving peer callers registration authority', async () => {
        const client = new ApiMachineClient('token', createMachine());
        try {
            client.registerMachineAccessLossReceiver({
                serverId: 'home',
                resolveInstallationId: () => 'installation_1',
            });
            const peerInvoker = client.getPeerMediationMachineRpcHandlerManager();
            expect('registerHandler' in peerInvoker).toBe(false);
            await expect(peerInvoker.invokeLocal(RPC_METHODS.DAEMON_MACHINE_ACCESS_LOSS, {
                v: 1, subjectAccountId: 'requester',
            })).resolves.toMatchObject({ errorCode: RPC_ERROR_CODES.FORBIDDEN });
        } finally {
            await client.shutdown();
        }
    });
});
