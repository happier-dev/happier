import * as React from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { PluginProjectionV2Schema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { projectConnectedAccountDescriptorV1 } from '@happier-dev/protocol/connect/connectedAccountUiProjectionV1';

import { Modal } from '@/modal';
import { installConnectedAccountDescriptorProjection, retireConnectedAccountDescriptorProjection } from '@/sync/domains/connectedServices/connectedServiceRegistry';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { publishAppliedActiveServerSnapshot, publishAppliedActiveServerRuntimeAvailability } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { storage } from '@/sync/domains/state/storageStore';
import { renderSettingsView, standardCleanup } from '@/dev/testkit';
import { pluginMarketplaceListingPointer, type PluginMarketplaceCatalogEntry } from '../readPluginMarketplaceCatalog';

vi.mock('expo-router/build/react-navigation/native/index', async () => (await import('@/dev/testkit/mocks/reactNavigation')).createReactNavigationNativeMock());
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({
    View: 'View', Text: 'Text', ScrollView: 'ScrollView',
    Pressable: (props: Readonly<Record<string, unknown>>) => React.createElement('Pressable', props,
        typeof props.children === 'function' ? (props.children as (s: { pressed: boolean }) => React.ReactNode)({ pressed: false }) : props.children as React.ReactNode),
}));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);

const routerPush = vi.hoisted(() => vi.fn());
const routerDismissTo = vi.hoisted(() => vi.fn());
vi.mock('expo-router', () => ({
    useRouter: () => ({ push: routerPush, back: vi.fn(), replace: vi.fn(), dismissTo: routerDismissTo }),
    useLocalSearchParams: () => ({}),
    usePathname: () => '/settings/plugins/listing',
    // A native stack screen's header-options target (the phone bar the page lends its actions to).
    useNavigation: () => ({ setOptions: () => {}, getParent: () => undefined }),
    Stack: Object.assign(() => null, { Screen: () => null }),
}));
vi.mock('@/components/settings/machines/MachineAdministrationTargetSelector', async () => ({
    MachineAdministrationTargetSelector: (await import('@/dev/testkit/mocks/components')).createPassThroughComponent('MachineAdministrationTargetSelector'),
}));

const listing: PluginMarketplaceCatalogEntry = {
    id: 'acme.tools', sourceId: 'marketplace:curated', sourceKind: 'curated', sourceTitle: 'Curated Marketplace',
    reviewStatus: 'approved', updatePolicy: 'allowed', publisher: { id: 'acme', displayName: 'Acme' },
    categories: ['agents'], contributions: ['actions'], links: { homepage: 'https://acme.test' }, executableRealms: ['daemon'],
    platforms: ['linux'], title: 'Acme tools', description: 'Inspect before installing.', version: '0.1.0',
    packageName: '@acme/tools', installable: true, registrySelectionOrigin: null,
};

/**
 * Legacy view-only coverage. Account/source acquisition and native locator/pin
 * contracts run through real owners in PluginRegistryDiscovery.composed.test.tsx.
 */
const state = vi.hoisted(() => ({
    value: null as null | Record<string, unknown>,
}));
vi.mock('../model/usePluginSettingsScreenState', () => ({ usePluginSettingsScreenState: () => state.value }));

function screenState(overrides: Record<string, unknown> = {}) {
    return {
        administrationTargetSelection: { state: { kind: 'selected' }, candidates: [] },
        administrationTargetLabel: { machine: 'Build Mac', server: 'Personal' },
        executionServerId: 'server-a', executionServerIdentityId: 'id-a', executionMachineId: 'machine-1',
        daemonOperationsAvailable: true,
        canRunDiscoverActions: true,
        loadingDiscover: false,
        unresolvedListing: false,
        discoverEntries: [listing],
        installedPluginById: new Map(),
        pluginProjectionById: {},
        isPluginActionInFlight: () => false,
        // No Install has created an approval yet; the listing presents none.
        pluginActionApproval: { approvalId: null, approvalPending: false, serverId: null, approvalSummary: null },
        routineOperationSettlement: null,
        refreshDiscover: vi.fn(),
        runCatalogAction: vi.fn(),
        ...overrides,
    };
}

// The screen's module graph (setup rows, Project scope, Connect sheet) is imported once, outside each case's budget.
let PluginListingScreen: typeof import('./PluginListingScreen').PluginListingScreen;
beforeAll(async () => {
    ({ PluginListingScreen } = await import('./PluginListingScreen'));
}, 600_000);

async function renderListing() {
    return renderSettingsView(<PluginListingScreen sourceId="marketplace:curated" pluginId="acme.tools" />);
}

describe('PluginListingScreen', () => {
    beforeEach(() => { routerPush.mockReset(); });
    afterEach(standardCleanup);

    it('shows the selected listing and installs it on the machine named in the header', async () => {
        state.value = screenState();
        const screen = await renderListing();
        const text = screen.getTextContent();
        expect(text).toContain('Acme tools');
        expect(text).toContain('Inspect before installing.');
        expect(text).toContain('Curated Marketplace');
        expect(text).toContain('Build Mac');
        await act(async () => { screen.pressByTestId('settings.plugins.listing.install'); });
        expect(state.value.runCatalogAction).toHaveBeenCalledWith({ method: 'install', pluginId: 'acme.tools', sourceId: 'marketplace:curated', version: '0.1.0' });
    });

    it('offers Manage instead of Install once the plugin is installed', async () => {
        state.value = screenState({ installedPluginById: new Map([['acme.tools', {}]]) });
        const screen = await renderListing();
        expect(screen.findByTestId('settings.plugins.listing.install')).toBeNull();
        await act(async () => { screen.pressByTestId('settings.plugins.listing.manage'); });
        expect(routerPush).toHaveBeenCalledWith(expect.objectContaining({ params: { pluginId: 'acme.tools' } }));
        expect(state.value.runCatalogAction).not.toHaveBeenCalled();
    });

    it('manages the installed identity for a Git catalog listing', async () => {
        state.value = screenState({
            discoverEntries: [{ ...listing, gitCatalogItemId: 'tools' }],
            installedPluginById: new Map([['imported.vendor-tools', {
                pluginId: 'imported.vendor-tools',
                install: { trust: { distribution: {
                    kind: 'git', catalog: { sourceId: listing.sourceId, itemId: 'tools' },
                } } },
            }]]),
        });
        const screen = await renderListing();
        expect(screen.findByTestId('settings.plugins.listing.install')).toBeNull();
        await act(async () => { screen.pressByTestId('settings.plugins.listing.manage'); });
        expect(routerPush).toHaveBeenCalledWith(expect.objectContaining({ params: { pluginId: 'imported.vendor-tools' } }));
    });

    it('offers a declared setup recipe on the installed listing before any Machine has run it', async () => {
        state.value = screenState({
            installedPluginById: new Map([[listing.id, {}]]),
            pluginProjectionV2: PluginProjectionV2Schema.parse({
                v: 2, generation: 1, agentsById: {}, familiesById: {
                    machineRecipes: { family: 'machineRecipes', entriesById: {
                        'acme.tools/setup-tools': {
                            id: 'acme.tools/setup-tools', pluginId: listing.id, pluginVersion: listing.version,
                            definition: { id: 'setup-tools', revision: 'rev-3', title: 'Set up build tools',
                                inputSchema: { type: 'object', properties: {}, additionalProperties: false }, steps: [] },
                        },
                    } },
                },
            }),
        });
        const screen = await renderListing();
        expect(screen.findByTestId('settings.plugins.listing.manage')).not.toBeNull();
        expect(screen.findByTestId('settings.plugins.listing.setup.progress')).not.toBeNull();
        expect(screen.getTextContent()).toContain('Set up build tools');
        // One "Use on a machine" control carries the recipe's two outcomes (lab round 4), not a second button.
        expect(screen.getTextContent()).toContain('Use on a machine');
        expect(screen.getTextContent()).not.toContain('Add to a preset…');
    });

    it('reconnects the existing signed-out account from the installed plugin setup row', async () => {
        const scope = { serverId: 'server-a', accountId: 'setup-owner' };
        const service = { pluginId: listing.id, localId: 'service' };
        const account = { service, accountId: 'work' };
        const { profile, profileScope } = storage.getState();
        storage.setState({ profileScope: scope, profile: {
            ...profile, id: scope.accountId, connectedAccountGroupsV4: [],
            connectedAccountsV4: [{
                ref: account, status: 'needs_reauth', authenticationModeId: 'oauth',
                revisionSemantics: 'revisioned', credentialRevision: 'csr_cccccccccccccccccccccc',
                configurationReady: true, configurationRevision: null, scopes: [],
            }],
        } });
        publishAppliedActiveServerSnapshot({ serverId: scope.serverId, serverUrl: 'https://setup.invalid', generation: 1 });
        state.value = screenState({
            installedPluginById: new Map([[listing.id, {}]]),
            pluginProjectionV2: PluginProjectionV2Schema.parse({
                v: 2, generation: 1, familiesById: {},
                agentsById: { agent: {
                    id: 'agent', identity: { pluginId: listing.id, localId: 'agent' },
                    connectedAccounts: [{ purpose: 'primary', service, required: true }],
                } },
            }),
        });
        const screen = await renderListing();
        try {
            const stepId = JSON.stringify(['connectedAccount', buildQualifiedPluginContributionKey(service)]);
            await act(async () => { screen.pressByTestId(`settings.plugins.listing.setup.${stepId}.action`); });
            expect(Modal.show).toHaveBeenLastCalledWith(expect.objectContaining({
                props: expect.objectContaining({ request: { scope, service, intent: 'reconnect', account } }),
            }));
        } finally {
            await screen.unmount();
            publishAppliedActiveServerRuntimeAvailability(false);
            storage.setState({ profile, profileScope });
        }
    });

    it('updates What it adds in place once its Setup step settles from the pushed Account profile', async () => {
        const { t } = await import('@/text');
        const scope = { serverId: 'server-a', accountId: 'setup-owner' };
        const service = { pluginId: listing.id, localId: 'service' };
        const account = { service, accountId: 'work' };
        const connected = (status: 'needs_reauth' | 'connected') => [{
            ref: account, status, authenticationModeId: 'oauth', revisionSemantics: 'revisioned' as const,
            credentialRevision: 'csr_cccccccccccccccccccccc', configurationReady: true, configurationRevision: null, scopes: [],
        }];
        const { profile, profileScope } = storage.getState();
        storage.setState({ profileScope: scope, profile: {
            ...profile, id: scope.accountId, connectedAccountGroupsV4: [], connectedAccountsV4: connected('needs_reauth'),
        } });
        publishAppliedActiveServerSnapshot({ serverId: scope.serverId, serverUrl: 'https://setup.invalid', generation: 1 });
        const lifetime = captureActiveServerAccountScopeLifetime()!;
        const descriptor = projectConnectedAccountDescriptorV1({
            descriptor: { id: service.localId, title: 'Acme sign-in', authentication: { defaultModeId: 'oauth', modes: [{
                id: 'oauth', kind: 'oauthAuthorizationCode', callbackUrl: 'http://127.0.0.1:4000/auth/callback',
                pkce: 'required', outcomeReconciliation: 'none',
            }] } },
            pluginId: service.pluginId, serviceId: service.localId, sourceKind: 'curated', provenance: 'first_party',
            availability: { state: 'available', reason: 'ready' }, diagnostics: [],
        });
        installConnectedAccountDescriptorProjection({
            scopeKey: scope.serverId, status: 'ready', descriptors: [descriptor], conflicts: [], errorReason: null,
        }, lifetime);
        state.value = screenState({
            discoverEntries: [{ ...listing, contributions: ['connectedAccountDescriptors'] }],
            installedPluginById: new Map([[listing.id, {}]]),
            pluginProjectionV2: PluginProjectionV2Schema.parse({
                v: 2, generation: 1, familiesById: {},
                agentsById: { agent: {
                    id: 'agent', identity: { pluginId: listing.id, localId: 'agent' },
                    connectedAccounts: [{ purpose: 'primary', service, required: true }],
                } },
            }),
        });
        const screen = await renderListing();
        // The What it adds row (the Item that carries the line), not one of its host nodes.
        const addsLine = () => screen.root.findAll(node => node.props.testID === 'settings.plugins.listing.adds.connectedAccounts'
            && typeof node.props.subtitle === 'string')[0]?.props.subtitle;
        try {
            expect(addsLine()).toBe(t('settingsPlugins.catalog.addsLine.connectedAccounts'));
            // The sign-in finishes elsewhere; the Account profile push is the only input that changes.
            await act(async () => {
                storage.setState({ profile: { ...storage.getState().profile, connectedAccountsV4: connected('connected') } });
            });
            expect(addsLine()).toBe(t('settingsPlugins.surfaces.addsSettledConnected'));
        } finally {
            await screen.unmount();
            retireConnectedAccountDescriptorProjection(lifetime);
            publishAppliedActiveServerRuntimeAvailability(false);
            storage.setState({ profile, profileScope });
        }
    });

    it('words the install consent as one sentence that leads with what it uses, then the declared repository and ref', async () => {
        state.value = screenState({ discoverEntries: [{
            ...listing, contributions: ['connectedAccountDescriptors', 'mcp'],
            gitSource: { locator: 'https://github.com/acme/review-tools', subdirectory: 'plugins/review', ref: 'v2.1.0' },
        }] });
        const screen = await renderListing();
        const consent = screen.findByTestId('settings.plugins.listing.consent')?.props.children;
        const consentText = (Array.isArray(consent) ? consent : [consent]).join('');
        for (const fact of ['acme/review-tools', 'v2.1.0']) expect(consentText).toContain(fact);
        // The folder is a published fact in Details; the consent does not repeat it.
        expect(consentText).not.toContain('plugins/review');
        // Uses names the same kinds What it adds lists, before where the code comes from.
        const kinds = screen.root.findAll(node => typeof node.props.testID === 'string'
            && node.props.testID.startsWith('settings.plugins.listing.adds.') && typeof node.props.title === 'string');
        expect(kinds.length).toBeGreaterThan(0);
        for (const kind of kinds) {
            expect(consentText).toContain(kind.props.title);
            expect(consentText.indexOf(kind.props.title)).toBeLessThan(consentText.indexOf('acme/review-tools'));
        }
    });

    it('says what Install still needs from state when no Machine is chosen', async () => {
        const { t } = await import('@/text');
        const prompt = t('settingsPlugins.targetSelection.noMachine');
        state.value = screenState({ administrationTargetLabel: null, canRunDiscoverActions: false, installTargetPrompt: prompt });
        const screen = await renderListing();
        const consent = screen.findByTestId('settings.plugins.listing.consent')?.props.children;
        const consentText = (Array.isArray(consent) ? consent : [consent]).join('');
        expect(consentText).toContain(prompt);
        expect(consentText).not.toContain(t('settingsPlugins.surfaces.listingChooseMachine'));
    });
    it('offers no Install on selector when the Home has no Machine, leaving the notice and consent to lead', async () => {
        state.value = screenState({ administrationTargetLabel: null, canRunDiscoverActions: false,
            readOnlySnapshotNotice: { reason: 'noTarget', need: { kind: 'noMachine' } } });
        const screen = await renderListing();
        expect(screen.findByTestId('settings.plugins.listing.consent')).toBeTruthy();
        expect(screen.root.findAll(({ type }: { type: unknown }) => type === 'MachineAdministrationTargetSelector')).toHaveLength(0);
    });
    it('keeps the Install on selector while a Machine can still be chosen', async () => {
        state.value = screenState({ administrationTargetLabel: null, canRunDiscoverActions: false,
            readOnlySnapshotNotice: { reason: 'noTarget', need: { kind: 'choose' } } });
        const screen = await renderListing();
        expect(screen.root.findAll(({ type, props }: { type: unknown; props: { testIDPrefix?: string } }) =>
            type === 'MachineAdministrationTargetSelector' && props.testIDPrefix === 'settings.plugins.listing.installOn')).toHaveLength(1);
    });
    describe('with no Machine in the Home', () => {
        const noMachine = async () => {
            const { t } = await import('@/text');
            const prompt = t('settingsPlugins.targetSelection.noMachine');
            state.value = screenState({ administrationTargetLabel: null, canRunDiscoverActions: false, installTargetPrompt: prompt,
                readOnlySnapshotNotice: { reason: 'noTarget', need: { kind: 'noMachine' } } });
            return prompt;
        };
        const consentOf = (screen: Awaited<ReturnType<typeof renderListing>>) => {
            const consent = screen.findByTestId('settings.plugins.listing.consent')?.props.children;
            return (Array.isArray(consent) ? consent : [consent]).join('');
        };
        it('leaves the Machine line to the page notice, so the consent says only where the code comes from', async () => {
            const prompt = await noMachine();
            const screen = await renderListing();
            expect(consentOf(screen).length).toBeGreaterThan(0);
            expect(consentOf(screen)).not.toContain(prompt);
        });
        it('keeps the Machine line on the consent in a pane, which has no notice', async () => {
            const prompt = await noMachine();
            const { PluginListingView } = await import('./PluginListingScreen');
            const screen = await renderSettingsView(<PluginListingView sourceId="marketplace:curated" pluginId="acme.tools"
                presentation="pane" state={state.value as never} />);
            expect(consentOf(screen)).toContain(prompt);
        });
    });
    it('says the catalog does not list the contents when the listing declares none', async () => {
        const { t } = await import('@/text');
        state.value = screenState({ discoverEntries: [{ ...listing, contributions: [] }] });
        const screen = await renderListing();
        const consent = screen.findByTestId('settings.plugins.listing.consent')?.props.children;
        expect((Array.isArray(consent) ? consent : [consent]).join('')).toContain(t('settingsPlugins.surfaces.listingUnlisted'));
    });

    describe('suggested automations', () => {
        const suggestion = { id: 'triage', title: 'Triage new issues', description: 'Find the cause.', definition: {
            version: 1, inputs: [], defaults: {}, blocks: [],
        } };
        const suggesting = { ...listing, vendorPlugin: { suggestedAutomations: [suggestion] } } as unknown as PluginMarketplaceCatalogEntry;
        const accountLifetime = { scope: { serverId: 'server-a', accountId: 'browsing' }, isCurrent: () => true };
        const row = (screen: Awaited<ReturnType<typeof renderListing>>) => screen.root.findAll(node =>
            node.props.testID === 'settings.plugins.listing.suggestedAutomation.triage' && 'detail' in node.props)[0];

        it('reads "After you install" before install, with no Use that would open a draft for code not installed', async () => {
            const { t } = await import('@/text');
            state.value = screenState({ discoverEntries: [suggesting], catalogAccountLifetime: accountLifetime });
            const screen = await renderListing();
            expect(row(screen)?.props.detail).toBe(t('settingsPlugins.surfaces.suggestedAutomationAfterInstall'));
            expect(screen.findByTestId('settings.plugins.listing.suggestedAutomation.triage.use')).toBeNull();
        });

        it('offers Use once installed, opening a private draft', async () => {
            state.value = screenState({ discoverEntries: [suggesting], catalogAccountLifetime: accountLifetime,
                installedPluginById: new Map([[listing.id, {}]]),
                pluginProjectionV2: PluginProjectionV2Schema.parse({ v: 2, generation: 1, familiesById: {}, agentsById: {} }) });
            const screen = await renderListing();
            expect(row(screen)?.props.detail).toBeUndefined();
            await act(async () => { screen.pressByTestId('settings.plugins.listing.suggestedAutomation.triage.use'); });
            await vi.waitFor(() => expect(routerPush).toHaveBeenCalledWith(expect.objectContaining({ pathname: '/workflows/new' })));
        });
    });

    it('says the listing is gone, with a retry, once the source answered without it', async () => {
        state.value = screenState({ discoverEntries: [] });
        const screen = await renderListing();
        expect(screen.findByTestId('settings.plugins.listing.missing')).not.toBeNull();
        expect(screen.findByTestId('settings.plugins.listing.install')).toBeNull();
    });

    it('keeps missing Account listings distinct from missing install machines', async () => {
        state.value = screenState({ discoverEntries: [], daemonOperationsAvailable: false, administrationTargetSelection: { state: { kind: 'unselected' }, candidates: [] } });
        const screen = await renderListing();
        expect(screen.findByTestId('settings.plugins.listing.missing')).not.toBeNull();
    });
    it('explains an offline machine with a retry instead of loading forever', async () => {
        const refreshPluginTruth = vi.fn();
        state.value = screenState({
            discoverEntries: [],
            daemonOperationsAvailable: false,
            administrationTargetSelection: { state: { kind: 'offline' }, candidates: [] },
            readOnlySnapshotNotice: { reason: 'disconnected' },
            refreshPluginTruth,
        });
        const screen = await renderListing();
        expect(screen.findByTestId('settings.plugins.listing.loading')).toBeNull();
        expect(screen.findByTestId('settings.plugins.listing.readOnlySnapshot')).not.toBeNull();
    });
    it('leads back along the history from its breadcrumb instead of stacking another Plugins page', async () => {
        state.value = screenState();
        const screen = await renderListing();
        await act(async () => { screen.pressByTestId('settings.plugins.listing.crumb.browse'); });
        expect(routerDismissTo).toHaveBeenCalledWith('/settings/plugins?view=browse');
        expect(routerPush).not.toHaveBeenCalled();
    });
    // COMPETITOR-1118 H11: under a phone bar that already shows Back, the crumb repeated the way back and the name.
    it('leaves the way back to the navigation bar when it shows one, so the name draws once', async () => {
        const { NavigationTitleChromeProvider } = await import('@/components/ui/layout/navigationTitleChrome');
        state.value = screenState();
        const screen = await renderSettingsView(<NavigationTitleChromeProvider showsTitle showsBack>
            <PluginListingScreen sourceId="marketplace:curated" pluginId="acme.tools" />
        </NavigationTitleChromeProvider>);
        expect(screen.findByTestId('settings.plugins.listing.crumb.browse')).toBeNull();
        expect(screen.getTextContent().split('Acme tools')).toHaveLength(2);
    });
    it('says the install is under way while the press is in flight', async () => {
        state.value = screenState({ isPluginActionInFlight: () => true });
        const screen = await renderListing();
        const install = screen.findAll(node => node.props.testID === 'settings.plugins.listing.install' && typeof node.props.title === 'string')[0];
        expect(install?.props.title).toContain('Build Mac');
        expect(install?.props.title).not.toBe('Install & Trust');
    });

    it('says a failed install on its install line, in place, instead of a row that pushes the page', async () => {
        const selected = pluginMarketplaceListingPointer(listing);
        const settlement = { scope: 'discover', message: 'page words', outcome: 'failed',
            pluginId: listing.id, detail: 'The machine has no room left.' };
        state.value = screenState({ routineOperationSettlement: { ...settlement, listing: { ...selected, version: '0.2.0' } } });
        const screen = await renderListing();
        expect(screen.findByTestId('settings.plugins.listing.installOutcome')).toBeNull();
        expect(screen.findByTestId('settings.plugins.discover.operationSettlement')).toBeNull();
        state.value = screenState({ routineOperationSettlement: { ...settlement, listing: selected } });
        await act(async () => { screen.update(<PluginListingScreen {...selected} />); });
        expect(screen.findByTestId('settings.plugins.listing.installOutcome')).not.toBeNull();
        expect(screen.getTextContent()).toContain('The machine has no room left.');
        expect(screen.findByTestId('settings.plugins.discover.operationSettlement')).toBeNull();
    });
});
