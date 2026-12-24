import { afterEach, describe, expect, it } from 'vitest';
import { act } from 'react-test-renderer';

import { renderHook, standardCleanup } from '@/dev/testkit';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { storage } from '@/sync/domains/state/storageStore';
import type { Session } from '@/sync/domains/state/storageTypes';

import { useSessionRowFacts } from './hooks';

afterEach(() => { standardCleanup(); });

describe('useSessionRowFacts', () => {
    it('reads the Sessions only when they change, and not at all while off', async () => {
        const previous = storage.getState();
        try {
            await act(async () => { storage.setState({ isDataReady: true }); storage.getState().applySessions([createSessionFixture({ id: 's1' }), createSessionFixture({ id: 's2' })]); });
            let projected = 0;
            const project = (session: Session) => { projected += 1; return session.id === 's1' ? [session.id] as const : null; };
            const hook = await renderHook(() => useSessionRowFacts(project));
            expect(hook.getCurrent()).toEqual([['s1']]);
            const before = projected;
            // Another part of the store changing reads no Session.
            await act(async () => { storage.getState().applyMachines([createMachineFixture({ id: 'unrelated' })]); });
            expect(projected).toBe(before);
            await act(async () => { storage.getState().applySessions([createSessionFixture({ id: 's3' })]); });
            expect(projected).toBeGreaterThan(before);

            let offProjected = 0;
            await renderHook(() => useSessionRowFacts((session: Session) => { offProjected += 1; return [session.id] as const; }, false));
            await act(async () => { storage.getState().applySessions([createSessionFixture({ id: 's4' })]); });
            expect(offProjected).toBe(0);
        } finally {
            storage.setState(previous);
        }
    });
});
