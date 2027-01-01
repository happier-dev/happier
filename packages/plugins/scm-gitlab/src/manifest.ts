import { gitlabRepositoryPublishing } from './repositoryPublishing.js';
import { gitlabRepositoryClone } from './repositoryClone.js';
import { GITLAB_HOSTING_OPERATION_ACTIONS_V1 } from './hostingActions.js';
import { GITLAB_HOSTING_OPERATION_ACTION_IDS_V1 } from './hostingActionIds.js';
import { GITLAB_RESOLVE_REF_ACTION_ID } from './actions/resolveRefActionIds.js';
import { gitlabPortableAuthentication } from './auth/connectedAccountRuntime.js';
import { GITLAB_ACCOUNT_ACTIONS, readGitlabActionDeclaration } from './accountActions.js';
import { definePlugin } from '@happier-dev/plugin-sdk';
import { CONNECTED_ACCOUNT_DIRECT_EXPORT_CONTRACT_V1 } from '@happier-dev/plugin-sdk/connected-accounts';

import {
  TRIAGE_SOURCES_CONTRIBUTION_POINT_ID_V1,
  TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1,
} from '@happier-dev/triage-protocol/v1';

import { gitlabHostingProviderAdapter } from './adapter.js';
import { GITLAB_SCM_HOSTING_PROVIDER_LOCAL_ID } from './hostingIdentity.js';
import { gitlabRestPullRequestAdapter } from './pullRequests/index.js';



import {
  GITLAB_ORIGIN_CONFIGURATION_FIELD,
  GITLAB_PERSONAL_ACCESS_TOKEN_MODE_ID,
  GITLAB_SELF_HOSTED_PERSONAL_ACCESS_TOKEN_MODE_ID,
  GITLAB_TOKEN_CREDENTIAL_KEY,
  gitlabConnectedAccountRuntime,
} from './auth/connectedAccountRuntime.js';
import { GITLAB_CONNECTED_ACCOUNT_ID, GITLAB_CONNECTED_ACCOUNT_PURPOSE, GITLAB_ACCOUNT_NETWORK_HOST_ACCESS_ID, GITLAB_CLOUD_NETWORK_HOST_ACCESS_ID, GITLAB_TRIAGE_ACTION_IDS, GITLAB_REVIEW_WORKSPACE_EXECUTION, GITLAB_TRIAGE_CONTRIBUTION_DECLARATION, GITLAB_TRIAGE_CONTRIBUTION_LOCAL_ID, GITLAB_TRIAGE_DETAIL_ARTIFACT_ID, GITLAB_TRIAGE_DETAIL_RENDERER_ID, GITLAB_PLUGIN_ID, GITLAB_TRIAGE_SETTINGS_ARTIFACT_ID, GITLAB_TRIAGE_SETTINGS_GROUP_ID, GITLAB_TRIAGE_SETTINGS_PAGE_ID, GITLAB_TRIAGE_SETTINGS_RENDERER_ID } from './triage/contribution.js';
import { GITLAB_PUBLIC_ORIGIN } from './triage/origin.js';
import { GITLAB_EVENT_ACTION_IDS, GITLAB_EVENT_LOCAL_IDS } from './eventActionIds.js';
import { readGitlabWebhookVersion, receiveGitlabWebhook, setupGitlabRepositoryEvent } from './eventActions.js';
import { GITLAB_EVENT_CATALOG, GITLAB_WEBHOOK_CONTRIBUTION_ID, GitlabEventSetupInputSchema, GitlabEventSourceConfigSchema,
  GitlabWebhookVersionReadInputSchema, GitlabWebhookVersionReadResultSchema } from './events.js';
import { PluginEventAutomationHistoryGapResetActionInputV1Schema, PluginEventAutomationHistoryGapResetActionInputV1JsonSchema, PluginEventAutomationHistoryGapResetActionResultV1JsonSchema, createPluginEventAutomationSetupResultV1JsonSchema } from '@happier-dev/plugin-sdk/events';
import { PluginWebhookActionInputSchema, PluginWebhookActionResultSchema } from '@happier-dev/plugin-sdk/webhooks';


import { prepareGitlabReviewWorkspaceAction, verifyGitlabReviewWorkspaceAction } from './triage/operations.js';






export const GITLAB_PLUGIN = definePlugin({
  id: GITLAB_PLUGIN_ID,
  version: '0.0.0',
  displayName: 'GitLab',
  description: { key: 'plugin.scmGitlab.description', fallback: 'Detects GitLab remotes and provides GitLab repository operations.' },
  brand: { iconResourceId: 'brand-icon', monochrome: true },
  resources: {
    'brand-icon': { kind: 'asset', path: 'assets/brand.png', contentType: 'image/png' },
    "i18n-en": { kind: 'asset', path: "assets/i18n/en.json", contentType: 'application/json' },
    "i18n-ru": { kind: 'asset', path: "assets/i18n/ru.json", contentType: 'application/json' },
    "i18n-pl": { kind: 'asset', path: "assets/i18n/pl.json", contentType: 'application/json' },
    "i18n-es": { kind: 'asset', path: "assets/i18n/es.json", contentType: 'application/json' },
    "i18n-fr": { kind: 'asset', path: "assets/i18n/fr.json", contentType: 'application/json' },
    "i18n-it": { kind: 'asset', path: "assets/i18n/it.json", contentType: 'application/json' },
    "i18n-pt": { kind: 'asset', path: "assets/i18n/pt.json", contentType: 'application/json' },
    "i18n-de": { kind: 'asset', path: "assets/i18n/de.json", contentType: 'application/json' },
    "i18n-ca": { kind: 'asset', path: "assets/i18n/ca.json", contentType: 'application/json' },
    "i18n-zh-hans": { kind: 'asset', path: "assets/i18n/zh-Hans.json", contentType: 'application/json' },
    "i18n-zh-hant": { kind: 'asset', path: "assets/i18n/zh-Hant.json", contentType: 'application/json' },
    "i18n-ja": { kind: 'asset', path: "assets/i18n/ja.json", contentType: 'application/json' },
  },
  entrypoints: { daemon: './.happier-plugin-build/daemon.js' },
  hostAccess: {
    required: [{
      id: GITLAB_CLOUD_NETWORK_HOST_ACCESS_ID,
      capability: 'network',
      reason: 'Access the public GitLab.com API.',
      scope: {
        targets: [{ kind: 'fixedOrigin', origin: GITLAB_PUBLIC_ORIGIN }],
        // Exactly the verbs the declared Actions consume, and no others. The
        // host revalidates the origin AND the method at dispatch and refuses an
        // ungranted verb before it reaches GitLab, so a write missing from this
        // list fails at the host authority boundary where no unit test can see
        // it. `PUT` is the merge and the state transition; `POST` is the
        // GraphQL draft transition. A verb with no declaring Action is not
        // granted for symmetry.
        methods: ['GET', 'POST', 'PUT'],
      },
    }, {
      id: GITLAB_ACCOUNT_NETWORK_HOST_ACCESS_ID,
      capability: 'network',
      reason: 'Access the exact self-managed GitLab deployment configured on the selected'
        + ' Connected Account, including deployments on a private network.',
      scope: {
        targets: [{ kind: 'connectedAccountOrigin', service: GITLAB_CONNECTED_ACCOUNT_ID }],
        methods: ['GET', 'POST', 'PUT'],
        privateNetwork: true,
      },
    }, {
      id: GITLAB_CONNECTED_ACCOUNT_PURPOSE,
      capability: 'connectedAccounts',
      reason: 'Materialize only the exact configured GitLab Connected Account for GitLab API requests.',
      scope: {
        serviceRefs: [GITLAB_CONNECTED_ACCOUNT_ID],
        // `select` lets the host offer these accounts in an Action form. Reads
        // still materialize only the exact account a configured instance names.
        operations: ['select', 'use'],
        materializationKinds: ['httpHeaders'],
      },
    }],
    optional: [],
  },
  scmHostingProviders: {
    [GITLAB_SCM_HOSTING_PROVIDER_LOCAL_ID]: {
      declaration: {
        title: 'GitLab',
        description: { key: 'plugin.scmGitlab.hosting', fallback: 'GitLab.com and self-managed GitLab repositories.' },
        kind: 'gitlab',
        authService: GITLAB_CONNECTED_ACCOUNT_ID,
        operationActions: GITLAB_HOSTING_OPERATION_ACTION_IDS_V1,
        resolveRefAction: GITLAB_RESOLVE_REF_ACTION_ID,
        capabilities: ['detect', 'clone', 'fetch', 'push', 'pullRequest'],
      },
      runtime: {
        adapter: {
          routing: gitlabHostingProviderAdapter,
          pullRequests: gitlabRestPullRequestAdapter,
          repositoryPublishing: gitlabRepositoryPublishing,
          repositoryClone: gitlabRepositoryClone,
        },
      },
    },
  },
  connectedAccountDescriptors: {
    [GITLAB_CONNECTED_ACCOUNT_ID]: {
      declaration: {
        title: { key: 'plugins.scmGitlab.text.gitlabAccount', fallback: 'GitLab account' },
        ui: { shortName: 'GitLab' },
        description: { key: 'plugins.scmGitlab.text.gitlabDeploymentAndPersonalAccessTokenUsed', fallback: 'GitLab deployment and personal access token used to read merge requests and issues.' },
        authentication: {
          account: { artifactId: 'gitlab-account-runtime', exportName: 'activate' },
          defaultModeId: GITLAB_PERSONAL_ACCESS_TOKEN_MODE_ID,
          modes: [{
            id: GITLAB_PERSONAL_ACCESS_TOKEN_MODE_ID,
            kind: 'manual',
            setup: {
              url: 'https://gitlab.com/-/user_settings/personal_access_tokens',
              checklist: [{ key: 'plugins.scmGitlab.text.createALegacyPersonalAccessTokenIn', fallback: 'Create a legacy personal access token in your [GitLab.com profile settings].' }, { key: 'plugins.scmGitlab.text.selectReadApiForReadsOrApi', fallback: 'Select read_api for reads or api for mutations, and choose an expiration.' }, { key: 'bundledPlugins.shared.copyTheGeneratedTokenAndPasteIt', fallback: 'Copy the generated token and paste it here.' }],
              createKeyTitle: { key: 'plugins.scmGitlab.text.openGitlabComAccessTokens', fallback: 'Open GitLab.com access tokens' },
            },
            credentialOrigin: 'authentication',
            directExport: { contractVersion: CONNECTED_ACCOUNT_DIRECT_EXPORT_CONTRACT_V1 },
            title: { key: 'plugins.scmGitlab.text.gitlabComPersonalAccessToken', fallback: 'GitLab.com personal access token' },
            outcomeReconciliation: 'none',
            fields: [{
              id: GITLAB_TOKEN_CREDENTIAL_KEY,
              title: { key: 'bundledPlugins.shared.personalAccessToken', fallback: 'Personal access token' },
              description: { key: 'plugins.scmGitlab.text.aGitlabPersonalAccessTokenReadingNeeds', fallback: 'A GitLab personal access token. Reading needs read_api; mutations need api.' },
              schema: { type: 'string', minLength: 1 },
              secret: true,
            }],
            configuration: {
              scope: 'account',
              // Changing the deployment is not an update of the same connection:
              // it retires the old configured instance and starts a fresh scan.
              changeBehavior: 'reconnect',
              fields: [{
                id: GITLAB_ORIGIN_CONFIGURATION_FIELD,
                title: { key: 'plugins.scmGitlab.text.gitlabDeployment', fallback: 'GitLab deployment' },
                description: { key: 'plugins.scmGitlab.text.connectToGitlabCom', fallback: 'Connect to GitLab.com.' },
                semantic: 'connectedAccountFixedOrigin',
                schema: { type: 'string', enum: [GITLAB_PUBLIC_ORIGIN] },
                originByValue: { [GITLAB_PUBLIC_ORIGIN]: GITLAB_PUBLIC_ORIGIN },
                secret: false,
                required: true,
              }],
            },
          }, {
            id: GITLAB_SELF_HOSTED_PERSONAL_ACCESS_TOKEN_MODE_ID,
            kind: 'manual',
            setup: {
              url: 'https://docs.gitlab.com/user/profile/personal_access_tokens/',
              checklist: [{ key: 'plugins.scmGitlab.text.onYourOwnGitlabDeploymentOpenYour', fallback: 'On your own GitLab deployment, open your profile settings and create a personal access token.' }, { key: 'plugins.scmGitlab.text.selectReadApiForReadsOrApi', fallback: 'Select read_api for reads or api for mutations, and choose an expiration.' }, { key: 'plugins.scmGitlab.text.pasteTheTokenHereAndEnterThe', fallback: 'Paste the token here and enter the URL of that same deployment, including any path prefix.' }],
              createKeyTitle: { key: 'plugins.scmGitlab.text.readGitlabAccessTokenInstructions', fallback: 'Read GitLab access token instructions' },
            },
            credentialOrigin: 'authentication',
            directExport: { contractVersion: CONNECTED_ACCOUNT_DIRECT_EXPORT_CONTRACT_V1 },
            title: { key: 'plugins.scmGitlab.text.selfManagedGitlabPersonalAccessToken', fallback: 'Self-managed GitLab personal access token' },
            outcomeReconciliation: 'none',
            fields: [{
              id: GITLAB_TOKEN_CREDENTIAL_KEY,
              title: { key: 'bundledPlugins.shared.personalAccessToken', fallback: 'Personal access token' },
              description: { key: 'plugins.scmGitlab.text.aGitlabPersonalAccessTokenReadingNeeds', fallback: 'A GitLab personal access token. Reading needs read_api; mutations need api.' },
              schema: { type: 'string', minLength: 1 },
              secret: true,
            }],
            configuration: {
              scope: 'account',
              changeBehavior: 'reconnect',
              fields: [{
                id: GITLAB_ORIGIN_CONFIGURATION_FIELD,
                title: { key: 'plugins.scmGitlab.text.selfManagedGitlabUrl', fallback: 'Self-managed GitLab URL' },
                description: { key: 'plugins.scmGitlab.text.theExactHttpsBaseUrlOfYour', fallback: 'The exact HTTPS base URL of your GitLab deployment, including any path prefix.' },
                semantic: 'connectedAccountBase',
                schema: { type: 'string', minLength: 1 },
                secret: false,
                required: true,
              }],
            },
          }],
        },
      },
      runtime: gitlabConnectedAccountRuntime,
      accountRuntime: gitlabPortableAuthentication,
    },
  },
  actions: {
    ...GITLAB_HOSTING_OPERATION_ACTIONS_V1,
    ...GITLAB_ACCOUNT_ACTIONS,
    [GITLAB_EVENT_ACTION_IDS.setup]: {
      title: { key: 'plugins.scmGitlab.text.setUpGitlabRepositoryEventSource', fallback: 'Set up GitLab repository Event source' },
      description: 'Verifies the selected repository and exact GitLab Connected Account.',
      surfaces: ['plugin', 'ui', 'agent', 'mcp', 'cli'], dangerLevel: 'safe',
      inputSchema: GitlabEventSetupInputSchema.jsonSchema,
      resultSchema: createPluginEventAutomationSetupResultV1JsonSchema(1, GitlabEventSourceConfigSchema.jsonSchema),
      inputHints: { fields: [
        { path: 'credentialRef', title: { key: 'plugins.scmGitlab.text.gitlabAccount', fallback: 'GitLab account' }, widget: 'select', required: true,
          requireExplicitSelection: true, connectedAccountOptions: true },
        { path: 'baseUrl', title: 'GitLab URL', widget: 'url', required: true },
        { path: 'repository', title: { key: 'bundledPlugins.shared.repository', fallback: 'Repository' }, widget: 'text', required: true },
      ] },
      hostAccess: [GITLAB_CLOUD_NETWORK_HOST_ACCESS_ID, GITLAB_ACCOUNT_NETWORK_HOST_ACCESS_ID, GITLAB_CONNECTED_ACCOUNT_PURPOSE],
      connectedAccountPurposeBindings: [{ path: 'credentialRef', purpose: GITLAB_CONNECTED_ACCOUNT_PURPOSE }],
      run: setupGitlabRepositoryEvent,
    },
    'gitlab/reset-repository-event-history-gap': {
      title: 'Check GitLab repository Event baseline',
      description: 'Durable webhook sources have no checkpointed history gap to replace or replay.',
      surfaces: ['plugin'], dangerLevel: 'safe',
      inputSchema: PluginEventAutomationHistoryGapResetActionInputV1JsonSchema,
      resultSchema: PluginEventAutomationHistoryGapResetActionResultV1JsonSchema,
      run: async (input, context) => {
        context.signal.throwIfAborted();
        PluginEventAutomationHistoryGapResetActionInputV1Schema.parse(input);
        // Only durablePush is supported: webhook delivery recovery belongs to the host.
        return { kind: 'noHistoryGap' as const };
      },
    },
    [GITLAB_EVENT_ACTION_IDS.webhookVersionRead]: {
      title: 'Read GitLab webhook merge request version',
      surfaces: ['plugin'], dangerLevel: 'safe', readOnly: true, returnsContent: 'none',
      inputSchema: GitlabWebhookVersionReadInputSchema.jsonSchema,
      resultSchema: GitlabWebhookVersionReadResultSchema.jsonSchema,
      connectedAccountPurposeBindings: [{ path: 'credentialRef', purpose: GITLAB_CONNECTED_ACCOUNT_PURPOSE }],
      hostAccess: [GITLAB_CLOUD_NETWORK_HOST_ACCESS_ID, GITLAB_ACCOUNT_NETWORK_HOST_ACCESS_ID, GITLAB_CONNECTED_ACCOUNT_PURPOSE],
      run: readGitlabWebhookVersion,
    },
    [GITLAB_EVENT_ACTION_IDS.webhook]: {
      title: 'Receive GitLab webhook', description: 'Processes one authenticated GitLab webhook delivery.',
      surfaces: ['plugin'], dangerLevel: 'safe',
      inputSchema: PluginWebhookActionInputSchema.jsonSchema, resultSchema: PluginWebhookActionResultSchema.jsonSchema,
      run: receiveGitlabWebhook,
    },
    [GITLAB_TRIAGE_ACTION_IDS.prepareReviewWorkspace]: {
      ...readGitlabActionDeclaration(GITLAB_TRIAGE_ACTION_IDS.prepareReviewWorkspace),
      execution: GITLAB_REVIEW_WORKSPACE_EXECUTION,
      run: prepareGitlabReviewWorkspaceAction,
    },
    [GITLAB_TRIAGE_ACTION_IDS.verifyReviewWorkspace]: {
      ...readGitlabActionDeclaration(GITLAB_TRIAGE_ACTION_IDS.verifyReviewWorkspace),
      execution: GITLAB_REVIEW_WORKSPACE_EXECUTION,
      run: verifyGitlabReviewWorkspaceAction,
    }
  },
  events: Object.fromEntries(GITLAB_EVENT_CATALOG.map(event => [event.localId, { declaration: {
    kind: 'event', title: event.title, description: event.description, payloadSchema: event.payloadSchema,
    automation: { v: 1, eligible: true, source: {
      sourceContractVersion: 1, supportedObservationTransports: ['durablePush'],
      sourceConfigSchema: GitlabEventSourceConfigSchema.jsonSchema,
      ...(event.localId === GITLAB_EVENT_LOCAL_IDS.pullRequestLifecycle ? { scmPullRequestReviewSetup: {
        providerKind: 'gitlab',
        repositoryPath: 'repository.nameWithOwner',
        repositoryIdPath: 'repository.repositoryId',
        credentialPath: 'credentialRef',
        deployment: { kind: 'sourceConfig', path: 'repository.baseUrl' },
      } as const } : {}),
      setupActionRef: { pluginId: GITLAB_PLUGIN_ID, localId: GITLAB_EVENT_ACTION_IDS.setup },
      ...('strangersCanWrite' in event ? { strangersCanWrite: event.strangersCanWrite } : {}),
      historyGapResetActionRef: { pluginId: GITLAB_PLUGIN_ID, localId: 'gitlab/reset-repository-event-history-gap' },
      webhookContributionRef: { pluginId: GITLAB_PLUGIN_ID, localId: GITLAB_WEBHOOK_CONTRIBUTION_ID },
      connectedAccountPurposeBindings: [{ path: 'credentialRef', purpose: GITLAB_CONNECTED_ACCOUNT_PURPOSE }],
    } },
  } }])),
  webhooks: {
    [GITLAB_WEBHOOK_CONTRIBUTION_ID]: {
      title: 'GitLab webhook delivery', description: 'Receives authenticated GitLab webhook deliveries.',
      verifier: { kind: 'gitlab_token_v1', routing: 'accountEndpoint' },
      handlerAction: { localId: GITLAB_EVENT_ACTION_IDS.webhook },
    },
  },
  ui: {
      renderers: [{
        id: GITLAB_TRIAGE_DETAIL_RENDERER_ID,
        kind: 'reactNative',
        artifact: GITLAB_TRIAGE_DETAIL_ARTIFACT_ID,
        // The detail body reads through this plugin's own Actions, so a mount
        // without them would render an empty shell rather than a useful surface.
        requiredHostMethods: ['executeAction'],
      }, {
        id: GITLAB_TRIAGE_SETTINGS_RENDERER_ID,
        kind: 'reactNative',
        artifact: GITLAB_TRIAGE_SETTINGS_ARTIFACT_ID,
        // The page's whole purpose is two Action invocations — this source's own
        // discovery read and the target-owned administration write.
        requiredHostMethods: ['executeAction', 'openConnectedAccounts'],
      }],
      settingsGroups: [{
        id: GITLAB_TRIAGE_SETTINGS_GROUP_ID,
        title: { key: 'plugins.gitlab.settings.group', fallback: 'GitLab' },
        icon: 'settings',
        defaultRank: 40,
      }],
      settingsPages: [{
        id: GITLAB_TRIAGE_SETTINGS_PAGE_ID,
        group: { kind: 'plugin', localId: GITLAB_TRIAGE_SETTINGS_GROUP_ID },
        title: { key: 'plugins.gitlab.settings.sources', fallback: 'PRs & Issues' },
        subtitle: {
          key: 'plugins.gitlab.settings.sources.subtitle',
          fallback: 'Choose which GitLab accounts and projects appear in PRs & Issues.',
        },
        keywords: ['gitlab', 'merge requests', 'issues', 'triage'],
        icon: 'settings',
        defaultRank: 10,
        renderer: GITLAB_TRIAGE_SETTINGS_RENDERER_ID,
      }],
      translations: [
        { locale: "en", resourceId: "i18n-en" },
        { locale: "ru", resourceId: "i18n-ru" },
        { locale: "pl", resourceId: "i18n-pl" },
        { locale: "es", resourceId: "i18n-es" },
        { locale: "fr", resourceId: "i18n-fr" },
        { locale: "it", resourceId: "i18n-it" },
        { locale: "pt", resourceId: "i18n-pt" },
        { locale: "de", resourceId: "i18n-de" },
        { locale: "ca", resourceId: "i18n-ca" },
        { locale: "zh-Hans", resourceId: "i18n-zh-hans" },
        { locale: "zh-Hant", resourceId: "i18n-zh-hant" },
        { locale: "ja", resourceId: "i18n-ja" },
      ],
  },
  contributesTo: {
    [TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1]: {
      [TRIAGE_SOURCES_CONTRIBUTION_POINT_ID_V1]: {
        [GITLAB_TRIAGE_CONTRIBUTION_LOCAL_ID]: GITLAB_TRIAGE_CONTRIBUTION_DECLARATION,
      },
    },
  },
});

export const PLUGIN_MANIFEST = GITLAB_PLUGIN.manifest;
