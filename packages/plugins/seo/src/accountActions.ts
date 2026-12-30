import { definePlugin, PluginError, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import type { PluginAccountActionContext, PluginActionReadInvalidation } from '@happier-dev/plugin-sdk/actions';
import type { PluginDynamicResourceRuntime } from '@happier-dev/plugin-sdk/resources';
import { productAnalyticsCollectorActions, TELEMETRY_ANALYTICS_SCHEMAS_V1 } from '@happier-dev/plugin-sdk/database';
import { defineProtocolLiteral, defineProtocolObject, defineProtocolUnion, growthPlacementHasCloudHistory,
    WorkflowReadingV1ProtocolSchema } from '@happier-dev/plugin-sdk/protocol';
import { auditCrawl, collectAuditSource, type AuditSourceError } from './audit.js';
import { redirectSuggestionResult, seoChecksProtocol, seoCompletedCrawlReadingInput } from '@happier-dev/seo-protocol/v1';
import type { Finding } from './checks.js';
import { listCloudCrawls, readCloudAuditSnapshot } from './crawlRepository.js';
import { projectSeoCompletedCrawlReading } from './crawlReading.js';
import { cwvInput, cwvTarget, labInput, readCloudLabSample, readPlacedCwv } from './cwvHistory.js';
import { gscAuditInput, readCloudCannibalization, reportPlacedSearch, gscReportInput } from './gsc.js';
import { GSC_API_ORIGIN, GSC_INSPECT_ORIGIN, GSC_PURPOSE, GSC_SERVICE, GSC_TOKEN_ORIGIN } from './gscContract.js';
import { crawlSelection, diffCloudCrawl, listCloudPages, pagesInput, redirectSuggestionInput, suggestCloudRedirects } from './history.js';
import { indexNowInput, indexNowReceiptsInput, readCloudIndexNowReceipts, retryCloudIndexNow } from './indexNowHistory.js';
import { auditKeywordTargets, keywordLists, listKeywords, listKeywordsInput, readAttachedKeywordLists, saveKeywords, saveKeywordsInput } from './keywords.js';
import { readPlacedSiteKeywordTracking, reportPlacedSearchPerformance, searchReportInput, searchReportResult } from './searchPerformance.js';
import { SEO_ACTION_IDS as ids, SEO_PLUGIN_ID, SEO_PLACED_HISTORY_RESOURCE_ID, SEO_SITES_RESOURCE_ID } from './seoActionIds.js';
import { moveSite, moveSiteInput, readSitePlacement } from './siteMove.js';
import { listSites, listSitesInput, readHistoryPlacement, readSite, readSiteAndPlacement, removeSite, siteInput, sites, sitesResource, text, type Site } from './sites.js';

const surfaces = ['ui', 'agent', 'mcp', 'cli', 'plugin'] as const;
export const global = { surfaces, scopes: ['global'] as const, placementBindings: [] };
export const safe = { ...global, dangerLevel: 'safe' as const, readOnly: true, returnsContent: 'none' as const };
// The whole list is the Account's; a named website is what the asking Session works on.
const withoutSite = { op: 'not' as const, predicate: { op: 'truthy' as const, path: 'siteId' } };
export const gscBindings = [{ path: 'connectedAccount', purpose: GSC_PURPOSE }];
export const gscNetwork = 'gsc-api';
const execution = { target: 'account', account: { artifactId: 'account-runtime', exportName: 'activateAccount' } } as const;
const invokingUiExecution = { ...execution, invokingUi: true } as const;

const cwvSyncAction = { ...global, title: { key: 'bundledPlugins.seo.text.syncCoreWebVitalsFieldHistory', fallback: 'Sync Core Web Vitals field history' }, inputSchema: cwvInput,
    dangerLevel: 'writesLocal' as const, execution: invokingUiExecution,
    confirmationWhen: { op: 'eq' as const, path: 'siteId', value: null },
    confirmation: { title: { key: 'bundledPlugins.seo.text.syncFieldHistory', fallback: 'Sync field history' }, body: { key: 'bundledPlugins.seo.text.readWeeklyFieldDataAndRetainIt', fallback: 'Read weekly field data and retain it with this Site’s Speed history.' } },
    async run(value: ReturnType<typeof cwvInput.parse>, context: PluginAccountActionContext) {
        const source = await readSpeedPlacement(value.siteId, context);
        if (source.kind === 'machine') return context.services.actions.execute({ pluginId: SEO_PLUGIN_ID, localId: ids.cwvSyncLocal },
            value, { signal: context.signal, machineId: source.machineId });
        const { url, factor, scope } = cwvTarget(value, source.site);
        if (!source.service.measureSpeed) return { status: 'unavailable' as const, cause: 'hosted_crux_key_required' };
        return source.service.measureSpeed(value.siteId, { vendor: 'crux', url: url.href, formFactor: factor, scope },
            { signal: context.signal });
    },
};
async function readSpeedPlacement(siteId: string, context: PluginAccountActionContext) {
    const { site, service, placement } = await readSiteAndPlacement(siteId, context, 'write');
    const location = placement?.placement;
    if (location?.kind === 'cloud') return { kind: 'cloud' as const, service, site };
    return { kind: 'machine' as const, machineId: location?.kind === 'machine' ? location.machineId : site.homeMachineId };
}

/** Home keeps a Cloud Site's crawls, so reading them needs no Machine. Other crawls stay on the Site's Machine. */
async function readPlacedCrawls<T>(input: { siteId: string }, localId: string, context: PluginAccountActionContext,
    readHome: (service: NonNullable<PluginAccountActionContext['services']['growthPlacement']>, site: Site) => Promise<T>) {
    return withPlacedCrawls(input.siteId, context, readHome, machineId =>
        context.services.actions.execute({ pluginId: SEO_PLUGIN_ID, localId }, input, { signal: context.signal, machineId }));
}

async function withPlacedCrawls<T, U>(siteId: string, context: PluginAccountActionContext,
    onHome: (service: NonNullable<PluginAccountActionContext['services']['growthPlacement']>, site: Site) => T | Promise<T>,
    onMachine: (machineId: string) => U | Promise<U>): Promise<T | U> {
    const { site, service, placement } = await readSiteAndPlacement(siteId, context);
    if (growthPlacementHasCloudHistory(placement)) return onHome(service, site);
    const location = placement?.placement;
    return onMachine(location?.kind === 'machine' ? location.machineId : site.homeMachineId);
}

type AuditExtension = Finding & { source: string };
type AuditExtensions = { extensions: AuditExtension[]; auditExtensionsAvailable?: true };
export type AuditResult = ((Omit<ReturnType<typeof auditCrawl>, 'findings'> & { findings: Finding[] })
    | { crawl: null; findings: [] }) & AuditExtensions & { sourceErrors: AuditSourceError[] };

export async function readAuditExtensions(site: Site, crawlId: string, context: PluginInvocationContext | PluginAccountActionContext,
    sourceErrors: AuditSourceError[], includeExtensions: boolean): Promise<AuditExtensions> {
    const { signal, services } = context;
    // Catalogue discovery in the baseline audit only governs whether the button is available.
    const catalogueErrors = includeExtensions ? sourceErrors : [];
    const fromSource = <T>(source: string, read: () => T | Promise<T>) => collectAuditSource(source, catalogueErrors, signal, read);
    const catalogSource = 'happier.seo/checks';
    const catalog = await fromSource(catalogSource, () =>
        services.targetedContributions.observeForSelf(accountPlugin.contributionPoints.checks, { onInvalidated() {} }));
    if (!catalog) return { extensions: [] };

    const extensions: AuditExtension[] = [];
    try {
        const current = await fromSource(catalogSource, () => catalog.readCurrent({ signal }));
        const entries = current?.contributions ?? [];
        if (entries.length === 0) return { extensions };
        if (!includeExtensions) return { extensions, auditExtensionsAvailable: true };
        const settled = await Promise.all(entries.map(async entry => {
            const source = entry.contributor.pluginId;
            const entryErrors: AuditSourceError[] = [];
            const result = await collectAuditSource(source, entryErrors, signal, () =>
                services.actions.executeAdmittedTargetedOperation(entry.operations.audit,
                    { siteId: site.id, baseUrl: site.baseUrl, crawlId }, { signal }));
            return { source, result, entryErrors };
        }));
        for (const { source, result, entryErrors } of settled) {
            sourceErrors.push(...entryErrors);
            if (result) extensions.push(...result.findings.map(finding => ({ ...finding, source })));
        }
        return { extensions, auditExtensionsAvailable: true };
    } finally {
        try { catalog.dispose(); } catch (error) {
            await fromSource(catalogSource, () => { throw error; });
        }
    }
}

const closed = { policy: 'closed' } as const;
const analytics = TELEMETRY_ANALYTICS_SCHEMAS_V1;
/** `siteName`: the Site's current name, shown when the person confirms the removal. */
const removeSiteInput = defineProtocolObject({ siteId: text, siteName: text.optional() }, { policy: 'closed' });
const collectorAnalyticsInput = defineProtocolObject({
    machineId: text,
    query: defineProtocolUnion([
        defineProtocolObject({ operation: defineProtocolLiteral('trend'), input: analytics.trend.input }, closed),
        defineProtocolObject({ operation: defineProtocolLiteral('referralChannels'), input: analytics.referralChannels.input }, closed),
        defineProtocolObject({ operation: defineProtocolLiteral('webVitals'), input: analytics.webVitals.input }, closed),
    ]),
}, closed);

const actions = {
    [ids.collectorAnalyticsRead]: { ...safe, surfaces: ['plugin'] as const, title: 'Read analytics from the collector',
        inputSchema: collectorAnalyticsInput, execution,
        run: ({ machineId, query }: ReturnType<typeof collectorAnalyticsInput.parse>, { services, signal }: PluginAccountActionContext) =>
            services.actions.execute(productAnalyticsCollectorActions[query.operation], query.input, {
                signal, machineId, machineAvailability: 'current',
            }) },
    [ids.redirectSuggestions]: { ...safe, surfaces: ['plugin'] as const, title: 'Find live redirect destinations',
        inputSchema: redirectSuggestionInput, resultSchema: redirectSuggestionResult, execution,
        async run(input: ReturnType<typeof redirectSuggestionInput.parse>, context: PluginAccountActionContext) {
            return redirectSuggestionResult.parse(await readPlacedCrawls(input, ids.redirectSuggestionsLocal, context,
                (service, site) => suggestCloudRedirects(input, site, service, context.signal)));
        } },
    [ids.indexNowReceipts]: { ...safe, title: { key: 'bundledPlugins.seo.text.readIndexnowSubmissionReceipts', fallback: 'Read IndexNow submission receipts' },
        inputSchema: indexNowReceiptsInput, cli: { path: ['seo', 'indexnow', 'receipts'] }, execution,
        run: (input: ReturnType<typeof indexNowReceiptsInput.parse>, context: PluginAccountActionContext) =>
            readPlacedCrawls(input, ids.indexNowReceiptsLocal, context,
                service => readCloudIndexNowReceipts(input, service, context.signal)) },
    [ids.indexNowSubmit]: { ...global, dangerLevel: 'externalSideEffect' as const, confirmationWhen: { op: 'eq' as const, path: 'siteId', value: null },
        title: { key: 'bundledPlugins.seo.text.submitPublicUrlsToIndexnow', fallback: 'Submit public URLs to IndexNow' },
        inputSchema: indexNowInput, cli: { path: ['seo', 'indexnow', 'submit'] }, execution: invokingUiExecution,
        confirmation: { title: { key: 'bundledPlugins.seo.text.submitPublicUrls', fallback: 'Submit public URLs' }, body: { key: 'bundledPlugins.seo.text.notifyIndexnowAboutTheSelectedUrlsOr', fallback: 'Notify IndexNow about the selected URLs or the public URLs changed by this deployment.' } },
        async run(input: ReturnType<typeof indexNowInput.parse>, context: PluginAccountActionContext) {
            const { value: site } = await readSite(input.siteId, context);
            if (!site.indexNowKey) return { status: 'disabled' as const };
            const { service, placement } = await readHistoryPlacement(site.id, context, 'write');
            const location = placement?.placement;
            if (location?.kind === 'cloud') return retryCloudIndexNow(input, site, service, context.signal);
            return context.services.actions.execute({ pluginId: SEO_PLUGIN_ID, localId: ids.indexNowSubmitLocal }, input, {
                signal: context.signal, machineId: location?.kind === 'machine' ? location.machineId : site.homeMachineId,
            });
        } },
    [ids.completedCrawlReading]: {
        ...safe, execution,
        title: { key: 'actionPresentation.titles.plugin_readCompletedSeoCrawlSeries', fallback: 'Read completed SEO crawl series' },
        inputSchema: seoCompletedCrawlReadingInput,
        resultSchema: WorkflowReadingV1ProtocolSchema,
        async run({ siteId, range }: ReturnType<typeof seoCompletedCrawlReadingInput.parse>, context: PluginAccountActionContext) {
            const crawls = await readPlacedCrawls({ siteId }, ids.crawlsListLocal, context,
                service => listCloudCrawls(service, siteId, context.signal));
            return projectSeoCompletedCrawlReading(siteId, range, crawls);
        },
    },
    [ids.crawlsList]: { ...safe, title: { key: 'bundledPlugins.seo.text.listSeoCrawls', fallback: 'List SEO crawls' }, inputSchema: siteInput, execution,
        run: (input: ReturnType<typeof siteInput.parse>, context: PluginAccountActionContext) =>
            readPlacedCrawls(input, ids.crawlsListLocal, context, service => listCloudCrawls(service, input.siteId, context.signal)),
        observeRead(input: ReturnType<typeof siteInput.parse>, invalidate: PluginActionReadInvalidation, context: PluginAccountActionContext) {
            // The Overview keeps its existing Account data watch for Cloud Sites.
            return withPlacedCrawls(input.siteId, context, async () => ({ dispose() {} }), machineId =>
                context.services.actions.observe({ pluginId: SEO_PLUGIN_ID, localId: ids.crawlsListLocal },
                    input, invalidate, { signal: context.signal, machineId }));
        } },
    [ids.crawlDiff]: { ...safe, title: { key: 'bundledPlugins.seo.text.compareSeoCrawls', fallback: 'Compare SEO crawls' }, inputSchema: crawlSelection, execution,
        run: (input: ReturnType<typeof crawlSelection.parse>, context: PluginAccountActionContext) =>
            readPlacedCrawls(input, ids.crawlDiffLocal, context,
                service => diffCloudCrawl(input.siteId, input.crawlId, service, context.signal, input.after)) },
    [ids.pagesList]: { ...safe, title: { key: 'bundledPlugins.seo.text.listCrawledPages', fallback: 'List crawled pages' }, inputSchema: pagesInput, execution,
        run: (input: ReturnType<typeof pagesInput.parse>, context: PluginAccountActionContext) =>
            readPlacedCrawls(input, ids.pagesListLocal, context, service => listCloudPages(input, service, context.signal)) },
    [ids.audit]: { ...safe, title: { key: 'bundledPlugins.seo.text.auditASite', fallback: 'Audit a site' }, inputSchema: gscAuditInput,
        execution,
        async run(value: ReturnType<typeof gscAuditInput.parse>, context: PluginAccountActionContext): Promise<AuditResult> {
            const { signal, services } = context;
            const { site, service, placement } = await readSiteAndPlacement(value.siteId, context);
            if (growthPlacementHasCloudHistory(placement)) {
                const snapshot = await readCloudAuditSnapshot(service, site.id, signal, value.crawlId);
                if (!snapshot) return { crawl: null, findings: [], extensions: [], sourceErrors: [] };
                const sourceErrors: AuditSourceError[] = [];
                const [extensions, pageKeywords, searchKeywords] = await Promise.all([
                    readAuditExtensions(site, snapshot.crawl.crawlId, context, sourceErrors, value.includeExtensions === true),
                    auditKeywordTargets(site, snapshot.pages, context),
                    collectAuditSource('gsc', sourceErrors, signal, () => readCloudCannibalization(site, service, context)),
                ]);
                const audit = auditCrawl(snapshot, site.checkPolicy);
                return { ...audit, findings: [...audit.findings, ...pageKeywords, ...(searchKeywords ?? [])], ...extensions, sourceErrors };
            }
            return services.actions.execute({ pluginId: SEO_PLUGIN_ID, localId: ids.auditLocal }, value, {
                signal, machineId: placement?.placement.kind === 'machine' ? placement.placement.machineId : site.homeMachineId,
            }) as Promise<AuditResult>;
        } },
    [ids.keywordsList]: { ...safe, readsAccountContent: withoutSite, title: { key: 'bundledPlugins.seo.text.listReusableKeywords', fallback: 'List reusable keywords' }, inputSchema: listKeywordsInput,
        execution: invokingUiExecution,
        tool: { name: 'seo_keywords_list' }, cli: { path: ['seo', 'keywords', 'list'] },
        async run(input: ReturnType<typeof listKeywordsInput.parse>, context: PluginAccountActionContext) {
            if (!input.siteId || !input.includeTracking) return listKeywords(input, context);
            const { value: site } = await readSite(input.siteId, context);
            const items = await readAttachedKeywordLists(site, context);
            return { items, nextCursor: null, tracking: await readPlacedSiteKeywordTracking(
                site, items.flatMap(list => list.terms.map(term => term.keyword)), context,
            ) };
        } },
    [ids.keywordsSave]: { ...global, dangerLevel: 'writesRemote' as const, changesAccount: true, title: { key: 'bundledPlugins.seo.text.saveAKeywordList', fallback: 'Save a keyword list' }, inputSchema: saveKeywordsInput,
        execution: invokingUiExecution,
        tool: { name: 'seo_keywords_save' }, cli: { path: ['seo', 'keywords', 'save'] },
        confirmationWhen: { presentUserUi: false },
        confirmation: { title: { key: 'bundledPlugins.seo.text.saveKeywordList', fallback: 'Save keyword list' }, body: { key: 'bundledPlugins.seo.text.saveReusableKeywordsAndAnySelectedSite', fallback: 'Save reusable keywords and any selected site mappings to your Account.' },
            inputFields: [
                { path: 'name', title: { key: 'plugins.seo.ui.listName', fallback: 'List name' } },
                { path: 'terms.[].keyword', title: { key: 'plugins.seo.ui.keywords', fallback: 'Keywords' } },
            ] }, run: saveKeywords },
    [ids.sitesList]: { ...safe, readsAccountContent: withoutSite, title: { key: 'bundledPlugins.seo.text.listSeoSites', fallback: 'List SEO sites' }, inputSchema: listSitesInput,
        execution: invokingUiExecution,
        run: listSites },
    [ids.siteMove]: { ...global, title: { key: 'bundledPlugins.seo.text.moveAnSeoSite', fallback: 'Move an SEO site' }, dangerLevel: 'writesRemote' as const, changesAccount: true,
        execution,
        confirmationWhen: { presentUserUi: { op: 'not' as const, predicate: { op: 'eq' as const, path: 'destination', value: null } } },
        confirmation: {
            title: { key: 'bundledPlugins.seo.text.moveToHappierCloud', fallback: 'Move to Happier Cloud' },
            body: { key: 'bundledPlugins.seo.text.transferRetainedCrawlAndSearchConsoleHistory', fallback: 'Transfer retained crawl and Search Console history and update the daily schedule. When moving to Happier Cloud, its workers can read this history and the site inputs they use, including the public IndexNow key.' },
            confirmLabel: { key: 'bundledPlugins.seo.text.moveToHappierCloud', fallback: 'Move to Happier Cloud' },
            variant: {
                when: { op: 'eq' as const, path: 'destination.kind', value: 'machine' },
                title: { key: 'bundledPlugins.seo.text.moveToComputer', fallback: 'Move to computer' },
                body: { key: 'bundledPlugins.seo.text.transferSeoHistoryToComputer', fallback: 'Transfer retained crawl and Search Console history to your computer and update the daily schedule.' },
                confirmLabel: { key: 'bundledPlugins.seo.text.moveToComputer', fallback: 'Move to computer' },
            },
        },
        cli: { path: ['seo', 'site', 'move'] }, tool: { name: 'seo_site_move' },
        inputSchema: moveSiteInput, run: moveSite },
    [ids.sitePlacement]: { ...safe, title: { key: 'bundledPlugins.seo.text.readSeoSitePlacement', fallback: 'Read SEO site placement' }, inputSchema: siteInput,
        execution,
        run: readSitePlacement },
    [ids.siteRemove]: { ...global, title: { key: 'bundledPlugins.seo.text.removeAnSeoSite', fallback: 'Remove an SEO site' }, dangerLevel: 'destructive' as const, changesAccount: true, irreversible: true as const,
        execution,
        confirmation: { title: { key: 'bundledPlugins.seo.text.removeSeoSite', fallback: 'Remove SEO site' }, body: { key: 'bundledPlugins.seo.text.removeThisSiteAndDeleteItsCrawl', fallback: 'Remove this site and delete its crawl and Search Console history.' },
            confirmLabel: { key: 'plugins.seo.ui.removeSite', fallback: 'Remove site' },
            inputFields: [{ path: 'siteName', title: { key: 'plugins.seo.ui.site', fallback: 'Site' } }] },
        inputSchema: removeSiteInput, run: async ({ siteId, siteName }: ReturnType<typeof removeSiteInput.parse>, context: Parameters<typeof removeSite>[1]) => {
            // The name the person confirmed must be this Site's own.
            if (siteName !== undefined && (await readSite(siteId, context)).value.displayName !== siteName) throw new PluginError({ code: 'invalid_input' });
            return removeSite(siteId, context);
        } },
    [ids.gscReport]: { ...safe, title: { key: 'bundledPlugins.seo.text.readSearchConsoleReport', fallback: 'Read Search Console report' }, inputSchema: gscReportInput,
        execution,
        hostAccess: [GSC_PURPOSE, gscNetwork], connectedAccountPurposeBindings: gscBindings,
        run: reportPlacedSearch },
    [ids.searchReport]: { ...safe, title: { key: 'bundledPlugins.seo.text.readSearchPerformance', fallback: 'Read search performance' }, inputSchema: searchReportInput,
        execution, resultSchema: searchReportResult, run: reportPlacedSearchPerformance },
    [ids.cwvRead]: { ...safe, title: { key: 'bundledPlugins.seo.text.readCoreWebVitals', fallback: 'Read Core Web Vitals' }, inputSchema: cwvInput, execution, run: readPlacedCwv },
    [ids.cwvSync]: { ...cwvSyncAction, cli: { path: ['seo', 'cwv', 'sync'] } },
    [ids.cwvCruxSync]: cwvSyncAction,
    [ids.cwvLabRun]: { ...global, title: { key: 'bundledPlugins.seo.text.measureLabPerformance', fallback: 'Measure lab performance' }, inputSchema: labInput, execution: invokingUiExecution,
        dangerLevel: 'externalSideEffect' as const, confirmationWhen: { op: 'eq' as const, path: 'siteId', value: null },
        confirmation: { title: { key: 'bundledPlugins.seo.text.measureLabPerformance', fallback: 'Measure lab performance' }, body: { key: 'bundledPlugins.seo.text.loadThePublicPageUsingLocalChrome', fallback: 'Load the public page using local Chrome or PageSpeed Insights.' } },
        async run(value: ReturnType<typeof labInput.parse>, context: PluginAccountActionContext) {
            const source = await readSpeedPlacement(value.siteId, context);
            if (source.kind === 'machine') return context.services.actions.execute({ pluginId: SEO_PLUGIN_ID, localId: ids.cwvLabRunLocal },
                value, { signal: context.signal, machineId: source.machineId });
            if (value.runner === 'local') throw new PluginError({ code: 'seo_history_machine_unavailable' });
            const { url, factor } = cwvTarget(value, source.site);
            if (!source.service.measureSpeed) return { status: 'unavailable' as const, cause: 'hosted_psi_setup_required' };
            const result = await source.service.measureSpeed(value.siteId, { vendor: 'psi', url: url.href,
                formFactor: factor, environmentId: source.site.environmentId,
                ...(value.deployId !== undefined ? { deployId: value.deployId } : {}),
                ...(value.commitSha !== undefined ? { commitSha: value.commitSha } : {}) },
            { signal: context.signal });
            if (result.status !== 'measured') return result;
            const { diff, ...run } = readCloudLabSample(result.sample, value.siteId);
            return { status: 'measured' as const, run, diff };
        },
    },
};

export const accountStorageAccess = {
    id: 'sites-storage', capability: 'storage.account', reason: 'Keep site settings with their Account.', scope: { enabled: true },
} as const;

export const gscNetworkAccess = {
    id: gscNetwork, capability: 'network', reason: 'Read Search Console and exchange its service account assertion when that connection mode is used.',
    scope: { targets: [GSC_API_ORIGIN, GSC_INSPECT_ORIGIN, GSC_TOKEN_ORIGIN].map(origin => ({ kind: 'fixedOrigin' as const, origin })), methods: ['POST'] },
} as const;

export const gscConnectedAccountAccess = {
    id: GSC_PURPOSE, capability: 'connectedAccounts', reason: 'Use the selected Search Console account.',
    scope: { serviceRefs: [GSC_SERVICE], operations: ['use'], materializationKinds: ['httpHeaders'] },
} as const;

const crawlsListAction = { pluginId: SEO_PLUGIN_ID, localId: ids.crawlsList };
const placedHistoryResource: PluginDynamicResourceRuntime = {
    async read({ context, signal, readAction }) {
        if (context.kind !== 'surface') throw new PluginError({ code: 'plugin_resource_demand_unavailable' });
        const input = siteInput.parse(context.launchInput);
        const outcome = await readAction(crawlsListAction, input, { signal });
        if (!outcome.ok) throw new PluginError({ code: outcome.errorCode, message: outcome.error, failureCause: outcome.failureCause });
        return JSON.stringify(outcome.result);
    },
    observe(invalidate, { context, signal, observeAction }) {
        if (context.kind !== 'surface') throw new PluginError({ code: 'plugin_resource_demand_unavailable' });
        return observeAction(crawlsListAction, siteInput.parse(context.launchInput), invalidate, { signal });
    },
};

export const accountDefinition = {
    id: SEO_PLUGIN_ID, version: '0.0.0', displayName: { key: 'bundledPlugins.seo.name', fallback: 'SEO & Growth' },
    description: { key: 'bundledPlugins.seo.description', fallback: 'Crawl sites, audit technical SEO and measure Search Console performance.' },
    entrypoints: { daemon: './.happier-plugin-build/daemon.js' },
    activation: { events: [] },
    accountCollections: { sites, 'keyword-lists': keywordLists },
    hostAccess: { required: [accountStorageAccess, gscNetworkAccess, gscConnectedAccountAccess], optional: [] },
    contributionPoints: { checks: seoChecksProtocol.point() },
    actions,
    resources: { [SEO_SITES_RESOURCE_ID]: {
        source: 'dynamic', kind: 'config', contentType: 'application/json', scope: 'global',
        execution, hostAccess: [accountStorageAccess.id], runtime: sitesResource,
    }, [SEO_PLACED_HISTORY_RESOURCE_ID]: {
        source: 'dynamic', kind: 'config', contentType: 'application/json', scope: 'surface',
        execution, runtime: placedHistoryResource,
    } } as const,
};

export const accountPlugin = definePlugin(accountDefinition);
