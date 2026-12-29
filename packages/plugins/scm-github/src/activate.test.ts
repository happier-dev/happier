import { describe, expect, it } from 'vitest';
import { ConversationProvidersContributionProtocolV1 } from '@happier-dev/channels-protocol/v1';
import { assertConversationProviderContributionV1 } from '@happier-dev/channels-protocol/testing/v1';
import {
  PluginEventAutomationHistoryGapResetActionInputV1JsonSchema,
  PluginEventAutomationHistoryGapResetActionResultV1JsonSchema,
} from '@happier-dev/plugin-sdk/events';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import {
  GITHUB_APP_WEBHOOK_CONTRIBUTION_V1,
  PluginWebhookActionInputSchema,
  PluginWebhookActionResultSchema,
} from '@happier-dev/plugin-sdk/webhooks';

import { activate, activateAccount, collectionMigrations, readManifest } from './daemon.js';
import {
  GITHUB_TRIAGE_ACTION_IDS_V1,
  collectionMigrations as authoredCollectionMigrations,
  GITHUB_TRIAGE_DETAIL_ACTION_IDS_V1,
  GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1,
  PLUGIN_MANIFEST,
} from './manifest.js';
import { GITHUB_AUTOMATION_EVENT_CHECKPOINT_COLLECTION_ID } from './observations/githubAutomationEventCheckpoint.js';
import {
  GITHUB_AUTOMATION_REPOSITORY_BASELINE_RESET_ACTION_ID,
  GITHUB_AUTOMATION_REPOSITORY_EVENT_BACKGROUND_SERVICE_ID,
  GITHUB_AUTOMATION_REPOSITORY_SOURCE_ATTEMPT_ACTION_ID,
  GITHUB_WEBHOOK_ACTION_ID,
  GITHUB_WEBHOOK_CONTRIBUTION_ID,
} from './observations/githubProviderContracts.js';

const GITHUB_CHANNEL_ACTION_IDS = Object.freeze({
  setup: 'github/prepare-repository',
  connectionTest: 'github/inspect-connection',
  endpointResolve: 'github/choose-thread',
  principalResolve: 'github/inspect-principal',
  observationsPoll: 'github/read-comments',
  messageDeliver: 'github/create-comment',
});

const GITHUB_CHANNEL_PROVIDER_OPERATIONS = Object.freeze({
  setup: GITHUB_CHANNEL_ACTION_IDS.setup,
  connectionTest: GITHUB_CHANNEL_ACTION_IDS.connectionTest,
  endpointResolve: GITHUB_CHANNEL_ACTION_IDS.endpointResolve,
  principalResolve: GITHUB_CHANNEL_ACTION_IDS.principalResolve,
  observationsPoll: GITHUB_CHANNEL_ACTION_IDS.observationsPoll,
  messageDeliver: GITHUB_CHANNEL_ACTION_IDS.messageDeliver,
});

const GITHUB_CHANNEL_PROVIDER_ACTIONS = [
  { role: 'setup', localId: GITHUB_CHANNEL_ACTION_IDS.setup },
  { role: 'connectionTest', localId: GITHUB_CHANNEL_ACTION_IDS.connectionTest },
  { role: 'endpointResolve', localId: GITHUB_CHANNEL_ACTION_IDS.endpointResolve },
  { role: 'principalResolve', localId: GITHUB_CHANNEL_ACTION_IDS.principalResolve },
  { role: 'observationsPoll', localId: GITHUB_CHANNEL_ACTION_IDS.observationsPoll },
  { role: 'messageDeliver', localId: GITHUB_CHANNEL_ACTION_IDS.messageDeliver },
] as const;

describe('activate', () => {
  it('serializes one checkpointed-pull provider contribution while retaining webhook reception as generic Webhooks', async () => {
    assertConversationProviderContributionV1(PLUGIN_MANIFEST);
    expect(readManifest()).toEqual(PLUGIN_MANIFEST);
    expect(collectionMigrations).toEqual(authoredCollectionMigrations);
    const testkit = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: { activate, activateAccount } });

    try {
      // Two targeted contributions to two different target plugins: the Channels
      // provider, and the Triage source whose five role-bound Actions this activation also
      // registers. Neither is a second owner of the other's concept.
      expect(PLUGIN_MANIFEST.contributes.targetedPluginContributions).toEqual(
        expect.arrayContaining([{
          id: 'github-repository',
          descriptor: expect.objectContaining({ v: 1, displayName: 'GitHub' }),
          target: { pluginId: 'happier.channels', pointId: 'providers' },
          protocol: { id: 'happier.channels/providers', version: 1 },
          operations: GITHUB_CHANNEL_PROVIDER_OPERATIONS,
        }]),
      );
      expect((PLUGIN_MANIFEST.contributes.targetedPluginContributions ?? [])
        .map((contribution) => (contribution.target as Readonly<{ pluginId: string }>).pluginId)
        .sort())
        .toEqual(['happier.channels', 'happier.triage']);
      expect(testkit.registrations()).toEqual(expect.arrayContaining([
        { family: 'actions', localId: GITHUB_WEBHOOK_ACTION_ID },
        ...Object.values(GITHUB_CHANNEL_ACTION_IDS).map((localId) => ({ family: 'actions' as const, localId })),
        { family: 'actions', localId: 'automation/setup-repository-event-v1' },
        { family: 'actions', localId: GITHUB_AUTOMATION_REPOSITORY_SOURCE_ATTEMPT_ACTION_ID },
        { family: 'actions', localId: GITHUB_AUTOMATION_REPOSITORY_BASELINE_RESET_ACTION_ID },
        // Registered ⇒ declared: the Triage reads reach the host through the same
        // generated activation as every other Action this plugin owns.
        ...Object.values(GITHUB_TRIAGE_ACTION_IDS_V1)
          .map((localId) => ({ family: 'actions' as const, localId })),
        // The source-native detail reads register through the same
        // activation. A declared-but-unregistered detail Action would mount a
        // detail body whose every panel reports a dispatch failure.
        ...Object.values(GITHUB_TRIAGE_DETAIL_ACTION_IDS_V1)
          .map((localId) => ({ family: 'actions' as const, localId })),
        ...Object.values(GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1)
          .map((localId) => ({ family: 'actions' as const, localId })),
      ]));
      expect(PLUGIN_MANIFEST.contributes.webhooks).toEqual(expect.arrayContaining([
        expect.objectContaining({
          id: GITHUB_WEBHOOK_CONTRIBUTION_ID,
          verifier: { kind: 'github_hmac_sha256_v1', routing: 'accountEndpoint' },
          handlerAction: { localId: GITHUB_WEBHOOK_ACTION_ID },
        }),
        expect.objectContaining({
          id: GITHUB_APP_WEBHOOK_CONTRIBUTION_V1.localId,
          verifier: { kind: 'github_hmac_sha256_v1', routing: 'providerInstallation' },
          handlerAction: { localId: GITHUB_WEBHOOK_ACTION_ID },
        }),
      ]));

      const actions = new Map((PLUGIN_MANIFEST.contributes.actions ?? []).map((action) => [action.id, action]));
      expect(actions.get(GITHUB_WEBHOOK_ACTION_ID)).toEqual(expect.objectContaining({
        inputSchema: PluginWebhookActionInputSchema.jsonSchema,
        resultSchema: PluginWebhookActionResultSchema.jsonSchema,
      }));
      for (const { role, localId } of GITHUB_CHANNEL_PROVIDER_ACTIONS) {
        const declaration = ConversationProvidersContributionProtocolV1.operations[role].declaration;
        expect(actions.get(localId)).toEqual(expect.objectContaining({
          resultSchema: declaration.resultSchema.jsonSchema,
          surfaces: declaration.surfaces,
          dangerLevel: declaration.dangerLevel,
        }));
        if (declaration.input.kind === 'protocolDefined') {
          expect(actions.get(localId)?.inputSchema).toEqual(declaration.input.schema.jsonSchema);
        }
      }
      expect(PLUGIN_MANIFEST.contributes.targetedPluginContributions?.[0]?.operations)
        .not.toHaveProperty('webhookReceive');
      expect(PLUGIN_MANIFEST.contributes.targetedPluginContributions?.[0]?.operations)
        .not.toHaveProperty('connectionStop');
      expect(PLUGIN_MANIFEST.contributes.targetedPluginContributions?.[0]?.operations)
        .not.toHaveProperty('deliveryReconcile');
    } finally {
      await testkit.dispose();
    }
  });

  it('registers the manifest-local hosting provider through the generated contribution adapter', async () => {
    const testkit = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: { activate, activateAccount } });

    try {
      expect(testkit.registrations()).toContainEqual({ family: 'scmHostingProviders', localId: 'github' });
      expect(testkit.registration('scmHostingProviders', 'github')).toEqual(expect.objectContaining({
        adapter: expect.any(Object),
      }));
      expect(testkit.registration('scmHostingProviders', 'github')).not.toHaveProperty('auth');
    } finally {
      await testkit.dispose();
    }
  });

  it('declares the single checkpointed-pull Event observer with its provider-owned checkpoint collection', async () => {
    expect((PLUGIN_MANIFEST.hostAccess?.required ?? [])).toContainEqual({
      id: 'automation-event-checkpoint-storage',
      capability: 'storage.account',
      reason: 'Persist one GitHub Event checkpoint per authenticated Automation trigger source.',
      scope: { enabled: true },
    });
    expect(PLUGIN_MANIFEST.contributes.accountCollections).toEqual([
      expect.objectContaining({ id: GITHUB_AUTOMATION_EVENT_CHECKPOINT_COLLECTION_ID }),
    ]);
    expect(PLUGIN_MANIFEST.contributes.backgroundServices).toEqual([{
      id: GITHUB_AUTOMATION_REPOSITORY_EVENT_BACKGROUND_SERVICE_ID,
      title: 'GitHub repository Event observer',
    }]);

    const testkit = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: { activate, activateAccount } });
    try {
      expect(testkit.registrations()).toContainEqual({
        family: 'backgroundServices',
        localId: GITHUB_AUTOMATION_REPOSITORY_EVENT_BACKGROUND_SERVICE_ID,
      });
      expect(testkit.registration('backgroundServices', GITHUB_AUTOMATION_REPOSITORY_EVENT_BACKGROUND_SERVICE_ID))
        .toEqual(expect.any(Function));
    } finally {
      await testkit.dispose();
    }
  });

  it('declares exact Channels provider Action roles plus the Automation setup and explicit history-gap baseline Actions', () => {
    const sourceSetupAction = (PLUGIN_MANIFEST.contributes.actions ?? []).find(
      ({ id }) => id === 'automation/setup-repository-event-v1',
    );
    const channelsSetupAction = (PLUGIN_MANIFEST.contributes.actions ?? []).find(
      ({ id }) => id === GITHUB_CHANNEL_ACTION_IDS.setup,
    );
    const historyGapResetAction = (PLUGIN_MANIFEST.contributes.actions ?? []).find(
      ({ id }) => id === GITHUB_AUTOMATION_REPOSITORY_BASELINE_RESET_ACTION_ID,
    );
    // The built-in Automation form dispatches this provider fact producer;
    // the Action itself has no direct plugin UI destination.
    expect(sourceSetupAction?.surfaces).toEqual(['plugin', 'ui', 'agent', 'mcp', 'cli']);
    expect(sourceSetupAction).toMatchObject({ dangerLevel: 'safe' });
    expect(sourceSetupAction).not.toHaveProperty('confirmation');
    expect(sourceSetupAction).toMatchObject({
      inputHints: {
        fields: [{
          path: 'credentialRef',
          title: expect.objectContaining({ fallback: 'GitHub account' }),
          description: expect.objectContaining({ fallback: 'The GitHub account Happier uses to watch this repository.' }),
          widget: 'select',
          required: true,
          requireExplicitSelection: true,
          connectedAccountOptions: true,
        }, {
          path: 'repository',
          title: expect.objectContaining({ fallback: 'Repository' }),
          description: expect.objectContaining({ fallback: 'Enter the GitHub repository as owner/repository.' }),
          placeholder: expect.objectContaining({ fallback: 'owner/repository' }),
          widget: 'text',
          required: true,
        }],
      },
      connectedAccountPurposeBindings: [{
        path: 'credentialRef',
        purpose: 'github-connected-account',
      }],
    });
    expect(sourceSetupAction).not.toHaveProperty('placement');
    expect(historyGapResetAction).toMatchObject({
      title: expect.objectContaining({ fallback: 'Start a new GitHub repository Event baseline' }),
      // "Catch up" in the trigger's History is the person's own press, and it is the whole answer.
      surfaces: ['plugin', 'ui', 'agent', 'mcp'],
      dangerLevel: 'safe',
      execution: { target: 'daemon' },
      inputSchema: PluginEventAutomationHistoryGapResetActionInputV1JsonSchema,
      resultSchema: PluginEventAutomationHistoryGapResetActionResultV1JsonSchema,
      hostAccess: ['github-api', 'github-connected-account', 'automation-event-checkpoint-storage'],
    });
    // The reset input deliberately remains the strict source-identity triple.
    // Its exact Account is declared on the source and resolved by the host at
    // operation binding time, so the Action cannot use an unrelated selection.
    expect(historyGapResetAction).not.toHaveProperty('connectedAccountPurposeBindings');
    expect(historyGapResetAction).not.toHaveProperty('placement');
    expect(historyGapResetAction).not.toHaveProperty('confirmation');
    // Channels also accepts the machine-native credential; Event enrollment
    // requires an exact Account. Both still resolve through the same purpose.
    expect(channelsSetupAction).toMatchObject({
      inputSchema: { required: ['repository'] },
      connectedAccountPurposeBindings: [{ path: 'credentialRef', purpose: 'github-connected-account' }],
    });
    const actionIds = new Set((PLUGIN_MANIFEST.contributes.actions ?? []).map(({ id }) => id));
    expect([...actionIds]).toEqual(expect.arrayContaining([
      ...Object.values(GITHUB_CHANNEL_ACTION_IDS),
    ]));
    expect(actionIds).toContain('automation/setup-repository-event-v1');
    expect(actionIds).toContain(GITHUB_AUTOMATION_REPOSITORY_SOURCE_ATTEMPT_ACTION_ID);
    expect(actionIds).toContain(GITHUB_AUTOMATION_REPOSITORY_BASELINE_RESET_ACTION_ID);
    const semanticEvents = (PLUGIN_MANIFEST.contributes.events ?? []).filter(
      ({ id }) => id.startsWith('automation/'),
    );
    expect(semanticEvents.map(({ id }) => id).sort()).toEqual([
      'automation/deployment-review-v1',
      'automation/issue-labeled-v1',
      'automation/issue-opened-v1',
      'automation/pull-request-lifecycle-v1',
      'automation/pull-request-merged-v1',
      'automation/pull-request-opened-v1',
      'automation/repository-pushed-v1',
      'automation/pull-request-checks-completed-v1',
      'automation/pull-request-checks-failed-v1',
      'automation/pull-request-checks-passed-v1',
    ].sort());
    const deploymentEvent = semanticEvents.find(({ id }) => id === 'automation/deployment-review-v1');
    expect(deploymentEvent).toMatchObject({ automation: { source: { supportedObservationTransports: ['checkpointedPull', 'durablePush'],
      sourceConfigSchema: { required: ['v', 'credentialRef', 'repository', 'deploymentReview'] } } } });
    const repositoryEvents = semanticEvents.filter(({ id }) => !id.startsWith('automation/pull-request-checks-') && id !== 'automation/deployment-review-v1');
    expect(repositoryEvents).toEqual(repositoryEvents.map((event) => expect.objectContaining({
      kind: 'event',
      payloadSchema: expect.objectContaining({
        type: 'object',
        additionalProperties: false,
      }),
      automation: {
        v: 1,
        eligible: true,
        source: expect.objectContaining({
          sourceContractVersion: 1,
          ...(event.id === 'automation/pull-request-lifecycle-v1' ? {
            scmPullRequestLifecycle: { providerKind: 'github', previewStatusActionRef: {
              pluginId: PLUGIN_MANIFEST.id, localId: GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.pullRequestPreviewStatus,
            } },
          } : {}),
          supportedObservationTransports: ['checkpointedPull', 'durablePush'],
          sourceConfigSchema: expect.objectContaining({
            type: 'object',
            additionalProperties: false,
          }),
          setupActionRef: {
            pluginId: PLUGIN_MANIFEST.id,
            localId: 'automation/setup-repository-event-v1',
          },
          historyGapResetActionRef: {
            pluginId: PLUGIN_MANIFEST.id,
            localId: GITHUB_AUTOMATION_REPOSITORY_BASELINE_RESET_ACTION_ID,
          },
          connectedAccountPurposeBindings: [{
            path: 'credentialRef',
            purpose: 'github-connected-account',
          }],
          webhookContributionRef: {
            pluginId: PLUGIN_MANIFEST.id,
            localId: GITHUB_WEBHOOK_CONTRIBUTION_ID,
          },
        }),
      },
    })));
    for (const event of semanticEvents) {
      const properties = (event.payloadSchema as Readonly<{ properties?: Readonly<Record<string, unknown>> }>).properties;
      expect(properties).not.toHaveProperty('kind');
      expect(properties).not.toHaveProperty('eventId');
      expect(properties).not.toHaveProperty('occurredAtMs');
    }
    // The cold Event projection widens `automation` to an opaque object, so the
    // declared webhook source is read through its published shape.
    const repositoryEventAutomationSource = (repositoryEvents[0]?.automation as
      | Readonly<{ source?: Readonly<{ webhookContributionRef?: unknown }> }>
      | undefined)?.source;
    expect(repositoryEventAutomationSource?.webhookContributionRef).toEqual({
      pluginId: PLUGIN_MANIFEST.id,
      localId: GITHUB_WEBHOOK_CONTRIBUTION_ID,
    });
    expect(sourceSetupAction).toMatchObject({
      hostAccess: ['github-api', 'github-connected-account'],
      resultSchema: expect.objectContaining({
        properties: expect.objectContaining({ sourceConfig: expect.any(Object) }),
      }),
    });
    expect(((sourceSetupAction?.hostAccess ?? []) as readonly string[])
      .filter((id) => id === 'github-connected-account'))
      .toEqual(['github-connected-account']);
    const credentialActions = [
      ...Object.values(GITHUB_CHANNEL_ACTION_IDS),
      'automation/setup-repository-event-v1',
      GITHUB_AUTOMATION_REPOSITORY_SOURCE_ATTEMPT_ACTION_ID,
      GITHUB_AUTOMATION_REPOSITORY_BASELINE_RESET_ACTION_ID,
    ];
    expect((PLUGIN_MANIFEST.hostAccess?.required ?? [])).toContainEqual(expect.objectContaining({
      id: 'github-connected-account',
      capability: 'connectedAccounts',
      scope: {
        serviceRefs: ['github-account'],
        operations: ['select', 'use'],
        materializationKinds: ['httpHeaders'],
      },
    }));
    for (const actionId of credentialActions) {
      expect((PLUGIN_MANIFEST.contributes.actions ?? []).find(({ id }) => id === actionId)?.hostAccess)
        .toContain('github-connected-account');
    }
  });
});
