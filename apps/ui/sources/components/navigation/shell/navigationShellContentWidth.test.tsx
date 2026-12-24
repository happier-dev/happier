import React from 'react';
import { act } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { PAGE_COLUMN_MAX_WIDTH_PX } from '@/components/ui/layout/contentWidthMode';
import { installNavigationShellCommonModuleMocks } from './navigationShellTestHelpers';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

/**
 * Instrumented scroll owner: the width preference must reach the scroll
 * container without replacing it, so the user keeps their scroll position.
 */
const scrollOwner = vi.hoisted(() => ({ mounts: 0 }));

/** Reactive stand-in for the persisted `uiContentWidthMode` local setting. */
const contentWidthSetting = vi.hoisted(() => {
    const listeners = new Set<() => void>();
    const state = { mode: 'compact' as 'compact' | 'medium' | 'full' };
    return {
        state,
        subscribe: (listener: () => void) => {
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        },
        emit: () => {
            for (const listener of listeners) listener();
        },
    };
});

installNavigationShellCommonModuleMocks({
    reactNative: async () => {
        const ReactModule = await import('react');
        const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
        return createReactNativeWebMock({
            View: 'View',
            Text: 'Text',
            ScrollView: ({ children, ...props }: any) => {
                ReactModule.useEffect(() => {
                    scrollOwner.mounts += 1;
                }, []);
                return ReactModule.createElement('ScrollView', props, children);
            },
            Pressable: ({ children, ...props }: any) => React.createElement('Pressable', props, children),
            ActivityIndicator: 'ActivityIndicator',
        });
    },
    // The Inbox and Friends read the real, empty store.
    storage: async (importOriginal) => await importOriginal(),
});

vi.mock('@/sync/store/settingsReadHooks', async (importOriginal) => {
    const ReactModule = await import('react');
    return {
        ...await importOriginal<typeof import('@/sync/store/settingsReadHooks')>(),
        useLocalSetting: ((key: string) => {
            const mode = ReactModule.useSyncExternalStore(
                contentWidthSetting.subscribe,
                () => contentWidthSetting.state.mode,
            );
            return key === 'uiContentWidthMode' ? mode : undefined;
        }) as typeof import('@/sync/store/settingsReadHooks')['useLocalSetting'],
    };
});

// The Inbox's scroll owner is the shared windowed list, drawn as it is.
vi.mock('@/components/ui/lists/VirtualizedItemList', async (importOriginal) => {
    const ReactModule = await import('react');
    const actual = await importOriginal<typeof import('@/components/ui/lists/VirtualizedItemList')>();
    return { ...actual, VirtualizedItemList: (props: React.ComponentProps<typeof actual.VirtualizedItemList>) => {
        ReactModule.useEffect(() => { scrollOwner.mounts += 1; }, []);
        return ReactModule.createElement(actual.VirtualizedItemList, props);
    } };
});
vi.mock('expo-image', () => ({ Image: 'Image' }));
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons', Octicons: 'Octicons' }));
vi.mock('@/track', () => ({ trackFriendsProfileView: vi.fn(), trackFriendsSearch: vi.fn() }));
vi.mock('@/components/ui/text/Text', () => ({ Text: 'Text' }));
vi.mock('@/components/ui/lists/ItemGroup', () => ({
    ItemGroup: ({ children, title }: any) => React.createElement('ItemGroup', { title }, children),
}));
vi.mock('@/components/ui/lists/Item', () => ({ Item: 'Item' }));
vi.mock('@/components/ui/cards/UserCard', () => ({ UserCard: 'UserCard' }));
vi.mock('@/components/account/RecoveryKeyReminderBanner', () => ({
    RecoveryKeyReminderBanner: 'RecoveryKeyReminderBanner',
}));
vi.mock('@/components/navigation/Header', async (importOriginal) => ({ ...await importOriginal<typeof import('@/components/navigation/Header')>(), Header: 'Header' }));
vi.mock('@/components/inbox/cards/FeedItemCard', () => ({ FeedItemCard: 'FeedItemCard' }));
vi.mock('@/components/inbox/cards/ApprovalInboxCard', () => ({ ApprovalInboxCard: 'ApprovalInboxCard' }));
vi.mock('@/components/friends/RequireFriendsIdentityForFriends', () => ({
    RequireFriendsIdentityForFriends: ({ children }: any) => children,
}));
vi.mock('@/hooks/server/useFriendsIdentityReadiness', () => ({
    useFriendsIdentityReadiness: () => ({ isReady: true }),
}));
vi.mock('@/hooks/server/useFriendsEnabled', () => ({ useFriendsEnabled: () => false }));
vi.mock('@/utils/platform/responsive', async (importOriginal) => ({ ...await importOriginal<typeof import('@/utils/platform/responsive')>(), useIsTablet: () => false, useDeviceType: () => 'tablet' }));

async function setContentWidthMode(mode: 'compact' | 'medium' | 'full'): Promise<void> {
    await act(async () => {
        contentWidthSetting.state.mode = mode;
        contentWidthSetting.emit();
    });
}

// The first Inbox import initializes the full page graph; keep it outside assertion deadlines.
const { InboxView } = await import('./InboxView');

describe('navigation shell surfaces follow the content-width setting', () => {
    beforeEach(() => {
        scrollOwner.mounts = 0;
        contentWidthSetting.state.mode = 'compact';
    });

    it('fits the Inbox work column to the content-width preference without remounting its scroll owner', async () => {
        const { HappierPageHeader } = await import('@happier-dev/plugin-ui/presentation');

        const tree = (await renderScreen(<InboxView />)).tree;
        const readColumnWidth = () => tree.root.findByType(HappierPageHeader).props.columnMaxWidthPx;
        // ItemList lets the scroll owner fill the screen; its page children own the measure. The Inbox
        // is a page of work rows with inline answers (lab `inbox-I1`), so it takes the wide column. A
        // page column is a fixed role: the content-width preference neither narrows nor widens it.
        const wide = PAGE_COLUMN_MAX_WIDTH_PX.wide;
        // While the list's code loads, the header already stands on that column.
        expect(readColumnWidth()).toBe(wide);
        await vi.waitFor(() => expect(scrollOwner.mounts).toBe(1), { timeout: 20_000 });
        expect(readColumnWidth()).toBe(wide);

        await setContentWidthMode('medium');
        expect(readColumnWidth()).toBe(wide);

        await setContentWidthMode('full');
        expect(readColumnWidth()).toBe(wide);

        // The preference must reach the container in place, not by replacing it.
        expect(scrollOwner.mounts).toBe(1);
    });

    it('keeps Friends on its page column through a changed content-width preference without remounting the scroll owner', async () => {
        const { FriendsView } = await import('./FriendsView');
        const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
        const { HappierPageHeader } = await import('@happier-dev/plugin-ui/presentation');

        const tree = (await renderScreen(<InjectedAuthProvider credentials={null}><FriendsView /></InjectedAuthProvider>)).tree;
        const readColumnWidth = () => tree.root.findByType(HappierPageHeader).props.columnMaxWidthPx;
        // Friends is a page of rows, so it takes the reading column whatever the preference says.
        expect(readColumnWidth()).toBe(PAGE_COLUMN_MAX_WIDTH_PX.reading);
        expect(scrollOwner.mounts).toBe(1);

        await setContentWidthMode('medium');
        expect(readColumnWidth()).toBe(PAGE_COLUMN_MAX_WIDTH_PX.reading);

        expect(scrollOwner.mounts).toBe(1);
    });
});
