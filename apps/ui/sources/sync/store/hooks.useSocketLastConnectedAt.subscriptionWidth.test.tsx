import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { renderHook, standardCleanup } from '@/dev/testkit';
import { storage } from '@/sync/domains/state/storageStore';

import { useSocketLastConnectedAt } from './hooks';

describe('useSocketLastConnectedAt subscription width', () => {
    let previousState: ReturnType<typeof storage.getState>;

    beforeEach(() => {
        previousState = storage.getState();
    });

    afterEach(() => {
        standardCleanup();
        storage.setState(previousState, true);
    });

    it('re-renders for a new connection, not for a lost connection or its errors', async () => {
        let renders = 0;
        const hook = await renderHook(() => {
            renders += 1;
            return useSocketLastConnectedAt();
        });
        const initialRenders = renders;

        await act(async () => storage.getState().setSocketStatus('disconnected'));
        await act(async () => storage.getState().setSocketError('transport close'));
        await act(async () => storage.getState().setSocketStatus('connecting'));
        expect(renders).toBe(initialRenders);

        await act(async () => storage.getState().setSocketStatus('connected'));
        expect(renders).toBe(initialRenders + 1);
        expect(hook.getCurrent()).toBe(storage.getState().socketLastConnectedAt);
    });
});
