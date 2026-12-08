import { describe, expect, it } from 'vitest';

import type { Machine } from '@/api/types';
import type { RpcHandlerRegistrar } from '@/api/rpc/types';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';

import { ApiMachineClient } from './apiMachine';

function createMachine(): Machine {
    return {
        id: 'machine_proof_1',
        encryptionKey: new Uint8Array(32).fill(7),
        encryptionVariant: 'legacy',
        metadata: null,
        metadataVersion: 0,
        daemonState: null,
        daemonStateVersion: 0,
    };
}

describe('Finding #6 security-boundary proof: custodian direct peer mediation RPC', () => {
    it('still refuses foreign, unverified, aborted, and missing-installation peers without Home admission verification', async () => {
        const client = new ApiMachineClient('token', createMachine());
        let handlerCalls = 0;
        let verifications = 0;
        const handlerManager = (client as unknown as Readonly<{
            rpcHandlerManager: RpcHandlerRegistrar;
        }>).rpcHandlerManager;
        handlerManager.registerHandler('p03.direct.proof', async () => {
            handlerCalls += 1;
            return { ok: true };
        });

        let installationId: string | null = 'installation_1';
        Object.assign(client as unknown as Record<string, unknown>, {
            machineRpcAdmissionBoundary: {
                machineId: 'machine_proof_1',
                resolveCustodianAccountId: async () => 'custodian_account',
                resolveInstallationId: () => installationId,
                verifyMachineAdmission: async () => {
                    verifications += 1;
                    return {
                        kind: 'admitted' as const,
                        actorAccountId: 'custodian_account',
                        custodianAccountId: 'custodian_account',
                        machineId: 'machine_proof_1',
                        installationId: 'installation_1',
                        role: 'manage' as const,
                        encryptionMode: 'e2ee' as const,
                    };
                },
            },
        });

        try {
            const peerInvoker = client.getPeerMediationMachineRpcHandlerManager();

            // 1. Foreign peer account is refused before handler or Home verify.
            await expect(peerInvoker.invokeLocal('p03.direct.proof', {}, {
                verifiedPeerAccountId: 'foreign_account',
            })).resolves.toMatchObject({ errorCode: RPC_ERROR_CODES.FORBIDDEN });
            expect(handlerCalls).toBe(0);
            expect(verifications).toBe(0);

            // 2. Unverified peer (missing verifiedPeerAccountId) is refused.
            await expect(peerInvoker.invokeLocal('p03.direct.proof', {})).resolves.toMatchObject({
                errorCode: RPC_ERROR_CODES.FORBIDDEN,
            });
            expect(handlerCalls).toBe(0);

            // 3. Aborted signal is refused even for custodian.
            const aborted = new AbortController();
            aborted.abort();
            await expect(peerInvoker.invokeLocal('p03.direct.proof', {}, {
                verifiedPeerAccountId: 'custodian_account',
                signal: aborted.signal,
            })).resolves.toMatchObject({ errorCode: RPC_ERROR_CODES.FORBIDDEN });
            expect(handlerCalls).toBe(0);

            // 4. Missing installationId is refused even for custodian.
            installationId = null;
            await expect(peerInvoker.invokeLocal('p03.direct.proof', {}, {
                verifiedPeerAccountId: 'custodian_account',
            })).resolves.toMatchObject({ errorCode: RPC_ERROR_CODES.FORBIDDEN });
            expect(handlerCalls).toBe(0);

            // 5. Valid custodian peer succeeds with 0 Home admission verify RTTs.
            installationId = 'installation_1';
            await expect(peerInvoker.invokeLocal('p03.direct.proof', {}, {
                verifiedPeerAccountId: 'custodian_account',
            })).resolves.toEqual({ ok: true });
            expect(handlerCalls).toBe(1);
            expect(verifications).toBe(0);
        } finally {
            await client.shutdown();
        }
    });
});
