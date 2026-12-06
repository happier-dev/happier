import { definePlugin, PluginError, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { resolveDatabaseRequesterKindV1 } from '@happier-dev/databases';
import type { DatabaseTargetV1 } from '@happier-dev/plugin-sdk/database';
import { createDatabaseActions } from './actions.js';
import { createManualDatabaseTargets } from './manualTargets.js';
import { createWorktreeDatabaseTargets } from './worktreeTargets.js';
import { createDatabaseConnectionResourceRuntime, DATABASE_CONNECTION_RESOURCE_ID_V1 } from './resources.js';
import { createDatabaseRuntime, type DatabaseOperationAdmission } from './runtime.js';
import { createDatabaseInsightProducers } from './insights/findings.js';
import { createDatabaseWorkbenchPlacements } from './ui/placements.js';
import { openWorkbenchActions } from './ui/surface/openWorkbench.js';
import { DATABASE_FINDING_EVENT_REF, DATABASE_FINDING_SETUP_LOCAL_ID, databaseFindingEvent,
    databaseFindingEventSetupAction } from './insights/events.js';
import { DATABASE_INSIGHT_SOURCES_POINT_REF_V1, DatabaseInsightSourceContributionProtocolV1 } from '@happier-dev/database-protocol/v1';
import { CAPTURED_DATABASE_FINDING_EVENT_REF_V1, CapturedDatabaseFindingV1Schema } from '@happier-dev/database-protocol';
import { emitDatabaseFindingObservation } from './insights/events.js';
import {
    ENVIRONMENT_WORKBENCH_PAGE_VIEW_ID, WORKBENCH_FILE_RENDERER_ID, WORKBENCH_PAGE_ARTIFACT_ID, WORKBENCH_PAGE_RENDERER_ID, WORKBENCH_PAGE_VIEW_ID,
    WORKBENCH_PANEL_ARTIFACT_ID, WORKBENCH_PANEL_RENDERER_ID, WORKBENCH_PANEL_VIEW_ID,
    WORKBENCH_RAIL_ARTIFACT_ID, WORKBENCH_RAIL_RENDERER_ID,
} from './ui/surface/views.js';

const activityRefreshSetting = {
    id: 'activityRefreshIntervalMs',
    title: { key: 'plugins.database.activity.refreshInterval', fallback: 'Activity refresh interval (ms)' },
    description: {
        key: 'plugins.database.activity.refreshIntervalDescription',
        fallback: 'Use 0 to refresh manually. Activity refreshes automatically only while it is open.',
    },
    // Preserve the existing maximum representable timer interval.
    schema: { type: 'integer', minimum: 0, maximum: 2_147_483_647 },
    default: 5_000,
} as const;
const workbenchSettingsTitle = { key: 'plugins.database.settings.title', fallback: 'Database Workbench' };

const translationLocales = ['ca', 'de', 'en', 'es', 'fr', 'it', 'ja', 'pl', 'pt', 'ru', 'zh-Hans', 'zh-Hant'] as const;
const translations = translationLocales.map(locale => ({ locale, resourceId: `i18n-${locale.toLowerCase()}` }));
const sqliteFileView = {
    container: 'detailsTab', instancePolicy: 'singleton',
    renderer: WORKBENCH_FILE_RENDERER_ID, title: workbenchSettingsTitle, icon: 'database',
} as const;
const sqliteFileViews = [
    { ...sqliteFileView, id: 'sqlite-project-file', target: { kind: 'project' } },
    { ...sqliteFileView, id: 'sqlite-session-file', target: { kind: 'session' } },
] satisfies import('@happier-dev/plugin-sdk/ui').PluginUiViewV2Input[];

function manualTargets(context: PluginInvocationContext) {
    return createManualDatabaseTargets({ storage: context.services.storage.daemon, identity: context,
        databaseEngines: context.services.databaseEngines, logger: context.services.logger });
}

const worktreeTargets = createWorktreeDatabaseTargets();
const worktreeRequest = (context: PluginInvocationContext) => ({ identity: context, storage: context.services.storage.daemon,
    requester: resolveDatabaseRequesterKindV1(context), databaseEngines: context.services.databaseEngines,
    worktreeEnvironment: context.services.worktreeEnvironment, signal: context.signal });

function deploymentTargets(context: Pick<PluginInvocationContext['services'], 'deploymentDatabases'>) {
    const service = context.deploymentDatabases;
    if (!service) throw new PluginError({ code: 'deployment_target_role_unavailable' });
    return service;
}

const admitDatabaseOperation: DatabaseOperationAdmission = async ({ input, context, access }) => {
    if (isDeploymentTarget(input.target)) return deploymentTargets(context.services).admit(input, access);
    if (input.target.kind === 'worktree') return worktreeTargets.admit({ input, access, ...worktreeRequest(context) });
    return manualTargets(context).admit({ target: input.target, access, requester: resolveDatabaseRequesterKindV1(context),
        signal: context.signal });
};

const runtime = createDatabaseRuntime({
    async listTargets(input, context) {
        if (input.scope.kind === 'environment') return deploymentTargets(context.services).listTargets(input);
        const discovered = worktreeTargets.list({ input, ...worktreeRequest(context) });
        const manual = manualTargets(context).list({ input, requester: resolveDatabaseRequesterKindV1(context), signal: context.signal });
        // Retain the worktree discovery refusal when both paths fail.
        void manual.catch(() => {});
        const worktree = await discovered;
        return { ...worktree, targets: [...worktree.targets, ...(await manual).targets] };
    },
    resolve({ input, context, access }) {
        if (isDeploymentTarget(input.target)) return deploymentTargets(context.services).resolve(input, access);
        if (input.target.kind === 'worktree') return worktreeTargets.resolve({ input, access, ...worktreeRequest(context) });
        return manualTargets(context).resolve({ input, access, requester: resolveDatabaseRequesterKindV1(context),
            secrets: context.services.secrets, signal: context.signal });
    },
    admit: admitDatabaseOperation,
});

function isDeploymentTarget(target: DatabaseTargetV1): boolean {
    return target.kind === 'managed_deployment' || target.kind === 'deployment_service';
}

export const plugin = definePlugin({
    id: 'happier.database',
    version: '0.0.0',
    displayName: 'Database',
    entrypoints: { daemon: './.happier-plugin-build/daemon.js' },
    activation: { events: [] },
    contributionPoints: {
        [DATABASE_INSIGHT_SOURCES_POINT_REF_V1.pointId]: DatabaseInsightSourceContributionProtocolV1.point(),
    },
    serviceLaunchEnvironments: { 'database-discovery': {
        declaration: { environmentNames: [] }, runtime: worktreeTargets.launch,
    } },
    settings: {
        preferences: {
            title: workbenchSettingsTitle,
            target: { kind: 'plugin' },
            scope: 'account',
            fields: [activityRefreshSetting],
        },
    },
    openableContentViewers: Object.fromEntries(sqliteFileViews.map(({ id }) => [`${id}-viewer`, {
        destination: id,
        contentClasses: ['binary'] as const,
        extensions: ['.sqlite', '.db', '.sqlite3'],
        defaultForExtensions: true as const,
    }])),
    ui: {
        translations,
        settingsGroups: [{ id: 'workbench', title: workbenchSettingsTitle, icon: 'settings' }],
        settingsPages: [{
            id: 'activity',
            group: { kind: 'plugin', localId: 'workbench' },
            title: { key: 'plugins.database.insights.activity', fallback: 'Activity' },
            subtitle: activityRefreshSetting.title,
            keywords: ['activity refresh interval', 'auto-refresh', 'manual refresh'],
            renderer: 'activity-settings-renderer',
        }],
        views: [{
            // Databases on Dev servers, beside the services that use them.
            id: WORKBENCH_PANEL_VIEW_ID, container: 'servicesPanel', target: { kind: 'services' }, renderer: WORKBENCH_PANEL_RENDERER_ID,
            title: { key: 'plugins.database.section.title', fallback: 'Databases' },
        }, {
            // One database's tables, rows, structure and Console, opened from that section.
            id: WORKBENCH_PAGE_VIEW_ID, container: 'appPage', target: { kind: 'app' }, renderer: WORKBENCH_PAGE_RENDERER_ID,
            title: { key: 'plugins.database.page.title', fallback: 'Database' }, icon: 'database',
            description: { key: 'plugins.database.page.description', fallback: 'Browse tables, run SQL and review changes before they’re applied.' },
        }, {
            id: ENVIRONMENT_WORKBENCH_PAGE_VIEW_ID, container: 'appPage', target: { kind: 'deploymentEnvironment' },
            renderer: WORKBENCH_PAGE_RENDERER_ID,
            title: { key: 'plugins.database.page.title', fallback: 'Database' }, icon: 'database',
        }, ...createDatabaseWorkbenchPlacements({
            databaseRenderer: WORKBENCH_RAIL_RENDERER_ID,
            insightsRenderer: WORKBENCH_RAIL_RENDERER_ID,
        }),
        ...sqliteFileViews,
        ],
        renderers: [{
            id: 'activity-settings-renderer',
            kind: 'declarative',
            root: {
                kind: 'field',
                label: activityRefreshSetting.title,
                description: activityRefreshSetting.description,
                control: { kind: 'number', settingId: activityRefreshSetting.id },
            },
        }, {
            id: WORKBENCH_PANEL_RENDERER_ID, kind: 'reactNative', artifact: WORKBENCH_PANEL_ARTIFACT_ID,
            requiredHostMethods: ['executeAction', 'openSurface', 'actionControl'],
        }, {
            id: WORKBENCH_PAGE_RENDERER_ID, kind: 'reactNative', artifact: WORKBENCH_PAGE_ARTIFACT_ID,
            requiredHostMethods: ['executeAction', 'actionControl', 'replacePageLocation', 'setUnsavedChanges', 'deviceState', 'notify'],
        }, {
            id: WORKBENCH_FILE_RENDERER_ID, kind: 'reactNative', artifact: WORKBENCH_PAGE_ARTIFACT_ID,
            requiredHostMethods: ['executeAction', 'readResource', 'watchResource', 'setUnsavedChanges', 'deviceState'],
        }, {
            id: WORKBENCH_RAIL_RENDERER_ID, kind: 'reactNative', artifact: WORKBENCH_RAIL_ARTIFACT_ID,
            requiredHostMethods: ['executeAction', 'readResource', 'watchResource', 'openSurface', 'actionControl', 'setUnsavedChanges', 'deviceState', 'notify'],
        }],
    },
    events: {
        [DATABASE_FINDING_EVENT_REF.localId]: databaseFindingEvent,
        'watch-captured-database-finding': {
            declaration: { kind: 'subscription', target: { kind: 'plugin', event: CAPTURED_DATABASE_FINDING_EVENT_REF_V1, optional: true } },
            handler: async (payload, context) => {
                const unsettled = await emitDatabaseFindingObservation(CapturedDatabaseFindingV1Schema.parse(payload), context);
                if (unsettled) context.services.logger.warn('Database finding observation was not emitted', { code: unsettled.code });
            },
        },
    },
    actions: { ...createDatabaseActions({
        ...runtime,
        ...createDatabaseInsightProducers({ executeResolvedOperation: runtime.executeResolvedOperation, admit: admitDatabaseOperation }),
        connectTarget(input, context) {
            return manualTargets(context).connect({ scope: input.scope, savedSecretId: input.savedSecretRef,
                label: input.label, secrets: context.services.secrets, signal: context.signal });
        },
        async readAccess(input, context) {
            if (isDeploymentTarget(input.target)) {
                const admitted = await deploymentTargets(context.services).admit({ operation: 'describe', target: input.target }, 'read');
                return { setBy: 'environment', serverId: admitted.environment.serverId,
                    environmentId: admitted.environment.environmentId, expectedRevision: admitted.environment.revision, access: admitted.access };
            }
            const admitted = input.target.kind === 'worktree'
                ? await worktreeTargets.readAccess({ input: { operation: 'describe', target: input.target }, access: 'read', ...worktreeRequest(context) })
                : await manualTargets(context).admit({ target: input.target, access: 'read',
                requester: resolveDatabaseRequesterKindV1(context), signal: context.signal });
            return { setBy: 'machine', agentAccess: admitted.agentAccess, access: admitted.access };
        },
        async setAccess(input, context) {
            const agentAccess = input.target.kind === 'worktree'
                ? await worktreeTargets.setAccess({ target: input.target, agentAccess: input.agentAccess, ...worktreeRequest(context) })
                : await manualTargets(context).setAccess({ target: input.target, agentAccess: input.agentAccess, signal: context.signal });
            return { ok: true, agentAccess };
        },
        async attachReadAccess(input, context) {
            const service = deploymentTargets(context.services);
            if (!service.attachReadAccess) throw new PluginError({ code: 'database_read_access_setup_unavailable' });
            return service.attachReadAccess(input);
        },
        async createReadAccess(input, context) {
            const service = deploymentTargets(context.services);
            if (!service.createReadAccess) throw new PluginError({ code: 'database_read_access_setup_unavailable' });
            return service.createReadAccess(input);
        },
        forgetTarget(input, context) {
            return manualTargets(context).forget({ target: input.target, signal: context.signal });
        },
    }), ...openWorkbenchActions, [DATABASE_FINDING_SETUP_LOCAL_ID]: databaseFindingEventSetupAction },
    resources: {
        ...Object.fromEntries(translations.map(({ locale, resourceId }) => [resourceId, {
            kind: 'asset' as const,
            path: `src/i18n/${locale}.json`,
            contentType: 'application/json',
        }])),
        [DATABASE_CONNECTION_RESOURCE_ID_V1]: {
            source: 'dynamic', kind: 'config', contentType: 'application/json', scope: 'surface', execution: { target: 'daemon' },
            runtime: createDatabaseConnectionResourceRuntime({
                resolve(context) {
                    if (context.input.target.kind === 'managed_deployment' || context.input.target.kind === 'deployment_service') {
                        return deploymentTargets(context).resolve(context.input, 'read');
                    }
                    if (context.input.target.kind === 'worktree') return worktreeTargets.resolve({ input: context.input, access: 'read',
                        identity: context, storage: context.daemonStorage, requester: resolveDatabaseRequesterKindV1(context),
                        databaseEngines: context.databaseEngines, worktreeEnvironment: context.worktreeEnvironment, signal: context.signal });
                    return createManualDatabaseTargets({ storage: context.daemonStorage, identity: context, databaseEngines: context.databaseEngines }).resolve({
                        input: context.input, access: 'read', requester: resolveDatabaseRequesterKindV1(context),
                        secrets: context.secrets, signal: context.signal,
                    });
                },
            }),
        },
    },
});

export const PLUGIN_MANIFEST = plugin.manifest;
export const manifest = PLUGIN_MANIFEST;
