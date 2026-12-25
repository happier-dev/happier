import { createLocalCaptureContribution, LOCAL_CAPTURE_DATABASE_ENVIRONMENT_NAMES, LOCAL_CAPTURE_ENVIRONMENT_NAMES } from './contribution.js';
import { definePlugin, isDelegatedActionRequesterV1, PluginError, type JsonValue, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { DATABASE_TELEMETRY_MACHINE_ROLE_CATALOG_V1, projectNativeJsonValueForTransport } from '@happier-dev/plugin-sdk/protocol';
import { databaseAccessRefusalMessageV1, DATABASE_CAPTURE_WORKTREE_QUERIES_RESOURCE_ID_V1, DATABASE_PLUGIN_ID_V1 } from '@happier-dev/plugin-sdk/database';
import { DATABASE_CAPTURE_QUERIES_LIST_ACTION_ID_V1, DATABASE_CAPTURE_QUERY_GET_ACTION_ID_V1,
 isTelemetryCollectorDestructiveActionV1, DATABASE_CAPTURE_RESOURCE_ID_V1, DATABASE_CAPTURE_TRACE_GET_ACTION_ID_V1, TELEMETRY_KEY_FLOW_CHECK_ACTION_ID_V1, TELEMETRY_KEY_FLOW_HEALTH_KIND_V1 } from '@happier-dev/database-protocol';
import { databaseActionLocalIdV1, DATABASE_ACCESS_READ_ACTION_ID_V1, DatabaseAccessReadResultV1Schema } from '@happier-dev/database-protocol';
import { TELEMETRY_REQUESTS_FIELD_ID_V1, TELEMETRY_REQUESTS_LIST_EXTENSION_ID_V1 } from '@happier-dev/database-protocol';
import { CAPTURED_DATABASE_FINDING_EVENT_REF_V1, CapturedDatabaseFindingV1Schema, DATABASE_FINDING_CHECKPOINT_ACTION_REF_V1 } from '@happier-dev/database-protocol';
import { createAnalyticsActions } from './analytics/actions.js';
import { localCaptureBackground } from './background.js';
import { productionFindingEventParts } from './telemetry/productionFindingEvent.js';
import { createDatabaseFindingCheckpointAction } from './telemetry/databaseFindings.js';
import { telemetryExceptionManifestParts, telemetryExceptionSourceContribution } from './exceptions/contribution.js';
import { CAPTURE_LAUNCH_ENVIRONMENT_ID } from './configuration.js';
import { TELEMETRY_ACCOUNT_DEFINITION } from './exceptions/serviceFacts.js';
import { TELEMETRY_OPEN_ISSUES_FIELD } from './exceptions/serviceFactIds.js';
import { configureProjectCapture, createCaptureActions, createCapturePublicActionProducers, type CaptureSourceAdmission, type CaptureSourceInput } from './actions.js';
import { createCaptureResourceRuntime, TELEMETRY_SERVICE_SUMMARY_FIELDS } from './resources.js';
import { captureSourcePartition } from './partition.js';
import { telemetryHealthActions } from './health.js';
import { keyFlowConfigSchema } from './healthSchemas.js';
import { telemetryRegressionActions } from './regression.js';
import { TELEMETRY_REGRESSION_WORKFLOW_ID_V1, TELEMETRY_REGRESSION_WORKFLOW_V1 } from './regressionWorkflow.js';
import { TELEMETRY_WIDGET_RENDERERS, TELEMETRY_WIDGET_VIEWS } from './widgets.js';
import { TELEMETRY_INSIGHTS_COLUMN_RENDERER_ID, TELEMETRY_INSIGHTS_PAGE_ID, TELEMETRY_INSIGHTS_PAGE_RENDERER_ID } from './ui/insights.js';

/** Local sources (the requester's own Machine and worktrees) are admitted for the Account that
 * recorded them: the source must be on this executing Machine, and the requester's Account selects
 * its own partition. Environment telemetry uses host admission for the selected action. */
type CapturePlacement = Pick<PluginInvocationContext, 'requesterAccount' | 'chosenMachine' | 'agentCaller' | 'authority'>;
const workbenchAccessAction = { pluginId: DATABASE_PLUGIN_ID_V1, localId: databaseActionLocalIdV1(DATABASE_ACCESS_READ_ACTION_ID_V1) };

function localCaptureOwner(machineId: string, context: CapturePlacement): string {
 const accountId = context.requesterAccount?.accountId;
 if (!accountId || context.chosenMachine?.machineId !== machineId) throw new PluginError({ code: 'capture_source_unavailable' });
 return accountId;
}

async function admitCaptureSource({ source, databaseTarget, evidence, kind }: CaptureSourceInput,
 context: CapturePlacement, deployments: PluginInvocationContext['services']['deploymentDatabases'],
 actionId: Parameters<CaptureSourceAdmission>[2],
 readWorkbenchAccess: (input: JsonValue) => Promise<unknown>) {
 if (source.kind === 'worktree') {
  const accountId = localCaptureOwner(source.machineId, context);
  const partition = captureSourcePartition(source, accountId);
  if (databaseTarget !== undefined) {
   if (evidence !== undefined || kind !== undefined) throw new PluginError({ code: 'capture_source_unavailable' });
   const { workspace, projectKey } = databaseTarget;
   const machineId = workspace.kind === 'managed' ? workspace.controller.machineId : workspace.machineId;
   if (source.serverId !== workspace.serverId || source.machineId !== machineId
    || source.workspaceId !== workspace.workspaceId || source.projectId !== projectKey) {
    throw new PluginError({ code: 'capture_source_unavailable' });
   }
   const access = DatabaseAccessReadResultV1Schema.parse(await readWorkbenchAccess(projectNativeJsonValueForTransport({ target: databaseTarget })));
   const { canRead, reason } = access.access;
   if (!canRead) throw new PluginError({ code: reason ?? 'capture_source_unavailable',
    ...(reason ? { message: databaseAccessRefusalMessageV1(reason) } : {}) });
   return { source, partition, databaseMember: databaseTarget };
  }
  const readsDatabaseEvidence = actionId === DATABASE_CAPTURE_QUERIES_LIST_ACTION_ID_V1
   || (actionId === DATABASE_CAPTURE_QUERY_GET_ACTION_ID_V1 && kind !== 'log')
   || (actionId === DATABASE_CAPTURE_TRACE_GET_ACTION_ID_V1 && evidence !== 'application');
  if (readsDatabaseEvidence && isDelegatedActionRequesterV1(context)) {
   throw new PluginError({ code: 'database_target_required',
    message: 'Name the database these queries belong to in "databaseTarget". An Agent or a script reads them with that database’s own access.' });
  }
  return { source, partition };
 }
 if (databaseTarget !== undefined) throw new PluginError({ code: 'capture_source_unavailable' });
 const environment = { serverId: source.serverId, environmentId: source.environmentId };
 const partition = captureSourcePartition(source, undefined);
 if (isTelemetryCollectorDestructiveActionV1(actionId)) {
  if (!deployments?.admitTelemetryClear) throw new PluginError({ code: 'deployment_target_role_unavailable' });
  await deployments.admitTelemetryClear(environment);
  return { source, partition };
 }
 if (!deployments?.admitTelemetryRead) throw new PluginError({ code: 'deployment_target_role_unavailable' });
 const { collectorMachineId, assignmentStamped, capabilities, readProductAnalytics, readFindingWorkflowSubject } = await deployments.admitTelemetryRead(environment);
 return { source, partition, collectorMachineId, capabilities, readProductAnalytics, readFindingWorkflowSubject,
  ...(assignmentStamped === undefined ? {} : { assignmentStamped }) };
}

const admitActionCaptureSource: CaptureSourceAdmission = (input, context, actionId) =>
 admitCaptureSource(input, context, context.services.deploymentDatabases, actionId,
  value => context.services.actions.execute(workbenchAccessAction, value, { signal: context.signal }));

const capture = createCapturePublicActionProducers({
 acquireRuntime: localCaptureBackground.acquireRuntime,
 readWorktreeLaunchStatus: localCaptureBackground.readWorktreeLaunchStatus,
 admitSource: admitActionCaptureSource,
 analyticsStore: localCaptureBackground.analyticsStore,
 async configureCapture({ project, enabled }, context) {
  const ownerAccountId = localCaptureOwner(project.machineId, context);
  return { ok: true as const, ...await configureProjectCapture({ project, enabled }, context.services.storage.account,
   scope => localCaptureBackground.stopProjectCapture(scope, ownerAccountId)) };
 },
});

const translationLocales = ['en', 'ru', 'pl', 'es', 'fr', 'it', 'pt', 'ca', 'zh-Hans', 'zh-Hant', 'ja', 'de'] as const;
const translations = translationLocales.map(locale => ({ locale, resourceId: `i18n-${locale.toLowerCase()}` }));

const EXCEPTION_DETAIL_RENDERER_ID = 'exception-detail';
const EXCEPTION_DETAIL_FALLBACK_RENDERER_ID = 'exception-detail-fallback';

const captureView = {
 source: 'dynamic', kind: 'config', contentType: 'application/json', scope: 'surface', execution: { target: 'daemon' },
} as const;

const captureSelection: Parameters<typeof createCaptureResourceRuntime>[0] = {
   subscribe: localCaptureBackground.subscribe,
   async acquireSelection(input, context, actionId, readAction) {
    const scope = await admitCaptureSource(input, context, context.deploymentDatabases, actionId,
     value => readAction(workbenchAccessAction, value));
    const database = context.daemonStorage?.database;
    if (!database) throw new PluginError({ code: 'plugin_service_unavailable' });
    const lease = await localCaptureBackground.acquireRuntime({ signal: context.signal, services: { storage: { daemon: { ...context.daemonStorage, database } } } });
    return { ...scope, ...lease, analytics: localCaptureBackground.analyticsStore({ signal: context.signal,
     services: { storage: { daemon: { database } } } }) };
   },
};

export const DATABASE_CAPTURE_PLUGIN = definePlugin({
 ...TELEMETRY_ACCOUNT_DEFINITION,
 description: { key: 'plugin.telemetry.description', fallback: 'Machine-local database observations and application telemetry.' },
 brand: { iconResourceId: 'brand-icon', monochrome: true },
 entrypoints: { daemon: './.happier-plugin-build/daemon.js' },
 machineRoles: {
  local: { title: { key: 'plugins.telemetry.text.localDatabaseCapture', fallback: 'Local database capture' }, description: { key: 'plugins.telemetry.text.recordDatabaseObservationsAndApplicationTelemetryFor', fallback: 'Record database observations and application telemetry for local Workspaces.' }, partOf: 'workspaces', backgroundServices: ['local-capture'] },
  telemetry: { title: { key: 'plugins.telemetry.text.telemetry', fallback: 'Telemetry' }, description: { key: 'plugins.telemetry.text.collectTelemetryFromDeployedApplications', fallback: 'Collect telemetry from deployed applications.' }, defaultActive: DATABASE_TELEMETRY_MACHINE_ROLE_CATALOG_V1[0].defaultActive, backgroundServices: ['telemetry-collector'] },
 },
 daemonDatabases: { capture: localCaptureBackground.databaseDefinition, analytics: localCaptureBackground.analyticsDatabaseDefinition },
 inputTypes: telemetryExceptionManifestParts.inputTypes,
 resources: { ...TELEMETRY_ACCOUNT_DEFINITION.resources, ...telemetryExceptionManifestParts.resources,
  ...Object.fromEntries(translations.map(({ locale, resourceId }) => [resourceId, {
   kind: 'asset' as const, path: `src/i18n/${locale}.json`, contentType: 'application/json',
  }])),
  'brand-icon': { kind: 'asset', path: 'src/brand.png', contentType: 'image/png' },
  [DATABASE_CAPTURE_RESOURCE_ID_V1]: { ...captureView, runtime: createCaptureResourceRuntime(captureSelection) },
  // Only the Worktree demand needs the requester's capture preference.
  [DATABASE_CAPTURE_WORKTREE_QUERIES_RESOURCE_ID_V1]: { ...captureView, hostAccess: ['account-storage'],
   runtime: createCaptureResourceRuntime({ ...captureSelection, worktreeSetup: true }) },
 },
 actions: { ...TELEMETRY_ACCOUNT_DEFINITION.actions, ...createCaptureActions(capture), ...createAnalyticsActions(admitActionCaptureSource), ...telemetryHealthActions, ...telemetryRegressionActions, ...telemetryExceptionManifestParts.actions, ...productionFindingEventParts.actions,
  [DATABASE_FINDING_CHECKPOINT_ACTION_REF_V1.localId]: createDatabaseFindingCheckpointAction(localCaptureBackground.acquireRuntime),
 },
 accountCollections: telemetryExceptionManifestParts.accountCollections,
 notifications: telemetryExceptionManifestParts.notifications,
 events: { ...telemetryExceptionManifestParts.events, ...productionFindingEventParts.events,
  [CAPTURED_DATABASE_FINDING_EVENT_REF_V1.localId]: { declaration: { kind: 'event', title: { key: 'plugins.telemetry.text.databaseFindingCaptured', fallback: 'Database finding captured' },
   payloadSchema: CapturedDatabaseFindingV1Schema.jsonSchema } },
 },
 workflows: { [TELEMETRY_REGRESSION_WORKFLOW_ID_V1]: TELEMETRY_REGRESSION_WORKFLOW_V1 },
 // D30/J2: the native exception detail, mounted by PRs & Issues for the Happier exceptions source.
 // D36: App vitals, Metric and Slowest routes, offered in Add widget → Telemetry and never auto-added.
 ui: { translations, listExtensions: { [TELEMETRY_REQUESTS_LIST_EXTENSION_ID_V1]: {
  entity: 'service', filterFields: [{ id: TELEMETRY_REQUESTS_FIELD_ID_V1, title: { key: 'bundledPlugins.shared.requests', fallback: 'Requests' },
   source: { resource: DATABASE_CAPTURE_RESOURCE_ID_V1 }, value: { kind: 'number', unit: '{request}' },
   column: { title: { key: 'bundledPlugins.shared.requests', fallback: 'Requests' }, qualifier: '24 h', width: 112, align: 'end', priority: 20, defaultHidden: true },
  }, ...Object.entries(TELEMETRY_SERVICE_SUMMARY_FIELDS).map(([id, { title, unit, columnPriority }]) => ({
   id, title, source: { resource: DATABASE_CAPTURE_RESOURCE_ID_V1, fact: id }, value: { kind: 'number' as const, unit },
   // A column the person chooses. Healthy figures stay off the row's own line; a failing check speaks as the row's state.
   column: { width: 112, align: 'end' as const, priority: columnPriority, defaultHidden: true },
  })), TELEMETRY_OPEN_ISSUES_FIELD],
 } }, views: [...TELEMETRY_WIDGET_VIEWS, {
  id: TELEMETRY_INSIGHTS_PAGE_ID,
  container: 'appPage', target: { kind: 'app' },
  title: { key: 'plugins.telemetry.insights.title', fallback: 'Insights' }, icon: 'chart',
  placement: { kind: 'rail' }, renderer: TELEMETRY_INSIGHTS_PAGE_RENDERER_ID,
  column: { renderer: TELEMETRY_INSIGHTS_COLUMN_RENDERER_ID },
 }], renderers: [
  ...TELEMETRY_WIDGET_RENDERERS,
  { id: TELEMETRY_INSIGHTS_PAGE_RENDERER_ID, kind: 'reactNative', artifact: 'telemetry-insights-page-native', requiredHostMethods: ['openSurface'] },
  { id: TELEMETRY_INSIGHTS_COLUMN_RENDERER_ID, kind: 'reactNative', artifact: 'telemetry-insights-column-native', requiredHostMethods: ['openSurface'] },
  // The detail reads occurrences and writes lifecycle through this plugin's own Actions.
  { id: EXCEPTION_DETAIL_RENDERER_ID, kind: 'reactNative', artifact: 'telemetry-exception-detail-native', requiredHostMethods: ['executeAction'] },
  { id: EXCEPTION_DETAIL_FALLBACK_RENDERER_ID, kind: 'declarative', root: { kind: 'text', text: {
   key: 'plugins.telemetry.exceptions.detail.fallback', fallback: 'Exception details are unavailable on this surface.' } } },
 ] },
 contributesTo: telemetryExceptionSourceContribution({ renderer: EXCEPTION_DETAIL_RENDERER_ID, fallbackRenderers: [EXCEPTION_DETAIL_FALLBACK_RENDERER_ID] }),
 healthCheckKinds: { [TELEMETRY_KEY_FLOW_HEALTH_KIND_V1.localId]: { title: { key: 'plugins.telemetry.text.keyFlow', fallback: 'Key flow' }, configSchema: keyFlowConfigSchema.jsonSchema,
  action: databaseActionLocalIdV1(TELEMETRY_KEY_FLOW_CHECK_ACTION_ID_V1) } },
 backgroundServices: [
  { declaration: { id: 'local-capture', title: 'Local database capture', placement: 'daemon', activation: 'continuous' }, runner: localCaptureBackground.run },
  { declaration: { id: 'telemetry-collector', title: 'Production telemetry', placement: 'daemon', activation: 'continuous' },
   async runner(context) {
    const { telemetryCollectorRunner } = await import('./telemetry/runner.js');
    return telemetryCollectorRunner(context);
   },
  },
 ],

 serviceLaunchEnvironments: { [CAPTURE_LAUNCH_ENVIRONMENT_ID]: { declaration: { environmentNames: [...LOCAL_CAPTURE_ENVIRONMENT_NAMES] }, runtime: createLocalCaptureContribution({
  environmentNames: LOCAL_CAPTURE_DATABASE_ENVIRONMENT_NAMES, acquireLocalCapture: localCaptureBackground.acquireLocalCapture,
 }) } },
});
export const PLUGIN_MANIFEST = DATABASE_CAPTURE_PLUGIN.manifest;
export const activate = DATABASE_CAPTURE_PLUGIN.activate;
