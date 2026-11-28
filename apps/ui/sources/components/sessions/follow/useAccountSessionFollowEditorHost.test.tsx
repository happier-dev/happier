import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderHook } from '@/dev/testkit';
import { serveActionHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { buildServerFeaturesResponse } from '@/hooks/server/serverFeaturesTestUtils';
import { getServerFeaturesSnapshot, resetServerFeaturesClientForTests } from '@/sync/api/capabilities/serverFeaturesClient';
import { getStorage } from '@/sync/domains/state/storage';
import { useAccountSessionFollowEditorHost } from './useAccountSessionFollowEditorHost';
import { openFollowNotificationSettings } from './openFollowNotificationSettings';

const platformState = vi.hoisted(() => ({ width: 390, height: 844 }));
const navigation = vi.hoisted(() => ({ push: vi.fn() }));

// Device geometry and router are platform boundaries; feature decisions and host logic remain real.
vi.mock('react-native', async () => {
    const { createReactNativeNativeMock } = await import('@/dev/testkit/mocks/reactNative');
    const native = await createReactNativeNativeMock({ platformOS: 'ios' }, {
        useWindowDimensions: () => platformState,
    });
    return { ...native, Dimensions: { ...native.Dimensions, get: () => ({ ...platformState, scale: 1, fontScale: 1 }) } };
});
vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({ router: { push: navigation.push } }).module;
});

const initialState = getStorage().getState();
installDisconnectedServerSocketBoundary();
let homes: Awaited<ReturnType<typeof serveActionHomes>> | undefined;

beforeEach(() => {
    resetServerFeaturesClientForTests();
    getStorage().setState(initialState, true);
    navigation.push.mockReset();
    platformState.width = 390;
    platformState.height = 844;
});
afterEach(async () => { await homes?.dispose(); homes = undefined; vi.unstubAllGlobals(); });

async function prepareHomes(following: unknown) {
    homes = await serveActionHomes({ homes: [
        { key: 'target', serverUrl: 'https://target-follow.example', accountId: 'alice', currentAccount: true },
        { key: 'active', serverUrl: 'https://active-follow.example', accountId: 'alice', currentAccount: true },
    ], route: request => {
        if (request.path !== '/v1/features') return undefined;
        const response = buildServerFeaturesResponse();
        return new Response(JSON.stringify({
                ...response,
                features: {
                    ...response.features,
                    sessions: {
                        ...response.features.sessions,
                        enabled: true,
                        following: request.home === 'target' ? following : { enabled: true },
                    },
                },
            }), { status: 200, headers: { 'content-type': 'application/json' } });
    } });
    const { active, target } = homes.homes;
    await getServerFeaturesSnapshot({ serverId: target.id, force: true });
    return { active, target };
}

describe('shared Account Session Follow editor host', () => {
    it('opens notification settings for an established exact Home and never falls back from a missing profile', async () => {
        const { active } = await prepareHomes({ enabled: true });
        const opened: string[] = [];
        await openFollowNotificationSettings({ serverId: active.id, navigate: () => opened.push(active.id) });
        await openFollowNotificationSettings({ serverId: 'missing-home', navigate: () => opened.push('missing-home') });
        expect(opened).toEqual([active.id]);
    });
    it('opens a full-height detail destination for the selected Home without changing it to the active Home', async () => {
        const { active, target } = await prepareHomes({ enabled: true });
        const hook = await renderHook(() => useAccountSessionFollowEditorHost({ serverId: target.id, sessionId: 'same-id' }));
        expect(hook.getCurrent().enabled).toBe(true);
        await act(async () => hook.getCurrent().openEditor({ address: { serverId: active.id, sessionId: 'same-id' } }));
        expect(navigation.push).not.toHaveBeenCalled();
        await act(async () => hook.getCurrent().openEditor({ address: { serverId: target.id, sessionId: 'same-id' }, archived: true }));
        const href = new URL(String(navigation.push.mock.calls[0]?.[0]), 'https://client.example');
        expect(href.pathname).toBe('/session/same-id/follow');
        expect(href.searchParams.get('serverId')).toBe(target.id);
        expect(href.searchParams.get('archived')).toBe('1');
        await hook.unmount();
    });

    it.each([undefined, { enabled: 'true' }, { enabled: false }])('hides Follow when the target Home feature is missing, malformed, or disabled', async (following) => {
        const { target } = await prepareHomes(following);
        const hook = await renderHook(() => useAccountSessionFollowEditorHost({ serverId: target.id, sessionId: 'same-id' }));
        expect(hook.getCurrent().enabled).toBe(false);
        await act(async () => hook.getCurrent().openEditor({ address: { serverId: target.id, sessionId: 'same-id' } }));
        expect(navigation.push).not.toHaveBeenCalled();
        expect(hook.getCurrent().editor).toBeNull();
        await hook.unmount();
    });

    it('keeps wide-screen editing anchored and delegates keyboard focus return to the canonical popover', async () => {
        platformState.width = 1280;
        const { target } = await prepareHomes({ enabled: true });
        const hook = await renderHook(() => useAccountSessionFollowEditorHost({ serverId: target.id, sessionId: 'same-id' }));
        let settled = false;
        expect(hook.getCurrent().enabled).toBe(true);
        let pending: Promise<void>;
        await act(async () => {
            pending = Promise.resolve(hook.getCurrent().openEditor({ address: { serverId: target.id, sessionId: 'same-id' } }))
                .then(() => { settled = true; });
        });
        expect(settled).toBe(false);
        expect(navigation.push).not.toHaveBeenCalled();
        const editor = hook.getCurrent().editor;
        expect(React.isValidElement(editor)).toBe(true);
        // The control places its parts in the one Follow panel, anchored to the trigger it returns focus to.
        const panel = editor?.props.frame({ title: 'Follow it', subtitle: 'How much', mark: null, body: null, footer: null });
        expect(panel?.props).toMatchObject({
            anchorRef: hook.getCurrent().anchorRef,
            focusReturnRef: hook.getCurrent().triggerRef,
            title: 'Follow it',
        });
        await act(async () => panel?.props.onRequestClose());
        await pending!;
        expect(settled).toBe(true);
        expect(hook.getCurrent().editor).toBeNull();
        await hook.unmount();
    });
});
