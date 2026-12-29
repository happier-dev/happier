import * as React from 'react';
import { useWindowFoldMetrics } from '@/utils/platform/useWindowFoldMetrics';
import type { FeatureId } from '@happier-dev/protocol/features/catalog';

import { usePathname } from '@/components/appShell/workspace/destinationRoute';
import { useDestinationGlobalParamsSelector } from '@/components/appShell/workspace/DestinationInstanceHost';
import { storage, useStorage } from '@/sync/domains/state/storage';
import { t } from '@/text';
import { useFeatureDecisions } from '@/hooks/server/useFeatureDecision';
import { useProjectedPluginLocalizedTextResolver } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { voiceSettingsDeclarationRegistry } from '@/voice/settings/voiceContributedSettingsDeclarations';
import { projectConversationLanguagePreference } from '@/voice/settings/language/conversationLanguage';
import { usePluginKeyboardCommands } from '@/keyboard/usePluginKeyboardCommands';

import { SETTINGS_PAGE_CATALOG, flattenSettingsPageCatalog } from '../pageCatalog';
import { settingsRoutePathname } from '../routes';
import { loadSettingsPagePresentation, readSettingsPagePresentation } from '../loadSettingsPagePresentation';
import {
    buildSettingHref,
    collectDeclaredFeatureIds,
    settingRendersOnHost,
    type SettingRef,
    type SettingsHost,
    type SettingsRouteContext,
    type SettingsPageDeclaration,
} from '../settingDeclarations';
import type { ResolvedSettingsPageNode, SettingsPageId, SettingsPageSearchResult } from '../types';
import { createSettingsCatalogSearch, readSettingRowSearchText } from './settingsCatalogSearch';
import { SETTINGS_PAGE_FEATURE_IDS, useResolvedSettingsPageTree } from './useResolvedSettingsPageIdentity';

export type ResolvedSettingsPageCatalog = Readonly<{
    tree: readonly ResolvedSettingsPageNode[];
    activePageId: SettingsPageId | null;
    search: (query: string) => readonly SettingsPageSearchResult[];
}>;

type SettingsPageSearchDoc = Readonly<{
    id: SettingsPageId;
    route: string;
    title: string;
    subtitle: string;
    keywords: readonly string[];
    pathTokens: readonly string[];
    setting?: SettingsPageSearchResult['setting'];
}>;

const cataloguedPathnames = new Set(flattenSettingsPageCatalog(SETTINGS_PAGE_CATALOG).flatMap(
    page => page.route ? [settingsRoutePathname(page.route)] : [],
));

const rowAnchorsByDeclaration = new WeakMap<SettingsPageDeclaration, ReadonlySet<string>>();

function readDeclarationRowAnchors(declaration: SettingsPageDeclaration): ReadonlySet<string> {
    const cached = rowAnchorsByDeclaration.get(declaration);
    if (cached) return cached;
    const anchors = new Set<string>();
    for (const section of Object.values(declaration.sectionRefs)) {
        for (const anchor of section.settingAnchors) {
            anchors.add(anchor);
        }
    }
    rowAnchorsByDeclaration.set(declaration, anchors);
    return anchors;
}

function areBooleanMapsEqual(
    left: Readonly<Record<string, boolean>> | null,
    right: Readonly<Record<string, boolean>>,
): boolean {
    if (!left) return false;
    const leftKeys = Object.keys(left);
    const rightKeys = Object.keys(right);
    if (leftKeys.length !== rightKeys.length) return false;
    for (const key of rightKeys) {
        if (left[key] !== right[key]) return false;
    }
    return true;
}

type ResolvedDynamicSubpageRoutes = ReadonlyMap<SettingsPageDeclaration, string | null>;

function areResolvedDynamicSubpageRoutesEqual(
    left: ResolvedDynamicSubpageRoutes | null,
    right: ResolvedDynamicSubpageRoutes,
): boolean {
    if (!left || left.size !== right.size) return false;
    for (const [declaration, resolvedRoute] of right) {
        if (!left.has(declaration) || left.get(declaration) !== resolvedRoute) return false;
    }
    return true;
}

function buildSettingDocs(params: Readonly<{
    pageId: SettingsPageId;
    pageRoute: string;
    pageTitle: string;
    features: Readonly<Record<string, boolean>>;
    host: SettingsHost;
    allowDynamicRoutes: boolean;
    visiblePagePathnames: ReadonlySet<string>;
    resolvedDynamicSubpageRoutes: ResolvedDynamicSubpageRoutes;
    declarations: readonly SettingsPageDeclaration[];
}>): SettingsPageSearchDoc[] {
    const docs: SettingsPageSearchDoc[] = [];
    for (const declaration of params.declarations) {
        // A sub-page's settings open its own route, under the catalog page in the result path.
        const subpageRoute = declaration.subpage?.route;
        if (typeof subpageRoute === 'string') {
            const pathname = settingsRoutePathname(subpageRoute);
            // Catalog-owned subpages follow the resolved tree. Standalone repair links still use their declaration.
            if (cataloguedPathnames.has(pathname) && !params.visiblePagePathnames.has(pathname)) continue;
        }
        const route = typeof subpageRoute === 'function'
            ? (params.allowDynamicRoutes ? (params.resolvedDynamicSubpageRoutes.get(declaration) ?? null) : null)
            : (subpageRoute ?? params.pageRoute);
        if (route === null) continue;
        const subpageTitle = declaration.subpage ? String(t(declaration.subpage.titleKey)) : null;
        const pagePath = subpageTitle ? [params.pageTitle, subpageTitle] : [params.pageTitle];
        const rowAnchors = readDeclarationRowAnchors(declaration);
        for (const ref of Object.values(declaration.settings) as readonly SettingRef[]) {
            if (!rowAnchors.has(ref.anchor)) continue;
            if (ref.featureId && params.features[ref.featureId] !== true) continue;
            if (!settingRendersOnHost(ref, params.host)) continue;
            const href = buildSettingHref(route, ref);
            if (href === null) continue;
            docs.push(buildSettingDoc({ pageId: params.pageId, route: href, pagePath, ref }));
        }
    }
    return docs;
}

function buildSettingDoc(params: Readonly<{
    pageId: SettingsPageId;
    route: string;
    pagePath: readonly string[];
    ref: SettingRef;
}>): SettingsPageSearchDoc {
    const { ref } = params;
    const searchText = readSettingRowSearchText(ref);
    const { title, pathTokens: [sectionTitle] } = searchText;
    const path = sectionTitle && sectionTitle !== title && !params.pagePath.includes(sectionTitle)
        ? [...params.pagePath, sectionTitle]
        : [...params.pagePath];
    return {
        id: params.pageId,
        route: params.route,
        ...searchText,
        pathTokens: path,
        setting: { anchor: ref.anchor, title, path },
    };
}

function buildSearchDocs(
    nodes: readonly ResolvedSettingsPageNode[],
    features: Readonly<Record<string, boolean>>,
    host: SettingsHost,
    resolvedDynamicSubpageRoutes: ResolvedDynamicSubpageRoutes,
    scopedRouteAdmission: Readonly<{ teams: boolean; homeAdministration: boolean }>,
    declarations: readonly SettingsPageDeclaration[],
): SettingsPageSearchDoc[] {
    const declarationsByPageId = new Map<SettingsPageId, SettingsPageDeclaration[]>();
    for (const declaration of declarations) {
        const list = declarationsByPageId.get(declaration.pageId);
        if (list) list.push(declaration);
        else declarationsByPageId.set(declaration.pageId, [declaration]);
    }
    const visiblePagePathnames = new Set(flattenSettingsPageCatalog(nodes).flatMap(
        page => page.route ? [settingsRoutePathname(page.route)] : [],
    ));
    const out: SettingsPageSearchDoc[] = [];
    const visit = (items: readonly ResolvedSettingsPageNode[], ancestors: readonly string[]) => {
        for (const item of items) {
            const title = item.title ?? (item.titleKey ? String(t(item.titleKey)) : item.id);
            const subtitle = item.subtitle ?? (item.subtitleKey ? String(t(item.subtitleKey)) : '');
            const nextAncestors = title ? [...ancestors, title] : ancestors;

            if (typeof item.route === 'string' && item.route.length > 0) {
                out.push({
                    id: item.id,
                    route: item.route,
                    title,
                    subtitle,
                    keywords: item.keywords ?? [],
                    pathTokens: ancestors,
                });
                const pageDeclarations = declarationsByPageId.get(item.id);
                if (pageDeclarations) {
                    const allowDynamicRoutes = !((item.id === 'teams' && !scopedRouteAdmission.teams)
                        || (item.id === 'homeAdministration' && !scopedRouteAdmission.homeAdministration));
                    // A setting opens its own page, never the page's entry link.
                    out.push(...buildSettingDocs({
                        pageId: item.id,
                        pageRoute: settingsRoutePathname(item.route),
                        pageTitle: title,
                        features,
                        host,
                        allowDynamicRoutes,
                        visiblePagePathnames,
                        resolvedDynamicSubpageRoutes,
                        declarations: pageDeclarations,
                    }));
                }
            }

            if (item.children) {
                visit(item.children, nextAncestors);
            }
        }
    };

    visit(nodes, []);
    return out;
}

function areRouteParamsEqualIgnoringQuery(
    left: Readonly<Record<string, string | string[] | undefined>> | null,
    right: Readonly<Record<string, string | string[] | undefined>>,
): boolean {
    if (!left) return false;
    if (left === right) return true;
    const leftKeys = Object.keys(left);
    const rightKeys = Object.keys(right);
    let leftCount = 0;
    for (const key of leftKeys) {
        if (key === 'q') continue;
        leftCount += 1;
        if (left[key] !== right[key]) return false;
    }
    let rightCount = 0;
    for (const key of rightKeys) {
        if (key === 'q') continue;
        rightCount += 1;
    }
    return leftCount === rightCount;
}

const EMPTY_SEARCH_FEATURE_IDS: readonly FeatureId[] = [];
const EMPTY_DECLARATIONS: readonly SettingsPageDeclaration[] = [];
const EMPTY_SEARCH_RESULTS: readonly SettingsPageSearchResult[] = Object.freeze([]);

function selectRouteParamsIgnoringQuery(
    params: Readonly<Record<string, string | string[] | undefined>>,
): Readonly<Record<string, string | string[] | undefined>> {
    if (!Object.hasOwn(params, 'q')) return params;
    const filtered: Record<string, string | string[] | undefined> = {};
    for (const key of Object.keys(params)) {
        if (key !== 'q') filtered[key] = params[key];
    }
    return filtered;
}

export function useResolvedSettingsPageCatalog(): ResolvedSettingsPageCatalog & Readonly<{ searchRevision: number; presentationStatus: 'loading' | 'ready' | 'error' }> {
    const [presentation, setPresentation] = React.useState(readSettingsPagePresentation);
    const [presentationFailed, setPresentationFailed] = React.useState(false);
    React.useEffect(() => {
        if (presentation) return;
        let active = true;
        void loadSettingsPagePresentation().then(value => {
            if (active) setPresentation(value);
        }, error => {
            console.warn('[settings] Search presentation could not be loaded.', error);
            if (active) setPresentationFailed(true);
        });
        return () => { active = false; };
    }, [presentation]);
    const { tree, activePageId, featureSnapshot: pageFeatures, host: pageHost, teamAdmittedServerIds, homeAdmittedServerIds } = useResolvedSettingsPageTree(true);
    const hasVerticalBarEdge = useWindowFoldMetrics()?.verticalBarEdge != null;
    const host = React.useMemo(() => ({ ...pageHost, hasVerticalBarEdge }), [pageHost, hasVerticalBarEdge]);
    // Only the search index reads route params (route-function hrefs), so only its consumers follow them.
    // Stabilize params ignoring search query `q` so typing in `/search` never rebuilds routeContext.
    const pathname = usePathname();
    const rawRouteParams = useDestinationGlobalParamsSelector(selectRouteParamsIgnoringQuery);
    const prevRouteParamsRef = React.useRef<Readonly<Record<string, string | string[] | undefined>> | null>(null);
    const routeParams = React.useMemo(() => {
        const record = rawRouteParams;
        if (areRouteParamsEqualIgnoringQuery(prevRouteParamsRef.current, record)) {
            return prevRouteParamsRef.current!;
        }
        prevRouteParamsRef.current = record;
        return record;
    }, [rawRouteParams]);
    const routeContext = React.useMemo<SettingsRouteContext>(() => ({ pathname: pathname ?? '/', params: routeParams }), [pathname, routeParams]);
    const routeServerId = routeParams.serverId;
    const teamRouteAdmitted = typeof routeServerId === 'string' && teamAdmittedServerIds.includes(routeServerId);
    const homeRouteAdmitted = typeof routeServerId === 'string' && homeAdmittedServerIds.includes(routeServerId);
    const searchFeatureIds = React.useMemo(() => presentation
        ? collectDeclaredFeatureIds(presentation.SETTINGS_PAGE_DECLARATIONS).filter(featureId => !SETTINGS_PAGE_FEATURE_IDS.includes(featureId))
        : EMPTY_SEARCH_FEATURE_IDS, [presentation]);
    const searchDecisions = useFeatureDecisions(searchFeatureIds);
    const prevFeatureSnapshotRef = React.useRef<Readonly<Record<string, boolean>> | null>(null);
    const featureSnapshot = React.useMemo(() => {
        const next: Record<string, boolean> = { ...pageFeatures };
        for (const id of searchFeatureIds) {
            next[id] = searchDecisions[id]?.state === 'enabled';
        }
        if (areBooleanMapsEqual(prevFeatureSnapshotRef.current, next)) {
            return prevFeatureSnapshotRef.current!;
        }
        prevFeatureSnapshotRef.current = next;
        return next;
    }, [pageFeatures, searchFeatureIds, searchDecisions]);
    const localizePluginText = useProjectedPluginLocalizedTextResolver();
    const pluginKeyboardCommands = usePluginKeyboardCommands();
    const voiceDeclarationRevision = React.useSyncExternalStore(
        voiceSettingsDeclarationRegistry.subscribe ?? (() => () => {}),
        voiceSettingsDeclarationRegistry.getRevision ?? (() => 0),
        voiceSettingsDeclarationRegistry.getRevision ?? (() => 0),
    );
    // A selector runs on every render and Store publish; share one subscription for voice settings
    // and derive providerId + language kind only when voice settings or their registry change.
    const voiceSettings = useStorage((state) => state.settings.voice, { settings: ['voice'] });
    const voiceProviderId = voiceSettings.providerId;
    const voiceLanguageKind = React.useMemo(() => projectConversationLanguagePreference(voiceSettings, voiceSettingsDeclarationRegistry).kind,
        [voiceDeclarationRevision, voiceSettings]);
    const declarations = React.useMemo(() => presentation?.getSettingsPageDeclarations(
        localizePluginText, storage.getState().settings, pluginKeyboardCommands,
    ) ?? EMPTY_DECLARATIONS, [presentation, localizePluginText, voiceDeclarationRevision, voiceProviderId, voiceLanguageKind, pluginKeyboardCommands]);

    // Only declarations with a function subpage route actually depend on routeContext.
    // Stabilize their resolved href strings by value so typing in /search (?q=...) never
    // rebuilds the entire settings search index when no setting destination changed.
    const prevDynamicRoutesRef = React.useRef<ResolvedDynamicSubpageRoutes | null>(null);
    const resolvedDynamicSubpageRoutes = React.useMemo<ResolvedDynamicSubpageRoutes>(() => {
        const next = new Map<SettingsPageDeclaration, string | null>();
        for (const declaration of declarations) {
            const subpageRoute = declaration.subpage?.route;
            if (typeof subpageRoute === 'function') {
                next.set(declaration, subpageRoute(routeContext));
            }
        }
        if (areResolvedDynamicSubpageRoutesEqual(prevDynamicRoutesRef.current, next)) {
            return prevDynamicRoutesRef.current!;
        }
        prevDynamicRoutesRef.current = next;
        return next;
    }, [declarations, routeContext]);

    // Build settings search docs and index lazily on the first non-empty search query so
    // mounting settings or loading presentation never allocates the full search index when unused.
    const search = React.useMemo(() => {
        let find: ReturnType<typeof createSettingsCatalogSearch<SettingsPageSearchDoc>> | null = null;
        return (query: string): readonly SettingsPageSearchResult[] => {
            if (query.trim().length === 0) return EMPTY_SEARCH_RESULTS;
            if (!find) {
                const searchDocs = buildSearchDocs(tree, featureSnapshot, host, resolvedDynamicSubpageRoutes, {
                    teams: teamRouteAdmitted,
                    homeAdministration: homeRouteAdmitted,
                }, declarations);
                find = createSettingsCatalogSearch(searchDocs, doc => Boolean(doc.setting));
            }
            return find(query).map(({ item }) => ({
                id: item.id,
                route: item.route,
                ...(item.setting ? { setting: item.setting } : {}),
                ...(item.subtitle ? { description: item.subtitle } : {}),
            }));
        };
    }, [declarations, featureSnapshot, homeRouteAdmitted, host, resolvedDynamicSubpageRoutes, teamRouteAdmitted, tree]);

    // Query dispatchers invalidate only when the catalog's actual search inputs change,
    // not when this hook's result object is recreated by an unrelated render.
    const searchIdentity = React.useRef({ search, revision: 0 });
    if (searchIdentity.current.search !== search) {
        searchIdentity.current = { search, revision: searchIdentity.current.revision + 1 };
    }

    const searchRevision = searchIdentity.current.revision;
    const presentationStatus = presentation ? 'ready' : presentationFailed ? 'error' : 'loading';
    return React.useMemo(() => ({
        tree,
        activePageId,
        search,
        searchRevision,
        presentationStatus,
    }), [activePageId, presentationStatus, search, searchRevision, tree]);
}
