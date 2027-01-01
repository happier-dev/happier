import { PluginMachineMaterializationExecutionOriginV1Schema } from '@happier-dev/protocol/machines/administration/pluginMachineExecutionOriginV1';
import { TriageConfiguredSourceInstanceV1Schema, TriageSourceDescriptorV1Schema } from '@happier-dev/triage-protocol/v1';
import { createPluginTestkit, type PluginTestkit } from '@happier-dev/plugin-sdk/testing';
import type { PluginInvocationContext, PluginServices } from '@happier-dev/plugin-sdk';
import { createActionExecutor } from '@happier-dev/protocol/actions';
import {
  AutomationRunCauseSchema,
  AutomationSourceSelectorIdV1Schema,
  AutomationTriggerIdSchema,
  deriveAutomationOccurrenceKeyV1,
  PluginJsonValueV2Schema,
  TargetActionApprovalRequestV1Schema,
  type TargetActionApprovalRequestV1,
} from '@happier-dev/protocol';
import { sealAutomationTriggerDefinitionStoredEnvelopeV1 } from '@happier-dev/protocol/automations/automationTriggerDefinitionStoredContent';
import { PluginPortableReleaseManifestV1Schema } from '@happier-dev/protocol/plugins/availability/v1';
import { createDaemonExternalActionContributedInvoker, createDaemonExternalActionContributedApprovalReplay } from '@/daemon/externalActions/createDaemonExternalActionContributedInvoker';
import { createDaemonApprovalExecutionOriginCurrentness, createDaemonExternalActionTargetResolver } from '@/daemon/externalActions/daemonExternalActionTargetResolver';
import { createExternalActionRuntime } from '@/daemon/externalActions/externalActionRuntime.testkit';
import { createTargetActionCurrentIntentAdapter } from '@/session/actions/approvals/targetActionCurrentIntent';
import { normalizePluginManifestV2 } from '@/plugins/manifest/normalize';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { buildPluginContributionRegistry } from '@/plugins/projection/registry/normalize/package';
import type { LoadedPlugin } from '@/plugins/discovery/load/installed';
import type { PluginRuntimeRegistryLease } from '@/plugins/runtime/reload/controller';
import { createPluginRuntimeOccurrenceId } from '@/plugins/runtime/runtimeSlots';
import { createTargetActionInvocationRegistry } from '@/plugins/runtime/invocation/targetActionRegistry';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { createCommittedContributedActionSchemaReader, projectDaemonContributedActionDefinition } from '@/plugins/runtime/invocation/actions/createCommittedContributedActionDeps';
import { createUnavailablePluginInvocationServiceBinding } from '@/plugins/runtime/invocation/services/factory';

import { GITHUB_AUTOMATION_EVENT_LOCAL_IDS } from '../../../../../packages/plugins/scm-github/src/githubAutomationEvents';
import { githubChecksSourceInstanceId, projectGithubChecksSourceEvents } from '../../../../../packages/plugins/scm-github/src/observations/githubChecksSource';
import { projectGithubChecksCountsSurface } from '../../../../../packages/plugins/scm-github/src/triage/checks';
import { normalizeGithubWebhookDelivery } from '../../../../../packages/plugins/scm-github/src/observations/githubWebhookNormalization';
import { GITHUB_PULL_REQUEST_RESPONSE, GITHUB_REPOSITORY_RESPONSE } from '../../../../../packages/plugins/scm-github/src/triage/__fixtures__/githubResponses';
import { activate, activateAccount } from '../../../../../packages/plugins/scm-github/src/activate';
import { PLUGIN_MANIFEST as GITHUB_MANIFEST } from '../../../../../packages/plugins/scm-github/src/manifest';
import { GITHUB_TRIAGE_SOURCE_DESCRIPTOR_V1 } from '../../../../../packages/plugins/scm-github/src/triage/contribution';
import { createGithubCheckPublicationFixture } from '../../../../../packages/plugins/scm-github/src/triage/testkit/githubCheckPublication.test-support';
import { CONFIGURED_ACCOUNT, configuredInstance, pullRequestBody } from '../../../../../packages/plugins/scm-github/src/triage/testkit/githubMutation.test-support';
import { PLUGIN_MANIFEST as TRIAGE_MANIFEST, TRIAGE_PLUGIN, TRIAGE_SOURCES_CONTRIBUTION_POINT_REF_V1 } from '../../../../../packages/plugins/triage/src/manifest';
import { createTestkitCorpusCollections } from '../../../../../packages/plugins/triage/src/corpus/testkit/corpusCollections.test-support';
import { toCorpusStoredValue } from '../../../../../packages/plugins/triage/src/corpus/collections/rowCodec';
import { CORPUS_SOURCE_INSTANCE_LIFECYCLE } from '../../../../../packages/plugins/triage/src/corpus/collections/ids';

export function buildWorkflowPullRequestAutomationFixture(input: Readonly<{
  runId: string;
  headSha: string;
  definitionId: string;
  accountId: string;
  directory: string;
  scopeSessionId?: string;
  fork?: boolean;
  checksEvent?: boolean;
  triggerAsks?: boolean;
}>) {
  const { runId, headSha, definitionId, accountId, directory, scopeSessionId, fork, triggerAsks } = input;
  const automationId = 'qa-suite';
  const triggerId = AutomationTriggerIdSchema.parse('github-pr-trigger');
  const repository = GITHUB_REPOSITORY_RESPONSE;
  const headRepository = fork ? {
    ...repository,
    id: repository.id + 1,
    name: 'suite-fork',
    full_name: 'contributor/suite-fork',
    owner: { ...repository.owner, login: 'contributor' },
  } : repository;
  const checksSource = { pullRequestNumber: GITHUB_PULL_REQUEST_RESPONSE.number, headSha, selection: 'all' as const };
  const event = input.checksEvent ? projectGithubChecksSourceEvents({
    repositoryId: String(repository.id), nameWithOwner: repository.full_name,
  }, {
    ...projectGithubChecksCountsSurface({ failed: 1, pending: 0, passed: 0, neutral: 0, unknown: 0 }),
    observation: { ...checksSource, currentHeadSha: headSha, state: 'failed', complete: true, passed: false },
  }).events.find(observation => observation.eventRef.localId === GITHUB_AUTOMATION_EVENT_LOCAL_IDS.checksFailed)
    : normalizeGithubWebhookDelivery({
    eventType: 'pull_request', providerDeliveryId: runId, receivedAtMs: 1,
    rawBody: new TextEncoder().encode(JSON.stringify({
      repository,
      number: GITHUB_PULL_REQUEST_RESPONSE.number,
      action: 'opened',
      pull_request: {
        ...pullRequestBody({ headSha }),
        base: { ...GITHUB_PULL_REQUEST_RESPONSE.base, repo: repository },
        head: { ...GITHUB_PULL_REQUEST_RESPONSE.head, sha: headSha, repo: headRepository },
      },
    })),
  }).automationEvents.find(observation => observation.eventRef.localId === GITHUB_AUTOMATION_EVENT_LOCAL_IDS.pullRequestLifecycle);
  if (!event) throw new Error('Expected the normalized GitHub event');
  const evidence = { v: 1 as const, kind: 'pluginEvent' as const, eventRef: event.eventRef,
    sourceSelectorId: AutomationSourceSelectorIdV1Schema.parse('9d5af559-2c82-4c22-b6a0-ecabce38a631'),
    occurrenceId: event.occurrenceId, occurredAt: 'occurredAtMs' in event ? event.occurredAtMs : event.providerOccurredAtMs ?? 1, payload: PluginJsonValueV2Schema.parse(event.payload) };
  const cause = AutomationRunCauseSchema.parse({ kind: 'trigger', triggerId, triggerRevision: 0, triggerKind: 'pluginEvent',
    occurredAt: evidence.occurredAt, occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId, evidence }),
    evidence: { eventRef: evidence.eventRef, sourceSelectorId: evidence.sourceSelectorId } });
  return {
    automationId,
    triggerId,
    cause,
    ...(scopeSessionId === undefined ? {} : { scopeSessionId }),
    causeWorkDepth: 0 as const,
    definitionEnvelope: JSON.stringify({ t: 'plain', v: { workspace: { directory }, executionTarget: { kind: 'session' },
      workflowTarget: { workflowDefinitionId: definitionId, owner: { kind: 'account', accountId } },
      ...(triggerAsks ? { actionAsks: [triggerId] } : {}),
    } }),
    automationEvidenceEnvelope: JSON.stringify({ t: 'plain', v: evidence }),
    triggerDefinitionEnvelope: JSON.stringify(sealAutomationTriggerDefinitionStoredEnvelopeV1({ mode: 'plain',
      binding: { v: 1, automationId, triggerId, triggerRevision: 0, triggerKind: 'pluginEvent',
        eventRef: evidence.eventRef, sourceSelectorId: evidence.sourceSelectorId },
      definition: { v: 1, sourceInstanceId: input.checksEvent
        ? githubChecksSourceInstanceId(String(repository.id), checksSource) : `github:repository:${repository.id}`,
        defaultApprovalProfileId: triggerAsks ? 'builtin:external_restricted' : null,
        sourceConfig: { v: 1, credentialRef: CONFIGURED_ACCOUNT, repository: { v: 1, repositoryId: String(repository.id),
          owner: repository.owner.login, name: repository.name, nameWithOwner: repository.full_name },
          ...(input.checksEvent ? { checks: checksSource } : {}) },
        displayLabel: repository.full_name, filter: null, maximumObservationAgeMs: null },
    })),
  };
}

export async function createWorkflowPullRequestPublicationTestkit(
  requester: string,
  machineId: string,
  computerOwner?: string,
  serverIdentityId = 'srv_qa-home',
) {
  const provider = createGithubCheckPublicationFixture();
  const github = await createPluginTestkit({ manifest: GITHUB_MANIFEST, module: { activate, activateAccount },
    services: provider.stub.context.services });
  const selected = TriageConfiguredSourceInstanceV1Schema.parse(configuredInstance());
  const { collections, control } = createTestkitCorpusCollections({ accountEncryptionMode: 'plain' });
  const empty = createTestkitCorpusCollections({ accountEncryptionMode: 'plain' }).collections;
  control.sourceInstances.seed(toCorpusStoredValue({
    instanceTag: 'a'.repeat(43), sourceQualifiedId: `${selected.instance.source.pluginId}/${selected.instance.source.localId}`,
    lifecycle: CORPUS_SOURCE_INSTANCE_LIFECYCLE.active, configuredAtMs: 1, configured: selected,
  }));
  const firstInOrder = { ...selected, instance: { ...selected.instance,
    sourceInstanceId: '00000000-0000-4000-8000-000000000001' },
    binding: { ...selected.binding, account: { ...CONFIGURED_ACCOUNT, accountId: 'earlier-configured-account' } },
  };
  control.sourceInstances.seed(toCorpusStoredValue({
    instanceTag: 'b'.repeat(43), sourceQualifiedId: `${selected.instance.source.pluginId}/${selected.instance.source.localId}`,
    lifecycle: CORPUS_SOURCE_INSTANCE_LIFECYCLE.active, configuredAtMs: 0, configured: TriageConfiguredSourceInstanceV1Schema.parse(firstInOrder),
  }));
  // The computer's owner has a GitHub connection too. A Run of the requester must never open it.
  const ownerCorpus = createTestkitCorpusCollections({ accountEncryptionMode: 'plain' });
  ownerCorpus.control.sourceInstances.seed(toCorpusStoredValue({
    instanceTag: 'c'.repeat(43), sourceQualifiedId: `${selected.instance.source.pluginId}/${selected.instance.source.localId}`,
    lifecycle: CORPUS_SOURCE_INSTANCE_LIFECYCLE.active, configuredAtMs: 1, configured: TriageConfiguredSourceInstanceV1Schema.parse({
      ...selected, binding: { ...selected.binding, account: { ...CONFIGURED_ACCOUNT, accountId: 'computer-owner-account' } },
    }),
  }));
  let triage!: PluginTestkit;
  triage = await createPluginTestkit({
    manifest: TRIAGE_MANIFEST, targetedContributionContributors: [github],
    module: { ...TRIAGE_PLUGIN, activateAccount(api) {
      TRIAGE_PLUGIN.activateAccount({ ...api, actions: { register(id, handler, options) {
        api.actions.register(id, (input, context) => {
          const targetedContributions = { observeForSelf: () => ({ readCurrent: async () => {
            const snapshot = triage.readTargetedContributionFixture(TRIAGE_SOURCES_CONTRIBUTION_POINT_REF_V1);
            return { ...snapshot, contributions: snapshot.contributions.map(entry => ({ ...entry, descriptor: TriageSourceDescriptorV1Schema.parse(GITHUB_TRIAGE_SOURCE_DESCRIPTOR_V1) })) };
          }, dispose() {} }) } as unknown as PluginServices['targetedContributions'];
          return handler(input, { ...context, services: { ...context.services, targetedContributions } });
        }, options);
      } } });
    } },
  });
  const manifests = [TRIAGE_MANIFEST, GITHUB_MANIFEST].map(raw => PluginPortableReleaseManifestV1Schema.parse(raw));
  const definitions = manifests.flatMap(manifest => manifest.contributes.actions.map(action => projectDaemonContributedActionDefinition(manifest, action)));
  const list = () => definitions;
  const asks: TargetActionApprovalRequestV1[] = [];
  const invocations: Array<{ action: string; accountId: string }> = [];
  const occurrences = new Map(manifests.map(manifest => [manifest.id, createPluginRuntimeOccurrenceId(manifest.id)]));
  const targets = createTargetActionInvocationRegistry({
    actions: manifests.flatMap(manifest => manifest.contributes.actions.flatMap(declaration => {
      const fixture = manifest.id === GITHUB_MANIFEST.id ? github : triage;
      const handler = fixture.registration('actions', declaration.id);
      if (!handler) return [];
      return [{
        pluginId: manifest.id, pluginVersion: manifest.version, localId: declaration.id,
        occurrenceId: occurrences.get(manifest.id)!,
        sourceCustody: { kind: 'development' as const, registeredRootId: manifest.id },
        definition: declaration,
        // The SDK fixture supplies admitted targeted operations. The registry
        // selects the requesting Account before opening the storage fixture.
        handler: fixture === triage ? (input: Parameters<typeof handler>[0], context: PluginInvocationContext) =>
          triage.invokeAction(declaration.id, input, { surface: context.surface, services: { storage: context.services.storage } }) : handler,
      }];
    })),
    readCurrentPluginOccurrenceId: pluginId => occurrences.get(pluginId) ?? null,
    readMachineLocalDatabaseAgentLevel: async () => undefined,
    resolveAuthorizationFacts: ({ occurrenceId }) => ({
      generation: { targetGeneration: occurrenceId, appliedGeneration: occurrenceId, desiredGeneration: occurrenceId },
      resourceSelections: [], scopedGrants: [], operatingSystemAuthorization: [],
    }),
    resolveHostBinding: async action => ({
      action, serviceBinding: createUnavailablePluginInvocationServiceBinding(action.occurrenceId, 'github-test-binding'),
    }),
    createServices: seed => {
      if (!seed.admittedRequesterAccountId) throw new Error('Requester lost before Action dispatch');
      invocations.push({ action: seed.contribution.id, accountId: seed.admittedRequesterAccountId });
      if (seed.plugin.id !== TRIAGE_MANIFEST.id) return provider.stub.context.services;
      const scoped = seed.admittedRequesterAccountId === requester ? collections
        : seed.admittedRequesterAccountId === computerOwner ? ownerCorpus.collections : empty;
      const storage = { account: { collection: (definition: { id: string }) => {
        if (definition.id === 'source-instances') return scoped.sourceInstances;
        if (definition.id === 'session-links') return scoped.sessionLinks;
        if (definition.id === 'user-marks') return scoped.userMarks;
        throw new Error(`Unexpected Collection ${definition.id}`);
      } } } as unknown as PluginServices['storage'];
      return { ...provider.stub.context.services, storage };
    },
  });
  const loadedPlugins = manifests.map(manifest => ({
    pluginId: manifest.id,
    pluginRootPath: `/plugins/${manifest.id}`,
    manifestPath: `/plugins/${manifest.id}/.happier-plugin/plugin.json`,
    daemonEntryPath: `/plugins/${manifest.id}/daemon.mjs`,
    devDaemonEntryPath: null,
    sourceSpec: { kind: 'path', locator: `/plugins/${manifest.id}`, trustPolicy: 'local_trusted', installPolicy: 'link' },
    manifest: normalizePluginManifestV2(manifest),
  } satisfies LoadedPlugin));
  const normalized = buildPluginContributionRegistry({ loadedPlugins });
  const contributes = createResolvedContributionRegistry({
    actions: normalized.actions.map(entry => ({ ...entry, provenance: 'external', source: { kind: entry.sourceSpec.kind } })),
  });
  const baseRuntime = createExternalActionRuntime();
  const registry = {
    ...baseRuntime,
    executionRealm: 'account' as const,
    contributes,
    declarationContributes: contributes,
    targetActionInvocations: { ...baseRuntime.targetActionInvocations, ...targets },
    readPluginOccurrenceId: (pluginId: string) => occurrences.get(pluginId) ?? null,
    resolveCurrentPluginExecutionOrigin: async (pluginId: string) => PluginMachineMaterializationExecutionOriginV1Schema.parse({
      serverIdentityId, materializationRef: { pluginId, machineId, materializationId: 'qa-test-installation' },
    }),
    resolveCurrentPluginApprovalReplayPlacement: async () => ({ serverId: 'server-1', machineId }),
  };
  const acquireRuntimeRegistryLease = async (): Promise<PluginRuntimeRegistryLease> => ({
    registry, source: 'active', durableRevision: 1, release: async () => {},
  });
  const approvals = new Map<string, TargetActionApprovalRequestV1>();
  const storeRequest = (artifactId: string, request: TargetActionApprovalRequestV1) => {
    approvals.set(artifactId, TargetActionApprovalRequestV1Schema.parse(JSON.parse(JSON.stringify(request))));
  };
  const read = async (artifactId: string) => approvals.get(artifactId) ?? null;
  const artifactIdAt = (index: number) => `qa-approval-${index}`;
  const requestCurrentIntent = createTargetActionCurrentIntentAdapter({
    read,
    create: async request => {
      const artifactId = artifactIdAt(asks.length);
      asks.push(request);
      storeRequest(artifactId, request);
      return { artifactId };
    },
  });
  const credentials = { token: 'fixture', encryption: null };
  const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(),
    listContributedActionDefinitions: list,
    readContributedActionSchemas: createCommittedContributedActionSchemaReader(list),
    invokeContributedAction: createDaemonExternalActionContributedInvoker({ acquireRuntimeRegistryLease, requestCurrentIntent }),
    approvalsGet: ({ artifactId }) => read(artifactId),
    targetActionApprovalReplay: createDaemonExternalActionContributedApprovalReplay({
      credentials, acquireRuntimeRegistryLease,
      isApprovalExecutionOriginCurrent: createDaemonApprovalExecutionOriginCurrentness({
        accountId: requester, machineId, serverId: 'server-1',
        resolveCurrentMachineExecutionOriginContext: async () => ({ machineId, serverIdentityId }),
        resolveTarget: createDaemonExternalActionTargetResolver({ credentials }),
        isAccountCurrent: async () => true,
        listAccountApiTokens: async () => { throw new Error('Native requester has no API token'); },
        isPluginInstalled: async pluginId => occurrences.has(pluginId),
      }),
      targetActionApprovals: {
        targetActionApprovalsGet: ({ artifactId }) => read(artifactId),
        targetActionApprovalsUpdate: async ({ artifactId, request }) => { storeRequest(artifactId, request); return { ok: true }; },
      },
    }),
  });
  return { provider, prepare: executor.prepare, asks, invocations, accountRegistry: registry,
    approve: (index: number, decision: 'approve' | 'reject' = 'approve') => executor.execute('approval.request.decide',
      { artifactId: artifactIdAt(index), decision },
      { surface: 'ui', authority: 'present_user', runtimeAccountId: requester, serverIdentityId, serverId: 'server-1' }),
    dispose: async () => {
      targets.dispose();
      await baseRuntime.dispose();
      await triage.dispose();
      await github.dispose();
    },
  };
}
