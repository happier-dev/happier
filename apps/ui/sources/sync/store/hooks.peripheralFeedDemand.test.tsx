import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import { renderHook, standardCleanup } from '@/dev/testkit';
import * as storageSubscriptions from '@/sync/domains/state/storageSubscriptions';
import * as connectionManager from '@/sync/runtime/orchestration/connectionManager';

import { useFriend, usePeripheralFeedDemand } from './hooks';

afterEach(async () => {
    await standardCleanup();
    vi.restoreAllMocks();
});

it('registers zero listeners for idle friend readers and disabled peripheral feeds', async () => {
    const store = vi.spyOn(storageSubscriptions, 'subscribeStoragePaths');
    const appliedHome = vi.spyOn(connectionManager, 'subscribeAppliedActiveServer');
    const availability = vi.spyOn(connectionManager, 'subscribeAppliedActiveServerRuntimeAvailability');
    function IdleReader() {
        expect(useFriend(undefined)).toBeUndefined();
        usePeripheralFeedDemand('accountPets', false);
        return null;
    }
    await renderHook(() => null, {
        wrapper: ({ children }) => React.createElement(React.Fragment, null, children,
            Array.from({ length: 12 }, (_, key) => React.createElement(IdleReader, { key }))),
    });
    expect({
        storage: store.mock.calls.length,
        appliedHome: appliedHome.mock.calls.length,
        availability: availability.mock.calls.length,
    }).toEqual({ storage: 0, appliedHome: 0, availability: 0 });
});
