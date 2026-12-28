import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';
import { createDeferred, pressTestInstanceAsync, renderScreen } from '@/dev/testkit';
import { CompactSearchField } from '@/components/ui/forms/CompactSearchField';
import { buildServerFeaturesResponse } from '@/hooks/server/serverFeaturesTestUtils';
import { getStorage } from '@/sync/domains/state/storage';
import { installRouteRootCommonModuleMocks } from '../../routeRootTestHelpers';
import { installRealActionExecutorModuleLoader, serveActionHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { initializeRealAppRuntimeForTests } from '@/dev/testkit/harness/realAppRuntimeHarness';


(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

installRouteRootCommonModuleMocks({
    reactNative: async () => {
        const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
        return createReactNativeWebMock({
            FlatList: ({ data, renderItem, ItemSeparatorComponent, keyExtractor }: any) => (
                <>
                    {(data ?? []).map((item: any, index: number) => (
                        <React.Fragment key={keyExtractor ? keyExtractor(item, index) : String(item?.id ?? index)}>
                            {renderItem({ item, index })}
                            {ItemSeparatorComponent ? <ItemSeparatorComponent /> : null}
                        </React.Fragment>
                    ))}
                </>
            ),
        });
    },
    router: async () => {
        const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
        return createExpoRouterMock({
            router: { push: () => {}, replace: hoisted.replace },
        }).module;
    },
    modal: async () => {
        const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
        return createModalModuleMock({
            spies: {
                alert: async () => {},
            },
        }).module;
    },
});

vi.mock('@/auth/context/AuthContext', () => ({
    useAuth: () => ({ credentials: hoisted.credentials }),
}));

vi.mock('@/components/friends/RequireFriendsIdentityForFriends', () => ({
    RequireFriendsIdentityForFriends: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

vi.mock('@/components/ui/keyboardAvoidance', () => ({
    KeyboardAwareScrollView: ({ children, ...props }: any) =>
        React.createElement('KeyboardAwareScrollView', props, children),
}));

const hoisted = vi.hoisted(() => {
    const user = {
        id: 'u1',
        timestamp: 0,
        firstName: 'B',
        lastName: null,
        username: 'qa3b8089b',
        avatar: null,
        bio: null,
        publicKey: null,
        linkedProviders: [],
        connectedServices: [],
        status: 'none',
    };
    return { user, replace: vi.fn(), credentials: { token: 't', secret: 's' } };
});

vi.mock('@/components/ui/avatar/Avatar', () => ({
    Avatar: () => null,
}));

await initializeRealAppRuntimeForTests();
const { SearchFriendsScreen } = await import('@/app/(app)/friends/search');

describe('SearchFriendsScreen', () => {
    it.each([true, false])('keeps a pending search route mounted until its Home answers (enabled: %s)', async (enabled) => {
        hoisted.replace.mockClear();
        const featureResponse = createDeferred<void>();
        const homes = await serveActionHomes({ homes: [{ key: 'home', serverUrl: `https://friends-${enabled}.example`,
            accountId: 'viewer', settings: { experiments: true, featureToggles: { 'social.friends': true },
                actionsSettingsV1: { v: 1, approvalWaivedSurfaces: { 'friends.add': ['ui'] } } } }],
            route: async request => {
                if (request.path === '/v1/features' || request.path === '/v1/features/authenticated') {
                    await featureResponse.promise;
                    return Response.json(buildServerFeaturesResponse({ friendsEnabled: enabled }));
                }
                if (request.method === 'POST' && request.path === '/v1/friends/add') {
                    expect(request.accountId).toBe('viewer');
                    expect(request.body).toEqual({ uid: hoisted.user.id });
                    return Response.json({ user: { ...hoisted.user, status: 'requested' } });
                }
                if (request.path === '/v1/user/search') return Response.json({ users: [hoisted.user], nextCursor: null });
                return undefined;
            } });
        const disposeExecutor = await installRealActionExecutorModuleLoader();
        try {
            getStorage().getState().applySettingsLocal({ experiments: true, featureToggles: { 'social.friends': true } });
            const screen = await renderScreen(<SearchFriendsScreen />);
            const searchInputs = () => screen.findAllByType(CompactSearchField);
            await vi.waitFor(() => expect(homes.httpRequests.some(request => request.path.startsWith('/v1/features'))).toBe(true));
            expect(hoisted.replace).not.toHaveBeenCalled();
            expect(searchInputs()).toHaveLength(0);
            await act(async () => { featureResponse.resolve(undefined); });
            if (!enabled) {
                await vi.waitFor(() => expect(hoisted.replace).toHaveBeenCalledWith('/'));
                expect(searchInputs()).toHaveLength(0);
                return;
            }

            await vi.waitFor(() => expect(searchInputs()).toHaveLength(1));
            expect(hoisted.replace).not.toHaveBeenCalled();
            expect(screen.findAllByType('KeyboardAwareScrollView' as any)).toHaveLength(1);
            expect(screen.findAllByType('KeyboardAvoidingView' as any)).toHaveLength(0);
            const addButton = () => screen.tree.findAllByProps({
                accessibilityRole: 'button', accessibilityLabel: 'friends.addFriend',
            })[0];
            await act(async () => { searchInputs()[0]!.props.onChangeText('qa3'); });
            await vi.waitFor(() => expect(addButton()).toBeTruthy());
            await pressTestInstanceAsync(addButton(), 'friends.addFriend');
            expect(screen.getTextContent()).toContain('friends.requestSent');
            expect(homes.requests.filter(request => request.path === '/v1/friends/add')).toHaveLength(1);

            await act(async () => { searchInputs()[0]!.props.onChangeText('qa3b'); });
            await vi.waitFor(() => expect(homes.httpRequests.some(request =>
                request.path === '/v1/user/search' && request.url.searchParams.get('query') === 'qa3b')).toBe(true));
            await vi.waitFor(() => expect(addButton()).toBeTruthy());
            expect(screen.getTextContent()).not.toContain('friends.requestSent');
        } finally {
            featureResponse.resolve(undefined);
            disposeExecutor();
            await homes.dispose();
        }
    });
});
