import { afterEach, expect, it, vi } from 'vitest';
import { MACHINE_RPC_TIMEOUT_ERROR_CODE, RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';

import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { flushHookEffects } from '@/dev/testkit/hooks/flushHookEffects';
import { renderHook } from '@/dev/testkit/hooks/renderHook';
import { captureBrowserPagePictureViaMachineRpc } from '@/sync/domains/browser/control/machineRpc';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

import { useDeploymentPagePictures } from './useDeploymentPagePictures';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', () => ({ machineRpcWithServerScope: rpc }));
afterEach(async () => { await standardCleanup(); rpc.mockReset(); });

const lifetime: ServerAccountScopeLifetime = {
    scope: { serverId: 'home', accountId: 'account' },
    isCurrent: () => true,
    onRetire: () => ({ dispose() {} }),
};
const first = 'https://example.test/first';
const second = 'https://example.test/second';
const third = 'https://example.test/third';
const fourth = 'https://example.test/fourth';
const hidden = 'https://example.test/hidden';

it('requests visible pictures serially, keeps successful pictures in memory and aborts on leaving', async () => {
    const outstanding: Array<{ address: string; signal: AbortSignal; finish(result: unknown): void }> = [];
    rpc.mockImplementation(({ payload, signal }) => new Promise(resolve => {
        outstanding.push({ address: payload.url, signal, finish: resolve });
    }));
    const hook = await renderHook(
        ({ machineId, addresses }) => useDeploymentPagePictures(lifetime, machineId, addresses),
        { initialProps: { machineId: null as string | null, addresses: [hidden] } },
    );
    try {
        await flushHookEffects();
        expect(outstanding).toEqual([]);
        expect(hook.getCurrent().size).toBe(0);
        const addresses = [first, second, first, third, fourth];
        await hook.rerender({ machineId: 'machine', addresses });
        await flushHookEffects();
        expect(outstanding.map(call => call.address)).toEqual([first]);
        outstanding[0]!.finish({ ok: true, pngBase64: 'iVBORw0KGgo=', title: 'First' });
        await flushHookEffects();
        expect(hook.getCurrent().get(first)).toEqual({ uri: 'data:image/png;base64,iVBORw0KGgo=', title: 'First' });
        expect(outstanding.map(call => call.address)).toEqual([first, second]);
        outstanding[1]!.finish({ ok: false, errorCode: 'cdp_request_timeout' });
        await flushHookEffects();
        expect(hook.getCurrent().get(second)).toBeNull();
        expect(outstanding.map(call => call.address)).toEqual([first, second, third]);
        await hook.rerender({ machineId: 'machine', addresses: [third, fourth] });
        await flushHookEffects();
        expect(hook.getCurrent().has(first)).toBe(false);
        expect(outstanding[2]?.signal.aborted).toBe(false);
        await hook.rerender({ machineId: 'machine', addresses: [first, third, fourth] });
        await flushHookEffects();
        expect(hook.getCurrent().get(first)).toEqual({ uri: 'data:image/png;base64,iVBORw0KGgo=', title: 'First' });
    } finally { await hook.unmount(); }
    expect(outstanding[2]?.signal.aborted).toBe(true);
    outstanding[2]?.finish({ ok: false, errorCode: 'cancelled' });
    await flushHookEffects();
    expect(outstanding.map(call => call.address)).toEqual([first, second, third]);
});

it('preserves the typed timeout and Machine refusal without returning transport messages', async () => {
    rpc.mockRejectedValueOnce(Object.assign(new Error('Machine request timed out'), { code: MACHINE_RPC_TIMEOUT_ERROR_CODE }));
    rpc.mockResolvedValueOnce({ errorCode: RPC_ERROR_CODES.FORBIDDEN, error: 'Machine admission rejected' });
    const input = { ...lifetime.scope, machineId: 'machine', url: first, signal: new AbortController().signal };
    await expect(captureBrowserPagePictureViaMachineRpc(input)).resolves.toEqual({ ok: false, errorCode: MACHINE_RPC_TIMEOUT_ERROR_CODE });
    await expect(captureBrowserPagePictureViaMachineRpc(input)).resolves.toEqual({ ok: false, errorCode: RPC_ERROR_CODES.FORBIDDEN });
});
