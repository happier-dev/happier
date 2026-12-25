import { createStore } from 'zustand/vanilla';
import { describe, expect, it, vi } from 'vitest';

import type { StorageState } from '@/sync/store/types';
import { act, renderHook } from '@/dev/testkit';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { scopeStorageSubscriptions } from './scopedStorage';

describe('scopedStorage selector path tracking contract', () => {
    it('tracks root keys without redundant re-subscriptions across repeated renders and updates on unrelated keys', async () => {
        const base = createStore<StorageState>(() => ({
            sessions: { s1: { id: 's1', seq: 1 } },
            machines: { m1: { id: 'm1', active: true } },
            settings: { theme: 'dark' },
        } as unknown as StorageState));
        const scoped = scopeStorageSubscriptions(base);

        let renders = 0;
        const selector = (state: StorageState) => state.sessions;
        const hook = await renderHook(() => {
            renders += 1;
            return scoped(selector);
        });

        expect(renders).toBe(1);
        expect(hook.getCurrent()).toBe(base.getState().sessions);

        // Updating an unrelated root key must produce 0 re-renders.
        await act(async () => {
            base.setState({ machines: { m1: createMachineFixture({ id: 'm1', active: false }) } });
        });
        expect(renders).toBe(1);

        // Updating the subscribed root key must trigger exactly 1 re-render with the new value.
        const nextSessions = { s1: { id: 's1', seq: 2 } };
        await act(async () => {
            base.setState({ sessions: nextSessions } as unknown as Partial<StorageState>);
        });
        expect(renders).toBe(2);
        expect(hook.getCurrent()).toBe(nextSessions);

        // Multiple rapid updates to the subscribed key keep accurate tracking without losing updates.
        for (let i = 3; i <= 10; i += 1) {
            const updated = { s1: { id: 's1', seq: i } };
            await act(async () => {
                base.setState({ sessions: updated } as unknown as Partial<StorageState>);
            });
            expect(hook.getCurrent()).toBe(updated);
        }
        expect(renders).toBe(10);

        await hook.unmount();
    });

    it('dynamically widens and narrows subscriptions when a selector switches demanded root keys', async () => {
        const base = createStore<StorageState>(() => ({
            sessions: { s1: { id: 's1' } },
            machines: { m1: { id: 'm1' } },
            settings: { flag: false },
        } as unknown as StorageState));
        const scoped = scopeStorageSubscriptions(base);
        const onRender = vi.fn();

        const hook = await renderHook((readMachines: boolean) => {
            const value = scoped((state) => (readMachines ? state.machines : state.sessions));
            onRender(value);
            return value;
        }, { initialProps: false });

        expect(onRender).toHaveBeenCalledTimes(1);

        // Initially subscribed only to sessions; machines change does not re-render.
        await act(async () => {
            base.setState({ machines: { m1: { id: 'm1-updated' } } } as unknown as Partial<StorageState>);
        });
        expect(onRender).toHaveBeenCalledTimes(1);

        // Switch selector to read machines.
        await hook.rerender(true);
        expect(onRender).toHaveBeenCalledTimes(2);
        expect(hook.getCurrent()).toBe(base.getState().machines);

        // Now sessions change must not re-render, while machines change must re-render.
        await act(async () => {
            base.setState({ sessions: { s1: { id: 's1-updated' } } } as unknown as Partial<StorageState>);
        });
        expect(onRender).toHaveBeenCalledTimes(2);

        const nextMachines = { m1: { id: 'm1-final' } };
        await act(async () => {
            base.setState({ machines: nextMachines } as unknown as Partial<StorageState>);
        });
        expect(onRender).toHaveBeenCalledTimes(3);
        expect(hook.getCurrent()).toBe(nextMachines);

        await hook.unmount();
    });
});
