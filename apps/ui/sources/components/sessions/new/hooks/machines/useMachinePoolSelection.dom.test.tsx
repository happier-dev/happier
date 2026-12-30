// @vitest-environment jsdom
import * as React from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createMachinePoolViewFixture } from '@/dev/testkit/fixtures/machinePoolFixtures';
import { installSessionOpsNetworkBoundary } from '@/dev/testkit/harness/sessionOpsNetworkBoundary';
import { primeServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

it('accepts a synchronous Pool choice that updates the New Session picker scope', async () => {
    const network = await installSessionOpsNetworkBoundary();
    const container = document.createElement('div');
    const root = createRoot(container);
    const { useMachinePoolSelection } = await import('./useMachinePoolSelection');
    const pool = createMachinePoolViewFixture();
    try {
        const home = await network.addHome('https://pool-picker.test', 'requester');
        const features = createRootLayoutFeaturesResponse({ features: { machines: { pools: { enabled: true } } } });
        primeServerFeaturesSnapshot({ serverId: home.id, snapshot: { status: 'ready', features } });
        network.setHttpResponder(async url => {
            const { pathname } = new URL(String(url));
            if (pathname === '/v1/features') return Response.json(features);
            if (pathname === '/v1/machines/pools/resolve') return Response.json({
                kind: 'resolved', poolId: pool.pool.id, machineId: 'chosen-computer', priorityTier: 0,
            });
            return null;
        });
        let picker: ReturnType<typeof useMachinePoolSelection> | undefined;
        function Picker() {
            const [machineId, setMachineId] = React.useState('initial-computer');
            picker = useMachinePoolSelection({
                requestKey: 'draft',
                scopeKey: machineId,
                onResolved: ({ machineId: chosen }) => { flushSync(() => setMachineId(chosen)); },
            });
            return React.createElement('output', null, machineId);
        }

        flushSync(() => root.render(<Picker />));
        if (!picker) throw new Error('Pool picker did not render');
        const accepted = await picker.selectPool({ serverId: home.id, accountId: home.accountId, pool });
        expect(container.textContent).toBe('chosen-computer');
        expect(accepted).toBe(true);
    } finally {
        root.unmount();
        await network.dispose();
    }
});
