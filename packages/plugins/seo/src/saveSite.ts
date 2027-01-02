import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { isPluginError, PluginError, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { GROWTH_INDEXNOW_KEY_PATTERN } from '@happier-dev/plugin-sdk/protocol';
import { cleanUpSiteTriggers, cloudCrawlLimits, hasSiteTriggerWork, httpUrl, matchesSiteTriggerPlacement, mutateHistory, readHistoryPlacement, readSite,
    putSiteWithTriggerCleanup, retireSavedSiteTriggers, retireSiteTriggers, saveSiteInput, SITE_PAGE_LIMIT, triggerKinds, unreferencedTriggers, updateSavedSiteTriggers, wantsTrigger, type Site, type SiteTriggers, type TriggerKind } from './sites.js';
import { enrollMissingSiteTriggers, prepareDeployWatcher, triggerProject } from './siteTriggerEnrollment.js';

function triggerScope(site: Site, kind: TriggerKind, cloud: boolean) {
    return kind === 'deploy' ? [site.serverId, site.environmentId, Boolean(site.indexNowKey),
        ...(cloud ? [site.baseUrl, cloudCrawlLimits(site), site.indexNowKey ?? null] : [])]
        : [site.gscConnectedAccountId, site.gscProperty, site.cloudGscSecret];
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
    if (old && input.homeMachineId !== old.homeMachineId) {
        throw new PluginError({ code: 'seo_move_machine_unsupported' });
    }
    const now = Date.now();
    const crawlAfterDeploy = input.crawlAfterDeploy ?? old?.crawlAfterDeploy;
    const syncGscDaily = input.syncGscDaily ?? old?.syncGscDaily;
    const gscConnectedAccountId = input.gscConnectedAccountId ?? null;
    const useBroker = input.gscCredential?.accountId === gscConnectedAccountId;
    const cloudGscSecret = useBroker ? undefined
        : input.cloudGscSecret ?? (gscConnectedAccountId === old?.gscConnectedAccountId ? old?.cloudGscSecret : undefined);
    const workspaceTarget = input.workspaceTarget === undefined ? old?.workspaceTarget : input.workspaceTarget;
    const sitemapPageLimit = input.sitemapPageLimit ?? old?.sitemapPageLimit;
    const checkPolicy = input.checkPolicy ?? old?.checkPolicy;
    const indexNowKey = input.indexNowKey === undefined ? old?.indexNowKey : input.indexNowKey;
    if (indexNowKey && !GROWTH_INDEXNOW_KEY_PATTERN.test(indexNowKey)) throw new PluginError({ code: 'seo_invalid_indexnow_key' });
    const bingProperty = input.bingProperty === undefined ? old?.bingProperty : input.bingProperty;
    const bingConnectedAccountId = input.bingConnectedAccountId === undefined ? old?.bingConnectedAccountId : input.bingConnectedAccountId;
    const sameEnvironment = old?.serverId === input.serverId && old.environmentId === (input.environmentId ?? null);
    const conversionGoalEvent = input.environmentId
        ? input.conversionGoalEvent === undefined && sameEnvironment ? old?.conversionGoalEvent : input.conversionGoalEvent
        : undefined;
    const site: Site = {
        id: previous?.rowId ?? randomUUID(), displayName: input.displayName, baseUrl: url.href,
        homeMachineId: input.homeMachineId, serverId: input.serverId,
        environmentId: input.environmentId ?? null, gscProperty: input.gscProperty ?? null,
        gscConnectedAccountId,
        ...(cloudGscSecret === undefined ? {} : { cloudGscSecret }),
        noSitemapPageLimit: input.noSitemapPageLimit ?? old?.noSitemapPageLimit ?? SITE_PAGE_LIMIT,
        ...(sitemapPageLimit === undefined ? {} : { sitemapPageLimit }),
        ...(checkPolicy === undefined ? {} : { checkPolicy }),
        ...(crawlAfterDeploy === undefined ? {} : { crawlAfterDeploy }),
        ...(syncGscDaily === undefined ? {} : { syncGscDaily }),
        ...(workspaceTarget === undefined ? {} : { workspaceTarget }),
        ...(indexNowKey === undefined ? {} : { indexNowKey }),
        ...(old?.keywordAttachments ? { keywordAttachments: old.keywordAttachments } : {}),
        ...(old?.latestLearningArtifactId ? { latestLearningArtifactId: old.latestLearningArtifactId } : {}),
        ...(bingProperty === undefined ? {} : { bingProperty }),
        ...(bingConnectedAccountId === undefined ? {} : { bingConnectedAccountId }),
        ...(conversionGoalEvent === undefined ? {} : { conversionGoalEvent }),
        createdAt: old?.createdAt ?? now, updatedAt: old?.updatedAt ?? now,
    };
    if ((site.crawlAfterDeploy || site.syncGscDaily) && triggerProject(site).machineId !== site.homeMachineId) {
        throw new PluginError({ code: 'seo_trigger_workspace_required' });
    }
    if (site.crawlAfterDeploy && !site.environmentId) throw new PluginError({ code: 'seo_trigger_environment_required' });
    if (site.syncGscDaily && (!site.gscConnectedAccountId || !site.gscProperty)) throw new PluginError({ code: 'seo_trigger_gsc_required' });
    const placement = hasSiteTriggerWork(site, old?.workflowTriggers)
        ? (await readHistoryPlacement(site.id, context, 'write')).placement : null;
    const placementKind = placement?.placement.kind === 'cloud' ? 'cloud' : 'machine';
    return reconcileSiteSettings(site, previous, context, placementKind, useBroker);
}

async function reconcileSiteSettings(site: Site, record: Awaited<ReturnType<typeof readSite>> | null,
    context: PluginInvocationContext, placementKind: 'cloud' | 'machine', useBroker: boolean) {
    const previous = record?.value.workflowTriggers?.retiring
        ? await retireSavedSiteTriggers(record, context, () => false) : record;
    const old = previous?.value;
    const project = triggerProject(site);
    const refs: SiteTriggers = { ...old?.workflowTriggers };
    const superseded: SiteTriggers = {};
    const cloud = placementKind === 'cloud';
    for (const kind of triggerKinds) {
        const ref = refs[kind];
        if (old && ref && (!wantsTrigger(old, kind) || !matchesSiteTriggerPlacement(site, kind, ref, placementKind)
            || !isDeepStrictEqual(triggerProject(old), project)
            || !isDeepStrictEqual(triggerScope(old, kind, cloud), triggerScope(site, kind, cloud)))) {
            superseded[kind] = ref;
            delete refs[kind];
        }
    }

    async function save() {
        // Keep a predecessor in the saved row until Workflows confirms removal.
        const savedRefs = { ...refs };
        const retiring: SiteTriggers = {};
        for (const kind of triggerKinds) {
            const ref = superseded[kind];
            if (!ref) continue;
            if (wantsTrigger(site, kind)) retiring[kind] = ref;
            else savedRefs[kind] = ref;
        }
        const workflowTriggers = Object.keys(retiring).length ? { ...savedRefs, retiring } : savedRefs;
        const desired = { ...site, updatedAt: old?.updatedAt ?? site.updatedAt,
            ...(Object.keys(workflowTriggers).length || old?.workflowTriggers ? { workflowTriggers } : {}) };
        const row = previous && isDeepStrictEqual(desired, old) ? previous
            : await putSiteWithTriggerCleanup({ ...desired, updatedAt: Date.now() }, previous, superseded, context);
        if (old?.workflowTriggers && Object.keys(superseded).length) {
            const surviving = { ...old.workflowTriggers };
            try {
                await retireSiteTriggers(surviving, context, kind => Boolean(superseded[kind]));
            } catch (error) {
                await cleanUpSiteTriggers(unreferencedTriggers(refs, old.workflowTriggers), context);
                try {
                    await enrollMissingSiteTriggers(old, surviving, context, placementKind, () => prepareDeployWatcher(old, context), useBroker && !old.cloudGscSecret);
                } catch (enrollError) {
                    context.services.logger.warn('SEO site trigger restore failed', {
                        siteId: site.id, code: isPluginError(enrollError) ? enrollError.code : 'unknown',
                    });
                }
                try {
                    await putSiteWithTriggerCleanup({ ...old, workflowTriggers: surviving }, row, {}, context);
                } catch (restoreError) {
                    context.services.logger.warn('SEO site settings restore failed', {
                        siteId: site.id, code: isPluginError(restoreError) ? restoreError.code : 'unknown',
                    });
                }
                throw error;
            }
        }
        const saved = await updateSavedSiteTriggers(row, context, async retained => {
            delete retained.retiring;
            for (const kind of triggerKinds) {
                if (!wantsTrigger(site, kind)) delete retained[kind];
            }
        });
        return { site: saved.value };
    }

    try {
        await enrollMissingSiteTriggers(site, refs, context, placementKind, () => prepareDeployWatcher(site, context), useBroker);
    } catch (error) {
        // Nothing is saved or removed yet: undoing the new enrollments leaves the site as it was.
        await cleanUpSiteTriggers(unreferencedTriggers(refs, old?.workflowTriggers), context);
        throw error;
    }
    return save();
}
