import { PluginError, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { isPluginActionApprovalRequestCreated, type PluginAccountActionContext, type PluginActionInputById } from '@happier-dev/plugin-sdk/actions';
import { defineProtocolJsonValue, defineProtocolObject } from '@happier-dev/plugin-sdk/protocol';
import { DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1, DEPLOYMENT_RECEIPT_EVENT_REFS_V1,
    PluginEventAutomationSetupResultV1Schema } from '@happier-dev/plugin-sdk/events';
import { GSC_SERVICE, SEO_PLUGIN_ID } from './seoActionIds.js';
import { cloudCrawlLimits, readSite, requireCloudDailySyncSecret, text, triggerKinds, updateSavedSiteTriggers, wantsTrigger, type Site, type SiteTriggers, type TriggerKind } from './sites.js';
import { crawlAfterDeploy, dailySearchSync } from './workflow.js';
import type { historyLocalInput } from './siteHistoryActions.js';

type AddTrigger = Exclude<PluginActionInputById['workflow.trigger.add'], { observationOnly: unknown }>;

/** A crawl reads no project files. Without a chosen folder it starts from the home folder of the site's own Machine. */
export function triggerProject(site: Site): NonNullable<Site['workspaceTarget']> {
    return site.workspaceTarget ?? { machineId: site.homeMachineId, directory: '~' };
}

const eventRef = DEPLOYMENT_RECEIPT_EVENT_REFS_V1.succeeded;
type TriggerContext = Pick<PluginAccountActionContext, 'signal'> & {
    services: Pick<PluginAccountActionContext['services'], 'actions'>;
};
const deployWatcherResult = defineProtocolObject({
    setup: defineProtocolJsonValue(),
    watcherMaterializationRef: defineProtocolObject({ machineId: text, materializationId: text, pluginId: text }, { policy: 'closed' }),
}, { policy: 'closed' });
type DeployWatcher = ReturnType<typeof deployWatcherResult.parse>;

export async function prepareDeployWatcher(site: Site, context: PluginInvocationContext): Promise<DeployWatcher> {
    const { actions } = context.services;
    const { signal } = context;
    const catalog = await actions.execute('workflow.events.list', { machineId: triggerProject(site).machineId, serverId: site.serverId }, { signal });
    if (isPluginActionApprovalRequestCreated(catalog)) throw new PluginError({ code: 'approval_required' });
    const declaration = catalog.events.find(({ event }) => event.identity.pluginId === eventRef.pluginId && event.identity.localId === eventRef.localId);
    const binding = declaration?.observationBinding;
    if (!binding || !declaration) throw new PluginError({ code: 'seo_deploy_watcher_unavailable' });
    const { result } = await actions.executeWithExecutionOrigin(declaration.setupAction.identity,
        { v: 1, serverId: site.serverId, environmentId: site.environmentId }, { signal, expectedExecutionOrigin: binding.executionOrigin });
    if (isPluginActionApprovalRequestCreated(result)) throw new PluginError({ code: 'approval_required' });
    return { setup: result, watcherMaterializationRef: binding.materializationRef };
}

async function addTrigger(kind: TriggerKind, site: Site, project: NonNullable<Site['workspaceTarget']>,
    context: TriggerContext, cloud: boolean, getDeployWatcher: () => Promise<DeployWatcher>, useBroker: boolean) {
    const { actions } = context.services;
    const { signal } = context;
    let input: AddTrigger;
    if (kind === 'deploy') {
        const { setup, watcherMaterializationRef } = await getDeployWatcher();
        const { sourceInstanceId, sourceContractVersion, sourceConfig, displayLabel } = PluginEventAutomationSetupResultV1Schema.parse(setup);
        const environmentId = site.environmentId!;
        let hosted: Pick<AddTrigger, 'deploymentEnvironment' | 'cloudGrowth'> = {};
        if (cloud) {
            const environment = await actions.execute(DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1,
                { serverId: site.serverId, environmentId }, { signal });
            if (isPluginActionApprovalRequestCreated(environment)) throw new PluginError({ code: 'approval_required' });
            if (!environment.ok) throw new PluginError({ code: environment.error });
            hosted = {
                deploymentEnvironment: { serverId: site.serverId, projectSourceId: environment.environment.projectSourceId, environmentId },
                cloudGrowth: { jobKind: 'seo_crawl', siteId: site.id, baseUrl: site.baseUrl,
                    ...cloudCrawlLimits(site),
                    ...(site.indexNowKey ? { indexNowKey: site.indexNowKey } : {}) },
            };
        }
        input = {
            project, executionTarget: { kind: 'detached_run' },
            display: { name: `Crawl after deploy · ${site.displayName}`, description: null },
            target: { kind: 'inline', definition: crawlAfterDeploy.definition },
            inputs: { siteId: site.id, serverId: site.serverId, environmentId, indexNowEnabled: Boolean(site.indexNowKey) },
            // Turning this on is the person's consent; without it an outside event asks before every crawl.
            actionApproval: 'automatic',
            ...hosted,
            trigger: { kind: 'pluginEvent', enabled: true, eventRef, sourceInstanceId, sourceContractVersion, sourceConfig, displayLabel,
                observationTransport: { kind: 'checkpointedPull', watcherMaterializationRef },
                filter: null, maximumObservationAgeMs: null },
        };
    } else {
        input = {
            project, executionTarget: { kind: 'detached_run' },
            display: { name: `Sync Search Console · ${site.displayName}`, description: null },
            target: { kind: 'inline', definition: dailySearchSync },
            inputs: { siteId: site.id, connectedAccount: {
                service: { pluginId: SEO_PLUGIN_ID, localId: GSC_SERVICE }, accountId: site.gscConnectedAccountId,
            } },
            ...(cloud ? { cloudGrowth: { siteId: site.id, jobKind: 'gsc_sync' as const,
                gscProperty: site.gscProperty!, connectedAccountId: site.gscConnectedAccountId!,
                ...(useBroker ? {} : { secret: requireCloudDailySyncSecret(site) }) } } : {}),
            trigger: { kind: 'schedule', enabled: true, schedule: { kind: 'interval', scheduleExpr: null, timezone: null, everyMs: 86_400_000 } },
        };
    }
    const result = await actions.execute('workflow.trigger.add', input, { signal }).catch((error: unknown) => {
        // If this invocation cannot grant future consent, keep each crawl subject to its own approval.
        if (input.actionApproval !== 'automatic' || !(error instanceof PluginError) || error.code !== 'approval_required') throw error;
        const { actionApproval: _consent, ...asking } = input;
        return actions.execute('workflow.trigger.add', asking, { signal });
    });
    if (isPluginActionApprovalRequestCreated(result)) throw new PluginError({ code: 'approval_required' });
    if (!result.triggerId) throw new PluginError({ code: 'seo_trigger_id_unavailable' });
    return { automationId: result.set.automationId, triggerId: result.triggerId,
        placementKind: cloud ? 'cloud' as const : 'machine' as const };
}

/** A Move prepares the deploy watcher on its Machine before enrolling the trigger on the Account. */
export async function prepareSiteRebind(input: ReturnType<typeof historyLocalInput.parse>, context: PluginInvocationContext) {
    const { value } = await readSite(input.siteId, context, input.expectedMachineId);
    return prepareDeployWatcher(value, context);
}

export async function enrollMovedSiteTriggers(row: Awaited<ReturnType<typeof readSite>>, context: PluginAccountActionContext,
    placementKind: 'cloud' | 'machine', prepare: () => Promise<unknown>, useBroker: boolean) {
    const site = row.value;
    const watcher = wantsTrigger(site, 'deploy') && !site.workflowTriggers?.deploy
        ? deployWatcherResult.parse(await prepare()) : undefined;
    return updateSavedSiteTriggers(row, context, refs => enrollMissingSiteTriggers(site, refs, context, placementKind, async () => {
        if (!watcher) throw new PluginError({ code: 'seo_deploy_watcher_unavailable' });
        return watcher;
    }, useBroker));
}

export async function enrollMissingSiteTriggers(site: Site, refs: SiteTriggers, context: TriggerContext,
    placementKind: 'cloud' | 'machine', getDeployWatcher: () => Promise<DeployWatcher>, useBroker: boolean) {
    const project = triggerProject(site);
    const additions = triggerKinds.filter(kind => wantsTrigger(site, kind) && !refs[kind]);
    const outcomes = await Promise.allSettled(additions.map(async kind => {
        refs[kind] = await addTrigger(kind, site, project, context, placementKind === 'cloud', getDeployWatcher, useBroker);
    }));
    for (const outcome of outcomes) {
        if (outcome.status === 'rejected') throw outcome.reason;
    }
}
