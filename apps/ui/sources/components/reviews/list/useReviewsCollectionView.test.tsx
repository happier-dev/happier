import * as React from 'react';
import { CollectionFilterMenu } from '@happier-dev/plugin-ui/components';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderScreen } from '@/dev/testkit';
import { act } from 'react-test-renderer';
import { deriveArtifactStoredKindV1, REVIEW_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import '@/sync/ops/actions/defaultActionExecutor';
import { renderHook } from '@/dev/testkit/hooks/renderHook';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { sync } from '@/sync/sync';
import { DestinationInstanceContext } from '@/components/appShell/workspace/destinationInstanceContext';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { useReviewsCollectionView, useReviewsSpaceHeader } from './useReviewsCollectionView';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
installDisconnectedServerSocketBoundary();
afterEach(async () => { await homes.reset(); });

describe('useReviewsCollectionView', () => {
    it('says the Project Source read failed when opening the Reviews Project filter', async () => {
        const serverUrl = 'https://collection-project-filter.example';
        const serverId = await homes.addHome({ name: 'Reviews Home', serverUrl, accountId: 'alice' });
        homes.answer(serverId, 'POST /v1/reviews/list', { body: { items: [], cursor: null } });
        homes.answer(serverId, 'GET /v1/projects/sources', { status: 500, body: {} });
        const connection = await restoreServerAccountForTest({ serverUrl, accountId: 'alice', request: homes.request });
        await sync.awaitBootstrapForegroundAcquisition();
        function Filter() {
            return useReviewsSpaceHeader(useReviewsCollectionView(true, false), 'reviews').filterButton;
        }
        try {
            const header = await renderScreen(<Filter />);
            const filter = header.findByType(CollectionFilterMenu).props.filter as React.ComponentProps<typeof CollectionFilterMenu>['filter'];
            const field = filter.model.availableFields.find(candidate => candidate.id === 'projectSourceId');
            const operator = field?.operators[0];
            if (!field || !operator) throw new Error('Expected the Project filter');
            const picker = filter.renderValuePicker?.({ field, row: null, operator, values: [], onChange: () => {}, close: () => {} });
            if (!React.isValidElement(picker)) throw new Error('Expected a Project picker');
            const screen = await renderScreen(picker);
            try {
                await vi.waitFor(() => expect(screen.getTextContent()).toContain('Couldn’t read the Project Sources.'));
            } finally { await screen.unmount(); await header.unmount(); }
        } finally { await connection.dispose(); }
    });

    it('reads a visible unfocused pane and keeps a covered list quiet until shown again', async () => {
        const serverUrl = 'https://collection-demand.example';
        const serverId = await homes.addHome({ name: 'Collection demand', serverUrl, accountId: 'alice' });
        let reads = 0;
        let cursor: string | null = null;
        homes.answer(serverId, 'POST /v1/reviews/list', { select: () => {
            reads++;
            return { body: { items: [], cursor } };
        } });
        const connection = await restoreServerAccountForTest({ serverUrl, accountId: 'alice', request: homes.request });
        await sync.awaitBootstrapForegroundAcquisition();
        let visible = false;
        const hook = await renderHook(() => useReviewsCollectionView(false, false), {
            wrapper: ({ children }) => <DestinationInstanceContext.Provider value={{
                tabId: 'reviews', ref: { kind: 'reviews', params: {} }, pathname: '/reviews',
                focused: false, visible, isFocused: () => false,
            }}>{children}</DestinationInstanceContext.Provider>,
        });
        async function show(nextVisible: boolean) {
            visible = nextVisible;
            await hook.rerender();
        }
        try {
            expect(reads).toBe(0);
            await show(true);
            await vi.waitFor(() => expect(hook.getCurrent().list.status).toBe('ready'));
            expect(reads).toBe(1);
            expect(hook.getCurrent().items).toEqual([]);
            await show(false);
            cursor = 'new-page';
            await act(async () => {
                for (let update = 0; update < 6; update++) publishHomeAccountChange(serverId, ['changed-review'], {
                    changeKinds: ['artifact'], artifactKinds: [deriveArtifactStoredKindV1({ kind: REVIEW_ARTIFACT_KIND_V1 })],
                });
            });
            expect(reads).toBe(1);
            await show(true);
            await vi.waitFor(() => expect(hook.getCurrent().list.cursor).toBe('new-page'));
            expect(reads).toBe(2);
        } finally { await hook.unmount(); await connection.dispose(); }
    });

    it('retains collection and list identities for equal renders while publishing a changed search', async () => {
        const serverUrl = 'https://collection-identity.example';
        const serverId = await homes.addHome({ name: 'Collection identity', serverUrl, accountId: 'alice' });
        homes.answer(serverId, 'POST /v1/reviews/list', { body: { items: [], cursor: null } });
        const connection = await restoreServerAccountForTest({ serverUrl, accountId: 'alice', request: homes.request });
        await sync.awaitBootstrapForegroundAcquisition();
        const hook = await renderHook(() => useReviewsCollectionView(true, false));
        try {
            await vi.waitFor(() => expect(hook.getCurrent().list.status).toBe('ready'));
            const initial = hook.getCurrent();
            await hook.rerender();
            expect(hook.getCurrent().list).toBe(initial.list);
            expect(hook.getCurrent()).toBe(initial);
            await act(async () => { initial.setSearchQuery('changed'); });
            expect(hook.getCurrent()).not.toBe(initial);
            expect(hook.getCurrent().searchQuery).toBe('changed');
            expect(hook.getCurrent().list).toBe(initial.list);
        } finally { await hook.unmount(); await connection.dispose(); }
    });
});
