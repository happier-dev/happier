import 'fake-indexeddb/auto';
import { expect, it, vi } from 'vitest';

import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { getActiveServerSnapshot } from './domains/server/serverRuntime';
import { storage } from './domains/state/storageStore';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());

const { sync } = await import('./syncEngine');

it('publishes a Session activity change without reading the active flag of unrelated Sessions', () => {
    const previous = storage.getState();
    const serverId = getActiveServerSnapshot().serverId;
    const changed = createSessionFixture({ id: 'changed', serverId, active: false, activeAt: 1 });
    const others = Array.from({ length: 999 }, (_, index) => createSessionFixture({
        id: `other-${index}`, serverId, active: index % 2 === 0,
    }));
    try {
        previous.applySessions([changed, ...others]);
        let unrelatedActivityReads = 0;
        const sessions = { ...storage.getState().sessions };
        for (const { id } of others) {
            const row = sessions[id];
            sessions[id] = {
                ...row,
                get active() {
                    unrelatedActivityReads++;
                    return row.active;
                },
            };
        }
        storage.setState({ sessions });
        unrelatedActivityReads = 0;
        sync['applySessions']([{ ...changed, seq: 2, active: true, activeAt: 2, updatedAt: 2 }], 'projection');
        expect(storage.getState().sessions[changed.id]).toMatchObject({ seq: 2, active: true });
        expect(unrelatedActivityReads).toBe(0);
    } finally {
        storage.setState(previous, true);
    }
});
