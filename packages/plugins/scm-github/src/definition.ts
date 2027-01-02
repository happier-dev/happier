import { GITHUB_HOSTING_OPERATION_ACTIONS_V1 } from './actions/hosting.js';
import { GITHUB_HOSTING_OPERATION_ACTION_IDS_V1 } from './actions/hostingActionIds.js';
import type { DefinedPlugin, DefinedPluginActionContracts } from '@happier-dev/plugin-sdk';
import { GithubRepositorySourceConfigV1Schema, GithubAutomationRepositorySourceConfigV1Schema } from './observations/githubProviderContracts.js';
import type { DefinedContributionPointProtocolMap } from '@happier-dev/plugin-sdk/contributions';
import { GITHUB_TOKEN_CREDENTIAL_KEY, githubAccountCredentialRuntime } from './auth/credentialMaterialization.js';
import { GITHUB_ACCOUNT_TRIAGE_WRITE_ACTIONS_V1, GITHUB_NATIVE_TRIAGE_WRITE_ACTIONS_V1 } from './triage/accountWrites.js';
import { GITHUB_ACCOUNT_READ_ACTIONS, GITHUB_NATIVE_READ_ACTIONS, TRIAGE_READ_HOST_ACCESS, TRIAGE_INSTANCE_ACCOUNT_BINDINGS } from './triage/readActions.js';
import {
  CONVERSATION_PROVIDERS_CONTRIBUTION_POINT_ID_V1,
  ConversationProvidersContributionProtocolV1,
} from '@happier-dev/channels-protocol/v1';
import { GITHUB_CHANNEL_PULL_REQUESTS } from './githubChannelContribution.js';
import {
  TRIAGE_SOURCES_CONTRIBUTION_POINT_ID_V1,
  TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1,
  TriageSourcesContributionProtocolV1,
  TRIAGE_REVIEW_WORKSPACE_OPERATION_V1,
  TriageSourceCredentialInputsV1,
} from '@happier-dev/triage-protocol/v1';
import {
  definePlugin,
  type PluginInvocationContext,
} from '@happier-dev/plugin-sdk';
import type { PluginActionDeclaration, PluginActionDefinition } from '@happier-dev/plugin-sdk/actions';
import { GITHUB_PREVIEW_STATUS_WORKFLOW_ID_V1, GITHUB_PREVIEW_STATUS_WORKFLOW_V1 } from './triage/previewStatusWorkflow.js';
import type { BackgroundServiceContext } from '@happier-dev/plugin-sdk/background-services';
import { connectedAccountActionFormSelectionV1JsonSchema, QualifiedConnectedAccountRefJsonSchema } from '@happier-dev/plugin-sdk/connected-accounts';
import { CONNECTED_ACCOUNT_ACCESS_ONLY_EXPORT_CONTRACT_V1, CONNECTED_ACCOUNT_DIRECT_EXPORT_CONTRACT_V1 } from '@happier-dev/plugin-sdk/connected-accounts';
import {
  createPluginEventAutomationSetupResultV1JsonSchema,
  PluginEventAutomationHistoryGapResetActionInputV1JsonSchema,
  PluginEventAutomationHistoryGapResetActionResultV1JsonSchema,
  type EventContribution,
} from '@happier-dev/plugin-sdk/events';
import type { PluginJsonSchema } from '@happier-dev/plugin-sdk/protocol';
import { GITHUB_APP_WEBHOOK_CONTRIBUTION_V1, PluginWebhookActionInputSchema, PluginWebhookActionResultSchema } from '@happier-dev/plugin-sdk/webhooks';

import { GITHUB_RELEASE_ACTIONS_V1 } from './releases/contribution.js';
import { GITHUB_STAR_ACTIONS_V1 } from './stars/contribution.js';
import { GITHUB_REPOSITORY_DIRECTORY_ACTIONS_V1 } from './repositories/directory.js';
import { GITHUB_LOCAL_ACT_ACTIONS_V1 } from './actions/local/contribution.js';
import { beginGithubAccountRequestOccurrenceV1 } from './observations/githubApiClient.js';
import { GITHUB_SCM_HOSTING_PROVIDER_LOCAL_ID } from './adapter.js';
import { SCM_HOSTING_ACCOUNT_CHOICE_PURPOSE_ID } from '@happier-dev/plugin-sdk/scm/hosting';
import { GITHUB_CI_MOUNTED_ACTION_ID_V1 } from './actions/mounted.js';
import { GITHUB_CI_ACTION_BINDINGS_V1 } from './actions/contribution.js';
import { githubCiBranchCountsResourceV1 } from './actions/branchCounts.js';
import { GITHUB_OVERVIEW_TARGET_ACTIONS_V1 } from './actions/overview.js';
import { GITHUB_OVERVIEW_TARGET_ACTION_ID } from './actions/overviewContracts.js';
import { GITHUB_PROJECT_READINESS_ACTIONS_V1 } from './actions/projectReadiness.js';
import { GITHUB_PROJECT_READINESS_ACTION_ID_V1 } from './actions/actionIds.js';
import { ForgeCiMountedIntentInputV1Schema, ForgeCiMountedIntentResultV1Schema } from '@happier-dev/triage-protocol/ci/v1';
import { githubConnectedAccountRuntime } from './auth/connectedAccountRuntime.js';
import {
  deliverGithubChannelMessage,
  pollGithubChannelObservations,
  resolveGithubChannelEndpoint,
  resolveGithubChannelPrincipal,
  setupGithubChannels,
  testGithubChannelConnection,
} from './githubChannelActions.js';
import {
  resetGithubRepositoryEventHistoryGap,
  setupGithubRepositoryEventSource,
  checkGithubPullRequestChecksNow,
  setupGithubPullRequestChecksSource,
  setupGithubDeploymentReviewEventSource,
} from './githubAutomationEventActions.js';
import { GITHUB_AUTOMATION_EVENT_CATALOG } from './githubAutomationEvents.js';
import type { PluginManifest } from '@happier-dev/plugin-sdk/manifest';
import { GITHUB_DEPLOYMENT_ACTIONS_V1 } from './actions/deploymentReviews.js';
import { GITHUB_DEPLOYMENT_MONITORING_ACTIONS_V1 } from './actions/deploymentMonitoring.js';
import { GITHUB_DEPLOYMENT_REVIEW_CATEGORY_ID } from './actions/deploymentReviewProtocol.js';
import { GITHUB_CHECKS_NOW_ACTION_ID, GITHUB_CHECKS_NOW_RESULT_SCHEMA, GITHUB_CHECKS_SETUP_ACTION_ID, GITHUB_CHECKS_WAIT_ACTION_ID, GITHUB_CHECKS_SOURCE_SCHEMA, isGithubChecksEvent } from './observations/githubChecksSource.js';
import { waitGithubChecksSource, GITHUB_CHECKS_WAIT_INPUT_SCHEMA, GITHUB_CHECKS_WAIT_RESULT_SCHEMA } from './observations/githubChecksWait.js';
import {
  GITHUB_AUTOMATION_EVENT_CHECKPOINT_COLLECTION,
  GITHUB_AUTOMATION_EVENT_CHECKPOINT_COLLECTION_ID,
} from './observations/githubAutomationEventCheckpoint.js';
import {
  createGithubAutomationEventCheckpointedPullObserver,
  type GithubAutomationEventCheckpointedPullObserver,
} from './observations/githubAutomationEventObserver.js';
import {
  GITHUB_AUTOMATION_REPOSITORY_EVENT_BACKGROUND_SERVICE_ID,
  GITHUB_AUTOMATION_REPOSITORY_BASELINE_RESET_ACTION_ID,
  GITHUB_AUTOMATION_REPOSITORY_SETUP_ACTION_ID,
  GITHUB_DEPLOYMENT_REVIEW_SETUP_ACTION_ID,
  GITHUB_AUTOMATION_REPOSITORY_SOURCE_ATTEMPT_ACTION_ID,
  GITHUB_AUTOMATION_REPOSITORY_SOURCE_CONTRACT_VERSION,
  GITHUB_CONNECTED_ACCOUNT_ID,
  GITHUB_CONNECTED_ACCOUNT_PURPOSE,
  GITHUB_PLUGIN_ID,
  GITHUB_PRIVATE_MEDIA_HOST_SUFFIXES_V1,
  GITHUB_UPLOADS_HOST_ACCESS,
  GITHUB_UPLOADS_ORIGIN,
  GITHUB_WEBHOOK_CONTRIBUTION_ID,
  GithubDeploymentMonitoringSelectionV1Schema,
  GithubDeploymentMonitoringSetupSelectionV1Schema,
} from './observations/githubProviderContracts.js';
export { GITHUB_SECURITY_ALERT_ACTION_IDS_V1 } from './triage/securityAlerts/actionContracts.js';
import {
  GITHUB_TRIAGE_ACTION_IDS_V1,
  GITHUB_TRIAGE_CONTRIBUTION_LOCAL_ID_V1,
  GITHUB_TRIAGE_DETAIL_ACTION_IDS_V1,
  GITHUB_TRIAGE_DETAIL_ARTIFACT_ID_V1,
  GITHUB_TRIAGE_DETAIL_RENDERER_ID_V1,
  GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1,
  GITHUB_TRIAGE_SETTINGS_ARTIFACT_ID_V1,
  GITHUB_TRIAGE_SETTINGS_GROUP_ID_V1,
  GITHUB_TRIAGE_SETTINGS_PAGE_ID_V1,
  GITHUB_TRIAGE_SETTINGS_RENDERER_ID_V1,
  GITHUB_TRIAGE_SOURCE_DESCRIPTOR_V1,
} from './triage/contribution.js';

import { githubHostingProviderAdapter } from './adapter.js';
import { githubPullRequestAdapter } from './pullRequests/authChain.js';
import { githubRepositoryProvisioningAdapter } from './repositoryProvisioning/createRepositoryWithAuthFallback.js';
import {
  GITHUB_ACTIONS_PAGE_ID_V1,
  GITHUB_DEPLOYMENT_REVIEW_VIEW_ID_V1,
  GITHUB_SESSION_CI_VIEW_ID_V1,
  GITHUB_RESOURCE_RUN_PAGE_ID_V1,
  GITHUB_RESOURCE_RUN_SESSION_VIEW_ID_V1,
  GITHUB_PROJECT_STATUS_WIDGET_ID_V1,
  GITHUB_FORGE_ARTIFACT_ID_V1,
  GITHUB_FORGE_RENDERER_ID_V1,
  GITHUB_RELEASES_PAGE_ID_V1,
  GITHUB_LOCAL_ACT_SESSION_VIEW_ID_V1,
  GITHUB_LOCAL_ACT_PROJECT_VIEW_ID_V1,
} from './ui/forge/surfaceIds.js';
import {
  createGithubWebhookActionHandlerV1,
  githubWebhookCommentPermissionInput,
  githubWebhookCommentPermissionResult,
  inspectGithubWebhookCommentPermission,
  type GithubWebhookActionHandlerV1,
} from './webhookAction.js';
import { GITHUB_WEBHOOK_ACTION_ID, GITHUB_WEBHOOK_COMMENT_PERMISSION_ACTION_ID } from './observations/githubProviderContracts.js';
import { GITHUB_CHANNEL_ACTION_IDS, GITHUB_CHANNEL_APP_CONNECTED_ACCOUNT_MODE_ID } from '@happier-dev/plugin-sdk/protocol';

export const GITHUB_BRAND_RESOURCE_ID = 'brand-icon';

/**
 * The declared source-owned detail renderer, and the UI artifact it mounts.
 *
 * Both identities are re-exported from the Triage contribution module rather than
 * restated: `renderers[].id` is what the contribution's `surfaces.detail` binds and
 * `renderers[].artifact` is what the host looks up in the staged UI graph, and a manifest
 * that swapped them passes contribution conformance and then fails at mount.
 */
export {
  GITHUB_TRIAGE_ACTION_IDS_V1,
  GITHUB_TRIAGE_DETAIL_ACTION_IDS_V1,
  GITHUB_TRIAGE_DETAIL_ARTIFACT_ID_V1,
  GITHUB_TRIAGE_DETAIL_RENDERER_ID_V1,
  GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1,
  GITHUB_TRIAGE_SETTINGS_ARTIFACT_ID_V1,
  GITHUB_TRIAGE_SETTINGS_PAGE_ID_V1,
  GITHUB_TRIAGE_SETTINGS_RENDERER_ID_V1,
};

const sources = TriageSourcesContributionProtocolV1;

/**
 * Every Triage operation materializes the exact configured account through the
 * same purpose-scoped seam, so all read roles carry the same host access.
 */


/**
 * Every operation with a configured instance declares its exact account path, so the
 * host binds and revalidates that leaf instead of trusting the field name. `scan` shares
 * the declaration: its published input is a two-arm union — the deliberate shape that
 * makes a mid-scan limit change unrepresentable — and every arm carries the same
 * configured instance, so the bound path is proven for every representable scan request.
 * `listInstances` carries no account at all, because producing account references is what
 * it performs.
 */


const CHANNELS_PLUGIN_ID = 'happier.channels';
const GITHUB_CHANNEL_PROVIDER_CONTRIBUTION_ID = 'github-repository';

const providers = ConversationProvidersContributionProtocolV1;

type GithubPluginActivationRuntime = Readonly<{
  automationEventObserver: GithubAutomationEventCheckpointedPullObserver;
  webhookActionHandler: GithubWebhookActionHandlerV1;
}>;

const GITHUB_REPOSITORY_INPUT_SCHEMA = {
  type: 'string',
  minLength: 3,
  maxLength: 512,
} as const;

const GITHUB_REPOSITORY_SETUP_INPUT_HINTS = {
  fields: [{
    path: 'credentialRef',
    title: { key: 'plugins.scmGithub.text.githubAccount', fallback: 'GitHub account' },
    description: { key: 'plugins.scmGithub.text.theGithubAccountHappierUsesToWatch', fallback: 'The GitHub account Happier uses to watch this repository.' },
    widget: 'select',
    required: true,
    requireExplicitSelection: true,
    connectedAccountOptions: true,
  }, {
    path: 'repository',
    title: { key: 'bundledPlugins.shared.repository', fallback: 'Repository' },
    description: { key: 'plugins.scmGithub.text.enterTheGithubRepositoryAsOwnerRepository', fallback: 'Enter the GitHub repository as owner/repository.' },
    placeholder: { key: 'plugins.scmGithub.text.ownerRepository', fallback: 'owner/repository' },
    widget: 'text',
    required: true,
  }],
} satisfies PluginActionDeclaration['inputHints'];

const GITHUB_CREDENTIAL_SELECTION_SCHEMA = connectedAccountActionFormSelectionV1JsonSchema({ teamSharesOnly: true });
const GITHUB_REPOSITORY_SOURCE_CONFIG_SCHEMA = GithubRepositorySourceConfigV1Schema.jsonSchema;
const GITHUB_AUTOMATION_REPOSITORY_SOURCE_CONFIG_SCHEMA = GithubAutomationRepositorySourceConfigV1Schema.jsonSchema;

const GITHUB_DEPLOYMENT_SOURCE_CONFIG_SCHEMA = {
  ...GITHUB_AUTOMATION_REPOSITORY_SOURCE_CONFIG_SCHEMA,
  properties: { ...GITHUB_AUTOMATION_REPOSITORY_SOURCE_CONFIG_SCHEMA.properties,
    credentialRef: { anyOf: [GITHUB_CREDENTIAL_SELECTION_SCHEMA, { type: 'null' }] },
    deploymentReview: GithubDeploymentMonitoringSelectionV1Schema.jsonSchema },
  required: [...GITHUB_AUTOMATION_REPOSITORY_SOURCE_CONFIG_SCHEMA.required!, 'deploymentReview'],
} satisfies PluginJsonSchema;

const GITHUB_AUTOMATION_REPOSITORY_SETUP_RESULT_SCHEMA =
  createPluginEventAutomationSetupResultV1JsonSchema(
    GITHUB_AUTOMATION_REPOSITORY_SOURCE_CONTRACT_VERSION,
    GITHUB_AUTOMATION_REPOSITORY_SOURCE_CONFIG_SCHEMA,
  );

const GITHUB_CHECKS_SOURCE_CONFIG_SCHEMA = {
  ...GITHUB_AUTOMATION_REPOSITORY_SOURCE_CONFIG_SCHEMA,
  properties: { ...GITHUB_AUTOMATION_REPOSITORY_SOURCE_CONFIG_SCHEMA.properties, checks: GITHUB_CHECKS_SOURCE_SCHEMA },
  required: [...GITHUB_AUTOMATION_REPOSITORY_SOURCE_CONFIG_SCHEMA.required!, 'checks'],
} satisfies PluginJsonSchema;

const GITHUB_NATIVE_SERVICE_INPUT_SCHEMA = {
  type: 'object', additionalProperties: false,
  properties: { pluginId: { type: 'string', const: GITHUB_PLUGIN_ID }, localId: { type: 'string', const: GITHUB_CONNECTED_ACCOUNT_ID } },
  required: ['pluginId', 'localId'],
} satisfies PluginJsonSchema;

/** Each declared arm selects one authority, never an account/native pair. */
function githubCredentialInputSchema(properties: NonNullable<PluginJsonSchema['properties']>, required: readonly string[]): PluginJsonSchema {
  return { anyOf: [{
    type: 'object', additionalProperties: false,
    properties: { ...properties, credentialRef: GITHUB_CREDENTIAL_SELECTION_SCHEMA },
    required: [...required, 'credentialRef'],
  }, {
    type: 'object', additionalProperties: false,
    properties: { ...properties, nativeService: GITHUB_NATIVE_SERVICE_INPUT_SCHEMA },
    required: [...required, 'nativeService'],
  }] };
}

const GITHUB_CHECKS_NOW_INPUT_SCHEMA = {
  type: 'object', additionalProperties: false,
  properties: { ...PluginEventAutomationHistoryGapResetActionInputV1JsonSchema.properties, credentialRef: GITHUB_CREDENTIAL_SELECTION_SCHEMA },
  required: [...PluginEventAutomationHistoryGapResetActionInputV1JsonSchema.required ?? [], 'credentialRef'],
} satisfies PluginJsonSchema;

const GITHUB_AUTOMATION_REPOSITORY_SOURCE_ATTEMPT_INPUT_SCHEMA = githubCredentialInputSchema({
    definitions: { type: 'array', minItems: 1, items: { type: 'object', additionalProperties: true } },
    deliveredRunId: { type: 'string', pattern: '^[1-9][0-9]*$' },
}, ['definitions']);

const GITHUB_AUTOMATION_REPOSITORY_SOURCE_ATTEMPT_RESULT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    sourceKey: { type: 'string', minLength: 1, maxLength: 4096 },
    nextEligibleAt: { anyOf: [{ type: 'integer', minimum: 0 }, { type: 'null' }] },
  },
  required: ['sourceKey', 'nextEligibleAt'],
} satisfies PluginJsonSchema;

/** Named schema references retain exact Action payloads in portable declarations. */
type GithubActionSchemas = {
  readonly [GITHUB_CI_MOUNTED_ACTION_ID_V1]: readonly [typeof ForgeCiMountedIntentInputV1Schema, typeof ForgeCiMountedIntentResultV1Schema];
  readonly [GITHUB_TRIAGE_ACTION_IDS_V1.linkSession]: readonly [typeof TriageSourceCredentialInputsV1.linkSession.jsonSchema, typeof TriageSourcesContributionProtocolV1.operations.linkSession.declaration.resultSchema.jsonSchema];
  readonly [GITHUB_TRIAGE_ACTION_IDS_V1.prepareReviewWorkspace]: readonly [typeof TriageSourceCredentialInputsV1.prepareReviewWorkspace.jsonSchema, typeof TriageSourcesContributionProtocolV1.operations.prepareReviewWorkspace.declaration.resultSchema.jsonSchema];
  readonly [GITHUB_TRIAGE_ACTION_IDS_V1.verifyReviewWorkspace]: readonly [typeof TriageSourceCredentialInputsV1.verifyReviewWorkspace.jsonSchema, typeof TriageSourcesContributionProtocolV1.operations.verifyReviewWorkspace.declaration.resultSchema.jsonSchema];
  readonly [GITHUB_AUTOMATION_REPOSITORY_SOURCE_ATTEMPT_ACTION_ID]: readonly [typeof GITHUB_AUTOMATION_REPOSITORY_SOURCE_ATTEMPT_INPUT_SCHEMA, typeof GITHUB_AUTOMATION_REPOSITORY_SOURCE_ATTEMPT_RESULT_SCHEMA];
  readonly [GITHUB_WEBHOOK_ACTION_ID]: readonly [typeof PluginWebhookActionInputSchema.jsonSchema, typeof PluginWebhookActionResultSchema.jsonSchema];
  readonly [GITHUB_WEBHOOK_COMMENT_PERMISSION_ACTION_ID]: readonly [typeof githubWebhookCommentPermissionInput, typeof githubWebhookCommentPermissionResult];
  readonly [GITHUB_CHANNEL_ACTION_IDS.setup]: readonly [PluginJsonSchema, typeof ConversationProvidersContributionProtocolV1.operations.setup.declaration.resultSchema.jsonSchema];
  readonly [GITHUB_CHECKS_WAIT_ACTION_ID]: readonly [typeof GITHUB_CHECKS_WAIT_INPUT_SCHEMA, typeof GITHUB_CHECKS_WAIT_RESULT_SCHEMA];
  readonly [GITHUB_CHECKS_NOW_ACTION_ID]: readonly [typeof GITHUB_CHECKS_NOW_INPUT_SCHEMA, typeof GITHUB_CHECKS_NOW_RESULT_SCHEMA];
  readonly [GITHUB_CHECKS_SETUP_ACTION_ID]: readonly [PluginJsonSchema, ReturnType<typeof createPluginEventAutomationSetupResultV1JsonSchema>];
  readonly [GITHUB_AUTOMATION_REPOSITORY_SETUP_ACTION_ID]: readonly [PluginJsonSchema, typeof GITHUB_AUTOMATION_REPOSITORY_SETUP_RESULT_SCHEMA];
  readonly [GITHUB_DEPLOYMENT_REVIEW_SETUP_ACTION_ID]: readonly [ReturnType<typeof githubCredentialInputSchema>, ReturnType<typeof createPluginEventAutomationSetupResultV1JsonSchema>];
  readonly [GITHUB_AUTOMATION_REPOSITORY_BASELINE_RESET_ACTION_ID]: readonly [typeof PluginEventAutomationHistoryGapResetActionInputV1JsonSchema, typeof PluginEventAutomationHistoryGapResetActionResultV1JsonSchema];
  readonly [GITHUB_CHANNEL_ACTION_IDS.connectionTest]: readonly [typeof ConversationProvidersContributionProtocolV1.operations.connectionTest.declaration.input.schema.jsonSchema, typeof ConversationProvidersContributionProtocolV1.operations.connectionTest.declaration.resultSchema.jsonSchema];
  readonly [GITHUB_CHANNEL_ACTION_IDS.endpointResolve]: readonly [typeof ConversationProvidersContributionProtocolV1.operations.endpointResolve.declaration.input.schema.jsonSchema, typeof ConversationProvidersContributionProtocolV1.operations.endpointResolve.declaration.resultSchema.jsonSchema];
  readonly [GITHUB_CHANNEL_ACTION_IDS.principalResolve]: readonly [typeof ConversationProvidersContributionProtocolV1.operations.principalResolve.declaration.input.schema.jsonSchema, typeof ConversationProvidersContributionProtocolV1.operations.principalResolve.declaration.resultSchema.jsonSchema];
  readonly [GITHUB_CHANNEL_ACTION_IDS.observationsPoll]: readonly [typeof ConversationProvidersContributionProtocolV1.operations.observationsPoll.declaration.input.schema.jsonSchema, typeof ConversationProvidersContributionProtocolV1.operations.observationsPoll.declaration.resultSchema.jsonSchema];
  readonly [GITHUB_CHANNEL_ACTION_IDS.messageDeliver]: readonly [typeof ConversationProvidersContributionProtocolV1.operations.messageDeliver.declaration.input.schema.jsonSchema, typeof ConversationProvidersContributionProtocolV1.operations.messageDeliver.declaration.resultSchema.jsonSchema];
};

type GithubActionDeclarations = {
  readonly [TLocalId in keyof GithubActionSchemas]: {
    readonly title: PluginActionDefinition['title'];
    readonly inputSchema: GithubActionSchemas[TLocalId][0];
    readonly resultSchema: GithubActionSchemas[TLocalId][1];
  };
} & typeof GITHUB_LOCAL_ACT_ACTIONS_V1 & typeof GITHUB_ACCOUNT_READ_ACTIONS & typeof GITHUB_ACCOUNT_TRIAGE_WRITE_ACTIONS_V1 & typeof GITHUB_CI_ACTION_BINDINGS_V1 & typeof GITHUB_OVERVIEW_TARGET_ACTIONS_V1 & typeof GITHUB_PROJECT_READINESS_ACTIONS_V1 & typeof GITHUB_RELEASE_ACTIONS_V1 & typeof GITHUB_DEPLOYMENT_ACTIONS_V1 & typeof GITHUB_DEPLOYMENT_MONITORING_ACTIONS_V1 & typeof GITHUB_STAR_ACTIONS_V1 & typeof GITHUB_REPOSITORY_DIRECTORY_ACTIONS_V1;

type GithubPlugin = DefinedPlugin<
  typeof GITHUB_PLUGIN_ID,
  DefinedPluginActionContracts<typeof GITHUB_PLUGIN_ID, GithubActionDeclarations>,
  DefinedContributionPointProtocolMap<Readonly<Record<string, never>>>
>;

function createGithubPlugin(): GithubPlugin {
  let activeGithubPluginRuntime: GithubPluginActivationRuntime | null = null;

  function requireActiveGithubPluginRuntime(): GithubPluginActivationRuntime {
    if (activeGithubPluginRuntime === null) {
      throw new Error('GitHub plugin runtime is unavailable outside an active plugin generation');
    }
    return activeGithubPluginRuntime;
  }

  async function runGithubAutomationEventObserver(context: BackgroundServiceContext): Promise<void> {
    await requireActiveGithubPluginRuntime().automationEventObserver.run(context);
  }

  async function runGithubAutomationEventSourceAttempt(
    input: unknown,
    context: PluginInvocationContext,
  ) {
    return await requireActiveGithubPluginRuntime()
      .automationEventObserver.runSourceAttempt(input, context);
  }

  async function receiveGithubWebhook(
    input: unknown,
    context: PluginInvocationContext,
  ) {
    return await requireActiveGithubPluginRuntime().webhookActionHandler(input, context);
  }

  function setupGithubPluginGeneration(): () => void {
    if (activeGithubPluginRuntime !== null) {
      throw new Error('GitHub plugin activation overlap would replace the active plugin generation');
    }
    const retireRequests = beginGithubAccountRequestOccurrenceV1();
    const automationEventObserver = createGithubAutomationEventCheckpointedPullObserver({
      manifest: { contributes: {
        events: Object.entries(automationEvents).map(([id, event]) => ({ id, ...event.declaration })),
        ui: { views: [deploymentReviewView], renderers: [forgeRenderer] },
      } },
    });
    const runtime = Object.freeze({ automationEventObserver,
      webhookActionHandler: createGithubWebhookActionHandlerV1({ observeDeploymentRun: automationEventObserver.receiveDeploymentWebhook }),
    });
    activeGithubPluginRuntime = runtime;
    return () => {
      retireRequests();
      if (activeGithubPluginRuntime === runtime) activeGithubPluginRuntime = null;
    };
  }

  const branchCounts = {
    resourceId: 'ci-branch-counts',
    items: [
      { field: 'running', label: { key: 'plugins.github.ci.counts.running', fallback: 'Running' } },
      { field: 'failed', label: { key: 'plugins.github.ci.counts.failed', fallback: 'Failed' } },
    ],
  };
  type Ui = NonNullable<NonNullable<PluginManifest['contributes']>['ui']>;
  const deploymentReviewView = {
    // Opened from deployment notices, Inbox and the Actions banner; the locator grants nothing by itself.
    id: GITHUB_DEPLOYMENT_REVIEW_VIEW_ID_V1,
    container: 'appPage',
    target: { kind: 'app' },
    renderer: GITHUB_FORGE_RENDERER_ID_V1,
    title: { key: 'plugins.github.deploymentReview.page.title', fallback: 'Deployment review' },
    description: { key: 'plugins.github.deploymentReview.page.description', fallback: 'Approve or reject a deployment that is waiting for you.' },
    icon: 'review',
    instancePolicy: 'singleton',
  } satisfies NonNullable<Ui['views']>[number];
  const forgeRenderer = {
    id: GITHUB_FORGE_RENDERER_ID_V1,
    kind: 'reactNative',
    artifact: GITHUB_FORGE_ARTIFACT_ID_V1,
    // Every page reads and acts through this plugin's own CI Actions.
    requiredHostMethods: ['executeAction'],
  } satisfies NonNullable<Ui['renderers']>[number];
  type Event = Extract<EventContribution, { kind: 'event' }>;
  const automationEvents = Object.fromEntries(GITHUB_AUTOMATION_EVENT_CATALOG.map((event) => [
    event.localId,
    {
      declaration: {
        kind: 'event',
        title: event.title,
        description: event.description,
        payloadSchema: event.payloadSchema,
        automation: {
          v: 1,
          eligible: true,
          source: {
            sourceContractVersion: GITHUB_AUTOMATION_REPOSITORY_SOURCE_CONTRACT_VERSION,
            ...(event.kind === 'issueAssigned' ? { assignment: {
              connectedAccountInputPath: 'credentialRef',
              assignee: { kind: 'filter', field: '/assigneeLogin', viewer: 'lowercaseDisplayName' },
            } } : {}),
            ...(event.kind === 'pullRequestLifecycle' ? {
              scmPullRequestReviewSetup: {
                providerKind: 'github',
                repositoryPath: 'repository.nameWithOwner',
                repositoryIdPath: 'repository.repositoryId',
                credentialPath: 'credentialRef',
                deployment: { kind: 'fixed', url: 'https://github.com' },
              } as const,
              scmPullRequestLifecycle: { providerKind: 'github',
                previewStatusActionRef: { pluginId: GITHUB_PLUGIN_ID,
                  localId: GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.pullRequestPreviewStatus },
              } as const,
            } : {}),
            supportedObservationTransports: isGithubChecksEvent(event.localId) ? ['checkpointedPull'] : ['checkpointedPull', 'durablePush'],
            ...(isGithubChecksEvent(event.localId) ? {} : { webhookContributionRef: {
              pluginId: GITHUB_PLUGIN_ID,
              localId: GITHUB_WEBHOOK_CONTRIBUTION_ID,
            } }),
            sourceConfigSchema: isGithubChecksEvent(event.localId) ? GITHUB_CHECKS_SOURCE_CONFIG_SCHEMA : event.kind === 'deploymentReview' ? GITHUB_DEPLOYMENT_SOURCE_CONFIG_SCHEMA : GITHUB_AUTOMATION_REPOSITORY_SOURCE_CONFIG_SCHEMA,
            setupActionRef: {
              pluginId: GITHUB_PLUGIN_ID,
              localId: isGithubChecksEvent(event.localId) ? GITHUB_CHECKS_SETUP_ACTION_ID
                : event.kind === 'deploymentReview' ? GITHUB_DEPLOYMENT_REVIEW_SETUP_ACTION_ID : GITHUB_AUTOMATION_REPOSITORY_SETUP_ACTION_ID,
            },
            ...('strangersCanWrite' in event ? { strangersCanWrite: event.strangersCanWrite } : {}),
            historyGapResetActionRef: {
              pluginId: GITHUB_PLUGIN_ID,
              localId: GITHUB_AUTOMATION_REPOSITORY_BASELINE_RESET_ACTION_ID,
            },
            connectedAccountPurposeBindings: [{
              path: 'credentialRef',
              purpose: GITHUB_CONNECTED_ACCOUNT_PURPOSE,
            }],
          },
        },
      } satisfies Omit<Event, 'id'>,
    },
  ] as const));

  const plugin = definePlugin({
  id: GITHUB_PLUGIN_ID,
  version: '0.0.0',
  displayName: { key: 'plugin.scmGithub.name', fallback: 'GitHub' },
  description: { key: 'plugin.scmGithub.description', fallback: 'Detects GitHub remotes and provides GitHub repository operations.' },
  brand: { iconResourceId: GITHUB_BRAND_RESOURCE_ID, monochrome: true },
  entrypoints: { daemon: './.happier-plugin-build/daemon.js' },
  activation: { events: [], configuration: { automationEventSources: true } },
  workflows: { [GITHUB_PREVIEW_STATUS_WORKFLOW_ID_V1]: GITHUB_PREVIEW_STATUS_WORKFLOW_V1 },
  hostAccess: {
    required: [{
      id: 'github-api',
      capability: 'network',
      reason: 'Access the GitHub origin selected from the SCM provider and connected account.',
      scope: {
        targets: [
          { kind: 'fixedOrigin', origin: 'https://api.github.com' },
          { kind: 'fixedOrigin', origin: 'https://github.com' },
          { kind: 'scmProviderOrigin', provider: 'github' },
          { kind: 'connectedAccountOrigin', service: GITHUB_CONNECTED_ACCOUNT_ID },
        ],
        // The host revalidates the exact origin AND method at dispatch, so a verb a
        // declared Action consumes but this grant omits is rejected as
        // `plugin_final_resource_not_selected` before it reaches GitHub — where no
        // unit test with a mocked client can see it. `PUT` is merge and
        // update-branch, `PATCH` is close/reopen, `POST` is the reviewer request
        // and the one GraphQL transition, and `DELETE` is the reviewer
        // withdrawal — the only declared Action that consumes it. No verb is
        // granted "for symmetry".
        methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
      },
    }, {
      id: GITHUB_UPLOADS_HOST_ACCESS,
      capability: 'network',
      reason: 'Upload the pictures of a check comment with a person’s own GitHub connection.',
      scope: { targets: [{ kind: 'fixedOrigin', origin: GITHUB_UPLOADS_ORIGIN }], methods: ['POST'] },
    }, {
      id: 'github-downloads',
      capability: 'network',
      reason: 'Read private GitHub job logs and downloads from GitHub-provided storage locations without API credentials.',
      scope: {
        targets: GITHUB_PRIVATE_MEDIA_HOST_SUFFIXES_V1.map(hostSuffix => ({ kind: 'httpsHostSuffix' as const, hostSuffix })),
        methods: ['GET'],
      },
    }, {
      id: GITHUB_CONNECTED_ACCOUNT_PURPOSE,
      capability: 'connectedAccounts',
      reason: 'Materialize the declared GitHub credential: an exact selected Connected Account or this machine’s GitHub CLI login.',
      scope: {
        serviceRefs: [GITHUB_CONNECTED_ACCOUNT_ID],
        operations: ['select', 'use'],
        materializationKinds: ['httpHeaders'],
      },
    }, {
      id: SCM_HOSTING_ACCOUNT_CHOICE_PURPOSE_ID,
      capability: 'connectedAccounts',
      reason: 'Use the GitHub account chosen for repositories on the Actions and Releases pages.',
      scope: {
        serviceRefs: [GITHUB_CONNECTED_ACCOUNT_ID],
        operations: ['select', 'use'],
        materializationKinds: ['httpHeaders'],
      },
    }, {
      id: 'automation-event-checkpoint-storage',
      capability: 'storage.account',
      reason: 'Persist one GitHub Event checkpoint per authenticated Automation trigger source.',
      scope: { enabled: true },
    }, {
      id: 'github-local-act-probes', capability: 'process',
      reason: 'Inspect the user-installed act executable on this Machine without starting a workflow.',
      scope: { executables: [{ kind: 'systemTool', id: 'act' }] },
    }],
    optional: [],
  },
  systemTools: { gh: { title: 'GitHub CLI', executableNames: ['gh'],
    authentication: {
      status: { args: ['auth', 'status'], signedOutExitCodes: [1] },
      loginLaunches: [{ kind: 'primary', args: ['auth', 'login', '--git-protocol', 'https', '--web'] },
        { kind: 'device_code', args: ['auth', 'login', '--git-protocol', 'https', '--web'] }],
      connectedServices: [{ pluginId: 'happier.scm.forge.github', localId: 'github-account' }],
      unsetEnvironmentKeys: ['GH_TOKEN', 'GITHUB_TOKEN', 'GH_ENTERPRISE_TOKEN', 'GITHUB_ENTERPRISE_TOKEN'],
    },
    connectedAccountLaunch: { purpose: 'github.cli', service: 'github-account', environmentKey: 'GH_TOKEN',
      unsetEnvironmentKeys: ['GITHUB_TOKEN', 'GH_HOST'], brokeredUnavailableCode: 'github_cli_team_brokered_unavailable',
      gitCredentialHelper: { host: 'github.com', args: ['auth', 'git-credential'] } },
  }, act: { title: 'act', description: { key: 'plugins.scmGithub.text.userInstalledLocalWorkflowRunnerInstallIt', fallback: 'User-installed local workflow runner. Install it on the accepted checkout’s primary Machine.' },
    executableNames: ['act'], allowedArguments: ['--version', '--help'] } },
  accountCollections: {
    [GITHUB_AUTOMATION_EVENT_CHECKPOINT_COLLECTION_ID]: GITHUB_AUTOMATION_EVENT_CHECKPOINT_COLLECTION,
  },
  resources: {
    // Octicons mark-github, MIT-licensed by GitHub, sourced from svgl.app.
    'service-mark': { kind: 'asset', path: 'assets/service-mark.svg', contentType: 'image/svg+xml' },
    'ci-branch-counts': {
      source: 'dynamic',
      scope: 'surface',
      kind: 'config',
      contentType: 'application/json',
      runtime: githubCiBranchCountsResourceV1,
    },
    [GITHUB_BRAND_RESOURCE_ID]: {
      kind: 'asset',
      path: 'assets/brand.png',
      contentType: 'image/png',
    },
    "i18n-en": { kind: 'asset', path: "assets/i18n/en.json", contentType: 'application/json' },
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
    "i18n-de": { kind: 'asset', path: "assets/i18n/de.json", contentType: 'application/json' },
  },
  ui: {
    views: [{
      id: GITHUB_RESOURCE_RUN_PAGE_ID_V1,
      container: 'appPage',
      target: { kind: 'app' },
      renderer: GITHUB_FORGE_RENDERER_ID_V1,
      title: { key: 'plugins.github.ci.run.title', fallback: 'Workflow run' },
      icon: 'workflow',
      instancePolicy: 'singleton',
      resourceLinks: [{ kind: 'ciRun',
        urlPattern: '^https://github\\.com/[^/?#]+/[^/?#]+/actions/runs/[1-9][0-9]*(?:/[^?#]*)?(?:\\?[^#]*)?(?:#.*)?$',
        destination: GITHUB_RESOURCE_RUN_PAGE_ID_V1 }],
    }, {
      id: GITHUB_RESOURCE_RUN_SESSION_VIEW_ID_V1,
      container: 'detailsTab',
      target: { kind: 'session' },
      renderer: GITHUB_FORGE_RENDERER_ID_V1,
      title: { key: 'plugins.github.ci.run.title', fallback: 'Workflow run' },
      icon: 'workflow',
      instancePolicy: 'multiple',
      resourceLinks: [{ kind: 'ciRun',
        urlPattern: '^https://github\\.com/[^/?#]+/[^/?#]+/actions/runs/[1-9][0-9]*(?:/[^?#]*)?(?:\\?[^#]*)?(?:#.*)?$',
        destination: GITHUB_RESOURCE_RUN_SESSION_VIEW_ID_V1 }],
    }, {
      id: GITHUB_ACTIONS_PAGE_ID_V1,
      container: 'appPage',
      counts: branchCounts,
      target: { kind: 'project' },
      renderer: GITHUB_FORGE_RENDERER_ID_V1,
      title: { key: 'plugins.github.actions.page.title', fallback: 'Actions' },
      description: { key: 'plugins.github.actions.page.description', fallback: 'Workflow runs for this repository, and the workflows you can run.' },
      icon: 'workflow',
      availability: { when: { fact: 'project.repository.kind', operator: 'equals', value: 'github' } },
      instancePolicy: 'singleton',
    }, {
      id: GITHUB_RELEASES_PAGE_ID_V1,
      container: 'appPage',
      target: { kind: 'project' },
      renderer: GITHUB_FORGE_RENDERER_ID_V1,
      title: { key: 'plugins.github.releases.page.title', fallback: 'Releases' },
      description: { key: 'plugins.github.releases.page.description', fallback: 'What shipped from this repository, and the next release.' },
      icon: 'tag',
      availability: { when: { fact: 'project.repository.kind', operator: 'equals', value: 'github' } },
      instancePolicy: 'singleton',
    }, deploymentReviewView, {
      // The Session rail's CI tab (lab a6): runs for the Session's exact HEAD, read through this plugin's CI Actions.
      id: GITHUB_SESSION_CI_VIEW_ID_V1,
      container: 'rightSidebarTab',
      counts: branchCounts,
      target: { kind: 'session' },
      renderer: GITHUB_FORGE_RENDERER_ID_V1,
      title: { key: 'plugins.github.ci.rail.title', fallback: 'CI' },
      icon: 'workflow',
      instancePolicy: 'singleton',
    }, {
      // The Project Overview's GitHub widget (lab a7): default-branch CI, with the latest release beside it.
      id: GITHUB_PROJECT_STATUS_WIDGET_ID_V1,
      container: 'widget',
      target: { kind: 'project' },
      renderer: GITHUB_FORGE_RENDERER_ID_V1,
      title: { key: 'plugins.github.overview.title', fallback: 'CI and releases' },
      description: { key: 'plugins.github.overview.description', fallback: 'Checks on the default branch, and the latest release.' },
      icon: 'workflow',
      sizeDeclaration: { sizes: ['medium', 'wide', 'tall', 'large'], defaultSize: 'medium' },
      availability: { when: { fact: 'project.repository.kind', operator: 'equals', value: 'github' } },
    }, {
      id: GITHUB_LOCAL_ACT_SESSION_VIEW_ID_V1,
      container: 'detailsPane',
      target: { kind: 'session' },
      renderer: GITHUB_FORGE_RENDERER_ID_V1,
      title: { key: 'plugins.github.actions.local.title', fallback: 'Local run' },
      instancePolicy: 'singleton',
    }, {
      id: GITHUB_LOCAL_ACT_PROJECT_VIEW_ID_V1,
      container: 'detailsPane',
      target: { kind: 'project' },
      renderer: GITHUB_FORGE_RENDERER_ID_V1,
      title: { key: 'plugins.github.actions.local.title', fallback: 'Local run' },
      instancePolicy: 'singleton',
    }],
    renderers: [forgeRenderer, {
      id: GITHUB_TRIAGE_DETAIL_RENDERER_ID_V1,
      kind: 'reactNative',
      artifact: GITHUB_TRIAGE_DETAIL_ARTIFACT_ID_V1,
      // The detail body reads through this plugin's own Actions, so a mount without
      // them would render an empty shell rather than a useful surface.
      requiredHostMethods: ['executeAction'],
    }, {
      id: GITHUB_TRIAGE_SETTINGS_RENDERER_ID_V1,
      kind: 'reactNative',
      artifact: GITHUB_TRIAGE_SETTINGS_ARTIFACT_ID_V1,
      // The page's entire purpose is two Action invocations — this source's own
      // discovery read and the target-owned administration write. A mount that
      // cannot execute Actions could only render an inert list.
      requiredHostMethods: ['executeAction', 'openConnectedAccounts'],
    }],
    settingsGroups: [{
      id: GITHUB_TRIAGE_SETTINGS_GROUP_ID_V1,
      title: { key: 'plugins.github.settings.group', fallback: 'GitHub' },
      icon: 'settings',
      defaultRank: 40,
    }],
    settingsPages: [{
      id: GITHUB_TRIAGE_SETTINGS_PAGE_ID_V1,
      group: { kind: 'plugin', localId: GITHUB_TRIAGE_SETTINGS_GROUP_ID_V1 },
      title: { key: 'plugins.github.settings.sources', fallback: 'PRs & Issues' },
      subtitle: {
        key: 'plugins.github.settings.sources.subtitle',
        fallback: 'Choose which GitHub accounts and repositories appear in PRs & Issues.',
      },
      keywords: ['github', 'pull requests', 'issues', 'triage'],
      icon: 'settings',
      defaultRank: 10,
      renderer: GITHUB_TRIAGE_SETTINGS_RENDERER_ID_V1,
    }],
    translations: [
      { locale: "en", resourceId: "i18n-en" },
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
      { locale: "de", resourceId: "i18n-de" },
    ],
  },
  // The Event observer activates this plugin independently of Triage use. Keep
  // Action contracts available here, but initialize Triage execution on invocation.
  actions: {
    ...GITHUB_REPOSITORY_DIRECTORY_ACTIONS_V1,
    ...GITHUB_STAR_ACTIONS_V1,
    ...GITHUB_HOSTING_OPERATION_ACTIONS_V1,
    ...GITHUB_LOCAL_ACT_ACTIONS_V1,
    ...GITHUB_ACCOUNT_READ_ACTIONS,
    ...GITHUB_ACCOUNT_TRIAGE_WRITE_ACTIONS_V1,
    ...GITHUB_NATIVE_TRIAGE_WRITE_ACTIONS_V1,
    ...GITHUB_NATIVE_READ_ACTIONS,
    ...GITHUB_CI_ACTION_BINDINGS_V1,
    ...GITHUB_OVERVIEW_TARGET_ACTIONS_V1,
    ...GITHUB_PROJECT_READINESS_ACTIONS_V1,
    [GITHUB_CI_MOUNTED_ACTION_ID_V1]: {
      title: { key: 'plugins.scmGithub.text.controlTheMountedActionsView', fallback: 'Control the mounted Actions view' },
      description: 'Applies typed selection, filters, trigger draft and log controls to one current mount. It never mounts a page or performs a provider write.',
      surfaces: ['ui', 'voice', 'agent', 'mcp', 'cli', 'plugin'], placementBindings: [], dangerLevel: 'safe',
      execution: { target: 'client', client: { artifactId: 'github-forge-native', exportName: 'activate' }, platforms: ['web', 'ios', 'android'] },
      inputSchema: ForgeCiMountedIntentInputV1Schema, resultSchema: ForgeCiMountedIntentResultV1Schema,
    },
    ...GITHUB_RELEASE_ACTIONS_V1,
    ...GITHUB_DEPLOYMENT_ACTIONS_V1,
    ...GITHUB_DEPLOYMENT_MONITORING_ACTIONS_V1,

    [GITHUB_TRIAGE_ACTION_IDS_V1.prepareReviewWorkspace]: {
      title: { key: 'plugins.scm.forge.github.actions.triage.prepare-github-review-workspace', fallback: 'Prepare a GitHub pull-request review workspace' },
      description: 'Rereads one GitHub pull request and prepares its source branch in the selected workspace.',
      surfaces: sources.operations.prepareReviewWorkspace.declaration.surfaces,
      dangerLevel: sources.operations.prepareReviewWorkspace.declaration.dangerLevel,
      operation: TRIAGE_REVIEW_WORKSPACE_OPERATION_V1,
      confirmation: {
        title: { key: 'plugins.scmGithub.text.prepareGithubReviewWorkspace', fallback: 'Prepare GitHub review workspace' },
        confirmLabel: { key: 'bundledPlugins.shared.prepareWorkspace', fallback: 'Prepare workspace' },
        inputFields: [
          { path: 'lastKnownLocator.routingToken', title: { key: 'bundledPlugins.shared.repository', fallback: 'Repository' } },
          { path: 'instance.locator.displayLabel', title: { key: 'bundledPlugins.shared.connectedAccount', fallback: 'Connected Account' } },
          { path: 'entryRef.entryId', title: { key: 'bundledPlugins.shared.item', fallback: 'Item' } },
          { path: 'observed.headSha', title: { key: 'bundledPlugins.shared.reviewedHead', fallback: 'Reviewed head' } },
          { path: 'workspace.rootPath', title: { key: 'bundledPlugins.shared.workspacePath', fallback: 'Workspace path' } },
        ],
      },
      // The person's own press is the consent for the checkout they asked for;
      // agents, MCP and a saved Ask keep the writes-local default.
      confirmationWhen: { presentUserUi: false },
      inputSchema: TriageSourceCredentialInputsV1.prepareReviewWorkspace.jsonSchema,
      // The person's own bound account is the one field; a draft that already names it settles without a form,
      // and placement and the observed PR facts come from their host owners.
      inputHints: { fields: [{ path: 'instance.binding.account', title: { key: 'plugins.scmGithub.text.githubAccount', fallback: 'GitHub account' }, widget: 'select',
        required: true, connectedAccountOptions: true }] },
      resultSchema: sources.operations.prepareReviewWorkspace.declaration.resultSchema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS,
      connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: async (input, context) => (await import('./triage/operations.js')).prepareGithubTriageReviewWorkspace(input, context),
    },
    [GITHUB_TRIAGE_ACTION_IDS_V1.verifyReviewWorkspace]: {
      title: 'Verify a GitHub pull-request review workspace',
      description: 'Rereads one GitHub pull request and verifies the prepared workspace still has its exact head.',
      surfaces: sources.operations.verifyReviewWorkspace.declaration.surfaces,
      dangerLevel: sources.operations.verifyReviewWorkspace.declaration.dangerLevel,
      operation: TRIAGE_REVIEW_WORKSPACE_OPERATION_V1,
      inputSchema: TriageSourceCredentialInputsV1.verifyReviewWorkspace.jsonSchema,
      resultSchema: sources.operations.verifyReviewWorkspace.declaration.resultSchema.jsonSchema,
      hostAccess: TRIAGE_READ_HOST_ACCESS,
      connectedAccountPurposeBindings: TRIAGE_INSTANCE_ACCOUNT_BINDINGS,
      run: async (input, context) => (await import('./triage/operations.js')).verifyGithubTriageReviewWorkspace(input, context),
    },
    // Native provider reads are available to the mounted UI and agent-facing
    // Actions without adding a generic host PR-management owner.

    // The shared Action policy requires approval by default on agent/MCP/CLI.
    // Draft → ready and a reviewer request are `externalSideEffect` rather than
    // `writesRemote` because the effect a person feels is the NOTIFICATION
    // fan-out, not the field that changed. Update-branch and a withdrawal move
    // remote state and summon nobody, so they are `writesRemote`.
    // Review-thread resolution is `writesRemote`, not `externalSideEffect`: it
    // moves state everyone watching the pull request can see and summons nobody.
    // It is ONE Action for both directions because `resolved` is the state the
    // caller wants rather than a verb — a second call converges on the same state
    // instead of creating a second object — and because the reopen half must
    // exist at all: a thread resolved by mistake has to be reopenable from here.
    // Its copy therefore names both directions instead of asserting one, which is
    // the honest reading of a static confirmation over a two-direction Action.
    //
    // It carries no head pin. A thread is anchored to a comment, not to a commit,
    // so a push between the read and the write changes nothing about which
    // conversation this is.
    // Editing a comment is `writesRemote`: it changes text everyone can read and
    // summons nobody, and GitHub keeps the earlier text in its edit history.
    // Posting is `writesRemote` like every conversation write here: everyone
    // watching the entry reads it, and GitHub notifies its subscribers.
    // The issue writes. Each is `writesRemote`: it moves remote state, summons
    // nobody, and is reversible through the Action that undoes it. Every one of
    // them is an exact transition or an exact delta — none can express a desired
    // full set, so a concurrent unrelated assignee or label always survives.
    [GITHUB_AUTOMATION_REPOSITORY_SOURCE_ATTEMPT_ACTION_ID]: {
      title: 'Run GitHub repository Event source attempt',
      description: 'Runs one GitHub repository Event source attempt.',
      surfaces: ['plugin'],
      inputSchema: GITHUB_AUTOMATION_REPOSITORY_SOURCE_ATTEMPT_INPUT_SCHEMA,
      resultSchema: GITHUB_AUTOMATION_REPOSITORY_SOURCE_ATTEMPT_RESULT_SCHEMA,
      hostAccess: [
        'github-api',
        GITHUB_CONNECTED_ACCOUNT_PURPOSE,
        'automation-event-checkpoint-storage',
      ],
      connectedAccountPurposeBindings: [{
        path: 'credentialRef',
        nativeServicePath: 'nativeService',
        purpose: GITHUB_CONNECTED_ACCOUNT_PURPOSE,
      }],
      run: runGithubAutomationEventSourceAttempt,
    },
    [GITHUB_WEBHOOK_ACTION_ID]: {
      title: 'Receive GitHub webhook',
      description: 'Receives one GitHub webhook delivery for processing.',
      inputSchema: PluginWebhookActionInputSchema.jsonSchema,
      resultSchema: PluginWebhookActionResultSchema.jsonSchema,
      surfaces: ['plugin'],
      run: receiveGithubWebhook,
    },
    [GITHUB_WEBHOOK_COMMENT_PERMISSION_ACTION_ID]: {
      title: 'Read repository permissions for a GitHub comment',
      execution: { target: 'daemon' },
      surfaces: ['plugin'],
      inputSchema: githubWebhookCommentPermissionInput,
      resultSchema: githubWebhookCommentPermissionResult,
      hostAccess: ['github-api', GITHUB_CONNECTED_ACCOUNT_PURPOSE],
      connectedAccountPurposeBindings: [{ path: 'connection.credentialRef', purpose: GITHUB_CONNECTED_ACCOUNT_PURPOSE }],
      run: inspectGithubWebhookCommentPermission,
    },
    [GITHUB_CHANNEL_ACTION_IDS.setup]: {
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          credentialRef: { anyOf: [QualifiedConnectedAccountRefJsonSchema, { type: 'null' }] },
          repository: GITHUB_REPOSITORY_INPUT_SCHEMA,
        },
        required: ['repository'],
      },
      title: { key: 'plugins.scm.forge.github.actions.github.prepare-repository', fallback: 'Set up GitHub Channels' },
      description: 'Verifies the selected GitHub repository for Channels setup.',
      resultSchema: providers.operations.setup.declaration.resultSchema.jsonSchema,
      surfaces: providers.operations.setup.declaration.surfaces,
      inputHints: GITHUB_REPOSITORY_SETUP_INPUT_HINTS,
      hostAccess: ['github-api', GITHUB_CONNECTED_ACCOUNT_PURPOSE],
      connectedAccountPurposeBindings: [{
        path: 'credentialRef',
        purpose: GITHUB_CONNECTED_ACCOUNT_PURPOSE,
      }],
      dangerLevel: providers.operations.setup.declaration.dangerLevel,
      run: setupGithubChannels,
    },
    [GITHUB_CHECKS_WAIT_ACTION_ID]: {
      title: { key: 'plugins.scm.forge.github.actions.wait.pull-request-checks-v1', fallback: 'Wait for GitHub pull request checks' },
      description: 'Observes an admitted GitHub checks source checkpoint. Cancellation and timeout stop observation only.',
      surfaces: ['plugin', 'cli', 'mcp', 'agent'], inputSchema: GITHUB_CHECKS_WAIT_INPUT_SCHEMA, resultSchema: GITHUB_CHECKS_WAIT_RESULT_SCHEMA,
      hostAccess: ['automation-event-checkpoint-storage'], run: waitGithubChecksSource,
    },
    [GITHUB_CHECKS_NOW_ACTION_ID]: {
      title: { key: 'plugins.scmGithub.text.runCheckNow', fallback: 'Run check now' },
      description: 'Reads one saved pull request checks trigger’s current status from GitHub once and starts its Run if the status matches. Repeat the trigger’s own credentialRef.',
      surfaces: ['plugin', 'ui', 'agent', 'mcp', 'cli'], dangerLevel: 'writesLocal', changesAccount: true,
      // The App's own button says what it starts, so a person's press there is the decision.
      confirmation: { title: { key: 'plugins.scmGithub.text.runCheckNow', fallback: 'Run check now' } },
      confirmationWhen: { presentUserUi: false },
      inputSchema: GITHUB_CHECKS_NOW_INPUT_SCHEMA, resultSchema: GITHUB_CHECKS_NOW_RESULT_SCHEMA,
      hostAccess: ['github-api', GITHUB_CONNECTED_ACCOUNT_PURPOSE],
      connectedAccountPurposeBindings: [{ path: 'credentialRef', purpose: GITHUB_CONNECTED_ACCOUNT_PURPOSE }],
      run: checkGithubPullRequestChecksNow,
    },
    [GITHUB_CHECKS_SETUP_ACTION_ID]: {
      title: { key: 'plugins.scmGithub.text.setUpGithubPullRequestChecks', fallback: 'Set up GitHub pull request checks' },
      description: 'Binds checks observation to the chosen pull request head and all or required checks.',
      surfaces: ['plugin', 'ui', 'agent'],
      inputSchema: {
        type: 'object', additionalProperties: false,
        properties: { credentialRef: GITHUB_CREDENTIAL_SELECTION_SCHEMA, repository: GITHUB_REPOSITORY_INPUT_SCHEMA, checks: GITHUB_CHECKS_SOURCE_SCHEMA },
        required: ['credentialRef', 'repository', 'checks'],
      },
      inputHints: { fields: [...GITHUB_REPOSITORY_SETUP_INPUT_HINTS.fields, {
        path: 'checks.pullRequestNumber', title: { key: 'plugins.scmGithub.text.pullRequestNumber', fallback: 'Pull request number' }, widget: 'integer', required: true,
      }, {
        path: 'checks.headSha', title: { key: 'plugins.scmGithub.text.headCommitSha', fallback: 'Head commit SHA' }, widget: 'text', required: true,
      }, {
        path: 'checks.selection', title: { key: 'plugins.scmGithub.text.checksToWatch', fallback: 'Checks to watch' }, widget: 'select', required: true,
        options: GITHUB_CHECKS_SOURCE_SCHEMA.properties.selection.enum.map(value => ({
          value, label: value === 'all' ? { key: 'plugins.scmGithub.text.allChecks', fallback: 'All checks' } : { key: 'plugins.scmGithub.text.requiredChecks', fallback: 'Required checks' },
        })),
      }] },
      resultSchema: createPluginEventAutomationSetupResultV1JsonSchema(GITHUB_AUTOMATION_REPOSITORY_SOURCE_CONTRACT_VERSION, GITHUB_CHECKS_SOURCE_CONFIG_SCHEMA),
      hostAccess: ['github-api', GITHUB_CONNECTED_ACCOUNT_PURPOSE],
      connectedAccountPurposeBindings: [{ path: 'credentialRef', purpose: GITHUB_CONNECTED_ACCOUNT_PURPOSE }],
      run: setupGithubPullRequestChecksSource,
    },
    [GITHUB_AUTOMATION_REPOSITORY_SETUP_ACTION_ID]: {
      title: { key: 'plugins.scmGithub.text.watchAGithubRepository', fallback: 'Watch a GitHub repository' },
      description: 'Start an automation when something happens in this repository.',
      surfaces: ['plugin', 'ui', 'agent', 'mcp', 'cli'],
      dangerLevel: 'safe',
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          credentialRef: GITHUB_CREDENTIAL_SELECTION_SCHEMA,
          repository: GITHUB_REPOSITORY_INPUT_SCHEMA,
        },
        required: ['repository'],
      },
      inputHints: GITHUB_REPOSITORY_SETUP_INPUT_HINTS,
      resultSchema: GITHUB_AUTOMATION_REPOSITORY_SETUP_RESULT_SCHEMA,
      hostAccess: ['github-api', GITHUB_CONNECTED_ACCOUNT_PURPOSE],
      connectedAccountPurposeBindings: [{
        path: 'credentialRef',
        purpose: GITHUB_CONNECTED_ACCOUNT_PURPOSE,
      }],
      run: setupGithubRepositoryEventSource,
    },
    [GITHUB_DEPLOYMENT_REVIEW_SETUP_ACTION_ID]: {
      title: { key: 'plugins.scmGithub.text.setUpGithubDeploymentReviewEventSource', fallback: 'Set up GitHub deployment review Event source' },
      description: 'Resolves one repository, exact Connected Account and monitoring Machine through the existing repository setup owner.',
      surfaces: ['plugin', 'ui', 'agent', 'mcp', 'cli'], dangerLevel: 'safe',
      inputSchema: githubCredentialInputSchema({ repository: GITHUB_REPOSITORY_INPUT_SCHEMA,
        deploymentReview: GithubDeploymentMonitoringSetupSelectionV1Schema.jsonSchema }, ['repository']),
      // The declared nativeServicePath gives this existing chooser an exact
      // native-service option alongside its qualified Connected Accounts.
      inputHints: { fields: [...GITHUB_REPOSITORY_SETUP_INPUT_HINTS.fields, {
        // The Event editor owns placement and already has a Watcher picker.
        path: 'deploymentReview.monitoringMachineId',
        title: { key: 'plugins.scmGithub.text.deploymentWatchMachine', fallback: 'Monitoring Machine' },
        widget: 'text',
        visibleWhenContextSlot: 'moreSettings',
      }, {
        path: 'deploymentReview.deliveryMode',
        title: { key: 'plugins.scmGithub.text.deploymentWatchDelivery', fallback: 'Delivery mode' },
        widget: 'select',
        defaultValue: 'automatic',
        options: [
          { value: 'automatic', label: { key: 'plugins.scmGithub.text.deploymentWatchAutomatic', fallback: 'Automatic' } },
          { value: 'webhook', label: { key: 'plugins.scmGithub.text.deploymentWatchWebhookOnly', fallback: 'Webhook only' } },
          { value: 'polling', label: { key: 'plugins.scmGithub.text.deploymentWatchPollingOnly', fallback: 'Polling only' } },
        ],
      }, {
        path: 'deploymentReview.pollingIntervalMs',
        title: { key: 'plugins.scmGithub.text.deploymentWatchPollingIntervalMs', fallback: 'Polling interval (ms)' },
        description: { key: 'plugins.scmGithub.text.deploymentWatchPollingFloor', fallback: 'GitHub may require a longer interval.' },
        widget: 'integer',
        visibleWhen: { op: 'not', predicate: { op: 'eq', path: 'deploymentReview.deliveryMode', value: 'webhook' } },
      }] },
      resultSchema: createPluginEventAutomationSetupResultV1JsonSchema(GITHUB_AUTOMATION_REPOSITORY_SOURCE_CONTRACT_VERSION, GITHUB_DEPLOYMENT_SOURCE_CONFIG_SCHEMA),
      hostAccess: ['github-api', GITHUB_CONNECTED_ACCOUNT_PURPOSE],
      connectedAccountPurposeBindings: [{ path: 'credentialRef', nativeServicePath: 'nativeService', purpose: GITHUB_CONNECTED_ACCOUNT_PURPOSE }],
      run: setupGithubDeploymentReviewEventSource,
    },
    [GITHUB_AUTOMATION_REPOSITORY_BASELINE_RESET_ACTION_ID]: {
      title: { key: 'plugins.scmGithub.text.startANewGithubRepositoryEventBaseline', fallback: 'Start a new GitHub repository Event baseline' },
      description: 'Explicitly replaces a GitHub Event history gap with an authenticated current-head baseline. Events in the gap are not replayed.',
      surfaces: ['plugin', 'ui', 'agent', 'mcp'],
      inputSchema: PluginEventAutomationHistoryGapResetActionInputV1JsonSchema,
      resultSchema: PluginEventAutomationHistoryGapResetActionResultV1JsonSchema,
      hostAccess: ['github-api', GITHUB_CONNECTED_ACCOUNT_PURPOSE, 'automation-event-checkpoint-storage'],
      dangerLevel: 'safe',
      run: resetGithubRepositoryEventHistoryGap,
    },
    [GITHUB_CHANNEL_ACTION_IDS.connectionTest]: {
      inputSchema: providers.operations.connectionTest.declaration.input.schema.jsonSchema,
      resultSchema: providers.operations.connectionTest.declaration.resultSchema.jsonSchema,
      title: { key: 'plugins.scm.forge.github.actions.github.inspect-connection', fallback: 'Test GitHub Channel connection' },
      description: 'Tests the selected GitHub Channel connection.',
      surfaces: providers.operations.connectionTest.declaration.surfaces,
      hostAccess: ['github-api', GITHUB_CONNECTED_ACCOUNT_PURPOSE],
      connectedAccountPurposeBindings: [{
        path: 'credentialRef',
        purpose: GITHUB_CONNECTED_ACCOUNT_PURPOSE,
      }],
      dangerLevel: providers.operations.connectionTest.declaration.dangerLevel,
      run: testGithubChannelConnection,
    },
    [GITHUB_CHANNEL_ACTION_IDS.endpointResolve]: {
      inputSchema: providers.operations.endpointResolve.declaration.input.schema.jsonSchema,
      resultSchema: providers.operations.endpointResolve.declaration.resultSchema.jsonSchema,
      title: { key: 'plugins.scm.forge.github.actions.github.choose-thread', fallback: 'Resolve GitHub issue or pull request' },
      description: 'Resolves a GitHub issue or pull request destination.',
      surfaces: providers.operations.endpointResolve.declaration.surfaces,
      hostAccess: ['github-api', GITHUB_CONNECTED_ACCOUNT_PURPOSE],
      connectedAccountPurposeBindings: [{
        path: 'credentialRef',
        purpose: GITHUB_CONNECTED_ACCOUNT_PURPOSE,
      }],
      dangerLevel: providers.operations.endpointResolve.declaration.dangerLevel,
      run: resolveGithubChannelEndpoint,
    },
    [GITHUB_CHANNEL_ACTION_IDS.principalResolve]: {
      inputSchema: providers.operations.principalResolve.declaration.input.schema.jsonSchema,
      resultSchema: providers.operations.principalResolve.declaration.resultSchema.jsonSchema,
      title: { key: 'plugins.scm.forge.github.actions.github.inspect-principal', fallback: 'Resolve GitHub principal' },
      description: 'Resolves a GitHub principal for the selected repository.',
      surfaces: providers.operations.principalResolve.declaration.surfaces,
      hostAccess: ['github-api', GITHUB_CONNECTED_ACCOUNT_PURPOSE],
      connectedAccountPurposeBindings: [{
        path: 'credentialRef',
        purpose: GITHUB_CONNECTED_ACCOUNT_PURPOSE,
      }],
      dangerLevel: providers.operations.principalResolve.declaration.dangerLevel,
      run: resolveGithubChannelPrincipal,
    },
    [GITHUB_CHANNEL_ACTION_IDS.observationsPoll]: {
      inputSchema: providers.operations.observationsPoll.declaration.input.schema.jsonSchema,
      resultSchema: providers.operations.observationsPoll.declaration.resultSchema.jsonSchema,
      title: 'Poll GitHub issue comments',
      description: 'Polls the selected GitHub issue or pull request for new comments.',
      surfaces: providers.operations.observationsPoll.declaration.surfaces,
      hostAccess: ['github-api', GITHUB_CONNECTED_ACCOUNT_PURPOSE],
      connectedAccountPurposeBindings: [{
        path: 'credentialRef',
        purpose: GITHUB_CONNECTED_ACCOUNT_PURPOSE,
      }],
      dangerLevel: providers.operations.observationsPoll.declaration.dangerLevel,
      run: pollGithubChannelObservations,
    },
    [GITHUB_CHANNEL_ACTION_IDS.messageDeliver]: {
      inputSchema: providers.operations.messageDeliver.declaration.input.schema.jsonSchema,
      resultSchema: providers.operations.messageDeliver.declaration.resultSchema.jsonSchema,
      title: 'Deliver GitHub issue or pull-request comment',
      description: 'Delivers a comment to the selected GitHub issue or pull request.',
      surfaces: providers.operations.messageDeliver.declaration.surfaces,
      hostAccess: ['github-api', GITHUB_CONNECTED_ACCOUNT_PURPOSE],
      connectedAccountPurposeBindings: [{
        path: 'credentialRef',
        purpose: GITHUB_CONNECTED_ACCOUNT_PURPOSE,
      }],
      dangerLevel: providers.operations.messageDeliver.declaration.dangerLevel,
      run: deliverGithubChannelMessage,
    },
  },
  webhooks: {
    [GITHUB_WEBHOOK_CONTRIBUTION_ID]: {
      title: 'GitHub webhook delivery',
      description: 'Receives verified GitHub webhook deliveries.',
      verifier: { kind: 'github_hmac_sha256_v1', routing: 'accountEndpoint' },
      handlerAction: { localId: GITHUB_WEBHOOK_ACTION_ID },
    },
    [GITHUB_APP_WEBHOOK_CONTRIBUTION_V1.localId]: {
      title: 'Home GitHub App webhook delivery',
      description: 'Receives verified deliveries for a Home GitHub App installation.',
      verifier: { kind: 'github_hmac_sha256_v1', routing: 'providerInstallation' },
      handlerAction: { localId: GITHUB_WEBHOOK_ACTION_ID },
    },
  },
  notifications: {
    [GITHUB_DEPLOYMENT_REVIEW_CATEGORY_ID]: { kind: 'approval', title: { key: 'plugins.scmGithub.text.deploymentReviews', fallback: 'Deployment reviews' },
      description: { key: 'plugins.scmGithub.text.pendingGithubDeploymentReviewsOpenTheReview', fallback: 'Pending GitHub deployment reviews. Open the review before allowing or denying.' },
      eventIds: ['automation/deployment-review-v1'],
      // No page override: both buttons open this notice's exact admitted locator.
      buttons: [
        { id: 'allow', label: { key: 'plugins.github.deploymentReview.allow', fallback: 'Allow' }, effect: { kind: 'open' } },
        { id: 'deny', label: { key: 'plugins.github.deploymentReview.deny', fallback: 'Deny' }, effect: { kind: 'open' } },
      ],
    },
  },
  events: automationEvents,
  backgroundServices: [{
    declaration: {
      id: GITHUB_AUTOMATION_REPOSITORY_EVENT_BACKGROUND_SERVICE_ID,
      title: 'GitHub repository Event observer',
    },
    runner: runGithubAutomationEventObserver,
  }],
  scmHostingProviders: {
    [GITHUB_SCM_HOSTING_PROVIDER_LOCAL_ID]: {
      declaration: {
        title: 'GitHub',
        description: { key: 'plugin.scmGithub.hosting', fallback: 'GitHub Cloud and configured GitHub Enterprise repositories.' },
        kind: 'github',
        capabilities: ['detect', 'clone', 'fetch', 'push', 'pullRequest'],
        authService: GITHUB_CONNECTED_ACCOUNT_ID,
        operationActions: GITHUB_HOSTING_OPERATION_ACTION_IDS_V1,
        resolveRefAction: GITHUB_OVERVIEW_TARGET_ACTION_ID,
        projectReadinessAction: GITHUB_PROJECT_READINESS_ACTION_ID_V1,
      },
      runtime: {
        adapter: Object.freeze({
          routing: githubHostingProviderAdapter,
          pullRequests: githubPullRequestAdapter,
          pullRequestCheckout: githubPullRequestAdapter,
          repositoryPublishing: githubRepositoryProvisioningAdapter,
          repositoryClone: githubRepositoryProvisioningAdapter,
        }),
      },
    },
  },
  connectedAccountDescriptors: {
    [GITHUB_CONNECTED_ACCOUNT_ID]: {
      declaration: {
        title: { key: 'plugins.scmGithub.text.githubAccount', fallback: 'GitHub account' },
        ui: { iconResourceId: 'service-mark', shortName: 'GitHub' },
        description: { key: 'plugins.scmGithub.text.githubAccountUsedForRepositoryAndPull', fallback: 'GitHub account used for repositories, pull requests, Actions and Releases.' },
        authentication: {
          native: { systemTool: 'gh' },
          account: { artifactId: 'github-account-runtime', exportName: 'activate' },
          defaultModeId: 'fine-grained-pat',
          modes: [{
            id: 'copilot-device',
            kind: 'oauthDeviceCode',
            title: { key: 'plugins.scmGithub.text.copilotDeviceSignIn', fallback: 'Copilot device sign-in' },
            outcomeReconciliation: 'none',
            accessOnlyExport: { contractVersion: CONNECTED_ACCOUNT_ACCESS_ONLY_EXPORT_CONTRACT_V1, accessTokenKey: GITHUB_TOKEN_CREDENTIAL_KEY,
              // GitHub gives an expiry only where the registered app asks for one.
              expiresAtMsKey: 'expiresAtMs', expiryOptional: true, metadataKeys: ['credentialKind'] },
            clientConfiguration: { clientIdFieldId: 'clientId', scopesFieldId: 'scopes' },
            configuration: { scope: 'account', changeBehavior: 'reconnect', fields: [
              { id: 'clientId', title: { key: 'bundledPlugins.shared.oauthClientId', fallback: 'OAuth client ID' }, schema: { type: 'string' }, required: false, secret: false },
              { id: 'scopes', title: { key: 'plugins.scmGithub.text.oauthScopes', fallback: 'OAuth scopes' }, schema: { type: 'string' }, required: false, secret: false },
            ] },
          }, {
            id: 'copilot-token',
            kind: 'manual',
            title: { key: 'plugins.scmGithub.text.copilotCompatibleGithubToken', fallback: 'Copilot-compatible GitHub token' },
            outcomeReconciliation: 'none',
            credentialOrigin: 'authentication',
            directExport: { contractVersion: CONNECTED_ACCOUNT_DIRECT_EXPORT_CONTRACT_V1 },
            fields: [{ id: 'token', title: { key: 'plugins.scmGithub.text.githubToken', fallback: 'GitHub token' }, secret: true,
              description: { key: 'plugins.scmGithub.text.aFineGrainedPersonalTokenWithCopilot', fallback: 'A fine-grained personal token with Copilot Requests permission, OAuth token, or GitHub App user token.' },
              schema: { type: 'string', minLength: 1 } }],
          }, {
            id: 'fine-grained-pat',
            kind: 'manual',
            setup: {
              // GitHub fills its form from these; the person can still change every choice before generating.
              // https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens
              url: 'https://github.com/settings/personal-access-tokens/new?name=Happier&contents=write&pull_requests=write&issues=write&actions=write&statuses=write&repository_hooks=write',
              checklist: [{ key: 'plugins.scmGithub.text.generateAFineGrainedPersonalAccessToken', fallback: 'Generate a [fine-grained personal access token] and choose its resource owner, repositories, and expiration.' }, { key: 'plugins.scmGithub.text.thePermissionsHappierUsesAreAlreadyChosen', fallback: 'The permissions Happier uses are already chosen; remove any you do not want. An organization may require approval.' }, { key: 'bundledPlugins.shared.copyTheGeneratedTokenAndPasteIt', fallback: 'Copy the generated token and paste it here.' }],
              createKeyTitle: { key: 'plugins.scmGithub.text.openGithubFineGrainedTokens', fallback: 'Open GitHub fine-grained tokens' },
            },
            credentialOrigin: 'authentication',
            directExport: { contractVersion: CONNECTED_ACCOUNT_DIRECT_EXPORT_CONTRACT_V1 },
            title: { key: 'plugins.scmGithub.text.fineGrainedPersonalAccessToken', fallback: 'Fine-grained personal access token' },
            outcomeReconciliation: 'none',
            fields: [{
              id: 'token',
              title: { key: 'plugins.scmGithub.text.fineGrainedPersonalAccessToken', fallback: 'Fine-grained personal access token' },
              description: { key: 'plugins.scmGithub.text.aGithubFineGrainedPersonalAccessToken', fallback: 'A GitHub fine-grained personal access token with access to the repositories you use in Happier.' },
              schema: { type: 'string', minLength: 1 },
              secret: true,
            }],
          }, {
            id: GITHUB_CHANNEL_APP_CONNECTED_ACCOUNT_MODE_ID,
            kind: 'manual',
            purposeUse: {
              purpose: GITHUB_CONNECTED_ACCOUNT_PURPOSE,
              actions: [...Object.values(GITHUB_CHANNEL_ACTION_IDS), GITHUB_WEBHOOK_COMMENT_PERMISSION_ACTION_ID],
              refusal: {
                code: 'github_account_access_required',
                message: {
                  key: 'plugins.scm.forge.github.failure.github_account_access_required',
                  fallback: 'Connect a GitHub account that can read this repository.',
                },
              },
            },
            title: { key: 'plugins.scmGithub.text.githubAppInstallation', fallback: 'GitHub App installation' },
            outcomeReconciliation: 'none',
            fields: [{
              id: 'installationId', title: { key: 'plugins.scmGithub.text.teamInstallationId', fallback: 'Team installation ID' }, secret: false,
              description: { key: 'plugins.scmGithub.text.getTheInstallationRecordIdFromYour', fallback: 'Get the installation record ID from your Happier Team administrator.' },
              schema: { type: 'string', minLength: 1 },
            }, {
              id: 'repositoryId', title: { key: 'plugins.scmGithub.text.githubRepositoryId', fallback: 'GitHub repository ID' }, secret: false,
              description: { key: 'plugins.scmGithub.text.enterTheNumericGithubIdForThe', fallback: 'Enter the numeric GitHub ID for the repository this Channel will use.' },
              schema: { type: 'string', pattern: '^[1-9][0-9]*$' },
            }],
            configuration: { scope: 'account', changeBehavior: 'reconnect', fields: [{
              id: 'installationId', title: { key: 'plugins.scmGithub.text.teamInstallationId', fallback: 'Team installation ID' }, secret: false, required: false,
              schema: { type: 'string', minLength: 1 },
            }, {
              id: 'repositoryId', title: { key: 'plugins.scmGithub.text.githubRepositoryId', fallback: 'GitHub repository ID' }, secret: false, required: false,
              schema: { type: 'integer', minimum: 1 },
            }] },
          }, {
            id: 'native-import',
            kind: 'manual',
            setup: {
              url: 'https://cli.github.com/manual/gh_auth_login',
              checklist: [{ key: 'plugins.scmGithub.text.onTheComputerYouWillImportFrom', fallback: 'On the computer you will import from, run gh auth login and complete the GitHub sign-in.' }, { key: 'plugins.scmGithub.text.chooseThatComputerInHappierToImport', fallback: 'Choose that computer in Happier to import its saved GitHub CLI login.' }],
              createKeyTitle: { key: 'plugins.scmGithub.text.readGithubCliLoginInstructions', fallback: 'Read GitHub CLI login instructions' },
            },
            credentialOrigin: 'native_import',
            directExport: { contractVersion: CONNECTED_ACCOUNT_DIRECT_EXPORT_CONTRACT_V1 },
            title: { key: 'plugins.scmGithub.text.importGithubCliLogin', fallback: 'Import GitHub CLI login' },
            outcomeReconciliation: 'none',
            fields: [{
              id: 'source',
              title: { key: 'bundledPlugins.shared.source', fallback: 'Source' },
              description: { key: 'plugins.scmGithub.text.saveThisMachinesGithubCliLoginAs', fallback: 'Save this machine’s GitHub CLI login as a connected GitHub account in Happier.' },
              schema: { type: 'string', enum: ['native'] },
              secret: false,
              default: 'native',
              presentation: { control: 'select', options: [{ value: 'native', title: { key: 'plugins.scmGithub.text.githubCliLogin', fallback: 'GitHub CLI login' } }] },
            }],
          }],
        },
        accountStatusConsent: {
          notice: {
            key: 'connectedServices.accountStatusConsent.githubCopilotNotice',
            fallback: 'Uses your GitHub account in Copilot CLI to read Copilot usage limits.',
          },
          learnMoreUrl: 'https://docs.github.com/en/copilot',
        },
        capabilities: ['scmHostingToken'],
      },
      runtime: githubConnectedAccountRuntime,
      accountRuntime: githubAccountCredentialRuntime,
    },
  },
  contributesTo: {
    [TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1]: {
      [TRIAGE_SOURCES_CONTRIBUTION_POINT_ID_V1]: {
        [GITHUB_TRIAGE_CONTRIBUTION_LOCAL_ID_V1]: sources.contribute({
          descriptor: {
            ...GITHUB_TRIAGE_SOURCE_DESCRIPTOR_V1,
            assignmentEventId: Object.entries(automationEvents).find(([, event]) =>
              event.declaration.automation?.source?.assignment !== undefined)?.[0],
          },
          operations: {
            create: sources.operations.create.bind(GITHUB_TRIAGE_ACTION_IDS_V1.create),
            edit: sources.operations.edit.bind(GITHUB_TRIAGE_ACTION_IDS_V1.edit),
            transition: sources.operations.transition.bind(GITHUB_TRIAGE_ACTION_IDS_V1.transition),
            listCreationPlaces: sources.operations.listCreationPlaces.bind(GITHUB_TRIAGE_ACTION_IDS_V1.listCreationPlaces),
            listScopeUnits: sources.operations.listScopeUnits.bind(GITHUB_TRIAGE_ACTION_IDS_V1.listScopeUnits),
            listInstances: sources.operations.listInstances
              .bind(GITHUB_TRIAGE_ACTION_IDS_V1.listInstances),
            scan: sources.operations.scan.bind(GITHUB_TRIAGE_ACTION_IDS_V1.scan),
            resolveResource: sources.operations.resolveResource.bind(GITHUB_TRIAGE_ACTION_IDS_V1.resolveResource),
            readAttention: sources.operations.readAttention.bind(GITHUB_TRIAGE_ACTION_IDS_V1.readAttention),
            get: sources.operations.get.bind(GITHUB_TRIAGE_ACTION_IDS_V1.get),
            linkSession: sources.operations.linkSession.bind(GITHUB_TRIAGE_ACTION_IDS_V1.linkSession),
            readSessionLinks: sources.operations.readSessionLinks.bind(GITHUB_TRIAGE_ACTION_IDS_V1.readSessionLinks),
            readFixPullRequests: sources.operations.readFixPullRequests.bind(GITHUB_TRIAGE_ACTION_IDS_V1.readFixPullRequests),
            readPullRequestStatus: sources.operations.readPullRequestStatus
              .bind(GITHUB_TRIAGE_ACTION_IDS_V1.readPullRequestStatus),
            prepareReviewWorkspace: sources.operations.prepareReviewWorkspace
              .bind(GITHUB_TRIAGE_ACTION_IDS_V1.prepareReviewWorkspace),
            verifyReviewWorkspace: sources.operations.verifyReviewWorkspace
              .bind(GITHUB_TRIAGE_ACTION_IDS_V1.verifyReviewWorkspace),
          },
          surfaces: { detail: { renderer: GITHUB_TRIAGE_DETAIL_RENDERER_ID_V1 } },
        }),
      },
    },
    [CHANNELS_PLUGIN_ID]: {
      [CONVERSATION_PROVIDERS_CONTRIBUTION_POINT_ID_V1]: {
        [GITHUB_CHANNEL_PROVIDER_CONTRIBUTION_ID]: providers.contribute({
          descriptor: { v: 1, displayName: 'GitHub', description: { key: 'channels.github.provider.description', fallback: 'Comments on issues and pull requests. You need a GitHub account with access to the repository.' }, pullRequests: GITHUB_CHANNEL_PULL_REQUESTS },
          operations: {
            setup: providers.operations.setup.bind(GITHUB_CHANNEL_ACTION_IDS.setup),
            connectionTest: providers.operations.connectionTest.bind(GITHUB_CHANNEL_ACTION_IDS.connectionTest),
            endpointResolve: providers.operations.endpointResolve.bind(GITHUB_CHANNEL_ACTION_IDS.endpointResolve),
            principalResolve: providers.operations.principalResolve.bind(GITHUB_CHANNEL_ACTION_IDS.principalResolve),
            observationsPoll: providers.operations.observationsPoll.bind(GITHUB_CHANNEL_ACTION_IDS.observationsPoll),
            messageDeliver: providers.operations.messageDeliver.bind(GITHUB_CHANNEL_ACTION_IDS.messageDeliver),
          },
        }),
      },
    },
  },
  setup: setupGithubPluginGeneration,
  });
  const declaredPlugin: GithubPlugin = plugin;
  return declaredPlugin;
}

export const githubPlugin = createGithubPlugin();
