import { randomUUID } from 'node:crypto';
import { PluginError, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import type { PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import { isDeepStrictEqual } from 'node:util';
import { isPluginActionApprovalRequestCreated, type PluginActionInputById } from '@happier-dev/plugin-sdk/actions';
import { DEPLOYMENT_RECEIPT_EVENT_REFS_V1, PluginEventAutomationSetupResultV1Schema } from '@happier-dev/plugin-sdk/events';
import { defineAccountCollection, PLUGIN_COLLECTION_ROW_RECENCY_INDEX_V1 } from '@happier-dev/plugin-sdk/collections';
import { defineProtocolLiteral, defineProtocolNumber, defineProtocolObject, defineProtocolString, defineProtocolUnion } from '@happier-dev/plugin-sdk/protocol';
import { GSC_SERVICE } from './gscAccount.js';
import { SEO_ACTION_IDS, SEO_PLUGIN_ID } from './seoActionIds.js';
import { crawlAfterDeploy, dailySearchSync } from './workflow.js';
import { deleteSiteHistory } from './database.js';
import { defineProtocolArray } from '@happier-dev/plugin-sdk/protocol';

export const SITE_PAGE_LIMIT = 500;
export const text = defineProtocolString({ minLength: 1 });
export const integer = defineProtocolNumber({ integer: true, minimum: 0 });
const nullableText = defineProtocolUnion([text, defineProtocolLiteral(null)]);
const boolean = defineProtocolUnion([defineProtocolLiteral(true), defineProtocolLiteral(false)]);
const workspaceTarget = defineProtocolObject({ machineId: text, directory: text, workspaceRefId: text.optional() }, { policy: 'closed' });
const triggerRef = defineProtocolObject({ automationId: text, triggerId: text,
    placementKind: defineProtocolUnion([defineProtocolLiteral('machine'), defineProtocolLiteral('cloud')]).optional() }, { policy: 'closed' });
const triggerRefs = defineProtocolObject({ deploy: triggerRef.optional(), daily: triggerRef.optional() }, { policy: 'closed' });
const cloudGscSecret = defineProtocolObject({ resourceId: text, revision: defineProtocolNumber({ integer: true, minimum: 1 }) }, { policy: 'closed' });
const keywordTarget = defineProtocolObject({ termId: text, targetUrl: text }, { policy: 'closed' });
const keywordAttachment = defineProtocolObject({ listId: text, targets: defineProtocolArray(keywordTarget) }, { policy: 'closed' });
const settings = {
    displayName: text, baseUrl: text, homeMachineId: text, serverId: text,
    environmentId: nullableText.optional(), gscProperty: nullableText.optional(),
    gscConnectedAccountId: nullableText.optional(),
    cloudGscSecret: cloudGscSecret.optional(),
    bingProperty: nullableText.optional(), bingConnectedAccountId: nullableText.optional(),
    indexNowKey: nullableText.optional(),
    crawlAfterDeploy: boolean.optional(), syncGscDaily: boolean.optional(),
    workspaceTarget: defineProtocolUnion([workspaceTarget, defineProtocolLiteral(null)]).optional(),
    noSitemapPageLimit: defineProtocolNumber({ integer: true, minimum: 1 }).optional(),
    sitemapPageLimit: defineProtocolNumber({ integer: true, minimum: 1 }).optional(),
};
const siteSchema = defineProtocolObject({
    ...settings, id: text, environmentId: nullableText, gscProperty: nullableText,
    gscConnectedAccountId: nullableText, noSitemapPageLimit: defineProtocolNumber({ integer: true, minimum: 1 }),
    keywordAttachments: defineProtocolArray(keywordAttachment).optional(),
    latestLearningArtifactId: text.optional(),
    createdAt: integer, updatedAt: integer, workflowTriggers: triggerRefs.optional(),
}, { policy: 'closed' });
export const sites = defineAccountCollection({
    id: 'sites', schemaVersion: 1, schema: siteSchema, rowIdField: 'id',
    identityFields: ['id'], serverReadable: ['id'], indexes: [],
});
export const saveSiteInput = defineProtocolObject({ ...settings, id: text.optional(),
    expectedMachineId: text.optional() }, { policy: 'closed' });
export const siteInput = defineProtocolObject({ siteId: text }, { policy: 'closed' });
export const listSitesInput = defineProtocolObject({ cursor: text.optional() }, { policy: 'closed' });
export type Site = ReturnType<typeof siteSchema.parse>;
type SiteActionContext = PluginInvocationContext | PluginAccountActionContext;

export function saveInputForSite(site: Site, expectedMachineId: string) {
    const allowed = new Set(['id', ...Object.keys(settings)]);
    return saveSiteInput.parse({ ...Object.fromEntries(Object.entries(site).filter(([key]) => allowed.has(key))),
        expectedMachineId });
}

function collection(context: SiteActionContext) {
    const account = context.services.storage.account;
    if (!account) throw new PluginError({ code: 'seo_account_storage_unavailable', message: 'Site settings are unavailable.' });
    return account.collection(sites);
}

export async function listSites(input: ReturnType<typeof listSitesInput.parse>, context: SiteActionContext) {
    const { rows, nextCursor } = await collection(context).query({
        index: PLUGIN_COLLECTION_ROW_RECENCY_INDEX_V1, order: 'desc', cursor: input.cursor,
    }, { signal: context.signal });
    return { items: rows.map(row => row.value), nextCursor: nextCursor ?? null };
}

export async function readSite(siteId: string, context: SiteActionContext, onHomeMachine = false) {
    const row = await collection(context).get(siteId, { signal: context.signal });
    if (!row) throw new PluginError({ code: 'seo_site_not_found' });
    if (onHomeMachine && (!('chosenMachine' in context) || context.chosenMachine?.machineId !== row.value.homeMachineId)) {
        throw new PluginError({ code: 'seo_history_machine_unavailable', details: { homeMachineId: row.value.homeMachineId } });
    }
    return row;
}

const historyMutations = new Map<string, Promise<void>>();

async function mutateHistory<T>(siteId: string, context: PluginInvocationContext, write: () => Promise<T>) {
    const previous = historyMutations.get(siteId) ?? Promise.resolve();
    const result = previous.then(() => {
        context.signal.throwIfAborted();
        return write();
    });
    const settled = result.then(() => {}, () => {});
    historyMutations.set(siteId, settled);
    try { return await result; }
    finally { if (historyMutations.get(siteId) === settled) historyMutations.delete(siteId); }
}

/** A fetch can finish after site removal. Serialize only its final write with deletion. */
export function writeSiteHistory<T>(siteId: string, context: PluginInvocationContext, write: () => Promise<T>) {
    return mutateHistory(siteId, context, async () => {
        await readSite(siteId, context, true);
        return write();
    });
}

export function httpUrl(raw: string, base?: string): URL | null {
    try {
        const url = new URL(raw, base);
        if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null;
        url.hash = '';
        return url;
    } catch { return null; }
}

type TriggerKind = 'deploy' | 'daily';
const triggerKinds: readonly TriggerKind[] = ['deploy', 'daily'];
type TriggerRef = ReturnType<typeof triggerRef.parse>;
type SiteTriggers = Partial<Record<TriggerKind, TriggerRef>>;
type AddTrigger = PluginActionInputById['workflow.trigger.add'];

function wantsTrigger(site: Site, kind: TriggerKind) {
    return kind === 'deploy' ? site.crawlAfterDeploy : site.syncGscDaily;
}

function triggerScope(site: Site, kind: TriggerKind) {
    return kind === 'deploy' ? [site.serverId, site.environmentId, Boolean(site.indexNowKey)]
        : [site.gscConnectedAccountId, site.gscProperty, site.cloudGscSecret];
}

async function addTrigger(kind: TriggerKind, site: Site, project: NonNullable<Site['workspaceTarget']>,
    context: PluginInvocationContext, dailyCloud: boolean) {
    const { actions } = context.services;
    const { signal } = context;
    let input: AddTrigger;
    if (kind === 'deploy') {
        const eventRef = DEPLOYMENT_RECEIPT_EVENT_REFS_V1.succeeded;
        const catalog = await actions.execute('workflow.events.list', { machineId: project.machineId, serverId: site.serverId }, { signal });
        if (isPluginActionApprovalRequestCreated(catalog)) throw new PluginError({ code: 'approval_required' });
        const declaration = catalog.events.find(({ event }) => event.identity.pluginId === eventRef.pluginId && event.identity.localId === eventRef.localId);
        const binding = declaration?.observationBinding;
        if (!binding || !declaration) throw new PluginError({ code: 'seo_deploy_watcher_unavailable' });
        const { result } = await actions.executeWithExecutionOrigin(declaration.setupAction.identity,
            { v: 1, serverId: site.serverId, environmentId: site.environmentId }, { signal, expectedExecutionOrigin: binding.executionOrigin });
        if (isPluginActionApprovalRequestCreated(result)) throw new PluginError({ code: 'approval_required' });
        const { sourceInstanceId, sourceContractVersion, sourceConfig, displayLabel } = PluginEventAutomationSetupResultV1Schema.parse(result);
        input = {
            project, executionTarget: { kind: 'detached_run' },
            display: { name: `Crawl after deploy · ${site.displayName}`, description: null },
            target: { kind: 'inline', definition: crawlAfterDeploy.definition },
            inputs: { siteId: site.id, environmentId: site.environmentId, indexNowEnabled: Boolean(site.indexNowKey) },
            trigger: { kind: 'pluginEvent', enabled: true, eventRef, sourceInstanceId, sourceContractVersion, sourceConfig, displayLabel,
                observationTransport: { kind: 'checkpointedPull', watcherMaterializationRef: binding.materializationRef },
                filter: null, maximumObservationAgeMs: null },
        };
    } else {
        const cloud = dailyCloud;
        if (cloud && !site.cloudGscSecret) throw new PluginError({ code: 'cloud_credential_missing' });
        input = {
            project, executionTarget: { kind: 'detached_run' },
            display: { name: `Sync Search Console · ${site.displayName}`, description: null },
            target: { kind: 'inline', definition: dailySearchSync },
            inputs: { siteId: site.id, connectedAccount: {
                service: { pluginId: SEO_PLUGIN_ID, localId: GSC_SERVICE }, accountId: site.gscConnectedAccountId,
            } },
            ...(cloud ? { cloudGrowth: { siteId: site.id, jobKind: 'gsc_sync' as const,
                gscProperty: site.gscProperty!, connectedAccountId: site.gscConnectedAccountId!,
                secret: site.cloudGscSecret! } } : {}),
            trigger: { kind: 'schedule', enabled: true, schedule: { kind: 'interval', scheduleExpr: null, timezone: null, everyMs: 86_400_000 } },
        };
    }
    const result = await actions.execute('workflow.trigger.add', input, { signal });
    if (isPluginActionApprovalRequestCreated(result)) throw new PluginError({ code: 'approval_required' });
    if (!result.triggerId) throw new PluginError({ code: 'seo_trigger_id_unavailable' });
    return { automationId: result.set.automationId, triggerId: result.triggerId,
        ...(kind === 'daily' ? { placementKind: dailyCloud ? 'cloud' as const : 'machine' as const } : {}) };
}

async function removeTrigger(ref: TriggerRef, context: SiteActionContext) {
    // Each inline workflow is private to one site and owns one trigger.
    const result = await context.services.actions.execute('workflow.trigger.remove', { automationId: ref.automationId }, { signal: context.signal });
    if (isPluginActionApprovalRequestCreated(result)) throw new PluginError({ code: 'approval_required' });
}

export function saveSite(input: ReturnType<typeof saveSiteInput.parse>, context: PluginInvocationContext) {
    return input.id === undefined ? saveSiteRecord(input, context)
        : mutateHistory(input.id, context, () => saveSiteRecord(input, context));
}

async function saveSiteRecord(input: ReturnType<typeof saveSiteInput.parse>, context: PluginInvocationContext) {
    if (input.expectedMachineId && (context.chosenMachine?.machineId !== input.expectedMachineId
        || input.homeMachineId !== input.expectedMachineId)) {
        throw new PluginError({ code: 'seo_history_machine_unavailable', details: { homeMachineId: input.expectedMachineId } });
    }
    const url = httpUrl(input.baseUrl);
    if (!url) throw new PluginError({ code: 'seo_invalid_site_url' });
    const previous = input.id === undefined ? null : await readSite(input.id, context);
    const old = previous?.value;
    const now = Date.now();
    const crawlAfterDeploy = input.crawlAfterDeploy ?? old?.crawlAfterDeploy;
    const syncGscDaily = input.syncGscDaily ?? old?.syncGscDaily;
    const cloudGscSecret = input.cloudGscSecret ?? old?.cloudGscSecret;
    const workspaceTarget = input.workspaceTarget === undefined ? old?.workspaceTarget : input.workspaceTarget;
    const sitemapPageLimit = input.sitemapPageLimit ?? old?.sitemapPageLimit;
    const indexNowKey = input.indexNowKey === undefined ? old?.indexNowKey : input.indexNowKey;
    if (indexNowKey && !/^[a-zA-Z0-9-]{8,128}$/.test(indexNowKey)) throw new PluginError({ code: 'seo_invalid_indexnow_key' });
    const bingProperty = input.bingProperty === undefined ? old?.bingProperty : input.bingProperty;
    const bingConnectedAccountId = input.bingConnectedAccountId === undefined ? old?.bingConnectedAccountId : input.bingConnectedAccountId;
    const site: Site = {
        id: previous?.rowId ?? randomUUID(), displayName: input.displayName, baseUrl: url.href,
        homeMachineId: input.homeMachineId, serverId: input.serverId,
        environmentId: input.environmentId ?? null, gscProperty: input.gscProperty ?? null,
        gscConnectedAccountId: input.gscConnectedAccountId ?? null,
        ...(cloudGscSecret === undefined ? {} : { cloudGscSecret }),
        noSitemapPageLimit: input.noSitemapPageLimit ?? SITE_PAGE_LIMIT,
        ...(sitemapPageLimit === undefined ? {} : { sitemapPageLimit }),
        ...(crawlAfterDeploy === undefined ? {} : { crawlAfterDeploy }),
        ...(syncGscDaily === undefined ? {} : { syncGscDaily }),
        ...(workspaceTarget === undefined ? {} : { workspaceTarget }),
        ...(indexNowKey === undefined ? {} : { indexNowKey }),
        ...(old?.keywordAttachments ? { keywordAttachments: old.keywordAttachments } : {}),
        ...(old?.latestLearningArtifactId ? { latestLearningArtifactId: old.latestLearningArtifactId } : {}),
        ...(bingProperty === undefined ? {} : { bingProperty }),
        ...(bingConnectedAccountId === undefined ? {} : { bingConnectedAccountId }),
        createdAt: old?.createdAt ?? now, updatedAt: old?.updatedAt ?? now,
    };
    const project = site.workspaceTarget;
    if ((site.crawlAfterDeploy || site.syncGscDaily) && (!project || project.machineId !== site.homeMachineId)) {
        throw new PluginError({ code: 'seo_trigger_workspace_required' });
    }
    if (site.crawlAfterDeploy && !site.environmentId) throw new PluginError({ code: 'seo_trigger_environment_required' });
    if (site.syncGscDaily && (!site.gscConnectedAccountId || !site.gscProperty)) throw new PluginError({ code: 'seo_trigger_gsc_required' });
    const placementService = context.services.growthPlacement;
    if (site.syncGscDaily && !placementService) throw new PluginError({ code: 'gsc_placement_unavailable' });
    const refs: SiteTriggers = { ...old?.workflowTriggers };
    const placement = site.syncGscDaily || refs.daily
        ? await placementService?.read(site.id, { signal: context.signal }) : null;
    const dailyCloud = placement?.placement.kind === 'cloud';
    const store = collection(context);
    const save = (value: Site) => store.put({ ...value, ...(Object.keys(refs).length || old?.workflowTriggers ? { workflowTriggers: refs } : {}), updatedAt: now },
        { expectedRevision: previous?.revision ?? 'absent', signal: context.signal });
    let pending = old;
    try {
        for (const kind of triggerKinds) {
            const ref = refs[kind];
            if (ref && (!wantsTrigger(site, kind) || !isDeepStrictEqual(old?.workspaceTarget, project)
                || !isDeepStrictEqual(old && triggerScope(old, kind), triggerScope(site, kind))
                || (kind === 'daily' && (ref.placementKind ?? 'machine') !== (dailyCloud ? 'cloud' : 'machine')))) {
                await removeTrigger(ref, context);
                delete refs[kind];
            }
        }
        pending = site;
        if (project) {
            for (const kind of triggerKinds) {
                if (wantsTrigger(site, kind) && !refs[kind]) refs[kind] = await addTrigger(kind, site, project, context, dailyCloud);
            }
        }
    } catch (error) {
        // Keep the IDs of child mutations that already settled, so another Save can reconcile them.
        if (!isDeepStrictEqual(refs, old?.workflowTriggers ?? {})) {
            try { await save(pending ?? site); } catch { /* The original child failure is the Action outcome. */ }
        }
        throw error;
    }
    const desired = { ...site, ...(Object.keys(refs).length || old?.workflowTriggers ? { workflowTriggers: refs } : {}) };
    if (old && isDeepStrictEqual(desired, old)) return { site: old };
    const row = await save(site);
    return { site: row.value };
}

export async function saveSiteLearningArtifact(siteId: string, artifactId: string, context: PluginInvocationContext) {
    await mutateHistory(siteId, context, async () => {
        const row = await readSite(siteId, context, true);
        await collection(context).put({ ...row.value, latestLearningArtifactId: artifactId },
            { expectedRevision: row.revision, signal: context.signal });
    });
}

export function saveSiteKeywordAttachment(siteId: string, listId: string,
    targets: ReturnType<typeof keywordTarget.parse>[] | undefined, context: PluginInvocationContext,
) {
    return mutateHistory(siteId, context, async () => {
        const { value, revision } = await readSite(siteId, context);
        const attachments = value.keywordAttachments ?? [];
        const existing = attachments.find(attachment => attachment.listId === listId);
        if (existing && targets === undefined) return;
        await collection(context).put({ ...value, updatedAt: Date.now(),
            keywordAttachments: [...attachments.filter(attachment => attachment.listId !== listId), { listId, targets: targets ?? [] }],
        }, { expectedRevision: revision, signal: context.signal });
    });
}

async function removeSiteWithHistory(row: Awaited<ReturnType<typeof readSite>>, context: SiteActionContext,
    eraseHistory: () => Promise<void>) {
    const { value, revision } = row;
    const store = collection(context);
    const refs = { ...value.workflowTriggers };
    try {
        for (const kind of triggerKinds) {
            const ref = refs[kind];
            if (!ref) continue;
            await removeTrigger(ref, context);
            delete refs[kind];
        }
        await eraseHistory();
        await store.delete(value.id, { expectedRevision: revision, signal: context.signal });
    } catch (error) {
        if (!isDeepStrictEqual(refs, value.workflowTriggers ?? {})) {
            try { await store.put({ ...value, workflowTriggers: refs }, { expectedRevision: revision, signal: context.signal }); }
            catch { /* The original child failure is the Action outcome. */ }
        }
        throw error;
    }
    return { removed: true as const };
}

/** Local history removal shares the same serialization boundary as local history writes. */
export function removeMachineSite(siteId: string, context: PluginInvocationContext) {
    return mutateHistory(siteId, context, async () => {
        const row = await readSite(siteId, context, true);
        return removeSiteWithHistory(row, context, async () => {
            const placement = context.services.growthPlacement;
            if (placement) {
                const erased = await placement.eraseSite(siteId, { signal: context.signal });
                if (!erased.ok) throw new PluginError({ code: erased.error });
            }
            await deleteSiteHistory(siteId, context);
        });
    });
}

/** The Account action chooses the site history owner before doing destructive work. */
export async function removeSite(siteId: string, context: PluginAccountActionContext) {
    const row = await readSite(siteId, context);
    const service = context.services.growthPlacement;
    if (!service) throw new PluginError({ code: 'gsc_placement_unavailable' });
    const record = await service.read(siteId, { signal: context.signal });
    if (record?.placement.kind === 'moving') throw new PluginError({ code: 'placement_conflict' });
    if (record?.placement.kind === 'cloud') {
        return removeSiteWithHistory(row, context, async () => {
            const erased = await service.eraseSite(siteId, { signal: context.signal });
            if (!erased.ok) throw new PluginError({ code: erased.error });
        });
    }
    const result = await context.services.actions.execute({ pluginId: SEO_PLUGIN_ID, localId: SEO_ACTION_IDS.siteRemoveLocal },
        { siteId }, { machineId: row.value.homeMachineId, signal: context.signal });
    if (isPluginActionApprovalRequestCreated(result)) throw new PluginError({ code: 'approval_required' });
    return result;
}
