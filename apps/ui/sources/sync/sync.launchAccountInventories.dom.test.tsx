/**
 * @vitest-environment jsdom
 */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { AUTHORING_MEMORY_ROUTE_V1 } from '@happier-dev/protocol/account/authoringMemory';
import { finishLaunchCurtain, holdLaunchCurtain } from '@/boot/launchCurtain';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { initializeRealAppRuntimeForTests } from '@/dev/testkit/harness/realAppRuntimeHarness';
import { configureConnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { useVisibleSessionListSummaryState } from '@/hooks/session/useVisibleSessionListSummaryState';
import { storage } from '@/sync/domains/state/storageStore';

const accountId = 'launch-account-inventories';
let homes = 0;
let dispose: (() => Promise<void>) | null = null;

/** The Account inventories a cold boot reads: the Session list, the Machines roster and the Project rows. */
function readInventoryReads(counts: ReadonlyMap<string, number>) {
    const read = (path: string) => counts.get(path) ?? 0;
    return {
        sessions: read('/v2/sessions') + read('/v2/sessions/query') + read('/v2/sessions/active') + read('/v2/session-organization'),
        machines: read('/v1/machines'),
        projectRows: read(`${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`),
    };
}

/** A cold web launch on a fresh Home, behind the launch curtain, with whatever `surface` the destination mounts. */
async function coldLaunch(surface?: React.ReactNode) {
    const counts = new Map<string, number>();
    const { profileDefaults } = await import('@/sync/domains/profiles/profile');
    storage.setState(storage.getInitialState(), true);
    const actEnvironment = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
    const previousActEnvironment = actEnvironment.IS_REACT_ACT_ENVIRONMENT;
    actEnvironment.IS_REACT_ACT_ENVIRONMENT = true;
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    const mount = (node: React.ReactNode) => act(async () => root.render(node));
    if (surface) await mount(surface);
    const restored = await restoreServerAccountForTest({
        serverUrl: `https://launch-account-inventories-${++homes}.test`, accountId,
        configureSocket: configureConnectedServerSocketBoundary,
        request: async (input, init) => {
            const path = new URL(String(input)).pathname;
            counts.set(path, (counts.get(path) ?? 0) + 1);
            if (path === '/v1/features' || path === '/v1/features/authenticated') return Response.json(createRootLayoutFeaturesResponse());
            if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 0 });
            if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
            if (path === '/v2/account/settings') return Response.json({ content: null, version: 0 });
            if (path === '/v1/account/profile') return Response.json({ ...profileDefaults, id: accountId });
            if (path === '/v2/cursor') return Response.json({ cursor: 0, changesFloor: 0 });
            if (path === '/v2/changes') return Response.json({ changes: [], nextCursor: 0 });
            return createEmptyAccountBootstrapHttpResponse(path, init);
        },
    });
    dispose = async () => {
        dispose = null;
        await act(async () => root.unmount());
        container.remove();
        actEnvironment.IS_REACT_ACT_ENVIRONMENT = previousActEnvironment;
        await restored.dispose();
        storage.setState(storage.getInitialState(), true);
    };
    /**
     * Core readiness admits the destination, and the Authoring Memory read leaves from the same
     * bootstrap step as the inventories: past both, an inventory that waits for nothing has been requested.
     */
    const bootReachedInventories = async () => {
        await vi.waitFor(() => {
            expect(storage.getState().isDataReady).toBe(true);
            expect(counts.get(AUTHORING_MEMORY_ROUTE_V1) ?? 0).toBeGreaterThan(0);
        });
        for (let turn = 0; turn < 20; turn++) await new Promise(resolve => setTimeout(resolve, 0));
    };
    const inventoriesRead = () => vi.waitFor(() => {
        const reads = readInventoryReads(counts);
        expect(reads.sessions).toBeGreaterThan(0);
        expect(reads.machines).toBeGreaterThan(0);
        expect(reads.projectRows).toBeGreaterThan(0);
    });
    return { counts, mount, bootReachedInventories, inventoriesRead };
}

/** A Session list with nothing on device yet: it is loading, so it is waiting for the Account's list. */
function LoadingSessionList() {
    const { summary } = useVisibleSessionListSummaryState();
    return React.createElement('LoadingSessionList', { ready: summary.sessionsReady });
}

describe('launch Account inventories', () => {
    beforeAll(async () => {
        vi.stubGlobal('__DEV__', true);
        vi.stubGlobal('self', globalThis);
        // The HTML shell starts the curtain, and a loading surface holds it until the last case lets it leave.
        document.documentElement.classList.add('launch-planet');
        holdLaunchCurtain();
        await initializeRealAppRuntimeForTests();
    });
    afterEach(async () => { await dispose?.(); });

    it('reads them at boot for a destination whose Session list is waiting', async () => {
        const launch = await coldLaunch(<LoadingSessionList />);
        await launch.inventoriesRead();
    });

    it('reads them when a waiting Session list mounts before the destination is usable', async () => {
        const launch = await coldLaunch();
        await launch.bootReachedInventories();
        expect(readInventoryReads(launch.counts)).toEqual({ sessions: 0, machines: 0, projectRows: 0 });
        await launch.mount(<LoadingSessionList />);
        await launch.inventoriesRead();
    });

    it('reads none while a destination that waits for none of them is still painting, then reads them', async () => {
        const launch = await coldLaunch();
        await launch.bootReachedInventories();
        expect(readInventoryReads(launch.counts)).toEqual({ sessions: 0, machines: 0, projectRows: 0 });
        finishLaunchCurtain();
        await launch.inventoriesRead();
    });
});
