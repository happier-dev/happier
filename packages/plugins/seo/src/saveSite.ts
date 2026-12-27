import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { PluginError, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { GROWTH_INDEXNOW_KEY_PATTERN } from '@happier-dev/plugin-sdk/protocol';
import { cloudCrawlLimits, hasSiteTriggerWork, httpUrl, matchesSiteTriggerPlacement, mutateHistory, readHistoryPlacement, readSite,
    retireSiteTriggers, saveSiteInput, siteCollection, SITE_PAGE_LIMIT, type Site, type SiteTriggers, type TriggerKind } from './sites.js';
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
    const cloudGscSecret = input.cloudGscSecret ?? (gscConnectedAccountId === old?.gscConnectedAccountId ? old?.cloudGscSecret : undefined);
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
        ? (await readHistoryPlacement(site.id, context)).placement : null;
    if (placement?.placement.kind === 'moving') throw new PluginError({ code: 'placement_conflict' });
    const placementKind = placement?.placement.kind === 'cloud' ? 'cloud' : 'machine';
    return reconcileSiteSettings(site, previous, context, placementKind, now);
}

async function reconcileSiteSettings(site: Site, previous: Awaited<ReturnType<typeof readSite>> | null,
    context: PluginInvocationContext, placementKind: 'cloud' | 'machine', now: number) {
    const old = previous?.value;
    const project = triggerProject(site);
    const refs: SiteTriggers = { ...old?.workflowTriggers };
    const cloud = placementKind === 'cloud';
    const store = siteCollection(context);
    const save = (value: Site) => store.put({ ...value, ...(Object.keys(refs).length || old?.workflowTriggers ? { workflowTriggers: refs } : {}), updatedAt: now },
        { expectedRevision: previous?.revision ?? 'absent', signal: context.signal });
    let pending = old;
    try {
        await retireSiteTriggers(refs, context, (kind, ref) => !matchesSiteTriggerPlacement(site, kind, ref, placementKind)
            || !isDeepStrictEqual(old && triggerProject(old), project)
            || !isDeepStrictEqual(old && triggerScope(old, kind, cloud), triggerScope(site, kind, cloud)));
        pending = site;
        await enrollMissingSiteTriggers(site, refs, context, placementKind, () => prepareDeployWatcher(site, context));
    } catch (error) {
        // A failed Add has no Site ID to retry. Undo its successful enrollments before returning.
        if (!old) {
            try { await retireSiteTriggers(refs, context); } catch { /* Preserve the original enrollment failure. */ }
        }
        // Preserve refs that still exist so a retry can reconcile them.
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
