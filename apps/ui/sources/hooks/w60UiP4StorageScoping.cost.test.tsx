import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderHook, standardCleanup } from '@/dev/testkit';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { storage } from '@/sync/domains/state/storageStore';
import { markChangedStorageKeys } from '@/sync/domains/state/storageSubscriptions';

const selectorSpyCounts = vi.hoisted(() => ({
    createRouteScopeCalls: 0,
    retainAudienceCalls: 0,
}));

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});

vi.mock('@/sync/domains/scope/useServerCredentialAccountScopes', () => ({
    useServerCredentialAccountScopeBindings: () => new Map(),
    useServerCredentialAccountScopeResolutions: () => new Map(),
    normalizeCredentialScopeServerId: (serverId: string) => serverId,
}));

vi.mock('@/components/workflows/gating/workflowsAvailability', () => ({
    useWorkflowsAvailability: () => ({ available: true, phase: 'ready' }),
}));

vi.mock('@/components/workflows/library/workflowLibraryReads', () => ({
    useWorkflowRunWindow: (kind: string) => ({
        serverId: 'home-1',
        runIds: kind === 'attention' ? ['run-target'] : [],
        status: 'ready',
        knownAt: 1,
        hasMore: false,
        loadingMore: false,
        loadMoreFailed: false,
        retry: () => {},
        loadMore: () => {},
    }),
}));

vi.mock('./session/sessionRouteServerScope', async (importOriginal) => {
    const actual = await importOriginal<typeof import('./session/sessionRouteServerScope')>();
    return {
        ...actual,
        createSessionRouteServerScope: (...args: Parameters<typeof actual.createSessionRouteServerScope>) => {
            selectorSpyCounts.createRouteScopeCalls += 1;
            return actual.createSessionRouteServerScope(...args);
        },
    };
});

vi.mock('@/sync/domains/state/structuralSharing', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/sync/domains/state/structuralSharing')>();
    return {
        ...actual,
        retainIfEqual: <T,>(previous: T, next: T): T => {
            selectorSpyCounts.retainAudienceCalls += 1;
            return actual.retainIfEqual(previous, next);
        },
    };
});

const { useSessionAppearancesSupported, useSessionOwnAppearanceColor } = await import('./session/useSessionAppearance');
const { useSessionRouteQualification } = await import('./session/useSessionRouteQualification');
const { useSessionAudienceContext } = await import('./teams/useSessionAudienceContext');
const { WorkflowAttentionSourceProvider, useWorkflowAttentionSource } = await import('./inbox/useWorkflowAttentionSource');

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('W60-UI-P4 key-level StorageSubscriptionScope cost contracts', () => {
    afterEach(() => {
        standardCleanup();
        vi.restoreAllMocks();
        selectorSpyCounts.createRouteScopeCalls = 0;
        selectorSpyCounts.retainAudienceCalls = 0;
        storage.setState({
            sessions: {},
            sessionOrganizationAppearancesBySessionKey: {},
            sessionOrganizationSessionAppearancesSupportedByServerId: {},
            artifactWorkflowPublicationArtifactsByRunId: {},
        });
    });

    it('isolates useSessionRouteQualification and useSessionAudienceContext from unrelated session updates in state.sessions', async () => {
        const target = createSessionFixture({ id: 's-target', serverId: 'home-1' });
        const other = createSessionFixture({ id: 's-other', serverId: 'home-1' });
        storage.setState({ sessions: { 's-target': target, 's-other': other } });

        const routeHook = await renderHook(() => useSessionRouteQualification({
            params: { id: 's-target' },
            query: {},
            pathname: '/session/s-target',
            enabled: true,
        }));
        const audienceHook = await renderHook(() => useSessionAudienceContext([{ serverId: 'home-1', sessionId: 's-target' }]));

        expect(routeHook.getCurrent().resolvedServerId).toBe('home-1');
        const routeCallsAfterMount = selectorSpyCounts.createRouteScopeCalls;
        const audienceCallsAfterMount = selectorSpyCounts.retainAudienceCalls;

        await act(async () => {
            for (let i = 0; i < 50; i += 1) {
                const prev = storage.getState().sessions;
                const next = { ...prev, 's-other': { ...other, updatedAt: 1000 + i } };
                markChangedStorageKeys(next, prev, ['s-other']);
                storage.setState({ sessions: next });
            }
        });

        expect(selectorSpyCounts.createRouteScopeCalls - routeCallsAfterMount).toBe(0);
        expect(selectorSpyCounts.retainAudienceCalls - audienceCallsAfterMount).toBe(0);

        // Verify a real change to s-target still propagates!
        await act(async () => {
            const prev = storage.getState().sessions;
            const next = { ...prev, 's-target': { ...target, serverId: 'home-2' } };
            markChangedStorageKeys(next, prev, ['s-target']);
            storage.setState({ sessions: next });
        });
        expect(routeHook.getCurrent().resolvedServerId).toBe('home-2');

        await routeHook.unmount();
        await audienceHook.unmount();
    });

    it('isolates useSessionAppearance and useWorkflowAttentionSource from unrelated sibling keys in their maps', async () => {
        const ownHook = await renderHook(() => useSessionOwnAppearanceColor('home-1', 's-target'));
        const supHook = await renderHook(() => useSessionAppearancesSupported('home-1'));
        const wfHook = await renderHook(() => useWorkflowAttentionSource(), {
            wrapper: ({ children }: { children?: React.ReactNode }) => (
                React.createElement(WorkflowAttentionSourceProvider, null, children)
            ),
        });

        let ownKeyReads = 0;
        let supKeyReads = 0;
        let wfKeyReads = 0;

        await act(async () => {
            for (let i = 0; i < 50; i += 1) {
                const prevApp = storage.getState().sessionOrganizationAppearancesBySessionKey;
                const nextApp = new Proxy({ ...prevApp, [`home-1:s-other-${i}`]: { display: null, displayState: 'ready' } as never }, {
                    get(obj, prop, receiver) {
                        if (typeof prop === 'string' && prop.includes('s-target')) ownKeyReads += 1;
                        return Reflect.get(obj, prop, receiver);
                    },
                });
                markChangedStorageKeys(nextApp, prevApp, [`home-1:s-other-${i}`]);

                const prevSup = storage.getState().sessionOrganizationSessionAppearancesSupportedByServerId;
                const nextSup = new Proxy({ ...prevSup, [`home-other-${i}`]: true }, {
                    get(obj, prop, receiver) {
                        if (prop === 'home-1') supKeyReads += 1;
                        return Reflect.get(obj, prop, receiver);
                    },
                });
                markChangedStorageKeys(nextSup, prevSup, [`home-other-${i}`]);

                const prevWf = storage.getState().artifactWorkflowPublicationArtifactsByRunId;
                const nextWf = new Proxy({ ...prevWf, [`run-other-${i}`]: {} }, {
                    get(obj, prop, receiver) {
                        if (prop === 'run-target') wfKeyReads += 1;
                        return Reflect.get(obj, prop, receiver);
                    },
                });
                markChangedStorageKeys(nextWf, prevWf, [`run-other-${i}`]);

                storage.setState({
                    sessionOrganizationAppearancesBySessionKey: nextApp,
                    sessionOrganizationSessionAppearancesSupportedByServerId: nextSup,
                    artifactWorkflowPublicationArtifactsByRunId: nextWf,
                });
            }
        });

        expect(ownKeyReads).toBe(0);
        expect(supKeyReads).toBe(0);
        expect(wfKeyReads).toBe(0);

        await ownHook.unmount();
        await supHook.unmount();
        await wfHook.unmount();
    });
});
