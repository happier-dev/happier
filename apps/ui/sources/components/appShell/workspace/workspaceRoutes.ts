import { listSettingsRouteNames } from '@/components/settings/navigation/settingsRouteDefinitions';
import type { IconName } from '@/components/ui/icons/Icon';
import type { TranslationKeyNoParams } from '@/text';
import { createWorkspaceRouteMatcher } from './workspaceRouteMatch';
import { machineLegacyInstallablesTab, machineLegacyRouteHref } from '@/components/machines/page/machinePageHref';
import { isMachineSubPageId } from '@/components/machines/page/machineSubPages';
import { resolvePluginAppPageRouteAlias } from '@/components/plugins/pages/pluginPageRouteAliases';
import { PROJECT_PAGE_ROUTE_NAMES } from '@/components/workspaceCockpit/project/projectPages';

// A navigator's root declaration and its index name describe the same location.
// The Settings registry owns the actual leaf module name (including /index).
const settingsRouteNames = new Set(listSettingsRouteNames());
const settingsRouteFiles = Object.fromEntries([...settingsRouteNames]
    .filter(name => !settingsRouteNames.has(`${name}/index`))
    .map(name => [`settings/${name}`.replace(/\/index$/, ''), `./(app)/settings/${name}.tsx`]));

type WorkspaceRouteRegistration = Readonly<{
    moduleKey: string;
    destinationId: string;
    catalogEntry?: Readonly<{ titleKey: TranslationKeyNoParams; icon: IconName; visibility: 'hidden' }>;
}>;

/** Configuration destinations declare their module and admission together. */
export const registeredWorkspaceRoutes: Readonly<Record<string, WorkspaceRouteRegistration>> = {
    ...Object.fromEntries(Object.entries(settingsRouteFiles).map(([routeKey, moduleKey]) => (
        [routeKey, { moduleKey, destinationId: 'settings' }]
    ))),
    personalize: {
        moduleKey: './(app)/personalize.tsx', destinationId: 'personalize',
        catalogEntry: { titleKey: 'personalize.flowTitle', icon: 'gear', visibility: 'hidden' },
    },
    'files/captured': {
        moduleKey: './(app)/files/captured.tsx', destinationId: 'captured-file',
        catalogEntry: { titleKey: 'files.pane.page.changes', icon: 'file-text', visibility: 'hidden' },
    },
    'bot-template': {
        moduleKey: './(app)/bot-template.tsx', destinationId: 'bot-template',
        catalogEntry: { titleKey: 'botTemplates.title', icon: 'file-text', visibility: 'hidden' },
    },
    'teams/[teamId]/setup': {
        moduleKey: './(app)/teams/[teamId]/setup.tsx', destinationId: 'team-setup',
        catalogEntry: { titleKey: 'teams.title', icon: 'users', visibility: 'hidden' },
    },
    changelog: {
        moduleKey: './(app)/changelog.tsx', destinationId: 'changelog',
        catalogEntry: { titleKey: 'navigation.whatsNew', icon: 'sparkle', visibility: 'hidden' },
    },
    runs: {
        moduleKey: './(app)/runs.tsx', destinationId: 'runs',
        catalogEntry: { titleKey: 'runs.title', icon: 'robot', visibility: 'hidden' },
    },
};

/** Workspace-eligible Expo modules; registered configuration routes are a projection, not another inventory. */
export const workspaceRouteFiles: Readonly<Record<string, string>> = {
    ...Object.fromEntries(Object.entries(registeredWorkspaceRoutes).map(([routeKey, route]) => [routeKey, route.moduleKey])),
    "external/browse": "./(app)/external/browse.tsx",
    "sessions": "./(app)/sessions.tsx",
    "session-folder/[folderId]": "./(app)/session-folder/[folderId].tsx",
    "discussions": "./(app)/discussions/index.tsx",
    "discussions/new": "./(app)/discussions/new.tsx",
    "discussions/storage": "./(app)/discussions/storage.tsx",
    "discussions/[discussionId]": "./(app)/discussions/[discussionId].tsx",
    "artifacts": "./(app)/artifacts/index.tsx",
    "reviews": "./(app)/reviews/index.tsx",
    "reviews/[id]": "./(app)/reviews/[id].tsx",
    "artifacts/new": "./(app)/artifacts/new.tsx",
    "artifacts/[id]": "./(app)/artifacts/[id].tsx",
    "artifacts/edit/[id]": "./(app)/artifacts/edit/[id].tsx",
    "automations/[id]/runs/[runId]": "./(app)/automations/[id]/runs/[runId].tsx",
    "automations/[id]": "./(app)/automations/[id].tsx",
    "automations/edit": "./(app)/automations/edit.tsx",
    "automations": "./(app)/automations/index.tsx",
    "automations/new": "./(app)/automations/new.tsx",
    "automations/settings": "./(app)/automations/settings.tsx",
    "boards/[boardId]": "./(app)/boards/[boardId].tsx",
    "boards": "./(app)/boards/index.tsx",
    "friends": "./(app)/friends/index.tsx",
    // The Machines page's rail door (plan machine-resources 10 §4.1); the Settings door is a Settings route.
    "machines": "./(app)/machines/index.tsx",
    "machines/[id]": "./(app)/machines/[id]/index.tsx",
    "machines/[id]/[page]": "./(app)/machines/[id]/[page].tsx",
    "machines/managed/[id]": "./(app)/machines/managed/[id].tsx",
    "machines/updates": "./(app)/machines/updates.tsx",
    "machines/activity": "./(app)/machines/activity.tsx",
    "machines/presets": "./(app)/machines/presets.tsx",
    "friends/manage": "./(app)/friends/manage.tsx",
    "friends/search": "./(app)/friends/search.tsx",
    "inbox/approvals/[id]": "./(app)/inbox/approvals/[id].tsx",
    "inbox/history": "./(app)/inbox/history.tsx",
    "inbox": "./(app)/inbox/index.tsx",
    "monitoring": "./(app)/monitoring/index.tsx",
    "monitoring/check": "./(app)/monitoring/check.tsx",
    "": "./(app)/index.tsx",
    "plugins/[pluginId]/[localId]/[...subPath]": "./(app)/plugins/[pluginId]/[localId]/[...subPath].tsx",
    "plugins/[pluginId]/[localId]": "./(app)/plugins/[pluginId]/[localId]/index.tsx",
    "plugins/[pluginId]": "./(app)/plugins/[pluginId].tsx",
    "plugins": "./(app)/plugins/index.tsx",
    "plugins/bots": "./(app)/plugins/bots.tsx",
    "plugins/browser-profile": "./(app)/plugins/browser-profile.tsx",
    "plugins/listing": "./(app)/plugins/listing.tsx",
    "plugins/panels": "./(app)/plugins/panels.tsx",
    "projects/[workspaceRefId]/plugins/[pluginId]/[localId]": "./(app)/projects/[workspaceRefId]/plugins/[pluginId]/[localId]/index.tsx",
    "projects/[workspaceRefId]/plugins/[pluginId]/[localId]/[...subPath]": "./(app)/projects/[workspaceRefId]/plugins/[pluginId]/[localId]/[...subPath].tsx",
    ...Object.fromEntries(PROJECT_PAGE_ROUTE_NAMES.map(name => [name, `./(app)/${name}.tsx`])),
    "deployments/new": "./(app)/deployments/new.tsx",
    "deployments/[projectSourceId]": "./(app)/deployments/[projectSourceId].tsx",
    "projects/[workspaceRefId]": "./(app)/projects/[workspaceRefId]/index.tsx",
    "projects/[workspaceRefId]/terminal": "./(app)/projects/[workspaceRefId]/terminal.tsx",
    "projects": "./(app)/projects/index.tsx",
    "projects/sources": "./(app)/projects/sources.tsx",
    "projects/setup": "./(app)/projects/setup.tsx",
    "projects/deployments": "./(app)/projects/deployments.tsx",
    "projects/deployments/check": "./(app)/projects/deployments/check.tsx",
    "projects/results": "./(app)/projects/results.tsx",
    "projects/app-map": "./(app)/projects/app-map.tsx",
    "projects/open": "./(app)/projects/open.tsx",
    "projects/new-app": "./(app)/projects/new-app.tsx",
    "session/[id]/automations/new": "./(app)/session/[id]/automations/new.tsx",
    "session/archived": "./(app)/session/archived.tsx",
    "session/recent": "./(app)/session/recent.tsx",
    "session/compose": "./(app)/session/compose.tsx",
    "session/[id]/automations": "./(app)/session/[id]/automations.tsx",
    "session/[id]/triggers": "./(app)/session/[id]/triggers.tsx",
    "session/[id]/commit": "./(app)/session/[id]/commit.tsx",
    "session/[id]/file": "./(app)/session/[id]/file.tsx",
    "session/[id]/files": "./(app)/session/[id]/files.tsx",
    "session/[id]/follow": "./(app)/session/[id]/follow.tsx",
    "session/[id]/follow-people": "./(app)/session/[id]/follow-people.tsx",
    "session/[id]/follow-source": "./(app)/session/[id]/follow-source.tsx",
    "session/[id]/git": "./(app)/session/[id]/git.tsx",
    "session/[id]/info": "./(app)/session/[id]/info.tsx",
    "session/[id]/log": "./(app)/session/[id]/log.tsx",
    "session/[id]/message/[messageId]": "./(app)/session/[id]/message/[messageId].tsx",
    "session/[id]/permissions": "./(app)/session/[id]/permissions.tsx",
    "session/[id]/plan-change": "./(app)/session/[id]/plan-change.tsx",
    "session/[id]/resources": "./(app)/session/[id]/resources.tsx",
    "session/[id]/runs": "./(app)/session/[id]/runs.tsx",
    "session/[id]/runs/[runId]": "./(app)/session/[id]/runs/[runId].tsx",
    "session/[id]/sharing": "./(app)/session/[id]/sharing.tsx",
    "session/[id]/tab-groups": "./(app)/session/[id]/tab-groups.tsx",
    "session/[id]/template": "./(app)/session/[id]/template.tsx",
    "session/[id]/terminal": "./(app)/session/[id]/terminal.tsx",
    "session/[id]/usage": "./(app)/session/[id]/usage.tsx",
    "session/[id]/automations/when-turn-finishes": "./(app)/session/[id]/automations/when-turn-finishes.tsx",
    "workflows/[id]": "./(app)/workflows/[id]/index.tsx",
    "workflows/edit": "./(app)/workflows/edit.tsx",
    "workflows/events/[eventKey]": "./(app)/workflows/events/[eventKey].tsx",
    "workflows/events": "./(app)/workflows/events/index.tsx",
    "workflows": "./(app)/workflows/index.tsx",
    "workflows/new": "./(app)/workflows/[id]/index.tsx",
    "workflows/runs/[runId]": "./(app)/workflows/runs/[runId].tsx",
    "workflows/runs": "./(app)/workflows/runs/index.tsx",
    "workflows/settings": "./(app)/workflows/settings.tsx",
};

// The Session root is rendered directly by WorkspaceDestinationBody, rather than
// loaded from workspaceRouteFiles. It still shares the same URL/parameter owner.
const matchDestinationRoute = createWorkspaceRouteMatcher(['session/[id]', ...Object.keys(workspaceRouteFiles)]);
export function matchWorkspaceDestinationRoute(pathname: string) {
    return matchDestinationRoute(pathname);
}

/** Home itself: the root (the Session list on a phone) and Home's own tab. */
export function isHomePathname(pathname: string): boolean {
    return pathname === '/' || pathname === '/home';
}

/** Home and these Settings destinations acquire Account inventories through their presented consumers. */
export function isHomeInventoryDemandOnlyDestination(pathname: string): boolean {
    if (pathname === '/') return true;
    const route = matchWorkspaceDestinationRoute(pathname)?.routeKey;
    return route === 'settings' || route === 'settings/account/security';
}

/** A plugin's root and local locations render the same retained app page. */
export function workspacePluginAppPageRouteKey(routeKey: string): string | null {
    return routeKey === 'plugins/[pluginId]/[localId]' || routeKey === 'plugins/[pluginId]/[localId]/[...subPath]'
        ? 'plugins/[pluginId]/[localId]' : null;
}

/** The two doors address one Machine page; configuration and managed creations remain distinct. */
export function workspaceMachinePageRouteKey(routeKey: string): string | null {
    const key = routeKey.startsWith('settings/') ? routeKey.slice('settings/'.length) : routeKey;
    return key === 'machines' || key === 'machines/[id]' || key === 'machines/[id]/[page]' ? key : null;
}

const matchLegacyMachineRoute = createWorkspaceRouteMatcher(['machine/[id]', 'machine/[id]/installables']);

/** Expo search params include path params; only the remaining params belong in the URL query. */
export function workspaceRouteHref(pathname: string, params: Readonly<Record<string, string | string[] | undefined>>): string {
    const pluginPage = resolvePluginAppPageRouteAlias(pathname, params);
    if (pluginPage !== null) return pluginPage;
    const legacyMachine = pathname.startsWith('/machine/') ? matchLegacyMachineRoute(pathname) : null;
    if (legacyMachine) {
        const tab = legacyMachine.routeKey === 'machine/[id]/installables' ? machineLegacyInstallablesTab : undefined;
        return machineLegacyRouteHref({ ...params, ...legacyMachine.params }, tab);
    }
    const route = matchWorkspaceDestinationRoute(pathname);
    // A machine's pushed page has one canonical path. Query deep links enter
    // that same route; Storage/Guard's own `page` values remain query state.
    const machineSubPage = (route?.routeKey === 'machines/[id]' || route?.routeKey === 'settings/machines/[id]')
        && isMachineSubPageId(params.page) ? params.page : null;
    const pathParams = route?.params ?? {};
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
        if (Object.hasOwn(pathParams, key) || machineSubPage && key === 'page') continue;
        if (Array.isArray(value)) for (const part of value) query.append(key, part);
        else if (typeof value === 'string') query.append(key, value);
    }
    const path = machineSubPage ? `${pathname.replace(/\/$/, '')}/${machineSubPage}` : pathname;
    return `${path}${query.size ? `?${query}` : ''}`;
}
