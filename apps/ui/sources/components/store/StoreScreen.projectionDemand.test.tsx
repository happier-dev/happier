import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';

const routerMock = vi.hoisted(() => ({
    params: { view: 'jobs' } as Record<string, string>,
}));

vi.mock('@/components/appShell/workspace/destinationRoute', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/components/appShell/workspace/destinationRoute')>();
    return {
        ...actual,
        useIsFocused: () => true,
        useLocalSearchParams: () => routerMock.params,
        usePathname: () => '/plugins',
        useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn(), canGoBack: () => false }),
    };
});

vi.mock('./catalog/useStoreOpenReference', () => ({
    useStoreOpenReference: () => vi.fn(),
    useOpenStoreCategory: () => vi.fn(),
}));

const demandCalls = vi.hoisted(() => [] as Array<Readonly<{ presents?: string; sections?: readonly string[] }>>);
vi.mock('@/components/plugins/surfaces/PluginSurfaceProjectionDemand', () => ({
    PluginSurfaceProjectionDemand: (props: Readonly<{ presents?: string; sections?: readonly string[] }>) => {
        demandCalls.push({ presents: props.presents, sections: props.sections });
        return null;
    },
}));

vi.mock('@/registries/useRegistryItems', () => ({
    useRegistryItems: () => ({ items: [], loading: false, error: null, sourceFailures: [] }),
}));

vi.mock('@/registries/useRegistrySuggestions', () => ({
    useRegistryCuration: () => ({ curation: [], loading: false, error: null, sourceFailures: [], layout: { kind: 'ready' } }),
}));

vi.mock('@/components/settings/plugins/model/useStoreProjectScope', () => ({
    useStoreProjectScope: () => ({ project: null }),
    useAdmittedStoreProject: () => ({ project: null }),
}));

vi.mock('@/components/settings/plugins/model/useStoreMachineScope', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/components/settings/plugins/model/useStoreMachineScope')>();
    return {
        ...actual,
        StoreMachineSelectionProvider: (props: Readonly<{ children: React.ReactNode }>) => <>{props.children}</>,
        useStoreMachineScope: () => null,
        useStoreBrowserProfileScope: () => null,
    };
});

vi.mock('@/sync/store/settingsWriters', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/sync/store/settingsWriters')>();
    return {
        ...actual,
        useAccountSettingsScope: () => ({ serverId: 'srv-1', accountId: 'acct-1' }),
    };
});

vi.mock('@/sync/store/hooks', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/sync/store/hooks')>();
    const lifetime = {
        scope: { serverId: 'srv-1', accountId: 'acct-1' },
        isCurrent: () => true,
        onRetire: () => ({ dispose: () => undefined }),
    };
    return {
        ...actual,
        useActiveServerAccountScopeLifetime: () => lifetime,
    };
});

vi.mock('@/components/ui/presentation/PluginSurfaceFocusEligibility', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/components/ui/presentation/PluginSurfaceFocusEligibility')>();
    return {
        ...actual,
        useLayoutPresentationActive: () => true,
    };
});

const { StoreDiscoverRegistryIdentityScope } = await import('./catalog/StoreDiscoverRegistryIdentityScope');
const { StoreRegistryIdentityProvider } = await import('./catalog/StoreRegistryIdentity');
const { StoreDiscover } = await import('./StoreDiscover');
const { StoreScreen } = await import('./StoreScreen');
const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');

afterEach(() => {
    standardCleanup();
    demandCalls.length = 0;
});

describe('StoreScreen and StoreDiscover projection demand & identity scope', () => {
    it('flattens StoreDiscoverRegistryIdentityScope to a single StoreRegistryIdentityProvider', async () => {
        const screen = await renderScreen(
            <StoreDiscoverRegistryIdentityScope
                items={[
                    { title: 'Item A', reference: { type: 'registryItem', kind: 'app', sourceId: 'src-1', itemId: 'item-a' } },
                    { title: 'Item B', reference: { type: 'registryItem', kind: 'plugin', sourceId: 'src-2', itemId: 'item-b' } },
                ]}
                presented
            >
                <React.Fragment />
            </StoreDiscoverRegistryIdentityScope>,
        );
        try {
            const providers = screen.tree.root.findAllByType(StoreRegistryIdentityProvider);
            expect(providers).toHaveLength(1);
        } finally {
            await screen.unmount();
        }
    });

    it('defaults StoreDiscover sections to scoped STORE_DISCOVER_SECTIONS', async () => {
        const screen = await renderScreen(
            <StoreDiscover demand={{ presented: true }} project={null}>
                {() => null}
            </StoreDiscover>,
        );
        try {
            expect(demandCalls).toHaveLength(1);
            expect(Array.isArray(demandCalls[0]?.sections)).toBe(true);
            expect((demandCalls[0]?.sections?.length ?? 0)).toBeGreaterThan(0);
        } finally {
            await screen.unmount();
        }
    });

    it('mounts only one scoped PluginSurfaceProjectionDemand on StoreJobsPage instead of duplicate unscoped demand', async () => {
        routerMock.params = { view: 'jobs' };
        const screen = await renderScreen(<AppPaneProvider><StoreScreen /></AppPaneProvider>);
        try {
            expect(demandCalls).toHaveLength(1);
            expect(Array.isArray(demandCalls[0]?.sections)).toBe(true);
        } finally {
            await screen.unmount();
        }
    });
});
