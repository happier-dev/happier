import { definePlugin, PluginError, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { defineProtocolObject } from '@happier-dev/plugin-sdk/protocol';
import { seoDatabase, openSeoDatabase } from './database.js';
import { PRODUCT_CONTEXT_PATH, SEO_ACTION_IDS as ids, SEO_PLUGIN_ID } from './seoActionIds.js';
import { listSites, listSitesInput, readSite, removeMachineSite, removeSite, saveSite, saveSiteInput, siteInput, sites, text } from './sites.js';
import { auditCrawl, collectAuditSource, type AuditSourceError } from './audit.js';
import { redirectSuggestionResult, seoChecksProtocol, type Finding, type KeywordMetric } from './checks.js';
import { crawlInput, crawlSelection, diffCrawl, listCrawls, listPages, pagesInput, readAuditSnapshot, redirectSuggestionInput, runCrawl, suggestRedirects, CRITICAL_NOTIFICATION } from './history.js';
import { auditSearch, gscAuditInput, gscInspectInput, gscReportInput, gscSyncInput, inspectUrl, reportPlacedSearch, reportSearch, retainedCannibalization, syncSearch } from './gsc.js';
import { GSC_API_ORIGIN, GSC_INSPECT_ORIGIN, GSC_PURPOSE, GSC_SERVICE, GSC_TOKEN_ORIGIN, gscAccount } from './gscAccount.js';
import { BING_ORIGIN, BING_PURPOSE, BING_SERVICE, bingAccount } from './bing.js';
import { reportSearchPerformance, searchPerformanceProtocol, searchReportInput, searchReportResult, searchSyncInput, syncBing } from './searchPerformance.js';
import { CRUX_ORIGIN, PSI_ORIGIN, cwvInput, labInput, readCwv, runLab, syncCrux } from './cwv.js';
import { INDEXNOW_ORIGIN, indexNowInput, indexNowReceiptsInput, readIndexNowReceipts, submitIndexNow } from './indexNow.js';
import { auditKeywordTargets, keywordLists, listKeywords, listKeywordsInput, removeKeywords, removeKeywordsInput, saveKeywords, saveKeywordsInput } from './keywords.js';
import { learnDeployImpact } from './deployLearning.js';
import { composeSeoProjectContext } from './projectContext.js';
import { CRAWL_AFTER_DEPLOY, SEO_DEPLOY_IMPACT_LEARNING, crawlAfterDeploy, deployImpactLearning } from './workflow.js';
import { beginHistoryImport, exportHistory, finishHistoryImport, historyExportInput, historyImportInput,
    historyLocalInput, importHistory, moveSite, moveSiteInput, readSitePlacement } from './siteMove.js';

const surfaces = ['ui', 'agent', 'mcp', 'cli', 'plugin'] as const;
const global = { surfaces, scopes: ['global'] as const, placementBindings: [] };
const safe = { ...global, dangerLevel: 'safe' as const, readOnly: true };
// Site IDs are required strings, so unattended work proceeds unless a saved Ask policy applies.
const writesLocal = { ...global, dangerLevel: 'writesLocal' as const, confirmationWhen: { op: 'eq' as const, path: 'siteId', value: null } };
const gscBindings = [{ path: 'connectedAccount', purpose: GSC_PURPOSE }];
const gscNetwork = 'gsc-api';
const SEO_RESOURCE_ID = 'history';
const listeners = new Map<string, Set<() => void>>();

function publish(siteId: string) {
    for (const invalidate of listeners.get(siteId) ?? []) invalidate();
}
async function history(siteId: string, context: PluginInvocationContext) {
    const { value: site } = await readSite(siteId, context, true);
    return { db: await openSeoDatabase(context), site };
}
function unavailableResource(): never {
    throw new PluginError({ code: 'plugin_resource_producer_placement_unavailable' });
}
type AuditExtension = Finding & { source: string };
export type AuditResult = ((ReturnType<typeof auditCrawl> & { extensions: AuditExtension[] })
    | { crawl: null; findings: []; extensions: [] }) & { sourceErrors: AuditSourceError[] };
const keywordMetricInput = defineProtocolObject({ keyword: text }, { policy: 'closed' });
const cwvSyncAction = { ...writesLocal, title: 'Sync Core Web Vitals field history', inputSchema: cwvInput,
    confirmation: { title: 'Sync field history', body: 'Read weekly field data and retain it on this machine.' },
    hostAccess: ['crux-api'], run: (input: ReturnType<typeof cwvInput.parse>, context: PluginInvocationContext) => syncCrux(input, context, publish) };

const actions = {
    [ids.searchSync]: { ...writesLocal, title: 'Sync search performance', inputSchema: searchSyncInput,
        confirmation: { title: 'Sync Bing Webmaster', body: 'Read site performance and update local search history.' },
        hostAccess: [BING_PURPOSE, 'bing-api'],
        connectedAccountPurposeBindings: [{ path: 'bingAccount', purpose: BING_PURPOSE }],
        run: (input: ReturnType<typeof searchSyncInput.parse>, context: PluginInvocationContext) => syncBing(input, context, publish) },
    [ids.searchReport]: { ...safe, title: 'Read search performance', inputSchema: searchReportInput,
        resultSchema: searchReportResult, run: reportSearchPerformance },
    [ids.gscInspect]: { ...safe, title: 'Inspect a URL in Search Console', inputSchema: gscInspectInput,
        hostAccess: [GSC_PURPOSE, gscNetwork], connectedAccountPurposeBindings: gscBindings, run: inspectUrl },
    [ids.cwvRead]: { ...safe, title: 'Read Core Web Vitals', inputSchema: cwvInput, run: readCwv },
    [ids.cwvSync]: { ...cwvSyncAction, cli: { path: ['seo', 'cwv', 'sync'] } },
    [ids.cwvCruxSync]: cwvSyncAction,
    [ids.cwvLabRun]: { ...global, dangerLevel: 'externalSideEffect' as const, title: 'Measure lab performance', inputSchema: labInput,
        confirmation: { title: 'Measure lab performance', body: 'Load the public page using local Chrome or PageSpeed Insights.' },
        hostAccess: ['psi-api'], run: (input: ReturnType<typeof labInput.parse>, context: PluginInvocationContext) => runLab(input, context, publish) },
    [ids.redirectSuggestions]: { ...safe, surfaces: ['plugin'] as const, title: 'Find live redirect destinations',
        inputSchema: redirectSuggestionInput, resultSchema: redirectSuggestionResult, run: suggestRedirects },
    [ids.indexNowSubmit]: { ...global, surfaces: ['ui', 'agent', 'mcp', 'cli'] as const, dangerLevel: 'externalSideEffect' as const,
        title: 'Submit public URLs to IndexNow', inputSchema: indexNowInput, cli: { path: ['seo', 'indexnow', 'submit'] },
        confirmation: { title: 'Submit public URLs', body: 'Notify IndexNow about the selected URLs or the public URLs changed by this deployment.' },
        hostAccess: ['indexnow-api'], run: submitIndexNow },
    [ids.indexNowReceipts]: { ...safe, title: 'Read IndexNow submission receipts', inputSchema: indexNowReceiptsInput,
        cli: { path: ['seo', 'indexnow', 'receipts'] }, run: readIndexNowReceipts },
    [ids.deployLearning]: { ...global, dangerLevel: 'writesRemote' as const, title: 'Write deploy impact takeaways', inputSchema: siteInput,
        confirmation: { title: 'Save deploy takeaways', body: 'Create an editable Markdown Artifact in your Account.' }, run: learnDeployImpact },
    [ids.keywordsList]: { ...safe, title: 'List reusable keywords', inputSchema: listKeywordsInput,
        execution: { target: 'account' as const, account: { artifactId: 'account-runtime', exportName: 'activateAccount' } },
        tool: { name: 'seo_keywords_list' }, cli: { path: ['seo', 'keywords', 'list'] }, run: listKeywords },
    [ids.keywordsSave]: { ...global, dangerLevel: 'writesRemote' as const, title: 'Save a keyword list', inputSchema: saveKeywordsInput,
        tool: { name: 'seo_keywords_save' }, cli: { path: ['seo', 'keywords', 'save'] },
        confirmation: { title: 'Save keyword list', body: 'Save reusable keywords and any selected site mappings to your Account.' }, run: saveKeywords },
    [ids.keywordsRemove]: { ...global, dangerLevel: 'destructive' as const, title: 'Remove a keyword list', inputSchema: removeKeywordsInput,
        tool: { name: 'seo_keywords_remove' }, cli: { path: ['seo', 'keywords', 'remove'] },
        confirmation: { title: 'Remove keyword list', body: 'Remove this list from your Account.' }, run: removeKeywords },
    [ids.sitesList]: { ...safe, title: 'List SEO sites', inputSchema: listSitesInput,
        execution: { target: 'account' as const, account: { artifactId: 'account-runtime', exportName: 'activateAccount' } },
        run: listSites },
    [ids.siteSave]: { ...global, title: 'Save an SEO site', dangerLevel: 'writesRemote' as const, confirmationWhen: { presentUserUi: false as const },
        confirmation: { title: 'Save SEO site', body: 'Save this site configuration to your Happier Account.' },
        inputSchema: saveSiteInput, run: (value: ReturnType<typeof saveSiteInput.parse>, context: PluginInvocationContext) => saveSite(value, context) },
    [ids.siteMove]: { ...global, title: 'Move an SEO site', dangerLevel: 'writesRemote' as const,
        execution: { target: 'account' as const, account: { artifactId: 'account-runtime', exportName: 'activateAccount' } },
        confirmation: { title: 'Move SEO site', body: 'Transfer retained crawl and Search Console history and update the daily schedule. When moving to Happier Cloud, its workers can read this history.' },
        cli: { path: ['seo', 'site', 'move'] }, tool: { name: 'seo_site_move' },
        inputSchema: moveSiteInput, run: moveSite },
    [ids.sitePlacement]: { ...safe, title: 'Read SEO site placement', inputSchema: siteInput,
        execution: { target: 'account' as const, account: { artifactId: 'account-runtime', exportName: 'activateAccount' } },
        run: readSitePlacement },
    [ids.historyExport]: { ...safe, surfaces: ['plugin'] as const, title: 'Export local SEO history page',
        inputSchema: historyExportInput, run: exportHistory },
    [ids.historyImportBegin]: { ...writesLocal, surfaces: ['plugin'] as const, title: 'Begin local SEO history import',
        inputSchema: historyLocalInput, run: beginHistoryImport },
    [ids.historyImport]: { ...writesLocal, surfaces: ['plugin'] as const, title: 'Import local SEO history page',
        inputSchema: historyImportInput, run: importHistory },
    [ids.historyImportFinish]: { ...writesLocal, surfaces: ['plugin'] as const, title: 'Finish local SEO history import',
        inputSchema: historyLocalInput, run: finishHistoryImport },
    [ids.siteRemove]: { ...global, title: 'Remove an SEO site', dangerLevel: 'destructive' as const, irreversible: true as const,
        execution: { target: 'account' as const, account: { artifactId: 'account-runtime', exportName: 'activateAccount' } },
        confirmation: { title: 'Remove SEO site', body: 'Remove this site and delete its crawl and Search Console history.' },
        inputSchema: siteInput, run: ({ siteId }: ReturnType<typeof siteInput.parse>, context: Parameters<typeof removeSite>[1]) => removeSite(siteId, context) },
    [ids.siteRemoveLocal]: { ...global, surfaces: ['plugin'] as const, title: 'Remove the site from its history Machine',
        dangerLevel: 'writesLocal' as const, inputSchema: siteInput,
        run: ({ siteId }: ReturnType<typeof siteInput.parse>, context: PluginInvocationContext) => removeMachineSite(siteId, context) },
    [ids.siteContext]: { ...safe, title: 'Find site product context', inputSchema: siteInput,
        async run({ siteId }: ReturnType<typeof siteInput.parse>, context: PluginInvocationContext) {
            const { value: site } = await readSite(siteId, context, true);
            if (!site.workspaceTarget) return { context: null };
            const files = await context.services.actions.execute('daemon.filesystem.listFiles', {
                rootPath: site.workspaceTarget.directory, query: PRODUCT_CONTEXT_PATH, includeHidden: true,
            }, { signal: context.signal });
            if (!('ok' in files) || !files.ok) throw new PluginError({ code: 'code' in files ? String(files.code) :
                'errorCode' in files ? files.errorCode : 'seo_context_unavailable' });
            return { context: files.paths.some(path => path.replaceAll('\\', '/') === PRODUCT_CONTEXT_PATH)
                ? { path: PRODUCT_CONTEXT_PATH, where: site.workspaceTarget.directory }
                : null };
        } },
    [ids.crawlRun]: { ...writesLocal, title: 'Crawl a site', inputSchema: crawlInput,
        confirmation: { title: 'Crawl site', body: 'Read the site and record a new crawl on the home machine.' },
        operation: { version: 1 as const, visibility: 'activity' as const, progress: 'reported' as const, presentation: { onStart: 'current' as const } },
        run: (value: ReturnType<typeof crawlInput.parse>, context: PluginInvocationContext) => runCrawl(value, context, publish) },
    [ids.crawlsList]: { ...safe, title: 'List SEO crawls', inputSchema: siteInput,
        async run({ siteId }: ReturnType<typeof siteInput.parse>, context: PluginInvocationContext) {
            const { db, site } = await history(siteId, context);
            return listCrawls(site, db, context.signal);
        } },
    [ids.crawlDiff]: { ...safe, title: 'Compare SEO crawls', inputSchema: crawlSelection,
        async run({ siteId, crawlId, after }: ReturnType<typeof crawlSelection.parse>, context: PluginInvocationContext) {
            const { db } = await history(siteId, context);
            return diffCrawl(siteId, crawlId, db, context.signal, after);
        } },
    [ids.audit]: { ...safe, title: 'Audit a site', inputSchema: gscAuditInput,
        hostAccess: [GSC_PURPOSE, gscNetwork], connectedAccountPurposeBindings: gscBindings,
        async run(value: ReturnType<typeof gscAuditInput.parse>, context: PluginInvocationContext): Promise<AuditResult> {
            const { siteId } = value;
            const { db, site } = await history(siteId, context);
            const snapshot = await readAuditSnapshot(siteId, db, context.signal);
            if (!snapshot) return { crawl: null, findings: [], extensions: [], sourceErrors: [] };
            const audit = auditCrawl(snapshot);
            const { signal, services } = context;
            const searchErrors: AuditSourceError[] = [];
            const search = value.connectedAccount
                ? collectAuditSource('gsc', searchErrors, signal, () => auditSearch(value, context, db, site))
                : collectAuditSource('gsc', searchErrors, signal, () => retainedCannibalization(site, db, context));
            const sourceErrors: AuditSourceError[] = [];
            const fromSource = <T>(source: string, read: () => T | Promise<T>) => collectAuditSource(source, sourceErrors, signal, read);
            const readExtensions = async (): Promise<AuditExtension[]> => {
                const extensions: AuditExtension[] = [];
                if (services.availability('targetedContributions').status !== 'available') return extensions;
                const catalogSource = 'happier.seo/checks';
                const catalog = await fromSource(catalogSource, () =>
                    services.targetedContributions.observeForSelf(plugin.contributionPoints.checks, { onInvalidated() {} }));
                if (catalog) {
                    try {
                        const current = await fromSource(catalogSource, () => catalog.readCurrent({ signal }));
                        for (const entry of current?.contributions ?? []) {
                            const source = entry.contributor.pluginId;
                            const result = await fromSource(source, () => services.actions.executeAdmittedTargetedOperation(entry.operations.audit,
                                { siteId, baseUrl: site.baseUrl, crawlId: snapshot.crawl.crawlId }, { signal }));
                            if (result) extensions.push(...result.findings.map(finding => ({ ...finding, source })));
                        }
                    } finally {
                        try { catalog.dispose(); } catch (error) {
                            await fromSource(catalogSource, () => { throw error; });
                        }
                    }
                }
                return extensions;
            };
            const [searchFindings, extensions, pageKeywords] = await Promise.all([search, value.includeExtensions ? readExtensions() : [],
                site.keywordAttachments?.length ? auditKeywordTargets(site.id, snapshot.pages, context) : []]);
            return { ...audit, findings: [...audit.findings, ...pageKeywords, ...(searchFindings ?? [])], extensions,
                sourceErrors: [...searchErrors, ...sourceErrors] };
        } },
    [ids.pagesList]: { ...safe, title: 'List crawled pages', inputSchema: pagesInput,
        async run(value: ReturnType<typeof pagesInput.parse>, context: PluginInvocationContext) {
            const { db } = await history(value.siteId, context);
            return listPages(value, db, context.signal);
        } },
    [ids.gscSync]: { ...writesLocal, title: 'Sync Search Console', inputSchema: gscSyncInput,
        confirmation: { title: 'Sync Search Console', body: "Read Search Console data and update the site's local history." },
        hostAccess: [GSC_PURPOSE, gscNetwork], connectedAccountPurposeBindings: gscBindings,
        run: (value: ReturnType<typeof gscSyncInput.parse>, context: PluginInvocationContext) => syncSearch(value, context, publish) },
    [ids.gscReport]: { ...safe, title: 'Read Search Console report', inputSchema: gscReportInput,
        execution: { target: 'account' as const, account: { artifactId: 'account-runtime', exportName: 'activateAccount' } },
        hostAccess: [GSC_PURPOSE, gscNetwork], connectedAccountPurposeBindings: gscBindings,
        run: reportPlacedSearch },
    [ids.gscReportLocal]: { ...safe, surfaces: ['plugin'] as const, title: 'Read local Search Console report', inputSchema: gscReportInput,
        hostAccess: [GSC_PURPOSE, gscNetwork], connectedAccountPurposeBindings: gscBindings,
        async run(value: ReturnType<typeof gscReportInput.parse>, context: PluginInvocationContext) {
            const { db, site } = await history(value.siteId, context);
            return reportSearch(value, context, db, site);
        } },
    [ids.keywordMetric]: { ...safe, title: 'Look up keyword volume and difficulty', inputSchema: keywordMetricInput,
        async run(value: ReturnType<typeof keywordMetricInput.parse>, { services, signal }: PluginInvocationContext): Promise<{ metric: KeywordMetric | null }> {
            if (services.availability('targetedContributions').status !== 'available') return { metric: null };
            const catalog = await services.targetedContributions.observeForSelf(plugin.contributionPoints.checks, { onInvalidated() {} });
            try {
                const { contributions } = await catalog.readCurrent({ signal });
                for (const { operations } of contributions) {
                    if (!operations.keywordMetric) continue;
                    const result = await services.actions.executeAdmittedTargetedOperation(operations.keywordMetric, value, { signal });
                    if (result.metric) return result;
                }
                return { metric: null };
            } finally {
                catalog.dispose();
            }
        } },
};

export const plugin = definePlugin({
    id: SEO_PLUGIN_ID, version: '0.0.0', displayName: 'SEO & Growth',
    description: 'Crawl sites, audit technical SEO and measure Search Console performance.',
    entrypoints: { daemon: './.happier-plugin-build/daemon.js' },
    activation: { events: [] },
    accountCollections: { sites, 'keyword-lists': keywordLists },
    daemonDatabases: { seo: seoDatabase },
    connectedAccountDescriptors: { [GSC_SERVICE]: gscAccount, [BING_SERVICE]: bingAccount },
    hostAccess: { required: [{
        id: 'sites-storage', capability: 'storage.account', reason: 'Keep site settings with their Account.', scope: { enabled: true },
    }, {
        id: 'session-project', capability: 'sessions', reason: 'Read the Project of the current coding Session.',
        scope: { access: ['read'] },
    }, {
        id: gscNetwork, capability: 'network', reason: 'Read Search Console and exchange its service account assertion when that connection mode is used.',
        scope: { targets: [GSC_API_ORIGIN, GSC_INSPECT_ORIGIN, GSC_TOKEN_ORIGIN].map(origin => ({ kind: 'fixedOrigin' as const, origin })), methods: ['POST'] },
    }, ...([['crux-api', CRUX_ORIGIN, 'POST'], ['psi-api', PSI_ORIGIN, 'GET'], ['bing-api', BING_ORIGIN, 'GET'], ['indexnow-api', INDEXNOW_ORIGIN, 'POST']] as const)
        .map(([id, origin, method]) => ({ id, capability: 'network' as const, reason: 'Read performance data or publish opted-in URL changes.',
            scope: { targets: [{ kind: 'fixedOrigin' as const, origin }], methods: [method] } })),
    ], optional: [{
        id: GSC_PURPOSE, capability: 'connectedAccounts', reason: 'Use the selected Search Console account.',
        scope: { serviceRefs: [GSC_SERVICE], operations: ['use'], materializationKinds: ['httpHeaders'] },
    }, {
        id: BING_PURPOSE, capability: 'connectedAccounts', reason: 'Read the selected Bing Webmaster property.',
        scope: { serviceRefs: [BING_SERVICE], operations: ['use'], materializationKinds: ['httpHeaders'] },
    }] },
    actions,
    hooks: {
        'seo-project-context': { declaration: { on: 'agent.composition.resolve', priority: 50 }, handler: composeSeoProjectContext },
    },
    contributionPoints: { checks: seoChecksProtocol.point(), 'search-performance': searchPerformanceProtocol.point() },
    workflows: { [CRAWL_AFTER_DEPLOY]: crawlAfterDeploy, [SEO_DEPLOY_IMPACT_LEARNING]: deployImpactLearning },
    ui: {
        views: [{
            id: 'growth', container: 'appPage', target: { kind: 'app' },
            title: { key: 'plugins.seo.growth.title', fallback: 'Growth' }, icon: 'chart',
            placement: { kind: 'rail' }, renderer: 'seo-site-page', column: { renderer: 'seo-growth-column' },
        }],
        renderers: [
            { id: 'seo-site-page', kind: 'reactNative', artifact: 'seo-site-page-native', requiredHostMethods: ['executeAction', 'openNewSession'] },
            { id: 'seo-growth-column', kind: 'reactNative', artifact: 'seo-growth-column-native', requiredHostMethods: ['executeAction', 'openSurface'] },
        ],
    },
    notifications: { [CRITICAL_NOTIFICATION]: { kind: 'plugin', title: 'Critical search regressions', eventIds: [] } },
    skills: {
        'seo-growth': { directory: 'skills/seo-growth' },
        'seo-regressions': { directory: 'skills/seo-regressions' },
        'product-marketing': { directory: 'skills/product-marketing' },
    },
    registrySources: {
        'marketing-playbooks': { title: 'Marketing playbooks', format: 'git', kinds: ['skill'], url: 'https://github.com/coreyhaines31/marketingskills', path: 'skills' },
        'site-audit-playbooks': { title: 'Site audit playbooks', format: 'git', kinds: ['skill'], url: 'https://github.com/AgriciDaniel/claude-seo', path: 'skills' },
        'search-playbooks': { title: 'Search playbooks', format: 'git', kinds: ['skill'], url: 'https://github.com/iannuttall/seo', path: 'skills' },
    },
    resources: { [SEO_RESOURCE_ID]: {
        source: 'dynamic', kind: 'config', contentType: 'application/json', scope: 'surface', execution: { target: 'daemon' },
        runtime: {
            read: unavailableResource,
            observe: unavailableResource,
            createProducer(context) {
                if (context.context.kind !== 'surface') throw new PluginError({ code: 'plugin_resource_demand_unavailable' });
                const demand = siteInput.parse(context.context.launchInput);
                return {
                    async read(invocation) {
                        const outcome = await context.readAction({ pluginId: SEO_PLUGIN_ID, localId: ids.crawlsList }, demand, { signal: invocation.signal });
                        if (!outcome.ok) throw new PluginError({ code: outcome.errorCode, message: outcome.error, failureCause: outcome.failureCause });
                        return JSON.stringify(outcome.result);
                    },
                    observe(invalidate) {
                        let set = listeners.get(demand.siteId);
                        if (!set) { set = new Set(); listeners.set(demand.siteId, set); }
                        set.add(invalidate);
                        return { dispose() {
                            set.delete(invalidate);
                            if (set.size === 0) listeners.delete(demand.siteId);
                        } };
                    },
                    dispose() {},
                };
            },
        },
    } },
});

export const PLUGIN_MANIFEST = plugin.manifest;
export const activate = plugin.activate;
export const activateAccount = (api: Parameters<typeof plugin.activateAccount>[0]) => plugin.activateAccount(api,
    { artifactId: 'account-runtime', exportName: 'activateAccount' });
export const { daemonDatabases, collectionMigrations } = plugin;
