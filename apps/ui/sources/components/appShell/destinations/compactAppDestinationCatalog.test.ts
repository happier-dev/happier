import * as React from 'react';
import { resolveKeyboardCommands } from '@/keyboard/commands';
import { BotsRosterRuntimeProvider, useOptionalBotsRosterRuntime } from '@/components/sessions/bots/BotsRosterRuntime';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { storage } from '@/sync/domains/state/storage';
import { AppShellPluginUiProjectionValueProvider } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { resolvePluginPages, selectPluginPagePlacements, type PluginPage } from '@/components/plugins/pages/pluginPages';
import { publishCommittedAppShellPluginUiProjection } from '@/components/appShell/plugins/committedPluginUiProjection';
import { createPluginUiTranslationRuntime } from '@/sync/domains/plugins/ui/i18n';
import { createPluginPagePlacementFixture } from '@/dev/testkit/fixtures/pluginPageProjectionFixture';
import type { RightSidebarPluginTabDefinition } from '@/components/appShell/rightSidebar/rightSidebarBuiltinTabs';
import {
    EMPTY_PLUGIN_UI_PROJECTION,
    normalizePluginInstalledUiDeclarations,
    type PluginUiSurfacePlacementProjection,
} from '@/sync/domains/plugins/ui/projection';

import { UniversalSearchRuntimeProvider } from '@/components/appShell/search/UniversalSearchRuntimeContext';
import { createComputerScreenDetailsTab } from '@/components/computer/computerScreenDetailsTab';
import { createSessionScmPullRequestDetailsTab } from '@/components/sessions/panes/details/sessionDetailsTabBuilders';
import { buildActiveDetailsRouteParams } from '@/components/sessions/panes/url/sessionPaneUrlState';
import { buildConnectedAccountSettingsRoute } from '@/sync/domains/connectedServices/connectedAccountSettingsRoute';
import { resolveHref } from 'expo-router/build/link/href';
import { parseQueryParams } from 'expo-router/build/fork/getStateFromPath-forks';
import { readPluginSettingsPageRouteParams } from '@/components/settings/catalog/runtime/pluginSettingsPageCatalog';
import { getAppliedActiveServerSnapshot, isAppliedActiveServerRuntimeAvailable, publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { workspaceDestinationNavigationIdentity } from '@/components/appShell/workspace/workspaceDestinationPolicy';
import { captureActiveServerAccountScopeLifetime, retireActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { commitPreferredLanguage, getPreferredLanguage } from '@/text/preferredLanguage';
import { buildDeploymentEnvironmentHref } from '@/components/projects/deployments/deploymentNavigation';
import { primeServerFeaturesSnapshot, resetServerFeaturesClientForTests } from '@/sync/api/capabilities/serverFeaturesClient';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import { act } from 'react-test-renderer';
import { buildTriageEntryRouteSegmentV1 } from '@happier-dev/triage-protocol/v1';
import { buildPluginAppPageRoutePath } from '@/components/plugins/pages/pluginPageRoute';
import { PluginPortableReleaseManifestV1Schema } from '@happier-dev/protocol/plugins/availability/v1';
import { projectPluginPortableUiDeclarationsV1 } from '@happier-dev/protocol/plugins/contributions/ui/declarationProjection';
import { buildAppRailEntries, buildAppRailPlacementItems } from '@/components/navigation/shell/appRail/appRailModel';
import { PLUGIN_MANIFEST as triageManifest } from '../../../../../../packages/plugins/triage/src/manifest';

import {
    resolveAppRailBand,
    resolveCompactAppDestinations,
    readAppDestinationKeyboardCommands,
    resolveCurrentAppDestination,
    isCompactAppDestinationVisible,
    isAppDestinationRootPath,
    resolveDestinationRefFromHref,
    hrefForDestinationRef,
    readDestinationInstanceTitle,
    useActivateAppDestination,
    useCompactAppDestinationCatalog,
    useCompactAppDestinations,
    selectAppDestinationsInPlacement,
    commitCompactAppDestinationSources,
    readCommittedCompactAppDestinations,
    subscribeCompactAppDestinations,
    type CompactAppDestinationSources,
} from './compactAppDestinationCatalog';

// Catalog/navigation contracts never access the Session-envelope HTTP API.
vi.mock('@/sync/api/session/sessionDataKeyEnvelopesApi', () => {
    const unused = () => { throw new Error('Session-envelope HTTP API is outside this catalog test'); };
    return { createSessionDataKeyEnvelopeClient: unused, readSessionDataKeyEnvelopeCollectionPage: unused,
        prepareSessionDataKeyEnvelopesForScope: unused, prepareSessionDataKeyEnvelopesDetached: unused };
});

// No Markdown is rendered here; preserve the external SDK boundary if reached.
vi.mock('react-native-enriched-markdown/lib/module/web/streamingReveal.js', () => ({
    splitStreamingRevealTextParts: () => { throw new Error('Markdown SDK is outside this catalog test'); },
}));

const initialStorageState = storage.getState();
beforeEach(() => {
    activationBoundary.pushed = [];
    activationBoundary.searchOpens = 0;
    storage.setState(initialStorageState, true);
    resetServerFeaturesClientForTests();
    primeServerFeaturesSnapshot({ snapshot: { status: 'ready', features: FeaturesResponseSchema.parse({ features: { bots: { enabled: true }, search: { enabled: true }, deployments: { enabled: true } }, capabilities: {} }) } });
    storage.getState().applySettingsLocal({ featureToggles: { ...storage.getState().settings.featureToggles, bots: true } });
    storage.getState().applyLocalSettings({
        navigationSurfacePlacementsV1: { appRail: { orderedIds: ['settings', 'sessions'], placements: { sessions: 'hidden', personalize: 'pinned' } } },
    }, { persist: false });
});
afterEach(() => {
    standardCleanup();
    resetServerFeaturesClientForTests();
    storage.setState(initialStorageState, true);
});

describe('workspace route identity round trips', () => {
    it('opens the Sessions library from More and keeps Home as a separate destination', () => {
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: ALL_BUILTINS });
        const library = catalog.find(destination => destination.id === 'sessionsLibrary');
        expect(library).toMatchObject({ routePath: '/sessions' });
        const more = buildAppRailPlacementItems(buildAppRailEntries(catalog), false);
        expect(more.filter(item => item.id === 'sessionsLibrary' || item.id === 'browseExistingSessions')
            .map(({ id, defaultPlacement }) => ({ id, defaultPlacement }))).toEqual([
            { id: 'sessionsLibrary', defaultPlacement: 'overflow' },
            { id: 'browseExistingSessions', defaultPlacement: 'overflow' },
        ]);
        expect(resolveCurrentAppDestination(catalog, '/sessions')?.id).toBe('sessionsLibrary');
        expect(isAppDestinationRootPath(catalog, '/sessions')).toBe(false);
        expect(resolveCurrentAppDestination(catalog, '/')?.id).toBe('sessions');
    });
    it('withdraws and restores Search when the Account preference changes in a mounted catalog', async () => {
        primeServerFeaturesSnapshot({ snapshot: { status: 'ready', features: FeaturesResponseSchema.parse({ features: { search: { enabled: true } }, capabilities: {} }) } });
        storage.getState().applySettingsLocal({ featureToggles: { ...storage.getState().settings.featureToggles, search: true } });
        const screen = await renderScreen(React.createElement(CompactCatalogProbe));
        const read = () => screen.tree.findByType('CompactCatalogProbe' as never).props.destinations as ReturnType<typeof useCompactAppDestinations>;
        expect(read().some(destination => destination.id === 'search')).toBe(true);
        await act(async () => { storage.getState().applySettingsLocal({ featureToggles: { ...storage.getState().settings.featureToggles, search: false } }); });
        expect(read().some(destination => destination.id === 'search')).toBe(false);
        await act(async () => { storage.getState().applySettingsLocal({ featureToggles: { ...storage.getState().settings.featureToggles, search: true } }); });
        expect(read().some(destination => destination.id === 'search')).toBe(true);
    });
    it('withdraws and restores Bots when the Account preference changes in a mounted catalog', async () => {
        const screen = await renderScreen(React.createElement(CompactCatalogProbe));
        const read = () => screen.tree.findByType('CompactCatalogProbe' as never).props.destinations as ReturnType<typeof useCompactAppDestinations>;
        expect(read().find(destination => destination.id === 'bots')).toBeDefined();
        await act(async () => { storage.getState().applySettingsLocal({ featureToggles: { ...storage.getState().settings.featureToggles, bots: false } }); });
        expect(read().find(destination => destination.id === 'bots')).toBeUndefined();
        await act(async () => { storage.getState().applySettingsLocal({ featureToggles: { ...storage.getState().settings.featureToggles, bots: true } }); });
        expect(read().find(destination => destination.id === 'bots')).toBeDefined();
    });
    it('withdraws and restores Deployments for an empty Account without remounting', async () => {
        primeServerFeaturesSnapshot({ snapshot: { status: 'ready', features: FeaturesResponseSchema.parse({ features: { deployments: { enabled: true } }, capabilities: {} }) } });
        const toggle = async (enabled: boolean) => {
            await act(async () => { storage.getState().applySettingsLocal({ featureToggles: { ...storage.getState().settings.featureToggles, deployments: enabled } }); });
        };
        await toggle(true);
        const screen = await renderScreen(React.createElement(CompactCatalogProbe));
        const read = () => screen.tree.findByType('CompactCatalogProbe' as never).props.destinations as ReturnType<typeof useCompactAppDestinations>;
        const includesDeployments = () => read().some(destination => destination.id === 'deployments');
        expect(includesDeployments()).toBe(true);
        await toggle(false);
        expect(includesDeployments()).toBe(false);
        const href = buildDeploymentEnvironmentHref({ serverId: 'other-home', projectSourceId: 'source', environmentId: 'existing' });
        const addressed = resolveDestinationRefFromHref(read(), href);
        expect(addressed).toMatchObject({ kind: 'deployments', params: { deploymentEnvironment: 'existing', serverId: 'other-home' } });
        expect(hrefForDestinationRef(read(), addressed!)).toBe(href);
        await toggle(true);
        expect(includesDeployments()).toBe(true);
    });
    it('omits Bots from primary destinations when its feature is off while retaining contextual management', () => {
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: { ...ALL_BUILTINS, bots: false, botsRoster: true } });
        expect(catalog.find(destination => destination.id === 'bots')).toBeUndefined();
        expect(catalog.find(destination => destination.id === 'store.bots')).toMatchObject({ contextual: true });
        expect(resolveCompactAppDestinations({ pages: [], builtins: { ...ALL_BUILTINS, bots: true, botsRoster: true } })
            .find(destination => destination.id === 'bots')).toMatchObject({ availability: 'available' });
    });
    it('registers Store Bots as a contextual destination with its own route identity', () => {
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: ALL_BUILTINS });
        expect(catalog.find(destination => destination.id === 'store.bots')).toMatchObject({
            contextual: true, activation: 'navigate', routePath: '/plugins/bots',
        });
        const ref = resolveDestinationRefFromHref(catalog, '/plugins/bots');
        expect(ref).toMatchObject({ kind: 'store.bots' });
        expect(hrefForDestinationRef(catalog, ref!)).toBe('/plugins/bots');
    });
    it('names every built-in destination once, so two rows in one list are never told apart by their glyph alone', () => {
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: ALL_BUILTINS });
        const byTitle = new Map<string, string[]>();
        for (const destination of catalog) byTitle.set(destination.title, [...(byTitle.get(destination.title) ?? []), destination.id]);
        expect([...byTitle].filter(([, ids]) => ids.length > 1)).toEqual([]);
    });
    it('opens an Environment in Services, beside the Services column (lab pfc-redesign: the column is kept)', () => {
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: ALL_BUILTINS });
        expect(catalog.find(destination => destination.id === 'deployments')).toMatchObject({ column: 'services', routePath: '/projects/deployments' });
        const href = buildDeploymentEnvironmentHref({ serverId: 'home/a', projectSourceId: 'source/a', environmentId: 'env/a' });
        const target = resolveDestinationRefFromHref(catalog, href);
        expect(target).toMatchObject({ kind: 'deployments', params: { projectSourceId: 'source/a',
            serverId: 'home/a', deploymentEnvironment: 'env/a' } });
        expect(target && hrefForDestinationRef(catalog, target)).toBe(href);
    });
    it('names the existing plugins destination Store while Settings keeps Plugins and specific pages keep activation', () => {
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: ALL_BUILTINS });
        const destination = catalog.find(item => item.id === 'plugins');
        expect(destination).toMatchObject({ id: 'plugins', routePath: '/plugins', title: 'settingsPlugins.surfaces.storeTitle' });
        expect(resolveDestinationRefFromHref(catalog, '/plugins?view=kind&kind=mcpServer')).toMatchObject({ kind: 'plugins' });
        expect(readDestinationInstanceTitle(catalog, resolveDestinationRefFromHref(catalog, '/settings/plugins')!))
            .toBe('settingsPlugins.surfaces.navigationTitle');
    });
    it('names the first destination Home, drawn with the house, while it opens the sessions column', () => {
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: ALL_BUILTINS });
        expect(catalog.find(destination => destination.id === 'sessions')).toMatchObject({
            title: 'common.home', icon: 'house', routePath: '/', column: 'sessions',
        });
    });
    it('opens the Home Discussion destination and keeps colliding raw IDs in different Homes distinct', () => {
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: { ...ALL_BUILTINS, discussions: true } });
        expect(catalog.find(destination => destination.id === 'discussions')).toMatchObject({
            placement: { kind: 'rail', region: 'app' }, routePath: '/discussions', activation: 'navigate', icon: 'chat-circle',
        });
        for (const href of ['/discussions?serverId=home-a', '/discussions/new?serverId=home-a',
            '/discussions/new?serverId=home-a&draftId=00000000-0000-5000-8000-000000000001',
            '/discussions/same-id?serverId=home-a', '/discussions/same-id?serverId=home-b']) {
            const target = resolveDestinationRefFromHref(catalog, href);
            expect(target).toMatchObject({ kind: 'discussions' });
            expect(target && hrefForDestinationRef(catalog, target)).toBe(href);
        }
        expect(resolveDestinationRefFromHref(catalog, '/discussions/same-id?serverId=home-a'))
            .not.toEqual(resolveDestinationRefFromHref(catalog, '/discussions/same-id?serverId=home-b'));
        const homeA = resolveDestinationRefFromHref(catalog, '/discussions/same-id?serverId=home-a')!;
        const homeB = resolveDestinationRefFromHref(catalog, '/discussions/same-id?serverId=home-b')!;
        expect(workspaceDestinationNavigationIdentity(homeA, catalog))
            .not.toBe(workspaceDestinationNavigationIdentity(homeB, catalog));
    });

    it('omits Discussions when its canonical feature decision is unavailable', () => {
        expect(resolveCompactAppDestinations({ pages: [], builtins: ALL_BUILTINS })
            .some(destination => destination.id === 'discussions')).toBe(false);
    });
    it('gives an unnamed retained destination a truthful fallback before its page publishes a title', () => {
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: {
            externalSessions: false, inbox: true, workflows: false, friends: false,
        } });
        const machine = resolveDestinationRefFromHref(catalog, '/machines/machine-a')!;
        const session = resolveDestinationRefFromHref(catalog, '/session/session-a')!;
        const prompt = resolveDestinationRefFromHref(catalog, '/settings/prompts/docs/prompt-a')!;
        expect(readDestinationInstanceTitle(catalog, machine)).toBe('settings.machines');
        expect(readDestinationInstanceTitle(catalog, session)).toBe('session.untitled');
        expect(readDestinationInstanceTitle(catalog, prompt)).toBe('promptLibrary.editPrompt');
        expect(readDestinationInstanceTitle(catalog, machine, { fallbackTitle: 'Build Mac' })).toBe('Build Mac');
    });
    it.each([
        ['/settings/actions/happier.scm.forge.github%2Factions%2Fgithub%2Fpull-request%2Fmerge',
            'actionId', 'happier.scm.forge.github/actions/github/pull-request/merge'],
        ['/settings/account/api-tokens/token-a%2Fpart', 'tokenId', 'token-a/part'],
        ['/settings/account/api-tokens/token-a', 'tokenId', 'token-a'],
        ['/settings/plugins/acme.review/policy?subPath=bindings%2F1', 'pageId', 'policy'],
    ])('round trips a registered Settings dynamic segment without synthetic query: %s', (href, param, value) => {
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: {
            externalSessions: false, inbox: false, workflows: false, friends: false,
        } });
        const target = resolveDestinationRefFromHref(catalog, href);
        expect(target).toMatchObject({ kind: 'settings', params: { [param]: value } });
        expect(target && hrefForDestinationRef(catalog, target)).toBe(href);
    });

    it('admits and round trips the Machines rail door, its machine pages and sub-pages', () => {
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: {
            externalSessions: false, inbox: false, workflows: false, friends: false,
        } });
        expect(resolveDestinationRefFromHref(catalog, '/machines')).toEqual({ kind: 'machines', params: {} });
        for (const href of ['/machines/m%201?serverId=srv%2Fa', '/machines/m1/doctor?serverId=a', '/machines/managed/p1?serverId=a']) {
            const target = resolveDestinationRefFromHref(catalog, href);
            expect(target?.kind, href).toBe('machines');
            expect(target && hrefForDestinationRef(catalog, target), href).toBe(href);
        }
    });
    it('leaves a hidden (route-owned) destination out of every placement list', () => {
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: { externalSessions: false, inbox: false, workflows: false, friends: false } });
        const accountPlacement = { kind: 'rail', region: 'account' } as const;
        expect(catalog.map(destination => destination.id)).toContain('personalize');
        expect(selectAppDestinationsInPlacement(catalog, accountPlacement).map(destination => destination.id)).not.toContain('personalize');
    });
    it('names hidden Personalize tabs at every visited step while unknown destinations remain unavailable', () => {
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: {
            externalSessions: false, inbox: false, workflows: false, friends: false,
        } });
        const personalize = catalog.find(destination => destination.id === 'personalize')!;
        expect(personalize.visibility).toBe('hidden');
        const visits: readonly Readonly<Record<string, string>>[] = [{}, { page: 'conversation' }, { page: 'notifications', anchor: 'privacy' }];
        for (const params of visits) {
            expect(readDestinationInstanceTitle(catalog, { kind: 'personalize', params })).toBe(personalize.title);
        }
        expect(readDestinationInstanceTitle(catalog, { kind: 'missing-destination', params: {} })).toBeNull();
    });
    it('admits and round trips Personalize visits without adding a launcher', () => {
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: {
            externalSessions: false, inbox: false, workflows: false, friends: false,
        } });
        for (const href of ['/personalize', '/personalize?page=style', '/personalize?page=conversation']) {
            const target = resolveDestinationRefFromHref(catalog, href);
            expect(target, href).toEqual({ kind: 'personalize', params: href.includes('?') ? { page: href.split('=')[1] } : {} });
            expect(target && hrefForDestinationRef(catalog, target), href).toBe(href);
        }
        expect(catalog.find(destination => destination.id === 'personalize')).toMatchObject({ visibility: 'hidden' });
        expect(resolveDestinationRefFromHref(catalog, '/personalize/no-such-page')).toBeNull();
        expect(resolveDestinationRefFromHref(catalog, '/personalize?page=style&page=tools')).toBeNull();
    });
    it('leaves repeated plugin locations to Expo without choosing one value', () => {
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: {
            externalSessions: false, inbox: false, workflows: false, friends: false,
        } });
        const href = '/settings/plugins/acme.review/policy?subPath=bindings%2F1&subPath=bindings%2F2';
        const route = { name: 'settings/plugins/[pluginId]/[pageId]', params: { pluginId: 'acme.review', pageId: 'policy' } };
        const query = parseQueryParams(href, route);
        expect(readPluginSettingsPageRouteParams({ ...query, ...route.params })?.subPath).toBeNull();
        expect(resolveDestinationRefFromHref(catalog, href)).toBeNull();
        const single = resolveDestinationRefFromHref(catalog, href.split('&')[0]!);
        expect(single).not.toBeNull();
        expect(readPluginSettingsPageRouteParams(single!.params)?.subPath).toBe('bindings/1');
    });

    it('admits only Settings locations with a hosted route body', () => {
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: {
            externalSessions: false, inbox: false, workflows: false, friends: false,
        } });
        expect(resolveDestinationRefFromHref(catalog, '/settings/no-such-page')).toBeNull();
        for (const href of ['/settings/embeds', '/settings/embeds/new', '/settings/embeds/token-a',
            '/settings/account/api-tokens/token-a', '/settings/voice/conversations']) {
            const target = resolveDestinationRefFromHref(catalog, href);
            expect(target, href).not.toBeNull();
            expect(target && hrefForDestinationRef(catalog, target), href).toBe(href);
        }
        expect(resolveDestinationRefFromHref(catalog, '/settings/account/api-tokens/token-a')?.params.tokenId).toBe('token-a');
    });
    it('keeps a managed Machine deep link distinct and scoped to its saved Home', () => {
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: {
            externalSessions: false, inbox: false, workflows: false, friends: false,
        } });
        const href = '/settings/machines/managed/pending-a?serverId=home-b';
        const destination = resolveDestinationRefFromHref(catalog, href);
        expect(destination).toMatchObject({ kind: 'settings', params: { id: 'pending-a', serverId: 'home-b', pageId: 'machines/managed/pending-a' } });
        expect(destination && hrefForDestinationRef(catalog, destination)).toBe(href);
    });
    it('admits the real group-qualified account href and preserves its qualified identity', () => {
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: {
            externalSessions: false, inbox: false, workflows: false, friends: false,
        } });
        const service = { pluginId: 'happier.agent.claude', localId: 'anthropic' };
        const href = resolveHref(buildConnectedAccountSettingsRoute(service, { kind: 'account', accountId: 'account-a' })!);
        const target = resolveDestinationRefFromHref(catalog, href);
        expect(target).toEqual({ kind: 'settings', params: { ...service, accountId: 'account-a', pageId: 'connected-services/account' } });
        expect(target && hrefForDestinationRef(catalog, target)).toBe('/settings/connected-services/account?pluginId=happier.agent.claude&localId=anthropic&accountId=account-a');
    });
    it('preserves nested dynamic and static route locations with canonical leaf params', () => {
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: {
            externalSessions: false, inbox: true, workflows: true, friends: true,
        } });
        for (const href of ['/session/archived', '/session/recent', '/automations/edit?id=automation-a', '/automations/automation-a/runs/run-a',
            '/workflows/edit?id=workflow-a', '/workflows/settings?serverId=home-a', '/automations/settings?serverId=home-a', '/settings/plugins/acme.notes/general',
            '/settings/agents/custom/custom-agent', '/inbox/approvals/request-a', '/inbox/approvals/request-a?serverId=home-b']) {
            const target = resolveDestinationRefFromHref(catalog, href);
            expect(target, href).not.toBeNull();
            expect(hrefForDestinationRef(catalog, target!), href).toBe(href);
        }
        expect(resolveDestinationRefFromHref(catalog, '/settings/agents/custom/custom-agent')?.params.backendId).toBe('custom-agent');
        expect(resolveDestinationRefFromHref(catalog, '/settings/plugins/acme.notes/general')?.params).toMatchObject({ pluginId: 'acme.notes', pageId: 'general' });
        expect(resolveDestinationRefFromHref(catalog, '/session/archived')?.kind).toBe('sessions');
        expect(resolveDestinationRefFromHref(catalog, '/session/recent')?.kind).toBe('sessions');
    });
});

const activationBoundary = vi.hoisted(() => ({
    pushed: [] as string[],
    searchOpens: 0,
}));
const catalogWork = vi.hoisted(() => ({ builds: 0 }));

vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({
        pathname: '/',
        router: {
            push: (href: unknown) => { activationBoundary.pushed.push(String(href)); },
            navigate: (href: unknown) => { activationBoundary.pushed.push(String(href)); },
        },
    }).module;
});

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    const base = createTextModuleMock();
    return createTextModuleMock({ translate: (key, params) => {
        // Observe the existing localization boundary once per real DTO construction;
        // the page/tab selectors and all catalog logic remain real.
        if (key === 'common.home') catalogWork.builds += 1;
        return base.t(key, params);
    } });
});

const page = Object.freeze({
    target: { kind: 'app' as const },
    visible: true,
    id: 'plugin:acme.notes:notes',
    pluginId: 'acme.notes',
    descriptorId: 'notes',
    localId: 'notes',
    label: 'Notes',
    icon: 'note',
    order: 40,
    disabledReason: null,
    placement: {} as PluginPage['placement'],
    routePath: '/plugins/acme.notes/notes',
} satisfies PluginPage);

describe('a plugin page presenting another of its views', () => {
    it('names the view its route carries before the page mounts (cold load of `?view=`)', () => {
        // A plugin page that presents a sibling view a lens apart writes `?view=` into its route (LIST-R2). On a cold
        // load nothing has mounted to publish a title, so the static title is the only one shown: it must be the view's.
        const tasks = { ...page, id: 'plugin:acme.notes:tasks', descriptorId: 'tasks', localId: 'tasks', label: 'Tasks',
            routePath: '/plugins/acme.notes/tasks' } satisfies PluginPage;
        const catalog = resolveCompactAppDestinations({ builtins: ALL_BUILTINS, pages: [page, tasks] });
        const viewed = resolveDestinationRefFromHref(catalog, '/plugins/acme.notes/notes/tasks,mine?view=tasks');
        expect(viewed && readDestinationInstanceTitle(catalog, viewed)).toBe('Tasks');
        // No view, or a view the plugin does not declare, keeps the page's own name.
        const plain = resolveDestinationRefFromHref(catalog, '/plugins/acme.notes/notes/tasks,mine');
        expect(plain && readDestinationInstanceTitle(catalog, plain)).toBe('Notes');
        const unknown = resolveDestinationRefFromHref(catalog, '/plugins/acme.notes/notes?view=missing');
        expect(unknown && readDestinationInstanceTitle(catalog, unknown)).toBe('Notes');
    });
});

describe('retained Zen links', () => {
    // A link the workspace cannot resolve withdraws the whole workspace shell for one render (every retained tab
    // layer unmounts, then remounts after the redirect: P03-UI-B measured 1,051 layers on one /zen open). The retired
    // Zen paths therefore resolve to the Tasks page they redirect to, so the workspace keeps hosting through them.
    const declarations = projectPluginPortableUiDeclarationsV1(PluginPortableReleaseManifestV1Schema.parse(triageManifest));
    const projection = normalizePluginInstalledUiDeclarations(declarations, 'web');
    const target = { kind: 'app' } as const;
    const pages = resolvePluginPages({ target, placements: selectPluginPagePlacements(projection, { container: 'appPage', targetKind: target.kind }) });
    const catalog = resolveCompactAppDestinations({ builtins: ALL_BUILTINS, pages });

    const taskPage = buildPluginAppPageRoutePath({ pluginId: 'happier.triage', localId: 'tasks',
        subPath: buildTriageEntryRouteSegmentV1({ source: { pluginId: 'happier.triage', localId: 'internal' },
            kindId: 'task', collisionScope: 'personal', entryId: 'task-1' }) });
    it.each([
        ['/zen', '/plugins/happier.triage/tasks'],
        ['/zen/new', '/plugins/happier.triage/tasks'],
        ['/zen/task-1', taskPage],
        ['/zen/view?id=task-1', taskPage],
    ])('resolves %s to the Tasks destination it redirects to', (legacy, canonical) => {
        const dispose = publishCommittedAppShellPluginUiProjection(() => null, undefined, undefined, undefined, undefined,
            undefined, undefined, undefined, undefined, undefined, undefined, undefined, () => ({ projection, pending: false }));
        try {
            expect(catalog.some(destination => destination.id === 'plugin:happier.triage:tasks')).toBe(true);
            const expected = resolveDestinationRefFromHref(catalog, canonical);
            expect(expected).not.toBeNull();
            expect(resolveDestinationRefFromHref(catalog, legacy)).toEqual(expected);
        } finally {
            dispose();
        }
    });

    it('stays unresolved without a published Tasks declaration', () => {
        expect(resolveDestinationRefFromHref(resolveCompactAppDestinations({ builtins: ALL_BUILTINS, pages: [] }), '/zen')).toBeNull();
    });
});

const appSidebarTab = Object.freeze({
    id: 'plugin:acme.review:review-panel',
    owner: 'plugin',
    label: 'Review',
    icon: 'check-square',
    order: 50,
    scopes: ['app'],
    mobileSurfaces: { app: 'plugin' },
    plugin: { pluginId: 'acme.review', descriptorId: 'review-panel' },
    placement: {
        binding: {
            destination: { pluginId: 'acme.review', localId: 'review-panel' },
        },
    },
} as unknown as RightSidebarPluginTabDefinition);

function createProjectedAppPage(): PluginUiSurfacePlacementProjection {
    return {
        ...createPluginPagePlacementFixture({ pluginId: 'acme.notes', localId: 'notes', title: 'Notes', targetKind: 'app' }),
        id: 'surfacePlacement:acme.notes:notes',
        pluginId: 'acme.notes',
        occurrenceId: 'acme-notes-occurrence',
        contributionKind: 'surfacePlacement',
        descriptorId: 'notes',
        target: { kind: 'app' },
        renderer: { kind: 'hostedWeb', contributionId: 'notes-renderer' },
        display: { developerFallback: 'Notes', iconToken: 'note' },
        availability: { state: 'available', reason: 'available', diagnostics: [] },
        headerActions: [],
        order: 40,
    };
}

function CompactCatalogProbe() {
    const destinations = useCompactAppDestinations();
    return React.createElement('CompactCatalogProbe', { destinations });
}

const ALL_BUILTINS = Object.freeze({
    search: true,
    externalSessions: true,
    inbox: true,
    workflows: true,
    friends: false,
    bots: true,
});
const CORE_BUILTINS = Object.freeze({
    search: true,
    externalSessions: false,
    inbox: false,
    workflows: false,
    friends: false,
});

function pageWith(localId: string, extra: Partial<PluginPage> = {}): PluginPage {
    return Object.freeze({
        ...page,
        id: `plugin:acme.${localId}:${localId}` as const,
        pluginId: `acme.${localId}`,
        descriptorId: localId,
        localId,
        label: localId,
        routePath: `/plugins/acme.${localId}/${localId}`,
        ...extra,
    });
}

const ids = (destinations: readonly { id: string }[]) => destinations.map((destination) => destination.id);

describe('resolveCompactAppDestinations', () => {
    // Row 83 (VISUAL-CHECK 12-18 13:53): More and the pinned phone bar drew Artifacts and Sessions with one mark.
    // Contextual pages (the Bots store in the Plugins column) wait in Customize, outside More, and are not judged here.
    it('gives every destination More lists its own mark', () => {
        const destinations = resolveCompactAppDestinations({ builtins: { ...ALL_BUILTINS, friends: true, discussions: true }, pages: [] })
            .filter(destination => isCompactAppDestinationVisible(destination) && destination.contextual !== true);
        const byIcon = new Map<string, string[]>();
        for (const destination of destinations) byIcon.set(destination.icon, [...(byIcon.get(destination.icon) ?? []), destination.id]);
        expect([...byIcon.values()].filter((shared) => shared.length > 1)).toEqual([]);
    });

    it('gives every destination a bindable command and preserves existing Search and Settings equivalents', () => {
        const destinations = resolveCompactAppDestinations({ builtins: { ...ALL_BUILTINS, friends: true, discussions: true }, pages: [pageWith('notes', { requestedPlacement: { kind: 'rail' } })] });
        expect(destinations.find(destination => destination.id === 'sessions')?.shortcut).toBe('app.destination:sessions');
        expect(destinations.find(destination => destination.id === 'search')?.shortcut).toBe('commandPalette.open');
        expect(destinations.find(destination => destination.id === 'settings')?.shortcut).toBe('settings.open');
        expect(destinations.every(destination => Boolean(destination.shortcut))).toBe(true);
        const commands = resolveKeyboardCommands({}, readAppDestinationKeyboardCommands(destinations));
        for (const destination of destinations) {
            const command = commands.find(command => command.id === destination.shortcut);
            expect(command).toBeDefined();
            if (command?.id.startsWith('app.destination:') && !['sessions', 'inbox', 'machines', 'projects'].includes(destination.id)) {
                expect(command.defaultBinding).toBeUndefined();
                expect(command.defaultBindings).toBeUndefined();
            }
        }
    });

    it('retains default destination keys when catalog availability and titles are composed', () => {
        const commands = readAppDestinationKeyboardCommands(resolveCompactAppDestinations({ builtins: ALL_BUILTINS, pages: [] }));
        for (const [index, id] of ['sessions', 'inbox', 'machines', 'projects'].entries()) {
            expect(commands.find(command => command.id === `app.destination:${id}`)?.defaultBinding?.binding).toBe(`Mod+Alt+Shift+${index + 1}`);
        }
    });

    it('keeps unavailable builtins and plugin destinations discoverable for shortcut assignment', () => {
        const page = pageWith('notes', { disabledReason: 'plugin_disabled' });
        const destinations = resolveCompactAppDestinations({ builtins: CORE_BUILTINS, pages: [page] });
        const commands = readAppDestinationKeyboardCommands(destinations);
        expect(commands.find(command => command.id === 'app.destination:inbox')).toMatchObject({ available: false });
        expect(commands.find(command => command.id === 'app.destination:sessions')).toMatchObject({ available: true });
        expect(commands.find(command => command.id === destinations.find(destination => destination.id === page.id)?.shortcut))
            .toMatchObject({ settingsTitle: page.label, available: false });
    });

    it('publishes equal catalogs by identity and only replaces the page whose metadata changed', () => {
        const pages = [pageWith('notes'), pageWith('journal')];
        const baseline = resolveCompactAppDestinations({ builtins: ALL_BUILTINS, pages });
        expect(resolveCompactAppDestinations({ builtins: ALL_BUILTINS, pages: pages.map(page => ({ ...page })), baseline })).toBe(baseline);
        const changed = resolveCompactAppDestinations({ builtins: ALL_BUILTINS, pages: [pages[0]!, { ...pages[1]!, label: 'Changed' }], baseline });
        expect(changed.filter(row => !baseline.includes(row))).toHaveLength(1);
        expect(changed.find(row => row.id === pages[0]!.id)).toBe(baseline.find(row => row.id === pages[0]!.id));
    });
    it('lists every built-in shell destination in the one catalog, each with its placement', () => {
        const destinations = resolveCompactAppDestinations({ builtins: ALL_BUILTINS, pages: [] });
        expect(destinations.map((destination) => [destination.id, destination.placement])).toEqual([
            // Owner Q8 (2026-10-30): the app's own entries stand in bands — Work, Together, Library.
            ['sessions', { kind: 'rail', region: 'app' }],
            ['sessionsLibrary', { kind: 'rail', region: 'app' }],
            ['browseExistingSessions', { kind: 'rail', region: 'app' }],
            ['search', { kind: 'rail', region: 'app' }],
            ['inbox', { kind: 'rail', region: 'app' }],
            ['projects', { kind: 'rail', region: 'app' }],
            // One Workflows destination (FIN 04 §3.1): there is no Automations row.
            ['workflows', { kind: 'rail', region: 'app' }],
            // Bots last of Together, with its rail pins under it (lab `b-rail A`).
            ['bots', { kind: 'rail', region: 'app' }],
            ['deployments', { kind: 'rail', region: 'app' }],
            ['monitoring', { kind: 'rail', region: 'app' }],
            // Boards (INT §5.1): its own column listing the user's boards.
            ['boards', { kind: 'rail', region: 'app' }],
            // Artifacts (RU2 §9.6): a full page over the Account Artifact store, after Boards.
            ['artifacts', { kind: 'rail', region: 'app' }],
            ['reviews', { kind: 'rail', region: 'app' }],
            // The bulk composer's page: hidden, catalogued for its tab and title (BULK-COMPOSE-1117).
            ['sessions.compose', { kind: 'column', column: 'sessions' }],
            // A folder's Work: hidden, catalogued for its tab.
            ['sessions.folder', { kind: 'column', column: 'sessions' }],
            ['store.bots', { kind: 'column', column: 'plugins' }],
            ['plugins', { kind: 'rail', region: 'plugins' }],
            // The Machines page's rail door, drawn on the rail by its own footer control (plan 10 §4.2).
            ['machines', { kind: 'rail', region: 'account' }],
            ['settings', { kind: 'rail', region: 'account' }],
            ['personalize', { kind: 'rail', region: 'account' }],
            ['captured-file', { kind: 'rail', region: 'account' }],
            ['bot-template', { kind: 'rail', region: 'account' }],
            ['team-setup', { kind: 'rail', region: 'account' }],
            ['changelog', { kind: 'rail', region: 'account' }],
            ['runs', { kind: 'rail', region: 'account' }],
        ]);
        expect(destinations.find((destination) => destination.id === 'machines'))
            .toMatchObject({ column: 'machines', routePath: '/machines', activation: 'navigate', railControl: 'footer' });
        expect(destinations.find((destination) => destination.id === 'search')).toMatchObject({ activation: 'overlay' });
        expect(destinations.find((destination) => destination.id === 'sessions')).toMatchObject({ column: 'sessions', activation: 'navigate' });
        expect(destinations.find((destination) => destination.id === 'workflows')).toMatchObject({ column: 'workflows', routePath: '/workflows' });
        expect(destinations.find((destination) => destination.id === 'boards')).toMatchObject({ column: 'boards', routePath: '/boards' });
        expect(destinations.find((destination) => destination.id === 'artifacts')).toMatchObject({ routePath: '/artifacts', activation: 'navigate' });
        expect(destinations.find((destination) => destination.id === 'artifacts')).not.toHaveProperty('column');
        expect(destinations.find((destination) => destination.id === 'captured-file'))
            .toMatchObject({ routePath: '/files/captured', visibility: 'hidden' });
        // The release notes page is a tab like the others, named for its tab and title.
        expect(destinations.find((destination) => destination.id === 'changelog'))
            .toMatchObject({ routePath: '/changelog', title: 'navigation.whatsNew', visibility: 'hidden' });
        expect(destinations.find((destination) => destination.id === 'reviews'))
            .toMatchObject({ routePath: '/reviews', activation: 'navigate', band: 'library', column: 'reviews' });
        // Feature-disabled built-ins are omitted, including the Bots roster.
        expect(ids(resolveCompactAppDestinations({ builtins: CORE_BUILTINS, pages: [] })))
            .toEqual(['sessions', 'sessionsLibrary', 'search', 'projects', 'deployments', 'monitoring', 'boards', 'artifacts', 'reviews', 'sessions.compose', 'sessions.folder', 'store.bots', 'plugins', 'machines', 'settings', 'personalize', 'captured-file', 'bot-template', 'team-setup', 'changelog', 'runs']);
        const everything = resolveCompactAppDestinations({ builtins: { ...ALL_BUILTINS, friends: true, discussions: true }, pages: [pageWith('notes', { requestedPlacement: { kind: 'rail' } })] });
        expect(everything.filter(destination => destination.placement.kind === 'rail')
            .map(destination => [destination.id, resolveAppRailBand(destination)])).toEqual([
            ['sessions', 'work'], ['sessionsLibrary', 'library'], ['browseExistingSessions', 'library'],
            ['search', 'work'], ['inbox', 'work'], ['projects', 'work'], ['workflows', 'work'],
            ['discussions', 'together'], ['friends', 'together'], ['bots', 'together'],
            ['deployments', 'library'], ['monitoring', 'library'], ['boards', 'library'], ['artifacts', 'library'], ['reviews', 'library'],
            ['plugins', 'plugins'], ['plugin:acme.notes:notes', 'plugins'],
            ['machines', 'account'], ['settings', 'account'], ['personalize', 'account'], ['captured-file', 'account'], ['bot-template', 'account'], ['team-setup', 'account'], ['changelog', 'account'], ['runs', 'account'],
        ]);
    });

    it('places a plugin page on the rail or in a named column, and falls back to the rail for a column this host lacks', () => {
        const destinations = resolveCompactAppDestinations({
            builtins: CORE_BUILTINS,
            pages: [
                pageWith('rail', { requestedPlacement: { kind: 'rail' } }),
                pageWith('quiet'),
                pageWith('prompts', { requestedPlacement: { kind: 'column', column: 'sessions' } }),
                pageWith('later', { requestedPlacement: { kind: 'column', column: 'workflows' } }),
            ],
        });
        const placements = Object.fromEntries(destinations.map((destination) => [destination.id, destination.placement]));
        expect(placements['plugin:acme.rail:rail']).toEqual({ kind: 'rail', region: 'plugins' });
        expect(placements['plugin:acme.prompts:prompts']).toEqual({ kind: 'column', column: 'sessions' });
        expect(placements['plugin:acme.later:later']).toEqual({ kind: 'rail', region: 'plugins' });
        // Owner Q3 (2026-10-30): a page that asks for no placement is contextual — catalogued in the plugins
        // region, so the person can pin it, but not on the rail until they do. Asking for the rail opts in.
        const byId = Object.fromEntries(destinations.map((destination) => [destination.id, destination]));
        expect(placements['plugin:acme.quiet:quiet']).toEqual({ kind: 'rail', region: 'plugins' });
        expect(byId['plugin:acme.quiet:quiet']).toMatchObject({ contextual: true });
        expect(byId['plugin:acme.rail:rail']).not.toHaveProperty('contextual');
        expect(byId['plugin:acme.later:later']).not.toHaveProperty('contextual');
    });

    it('makes an App right-sidebar tab without a placement contextual too', () => {
        const [tab] = resolveCompactAppDestinations({ builtins: CORE_BUILTINS, pages: [], rightSidebarTabs: [appSidebarTab] })
            .filter((destination) => destination.kind === 'plugin');
        expect(tab).toMatchObject({ placement: { kind: 'rail', region: 'plugins' }, contextual: true });
    });

    it('retains an unavailable qualified page as its exact destination instead of substituting another launcher', () => {
        const destinations = resolveCompactAppDestinations({
            builtins: CORE_BUILTINS,
            pages: [Object.freeze({ ...page, disabledReason: 'plugin_disabled' })],
        });
        expect(destinations.find((destination) => destination.kind === 'plugin')).toMatchObject({
            id: 'plugin:acme.notes:notes',
            destination: { pluginId: 'acme.notes', localId: 'notes' },
            availability: 'unavailable',
            unavailableReason: 'plugin_disabled',
        });
    });

    it('projects an admitted App right-sidebar tab through the same catalog', () => {
        const destinations = resolveCompactAppDestinations({
            builtins: CORE_BUILTINS,
            pages: [],
            rightSidebarTabs: [appSidebarTab],
        });
        expect(destinations.find((destination) => destination.kind === 'plugin')).toMatchObject({
            container: 'rightSidebarTab',
            id: 'rightSidebarTab:plugin:acme.review:review-panel',
            destination: { pluginId: 'acme.review', localId: 'review-panel' },
            placement: { kind: 'rail', region: 'plugins' },
            activation: 'rightSidebarTab',
            availability: 'available',
        });
    });

    it('lists one surface once when its renderer is both an App page and an App right-sidebar tab', () => {
        const sharedRenderer = { pluginId: 'acme.review', localId: 'review-renderer' };
        const reviewPage = Object.freeze({
            ...page,
            id: 'plugin:acme.review:review-page',
            pluginId: 'acme.review',
            descriptorId: 'review-page',
            localId: 'review-page',
            label: 'Review',
            placement: {
                binding: {
                    destination: { pluginId: 'acme.review', localId: 'review-page' },
                    renderer: sharedRenderer,
                },
            } as unknown as PluginPage['placement'],
            routePath: '/plugins/acme.review/review-page',
        } satisfies PluginPage);
        const sameSurfaceTab = Object.freeze({
            ...appSidebarTab,
            placement: {
                binding: {
                    destination: { pluginId: 'acme.review', localId: 'review-panel' },
                    renderer: sharedRenderer,
                },
            },
        } as unknown as RightSidebarPluginTabDefinition);
        const otherSurfaceTab = Object.freeze({
            ...appSidebarTab,
            id: 'plugin:acme.review:activity-panel',
            label: 'Activity',
            placement: {
                binding: {
                    destination: { pluginId: 'acme.review', localId: 'activity-panel' },
                    renderer: { pluginId: 'acme.review', localId: 'activity-renderer' },
                },
            },
        } as unknown as RightSidebarPluginTabDefinition);

        const plugins = resolveCompactAppDestinations({
            builtins: CORE_BUILTINS,
            pages: [reviewPage],
            rightSidebarTabs: [sameSurfaceTab, otherSurfaceTab],
        }).filter((destination) => destination.kind === 'plugin');

        expect(ids(plugins)).toEqual([
            'plugin:acme.review:review-page',
            'rightSidebarTab:plugin:acme.review:activity-panel',
        ]);
    });

    it('keeps built-in anchors ahead of plugin peers in a group; a plugin rank orders only its peers', () => {
        const destinations = resolveCompactAppDestinations({
            builtins: ALL_BUILTINS,
            pages: [
                pageWith('late', { rankHint: 5 }),
                pageWith('eager', { rankHint: -100, order: -50 }),
                pageWith('prompts', { requestedPlacement: { kind: 'column', column: 'sessions' }, rankHint: -100 }),
            ],
        });
        const plugins = destinations.filter((destination) => destination.placement.kind === 'rail' && destination.placement.region === 'plugins');
        expect(ids(plugins)).toEqual(['plugins', 'plugin:acme.eager:eager', 'plugin:acme.late:late']);
        const sessionsColumn = destinations.filter((destination) => destination.placement.kind === 'column' && destination.placement.column === 'sessions');
        expect(ids(sessionsColumn)).toEqual(['sessions.compose', 'sessions.folder', 'plugin:acme.prompts:prompts']);
    });
});

describe('catalog destination instances', () => {
    const catalog = resolveCompactAppDestinations({ builtins: ALL_BUILTINS, pages: [page] });

    it('reads the bulk composer as Compose beside the Sessions column, never as a session, and lists it nowhere', () => {
        const compose = resolveCurrentAppDestination(catalog, '/session/compose');
        expect(compose).toMatchObject({ id: 'sessions.compose', icon: 'pencil-simple', placement: { kind: 'column', column: 'sessions' } });
        expect(isCompactAppDestinationVisible(compose!)).toBe(false);
        expect(resolveCurrentAppDestination(catalog, '/session/sess-a')?.id).toBe('sessions');
        // The tab opened on the composer is a Compose tab, not a session called "compose".
        expect(resolveDestinationRefFromHref(catalog, '/session/compose?dataId=seed-1')?.kind).toBe('sessions.compose');
        // A tab resolves its glyph from its href, query included: the Compose tab draws the Compose glyph (live 11-18).
        expect(resolveCurrentAppDestination(catalog, '/session/compose?dataId=seed-1')?.icon).toBe('pencil-simple');
        expect(resolveCurrentAppDestination(catalog, '/session/compose#top')?.id).toBe('sessions.compose');
    });

    it('gives each folder of Sessions its own tab beside the Sessions column, and lists it nowhere', () => {
        const href = '/session-folder/folder-a?serverId=home-a';
        const ref = resolveDestinationRefFromHref(catalog, href);
        expect(ref).toMatchObject({ kind: 'sessions.folder', params: { folderId: 'folder-a', serverId: 'home-a' } });
        expect(hrefForDestinationRef(catalog, ref!)).toBe(href);
        const folder = resolveCurrentAppDestination(catalog, href);
        expect(folder).toMatchObject({ id: 'sessions.folder', icon: 'folder-open', placement: { kind: 'column', column: 'sessions' } });
        expect(isCompactAppDestinationVisible(folder!)).toBe(false);
    });

    it('round-trips distinct session, project, workflow, settings, and qualified plugin page identities', () => {
        const hrefs = [
            '/session/sess-a?serverId=home-a',
            '/projects/workspace-1',
            '/workflows/runs/run-1?invocationId=inv-1',
            '/workflows/runs/run-1?target=occurrence&automationId=automation-1&serverId=home-b',
            '/settings/providers/connection-1/models',
            '/plugins/acme.notes/notes/folder/item',
        ];
        const refs = hrefs.map((href) => resolveDestinationRefFromHref(catalog, href));
        expect(refs).toEqual([
            { kind: 'session', params: { id: 'sess-a', serverId: 'home-a' } },
            { kind: 'project', params: { workspaceRefId: 'workspace-1' } },
            { kind: 'workflowRun', params: { runId: 'run-1', invocationId: 'inv-1' } },
            { kind: 'workflowRun', params: { runId: 'run-1', target: 'occurrence', automationId: 'automation-1', serverId: 'home-b' } },
            { kind: 'settings', params: { pageId: 'providers/connection-1/models', connectionId: 'connection-1' } },
            { kind: page.id, params: { pluginId: 'acme.notes', localId: 'notes', subPath: 'folder/item' } },
        ]);
        expect(refs.map((ref) => ref && hrefForDestinationRef(catalog, ref))).toEqual(hrefs);
    });

    it('does not confuse sibling session servers or plugin page prefixes', () => {
        expect(resolveDestinationRefFromHref(catalog, '/session/sess-a?serverId=home-b')).toEqual({
            kind: 'session', params: { id: 'sess-a', serverId: 'home-b' },
        });
        expect(resolveDestinationRefFromHref(catalog, '/plugins/acme.notes/notes2')).toEqual({
            kind: 'plugin:acme.notes:notes2', params: { pluginId: 'acme.notes', localId: 'notes2' },
        });
        expect(resolveCurrentAppDestination(catalog, '/plugins/acme.notes/notes2')).toBeNull();
    });

    it('keeps session details and automation identities addressable as tabs', () => {
        const details = '/session/sess-a/details?serverId=home-a&details=file&path=src%2Findex.ts';
        const automation = '/automations/auto-1';
        expect(resolveDestinationRefFromHref(catalog, details)).toEqual({
            kind: 'sessionDetails',
            params: { id: 'sess-a', serverId: 'home-a', details: 'file', path: 'src/index.ts' },
        });
        expect(hrefForDestinationRef(catalog, resolveDestinationRefFromHref(catalog, details)!)).toBe(details);
        expect(resolveDestinationRefFromHref(catalog, automation)).toEqual({
            kind: 'automation', params: { id: 'auto-1' },
        });
        expect(hrefForDestinationRef(catalog, resolveDestinationRefFromHref(catalog, automation)!)).toBe(automation);
    });

    it('addresses a new pull request as a session-scoped Details destination', () => {
        const tab = createSessionScmPullRequestDetailsTab();
        const detailsParams = buildActiveDetailsRouteParams([tab], tab.key);
        const href = `/session/sess-a/details?serverId=home-a&${new URLSearchParams(detailsParams)}`;
        const ref = resolveDestinationRefFromHref(catalog, href);
        expect(ref).toEqual({
            kind: 'sessionDetails',
            params: { id: 'sess-a', serverId: 'home-a', details: 'scmPullRequest' },
        });
        expect(hrefForDestinationRef(catalog, ref!)).toBe(href);
    });

    it('addresses the Session Computer as a Details destination a workspace tab can open', () => {
        const tab = createComputerScreenDetailsTab({ machineId: 'machine-1', title: 'Computer' });
        const href = `/session/sess-a/details?serverId=home-a&${new URLSearchParams(buildActiveDetailsRouteParams([tab], tab.key))}`;
        const ref = resolveDestinationRefFromHref(catalog, href);
        expect(ref).toEqual({
            kind: 'sessionDetails',
            params: { id: 'sess-a', serverId: 'home-a', details: 'computer', machineId: 'machine-1' },
        });
        expect(hrefForDestinationRef(catalog, ref!)).toBe(href);
    });

    it('rejects Details destinations that the existing Details owner cannot render', () => {
        for (const href of [
            '/session/sess-a/details?serverId=home-a&details=newPullRequest',
            '/session/sess-a/details?details=file',
            '/session/sess-a/details?details=file&path=..%2Fprivate',
            '/session/sess-a/details?details=discussion',
            '/session/sess-a/details/extra?details=scmPullRequest',
        ]) {
            expect(resolveDestinationRefFromHref(catalog, href), href).toBeNull();
        }
        expect(hrefForDestinationRef(catalog, {
            kind: 'sessionDetails', params: { id: 'sess-a', details: 'newPullRequest' },
        })).toBeNull();
    });

    it('preserves independent Details targets and Home addresses for one session', () => {
        const hrefs = [
            '/session/sess-a/details?serverId=home-a&details=file&path=src%2Fa.ts',
            '/session/sess-a/details?serverId=home-a&details=file&path=src%2Fb.ts',
            '/session/sess-a/details?serverId=home-b&details=file&path=src%2Fa.ts',
            '/session/sess-a/details?serverId=home-a&details=board&boardItemId=item-1',
            '/session/sess-a/details?serverId=home-a&details=terminal&terminalInstanceId=term-2',
        ];
        const refs = hrefs.map((href) => resolveDestinationRefFromHref(catalog, href));
        expect(refs.every((ref) => ref?.kind === 'sessionDetails' && ref.params.id === 'sess-a')).toBe(true);
        expect(new Set(refs.map((ref) => JSON.stringify(ref))).size).toBe(hrefs.length);
        expect(refs.map((ref) => ref && hrefForDestinationRef(catalog, ref))).toEqual(hrefs);
    });

    it('keeps project subpages and workflow definitions distinct from their parent collections', () => {
        const projectFiles = '/projects/workspace-1/code?worktreeId=tree-2';
        const workflow = '/workflows/workflow-1';
        expect(resolveDestinationRefFromHref(catalog, projectFiles)).toEqual({
            kind: 'project',
            params: { workspaceRefId: 'workspace-1', pageId: 'code', worktreeId: 'tree-2' },
        });
        expect(hrefForDestinationRef(catalog, resolveDestinationRefFromHref(catalog, projectFiles)!)).toBe(projectFiles);
        expect(resolveDestinationRefFromHref(catalog, workflow)).toEqual({
            kind: 'workflow', params: { id: 'workflow-1' },
        });
        // The destination's own pages are not workflow identities.
        expect(resolveDestinationRefFromHref(catalog, '/workflows/settings')?.kind).not.toBe('workflow');
        expect(resolveDestinationRefFromHref(catalog, '/workflows/runs')?.kind).not.toBe('workflow');
        // P04 U1: Events belongs to the collection, never a saved definition named "events".
        expect(resolveDestinationRefFromHref(catalog, '/workflows/events')?.kind).toBe('workflows');
        expect(resolveDestinationRefFromHref(catalog, '/workflows/%65vents')?.kind).toBe('workflows');
        expect(hrefForDestinationRef(catalog, resolveDestinationRefFromHref(catalog, workflow)!)).toBe(workflow);
    });

    it('preserves the Project file anchor query and refuses unpublished aliases', () => {
        const href = '/projects/workspace-1/code?serverId=home-b&worktreeId=checkout-a&initialFile=src%2Fa.ts&anchor=range&startLine=9&endLine=12';
        const ref = resolveDestinationRefFromHref(catalog, href);
        expect(ref).not.toBeNull();
        expect(hrefForDestinationRef(catalog, ref!)).toBe(href);
        for (const alias of ['files', 'git', 'details']) {
            expect(resolveDestinationRefFromHref(catalog, `/projects/workspace-1/${alias}`)).toBeNull();
            expect(hrefForDestinationRef(catalog, { kind: 'project', params: { workspaceRefId: 'workspace-1', pageId: alias } })).toBeNull();
        }
    });
    it('keeps qualified plugin page locations under the exact Project identity, including unavailable pages', () => {
        for (const workspaceRefId of ['workspace-1', 'workspace-2']) {
            const href = `/projects/${workspaceRefId}/plugins/acme.tools/builds/runs/42?serverId=home-b&worktreeId=checkout-a`;
            const ref = resolveDestinationRefFromHref(catalog, href);
            expect(ref).toMatchObject({ kind: 'project', params: { workspaceRefId, pluginId: 'acme.tools', localId: 'builds',
                pageId: 'plugins/acme.tools/builds/runs/42', serverId: 'home-b', worktreeId: 'checkout-a' } });
            expect(hrefForDestinationRef(catalog, ref!)).toBe(href);
        }
        expect(resolveDestinationRefFromHref(catalog, '/projects/workspace-1/plugins/acme.tools/builds/runs/%2E%2E')).toBeNull();
    });
    it('preserves an addressed setting when a page is opened from search', () => {
        const href = '/settings/appearance?setting=theme#theme';
        const ref = resolveDestinationRefFromHref(catalog, href);
        expect(ref).toEqual({
            kind: 'settings',
            params: { pageId: 'appearance', setting: 'theme', anchor: 'theme' },
        });
        expect(hrefForDestinationRef(catalog, ref!)).toBe(href);
    });
});

describe('resolveCurrentAppDestination', () => {
    const catalog = resolveCompactAppDestinations({
        builtins: ALL_BUILTINS,
        pages: [page, pageWith('prompts', { requestedPlacement: { kind: 'column', column: 'sessions' } })],
        rightSidebarTabs: [appSidebarTab],
    });
    const at = (pathname: string) => resolveCurrentAppDestination(catalog, pathname)?.id ?? null;

    it('resolves claimed routes to their most specific destination and leaves unclaimed routes without one', () => {
        expect(at('/')).toBe('sessions');
        expect(at('/session/abc/files')).toBe('sessions');
        expect(at('/runs')).toBe('runs');
        expect(at('/new/pick/server')).toBeNull();
        expect(at('/workflows')).toBe('workflows');
        expect(at('/workflows/wf-1')).toBe('workflows');
        expect(at('/boards')).toBe('boards');
        expect(at('/boards/board-1')).toBe('boards');
        expect(at('/artifacts')).toBe('artifacts');
        expect(at('/artifacts/artifact-1')).toBe('artifacts');
        expect(at('/artifacts/edit/artifact-1')).toBe('artifacts');
        expect(at('/projects')).toBe('projects');
        expect(at('/projects/ws-1/code')).toBe('projects');
        // Services: its page and every Environment page stand beside the Services column.
        expect(at('/projects/deployments')).toBe('deployments');
        expect(at('/deployments/source-1')).toBe('deployments');
        expect(at('/inbox/approvals')).toBe('inbox');
        // The Automation pages that remain open inside the one Workflows destination.
        expect(at('/automations/a-1')).toBe('workflows');
        expect(at('/search')).toBe('search');
        expect(at('/external/browse')).toBe('browseExistingSessions');
        expect(at('/settings/home/srv%201/people/acc')).toBe('settings');
        expect(at('/settings/plugins/panels')).toBe('settings');
        expect(at('/plugins/')).toBe('plugins');
        expect(at('/plugins/listing')).toBe('plugins');
        expect(at('/plugins/acme.tools')).toBe('plugins');
        // Even its unavailable state belongs to the app-page route.
        expect(at('/plugins/acme.gone/page')).toBeNull();
        expect(at('/plugins/acme.notes/notes')).toBe('plugin:acme.notes:notes');
        expect(at('/plugins/acme.notes/notes/history/1')).toBe('plugin:acme.notes:notes');
        expect(at('/plugins/acme.prompts/prompts')).toBe('plugin:acme.prompts:prompts');
    });

    it('calls a page a main screen only on a rail destination\'s own route', () => {
        const together = resolveCompactAppDestinations({ builtins: { ...ALL_BUILTINS, discussions: true, friends: true }, pages: [page] });
        const root = (pathname: string) => isAppDestinationRootPath(together, pathname);
        // The Machines destination's fleet pages are its own top-level pages, drawn as main screens (lab rdMach-fUpdp/fActp).
        for (const main of ['/boards', '/boards/', '/discussions', '/artifacts', '/friends', '/plugins', '/workflows', '/plugins/acme.notes/notes',
            '/machines', '/machines/updates', '/machines/activity']) {
            expect([main, root(main)]).toEqual([main, true]);
        }
        // Pages a main screen pushes, an entry inside a column, and routes no destination claims keep their Back.
        for (const sub of ['/boards/board-1', '/discussions/d-1', '/artifacts/artifact-1', '/friends/search', '/plugins/listing', '/machines/m-1',
            '/plugins/acme.notes/notes/history/1', '/external/browse', '/plugins/bots', '/new/pick/server', '/settings/appearance',
            // Presets is a record collection the Machines page opens: on a phone it keeps its Back to Machines (round 18).
            '/machines/presets']) {
            expect([sub, root(sub)]).toEqual([sub, false]);
        }
    });
});

describe('useActivateAppDestination', () => {
    it('captures the active Home when opening Discussions from the shared destination launcher', async () => {
        const priorSnapshot = getAppliedActiveServerSnapshot();
        const priorAvailability = isAppliedActiveServerRuntimeAvailable();
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: { ...ALL_BUILTINS, discussions: true } });
        const discussions = catalog.find(destination => destination.id === 'discussions');
        expect(discussions).toBeDefined();
        let activate: ReturnType<typeof useActivateAppDestination> | null = null;
        function Probe() { activate = useActivateAppDestination(); return null; }
        await renderScreen(React.createElement(Probe));
        try {
            storage.setState({ profileScope: { serverId: 'home-b', accountId: 'account-b' } });
            publishAppliedActiveServerSnapshot({ serverId: 'home-b', serverUrl: 'https://home-b.test', generation: 7 });
            activate!(discussions!);
            expect(activationBoundary.pushed.at(-1)).toBe('/discussions?serverId=home-b');
        } finally {
            publishAppliedActiveServerSnapshot(priorSnapshot, priorAvailability);
        }
    });

    it('keeps the Bots roster distinct from Search and does not navigate without its mounted roster owner', async () => {
        const catalog = resolveCompactAppDestinations({ builtins: ALL_BUILTINS, pages: [] });
        const bots = catalog.find(destination => destination.id === 'bots');
        expect(bots).toMatchObject({ activation: 'botsRoster', availability: 'unavailable', placement: { kind: 'rail', region: 'app' } });
        const before = { pushed: [...activationBoundary.pushed], searchOpens: activationBoundary.searchOpens };
        let activate: ReturnType<typeof useActivateAppDestination> | null = null;
        function Probe() { activate = useActivateAppDestination(); return null; }
        await renderScreen(React.createElement(UniversalSearchRuntimeProvider,
            { value: { open: () => { activationBoundary.searchOpens += 1; }, buildCommands: () => [] } },
            React.createElement(Probe)));
        activate!(bots!);
        expect(activationBoundary.pushed).toEqual(before.pushed);
        expect(activationBoundary.searchOpens).toBe(before.searchOpens);
    });

    it('opens Bots only through its supplied mounted roster owner', async () => {
        let rosterOpens = 0;
        const owner = { openBotsRoster: () => { rosterOpens += 1; } };
        const catalog = resolveCompactAppDestinations({ builtins: { ...ALL_BUILTINS, botsRoster: true }, pages: [] });
        const bots = catalog.find(destination => destination.id === 'bots');
        expect(bots).toMatchObject({ activation: 'botsRoster', availability: 'available' });
        const before = { pushed: [...activationBoundary.pushed], searchOpens: activationBoundary.searchOpens };
        let activate: ReturnType<typeof useActivateAppDestination> | null = null;
        function Probe() { activate = useActivateAppDestination(owner); return null; }
        await renderScreen(React.createElement(Probe));
        activate!(bots!);
        expect(rosterOpens).toBe(1);
        expect(activationBoundary.pushed).toEqual(before.pushed);
        expect(activationBoundary.searchOpens).toBe(before.searchOpens);
    });

    it('navigates, opens Search over the page, and activates plugin pages through one hook', async () => {
        const catalog = resolveCompactAppDestinations({ builtins: ALL_BUILTINS, pages: [page] });
        const byId = (id: string) => catalog.find((destination) => destination.id === id)!;
        let activate: ReturnType<typeof useActivateAppDestination> | null = null;
        function Probe() {
            activate = useActivateAppDestination();
            return null;
        }
        // The palette owns the Universal Search runtime; any consumer reaches it through this context.
        await renderScreen(React.createElement(
            UniversalSearchRuntimeProvider,
            { value: { open: () => { activationBoundary.searchOpens += 1; }, buildCommands: () => [] } },
            React.createElement(Probe),
        ));

        activate!(byId('workflows'));
        activate!(byId('search'), { searchScope: undefined });
        activate!(byId('plugin:acme.notes:notes'));
        const unavailablePage = resolveCompactAppDestinations({
            builtins: CORE_BUILTINS, pages: [{ ...page, disabledReason: 'plugin_disabled' }],
        }).find(destination => destination.kind === 'plugin');
        activate!(unavailablePage!);

        // Available pages use their launch owner; unavailable pages retain their
        // exact route-owned recovery rather than silently dropping activation.
        expect(activationBoundary.pushed).toEqual(['/workflows', '/plugins/acme.notes/notes', '/plugins/acme.notes/notes']);
        expect(activationBoundary.searchOpens).toBe(1);
    });
});

describe('committed compact destination catalog', () => {
    it('does no work on unchanged reads or commits and withdraws retired Account rows before admitting a new lifetime', () => {
        const previousRuntime = getAppliedActiveServerSnapshot();
        const previousAvailability = isAppliedActiveServerRuntimeAvailable();
        const scope = { serverId: 'home-a', accountId: 'catalog-account-a' };
        const placement = createProjectedAppPage();
        let traversals = 0;
        const projection = { ...EMPTY_PLUGIN_UI_PROJECTION,
            get surfacePlacementsById() { traversals += 1; return { [placement.id]: placement }; } };
        let unsubscribe = () => {};
        try {
            storage.getState().activateProfileScope(scope);
            publishAppliedActiveServerSnapshot({ serverId: scope.serverId, serverUrl: 'https://home-a.test', generation: 21 });
            const lifetime = captureActiveServerAccountScopeLifetime();
            if (!lifetime) throw new Error('Expected active catalog Account');
            const source: CompactAppDestinationSources = { projection, accountLifetime: lifetime, ready: true,
                locale: 'en', builtins: CORE_BUILTINS };
            const observations: Array<ReturnType<typeof readCommittedCompactAppDestinations>> = [];
            unsubscribe = subscribeCompactAppDestinations(source, () => observations.push(readCommittedCompactAppDestinations(source)));
            commitCompactAppDestinationSources(source);
            const initial = readCommittedCompactAppDestinations(source);
            expect(initial.some(row => row.kind === 'plugin')).toBe(true);
            const notifications = observations.length;
            traversals = 0;
            catalogWork.builds = 0;
            for (let index = 0; index < 100; index += 1) {
                expect(readCommittedCompactAppDestinations(source)).toBe(initial);
                commitCompactAppDestinationSources(source);
            }
            expect(traversals).toBe(0);
            expect(catalogWork.builds).toBe(0);
            expect(observations).toHaveLength(notifications);
            storage.getState().activateProfileScope({ ...scope, accountId: 'catalog-account-b' });
            expect(readCommittedCompactAppDestinations(source)).toEqual([]);
            expect(observations.at(-1)).toEqual([]);
            commitCompactAppDestinationSources(source);
            expect(traversals).toBe(0);
            const secondLifetime = captureActiveServerAccountScopeLifetime();
            if (!secondLifetime) throw new Error('Expected replacement Account');
            const secondSource = { ...source, accountLifetime: secondLifetime };
            commitCompactAppDestinationSources(secondSource);
            expect(readCommittedCompactAppDestinations(secondSource)).not.toBe(initial);
            storage.getState().activateProfileScope(scope);
            const returnedLifetime = captureActiveServerAccountScopeLifetime();
            expect(returnedLifetime).not.toBe(lifetime);
            if (!returnedLifetime) throw new Error('Expected fresh returning Account lifetime');
            const returnedSource = { ...source, accountLifetime: returnedLifetime };
            commitCompactAppDestinationSources(returnedSource);
            expect(readCommittedCompactAppDestinations(returnedSource)).not.toBe(initial);
            expect(readCommittedCompactAppDestinations(source)).toEqual([]);
        } finally {
            unsubscribe();
            retireActiveServerAccountScopeLifetime();
            publishAppliedActiveServerSnapshot(previousRuntime, previousAvailability);
        }
    });

    it('keeps each builtin variant identity through an equal projection republish when the other variant re-subscribes first', () => {
        const previousRuntime = getAppliedActiveServerSnapshot();
        const previousAvailability = isAppliedActiveServerRuntimeAvailable();
        const scope = { serverId: 'home-a', accountId: 'catalog-account-variants' };
        const unsubscribe: Array<() => void> = [];
        try {
            storage.getState().activateProfileScope(scope);
            publishAppliedActiveServerSnapshot({ serverId: scope.serverId, serverUrl: 'https://home-a.test', generation: 22 });
            const lifetime = captureActiveServerAccountScopeLifetime();
            if (!lifetime) throw new Error('Expected active catalog Account');
            const sources = (projection: typeof EMPTY_PLUGIN_UI_PROJECTION) => ({
                withBots: { projection, accountLifetime: lifetime, ready: true, locale: 'en', builtins: { ...CORE_BUILTINS, bots: true, botsRoster: true } } satisfies CompactAppDestinationSources,
                withoutBots: { projection, accountLifetime: lifetime, ready: true, locale: 'en', builtins: { ...CORE_BUILTINS, bots: true, botsRoster: false } } satisfies CompactAppDestinationSources,
            });
            const first = sources({ ...EMPTY_PLUGIN_UI_PROJECTION });
            let releaseWithBots = subscribeCompactAppDestinations(first.withBots, () => {});
            commitCompactAppDestinationSources(first.withBots);
            let releaseWithoutBots = subscribeCompactAppDestinations(first.withoutBots, () => {});
            commitCompactAppDestinationSources(first.withoutBots);
            const initialWithBots = readCommittedCompactAppDestinations(first.withBots);
            const initialWithoutBots = readCommittedCompactAppDestinations(first.withoutBots);
            expect(initialWithBots.find(row => row.id === 'bots')?.availability).toBe('available');
            expect(initialWithoutBots.find(row => row.id === 'bots')?.availability).toBe('unavailable');
            // The plugin UI projection republishes with equal content: each mounted
            // consumer re-subscribes to the new source in render-commit order.
            const second = sources({ ...EMPTY_PLUGIN_UI_PROJECTION });
            releaseWithBots();
            releaseWithBots = subscribeCompactAppDestinations(second.withBots, () => {});
            commitCompactAppDestinationSources(second.withBots);
            releaseWithoutBots();
            releaseWithoutBots = subscribeCompactAppDestinations(second.withoutBots, () => {});
            commitCompactAppDestinationSources(second.withoutBots);
            unsubscribe.push(releaseWithBots, releaseWithoutBots);
            expect(readCommittedCompactAppDestinations(second.withBots)).toBe(initialWithBots);
            expect(readCommittedCompactAppDestinations(second.withoutBots)).toBe(initialWithoutBots);
        } finally {
            for (const release of unsubscribe) release();
            retireActiveServerAccountScopeLifetime();
            publishAppliedActiveServerSnapshot(previousRuntime, previousAvailability);
        }
    });

    it('publishes the localized app-page title from the admitted Account declarations', async () => {
        const previousRuntime = getAppliedActiveServerSnapshot();
        const previousAvailability = isAppliedActiveServerRuntimeAvailable();
        const previousLanguage = getPreferredLanguage();
        const scope = { serverId: 'home-a', accountId: 'catalog-copy-account' };
        storage.getState().activateProfileScope(scope);
        publishAppliedActiveServerSnapshot({ serverId: scope.serverId, serverUrl: 'https://home-a.test', generation: 23 });
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('Expected active catalog Account');

        const placement = createProjectedAppPage();
        const projection = {
            ...EMPTY_PLUGIN_UI_PROJECTION,
            surfacePlacementsById: { [placement.id]: { ...placement, display: {
                titleKey: 'notes.label', developerFallback: 'Notes',
            } } },
            translationsByPluginId: { 'acme.notes': {
                id: 'notes-copy', pluginId: 'acme.notes', contributionKind: 'translations' as const,
                locales: ['de'], resourceIdsByLocale: { de: 'i18n-de' },
            } },
        };
        const runtime = createPluginUiTranslationRuntime({ projection,
            readResourceBytes: async () => new TextEncoder().encode(JSON.stringify({ 'notes.label': 'Deutsche Notizen' })),
        });
        const release = publishCommittedAppShellPluginUiProjection(
            input => input?.declarationsOnly && input.scope === lifetime.scope ? projection : null,
            undefined, undefined, runtime,
        );
        try {
            commitPreferredLanguage('de');
            const source: CompactAppDestinationSources = {
                projection, accountLifetime: lifetime, ready: true, locale: 'de', builtins: CORE_BUILTINS,
            };
            await act(async () => { commitCompactAppDestinationSources(source); });
            expect(readCommittedCompactAppDestinations(source)
                .find(row => row.kind === 'plugin')?.title).toBe('Deutsche Notizen');
        } finally {
            release();
            runtime.dispose();
            retireActiveServerAccountScopeLifetime();
            publishAppliedActiveServerSnapshot(previousRuntime, previousAvailability);
            commitPreferredLanguage(previousLanguage);
        }
    });

    it('shares declaration preparation across builtin variants and publishes the ready locale without serving unready sources', () => {
        const previousLanguage = getPreferredLanguage();
        const placement = createProjectedAppPage();
        const localizedPlacement = { ...placement, display: { ...placement.display, labelKey: 'notes.label' } };
        let traversals = 0;
        const projection = { ...EMPTY_PLUGIN_UI_PROJECTION,
            get surfacePlacementsById() { traversals += 1; return { [placement.id]: localizedPlacement }; },
            translationsByPluginId: { 'acme.notes': { id: 'translations:acme.notes', pluginId: 'acme.notes',
                contributionKind: 'translations' as const, locales: ['en', 'fr'],
                bundles: { en: { 'notes.label': 'Notes' }, fr: { 'notes.label': 'Notes françaises' } } } },
        };
        const source: CompactAppDestinationSources = { projection, accountLifetime: null, ready: true, locale: 'en', builtins: CORE_BUILTINS };
        try {
            commitPreferredLanguage('en');
            commitCompactAppDestinationSources(source);
            const initial = readCommittedCompactAppDestinations(source);
            const withInbox = { ...source, builtins: { ...CORE_BUILTINS, inbox: true } };
            traversals = 0;
            commitCompactAppDestinationSources(withInbox);
            const inboxRows = readCommittedCompactAppDestinations(withInbox);
            expect(inboxRows.some(row => row.id === 'inbox')).toBe(true);
            expect(initial.some(row => row.id === 'inbox')).toBe(false);
            expect(inboxRows.find(row => row.id === 'sessions')).toBe(initial.find(row => row.id === 'sessions'));
            expect(traversals).toBe(0);
            commitPreferredLanguage('fr');
            const frenchSource = { ...withInbox, locale: 'fr' as const };
            commitCompactAppDestinationSources(frenchSource);
            const french = readCommittedCompactAppDestinations(frenchSource);
            expect(french.find(row => row.kind === 'plugin')?.title).toBe('Notes françaises');
            expect(french).not.toBe(inboxRows);
            traversals = 0;
            commitCompactAppDestinationSources(source);
            expect(traversals).toBe(0);
            const unready = { ...frenchSource, ready: false };
            traversals = 0;
            commitCompactAppDestinationSources(unready);
            expect(readCommittedCompactAppDestinations(unready)).toEqual([]);
            expect(traversals).toBe(0);
        } finally {
            commitPreferredLanguage(previousLanguage);
        }
    });
});

describe('useCompactAppDestinations', () => {
    it.each([
        { reader: 'rows', useCatalog: useCompactAppDestinations },
        { reader: 'first Account admission', useCatalog: function useAdmissionRows() { return useCompactAppDestinationCatalog().destinations; } },
    ])('does not force a second render for an equal declaration publication ($reader)', async ({ useCatalog }) => {
        const observations: ReturnType<typeof useCompactAppDestinations>[] = [];
        function Probe() {
            const catalog = useCatalog();
            observations.push(catalog);
            return null;
        }
        const child = React.createElement(Probe);
        const value = {
            interactionEnabled: true, pluginBrowserProjection: null, phase: 'current' as const,
            machineId: 'machine-a', serverId: 'home-a', platform: 'web' as const, accountLifetime: null,
            clientExecutableActivation: { status: 'ready' as const },
            reloadClientExecutables: () => {}, reloadConnectedAccountProjection: () => {},
            pluginUiProjection: { ...EMPTY_PLUGIN_UI_PROJECTION, generation: 1 },
        };
        const render = (generation: number) => React.createElement(AppShellPluginUiProjectionValueProvider,
            { value: { ...value, pluginUiProjection: { ...value.pluginUiProjection, generation } }, children: child });
        const screen = await renderScreen(render(1));
        const initial = observations.at(-1)!;
        expect(initial.length).toBeGreaterThan(0);
        observations.length = 0;
        await screen.update(render(2));
        expect(observations).toHaveLength(1);
        expect(observations[0]).toBe(initial);
    });

    it('shares catalog construction across consumers and performs no traversal while unchanged consumers render', async () => {
        const placement = createProjectedAppPage();
        let traversals = 0;
        const surfacePlacementsById = new Proxy({ [placement.id]: placement }, {
            ownKeys(placements) {
                traversals += 1;
                return Reflect.ownKeys(placements);
            },
        });
        const projection = { ...EMPTY_PLUGIN_UI_PROJECTION, generation: 1, surfacePlacementsById };
        const value = {
            interactionEnabled: true, pluginBrowserProjection: null, phase: 'current' as const,
            machineId: 'machine-a', serverId: 'home-a', platform: 'web' as const, accountLifetime: null,
            clientExecutableActivation: { status: 'ready' as const },
            reloadClientExecutables: () => {}, reloadConnectedAccountProjection: () => {},
            pluginUiProjection: projection,
        };
        function BotsOverrideProbe() {
            const destinations = useCompactAppDestinations({ openBotsRoster: () => {} });
            return React.createElement('BotsOverrideCatalogProbe', { destinations });
        }
        const render = (consumers: number, bots = false) => React.createElement(AppShellPluginUiProjectionValueProvider,
            { value, children: React.createElement(React.Fragment, null,
                ...Array.from({ length: consumers }, (_, key) => React.createElement(CompactCatalogProbe, { key })),
                bots ? React.createElement(BotsOverrideProbe) : null) });
        const screen = await renderScreen(render(1));
        traversals = 0;
        catalogWork.builds = 0;
        const first = screen.tree.findByType('CompactCatalogProbe' as never).props.destinations as ReturnType<typeof useCompactAppDestinations>;
        await screen.update(render(2));
        const rows = screen.tree.findAllByType('CompactCatalogProbe' as never).map(probe => probe.props.destinations);
        expect(rows).toEqual([first, first]);
        expect(traversals).toBe(0);
        expect(catalogWork.builds).toBe(0);
        expect(rows[1]).toBe(first);
        await screen.update(render(2));
        expect(traversals).toBe(0);
        expect(catalogWork.builds).toBe(0);
        await screen.update(render(2, true));
        const withBots = screen.tree.findByType('BotsOverrideCatalogProbe' as never).props.destinations as typeof first;
        expect(withBots.find(row => row.id === 'bots')?.availability).toBe('available');
        expect(first.find(row => row.id === 'bots')?.availability).toBe('unavailable');
        expect(withBots.find(row => row.id === 'sessions')).toBe(first.find(row => row.id === 'sessions'));
        expect(traversals).toBe(0);
        expect(catalogWork.builds).toBe(1);
        await screen.update(render(2, true));
        expect(catalogWork.builds).toBe(1);
        expect(traversals).toBe(0);
    });

    it('retains navigation identity through execution-only projection updates while publishing declaration changes', async () => {
        const placement = createProjectedAppPage();
        const value = {
            interactionEnabled: true, pluginBrowserProjection: null, phase: 'current' as const,
            machineId: 'machine-a', serverId: 'home-a', platform: 'web' as const, accountLifetime: null,
            clientExecutableActivation: { status: 'ready' as const },
            reloadClientExecutables: () => {}, reloadConnectedAccountProjection: () => {},
            pluginUiProjection: { ...EMPTY_PLUGIN_UI_PROJECTION, generation: 1,
                surfacePlacementsById: { [placement.id]: placement } },
        };
        const render = (next: typeof value) => React.createElement(AppShellPluginUiProjectionValueProvider,
            { value: next, children: React.createElement(CompactCatalogProbe) });
        const screen = await renderScreen(render(value));
        const read = (): ReturnType<typeof useCompactAppDestinations> => screen.tree.findByType('CompactCatalogProbe' as never).props.destinations;
        const notes = (rows: ReturnType<typeof useCompactAppDestinations>) => rows.find(row =>
            row.kind === 'plugin' && row.destination.pluginId === 'acme.notes');
        const initial = read();
        expect(notes(initial)?.title).toBe('Notes');
        await screen.update(render({ ...value, machineId: 'machine-b', pluginUiProjection: {
            ...value.pluginUiProjection, generation: 2, surfacePlacementsById: {
                [placement.id]: { ...placement, occurrenceId: 'replacement-occurrence' },
            },
        } }));
        expect(read()).toBe(initial);
        await screen.update(render({ ...value, pluginUiProjection: {
            ...value.pluginUiProjection, surfacePlacementsById: {
                [placement.id]: { ...placement, display: { ...placement.display, developerFallback: 'Renamed notes' } },
            },
        } }));
        expect(read()).not.toBe(initial);
        expect(notes(read())?.title).toBe('Renamed notes');
        await screen.update(render({ ...value, pluginUiProjection: { ...value.pluginUiProjection, surfacePlacementsById: {} } }));
        expect(notes(read())).toBeUndefined();
    });

    it('makes Bots available to every list once the app-wide roster runtime is mounted, and opens it there', async () => {
        const outside = await renderScreen(React.createElement(CompactCatalogProbe));
        expect(outside.tree.findByType('CompactCatalogProbe' as never).props.destinations
            .find((destination: { id: string }) => destination.id === 'bots')?.availability).toBe('unavailable');

        let rosterOpens = 0;
        let activate: ReturnType<typeof useActivateAppDestination> | null = null;
        function ActivationProbe() { activate = useActivateAppDestination(); return null; }
        const screen = await renderScreen(React.createElement(BotsRosterRuntimeProvider, null,
            React.createElement(CompactCatalogProbe), React.createElement(ActivationProbe),
            React.createElement(function AnchorProbe() {
                const runtime = useOptionalBotsRosterRuntime();
                React.useEffect(() => runtime?.registerAnchoredOpener(() => { rosterOpens += 1; }), [runtime]);
                return null;
            })));
        const bots = screen.tree.findByType('CompactCatalogProbe' as never).props.destinations
            .find((destination: { id: string }) => destination.id === 'bots');
        expect(bots?.availability).toBe('available');
        const before = [...activationBoundary.pushed];
        activate!(bots);
        expect(rosterOpens).toBe(1);
        expect(activationBoundary.pushed).toEqual(before);
    });
    it('keeps rail-only placement preferences out of shared destination discovery', async () => {
        const screen = await renderScreen(React.createElement(CompactCatalogProbe));
        const destinations = screen.tree.findByType('CompactCatalogProbe' as never).props.destinations;
        expect(destinations[0].id).toBe('sessions');
        expect(destinations.find((destination: { id: string }) => destination.id === 'sessions')?.visibility).not.toBe('hidden');
        expect(destinations.find((destination: { id: string }) => destination.id === 'personalize')?.visibility).toBe('hidden');
    });
    it('keeps an admitted app page discoverable while daemon interaction is offline', async () => {
        const value = {
            interactionEnabled: false,
            pluginBrowserProjection: null,
            phase: 'current' as const,
            machineId: 'machine-a', serverId: 'home-a', platform: 'web' as const,
            accountLifetime: null,
            clientExecutableActivation: { status: 'ready' as const },
            reloadClientExecutables: () => {}, reloadConnectedAccountProjection: () => {},
            pluginUiProjection: {
                ...EMPTY_PLUGIN_UI_PROJECTION,
                generation: 1,
                surfacePlacementsById: {
                    'surfacePlacement:acme.notes:notes': createProjectedAppPage(),
                },
            },
        };

        const screen = await renderScreen(React.createElement(AppShellPluginUiProjectionValueProvider, { value, children: React.createElement(CompactCatalogProbe) }));
        const probe = screen.tree.findByType('CompactCatalogProbe' as never);

        // Built-ins follow their own availability owners; the admitted page is listed regardless.
        expect(probe.props.destinations).toEqual(expect.arrayContaining([
            expect.objectContaining({ id: 'sessions', routePath: '/' }),
            expect.objectContaining({ id: 'plugins', routePath: '/plugins' }),
            expect.objectContaining({
                kind: 'plugin',
                destination: { pluginId: 'acme.notes', localId: 'notes' },
                routePath: '/plugins/acme.notes/notes',
                availability: 'available',
            }),
            expect.objectContaining({ id: 'settings', routePath: '/settings' }),
        ]));
    });
});
