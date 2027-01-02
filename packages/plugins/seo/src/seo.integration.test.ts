import { AsyncLocalStorage } from 'node:async_hooks';
import { crawlSite as crawlHosted, projectHostedBingObservation } from './hosted.js';
import { measureHostedSpeed } from './hostedSpeed.js';
import type { LookupAddress, LookupAllOptions } from 'node:dns';
import dns from 'node:dns/promises';
import http, { createServer, type ClientRequest, type IncomingMessage, type RequestOptions } from 'node:http';
import https from 'node:https';
import { Socket } from 'node:net';
import { stat, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { Writable } from 'node:stream';
import type { ExecService, PluginProcessResult } from '@happier-dev/plugin-sdk/exec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createInMemoryAccountCollection } from '@happier-dev/plugin-sdk/collections';
import { createPluginTestkit, createTestResourceInvocationContext, type PluginTestServicesFixture } from '@happier-dev/plugin-sdk/testing';
import type { HttpService } from '@happier-dev/plugin-sdk/http';
import { bindSeoCompletedCrawlReadingV1, dataForSeoAccountRef, dataForSeoBrokenBacklinksRef } from '@happier-dev/seo-protocol/v1';
import { PluginError, type JsonValue, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import type { PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import { DEPLOYMENT_RECEIPT_EVENT_REFS_V1 } from '@happier-dev/plugin-sdk/events';
import { PLUGIN_DAEMON_DATABASE_DEFAULT_LIMITS_V1 as limits, type DaemonDatabase,
    type DaemonDatabaseOperationOptions, type DaemonDatabaseRow, type DaemonDatabaseValue,
    type PluginAccountStorageScope } from '@happier-dev/plugin-sdk/storage';
import { growthGscDimensionRowId, growthGscDimensionRowPrefix, growthGscSyncStateRowId } from '../../../protocol/src/growth/gscRowsV1.js';
import { projectTargetActionApprovalInput, projectTargetActionApprovalOperandRows } from '../../../protocol/src/actions/actionApprovalPresentation.js';
import { pluginActionRequiresPresentUserIntent } from '../../../protocol/src/plugins/actions/invocation.js';
import { createCaptureSqliteFixture } from '../../telemetry/src/testing/sqlite.js';
import * as dataForSeoModule from '../../seo-dataforseo/src/manifest.js';
import { WorkflowTriggerAddRequestV1Schema, WorkflowTriggerRemoveRequestV1Schema } from '../../../protocol/src/workflows/triggers/workflowTriggerActionsV1.js';
import { validateWorkflowDefinition } from '../../../protocol/src/workflows/workflowValidationV1.js';
import { plugin } from './manifest.js';
import { activateAccount } from './accountRuntime.js';
import { activate as activateBing, bingAccount } from './bing.js';
import { SEO_ACTION_IDS, SEO_PLACED_HISTORY_RESOURCE_ID, SEO_PLUGIN_ID, SEO_SITES_RESOURCE_ID } from './seoActionIds.js';
import { crawlMemberPrefix, readAuditSnapshot, seoHistoryRowId, transferPrefix } from './crawlRepository.js';
import { exportSiteHistoryPage } from './growthHistoryTransfer.js';
import { hostedIndexNowReceiptRow } from './indexNowHistory.js';
import { auditCrawl } from './audit.js';
import { fetchHostedGscSync, gscReportInput, gscSyncInput, reportSearch, syncSearch } from './gsc.js';
import { diffCrawl, listPages } from './history.js';
import { runCrawl } from './runCrawl.js';
import { parseRobots } from './robots.js';
import { runDatabaseRetention } from '../../../../apps/cli/src/plugins/runtime/context/databaseRetention.js';
import { seoDatabase } from './database.js';
import { parsePage } from './html.js';
import { saveSite } from './saveSite.js';
import { sites as siteCollectionDefinition, trackAdmittedHistoryWork, type Site } from './sites.js';
import { keywordCannibalization } from './keywords.js';
import { resolveActionApprovalRouting } from '../../../protocol/src/actions/actionApprovalPolicy.js';
import { invokeHostReviewedChildV1, readHostReviewedChildOperationV1 } from '../../../protocol/src/actions/executor/deploymentRoleChild.js';
import type { HostReviewedParentV1 } from '../../../protocol/src/actions/approvedOperationV1.js';
import { getActionSpec } from '../../../protocol/src/actions/actionSpecs.js';
import { resolvePluginContributionHostAccessRequestsV2 } from '../../../protocol/src/plugins/manifest/v2.js';
import { updatePersonalProjectContextV1 } from '../../../protocol/src/projects/projectContextV1.js';
import {
    buildProjectAccountRowPhysicalKeyV1, ProjectAccountOrganizationV1Schema, ProjectAccountRowPayloadV1Schema, StoredProjectAccountRowPayloadV1Schema,
    type ProjectAccountRowPayloadV1, type ProjectAccountRowKeyV1,
} from '../../../protocol/src/projects/projectAccountRowsV1.js';
import { setProjectVisibilityV1 } from '../../../protocol/src/projects/projectVisibilityV1.js';
import { projectKeywordListRowsV1, projectProjectListV1, ProjectsListOutputV1Schema } from '../../../protocol/src/projects/projectListProjectionV1.js';
import type { GrowthRow } from '@happier-dev/protocol/growth/growthPlacementV1';
type GrowthPlacementService = NonNullable<PluginAccountActionContext['services']['growthPlacement']>;

const placement = { chosenMachine: { machineId: 'history', installationId: 'fixture' }, requesterAccount: { accountId: 'requester' } };
const resolver: { lookup(hostname: string, options: LookupAllOptions): Promise<LookupAddress[]> } = dns;
const publicAddress = { address: '93.184.216.34', family: 4 };
const fixtureOrigin = 'http://fathom.example';
const sendHttpRequest = http.request;
const disposals: Array<() => unknown> = [];
afterEach(async () => {
    while (disposals.length) await disposals.pop()!();
    vi.restoreAllMocks();
});

function useCrawlNetworkFixture(request?: HttpService['request']) {
    let time = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => time += 150);
    function serve(options: RequestOptions, receive?: (message: IncomingMessage) => void) {
        if (!request) {
            // A local site is reached as it is; the public one is answered by the local fixture.
            if (options.hostname === '127.0.0.1') return sendHttpRequest(options, receive);
            expect(options.hostname).toBe('fathom.example');
            return sendHttpRequest({
                ...options, autoSelectFamily: false, lookup(hostname, _options, callback) {
                    options.lookup!(hostname, { all: false }, (error, address, family) => {
                        expect(error).toBeNull();
                        expect({ address, family }).toEqual(publicAddress);
                        callback(null, '127.0.0.1', 4);
                    });
                },
            }, receive);
        }
        // Adapt the in-memory response fixture at the Node HTTP boundary.
        const client = new Writable({
            final(done) {
                const url = new URL(options.path!, `${options.protocol}//${options.hostname}`).href;
                void request({ url, method: 'GET', redirect: 'manual' }).then(response => {
                    const message = new http.IncomingMessage(new Socket());
                    message.statusCode = response.status;
                    message.headers = Object.fromEntries(new Headers(response.headers));
                    message.push(response.body);
                    message.push(null);
                    receive?.(message);
                    done();
                }, done);
            },
        });
        return client as unknown as ClientRequest;
    }
    vi.spyOn(http, 'request').mockImplementation(serve);
    if (request) vi.spyOn(https, 'request').mockImplementation(serve);
}

// The crawler stores an analysis with every HTML page.
const htmlAnalysis = { canonicals: [], hreflang: [], edges: [], schemaIssues: [], emptyShell: false, contentDigest: null, fingerprint: null };

async function siteFixture({ interceptSitemap = false } = {}) {
    vi.spyOn(resolver, 'lookup').mockResolvedValue([publicAddress]);
    let regressed = false;
    const shared = 'a'.repeat(200);
    const requests: string[] = [];
    const server = createServer((request, response) => {
        const path = request.url!;
        requests.push(path);
        if (path === '/robots.txt') return response.end('User-agent: GPTBot\nDisallow: /\nUser-agent: OAI-SearchBot\nDisallow: /\nAllow: /news\n');
        if (path === '/llms.txt') return response.end('# Docs\n- [Missing](/gone)');
        if (path === '/sitemap.xml') return response.end(interceptSitemap
            ? '<!doctype html><title>Verify your browser</title>'
            : `<sitemapindex><sitemap><loc>${baseUrl}/routes.xml</loc></sitemap></sitemapindex>`);
        if (path === '/routes.xml') return response.end(`<urlset>${['/', '/gone', '/article'].map(route => `<url><loc>${baseUrl}${route}</loc></url>`).join('')}</urlset>`);
        if (path === '/gone' && regressed) { response.statusCode = 404; return response.end(); }
        response.setHeader('content-type', 'text/html');
        if (path === '/article') return response.end(`<title>${shared}Article</title><meta name="description" content="${shared}Article"><link rel="canonical" href="${regressed ? '/gone' : '/article'}">`);
        if (path === '/gone') return response.end('<title>Archived</title><h1>Archived</h1>');
        response.end(`<title>${shared}${regressed ? "Changed" : "Home"}</title><meta name="description" content="${shared}${regressed ? "Changed" : "Home"}"><a href="/article">Article</a>${regressed ? '<meta name="robots" content="noindex">' : ''}
            <!--$?--><template id="B:0"></template><h1>Loading</h1><!--/$-->
            <div hidden id="S:0"><template id="P:0"></template></div><div hidden id="S:1"><h1>${regressed ? shared + "Changed" : "Ready &amp; searchable"}</h1><meta property="og:title" content="Share this"></div>
            <script>$RS("S:1","P:0");$RC("B:0","S:0")</script>
            <script type="application/ld+json">{"@graph":[{"@type":"FAQPage"},{"potentialAction":{"@type":"SearchAction"}}]}</script>`);
    });
    disposals.push(() => new Promise(resolve => server.close(resolve)));
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('HTTP fixture failed to bind');
    const baseUrl = `${fixtureOrigin}:${address.port}`;
    return { baseUrl, requests, regress: () => { regressed = true; },
        stop: () => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())) };
}

type ApprovalContext = NonNullable<Parameters<typeof resolveActionApprovalRouting>[0]['context']>;
type TriggerCaller = { context: ApprovalContext; reviewedParent?: HostReviewedParentV1 };

function storageAndHttpFixture(baseUrl: string, request?: HttpService['request'], vendorRequest?: HttpService['request'],
    cloudPlacement = false, beforeSearchMigration?: (db: DaemonDatabase) => Promise<void>,
    triggerCaller: AsyncLocalStorage<TriggerCaller> = new AsyncLocalStorage<TriggerCaller>()) {
    const placementState = { cloud: cloudPlacement };
    useCrawlNetworkFixture(request);
    const sqlite = createCaptureSqliteFixture();
    disposals.push(sqlite.close);
    type Row = { rowId: string; revision: number; value: Record<string, JsonValue> };
    const collections = new Map<string, Map<string, Row>>();
    let migration: Promise<void> | undefined;
    const db: DaemonDatabase = { ...sqlite.db, async query<T extends DaemonDatabaseRow>(
        statement: string, params: readonly DaemonDatabaseValue[] = [], options?: DaemonDatabaseOperationOptions,
    ) {
        const rows = await sqlite.db.query<T>(statement, params, options);
        expect(rows.length).toBeLessThanOrEqual(limits.maximumResultRows);
        expect(Buffer.byteLength(JSON.stringify(rows)) - 2).toBeLessThanOrEqual(limits.maximumResultBytes);
        return rows;
    } };
    const notifications: unknown[] = [];
    const artifacts: JsonValue[] = [];
    const siteWrites: string[] = [];
    const siteReads: string[] = [];
    let sitePageReads = 0;
    const triggers = new Map<string, JsonValue>();
    const daemonValues = new Map<string, JsonValue>();
    const fail = { search: false, dailyTrigger: false, rebindMachine: false, removeMachine: false };
    const siteStore = {
        putError: undefined as Error | undefined,
        refuseExpectedRevision: undefined as number | undefined,
        commitBeforeError: false,
        afterScheduleEnrollment: undefined as (() => Promise<void>) | undefined,
        restoreReadback() { readbackUnavailable = false; },
        refuseReadback: false,
    };
    const cleanupWarnings = vi.fn();
    const removalErrors = new Map<string, PluginError>();
    let readbackUnavailable = false;
    const asked: string[] = [];
    async function checkTriggerApproval(actionId: 'workflow.trigger.add' | 'workflow.trigger.remove', input: JsonValue) {
        const spec = getActionSpec(actionId);
        expect(spec.surfaces.plugin).toBe(true);
        const caller = triggerCaller.getStore();
        const decide = (childInput: unknown, context: ApprovalContext) => resolveActionApprovalRouting({
            actionId, input: childInput, spec, context, settings: { v: 1, actions: {} },
            approvedOperation: readHostReviewedChildOperationV1(context, actionId, childInput),
        }).required;
        // Match the host's issuance of an exact effect for the Account press.
        // The intermediate contributed Machine call never receives that grant.
        const required = caller?.reviewedParent ? await invokeHostReviewedChildV1({
            parent: caller.reviewedParent, context: caller.context,
            child: { action: actionId, role: 'actions.execute', input },
            admittedReview: { action: actionId, role: 'actions.execute', surface: 'plugin' },
            execute: async (childInput, context) => decide(childInput, context),
        }) : caller ? decide(input, caller.context) : spec.approvalPolicy?.uiConfirmationForInput?.(input);
        if (required) {
            asked.push(actionId);
            throw new PluginError({ code: 'approval_required' });
        }
    }
    const deploymentEvent = DEPLOYMENT_RECEIPT_EVENT_REFS_V1.succeeded;
    const materializationRef = { machineId: 'history', materializationId: 'fixture', pluginId: deploymentEvent.pluginId };
    const executionOrigin = { serverIdentityId: 'sid_fixture', sourceRef: { machineId: 'history', pluginId: deploymentEvent.pluginId,
        sourceCustody: { kind: 'development', registeredRootId: 'fixture' } } };
    const auditContributors: string[] = [];
    const auditCalls: string[] = [];
    let nextTrigger = 0;
    const searchRequests: Array<Record<string, unknown>> = [];
    const searchMaterializations: unknown[] = [];
    const searchBoundary: {
        afterRequest?: (input: Record<string, unknown>) => Promise<void>;
        queries?: string[];
    } = {};
    const receiptReads: JsonValue[] = [];
    // Only host storage, Action transport and HTTP cross the plugin boundary in this fixture.
    const services = {
        logger: { debug() {}, info() {}, warn: cleanupWarnings, error() {} },
        storage: {
            account: { collection: (definition: { id: string }) => {
                const sites = collections.get(definition.id) ?? new Map<string, Row>();
                collections.set(definition.id, sites);
                return ({
                async get(id: string) {
                    if (definition.id === 'sites') {
                        siteReads.push(id);
                        if (readbackUnavailable) throw new PluginError({ code: 'plugin_account_data_unavailable' });
                    }
                    return sites.get(id) ?? null;
                },
                async query() {
                    if (definition.id === 'sites') sitePageReads++;
                    return { rows: [...sites.values()], changeCursor: 0 };
                },
                async put(value: Record<string, JsonValue>, options?: { expectedRevision: number | 'absent' }) {
                    const rowId = String(value.id);
                    const revision = sites.get(rowId)?.revision;
                    if (definition.id === 'sites' && options && options.expectedRevision !== (revision ?? 'absent')) {
                        throw new PluginError({ code: 'plugin_collection_conflict' });
                    }
                    const row = { rowId, revision: (revision ?? 0) + 1, value };
                    const error = definition.id === 'sites' && (siteStore.refuseExpectedRevision === undefined
                        || siteStore.refuseExpectedRevision === options?.expectedRevision) ? siteStore.putError : undefined;
                    if (error) {
                        siteStore.putError = undefined;
                        readbackUnavailable = siteStore.refuseReadback;
                        if (!siteStore.commitBeforeError) throw error;
                    }
                    sites.set(rowId, row);
                    siteWrites.push(rowId);
                    if (error) throw error;
                    return row;
                },
                async delete(id: string) { sites.delete(id); },
            }); } },
            daemon: {
                async transaction<T>(operation: (tx: {
                    get(key: string): Promise<JsonValue | null>;
                    set(key: string, value: JsonValue): Promise<void>;
                }) => Promise<T>) {
                    const values = new Map(daemonValues);
                    const result = await operation({
                        async get(key) { return values.get(key) ?? null; },
                        async set(key, value) { values.set(key, value); },
                    });
                    for (const [key, value] of values) daemonValues.set(key, value);
                    return result;
                },
                async delete(key: string) { daemonValues.delete(key); },
                async database(_name: string, options: { migrations: readonly { id: string; up(db: typeof sqlite.db): Promise<void> }[] }) {
                    migration ??= sqlite.db.transaction(async () => {
                        for (const step of options.migrations) {
                            if (step.id === 'seo-search-sources') await beforeSearchMigration?.(sqlite.db);
                            await step.up(sqlite.db);
                        }
                    });
                    await migration;
                    return db;
                },
            },
        },
        targetedContributions: { observeForSelf() {
            return { async readCurrent() {
                return { contributions: auditContributors.map(pluginId => ({ contributor: { pluginId }, operations: { audit: pluginId } })) };
            }, dispose() {} };
        } },
        actions: {
            async executeAdmittedTargetedOperation(source: string) {
                auditCalls.push(source);
                if (source === 'happier.test-seo-broken') throw new PluginError({ code: 'check_unavailable' });
                return { findings: [{ code: 'healthy_extension', kind: 'review', severity: 'Info', message: 'Extension ran.', urls: [] }] };
            },
            async executeWithExecutionOrigin(ref: { localId: string; pluginId: string }, input: JsonValue, options: { expectedExecutionOrigin?: unknown }) {
                expect(ref.localId).toBe('deployment-succeeded/setup');
                expect(input).toMatchObject({ v: 1, environmentId: 'production' });
                expect(options.expectedExecutionOrigin).toEqual(executionOrigin);
                return { result: { v: 1, sourceContractVersion: 1, sourceInstanceId: 'environment:production', displayLabel: 'Production',
                    sourceConfig: { ...(input as Record<string, JsonValue>), observingSince: 1 } },
                    executionOrigin };
            },
            async execute(ref: string | { localId: string }, input: JsonValue, _options?: { machineId?: string }) {
                if (ref === 'workflow.events.list') {
                    expect(input).toMatchObject({ machineId: 'history' });
                    return { machineId: 'history', events: [{ event: { identity: deploymentEvent },
                        setupAction: { identity: { ...deploymentEvent, localId: 'deployment-succeeded/setup' } },
                        observationBinding: { executionOrigin, materializationRef } }] };
                }
                if (ref === 'deployments.environments.get') return { ok: true, environment: { projectSourceId: 'source' } };
                if (ref === 'workflow.trigger.add') {
                    await checkTriggerApproval(ref, input);
                    const parsed = WorkflowTriggerAddRequestV1Schema.safeParse(input);
                    if (!parsed.success) throw new PluginError({ code: 'fixture_trigger_input_invalid', message: parsed.error.message });
                    const request = parsed.data;
                    const trigger = request.trigger;
                    if (trigger.kind === 'pluginEvent') expect(trigger.observationTransport).toEqual({ kind: 'checkpointedPull', watcherMaterializationRef: materializationRef });
                    if ('target' in request && request.target?.kind === 'inline') {
                        const { valid, issues } = validateWorkflowDefinition(request.target.definition);
                        if (!valid) throw new PluginError({ code: 'fixture_trigger_workflow_invalid', message: JSON.stringify(issues) });
                    }
                    if (fail.dailyTrigger && trigger.kind === 'schedule') throw new PluginError({ code: 'fixture_daily_enrolment_unavailable' });
                    const automationId = 'automation-' + ++nextTrigger;
                    triggers.set(automationId, input);
                    if (trigger.kind === 'schedule' && siteStore.afterScheduleEnrollment) {
                        const afterEnrollment = siteStore.afterScheduleEnrollment;
                        siteStore.afterScheduleEnrollment = undefined;
                        await afterEnrollment();
                    }
                    return { set: { automationId }, triggerId: 'trigger-' + nextTrigger };
                }
                if (ref === 'workflow.trigger.remove') {
                    const { automationId, triggerId } = WorkflowTriggerRemoveRequestV1Schema.parse(input);
                    await checkTriggerApproval(ref, input);
                    expect(triggerId).toBe('trigger-' + automationId.slice('automation-'.length));
                    const error = removalErrors.get(automationId);
                    if (error) throw error;
                    if (!triggers.has(automationId)) throw new PluginError({ code: 'content_unavailable' });
                    triggers.delete(automationId);
                    return { set: { automationId }, triggerId };
                }
                if (ref === 'workflow.trigger.list') {
                    // The inline list leaves out a schedule that was pointed at a saved Workflow; only the list of all is proof.
                    expect(input).toEqual({ scope: 'account_all' });
                    return { sets: [...triggers.keys()].map(automationId => ({ automationId })) };
                }
                if (ref === 'artifact.create') { artifacts.push(input); return { artifactId: 'learning-artifact' }; }
                if (ref === 'artifact.get') {
                    expect(input).toEqual({ artifactId: 'learning-artifact' });
                    return { artifact: { body: '# Deploy impact\n\n## Takeaways\n\nKeep the shorter headline.' } };
                }
                if (ref === 'projects.list') return { items: [{
                    projectKey: { id: 'project', serverId: 'server' }, project: { projectKey: 'project', serverId: 'server' },
                    serverId: 'server', rootPath: '/work/site', machineId: 'history',
                    workspaceAddress: { workspaceId: 'project', serverId: 'server', machineId: 'history', rootPath: '/work/site' }, worktrees: null,
                }, {
                    projectKey: { id: 'sibling-checkout', serverId: 'server' }, project: { projectKey: 'project', serverId: 'server' },
                    serverId: 'server', rootPath: '/work/sibling', machineId: 'history',
                    workspaceAddress: { workspaceId: 'sibling-checkout', serverId: 'server', machineId: 'history', rootPath: '/work/sibling' }, worktrees: null,
                }] };
                if (ref === 'deployments.receipts.get') {
                    receiptReads.push(input);
                    // The platform can build another commit than the requested one, or report none.
                    return { ok: true, investigation: { source: { kind: 'repository', sha: 'requested-sha' },
                        sourceLabel: (input as { deploymentId?: string }).deploymentId === 'unreported' ? null : { kind: 'repository', sha: 'commit-sha' } } };
                }
                throw new Error(`Unexpected Action ${ref}`);
            },
        },
        notifications: { async send(request: unknown) {
            notifications.push(request);
            return { deliveries: [{ deliveryId: 'delivery', channelId: 'inbox', status: 'accepted', evidence: 'hostAdapter' }], replayed: false };
        } },
        connectedAccounts: { async materialize(...args: unknown[]) {
            searchMaterializations.push(args);
            return { kind: 'httpHeaders', headers: { authorization: 'Bearer fixture-token', 'x-api-key': 'fixture-key' } };
        } },
        growthPlacement: { async read() { return placementState.cloud
            ? { revision: 1, placement: { kind: 'cloud' as const } } : null; },
        async eraseSite() { return { ok: true as const }; } },
        http: { async request(request: Parameters<HttpService['request']>[0], options?: Parameters<HttpService['request']>[1]) {
            if (vendorRequest) return vendorRequest(request, options);
            if (request.url.startsWith('https://www.googleapis.com/')) {
                const input = JSON.parse(new TextDecoder().decode(request.body));
                searchRequests.push(input);
                if (fail.search) return { status: 503, headers: {}, body: new Uint8Array() };
                const keys = input.dimensions.join(',');
                const row = (keys: string[], impressions: number) => ({ keys, clicks: impressions ? 1 : 0, impressions, ctr: impressions ? 1 / impressions : 0, position: 11 });
                const rows = keys === 'date' ? [row([input.endDate], input.dimensionFilterGroups ? 12 : 50)]
                    : keys === 'country' ? [row(['usa'], 22), row(['can'], 17)]
                    : keys === 'query' ? (searchBoundary.queries ?? ['growth']).map(key => row([key], 50))
                    : keys === 'query,page' ? [row(['growth', `${baseUrl}/`], 70), row(['growth', `${baseUrl}/article`], 30), row(['single', `${baseUrl}/`], 90), row(['single', `${baseUrl}/article`], 10)]
                    : searchRequests.filter(call => (call.dimensions as string[]).join(',') === 'page').length === 2
                        ? [row([`${baseUrl}/`], 80), row([`${baseUrl}/article`], 25), row([`${baseUrl}/gone`], 30)]
                        : [row([`${baseUrl}/`], 50), row([`${baseUrl}/article`], 0)];
                await searchBoundary.afterRequest?.(input);
                return { status: 200, headers: {}, body: new TextEncoder().encode(JSON.stringify({ rows })) };
            }
            throw new Error(`Unexpected host HTTP request to ${request.url}`);
        } },
    };
    return { services, sqlite, artifacts, searchRequests, searchMaterializations, searchBoundary, receiptReads,
        notifications, siteReads, siteWrites, siteStore, removalErrors, cleanupWarnings,
        readSitePageCount: () => sitePageReads, triggers, fail, asked, auditContributors, auditCalls, placementState };
}

async function createSeoTestHost(services: PluginTestServicesFixture, hasMachine = true) {
    const host = await createPluginTestkit({ manifest: plugin.manifest, services,
        ...(hasMachine ? {} : { resolveCurrentPluginMaterializationRef: () => null }), module: {
        activate: plugin.activate,
        activateAccount(api, target) {
            const bing = bingAccount.declaration.authentication.account;
            if (target?.artifactId === bing.artifactId && target.exportName === bing.exportName) return activateBing(api);
            return activateAccount(api, target);
        },
    } });
    disposals.push(() => host.dispose());
    return host;
}

async function hostFixture(baseUrl: string, options: { request?: HttpService['request']; sitemapPageLimit?: number;
    vendorRequest?: HttpService['request']; localLabExec?: Pick<ExecService, 'prepareManagedBrowser' | 'run'>;
    siteOptions?: Record<string, JsonValue>; cloudPlacement?: boolean;
    placementUnavailable?: boolean; cloudRows?: readonly JsonValue[]; cloudHistoryMoving?: boolean;
    cloudHistoryReads?: Array<{ kind: GrowthRow['kind']; idPrefix?: string; afterId?: string }>;
    cloudHistoryPages?: Array<readonly GrowthRow[]>;
    refuseCloudHistoryRead?: (kind: GrowthRow['kind'], idPrefix?: string) => boolean;
    growthPlacementService?: GrowthPlacementService; ambientMachineId?: string;
    mountedActions?: boolean; beforeSearchMigration?: (db: DaemonDatabase) => Promise<void> } = {}) {
    const triggerCaller = new AsyncLocalStorage<TriggerCaller>();
    const pluginChild = (localId: string): ApprovalContext => ({
        surface: 'plugin', authority: 'account_automation',
        actionCaller: { kind: 'plugin', pluginId: plugin.manifest.id, contributionLocalId: localId },
    });
    const { services, ...state } = storageAndHttpFixture(baseUrl, options.request, options.vendorRequest,
        options.cloudPlacement, options.beforeSearchMigration, triggerCaller);
    let host: Awaited<ReturnType<typeof createPluginTestkit>>;
    let historyExports = 0;
    const fixture = { ...services,
        ...(options.localLabExec ? { exec: options.localLabExec } : {}),
        actions: { ...services.actions, async execute(ref: unknown, input: JsonValue, actionOptions?: { machineId?: string }) {
            if (typeof ref === 'object' && ref !== null && 'pluginId' in ref && ref.pluginId === 'happier.seo'
                && 'localId' in ref && typeof ref.localId === 'string'
                && (ref.localId === 'gsc/local-report' || ref.localId === SEO_ACTION_IDS.searchReportLocal
                    || ref.localId === SEO_ACTION_IDS.auditLocal || ref.localId === SEO_ACTION_IDS.cwvReadLocal
                    || ref.localId === SEO_ACTION_IDS.crawlsListLocal || ref.localId === SEO_ACTION_IDS.crawlDiffLocal
                    || ref.localId === SEO_ACTION_IDS.pagesListLocal || ref.localId === SEO_ACTION_IDS.redirectSuggestionsLocal
                    || ref.localId === SEO_ACTION_IDS.indexNowSubmitLocal || ref.localId === SEO_ACTION_IDS.indexNowReceiptsLocal
                    || ref.localId === SEO_ACTION_IDS.cwvSyncLocal || ref.localId === SEO_ACTION_IDS.cwvLabRunLocal
                    || ref.localId === SEO_ACTION_IDS.siteSave || ref.localId === SEO_ACTION_IDS.siteTriggersRebind
                    || ref.localId === SEO_ACTION_IDS.siteRemoveLocal
                    || ref.localId.startsWith('sites/history-'))) {
                if (ref.localId === 'gsc/local-report' && options.ambientMachineId
                    && (actionOptions?.machineId ?? options.ambientMachineId) !== 'history') {
                    throw new PluginError({ code: 'machine_target_unavailable' });
                }
                if (options.mountedActions) {
                    // The contributed hop carries the UI origin for admission. Its own built-in
                    // calls have the Machine caller stamp, without the mounted Account effect.
                    const declaration = plugin.manifest.contributes.actions.find(action => action.id === ref.localId)!;
                    if (pluginActionRequiresPresentUserIntent(declaration, 'ui', input, 'account_automation')) {
                        throw new PluginError({ code: 'plugin_action_current_intent_unavailable' });
                    }
                }
                if ((ref.localId === SEO_ACTION_IDS.siteTriggersRebind && state.fail.rebindMachine)
                    || (ref.localId === SEO_ACTION_IDS.siteRemoveLocal && state.fail.removeMachine)) {
                    throw new PluginError({ code: 'machine_target_unavailable' });
                }
                const localId = ref.localId;
                if (localId === SEO_ACTION_IDS.historyExport) historyExports += 1;
                const invoke = () => host.invokeAction(localId, input, placement);
                return options.mountedActions ? triggerCaller.run({ context: pluginChild(localId) }, invoke) : invoke();
            }
            return services.actions.execute(ref as string, input, actionOptions);
        } },
        ...(options.cloudRows ? { growthPlacement: { ...services.growthPlacement,
            ...(options.cloudHistoryMoving ? { async read() { return { revision: 2, placement: {
                kind: 'moving', from: { kind: 'cloud' }, to: { kind: 'machine', machineId: 'history' }, imported: false,
            } }; } } : {}),
            async listSiteRows(_siteId: string, kind: GrowthRow['kind'], page: Parameters<GrowthPlacementService['listSiteRows']>[2]) {
                if ('ids' in page) return options.cloudRows?.filter(row => row.kind === kind && page.ids.includes(row.id)) ?? [];
                options.cloudHistoryReads?.push({ kind, ...(page.idPrefix === undefined ? {} : { idPrefix: page.idPrefix }),
                    ...(page.afterId === undefined ? {} : { afterId: page.afterId }) });
                if (options.refuseCloudHistoryRead?.(kind, page.idPrefix)) {
                    throw new PluginError({ code: 'fixture_search_dimensions_unavailable' });
                }
                const rows = (options.cloudRows as readonly GrowthRow[])
                    .filter(row => row.kind === kind && (page.afterId === undefined || row.id > page.afterId)
                        && (page.idPrefix === undefined || row.id.startsWith(page.idPrefix)))
                    .sort((a, b) => a.id.localeCompare(b.id)).slice(0, page.take);
                options.cloudHistoryPages?.push(rows);
                return rows;
            },
            async countSiteRows(_siteId: string, kind: GrowthRow['kind'], idPrefix: string) {
                return (options.cloudRows as readonly GrowthRow[])
                    .filter(row => row.kind === kind && row.id.startsWith(idPrefix)).length;
            } } } : {}),
        ...(options.growthPlacementService ? { growthPlacement: options.growthPlacementService } : {}),
        ...(options.placementUnavailable ? { growthPlacement: undefined } : {}) } as unknown as PluginTestServicesFixture;
    host = await createSeoTestHost(fixture);
    const action = (id: string, input: JsonValue = {}) => host.invokeAction(id, input, placement);
    const saved = await action('sites/save', { displayName: 'Site', baseUrl, homeMachineId: 'history', serverId: 'server', gscProperty: baseUrl,
        gscConnectedAccountId: 'search', ...options.siteOptions, ...(options.sitemapPageLimit === undefined ? {} : { sitemapPageLimit: options.sitemapPageLimit }) }) as
        { site: { id: string; noSitemapPageLimit: number } };
    // The testkit invokes the registered handler after the mounted caller's confirmation.
    const mountedAction = (id: string, input: JsonValue) => triggerCaller.run({
        context: { ...pluginChild(id), mountedHostedUiEffect: true },
        reviewedParent: { actionId: 'action.invoke', input: { action: { pluginId: plugin.manifest.id, localId: id }, input } },
    }, () => host.invokeAction(id, input, { ...placement, surface: 'ui' }));
    return { ...saved, action, mountedAction, host, services, hostServices: fixture, historyExports: () => historyExports, ...state };
}

it('removes a Cloud site when no history Machine is present', async () => {
    const { host, site, action } = await hostFixture('https://erase.example', { cloudPlacement: true });
    const eraseSite = vi.fn<GrowthPlacementService['eraseSite']>().mockResolvedValue({ ok: true });
    const services = { growthPlacement: { async read() { return { revision: 1, placement: { kind: 'cloud' as const } }; },
        eraseSite } } as PluginTestServicesFixture;
    eraseSite.mockResolvedValueOnce({ ok: false, error: 'growth_site_busy' });
    const remove = () => host.invokeAction(SEO_ACTION_IDS.siteRemove, { siteId: site.id }, { services });
    await expect(remove()).rejects.toMatchObject({ code: 'growth_site_busy' });
    expect(await action(SEO_ACTION_IDS.sitesList)).toMatchObject({ items: [{ id: site.id }] });
    await expect(remove()).resolves.toEqual({ removed: true });
    expect(eraseSite).toHaveBeenCalledWith(site.id, expect.objectContaining({ signal: expect.any(AbortSignal) }));
    expect(await action(SEO_ACTION_IDS.sitesList)).toMatchObject({ items: [] });
});

it.each([
    { cloudPlacement: false, unavailableMachine: true },
    { cloudPlacement: false, unavailableMachine: false },
    { cloudPlacement: true, unavailableMachine: false },
])('retires both schedules before erasing history ($cloudPlacement Cloud, $unavailableMachine offline)', async ({
    cloudPlacement, unavailableMachine,
}) => {
    const { site, action, mountedAction, triggers, fail, asked, services } = await hostFixture('https://erase.example', {
        cloudPlacement, mountedActions: true,
        siteOptions: { crawlAfterDeploy: true, environmentId: 'production', syncGscDaily: true,
            cloudGscSecret: { resourceId: 'consented-secret', revision: 1 } },
    });
    const erase = vi.spyOn(services.growthPlacement, 'eraseSite');
    const remove = () => mountedAction(SEO_ACTION_IDS.siteRemove, { siteId: site.id });
    expect(triggers.size).toBe(2);
    if (unavailableMachine) {
        fail.removeMachine = true;
    } else {
        erase.mockImplementationOnce(async () => {
            expect(triggers.size).toBe(0);
            return { ok: false, error: 'growth_site_busy' };
        });
    }
    await expect(remove()).rejects.toMatchObject({
        code: unavailableMachine ? 'machine_target_unavailable' : 'growth_site_busy',
    });
    expect(triggers.size).toBe(0);
    expect(erase).toHaveBeenCalledTimes(unavailableMachine ? 0 : 1);
    await expect(action(SEO_ACTION_IDS.sitesList)).resolves.toMatchObject({
        items: [{ id: site.id, workflowTriggers: {} }],
    });
    fail.removeMachine = false;
    await expect(remove()).resolves.toEqual({ removed: true });
    expect(triggers.size).toBe(0);
    expect(asked).toEqual([]);
    await expect(action(SEO_ACTION_IDS.sitesList)).resolves.toMatchObject({ items: [] });
});

it('lists Account SEO sites and keywords from the Growth page without a Machine', async () => {
    const { host, site, services } = await hostFixture('https://offline-growth.example', { cloudPlacement: true });
    const reads = [SEO_ACTION_IDS.sitesList, SEO_ACTION_IDS.keywordsList];
    for (const id of reads) {
        const declaration = plugin.manifest.contributes.actions.find(action => action.id === id);
        expect(declaration?.execution.target).toBe('account');
    }
    const withoutMachine = { surface: 'ui' as const, requesterAccount: { accountId: 'requester' } };
    expect(await host.invokeAction(SEO_ACTION_IDS.sitesList, {}, withoutMachine)).toMatchObject({
        items: [expect.objectContaining({ id: site.id })],
    });
    expect(await host.invokeAction(SEO_ACTION_IDS.keywordsList, {}, withoutMachine)).toMatchObject({ items: [] });
    const sites = host.registration('resources', SEO_SITES_RESOURCE_ID);
    if (!sites) throw new Error('Missing Account Site list Resource');
    // The testkit's in-memory Account collection implements the host storage calls this Resource uses.
    const accountStorage = services.storage.account as unknown as PluginAccountStorageScope;
    const bytes = await sites.read(createTestResourceInvocationContext({ accountStorage }));
    expect(JSON.parse(typeof bytes === 'string' ? bytes : new TextDecoder().decode(bytes)))
        .toMatchObject({ items: [{ id: site.id }] });
});

it('tells an open Site list when a Site changes', async () => {
    const { host, site } = await hostFixture('https://live-list.example', { cloudPlacement: true });
    const { collection } = createInMemoryAccountCollection({ definition: siteCollectionDefinition, pluginId: plugin.manifest.id });
    const accountStorage = { collection: () => collection } as unknown as PluginAccountStorageScope;
    const changed = vi.fn();
    const watch = await host.registration('resources', SEO_SITES_RESOURCE_ID)!
        .observe!(changed, createTestResourceInvocationContext({ accountStorage }));
    await collection.put(site, { expectedRevision: 'absent' });
    expect(changed).toHaveBeenCalled();
    await watch.dispose();
});

it('observes new crawls from the Site’s own computer through the Account history Resource', async () => {
    const baseUrl = 'https://placed-history.example/';
    vi.spyOn(resolver, 'lookup').mockResolvedValue([publicAddress]);
    const { host: machine, site, action, hostServices } = await hostFixture(baseUrl, {
        request: async ({ url }) => url === baseUrl ? webResponse(url, '<title>Garden</title>') : webResponse(url, '', 404),
    });
    const input = { siteId: site.id };
    const account = await createSeoTestHost({
        ...hostServices,
        actions: {
            ...hostServices.actions,
            async observe(ref, value, invalidate, options) {
                if (options?.machineId !== 'history') throw new PluginError({ code: 'machine_target_unavailable' });
                if (typeof ref === 'string' || ref.pluginId !== SEO_PLUGIN_ID) throw new Error('Expected the SEO Action');
                return machine.observeAction(ref.localId, value, invalidate, { ...placement, surface: 'plugin', signal: options.signal });
            },
        },
    }, false);
    const resource = account.registration('resources', SEO_PLACED_HISTORY_RESOURCE_ID);
    if (!resource?.observe) throw new Error('Expected the Account history Resource and its observer');
    const ui = { surface: 'ui' as const, requesterAccount: { accountId: 'requester' } };
    const context = createTestResourceInvocationContext({
        context: { kind: 'surface', mountInstanceKey: 'environment-overview', launchInput: input },
        readAction: async (ref, value) => ({ ok: true, result: await account.invokeAction(ref.localId, value, ui) as JsonValue }),
        observeAction: (ref, value, invalidate, options) =>
            account.observeAction(ref.localId, value, invalidate, { ...ui, signal: options?.signal }),
    });
    const history = async () => JSON.parse(await resource.read(context) as string);
    expect(await history()).toMatchObject({ items: [] });
    const changed = vi.fn();
    const watch = await resource.observe(changed, context);
    try {
        const { crawlId } = await action(SEO_ACTION_IDS.crawlRun, input) as { crawlId: string };
        expect(changed).toHaveBeenCalled();
        expect(await history()).toMatchObject({ items: [{ crawlId }] });
    } finally { await watch.dispose(); }
});

it('looks up only the selected Site and avoids recency paging for a publication', async () => {
    const { host, site, siteReads, readSitePageCount } = await hostFixture('https://publication-site.example', { cloudPlacement: true });
    const withoutMachine = { surface: 'ui' as const, requesterAccount: { accountId: 'requester' } };
    siteReads.length = 0;
    const beforeExactReads = readSitePageCount();
    await expect(host.invokeAction(SEO_ACTION_IDS.sitesList, { siteId: site.id }, withoutMachine)).resolves.toMatchObject({
        items: [expect.objectContaining({ id: site.id })], nextCursor: null,
    });
    await expect(host.invokeAction(SEO_ACTION_IDS.sitesList, { siteId: 'unavailable-site' }, withoutMachine))
        .resolves.toEqual({ items: [], nextCursor: null });
    expect(siteReads).toEqual([site.id, 'unavailable-site']);
    expect(readSitePageCount() - beforeExactReads).toBe(0);
});

it.each([false, true])('roundtrips a mounted Move without re-approving site settings (scheduled: %s)', async scheduled => {
    const machine = { kind: 'machine' as const, machineId: 'history' };
    const cloud = { kind: 'cloud' as const };
    type PlacementRecord = NonNullable<Awaited<ReturnType<GrowthPlacementService['read']>>>;
    let record: PlacementRecord = { revision: 1, placement: machine };
    const growthPlacementService: GrowthPlacementService = {
        async read() { return record; },
        async eraseSite() { throw new Error('Unrequested placement erasure'); },
        async create() { throw new Error('Unrequested placement creation'); },
        async move(_siteId, _revision, to, transfer) {
            const from = record.placement;
            const placement = from.kind === 'moving' ? to : { kind: 'moving' as const, from, to, imported: false };
            if (from.kind === 'moving' && (to.kind === 'cloud' ? !from.imported : transfer?.kind !== 'machine')) {
                return { ok: false, error: 'placement_conflict' };
            }
            record = { revision: record.revision + 1, placement };
            return { ok: true, ...record };
        },
        async importCloudPage() { throw new Error('Expected empty site history'); },
        async finishCloudImport() {
            if (record.placement.kind !== 'moving') throw new Error('Expected a pending transfer');
            record = { ...record, placement: { ...record.placement, imported: true } };
            return { ok: true };
        },
        async countSiteRows() { return 0; },
        async listSiteRows() { return []; },
    };
    const { host, site, siteWrites, triggers, fail, asked, mountedAction } = await hostFixture('https://move.example', {
        growthPlacementService, mountedActions: true,
        siteOptions: scheduled ? { crawlAfterDeploy: true, environmentId: 'production', syncGscDaily: true,
            cloudGscSecret: { resourceId: 'consented-secret', revision: 1 } } : undefined,
    });
    const mounted = { ...placement, surface: 'ui' as const };
    const move = (destination: typeof cloud | typeof machine | null) => mountedAction(SEO_ACTION_IDS.siteMove,
        { siteId: site.id, destination });
    const readPlacement = () => host.invokeAction(SEO_ACTION_IDS.sitePlacement, { siteId: site.id }, mounted);
    const checkMachineAddApproval = () => {
        for (const input of triggers.values()) {
            const spec = getActionSpec('workflow.trigger.add');
            expect(resolveActionApprovalRouting({
                actionId: spec.id, spec, input, settings: { v: 1, actions: {} },
                context: { surface: 'plugin', authority: 'account_automation',
                    actionCaller: { kind: 'plugin', pluginId: plugin.manifest.id, contributionLocalId: SEO_ACTION_IDS.siteTriggersRebind } },
            }).required).toBe(true);
        }
    };

    if (scheduled) {
        const rebind = plugin.manifest.contributes.actions.find(action => action.id === SEO_ACTION_IDS.siteTriggersRebind);
        expect(rebind?.surfaces).toEqual(['plugin']);
        const input = { siteId: site.id, expectedMachineId: 'history' };
        const local = { ...placement, surface: 'plugin' as const };
        await expect(host.invokeAction(SEO_ACTION_IDS.siteTriggersRebind, { ...input, syncGscDaily: false }, local))
            .rejects.toMatchObject({ code: 'plugin_action_input_schema_invalid' });
        await expect(host.invokeAction(SEO_ACTION_IDS.siteTriggersRebind, { ...input, expectedMachineId: 'other' }, local))
            .rejects.toMatchObject({ code: 'seo_history_machine_unavailable' });
        expect(triggers.size).toBe(2);
        fail.rebindMachine = true;
        await expect(move(cloud)).rejects.toMatchObject({ code: 'machine_target_unavailable' });
        await expect(readPlacement()).resolves.toMatchObject({
            placement: { placement: cloud, revision: 3 }, rebindPending: true,
        });
        expect(triggers.size).toBe(0);
        fail.rebindMachine = false;
        fail.dailyTrigger = true;
        await expect(move(null)).rejects.toMatchObject({ code: 'fixture_daily_enrolment_unavailable' });
        await expect(readPlacement()).resolves.toMatchObject({ rebindPending: true });
        expect(triggers.size).toBe(1);
        const [enrolled] = triggers.keys();
        fail.dailyTrigger = false;
        await expect(Promise.all([move(null), move(null)])).resolves.toEqual([
            { placement: cloud, revision: 3 }, { placement: cloud, revision: 3 },
        ]);
        expect([...triggers.values()]).toEqual(expect.arrayContaining([
            expect.objectContaining({ cloudGrowth: expect.objectContaining({ jobKind: 'seo_crawl', siteId: site.id }) }),
            expect.objectContaining({ cloudGrowth: expect.objectContaining({ jobKind: 'gsc_sync', siteId: site.id }) }),
        ]));
        expect(triggers.size).toBe(2);
        expect(triggers.has(enrolled)).toBe(true);
        checkMachineAddApproval();
    } else {
        await expect(move(cloud)).resolves.toMatchObject({ placement: cloud, revision: 3 });
    }
    await expect(move(cloud)).resolves.toMatchObject({ placement: cloud, revision: 3 });
    await expect(readPlacement()).resolves.toMatchObject({ rebindPending: false });
    await expect(move(machine)).resolves.toMatchObject({ placement: machine, revision: 5 });
    await expect(readPlacement()).resolves.toMatchObject({ rebindPending: false });
    expect(triggers.size).toBe(scheduled ? 2 : 0);
    for (const trigger of triggers.values()) expect(trigger).not.toHaveProperty('cloudGrowth');
    expect(asked).toEqual([]);
    if (scheduled) {
        expect([...triggers.values()]).toEqual(expect.arrayContaining([
            expect.objectContaining({ project: expect.objectContaining({ machineId: 'history' }),
                trigger: expect.objectContaining({ kind: 'pluginEvent' }), actionApproval: 'automatic' }),
            expect.objectContaining({ project: expect.objectContaining({ machineId: 'history' }),
                trigger: expect.objectContaining({ kind: 'schedule' }) }),
        ]));
        checkMachineAddApproval();
        await expect(host.invokeAction(SEO_ACTION_IDS.sitesList, { siteId: site.id }, mounted)).resolves.toMatchObject({
            items: [{ id: site.id, displayName: 'Site', crawlAfterDeploy: true, syncGscDaily: true,
                environmentId: 'production', gscProperty: 'https://move.example' }],
        });
    } else {
        expect(siteWrites).toEqual([site.id]);
    }
});

function movableHistoryFixture() {
    const machine = { kind: 'machine' as const, machineId: 'history' };
    const cloud = { kind: 'cloud' as const };
    let revision = 1;
    let current: typeof machine | typeof cloud | { kind: 'moving'; from: typeof machine | typeof cloud;
        to: typeof machine | typeof cloud; imported: boolean } = machine;
    const rows: GrowthRow[] = [];
    const reads = { transferredPages: 0 };
    const placementService: GrowthPlacementService = {
        async read() { return { revision, placement: current }; },
        async eraseSite() { throw new Error('Unrequested placement erasure'); },
        async create() { return { ok: false, error: 'placement_conflict' }; },
        async move(_siteId, expected, destination, transfer) {
            if (expected !== revision && expected !== revision - 1) return { ok: false, error: 'placement_conflict' };
            if (current.kind === 'machine' && destination.kind === 'cloud') {
                current = { kind: 'moving', from: machine, to: cloud, imported: false };
                revision += 1;
            } else if (current.kind === 'cloud' && destination.kind === 'machine') {
                current = { kind: 'moving', from: cloud, to: machine, imported: false };
                revision += 1;
            } else if (current.kind === 'moving' && !transfer && expected === revision && destination.kind === current.from.kind) {
                if (current.from.kind === 'machine') rows.length = 0;
                current = current.from;
                revision += 1;
            } else if (current.kind === 'moving' && current.to.kind === 'machine' && transfer?.kind === 'machine') {
                current = machine;
                revision += 1;
            } else if (current.kind === 'moving' && current.imported) {
                current = cloud;
                revision += 1;
            }
            return { ok: true, revision, placement: current };
        },
        async importCloudPage(_siteId, expected, page) {
            if (current.kind !== 'moving' || expected !== revision) return { ok: false, error: 'placement_conflict' };
            rows.push(...page);
            return { ok: true };
        },
        async finishCloudImport(_siteId, expected) {
            if (current.kind !== 'moving' || expected !== revision) return { ok: false, error: 'placement_conflict' };
            current = { ...current, imported: true };
            return { ok: true };
        },
        async countSiteRows(_siteId, kind, idPrefix) {
            return rows.filter(row => row.kind === kind && row.id.startsWith(idPrefix)).length;
        },
        async listSiteRows(_siteId, kind, page) {
            if (kind === 'seoHistory') reads.transferredPages += 1;
            if ('ids' in page) return rows.filter(row => row.kind === kind && page.ids.includes(row.id));
            return rows.filter(row => row.kind === kind && (page.afterId === undefined || row.id > page.afterId)
                        && (page.idPrefix === undefined || row.id.startsWith(page.idPrefix)))
                .sort((a, b) => a.id.localeCompare(b.id)).slice(0, page.take);
        },
    };
    return { machine, cloud, rows, reads, placementService };
}

it('preserves the opposite placement and daily schedule when an older Move response arrives last', async () => {
    const { machine, cloud, placementService } = movableHistoryFixture();
    const cloudCommitted = Promise.withResolvers<void>();
    const deliverCloudResponse = Promise.withResolvers<void>();
    const homeMove = placementService.move;
    placementService.move = async (...input) => {
        const result = await homeMove(...input);
        // Home has committed the first move and can accept the opposite move before replying.
        if (result.ok && result.placement.kind === 'cloud') {
            cloudCommitted.resolve();
            await deliverCloudResponse.promise;
        }
        return result;
    };
    const { site, mountedAction, triggers } = await hostFixture('https://late-move.example', {
        growthPlacementService: placementService, mountedActions: true,
        siteOptions: { syncGscDaily: true, cloudGscSecret: { resourceId: 'consented-secret', revision: 1 } },
    });
    const move = (destination: typeof cloud | typeof machine) => mountedAction(SEO_ACTION_IDS.siteMove,
        { siteId: site.id, destination });
    const first = move(cloud);
    const firstOutcome = first.then(value => value, (error: unknown) => error);
    let machineSchedules: string[];
    try {
        await Promise.race([cloudCommitted.promise, first]);
        await expect(move(machine)).resolves.toMatchObject({ placement: machine, revision: 5 });
        machineSchedules = [...triggers.keys()];
        expect(machineSchedules).toHaveLength(1);
    } finally {
        deliverCloudResponse.resolve();
    }
    expect.soft(await firstOutcome).toMatchObject({ code: 'placement_conflict' });
    await expect.soft(mountedAction(SEO_ACTION_IDS.sitePlacement, { siteId: site.id })).resolves.toMatchObject({
        placement: { placement: machine, revision: 5 }, rebindPending: false,
    });
    expect([...triggers.keys()]).toEqual(machineSchedules);
});

it.each([{ crawls: 2, pages: 71, imports: 2 }, { crawls: 6, pages: 500, imports: 4 }])(
    'moves $crawls crawls of $pages pages without one Home import per database page', async ({ crawls, pages, imports }) => {
        const { cloud, rows, placementService } = movableHistoryFixture();
        const { site, action, sqlite, services, historyExports } = await hostFixture('https://move-volume.example/', { growthPlacementService: placementService });
        const importPage = vi.spyOn(placementService, 'importCloudPage');
        await services.storage.daemon.database('seo', seoDatabase);
        for (let crawl = 0; crawl < crawls; crawl++) {
            const id = `crawl-${crawl}`;
            await sqlite.db.execute(`INSERT INTO crawls(id, site_id, trigger, serving_url, state, started_at, pages_total)
                VALUES (?, ?, 'manual', ?, 'succeeded', ?, ?)`, [id, site.id, 'https://move-volume.example/', crawl, pages]);
            await sqlite.db.execute(`WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM seq WHERE n<?)
                INSERT INTO crawl_pages(crawl_id, url, title, in_sitemap, schema_types, json_ld, fetched_at)
                SELECT ?, 'https://move-volume.example/page-' || n, ?, 1, '[]', '[]', 1 FROM seq`,
            [pages, id, 'a'.repeat(5100)]);
        }
        await expect(action(SEO_ACTION_IDS.siteMove, { siteId: site.id, destination: cloud }))
            .resolves.toMatchObject({ placement: cloud });
        expect(rows.filter(row => row.kind === 'seoHistory' && row.value.table === 'crawl_pages')).toHaveLength(crawls * pages);
        expect(new Set(rows.map(row => row.id)).size).toBe(crawls * (pages + 1));
        console.info('Site move export/import boundary', { crawls, pages, bytes: Buffer.byteLength(JSON.stringify(rows)),
            exports: historyExports(), imports: importPage.mock.calls.length });
        expect(importPage.mock.calls).toHaveLength(imports);
    },
);

it('keeps an open Site and its six Machine reads working between export pages', async () => {
    const baseUrl = 'https://read-during-move.example/';
    const { machine, cloud, rows, placementService } = movableHistoryFixture();
    vi.spyOn(resolver, 'lookup').mockResolvedValue([publicAddress]);
    const request: HttpService['request'] = async ({ url }) => url === baseUrl
        ? webResponse(url, '<title>Source history</title><h1>Source history</h1>')
        : webResponse(url, '', 404);
    const { site, action, host, services } = await hostFixture(baseUrl, { growthPlacementService: placementService, request });
    const input = { siteId: site.id };
    const { crawlId } = await action(SEO_ACTION_IDS.crawlRun, input) as { crawlId: string };
    const connectedAccount = { service: { pluginId: 'happier.seo', localId: 'gsc' }, accountId: 'search' };
    const resources = {
        history: async () => {
            const context = createTestResourceInvocationContext({
                context: { kind: 'surface', mountInstanceKey: 'site', launchInput: { ...input, speed: { url: baseUrl, formFactor: 'PHONE' } } },
                readAction: async (ref, value) => ({ ok: true, result: await action(ref.localId, value) as JsonValue }),
            });
            const producer = await host.registration('resources', 'history')!.createProducer!(context);
            try { return JSON.parse(await producer.read(context) as string); }
            finally { await producer.dispose(); }
        },
        sites: async () => {
            const context = createTestResourceInvocationContext({
                accountStorage: services.storage.account as unknown as PluginAccountStorageScope,
            });
            return JSON.parse(await host.registration('resources', SEO_SITES_RESOURCE_ID)!.read(context) as string);
        },
    };
    const importPage = placementService.importCloudPage.bind(placementService);
    const receive = vi.spyOn(placementService, 'importCloudPage');
    let checks: PromiseSettledResult<unknown>[] | undefined;
    let placementAfterReads: unknown;
    receive.mockImplementationOnce(async (...args) => {
        const result = await importPage(...args);
        expect(result.ok).toBe(true);
        expect(rows).toEqual([expect.objectContaining({ value: expect.objectContaining({ table: 'crawls' }) })]);
        const placed = await action(SEO_ACTION_IDS.sitePlacement, input);
        expect(placed).toMatchObject({ placement: { placement: { kind: 'moving', from: machine, to: cloud } } });
        checks = await Promise.allSettled([
            action(SEO_ACTION_IDS.audit, input),
            action(SEO_ACTION_IDS.gscReport, input),
            action(SEO_ACTION_IDS.searchReport, { ...input, source: 'bing' }),
            action(SEO_ACTION_IDS.cwvRead, input),
            action(SEO_ACTION_IDS.redirectSuggestions, { ...input, urls: [baseUrl] }),
            action(SEO_ACTION_IDS.indexNowReceipts, input),
            resources.history(),
            resources.sites(),
            action(SEO_ACTION_IDS.audit, { ...input, connectedAccount }),
        ]);
        placementAfterReads = await placementService.read(site.id);
        return result;
    });

    await expect.soft(action(SEO_ACTION_IDS.siteMove, { ...input, destination: cloud }))
        .resolves.toMatchObject({ placement: cloud });
    expect(placementAfterReads).toMatchObject({ placement: { kind: 'moving', from: machine, to: cloud } });
    expect(receive.mock.calls.length).toBeGreaterThan(1);
    expect(checks).toEqual(Array.from({ length: 9 }, () => expect.objectContaining({ status: 'fulfilled' })));
    expect(checks?.[0]).toMatchObject({ value: { crawl: { crawlId } } });
    expect(checks?.[6]).toMatchObject({ value: { items: [{ crawlId }], speed: expect.any(Object) } });
    expect(checks?.[7]).toMatchObject({ value: { items: [{ id: site.id }] } });
    expect(checks?.[8]).toMatchObject({ value: { crawl: { crawlId }, sourceErrors: [], findings: expect.arrayContaining([
        expect.objectContaining({ code: 'gsc_keyword_cannibalization' }),
    ]) } });
    expect(rows.some(row => row.kind === 'seoHistory' && row.value.table === 'search_dimensions')).toBe(false);
});

it('lets a crawl win between export pages and transfers both crawls on retry', async () => {
    const baseUrl = 'https://crawl-during-move.example/';
    const { machine, cloud, rows, placementService } = movableHistoryFixture();
    vi.spyOn(resolver, 'lookup').mockResolvedValue([publicAddress]);
    const request: HttpService['request'] = async ({ url }) => url === baseUrl
        ? webResponse(url, '<title>Source history</title><h1>Source history</h1>')
        : webResponse(url, '', 404);
    const { site, action } = await hostFixture(baseUrl, { growthPlacementService: placementService, request });
    const input = { siteId: site.id };
    const first = await action(SEO_ACTION_IDS.crawlRun, input) as { crawlId: string };
    const importPage = placementService.importCloudPage.bind(placementService);
    let second: { crawlId: string; state: string } | undefined;
    vi.spyOn(placementService, 'importCloudPage').mockImplementationOnce(async (...args) => {
        const result = await importPage(...args);
        expect(result.ok).toBe(true);
        expect(await placementService.read(site.id)).toMatchObject({ placement: { kind: 'moving', from: machine, to: cloud } });
        second = await action(SEO_ACTION_IDS.crawlRun, input) as typeof second;
        return result;
    });

    const move = () => action(SEO_ACTION_IDS.siteMove, { ...input, destination: cloud });
    await expect(move()).rejects.toMatchObject({ code: 'placement_conflict' });
    expect(second).toMatchObject({ state: 'succeeded', crawlId: expect.any(String) });
    expect(second?.crawlId).not.toBe(first.crawlId);
    expect(await placementService.read(site.id)).toMatchObject({ placement: machine });
    await expect(move()).resolves.toMatchObject({ placement: cloud });
    const transferred = rows.flatMap(row => row.kind === 'seoHistory' && row.value.table === 'crawls' ? [row.value.row.id] : []);
    expect(transferred.sort()).toEqual([first.crawlId, second?.crawlId].sort());
});

it.each(['crawl', 'remove'] as const)('keeps history and can %s after an interrupted move to Cloud', async next => {
    const baseUrl = 'https://interrupted-move.example/';
    const { machine, cloud, rows, placementService } = movableHistoryFixture();
    vi.spyOn(resolver, 'lookup').mockResolvedValue([publicAddress]);
    const request: HttpService['request'] = async ({ url }) => url === baseUrl
        ? webResponse(url, '<title>Source history</title><h1>Source history</h1>')
        : webResponse(url, '', 404);
    const { site, action, sqlite } = await hostFixture(baseUrl, { growthPlacementService: placementService, request });
    const first = await action(SEO_ACTION_IDS.crawlRun, { siteId: site.id }) as { crawlId: string };
    vi.spyOn(placementService, 'importCloudPage').mockRejectedValueOnce(
        new PluginError({ code: 'fixture_transfer_interrupted' }));
    await expect(action(SEO_ACTION_IDS.siteMove, { siteId: site.id, destination: cloud }))
        .rejects.toMatchObject({ code: 'fixture_transfer_interrupted' });
    expect(await placementService.read(site.id)).toMatchObject({ placement: { kind: 'moving', from: machine } });
    await expect(action(SEO_ACTION_IDS.crawlsList, { siteId: site.id }))
        .resolves.toEqual(expect.objectContaining({ items: expect.arrayContaining([expect.objectContaining({ crawlId: first.crawlId })]) }));
    if (next === 'remove') {
        const erase = vi.spyOn(placementService, 'eraseSite').mockImplementation(async siteId => {
            expect(await placementService.read(siteId)).toMatchObject({ placement: machine });
            return { ok: true };
        });
        await expect(action(SEO_ACTION_IDS.siteRemove, { siteId: site.id })).resolves.toEqual({ removed: true });
        expect(erase).toHaveBeenCalledOnce();
        await expect(action(SEO_ACTION_IDS.sitesList, { siteId: site.id })).resolves.toMatchObject({ items: [] });
        await expect(sqlite.db.query('SELECT id FROM crawls WHERE site_id = ?', [site.id])).resolves.toEqual([]);
        return;
    }
    const second = await action(SEO_ACTION_IDS.crawlRun, { siteId: site.id }) as { crawlId: string };
    expect(second.crawlId).not.toBe(first.crawlId);
    expect(await placementService.read(site.id)).toMatchObject({ placement: machine });
    await expect(action(SEO_ACTION_IDS.siteMove, { siteId: site.id, destination: cloud }))
        .resolves.toMatchObject({ placement: cloud });
    const transferredCrawls = rows.flatMap(row => row.kind === 'seoHistory' && row.value.table === 'crawls' ? [row.value.row.id] : []);
    expect(transferredCrawls.sort()).toEqual([first.crawlId, second.crawlId].sort());
});

it('preserves completed Machine history when a concurrent return stops before its first page', async () => {
    const baseUrl = 'https://return.example/';
    const { machine, cloud, rows, placementService } = movableHistoryFixture();
    vi.spyOn(resolver, 'lookup').mockResolvedValue([publicAddress]);
    const request: HttpService['request'] = async ({ url }) => url === baseUrl
        ? webResponse(url, '<title>Retained history</title><h1>Retained history</h1>')
        : webResponse(url, '', 404);
    const { site, action, sqlite } = await hostFixture(baseUrl, { growthPlacementService: placementService, request });
    const first = await action(SEO_ACTION_IDS.crawlRun, { siteId: site.id }) as { crawlId: string; state: string };
    expect(first.state).toBe('succeeded');
    await sqlite.db.execute("INSERT INTO search_daily VALUES (?,'gsc',?,'2026-12-05',4,10,0.4,2,125)", [site.id, baseUrl]);
    await sqlite.db.execute("INSERT INTO cwv_crux_weekly VALUES (?,'origin',?,'PHONE','2026-11-08','2026-12-05',1,2,3,4)", [site.id, baseUrl]);
    await expect(action(SEO_ACTION_IDS.siteMove, { siteId: site.id, destination: cloud }))
        .resolves.toMatchObject({ placement: cloud, revision: 3 });
    expect(rows.map(row => row.kind === 'seoHistory' && row.value.table))
        .toEqual(['crawls', 'crawl_pages', 'cwv_crux_weekly', 'search_daily']);
    const transferred = [...rows];

    const retry = new AsyncLocalStorage<boolean>();
    let interruptFirst = true;
    const list = placementService.listSiteRows.bind(placementService);
    vi.spyOn(placementService, 'listSiteRows').mockImplementation((siteId, kind, page, options) => {
        if ((interruptFirst || retry.getStore()) && !('ids' in page) && page.idPrefix === undefined) {
            interruptFirst = false;
            throw new PluginError({ code: 'fixture_transfer_interrupted' });
        }
        return list(siteId, kind, page, options);
    });
    const commit = placementService.move.bind(placementService);
    const returnToMachine = () => action(SEO_ACTION_IDS.siteMove, { siteId: site.id, destination: machine });
    vi.spyOn(placementService, 'move').mockImplementation(async (siteId, revision, to, ack, options) => {
        if (ack?.kind === 'machine') {
            await expect(retry.run(true, returnToMachine)).rejects.toMatchObject({ code: 'fixture_transfer_interrupted' });
        }
        const result = await commit(siteId, revision, to, ack, options);
        if (result.ok && ack?.kind === 'machine') rows.length = 0;
        return result;
    });

    await expect(returnToMachine()).rejects.toMatchObject({ code: 'fixture_transfer_interrupted' });
    expect(await placementService.read(site.id)).toMatchObject({ revision: 4, placement: { kind: 'moving' } });
    expect(rows).toEqual(transferred);
    await expect(returnToMachine()).resolves.toMatchObject({ placement: machine, revision: 5 });
    await expect(returnToMachine()).resolves.toMatchObject({ placement: machine, revision: 5 });
    expect(rows).toEqual([]);
    await expect(action(SEO_ACTION_IDS.searchReport, { siteId: site.id, source: 'gsc' }))
        .resolves.toMatchObject({ daily: [{ date: '2026-12-05', impressions: 10 }] });
    await expect(sqlite.db.query('SELECT period_end FROM cwv_crux_weekly WHERE site_id=?', [site.id]))
        .resolves.toEqual([{ period_end: '2026-12-05' }]);
    await expect(sqlite.db.query('SELECT synced_at FROM search_daily WHERE site_id=?', [site.id]))
        .resolves.toEqual([{ synced_at: 125 }]);

    const second = await action(SEO_ACTION_IDS.crawlRun, { siteId: site.id }) as { crawlId: string; state: string };
    expect(second.state).toBe('succeeded');
    const replay = { siteId: site.id, expectedMachineId: machine.machineId, revision: 4 };
    await action(SEO_ACTION_IDS.historyImportBegin, replay);
    await action(SEO_ACTION_IDS.historyImport, { ...replay, rows: transferred });
    await expect(sqlite.db.query('SELECT id FROM crawls WHERE site_id=? ORDER BY id', [site.id]))
        .resolves.toEqual([first.crawlId, second.crawlId].sort().map(id => ({ id })));
    await expect(sqlite.db.query('SELECT COUNT(*) AS pages FROM crawl_pages WHERE crawl_id IN (?,?)',
        [first.crawlId, second.crawlId])).resolves.toEqual([{ pages: 2 }]);
});

it('recovers a refused schedule reference on Move and turns the recovered schedule off', async () => {
    const baseUrl = 'https://schedule.example/';
    const { cloud, placementService } = movableHistoryFixture();
    const { site, mountedAction, siteStore, triggers, services } = await hostFixture(baseUrl, {
        growthPlacementService: placementService, mountedActions: true,
        siteOptions: { syncGscDaily: true, cloudGscSecret: { resourceId: 'consented-secret', revision: 1 } },
    });
    const original = [...triggers.keys()][0];
    const move = (destination: typeof cloud | null) => mountedAction(SEO_ACTION_IDS.siteMove, { siteId: site.id, destination });
    const sites = services.storage.account.collection({ id: 'sites' });
    siteStore.afterScheduleEnrollment = async () => {
        const winner = (await sites.get(site.id))!;
        await sites.put({ ...winner.value, keywordAttachments: [{ listId: 'independent-list', targets: [] }] },
            { expectedRevision: winner.revision });
    };
    await expect(move(cloud)).rejects.toMatchObject({ code: 'plugin_collection_conflict' });
    expect(triggers.has(original)).toBe(false);
    await expect(Promise.all([move(null), move(cloud)]))
        .resolves.toEqual([expect.objectContaining({ placement: cloud }), expect.objectContaining({ placement: cloud })]);
    expect(await sites.get(site.id)).toMatchObject({
        value: { keywordAttachments: [{ listId: 'independent-list' }] },
    });
    expect([...triggers.values()]).toEqual([expect.objectContaining({
        trigger: expect.objectContaining({ kind: 'schedule', enabled: true }),
        cloudGrowth: expect.objectContaining({ jobKind: 'gsc_sync', siteId: site.id }),
    })]);
    await mountedAction(SEO_ACTION_IDS.siteSave, {
        id: site.id, displayName: 'Site', baseUrl, homeMachineId: 'history', serverId: 'server',
        gscProperty: baseUrl, gscConnectedAccountId: 'search', syncGscDaily: false,
    });
    expect(triggers.size).toBe(0);
});

it('keeps history and daily sync on the Machine when a Cloud move lacks its Saved Secret', async () => {
    const { machine, cloud, placementService } = movableHistoryFixture();
    const { site, mountedAction, action, triggers } = await hostFixture('https://move.example', {
        growthPlacementService: placementService, mountedActions: true,
        siteOptions: { syncGscDaily: true },
    });
    const machineTriggers = [...triggers];
    expect(machineTriggers).toHaveLength(1);

    const pin = { resourceId: 'consented-secret', revision: 1 };
    const move = (accountId?: string) => mountedAction(SEO_ACTION_IDS.siteMove, {
        siteId: site.id, destination: cloud, ...(accountId ? { gscCredential: { accountId, pin } } : {}),
    });
    await expect(move()).rejects.toMatchObject({ code: 'cloud_credential_missing' });
    await expect(move('previous-search')).rejects.toMatchObject({ code: 'cloud_credential_missing' });
    await expect(action(SEO_ACTION_IDS.sitePlacement, { siteId: site.id })).resolves.toEqual({
        placement: { revision: 1, placement: machine }, rebindPending: false,
    });
    expect([...triggers]).toEqual(machineTriggers);

    await expect(action(SEO_ACTION_IDS.sitesList, { siteId: site.id })).resolves.not.toMatchObject({
        items: [expect.objectContaining({ cloudGscSecret: expect.anything() })],
    });

    await expect(move('search')).resolves.toMatchObject({ placement: cloud });
    await expect(action(SEO_ACTION_IDS.sitesList, { siteId: site.id })).resolves.toMatchObject({
        items: [{ id: site.id, cloudGscSecret: pin, gscConnectedAccountId: 'search', syncGscDaily: true }],
    });
    expect([...triggers.values()]).toEqual([expect.objectContaining({
        cloudGrowth: expect.objectContaining({ jobKind: 'gsc_sync', siteId: site.id, connectedAccountId: 'search', secret: pin }),
    })]);
});

it('roundtrips retained SEO history through Cloud and reconciles the daily trigger', async () => {
    vi.spyOn(resolver, 'lookup').mockResolvedValue([publicAddress]);
    let startRoot!: () => void;
    let finishRoot!: () => void;
    const rootStarted = new Promise<void>(resolve => { startRoot = resolve; });
    const rootMayFinish = new Promise<void>(resolve => { finishRoot = resolve; });
    const request: HttpService['request'] = async ({ url }) => {
        if (url.endsWith('/robots.txt')) return webResponse(url, 'User-agent: *\nAllow: /');
        if (url.endsWith('/sitemap.xml')) return webResponse(url, '', 404);
        if (url === 'https://move.example/') {
            startRoot();
            await rootMayFinish;
            return webResponse(url, '<title>Admitted crawl</title><h1>Included in move</h1>');
        }
        return webResponse(url, '', 404);
    };
    const { machine, cloud, rows, reads, placementService } = movableHistoryFixture();
    const { site, host, action, sqlite, triggers, fail } = await hostFixture('https://move.example', {
        request, sitemapPageLimit: 1,
        growthPlacementService: placementService,
        siteOptions: { syncGscDaily: true,
            workspaceTarget: { machineId: 'history', directory: '/work/site' },
            cloudGscSecret: { resourceId: 'consented-secret', revision: 1 } },
    });
    await action('gsc/local-report', { siteId: site.id });
    await action(SEO_ACTION_IDS.keywordsSave, { name: 'Site terms', siteId: site.id,
        terms: [{ id: 'term', keyword: 'discoverable documentation', priority: 1, source: 'manual' }],
        targets: [{ termId: 'term', targetUrl: '/' }] });
    await sqlite.db.execute(`INSERT INTO search_daily VALUES (?,'gsc','https://move.example','2026-12-05',4,10,0.4,2,125)`, [site.id]);
    await sqlite.db.execute(`INSERT INTO search_daily VALUES (?,'gsc','https://move.example','2026-12-04',2,5,0.4,3,124)`, [site.id]);
    await sqlite.db.execute(`INSERT INTO search_daily VALUES (?,'gsc','https://move.example','2026-12-03',1,3,0.33,4,123)`, [site.id]);
    for (const [url, impressions] of [['https://move.example/', 30], ['https://move.example/guide', 20]] as const) {
        await sqlite.db.execute(`INSERT INTO search_dimensions
            (site_id,source,property,dimension,key,window_start,window_end,clicks,impressions,ctr,position,incomplete,synced_at)
            VALUES (?,'gsc','https://move.example','query_page',?,'2026-11-08','2026-12-05',2,?,0.1,3,0,125)`,
        [site.id, JSON.stringify(['discoverable documentation', url]), impressions]);
    }
    fail.dailyTrigger = true;
    const crawl = action(SEO_ACTION_IDS.crawlRun, { siteId: site.id });
    await rootStarted;
    const moving = action('sites/move', { siteId: site.id, destination: cloud });
    const moveResult = moving.then(() => null, error => error);
    await new Promise(resolve => setTimeout(resolve, 100));
    finishRoot();
    await expect(crawl).resolves.toMatchObject({ state: 'succeeded' });
    await expect(moveResult)
        .resolves.toMatchObject({ code: 'fixture_daily_enrolment_unavailable' });
    const portable = { surface: 'ui' as const, requesterAccount: { accountId: 'requester' } };
    const reopen = async () => {
        const status = await host.invokeAction(SEO_ACTION_IDS.sitePlacement, { siteId: site.id }, portable);
        return status as { placement: { revision: number; placement: typeof machine | typeof cloud }; rebindPending: boolean };
    };
    const committed = await placementService.read(site.id);
    expect(committed).toMatchObject({ placement: cloud });
    expect(triggers.size).toBe(0);
    const reopened = await reopen();
    expect(reopened).toEqual({ placement: committed, rebindPending: true });
    fail.dailyTrigger = false;
    fail.rebindMachine = true;
    const result = await action(SEO_ACTION_IDS.siteMove, { siteId: site.id, destination: null });
    expect(result).toMatchObject(committed!);
    expect(await reopen()).toEqual({ placement: committed, rebindPending: false });
    expect([...triggers.values()]).toEqual([expect.objectContaining({
        cloudGrowth: expect.objectContaining({ jobKind: 'gsc_sync', siteId: site.id }),
    })]);
    await expect(action(SEO_ACTION_IDS.siteMove, { siteId: site.id, destination: null })).resolves.toMatchObject(committed!);
    expect(rows).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'seoHistory',
        value: expect.objectContaining({ table: 'search_daily' }) })]));
    expect(rows).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'seoHistory',
        value: expect.objectContaining({ table: 'crawls', row: expect.objectContaining({ state: 'succeeded' }) }) })]));
    await expect(host.invokeAction('gsc/report', { siteId: site.id },
        { surface: 'ui', requesterAccount: { accountId: 'requester' } }))
        .resolves.toMatchObject({ daily: expect.arrayContaining([expect.objectContaining({ date: '2026-12-05', impressions: 10 })]) });
    await expect(host.invokeAction(SEO_ACTION_IDS.keywordsList, { siteId: site.id }, portable))
        .resolves.toMatchObject({ items: [{ terms: [{ keyword: 'discoverable documentation', targetUrl: 'https://move.example/' }] }] });
    await expect(host.invokeAction(SEO_ACTION_IDS.audit, { siteId: site.id }, portable)).resolves.toMatchObject({
        crawl: { state: 'succeeded' },
        findings: expect.arrayContaining([
            expect.objectContaining({ code: 'target_keyword_missing', urls: ['https://move.example/'] }),
            expect.objectContaining({ code: 'gsc_keyword_cannibalization', urls: ['https://move.example/', 'https://move.example/guide'] }),
        ]),
    });
    expect(triggers.size).toBe(1);
    await sqlite.db.execute('DELETE FROM search_daily WHERE site_id=?', [site.id]);
    reads.transferredPages = 0;
    const returned = await action('sites/move', { siteId: site.id, destination: machine });
    expect(returned).toMatchObject({ placement: machine });
    expect(reads.transferredPages).toBeLessThanOrEqual(2);
    expect(await sqlite.db.query("SELECT clicks,synced_at FROM search_daily WHERE site_id=? AND date='2026-12-05'", [site.id]))
        .toEqual([{ clicks: 4, synced_at: 125 }]);
    expect(triggers.size).toBe(1);
});

it('exports a Search Console sync admitted before the site move', async () => {
    const { site, action, searchBoundary } = await hostFixture('https://gsc-move.example');
    const connectedAccount = { service: { pluginId: 'happier.seo', localId: 'gsc' }, accountId: 'search' };
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    searchBoundary.afterRequest = async input => {
        if (JSON.stringify(input.dimensions) === '["date"]') {
            started.resolve();
            await release.promise;
        }
    };
    const syncing = action(SEO_ACTION_IDS.gscSync, { siteId: site.id, connectedAccount });
    await started.promise;
    const exporting = action(SEO_ACTION_IDS.historyExport,
        { siteId: site.id, expectedMachineId: 'history', table: 'search_daily', after: null });
    await new Promise(resolve => setTimeout(resolve, 100));
    release.resolve();
    await expect(syncing).resolves.toMatchObject({ dailyRows: 1 });
    await expect(exporting).resolves.toMatchObject({ rows: [expect.objectContaining({
        kind: 'seoHistory', value: expect.objectContaining({ table: 'search_daily' }),
    })] });
});

function webResponse(url: string, body: string, status = 200, headers: Record<string, string> = {}) {
    return { status, finalUrl: url, headers, body: Buffer.from(body) };
}

it('stores weekly field periods and lab runs, comparing only with the immediately preceding deploy', async () => {
    vi.stubEnv('HAPPIER_SEO_CRUX_API_KEY', 'fixture-key');
    vi.spyOn(resolver, 'lookup').mockResolvedValue([publicAddress]);
    const period = { firstDate: { year: 2026, month: 10, day: 4 }, lastDate: { year: 2026, month: 10, day: 31 } };
    let lab = 100;
    let cruxStatus = 200;
    const vendorRequest = vi.fn<HttpService['request']>(async ({ url }) => {
        if (url.includes(':queryHistoryRecord') && cruxStatus !== 200) return webResponse(url, '', cruxStatus);
        if (url.includes(':queryHistoryRecord')) return webResponse(url, JSON.stringify({
            record: { collectionPeriods: [period], metrics: {
                cumulative_layout_shift: { percentilesTimeseries: { p75s: ['0.11'] } },
                interaction_to_next_paint: { percentilesTimeseries: { p75s: [null] } },
            } },
        }));
        if (lab > 200) return webResponse(url, '', 429);
        return webResponse(url, JSON.stringify({ lighthouseResult: { categories: { performance: { score: 0.9 } },
            audits: { 'total-blocking-time': { numericValue: lab }, 'interaction-to-next-paint': { numericValue: 50 } },
        } }));
    });
    try {
        const web = await siteFixture();
        const downloadFailure = vi.fn<NonNullable<ExecService['prepareManagedBrowser']>>()
            .mockResolvedValueOnce(resolve('managed-chrome'))
            .mockRejectedValueOnce(new PluginError({ code: 'plugin_exec_managed_browser_unavailable' }));
        const { site, action } = await hostFixture(web.baseUrl, { vendorRequest, localLabExec: {
            prepareManagedBrowser: downloadFailure,
            run: async () => { throw new PluginError({ code: 'plugin_managed_dependency_install_failed' }); },
        } });
        const input = { siteId: site.id, formFactor: 'PHONE' };
        await expect(action('cwv/sync', input)).resolves.toMatchObject({ status: 'synced', periods: 1 });
        await action(SEO_ACTION_IDS.crawlRun, { siteId: site.id, deploymentId: 'one', deploymentObservedAt: 10 });
        await action('cwv/lab-run', { ...input, runner: 'psi', deployId: 'one' });
        lab = 200;
        await action(SEO_ACTION_IDS.crawlRun, { siteId: site.id, deploymentId: 'two', deploymentObservedAt: 20 });
        await expect(action('cwv/lab-run', { ...input, runner: 'psi', deployId: 'two' })).resolves.toMatchObject({
            status: 'measured', run: { metrics: { tbt: 200 } }, diff: { previousDeployId: 'one', metrics: { tbt: 100 } },
        });
        await action(SEO_ACTION_IDS.crawlRun, { siteId: site.id, deploymentId: 'unmeasured', deploymentObservedAt: 30 });
        await action(SEO_ACTION_IDS.crawlRun, { siteId: site.id, deploymentId: 'four', deploymentObservedAt: 40 });
        lab = 180;
        await expect(action('cwv/lab-run', { ...input, runner: 'psi' })).resolves.toMatchObject({
            status: 'measured', run: { deployId: 'four', metrics: { tbt: 180 } }, diff: null,
        });
        lab = 300;
        // Google gives a call without a key no quota, so waiting never helps it.
        await expect(action('cwv/lab-run', { ...input, runner: 'psi' })).resolves.toEqual({ status: 'unavailable', cause: 'psi_key_required' });
        vi.stubEnv('HAPPIER_SEO_PSI_API_KEY', 'fixture-key');
        await expect(action('cwv/lab-run', { ...input, runner: 'psi' })).resolves.toMatchObject({ status: 'rate_limited' });
        const result = await action('cwv/read', input) as { lab: { metrics: Record<string, unknown> }[] };
        expect(result).toMatchObject({ field: [{ start: '2026-10-04', end: '2026-10-31', cls: 0.11, inp: null }] });
        expect(result.lab).toHaveLength(3);
        expect(result.lab[0].metrics).not.toHaveProperty('inp');
        cruxStatus = 404;
        await expect(action('cwv/crux-sync', { ...input, scope: 'url' })).resolves.toEqual({ status: 'no_field_data' });
        cruxStatus = 429;
        await expect(action('cwv/crux-sync', input)).resolves.toEqual({ status: 'rate_limited' });
        await expect(action('cwv/lab-run', { ...input, runner: 'local' })).resolves.toEqual({
            status: 'unavailable', cause: 'lighthouse_missing',
        });
        await expect(action('cwv/lab-run', { ...input, runner: 'local' })).resolves.toEqual({
            status: 'unavailable', cause: 'chrome_missing',
        });
        expect(vendorRequest).toHaveBeenCalledTimes(8);
    } finally { vi.unstubAllEnvs(); }
});

it('does not admit a Machine-only history writer after Cloud cutover', async () => {
    const { site, action } = await hostFixture(fixtureOrigin, { cloudPlacement: true });
    await expect(action('cwv/lab-run', { siteId: site.id, formFactor: 'PHONE', runner: 'local' }))
        .rejects.toMatchObject({ code: 'seo_history_machine_unavailable' });
});

it('retains the independent medians of three local Lighthouse passes with the latest known deploy', async () => {
    const web = await siteFixture();
    const audits = ['largest-contentful-paint', 'total-blocking-time', 'cumulative-layout-shift',
        'first-contentful-paint', 'speed-index', 'server-response-time', 'interaction-to-next-paint'];
    const values = [[3600, 100, 0.3, 500, 3000, 350, 50], [1200, 80, 0.1, 200, 2000, 200, 60],
        [2100, 400, 0.2, 300, 4500, 950, 70]];
    const managedChrome = resolve('managed-chrome');
    const prepareManagedBrowser = vi.fn<NonNullable<ExecService['prepareManagedBrowser']>>().mockResolvedValue(managedChrome);
    const run = vi.fn<ExecService['run']>(async ({ executable, args, cwd, env }) => {
        expect(executable).toEqual({ kind: 'managedDependency', id: 'lighthouse' });
        expect(env).toMatchObject({ CHROME_PATH: managedChrome, TMPDIR: cwd, TEMP: cwd, TMP: cwd });
        const index = run.mock.calls.length - 1;
        const outputPath = args?.find(flag => flag.startsWith('--output-path='))?.slice('--output-path='.length);
        if (!outputPath) throw new Error('Missing Lighthouse report path');
        await writeFile(outputPath, JSON.stringify({
            audits: Object.fromEntries(audits.map((id, i) => [id, { numericValue: values[index]![i] }])),
        }));
        return {
            termination: { observed: { kind: 'exit', exitCode: 0 }, requestedBy: { kind: 'none' } },
            stdout: new Uint8Array(), stderr: new Uint8Array(), stdoutTruncated: false, stderrTruncated: false,
        } satisfies PluginProcessResult;
    });
    const { site, action } = await hostFixture(web.baseUrl, { localLabExec: { prepareManagedBrowser, run } });
    await action('crawls/run', { siteId: site.id, deploymentId: 'old', deploymentObservedAt: 10 });
    await action('crawls/run', { siteId: site.id, deploymentId: 'latest', deploymentObservedAt: 20 });
    await action('crawls/run', { siteId: site.id, deploymentId: 'redelivered-old', deploymentObservedAt: 5 });
    const input = { siteId: site.id, runner: 'local', formFactor: 'DESKTOP' };
    const measured = await action('cwv/lab-run', input) as { run: { metrics: Record<string, unknown> } };
    expect(measured).toMatchObject({ status: 'measured', run: {
        source: 'local', deployId: 'latest', commitSha: 'commit-sha',
        metrics: { lcp: 2100, tbt: 100, cls: 0.2, fcp: 300, si: 3000, ttfb: 350 },
    } });
    expect(measured.run.metrics).not.toHaveProperty('inp');
    expect(run).toHaveBeenCalledTimes(3);
    const cwd = run.mock.calls[0]?.[0].cwd;
    if (typeof cwd !== 'string') throw new Error('Missing Lighthouse scratch directory');
    await expect(stat(cwd)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(action('cwv/read', { siteId: site.id, formFactor: 'DESKTOP' })).resolves.toMatchObject({ lab: [measured.run] });
});

it('reopens retained Speed history from Cloud with the source Machine unavailable', async () => {
    vi.stubEnv('HAPPIER_SEO_CRUX_API_KEY', 'fixture-key');
    vi.spyOn(resolver, 'lookup').mockResolvedValue([publicAddress]);
    const vendorRequest = vi.fn<HttpService['request']>(async ({ url }) => {
        if (url.includes(':queryHistoryRecord')) return webResponse(url, JSON.stringify({ record: {
            collectionPeriods: [{ firstDate: { year: 2026, month: 10, day: 4 }, lastDate: { year: 2026, month: 10, day: 31 } }],
            metrics: { interaction_to_next_paint: { percentilesTimeseries: { p75s: [140] } } },
        } }));
        return webResponse(url, JSON.stringify({ lighthouseResult: {
            lighthouseVersion: '13.0.0', audits: { 'total-blocking-time': { numericValue: 70 } },
        } }));
    });
    try {
        const { site, host, action, placementState } = await hostFixture(fixtureOrigin, { vendorRequest });
        const input = { siteId: site.id, url: '/article', formFactor: 'PHONE' } as const;
        await action(SEO_ACTION_IDS.cwvSync, input);
        await action(SEO_ACTION_IDS.cwvLabRun, { ...input, runner: 'psi', deployId: 'post-move-history' });
        await action(SEO_ACTION_IDS.cwvLabRun, { ...input, url: '/different-page', runner: 'psi' });
        await action(SEO_ACTION_IDS.cwvLabRun, { ...input, formFactor: 'DESKTOP', runner: 'psi' });
        const retained = await action(SEO_ACTION_IDS.cwvRead, input);
        expect(retained).toMatchObject({ scope: 'origin', formFactor: 'PHONE', field: [{ inp: 140 }],
            lab: [{ source: 'psi', strategy: 'mobile', deployId: 'post-move-history', metrics: { tbt: 70 } }] });

        const rows: GrowthRow[] = [];
        for (const table of ['cwv_crux_weekly', 'cwv_lab_runs']) {
            const result = await action(SEO_ACTION_IDS.historyExport,
                { siteId: site.id, expectedMachineId: 'history', table, after: null }) as { rows: GrowthRow[] };
            rows.push(...result.rows);
        }
        placementState.cloud = true;
        const listSiteRows = vi.fn<GrowthPlacementService['listSiteRows']>(async (siteId, kind, page) => {
            expect(siteId).toBe(site.id);
            return rows.filter(row => row.kind === kind && (page.idPrefix === undefined || row.id.startsWith(page.idPrefix)));
        });
        const execute = vi.fn(async () => { throw new PluginError({ code: 'machine_target_unavailable' }); });
        const offline = { surface: 'ui' as const, requesterAccount: { accountId: 'requester' }, services: {
            actions: { execute }, growthPlacement: { async read() { return { revision: 3, placement: { kind: 'cloud' as const } }; },
                listSiteRows },
        } as unknown as PluginTestServicesFixture };
        await expect(host.invokeAction(SEO_ACTION_IDS.cwvRead, input, offline)).resolves.toEqual(retained);
        expect(execute).not.toHaveBeenCalled();
        expect(vendorRequest).toHaveBeenCalledTimes(4);
    } finally { vi.unstubAllEnvs(); }
});

it('reopens retained Speed and records a fresh Cloud sample with the source Machine unavailable', async () => {
    vi.stubEnv('HAPPIER_SEO_CRUX_API_KEY', 'fixture-key');
    const lookup = vi.spyOn(resolver, 'lookup').mockResolvedValue([publicAddress]);
    let fresh = false;
    const vendorRequest = vi.fn<HttpService['request']>(async ({ url }) => {
        if (url.includes(':queryHistoryRecord')) return webResponse(url, JSON.stringify({ record: {
            collectionPeriods: [fresh
                ? { firstDate: { year: 2026, month: 11, day: 1 }, lastDate: { year: 2026, month: 11, day: 28 } }
                : { firstDate: { year: 2026, month: 10, day: 4 }, lastDate: { year: 2026, month: 10, day: 31 } }],
            metrics: { interaction_to_next_paint: { percentilesTimeseries: { p75s: [fresh ? 210 : 140] } } },
        } }));
        return webResponse(url, JSON.stringify({ lighthouseResult: {
            lighthouseVersion: '13.0.0', audits: { 'total-blocking-time': { numericValue: fresh ? 100 : 70 } },
        } }));
    });
    try {
        const { site, host, action, placementState } = await hostFixture(fixtureOrigin, { vendorRequest });
        const input = { siteId: site.id, url: '/article', formFactor: 'PHONE' } as const;
        await action(SEO_ACTION_IDS.cwvSync, input);
        await action(SEO_ACTION_IDS.cwvLabRun, { ...input, runner: 'psi', deployId: 'post-move-history' });
        await action(SEO_ACTION_IDS.cwvLabRun, { ...input, url: '/different-page', runner: 'psi' });
        await action(SEO_ACTION_IDS.cwvLabRun, { ...input, formFactor: 'DESKTOP', runner: 'psi' });
        const retained = await action(SEO_ACTION_IDS.cwvRead, input);
        expect(retained).toMatchObject({ scope: 'origin', formFactor: 'PHONE', field: [{ inp: 140 }],
            lab: [{ source: 'psi', strategy: 'mobile', deployId: 'post-move-history', metrics: { tbt: 70 } }] });

        const rows: GrowthRow[] = [];
        for (const table of ['cwv_crux_weekly', 'cwv_lab_runs']) {
            const result = await action(SEO_ACTION_IDS.historyExport,
                { siteId: site.id, expectedMachineId: 'history', table, after: null }) as { rows: GrowthRow[] };
            rows.push(...result.rows);
        }
        placementState.cloud = true;
        const listSiteRows = vi.fn<GrowthPlacementService['listSiteRows']>(async (siteId, kind, page) => {
            expect(siteId).toBe(site.id);
            if ('ids' in page) return rows.filter(row => row.kind === kind && page.ids.includes(row.id));
            return rows.filter(row => row.kind === kind && (page.idPrefix === undefined || row.id.startsWith(page.idPrefix))
                && (page.afterId === undefined || row.id > page.afterId)).slice(0, page.take);
        });
        const measureSpeed = vi.fn<NonNullable<GrowthPlacementService['measureSpeed']>>(async (id, input, options) => {
            expect(id).toBe(site.id);
            return measureHostedSpeed({ siteId: id, input, request: vendorRequest, key: 'fixture-key',
                history: { listSiteRows }, signal: options?.signal ?? new AbortController().signal,
                async persist(samples) {
                    for (const sample of samples) {
                        const index = rows.findIndex(row => row.kind === sample.kind && row.id === sample.id);
                        if (index >= 0) rows[index] = sample;
                        else rows.push(sample);
                    }
                },
            });
        });
        const execute = vi.fn(async () => { throw new PluginError({ code: 'machine_target_unavailable' }); });
        const offline = { surface: 'ui' as const, requesterAccount: { accountId: 'requester' }, services: {
            actions: { execute }, growthPlacement: { async read() { return { revision: 3, placement: { kind: 'cloud' as const } }; },
                listSiteRows, measureSpeed },
        } as unknown as PluginTestServicesFixture };
        await expect(host.invokeAction(SEO_ACTION_IDS.cwvRead, input, offline)).resolves.toEqual(retained);
        expect(vendorRequest).toHaveBeenCalledTimes(4);
        fresh = true;
        await expect(host.invokeAction(SEO_ACTION_IDS.cwvLabRun,
            { ...input, runner: 'psi', deployId: 'fresh-cloud-measurement' }, offline)).resolves.toMatchObject({ status: 'measured',
            run: { source: 'psi', deployId: 'fresh-cloud-measurement', metrics: { tbt: 100 } } });
        await expect(host.invokeAction(SEO_ACTION_IDS.cwvSync, input, offline)).resolves.toMatchObject({ status: 'synced', periods: 1 });
        await expect(host.invokeAction(SEO_ACTION_IDS.cwvRead, input, offline)).resolves.toMatchObject({
            field: expect.arrayContaining([expect.objectContaining({ inp: 140 }), expect.objectContaining({ inp: 210 })]),
            lab: expect.arrayContaining([expect.objectContaining({ deployId: 'post-move-history' }),
                expect.objectContaining({ deployId: 'fresh-cloud-measurement' })]),
        });
        expect(execute).not.toHaveBeenCalled();
        expect(vendorRequest).toHaveBeenCalledTimes(6);
        expect(measureSpeed).toHaveBeenCalledTimes(2);
        expect(lookup).toHaveBeenCalledTimes(6);
    } finally { vi.unstubAllEnvs(); }
});

it('groups straight and curly apostrophes and quotes under the same tracked keyword', () => {
    const rows = [
        { keyword: '"Don\u2019t stop"', url: fixtureOrigin + '/one', impressions: 95 },
        { keyword: '\u201cDon\u2018t stop\u201d', url: fixtureOrigin + '/two', impressions: 1 },
    ];
    expect(keywordCannibalization(rows, new Set(['"don\'t stop"']))).toMatchObject([
        { code: 'gsc_keyword_cannibalization', urls: rows.map(row => row.url) },
    ]);
});

it('reuses Account keywords with a site-specific optional target and consumes observed HTML on audit', async () => {
    const web = await siteFixture();
    const { site, action } = await hostFixture(web.baseUrl);
    const saved = await action('keywords/save', { name: 'Terms', terms: [{ id: 'term', keyword: 'searchable', priority: 1, source: 'manual' }],
        siteId: site.id, targets: [{ termId: 'term', targetUrl: '/' }] }) as { list: { id: string } };
    await expect(action('keywords/list', {})).resolves.toMatchObject({ items: [{ id: saved.list.id, terms: [{ keyword: 'searchable' }] }] });
    await expect(action('keywords/list', { siteId: site.id })).resolves.toMatchObject({ items: [{
        id: saved.list.id, terms: [{ keyword: 'searchable', targetUrl: web.baseUrl + '/' }],
    }] });
    await action('crawls/run', { siteId: site.id });
    await expect(action('audit/run', { siteId: site.id })).resolves.toMatchObject({ findings: expect.arrayContaining([
        expect.objectContaining({ code: 'target_keyword_missing', message: expect.stringContaining('title') }),
    ]) });
    await expect(action('keywords/remove', { listId: saved.list.id })).resolves.toMatchObject({ removed: true });
});

it('updates only the selected Site when attaching an Account keyword list from a stale read', async () => {
    const { services, sqlite } = storageAndHttpFixture(fixtureOrigin);
    const db = sqlite.db;
    await db.execute(`CREATE TABLE account_test_rows (
        collection TEXT NOT NULL, rowId TEXT NOT NULL, revision INTEGER NOT NULL, value TEXT NOT NULL,
        PRIMARY KEY (collection, rowId)
    )`);
    const host = await createSeoTestHost({ ...services, storage: { ...services.storage,
        account: { collection: ({ id }: { id: string }) => ({
            async get(rowId: string) {
                const [row] = await db.query<{ revision: number; value: string }>(
                    'SELECT revision, value FROM account_test_rows WHERE collection = ? AND rowId = ?', [id, rowId]);
                return row ? { rowId, revision: row.revision, value: JSON.parse(row.value) } : null;
            },
            async put(value: Record<string, JsonValue>, { expectedRevision }: { expectedRevision: number | 'absent' }) {
                const rowId = String(value.id);
                const revision = expectedRevision === 'absent' ? 1 : expectedRevision + 1;
                const serialized = JSON.stringify(value);
                if (expectedRevision === 'absent') {
                    await db.execute('INSERT INTO account_test_rows VALUES (?, ?, ?, ?)', [id, rowId, revision, serialized]);
                } else {
                    const { changes } = await db.execute(
                        'UPDATE account_test_rows SET revision = ?, value = ? WHERE collection = ? AND rowId = ? AND revision = ?',
                        [revision, serialized, id, rowId, expectedRevision]);
                    if (changes !== 1) throw new Error('Account collection revision conflict');
                }
                return { rowId, revision, value };
            },
        }) },
    } } as unknown as PluginTestServicesFixture);
    const action = (id: string, input: JsonValue) => host.invokeAction(id, input, placement);
    const first = await action(SEO_ACTION_IDS.siteSave, {
        displayName: 'First', baseUrl: fixtureOrigin, homeMachineId: 'history', serverId: 'server',
    }) as { site: { id: string } };
    const second = await action(SEO_ACTION_IDS.siteSave, {
        displayName: 'Second', baseUrl: 'https://other.example', homeMachineId: 'history', serverId: 'server',
    }) as typeof first;
    const original = { id: 'retain', keyword: 'retained phrase', priority: 1, source: 'manual' };
    const stale = await action(SEO_ACTION_IDS.keywordsSave, {
        name: 'Terms', terms: [original], siteId: first.site.id,
        targets: [{ termId: original.id, targetUrl: '/first' }],
    }) as { list: { id: string; name: string; terms: JsonValue[] } };
    const { id: listId, name, terms } = stale.list;
    const currentTerm = { id: 'new', keyword: 'newer phrase', priority: 1, source: 'agent' };
    const updated = await action(SEO_ACTION_IDS.keywordsSave, { listId, name: 'New name', terms: [original, currentTerm] }) as typeof stale;
    const readAccountRow = () => db.query<{ revision: number; value: string }>(
        'SELECT revision, value FROM account_test_rows WHERE collection = ? AND rowId = ?', ['keyword-lists', listId]);
    const current = await readAccountRow();
    const attach = { listId, siteId: second.site.id, targets: [{ termId: original.id, targetUrl: '/second' }] };

    await db.execute(`CREATE TRIGGER refuse_site_edit BEFORE UPDATE ON account_test_rows
        WHEN OLD.collection = 'sites' BEGIN SELECT RAISE(ABORT, 'Site write refused'); END`);
    await expect(action(SEO_ACTION_IDS.keywordsSave, { ...attach, name, terms })).rejects.toThrow();
    expect(await readAccountRow()).toEqual(current);
    await db.execute('DROP TRIGGER refuse_site_edit');

    await expect(action(SEO_ACTION_IDS.keywordsSave, { ...attach, name, terms })).resolves.toEqual(updated);
    await expect(action(SEO_ACTION_IDS.keywordsSave, { ...attach, targets: [
        ...attach.targets, { termId: currentTerm.id, targetUrl: '/newer' },
    ] })).resolves.toEqual(updated);
    expect(await readAccountRow()).toEqual(current);
    await expect(action(SEO_ACTION_IDS.keywordsList, { siteId: first.site.id })).resolves.toMatchObject({
        items: [{ id: listId, terms: [{ id: original.id, targetUrl: fixtureOrigin + '/first' }, { id: currentTerm.id, targetUrl: null }] }],
    });
    await expect(action(SEO_ACTION_IDS.keywordsList, { siteId: second.site.id })).resolves.toMatchObject({
        items: [{ id: listId, terms: [
            { id: original.id, targetUrl: 'https://other.example/second' },
            { id: currentTerm.id, targetUrl: 'https://other.example/newer' },
        ] }],
    });
});

it('saves a DataForSEO term to the current list without replacing Site targets or neighboring terms', async () => {
    const { site, action } = await hostFixture(fixtureOrigin);
    const original = { id: 'mapped', keyword: 'retained phrase', priority: 2, source: 'manual' };
    const { list: { id: listId } } = await action(SEO_ACTION_IDS.keywordsSave, {
        name: 'Research', terms: [original], siteId: site.id,
        targets: [{ termId: original.id, targetUrl: '/retained' }],
    }) as { list: { id: string } };
    const operationId = '00000000-0000-4000-8000-000000000033';
    const append = {
        listId, operation: { kind: 'append', id: operationId },
        terms: [{ id: 'gap-term', keyword: 'competitor phrase', priority: 2, source: 'dataforseo' }],
    };
    const first = await action(SEO_ACTION_IDS.keywordsSave, append) as { insertedTermIds: string[] };
    expect(first.insertedTermIds).toHaveLength(1);
    await expect(action(SEO_ACTION_IDS.keywordsSave, append)).resolves.toMatchObject({ insertedTermIds: [] });
    await expect(action(SEO_ACTION_IDS.keywordsList, { siteId: site.id })).resolves.toMatchObject({
        items: [{ id: listId, terms: [
            { ...original, targetUrl: fixtureOrigin + '/retained' },
            { id: first.insertedTermIds[0], keyword: 'competitor phrase', source: 'dataforseo', targetUrl: null },
        ] }],
    });
});

it('undoes only terms inserted by the selected AI addition against the latest keyword list', async () => {
    const { action } = await hostFixture(fixtureOrigin);
    const original = { id: 'existing', keyword: 'original', priority: 1, source: 'manual' };
    const { list: { id: listId } } = await action(SEO_ACTION_IDS.keywordsSave, {
        name: 'Terms', terms: [original],
    }) as { list: { id: string } };
    const operationA = '00000000-0000-4000-8000-000000000001';
    const operationB = '00000000-0000-4000-8000-000000000002';
    const inserted = await action(SEO_ACTION_IDS.keywordsSave, {
        listId, operation: { kind: 'append', id: operationA },
        terms: [original, { id: 'a', keyword: 'first agent', priority: 1, source: 'agent' }],
    }) as { list: { terms: Record<string, JsonValue>[] }; insertedTermIds: string[] };
    expect(inserted.insertedTermIds).toEqual([inserted.list.terms[1]?.id]);
    const second = await action(SEO_ACTION_IDS.keywordsSave, {
        listId, operation: { kind: 'append', id: operationB },
        terms: [{ id: 'b', keyword: 'second agent', priority: 1, source: 'agent' }],
    }) as typeof inserted;
    await action(SEO_ACTION_IDS.keywordsSave, {
        listId, name: 'Renamed', terms: [
            { ...original, keyword: 'edited original' }, ...second.list.terms.slice(1),
            { id: 'manual', keyword: 'later manual addition', priority: 2, source: 'manual' },
        ],
    });

    await action(SEO_ACTION_IDS.keywordsSave, { listId, operation: { kind: 'undo', id: operationA } });
    await expect(action(SEO_ACTION_IDS.keywordsList)).resolves.toMatchObject({ items: [{
        id: listId, name: 'Renamed', terms: [
            { id: original.id, keyword: 'edited original' },
            { id: second.insertedTermIds[0], keyword: 'second agent' },
            { id: 'manual', keyword: 'later manual addition' },
        ],
    }] });
});

it('reports malformed read-only URL Inspection and retries only on the next explicit read', async () => {
    const inspectedPage = fixtureOrigin + '/article';
    const inspectionResult = { indexStatusResult: { verdict: 'PASS', googleCanonical: inspectedPage } };
    const vendorRequest = vi.fn<HttpService['request']>()
        .mockImplementationOnce(async ({ url }) => webResponse(url, '<not-json>'))
        .mockImplementationOnce(async ({ url }) => webResponse(url, JSON.stringify({ inspectionResult: [] })))
        .mockImplementationOnce(async ({ url }) => webResponse(url, JSON.stringify({ inspectionResult })));
    const { site, action, searchMaterializations } = await hostFixture(fixtureOrigin, { vendorRequest });
    const input = { siteId: site.id, url: inspectedPage,
        connectedAccount: { service: { pluginId: 'happier.seo', localId: 'gsc' }, accountId: 'search' } };
    expect(vendorRequest).not.toHaveBeenCalled();
    expect(searchMaterializations).toHaveLength(0);

    for (const responseCount of [1, 2]) {
        await expect(action(SEO_ACTION_IDS.gscInspect, input)).rejects.toMatchObject({ code: 'gsc_invalid_response' });
        expect(vendorRequest).toHaveBeenCalledTimes(responseCount);
        expect(searchMaterializations).toHaveLength(responseCount);
    }
    await expect(action(SEO_ACTION_IDS.gscInspect, input)).resolves.toEqual({ inspectionResult });
    expect(vendorRequest).toHaveBeenCalledTimes(3);
    expect(searchMaterializations).toHaveLength(3);
    for (const [request] of vendorRequest.mock.calls) {
        expect(request).toMatchObject({ url: 'https://searchconsole.googleapis.com/v1/urlInspection/index:inspect', method: 'POST' });
        expect(JSON.parse(new TextDecoder().decode(request.body))).toEqual({ inspectionUrl: inspectedPage, siteUrl: fixtureOrigin });
    }
});

// Recorded from ssl.bing.com with a made-up key: a refused key is HTTP 400, never 401 or 403.
const bingRefusal = (url: string, code: number) => webResponse(url, JSON.stringify({ ErrorCode: code, Message: 'ERROR!!! Refused' }), 400);

it.each([[3, 'bing_access_denied'], [4, 'rate_limited'], [1, 'bing_unavailable']] as const)(
    'reports Bing error %i as %s', async (providerCode, code) => {
        const connectedAccount = { service: { pluginId: 'happier.seo', localId: 'bing' }, accountId: 'bing-account' };
        const { site, action } = await hostFixture(fixtureOrigin, {
            vendorRequest: vi.fn<HttpService['request']>(async ({ url }) => bingRefusal(url, providerCode)),
            siteOptions: { bingProperty: fixtureOrigin + '/', bingConnectedAccountId: connectedAccount.accountId } });
        await expect(action(SEO_ACTION_IDS.searchSync, { siteId: site.id, source: 'bing', bingAccount: connectedAccount }))
            .rejects.toMatchObject({ code, ...(code === 'bing_unavailable' ? { retryable: true } : {}) });
    });

it('reports an unreachable Bing Webmaster as a retryable provider refusal', async () => {
    const connectedAccount = { service: { pluginId: 'happier.seo', localId: 'bing' }, accountId: 'bing-account' };
    const vendorRequest = vi.fn<HttpService['request']>(async () => { throw new TypeError('fetch failed'); });
    const { site, action } = await hostFixture(fixtureOrigin, {
        vendorRequest,
        siteOptions: { bingProperty: fixtureOrigin + '/', bingConnectedAccountId: connectedAccount.accountId },
    });
    await expect(action(SEO_ACTION_IDS.searchSync, { siteId: site.id, source: 'bing', bingAccount: connectedAccount }))
        .rejects.toMatchObject({ code: 'bing_unavailable', retryable: true });
    expect(vendorRequest).toHaveBeenCalledTimes(3);
});

// 'unreadable' is the web App: Bing sends no CORS headers, so the browser can't read any answer.
it.each(['accepted', 'refused', 'unreadable'] as const)('keeps a Bing key unless Bing refuses it: %s', async (answer) => {
    const mode = bingAccount.runtime.authentication.modes.manual;
    if (mode?.kind !== 'manual') throw new Error('Bing uses a manual key');
    const stored = new Map<string, string>();
    const result = await mode.complete({ fields: { 'api-key': ' pasted-key ' } } as never, {
        signal: new AbortController().signal,
        attemptCredentials: { set: async (key: string, value: string) => { stored.set(key, value); } },
        services: { http: { request: async ({ url }: { url: string }) => {
            if (answer === 'unreadable') throw new TypeError('Failed to fetch');
            return answer === 'accepted' ? webResponse(url, JSON.stringify({ d: [] })) : bingRefusal(url, 3);
        } } },
    } as never);
    expect(result.status).toBe(answer === 'refused' ? 'rejected' : 'connected');
    expect([...stored.values()]).toEqual(answer === 'refused' ? [] : ['pasted-key']);
});

it('keeps Bing observation dates source-specific and inspects the exact URL including its query', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-11-02T18:00:00Z'));
    const inspectionUrl = fixtureOrigin + '/?page=2&sort=recent';
    let latestOnly = false;
    const vendorRequest = vi.fn<HttpService['request']>(async ({ url, method, body }) => {
        if (url.includes('index:inspect') && method === 'POST') {
            return webResponse(url, JSON.stringify({ inspectionResult: { indexStatusResult: { verdict: 'PASS' } } }));
        }
        if (url.endsWith('/searchAnalytics/query') && method === 'POST') {
            const { dimensions } = JSON.parse(new TextDecoder().decode(body));
            const row = (key: string, clicks: number) => ({ keys: [key], clicks, impressions: 5, ctr: clicks / 5, position: 2 });
            const rows = dimensions[0] === 'date' ? [row('2026-10-24', 0), row('2026-10-31', 1)]
                : [row(dimensions[0] === 'page' ? fixtureOrigin + '/' : 'growth', 1)];
            return webResponse(url, JSON.stringify({ rows }));
        }
        const bingDate = (day: number) => `/Date(${Date.UTC(2026, 9, day, 7)}-0700)/`;
        if (url.includes('GetRankAndTrafficStats')) {
            return webResponse(url, JSON.stringify({ d: [{ Date: bingDate(31), Clicks: 2, Impressions: 40 }] }));
        }
        const page = url.includes('GetPageStats');
        const original = page ? fixtureOrigin + '/' : 'growth';
        const data = latestOnly ? [{ Query: page ? fixtureOrigin + '/other' : 'retention', AvgImpressionPosition: 6,
            Date: bingDate(31), Clicks: 3, Impressions: 35 }] : [
            { Query: original, AvgImpressionPosition: 4, Date: bingDate(24), Clicks: 2, Impressions: 30 },
            { Query: original, AvgImpressionPosition: 4, Date: bingDate(31), Clicks: 1, Impressions: 20 },
        ];
        return webResponse(url, JSON.stringify({ d: data }));
    });
    const connectedAccount = { service: { pluginId: 'happier.seo', localId: 'bing' }, accountId: 'bing-account' };
    const { site, action, host, placementState } = await hostFixture(fixtureOrigin, { vendorRequest,
        siteOptions: { bingProperty: fixtureOrigin + '/', bingConnectedAccountId: connectedAccount.accountId } });
    await expect(action(SEO_ACTION_IDS.searchSync, { siteId: site.id, source: 'bing', bingAccount: connectedAccount })).resolves.toMatchObject({ source: 'bing' });
    await expect(action(SEO_ACTION_IDS.searchReport, { siteId: site.id, source: 'bing' })).resolves.toMatchObject({
        source: 'bing', daily: [{ date: '2026-10-31', clicks: 2, impressions: 40 }],
        dimensions: [
            { dimension: 'page', key: fixtureOrigin + '/', windowStart: '2026-10-24', windowEnd: '2026-10-24', incomplete: true, impressions: 30 },
            { dimension: 'page', key: fixtureOrigin + '/', windowStart: '2026-10-31', windowEnd: '2026-10-31', incomplete: true, impressions: 20 },
            { dimension: 'query', key: 'growth', windowStart: '2026-10-24', windowEnd: '2026-10-24', incomplete: true, impressions: 30 },
            { dimension: 'query', key: 'growth', windowStart: '2026-10-31', windowEnd: '2026-10-31', incomplete: true, impressions: 20 },
        ],
    });
    await expect(action(SEO_ACTION_IDS.searchReport, { siteId: site.id, source: 'bing', endDate: '2026-10-24' })).resolves.toMatchObject({
        source: 'bing', daily: [], dimensions: [
            { dimension: 'page', windowStart: '2026-10-24', impressions: 30 },
            { dimension: 'query', windowStart: '2026-10-24', impressions: 30 },
        ],
    });
    latestOnly = true;
    await action(SEO_ACTION_IDS.searchSync, { siteId: site.id, source: 'bing', bingAccount: connectedAccount });
    await expect(action(SEO_ACTION_IDS.searchReport, { siteId: site.id, source: 'bing' })).resolves.toMatchObject({ dimensions: [
        { dimension: 'page', key: fixtureOrigin + '/', windowStart: '2026-10-24', impressions: 30 },
        { dimension: 'page', key: fixtureOrigin + '/other', windowStart: '2026-10-31', impressions: 35 },
        { dimension: 'query', key: 'growth', windowStart: '2026-10-24', impressions: 30 },
        { dimension: 'query', key: 'retention', windowStart: '2026-10-31', impressions: 35 },
    ] });
    await expect(action(SEO_ACTION_IDS.gscInspect, { siteId: site.id, url: inspectionUrl + '#section',
        connectedAccount: { service: { pluginId: 'happier.seo', localId: 'gsc' }, accountId: 'search' },
    })).resolves.toMatchObject({ inspectionResult: { indexStatusResult: { verdict: 'PASS' } } });
    expect(vendorRequest).toHaveBeenCalledTimes(7);
    const [inspection] = vendorRequest.mock.calls.find(([{ url }]) => url.includes('index:inspect'))!;
    expect(JSON.parse(new TextDecoder().decode(inspection.body))).toMatchObject({ inspectionUrl });

    await expect(action(SEO_ACTION_IDS.gscSync, {
        siteId: site.id, connectedAccount: { service: { pluginId: 'happier.seo', localId: 'gsc' }, accountId: 'search' },
    })).resolves.toMatchObject({ latestFinalDate: '2026-10-31', dailyRows: 2 });
    const gscInput = { siteId: site.id, source: 'gsc', startDate: '2026-10-24' } as const;
    await expect(action(SEO_ACTION_IDS.searchReport, gscInput)).resolves.toMatchObject({ source: 'gsc', daily: [
        { date: '2026-10-24', clicks: 0 }, { date: '2026-10-31', clicks: 1 },
    ], dimensions: [expect.objectContaining({ dimension: 'page', incomplete: false }),
        expect.objectContaining({ dimension: 'query', incomplete: false })] });
    const bingInput = { siteId: site.id, source: 'bing', endDate: '2026-10-24' } as const;
    const retained = await action(SEO_ACTION_IDS.searchReport, bingInput);
    const rows: GrowthRow[] = [];
    for (const table of ['search_daily', 'search_dimensions']) {
        const page = await action(SEO_ACTION_IDS.historyExport,
            { siteId: site.id, expectedMachineId: 'history', table, after: null }) as { rows: GrowthRow[] };
        rows.push(...page.rows);
    }
    placementState.cloud = true;
    const execute = vi.fn(async () => { throw new PluginError({ code: 'machine_target_unavailable' }); });
    rows.push(
        { kind: 'gscDay', id: `${fixtureOrigin}:2026-10-31`, value: { property: fixtureOrigin, date: '2026-10-31', clicks: 4, impressions: 8, ctr: 0.5, position: 2 } },
        { kind: 'gscDimension', id: 'page', value: { property: fixtureOrigin, dimension: 'page', key: fixtureOrigin + '/',
            windowStart: '2026-10-24', windowEnd: '2026-10-31', clicks: 4, impressions: 8, ctr: 0.5, position: 2 } },
    );
    const listSiteRows: GrowthPlacementService['listSiteRows'] = async (siteId, kind, page) => {
        expect(siteId).toBe(site.id);
        if ('ids' in page) return rows.filter(row => row.kind === kind && page.ids.includes(row.id));
        return rows.filter(row => row.kind === kind && (page.idPrefix === undefined || row.id.startsWith(page.idPrefix)));
    };
    const offline = { surface: 'ui' as const, requesterAccount: { accountId: 'requester' }, services: {
        actions: { execute }, growthPlacement: { async read() { return { revision: 3, placement: { kind: 'cloud' as const } }; },
            listSiteRows },
    } as unknown as PluginTestServicesFixture };
    await expect(host.invokeAction(SEO_ACTION_IDS.searchReport, bingInput, offline)).resolves.toEqual(retained);
    await expect(host.invokeAction(SEO_ACTION_IDS.searchReport, gscInput, offline))
        .resolves.toMatchObject({ source: 'gsc', daily: [
            { date: '2026-10-24', clicks: 0 }, { date: '2026-10-31', clicks: 4 },
        ], dimensions: expect.arrayContaining([expect.objectContaining({ dimension: 'page', windowStart: '2026-10-24',
            windowEnd: '2026-10-31', clicks: 4, incomplete: false })]) });
    await expect(host.invokeAction(SEO_ACTION_IDS.gscReport, { siteId: site.id }, offline))
        .resolves.toMatchObject({ latestFinalDate: '2026-10-31', daily: [
            { date: '2026-10-24', clicks: 0 }, { date: '2026-10-31', clicks: 4 },
        ] });
    expect(execute).not.toHaveBeenCalled();
    expect(vendorRequest).toHaveBeenCalledTimes(10);
});

it('moves Bing history to Cloud and syncs a new day through the selected account with the history Machine offline', async () => {
    const baseUrl = 'https://bing-move.example';
    const { cloud, rows, placementService } = movableHistoryFixture();
    const connectedAccount = { service: { pluginId: 'happier.seo', localId: 'bing' }, accountId: 'bing-account' };
    let day = 23;
    const vendorRequest = vi.fn<HttpService['request']>(async ({ url }) => {
        const dim = url.includes('GetPageStats') ? `${baseUrl}/guide` : 'growth';
        const Date = `2026-12-${day}`;
        return webResponse(url, JSON.stringify({ d: [{ Date, Query: dim, Clicks: day - 20, Impressions: 40 }] }));
    });
    const writeBingObservation = vi.fn<NonNullable<GrowthPlacementService['writeBingObservation']>>(async (id, revision, observation) => {
        expect(await placementService.read(id)).toEqual({ revision, placement: cloud });
        rows.push(...projectHostedBingObservation(id, observation, Date.now()).rows);
        return { ok: true };
    });
    const { site, action, mountedAction, host } = await hostFixture(baseUrl, { vendorRequest,
        growthPlacementService: { ...placementService, writeBingObservation },
        siteOptions: { bingProperty: `${baseUrl}/`, bingConnectedAccountId: connectedAccount.accountId } });
    const sync = { siteId: site.id, source: 'bing', bingAccount: connectedAccount } as const;
    await action(SEO_ACTION_IDS.searchSync, sync);
    await expect(mountedAction(SEO_ACTION_IDS.siteMove, { siteId: site.id, destination: cloud }))
        .resolves.toMatchObject({ placement: cloud, revision: 3 });
    day = 24;
    vendorRequest.mockClear();
    const otherMachine = { ...placement, surface: 'ui' as const,
        chosenMachine: { machineId: 'connected-account-host', installationId: 'fixture' } };
    await expect(host.invokeAction(SEO_ACTION_IDS.searchSync, sync, otherMachine))
        .resolves.toEqual({ source: 'bing', dailyRows: 1, dimensionRows: 2 });
    expect(vendorRequest.mock.calls.map(([{ url }]) => new URL(url).pathname.split('/').at(-1)).sort())
        .toEqual(['GetPageStats', 'GetQueryStats', 'GetRankAndTrafficStats']);
    expect(writeBingObservation).toHaveBeenCalledOnce();
    await expect(host.invokeAction(SEO_ACTION_IDS.searchReport, { siteId: site.id, source: 'bing' }, {
        surface: 'ui', requesterAccount: placement.requesterAccount,
    })).resolves.toMatchObject({ daily: [{ date: '2026-12-23', clicks: 3 }, { date: '2026-12-24', clicks: 4 }] });
});

it('compares retained Bing daily totals in the same deploy windows on Machine and Cloud', async () => {
    const web = await siteFixture();
    const { cloud, placementService } = movableHistoryFixture();
    const connectedAccount = { service: { pluginId: 'happier.seo', localId: 'bing' }, accountId: 'bing-account' };
    let omitDay = true;
    const vendorRequest = vi.fn<HttpService['request']>(async ({ url }) => {
        const d = url.includes('GetRankAndTrafficStats') ? Array.from({ length: 14 }, (_, index) => ({
            Date: `2026-11-${String(index + 1).padStart(2, '0')}`,
            Clicks: index < 7 ? 0 : 2, Impressions: index < 7 ? 10 : 20,
        })).filter(row => !omitDay || row.Date !== '2026-11-02') : [];
        return webResponse(url, JSON.stringify({ d }));
    });
    const { site, action, mountedAction } = await hostFixture(web.baseUrl, { vendorRequest,
        growthPlacementService: placementService, siteOptions: {
            gscProperty: null, gscConnectedAccountId: null,
            bingProperty: `${web.baseUrl}/`, bingConnectedAccountId: connectedAccount.accountId,
        } });
    const { crawlId } = await action(SEO_ACTION_IDS.crawlRun, {
        siteId: site.id, deploymentId: 'eligible', deploymentObservedAt: Date.UTC(2026, 10, 8, 18),
    }) as { crawlId: string };
    const sync = () => action(SEO_ACTION_IDS.searchSync, { siteId: site.id, source: 'bing', bingAccount: connectedAccount });
    const report = () => action(SEO_ACTION_IDS.gscReport, { siteId: site.id, compareDeployCrawlId: crawlId, comparisonOnly: true });
    await sync();
    await expect(report()).resolves.toMatchObject({ bingDeployComparison: { status: 'insufficient_data' } });
    omitDay = false;
    await sync();
    const expected = { bingDeployComparison: { status: 'comparable',
        before: { startDate: '2026-11-01', endDate: '2026-11-07', clicks: 0, impressions: 70 },
        after: { startDate: '2026-11-08', endDate: '2026-11-14', clicks: 14, impressions: 140 },
    } };
    vendorRequest.mockClear();
    await expect(report()).resolves.toMatchObject(expected);
    await mountedAction(SEO_ACTION_IDS.siteMove, { siteId: site.id, destination: cloud });
    await expect(report()).resolves.toMatchObject(expected);
    expect(vendorRequest).not.toHaveBeenCalled();
});

it('preserves older search observations while adding provider identity', async () => {
    const sqlite = createCaptureSqliteFixture();
    disposals.push(sqlite.close);
    const [initial, ...updates] = seoDatabase.migrations;
    await initial.up(sqlite.db);
    await sqlite.db.execute('INSERT INTO gsc_daily VALUES (?,?,?,?,?,?,?)', ['old', '2025-11-20', 1, 50, 0.02, 11, 100]);
    await sqlite.db.execute('INSERT INTO gsc_dimensions VALUES (?,?,?,?,?,?,?,?,?,?,?)',
        ['old', 'query', 'growth', 1, 50, 0.02, 11, '2025-10-24', '2025-11-20', 0, 100]);
    for (const update of updates) await update.up(sqlite.db);
    await expect(sqlite.db.query('SELECT source,date,clicks FROM search_daily')).resolves.toEqual([
        { source: 'gsc', date: '2025-11-20', clicks: 1 },
    ]);
    await expect(sqlite.db.query('SELECT source,key,window_end FROM search_dimensions')).resolves.toEqual([
        { source: 'gsc', key: 'growth', window_end: '2025-11-20' },
    ]);
});

it('writes editable deploy takeaways and preserves missing evidence as insufficient', async () => {
    const web = await siteFixture();
    const { site, action, artifacts } = await hostFixture(web.baseUrl);
    const day = 86_400_000;
    await action('crawls/run', { siteId: site.id, deploymentId: 'baseline', deploymentObservedAt: Date.now() - 40 * day });
    web.regress();
    await action('crawls/run', { siteId: site.id, deploymentId: 'eligible', deploymentObservedAt: Date.now() - 21 * day });
    await expect(action('deploy-impact/learn', { siteId: site.id })).resolves.toMatchObject({
        status: 'written', insufficientSample: true,
    });
    expect(artifacts).toEqual([{ header: { kind: 'markdown', title: 'Deploy impact · Site' },
        body: expect.stringContaining('There is not enough data yet') }]);
    const { body } = artifacts[0] as { body: string };
    expect(body).toContain('eligible');
    // Pages without numbers are one sentence, not two refusals under each address.
    expect(body.match(/too little data to compare yet/g)).toHaveLength(1);
    expect(body).not.toMatch(/\d{4}-\d{2}-\d{2}|UTC|insufficient/i);
});

it('uses retained body, title, and CrUX evidence in Machine and scheduled Cloud deploy learning', async ({ onTestFinished }) => {
    vi.stubEnv('HAPPIER_SEO_CRUX_API_KEY', 'fixture-key');
    onTestFinished(() => vi.unstubAllEnvs());
    const { readCloudDeployLearningDocument } = await import('./deployLearning.js');
    vi.spyOn(resolver, 'lookup').mockResolvedValue([publicAddress]);
    const pages = ['/', '/body-edit', '/title-edit', '/unchanged'];
    let changed = false;
    const request: HttpService['request'] = async ({ url }) => {
        const { pathname } = new URL(url);
        if (pathname === '/robots.txt') return webResponse(url, '');
        if (pathname === '/sitemap.xml') return webResponse(url, '<urlset>' + pages.map(path =>
            '<url><loc>' + fixtureOrigin + path + '</loc></url>').join('') + '</urlset>');
        if (pathname === '/llms.txt') return webResponse(url, '', 404);
        const title = changed && pathname === '/title-edit' ? 'New title' : 'Original title';
        const body = changed && pathname === '/body-edit' ? 'Updated body paragraphs' : 'Original body paragraphs';
        return webResponse(url, '<html><title>' + title + '</title><main>' + body + '</main></html>');
    };
    const vendorRequest = vi.fn<HttpService['request']>(async ({ url }) => webResponse(url, JSON.stringify({
        record: { collectionPeriods: [{ firstDate: { year: 2026, month: 10, day: 4 }, lastDate: { year: 2026, month: 10, day: 31 } }],
            metrics: { largest_contentful_paint: { percentilesTimeseries: { p75s: [2400] } } },
        },
    })));
    const { cloud, placementService, rows } = movableHistoryFixture();
    const { site, action, artifacts, mountedAction } = await hostFixture(fixtureOrigin, { request, vendorRequest, growthPlacementService: placementService });
    const now = Date.now();
    const day = 86_400_000;
    await action('crawls/run', { siteId: site.id, deploymentId: 'baseline', deploymentObservedAt: now - 40 * day });
    changed = true;
    const crawl = await action('crawls/run', {
        siteId: site.id, deploymentId: 'eligible', deploymentObservedAt: now - 21 * day,
    }) as { crawlId: string };
    await expect(action('cwv/sync', { siteId: site.id })).resolves.toMatchObject({ status: 'synced', periods: 1 });
    vendorRequest.mockClear();
    await expect(action('deploy-impact/learn', { siteId: site.id })).resolves.toMatchObject({ changedPages: 2 });
    expect(artifacts[0]).toMatchObject({ body: expect.stringContaining(fixtureOrigin + '/body-edit') });
    const retainedPeriod = '\n- Chrome users’ speed (CrUX), Oct 4 – Oct 31, all devices: LCP 2,400 ms.';
    expect(artifacts[0]).toMatchObject({ body: expect.stringContaining(retainedPeriod) });
    const publicDiff = await action('crawls/diff', { siteId: site.id, crawlId: crawl.crawlId }) as {
        changes: Array<{ url: string; code: string }>;
    };
    expect(publicDiff.changes.filter(change => change.code !== 'ttfb_changed').map(({ url, code }) => ({ url, code })))
        .toEqual([{ url: fixtureOrigin + '/title-edit', code: 'title_changed' }]);

    await action('crawls/run', { siteId: site.id, deploymentId: 'unchanged-html', deploymentObservedAt: now - 18 * day });
    const retainedEvidence = expect.objectContaining({
        deploymentId: 'unchanged-html', pages: [], chromeUsers: expect.objectContaining({
            status: 'read', period: expect.objectContaining({ lcp: 2400 }),
        }),
    });
    await expect(action('deploy-impact/learn', { siteId: site.id })).resolves.toMatchObject({
        changedPages: 2, deploys: expect.arrayContaining([retainedEvidence]),
    });

    await expect(mountedAction(SEO_ACTION_IDS.siteMove, { siteId: site.id, destination: cloud })).resolves.toMatchObject({ placement: cloud });
    expect(rows.some(row => row.kind === 'seoHistory')).toBe(true);
    const report = await readCloudDeployLearningDocument({ siteId: site.id, history: placementService, invokedAtMs: now,
        signal: new AbortController().signal });
    expect(report).toMatchObject({ changedPages: 2, markdown: expect.stringContaining(fixtureOrigin + '/body-edit') });
    expect(report!.markdown).toContain(fixtureOrigin + '/title-edit');
    expect(report!.markdown).not.toContain(fixtureOrigin + '/unchanged');
    expect(report!.markdown).toContain(retainedPeriod);
    expect(report!.deploys).toEqual(expect.arrayContaining([retainedEvidence]));
    expect(vendorRequest).not.toHaveBeenCalled();
});

it.each(['hosted', 'local collector', 'remote collector'] as const)('compares the %s site goal before and after a deployment in its takeaways', async source => {
    const web = await siteFixture();
    const { site, action, artifacts, services, host } = await hostFixture(web.baseUrl, {
        siteOptions: { environmentId: 'production', conversionGoalEvent: 'signup' } });
    const day = 86_400_000;
    const deployedAt = Date.now() - 21 * day;
    await action('crawls/run', { siteId: site.id, deploymentId: 'baseline', deploymentObservedAt: Date.now() - 40 * day });
    web.regress();
    await action('crawls/run', { siteId: site.id, deploymentId: 'eligible', deploymentObservedAt: deployedAt });
    const execute = services.actions.execute;
    const query = vi.fn((input: JsonValue) => {
        const { since, event } = input as { since: number; event: string };
        expect(event).toBe('signup');
        return { totalEvents: since < deployedAt ? 3 : 11, uniqueActors: null, buckets: [] };
    });
    const field = vi.fn((input: JsonValue) => {
        const { since, until } = input as { since: number; until: number };
        expect(input).toMatchObject({ environmentId: 'production', groupBy: 'window' });
        expect(until - since).toBe(14 * day);
        return { hasMore: false, rows: [
            { at: since, path: null, deploymentId: null, metric: 'LCP', p75: since < deployedAt ? 3000 : 2000, samples: 12 },
            { at: since, path: null, deploymentId: null, metric: 'CLS', p75: 0, samples: 9 },
        ] };
    });
    const collector = source === 'remote collector' ? 'collector-b' : placement.chosenMachine.machineId;
    let refusal: 'machine_offline' | 'events_disabled' | null = null;
    vi.spyOn(services.actions, 'execute').mockImplementation(async (ref: string | { localId: string }, input: JsonValue, options?: { machineId?: string; machineAvailability?: 'current' }) => {
        if (ref === 'deployments.environments.get') return { ok: true, environment: {
            telemetryPlacement: source === 'hosted' ? 'hosted' : 'machine',
            ...(source === 'hosted' ? {} : { telemetryMachineId: collector }),
        } } as never;
        if (source === 'hosted' && ref === 'deployments.environments.analytics.query') {
            const { operation, input: window } = input as { operation: string; input: JsonValue };
            return { ok: true, result: (operation === 'webVitals' ? field : query)(window) } as never;
        }
        if (typeof ref !== 'string' && ref.localId === SEO_ACTION_IDS.collectorAnalyticsRead) {
            expect(options?.machineId).toBeUndefined();
            return await host.invokeAction(ref.localId, input, { surface: 'plugin', requesterAccount: placement.requesterAccount }) as never;
        }
        if (source !== 'hosted' && typeof ref !== 'string' && ['events/trend', 'events/web-vitals'].includes(ref.localId)) {
            const target = options?.machineId ?? placement.chosenMachine.machineId;
            if (target !== collector) throw new PluginError({ code: 'machine_unavailable' });
            expect(options?.machineAvailability).toBe('current');
            if (refusal) throw new PluginError({ code: refusal });
            return (ref.localId === 'events/trend' ? query : field)(input) as never;
        }
        return execute(ref, input) as never;
    });
    await expect(action('deploy-impact/learn', { siteId: site.id })).resolves.toMatchObject({ status: 'written', insufficientSample: false });
    expect(artifacts[0]).toMatchObject({ body: expect.stringContaining('signup 3 → 11') });
    expect(artifacts[0]).not.toMatchObject({ body: expect.stringContaining('evidence is unavailable') });
    expect(query).toHaveBeenCalledTimes(2);
    expect(field).toHaveBeenCalledTimes(2);
    expect(artifacts[0]).toMatchObject({ body: expect.stringContaining('LCP p75: 3,000 ms (12 samples) → 2,000 ms (12 samples)') });
    expect(artifacts[0]).toMatchObject({ body: expect.stringContaining('CLS p75: 0 (9 samples) → 0 (9 samples)') });
    expect(artifacts[0]).toMatchObject({ body: expect.stringContaining('INP p75: not enough visits yet') });
    if (source === 'remote collector') {
        refusal = 'machine_offline';
        // The Agent keeps the exact cause; the document says it in words.
        await expect(action('deploy-impact/learn', { siteId: site.id })).resolves.toMatchObject({
            status: 'written', insufficientSample: true,
            deploys: [{ deploymentId: 'eligible', conversions: { status: 'unavailable', code: 'machine_offline' } }],
        });
        expect(artifacts[1]).toMatchObject({ body: expect.stringContaining('Conversions could not be read this time.') });
        expect(artifacts[1]).not.toMatchObject({ body: expect.stringContaining('signup 0') });
        // Product events switched off is a choice, not a failed read.
        refusal = 'events_disabled';
        await action('deploy-impact/learn', { siteId: site.id });
        expect(artifacts[2]).toMatchObject({ body: expect.stringContaining('speed is not measured: product events are switched off') });
        expect(artifacts[2]).toMatchObject({ body: expect.stringContaining('Conversions are not counted: product events are switched off') });
        expect(artifacts[2]).not.toMatchObject({ body: expect.stringContaining('could not be read') });
    }
});

it('writes measured Search Console changes for an eligible deployment and exposes the editable takeaways', async () => {
    const web = await siteFixture();
    const now = new Date('2026-11-25T18:00:00Z').valueOf();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
    const pageWindows: Array<{ startDate: string; endDate: string }> = [];
    const vendorRequest: HttpService['request'] = async ({ url, body }) => {
        const request = JSON.parse(new TextDecoder().decode(body));
        const row = (key: string, clicks: number, position: number) => ({
            keys: [key], clicks, position, impressions: 100, ctr: clicks / 100,
        });
        if (request.dimensions[0] === 'page') {
            pageWindows.push({ startDate: request.startDate, endDate: request.endDate });
        }
        const beforeDeploy = request.startDate === '2026-10-28';
        const rows = request.dimensions[0] === 'date' ? [row('2026-11-22', 1, 5)]
            : request.dimensions[0] === 'page' ? [row(web.baseUrl + '/', beforeDeploy ? 0 : 4, beforeDeploy ? 11 : 4),
                row(web.baseUrl + '/article', 1, 5), row(web.baseUrl + '/gone', 1, 5)]
                : [];
        return webResponse(url, JSON.stringify({ rows }));
    };
    try {
        const { site, action, artifacts } = await hostFixture(web.baseUrl, { vendorRequest });
        const connectedAccount = { service: { pluginId: 'happier.seo', localId: 'gsc' }, accountId: 'search' };
        await action(SEO_ACTION_IDS.gscSync, { siteId: site.id, connectedAccount });
        await action(SEO_ACTION_IDS.crawlRun, {
            siteId: site.id, deploymentId: 'baseline', deploymentObservedAt: now - 40 * 86_400_000,
        });
        // Keep the observations distinct under the fixed reporting clock.
        clock.mockReturnValue(now + 1);
        web.regress();
        clock.mockReturnValue(now + 1);
        await action(SEO_ACTION_IDS.crawlRun, {
            siteId: site.id, deploymentId: 'eligible', deploymentObservedAt: now - 21 * 86_400_000,
        });
        await expect(action(SEO_ACTION_IDS.deployLearning, { siteId: site.id, connectedAccount })).resolves.toMatchObject({
            status: 'written', artifactId: 'learning-artifact', insufficientSample: false,
            deploys: [{ deploymentId: 'eligible', observedAt: now - 21 * 86_400_000,
                search: { status: 'comparable', before: { startDate: '2026-10-28', endDate: '2026-11-03' },
                    after: { startDate: '2026-11-04', endDate: '2026-11-10' } },
                pages: expect.arrayContaining([expect.objectContaining({ url: web.baseUrl + '/',
                    search: { pre: expect.objectContaining({ clicks: 0, position: 11 }), post: expect.objectContaining({ clicks: 4, position: 4 }) } })]) }],
        });
        expect(artifacts[0]).toMatchObject({ body: expect.stringContaining('Oct 28 – Nov 3 compared with Nov 4 – Nov 10') });
        expect(artifacts[0]).toMatchObject({ body: expect.stringContaining('clicks 0 → 4, average position 11 → 4') });
        const body = (artifacts[0] as { body: string }).body;
        expect(body).not.toMatch(/compares [^\n]* compared/u);
        // The takeaway names the page that won, in the numbers above it.
        expect(body.slice(body.indexOf('## Takeaways'))).toMatch(/more Google clicks on \[\/\]\([^)]*\) \(0 → 4\)/u);
        expect(pageWindows.slice(1)).toEqual([
            { startDate: '2026-10-28', endDate: '2026-11-03' },
            { startDate: '2026-11-04', endDate: '2026-11-10' },
        ]);
        await expect(action(SEO_ACTION_IDS.sitesList)).resolves.toMatchObject({
            items: [expect.objectContaining({ id: site.id, latestLearningArtifactId: 'learning-artifact' })],
        });
    } finally { clock.mockRestore(); }
});

it('includes a Project-only Keyword List in an ordinary Session with no Sites', async () => {
    const manifest = plugin.manifest;
    const composition = manifest.contributes.hooks.find(({ on }) => on === 'agent.composition.resolve');
    if (!composition) throw new Error('Missing SEO composition registration');
    const requests = resolvePluginContributionHostAccessRequestsV2({
        manifest, pluginId: manifest.id,
        contribution: { family: 'hooks', localId: composition.id }, requestIds: composition.hostAccess,
    });
    expect(requests.map(({ request }) => request.capability).sort()).toEqual(['sessions', 'storage.account']);
    expect(requests).toContainEqual(expect.objectContaining({
        request: expect.objectContaining({ capability: 'sessions', scope: { access: ['read'] } }),
    }));
    const { services } = storageAndHttpFixture(fixtureOrigin);
    const host = await createSeoTestHost(services as unknown as PluginTestServicesFixture);
    await expect(host.invokeAction(SEO_ACTION_IDS.sitesList, {}, placement)).resolves.toMatchObject({ items: [] });
    const saved = await host.invokeAction(SEO_ACTION_IDS.keywordsSave, {
        name: 'Project launch',
        terms: [{ id: 'target', keyword: 'project-only search phrase', cluster: 'enterprise onboarding', priority: 1, source: 'manual' }],
    }, placement) as { list: { id: string } };
    const target = { serverId: 'server', projectKey: 'project' };
    const organizationKey = { kind: 'project-organization' as const, ...target };
    const keywordKey = { kind: 'project-keyword-lists' as const, ...target };
    const id = (key: ProjectAccountRowKeyV1) => buildProjectAccountRowPhysicalKeyV1(key);
    const workspaceRefs = [
        { id: 'project', rootPath: '/work/main', ...target },
        { id: 'sibling-checkout', rootPath: '/work/sibling', ...target },
        { id: 'other-project', rootPath: '/work/other', ...target, projectKey: 'other-project' },
    ].map(ref => ({ ...ref, machineId: 'history', createdAtMs: 1 }));
    // The test Home stores complete row payloads and compares only the selected key's CAS revision.
    const rows = new Map<string, { revision: number; payload: ProjectAccountRowPayloadV1 }>([[id(organizationKey),
        { revision: 2, payload: { key: organizationKey, value: { label: 'Launch' } } }]]);
    const scope = () => ({ serverId: target.serverId, ...placement.requesterAccount });
    const mutateOrganization: NonNullable<Parameters<typeof updatePersonalProjectContextV1>[0]['mutateOrganization']> = async request => {
        const row = rows.get(id(organizationKey))!;
        if (row.revision !== request.expectedRevision) return { status: 'conflict', revision: row.revision };
        const before = StoredProjectAccountRowPayloadV1Schema.parse(row.payload);
        if (before.key.kind !== 'project-organization') throw new Error('Wrong Project row');
        const value = request.mutate(ProjectAccountOrganizationV1Schema.parse(before.value));
        rows.set(id(organizationKey), { revision: row.revision + 1, payload: { key: organizationKey, value } });
        return { status: 'updated', revision: row.revision + 1, value };
    };
    const update = (listIds: string[], expectedRevision: number | 'absent') => updatePersonalProjectContextV1({
        accountScope: scope, mutateOrganization,
        async readArtifact() { throw new Error('Keyword Lists use the SEO Account Library'); },
        async mutateKeywordLists(request) {
            const row = rows.get(id(keywordKey));
            if ((row?.revision ?? 'absent') !== request.expectedRevision) return { status: 'conflict', revision: row?.revision ?? -1 };
            const revision = (row?.revision ?? -1) + 1;
            const payload = ProjectAccountRowPayloadV1Schema.parse({ key: keywordKey, value: { keywordListIds: request.keywordListIds } });
            rows.set(id(keywordKey), { revision, payload });
            return { status: 'updated', revision };
        },
    }, { target, expectedRevision, intent: { kind: 'set_keyword_lists', listIds } });
    await expect(update([saved.list.id], 'absent')).resolves.toEqual({ ok: true, revision: 0, keywordListIds: [saved.list.id] });
    await expect(setProjectVisibilityV1({ accountScope: scope, mutateOrganization }, { target, hidden: true, expectedRevision: 2 }))
        .resolves.toEqual({ ok: true, revision: 3, row: { label: 'Launch', hidden: true } });

    const resolveFor = (projectId: string) => host.registration('hooks', 'seo-project-context')!({
        payload: { sessionId: 'session', agentId: 'agent', runtimeFamily: 'hostSession',
            declaredToolIds: [], declaredPromptAssetIds: [] },
    }, {
        session: { id: 'session' }, requesterAccount: placement.requesterAccount, signal: new AbortController().signal,
        services: { ...services, sessions: { current: {
            summary: async () => ({ id: 'session', projectId, serverId: 'server' }),
        } }, actions: { async execute(ref: string, input: JsonValue) {
            if (ref !== 'projects.list') throw new Error(`Unexpected Action ${ref}`);
            const spec = getActionSpec(ref);
            const projected = projectProjectListV1({
                ...spec.inputSchema.parse(input), serverId: target.serverId, workspaceRefs,
                organizations: [{ key: organizationKey, value: ProjectAccountOrganizationV1Schema.parse(rows.get(id(organizationKey))!.payload.value) }],
                keywordLists: projectKeywordListRowsV1([...rows.values()]),
            });
            return ProjectsListOutputV1Schema.parse({
                items: projected.items.map(({ ref: _ref, ...item }) => ({ ...item, reachable: null, worktrees: [] })),
                truncated: projected.truncated, coverage: projected.coverage,
            });
        } } },
    } as unknown as PluginInvocationContext);

    await expect(resolveFor('project')).resolves.toMatchObject({
        additionalInstructions: expect.stringContaining('"project-only search phrase" (topic: "enterprise onboarding")'),
    });
    await expect(resolveFor('sibling-checkout')).resolves.toEqual(await resolveFor('project'));
    await expect(resolveFor('other-project')).resolves.toEqual({});
    await expect(update([], 'absent')).resolves.toMatchObject({ ok: false, errorCode: 'project_context_conflict', currentRevision: 0 });
    await expect(update([], 0)).resolves.toMatchObject({ ok: true, revision: 1 });
    await expect(resolveFor('project')).resolves.toEqual({});
});

it('adds attached keywords and the current takeaways to the matching Project Session only', async () => {
    const web = await siteFixture();
    const { site, action, host, services } = await hostFixture(web.baseUrl, {
        siteOptions: { workspaceTarget: { machineId: 'history', directory: '/work/site' } },
    });
    await action('keywords/save', { name: 'Site terms', siteId: site.id,
        terms: [{ id: 'home', keyword: 'searchable headline', priority: 1, source: 'manual' }],
        targets: [{ termId: 'home', targetUrl: '/' }],
    });
    await action('crawls/run', { siteId: site.id, deploymentId: 'deploy', deploymentObservedAt: Date.now() - 21 * 86_400_000 });
    await expect(action('deploy-impact/learn', { siteId: site.id })).resolves.toMatchObject({ status: 'written' });
    const hook = host.registration('hooks', 'seo-project-context');
    expect(hook).toBeDefined();
    const resolveFor = (projectId: string) => hook!({
        payload: { sessionId: 'session', agentId: 'agent', runtimeFamily: 'hostSession',
            declaredToolIds: [], declaredPromptAssetIds: [] },
    }, {
        session: { id: 'session' }, requesterAccount: placement.requesterAccount, signal: new AbortController().signal,
        services: { ...services, sessions: { current: {
            summary: async () => ({ id: 'session', projectId, machineId: 'history', serverId: 'server' }),
        } } },
    } as unknown as PluginInvocationContext);
    const result = await resolveFor('project');
    expect(result).toMatchObject({ additionalInstructions: expect.stringContaining('searchable headline') });
    expect(result).toMatchObject({ additionalInstructions: expect.stringContaining('Keep the shorter headline.') });
    await expect(resolveFor('sibling-checkout')).resolves.toEqual(result);
    await expect(resolveFor('other-project')).resolves.toEqual({});
});

it('reads the receipt and forwards its selected revision through IndexNow retry without a Machine', async () => {
    const baseUrl = 'https://cloud-retry.example';
    const retryIndexNow = vi.fn<NonNullable<GrowthPlacementService['retryIndexNow']>>()
        .mockResolvedValue({ status: 'crawl_unavailable' });
    const growthPlacement = {
        async read() { return { revision: 1, placement: { kind: 'cloud' as const } }; },
        retryIndexNow,
    } satisfies Pick<GrowthPlacementService, 'read' | 'retryIndexNow'>;
    const { host: testHost, site, triggers } = await hostFixture(baseUrl, {
        growthPlacementService: growthPlacement as GrowthPlacementService,
        siteOptions: {
            serverId: 'srv_' + 'e'.repeat(32), environmentId: 'production', crawlAfterDeploy: true,
            indexNowKey: 'fixture-key-123', workspaceTarget: { machineId: 'history', directory: '/workspace' },
        },
    });
    expect(triggers.size).toBe(1);
    const deploymentId = 'published-site';
    const receiptRevision = 7;
    const host = new URL(baseUrl).host;
    const receipt = { deploymentId, receiptRevision, host, status: 'unconfirmed' as const, submitted: 0, total: 1 };
    const offline = { surface: 'ui' as const, requesterAccount: { accountId: 'requester' }, services: {
        growthPlacement: { ...growthPlacement, async listSiteRows() {
            return [hostedIndexNowReceiptRow(site.id, deploymentId, host, receipt)];
        } },
    } as PluginTestServicesFixture };
    for (const id of [SEO_ACTION_IDS.indexNowReceipts, SEO_ACTION_IDS.indexNowSubmit]) {
        expect.soft(plugin.manifest.contributes.actions.find(entry => entry.id === id)?.execution.target).toBe('account');
    }
    await expect(testHost.invokeAction(SEO_ACTION_IDS.indexNowReceipts, {
        siteId: site.id, deploymentId,
    }, offline)).resolves.toMatchObject({ placement: 'cloud', items: [receipt] });
    await expect(testHost.invokeAction(SEO_ACTION_IDS.indexNowSubmit, {
        siteId: site.id, deploymentId, urls: [baseUrl],
    }, offline)).rejects.toMatchObject({ code: 'seo_indexnow_cloud_retry_required' });
    await expect(testHost.invokeAction(SEO_ACTION_IDS.indexNowSubmit, {
        siteId: site.id, deploymentId, receiptRevision, host, retry: true,
    }, offline)).resolves.toEqual({ status: 'crawl_unavailable' });
    expect(retryIndexNow).toHaveBeenCalledExactlyOnceWith(site.id, {
        automationId: [...triggers.keys()][0], deploymentId, receiptRevision, host,
    }, { signal: expect.any(AbortSignal) });
});

it('uses the edited output of a completed Cloud deploy review in the next matching Project Session', async () => {
    const web = await siteFixture();
    const { site, host, services } = await hostFixture(web.baseUrl, {
        siteOptions: { workspaceTarget: { machineId: 'history', directory: '/work/site' } },
    });
    let takeaways = 'Review the revised title before the next release.';
    const manualTakeaways = 'Keep the newer Machine takeaways.';
    let hostedFinishedAt = '2026-12-10T12:00:00Z';
    let quietReviewCreatedAt: number | undefined;
    const read = vi.fn(async (ref: string, input: JsonValue) => {
        if (ref === 'workflow.trigger.list') {
            expect(input).toEqual({ workflow: 'plugin:happier.seo/seo-deploy-impact-learning' });
            return { sets: [
                { automationId: 'different-site', hostedWorkflow: true, context: { inputs: { siteId: 'other-site' } } },
                { automationId: 'machine-learning', context: { inputs: { siteId: site.id } } },
                { automationId: 'site-learning', hostedWorkflow: true, enabled: false, context: { inputs: { siteId: site.id } } },
            ] };
        }
        if (ref === 'workflow.run.list') {
            expect(input).toMatchObject({ automationId: 'site-learning', origin: 'automation', states: ['succeeded'] });
            if (quietReviewCreatedAt !== undefined) return {
                runs: [{ id: 'quiet-cloud-review', machineId: null, finishedAt: '2026-12-26T12:00:00Z' }],
            };
            return { runs: [{ id: 'completed-cloud-review', machineId: null, finishedAt: hostedFinishedAt }] };
        }
        if (ref === 'workflow.run.get') {
            if ((input as { runId: string }).runId === 'quiet-cloud-review') return { result: {
                status: 'no_eligible_deploys', artifactId: 'hosted-takeaways', artifactCreatedAt: quietReviewCreatedAt,
            } };
            expect(input).toEqual({ runId: 'completed-cloud-review', includeUsage: false });
            return { result: { status: 'written', artifactId: 'hosted-takeaways', changedPages: 2, insufficientSample: true } };
        }
        if (ref === 'artifact.list') {
            expect(input).toEqual({ artifactIds: ['machine-takeaways'] });
            return { items: [{ artifactId: 'machine-takeaways',
                createdAt: Date.parse('2026-12-11T12:00:00Z'), updatedAt: Date.parse('2026-12-13T12:00:00Z') }] };
        }
        if (ref === 'artifact.get') {
            if ((input as { artifactId: string }).artifactId === 'machine-takeaways') {
                return { artifact: { createdAt: Date.parse('2026-12-11T12:00:00Z'), body: `# Deploy impact

## Takeaways

${manualTakeaways}` } };
            }
            expect(input).toEqual({ artifactId: 'hosted-takeaways' });
            return { artifact: { createdAt: Date.parse('2026-12-10T12:00:00Z'), body: `# Deploy impact

## Takeaways

${takeaways}` } };
        }
        return services.actions.execute(ref, input);
    });
    const hook = host.registration('hooks', 'seo-project-context')!;
    const resolveFor = (projectId: string) => hook({
        payload: { sessionId: 'session', agentId: 'agent', runtimeFamily: 'hostSession',
            declaredToolIds: [], declaredPromptAssetIds: [] },
    }, {
        session: { id: 'session' }, requesterAccount: placement.requesterAccount, signal: new AbortController().signal,
        services: { ...services, actions: { ...services.actions, execute: read }, sessions: { current: {
            summary: async () => ({ id: 'session', projectId, machineId: 'history', serverId: 'server' }),
        } } },
    } as unknown as PluginInvocationContext);

    await expect(resolveFor('other-project')).resolves.toEqual({});
    expect(read.mock.calls.filter(([id]) => id.startsWith('workflow.') || id.startsWith('artifact.'))).toHaveLength(0);
    await expect(resolveFor('project')).resolves.toMatchObject({
        additionalInstructions: expect.stringContaining(takeaways),
    });
    expect(read.mock.calls.filter(([id]) => id === 'artifact.list')).toHaveLength(0);
    takeaways = 'Keep the edited heading and compare conversions separately.';
    await expect(resolveFor('project')).resolves.toMatchObject({
        additionalInstructions: expect.stringContaining(takeaways),
    });
    await services.storage.account.collection({ id: 'sites' }).put({ ...site, latestLearningArtifactId: 'machine-takeaways' });
    read.mockClear();
    const reopened = await resolveFor('project');
    expect(reopened).toMatchObject({ additionalInstructions: expect.stringContaining(manualTakeaways) });
    expect(reopened).not.toMatchObject({ additionalInstructions: expect.stringContaining(takeaways) });
    expect(read.mock.calls.filter(([id]) => id.startsWith('artifact.'))).toEqual([
        ['artifact.list', { artifactIds: ['machine-takeaways'] }, { signal: expect.any(AbortSignal) }],
        ['artifact.get', { artifactId: 'machine-takeaways' }, { signal: expect.any(AbortSignal) }],
    ]);

    hostedFinishedAt = '2026-12-12T12:00:00Z';
    read.mockClear();
    await expect(resolveFor('project')).resolves.toMatchObject({
        additionalInstructions: expect.stringContaining(takeaways),
    });
    expect(read.mock.calls.filter(([id]) => id.startsWith('artifact.'))).toEqual([
        ['artifact.list', { artifactIds: ['machine-takeaways'] }, { signal: expect.any(AbortSignal) }],
        ['artifact.get', { artifactId: 'hosted-takeaways' }, { signal: expect.any(AbortSignal) }],
    ]);

    quietReviewCreatedAt = Date.parse(hostedFinishedAt);
    await expect(resolveFor('project')).resolves.toMatchObject({
        additionalInstructions: expect.stringContaining(takeaways),
    });
    quietReviewCreatedAt = Date.parse('2026-12-10T12:00:00Z');
    await expect(resolveFor('project')).resolves.toMatchObject({
        additionalInstructions: expect.stringContaining(manualTakeaways),
    });
});

it('registers a typed no-send baseline and consumes an accepted IndexNow result on replay', async () => {
    const web = await siteFixture();
    const vendorRequest = vi.fn<HttpService['request']>(async ({ url }) => webResponse(url, '', 202));
    const { site, action } = await hostFixture(web.baseUrl, { vendorRequest, siteOptions: { indexNowKey: 'fixture-key-123' } });
    const first = { siteId: site.id, deploymentId: 'first', receiptRevision: 1 };
    const second = { ...first, deploymentId: 'second' };
    await action('crawls/run', first);
    await expect(action('indexnow/submit', first)).resolves.toMatchObject({ status: 'no_baseline' });
    web.regress();
    await action('crawls/run', second);
    const receipt = await action('indexnow/submit', second);
    expect(receipt).toMatchObject({ status: 'settled', hosts: [{ status: 'accepted', submitted: 3 }] });
    await expect(action('indexnow/submit', second)).resolves.toEqual(receipt);
    await expect(action('indexnow/receipts', { siteId: site.id, deploymentId: 'second' })).resolves.toMatchObject({
        items: [{ deploymentId: 'second', host: new URL(web.baseUrl).host, status: 'accepted', submitted: 3 }],
    });
    expect(vendorRequest).toHaveBeenCalledOnce();
});

it.each([
    ['sites/save', true], [SEO_ACTION_IDS.deployLearning, true],
    // Moving a history opens it to another keeper, and removing deletes it: the question says so, the button doesn't.
    [SEO_ACTION_IDS.siteMove, false], [SEO_ACTION_IDS.keywordsRemove, false], [SEO_ACTION_IDS.siteRemove, false],
])('declares whether the person\'s own press decides %s, and asks for an agent either way', (id, pressDecides) => {
    const action = plugin.manifest.contributes.actions.find(entry => entry.id === id)!;
    expect(pluginActionRequiresPresentUserIntent(action, 'ui', {}, 'present_user')).toBe(!pressDecides);
    expect(pluginActionRequiresPresentUserIntent(action, 'ui', {}, 'account_automation')).toBe(true);
    for (const surface of ['agent', 'cli', 'mcp'] as const) {
        expect(pluginActionRequiresPresentUserIntent(action, surface, {}, 'account_automation'), surface).toBe(true);
    }
});

it.each([
    [SEO_ACTION_IDS.keywordsSave, { name: 'Autumn', terms: [{ keyword: 'rain boots' }, { keyword: 'wool socks' }] },
        [['List name', 'Autumn'], ['Keywords', 'rain boots, wool socks']]],
    [SEO_ACTION_IDS.siteRemove, { siteId: 'site-1', siteName: 'fathom.dev' }, [['Site', 'fathom.dev']]],
    [SEO_ACTION_IDS.siteRemove, { siteId: 'site-1' }, []],
])('names what %s is about in its question', (id, input, rows) => {
    const action = plugin.manifest.contributes.actions.find(entry => entry.id === id)!;
    const projection = projectTargetActionApprovalInput(input, [])!;
    expect(projectTargetActionApprovalOperandRows(projection, action.confirmation!.inputFields ?? [])
        .map(({ title, value }) => [title, value])).toEqual(rows);
});

it('refuses to remove a Site under another Site’s name', async () => {
    const { site, action } = await hostFixture('https://named.example');
    await expect(action(SEO_ACTION_IDS.siteRemove, { siteId: site.id, siteName: 'Another site' })).rejects.toMatchObject({ code: 'invalid_input' });
    expect(await action(SEO_ACTION_IDS.sitesList)).toMatchObject({ items: [{ id: site.id }] });
});

it('uses the existing Site Move consent only to finish rebinding from the present user UI', () => {
    const declaration = plugin.manifest.contributes.actions.find(action => action.id === SEO_ACTION_IDS.siteMove)!;
    const recovery = { siteId: 'site-1', destination: null };
    expect(pluginActionRequiresPresentUserIntent(declaration, 'ui', recovery, 'present_user')).toBe(false);
    expect(pluginActionRequiresPresentUserIntent(declaration, 'ui', recovery, 'account_automation')).toBe(true);
    expect(pluginActionRequiresPresentUserIntent(declaration, 'ui', { ...recovery, destination: { kind: 'cloud' } },
        'present_user')).toBe(true);
});

it.each([
    [SEO_ACTION_IDS.cwvLabRun, ['ui', 'agent', 'mcp', 'cli']], [SEO_ACTION_IDS.cwvLabRunLocal, ['plugin']],
    [SEO_ACTION_IDS.indexNowSubmit, ['ui', 'agent', 'mcp', 'cli']],
])('runs %s without a question: it reads the own page, or uses the key the person saved for it', (id, surfaces) => {
    const action = plugin.manifest.contributes.actions.find(entry => entry.id === id)!;
    for (const surface of surfaces) {
        expect(pluginActionRequiresPresentUserIntent(action, surface, { siteId: 'site-1' }, 'account_automation'), surface).toBe(false);
    }
});

it('submits a selected public URL set once per host and reads its receipt through the safe Action', async () => {
    vi.spyOn(resolver, 'lookup').mockResolvedValue([publicAddress]);
    const vendorRequest = vi.fn<HttpService['request']>(async ({ url }) => webResponse(url, '', 200));
    const { site, action } = await hostFixture(fixtureOrigin, { vendorRequest, siteOptions: { indexNowKey: 'fixture-key-123' } });
    const input = { siteId: site.id, urls: ['/article', '/new'] };
    const declaration = plugin.manifest.contributes.actions.find(action => action.id === 'indexnow/submit')!;
    expect(pluginActionRequiresPresentUserIntent(declaration, 'agent', input)).toBe(false);
    await expect(action('indexnow/submit', { ...input, urls: ['https://other.example/'] })).rejects.toMatchObject({ code: 'seo_invalid_target_url' });
    const result = await action('indexnow/submit', input);
    expect(result).toMatchObject({ status: 'settled', hosts: [{ status: 'accepted', submitted: 2 }] });
    await expect(action('indexnow/submit', { ...input, urls: ['/new', '/article#section', '/new'] })).resolves.toEqual(result);
    expect(vendorRequest).toHaveBeenCalledOnce();
    await expect(action('indexnow/receipts', { siteId: site.id })).resolves.toMatchObject({
        items: [{ deploymentId: null, host: new URL(fixtureOrigin).host, status: 'accepted', submitted: 2 }],
    });
});

it.each([false, true])('uses the crawled canonical host only for the configured site (site moved: %s)', async siteMoved => {
    vi.spyOn(resolver, 'lookup').mockResolvedValue([publicAddress]);
    const servingOrigin = 'https://www.fathom.example';
    const request: HttpService['request'] = async ({ url }) => {
        if (url === fixtureOrigin + '/') return webResponse(url, '', 301, { location: servingOrigin + '/' });
        if (url === servingOrigin + '/') return webResponse(url, `<title>${title}</title>`);
        return webResponse(url, '', 404);
    };
    const vendorRequest = vi.fn<HttpService['request']>(async ({ url }) => webResponse(url, '', 202));
    const key = 'fixture-key-123';
    const { site, action } = await hostFixture(fixtureOrigin, { request, vendorRequest, siteOptions: { indexNowKey: key } });
    let title = 'Before';
    await action('crawls/run', { siteId: site.id, deploymentId: 'first' });
    title = 'After';
    const input = { siteId: site.id, deploymentId: 'second' };
    await action('crawls/run', input);
    if (siteMoved) {
        await action('sites/save', { id: site.id, displayName: 'Site', baseUrl: 'https://other.example',
            homeMachineId: 'history', serverId: 'server', indexNowKey: 'replacement-key-123' });
        await expect(action('indexnow/submit', input)).resolves.toEqual({ status: 'no_changes' });
        expect(vendorRequest).not.toHaveBeenCalled();
        return;
    }
    const result = await action('indexnow/submit', input);
    expect(result).toMatchObject({ status: 'settled', hosts: [{ host: 'www.fathom.example', status: 'accepted', submitted: 1 }] });
    expect(JSON.parse(new TextDecoder().decode(vendorRequest.mock.calls[0]![0].body))).toEqual({
        host: 'www.fathom.example', key, keyLocation: servingOrigin + '/' + key + '.txt', urlList: [servingOrigin + '/'],
    });
    await expect(action('indexnow/submit', input)).resolves.toEqual(result);
    expect(vendorRequest).toHaveBeenCalledOnce();
});

describe('crawler network boundaries and sitemap limits', () => {
    it('never persists userinfo from crawled canonical links', async () => {
        vi.spyOn(resolver, 'lookup').mockResolvedValue([publicAddress]);
        const rejectedCanonical = 'http://fixture-user:fixture-password@fathom.example/';
        const request: HttpService['request'] = async ({ url }) => url === fixtureOrigin + '/'
            ? webResponse(url, `<link rel="canonical" href="${rejectedCanonical}"><link rel="canonical" href="/article">`)
            : webResponse(url, '', 404);
        const { site, action, sqlite } = await hostFixture(fixtureOrigin, { request });
        const crawl = await action('crawls/run', { siteId: site.id });
        const [stored] = await sqlite.db.query<{ canonical_url: string; analysis: string }>(
            'SELECT canonical_url,analysis FROM crawl_pages WHERE crawl_id=?', [crawl.crawlId],
        );
        expect(stored.canonical_url).toBe(fixtureOrigin + '/article');
        expect(JSON.parse(stored.analysis).canonicals).toEqual([fixtureOrigin + '/article']);

        await sqlite.db.execute('UPDATE crawl_pages SET canonical_url=?,analysis=? WHERE crawl_id=?',
            [rejectedCanonical, JSON.stringify({ ...JSON.parse(stored.analysis), canonicals: [rejectedCanonical, stored.canonical_url] }), crawl.crawlId]);
        const pages = await action('pages/list', { siteId: site.id, crawlId: crawl.crawlId });
        expect(pages.items).toEqual([expect.objectContaining({ url: fixtureOrigin + '/', canonicalUrl: fixtureOrigin + '/article' })]);
        expect(JSON.stringify(pages)).not.toContain('fixture-password');
        expect(JSON.stringify(await action('audit/run', { siteId: site.id }))).not.toContain('fixture-password');
    });
    it('crawls the test site the person saved on their own computer, and refuses it when the Cloud crawls', async () => {
        const web = await siteFixture();
        const baseUrl = web.baseUrl.replace(new URL(fixtureOrigin).hostname, '127.0.0.1');
        const { site, action } = await hostFixture(baseUrl);
        await expect(action('crawls/run', { siteId: site.id })).resolves.toMatchObject({ state: 'succeeded' });
        await expect(action('cwv/lab-run', { siteId: site.id, url: baseUrl, formFactor: 'PHONE', runner: 'psi' }))
            .resolves.toEqual({ status: 'unavailable', cause: 'site_address_disallowed' });
        const { crawlSite } = await import('./hosted.js');
        for (const target of [baseUrl, 'http://169.254.169.254', 'http://LOCALHOST.', 'http://foo.internal']) {
            await expect(crawlSite({ baseUrl: target, maxPages: 2, signal: new AbortController().signal }), target)
                .rejects.toMatchObject({ code: 'site_address_disallowed' });
        }
        // One private answer among public ones is enough for the Cloud to refuse.
        vi.spyOn(resolver, 'lookup').mockResolvedValue([publicAddress, { address: '10.0.0.5', family: 4 }]);
        await expect(crawlSite({ baseUrl: fixtureOrigin, maxPages: 2, signal: new AbortController().signal }))
            .rejects.toMatchObject({ code: 'site_address_disallowed' });
    });

    it('rejects a stopped site crawl after saving its failure and keeps the previous audit', async () => {
        const web = await siteFixture();
        const { site, action } = await hostFixture(web.baseUrl);
        const first = await action(SEO_ACTION_IDS.crawlRun, { siteId: site.id });
        expect(first).toMatchObject({ state: 'succeeded', pagesTotal: 3 });

        await web.stop();
        await expect(action(SEO_ACTION_IDS.crawlRun, { siteId: site.id }))
            .rejects.toMatchObject({ code: 'inconclusive' });
        await expect(action(SEO_ACTION_IDS.crawlsList, { siteId: site.id })).resolves.toMatchObject({
            items: [{ state: 'failed', failureCode: 'inconclusive', pagesTotal: 0 },
                { crawlId: first.crawlId, state: 'succeeded', pagesTotal: 3 }],
        });
        await expect(action(SEO_ACTION_IDS.audit, { siteId: site.id })).resolves.toMatchObject({
            crawl: { crawlId: first.crawlId, pagesTotal: 3 },
        });
    });

    it('rejects a recorded Cloud crawl failure with the Home’s cause', async () => {
        const { site, host, services } = await hostFixture(fixtureOrigin, { cloudPlacement: true });
        await expect(host.invokeAction(SEO_ACTION_IDS.crawlRun, { siteId: site.id }, {
            ...placement,
            services: { growthPlacement: { ...services.growthPlacement, async runSeoCrawl() {
                return { ok: true, crawlId: 'failed-cloud-crawl', state: 'failed', failureCode: 'inconclusive', pagesTotal: 0 };
            } } } as PluginTestServicesFixture,
        })).rejects.toMatchObject({ code: 'inconclusive', details: { crawlId: 'failed-cloud-crawl' } });
    });

    it('explains an exhausted Cloud crawl allowance and preserves its typed cause', async () => {
        const { site, host, services } = await hostFixture(fixtureOrigin, { cloudPlacement: true });
        await expect(host.invokeAction(SEO_ACTION_IDS.crawlRun, { siteId: site.id }, {
            ...placement,
            services: { growthPlacement: { ...services.growthPlacement, async runSeoCrawl() {
                return { ok: false, error: 'bucket_limit_exceeded' };
            } } } as PluginTestServicesFixture,
        })).rejects.toMatchObject({ code: 'bucket_limit_exceeded', message: expect.not.stringMatching(/^bucket_limit_exceeded$/) });
    });

    it('never follows a saved local site to another port or address of the computer', async () => {
        const requests: string[] = [];
        const listen = async (answer: (url: string) => string | null) => {
            const server = createServer((request, response) => {
                requests.push(`${request.headers.host}${request.url}`);
                const location = answer(request.url!);
                response.writeHead(location ? 302 : 200, location ? { location } : {}).end('User-agent: *');
            });
            disposals.push(() => new Promise(resolve => server.close(resolve)));
            await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
            const address = server.address();
            if (!address || typeof address === 'string') throw new Error('HTTP fixture failed to bind');
            return `127.0.0.1:${address.port}`;
        };
        const other = await listen(() => null);
        const saved = await listen(() => `http://${other}/admin`);
        const { site, action } = await hostFixture(`http://${saved}`);
        await expect(action('crawls/run', { siteId: site.id })).rejects.toMatchObject({ code: 'site_address_disallowed' });
        expect(requests).toEqual([`${saved}/robots.txt`]);
    });

    it('blocks a cross-origin robots redirect to a metadata address', async () => {
        vi.spyOn(resolver, 'lookup').mockResolvedValue([publicAddress]);
        const request = vi.fn<HttpService['request']>(async ({ url }) => url.endsWith('/robots.txt')
            ? webResponse(url, '', 302, { location: 'http://169.254.169.254/latest/meta-data/' })
            : webResponse(url, '', 404));
        const { site, action } = await hostFixture(fixtureOrigin, { request });
        await expect(action('crawls/run', { siteId: site.id })).rejects.toMatchObject({ code: 'site_address_disallowed' });
        expect(request.mock.calls.map(([input]) => input.url)).toEqual([`${fixtureOrigin}/robots.txt`]);
    });

    function sitemapIndex(paths: string[]) {
        return `<sitemapindex>${paths.map(path => `<sitemap><loc>${fixtureOrigin}${path}</loc></sitemap>`).join('')}</sitemapindex>`;
    }

    function urlset(paths: string[]) {
        return `<urlset>${paths.map(path => `<url><loc>${fixtureOrigin}${path}</loc></url>`).join('')}</urlset>`;
    }

    it.each(['plain', 'gzip', 'decoded', 'corrupt', 'oversized'] as const)(
        'reads sitemap files delivered as %s on Machine and Cloud', async format => {
            const { gzipSync } = await import('node:zlib');
            vi.spyOn(resolver, 'lookup').mockResolvedValue([publicAddress]);
            const xml = urlset(['/unlinked']);
            const body = format === 'gzip' ? gzipSync(xml)
                : format === 'corrupt' ? Buffer.from([0x1f, 0x8b, 0, 0])
                : format === 'oversized' ? gzipSync(xml + ' '.repeat(32 * 1024 * 1024)) : Buffer.from(xml);
            const complete = format !== 'corrupt' && format !== 'oversized';
            const child = format === 'plain' ? '/child.xml' : '/child.xml.gz';
            const request: HttpService['request'] = async ({ url }) => {
                const { pathname } = new URL(url);
                if (pathname === '/robots.txt') return webResponse(url, '');
                if (pathname === '/sitemap.xml') return webResponse(url, sitemapIndex([child]));
                if (pathname === child) return { ...webResponse(url, '', 200, format === 'decoded'
                    ? { 'content-encoding': 'gzip' } : {}), body };
                return pathname === '/llms.txt' ? webResponse(url, '', 404) : webResponse(url, '<html>Page</html>');
            };
            const { site, action } = await hostFixture(fixtureOrigin, { request });
            const expected = { sitemapStatus: complete ? 'present' : 'inconclusive' };
            await expect(action('crawls/run', { siteId: site.id })).resolves.toMatchObject({
                state: 'succeeded', pagesTotal: complete ? 2 : 1,
            });
            await expect(action('crawls/list', { siteId: site.id })).resolves.toMatchObject({ items: [expected] });
            const cloud = await crawlHosted({ baseUrl: fixtureOrigin, maxPages: 4, reservedPages: 4,
                signal: new AbortController().signal });
            expect(cloud).toMatchObject({ state: 'succeeded', ...expected });
            expect(cloud.pages.map(page => page.url)).toEqual(complete ? [fixtureOrigin + '/', fixtureOrigin + '/unlinked'] : [fixtureOrigin + '/']);
        },
    );

    it.each([
        { listing: 'fits the limit', listedPages: ['/', '/listed'] },
        { listing: 'exceeds the limit', listedPages: ['/', '/listed', '/another-listed'] },
    ])('reports an unreadable child sitemap when the first child $listing', async ({ listedPages }) => {
        vi.spyOn(resolver, 'lookup').mockResolvedValue([publicAddress]);
        const request: HttpService['request'] = async ({ url }) => {
            const { pathname } = new URL(url);
            if (pathname === '/robots.txt') return webResponse(url, '');
            if (pathname === '/sitemap.xml') return webResponse(url, sitemapIndex(['/listed.xml', '/unreadable.xml']));
            if (pathname === '/listed.xml') return webResponse(url, urlset(listedPages));
            if (pathname === '/unreadable.xml') return webResponse(url, '<html>Error</html>', 500);
            if (pathname === '/llms.txt') return webResponse(url, '', 404);
            return webResponse(url, '<html><a href="/outside-sitemap">Extra page</a></html>');
        };
        const { site, action } = await hostFixture(fixtureOrigin, { request, sitemapPageLimit: 2 });
        const crawl = await action(SEO_ACTION_IDS.crawlRun, { siteId: site.id }) as { crawlId: string };
        await expect(action(SEO_ACTION_IDS.audit, { siteId: site.id, crawlId: crawl.crawlId })).resolves.toMatchObject({
            crawl: { sitemapStatus: 'inconclusive', truncated: true, pagesTotal: 2 },
            findings: expect.arrayContaining([expect.objectContaining({ code: 'sitemap_inconclusive' })]),
        });
    });

    it('raises no alarm when a sitemap longer than the page limit lists its pages in another order', async () => {
        vi.spyOn(resolver, 'lookup').mockResolvedValue([publicAddress]);
        let paths = ['/', '/first', '/second'];
        const request: HttpService['request'] = async ({ url }) => {
            const { pathname } = new URL(url);
            if (pathname === '/sitemap.xml') return webResponse(url, urlset(paths));
            if (pathname === '/robots.txt') return webResponse(url, '');
            return pathname === '/llms.txt' ? webResponse(url, '', 404) : webResponse(url, '<html>Page</html>');
        };
        const { site, action, notifications } = await hostFixture(fixtureOrigin, { request, sitemapPageLimit: 2 });
        await action('crawls/run', { siteId: site.id });
        paths = ['/first', '/second', '/'];
        const result = await action('crawls/run', { siteId: site.id, deploymentId: 'reordered' }) as { crawlId: string };
        await expect(action('crawls/diff', { siteId: site.id, crawlId: result.crawlId })).resolves.toMatchObject({
            changes: expect.arrayContaining([expect.objectContaining({ url: fixtureOrigin + '/',
                code: 'dropped_from_sitemap', severity: 'Info' })]),
        });
        expect(notifications).toHaveLength(0);
        const audit = await action(SEO_ACTION_IDS.audit, { siteId: site.id }) as { findings: { code: string }[] };
        expect(audit.findings.map(finding => finding.code)).not.toContain('sitemap_inconclusive');
    });

    it.each(['skipped child', 'removed', 'page budget'] as const)(
        'classifies a sitemap membership change with %s', async mode => {
            vi.spyOn(resolver, 'lookup').mockResolvedValue([publicAddress]);
            let current = false;
            const documents: Record<string, string> = {
                '/pages.xml': urlset(['/kept', '/other']),
                '/level-1.xml': sitemapIndex(['/level-2.xml']),
                '/level-2.xml': sitemapIndex(['/level-3.xml']),
                '/level-3.xml': sitemapIndex(['/level-4.xml']),
                '/level-4.xml': urlset(['/']),
            };
            const completeSitemap = documents['/pages.xml']!;
            const request: HttpService['request'] = async ({ url }) => {
                const { pathname } = new URL(url);
                if (pathname === '/robots.txt') return webResponse(url, '');
                if (pathname === '/sitemap.xml') return webResponse(url, !current ? urlset(['/', '/kept', '/other'])
                    : mode === 'skipped child' ? sitemapIndex(['/pages.xml', '/level-1.xml']) : completeSitemap);
                if (documents[pathname]) return webResponse(url, documents[pathname]);
                return pathname === '/llms.txt' ? webResponse(url, '', 404) : webResponse(url, '<html>Page</html>');
            };
            const { site, action, notifications } = await hostFixture(fixtureOrigin, { request });
            await action('crawls/run', { siteId: site.id });
            current = true;
            if (mode === 'page budget') {
                await expect(crawlHosted({ baseUrl: fixtureOrigin, maxPages: 5, reservedPages: 1,
                    signal: new AbortController().signal })).resolves.toMatchObject({
                    truncated: true, sitemapStatus: 'present', pages: [{ url: fixtureOrigin + '/' }],
                });
                return;
            }
            const result = await action('crawls/run', { siteId: site.id, deploymentId: 'updated' }) as { crawlId: string };
            await expect(action('crawls/diff', { siteId: site.id, crawlId: result.crawlId })).resolves.toMatchObject({
                changes: expect.arrayContaining([expect.objectContaining({ url: fixtureOrigin + '/',
                    code: 'dropped_from_sitemap', severity: mode === 'removed' ? 'Critical' : 'Info' })]),
            });
            expect(notifications).toHaveLength(mode === 'removed' ? 1 : 0);
        },
    );

    it('diagnoses observed links after reload without probing unobserved targets', async () => {
        const lookup = vi.spyOn(resolver, 'lookup').mockResolvedValue([publicAddress]);
        const documents: Record<string, string> = {
            '/': '<html><link rel="canonical" href="/unknown"></html><a href="/gone">Broken</a><a href="/gone#duplicate">Again</a>'
                + '<img src="/diagram.png">'.repeat(160),
            '/article': '<html><link rel="canonical" href="/gone#article"></html>',
            '/sitemap.xml': urlset(['/', '/article', '/gone']),
            '/llms.txt': '# Docs\n- [A](/gone#top)\n- [B](/gone#bottom)\n- [Article](/article)',
        };
        const request = vi.fn<HttpService['request']>(async ({ url }) => {
            const { pathname } = new URL(url);
            return webResponse(url, documents[pathname] ?? '', pathname in documents ? 200 : 404);
        });
        const { site, action } = await hostFixture(fixtureOrigin, { request });
        const crawl = await action('crawls/run', { siteId: site.id }) as { crawlId: string };
        expect(crawl).toMatchObject({ state: 'succeeded', pagesTotal: 3 });
        expect(request.mock.calls.map(([input]) => new URL(input.url).pathname)).toEqual([
            '/robots.txt', '/', '/sitemap.xml', '/llms.txt', '/article', '/gone',
        ]);
        expect(lookup).toHaveBeenCalledOnce();
        expect(lookup).toHaveBeenCalledWith('fathom.example', { all: true });
        await expect(action('audit/run', { siteId: site.id, crawlId: crawl.crawlId })).resolves.toMatchObject({
            analysis: { edgeEvidenceComplete: false },
            llms: expect.objectContaining({ experimental: true }),
            findings: expect.arrayContaining([expect.objectContaining({ code: 'broken_internal_link',
                urls: [fixtureOrigin + '/', fixtureOrigin + '/gone'],
                evidence: [expect.objectContaining({ kind: 'link', anchor: 'Broken' }), expect.objectContaining({ kind: 'link', anchor: 'Again' })] }),
                expect.objectContaining({ code: 'orphan_page', urls: [fixtureOrigin + '/article'] }),
                expect.objectContaining({ code: 'broken_llms_link' }),
                expect.objectContaining({ code: 'broken_canonical' })]),
        });
    });

    it('suggests redirects for one DataForSEO purchase with Cloud history and no Machine', async () => {
        vi.spyOn(resolver, 'lookup').mockResolvedValue([publicAddress]);
        const pages = ['/', '/old/topic', '/new/topic', '/ambiguous-1/guide', '/ambiguous-2/guide'];
        const request = vi.fn<HttpService['request']>(async ({ url }) => {
            const { pathname } = new URL(url);
            if (pathname === '/sitemap.xml') return webResponse(url, urlset(pages));
            if (pathname === '/robots.txt') return webResponse(url, '');
            return pathname === '/old/topic' || pathname === '/llms.txt'
                ? webResponse(url, '', 404) : webResponse(url, '<html><body>Guide</body></html>');
        });
        const cloudRows: GrowthRow[] = [];
        const { site, action, hostServices } = await hostFixture(fixtureOrigin, { request });
        await action(SEO_ACTION_IDS.crawlRun, { siteId: site.id });
        const requests = request.mock.calls.length;
        const input = { siteId: site.id, urls: ['/old/topic', '/old/guide'].map(path => fixtureOrigin + path) };
        const suggestions = [
            { source: fixtureOrigin + '/old/topic', destination: fixtureOrigin + '/new/topic' },
            { source: fixtureOrigin + '/old/guide', destination: null },
        ];
        await expect(action(SEO_ACTION_IDS.redirectSuggestions, input)).resolves.toEqual({ suggestions });
        for (const table of ['crawls', 'crawl_pages']) {
            const { rows } = await action(SEO_ACTION_IDS.historyExport,
                { siteId: site.id, expectedMachineId: 'history', table, after: null }) as { rows: GrowthRow[] };
            cloudRows.push(...rows);
        }
        const cloud = await createSeoTestHost({ ...hostServices, growthPlacement: {
            ...hostServices.growthPlacement!,
            async read() { return { revision: 1, placement: { kind: 'cloud' } }; },
            async listSiteRows(_siteId, kind, page) {
                return cloudRows.filter(row => row.kind === kind && (page.idPrefix === undefined || row.id.startsWith(page.idPrefix)));
            },
        } }, false);
        const referringUrl = 'https://ref.test/source';
        const purchase = vi.fn<HttpService['request']>(async ({ url }) => webResponse(url, JSON.stringify({
            status_code: 20000, tasks: [{ status_code: 20000, result: [{ items: input.urls.map(destination => ({
                url_from: referringUrl, url_to: destination, url_to_status_code: 404,
            })) }] }],
        })));
        const dataForSeo = await createPluginTestkit({ manifest: dataForSeoModule.PLUGIN_MANIFEST, module: dataForSeoModule,
            actionTargets: [cloud], services: {
                http: { request: purchase },
                connectedAccounts: { ...hostServices.connectedAccounts,
                    async materialize() { return { kind: 'httpHeaders', headers: { authorization: 'Basic fixture' } }; },
                },
            },
        });
        disposals.push(() => dataForSeo.dispose());
        await expect(dataForSeo.invokeAction(dataForSeoBrokenBacklinksRef.localId, {
            credentialRef: { service: dataForSeoAccountRef, accountId: 'research-account' },
            target: new URL(fixtureOrigin).hostname, siteId: site.id,
        }, { requesterAccount: { accountId: 'requester' } })).resolves.toEqual({
            redirectEvidenceError: null,
            redirects: suggestions.map(suggestion => ({ ...suggestion, statusCode: 301, referringUrls: [referringUrl] })),
        });
        expect(purchase).toHaveBeenCalledOnce();
        expect(request).toHaveBeenCalledTimes(requests);
    });

    it('saves large language alternate evidence and only audits observed reciprocity', async () => {
        vi.spyOn(resolver, 'lookup').mockResolvedValue([publicAddress]);
        const root = fixtureOrigin + '/';
        const translated = fixtureOrigin + '/translated';
        const unreturned = fixtureOrigin + '/unreturned';
        const alternate = (href: string, language = 'fr') => '<link rel="alternate" hreflang="' + language + '" href="' + href + '">';
        let title = 'Original';
        const request: HttpService['request'] = async ({ url }) => {
            const { pathname } = new URL(url);
            if (pathname === '/robots.txt') return webResponse(url, '');
            if (pathname === '/sitemap.xml') return webResponse(url, urlset(['/', '/translated', '/unreturned']));
            if (pathname === '/') return webResponse(url, '<html>' + alternate(translated) + alternate(unreturned, 'es') + '</html>');
            if (pathname === '/translated') {
                const links = Array.from({ length: 179 }, (_, index) =>
                    alternate('https://translations.example.test/' + 'section/'.repeat(12) + index)).join('');
                return webResponse(url, '<html><title>' + title + '</title>' + links + alternate(root, 'en') + '</html>');
            }
            return pathname === '/llms.txt' ? webResponse(url, '', 404) : webResponse(url, '<html>Page</html>');
        };
        const { site, action, sqlite } = await hostFixture(fixtureOrigin, { request });
        const execute = sqlite.db.execute.bind(sqlite.db);
        vi.spyOn(sqlite.db, 'execute').mockImplementation(async (statement, values = [], options) => {
            if (statement.startsWith('INSERT INTO crawl_pages')) {
                const bytes = Buffer.byteLength(statement) + values.reduce<number>((sum, value) =>
                    sum + (typeof value === 'string' ? Buffer.byteLength(value) : typeof value === 'number' ? 8 : 1), 0);
                expect(bytes, 'SQLite statement and bound values must fit the plugin Database input limit')
                    .toBeLessThanOrEqual(limits.maximumInputBytes);
            }
            return execute(statement, values, options);
        });
        await expect(action('crawls/run', { siteId: site.id })).resolves.toMatchObject({ state: 'succeeded', pagesTotal: 3 });
        title = 'Updated';
        const crawl = await action('crawls/run', { siteId: site.id }) as { crawlId: string };
        const changes: Array<{ code: string; url: string }> = [];
        let after: string | null = '';
        do {
            const diff = await action('crawls/diff', { siteId: site.id, crawlId: crawl.crawlId, ...(after ? { after } : {}) }) as {
                changes: typeof changes; nextCursor: string | null;
            };
            changes.push(...diff.changes);
            after = diff.nextCursor;
        } while (after !== null);
        expect(changes).toContainEqual(expect.objectContaining({ code: 'title_changed', url: translated }));
        const audit = await action('audit/run', { siteId: site.id, crawlId: crawl.crawlId }) as {
            findings: Array<{ code: string; urls: string[] }>;
        };
        expect(audit.findings.filter(finding => finding.code === 'hreflang_not_reciprocal').map(finding => finding.urls))
            .toEqual([[root, unreturned]]);
    });

    it('honors noindex in either robots tag order and in the response header', async () => {
        vi.spyOn(resolver, 'lookup').mockResolvedValue([publicAddress]);
        const routes = ['/first', '/second', '/header'];
        const meta = (directives: string[]) => directives.map(value =>
            '<meta name="robots" content="' + value + '">').join('');
        let excluded = false;
        const request: HttpService['request'] = async ({ url }) => {
            const { pathname } = new URL(url);
            if (pathname === '/robots.txt') return webResponse(url, '');
            if (pathname === '/sitemap.xml') return webResponse(url, urlset(['/', ...routes]));
            if (pathname === '/llms.txt') return webResponse(url, '', 404);
            const tags = !excluded ? [] : pathname === '/first' ? ['index', 'noindex']
                : pathname === '/second' ? ['noindex', 'index'] : [];
            return webResponse(url, '<html>' + meta(tags) + '<main>Page</main></html>', 200,
                excluded && pathname === '/header' ? { 'x-robots-tag': 'noindex' } : {});
        };
        const { site, action } = await hostFixture(fixtureOrigin, { request });
        await action('crawls/run', { siteId: site.id });
        excluded = true;
        const crawl = await action('crawls/run', { siteId: site.id }) as { crawlId: string };
        const input = { siteId: site.id, crawlId: crawl.crawlId };
        const audit = await action('audit/run', input) as { findings: Array<{ code: string; urls: string[] }> };
        const diff = await action('crawls/diff', input) as { changes: Array<{ code: string; url: string }> };
        const expected = routes.map(route => fixtureOrigin + route).sort();
        expect.soft(audit.findings.filter(finding => finding.code === 'noindex').flatMap(finding => finding.urls).sort()).toEqual(expected);
        expect(diff.changes.filter(change => change.code === 'became_noindex').map(change => change.url).sort()).toEqual(expected);
    });

    it.each([false, true])('starts the audit graph at the observed homepage (redirect: %s)', async redirect => {
        vi.spyOn(resolver, 'lookup').mockResolvedValue([publicAddress]);
        const apex = 'https://example.test';
        const servingUrl = (redirect ? apex : 'https://www.example.test') + '/';
        const homepage = 'https://www.example.test/';
        const guide = homepage + 'guide';
        const request: HttpService['request'] = async ({ url }) => {
            const { pathname, hostname } = new URL(url);
            if (pathname === '/robots.txt') return webResponse(url, '');
            if (pathname === '/llms.txt') return webResponse(url, '', 404);
            if (redirect && hostname === 'example.test') {
                return webResponse(url, '', 301, { location: new URL(pathname, homepage).href });
            }
            if (pathname === '/sitemap.xml') return webResponse(url, '<urlset>' + [homepage, guide].map(page =>
                '<url><loc>' + page + '</loc></url>').join('') + '</urlset>');
            return webResponse(url, pathname === '/' ? '<html><a href="/guide">Guide</a></html>' : '<html>Guide</html>');
        };
        const { site, action } = await hostFixture(servingUrl, { request });
        const crawl = await action('crawls/run', { siteId: site.id }) as { crawlId: string };
        const audit = await action('audit/run', { siteId: site.id, crawlId: crawl.crawlId }) as { findings: Array<{ code: string }> };
        expect.soft(audit).toMatchObject({ crawl: { servingUrl, sitemapStatus: 'present' },
            analysis: { pages: expect.arrayContaining([{ url: homepage, depth: 0, inlinks: 0, pageRank: expect.any(Number) },
                { url: guide, depth: 1, inlinks: 1, pageRank: expect.any(Number) }]) },
        });
        expect(audit.findings.map(finding => finding.code)).not.toContain('orphan_page');
    });

    it('reports observed chains in crawl order and diagnoses deep HTML checks after reload', async () => {
        vi.spyOn(resolver, 'lookup').mockResolvedValue([publicAddress]);
        const pages: Record<string, string> = {
            '/': '<html><body>Home</body></html>',
            '/copy-a': '<html><link rel="canonical" href="/copy-b"><link rel="canonical" href="/">' +
                '<link rel="alternate" hreflang="fr" href="/copy-b"><main>Stable pages make good search evidence</main></html>',
            '/copy-b': '<html><link rel="canonical" href="/copy-a"><main>Stable pages make good search evidence</main></html>',
            '/copy-punctuation': '<html><main>Stable pages make good search evidence!</main></html>',
            '/shell': '<html><div id="app"></div><script src="/app.js"></script></html>',
            '/schema': '<html><script type="application/ld+json">{"@graph":[{"@type":"Organization","name":"Site"},' +
                '{"@type":"Article"},{"@type":"Product","name":"Product"}]}</script><main>Catalog</main></html>',
        };
        const redirects: Record<string, string> = {
            '/middle': '/copy-b', '/start': '/middle', '/loop-a': '/loop-b', '/loop-b': '/loop-a',
        };
        const paths = [...Object.keys(pages), ...Object.keys(redirects)];
        const request = vi.fn<HttpService['request']>(async ({ url }) => {
            const { pathname } = new URL(url);
            if (pathname === '/sitemap.xml') return webResponse(url, urlset(paths));
            if (pathname in redirects) return webResponse(url, '', 302, { location: redirects[pathname] });
            return webResponse(url, pages[pathname] ?? '', pathname in pages ? 200 : 404);
        });
        const { site, action } = await hostFixture(fixtureOrigin, { request });
        await action('crawls/run', { siteId: site.id });
        await expect(action('audit/run', { siteId: site.id })).resolves.toMatchObject({
            graphCoverage: { status: 'observed' },
            findings: expect.arrayContaining([
                expect.objectContaining({ code: 'redirect_chain', urls: ['/start', '/middle', '/copy-b'].map(path => fixtureOrigin + path) }),
                expect.objectContaining({ code: 'redirect_loop' }),
                expect.objectContaining({ code: 'canonical_loop' }),
                expect.objectContaining({ code: 'canonical_conflict' }),
                expect.objectContaining({ code: 'hreflang_not_reciprocal' }),
                expect.objectContaining({ code: 'duplicate_content' }),
                expect.objectContaining({ code: 'near_duplicate_content' }),
                expect.objectContaining({ code: 'csr_empty_shell' }),
                expect.objectContaining({ code: 'structured_data_fields', message: expect.stringContaining('Organization.sameAs') }),
            ]),
        });
        expect(request).toHaveBeenCalledTimes(paths.length + 3);
    });

    async function crawlFixture(documents: Record<string, string>, sitemapPageLimit?: number) {
        vi.spyOn(resolver, 'lookup').mockResolvedValue([publicAddress]);
        const paths: string[] = [];
        const request: HttpService['request'] = async ({ url }) => {
            const { pathname } = new URL(url);
            paths.push(pathname);
            if (pathname === '/llms.txt') return webResponse(url, '', 404);
            return webResponse(url, documents[pathname] ?? '');
        };
        const { site, action } = await hostFixture(fixtureOrigin, { request, sitemapPageLimit });
        const crawl = await action('crawls/run', { siteId: site.id }) as { crawlId: string; state: string; pagesTotal: number };
        const diff = await action('crawls/diff', { siteId: site.id, crawlId: crawl.crawlId });
        const history = await action('crawls/list', { siteId: site.id });
        return { paths, crawl, diff, history };
    }

    it('keeps a robots-blocked sitemap inconclusive when it falls back to links', async () => {
        const { paths, history } = await crawlFixture({ '/robots.txt': 'User-agent: *\nDisallow: /sitemap.xml' });
        expect(paths).not.toContain('/sitemap.xml');
        expect(history).toMatchObject({ items: [{ discovery: 'links', sitemapStatus: 'inconclusive', truncated: false }] });
    });

    it('records truncation when an index would exceed three levels below its root', async () => {
        const { paths, crawl, diff } = await crawlFixture({
            '/sitemap.xml': sitemapIndex(['/level-1.xml', '/pages.xml']),
            '/level-1.xml': sitemapIndex(['/level-2.xml']),
            '/level-2.xml': sitemapIndex(['/level-3.xml']),
            '/level-3.xml': sitemapIndex(['/level-4.xml']),
            '/level-4.xml': urlset(['/too-deep']),
            '/pages.xml': urlset(['/', '/kept']),
        });
        expect(crawl).toMatchObject({ state: 'succeeded', pagesTotal: 2 });
        expect(diff).toMatchObject({ banners: expect.arrayContaining(['truncated']) });
        expect(paths).toContain('/level-3.xml');
        expect(paths).not.toContain('/level-4.xml');
        expect(paths).not.toContain('/too-deep');
    });

    it('bounds sitemap XML fetches to fifty including the root', async () => {
        const children = Array.from({ length: 50 }, (_, index) => `/child-${index}.xml`);
        const { paths, crawl, diff } = await crawlFixture({
            ...Object.fromEntries(children.map(path => [path, urlset(['/'])])),
            '/sitemap.xml': sitemapIndex(children),
        });
        expect(crawl).toMatchObject({ state: 'succeeded', pagesTotal: 1 });
        expect(diff).toMatchObject({ banners: expect.arrayContaining(['truncated']) });
        expect(paths.filter(path => path.endsWith('.xml'))).toEqual(['/sitemap.xml', ...children.slice(0, 49)]);
    });

    it.each([undefined, 3])('stops visiting sitemap URLs at the configured or default cap (%s)', async limit => {
        const cap = limit ?? 5_000;
        const pages = ['/', ...Array.from({ length: cap }, (_, index) => `/p-${index + 1}`)];
        const { paths, crawl, diff } = await crawlFixture({ '/sitemap.xml': urlset(pages) }, limit);
        expect(crawl).toMatchObject({ state: 'succeeded', pagesTotal: cap });
        expect(diff).toMatchObject({ banners: expect.arrayContaining(['truncated']) });
        expect(paths).toContain(pages[cap - 1]);
        expect(paths).not.toContain(pages[cap]);
    });
});

describe('SEO backend with SQLite and HTTP', () => {
    it('records two crawls, classifies a deployment regression and serves Search Console history', async () => {
        const web = await siteFixture();
        const { services, sqlite, searchRequests, receiptReads } = storageAndHttpFixture(web.baseUrl);
        const { signal } = new AbortController();
        const context = { ...placement, services, signal } as unknown as PluginInvocationContext;
        const { site } = await saveSite({ displayName: 'Docs', baseUrl: web.baseUrl, serverId: 'server',
            homeMachineId: 'history', gscProperty: web.baseUrl, gscConnectedAccountId: 'search' }, context);
        await expect(runCrawl({ siteId: site.id }, { ...context, chosenMachine: { ...placement.chosenMachine, machineId: 'elsewhere' } }, () => {}))
            .rejects.toMatchObject({ code: 'seo_history_machine_unavailable' });
        const invalidate = vi.fn();
        const update = vi.fn<NonNullable<PluginInvocationContext['operation']>['update']>();
        const firstContext = { ...context, operation: { update } };
        const first = await trackAdmittedHistoryWork(site.id, firstContext,
            () => runCrawl({ siteId: site.id, deploymentId: 'one', receiptRevision: 1 }, firstContext, invalidate));
        expect(update.mock.calls).toEqual([[{ phase: 'crawling', label: expect.any(String) }]]);
        expect(first.commitSha).toBe('commit-sha');
        expect(await listPages({ siteId: site.id, crawlId: first.crawlId }, sqlite.db, signal)).toMatchObject({
            items: expect.arrayContaining([expect.objectContaining({ h1: 'Ready & searchable', ogTitle: 'Share this',
                schemaTypes: ['FAQPage', 'SearchAction'] })]),
        });
        web.regress();
        const second = await trackAdmittedHistoryWork(site.id, context,
            () => runCrawl({ siteId: site.id, deploymentId: 'two', receiptRevision: 1 }, context, invalidate));
        const diffReads = sqlite.statements.length;
        const diff = await diffCrawl(site.id, second.crawlId, sqlite.db, signal);
        expect(diff.counts.critical).toBe(3);
        expect(diff.changes).toEqual(expect.arrayContaining(['title_changed', 'h1_changed', 'meta_description_changed'].map(code =>
            expect.objectContaining({ code, current: expect.objectContaining({ title: 'a'.repeat(200), metaDescription: 'a'.repeat(200), h1: 'a'.repeat(200) }) }))));
        expect(diff.changes.filter(change => change.severity === 'Critical').map(change => change.code).sort()).toEqual([
            'became_error', 'became_noindex', 'canonical_moved_away',
        ]);
        expect(sqlite.statements.length - diffReads).toBe(2);
        expect(receiptReads).toHaveLength(2);
        const snapshot = await readAuditSnapshot(site.id, sqlite.db, signal);
        expect(snapshot && auditCrawl(snapshot).findings.map(finding => finding.code)).toEqual(expect.arrayContaining([
            'broken_canonical', 'broken_llms_link', 'ai_search_bot_blocked', 'retired_schema',
        ]));
        expect(snapshot && auditCrawl(snapshot).findings.map(finding => finding.code)).not.toContain('duplicate_title');
        expect(snapshot && auditCrawl(snapshot).findings.map(finding => finding.code)).not.toContain('duplicate_meta_description');
        const accountRef = { service: { pluginId: 'happier.seo', localId: 'gsc' }, accountId: 'search' };
        await trackAdmittedHistoryWork(site.id, context,
            () => syncSearch(gscSyncInput.parse({ siteId: site.id, connectedAccount: accountRef }), context, invalidate));
        expect(invalidate.mock.calls).toEqual([[site.id], [site.id], [site.id]]);
        expect(searchRequests.map(input => [input.dataState, input.dimensions])).toEqual([
            ['final', ['date']], ['final', ['query']], ['final', ['page']],
        ]);
        await seoDatabase.incumbentQueryFixture.run(sqlite.db);
        const reportReads = sqlite.statements.length;
        const report = await reportSearch(gscReportInput.parse({ siteId: site.id }), context, sqlite.db, site);
        expect(report).toMatchObject({ opportunities: { strikingDistance: [{ key: 'growth', position: 11 }] } });
        expect(sqlite.statements.length - reportReads).toBeLessThanOrEqual(7);
        await sqlite.db.execute('UPDATE crawls SET started_at = ?, finished_at = ? WHERE id = ?',
            [Date.now() - 15 * 86_400_000, Date.now() - 15 * 86_400_000, second.crawlId]);
        const impact = await reportSearch(gscReportInput.parse({
            siteId: site.id, compareDeployCrawlId: second.crawlId, connectedAccount: accountRef,
        }), context, sqlite.db, site);
        expect(impact.deployComparison).toMatchObject({ changes: [
            { url: `${web.baseUrl}/`, impressionsDelta: -30 },
            { url: `${web.baseUrl}/article`, impressionsDelta: -25 },
            { url: `${web.baseUrl}/gone`, status: 'not_in_top_rows' },
        ] });
        expect(searchRequests.slice(3).map(input => input.dimensions)).toEqual([['page'], ['page']]);
        await sqlite.db.execute('UPDATE crawls SET started_at = ? WHERE id = ?', [Date.now() + 1, second.crawlId]);
        const now = Date.now();
        await sqlite.db.execute('UPDATE crawl_pages SET fetched_at=? WHERE crawl_id=? AND url=?', [now - 2 * 86_400_000, second.crawlId, web.baseUrl + '/gone']);
        const retained = vi.fn();
        const { maximumAffectedRows, maximumResultRows } = limits;
        expect(await runDatabaseRetention({ database: sqlite.db, retention: seoDatabase.retention, days: 1, nowMs: now,
            maximumAffectedRows, maximumResultRows, operation: {}, onRetention: retained })).toMatchObject({ pruned: 1 });
        expect(retained).toHaveBeenCalledWith({ table: 'crawl_pages', keys: [second.crawlId] });
        await expect(diffCrawl(site.id, second.crawlId, sqlite.db, signal)).resolves.toMatchObject({
            banners: ['detail_pruned'], counts: { critical: 0 }, changes: [],
        });
        expect(await trackAdmittedHistoryWork(site.id, context,
            () => runCrawl({ siteId: site.id, deploymentId: 'unreported', receiptRevision: 1 }, context, () => {})))
            .toMatchObject({ commitSha: null });
    });

    it('skips Machine Search Console sync for a Home Cloud placement before opening local history', async () => {
        const web = await siteFixture();
        const { services, searchRequests, sqlite } = storageAndHttpFixture(web.baseUrl);
        const signal = new AbortController().signal;
        const cloud = { ...placement, services: { ...services,
            growthPlacement: { async read() { return { revision: 1, placement: { kind: 'cloud' } }; } },
        }, signal } as unknown as PluginInvocationContext;
        const { site } = await saveSite({ displayName: 'Docs', baseUrl: web.baseUrl, serverId: 'server',
            homeMachineId: 'history', gscProperty: web.baseUrl, gscConnectedAccountId: 'search' }, cloud);
        const accountRef = { service: { pluginId: 'happier.seo', localId: 'gsc' }, accountId: 'search' };
        const result = await syncSearch(gscSyncInput.parse({ siteId: site.id, connectedAccount: accountRef }), cloud, () => {});
        expect(result).toEqual({ skipped: 'cloud_placement' });
        expect(searchRequests).toHaveLength(0);
        expect(sqlite.statements).toHaveLength(0);
    });

    it('keeps completed samples and a truncated tail for the selected Site through the Account Action without a Machine', async () => {
        const baseUrl = 'https://docs.example/';
        const day = 86_400_000;
        const from = Date.UTC(2026, 11, 26);
        const row = (id: string, startedAt: number, finishedAt: number, pagesTotal: number, truncated = false): GrowthRow => ({
            kind: 'crawl', id, value: {
                header: { servingUrl: baseUrl, trigger: 'manual', startedAt, finishedAt },
                summary: { state: 'succeeded', pagesTotal, discovery: 'links', sitemapStatus: 'absent', truncated },
            },
        });
        const { site, host } = await hostFixture(baseUrl, { cloudPlacement: true, cloudRows: [
            row('prior', from + 10, from + 20, 15),
            row('latest', from + day, from + day + 10, 4),
            row('truncated', from + day + 20, from + day + 30, 2, true),
            row('after', from + 2 * day, from + 2 * day + 10, 110),
        ] });
        const range = { from, to: from + 2 * day };
        const actor = { surface: 'agent' as const, requesterAccount: { accountId: 'requester' } };
        const binding = bindSeoCompletedCrawlReadingV1(site.id);
        await expect(host.invokeAction(binding.action.localId, { ...binding.inputs, [binding.rangeInput]: range }, actor)).resolves.toMatchObject({
            kind: 'series', subject: site.id, measure: 'pagesTotal', unit: 'count', period: range,
            series: { periods: [
                { period: { from: from + 10, to: from + 20 }, value: 15 },
                { period: { from: from + day, to: from + day + 10 }, value: 4 },
            ], truncatedTail: { from: from + day + 20, to: from + day + 30 } },
        });
    });

    it('audits a Cloud crawl from retained site rows with no selected Machine', async () => {
        const baseUrl = 'https://docs.example/';
        const crawlId = 'cloud-crawl';
        const rows: GrowthRow[] = [{
            kind: 'crawl', id: crawlId, value: {
                header: { servingUrl: baseUrl, trigger: 'manual', startedAt: 1, finishedAt: 2 },
                summary: { state: 'succeeded', pagesTotal: 1, discovery: 'links',
                    sitemapStatus: 'absent', truncated: false, graphObserved: true },
            },
        }, { kind: 'crawlPage', id: JSON.stringify([crawlId, baseUrl]), value: { crawlId, page: {
            url: baseUrl, statusCode: 200, robotsMeta: 'noindex', title: 'Docs',
            inSitemap: false, schemaTypes: [], jsonLd: 'absent', fetchedAt: 2, analysis: htmlAnalysis,
        } } }];
        const { site, host, sqlite, auditContributors, auditCalls } = await hostFixture(baseUrl, { cloudPlacement: true, cloudRows: rows });
        const contributor = 'happier.test-seo-working';
        auditContributors.push(contributor);
        const before = sqlite.statements.length;
        await expect(host.invokeAction('audit/run', { siteId: site.id },
            { surface: 'ui', requesterAccount: { accountId: 'requester' } })).resolves.toMatchObject({
            crawl: { crawlId }, findings: expect.arrayContaining([expect.objectContaining({ code: 'noindex', urls: [baseUrl] })]),
            extensions: [],
        });
        expect(auditCalls).toEqual([]);
        await expect(host.invokeAction('audit/run', { siteId: site.id, includeExtensions: true },
            { surface: 'ui', requesterAccount: { accountId: 'requester' } })).resolves.toMatchObject({
            extensions: [expect.objectContaining({ code: 'healthy_extension', source: contributor })],
        });
        expect(sqlite.statements.length).toBe(before);
    });

    it.each([true, false])('uses native Search Console over transferred Keywords and Search Report rows even when the observation is empty (current has rows: %s)', async (hasCurrent) => {
        const { baseUrl } = await siteFixture();
        const prior = { startDate: '2026-10-11', endDate: '2026-11-07' };
        const current = { startDate: '2026-11-08', endDate: '2026-12-05' };
        const query = (period: typeof current, key: string, clicks: number, impressions: number, position: number): GrowthRow => ({
            kind: 'gscDimension', id: growthGscDimensionRowId(growthGscDimensionRowPrefix(baseUrl, 'query', { windowStart: period.startDate, windowEnd: period.endDate }), key),
            value: { property: baseUrl, dimension: 'query', windowStart: period.startDate, windowEnd: period.endDate,
                key, clicks, impressions, position, ctr: clicks / impressions, syncedAt: 123 },
        });
        const cloudRows: GrowthRow[] = [
            { kind: 'site', id: 'foreign-earlier-site-row',
                value: { property: 'https://other.example', latestFinalDate: '2026-09-30',
                    windowStart: '2026-09-03', windowEnd: '2026-09-30', syncedAt: 123 } },
            { kind: 'site', id: growthGscSyncStateRowId(baseUrl),
                value: { property: baseUrl, latestFinalDate: current.endDate,
                    windowStart: current.startDate, windowEnd: current.endDate, syncedAt: 123 } },
            query(prior, 'growth', 4, 32, 11),
            query({ startDate: '2026-11-07', endDate: '2026-12-04' }, 'growth', 80, 90, 1),
            ...(hasCurrent ? [query(current, 'growth', 12, 96, 8), query(current, 'untracked', 15, 20, 1)] : []),
        ];
        const cloudHistoryReads: Array<{ kind: GrowthRow['kind']; idPrefix?: string }> = [];
        const { site, host, action, searchRequests, sqlite } = await hostFixture(baseUrl, {
            cloudPlacement: true, cloudRows, cloudHistoryReads,
        });
        for (const migration of seoDatabase.migrations) await migration.up(sqlite.db);
        const transferredPage = `${baseUrl}/stale-transferred-page`;
        const urls = [baseUrl + '/', baseUrl + '/article'];
        const staleJoint = JSON.stringify(['growth', baseUrl + '/retained-joint-page']);
        const jointWindow = { windowStart: current.startDate, windowEnd: current.endDate };
        Object.assign(cloudRows[1]!.value, { queryPageWindow: jointWindow });
        if (hasCurrent) for (const url of urls) {
            const key = JSON.stringify(['growth', url]);
            cloudRows.push({ kind: 'gscDimension',
                id: growthGscDimensionRowId(growthGscDimensionRowPrefix(baseUrl, 'query_page', jointWindow), key),
                value: { property: baseUrl, dimension: 'query_page', ...jointWindow,
                    key, clicks: 4, impressions: 32, position: 11, ctr: 0.125, syncedAt: 123 },
            });
        }
        const transferredRows = [
            ['query', 'growth', current],
            ['query', 'stale-transferred-term', current],
            ['page', transferredPage, current],
            ['query', 'growth', prior],
            ['query', 'retained-prior-term', prior],
            ['query_page', staleJoint, current],
        ] as const;
        for (const [dimension, key, period] of transferredRows) {
            await sqlite.db.execute(`INSERT INTO search_dimensions
                (site_id,source,property,dimension,key,window_start,window_end,clicks,impressions,ctr,position,incomplete,synced_at)
                VALUES (?,'gsc',?,?,?,?,?,3,25,0.12,19,0,100)`,
            [site.id, baseUrl, dimension, key, period.startDate, period.endDate]);
        }
        const transferred = await exportSiteHistoryPage(sqlite.db, site.id, 'search_dimensions', null, new AbortController().signal);
        expect(transferred.rows).toHaveLength(transferredRows.length);
        cloudRows.push(...transferred.rows);
        await action(SEO_ACTION_IDS.keywordsSave, { name: 'Site terms', siteId: site.id,
            terms: [{ id: 'term', keyword: ' Growth ', priority: 1, source: 'manual' }] });
        const open = (surface: 'agent' | 'ui') => host.invokeAction(SEO_ACTION_IDS.keywordsList, {
            siteId: site.id, includeTracking: true,
        }, { surface, requesterAccount: { accountId: 'requester' } });

        const app = await open('ui');
        const session = await open('agent');
        expect(app).toEqual(session);
        expect.soft(session).toMatchObject({ tracking: { gsc: { status: 'ready', evidence: {
            periods: { current, prior },
            terms: [{ keyword: ' Growth ', coverage: hasCurrent ? 'comparable' : 'omitted',
                current: hasCurrent ? { clicks: 12, impressions: 96, position: 8 } : null,
                prior: { clicks: 4, impressions: 32, position: 11 },
                delta: hasCurrent ? { clicks: 8, impressions: 64, position: -3 } : null }],
            cannibalization: { findings: hasCurrent ? [{ keyword: 'growth', urls }] : [] },
        } } } });
        const queryReads = cloudHistoryReads.filter(read => read.kind === 'gscDimension').map(read => read.idPrefix);
        const prefix = ({ startDate, endDate }: typeof current) =>
            growthGscDimensionRowPrefix(baseUrl, 'query', { windowStart: startDate, windowEnd: endDate });
        expect.soft(queryReads).toHaveLength(6);
        expect.soft(new Set(queryReads)).toEqual(new Set([prefix(current), prefix(prior),
            growthGscDimensionRowPrefix(baseUrl, 'query_page', jointWindow)]));
        const retainedCrawlId = 'cannibalization-crawl';
        cloudRows.push({
            kind: 'crawl', id: retainedCrawlId, value: {
                header: { servingUrl: baseUrl, trigger: 'manual', startedAt: 1, finishedAt: 2 },
                summary: { state: 'succeeded', pagesTotal: 1, discovery: 'links',
                    sitemapStatus: 'absent', truncated: false, graphObserved: true },
            },
        }, { kind: 'crawlPage', id: JSON.stringify([retainedCrawlId, urls[0]]), value: { crawlId: retainedCrawlId, page: {
            url: urls[0], statusCode: 200, robotsMeta: null, title: 'Docs',
            inSitemap: false, schemaTypes: [], jsonLd: 'absent', fetchedAt: 2, analysis: htmlAnalysis,
        } } });
        const audit = await host.invokeAction(SEO_ACTION_IDS.audit, { siteId: site.id },
            { surface: 'ui', requesterAccount: { accountId: 'requester' } }) as { findings: { code: string; urls: string[] }[] };
        expect(audit.findings.filter(finding => finding.code === 'gsc_keyword_cannibalization')
            .map(finding => finding.urls)).toEqual(hasCurrent ? [urls] : []);
        const report = await host.invokeAction(SEO_ACTION_IDS.searchReport, { siteId: site.id, source: 'gsc' },
            { surface: 'ui', requesterAccount: { accountId: 'requester' } });
        expect(report).toMatchObject({ dimensions: expect.arrayContaining([
            expect.objectContaining({ dimension: 'query', key: 'retained-prior-term', windowEnd: prior.endDate }),
        ]) });
        expect(report).toHaveProperty('dimensions');
        const { dimensions } = report as { dimensions: Array<{ key: string; windowEnd: string | null }> };
        expect(dimensions.filter(row => row.windowEnd === current.endDate).map(row => row.key).sort())
            .toEqual((hasCurrent ? [...urls.map(url => JSON.stringify(['growth', url])), 'growth', 'untracked'] : []).sort());
        const priorReport = await host.invokeAction(SEO_ACTION_IDS.searchReport, {
            siteId: site.id, source: 'gsc', ...prior,
        }, { surface: 'ui', requesterAccount: { accountId: 'requester' } });
        expect(priorReport).toMatchObject({ dimensions: [
            { dimension: 'query', key: 'growth', windowStart: prior.startDate, windowEnd: prior.endDate,
                clicks: 4, impressions: 32, position: 11 },
            { dimension: 'query', key: 'growth', windowStart: prior.endDate, position: 1 },
            { dimension: 'query', key: 'retained-prior-term', windowEnd: prior.endDate, clicks: 3 },
        ] });
        const dashboard = await host.invokeAction(SEO_ACTION_IDS.gscReport, { siteId: site.id },
            { surface: 'ui', requesterAccount: { accountId: 'requester' } });
        expect(dashboard).toMatchObject({
            queries: hasCurrent ? expect.arrayContaining([expect.objectContaining({ key: 'growth', position: 8 })]) : [],
            pages: [],
            opportunities: { strikingDistance: hasCurrent ? [expect.objectContaining({ key: 'growth', position: 8 })] : [] },
        });
        expect(searchRequests).toHaveLength(0);
    });

    it('includes retained intermediate query observations in a date-bounded Cloud search report', async () => {
        const property = 'https://search-window.example/';
        const current = { windowStart: '2026-11-08', windowEnd: '2026-12-05' };
        const middle = { windowStart: '2026-10-12', windowEnd: '2026-11-08' };
        const prior = { windowStart: '2026-10-11', windowEnd: '2026-11-07' };
        const { machine, cloud, rows, placementService } = movableHistoryFixture();
        const { site, action } = await hostFixture(property, { growthPlacementService: placementService });
        const move = (destination: typeof cloud | typeof machine) => action(SEO_ACTION_IDS.siteMove, { siteId: site.id, destination });
        await expect(move(cloud)).resolves.toMatchObject({ placement: cloud });
        rows.push(
            { kind: 'site', id: growthGscSyncStateRowId(property),
                value: { property, latestFinalDate: current.windowEnd, ...current, syncedAt: 123 } },
            ...([['current', current], ['middle', middle], ['prior', prior]] as const).map(([key, window]) => ({
                kind: 'gscDimension' as const, id: growthGscDimensionRowId(growthGscDimensionRowPrefix(property, 'query', window), key),
                value: { property, dimension: 'query', key, ...window, clicks: 4, impressions: 20, ctr: 0.2, position: 4, syncedAt: 123 },
            })),
        );
        const report = () => action(SEO_ACTION_IDS.searchReport, {
            siteId: site.id, source: 'gsc', startDate: '2026-10-12', endDate: '2026-10-12',
        });
        const before = await report();
        expect(before).toMatchObject({ dimensions: [{ key: 'middle', ...middle }, { key: 'prior', ...prior }] });
        await expect(move(machine)).resolves.toMatchObject({ placement: machine });
        await expect(report()).resolves.toEqual(before);
    });

    it('keeps the same migrated prior Search Console query in Keywords and Search Report after moving to Cloud', async () => {
        const { baseUrl } = await siteFixture();
        const prior = { startDate: '2026-10-11', endDate: '2026-11-07' };
        const current = { startDate: '2026-11-08', endDate: '2026-12-05' };
        const window = { windowStart: current.startDate, windowEnd: current.endDate };
        const keyword = 'legacy carried keyword';
        const { cloud, rows, placementService } = movableHistoryFixture();
        let migratedSiteId: string;
        const { site, action, host, searchRequests } = await hostFixture(baseUrl, {
            growthPlacementService: placementService,
            beforeSearchMigration: async db => {
                await db.execute('INSERT INTO gsc_daily VALUES (?,?,?,?,?,?,?)',
                    [migratedSiteId, prior.endDate, 7, 42, 1 / 6, 13, 100]);
                await db.execute('INSERT INTO gsc_dimensions VALUES (?,?,?,?,?,?,?,?,?,?,?)',
                    [migratedSiteId, 'query', keyword, 7, 42, 1 / 6, 13, prior.startDate, prior.endDate, 0, 100]);
            },
        });
        migratedSiteId = site.id;
        await action(SEO_ACTION_IDS.keywordsSave, { name: 'Site terms', siteId: site.id,
            terms: [{ id: 'legacy', keyword, priority: 1, source: 'manual' }] });
        await expect(action(SEO_ACTION_IDS.siteMove, { siteId: site.id, destination: cloud }))
            .resolves.toMatchObject({ placement: cloud, revision: 3 });
        expect(rows).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'seoHistory',
            value: { table: 'search_dimensions', row: expect.objectContaining({ property: '', key: keyword }) },
        })]));
        rows.push({ kind: 'site', id: growthGscSyncStateRowId(baseUrl),
            value: { property: baseUrl, latestFinalDate: current.endDate, ...window, syncedAt: 123 } },
        { kind: 'gscDimension', id: growthGscDimensionRowId(growthGscDimensionRowPrefix(baseUrl, 'query', window), keyword),
            value: { property: baseUrl, dimension: 'query', key: keyword, ...window,
                clicks: 9, impressions: 60, ctr: 0.15, position: 11, syncedAt: 123 } });
        const context = { surface: 'ui' as const, requesterAccount: { accountId: 'requester' } };
        await expect(host.invokeAction(SEO_ACTION_IDS.searchReport, { siteId: site.id, source: 'gsc', ...prior }, context))
            .resolves.toMatchObject({ dimensions: [{ dimension: 'query', key: keyword, windowEnd: prior.endDate,
                clicks: 7, impressions: 42, position: 13 }] });
        await expect(host.invokeAction(SEO_ACTION_IDS.keywordsList, { siteId: site.id, includeTracking: true }, context))
            .resolves.toMatchObject({ tracking: { gsc: { status: 'ready', evidence: {
                periods: { current, prior },
                terms: [{ keyword, coverage: 'comparable',
                    current: { clicks: 9, impressions: 60, position: 11 },
                    prior: { clicks: 7, impressions: 42, position: 13 } }],
            } } } });
        expect(searchRequests).toHaveLength(0);
    });

    it('keeps an empty latest Home observation empty after moving back to the Machine', async () => {
        const { baseUrl } = await siteFixture();
        const prior = { startDate: '2026-10-11', endDate: '2026-11-07' };
        const current = { startDate: '2026-11-08', endDate: '2026-12-05' };
        const { machine, cloud, rows, placementService } = movableHistoryFixture();
        const { site, action, host, sqlite } = await hostFixture(baseUrl, { growthPlacementService: placementService });
        await action('gsc/local-report', { siteId: site.id });
        for (const [key, period] of [['retained prior term', prior], ['superseded current term', current]] as const) {
            await sqlite.db.execute(`INSERT INTO search_dimensions
                (site_id,source,property,dimension,key,window_start,window_end,clicks,impressions,ctr,position,incomplete,synced_at)
                VALUES (?,'gsc',?,'query',?,?,?,3,25,0.12,19,0,100)`,
            [site.id, baseUrl, key, period.startDate, period.endDate]);
        }
        await sqlite.db.execute(`INSERT INTO search_daily
            (site_id,source,property,date,clicks,impressions,ctr,position,synced_at)
            VALUES (?,'gsc',?,?,3,25,0.12,19,100)`, [site.id, baseUrl, current.endDate]);
        await expect(action(SEO_ACTION_IDS.siteMove, { siteId: site.id, destination: cloud }))
            .resolves.toMatchObject({ placement: cloud });
        const keyword = 'retained prior term';
        await action(SEO_ACTION_IDS.keywordsSave, { name: 'Site terms', siteId: site.id,
            terms: [{ id: 'term', keyword, priority: 1, source: 'manual' }] });
        const superseded = rows.find(row => row.kind === 'seoHistory' && row.value.table === 'search_dimensions'
            && typeof row.value.row === 'object' && row.value.row !== null && 'key' in row.value.row
            && row.value.row.key === 'superseded current term')!;
        rows.splice(rows.indexOf(superseded), 1);
        await expect.soft(host.invokeAction(SEO_ACTION_IDS.keywordsList, { siteId: site.id, includeTracking: true },
            { surface: 'ui', requesterAccount: { accountId: 'requester' } }))
            .resolves.toMatchObject({ tracking: { gsc: { status: 'ready', evidence: {
                periods: { current, prior },
                terms: [{ keyword, current: null, prior: { position: 19 }, delta: null }],
            } } } });
        rows.push(superseded);
        rows.push({ kind: 'site', id: growthGscSyncStateRowId(baseUrl),
            value: { property: baseUrl, latestFinalDate: current.endDate, windowStart: current.startDate,
                windowEnd: current.endDate, syncedAt: 123 } });
        const context = { surface: 'ui' as const, requesterAccount: { accountId: 'requester' } };
        const report = () => host.invokeAction(SEO_ACTION_IDS.gscReport, { siteId: site.id }, context);
        await expect(report()).resolves.toMatchObject({ queries: [] });
        await expect(action(SEO_ACTION_IDS.siteMove, { siteId: site.id, destination: machine }))
            .resolves.toMatchObject({ placement: machine });
        await expect(report()).resolves.toMatchObject({ queries: [], pages: [] });
        await expect(host.invokeAction(SEO_ACTION_IDS.searchReport, {
            siteId: site.id, source: 'gsc', ...prior,
        }, context)).resolves.toMatchObject({ dimensions: [{ key: 'retained prior term' }] });
    });

    it('reads a Cloud GSC report and compares the chosen deploy without unrelated header pages', async () => {
        const { baseUrl } = await siteFixture();
        const cloudHistoryReads: Array<{ kind: GrowthRow['kind']; idPrefix?: string }> = [];
        const page = (url: string) => ({ url, statusCode: 200, fetchError: null, redirectUrl: null,
            title: null, metaDescription: null, canonicalUrl: null, h1: null, robotsMeta: null, inSitemap: false,
            ogTitle: null, ogDescription: null, ogImage: null, schemaTypes: [], jsonLd: '[]',
            canonicalStatus: null, ttfbMs: null, fetchedAt: Date.parse('2026-11-20T12:00:00Z') });
        const crawl = (id: string, startedAt: string, pagesTotal: number, deploymentId: string | null): GrowthRow => ({
            kind: 'crawl', id, value: { header: { trigger: 'manual', environmentId: null, deploymentId,
                receiptRevision: null, servingUrl: baseUrl, startedAt: Date.parse(startedAt),
                deploymentObservedAt: deploymentId ? Date.parse(startedAt) : null,
                finishedAt: Date.parse(startedAt) + 60_000, commitSha: deploymentId ? 'abc' : null },
                summary: { state: 'succeeded', truncated: false, pagesTotal } } });
        const cloudRows: GrowthRow[] = [
            { kind: 'gscDay', id: `${baseUrl}:2026-12-04`, value: { property: baseUrl, date: '2026-12-04',
                clicks: 2, impressions: 20, ctr: 0.1, position: 13 } },
            { kind: 'gscDay', id: `${baseUrl}:2026-12-05`, value: { property: baseUrl, date: '2026-12-05',
                clicks: 4, impressions: 50, ctr: 0.08, position: 11, syncedAt: 123 } },
            { kind: 'gscDimension', id: JSON.stringify([baseUrl, 'query', 'growth']),
                value: { property: baseUrl, dimension: 'query', key: 'growth', windowStart: '2026-11-08',
                    windowEnd: '2026-12-06', clicks: 4, impressions: 50, ctr: 0.08, position: 11, syncedAt: 123 } },
            { kind: 'gscDimension', id: JSON.stringify([baseUrl, 'page', `${baseUrl}/observed`]),
                value: { property: baseUrl, dimension: 'page', key: `${baseUrl}/observed`, windowStart: '2026-11-08',
                    windowEnd: '2026-12-05', clicks: 4, impressions: 50, ctr: 0.08, position: 11, syncedAt: 123 } },
            crawl('cloud-deploy-crawl', '2026-11-20T12:00:00Z', 2, 'deploy-1'),
            { kind: 'crawlPage', id: JSON.stringify(['cloud-deploy-crawl', `${baseUrl}/unobserved`]), value: { crawlId: 'cloud-deploy-crawl',
                page: page(`${baseUrl}/unobserved`) } },
            { kind: 'crawlPage', id: JSON.stringify(['cloud-deploy-crawl', `${baseUrl}/observed`]), value: { crawlId: 'cloud-deploy-crawl',
                page: page(`${baseUrl}/observed`) } },
            crawl('old-crawl', '2026-10-20T12:00:00Z', 30, null),
            ...Array.from({ length: 30 }, (_, index): GrowthRow => ({ kind: 'crawlPage',
                id: JSON.stringify(['old-crawl', `${baseUrl}/old-${index}`]), value: { crawlId: 'old-crawl',
                    page: page(`${baseUrl}/old-${index}`) } })),
        ];
        let searchDimensionsUnavailable = false;
        const isDimensionRead = (kind: GrowthRow['kind'], idPrefix?: string) => kind === 'gscDimension'
            || (kind === 'seoHistory' && idPrefix?.startsWith(transferPrefix('search_dimensions')) === true);
        const { site, host, sqlite, searchRequests } = await hostFixture(baseUrl, { cloudPlacement: true, cloudHistoryMoving: true,
            cloudRows, cloudHistoryReads,
            refuseCloudHistoryRead: (kind, idPrefix) => searchDimensionsUnavailable && isDimensionRead(kind, idPrefix),
        });
        for (const migration of seoDatabase.migrations) await migration.up(sqlite.db);
        await sqlite.db.execute(`INSERT INTO search_dimensions
            (site_id,source,property,dimension,key,window_start,window_end,clicks,impressions,ctr,position,incomplete,synced_at)
            VALUES (?,'gsc',?,'query','legacy','2026-11-08','2026-12-05',4,50,0.08,11,0,123)`, [site.id, baseUrl]);
        const transferred = await exportSiteHistoryPage(sqlite.db, site.id, 'search_dimensions', null, new AbortController().signal);
        cloudRows.push(...transferred.rows);
        const before = sqlite.statements.length;
        const result = await host.invokeAction('gsc/report', { siteId: site.id },
            { surface: 'ui', requesterAccount: { accountId: 'requester' } });
        expect(result).toMatchObject({ daily: [{ date: '2026-12-04', impressions: 20 }, { date: '2026-12-05', impressions: 50 }],
            queries: [{ key: 'legacy', impressions: 50 }], latestFinalDate: '2026-12-05',
            opportunities: { notInTopRows: [`${baseUrl}/unobserved`] },
            deploys: [expect.objectContaining({ crawlId: 'cloud-deploy-crawl', deploymentId: 'deploy-1' })] });
        expect(result).toHaveProperty('opportunities.notInTopRows', [`${baseUrl}/unobserved`]);
        expect(cloudHistoryReads.filter(read => read.kind === 'crawlPage')).toEqual([
            { kind: 'crawlPage', idPrefix: crawlMemberPrefix('cloud-deploy-crawl') },
        ]);
        expect(cloudHistoryReads.filter(read => read.kind === 'seoHistory').every(read => read.idPrefix !== undefined)).toBe(true);
        await expect(host.invokeAction('gsc/report', { siteId: site.id, compareDeployCrawlId: 'cloud-deploy-crawl',
            connectedAccount: { service: { pluginId: 'happier.seo', localId: 'gsc' }, accountId: 'search' } },
        { surface: 'ui', requesterAccount: { accountId: 'requester' } }))
            .resolves.toMatchObject({ deployComparison: { status: 'comparable' } });
        expect(sqlite.statements.length).toBe(before);
        await sqlite.db.execute(`INSERT INTO crawls
            (id, site_id, trigger, deployment_id, deployment_observed_at, serving_url, state, started_at)
            VALUES ('imported-deploy-crawl', ?, 'manual', 'imported-deploy', ?, ?, 'succeeded', ?),
              ('cloud-deploy-crawl', ?, 'manual', 'duplicate-deploy', ?, ?, 'succeeded', ?)`, [
            site.id, Date.parse('2026-11-19T12:00:00Z'), baseUrl, Date.parse('2026-11-19T12:00:00Z'),
            site.id, Date.parse('2026-12-05T12:00:00Z'), baseUrl, Date.parse('2026-12-05T12:00:00Z'),
        ]);
        const imported = await exportSiteHistoryPage(sqlite.db, site.id, 'crawls', null, new AbortController().signal);
        cloudRows.push(...imported.rows, crawl('aaa-unrelated', '2026-11-01T12:00:00Z', 1, 'unrelated-deploy'));
        const beforeCompact = sqlite.statements.length;
        const beforeFilteredDetail = searchRequests.length;
        cloudHistoryReads.length = 0;
        searchDimensionsUnavailable = true;
        const connectedAccount = { service: { pluginId: 'happier.seo', localId: 'gsc' }, accountId: 'search' };
        await expect(host.invokeAction(SEO_ACTION_IDS.gscReport, { siteId: site.id, countriesOnly: true, connectedAccount },
            { surface: 'ui', requesterAccount: { accountId: 'requester' } }))
            .resolves.toEqual({ countries: ['USA', 'CAN'] });
        expect(searchRequests.slice(beforeFilteredDetail).map(input => input.dimensions)).toEqual([['country']]);
        const beforeCountryImpact = searchRequests.length;
        const detail = (compareDeployCrawlId: string) => host.invokeAction(SEO_ACTION_IDS.gscReport, {
            siteId: site.id, compareDeployCrawlId, comparisonOnly: true, device: 'mobile', country: 'USA', connectedAccount,
        }, { surface: 'ui', requesterAccount: { accountId: 'requester' } });
        await expect(detail('cloud-deploy-crawl')).resolves.toMatchObject({ deployComparison: {
            status: 'comparable', after: { startDate: '2026-11-20' },
        } });
        expect.soft(searchRequests.slice(beforeCountryImpact).map(input => input.dimensions)).toEqual([['page'], ['page']]);
        expect(searchRequests.slice(beforeCountryImpact).every(input =>
            input.dimensionFilterGroups[0].filters.some((filter: { dimension: string; expression: string }) =>
                filter.dimension === 'country' && filter.expression === 'usa'))).toBe(true);
        await expect(detail('imported-deploy-crawl')).resolves.toMatchObject({ deployComparison: {
            status: 'comparable', after: { startDate: '2026-11-19' },
        } });
        await expect(detail('old-crawl')).rejects.toMatchObject({ code: 'gsc_deploy_not_found' });
        await expect(detail('missing-crawl')).rejects.toMatchObject({ code: 'gsc_deploy_not_found' });
        cloudRows.push(crawl('recent-deploy-crawl', '2026-12-04T12:00:00Z', 0, 'deploy-2'));
        const beforePending = searchRequests.length;
        await expect(detail('recent-deploy-crawl')).resolves.toMatchObject({ deployComparison: { status: 'awaiting_final_data' } });
        expect(searchRequests).toHaveLength(beforePending);
        expect(cloudHistoryReads.filter(read => isDimensionRead(read.kind, read.idPrefix))).toEqual([]);
        expect(cloudHistoryReads.filter(read => read.kind === 'crawl'
            || (read.kind === 'seoHistory' && read.idPrefix === transferPrefix('crawls'))),
        'A chosen Cloud deploy must not read unrelated native or imported crawl header pages').toEqual([]);
        expect(sqlite.statements.length).toBe(beforeCompact);
    });

    it('reopens retained Cloud deploy Search impact without a Search Console connection', async () => {
        const property = 'https://impact.example.test';
        const url = property + '/guide';
        const before = { windowStart: '2026-11-13', windowEnd: '2026-11-19' };
        const after = { windowStart: '2026-11-20', windowEnd: '2026-11-26' };
        const observedAt = Date.parse('2026-11-20T12:00:00Z');
        const cloudRows: GrowthRow[] = [
            { kind: 'crawl', id: 'late-deploy', value: { header: { trigger: 'manual', deploymentId: 'late-deploy',
                servingUrl: property, startedAt: observedAt, deploymentObservedAt: observedAt, finishedAt: observedAt + 1 },
                summary: { state: 'succeeded', truncated: false, pagesTotal: 0 } } },
            { kind: 'gscDay', id: `${property}:${after.windowEnd}`, value: { property, date: after.windowEnd,
                clicks: 1, impressions: 10, ctr: 0.1, position: 5 } },
            { kind: 'gscDimension', id: growthGscDimensionRowId(growthGscDimensionRowPrefix(property, 'page', before), url),
                value: { property, ...before, dimension: 'page', key: url, clicks: 1, impressions: 10, ctr: 0.1, position: 5 } },
            { kind: 'gscDimension', id: growthGscDimensionRowId(growthGscDimensionRowPrefix(property, 'page', after), url),
                value: { property, ...after, dimension: 'page', key: url, clicks: 1, impressions: 5, ctr: 0.2, position: 5 } },
        ];
        const { host: firstClient, site, hostServices, searchRequests } = await hostFixture(property, { cloudPlacement: true, cloudRows });
        for (const host of [firstClient, await createSeoTestHost(hostServices)]) {
            await expect(host.invokeAction(SEO_ACTION_IDS.gscReport, {
                siteId: site.id, compareDeployCrawlId: 'late-deploy', comparisonOnly: true,
            }, { surface: 'ui', requesterAccount: { accountId: 'requester' } })).resolves.toMatchObject({
                deployComparison: { status: 'comparable', changes: [{ url, impressionsDelta: -5 }] },
            });
            expect(searchRequests).toEqual([]);
        }
    });

    describe('Cloud deploy Search impact with retained observations', () => {
        const property = 'https://periods.example.test';
        const url = property + '/guide';
        const before = { startDate: '2026-11-13', endDate: '2026-11-19' };
        const after = { startDate: '2026-11-20', endDate: '2026-11-26' };
        const zero = { clicks: 0, impressions: 0 };
        const observedAt = Date.parse('2026-11-20T12:00:00Z');

        async function retainedComparison(beforePages: number | 'empty' | 'missing', afterPages: number | 'empty' | 'missing',
            googleAvailable = false) {
            const emptyDeployPageStarts: string[] = [];
            const cloudRows: GrowthRow[] = [
                { kind: 'crawl', id: 'release', value: { header: { trigger: 'manual', deploymentId: 'release',
                    servingUrl: property, startedAt: observedAt, deploymentObservedAt: observedAt, finishedAt: observedAt + 1 },
                    summary: { state: 'succeeded', truncated: false, pagesTotal: 0 } } },
                { kind: 'gscDay', id: `${property}:2026-11-28`, value: { property, date: '2026-11-28',
                    clicks: 1, impressions: 6, ctr: 1 / 6, position: 5 } },
            ];
            for (const [{ startDate: windowStart, endDate: windowEnd }, pages] of [[before, beforePages], [after, afterPages]] as const) {
                if (pages === 'empty') emptyDeployPageStarts.push(windowStart);
                if (typeof pages !== 'number') continue;
                const period = { windowStart, windowEnd };
                cloudRows.push({
                    kind: 'gscDimension', id: growthGscDimensionRowId(growthGscDimensionRowPrefix(property, 'page', period), url),
                    value: { property, ...period, dimension: 'page', key: url, clicks: 1, impressions: pages, ctr: 1 / pages, position: 5 },
                });
            }
            cloudRows.push({ kind: 'site', id: growthGscSyncStateRowId(property),
                value: { property, latestFinalDate: '2026-11-28', windowStart: '2026-11-01', windowEnd: '2026-11-28',
                    syncedAt: 123, ...(emptyDeployPageStarts.length ? { emptyDeployPageStarts } : {}) } });
            const requests: Array<{ startDate: string; dimensionFilterGroups?: unknown }> = [];
            const { host, site } = await hostFixture(property, { cloudPlacement: true, cloudRows,
                vendorRequest: async request => {
                    const input = JSON.parse(new TextDecoder().decode(request.body));
                    requests.push(input);
                    if (!googleAvailable) return webResponse(request.url, '{}', 503);
                    const impressions = input.startDate === before.startDate ? 11 : 4;
                    return webResponse(request.url, JSON.stringify({
                        rows: [{ keys: [url], clicks: 1, impressions, ctr: 1 / impressions, position: 5 }],
                    }));
                },
            });
            const report = (options: Record<string, JsonValue> = { comparisonOnly: true }) => host.invokeAction(SEO_ACTION_IDS.gscReport, {
                siteId: site.id, compareDeployCrawlId: 'release',
                connectedAccount: { service: { pluginId: 'happier.seo', localId: 'gsc' }, accountId: 'search' }, ...options,
            }, { surface: 'ui', requesterAccount: { accountId: 'requester' } });
            return { report, requests };
        }

        it.each([
            { beforePages: 'empty', afterPages: 'empty', expectedBefore: { ...before, ...zero }, expectedAfter: { ...after, ...zero }, changes: [] },
            { beforePages: 17, afterPages: 'empty', expectedBefore: before, expectedAfter: { ...after, ...zero }, changes: [{ url, impressionsDelta: -17 }] },
            { beforePages: 'empty', afterPages: 7, expectedBefore: { ...before, ...zero }, expectedAfter: after, changes: [] },
            { beforePages: 19, afterPages: 7, expectedBefore: before, expectedAfter: after, changes: [{ url, impressionsDelta: -12 }] },
        ] as const)('compares retained periods ($beforePages before, $afterPages after) without Google',
            async ({ beforePages, afterPages, expectedBefore, expectedAfter, changes }) => {
                const { report, requests } = await retainedComparison(beforePages, afterPages);
                for (const options of [{ comparisonOnly: true }, {}] as const) {
                    await expect.soft(report(options)).resolves.toMatchObject({ deployComparison: {
                        status: 'comparable', before: expectedBefore, after: expectedAfter, incomplete: false, changes,
                    } });
                }
                expect(requests).toEqual([]);
            });

        it('returns the provider failure for a period with no completed observation', async () => {
            const { report, requests } = await retainedComparison('empty', 'missing');
            await expect(report()).rejects.toMatchObject({ code: 'gsc_unavailable' });
            expect(requests.map(input => input.startDate)).toEqual([after.startDate]);
        });

        it('uses the live provider for a country and device selection', async () => {
            const { report, requests } = await retainedComparison('empty', 'empty');
            await expect(report({ comparisonOnly: true, country: 'USA', device: 'mobile' }))
                .rejects.toMatchObject({ code: 'gsc_unavailable' });
            expect(requests.map(input => input.startDate).sort()).toEqual([before.startDate, after.startDate]);
            expect(requests.every(input => input.dimensionFilterGroups)).toBe(true);
            expect(gscReportInput.safeParse({ siteId: 'site', page: url }).success).toBe(false);
            expect(gscReportInput.safeParse({ siteId: 'site', query: 'guide' }).success).toBe(false);
        });

        it('continues to compare live observations for periods absent from history', async () => {
            const { report, requests } = await retainedComparison('missing', 'missing', true);
            await expect(report()).resolves.toEqual({ deployComparison: {
                status: 'comparable', before, after, incomplete: false, changes: [{ url, impressionsDelta: -7 }],
            } });
            expect(requests.map(input => input.startDate).sort()).toEqual([before.startDate, after.startDate]);
        });
    });

    it('keeps the daily rows and the other comparison when one deploy comparison cannot be read', async () => {
        const signal = new AbortController().signal;
        const http = { async request({ url, body }: Parameters<HttpService['request']>[0]) {
            const input = JSON.parse(new TextDecoder().decode(body as Uint8Array)) as { dimensions: string[]; startDate: string; endDate: string };
            if (input.dimensions[0] === 'page' && input.endDate === '2026-11-19') return webResponse(url, '{}', 503);
            return webResponse(url, JSON.stringify({ rows: [{ keys: input.dimensions.map(name => name === 'date' ? '2026-12-05' : 'https://example.com/'),
                clicks: 1, impressions: 2, ctr: 0.5, position: 3 }] }));
        } } as Pick<HttpService, 'request'>;
        const result = await fetchHostedGscSync({ gscProperty: 'https://example.com/', accessToken: 'token', http, signal,
            deployDays: ['2026-11-20'] });
        expect(result.daily).toHaveLength(1);
        expect(result.deployPages).toEqual([expect.objectContaining({ windowStart: '2026-11-20', windowEnd: '2026-11-26' })]);
    });

    it('reads daily observations for the selected property and retains legacy days as a fallback', async () => {
        const property = 'https://selected.example/';
        const cloudRows: GrowthRow[] = [];
        const cloudHistoryPages: Array<readonly GrowthRow[]> = [];
        const { site, action } = await hostFixture(property, { cloudPlacement: true, cloudRows, cloudHistoryPages });
        const day = (property: string, date: string): GrowthRow => ({
            kind: 'seoHistory', id: seoHistoryRowId('search_daily', site.id, 'gsc', property, date),
            value: { table: 'search_daily', row: { site_id: site.id, source: 'gsc', property, date,
                clicks: 1, impressions: 2, ctr: 0.5, position: 3, synced_at: 4 } },
        });
        const legacy = day('', '2026-12-01');
        const selected = day(property, '2026-12-02');
        const native: GrowthRow = { kind: 'gscDay', id: `${property}:2026-12-03`,
            value: { property, date: '2026-12-03', clicks: 2, impressions: 4, ctr: 0.5, position: 3 } };
        cloudRows.push(legacy, native);
        for (let i = 0; i < 12; i++) {
            const other = `https://other-${i}.example/`;
            cloudRows.push(day(other, '2026-12-01'), {
                kind: 'gscDay', id: `${other}:2026-12-03`, value: { property: other, date: '2026-12-03', clicks: 2, impressions: 4, ctr: 0.5, position: 3 },
            });
        }
        const read = () => action(SEO_ACTION_IDS.gscReport, { siteId: site.id });
        const dailyRows = () => cloudHistoryPages.flat().filter(row =>
            row.kind === 'gscDay' || row.kind === 'seoHistory' && row.value.table === 'search_daily');
        await expect(read()).resolves.toMatchObject({ daily: [{ date: '2026-12-01' }, { date: '2026-12-03' }] });
        expect(new Set(dailyRows().map(row => row.id))).toEqual(new Set([legacy.id, native.id]));

        cloudHistoryPages.length = 0;
        cloudRows.push(selected);
        await expect(read()).resolves.toMatchObject({ daily: [{ date: '2026-12-02' }, { date: '2026-12-03' }] });
        expect(new Set(dailyRows().map(row => row.id))).toEqual(new Set([selected.id, native.id]));
    });

    it('names the last Search sync of a Cloud site and compares deploys across days without observations', async () => {
        const property = 'https://quiet.example.test';
        const day = (date: string, impressions: number): GrowthRow => ({ kind: 'gscDay', id: `${property}:${date}`,
            value: { property, date, clicks: 1, impressions, ctr: 0.1, position: 5 } });
        const deploy = (id: string, at: string): GrowthRow => ({ kind: 'crawl', id, value: { header: { trigger: 'manual', deploymentId: id,
            servingUrl: property, startedAt: Date.parse(at), deploymentObservedAt: Date.parse(at), finishedAt: Date.parse(at) + 1 },
            summary: { state: 'succeeded', truncated: false, pagesTotal: 0 } } });
        const { host, site } = await hostFixture(property, { cloudPlacement: true, cloudRows: [
            { kind: 'site', id: growthGscSyncStateRowId(property), value: { property, latestFinalDate: '2026-12-05',
                windowStart: '2026-11-08', windowEnd: '2026-12-05', syncedAt: 456 } },
            // Search Console leaves a day out when nobody saw the site: no row for 15 and 22 November.
            day('2026-11-10', 5), day('2026-11-13', 20), day('2026-11-19', 20), day('2026-11-20', 20), day('2026-12-05', 1),
            deploy('compared', '2026-11-20T20:00:00Z'), deploy('before-history', '2026-11-14T20:00:00Z'),
        ] });
        const ui = { surface: 'ui', requesterAccount: { accountId: 'requester' } } as const;
        await expect(host.invokeAction(SEO_ACTION_IDS.crawlsList, { siteId: site.id }, ui)).resolves.toMatchObject({ searchSyncedAt: 456 });
        const change = async (range: { startDate?: string; endDate?: string }) => {
            const report = await host.invokeAction(SEO_ACTION_IDS.gscReport, { siteId: site.id, ...range }, ui) as {
                daily: { date: string }[]; deploys: { crawlId: string; impressionsChange: number | null }[] };
            return { days: report.daily.map(row => row.date),
                changes: Object.fromEntries(report.deploys.map(row => [row.crawlId, row.impressionsChange])) };
        };
        const changes = { compared: -50, 'before-history': null };
        await expect(change({})).resolves.toMatchObject({ changes });
        await expect(change({ startDate: '2026-11-19', endDate: '2026-11-20' })).resolves
            .toEqual({ days: ['2026-11-19', '2026-11-20'], changes });
    });

    it('pages Cloud crawl details and diffs from the requested cursor', async () => {
        const baseUrl = 'https://paged.example';
        const reads: Array<{ kind: GrowthRow['kind']; idPrefix?: string; afterId?: string }> = [];
        const urls = Array.from({ length: 5 }, (_, index) => `${baseUrl}/page-${index}`);
        const crawl = (id: string, startedAt: number, pagesTotal = urls.length): GrowthRow => ({ kind: 'crawl', id,
            value: { header: { trigger: 'manual', servingUrl: baseUrl, startedAt, finishedAt: startedAt + 1 },
                summary: { state: 'succeeded', pagesTotal, truncated: false } } });
        const page = (crawlId: string, url: string, title: string): GrowthRow => ({ kind: 'crawlPage',
            id: JSON.stringify([crawlId, url]), value: { crawlId, page: { url, title, statusCode: 200,
                fetchError: null, redirectUrl: null, metaDescription: null, canonicalUrl: null, h1: null,
                robotsMeta: null, inSitemap: false, ogTitle: null, ogDescription: null, ogImage: null,
                schemaTypes: [], jsonLd: '[]', canonicalStatus: null, ttfbMs: null, fetchedAt: 3 } } });
        const currentId = 'current-crawl';
        const previousId = 'previous-crawl';
        const cloudRows = [crawl(currentId, 2), crawl(previousId, 1),
            ...urls.flatMap(url => [page(currentId, url, 'New'), page(previousId, url, 'Old')])];
        const { site, host } = await hostFixture(baseUrl, { cloudPlacement: true, cloudRows, cloudHistoryReads: reads });
        const invoke = (id: string, input: JsonValue) => host.invokeAction(id, input,
            { surface: 'ui', requesterAccount: { accountId: 'requester' } });
        // Home keeps these rows, so no Machine has to be online to read them.
        for (const id of [SEO_ACTION_IDS.crawlsList, SEO_ACTION_IDS.pagesList, SEO_ACTION_IDS.crawlDiff]) {
            expect(plugin.manifest.contributes.actions.find(action => action.id === id)?.execution.target, id).toBe('account');
        }
        await expect(invoke(SEO_ACTION_IDS.crawlsList, { siteId: site.id })).resolves.toMatchObject({
            items: [{ crawlId: currentId }, { crawlId: previousId }] });
        const first = await invoke(SEO_ACTION_IDS.pagesList, { siteId: site.id, crawlId: currentId, limit: 2 });
        expect(first).toMatchObject({ items: [{ url: urls[0] }, { url: urls[1] }], nextCursor: urls[1] });
        reads.length = 0;
        const second = await invoke(SEO_ACTION_IDS.pagesList, { siteId: site.id, crawlId: currentId,
            after: urls[1], limit: 2 });
        expect(second).toMatchObject({ items: [{ url: urls[2] }, { url: urls[3] }], nextCursor: urls[3] });
        expect(reads.filter(read => read.kind === 'crawlPage')).toEqual([{
            kind: 'crawlPage', idPrefix: crawlMemberPrefix(currentId), afterId: JSON.stringify([currentId, urls[1]]),
        }]);

        const firstDiff = await invoke(SEO_ACTION_IDS.crawlDiff, { siteId: site.id, crawlId: currentId });
        expect(firstDiff).toMatchObject({ changes: expect.arrayContaining([expect.objectContaining({ url: urls[0] })]),
            nextCursor: null });
        reads.length = 0;
        await invoke(SEO_ACTION_IDS.crawlDiff, { siteId: site.id, crawlId: currentId, after: urls[1] });
        expect(reads.filter(read => read.kind === 'crawlPage')).toEqual(expect.arrayContaining([
            { kind: 'crawlPage', idPrefix: crawlMemberPrefix(currentId), afterId: JSON.stringify([currentId, urls[1]]) },
            { kind: 'crawlPage', idPrefix: crawlMemberPrefix(previousId), afterId: JSON.stringify([previousId, urls[1]]) },
        ]));
        cloudRows[0] = crawl(currentId, 2, urls.length + 1);
        await expect(invoke(SEO_ACTION_IDS.crawlDiff, { siteId: site.id, crawlId: currentId }))
            .resolves.toMatchObject({ banners: ['detail_pruned'], changes: [], nextCursor: null });
    });

    it('reads a Machine GSC report on the site Machine when the ambient Machine differs', async () => {
        const { baseUrl } = await siteFixture();
        const { site, host, action } = await hostFixture(baseUrl, { ambientMachineId: 'ambient' });
        await action('gsc/sync', { siteId: site.id, connectedAccount: {
            service: { pluginId: 'happier.seo', localId: 'gsc' }, accountId: 'search',
        } });
        await expect(host.invokeAction('gsc/report', { siteId: site.id }, {
            ...placement, chosenMachine: { ...placement.chosenMachine, machineId: 'ambient' },
        })).resolves.toMatchObject({ daily: [expect.objectContaining({ impressions: 50 })] });
    });

    it('shows sitemap interception and a capped fallback without reporting missing pages', async () => {
        const web = await siteFixture({ interceptSitemap: true });
        const { services, sqlite } = storageAndHttpFixture(web.baseUrl);
        const { signal } = new AbortController();
        const context = { ...placement, services, signal } as unknown as PluginInvocationContext;
        const { site } = await saveSite({ displayName: 'Docs', baseUrl: web.baseUrl, serverId: 'server',
            homeMachineId: 'history', noSitemapPageLimit: 1 }, context);
        const { crawlId } = await trackAdmittedHistoryWork(site.id, context, () => runCrawl({ siteId: site.id }, context, () => {}));
        const snapshot = await readAuditSnapshot(site.id, sqlite.db, signal);
        expect(snapshot?.crawl).toMatchObject({ sitemapStatus: 'inconclusive', discovery: 'links', truncated: true, pagesTotal: 1 });
        expect(web.requests).not.toContain('/article');
        await expect(diffCrawl(site.id, crawlId, sqlite.db, signal)).resolves.toMatchObject({
            banners: ['first_crawl', 'truncated'], counts: { critical: 0 },
        });
    });

    it('uses the longest robots match, combines exact groups, and distinguishes search bots from training bots', () => {
        const robots = parseRobots(`User-agent: *
            Disallow: /
            User-agent: OAI-SearchBot
            Disallow: /archive/*
            User-agent: oai-searchbot
            Allow: /archive/%61$
            User-agent: GPTBot
            Disallow: /`);
        expect(robots.allows('OAI-SearchBot', new URL('https://site.test/archive/a'))).toBe(true);
        expect(robots.allows('OAI-SearchBot', new URL('https://site.test/archive/a/'))).toBe(false);
        expect(robots.matrix(new URL('https://site.test/'))).toEqual(expect.arrayContaining([
            { agent: 'OAI-SearchBot', purpose: 'ai_search', allowed: true },
            { agent: 'Googlebot', purpose: 'traditional_search', allowed: false },
            { agent: 'ChatGPT-User', purpose: 'user_retrieval', allowed: false },
            { agent: 'GPTBot', purpose: 'training', allowed: false },
        ]));
    });
});

describe('SEO daemon Actions', () => {
    it('reads the Site once for an admitted Search Console history write', async () => {
        const { site, action, sqlite, siteReads } = await hostFixture('https://search-write.example');
        const connectedAccount = { service: { pluginId: 'happier.seo', localId: 'gsc' }, accountId: 'search' };
        siteReads.length = 0;
        await action(SEO_ACTION_IDS.gscSync, { siteId: site.id, connectedAccount });
        expect(await sqlite.db.query('SELECT DISTINCT site_id FROM search_daily')).toEqual([{ site_id: site.id }]);
        expect(siteReads).toEqual([site.id]);
    });

    it('keeps digit-bearing robots groups separate from the wildcard group', () => {
        const rules = parseRobots('User-agent: *\nDisallow: /private\nUser-agent: AI2Bot\nDisallow: /');
        const url = new URL(fixtureOrigin);
        expect(rules.allows('HappierBot', url)).toBe(true);
        expect(rules.allows('AI2Bot', url)).toBe(false);
    });

    it('removes only the selected site history and retains measured page timing', async () => {
        const { baseUrl } = await siteFixture();
        const { site, action, sqlite } = await hostFixture(baseUrl);
        const connectedAccount = { service: { pluginId: 'happier.seo', localId: 'gsc' }, accountId: 'search' };
        const crawl = await action('crawls/run', { siteId: site.id }) as { crawlId: string };
        const pages = await action('pages/list', { siteId: site.id, crawlId: crawl.crawlId });
        expect.soft(pages).toMatchObject({ items: expect.arrayContaining([expect.objectContaining({ ttfbMs: expect.any(Number) })]) });
        await action('gsc/sync', { siteId: site.id, connectedAccount });
        const read = (table: string) => sqlite.db.query(`SELECT count(*) AS total FROM ${table}`);
        const tables = ['crawls', 'crawl_pages', 'search_daily', 'search_dimensions'];
        for (const table of tables) expect((await read(table))[0]?.total).toBeGreaterThan(0);
        await sqlite.db.execute("INSERT INTO search_daily VALUES ('other-site','gsc','','2026-01-01',0,0,0,0,0)");
        await action('sites/remove', { siteId: site.id });
        for (const table of tables) expect.soft(await read(table)).toEqual([{ total: table === 'search_daily' ? 1 : 0 }]);
    });

    it('does not recreate history when a Search Console fetch finishes after removal', async () => {
        const { baseUrl } = await siteFixture();
        const { site, action, sqlite, searchBoundary } = await hostFixture(baseUrl);
        const started = Promise.withResolvers<void>();
        const finish = Promise.withResolvers<void>();
        searchBoundary.afterRequest = async () => {
            started.resolve();
            await finish.promise;
        };
        const connectedAccount = { service: { pluginId: 'happier.seo', localId: 'gsc' }, accountId: 'search' };
        const syncing = action('gsc/sync', { siteId: site.id, connectedAccount }).catch(error => error);
        await started.promise;
        try {
            await action('sites/remove', { siteId: site.id });
        } finally {
            finish.resolve();
        }
        const result = await syncing;
        expect.soft(await sqlite.db.query('SELECT site_id FROM search_daily')).toEqual([]);
        expect(result).toMatchObject({ code: 'seo_site_not_found' });
    });

    it.each(['add', 'edit'] as const)('settles trigger effects when a sites/save write is refused (%s)', async mode => {
        const { baseUrl } = await siteFixture();
        const { site, mountedAction: save, action, siteStore, triggers } = await hostFixture(baseUrl, {
            mountedActions: true, siteOptions: mode === 'add' ? undefined : { syncGscDaily: true },
        });
        const before = await action(SEO_ACTION_IDS.sitesList);
        const oldTriggers = [...triggers];
        const input = {
            ...(mode === 'add' ? {} : { id: site.id }),
            displayName: 'Updated site', baseUrl, homeMachineId: 'history', serverId: 'server',
            environmentId: 'production', gscProperty: baseUrl, gscConnectedAccountId: 'search',
            workspaceTarget: { machineId: 'history', directory: '/new-workspace' },
            crawlAfterDeploy: true, syncGscDaily: true,
        };
        const refusal = new PluginError({ code: mode === 'add' ? 'collection_quota_exceeded' : 'plugin_collection_conflict' });
        siteStore.putError = refusal;
        await expect(save(SEO_ACTION_IDS.siteSave, input)).rejects.toMatchObject({
            code: refusal.code,
        });
        expect(await action(SEO_ACTION_IDS.sitesList)).toEqual(before);
        expect([...triggers]).toEqual(oldTriggers);

        const saved = await save(SEO_ACTION_IDS.siteSave, input);
        expect(triggers.size).toBe(2);
        for (const [automationId] of oldTriggers) expect(triggers.has(automationId)).toBe(false);
        expect(await action(SEO_ACTION_IDS.sitesList)).toMatchObject({ items: expect.arrayContaining([
            expect.objectContaining((saved as { site: object }).site),
        ]) });
    });

    it.each([false, true])('preserves accepted triggers after an uncertain sites/save write (read fails: %s)', async refuseReadback => {
        const { baseUrl } = await siteFixture();
        const { site, action, siteStore, siteReads, triggers } = await hostFixture(baseUrl, { siteOptions: { syncGscDaily: true } });
        const old = [...triggers.keys()][0];
        const input = {
            id: site.id, displayName: 'Site', baseUrl, homeMachineId: 'history', serverId: 'server',
            gscProperty: baseUrl, gscConnectedAccountId: 'search', syncGscDaily: true,
            workspaceTarget: { machineId: 'history', directory: '/new-workspace' },
        };
        const refusal = new PluginError({ code: 'plugin_collection_outcome_unknown' });
        Object.assign(siteStore, { putError: refusal, commitBeforeError: true, refuseReadback });
        const reads = siteReads.length;
        await expect(action(SEO_ACTION_IDS.siteSave, input)).rejects.toMatchObject({ code: refusal.code });
        expect(siteReads.slice(reads)).toEqual([site.id, site.id]);
        expect(triggers.has(old)).toBe(refuseReadback);
        expect(triggers.size).toBe(refuseReadback ? 2 : 1);
    });

    it('turns off both daily schedules after reopening a Site whose replacement reply was lost', async () => {
        const { baseUrl } = await siteFixture();
        const { site, action, siteStore, triggers, hostServices } = await hostFixture(baseUrl, {
            siteOptions: { syncGscDaily: true, workspaceTarget: { machineId: 'history', directory: '/old-workspace' } },
        });
        const settings = { id: site.id, displayName: 'Site', baseUrl, homeMachineId: 'history', serverId: 'server',
            gscProperty: baseUrl, gscConnectedAccountId: 'search',
            workspaceTarget: { machineId: 'history', directory: '/new-workspace' } };
        const refusal = new PluginError({ code: 'plugin_collection_outcome_unknown' });
        Object.assign(siteStore, { putError: refusal, commitBeforeError: true, refuseReadback: true });
        await expect(action(SEO_ACTION_IDS.siteSave, { ...settings, syncGscDaily: true })).rejects.toMatchObject({ code: refusal.code });
        const schedules = [...triggers.keys()];
        expect(schedules).toHaveLength(2);

        siteStore.restoreReadback();
        const second = await createSeoTestHost(hostServices);
        const reopened = await second.invokeAction(SEO_ACTION_IDS.sitesList, { siteId: site.id }, { ...placement, surface: 'ui' });
        expect(reopened).toMatchObject({ items: [{ id: site.id, syncGscDaily: true, workspaceTarget: settings.workspaceTarget,
            workflowTriggers: { daily: { automationId: schedules[1] } } }] });
        await expect(second.invokeAction(SEO_ACTION_IDS.siteSave, { ...settings, syncGscDaily: false }, { ...placement, surface: 'ui' }))
            .resolves.toMatchObject({ site: { syncGscDaily: false, workflowTriggers: {} } });
        expect(schedules.filter(id => triggers.has(id))).toEqual([]);

        await expect(second.invokeAction(SEO_ACTION_IDS.siteSave, { ...settings, syncGscDaily: true }, { ...placement, surface: 'ui' }))
            .resolves.toMatchObject({ site: { syncGscDaily: true } });
        expect(triggers.size).toBe(1);
        expect(schedules.some(id => triggers.has(id))).toBe(false);
    });

    it('keeps the original sites/save refusal if compensating removal fails', async () => {
        const { baseUrl } = await siteFixture();
        const { action, siteStore, removalErrors, cleanupWarnings } = await hostFixture(baseUrl);
        const refusal = new PluginError({ code: 'plugin_collection_invalid_value' });
        siteStore.putError = refusal;
        removalErrors.set('automation-1', new PluginError({ code: 'target_unavailable' }));
        await expect(action(SEO_ACTION_IDS.siteSave, {
            displayName: 'New site', baseUrl, homeMachineId: 'history', serverId: 'server',
            gscProperty: baseUrl, gscConnectedAccountId: 'search', syncGscDaily: true,
        })).rejects.toMatchObject({ code: refusal.code });
        expect(cleanupWarnings).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ code: 'target_unavailable' }));
    });

    it.each(['turn off', 'replace', 'move', 'remove'] as const)('goes on when the schedule was already deleted in Workflows (%s)', async mode => {
        const { baseUrl } = await siteFixture();
        const { cloud, placementService } = movableHistoryFixture();
        const { site, action, mountedAction, removalErrors, triggers } = await hostFixture(baseUrl, {
            mountedActions: true, ...(mode === 'move' ? { growthPlacementService: placementService } : {}),
            siteOptions: { syncGscDaily: true, workspaceTarget: { machineId: 'history', directory: '/work/site' },
                cloudGscSecret: { resourceId: 'consented-secret', revision: 1 } },
        });
        const [[old, schedule]] = [...triggers];
        const change = () => {
            const settings = { id: site.id, displayName: 'Site', baseUrl, homeMachineId: 'history', serverId: 'server',
                gscProperty: baseUrl, gscConnectedAccountId: 'search', cloudGscSecret: { resourceId: 'consented-secret', revision: 1 } };
            if (mode === 'remove') return mountedAction(SEO_ACTION_IDS.siteRemove, { siteId: site.id });
            if (mode === 'move') return action(SEO_ACTION_IDS.siteMove, { siteId: site.id, destination: cloud });
            return action(SEO_ACTION_IDS.siteSave, mode === 'turn off' ? { ...settings, syncGscDaily: false }
                : { ...settings, syncGscDaily: true, workspaceTarget: { machineId: 'history', directory: '/new-workspace' } });
        };
        // Still there but unreadable: nothing may be forgotten.
        removalErrors.set(old, new PluginError({ code: 'content_unavailable' }));
        await expect(change()).rejects.toMatchObject({ code: 'content_unavailable' });
        expect(triggers.get(old)).toBe(schedule);
        await expect(action(SEO_ACTION_IDS.sitesList)).resolves.toMatchObject({
            items: [{ id: site.id, workflowTriggers: { daily: { automationId: old } } }] });

        removalErrors.delete(old);
        triggers.delete(old);
        await change();
        expect(triggers.size).toBe(mode === 'replace' || mode === 'move' ? 1 : 0);
        const { items } = await action(SEO_ACTION_IDS.sitesList) as { items: { workflowTriggers?: { daily?: { automationId: string } } }[] };
        expect(items.map(item => item.workflowTriggers?.daily?.automationId)).toEqual(mode === 'remove' ? [] : [[...triggers.keys()][0]]);
    });

    it.each(['turn off', 'replace'] as const)('restores the site when trigger retirement fails and retries the change (%s)', async mode => {
        const { baseUrl } = await siteFixture();
        const { site, action, removalErrors, triggers } = await hostFixture(baseUrl, { siteOptions: { syncGscDaily: true } });
        const before = await action(SEO_ACTION_IDS.sitesList);
        const oldTriggers = [...triggers];
        const [[old]] = oldTriggers;
        const refusal = new PluginError({ code: mode === 'turn off' ? 'approval_required' : 'target_unavailable' });
        removalErrors.set(old, refusal);
        const always = {
            id: site.id, displayName: 'Site', baseUrl, homeMachineId: 'history', serverId: 'server',
            gscProperty: baseUrl, gscConnectedAccountId: 'search',
        };
        const input = mode === 'turn off' ? { ...always, syncGscDaily: false } : {
            ...always, syncGscDaily: true, workspaceTarget: { machineId: 'history', directory: '/new-workspace' },
        };
        await expect(action(SEO_ACTION_IDS.siteSave, input)).rejects.toMatchObject({ code: refusal.code });
        expect(await action(SEO_ACTION_IDS.sitesList)).toEqual(before);
        expect([...triggers]).toEqual(oldTriggers);

        removalErrors.delete(old);
        const saved = await action(SEO_ACTION_IDS.siteSave, input);
        expect(triggers.has(old)).toBe(false);
        if (mode === 'turn off') {
            expect(triggers.size).toBe(0);
            expect(saved).toMatchObject({ site: { syncGscDaily: false, workflowTriggers: {} } });
        } else {
            expect(triggers.size).toBe(1);
            const [replacement] = triggers.keys();
            expect(saved).toMatchObject({ site: { syncGscDaily: true, workspaceTarget: input.workspaceTarget,
                workflowTriggers: { daily: { automationId: replacement } } } });
        }
        expect(await action(SEO_ACTION_IDS.sitesList)).toMatchObject({ items: [(saved as { site: object }).site] });
    });

    it('keeps both old schedules working when retiring one succeeds and the other is refused', async () => {
        const { baseUrl } = await siteFixture();
        const workspaceTarget = { machineId: 'history', directory: '/old-workspace' };
        const { site, action, removalErrors, triggers } = await hostFixture(baseUrl, {
            siteOptions: { environmentId: 'production', crawlAfterDeploy: true, syncGscDaily: true, workspaceTarget },
        });
        const working = [...triggers.values()];
        const daily = [...triggers].find(([, request]) => WorkflowTriggerAddRequestV1Schema.parse(request).trigger.kind === 'schedule')!;
        removalErrors.set(daily[0], new PluginError({ code: 'approval_required' }));
        await expect(action(SEO_ACTION_IDS.siteSave, {
            id: site.id, displayName: 'Site', baseUrl, homeMachineId: 'history', serverId: 'server',
            environmentId: 'production', gscProperty: baseUrl, gscConnectedAccountId: 'search',
            crawlAfterDeploy: true, syncGscDaily: true, workspaceTarget: { ...workspaceTarget, directory: '/new-workspace' },
        })).rejects.toMatchObject({ code: 'approval_required' });
        await expect(action(SEO_ACTION_IDS.sitesList)).resolves.toMatchObject({
            items: [{ id: site.id, workspaceTarget, crawlAfterDeploy: true, syncGscDaily: true }],
        });
        expect([...triggers.values()]).toEqual(expect.arrayContaining(working));
    });

    it('keeps the saved site and its working triggers when a replacement cannot be created', async () => {
        const { baseUrl } = await siteFixture();
        const workspaceTarget = { machineId: 'history', directory: '/old-workspace' };
        const { site, action, fail, triggers } = await hostFixture(baseUrl, {
            siteOptions: { environmentId: 'production', crawlAfterDeploy: true, syncGscDaily: true, workspaceTarget },
        });
        const before = await action(SEO_ACTION_IDS.sitesList);
        const working = [...triggers];
        fail.dailyTrigger = true;
        await expect(action(SEO_ACTION_IDS.siteSave, {
            id: site.id, displayName: 'Site', baseUrl, homeMachineId: 'history', serverId: 'server',
            environmentId: 'production', gscProperty: baseUrl, gscConnectedAccountId: 'search',
            crawlAfterDeploy: true, syncGscDaily: true, workspaceTarget: { ...workspaceTarget, directory: '/new-workspace' },
        })).rejects.toMatchObject({ code: 'fixture_daily_enrolment_unavailable' });
        expect(await action(SEO_ACTION_IDS.sitesList)).toEqual(before);
        expect([...triggers]).toEqual(working);
    });

    it('preserves the trigger retirement error if restoring the site is refused', async () => {
        const { baseUrl } = await siteFixture();
        const { site, action, removalErrors, siteStore, triggers, hostServices } = await hostFixture(baseUrl, { siteOptions: { syncGscDaily: true } });
        const [old] = triggers.keys();
        removalErrors.set(old, new PluginError({ code: 'approval_required' }));
        siteStore.putError = new PluginError({ code: 'plugin_collection_conflict' });
        siteStore.refuseExpectedRevision = 2;
        await expect(action(SEO_ACTION_IDS.siteSave, {
            id: site.id, displayName: 'Site', baseUrl, homeMachineId: 'history', serverId: 'server',
            gscProperty: baseUrl, gscConnectedAccountId: 'search', syncGscDaily: false,
        })).rejects.toMatchObject({ code: 'approval_required' });
        expect(await action(SEO_ACTION_IDS.sitesList)).toMatchObject({ items: [{ syncGscDaily: false,
            workflowTriggers: { daily: { automationId: old } } }] });
        expect([...triggers.keys()]).toEqual([old]);

        removalErrors.clear();
        siteStore.putError = undefined;
        siteStore.refuseExpectedRevision = undefined;
        await action(SEO_ACTION_IDS.siteSave, {
            id: site.id, displayName: 'Site', baseUrl, homeMachineId: 'history', serverId: 'server',
            gscProperty: baseUrl, gscConnectedAccountId: 'search', syncGscDaily: false,
        });
        const otherClient = await createSeoTestHost(hostServices);
        expect(await otherClient.invokeAction(SEO_ACTION_IDS.sitesList, {}, placement)).toMatchObject({
            items: [{ syncGscDaily: false, workflowTriggers: {} }],
        });
        expect(triggers.size).toBe(0);
    });

    it('reconciles site workflow triggers on save and remove without writes on refresh', async () => {
        const { baseUrl } = await siteFixture();
        const { site, action, siteWrites, triggers, fail } = await hostFixture(baseUrl);
        const input = { id: site.id, displayName: 'Site', baseUrl, homeMachineId: 'history', serverId: 'server',
            environmentId: 'production', gscProperty: baseUrl, gscConnectedAccountId: 'search',
            workspaceTarget: { machineId: 'history', directory: '/workspace' } };
        expect(triggers.size).toBe(0);
        fail.dailyTrigger = true;
        await expect(action('sites/save', { ...input, crawlAfterDeploy: true, syncGscDaily: true })).rejects.toMatchObject({ code: 'fixture_daily_enrolment_unavailable' });
        expect(triggers.size).toBe(0);
        fail.dailyTrigger = false;
        await action('sites/save', { ...input, crawlAfterDeploy: true, syncGscDaily: true });
        const enrolled = [...triggers.keys()];
        expect(enrolled).toHaveLength(2);
        expect([...triggers.values()]).toEqual(expect.arrayContaining([
            expect.objectContaining({ project: input.workspaceTarget, trigger: expect.objectContaining({ kind: 'pluginEvent' }) }),
            expect.objectContaining({ project: input.workspaceTarget, trigger: expect.objectContaining({ kind: 'schedule' }) }),
        ]));
        const count = siteWrites.length;
        await action('sites/save', { ...input, crawlAfterDeploy: true, syncGscDaily: true });
        expect(siteWrites).toHaveLength(count);
        await action('sites/save', { ...input, workspaceTarget: { ...input.workspaceTarget, directory: '/moved' }, crawlAfterDeploy: true, syncGscDaily: false });
        for (const id of enrolled) expect(triggers.has(id)).toBe(false);
        expect(triggers.size).toBe(1);
        await action('sites/remove', { siteId: site.id });
        expect(triggers.size).toBe(0);
        expect(await action('sites/list')).toMatchObject({ items: [] });
    });

    it('crawls after every deploy, rollback and promotion without asking for a project folder', async () => {
        const { baseUrl } = await siteFixture();
        const { site, action, triggers } = await hostFixture(baseUrl);
        const input = { id: site.id, displayName: 'Site', baseUrl, homeMachineId: 'history', serverId: 'server',
            environmentId: 'production', gscProperty: baseUrl, gscConnectedAccountId: 'search', workspaceTarget: null,
            crawlAfterDeploy: true, syncGscDaily: true };
        const saved = await action('sites/save', input) as { site: { workspaceTarget?: unknown } };
        const home = { machineId: 'history', directory: '~' };
        expect([...triggers.values()]).toEqual([expect.objectContaining({ project: home }), expect.objectContaining({ project: home })]);
        // Fixes and playbooks need a folder somebody chose, so the stand-in stays out of the Site.
        expect(saved.site.workspaceTarget).toBeNull();
        // A rollback changes what visitors get as much as a deploy does.
        expect(JSON.stringify([...triggers.values()])).not.toContain('"operation"');
        const enrolled = [...triggers.keys()];
        await action('sites/save', { ...input, displayName: 'Renamed' });
        expect([...triggers.keys()]).toEqual(enrolled);
    });

    it('retries a new Site after partial enrolment with one Site and two triggers', async () => {
        const { baseUrl } = await siteFixture();
        const { site, action, triggers, fail } = await hostFixture(baseUrl);
        await action(SEO_ACTION_IDS.siteRemove, { siteId: site.id });
        const input = {
            displayName: 'New Site', baseUrl, homeMachineId: 'history', serverId: 'server',
            environmentId: 'production', gscProperty: baseUrl, gscConnectedAccountId: 'search',
            workspaceTarget: { machineId: 'history', directory: '/workspace' },
            crawlAfterDeploy: true, syncGscDaily: true,
        };
        fail.dailyTrigger = true;
        await expect(action(SEO_ACTION_IDS.siteSave, input)).rejects.toMatchObject({
            code: 'fixture_daily_enrolment_unavailable',
        });
        expect.soft(triggers.size).toBe(0);
        expect.soft(await action(SEO_ACTION_IDS.sitesList)).toMatchObject({ items: [] });

        fail.dailyTrigger = false;
        const saved = await action(SEO_ACTION_IDS.siteSave, input) as { site: { id: string } };
        expect.soft(await action(SEO_ACTION_IDS.sitesList)).toMatchObject({ items: [{ id: saved.site.id }] });
        expect.soft(triggers.size).toBe(2);
        expect.soft([...triggers.values()]).toEqual(expect.arrayContaining([
            expect.objectContaining({ inputs: expect.objectContaining({ siteId: saved.site.id }),
                trigger: expect.objectContaining({ kind: 'pluginEvent' }) }),
            expect.objectContaining({ inputs: expect.objectContaining({ siteId: saved.site.id }),
                trigger: expect.objectContaining({ kind: 'schedule' }) }),
        ]));
    });

    it.each([false, true])('keeps a fallback-only crawl the same on Machine and Home (no sitemap: %s)', async interceptSitemap => {
        const { baseUrl } = await siteFixture({ interceptSitemap });
        const { site, action } = await hostFixture(baseUrl);
        const workspaceTarget = { machineId: 'history', directory: '/workspace' };
        const save = { id: site.id, displayName: 'Site', baseUrl, homeMachineId: 'history',
            serverId: 'srv_' + 'e'.repeat(32), environmentId: 'production', crawlAfterDeploy: true,
            noSitemapPageLimit: 1, workspaceTarget };
        await action('sites/save', save);
        const pagesTotal = interceptSitemap ? 1 : 3;
        await expect(action(SEO_ACTION_IDS.crawlRun, { siteId: site.id })).resolves.toMatchObject({ pagesTotal });
        const cloud = await hostFixture(baseUrl, { cloudPlacement: true });
        await cloud.action('sites/save', { ...save, id: cloud.site.id });
        const [{ cloudGrowth }] = [...cloud.triggers.values()] as [{ cloudGrowth: {
            baseUrl: string; maxPages?: number; noSitemapPageLimit: number;
        } }];
        // Simulate a three-page reservation from Home. The crawler and HTTP fixture are real.
        const result = await crawlHosted({ ...cloudGrowth, reservedPages: 3, signal: new AbortController().signal });
        expect(result).toMatchObject({ state: 'succeeded', pages: { length: pagesTotal } });
    });

    it('saves both Cloud crawl limits with the Environment and rebinds when only the fallback changes', async () => {
        const { baseUrl } = await siteFixture();
        const { site, action, triggers } = await hostFixture(baseUrl, { cloudPlacement: true });
        const serverId = 'srv_' + 'e'.repeat(32);
        const save = { id: site.id, displayName: 'Site', baseUrl, homeMachineId: 'history',
            serverId, environmentId: 'production', crawlAfterDeploy: true, sitemapPageLimit: 2, noSitemapPageLimit: 1,
            workspaceTarget: { machineId: 'history', directory: '/workspace' } };
        await action('sites/save', { ...save, indexNowKey: 'fixture-first-key' });
        expect([...triggers.values()]).toEqual([expect.objectContaining({
            deploymentEnvironment: { serverId, projectSourceId: 'source', environmentId: 'production' },
            cloudGrowth: { jobKind: 'seo_crawl', siteId: site.id, baseUrl: baseUrl + '/', maxPages: 2,
                noSitemapPageLimit: 1, indexNowKey: 'fixture-first-key' },
            trigger: expect.objectContaining({ eventRef: DEPLOYMENT_RECEIPT_EVENT_REFS_V1.succeeded }),
        })]);
        const first = [...triggers.keys()][0];
        await action('sites/save', { ...save, noSitemapPageLimit: 3, indexNowKey: 'fixture-first-key' });
        expect(triggers.has(first)).toBe(false);
        expect([...triggers.values()]).toEqual([expect.objectContaining({
            cloudGrowth: expect.objectContaining({ maxPages: 2, noSitemapPageLimit: 3, indexNowKey: 'fixture-first-key' }),
        })]);
        await action('sites/save', { ...save, indexNowKey: null });
        expect([...triggers.values()]).toEqual([expect.objectContaining({
            cloudGrowth: { jobKind: 'seo_crawl', siteId: site.id, baseUrl: baseUrl + '/', maxPages: 2, noSitemapPageLimit: 1 },
        })]);
    });

    it('does not carry a Search Console Home credential over to a different Google account', async () => {
        const { baseUrl } = await siteFixture();
        const { site, action } = await hostFixture(baseUrl, { cloudPlacement: true });
        const input = { id: site.id, displayName: 'Site', baseUrl, homeMachineId: 'history',
            serverId: 'server', gscProperty: baseUrl, workspaceTarget: { machineId: 'history', directory: '/workspace' },
            syncGscDaily: false };
        const secret = { resourceId: 'first-google-account', revision: 1 };
        await action(SEO_ACTION_IDS.siteSave, { ...input, gscConnectedAccountId: 'first', cloudGscSecret: secret });
        const changed = await action(SEO_ACTION_IDS.siteSave, { ...input, gscConnectedAccountId: 'second' });
        expect(changed).toMatchObject({ site: { gscConnectedAccountId: 'second' } });
        expect(changed).not.toMatchObject({ site: { cloudGscSecret: secret } });
    });

    it('saves a Cloud Search Console daily trigger with the selected consented credential', async () => {
        const { baseUrl } = await siteFixture();
        const { site, action, triggers } = await hostFixture(baseUrl, { cloudPlacement: true });
        const secret = { resourceId: 'gsc-secret', revision: 2 };
        await action('sites/save', { id: site.id, displayName: 'Site', baseUrl,
            homeMachineId: 'history', serverId: 'server', gscProperty: baseUrl,
            gscConnectedAccountId: 'search', cloudGscSecret: secret,
            workspaceTarget: { machineId: 'history', directory: '/workspace' }, syncGscDaily: true });
        expect([...triggers.values()]).toEqual([expect.objectContaining({
            cloudGrowth: { siteId: site.id, jobKind: 'gsc_sync', gscProperty: baseUrl,
                connectedAccountId: 'search', secret },
        })]);
        expect(await action('sites/list')).toMatchObject({ items: [expect.objectContaining({
            id: site.id, cloudGscSecret: secret,
        })] });
    });

    it('replaces a legacy Cloud Search Console Site schedule through ordinary connected-account consent', async () => {
        const { baseUrl } = await siteFixture();
        const { site, action, mountedAction, triggers } = await hostFixture(baseUrl, { cloudPlacement: true, mountedActions: true });
        const saved = { id: site.id, displayName: 'Site', baseUrl,
            homeMachineId: 'history', serverId: 'server', gscProperty: baseUrl, gscConnectedAccountId: 'search',
            workspaceTarget: { machineId: 'history', directory: '/workspace' }, syncGscDaily: true };
        await action(SEO_ACTION_IDS.siteSave, { ...saved, cloudGscSecret: { resourceId: 'legacy-home-grant', revision: 1 } });
        const old = [...triggers.keys()][0];

        const result = await mountedAction(SEO_ACTION_IDS.siteSave, { ...saved, gscCredential: { accountId: 'search', custody: 'broker' } });
        expect(result).not.toMatchObject({ site: { cloudGscSecret: expect.anything() } });
        expect(triggers.has(old)).toBe(false);
        expect([...triggers.values()]).toEqual([expect.objectContaining({
            cloudGrowth: { siteId: site.id, jobKind: 'gsc_sync', gscProperty: baseUrl, connectedAccountId: 'search' },
        })]);
    });

    it('keeps the original history Machine when another Machine submits site settings', async () => {
        const baseUrl = 'https://history-owner.example';
        const { site, host, action } = await hostFixture(baseUrl);
        const input = { id: site.id, displayName: 'Renamed', baseUrl, serverId: 'server' };
        await expect(action(SEO_ACTION_IDS.siteSave, { ...input, homeMachineId: 'history' }))
            .resolves.toMatchObject({ site: { id: site.id, displayName: 'Renamed', homeMachineId: 'history' } });
        await expect(host.invokeAction(SEO_ACTION_IDS.siteSave, { ...input, homeMachineId: 'other', expectedMachineId: 'other' },
            { ...placement, chosenMachine: { machineId: 'other', installationId: 'other-installation' } }))
            .rejects.toMatchObject({ code: 'seo_move_machine_unsupported' });
        await expect(action(SEO_ACTION_IDS.sitesList, { siteId: site.id }))
            .resolves.toMatchObject({ items: [{ id: site.id, homeMachineId: 'history' }] });
    });

    it('can turn off the original Cloud schedule after an interrupted move', async () => {
        const baseUrl = 'https://moving-site.example';
        const { site, host, action, triggers, services } = await hostFixture(baseUrl, { cloudPlacement: true });
        const input = { id: site.id, displayName: 'Site', baseUrl, homeMachineId: 'history', serverId: 'server',
            gscProperty: baseUrl, gscConnectedAccountId: 'search',
            cloudGscSecret: { resourceId: 'gsc-secret', revision: 1 },
            workspaceTarget: { machineId: 'history', directory: '/workspace' }, syncGscDaily: true };
        await action(SEO_ACTION_IDS.siteSave, input);
        expect(triggers.size).toBe(1);
        await expect(host.invokeAction(SEO_ACTION_IDS.siteSave, { ...input, syncGscDaily: false }, {
            ...placement, services: { growthPlacement: { ...services.growthPlacement, async read() {
                return { revision: 2, placement: { kind: 'moving' as const, from: { kind: 'cloud' as const },
                    to: { kind: 'machine' as const, machineId: 'history' }, imported: false } };
            }, async move(_siteId, revision, destination) {
                expect({ revision, destination }).toEqual({ revision: 2, destination: { kind: 'cloud' } });
                return { ok: true, revision: 3, placement: { kind: 'cloud' } };
            } } } as PluginTestServicesFixture,
        })).resolves.toMatchObject({ site: { workflowTriggers: {} } });
        expect(triggers.size).toBe(0);
    });

    it('refuses daily enrolment when the Home placement service is unavailable', async () => {
        const { baseUrl } = await siteFixture();
        const { site, action, triggers } = await hostFixture(baseUrl, { cloudPlacement: true, placementUnavailable: true });
        await expect(action('sites/save', { id: site.id, displayName: 'Site', baseUrl,
            homeMachineId: 'history', serverId: 'server', gscProperty: baseUrl,
            gscConnectedAccountId: 'search', cloudGscSecret: { resourceId: 'gsc-secret', revision: 1 },
            workspaceTarget: { machineId: 'history', directory: '/workspace' }, syncGscDaily: true,
        })).rejects.toMatchObject({ code: 'growth_placement_unavailable' });
        expect(triggers.size).toBe(0);
    });

    it('refuses Machine history reads and writes when Home placement is unreadable', async () => {
        const { baseUrl, requests } = await siteFixture();
        const { site, action } = await hostFixture(baseUrl, { placementUnavailable: true });
        await expect(action('crawls/run', { siteId: site.id })).rejects.toMatchObject({ code: 'growth_placement_unavailable' });
        await expect(action('crawls/list', { siteId: site.id })).rejects.toMatchObject({ code: 'growth_placement_unavailable' });
        await expect(action('pages/list', { siteId: site.id, crawlId: 'missing' })).rejects.toMatchObject({ code: 'growth_placement_unavailable' });
        await expect(action('audit/run', { siteId: site.id })).rejects.toMatchObject({ code: 'growth_placement_unavailable' });
        expect(requests).toEqual([]);
    });

    it('refuses a saved Cloud site without placement authority before writing Machine history', async () => {
        const { baseUrl, requests } = await siteFixture();
        const { site, action } = await hostFixture(baseUrl, { cloudPlacement: true, placementUnavailable: true });
        await expect(action('crawls/run', { siteId: site.id })).rejects.toMatchObject({ code: 'growth_placement_unavailable' });
        expect(requests).toEqual([]);
    });

    it('passes through the Home placement refusal for a saved Machine site', async () => {
        const { baseUrl, requests } = await siteFixture();
        const { site, action } = await hostFixture(baseUrl, { growthPlacementService: {
            async read() { throw new PluginError({ code: 'growth_placement_unavailable' }); },
        } as GrowthPlacementService });
        await expect(action('crawls/run', { siteId: site.id })).rejects.toMatchObject({ code: 'growth_placement_unavailable' });
        expect(requests).toEqual([]);
    });

    it('replaces an existing Machine daily trigger when the site moves to Cloud', async () => {
        const { baseUrl } = await siteFixture();
        const { site, action, triggers, placementState } = await hostFixture(baseUrl);
        const secret = { resourceId: 'gsc-secret', revision: 2 };
        const input = { id: site.id, displayName: 'Site', baseUrl, homeMachineId: 'history', serverId: 'server',
            gscProperty: baseUrl, gscConnectedAccountId: 'search', cloudGscSecret: secret,
            workspaceTarget: { machineId: 'history', directory: '/workspace' }, syncGscDaily: true };
        await action('sites/save', input);
        const machineRef = [...triggers.keys()][0];
        expect([...triggers.values()][0]).not.toHaveProperty('cloudGrowth');
        placementState.cloud = true;
        await action('sites/save', input);
        expect(triggers.has(machineRef)).toBe(false);
        expect([...triggers.values()]).toEqual([expect.objectContaining({
            cloudGrowth: { siteId: site.id, jobKind: 'gsc_sync', gscProperty: baseUrl,
                connectedAccountId: 'search', secret },
        })]);
    });

    it('retains the document around unmatched streaming markers and projects only HTTP images', () => {
        const page = parsePage(`<!--$?--><template id="B:0"></template><p>Placeholder</p>
            <h1>Real heading</h1><template id="arbitrary"></template>
            <div hidden id="S:0"><h1>Unpaired segment</h1></div>
            <meta property="og:image" content="javascript:alert(1)">
            <script>$RC("B:0","S:0");$RS("S:0","arbitrary")</script>`, 'https://site.test/');
        expect(page).toMatchObject({ h1: 'Real heading', ogImage: null });
        expect(parsePage('<meta property="og:image" content="/cover.png">', 'https://site.test/').ogImage).toBe('https://site.test/cover.png');
        const nested = `<body><!--$?--><template id="B:0"></template><h1>Loading</h1>
            <!--$?--><template id="B:1"></template><h1>Nested fallback</h1><!--/$--><!--/$-->
            <h2>Sibling</h2><div hidden id="S:0"><h1>Styled</h1></div>
            <script>const text = ';$RC("B:1","S:0");';/* ;$RC("B:1","S:0"); */</script>`;
        expect(parsePage(nested, 'https://site.test/').h1).toBe('Loading');
        expect(parsePage(nested + '<script>$RR("B:0","S:0",[["/stylesheet.css","default"]])</script>', 'https://site.test/').h1).toBe('Styled');
    });

    it('returns local and working contributor findings when optional sources fail', async () => {
        const { baseUrl } = await siteFixture();
        const { site, action, fail, auditContributors, auditCalls } = await hostFixture(baseUrl);
        auditContributors.push('happier.test-seo-broken', 'happier.test-seo-working');
        await action('crawls/run', { siteId: site.id });
        fail.search = true;
        const connectedAccount = { service: { pluginId: 'happier.seo', localId: 'gsc' }, accountId: 'search' };
        const local = await action('audit/run', { siteId: site.id });
        expect.soft(local).toMatchObject({ extensions: [] });
        expect.soft(auditCalls).toEqual([]);
        const enriched = await action('audit/run', { siteId: site.id, connectedAccount, includeExtensions: true });
        expect(enriched).toMatchObject({
            findings: expect.arrayContaining([expect.objectContaining({ code: 'ai_search_bot_blocked' })]),
            extensions: [expect.objectContaining({ code: 'healthy_extension' })],
            sourceErrors: expect.arrayContaining([
                expect.objectContaining({ source: 'gsc', code: 'gsc_unavailable' }),
                expect.objectContaining({ source: 'happier.test-seo-broken', code: 'check_unavailable' }),
            ]),
        });
        expect(enriched).not.toMatchObject({ findings: expect.arrayContaining([expect.objectContaining({ code: 'healthy_extension' })]) });
    });

    it('starts contributed SEO checks while Search Console is still responding', async () => {
        const { baseUrl } = await siteFixture();
        const { site, action, searchBoundary, auditContributors, auditCalls } = await hostFixture(baseUrl);
        const contributor = 'happier.test-seo-working';
        auditContributors.push(contributor);
        await action('crawls/run', { siteId: site.id });
        const { promise: requested, resolve: started } = Promise.withResolvers<void>();
        const { promise: release, resolve } = Promise.withResolvers<void>();
        searchBoundary.afterRequest = async () => {
            started();
            await release;
        };
        const connectedAccount = { service: { pluginId: 'happier.seo', localId: 'gsc' }, accountId: 'search' };
        const audit = action('audit/run', { siteId: site.id, connectedAccount, includeExtensions: true });
        try {
            await requested;
            await vi.waitFor(() => expect(auditCalls).toEqual([contributor]));
        } finally {
            resolve();
            await audit;
        }
        expect(await audit).toMatchObject({ extensions: [{ source: contributor }], sourceErrors: [] });
    });

    it('persists deploy provenance, resolves streamed evidence, and diffs and audits the regression and sends one category notification', async () => {
        const web = await siteFixture();
        const { site, action, sqlite, receiptReads, notifications } = await hostFixture(web.baseUrl);
        expect(site.noSitemapPageLimit).toBe(500);
        expect(await action('sites/list')).toMatchObject({ items: [site] });
        const deploy = (deploymentId: string) => action('crawls/run', { siteId: site.id, deploymentId, receiptRevision: 1 }) as Promise<{ crawlId: string }>;
        const clean = await deploy('first');
        expect(await action('crawls/diff', { siteId: site.id, crawlId: clean.crawlId })).toMatchObject({ banners: ['first_crawl'] });
        expect(await action('pages/list', { siteId: site.id, crawlId: clean.crawlId })).toMatchObject({ items: expect.arrayContaining([expect.objectContaining({ h1: 'Ready & searchable', ogTitle: 'Share this', schemaTypes: ['FAQPage', 'SearchAction'] })]) });
        web.regress();
        const regressed = await deploy('second');
        const before = sqlite.statements.length;
        expect(await action('crawls/diff', { siteId: site.id, crawlId: regressed.crawlId })).toMatchObject({ counts: { critical: 3 }, changes: expect.arrayContaining([
            expect.objectContaining({ code: 'became_noindex' }), expect.objectContaining({ code: 'became_error' }), expect.objectContaining({ code: 'canonical_moved_away' }),
        ]) });
        expect(sqlite.statements.length - before).toBe(2);
        expect(receiptReads).toHaveLength(2);
        expect(notifications).toEqual([expect.objectContaining({ categoryId: 'critical-regression', data: expect.objectContaining({ crawlId: regressed.crawlId }) })]);
        expect(await action('crawls/list', { siteId: site.id })).toMatchObject({ items: expect.arrayContaining([expect.objectContaining({ deploymentId: 'second', commitSha: 'commit-sha' })]) });
        const audit = await action('audit/run', { siteId: site.id });
        expect(audit).toMatchObject({ findings: expect.arrayContaining([
            expect.objectContaining({ kind: 'fix', code: 'broken_canonical' }), expect.objectContaining({ kind: 'fix', code: 'broken_llms_link' }),
            expect.objectContaining({ kind: 'fix', code: 'ai_search_bot_blocked' }), expect.objectContaining({ kind: 'review', code: 'retired_schema', severity: 'Info' }),
        ]) });
        expect(web.requests.filter(path => path === '/robots.txt')).toHaveLength(2);
    });

    it('shows no current Machine opportunities when a successful sync returns no current queries', async () => {
        const { baseUrl } = await siteFixture();
        const { site, action, sqlite, searchBoundary } = await hostFixture(baseUrl);
        const syncInput = { siteId: site.id, connectedAccount: { service: { pluginId: 'happier.seo', localId: 'gsc' }, accountId: 'search' } };
        await action('gsc/sync', syncInput);
        await sqlite.db.execute(`UPDATE search_dimensions SET key='previous keyword', position=11,
            window_start='2026-10-11', window_end='2026-11-07' WHERE site_id=? AND dimension='query'`, [site.id]);
        searchBoundary.queries = [];
        await expect(action('gsc/sync', syncInput)).resolves.toMatchObject({ queries: 0 });
        await expect(action('gsc/report', { siteId: site.id })).resolves.toMatchObject({
            queries: [], opportunities: { strikingDistance: [] },
        });
        await expect(action(SEO_ACTION_IDS.searchReport, { siteId: site.id, source: 'gsc',
            startDate: '2026-10-11', endDate: '2026-11-07' })).resolves.toMatchObject({
            dimensions: [expect.objectContaining({ key: 'previous keyword', position: 11 })],
        });
    });

    it('reads filtered Search windows and compares the chosen Machine deploy without unrelated header pages', async () => {
        const web = await siteFixture();
        const { site, action, sqlite, searchRequests } = await hostFixture(web.baseUrl);
        const deploymentObservedAt = Date.parse('2025-11-20T12:00:00Z');
        const { crawlId } = await action('crawls/run', { siteId: site.id, deploymentId: 'deploy', receiptRevision: 1, deploymentObservedAt }) as { crawlId: string };
        await action('gsc/sync', { siteId: site.id, connectedAccount: { service: { pluginId: 'happier.seo', localId: 'gsc' }, accountId: 'search' } });
        expect(searchRequests.map(input => input.dimensions)).toEqual([['date'], ['query'], ['page']]);
        expect(searchRequests.every(input => input.dataState === 'final')).toBe(true);
        const before = sqlite.statements.length;
        expect(await action('gsc/report', { siteId: site.id })).toMatchObject({ daily: [expect.objectContaining({ impressions: 50 })], opportunities: { strikingDistance: [expect.objectContaining({ key: 'growth' })] } });
        expect(sqlite.statements.length - before).toBeLessThanOrEqual(7);
        expect(searchRequests).toHaveLength(3);
        expect(await action('gsc/report', { siteId: site.id, compareDeployCrawlId: crawlId, connectedAccount: { service: { pluginId: 'happier.seo', localId: 'gsc' }, accountId: 'search' } })).toMatchObject({
            opportunities: { zeroImpressions: [web.baseUrl + '/article'], notInTopRows: [web.baseUrl + '/gone'] },
            deployComparison: { after: { startDate: '2025-11-20' }, changes: expect.arrayContaining([
                expect.objectContaining({ url: web.baseUrl + '/gone', status: 'not_in_top_rows' }),
            ]) },
        });
        expect(searchRequests.slice(3).map(input => input.dimensions)).toEqual([['page'], ['page']]);
        await sqlite.db.execute(`WITH RECURSIVE unrelated(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM unrelated WHERE n < ?)
            INSERT INTO crawls(id, site_id, trigger, deployment_id, serving_url, state, started_at)
            SELECT 'unrelated-' || n, ?, 'manual', 'other-' || n, ?, 'succeeded', n FROM unrelated`,
        [limits.maximumResultRows + 1, site.id, web.baseUrl]);
        const beforeCountryRead = searchRequests.length;
        await expect(action(SEO_ACTION_IDS.gscReport, { siteId: site.id, countriesOnly: true, connectedAccount: {
            service: { pluginId: 'happier.seo', localId: 'gsc' }, accountId: 'search',
        } })).resolves.toEqual({ countries: ['USA', 'CAN'] });
        expect(searchRequests.slice(beforeCountryRead).map(input => input.dimensions)).toEqual([['country']]);
        const beforeDetail = searchRequests.length;
        const beforeCompactRows = sqlite.queryRows.length;
        await expect(action(SEO_ACTION_IDS.gscReport, { siteId: site.id, compareDeployCrawlId: crawlId,
            comparisonOnly: true, device: 'mobile', country: 'USA', connectedAccount: {
                service: { pluginId: 'happier.seo', localId: 'gsc' }, accountId: 'search',
            },
        })).resolves.toMatchObject({ deployComparison: { status: 'comparable' } });
        expect.soft(searchRequests.slice(beforeDetail).map(input => input.dimensions)).toEqual([['page'], ['page']]);
        expect(searchRequests.slice(beforeDetail).every(input =>
            input.dimensionFilterGroups[0].filters.some((filter: { dimension: string; expression: string }) =>
                filter.dimension === 'country' && filter.expression === 'usa'))).toBe(true);
        expect(sqlite.queryRows.slice(beforeCompactRows).every(rows => rows <= 1),
            'A chosen Machine deploy must not return unrelated crawl header rows').toBe(true);
        const { crawlId: pendingCrawl } = await action(SEO_ACTION_IDS.crawlRun, {
            siteId: site.id, deploymentId: 'recent-deploy', receiptRevision: 1,
            deploymentObservedAt: Date.now(),
        }) as { crawlId: string };
        const beforePending = searchRequests.length;
        await expect(action(SEO_ACTION_IDS.gscReport, { siteId: site.id, compareDeployCrawlId: pendingCrawl,
            comparisonOnly: true, device: 'mobile', connectedAccount: { service: { pluginId: 'happier.seo', localId: 'gsc' }, accountId: 'search' },
        })).resolves.toMatchObject({ deployComparison: { status: 'awaiting_final_data' } });
        expect(searchRequests).toHaveLength(beforePending);
        const connectedAccount = { service: { pluginId: 'happier.seo', localId: 'gsc' }, accountId: 'search' };
        expect(await action('gsc/report', { siteId: site.id, device: 'mobile', country: 'USA', connectedAccount })).toMatchObject({
            daily: [expect.objectContaining({ impressions: 12 })],
        });
        expect(searchRequests.at(-1)?.dimensionFilterGroups).toEqual([{ groupType: 'and', filters: [
            { dimension: 'device', operator: 'equals', expression: 'MOBILE' },
            { dimension: 'country', operator: 'equals', expression: 'usa' },
        ] }]);
        const audit = await action('audit/run', { siteId: site.id, connectedAccount }) as { findings: { code: string }[] };
        expect(audit.findings.filter(finding => finding.code === 'gsc_keyword_cannibalization')).toEqual([
            expect.objectContaining({ message: expect.stringContaining('growth'), urls: [`${web.baseUrl}/`, `${web.baseUrl}/article`] }),
        ]);
        expect(searchRequests.at(-1)?.dimensions).toEqual(['query', 'page']);
        const calls = searchRequests.length;
        await expect(action('audit/run', { siteId: site.id })).resolves.toMatchObject({ findings: expect.arrayContaining([
            expect.objectContaining({ code: 'gsc_keyword_cannibalization', message: expect.stringContaining('growth') }),
        ]) });
        expect(searchRequests).toHaveLength(calls);
        expect(await action('gsc/report', { siteId: site.id })).toMatchObject({ daily: [expect.objectContaining({ impressions: 50 })] });
    });

    it('retains the joint Search Console rows for attached keywords during ordinary sync', async () => {
        const web = await siteFixture();
        const { site, action, searchRequests } = await hostFixture(web.baseUrl);
        const connectedAccount = { service: { pluginId: 'happier.seo', localId: 'gsc' }, accountId: 'search' };
        await action(SEO_ACTION_IDS.keywordsSave, { siteId: site.id, name: 'Search',
            terms: [{ id: 'growth', keyword: 'growth', priority: 1, source: 'manual' }],
            targets: [{ termId: 'growth', targetUrl: '/' }] });
        await action(SEO_ACTION_IDS.crawlRun, { siteId: site.id });
        await action(SEO_ACTION_IDS.gscSync, { siteId: site.id, connectedAccount });
        expect.soft(searchRequests.map(input => input.dimensions)).toEqual([['date'], ['query'], ['page'], ['query', 'page']]);
        await expect(action(SEO_ACTION_IDS.audit, { siteId: site.id })).resolves.toMatchObject({
            findings: expect.arrayContaining([expect.objectContaining({
                code: 'gsc_keyword_cannibalization', urls: [web.baseUrl + '/', web.baseUrl + '/article'],
            })]),
        });
        expect(searchRequests).toHaveLength(4);
    });

    it('sends one Search Console decay notice per final downturn and re-arms after recovery', async () => {
        const origin = Date.parse('2026-03-01T00:00:00Z');
        const date = (days: number) => new Date(origin + days * 86_400_000).toISOString().slice(0, 10);
        const requests: { dimensions: string[]; startDate: string; endDate: string; dataState: string }[] = [];
        let finalDay = 55;
        const { site, action, notifications } = await hostFixture('https://decay.example', {
            vendorRequest: async request => {
                expect(request.url).toMatch(/^https:\/\/www\.googleapis\.com\/webmasters\/.+\/searchAnalytics\/query$/);
                const input = JSON.parse(new TextDecoder().decode(request.body)) as (typeof requests)[number];
                requests.push(input);
                const rows = [];
                if (input.dimensions[0] === 'date') {
                    for (let day = 0; day <= finalDay; day++) {
                        const key = date(day);
                        if (key < input.startDate || key > input.endDate) continue;
                        const clicks = (day >= 56 && day <= 69) || day >= 126 ? 1 : 4;
                        rows.push({ keys: [key], clicks, impressions: 20, ctr: clicks / 20, position: 11 });
                    }
                }
                return { status: 200, headers: {}, body: new TextEncoder().encode(JSON.stringify({ rows })) };
            },
        });
        const connectedAccount = { service: { pluginId: 'happier.seo', localId: 'gsc' }, accountId: 'search' };
        const sync = () => action('gsc/sync', { siteId: site.id, connectedAccount });
        await expect(sync()).resolves.toMatchObject({ latestFinalDate: date(55) });
        expect(notifications).toHaveLength(0);
        expect(requests).toHaveLength(3);

        for (const [end, expectedNotices] of [[69, 1], [70, 1], [125, 1], [139, 2]] as const) {
            const previousFinalDay = finalDay;
            finalDay = end;
            const requestOffset = requests.length;
            await expect(sync()).resolves.toMatchObject({ latestFinalDate: date(end) });
            const phase = requests.slice(requestOffset);
            expect(phase).toHaveLength(4);
            expect(phase.filter(input => input.dimensions[0] === 'date')).toEqual([
                expect.objectContaining({ startDate: date(previousFinalDay + 1), dataState: 'final' }),
                expect.objectContaining({ startDate: date(previousFinalDay - 55), endDate: date(end), dataState: 'final' }),
            ]);
            expect(notifications).toHaveLength(expectedNotices);
        }
        const previousRequests = requests.length;
        await sync();
        expect(requests.slice(previousRequests).map(input => input.dimensions)).toEqual([['date'], ['query'], ['page']]);
        expect(notifications).toHaveLength(2);
    });

    it('starts both dimension requests once the final daily window is known', async () => {
        const { baseUrl } = await siteFixture();
        const { site, action, searchRequests, searchBoundary } = await hostFixture(baseUrl);
        const connectedAccount = { service: { pluginId: 'happier.seo', localId: 'gsc' }, accountId: 'search' };
        const { promise: query, resolve: queryStarted } = Promise.withResolvers<void>();
        const { promise: release, resolve } = Promise.withResolvers<void>();
        searchBoundary.afterRequest = async input => {
            if (JSON.stringify(input.dimensions) === '["query"]') {
                queryStarted();
                await release;
            }
        };
        const sync = action('gsc/sync', { siteId: site.id, connectedAccount });
        try {
            await query;
            await vi.waitFor(() => {
                expect(searchRequests.map(input => input.dimensions)).toEqual([['date'], ['query'], ['page']]);
            });
        } finally {
            resolve();
            await sync;
        }
        expect(await sync).toMatchObject({ dailyRows: 1, queries: 1, pages: 2 });
    });

    it('starts both deploy windows before either responds and materializes one credential', async () => {
        const web = await siteFixture();
        const { site, action, searchRequests, searchMaterializations, searchBoundary } = await hostFixture(web.baseUrl);
        const deploymentObservedAt = Date.parse('2025-11-20T12:00:00Z');
        const { crawlId } = await action('crawls/run', { siteId: site.id, deploymentId: 'deploy', receiptRevision: 1, deploymentObservedAt }) as { crawlId: string };
        const connectedAccount = { service: { pluginId: 'happier.seo', localId: 'gsc' }, accountId: 'search' };
        await action('gsc/sync', { siteId: site.id, connectedAccount });
        const { promise: before, resolve: beforeStarted } = Promise.withResolvers<void>();
        const { promise: release, resolve } = Promise.withResolvers<void>();
        searchBoundary.afterRequest = async input => {
            if (input.startDate === '2025-11-13') {
                beforeStarted();
                await release;
            }
        };
        const report = action('gsc/report', { siteId: site.id, compareDeployCrawlId: crawlId, connectedAccount });
        try {
            await before;
            await vi.waitFor(() => {
                expect(searchRequests.slice(3).map(input => input.startDate)).toEqual(['2025-11-13', '2025-11-20']);
            });
        } finally {
            resolve();
            await report;
        }
        expect(searchMaterializations).toHaveLength(2); // One sync and one comparison.
        expect(await report).toMatchObject({ deployComparison: { status: 'comparable' } });
    });

    it('persists crawl pages and large Search Console projections in bounded batches', async () => {
        const { baseUrl } = await siteFixture();
        const { action, site, sqlite, searchBoundary } = await hostFixture(baseUrl);
        const { crawlId } = await action('crawls/run', { siteId: site.id }) as { crawlId: string };
        expect(await sqlite.db.query('SELECT count(*) AS total FROM crawl_pages WHERE crawl_id = ?', [crawlId]))
            .toEqual([{ total: 3 }]);
        const crawlWrites = sqlite.statements.filter(sql => /INSERT INTO crawl_pages/i.test(sql));
        expect.soft(crawlWrites).toHaveLength(1);

        const longQuery = '\\"'.repeat(6500);
        searchBoundary.queries = [...Array.from({ length: limits.maximumAffectedRows + 1 }, (_, index) => `query-${index}`), longQuery];
        const beforeSync = sqlite.statements.length;
        const connectedAccount = { service: { pluginId: 'happier.seo', localId: 'gsc' }, accountId: 'search' };
        await action('gsc/sync', { siteId: site.id, connectedAccount });
        expect(await sqlite.db.query("SELECT count(*) AS total FROM search_dimensions WHERE site_id = ? AND dimension = 'query'", [site.id]))
            .toEqual([{ total: searchBoundary.queries.length }]);
        expect(await sqlite.db.query('SELECT key FROM search_dimensions WHERE site_id = ? AND key = ?', [site.id, longQuery]))
            .toEqual([{ key: longQuery }]);
        const dimensionWrites = sqlite.statements.slice(beforeSync).filter(sql => /INSERT INTO search_dimensions/i.test(sql));
        expect(dimensionWrites.length).toBeGreaterThan(1);
        expect(dimensionWrites.length).toBeLessThan(searchBoundary.queries.length);
    });

    it('returns all retained details across host-sized pages and the full sixteen-month report', async () => {
        const web = await siteFixture();
        const { site, action, sqlite } = await hostFixture(web.baseUrl);
        const first = await action('crawls/run', { siteId: site.id }) as { crawlId: string };
        const second = await action('crawls/run', { siteId: site.id }) as { crawlId: string };
        const firstStart = Date.now() - 10_000;
        await sqlite.db.execute('UPDATE crawls SET started_at = ? WHERE id = ?', [firstStart, first.crawlId]);
        for (const id of [first.crawlId, second.crawlId]) {
            await sqlite.db.execute(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<497)
                INSERT INTO crawl_pages (crawl_id,url,status_code,title,in_sitemap,schema_types,json_ld,fetched_at,analysis)
                SELECT ?, ? || printf('/page-%03d',i), 200, ?, 1, '[]', 'absent', ?, ? FROM n`,
            [id, web.baseUrl, (id === first.crawlId ? 'a' : 'b').repeat(200), firstStart, JSON.stringify(htmlAnalysis)]);
            await sqlite.db.execute('UPDATE crawls SET pages_total=500 WHERE id=?', [id]);
        }
        for (const [id, key, field] of [[second.crawlId, 'items', 'pages/list'], [second.crawlId, 'changes', 'crawls/diff']] as const) {
            let cursor: string | null = null;
            const urls = new Set<string>();
            do {
                const result = await action(field, { siteId: site.id, crawlId: id, ...(cursor ? { after: cursor } : {}) }) as {
                    nextCursor: string | null; items?: { url: string }[]; changes?: { url: string }[];
                };
                for (const row of result[key] ?? []) urls.add(row.url);
                cursor = result.nextCursor;
            } while (cursor);
            expect(urls.size).toBe(key === 'items' ? 500 : 497);
        }
        expect(await action('audit/run', { siteId: site.id })).toMatchObject({
            detailPruned: false, findings: expect.arrayContaining([expect.objectContaining({ code: 'duplicate_title', urls: expect.arrayContaining([web.baseUrl + '/page-497']) })]),
        });
        await sqlite.db.execute(`WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i+1 FROM n WHERE i<486)
            INSERT INTO search_daily SELECT ?,'gsc','',date('2025-01-01', '+' || i || ' days'), 1, 10, 0.1, 4, ? FROM n`, [site.id, firstStart]);
        const report = await action('gsc/report', { siteId: site.id }) as { daily: { date: string }[] };
        expect(report.daily).toHaveLength(487);
        expect(report.daily[0]?.date).toBe('2025-01-01');
    });

    it('activates without timers or background services and preserves unattended approval policy', async () => {
        vi.useFakeTimers();
        try {
            const host = await createPluginTestkit({ manifest: plugin.manifest, module: plugin });
            disposals.push(() => host.dispose());
            expect(vi.getTimerCount()).toBe(0);
            expect(plugin.manifest.contributes.backgroundServices ?? []).toHaveLength(0);
            expect(plugin.manifest.contributes.actions.map(action => action.id)).toEqual(expect.arrayContaining([
                'audit/run', 'crawls/diff', 'crawls/list', 'crawls/run', 'gsc/report', 'gsc/sync', 'keywords/metric', 'pages/list',
                'sites/list', 'sites/move', 'sites/placement', 'sites/product-context', 'sites/remove', 'sites/save',
            ]));
            for (const id of ['crawls/run', 'gsc/sync']) {
                const declaration = plugin.manifest.contributes.actions.find(action => action.id === id)!;
                const input = { siteId: 'site' };
                expect(declaration.dangerLevel).toBe('writesLocal');
                expect(pluginActionRequiresPresentUserIntent(declaration, 'agent', input)).toBe(false);
                expect(pluginActionRequiresPresentUserIntent({ ...declaration, approvalRequiredByActionSettings: true }, 'agent', input)).toBe(true);
            }
        } finally { vi.useRealTimers(); }
    });
});
