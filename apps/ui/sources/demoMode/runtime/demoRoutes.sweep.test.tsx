// @vitest-environment jsdom
/// <reference types="vite/client" />
import * as React from 'react';
import { createRoot } from 'react-dom/client';
import { afterAll, expect, it, vi } from 'vitest';
import type { RedirectProps } from 'expo-router';
import { resolveHref } from 'expo-router/build/link/href';
import { createWorkspaceRouteMatcher } from '@/components/appShell/workspace/workspaceRouteMatch';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { installBrowserStorageLockBoundary } from '@/dev/testkit/harness/browserStorageLockBoundary';
import { installWebLayoutBridge } from '@/dev/testkit/render/measureWebLayout';
import { buildScopedSessionRouteHref } from '@/hooks/session/sessionRouteServerScope';
import { presentArtifactGone } from '@/components/artifacts/presentLockedArtifact';
import { buildDiscussionStorageRouteHref } from '@/components/discussions/discussionRoutes';
import { allResultsRoute } from '@/components/results/allResultsRoute';
import { BUILT_IN_ROLE_IDS_V1 } from '@happier-dev/protocol/prompts/roles/builtInRolesV1';
import { captureNativeArtifactSignedInLinkSecret } from '@/utils/url/artifactSignedInLinkSecret';
import { DEMO_UNAVAILABLE } from '@/sync/runtime/demoUnavailable';
import { setRuntimeFetch } from '@/utils/system/runtimeFetch';
import { installDemoBrowserStorage } from './demoStorage';

const navigation = vi.hoisted(() => ({
    pathname: '/',
    screen: 'index',
    segments: [] as string[],
    params: {} as Record<string, string>,
    redirect: null as string | null,
    resetParams: (): void => { throw new Error('Expected the initialized router fixture'); },
}));
const RouteOutlet = React.createContext<React.ReactNode>(null);
vi.mock('expo-router/build/react-navigation/native/index', async () => {
    const { createReactNavigationNativeMock } = await import('@/dev/testkit/mocks/reactNavigation');
    const layoutKey = 'demo-qa-layout';
    return {
        ...createReactNavigationNativeMock({ renderInitialNavigatorScreen: true }),
        useRoute: () => ({ key: layoutKey, name: navigation.pathname, params: { screen: navigation.screen } }),
        useNavigationState: (select: (state: { routes: readonly { key: string }[] }) => unknown) =>
            select({ routes: [{ key: layoutKey }] }),
    };
});
// The cockpit navigators import the core package directly. They answer through the same mounted-scene
// boundary as Expo Router's copy, or a Session route renders an empty navigator.
vi.mock('@react-navigation/native', () => import('expo-router/build/react-navigation/native/index'));
vi.mock('expo-router', async () => {
    const harness = (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({
        pathname: () => navigation.pathname,
        params: () => navigation.params,
        segments: () => navigation.segments,
        router: {
            canGoBack: () => false,
            canDismiss: () => false,
            replace: href => { navigation.redirect = resolveHref(href as RedirectProps['href']); },
        },
    });
    navigation.resetParams = harness.resetParams;
    const Outlet = () => React.useContext(RouteOutlet);
    return {
        ...harness.module,
        Stack: Object.assign(Outlet, { Screen: harness.module.Stack.Screen }),
        Slot: Outlet,
        Redirect({ href }: RedirectProps) {
            React.useEffect(() => { navigation.redirect = resolveHref(href); }, [href]);
            return null;
        },
    };
});
vi.mock('react-native', async () =>
    (await import('@/dev/testkit/render/measureWebLayout')).createReactNativeWebLayoutMock(),
);
vi.mock('react-native-gesture-handler', async () => {
    const { createGestureHandlerMock } = await import('@/dev/testkit/mocks/gestureHandler');
    const { View } = await vi.importActual<typeof import('react-native-web')>('react-native-web');
    return { ...createGestureHandlerMock(), GestureHandlerRootView: View };
});
// The suite mounts the web build in a DOM. The shared defaults draw Reanimated's Animated.View and Skia's Canvas as
// host strings, so a style array reaches a DOM element, which jsdom 31 refuses (it ignored indexed style keys in 24).
// The real web packages draw these through React Native Web, which flattens the style.
vi.mock('react-native-reanimated', async () => (await import('@/dev/testkit/mocks/reanimated')).createReanimatedWebHostsMock());
vi.mock('@shopify/react-native-skia', async () => (await import('@/dev/testkit/mocks/reactNativeSkia')).createReactNativeSkiaWebHostsMock());
vi.mock('reanimated-color-picker', async () => {
    // The package's CommonJS entry bypasses Vite's gesture-handler shim.
    const { createReanimatedColorPickerMock } = await import('@/dev/testkit/mocks/reanimatedColorPicker');
    return createReanimatedColorPickerMock();
});
vi.mock('@/sync/runtime/getSyncSingleton', async () => {
    // Metro's lazy CommonJS edge and the Vite module graph must reach the same real Sync binding.
    const runtime = await import('@/sync/sync');
    return { getSyncSingleton: () => runtime.sync };
});

const discovered = import.meta.glob<{ default: React.ComponentType }>('../../app/**/*.tsx');
const appRoot = '../../app/';
const missingRecordId = 'demo-missing-record';
const routes = Object.entries(discovered)
    .filter(([file]) => !file.includes('/dev/')
        && !/\/_layout(?:\.web)?\.tsx$/.test(file)
        && !/\/\+[^/]+\.tsx$/.test(file)
        && !/\.(?:test|spec|native|android|ios)\.tsx$/.test(file))
    .filter(([file]) => !discovered[file.replace(/\.tsx$/, '.web.tsx')])
    .sort(([a], [b]) => a.localeCompare(b));
expect(routes.length, 'non-dev web route entries').toBeGreaterThan(0);

function fileSegments(file: string): string[] {
    return file.slice(appRoot.length).replace(/(?:\.web)?\.tsx$/, '').split('/');
}

function routeKey(file: string): string {
    return fileSegments(file)
        .filter(part => !part.startsWith('(')).join('/').replace(/(^|\/)index$/, '');
}
const routeModules = new Map(routes.map(([file, load]) => [routeKey(file), { file, load }]));
expect(routeModules.size, 'distinct web route patterns').toBe(routes.length);
const matchRoute = createWorkspaceRouteMatcher([...routeModules.keys()]);

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
// Boot explicitly as the entry point would. The literal Metro requires in
// the surrounding chrome are exercised against the exported browser build.
installDemoBrowserStorage();
installWebLayoutBridge();
// JSDOM can track a selection but has no rendered text boxes.
Object.defineProperty(Range.prototype, 'getBoundingClientRect', {
    configurable: true, value: () => new DOMRect(),
});
const restoreBrowserLocks = installBrowserStorageLockBoundary();
const startUrl = window.location.href;
afterAll(() => {
    restoreBrowserLocks();
    Reflect.deleteProperty(Range.prototype, 'getBoundingClientRect');
    window.history.replaceState(null, '', startUrl);
});
const { bootDemoRuntime } = await import('./demoBoot');
const { storage } = await import('@/sync/domains/state/storage');
const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
const { story, scope, backend } = await bootDemoRuntime(new URL('?capture', startUrl));
// Settle executor module loading before timing the mounted route's Demo response.
await import('@/sync/ops/actions/defaultActionExecutor');
// The signed-out recovery shell hosts these behind a lazy boundary that renders nothing until they load.
await Promise.all([
    import('@/components/onboarding/preAuth/PreAuthOnboardingWizardEntry'),
    import('@/components/account/auth/emailPassword/E2eePasswordRecoveryScreen'),
]);
const { AppPaneModalProvider } = await import('@/components/appShell/providers/AppPaneModalProvider');
const { GlassNavigationThemeProvider } = await import('@/components/ui/glass/GlassNavigationThemeProvider');
const { SafeAreaProvider, initialWindowMetrics } = await import('react-native-safe-area-context');
const { MainAppTabStateProvider } = await import('@/components/navigation/mobile/chrome/MainAppTabStateProvider');
const { InboxSummaryProvider } = await import('@/hooks/inbox/useInboxSummary');
const { WorkflowEventsFilterProvider } = await import('@/components/workflows/events/workflowEventsFilter');
const { CommandPaletteProvider } = await import('@/components/appShell/commandPalette/CommandPaletteProvider');
const { AuthenticatedTeamSetupPlanProvider } = await import('@/components/teams/setup/TeamSetupPlanProvider');
const { RootLayoutRedirectGate } = await import('@/components/navigation/root/RootLayoutRedirectGate');
const { WelcomeHost } = await import('@/components/onboarding/preAuth/WelcomeHost');
const { EmbedSessionRuntimeProvider } = await import('@/embed/runtime/EmbedSessionRuntimeProvider');
const { t } = await import('@/text');
const { resolveSettingsRouteTitleKey } = await import('@/components/settings/navigation/settingsRouteRegistry');
const { flattenSettingsPageCatalog, SETTINGS_PAGE_CATALOG } = await import('@/components/settings/catalog/pageCatalog');
const artifacts = Object.values(storage.getState().artifacts);
const settingsPages = flattenSettingsPageCatalog(SETTINGS_PAGE_CATALOG);

async function withRouteLayouts(file: string, outlet: React.ReactNode): Promise<React.ReactNode> {
    let folder = file.slice(0, file.lastIndexOf('/'));
    while (folder.startsWith(appRoot) && folder !== appRoot + '(app)') {
        const load = discovered[`${folder}/_layout.web.tsx`] ?? discovered[`${folder}/_layout.tsx`];
        if (load) {
            const { default: Layout } = await load();
            outlet = <RouteOutlet.Provider value={outlet}><Layout /></RouteOutlet.Provider>;
        }
        folder = folder.slice(0, folder.lastIndexOf('/'));
    }
    return file.startsWith(appRoot + 'embed/')
        ? <EmbedSessionRuntimeProvider endpointUrl={window.location.origin}>{outlet}</EmbedSessionRuntimeProvider>
        : outlet;
}

function resolveRoute(file: string): { pathname: string; params: Record<string, string> } {
    const key = routeKey(file);
    const segments = key.split('/');
    const root = segments[0] ?? '';
    const scopeQualified = ['automations', 'deployments', 'machines', 'projects', 'session', 'teams', 'workflows'].includes(root)
        || (root === 'settings' && ['machines', 'teams'].includes(segments[1]));
    const params: Record<string, string> = scopeQualified ? { serverId: scope.serverId } : {};
    if (key === 'session/[id]/message/[messageId]') {
        const [message] = story.featuredTurn;
        if (!message) throw new Error('The Demo message link requires a committed story message');
        const href = buildScopedSessionRouteHref({ sessionId: story.featuredSessionId, serverId: scope.serverId, messageId: message.id });
        const url = new URL(href, window.location.origin);
        const match = matchRoute(url.pathname);
        if (!match) throw new Error(`Demo message link ${url.pathname} is missing from the route inventory`);
        return { pathname: url.pathname, params: { ...Object.fromEntries(url.searchParams), ...match.params } };
    }
    if (key === 'discussions/storage' || key === 'projects/results') {
        const href = key === 'discussions/storage'
            ? buildDiscussionStorageRouteHref({ serverId: scope.serverId, discussionId: story.discussion.summary.id })
            : allResultsRoute({ serverId: scope.serverId, sessionId: story.featuredSessionId });
        const url = new URL(href, window.location.origin);
        return { pathname: url.pathname, params: Object.fromEntries(url.searchParams) };
    }
    if (key === 'projects/app-map') {
        const checkout = story.projects.rows.flatMap(row => row.key.kind === 'workspace-ref' ? [row.key] : [])[0];
        if (!checkout) throw new Error('The Demo app map link requires a saved checkout');
        return { pathname: '/projects/app-map', params: { workspaceRefId: checkout.id, serverId: scope.serverId } };
    }
    if (key === 'projects/setup') {
        const [source] = story.projects.sources;
        const homeTarget = getServerProfileById(scope.serverId)?.serverIdentityId;
        if (!source || !homeTarget) throw new Error('The Demo setup link requires a saved Source and a Home identity');
        params.source = source.id;
        params.target = homeTarget;
    }
    if (key === 'settings/external-sessions') {
        const [machine] = story.machines;
        const serverIdentityId = getServerProfileById(scope.serverId)?.serverIdentityId;
        if (!machine || !serverIdentityId) throw new Error('The Demo External Sessions link requires a Computer and a Home identity');
        params.machineId = machine.id;
        params.serverIdentityId = serverIdentityId;
    }
    if (root === 'session') {
        switch (segments[2]) {
            case 'file': params.path = story.checkout.diff.path; break;
            case 'commit': params.sha = 'HEAD'; break;
            case 'plan-change': Object.assign(params, { from: 'plan_run', plan: missingRecordId }); break;
            case 'follow-people': params.direction = 'followers'; break;
            case 'follow-source': params.source = story.sessions[1].id; break;
        }
    }
    const [checkout] = story.projects.rows.flatMap(row => row.key.kind === 'workspace-ref' ? [row.key] : []);
    const promptKind = segments[2] === 'docs' ? 'prompt_doc.v2'
        : segments[2] === 'memory' ? 'memory_doc.v1' : undefined;
    const routeIds: Record<string, string | undefined> = {
        serverId: key === 'settings/mcp/[serverId]' ? missingRecordId : scope.serverId,
        homeId: scope.serverId,
        sessionId: story.featuredSessionId,
        page: root === 'machines' || segments[1] === 'machines' ? 'vitals' : undefined,
        machineId: story.machines[0]?.id,
        poolId: story.machinePools[0]?.pool.id,
        workspaceRefId: checkout?.id,
        projectSourceId: story.projects.sources[0]?.id,
        environmentId: story.deployment.environment.environment.id,
        discussionId: story.discussion.summary.id,
        runId: story.workflow.runSteps.at(-1)?.run.id,
        boardId: story.board.id,
        teamId: story.team.summary.id,
        pluginId: story.plugins.items[0]?.summary.itemId,
        agentId: 'claude',
        lookupId: story.signedInLink.lookupId,
        // The Demo Account's role catalog is the built-in roles.
        roleId: BUILT_IN_ROLE_IDS_V1[0],
        id: ({
            session: story.featuredSessionId,
            machines: story.machines[0]?.id,
            machine: story.machines[0]?.id,
            automations: story.workflow.id,
            workflows: story.workflow.id,
            artifacts: story.artifacts[0]?.id,
            boards: story.board.id,
            teams: story.team.summary.id,
            prompts: promptKind ? artifacts.find(row => row.rawHeader?.kind === promptKind)?.id : undefined,
        } as Record<string, string | undefined>)[root === 'settings' ? segments[1] : root],
    };
    const parts = segments.map(segment => {
        const key = /^\[(?:\.\.\.)?([^\]]+)\]$/.exec(segment)?.[1];
        if (!key) return segment;
        params[key] = routeIds[key] ?? missingRecordId;
        return encodeURIComponent(params[key]);
    });
    return { pathname: '/' + parts.join('/'), params };
}

const storyCopy = [
    ...story.sessionSpec.flatMap(({ name }) => name === null ? [] : [name]),
    story.cast.maya.name,
    story.cast.team.name,
    story.board.name,
    story.workflow.title,
    story.discussion.summary.title,
    'Northstar Store', 'Northstar launch notes', 'Release Notes', 'Preview Review',
    'Storefront', 'Payments API', 'Release docs', 'workstation-dev', 'Maya’s MacBook Pro',
    'Northstar build workstation', 'Make checkout work on a phone', 'OrderSummary.tsx',
    ...artifacts.flatMap(row => row.title ? [row.title] : []),
];
const forbidden = /sign in to continue|authentication required|not authenticated|failed to fetch|could not connect|workspace-account-restoring/i;

const routesRequiringDemoHostRefusal = new Set([
    'desktop/activity-overlay',
    'desktop/capture-selection',
    'desktop/capture',
    'desktop/opening',
    'desktop/pet-overlay',
    'desktop/window',
    'embed/new',
    'embed/session/[id]',
]);

/** Routes whose read goes through a Demo refusal and must present the shared copy, not their own failure. */
const routesRequiringDemoRefusal = new Set([
    'session/[id]/runs/[runId]',
    'automations/[id]/runs/[runId]',
    'settings/account/api-tokens',
    'settings/skills/updates',
    'settings/appearance/themes/[profileId]',
    'settings/teams/new',
    'automations/[id]',
    'settings/account/security',
    'inbox/approvals/[id]',
    'settings/prompts/docs/new',
    'settings/prompts/docs/[id]',
    'settings/prompts/docs/[id]/export',
    'settings/external-sessions',
    'settings/home',
    'settings/secrets',
    'settings/crews/[crewId]',
    'settings/connected-services/secrets',
    // The Demo has no managed browser: the read's typed refusal reaches the page's failed card unchanged.
    'session/[id]/tab-groups',
]);

function usesSignedOutEntry(route: string): boolean {
    return route.startsWith('auth/email/verify/') || route.startsWith('auth/password/')
        || route === 'restore' || route.startsWith('restore/');
}

function rendersRouteControls(route: string, body: Element, content: string): boolean {
    const has = (testId: string) => body.querySelector(`[data-testid="${testId}"]`) !== null;
    switch (route) {
        case 'projects/[workspaceRefId]/terminal':
            // The Demo's Project starts with no terminal open and offers one.
            return has('project-terminal-workspace-empty') && has('project-terminal-workspace-new-shell');
        case 'settings/crews/new':
            // "Create crew" stands in the page's bar, beside this body.
            return has('crew.editor') && has('crew.name');
        case 'settings/pets':
            return has('settings-pets-disabled') && content.includes(t('settingsPets.disabledTitle'));
        case 'settings/plugins/webhooks':
            return has('settings.plugins.webhooks.unavailable')
                && content.includes(t('settingsPlugins.webhookAdministration.unavailableTitle'));
        case 'settings/session/provider-limits':
            return has('settings-session-provider-limits-unavailable')
                && content.includes(t('settingsSessionPages.providerLimits.unavailableTitle'));
        case 'settings/agents/[agentId]/models':
            return has('agent-models.identity')
                && content.includes(t('settingsProviders.unavailable'))
                && content.includes(t('settingsProviders.unavailableDescription'));
        case 'settings/account/public-profile':
            return has('settings-public-profile-unavailable');
        case 'workflows/events':
        case 'workflows/events/[eventKey]':
            // The Demo has no live event feed: the owner draws its own paused state instead of a feed.
            return has('workflow-events:pick:feed') && content.includes(t('workflows.events.paused'));
        case 'settings/machines/pools/new':
            // A creation form has no record to find: its editor is the page.
            return has('settings.machinePools.editor.header') && has('settings.machinePools.editor.name');
        case 'settings/prompts/templates/[id]':
            return has('promptTemplate.header') && has('promptTemplate.token');
        case 'settings/connected-services/connect':
            return has('connected-services-first-run') && content.includes(t('connectedServicesSettings.firstRunTitle'));
        case 'settings/voice/conversations':
            return has('settings-page-feature-gate-unavailable') && content.includes(t('settings.voiceAssistant'));
        case 'settings/connected-services/pools':
            // One page per pool (3bc3be61878): the pool's name is its title field, so a new pool has no title text to find.
            return has('multi-provider-pools') && has('multi-provider-pool:name') && has('multi-provider-pool:no-legs');
        case 'session/[id]/log':
            return has('session-log') && content.includes(t('sessionLog.title'));
        case 'settings/connected-services/gateway':
            return has('connected-service-gateway-unavailable') && content.includes(t('common.unavailable'));
        case 'direct/browse':
        case 'external/browse':
            return (has('external-sessions-browse-route-gate-unavailable')
                    && content.includes(t('externalSessions.browseRouteUnavailableSubtitle'))
                    && content.includes(t('common.close')))
                || (has('external-sessions-browse-close') && has('external-sessions-search-target:metadata')
                    && content.includes(t('externalSessions.browseConversations')));
        case 'session/[id]/follow':
        case 'session/[id]/follow-people':
        case 'session/[id]/follow-source':
            return has('session-follow-unavailable') && has('session-follow-unavailable.back')
                && content.includes(t('session.follow.unavailableDescription'));
        case 'session/[id]/automations':
        case 'session/[id]/automations/new':
        case 'session/[id]/automations/when-turn-finishes':
        case 'session/[id]/triggers':
            return has('review-habit-choice') && content.includes(t('workflows.triggers.section.info'));
        case 'auth/email/verify/[token]':
            return has('native-auth-verify-invalid') && has('native-auth-verify-return');
        case 'auth/password/reset/[token]':
            return has('native-auth-reset-invalid') && has('native-auth-reset-return');
        case 'auth/password/recover':
            return has('e2ee-password-recovery-target-state')
                && content.includes(t('settingsAccount.nativePassword.serverUnavailable'));
        case 'restore':
            return has('restore-wizard') && has('unauth-shell-route-restore');
        case 'restore/lost-access':
            return has('restore-lost-access-wizard') && has('unauth-shell-restore-lost-access-wizard');
        case 'restore/manual':
            return has('restore-manual-wizard') && body.querySelector('input') !== null;
        case 'restore/show-qr':
            return has('restore-show-qr') && has('restore-route-content');
        case 'scan/account':
            return has('scan-account-wizard') && has('scan-account-enter-url');
        case 'scan/terminal':
            return has('scan-terminal-wizard') && has('scan-terminal-enter-url');
        case 'all-tabs':
            return has('session-all-tabs-page') && has('session-all-tabs-overview');
        case 'artifacts/new':
            return has('artifact-editor:new');
        case 'discussions/new':
            return has('session-discussion-new-details');
        case 'discussions/storage':
            return has('storage:discussion');
        case 'projects/results':
            return has('results:header') && (has('results:empty') || has('results:list') || has('results:collection'));
        case 'projects/app-map':
            return has('app-map:header') && (has('app-map:unread') || has('app-map:proposal'));
        case 'reviews':
            // The Demo's story has no Reviews.
            return has('reviews:list') && has('reviews:add');
        case 'inbox':
            return has('inbox.screen') && has('inbox.view:needs_you');
        case 'inbox/history':
            return has('decision-history') && has('decision-history.empty');
        case 'new/pick/profile-edit':
            return has('profile-slim-name');
        case 'personalize':
            return has('personalize-sheet');
        case 'plugins':
        case 'plugins/listing':
            return has('store.discover');
        case 'plugins/browser-profile':
            return has('store.browserProfile.header')
                && content.includes(t('capabilities.store.kinds.browserExtension.title'))
                && !has('store.browserProfile.extensions');
        case 'plugins/panels':
            return has('plugins.panels.host');
        case 'projects/open':
            return has('projects.open') && has('projects.open.sources');
        case 'session/archived':
            return has('archived-sessions-screen');
        case 'session/recent':
            return has('recent-sessions-screen');
        case 'session/compose':
            // Composing needs a chosen selection; without one the route presents its own expired state.
            return has('bulk-compose-expired');
        // The routes below are reached through a link, a token or a callback that Demo has no story for.
        // Each presents its owner's typed invalid state rather than a blank or a failure.
        case 'join/[token]':
            return has('team-join-invalid');
        case 'oauth/connected-account/callback':
            return has('connected-account-oauth-callback:invalid');
        case 'oauth/mcp/callback':
            return has('mcp-oauth-callback:invalid');
        case 'bot-template':
        case 'session/[id]/template':
            return has('bot-template-invalid-route');
        case 'workflows/edit':
            return has('workflow-edit-invalid');
        case 'mtls':
            // No certificate sign-in is pending in the Demo: the callback says so in its problem state, with Home as its way on.
            return has('mtls-callback-problem') && has('mtls-callback-go-home');
        case 'terminal':
        case 'terminal/connect':
            return has('terminal-connect-surface-title') && has('terminal-connect-next');
        case 'changelog':
            return body.querySelector('[data-testid^="changelog-ask-happier-"]') !== null;
        case 'settings/appearance/themes/export':
            return has('settings-theme-profile-export-screen');
        case 'settings/notifications/push':
            return has('settings-notifications-push-troubleshooting');
        case 'settings/plugins/development':
            return has('settings.plugins.management.development.action.create');
        case 'settings/profiles/new':
            return has('profile-slim-name');
        case 'settings/roles/new':
            return has('settings.roles.draft.name');
        case 'settings/skills/new':
            return has('skill.draft.instructions');
        case 'settings/connected-services':
            return has('connected-services-first-run');
        case 'settings/desktop':
            return has('settings-desktop-unavailable');
        case 'settings/attachments':
            return has('settings-attachments-disabled');
        case 'projects/new-app':
            // DEPLOY-R10-ACCEPT-1207: the accepted first step asks what to deploy.
            return content.includes(t('newApp.startTitle')) && content.includes(t('newApp.startDescription'));
        case 'settings/remote-hosts':
        case 'settings/remote-hosts/[hostId]':
        case 'settings/remote-hosts/access':
        case 'settings/remote-hosts/new':
            // STATES-KIT: the web build presents the approved desktop-only page.
            return has('settings.remoteHosts.desktopOnly')
                && content.includes(t('settings.remoteHostsDesktopOnlyTitle'))
                && content.includes(t('settings.remoteHostsDesktopOnlySubtitle'));
        // Maya is an ordinary Team member (createTeam), so each Team administration page draws its own
        // denial or its own capability-absent state rather than an admin surface.
        case 'settings/teams/[serverId]/[teamId]/authentication/[connectionId]':
            return has('identity-connection-forbidden');
        case 'settings/teams/[serverId]/[teamId]/authentication/directory/[sourceId]':
            return has('team-directory-source-forbidden');
        case 'settings/teams/[serverId]/[teamId]/compute/[providerId]':
            return has('team-compute-forbidden')
                && content.includes(t('errors.permissionDenied'))
                && content.includes(t('teams.compute.managersOnly'));
        case 'settings/teams/[serverId]/[teamId]/credentials/[resourceId]':
            return has('team-credential-unavailable-card') && content.includes(t('teams.credentials.unavailable'));
        case 'settings/teams/[serverId]/[teamId]/shared':
            // The sweep supplies no shared-kind segment, so the page names it unknown.
            return has('team-shared-kind-unknown-card');
        case 'settings/teams':
            return has('teams-directory-header');
        case 'session/[id]/plan-change':
            // The Demo has no plan to compare: the page says so instead of waiting.
            return has('plan-change-page') && content.includes(t('session.planOutput.changesUnavailable'));
        case 'session/[id]/commit':
            // The Demo checkout has no commit history: its Machine answers FEATURE_UNSUPPORTED
            // (demoFilesRuntime), which the commit pane presents as its own failed read.
            return has('scm-commit-details-error-card');
        // The Demo Home has not enabled provider connections (demoFeatures), so every Provider page says so
        // in its own words, and the Agent model picker names the unreadable provider catalog.
        case 'settings/providers':
        case 'settings/providers/new':
        case 'settings/providers/[connectionId]':
        case 'settings/providers/[connectionId]/models':
            return content.includes(t('settingsProviders.unavailable')) && content.includes(t('settingsProviders.unavailableDescription'));
        case 'settings/agents/[agentId]/models':
            return has('settings.agents.models.header') && content.includes(t('settingsProviders.errors.genericTitle'));
        case 'settings/roles/[roleId]':
            return has('settings.roles.detail.builtInNote')
                && has('settings.roles.detail.instructions.read')
                && content.includes(t('roles.builtInNames.orchestrator'));
        case 'share/artifact/[lookupId]':
            // The story's signed-in link opens to its own prompt; joining it is the recipient's press.
            return has('artifact-signed-in-link-open');
        case 'user/[id]':
            // The Demo has no credentials to read a person with: the wait ends on the page's own not-found state.
            return has('user-profile.not-found');
        case 'plugins/[pluginId]/[localId]':
        case 'plugins/[pluginId]/[localId]/[...subPath]':
            // The Demo's plugin declares no page at the addressed path; the host names it instead of waiting.
            return has('plugin-app-page-unavailable') && content.includes(t('pluginSurfaces.state.namedPageUnavailable', { name: story.plugins.items[0].summary.itemId }));
        case 'preview-link/[exposureId]':
            // The Demo has no shared Service to admit a viewer to: the landing says the preview is unreachable.
            return has('local-service-preview-landing-unavailable');
        case 'share/[token]':
            // The Demo holds no public share records: the share page names the missing link.
            return content.includes(t('session.sharing.shareNotFound'));
        case 'settings/server/[homeId]':
            // Accepted residual: the retention read is cached by the shared protocol cache, which keeps no error cause,
            // so the page says the policy could not be read instead of the Demo refusal.
            return content.includes(t('server.retention.readFailed'));
        case 'new/pick/machine':
            // JSDOM does not measure the virtualized Machine list, so its rows are never drawn; its frame and list are.
            return has('new-session-machine-list') && has('new-session-machine-picker-cancel');
        case 'new/pick/preview-machine':
            return has('machine-selector-list') && has('new-session-preview-machine-picker-cancel');
        case 'new/pick/server':
            return has('new-session-server-picker-cancel') && content.includes('This Home');
        case 'teams/[teamId]/sign-in':
            // The Demo target has no Team endpoint to ask, so the entry surface settles offline.
            return has('team-auth-entry-offline');
        case 'embed/preview':
            return has('embed-error-state-diagnostic-origin_not_allowed')
                && content.includes(t('embed.errors.originNotAllowed'))
                && content.includes(t('embed.errors.originNotAllowedReason'));
        default:
            return false;
    }
}

const webPortalTestIds: Readonly<Partial<Record<string, string>>> = {
    // The recovery is Welcome's page: the root layout's host draws it outside the route outlet.
    'auth/password/recover': 'welcome-host',
    'direct/browse': 'external-sessions-browse:modal',
    'external/browse': 'external-sessions-browse:modal',
};

/** A Settings page the route registry titles presents that title with something to act on, not only a retry. */
function rendersOwnSettingsPage(pathname: string, body: Element, content: string): boolean {
    const titleKey = resolveSettingsRouteTitleKey(pathname);
    return titleKey !== null && content.includes(t(titleKey)) && hasActionableSettingsControl(body);
}

function findRouteBody(route: string, root: HTMLElement): Element | null {
    // These full-page dialogs can render in a web portal outside the route outlet.
    const portalId = webPortalTestIds[route];
    return (portalId ? document.body.querySelector(`[data-testid="${portalId}"]`) : null)
        ?? root.querySelector('[data-demo-qa-route-body]');
}

function hasActionableSettingsControl(body: Element): boolean {
    const navigationLabels = [t('common.back'), t('common.close'), t('common.cancel'), t('common.retry')];
    return Array.from(body.querySelectorAll('input, select, textarea, button, [role="switch"], [role="combobox"], [role="radio"], [role="checkbox"], [role="button"]'))
        .some(control => {
            if (control.matches(':disabled, [aria-disabled="true"]') || control.closest('[role="alert"]')) return false;
            const label = control.getAttribute('aria-label') ?? control.textContent?.trim();
            return Boolean(label && !navigationLabels.includes(label));
        });
}

function rendersSettingsControls(route: string, body: Element, content: string): boolean {
    const page = settingsPages.find(candidate => candidate.route === `/${route}`);
    if (!page?.titleKey || !page.subtitleKey) return false;
    if (!content.includes(t(page.titleKey)) || !content.includes(t(page.subtitleKey))) return false;
    return hasActionableSettingsControl(body);
}

function rendersExpectedMissingRecord(route: string, params: Readonly<Record<string, string>>, body: Element, content: string) {
    switch (route) {
        case 'settings/actions/[actionId]':
        case 'settings/actions/profiles/[profileId]/[actionId]':
            return params.actionId === missingRecordId
                && content.includes(t('settingsActions.invalidActionTitle'))
                && content.includes(t('settingsActions.invalidActionSubtitle'));
        case 'settings/actions/profiles/[profileId]':
            return params.profileId === missingRecordId
                && content.includes(t('workflows.triggers.guided.profile.notFoundTitle'))
                && content.includes(t('workflows.triggers.guided.profile.notFoundDescription'));
        case 'settings/profiles/[profileId]':
        case 'settings/profiles/detail/[profileId]':
            return params.profileId === missingRecordId
                && body.querySelector('[data-testid="settings.profiles.detail.notFound"]') !== null
                && content.includes(presentArtifactGone().title);
        case 'settings/server/groups/[groupId]':
            return params.groupId === missingRecordId
                && body.querySelector('[data-testid="settings.homes.group.missing"]') !== null
                && content.includes(t('addFlows.groupMissingTitle'));
        case 'settings/agents/custom/[backendId]':
            return params.backendId === missingRecordId
                && body.querySelector('[data-testid="settings.acpCatalog.backendEditor.header"]') !== null
                && content.includes(t('settingsAgents.customAcp.notFound'));
        // Legacy connected-service links carry no service in the sweep: the owner names the missing service.
        case 'settings/connected-services/[serviceId]':
        case 'settings/connected-services/profile':
        case 'settings/connected-services/account':
        case 'settings/connected-services/group':
        case 'settings/connected-services/oauth':
            return content.includes(t('connectedServices.detail.unknownService'));
        // A deep link needs an address no story record carries: the owner names the unusable address.
        case 'monitoring/check':
            return params.automation === undefined && params.trigger === undefined
                && body.querySelector('[data-testid="number-check.missing"]') !== null
                && content.includes(t('projects.deployments.services.checkMissingTitle'));
        case 'bot-template':
            return content.includes(t('botTemplates.unavailable'));
        case 'session-folder/[folderId]':
            return params.folderId === missingRecordId
                && content.includes(t('sessionsList.unavailableSection'));
        case 'files/captured':
            return content.includes(t('common.unavailable'));
        case 'preview-service/[machineId]/[targetId]':
            return params.targetId === missingRecordId
                && content.includes(t('localServices.actions.failure.browserViewUnavailable'));
        case 'settings/mcp/[serverId]':
            return params.serverId === missingRecordId
                && body.querySelector('[data-testid="mcp.server.editor.header"]') !== null
                && content.includes(t('settings.mcpServersServerNotFound'));
        default:
            return false;
    }
}

it.each(routes)('%s renders a story record or a deliberate refusal', (file, load) => renderRoute(file, load));

it.each([
    { path: '/settings/agents/custom/northstar-review', title: 'Northstar Review', control: 'settings.acpCatalog.backendEditor.command' },
    { path: '/settings/mcp/northstar-docs', title: 'Northstar Docs', control: 'mcp.server.editor.header' },
])('$path renders its saved Demo configuration', async ({ path, title, control }) => {
    const match = matchRoute(path);
    if (!match) throw new Error(`Missing route for ${path}`);
    const { file, load } = routeModules.get(match.routeKey)!;
    await renderRoute(file, load, { pathname: path, params: match.params }, { title, control });
});

async function renderRoute(file: string, load: (typeof routes)[number][1],
    location = resolveRoute(file), saved?: { title: string; control: string }): Promise<void> {
    // The suite's per-test reset restores the platform fetch: the Demo's own backend answers every route, not only the first.
    setRuntimeFetch(backend.fetch);
    Object.assign(navigation, location);
    navigation.resetParams();
    // A signed-in link carries its key in the URL fragment, which the opening surface captures and removes.
    if (routeKey(file) === 'share/artifact/[lookupId]') {
        window.history.replaceState(null, '', `${location.pathname}${story.signedInLink.fragment}`);
        // A native intent hands the same fragment to the opening surface before routing.
        captureNativeArtifactSignedInLinkSecret(window.location.href, location.pathname);
    }
    let route = { file, load };
    const node = document.createElement('div');
    // JSDOM does not measure its DOM. Supply the narrow viewport at the platform
    // boundary and let the actual collection geometry select and render its layout.
    const viewportWidth = 390;
    const offsetWidth = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) {
        return node.contains(this) ? viewportWidth : 0;
    });
    document.body.append(node);
    const root = createRoot(node);
    const visited = new Set<string>();
    try {
        for (;;) {
            navigation.segments = fileSegments(route.file);
            const sessionSegment = navigation.segments.indexOf('session');
            navigation.screen = sessionSegment === -1
                ? navigation.segments.at(-1)!
                : navigation.segments.slice(sessionSegment + 2).join('/') || 'index';
            const location = navigation.pathname + '?' + new URLSearchParams(navigation.params);
            expect(visited.has(location), `Redirect cycle at ${location}`).toBe(false);
            visited.add(location);
            window.history.replaceState(null, '', location);
            navigation.redirect = null;
            const { default: Screen } = await route.load();
            // A route's demand-loaded Store kind surfaces are module graphs of their own; load them with the route so the
            // bounded settle wait below covers rendering, not the cold import of a first-in-run route.
            const { listStoreKindContributions, storeKindSurfaceLoader } = await import('@/components/store/catalog/storeKindContributions');
            await Promise.all([...listStoreKindContributions(null).map(kind => kind.key), 'contributed-kind']
                .map(key => storeKindSurfaceLoader(key)()));
            const outlet = await withRouteLayouts(route.file, <Screen />);
            const key = routeKey(route.file);
            await React.act(async () => {
                root.render(
                    <InjectedAuthProvider credentials={null} authenticatedDisplay={!usesSignedOutEntry(key)}>
                        <SafeAreaProvider initialMetrics={initialWindowMetrics}>
                            <GlassNavigationThemeProvider>
                                <AppPaneModalProvider>
                                    <AuthenticatedTeamSetupPlanProvider>
                                        <MainAppTabStateProvider>
                                            <InboxSummaryProvider>
                                                {/* The shell's sidebar holds the Events filter for every route it draws. */}
                                                <WorkflowEventsFilterProvider><CommandPaletteProvider>
                                                    {/* The root layout draws a signed-out route's Welcome (the recovery page) here, above the outlet. */}
                                                    <WelcomeHost>
                                                        <div data-demo-qa-route-body>
                                                            <RootLayoutRedirectGate>{outlet}</RootLayoutRedirectGate>
                                                        </div>
                                                    </WelcomeHost>
                                                </CommandPaletteProvider></WorkflowEventsFilterProvider>
                                            </InboxSummaryProvider>
                                        </MainAppTabStateProvider>
                                    </AuthenticatedTeamSetupPlanProvider>
                                </AppPaneModalProvider>
                            </GlassNavigationThemeProvider>
                        </SafeAreaProvider>
                    </InjectedAuthProvider>,
                );
            });
            const redirect = await vi.waitFor(async () => {
                // Route-owned Suspense children and redirect effects can settle after the initial render.
                await React.act(async () => {});
                if (navigation.redirect) return navigation.redirect;
                const body = findRouteBody(key, node);
                const content = body?.textContent?.trim() ?? '';
                expect(content).not.toMatch(forbidden);
                expect(node.querySelector('[data-testid="workspace-account-restoring"], [data-testid="workspace-route-hydrating"]')).toBeNull();
                if (key === 'runs') {
                    expect(content, `Runs body rendered: ${content || '<blank>'}`).toContain(t('common.demo.notInDemo'));
                    expect(content).not.toContain(DEMO_UNAVAILABLE);
                    return null;
                }
                if (routesRequiringDemoHostRefusal.has(key)) {
                    expect(content).toContain(t('common.demo.notInDemo'));
                    expect(content).toContain(t('common.demo.notInDemoReason'));
                    expect(content).toContain(t('common.demo.getHappier'));
                }
                if (routesRequiringDemoRefusal.has(key)) {
                    // Demo refuses this read; the page presents the shared refusal, not its own failure.
                    expect(
                        content.includes(t('common.demo.notInDemo')) || content.includes(t('common.demo.notInDemoReason')),
                        `Route body rendered: ${content.slice(0, 250) || '<blank>'}. Codes: ${
                            Array.from(body?.querySelectorAll('[data-testid$="-details-code"]') ?? [])
                                .map(element => element.textContent).join(' | ')}`,
                    ).toBe(true);
                    return null;
                }
                if (saved) {
                    expect(content, `Route body rendered: ${content || '<blank>'}`).toContain(saved.title);
                    expect(body?.querySelector(`[data-testid="${saved.control}"]`)).toBeTruthy();
                    return null;
                }
                expect(
                    storyCopy.some(name => name !== null && content.includes(name))
                    || (content.includes('Not in the demo') && content.includes('Get Happier'))
                    || (body !== null && (rendersRouteControls(key, body, content) || rendersSettingsControls(key, body, content)
                        || rendersOwnSettingsPage(navigation.pathname, body, content)
                        || rendersExpectedMissingRecord(key, navigation.params, body, content))),
                    `Route body rendered: ${content.slice(0, 350) || '<blank>'}. Controls: ${
                        Array.from(body?.querySelectorAll('[data-testid]') ?? [])
                            .slice(0, 12).map(element => element.getAttribute('data-testid')).join(', ')}. Codes: ${
                        Array.from(body?.querySelectorAll('[data-testid$="-details-code"]') ?? [])
                            .map(element => element.textContent).join(' | ')}`,
                ).toBe(true);
                return null;
            }, { timeout: 1000 });
            if (!redirect) break;
            const url = new URL(redirect, window.location.href);
            const pathname = url.pathname.replace(/\/\([^/]+\)/g, '') || '/';
            const match = matchRoute(pathname);
            if (!match) throw new Error(`Redirect to ${url.pathname} needs a route in the sweep`);
            // Retire the source scene while its route params still name that scene.
            // The test router exposes the next URL through shared getters.
            await React.act(async () => root.render(null));
            Object.assign(navigation, { pathname, params: { ...Object.fromEntries(url.searchParams), ...match.params } });
            navigation.resetParams();
            route = routeModules.get(match.routeKey)!;
        }
    } finally {
        await React.act(async () => root.unmount());
        node.remove();
        offsetWidth.mockRestore();
    }
}
