import { describe, expect, it, vi } from 'vitest';

import type { RpcHandlerRegistrar } from '../rpc/types';

const extendSleepInhibition = vi.hoisted(() => vi.fn(() => ({
    v: 1 as const,
    active: true,
    provider: 'windows_execution_state' as const,
    startedAtMs: 1,
    expiresAtMs: 3_600_001,
})));

vi.mock('@/integrations/sleepInhibition', () => ({ extendSleepInhibition }));

describe('machine sleep-inhibition RPC', () => {
    it('extends keep-awake with a bounded minutes request', async () => {
        const { registerMachineSleepInhibitionRpcHandlers } = await import('./rpcHandlers.sleepInhibition');
        const handlers = new Map<string, (raw: unknown) => Promise<unknown>>();
        const registrar: RpcHandlerRegistrar = {
            registerHandler: ((method: string, handler: (raw: unknown) => Promise<unknown>) => {
                handlers.set(method, handler);
            }) as RpcHandlerRegistrar['registerHandler'],
        };

        registerMachineSleepInhibitionRpcHandlers({ rpcHandlerManager: registrar });
        const handler = handlers.get('daemon.sleepInhibition.extend');
        expect(handler).toBeDefined();

        await expect(handler!({ minutes: 120 })).resolves.toEqual({
            sleepInhibition: {
                v: 1,
                active: true,
                provider: 'windows_execution_state',
                startedAtMs: 1,
                expiresAtMs: 3_600_001,
            },
        });
        expect(extendSleepInhibition).toHaveBeenCalledWith(120);
        await expect(handler!({ minutes: 0 })).rejects.toThrow();
        await expect(handler!({ minutes: 721 })).rejects.toThrow();
    });
});
