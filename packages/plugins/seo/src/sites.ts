import { isPluginError, PluginError, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import type { PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import { isPluginActionApprovalRequestCreated } from '@happier-dev/plugin-sdk/actions';
import { defineAccountCollection, PLUGIN_COLLECTION_ROW_RECENCY_INDEX_V1 } from '@happier-dev/plugin-sdk/collections';
import type { PluginDynamicResourceRuntime } from '@happier-dev/plugin-sdk/resources';
import type { PluginAccountStorageScope } from '@happier-dev/plugin-sdk/storage';
import { TELEMETRY_ANALYTICS_SCHEMAS_V1 } from '@happier-dev/plugin-sdk/database';
import { defineProtocolLiteral, defineProtocolNumber, defineProtocolObject, defineProtocolString, defineProtocolUnion } from '@happier-dev/plugin-sdk/protocol';
import { SEO_ACTION_IDS, SEO_PLUGIN_ID } from './seoActionIds.js';
import { deleteSiteHistory, historyImportProgressKey } from './database.js';
import { matchesSiteTriggerPlacement } from './siteTriggerPlacement.js';
export { matchesSiteTriggerPlacement, wantsTrigger } from './siteTriggerPlacement.js';
import { defineProtocolArray } from '@happier-dev/plugin-sdk/protocol';

export const SITE_PAGE_LIMIT = 500;
export const text = defineProtocolString({ minLength: 1 });
export const integer = defineProtocolNumber({ integer: true, minimum: 0 });
const nullableText = defineProtocolUnion([text, defineProtocolLiteral(null)]);
const boolean = defineProtocolUnion([defineProtocolLiteral(true), defineProtocolLiteral(false)]);
const workspaceTarget = defineProtocolObject({ machineId: text, directory: text, workspaceRefId: text.optional() }, { policy: 'closed' });
const triggerRef = defineProtocolObject({ automationId: text, triggerId: text,
    placementKind: defineProtocolUnion([defineProtocolLiteral('machine'), defineProtocolLiteral('cloud')]).optional() }, { policy: 'closed' });
const triggerFields = { deploy: triggerRef.optional(), daily: triggerRef.optional() };
const triggerRefs = defineProtocolObject({
    ...triggerFields, retiring: defineProtocolObject(triggerFields, { policy: 'closed' }).optional(),
}, { policy: 'closed' });
export const cloudGscSecret = defineProtocolObject({ resourceId: text, revision: defineProtocolNumber({ integer: true, minimum: 1 }) }, { policy: 'closed' });
export const brokerGscSiteCredential = defineProtocolObject({ accountId: text, custody: defineProtocolLiteral('broker') }, { policy: 'closed' });
const keywordTarget = defineProtocolObject({ termId: text, targetUrl: text }, { policy: 'closed' });
const keywordAttachment = defineProtocolObject({ listId: text, targets: defineProtocolArray(keywordTarget) }, { policy: 'closed' });
const checkPolicy = defineProtocolObject({
    code: text, enabled: boolean.optional(),
    severity: defineProtocolUnion([defineProtocolLiteral('Critical'), defineProtocolLiteral('Warning'), defineProtocolLiteral('Info')]).optional(),
}, { policy: 'closed' });
const settings = {
    displayName: text, baseUrl: text, homeMachineId: text, serverId: text,
    environmentId: nullableText.optional(), gscProperty: nullableText.optional(),
    conversionGoalEvent: defineProtocolUnion([TELEMETRY_ANALYTICS_SCHEMAS_V1.referralChannels.conversionGoalEvent,
        defineProtocolLiteral(null)]).optional(),
    gscConnectedAccountId: nullableText.optional(),
    cloudGscSecret: cloudGscSecret.optional(),
    bingProperty: nullableText.optional(), bingConnectedAccountId: nullableText.optional(),
    indexNowKey: nullableText.optional(),
    crawlAfterDeploy: boolean.optional(), syncGscDaily: boolean.optional(),
    workspaceTarget: defineProtocolUnion([workspaceTarget, defineProtocolLiteral(null)]).optional(),
    noSitemapPageLimit: defineProtocolNumber({ integer: true, minimum: 1 }).optional(),
    sitemapPageLimit: defineProtocolNumber({ integer: true, minimum: 1 }).optional(),
    checkPolicy: defineProtocolArray(checkPolicy).optional(),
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
    expectedMachineId: text.optional(), gscCredential: brokerGscSiteCredential.optional() }, { policy: 'closed' });
export const siteInput = defineProtocolObject({ siteId: text }, { policy: 'closed' });
export const listSitesInput = defineProtocolUnion([
    siteInput,
    defineProtocolObject({ cursor: text.optional() }, { policy: 'closed' }),
]);
export type Site = ReturnType<typeof siteSchema.parse>;

export function cloudCrawlLimits(site: Pick<Site, 'sitemapPageLimit' | 'noSitemapPageLimit'>) {
    return { ...(site.sitemapPageLimit === undefined ? {} : { maxPages: site.sitemapPageLimit }),
        noSitemapPageLimit: site.noSitemapPageLimit };
}
type SiteActionContext = PluginInvocationContext | PluginAccountActionContext;
type GrowthPlacementService = NonNullable<SiteActionContext['services']['growthPlacement']>;

function accountSites(account: PluginAccountStorageScope | undefined) {
    if (!account) throw new PluginError({ code: 'seo_account_storage_unavailable', message: 'Site settings are unavailable.' });
    return account.collection(sites);
}

export function siteCollection(context: SiteActionContext) {
    return accountSites(context.services.storage.account);
}

const siteRecencyQuery = { index: PLUGIN_COLLECTION_ROW_RECENCY_INDEX_V1, order: 'desc' } as const;

async function readSitePage(collection: ReturnType<typeof accountSites>, cursor: string | undefined, signal: AbortSignal) {
    const { rows, nextCursor } = await collection.query({ ...siteRecencyQuery, cursor }, { signal });
    return { items: rows.map(row => row.value), nextCursor: nextCursor ?? null };
}

export async function listSites(input: ReturnType<typeof listSitesInput.parse>, context: SiteActionContext) {
    const collection = siteCollection(context);
    if ('siteId' in input) {
        const row = await collection.get(input.siteId, { signal: context.signal });
        return { items: row ? [row.value] : [], nextCursor: null };
    }
    return readSitePage(collection, input.cursor, context.signal);
}

export const sitesResource: PluginDynamicResourceRuntime = {
    async read({ accountStorage, signal }) {
        const collection = accountSites(accountStorage);
        const items: Site[] = [];
        let cursor: string | undefined;
        do {
            signal.throwIfAborted();
            const page = await readSitePage(collection, cursor, signal);
            items.push(...page.items);
            cursor = page.nextCursor ?? undefined;
        } while (cursor);
        return JSON.stringify({ items });
    },
    observe(invalidate, { accountStorage }) {
        return accountSites(accountStorage).watch({ kind: 'collection' }, () => invalidate());
    },
};

export async function readSite(siteId: string, context: SiteActionContext, onHomeMachine: boolean | string = false) {
    const row = await siteCollection(context).get(siteId, { signal: context.signal });
    if (!row) throw new PluginError({ code: 'seo_site_not_found' });
    if (onHomeMachine) {
        const homeMachineId = typeof onHomeMachine === 'string' ? onHomeMachine : row.value.homeMachineId;
        if (row.value.homeMachineId !== homeMachineId || !('chosenMachine' in context)
            || context.chosenMachine?.machineId !== homeMachineId) {
            throw new PluginError({ code: 'seo_history_machine_unavailable', details: { homeMachineId } });
        }
    }
    return row;
}

type HistoryAccess = 'read' | 'write' | 'machineWrite' | 'transfer';

/** Until cutover, reads use the source and a competing write restores it through Home. */
export async function readHistoryPlacement(siteId: string, context: SiteActionContext,
    access: HistoryAccess = 'read'): Promise<{
    service: GrowthPlacementService;
    placement: Awaited<ReturnType<GrowthPlacementService['read']>>;
}> {
    const service = context.services.growthPlacement;
    if (!service) throw new PluginError({ code: 'growth_placement_unavailable' });
    const options = { signal: context.signal };
    const placement = await service.read(siteId, options);
    if (placement?.placement.kind !== 'moving' || access === 'transfer') return { service, placement };
    const source = placement.placement.from;
    if (access === 'read' || (access === 'machineWrite' && source.kind === 'cloud')) {
        return { service, placement: { revision: placement.revision, placement: source } };
    }
    const restored = await service.move(siteId, placement.revision, source, undefined, options);
    if (!restored.ok) throw new PluginError({ code: restored.error });
    return { service, placement: restored };
}

/** Read the site record and its history placement concurrently while preserving site-first error precedence. */
export async function readSiteAndPlacement(siteId: string, context: SiteActionContext, access: HistoryAccess = 'read') {
    if (access === 'write') {
        const { value: site } = await readSite(siteId, context);
        return { site, ...await readHistoryPlacement(siteId, context, access) };
    }
    const [siteResult, placementResult] = await Promise.allSettled([
        readSite(siteId, context),
        readHistoryPlacement(siteId, context, access),
    ]);
    if (siteResult.status === 'rejected') throw siteResult.reason;
    if (placementResult.status === 'rejected') throw placementResult.reason;
    return { site: siteResult.value.value, ...placementResult.value };
}

const historyMutations = new Map<string, Promise<void>>();
type AdmittedHistoryWork = { settled: Promise<void>; removed: boolean };
const admittedHistoryWork = new Map<string, Map<PluginInvocationContext, AdmittedHistoryWork>>();

/** Track an admitted local Action through its network read and final history write. */
export function trackAdmittedHistoryWork<T>(siteId: string, context: PluginInvocationContext, work: () => Promise<T>): Promise<T> {
    const result = Promise.resolve().then(work);
    const settled = result.then(() => {}, () => {});
    const active = admittedHistoryWork.get(siteId) ?? new Map<PluginInvocationContext, AdmittedHistoryWork>();
    active.set(context, { settled, removed: false });
    admittedHistoryWork.set(siteId, active);
    void settled.then(() => {
        active.delete(context);
        if (!active.size && admittedHistoryWork.get(siteId) === active) admittedHistoryWork.delete(siteId);
    });
    return result;
}

export async function requireMachineHistory(siteId: string, context: PluginInvocationContext, access: 'read' | 'machineWrite' = 'read') {
    const { placement } = await readHistoryPlacement(siteId, context, access);
    if (placement && placement.placement.kind !== 'machine') {
        throw new PluginError({ code: 'seo_history_machine_unavailable' });
    }
}

export function trackMachineHistoryWork<T>(siteId: string, context: PluginInvocationContext, work: () => Promise<T>): Promise<T> {
    return trackAdmittedHistoryWork(siteId, context, async () => {
        await requireMachineHistory(siteId, context, 'machineWrite');
        return work();
    });
}

/** A move snapshots only after Actions admitted before its placement transition settle. */
export async function settleAdmittedHistoryWork(siteId: string, signal: AbortSignal): Promise<void> {
    const active = admittedHistoryWork.get(siteId);
    if (!active?.size) return;
    await Promise.all(Array.from(active.values(), work => work.settled));
    signal.throwIfAborted();
}

export async function mutateHistory<T>(siteId: string, context: Pick<SiteActionContext, 'signal'>, write: () => Promise<T>) {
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
    return mutateHistory(siteId, context, () => {
        const work = admittedHistoryWork.get(siteId)?.get(context);
        if (!work) throw new Error('SEO history write requires an admitted Action');
        if (work.removed) throw new PluginError({ code: 'seo_site_not_found' });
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

export type TriggerKind = 'deploy' | 'daily';
export const triggerKinds: readonly TriggerKind[] = ['deploy', 'daily'];
type TriggerRef = ReturnType<typeof triggerRef.parse>;
export type SiteTriggers = Partial<Record<TriggerKind, TriggerRef>>;

export function requireCloudDailySyncSecret(site: Site): NonNullable<Site['cloudGscSecret']> {
    if (!site.cloudGscSecret) throw new PluginError({ code: 'cloud_credential_missing' });
    return site.cloudGscSecret;
}

type SavedSiteTriggers = SiteTriggers & { retiring?: SiteTriggers };

export function siteTriggersNeedRebinding(site: Site, placementKind: 'cloud' | 'machine'): boolean {
    return Boolean(site.workflowTriggers?.retiring)
        || triggerKinds.some(kind => !matchesSiteTriggerPlacement(site, kind, site.workflowTriggers?.[kind], placementKind));
}

export function hasSiteTriggerWork(site: Site, refs = site.workflowTriggers): boolean {
    return Boolean(site.crawlAfterDeploy || site.syncGscDaily || refs?.deploy || refs?.daily || refs?.retiring);
}
async function removeTrigger(ref: TriggerRef, context: SiteActionContext) {
    const { signal, services: { actions } } = context;
    // Removing only the trigger preserves the Workflow's retained Runs.
    const result = await actions.execute('workflow.trigger.remove',
        { automationId: ref.automationId, triggerId: ref.triggerId }, { signal }).catch(async (error: unknown) => {
        if (!isPluginError(error) || error.code !== 'content_unavailable') throw error;
        // A schedule deleted in Workflows is gone already. One that is there but can't be read stays in the list of all.
        const listed = await actions.execute('workflow.trigger.list',
            { scope: 'account_all' }, { signal }).catch(() => null);
        if (!listed || isPluginActionApprovalRequestCreated(listed) || listed.sets.some(set => set.automationId === ref.automationId)) throw error;
        return null;
    });
    if (result && isPluginActionApprovalRequestCreated(result)) throw new PluginError({ code: 'approval_required' });
}

type TriggerRetirement = (kind: TriggerKind, ref: TriggerRef) => boolean;

/** Retire each selected trigger and keep references to every trigger that still exists. */
export async function retireSiteTriggers(refs: SiteTriggers, context: SiteActionContext,
    shouldRetire: TriggerRetirement = () => true) {
    const outcomes = await Promise.allSettled(triggerKinds.map(async (kind) => {
        const ref = refs[kind];
        if (!ref || !shouldRetire(kind, ref)) return;
        await removeTrigger(ref, context);
        delete refs[kind];
    }));
    for (const outcome of outcomes) {
        if (outcome.status === 'rejected') throw outcome.reason;
    }
}

function siteWriteWasRefused(error: unknown): boolean {
    // These are pre-write validation or acknowledged Home refusals. Unrecognized errors,
    // including malformed acknowledgements, cannot establish that the write was refused.
    return isPluginError(error) && (error.code === 'plugin_collection_conflict'
        || error.code === 'plugin_collection_invalid_value' || error.code === 'collection_mutation_invalid'
        || error.code === 'collection_quota_exceeded' || error.code === 'collection_quota_incompatible');
}

export function unreferencedTriggers(candidates: SiteTriggers, saved: SavedSiteTriggers | undefined): SiteTriggers {
    const unused: SiteTriggers = {};
    for (const kind of triggerKinds) {
        const ref = candidates[kind];
        if (!ref) continue;
        const retained = [saved?.[kind], saved?.retiring?.[kind]].some(candidate =>
            candidate?.automationId === ref.automationId && candidate.triggerId === ref.triggerId);
        if (!retained) unused[kind] = ref;
    }
    return unused;
}

export async function cleanUpSiteTriggers(refs: SiteTriggers, context: SiteActionContext) {
    try {
        await retireSiteTriggers(refs, context);
    } catch (error) {
        warnSiteTriggerCleanup(error, refs, context);
    }
}

function warnSiteTriggerCleanup(error: unknown, refs: SiteTriggers, context: SiteActionContext) {
    // These are ordinary Account Triggers and remain removable there if cleanup is refused.
    const details = {
        code: isPluginError(error) ? error.code : 'unknown',
        triggers: Object.values(refs).map(({ automationId, triggerId }) => ({ automationId, triggerId })),
    };
    if ('logger' in context.services) context.services.logger.warn('SEO site trigger cleanup failed', details);
    else console.warn('SEO site trigger cleanup failed', details);
}

export async function putSiteWithTriggerCleanup(desired: Site, previous: Awaited<ReturnType<typeof readSite>> | null,
    superseded: SiteTriggers, context: SiteActionContext) {
    const store = siteCollection(context);
    const old = previous?.value;
    try {
        return await store.put(desired,
            { expectedRevision: previous?.revision ?? 'absent', signal: context.signal });
    } catch (error) {
        const added = unreferencedTriggers(desired.workflowTriggers ?? {}, old?.workflowTriggers);
        if (siteWriteWasRefused(error)) {
            if (Object.keys(added).length) await cleanUpSiteTriggers(added, context);
        } else if (Object.keys(added).length || Object.keys(superseded).length) {
            const saved = await store.get(desired.id, { signal: context.signal }).catch(() => null);
            // An absent or unchanged row can race a write still in flight. A newer
            // revision consumed the expected revision and establishes which refs survived.
            if (saved && (!previous || saved.revision > previous.revision)) {
                const retained = saved.value.workflowTriggers;
                const retiring = retained?.retiring;
                await Promise.all([
                    cleanUpSiteTriggers(unreferencedTriggers(added, retained), context),
                    cleanUpSiteTriggers(unreferencedTriggers(superseded, retained), context),
                    Object.keys(superseded).length && retiring
                        ? retireSavedSiteTriggers(saved, context, () => false)
                            .catch(retirementError => warnSiteTriggerCleanup(retirementError, retiring, context))
                        : undefined,
                ]);
            }
        }
        throw error;
    }
}

export async function updateSavedSiteTriggers(row: Awaited<ReturnType<typeof readSite>>, context: SiteActionContext,
    update: (refs: SavedSiteTriggers) => Promise<void>) {
    const { value } = row;
    const refs = { ...value.workflowTriggers };
    const persist = () => (refs.retiring !== value.workflowTriggers?.retiring
        || triggerKinds.some(kind => refs[kind] !== value.workflowTriggers?.[kind]))
        ? putSiteWithTriggerCleanup({ ...value, workflowTriggers: refs, updatedAt: Date.now() }, row, {}, context)
        : Promise.resolve(row);
    try {
        await update(refs);
    } catch (error) {
        try { await persist(); } catch { /* The original child failure is the Action outcome. */ }
        throw error;
    }
    return persist();
}

export function retireSavedSiteTriggers(row: Awaited<ReturnType<typeof readSite>>, context: SiteActionContext,
    shouldRetire?: TriggerRetirement) {
    return updateSavedSiteTriggers(row, context, async refs => {
        if (refs.retiring) {
            const retiring = { ...refs.retiring };
            try {
                await retireSiteTriggers(retiring, context);
            } finally {
                if (triggerKinds.every(kind => !retiring[kind])) delete refs.retiring;
                else if (triggerKinds.some(kind => retiring[kind] !== refs.retiring?.[kind])) refs.retiring = retiring;
            }
        }
        await retireSiteTriggers(refs, context, shouldRetire);
    });
}

export async function saveSiteLearningArtifact(siteId: string, artifactId: string, context: PluginInvocationContext) {
    await mutateHistory(siteId, context, async () => {
        const row = await readSite(siteId, context, true);
        await siteCollection(context).put({ ...row.value, latestLearningArtifactId: artifactId },
            { expectedRevision: row.revision, signal: context.signal });
    });
}

export function saveSiteKeywordAttachment(siteId: string, listId: string,
    targets: ReturnType<typeof keywordTarget.parse>[] | undefined, context: SiteActionContext,
) {
    return mutateHistory(siteId, context, async () => {
        const { value, revision } = await readSite(siteId, context);
        const attachments = value.keywordAttachments ?? [];
        const existing = attachments.find(attachment => attachment.listId === listId);
        if (existing && targets === undefined) return;
        await siteCollection(context).put({ ...value, updatedAt: Date.now(),
            keywordAttachments: [...attachments.filter(attachment => attachment.listId !== listId), { listId, targets: targets ?? [] }],
        }, { expectedRevision: revision, signal: context.signal });
    });
}

/** Local history removal shares the same serialization boundary as local history writes. */
export function removeMachineSite(siteId: string, context: PluginInvocationContext) {
    return mutateHistory(siteId, context, async () => {
        await readSite(siteId, context, true);
        const { service, placement } = await readHistoryPlacement(siteId, context, 'machineWrite');
        if (placement && placement.placement.kind !== 'machine') {
            throw new PluginError({ code: 'seo_history_machine_unavailable' });
        }
        const erased = await service.eraseSite(siteId, { signal: context.signal });
        if (!erased.ok) throw new PluginError({ code: erased.error });
        await deleteSiteHistory(siteId, context);
        await context.services.storage.daemon.delete(historyImportProgressKey(siteId), { signal: context.signal }).catch(error => {
            context.services.logger.warn('SEO import progress cleanup failed', {
                siteId, code: isPluginError(error) ? error.code : 'unknown',
            });
        });
        for (const work of admittedHistoryWork.get(siteId)?.values() ?? []) work.removed = true;
        return { removed: true as const };
    });
}

/** The Account action chooses the site history owner before doing destructive work. */
export async function removeSite(siteId: string, context: PluginAccountActionContext) {
    const row = await readSite(siteId, context);
    const { service, placement: record } = await readHistoryPlacement(siteId, context, 'write');
    const retired = await retireSavedSiteTriggers(row, context);
    if (record?.placement.kind === 'cloud') {
        const erased = await service.eraseSite(siteId, { signal: context.signal });
        if (!erased.ok) throw new PluginError({ code: erased.error });
    } else {
        const result = await context.services.actions.execute({ pluginId: SEO_PLUGIN_ID, localId: SEO_ACTION_IDS.siteRemoveLocal },
            { siteId }, { machineId: row.value.homeMachineId, signal: context.signal });
        if (isPluginActionApprovalRequestCreated(result)) throw new PluginError({ code: 'approval_required' });
    }
    await siteCollection(context).delete(siteId, { expectedRevision: retired.revision, signal: context.signal });
    return { removed: true as const };
}
