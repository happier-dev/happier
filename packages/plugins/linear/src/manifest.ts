import { LINEAR_ACCOUNT_ACTIONS } from './accountActions.js';
import { definePlugin } from '@happier-dev/plugin-sdk';
import { CONNECTED_ACCOUNT_DIRECT_EXPORT_CONTRACT_V1 } from '@happier-dev/plugin-sdk/connected-accounts';
import { createPluginEventAutomationSetupResultV1JsonSchema } from '@happier-dev/plugin-sdk/events';
import { PluginWebhookActionInputSchema, PluginWebhookActionResultSchema } from '@happier-dev/plugin-sdk/webhooks';
import { TriageSourceEntryLocalRefV1Schema, TriageSourcesContributionProtocolV1, TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1, TRIAGE_SOURCES_CONTRIBUTION_POINT_ID_V1 } from '@happier-dev/triage-protocol/v1';

import { linearConnectedAccountRuntime, linearPortableAccountRuntime } from './account.js';
import { LINEAR_PLUGIN_ID, LINEAR_SOURCE_ID, LINEAR_SORT_COLUMNS, LINEAR_SERVICE_ID, LINEAR_PURPOSE, LINEAR_ORIGIN, LINEAR_ACTIONS, LINEAR_DETAIL_SECTIONS, LINEAR_DETAIL_TITLES, LINEAR_PERSONAL_KEY, LINEAR_TRIAGE_TASK_FIELDS } from './contracts.js';
import { LINEAR_AUTOMATION_EVENT_CATALOG, LINEAR_AUTOMATION_SOURCE_CONTRACT_VERSION,
  LINEAR_AUTOMATION_WEBHOOK_ID, LINEAR_ISSUE_ASSIGNED_TITLE, LinearAutomationAssignmentSetupInputSchema,
  LinearAutomationAssignmentSourceConfigSchema, LinearAutomationSetupInputSchema, LinearAutomationSourceConfigSchema,
  LinearWebhookIssueReadInputSchema, LINEAR_WEBHOOK_ISSUE_JSON_SCHEMA } from './automationEvents.js';
import { setupLinearAutomationSource, readLinearWebhookIssue } from './automationActions.js';
import { receiveLinearAutomationWebhook } from './webhook.js';

const sources = TriageSourcesContributionProtocolV1;

const linearAutomationSetupByEvent = {
  issueAssigned: {
    id: LINEAR_ACTIONS.automationAssignmentSetup,
    inputSchema: LinearAutomationAssignmentSetupInputSchema.jsonSchema,
    sourceConfigSchema: LinearAutomationAssignmentSourceConfigSchema.jsonSchema,
  },
  commentMentioned: {
    id: LINEAR_ACTIONS.automationSetup,
    inputSchema: LinearAutomationSetupInputSchema.jsonSchema,
    sourceConfigSchema: LinearAutomationSourceConfigSchema.jsonSchema,
  },
};

function buildLinearAutomationSetupAction(
  { inputSchema, sourceConfigSchema }: (typeof linearAutomationSetupByEvent)[keyof typeof linearAutomationSetupByEvent],
  title: { key: string; fallback: string },
) {
  return {
    title, description: 'Trigger on an issue assignment or a comment mention in one team.',
    surfaces: ['plugin', 'ui', 'agent', 'mcp', 'cli'], dangerLevel: 'safe', readOnly: true, returnsContent: 'none',
    inputSchema,
    resultSchema: createPluginEventAutomationSetupResultV1JsonSchema(
      LINEAR_AUTOMATION_SOURCE_CONTRACT_VERSION, sourceConfigSchema),
    hostAccess: [LINEAR_PURPOSE, 'linear-graphql'],
    connectedAccountPurposeBindings: [{ path: 'credentialRef', purpose: LINEAR_PURPOSE }],
    run: setupLinearAutomationSource,
  } as const;
}

export const LINEAR_PLUGIN = definePlugin({
  id: LINEAR_PLUGIN_ID, version: '0.0.0', displayName: 'Linear',
  description: { key: 'plugin.linear.description', fallback: 'Live Linear team issues in PRs, Issues & Tasks.' },
  brand: { iconResourceId: 'brand-icon', monochrome: true },
  entrypoints: { daemon: './.happier-plugin-build/daemon.js' },
  activation: { events: [], configuration: { automationEventSources: true } },
  hostAccess: { required: [
    { id: 'linear-graphql', capability: 'network', reason: 'Read and edit Linear issues in the included teams.',
      scope: { targets: [{ kind: 'fixedOrigin', origin: LINEAR_ORIGIN }], methods: ['POST'] } },
    { id: LINEAR_PURPOSE, capability: 'connectedAccounts', reason: 'Use the exact selected Linear account.',
      scope: { serviceRefs: [LINEAR_SERVICE_ID], operations: ['use'], materializationKinds: ['httpHeaders'] } },
  ], optional: [] },
  ui: {
    views: [],
    renderers: [
      { id: 'linear-detail', kind: 'reactNative', artifact: 'linear-detail-native', requiredHostMethods: ['executeAction'] },
      { id: 'linear-detail-fallback', kind: 'declarative', root: { kind: 'text', text: { key: 'plugins.linear.detail.unavailable', fallback: 'Linear issue details are unavailable on this surface.' } } },
      { id: 'linear-sources', kind: 'reactNative', artifact: 'linear-sources-native', requiredHostMethods: ['executeAction', 'openConnectedAccounts'] },
    ],
    settingsGroups: [{ id: 'linear', title: 'Linear', icon: 'settings', defaultRank: 40 }],
    settingsPages: [{ id: 'triage-sources', group: { kind: 'plugin', localId: 'linear' }, title: { key: 'bundledPlugins.shared.prsIssuesTasks', fallback: 'PRs, Issues & Tasks' },
      subtitle: { key: 'plugins.linear.text.chooseWhichLinearTeamsAppearInPrs', fallback: 'Choose which Linear teams appear in PRs, Issues & Tasks.' }, icon: 'settings', renderer: 'linear-sources', defaultRank: 10 }],
    translations: [
      { locale: "en", resourceId: "i18n-en" },
      { locale: "de", resourceId: "i18n-de" },
      { locale: "ru", resourceId: "i18n-ru" },
      { locale: "pl", resourceId: "i18n-pl" },
      { locale: "es", resourceId: "i18n-es" },
      { locale: "fr", resourceId: "i18n-fr" },
      { locale: "it", resourceId: "i18n-it" },
      { locale: "pt", resourceId: "i18n-pt" },
      { locale: "ca", resourceId: "i18n-ca" },
      { locale: "zh-Hans", resourceId: "i18n-zh-hans" },
      { locale: "zh-Hant", resourceId: "i18n-zh-hant" },
      { locale: "ja", resourceId: "i18n-ja" },
    ],
  },
  actions: {
        ...LINEAR_ACCOUNT_ACTIONS,
        [linearAutomationSetupByEvent.commentMentioned.id]: buildLinearAutomationSetupAction(
          linearAutomationSetupByEvent.commentMentioned, { key: 'plugins.linear.text.watchALinearTeam', fallback: 'Watch a Linear team' }),
        [linearAutomationSetupByEvent.issueAssigned.id]: buildLinearAutomationSetupAction(
          linearAutomationSetupByEvent.issueAssigned, LINEAR_ISSUE_ASSIGNED_TITLE),
        [LINEAR_ACTIONS.automationIssueRead]: {
          title: 'Read an issue for a Linear webhook', surfaces: ['plugin'], readOnly: true, returnsContent: 'none', dangerLevel: 'safe',
          inputSchema: LinearWebhookIssueReadInputSchema.jsonSchema,
          resultSchema: LINEAR_WEBHOOK_ISSUE_JSON_SCHEMA,
          hostAccess: [LINEAR_PURPOSE, 'linear-graphql'],
          connectedAccountPurposeBindings: [{ path: 'credentialRef', purpose: LINEAR_PURPOSE }],
          run: readLinearWebhookIssue,
        },
        [LINEAR_ACTIONS.automationWebhook]: {
          title: 'Receive a verified Linear webhook', surfaces: ['plugin'], execution: { target: 'daemon' },
          inputSchema: PluginWebhookActionInputSchema.jsonSchema,
          resultSchema: PluginWebhookActionResultSchema.jsonSchema,
          run: receiveLinearAutomationWebhook,
        },
    },
  webhooks: { [LINEAR_AUTOMATION_WEBHOOK_ID]: {
    title: 'Linear issue and comment delivery', description: 'Receives signed Linear issue and comment changes.',
    verifier: { kind: 'linear_hmac_sha256_v1', routing: 'accountEndpoint' },
    handlerAction: { localId: LINEAR_ACTIONS.automationWebhook },
  } },
  events: Object.fromEntries(LINEAR_AUTOMATION_EVENT_CATALOG.map(event => [event.localId, { declaration: {
    kind: 'event', title: event.title, description: event.description, payloadSchema: event.payloadSchema,
    automation: { v: 1, eligible: true, source: {
      sourceContractVersion: LINEAR_AUTOMATION_SOURCE_CONTRACT_VERSION,
      ...(event.kind === 'issueAssigned' ? { assignment: {
        connectedAccountInputPath: 'credentialRef',
        assignee: { kind: 'setupInput', path: 'assigneeId', viewer: 'providerAccountId' },
      } } : {}),
      supportedObservationTransports: ['durablePush'],
      webhookContributionRef: { pluginId: LINEAR_PLUGIN_ID, localId: LINEAR_AUTOMATION_WEBHOOK_ID },
      sourceConfigSchema: linearAutomationSetupByEvent[event.kind].sourceConfigSchema,
      setupActionRef: { pluginId: LINEAR_PLUGIN_ID, localId: linearAutomationSetupByEvent[event.kind].id },
      connectedAccountPurposeBindings: [{ path: 'credentialRef', purpose: LINEAR_PURPOSE }],
    } },
  } }])),
  subjectKinds: {
    issue: { label: { key: 'plugins.linear.text.linearIssue', fallback: 'Linear issue' }, identitySchema: TriageSourceEntryLocalRefV1Schema.jsonSchema, listAction: LINEAR_ACTIONS.listIssueSubjects },
  },
  connectedAccountDescriptors: {
    [LINEAR_SERVICE_ID]: {
      declaration: {
        title: { key: 'plugins.linear.text.linearAccount', fallback: 'Linear account' }, description: { key: 'plugins.linear.text.personalApiKeyForTheLinearTeams', fallback: 'Personal API key for the Linear teams you can access.' },
        authentication: { account: { artifactId: 'linear-account-runtime', exportName: 'activate' }, defaultModeId: LINEAR_PERSONAL_KEY, modes: [{
          id: LINEAR_PERSONAL_KEY, kind: 'manual', title: { key: 'plugins.linear.text.personalApiKey', fallback: 'Personal API key' }, apiKey: true,
          setup: {
            url: 'https://linear.app',
            checklist: [{ key: 'plugins.linear.text.inLinearOpenSettingsAccountSecurityAccess', fallback: 'In [Linear], open Settings > Account > Security & Access and create a personal API key.' }, { key: 'plugins.linear.text.giveItReadAccessTheTeamsYou', fallback: 'Give it Read access, the teams you need, and the write permissions for the issue and comment actions you want to use.' }, { key: 'bundledPlugins.shared.copyTheKeyAndPasteItHere', fallback: 'Copy the key and paste it here.' }],
            createKeyTitle: { key: 'plugins.linear.text.openLinear', fallback: 'Open Linear' },
          },
          credentialOrigin: 'authentication',
          directExport: { contractVersion: CONNECTED_ACCOUNT_DIRECT_EXPORT_CONTRACT_V1 }, outcomeReconciliation: 'none',
          fields: [{ id: LINEAR_PERSONAL_KEY, title: { key: 'plugins.linear.text.linearPersonalApiKey', fallback: 'Linear personal API key' },
            description: { key: 'plugins.linear.text.aKeyWithReadAccessAndThe', fallback: 'A key with Read access and the issue/comment write permissions you want to use.' },
            schema: { type: 'string', minLength: 1 }, secret: true }],
        }] },
      }, runtime: linearConnectedAccountRuntime, accountRuntime: linearPortableAccountRuntime,
    },
  },
  contributesTo: { [TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1]: { [TRIAGE_SOURCES_CONTRIBUTION_POINT_ID_V1]: {
    [LINEAR_SOURCE_ID]: sources.contribute({
      descriptor: { v: 1, purpose: LINEAR_PURPOSE, sortFields: Array.from(LINEAR_SORT_COLUMNS.keys()), displayName: 'Linear', settingsPageId: 'triage-sources',
        scopeUnit: { singularLabel: 'Team', pluralLabel: 'Teams', pluralLabelKey: 'plugins.linear.kind.teams' },
        kinds: [{ id: 'issue', workflowSubject: 'issue', displayName: 'Issue', displayNameKey: 'plugins.linear.kind.issue', pluralDisplayName: 'Issues', pluralDisplayNameKey: 'plugins.linear.settings.issues', task: true,
          taskCapabilities: { completedScan: true, ...LINEAR_TRIAGE_TASK_FIELDS },
          detailTabs: [
            // Activity is the shared timeline, which owns the panel's one scroller.
            { kind: 'shared', id: 'overview' }, { kind: 'shared', id: 'activity', scrollOwner: 'list' },
            ...LINEAR_DETAIL_SECTIONS.filter((section) => section !== 'overview' && section !== 'comments').map((section) => ({
              kind: 'source' as const, id: section, title: LINEAR_DETAIL_TITLES[section], titleKey: `plugins.linear.detail.${section}`,
            })),
          ],
        }] },
      operations: {
        listCreationPlaces: sources.operations.listCreationPlaces.bind(LINEAR_ACTIONS.listCreationPlaces),
        listInstances: sources.operations.listInstances.bind(LINEAR_ACTIONS.listInstances),
        listScopeUnits: sources.operations.listScopeUnits.bind(LINEAR_ACTIONS.listScopeUnits),
        scan: sources.operations.scan.bind(LINEAR_ACTIONS.scan), get: sources.operations.get.bind(LINEAR_ACTIONS.get),
        create: sources.operations.create.bind(LINEAR_ACTIONS.create), edit: sources.operations.edit.bind(LINEAR_ACTIONS.edit),
        transition: sources.operations.transition.bind(LINEAR_ACTIONS.transition),
      },
      surfaces: { detail: { renderer: 'linear-detail', fallbackRenderers: ['linear-detail-fallback'] } },
    }),
  } } },
  resources: {
    'brand-icon': { kind: 'asset', path: 'assets/brand.png', contentType: 'image/png' },
    "i18n-en": { kind: 'asset', path: "assets/i18n/en.json", contentType: 'application/json' },
    "i18n-de": { kind: 'asset', path: "assets/i18n/de.json", contentType: 'application/json' },
    "i18n-ru": { kind: 'asset', path: "assets/i18n/ru.json", contentType: 'application/json' },
    "i18n-pl": { kind: 'asset', path: "assets/i18n/pl.json", contentType: 'application/json' },
    "i18n-es": { kind: 'asset', path: "assets/i18n/es.json", contentType: 'application/json' },
    "i18n-fr": { kind: 'asset', path: "assets/i18n/fr.json", contentType: 'application/json' },
    "i18n-it": { kind: 'asset', path: "assets/i18n/it.json", contentType: 'application/json' },
    "i18n-pt": { kind: 'asset', path: "assets/i18n/pt.json", contentType: 'application/json' },
    "i18n-ca": { kind: 'asset', path: "assets/i18n/ca.json", contentType: 'application/json' },
    "i18n-zh-hans": { kind: 'asset', path: "assets/i18n/zh-Hans.json", contentType: 'application/json' },
    "i18n-zh-hant": { kind: 'asset', path: "assets/i18n/zh-Hant.json", contentType: 'application/json' },
    "i18n-ja": { kind: 'asset', path: "assets/i18n/ja.json", contentType: 'application/json' },
  },
});
export const PLUGIN_MANIFEST = LINEAR_PLUGIN.manifest;
