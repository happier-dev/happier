import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { act, renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { storage } from '@/sync/domains/state/storageStore';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { adoptPersonalHomeProfileAndComplete, setActiveServerId } from '@/sync/domains/server/serverProfiles';
import { publishAppliedActiveServerRuntimeAvailability, publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { buildOrdinarySessionListHomeState } from '@/sync/domains/session/listing/ordinarySessionListHomeState';
import { createSessionListViewFilterDefaults } from '@/components/sessions/shell/search/sessionListViewFilters';
import { resolveSessionListQueryPresentation } from '@/sync/domains/session/listing/sessionListIndexPresentation';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('react-native', async () =>
    (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () =>
    (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () =>
    (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
vi.mock('expo-router', async () =>
    (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('@/modal', async () =>
    (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);

vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
await loadSyncSingletonForTests();
const initialStorageState = storage.getState();
let appliedHomeId = '';

function setHealth(kind: 'connecting' | 'server_unreachable') {
    storage.setState({ endpointStatus: kind === 'server_unreachable' ? 'offline' : 'connecting',
        socketStatus: 'disconnected', endpointReason: null, syncError: null });
}

describe('HomeReachabilityGate', () => {
    beforeEach(async () => {
        await homes.reset();
        appliedHomeId = await homes.addHome({ name: 'Studio', serverUrl: 'https://studio.example.test', accountId: 'gate-account' });
        const stagedHomeId = await homes.addHome({ name: 'Elsewhere', serverUrl: 'https://elsewhere.example.test', accountId: 'staged-account', active: false });
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
        await setActiveServerId(stagedHomeId);
        publishAppliedActiveServerRuntimeAvailability(true);
        storage.setState({ machineListStatusByServerId: { [appliedHomeId]: 'idle' } });
        setHealth('connecting');
    });
    afterEach(async () => {
        standardCleanup();
        await homes.reset();
        publishAppliedActiveServerRuntimeAvailability(false);
        storage.setState(initialStorageState, true);
    });

    it.each(['line', 'pane'] as const)('says that another Home answered, not only that it cannot be reached (%s)', async (variant) => {
        setHealth('server_unreachable');
        storage.setState({ endpointReason: 'home-identity-mismatch' });
        const { HomeReachabilityGate } = await import('./HomeReachabilityGate');
        const screen = await renderScreen(<HomeReachabilityGate variant={variant}>{null}</HomeReachabilityGate>);
        expect(screen.getTextContent()).toContain('errors.homeIdentityMismatch');
        expect(screen.findByTestId('home-unreachable-retry')).not.toBeNull();
    });

    it.each(['line', 'pane'] as const)('says the certificate stopped being accepted, not that the Home is gone (%s)', async (variant) => {
        const { bindEndpointConnectivityStateToRealtimeStore } = await import('@/sync/runtime/connectivity/bindManagedConnectionStateToRealtimeStore');
        setHealth('server_unreachable');
        const unbind = bindEndpointConnectivityStateToRealtimeStore({ subscribe: publish => {
            publish({ phase: 'offline', reason: 'server_unreachable', attempt: 1, nextRetryAt: null, lastConnectedAt: 1, lastDisconnectedAt: 2,
                lastErrorMessage: null, failure: { code: 'client_certificate_expired', retryable: false } });
            return () => {};
        } });
        const { HomeReachabilityGate } = await import('./HomeReachabilityGate');
        const screen = await renderScreen(<HomeReachabilityGate variant={variant}>{null}</HomeReachabilityGate>);
        unbind();
        expect(screen.getTextContent()).toContain('homesJourneys.certificate.expiredTitle');
        // A browser holds its own certificates: install the new one, then ask again.
        expect(screen.getTextContent()).toContain('homesJourneys.certificate.installBody');
        expect(screen.findByTestId('home-unreachable-retry')).not.toBeNull();
    });

    it('names what a Retry was refused for, instead of loading forever', async () => {
        const { publishHomeAdmission } = await import('@/sync/runtime/connectivity/homeAdmissionReadiness');
        const { getAppliedActiveServerSnapshot } = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
        publishAppliedActiveServerRuntimeAvailability(false);
        const { HomeReachabilityGate, useSettlingHomeServerId } = await import('./HomeReachabilityGate');
        const settling = await renderHook(useSettlingHomeServerId);
        const screen = await renderScreen(
            <HomeReachabilityGate variant="pane">{React.createElement('QuietLoading')}</HomeReachabilityGate>,
        );
        expect(screen.findAllByType('QuietLoading' as never)).toHaveLength(1);
        await act(async () => {
            publishHomeAdmission(getAppliedActiveServerSnapshot(), { kind: 'refused', code: 'client_certificate_expired', retryable: false });
        });
        expect(screen.findAllByType('QuietLoading' as never)).toHaveLength(0);
        expect(screen.getTextContent()).toContain('homesJourneys.certificate.expiredTitle');
        expect(screen.findByTestId('home-unreachable-retry')).not.toBeNull();
        expect(settling.getCurrent()).toBeNull();
    });

    it('keeps the quiet loading state while the Home is still connecting', async () => {
        const { HomeReachabilityGate } = await import('./HomeReachabilityGate');
        const screen = await renderScreen(
            <HomeReachabilityGate variant="pane">{React.createElement('QuietLoading')}</HomeReachabilityGate>,
        );
        expect(screen.findAllByType('QuietLoading' as never)).toHaveLength(1);
        expect(screen.findAllByTestId('home-unreachable')).toHaveLength(0);
    });

    it('exposes list Retry after Home recovery and does not wake for Machine detail changes', async () => {
        const { useSettlingHomeServerId } = await import('./HomeReachabilityGate');
        const hook = await renderHook(useSettlingHomeServerId);
        const failed = buildOrdinarySessionListHomeState({ serverId: appliedHomeId, requestedQueryKey: 'ordinary', sessionIds: [],
            observation: { phase: 'error', lastSuccessAt: null, failure: { reason: 'network', code: null } }, online: true,
            lifecycle: { serverId: appliedHomeId, hasFetchedSnapshot: false, fetchInFlight: false, fetchMoreInFlight: false,
                frontier: { nextCursor: null, hasNext: false, attentionNextCursor: null, attentionHasNext: false } },
        });
        const presentation = () => resolveSessionListQueryPresentation({ selectedServerIds: [appliedHomeId],
            statesByServerId: { [appliedHomeId]: failed }, coverageComplete: false, retainedRowCount: 0,
            settlingHomeServerId: hook.getCurrent(),
        });
        expect(presentation()).toEqual({ kind: 'initial_loading' });
        await act(async () => { storage.setState({ endpointStatus: 'online', socketStatus: 'connected' }); });
        expect(hook.getCurrent()).toBeNull();
        expect(presentation()).toEqual({ kind: 'error', retainedRows: false });
        let publications = 0;
        const unsubscribe = hook.subscribe(() => { publications += 1; });
        await act(async () => {
            for (let index = 0; index < 100; index += 1) storage.setState({ machineListByServerId: {} });
        });
        expect(publications).toBe(0);
        // Miswiring the admitted census back to pending must re-enter settlement.
        await act(async () => { storage.setState({ machineListStatusByServerId: { [appliedHomeId]: 'loading' } }); });
        expect(hook.getCurrent()).toBe(appliedHomeId);
        await act(async () => { storage.setState({ machineListStatusByServerId: {} }); });
        expect(hook.getCurrent()).toBe(appliedHomeId);
        await act(async () => { storage.setState({ endpointStatus: 'connecting', endpointReason: 'server_restarting', socketStatus: 'disconnected' }); });
        expect(hook.getCurrent()).toBe(appliedHomeId);
        unsubscribe();
    });

    it.each(['pane', 'line'] as const)('keeps the content of a Home that answers when only a read or the live connection failed (%s)', async (variant) => {
        const { HomeReachabilityGate, useFailureExplainedByUnreachableHome } = await import('./HomeReachabilityGate');
        const screen = await renderScreen(<HomeReachabilityGate variant={variant}>{React.createElement('Rows')}</HomeReachabilityGate>);
        const explained = await renderHook(() => useFailureExplainedByUnreachableHome([appliedHomeId]));
        for (const failed of [
            { socketStatus: 'connected' as const, machineListStatusByServerId: { [appliedHomeId]: 'error' as const } },
            { socketStatus: 'error' as const, machineListStatusByServerId: { [appliedHomeId]: 'idle' as const } },
        ]) {
            await act(async () => { storage.setState({ endpointStatus: 'online', ...failed }); });
            expect(screen.findAllByType('Rows' as never)).toHaveLength(1);
            expect(screen.findAllByTestId('home-unreachable')).toHaveLength(0);
            // A failed read then names itself; no line above it does.
            expect(explained.getCurrent()).toBe(false);
        }
    });

    it('says the Home cannot be reached, by name, with Retry', async () => {
        setHealth('server_unreachable');
        const { HomeReachabilityGate } = await import('./HomeReachabilityGate');
        const screen = await renderScreen(
            <HomeReachabilityGate variant="pane">{React.createElement('QuietLoading')}</HomeReachabilityGate>,
        );

        expect(screen.findAllByType('QuietLoading' as never)).toHaveLength(0);
        expect(screen.findAllByTestId('home-unreachable').length).toBeGreaterThan(0);
        // The Home whose health is reported, not the one being switched to.
        expect(screen.getTextContent()).toContain('Studio');
        expect(screen.getTextContent()).not.toContain('Elsewhere');
        expect(screen.findAllByTestId('home-unreachable-retry').length).toBeGreaterThan(0);
    });

    // HOME-UNREACHABLE-UI-1211: the page never locks the person in; its second way forward opens the Homes chooser.
    it('offers Use another Home beside Retry on the page, opening the Homes chooser', async () => {
        setHealth('server_unreachable');
        const { HomeReachabilityGate } = await import('./HomeReachabilityGate');
        const { Modal } = await import('@/modal');
        const screen = await renderScreen(
            <HomeReachabilityGate variant="pane">{React.createElement('QuietLoading')}</HomeReachabilityGate>,
        );

        await screen.pressByTestIdAsync('home-unreachable-use-another');
        expect(vi.mocked(Modal.show)).toHaveBeenCalledWith(expect.objectContaining({
            chrome: expect.objectContaining({ testID: 'homes-chooser-sheet' }),
        }));
    });

    it('offers to start the Home this computer hosts, instead of only asking it again', async () => {
        const hosted = await adoptPersonalHomeProfileAndComplete({
            descriptor: {
                serverUrl: 'http://127.0.0.1:3005', canonicalServerUrl: 'http://127.0.0.1:3005', homeServerIdentityId: 'srv_personal_home_1',
            },
            source: 'desktop-personal-home',
        });
        await setActiveServerId(hosted.id);
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
        storage.setState({ machineListStatusByServerId: { [hosted.id]: 'idle' } });
        setHealth('server_unreachable');
        const { HomeReachabilityGate } = await import('./HomeReachabilityGate');
        const { Modal } = await import('@/modal');
        const screen = await renderScreen(<HomeReachabilityGate variant="pane">{null}</HomeReachabilityGate>);

        await screen.pressByTestIdAsync('home-unreachable-start');
        expect(vi.mocked(Modal.show)).toHaveBeenCalledWith(expect.objectContaining({
            chrome: expect.objectContaining({ testID: 'personal-home-start-sheet' }),
        }));
        expect(screen.findAllByTestId('home-unreachable-use-another').length).toBeGreaterThan(0);
    });

    it('titles an unnamed Home by its host, never by a URL or a capitalised "This Home"', async () => {
        await homes.reset();
        const unnamedHomeId = await homes.addHome({ name: 'studio.example.test', serverUrl: 'https://studio.example.test:8443', accountId: 'gate-account' });
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
        publishAppliedActiveServerRuntimeAvailability(true);
        storage.setState({ machineListStatusByServerId: { [unnamedHomeId]: 'idle' } });
        setHealth('server_unreachable');
        const { HomeReachabilityGate } = await import('./HomeReachabilityGate');
        const screen = await renderScreen(<HomeReachabilityGate variant="pane">{null}</HomeReachabilityGate>);

        const text = screen.getTextContent();
        expect(text).toContain('studio.example.test');
        expect(text).not.toContain('This Home');
        expect(text).not.toContain('https://');
    });

    it('offers the same Retry as a quiet line in a list', async () => {
        setHealth('server_unreachable');
        const { HomeReachabilityGate } = await import('./HomeReachabilityGate');
        const screen = await renderScreen(
            <HomeReachabilityGate variant="line">{React.createElement('SkeletonRows')}</HomeReachabilityGate>,
        );

        expect(screen.findAllByType('SkeletonRows' as never)).toHaveLength(0);
        expect(screen.findAllByTestId('home-unreachable-retry').length).toBeGreaterThan(0);
        // A list keeps its quiet Retry only; choosing another Home is the page's.
        expect(screen.findAllByTestId('home-unreachable-use-another')).toHaveLength(0);
    });

    // WAVE-ACCEPT-1117C (UI refinements ruling): a column states an unreachable Home in one quiet state line, its Retry
    // beside the sentence, never the bordered freshness strip.
    it('draws the line as one quiet state line beside a list that keeps its own rows', async () => {
        setHealth('server_unreachable');
        const { HomeReachabilityGate } = await import('./HomeReachabilityGate');
        const { SurfaceFreshnessLine } = await import('@/components/ui/surfaces/SurfaceFreshnessLine');
        const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
        const screen = await renderScreen(<HomeReachabilityGate variant="line">{null}</HomeReachabilityGate>);

        expect(screen.findAllByType(SurfaceFreshnessLine as never)).toHaveLength(0);
        expect(screen.findAllByType(SurfaceStateCard as never).map((node) => node.props.size)).toEqual(['line']);
        expect(screen.findAllByTestId('home-unreachable-retry').length).toBeGreaterThan(0);
        await act(async () => { storage.setState({ endpointStatus: 'online', socketStatus: 'connected' }); });
        expect(screen.findAllByType(SurfaceStateCard as never)).toHaveLength(0);
    });

    describe('in the Sessions list, when its only Home is the one that does not answer', () => {
        const filters = { ...createSessionListViewFilterDefaults(), homeServerIds: [] };
        const listState = (overrides: Record<string, unknown> = {}) => ({
            presentation: { kind: 'partial' as const, unavailableHomes: [{ serverId: appliedHomeId, reason: 'offline' as const }] },
            visibleSessionCount: 0, selectedHomeServerIds: [appliedHomeId], filters, defaults: filters,
            viewContext: { kind: 'global' as const }, includeInactive: true, hasHiddenInactiveSessions: false,
            onRetry: vi.fn(), onLoadMore: vi.fn(), onClearFilters: vi.fn(), onBrowseAllAccessible: vi.fn(), onShowInactive: vi.fn(),
            ...overrides,
        });

        it.each([
            { kind: 'partial' as const, unavailableHomes: undefined },
            { kind: 'error' as const, retainedRows: false },
        ])('names that Home once instead of speaking of some Homes ($kind)', async (presentation) => {
            setHealth('server_unreachable');
            const { SessionListViewEmptyState } = await import('@/components/sessions/shell/SessionListViewEmptyState');
            const state = listState(presentation.kind === 'error' ? { presentation } : {});
            const screen = await renderScreen(<SessionListViewEmptyState {...state} />);

            expect(screen.getTextContent()).toContain('Studio');
            expect(screen.findAllByTestId('home-unreachable-retry').length).toBeGreaterThan(0);
            expect(screen.findByTestId('session-list-query-empty-state')).toBeNull();
        });

        it('adds nothing under kept rows, whose list already carries the line', async () => {
            setHealth('server_unreachable');
            const { SessionListViewEmptyState } = await import('@/components/sessions/shell/SessionListViewEmptyState');
            const screen = await renderScreen(<SessionListViewEmptyState {...listState({ visibleSessionCount: 3 })} />);

            expect(screen.getTextContent()).toBe('');
        });

        it('keeps the list\'s own notice when another selected Home is also missing', async () => {
            setHealth('server_unreachable');
            const { SessionListViewEmptyState } = await import('@/components/sessions/shell/SessionListViewEmptyState');
            const screen = await renderScreen(<SessionListViewEmptyState {...listState({
                selectedHomeServerIds: [appliedHomeId, 'another-home'],
                presentation: { kind: 'partial', unavailableHomes: [
                    { serverId: appliedHomeId, reason: 'offline' }, { serverId: 'another-home', reason: 'offline' },
                ] },
            })} />);

            expect(screen.findByTestId('session-list-query-empty-state')).toBeTruthy();
        });

        it.each([
            { kind: 'create_session' as const, targetLabel: 'Build box', actionId: 'sessions-empty-state-new-session' },
            { kind: 'connect_machine' as const, targetLabel: 'Studio', actionId: 'sessions-empty-state-first-run-action' },
        ])('replaces the $kind invitation with the unreachable Home and Retry', async ({ kind, targetLabel, actionId }) => {
            const { HomeReachabilityGate } = await import('./HomeReachabilityGate');
            const { SessionsListEmptyState } = await import('@/components/sessions/shell/SessionsListEmptyState');
            await act(async () => { storage.setState({ endpointStatus: 'online', socketStatus: 'connected' }); });
            const screen = await renderScreen(
                <HomeReachabilityGate variant="line">
                    <SessionsListEmptyState kind={kind} surface="sidebar" targetLabel={targetLabel} />
                </HomeReachabilityGate>,
            );
            expect(screen.findByTestId(actionId)).toBeTruthy();

            await act(async () => { setHealth('server_unreachable'); });
            expect(screen.getTextContent()).toContain('Studio');
            expect(screen.findByTestId(actionId)).toBeNull();
            expect(screen.findAllByTestId('home-unreachable-retry').length).toBeGreaterThan(0);
        });
    });

    it('does not report the active Home for a list scoped only to another Home', async () => {
        setHealth('server_unreachable');
        const { HomeReachabilityGate } = await import('./HomeReachabilityGate');
        const screen = await renderScreen(
            <HomeReachabilityGate variant="line" relevantServerIds={['srv_other']}>
                {React.createElement('OtherHomeRows')}
            </HomeReachabilityGate>,
        );

        expect(screen.findAllByType('OtherHomeRows' as never)).toHaveLength(1);
        expect(screen.findAllByTestId('home-unreachable')).toHaveLength(0);
    });
});
