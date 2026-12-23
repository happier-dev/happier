import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { renderScreen, standardCleanup } from '@/dev/testkit';

import { installPromptRegistriesCommonModuleMocks } from '@/components/settings/prompts/registries/promptRegistriesScreenTestHelpers';

installPromptRegistriesCommonModuleMocks({ storage: original => original() });
vi.mock('expo-router/build/react-navigation/native/index', async () => (await import('@/dev/testkit/mocks/reactNavigation')).createReactNavigationNativeMock());

const { StoreKindFrameBody } = await import('./StoreKindPage');
const { StoreListingPaneOpenContext } = await import('./StoreListing');
const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
const { Text } = await import('@/components/ui/text/Text');

afterEach(standardCleanup);

const head = (paneOpen: boolean) => (
    <AppPaneProvider>
        <StoreListingPaneOpenContext.Provider value={paneOpen}>
            <StoreKindFrameBody kind="app" title="Apps" description="Apps you can deploy." search="Search apps" stacked={false}
                scoped createEntry={null} scopeChip={null} query="" onQueryChange={() => {}}
                registrySelect={<Text testID="store.kind.app.catalog">All catalogs</Text>}>
                {null}
            </StoreKindFrameBody>
        </StoreListingPaneOpenContext.Provider>
    </AppPaneProvider>
);

// UI refinements 2026-11-18 (Store toolbar): with a listing beside it the head keeps one toolbar row; the catalog choice
// is the search filter menu's Source condition, so it leaves the band.
it('keeps the catalog choice in the band only while no listing stands beside the directory', async () => {
    const closed = await renderScreen(head(false));
    expect(closed.findByTestId('store.kind.app.catalog')).not.toBeNull();
    await closed.unmount();
    const open = await renderScreen(head(true));
    expect(open.findByTestId('store.kind.app.catalog')).toBeNull();
});

/** Whether a React element tree, as passed in props, holds an element with this testID. */
function holds(node: React.ReactNode, testID: string): boolean {
    if (Array.isArray(node)) return node.some(child => holds(child, testID));
    if (!React.isValidElement<{ testID?: string; children?: React.ReactNode }>(node)) return false;
    return node.props.testID === testID || holds(node.props.children, testID);
}

// DESIGN-ACCEPT-STORE-S10-1218 fix 6: the project scope is the chip under the title (S40 "scope below title"), at every
// width; the header's controls hold only the kind's one create entry.
it.each([false, true])('puts the scope chip under the title and the create entry on the title row (phone: %s)', async (stacked) => {
    const screen = await renderScreen(
        <AppPaneProvider>
            <StoreListingPaneOpenContext.Provider value={false}>
                <StoreKindFrameBody kind="app" title="Apps" description="Apps you can deploy." search="Search apps" stacked={stacked}
                    scoped createEntry={<Text testID="store.kind.app.newApp">New app</Text>}
                    scopeChip={<Text testID="store.projectScope">All projects</Text>} query="" onQueryChange={() => {}}
                    registrySelect={<Text testID="store.kind.app.catalog">All catalogs</Text>}>
                    {null}
                </StoreKindFrameBody>
            </StoreListingPaneOpenContext.Provider>
        </AppPaneProvider>,
    );
    // The memoised head is the outermost node carrying its testID.
    const header = screen.root.findAll(node => node.props.testID === 'store.kind.app.header' && 'title' in node.props)[0];
    expect(header).toBeDefined();
    expect(holds(header!.props.band, 'store.projectScope')).toBe(true);
    expect(holds(header!.props.actions, 'store.projectScope')).toBe(false);
    expect(holds(header!.props.actions, 'store.kind.app.newApp')).toBe(true);
    expect(holds(header!.props.band, 'store.kind.app.newApp')).toBe(false);
});
