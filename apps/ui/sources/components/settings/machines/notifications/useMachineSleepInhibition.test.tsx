import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

import { flushHookEffects, renderHook } from '@/dev/testkit';

import type { MachineSleepInhibitionStatusV1 } from '@happier-dev/protocol';

import { useMachineSleepInhibition } from './useMachineSleepInhibition';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const boundary = vi.hoisted(() => ({
    extend: vi.fn<(machineId: string, minutes: number, options?: unknown) => Promise<MachineSleepInhibitionStatusV1>>(),
    alert: vi.fn<(...args: unknown[]) => void>(),
}));

vi.mock('@/sync/ops', () => ({
    machineExtendSleepInhibition: boundary.extend,
}));
vi.mock('@/modal', () => ({
    Modal: { alert: boundary.alert },
}));
vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock();
});

function status(overrides: Partial<MachineSleepInhibitionStatusV1> = {}): MachineSleepInhibitionStatusV1 {
    return {
        v: 1,
        active: true,
        provider: 'caffeinate',
        startedAtMs: 1_000,
        expiresAtMs: null,
        ...overrides,
    };
}

type Props = Readonly<{
    machineId: string;
    serverId?: string | null;
    status: MachineSleepInhibitionStatusV1 | null;
}>;

const inactive = status({ active: false, provider: 'none', startedAtMs: null, expiresAtMs: null });

function renderSleepInhibition(initialProps: Props) {
    return renderHook(
        (props: Props) => useMachineSleepInhibition({
            machineId: props.machineId,
            serverId: props.serverId,
            telemeteredStatus: props.status,
        }),
        { initialProps },
    );
}

describe('useMachineSleepInhibition', () => {
    it('presents the extension response before the next heartbeat arrives', async () => {
        const expiresAtMs = Date.now() + 60 * 60_000;
        boundary.extend.mockReset().mockResolvedValue(status({
            provider: 'windows_execution_state',
            expiresAtMs,
        }));
        boundary.alert.mockReset();

        const hook = await renderSleepInhibition({ machineId: 'm1', serverId: 'srv1', status: inactive });
        expect(hook.getCurrent().presentation?.phase).toBe('inactive');

        await act(async () => {
            await hook.getCurrent().extend(60);
        });
        await flushHookEffects();

        expect(boundary.extend).toHaveBeenCalledWith('m1', 60, { serverId: 'srv1' });
        expect(boundary.alert).not.toHaveBeenCalled();
        expect(hook.getCurrent().extending).toBe(false);
        expect(hook.getCurrent().presentation).toMatchObject({
            phase: 'active',
            active: true,
            provider: 'windows_execution_state',
            expiresAtMs,
        });
        expect(hook.getCurrent().presentation?.remainingMs).toBeGreaterThan(59 * 60_000);
        await hook.unmount();
    });

    it('defers to a heartbeat that already includes the extension window', async () => {
        const expiresAtMs = Date.now() + 60 * 60_000;
        boundary.extend.mockReset().mockResolvedValue(status({ expiresAtMs }));
        boundary.alert.mockReset();

        const hook = await renderSleepInhibition({ machineId: 'm1', status: inactive });
        await act(async () => {
            await hook.getCurrent().extend(60);
        });
        expect(hook.getCurrent().presentation?.provider).toBe('caffeinate');

        await hook.rerender({
            machineId: 'm1',
            status: status({ provider: 'powertoys_awake', expiresAtMs }),
        });
        expect(hook.getCurrent().presentation).toMatchObject({
            phase: 'active',
            provider: 'powertoys_awake',
        });
        await hook.unmount();
    });

    it('presents an elapsed heartbeat window as no guarantee while keeping inhibition active', async () => {
        const hook = await renderSleepInhibition({
            machineId: 'm1',
            status: status({ expiresAtMs: Date.now() - 1 }),
        });
        expect(hook.getCurrent().presentation).toMatchObject({
            phase: 'expired',
            active: true,
        });
        await hook.unmount();
    });

    it('keeps the settled heartbeat state when an extension fails', async () => {
        boundary.extend.mockReset().mockRejectedValue(new Error('offline'));
        boundary.alert.mockReset();
        const current = status({ expiresAtMs: Date.now() + 30 * 60_000 });

        const hook = await renderSleepInhibition({ machineId: 'm1', status: current });
        await act(async () => {
            await hook.getCurrent().extend(60);
        });
        await flushHookEffects();

        expect(boundary.alert).toHaveBeenCalledTimes(1);
        expect(boundary.alert.mock.calls[0]?.[1]).toBe('offline');
        expect(hook.getCurrent().extending).toBe(false);
        expect(hook.getCurrent().presentation).toMatchObject({
            phase: 'active',
            expiresAtMs: current.expiresAtMs,
        });
        await hook.unmount();
    });
});
