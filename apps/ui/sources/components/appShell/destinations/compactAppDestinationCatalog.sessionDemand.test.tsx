import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderHook } from '@/dev/testkit';
import { createSessionListRenderableSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { getActiveServerSnapshot, upsertAndActivateServer } from '@/sync/domains/server/serverRuntime';
import { publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { storage } from '@/sync/domains/state/storage';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { t } from '@/text';
import { isSessionListRowVisible, resetSessionSurfaceVisibilityForTests } from '@/sync/domains/session/sessionSurfaceVisibility';

const hydrateSessionListRows = vi.hoisted(() => vi.fn(async (_addresses: readonly { serverId: string; sessionId: string }[]) => undefined));
const refreshArtifactsByIds = vi.hoisted(() => vi.fn(async (_ids: readonly string[]): Promise<void> => undefined));
vi.mock('@/sync/sync', () => ({ sync: { hydrateSessionListRows, refreshArtifactsByIds } }));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

import { resolveCompactAppDestinations, resolveDestinationRefFromHref, useDestinationInstanceTitles } from './compactAppDestinationCatalog';
import { WorkspaceNavigationProvider, type WorkspaceNavigationContextValue } from '../workspace/WorkspaceNavigationContext';
import { createWorkspaceState, reduceWorkspaceState } from '../workspace/workspaceState';

const scope = { serverId: 'home-a', accountId: 'account-a' };
const catalog = resolveCompactAppDestinations({ pages: [], builtins: { externalSessions: false, inbox: true, workflows: false, friends: false } });

afterEach(() => {
    hydrateSessionListRows.mockClear();
    refreshArtifactsByIds.mockReset();
    resetSessionSurfaceVisibilityForTests();
    storage.setState(storage.getInitialState(), true);
});

describe('Session tab titles', () => {
    it('demand the content of the restored Sessions they name, so an undecided Session is not titled as locked', async () => {
        storage.getState().activateProfileScope(scope);
        storage.setState({ sessionListRowsByServerId: { [scope.serverId]: {
            undecided: createSessionListRenderableSessionFixture({ id: 'undecided', encryptionMode: 'e2ee', encryptedContentAvailability: undefined }),
            settled: createSessionListRenderableSessionFixture({ id: 'settled', encryptionMode: 'e2ee', encryptedContentAvailability: 'ready' }),
        } } });
        const entries = ['/session/undecided?serverId=home-a', '/session/settled?serverId=home-a'].map((href, index) => {
            const ref = resolveDestinationRefFromHref(catalog, href);
            if (!ref) throw new Error(`Unregistered fixture destination: ${href}`);
            return { key: String(index), ref };
        });

        const hook = await renderHook(() => useDestinationInstanceTitles(catalog, entries));

        expect(hydrateSessionListRows.mock.calls.flatMap(([addresses]) => addresses.map(address => address.sessionId))).toEqual(['undecided']);
        expect(isSessionListRowVisible('undecided', scope.serverId)).toBe(true);
        await hook.unmount();
        expect(isSessionListRowVisible('undecided', scope.serverId)).toBe(false);
    });

    it('leave the focused Session page to acquire its own Session, so a deep link reads it once', async () => {
        storage.getState().activateProfileScope(scope);
        let state = createWorkspaceState({ id: 'focused', target: { kind: 'session', params: { id: 'focused', serverId: 'home-a' } }, pinned: false, preview: false });
        const groupId = state.focusedGroupId;
        state = reduceWorkspaceState(state, { type: 'openTab', groupId,
            tab: { id: 'restored', target: { kind: 'session', params: { id: 'restored', serverId: 'home-a' } }, pinned: false, preview: false } });
        state = reduceWorkspaceState(state, { type: 'activateTab', groupId, tabId: 'focused' });
        const value = {
            active: true, state, canGoBack: false, canGoForward: false,
            openHref: () => false, activateTab: () => {}, closeTab: () => {}, closeTabs: () => {},
            dispatch: () => {}, navigationForTab: () => ({ push: () => {}, replace: () => {}, back: () => {} }),
            registerBackStep: () => () => {}, back: () => {}, forward: () => {},
        } satisfies WorkspaceNavigationContextValue;
        const entries = ['focused', 'restored'].map(key => ({ key, ref: state.tabs[key].target }));

        const hook = await renderHook(() => useDestinationInstanceTitles(catalog, entries), {
            wrapper: ({ children }) => <WorkspaceNavigationProvider value={value}>{children}</WorkspaceNavigationProvider>,
        });

        expect(state.groups[groupId].activeTabId).toBe('focused');
        expect(hydrateSessionListRows.mock.calls.flatMap(([addresses]) => addresses.map(address => address.sessionId))).toEqual(['restored']);
        await hook.unmount();
    });
});

describe('Artifact tab titles', () => {
    const row = (id: string, title: string) => ({ id, isDecrypted: true, title, header: { kind: 'doc.v1', v: 1 },
        createdAt: 1, updatedAt: 1, headerVersion: 1, bodyVersion: 1, seq: 1 }) as unknown as DecryptedArtifact;
    const entriesFor = (...ids: string[]) => ids.map(id => {
        const ref = resolveDestinationRefFromHref(catalog, `/artifacts/${id}?serverId=${getActiveServerSnapshot().serverId}`);
        if (!ref) throw new Error(`Unregistered fixture destination: ${id}`);
        return { key: id, ref };
    });
    const activateHome = async () => {
        await upsertAndActivateServer({ serverUrl: 'https://home-a.example.test', scope: 'device' });
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
        storage.getState().activateProfileScope({ serverId: getActiveServerSnapshot().serverId, accountId: scope.accountId });
    };
    const settle = () => act(async () => { await vi.dynamicImportSettled(); });

    it('are read for the tabs a strip has mounted, and a deleted one says so', async () => {
        await activateHome();
        refreshArtifactsByIds.mockImplementation(async () => { storage.getState().applyArtifacts([row('kept', 'Weekend itinerary')]); });
        const entries = entriesFor('kept', 'deleted', 'offscreen');
        const mounted = new Set(['kept', 'deleted']);

        const hook = await renderHook(() => useDestinationInstanceTitles(catalog, entries, mounted));
        await settle();

        expect(new Set(refreshArtifactsByIds.mock.calls.flatMap(([ids]) => ids))).toEqual(new Set(['kept', 'deleted']));
        expect([...hook.getCurrent()]).toEqual([['kept', 'Weekend itinerary'], ['deleted', t('artifacts.notFound')]]);

        await act(async () => { storage.getState().applyArtifacts([row('deleted', 'Back again')]); });
        expect(hook.getCurrent().get('deleted')).toBe('Back again');
        await hook.unmount();
    });

    it('never call an entry deleted because its read failed', async () => {
        await activateHome();
        refreshArtifactsByIds.mockRejectedValue(new Error('offline'));
        const entries = entriesFor('unreached');
        const hook = await renderHook(() => useDestinationInstanceTitles(catalog, entries));
        await settle();
        expect(refreshArtifactsByIds).toHaveBeenCalledTimes(1);
        expect(hook.getCurrent().has('unreached')).toBe(false);
        await hook.unmount();
    });

    it('are read again when the Home is back, only where the read failed', async () => {
        await activateHome();
        refreshArtifactsByIds.mockRejectedValueOnce(new Error('offline'));
        const hook = await renderHook(() => useDestinationInstanceTitles(catalog, entriesFor('unreached')));
        await settle();
        expect(hook.getCurrent().has('unreached')).toBe(false);

        refreshArtifactsByIds.mockImplementation(async () => { storage.getState().applyArtifacts([row('unreached', 'Weekend itinerary')]); });
        const { serverId } = getActiveServerSnapshot();
        await act(async () => { publishHomeAccountChange(serverId, undefined, { source: 'connected', changesCatchUp: true, firstConnect: true }); });
        await settle();
        expect(hook.getCurrent().get('unreached')).toBe('Weekend itinerary');

        await act(async () => { publishHomeAccountChange(serverId, undefined, { source: 'connected', changesCatchUp: true }); });
        await settle();
        expect(refreshArtifactsByIds).toHaveBeenCalledTimes(2);
        await hook.unmount();
    });

    it('leave the focused page to read its own entry', async () => {
        await activateHome();
        const entries = entriesFor('focused', 'restored');
        let state = createWorkspaceState({ id: 'focused', target: entries[0]!.ref, pinned: false, preview: false });
        const groupId = state.focusedGroupId;
        state = reduceWorkspaceState(state, { type: 'openTab', groupId, tab: { id: 'restored', target: entries[1]!.ref, pinned: false, preview: false } });
        state = reduceWorkspaceState(state, { type: 'activateTab', groupId, tabId: 'focused' });
        const value = {
            active: true, state, canGoBack: false, canGoForward: false,
            openHref: () => false, activateTab: () => {}, closeTab: () => {}, closeTabs: () => {},
            dispatch: () => {}, navigationForTab: () => ({ push: () => {}, replace: () => {}, back: () => {} }),
            registerBackStep: () => () => {}, back: () => {}, forward: () => {},
        } satisfies WorkspaceNavigationContextValue;
        const hook = await renderHook(() => useDestinationInstanceTitles(catalog, entries), {
            wrapper: ({ children }) => <WorkspaceNavigationProvider value={value}>{children}</WorkspaceNavigationProvider>,
        });
        await settle();
        expect(refreshArtifactsByIds.mock.calls.flatMap(([ids]) => ids)).toEqual(['restored']);
        await hook.unmount();
    });
});
