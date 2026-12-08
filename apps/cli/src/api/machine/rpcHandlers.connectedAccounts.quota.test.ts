import { describe, expect, it, vi } from 'vitest';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';

import type { RpcHandler, RpcHandlerContext } from '../rpc/types';
import { registerMachineConnectedAccountRpcHandlers } from './rpcHandlers.connectedAccounts';

describe('shared quota over Machine RPC', () => {
    it('refuses Plain Home RPC before opening quota and serves an admitted confidential request', async () => {
        const windows = [{ meterId: 'rolling', label: 'Rolling quota', windowDurationMs: 300_000, remainingPct: 43.271, resetsAt: null }];
        const read = vi.fn(async () => ({ ok: true as const, windows }));
        const handlers = new Map<string, RpcHandler>();
        const registration = {
            machineId: 'recipient-machine', getRuntime: () => null,
            getTeamCredentialQuotaRead: () => read,
            rpcHandlerManager: { registerHandler: (method: string, handler: RpcHandler) => { handlers.set(method, handler); } },
        };
        registerMachineConnectedAccountRpcHandlers(registration);
        const handler = handlers.get(RPC_METHODS.DAEMON_TEAM_CREDENTIAL_QUOTA_READ);
        expect(handler).toBeDefined();
        if (!handler) throw new Error('recipient quota read is not registered');
        const context = {
            signal: new AbortController().signal,
            machineAdmission: {
                actorAccountId: 'recipient', custodianAccountId: 'recipient', machineId: 'recipient-machine',
                installationId: 'recipient-installation', role: 'manage', encryptionMode: 'plain',
            },
        } satisfies RpcHandlerContext;
        await expect(handler({ resourceId: 'share' }, { ...context, contentMode: 'plain' })).resolves.toEqual({
            ok: false, reasonCode: 'quota_unavailable', reason: 'confidential_path_unavailable',
        });
        await expect(handler({ resourceId: 'share' }, {
            ...context, contentMode: 'e2ee', machineAdmission: { ...context.machineAdmission, actorAccountId: 'other-person' },
        })).resolves.toEqual({ ok: false, reasonCode: 'access_removed' });
        expect(read).not.toHaveBeenCalled();
        await expect(handler({ resourceId: 'share' }, { ...context, contentMode: 'plain', verifiedLocalPeer: true }))
            .resolves.toEqual({ ok: true, windows });
        await expect(handler({ resourceId: 'share' }, { ...context, contentMode: 'e2ee' })).resolves.toEqual({ ok: true, windows });
        await expect(handler({ resourceId: 'share', sessionId: 'recipient-session' }, { ...context, contentMode: 'e2ee' }))
            .resolves.toEqual({ ok: true, windows });
        expect(read).toHaveBeenLastCalledWith({
            resourceId: 'share', sessionId: 'recipient-session', signal: context.signal,
        });
    });
});
