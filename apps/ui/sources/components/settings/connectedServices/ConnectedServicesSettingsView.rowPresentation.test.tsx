import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { AccountProfileSchema } from '@happier-dev/protocol/account/profile';
import { profileDefaults } from '@/sync/domains/profiles/profile';
import { storage } from '@/sync/domains/state/storageStore';
import { subscribeConnectedAccountCatalogSnapshots } from '@/sync/store/settings/connectedAccountCatalogSnapshot';

import { createRootLayoutFeaturesResponse, renderScreen, standardCleanup } from '@/dev/testkit';
import { ConnectedAccountUiProjectionEntryV1Schema } from '@happier-dev/protocol/connect/connectedAccountUiProjectionV1';
import { primeServerFeaturesSnapshot, resetServerFeaturesClientForTests } from '@/sync/api/capabilities/serverFeaturesClient';
import { createConnectedAccountDescriptorProjectionLoadingState, type ConnectedAccountDescriptorProjectionState } from '@/sync/domains/connectedServices/connectedAccountDescriptorProjection';
import { installConnectedAccountDescriptorProjection } from '@/sync/domains/connectedServices/connectedServiceRegistry';
import { collectHostText } from '@/dev/testkit/harness/toolViewTestHelpers';

import { connectedServicesModuleState, installConnectedServicesCommonModuleMocks } from './connectedServicesTestHelpers';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// P8 / O-COLUMNS-R3: these are overview rows, not the phone collection index.
installConnectedServicesCommonModuleMocks({ searchParams: { view: 'all' } });
const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');

vi.mock('@legendapp/list/react-native', async () => {
    const { createLegendListModuleMock } = await import('@/dev/testkit/mocks/legendList');
    return createLegendListModuleMock({ renderItems: true });
});

const profileState = vi.hoisted(() => ({
    connectedServicesV2: [] as Array<Record<string, unknown>>,
    connectedAccountsV4: [] as Array<Record<string, unknown>>,
    connectedAccountGroupsV4: [] as Array<Record<string, unknown>>,
}));
// The generic fallback glyph draws through Hugeicons/Phosphor primitives; a host
// stand-in keeps the resolved `name` assertable without the drawing stack.
vi.mock('@/components/ui/icons/Icon', async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    Icon: (props: Record<string, unknown>) => React.createElement('Icon', props),
}));

const descriptors = [
    // Registry arrival order deliberately differs from qualified identity order.
    ['github', 'happier.scm.forge.github', 'github-account', 'GitHub'],
    ['anthropic', 'happier.agent.claude', 'anthropic', 'Anthropic'],
    ['vault', 'acme.connected-accounts-conformance', 'vault', 'Acme Vault'],
    ['openai-codex', 'happier.agent.codex', 'openai-codex', 'OpenAI Codex'],
].map(([serviceId, pluginId, id, title]) => ConnectedAccountUiProjectionEntryV1Schema.parse({
    id, pluginId, serviceId, title, occurrenceId: `occurrence:${pluginId}`, provenance: 'external', sourceKind: 'development',
    authentication: { defaultModeId: 'oauth', modes: [{ id: 'oauth', kind: 'oauthDeviceCode', outcomeReconciliation: 'none' }] },
    capabilities: [], availability: { state: 'available', reason: 'ready' }, diagnostics: [],
}));

const emptyRegistry = createConnectedAccountDescriptorProjectionLoadingState('server-1');
const readyRegistry: ConnectedAccountDescriptorProjectionState = {
    scopeKey: emptyRegistry.scopeKey, status: 'ready', descriptors, conflicts: [], errorReason: null,
};

const PROFILES = [
    {
        ref: { service: { pluginId: 'happier.scm.forge.github', localId: 'github-account' }, accountId: 'personal' },
        status: 'connected', authenticationModeId: 'oauth', revisionSemantics: 'revisioned', credentialRevision: 'csr_aaaaaaaaaaaaaaaaaaaaaa', configurationReady: true, configurationRevision: null, scopes: [],
    },
    {
        ref: { service: { pluginId: 'happier.agent.claude', localId: 'anthropic' }, accountId: 'work' },
        status: 'refresh_failed_retryable', authenticationModeId: 'oauth', revisionSemantics: 'revisioned', credentialRevision: 'csr_bbbbbbbbbbbbbbbbbbbbbb', configurationReady: true, configurationRevision: null, scopes: [],
    },
    {
        ref: { service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, accountId: 'work' },
        status: 'needs_reauth', authenticationModeId: 'oauth', revisionSemantics: 'revisioned', credentialRevision: 'csr_cccccccccccccccccccccc', configurationReady: true, configurationRevision: null, scopes: [],
    },
];

async function renderView(child?: React.ReactElement) {
    storage.setState({ profile: AccountProfileSchema.parse({ ...profileDefaults, ...profileState }) });
    const { ConnectedServicesSettingsView } = await import('./ConnectedServicesSettingsView');
    const { DestinationInstanceContext } = await import('@/components/appShell/workspace/destinationInstanceContext');
    const { router } = await import('expo-router');
    const { tree } = await renderScreen(<DestinationInstanceContext.Provider value={{ tabId: 'services-overview',
        ref: { kind: 'settings', params: Object.fromEntries(Object.entries(connectedServicesModuleState.searchParams)
            .filter((entry): entry is [string, string] => typeof entry[1] === 'string')) }, pathname: '/settings/connected-services',
        focused: true, isFocused: () => true, visible: true, navigation: router,
    }}><InjectedAuthProvider credentials={null}>{child ?? <ConnectedServicesSettingsView />}</InjectedAuthProvider></DestinationInstanceContext.Provider>);
    return tree;
}


function accountRows(tree: Awaited<ReturnType<typeof renderView>>) {
    // Credentials is one presentation (crHome A): every account is a row of its section, led by its service's mark.
    return tree.root.findAll((node) => Boolean(node.props?.facts && node.props?.accountId && node.props?.legacyServiceId !== undefined));
}

describe('ConnectedServicesSettingsView row presentation', () => {
    const initialState = storage.getState();
    afterEach(() => {
        standardCleanup();
        installConnectedAccountDescriptorProjection(emptyRegistry);
        resetServerFeaturesClientForTests();
        storage.setState(initialState, true);
    });
    // The page's module graph is large; loading it once up front keeps each case's own time honest.
    beforeAll(async () => {
        await import('./ConnectedServicesSettingsView');
    }, 180_000);

    beforeEach(() => {
        // These cases read the list presentation; a device that never chose shows cards (R7).
        storage.getState().applyLocalSettings({ connectedServicesIndexViewV1: 'list' });
        connectedServicesModuleState.searchParams = { view: 'all' };
        primeServerFeaturesSnapshot({ snapshot: { status: 'ready', features: createRootLayoutFeaturesResponse({
            features: { providers: { enabled: false }, connectedServices: { quotas: { enabled: false }, accountGroups: { enabled: false } },
                teams: { enabled: false, credentialResources: { enabled: false, externalApi: { enabled: false } } } },
            capabilities: { connectedServices: { qualifiedAccounts: { protocolVersion: 4 }, credentialDelete: { revisionGuard: false } } },
        }) } });
        installConnectedAccountDescriptorProjection(readyRegistry);
        profileState.connectedServicesV2 = [];
        profileState.connectedAccountsV4 = PROFILES.map((profile) => ({ ...profile }));
        profileState.connectedAccountGroupsV4 = [];
    });

    it('orders accounts by their services\' qualified identity, leaving services without accounts to setup', async () => {
        const services = accountRows(await renderView()).map((row) => String(row.props.testID).split(':')[1]);

        // Needs you leads with the signed-out ChatGPT account; the sections then follow the services' order.
        expect([...new Set(services)]).toEqual([
            'happier.agent.codex/openai-codex',
            'happier.agent.claude/anthropic',
            'happier.scm.forge.github/github-account',
        ]);
    });

    it('says only on the account that needs a new sign-in that it does, never for a retrying refresh', async () => {
        const tree = await renderView();
        const signedOut = tree.root.findAll((node) => node.props.facts && node.props.accountId)
            .filter((row) => row.props.signedOut !== null)
            .map((row) => row.props.testID);

        expect(signedOut).toEqual(['connected-services-account:happier.agent.codex/openai-codex:work']);
        expect(tree.findHostByTestId(`${signedOut[0]}:sign-in-again`)).not.toBeNull();
        expect(tree.findHostByTestId('connected-services-account:happier.agent.claude/anthropic:work:sign-in-again')).toBeNull();
        // The summary line counts it once as "needs you".
        const summary = tree.root.findAll((node) => node.props?.testID === 'connected-services-summary-needs-you');
        expect(summary).not.toHaveLength(0);
    });

    it('never offers to sign in again where that sign-in no longer exists', async () => {
        profileState.connectedAccountsV4 = PROFILES.map(profile => profile.status === 'needs_reauth'
            ? { ...profile, authenticationModeId: null } : { ...profile });
        const tree = await renderView();
        expect(tree.findHostByTestId('connected-services-account:happier.agent.codex/openai-codex:work:sign-in-again')).not.toBeNull();
        const page = collectHostText(tree).join(' ');
        expect(page).toContain('connectedServicesSettings.signInRetiredAction');
        expect(page).toMatch(/connectedServicesSettings\.signInRetired(?!\w)/);
        expect(page).not.toContain('connectedServicesSettings.signedOut');
        expect(page).not.toContain('connectedServicesSettings.signInAgain');
    });

    it('repairs the Needs-you account in place without opening Connect more', async () => {
        const { Modal } = await import('@/modal');
        const show = vi.spyOn(Modal, 'show').mockReturnValue('connect-sheet');
        const tree = await renderView();
        const row = tree.findHostByTestId('connected-services-account:happier.agent.codex/openai-codex:work:sign-in-again');
        expect(row).not.toBeNull();
        await act(async () => { row!.props.onPress(); });
        expect(show).toHaveBeenLastCalledWith(expect.objectContaining({ props: expect.objectContaining({
            request: expect.objectContaining({ scope: null, intent: 'reconnect', service: PROFILES[2].ref.service, account: PROFILES[2].ref }),
        }) }));
        expect(show).toHaveBeenCalledTimes(1);
        show.mockRestore();
    });

    it.each(['off', 'on'] as const)('says that usage is off only on an account whose own switch is off (%s)', async reading => {
        const { buildQualifiedConnectedAccountLocalSubjectId } = await import('@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence');
        primeServerFeaturesSnapshot({ snapshot: { status: 'ready', features: createRootLayoutFeaturesResponse({
            features: { providers: { enabled: false }, connectedServices: { quotas: { enabled: true }, accountGroups: { enabled: false } },
                teams: { enabled: false, credentialResources: { enabled: false, externalApi: { enabled: false } } } },
            capabilities: { connectedServices: { qualifiedAccounts: { protocolVersion: 4 }, credentialDelete: { revisionGuard: false } } },
        }) } });
        const ref = { service: { pluginId: 'happier.agent.antigravity', localId: 'antigravity-account' }, accountId: 'work' };
        profileState.connectedAccountsV4 = [...PROFILES.map(profile => ({ ...profile })), { ...PROFILES[1], ref, status: 'connected' }];
        storage.getState().applySettingsLocal({ connectedServicesAccountUsageReadsByServiceIdV1:
            reading === 'on' ? { [buildQualifiedConnectedAccountLocalSubjectId(ref)]: true } : {} });
        const tree = await renderView();
        const row = 'connected-services-account:happier.agent.antigravity/antigravity-account:work';
        expect(tree.findHostByTestId(row)).not.toBeNull();
        // Claude's usage needs no permission and GitHub reports none: neither says anything.
        expect(tree.findHostByTestId('connected-services-account:happier.agent.claude/anthropic:work:usage-off')).toBeNull();
        expect(tree.findHostByTestId('connected-services-account:happier.scm.forge.github/github-account:personal:usage-off')).toBeNull();
        expect(tree.findHostByTestId(`${row}:usage-off`) !== null).toBe(reading === 'off');
    });

    it('opens npm profile management from Code and tools through the same Connect presenter', async () => {
        const { Modal } = await import('@/modal');
        const show = vi.spyOn(Modal, 'show').mockReturnValue('connect-sheet');
        const tree = await renderView();
        await tree.pressByTestIdAsync('credentials:npm-registry-profiles');
        expect(show).toHaveBeenLastCalledWith(expect.objectContaining({ props: expect.objectContaining({
            request: expect.objectContaining({ service: { kind: 'npm-registry-profile' } }),
        }) }));
        show.mockRestore();
    });

    it('rail opens npm profiles through the same Connect presenter', async () => {
        const { Modal } = await import('@/modal');
        const show = vi.spyOn(Modal, 'show').mockReturnValue('connect-sheet');
        const { ConnectedServicesRail } = await import('./collection/ConnectedServicesRail');
        const tree = await renderView(<ConnectedServicesRail />);
        await tree.pressByTestIdAsync('connected-services-rail:npm-registry-profiles');
        expect(show).toHaveBeenLastCalledWith(expect.objectContaining({ props: expect.objectContaining({
            request: expect.objectContaining({ service: { kind: 'npm-registry-profile' } }),
        }) }));
        show.mockRestore();
    });

    it('opens an Add-menu account in Connect without navigating away from the collection', async () => {
        const { Modal } = await import('@/modal');
        const { router } = await import('expo-router');
        const show = vi.spyOn(Modal, 'show').mockReturnValue('connect-sheet');
        vi.mocked(router.push).mockClear();
        const tree = await renderView();
        // The desktop header keeps this same menu in its collection chrome; mount the supplied action surface.
        const { tree: actions } = await renderScreen(tree.root.findAll(node => node.props.headerActions && typeof node.props.onAddAccount === 'function')[0].props.headerActions);
        const menu = actions.root.findAll(node => node.props.testID === 'connected-services-index:add-menu' && typeof node.props.onSelect === 'function')[0];
        expect(menu).toBeDefined();
        const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
        await act(async () => { actions.root.findByType(DropdownMenu).props.onSelect('account:happier.agent.codex/openai-codex'); });
        expect(show).toHaveBeenLastCalledWith(expect.objectContaining({ props: expect.objectContaining({
            request: { scope: null, service: PROFILES[2].ref.service, intent: 'add' },
        }) }));
        expect(router.push).not.toHaveBeenCalled();
        show.mockRestore();
    });

    it.each(['scalar', 'qualified', 'collection'] as const)('opens legacy %s Add in the shared sheet and settles in Credentials', async ingress => {
        const { Modal } = await import('@/modal');
        const { router } = await import('expo-router');
        const show = vi.spyOn(Modal, 'show').mockReturnValue('connect-sheet');
        vi.mocked(router.push).mockClear();
        vi.mocked(router.replace).mockClear();
        const service = PROFILES[0].ref.service;
        let child: React.ReactElement | undefined;
        if (ingress === 'scalar') {
            connectedServicesModuleState.searchParams = { view: 'all', serviceId: 'github', profileId: 'personal', add: '1' };
            const { ConnectedAccountLegacyRouteRedirect } = await import('./account/ConnectedAccountLegacyRouteRedirect');
            child = <ConnectedAccountLegacyRouteRedirect />;
        } else if (ingress === 'qualified') {
            connectedServicesModuleState.searchParams = { view: 'all', ...service, accountId: 'personal', add: '1' };
            const { ConnectedAccountServiceView } = await import('./account/ConnectedAccountServiceView');
            child = <ConnectedAccountServiceView />;
        } else {
            connectedServicesModuleState.searchParams = { view: 'all', connect: '1', service: 'happier.scm.forge.github/github-account' };
        }
        const tree = await renderView(child);
        expect(show).toHaveBeenCalledWith(expect.objectContaining({ props: expect.objectContaining({
            request: expect.objectContaining({ scope: null, service,
                ...(ingress === 'collection' ? {} : { account: PROFILES[0].ref }),
            }),
        }) }));
        expect(router.push).not.toHaveBeenCalled();
        expect(router.replace).not.toHaveBeenCalled();
        if (ingress === 'collection') expect(router.setParams).toHaveBeenCalledWith({ connect: undefined, service: undefined, view: 'all' });
        const onCatalogPublication = vi.fn();
        onTestFinished(subscribeConnectedAccountCatalogSnapshots(onCatalogPublication));
        const accounts = structuredClone(storage.getState().profile.connectedAccountsV4);
        await act(async () => { show.mock.calls.at(-1)![0].props?.onResult({ kind: 'connected', account: PROFILES[0].ref }); });
        expect(tree.findHostByTestId('connected-services-settle')).not.toBeNull();
        expect(onCatalogPublication).not.toHaveBeenCalled();
        expect(storage.getState().profile.connectedAccountsV4).toEqual(accounts);
        await act(async () => {
            storage.setState({ profile: AccountProfileSchema.parse({ ...storage.getState().profile,
                connectedAccountsV4: accounts.map(account => ({ ...account, displayName: 'Refreshed identity' })),
            }) });
        });
        expect(show).toHaveBeenCalledTimes(1);
        show.mockRestore();
    });

    it('keeps a dismissed legacy Add closed when its route projection refreshes', async () => {
        const { Modal } = await import('@/modal');
        const show = vi.spyOn(Modal, 'show').mockReturnValue('connect-sheet');
        connectedServicesModuleState.searchParams = { view: 'all', serviceId: 'github', add: '1' };
        const { ConnectedAccountLegacyRouteRedirect } = await import('./account/ConnectedAccountLegacyRouteRedirect');
        const tree = await renderView(<ConnectedAccountLegacyRouteRedirect />);
        await act(async () => { show.mock.calls.at(-1)![0].onRequestClose?.(); });
        await act(async () => {
            storage.setState({ profile: AccountProfileSchema.parse({ ...storage.getState().profile,
                connectedAccountsV4: PROFILES.map(account => ({ ...account, displayName: 'Refreshed identity' })),
            }) });
        });
        expect(show).toHaveBeenCalledTimes(1);
        expect(tree.findHostByTestId('connected-services-settle')).toBeNull();
        show.mockRestore();
    });

    it('offers the existing pool after Add-menu Connect without changing defaults or pool membership', async () => {
        const { Modal } = await import('@/modal');
        const { router } = await import('expo-router');
        const { QualifiedConnectedAccountGroupV4Schema } = await import('@happier-dev/protocol/connect/qualifiedConnectedAccountsV4');
        profileState.connectedAccountGroupsV4 = [QualifiedConnectedAccountGroupV4Schema.parse({
            v: 1, ref: { service: PROFILES[0].ref.service, groupId: 'github-pool' }, incarnation: 'pool-incarnation',
            displayName: 'Code tools', policy: {}, activeConnectedAccountId: null,
            generation: 1, runtimeStateRevision: 0, createdAt: 1, updatedAt: 1, members: [],
        })];
        const show = vi.spyOn(Modal, 'show').mockReturnValue('connect-sheet');
        vi.mocked(router.push).mockClear();
        const tree = await renderView();
        const onCatalogPublication = vi.fn();
        onTestFinished(subscribeConnectedAccountCatalogSnapshots(onCatalogPublication));
        const groups = structuredClone(storage.getState().profile.connectedAccountGroupsV4);
        const { tree: actions } = await renderScreen(tree.root.findAll(node => node.props.headerActions && typeof node.props.onAddAccount === 'function')[0].props.headerActions);
        const menu = actions.root.findAll(node => node.props.testID === 'connected-services-index:add-menu' && typeof node.props.onSelect === 'function')[0];
        expect(tree.findHostByTestId('connected-services-settle')).toBeNull();
        await act(async () => { menu.props.onSelect('account:happier.scm.forge.github/github-account'); });
        await act(async () => { show.mock.calls.at(-1)![0].props?.onResult({ kind: 'connected', account: PROFILES[0].ref }); });
        expect(tree.findHostByTestId('connected-services-settle:add-to-pool')).not.toBeNull();
        expect(onCatalogPublication).not.toHaveBeenCalled();
        expect(storage.getState().profile.connectedAccountGroupsV4).toEqual(groups);
        expect(router.push).not.toHaveBeenCalled();
        await act(async () => { tree.findHostByTestId('connected-services-settle:not-now')!.props.onPress(); });
        expect(tree.findHostByTestId('connected-services-settle')).toBeNull();
        expect(storage.getState().profile.connectedAccountGroupsV4).toEqual(groups);
        show.mockRestore();
    });

    it.each(['overview', 'rail'] as const)('adds another account in place while retaining the Credentials %s', async surface => {
        const { Modal } = await import('@/modal');
        const { router } = await import('expo-router');
        const show = vi.spyOn(Modal, 'show').mockReturnValue('connect-sheet');
        vi.mocked(router.push).mockClear();
        const { ConnectedServicesRail } = await import('./collection/ConnectedServicesRail');
        const tree = await renderView(surface === 'rail' ? <ConnectedServicesRail /> : undefined);
        const overview = tree.root.findAll(node => node.props.model && typeof node.props.onAddAccount === 'function')[0];
        expect(overview).toBeDefined();
        const sheet = overview.props.model.sheets.find((candidate: { serviceKey: string }) => candidate.serviceKey === 'happier.agent.codex/openai-codex');
        expect(sheet).toBeDefined();
        const trigger = { getBoundingClientRect: () => ({ left: 30, top: 40, width: 24, height: 24 }) };
        await act(async () => {
            if (surface === 'rail') tree.findHostByTestId(`connected-services-rail:service:${sheet.serviceKey}:add`)!.props.onPress({ currentTarget: trigger });
            else overview.props.onAddAccount(sheet);
        });
        expect(show).toHaveBeenLastCalledWith(expect.objectContaining({ props: expect.objectContaining({
            request: { scope: null, intent: 'add', service: PROFILES[2].ref.service },
        }) }));
        expect(router.push).not.toHaveBeenCalled();
        show.mockRestore();
    });

    it('renders the service brand mark, falling back to the generic key glyph when no mark exists', async () => {
        profileState.connectedAccountsV4 = [
            ...PROFILES.map((profile) => ({ ...profile })),
            {
                ...PROFILES[0],
                ref: { service: { pluginId: 'acme.connected-accounts-conformance', localId: 'vault' }, accountId: 'vault-1' },
            },
        ];
        const rows = accountRows(await renderView());
        const row = (serviceKey: string) => rows.find((candidate) => String(candidate.props.testID).includes(`:${serviceKey}:`))!;
        // Every account row draws its service's mark (R6-2, owner 10-31): accounts stay recognisable on a mixed sheet.
        expect(row('happier.scm.forge.github/github-account').props.legacyServiceId).toBe('github');
        expect(row('happier.scm.forge.github/github-account').findAllByType('SvgXml' as never).length).toBeGreaterThan(0);
        expect(row('happier.agent.codex/openai-codex').findAllByType('SvgXml' as never).length).toBeGreaterThan(0);

        const fallback = row('acme.connected-accounts-conformance/vault');
        expect(fallback.props.legacyServiceId ?? null).toBeNull();
        expect(fallback.findAllByType('SvgXml' as never)).toHaveLength(0);
        expect(fallback.findAllByType('Icon' as never).some((icon) => icon.props.name === 'key')).toBe(true);
    });

    it('keeps the first-run setup loading while machines are still asked for services', async () => {
        installConnectedAccountDescriptorProjection(emptyRegistry);
        profileState.connectedServicesV2 = [];
        profileState.connectedAccountsV4 = [];

        const tree = await renderView();

        // Nothing is claimed empty while the machines are still asked: the first run says so in place.
        expect(tree.root.findAll((node) => node.props?.testID === 'connected-services-empty')).toHaveLength(0);
        expect(tree.findHostByTestId('connected-services-first-run')).not.toBeNull();
        expect(collectHostText(tree)).toContain('connectedServicesSettings.loadingServices');
    });

    it('explains a failed service read instead of claiming there is nothing to connect', async () => {
        installConnectedAccountDescriptorProjection({ ...emptyRegistry, status: 'error', errorReason: 'transport' });
        profileState.connectedServicesV2 = [];
        profileState.connectedAccountsV4 = [];

        const tree = await renderView();

        expect(tree.root.findAll((node) => node.props?.testID === 'connected-services-empty')).toHaveLength(0);
        expect(tree.root.findAll((node) =>
            node.props?.testID === 'connected-services-projection-error',
        )).not.toHaveLength(0);
    });

    it('keeps Account-direct setup available with no discovered Machine services', async () => {
        installConnectedAccountDescriptorProjection({ ...emptyRegistry, status: 'ready' });
        profileState.connectedAccountsV4 = [];

        const tree = await renderView();

        expect(tree.findHostByTestId('connected-services-empty')).toBeNull();
        expect(tree.findHostByTestId('connected-services-first-run')).not.toBeNull();
    });
});
