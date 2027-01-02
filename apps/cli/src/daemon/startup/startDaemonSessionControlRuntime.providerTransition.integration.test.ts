import { checkGuestSessionInstallationRecipientV1, loadInstallationRecipientV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationAuthorizationV1';
import { access, mkdir, mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, it, vi } from 'vitest';
import type { AgentSessionRuntimeEvent } from '@happier-dev/plugin-sdk/agents/runtime';
import { createModelIntentMetadataCasCandidate } from '@happier-dev/agents/session/state/metadataWriters';
import { readSessionModelSelectionV2FromMetadata } from '@happier-dev/agents/session/state/metadataReaders';
import { projectAgentSessionProviderBindingV1 } from '@happier-dev/protocol/providers/sessions/bindingMetadataV1';
import { sealSessionModelTransitionProviderV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { ProviderEnforcedPermissionHandler } from '@/agent/permissions/providerEnforced/handler';
import { createRuntimeOverrideSynchronizers, createRuntimeOverrideTarget } from '@/agent/runtime/createRuntimeOverrideSynchronizers';
import { MessageQueue2 } from '@/agent/runtime/modeMessageQueue';
import { combinePermissionModeQueuedPrompts, type PermissionModeQueuedPrompt, type PermissionModeQueuedPromptMode } from '@/agent/runtime/permissions/queuedPrompt';
import { createExternalContributionFixtures, createLease, createNativeAgentRuntimeSessionPlanFixture,
  createSessionHostServiceOwners } from '@/agent/runtime/registry/engineRegistry/nativeAgentSession.composed.testkit';
import { runPermissionModePromptLoop } from '@/agent/runtime/runPermissionModePromptLoop';
import { createSessionProviderInputConsumer } from '@/agent/runtime/session/input/sessionProviderInputConsumer';
import { createSessionProviderInputConsumerSessionAdapter } from '@/agent/runtime/waitForNextPermissionModeMessage';
import { buildPluginSessionBindingInput } from '@/plugins/runtime/runtimeCore/plugin/sessionLaunch';
import { createSessionModelTransitionAuthorizer } from '@/providers/sessions/authorizeSessionModelTransitionTarget';
import { createSessionModelTransitionCoordinator, mapRuntimeConfigUpdateOutcomeToSessionModelTransitionApplyResult,
  type AuthorizedSessionModelTransitionTarget } from '@/providers/sessions/sessionModelTransitionCoordinator';
import { createMutableApiSessionClientFixture } from '@/testkit/backends/sessionFixtures';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { MessageBuffer } from '@/ui/ink/messageBuffer';
import { DEFAULT_PROVIDER_SETTINGS_V1, FeaturesResponseSchema, ProviderConnectionIdSchema, ProviderSettingsV1Schema, splitProviderSettingsV1 } from '@happier-dev/protocol';
import { projectSelectedProviderConnectionV1, type SelectedProviderConnectionV1 } from '@happier-dev/protocol/providers/connections/selectedConnectionV1';
import { SavedSecretResourceMaterialsResponseV1Schema } from '@happier-dev/protocol/account/settings/savedSecretCatalogV1';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { sealSavedSecretResourceStoredContentV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { resolveProviderConnectionForMachine } from '@/providers/registry';
import { readLeasedAgentProviderBindingAdapter } from '@/plugins/runtime/providerBindings/adapter';
import { authorizeCurrentAgentRuntimeDaemonModelTransition, dispatchCurrentRunnerDaemonPluginService } from '@/agent/runtime/session/process/agentRuntimeDaemonServiceAuthorityClient';
import { prepareRunnerProviderBindingReplacement } from '@/agent/runtime/session/process/runnerDaemonPluginServices';
import { RunnerDaemonProviderTransitionPreparationV1Schema } from '@/agent/runtime/session/process/agentRuntimeDaemonPluginServicesProtocol';
import { HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY, HAPPIER_CONNECTED_SERVICE_TARGET_MATERIALIZED_ROOT_ENV_KEY } from '@/daemon/connectedServices/connectedServiceChildEnvironment';
import { prepareDaemonSpawnLifecycle } from '@/daemon/spawn/prepareDaemonSpawnLifecycle';
import { MANAGED_RUN_FIXTURE_NATIVE_HOME_ENV } from '@/providers/lifecycle/managedRunLaunch.testkit';
import { resolveExecutionRunChildSelection } from '@/agent/runtime/bridges/executionRun/runtime/openInputs';
import { readOwnInstallationRecipient } from '@/daemon/externalActions/openInstalledControllerCodec';
import { readOrCreateInstallationIdentity } from '@/daemon/identity/store';
import { resolveAccountSettingsScopeKeyForAccount } from '@/settings/accountSettings/accountSettingsScopeKey';
import { readProcessIdentityByPid } from '@/daemon/processIdentity';
import * as installationStore from '@/daemon/identity/store';
import { hashProcessCommand, readSessionMarker, removeSessionMarker, writeSessionMarker } from '@/daemon/sessionRegistry';
import { buildSessionRunnerRespawnDescriptorV1FromSpawnOptions } from '@/daemon/processSupervision/sessionRunnerRespawnDescriptor';
import { ConnectedAccountProviderSessionAdmissionV1Schema } from '@/providers/lifecycle/connectedAccountProviderSessionAdmission';
import { adoptTrackedSessionRunnerIdentity } from '@/daemon/sessions/sessionReportCorrelation';
import { createAttachedManagedRunFixture, createAttachedManagedRunControlTransport } from './startDaemonSessionControlRuntime.accountManagedRun.testkit';

const connectionId = ProviderConnectionIdSchema.parse('requester-provider');
const otherConnectionId = ProviderConnectionIdSchema.parse('other-requester-provider');
const missingSecretConnectionId = ProviderConnectionIdSchema.parse('missing-key-provider');
const modelId = 'selected-model';
const replacementModelId = 'replacement-model';
const providerKey = 'synthetic-requester-provider-key';

async function createRequesterProviderFixture({
  catalog = 'manual', requesterAccountId = 'session-requester', initiallyEnableOther = true, ...options
}: Readonly<{
  materializeInNativeHome?: true;
  requesterEncryption?: 'e2ee';
  catalog?: 'manual' | 'probe';
  requesterAccountId?: string;
  requesterInstallationId?: () => Promise<string>;
  requesterSignInIsHere?: () => boolean;
  initiallyEnableOther?: boolean;
  directory?: string;
  spawnPrerequisiteMarkerPath?: string;
  processEnv?: NodeJS.ProcessEnv;
}> = {}) {
  let fullCatalog: ReturnType<typeof splitProviderSettingsV1>['catalog'];
  const endpointUrl = 'https://1.1.1.1/v1';
  const resourceId = 'requester-provider-key';
  const ref = formatSharedSavedSecretRefV1(resourceId);
  let enablement = { enabled: initiallyEnableOther, revision: 2 };
  let providerCatalogReads = 0;
  let catalogReadFailure: Error | undefined;
  const fixture = await createAttachedManagedRunFixture({ issuedRequester: true, requesterAccountId, ...options,
    // This computer can't read an encrypted requester's own list; it has what they lent to the Session.
    ...(options.requesterEncryption ? { coldProviderCatalog: true } : {}),
    readRequesterProviderConnectionsCatalog: initial => {
      providerCatalogReads += 1;
      if (catalogReadFailure) {
        const error = catalogReadFailure;
        catalogReadFailure = undefined;
        throw error;
      }
      if (initial?.status !== 'ready') throw new Error('Expected requester catalog row');
      return { status: 'ready', revision: enablement.revision, catalog: {
        ...fullCatalog,
        machineGrants: fullCatalog.machineGrants.filter(grant => grant.connectionId !== otherConnectionId || enablement.enabled),
      } };
    },
    materializationFiles: [{ relativePath: 'selected.json', utf8: '{}' }],
    requesterSavedSecrets: SavedSecretResourceMaterialsResponseV1Schema.parse({ resources: [{ resourceId, encryptionMode: 'plain', recipientEnvelope: null,
      entry: { ref, source: 'shared_resource', relationship: 'owner', name: 'Requester key', kind: 'apiKey',
        ownerAccountId: requesterAccountId, revision: 1, materialStatus: 'ready',
        capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } },
      storedContent: sealSavedSecretResourceStoredContentV1({ resourceId, mode: 'plain',
        content: { v: 1, name: 'Requester key', kind: 'apiKey', value: providerKey } }),
    }] }),
    browserStartup: {
      getApiMachineForSessions: () => null,
      resolveServerFeaturesSnapshot: () => ({ status: 'ready', features: FeaturesResponseSchema.parse({ features: { providers: { enabled: true } } }) }),
    },
    providerConnectionsCatalog: ({ agentId, agentTargetKey, machineId, contributes, lease }) => {
      const connectionIds = [connectionId, otherConnectionId, missingSecretConnectionId];
      const base = ProviderSettingsV1Schema.parse({ ...DEFAULT_PROVIDER_SETTINGS_V1,
        connections: connectionIds.map(id => ({ v: 1, id, role: 'named', revision: 1, createdAt: 1, updatedAt: 1,
          displayName: 'Requester Provider', displayNameMode: 'custom', source: { kind: 'custom', template: {
            v: 1, name: 'Requester Provider', endpointTemplates: [{ id: 'api', protocol: 'openai-responses', baseUrl: endpointUrl,
              capabilities: { streaming: 'unknown', toolRoundTrips: 'unknown', statefulResponses: 'unknown', reasoningControls: 'unknown' } }],
            credential: { kind: 'apiKey', transports: [{ id: 'bearer', protocols: ['openai-responses'], uses: catalog === 'manual' ? ['runtime'] : ['probe', 'runtime'],
              destination: { kind: 'httpHeader', name: 'authorization', format: 'bearer' } }] },
            catalog: catalog === 'manual' ? { source: 'manual', manualModelPolicy: 'allowed' }
              : { source: 'probe', manualModelPolicy: 'allowed', probes: [{ endpointTemplateId: 'api', path: '/models', parser: 'openai-models' }] },
          } } })),
        manualModelsByConnectionId: Object.fromEntries(connectionIds.map(id => [id, [modelId, replacementModelId].map(model => ({ id: model, addedAt: 1 }))])),
        secretBindingsByConnectionId: {
          [connectionId]: { account: { apiKey: ref }, byMachineId: {} },
          [otherConnectionId]: { account: { apiKey: ref }, byMachineId: {} },
          [missingSecretConnectionId]: { account: { apiKey: formatSharedSavedSecretRefV1('absent-provider-key') }, byMachineId: {} },
        },
      });
      const adapter = readLeasedAgentProviderBindingAdapter({ agentId, lease });
      if (!adapter) throw new Error('Expected leased Agent');
      const records = connectionIds.map(connectionId => {
        const resolved = resolveProviderConnectionForMachine({ connectionId, machineId, providerSettings: base,
          registry: contributes, dnsEvidenceByEndpointUrl: new Map([[endpointUrl, ['1.1.1.1']]]) });
        if (resolved.status !== 'resolved') throw new Error('Expected requester Provider');
        return { connectionId, record: resolved.record };
      });
      const settings = ProviderSettingsV1Schema.parse({ ...base,
        accountGrants: records.map(({ connectionId, record }) => ({ v: 1, connectionId,
          connectionSecurityFingerprint: record.connectionSecurityFingerprint, confirmedAt: 1 })),
        // The computer belongs to someone else, so the requester turned their Provider on for it too.
        machineGrants: records.map(({ connectionId, record }) => ({ v: 1, machineId, connectionId,
          endpointSetFingerprint: record.endpointSetFingerprint,
          connectionSecurityFingerprint: record.connectionSecurityFingerprint, confirmedAt: 1 })),
      });
      const snapshot = { status: 'ready' as const, revision: 2, catalog: splitProviderSettingsV1(settings).catalog };
      fullCatalog = snapshot.catalog;
      return { ...snapshot, catalog: {
        ...snapshot.catalog,
        machineGrants: snapshot.catalog.machineGrants.filter(grant => grant.connectionId !== otherConnectionId || initiallyEnableOther),
      } };
    },
  });
  adoptTrackedSessionRunnerIdentity(fixture.tracked, fixture.context.runner);
  const transport = await createAttachedManagedRunControlTransport(fixture);
  const send = (operation: Parameters<typeof dispatchCurrentRunnerDaemonPluginService>[0]['operation']) =>
    dispatchCurrentRunnerDaemonPluginService({ authority: transport.authority, operation });
  const lent = (connection = connectionId, includeAccountGrant = false): SelectedProviderConnectionV1 => {
    const selected = projectSelectedProviderConnectionV1({
      snapshot: { status: 'ready', revision: enablement.revision, catalog: {
        ...fullCatalog,
        machineGrants: fullCatalog.machineGrants.filter(grant => grant.connectionId !== otherConnectionId || enablement.enabled),
      } },
      machineId: fixture.fixture.machineId,
      connectionId: connection,
    });
    if (!selected) throw new Error('Expected a selected requester Provider');
    return { ...selected, credentials: [{ ref, value: providerKey }],
      catalog: includeAccountGrant ? { ...selected.catalog,
        accountGrants: fullCatalog.accountGrants.filter(grant => grant.connectionId === connection) } : selected.catalog };
  };
  return { fixture, transport, send, lent, readProviderCatalogRequests: () => providerCatalogReads,
    interruptNextProviderCatalogRead() { catalogReadFailure = new Error('Requester Home temporarily offline'); },
    publishOtherEnablement(enabled: boolean) {
      enablement = { enabled, revision: enablement.revision + 1 };
    },
  };
}

it.each([
  { requesterAccountId: 'account', visibility: 'visible' },
  { requesterAccountId: 'session-requester', visibility: 'withheld' },
])('passes the admitted native sign-in scope to a Provider switch for $requesterAccountId', { timeout: 60_000 }, async ({ requesterAccountId, visibility }) => {
  const directory = await mkdtemp(join(tmpdir(), 'happier-provider-transition-'));
  const marker = join(directory, 'spawn-prerequisite');
  const { fixture, transport, send } = await createRequesterProviderFixture({
    requesterAccountId, directory, spawnPrerequisiteMarkerPath: marker,
    processEnv: { NODE_ENV: 'test', FIXTURE_MACHINE_SIGN_IN: 'synthetic-machine-sign-in' },
  });
  const spawnOptions = fixture.tracked.spawnOptions;
  try {
    if (!spawnOptions) throw new Error('Expected the running Session launch options');
    fixture.tracked.spawnOptions = {
      ...spawnOptions,
      environmentVariables: { FIXTURE_PROFILE_SIGN_IN: '${FIXTURE_MACHINE_SIGN_IN}' },
    };
    await expect(send({
      kind: 'plugin_services.prepare_v1', requestId: 'prepare-sign-in', invocationId: 'replacement',
      providerTransition: { agentTargetKey: fixture.fixture.agentTargetKey, providerConnectionId: connectionId, modelId },
    })).resolves.toMatchObject({ providerTransition: { handoff: { sessionBindingMetadata: { connectionId } } } });
    await expect(readFile(marker, 'utf8')).resolves.toBe(visibility);
  } finally {
    await transport.cleanup();
    await fixture.cleanup();
  }
});

it.each([true, false])('uses the guest’s current Machine enablement when the next message opens another Provider (enabled: %s)', { timeout: 60_000 }, async enabled => {
  const { fixture, transport, send, publishOtherEnablement, readProviderCatalogRequests } =
    await createRequesterProviderFixture({ initiallyEnableOther: !enabled });
  const a = { agentTargetKey: fixture.fixture.agentTargetKey, providerConnectionId: connectionId, modelId };
  const b = { ...a, providerConnectionId: otherConnectionId };
  const openForMessage = (selection: typeof a) => prepareRunnerProviderBindingReplacement({
    selection, signal: new AbortController().signal, dispatch: send,
  });
  try {
    const active = await openForMessage(a);
    expect(active.handoff.sessionBindingMetadata?.connectionId).toBe(connectionId);
    publishOtherEnablement(enabled);

    const before = readProviderCatalogRequests();
    await expect(send({ kind: 'plugin_services.prepare_v1', requestId: 'message-on-a', invocationId: 'message-on-a' }))
      .resolves.toHaveProperty('availability');
    await send({ kind: 'plugin_services.close_v1', requestId: 'close-message-on-a', invocationId: 'message-on-a' });
    expect(readProviderCatalogRequests()).toBe(before);

    if (enabled) {
      const replacement = await openForMessage(b);
      expect(replacement.handoff.sessionBindingMetadata?.connectionId).toBe(otherConnectionId);
      await replacement.cleanup();
    } else {
      await expect(openForMessage(b)).rejects.toMatchObject({ code: 'provider_not_enabled_on_machine' });
      await expect(authorizeCurrentAgentRuntimeDaemonModelTransition({
        authority: transport.authority, requestId: 'provider-still-open', selection: a,
      })).resolves.toMatchObject({ selection: a });
    }
    expect(readProviderCatalogRequests() - before).toBe(1);
    await active.cleanup();
  } finally {
    await transport.cleanup();
    await fixture.cleanup();
  }
});

it.each([
  { refusal: 'provider_not_enabled_on_machine', cause: undefined },
  { refusal: 'provider_catalog_unavailable', cause: 'unreachable' },
])('keeps the open native conversation and the person’s input after $refusal', { timeout: 60_000 }, async ({ refusal, cause }) => {
  const { fixture, transport, send, publishOtherEnablement, interruptNextProviderCatalogRead, readProviderCatalogRequests } =
    await createRequesterProviderFixture();
  const { agentId, agentTargetKey, machineId, happyHomeDir: directory } = fixture.fixture;
  const a = { agentTargetKey, providerConnectionId: connectionId, modelId };
  const b = { ...a, providerConnectionId: otherConnectionId, modelId: replacementModelId };
  const abort = new AbortController();
  const prepare = (input: Omit<Parameters<typeof prepareRunnerProviderBindingReplacement>[0], 'dispatch'>) =>
    prepareRunnerProviderBindingReplacement({ ...input, dispatch: send });
  try {
    const active = await prepare({ selection: a, signal: abort.signal });
    try {
      const providerBinding = active.handoff.sessionBindingMetadata;
      if (!providerBinding) throw new Error('Expected Provider A handoff');
      const scope = { serverId: 'home', accountId: 'session-requester', sessionId: transport.authority.sessionId };
      const settleInput = vi.fn(async () => true);
      const session = createMutableApiSessionClientFixture({ sessionId: scope.sessionId,
        metadata: createTestMetadata({ permissionMode: 'default', permissionModeUpdatedAt: 0,
          modelSelectionIntentV1: { v: 1, updatedAt: 1, selection: a }, providerBindingV1: providerBinding }),
        overrides: { observeProviderInputSettlement: settleInput,
          enqueueSessionEventCommitted: async () => ({ persisted: true, delivered: false }) },
      });
      const permissionHandler = new ProviderEnforcedPermissionHandler(session, { logPrefix: '[LateProvider]' });
      const queue = new MessageQueue2<PermissionModeQueuedPromptMode, PermissionModeQueuedPrompt>(
        mode => mode.permissionMode, { batcher: combinePermissionModeQueuedPrompts });
      const inputConsumer = createSessionProviderInputConsumer({ messageQueue: queue,
        session: createSessionProviderInputConsumerSessionAdapter(session), reconcileWhenEmpty: 'skip', refreshBeforeQueuedBatch: false });
      const agent = fixture.fixture.contributes.agents.find(contribution => contribution.id === agentId);
      if (!agent?.identity) throw new Error('Expected the Agent used by the daemon');
      const backend = { ...createExternalContributionFixtures(agentId).backend, pluginId: agent.identity.pluginId };
      const conversations: { provider: string | undefined; history: string[]; disposed: boolean }[] = [];
      const plan = await createNativeAgentRuntimeSessionPlanFixture({
        agent, backend, lease: { ...createLease(agentId), pluginId: agent.identity.pluginId, localAgentId: agent.identity.localId },
        prepareProviderBindingReplacement: prepare, sessionCapabilities: { open: ['create', 'resume'], delivery: ['newTurn'], cancel: false },
        createSessionHostServiceOwners: () => createSessionHostServiceOwners(),
        runtime: { sessions: { async open(request, context) {
          const history: string[] = [];
          const conversation = { provider: request.providerBinding?.connectionId, history, disposed: false };
          conversations.push(conversation);
          const providerSessionId = `conversation-${conversations.length}`;
          const modelBinding = context.session.services.models.bind({
            read: () => ({ models: null, currentModelId: request.configuration?.model.value ?? modelId }),
            subscribe: () => ({ dispose() {} }),
          });
          let listener: ((event: AgentSessionRuntimeEvent) => void) | undefined;
          let sequence = 0;
          const emit = (event: Record<string, unknown>) => listener?.({
            sessionId: context.session.id, sequence: ++sequence, emittedAtMs: sequence, ...event,
          } as AgentSessionRuntimeEvent);
          return {
            async send(input) {
              if (conversation.disposed) throw new Error('Conversation already disposed');
              history.push(...input.inputIds);
              emit({ kind: 'provider-session-id', providerSessionId });
              emit({ kind: 'input-accepted', inputIds: input.inputIds, delivery: input.delivery });
              const turnId = input.delivery.turnId;
              emit({ kind: 'turn-start', turnId, startedBy: 'host' });
              emit({ kind: 'transcript-message-committed', turnId, messageId: turnId, role: 'assistant', text: history.join(', ') });
              emit({ kind: 'turn-complete', turnId });
              return { status: 'admitted' };
            },
            watch(next) { listener = next; return { dispose() { listener = undefined; } }; },
            dispose() { conversation.disposed = true; modelBinding.dispose(); },
          };
        } } },
        sessionInput: buildPluginSessionBindingInput({
          credentials: { token: 'synthetic', encryption: { type: 'legacy', secret: new Uint8Array([1, 2, 3]) } },
          directory, backendTarget: { kind: 'backend', backendId: agentId }, modelSelection: { v: 1, updatedAt: 1, ref: a },
        }),
      });
      const { operations: runtime, nativeRuntime } = await plan.config.createSessionRuntime({
        directory, metadata: session.getMetadataSnapshot() ?? createTestMetadata(), machineId, agentTargetKey,
        session, transcriptSession: session, providerBindingLaunchHandoff: active.handoff,
        messageBuffer: new MessageBuffer(), mcpServers: {}, permissionHandler,
        getPermissionMode: () => 'default', memoryRecallGuidanceEnabled: false,
        runnerProcessIdentity: null, startupModelSelection: a,
        runWithTerminalModelSelection: async effect => ({
          status: 'completed',
          value: await effect(null, async localEffect => ({ status: 'completed', value: await localEffect() })),
        }),
      });
      if (!nativeRuntime?.models || !nativeRuntime.setRuntimeReplacementLifecycle) {
        throw new Error('Expected the Agent model publication and replacement lifecycle');
      }
      const { models } = nativeRuntime;
      const answers: string[] = [];
      const subscription = runtime.subscribeRuntimeEvents?.(event => {
        if (event.kind === 'transcript-message-committed' && event.role === 'assistant') answers.push(event.text);
      });
      const initialTarget: AuthorizedSessionModelTransitionTarget = { selection: a, policy: 'restart_session',
        providerBinding: projectAgentSessionProviderBindingV1({ metadata: providerBinding, materialization: active.handoff.materialization }),
        sessionBindingMetadata: providerBinding, runtimeBindingBasis: providerBinding.runtimeBindingBasis ?? null,
        revalidateBeforeEffect: async () => true,
      };
      let readActiveTarget = () => initialTarget;
      const authorize = createSessionModelTransitionAuthorizer({ ...scope, machineId, agentId, agentTargetKey,
        nativeModelApplyPolicy: 'restart_session', readActiveTarget: () => readActiveTarget(),
        authorizeProviderTarget: ({ selection }, signal) => authorizeCurrentAgentRuntimeDaemonModelTransition({
          selection, signal, requestId: 'native-live-model', authority: transport.authority,
        }),
      });
      let intentOrder = 1;
      const admission = (epochId: string) => ({ kind: 'action_required' as const, reason: 'generation_pending' as const,
        serviceId: 'host-runtime', groupId: 'model-transition', epochId });
      const coordinator = createSessionModelTransitionCoordinator({ runId: 'native-provider-transition', agentTargetKey, ownerScope: scope,
        initialActiveTarget: initialTarget, initialActiveTargetConfirmed: true, getRuntimeLifetimeSignal: () => runtime.getRuntimeLifetimeSignal?.(),
        readModelSelectionIntent: () => readSessionModelSelectionV2FromMetadata(session.getMetadataSnapshot()),
        isCurrentRun: () => !abort.signal.aborted, checkCurrentPublisherAuthority: async () => !abort.signal.aborted,
        authorize, publishIntent: async (selection, expected) => {
          if ('source' in selection) throw new Error('Expected Account Provider selection');
          const candidate = createModelIntentMetadataCasCandidate({ selection, ownerScope: scope, nowMs: () => ++intentOrder,
            ...(expected ? { expected: { owner: 'inactive', scope, ...expected } } : {}) });
          session.updateMetadata(current => candidate.update(current ?? createTestMetadata()));
          const state = candidate.readState();
          return { accepted: state.accepted, updatedAt: state.updatedAt ?? 0 };
        },
        applyRuntime: async target => mapRuntimeConfigUpdateOutcomeToSessionModelTransitionApplyResult(
          await runtime.updateSessionRuntimeConfig({ modelId: target.selection.modelId })),
        publishActive: async () => {},
        revokeActiveSelectionProof: async () => {},
        fencePromptAdmission: async epochId => { await inputConsumer.enforceProviderInputAdmission(admission(epochId)); },
        clearPromptAdmission: async epochId => { await inputConsumer.clearProviderInputAdmission(admission(epochId)); },
        transferPromptAdmission: (epochId, options) => inputConsumer.runProviderInputDispatchFromAdmission({ ...options, admission: admission(epochId) }),
        readRuntimeModelId: () => models.read().currentModelId ?? null,
        subscribeRuntimeModelChanges: listener => {
          const subscription = models.subscribe(snapshot => listener(snapshot.currentModelId));
          return () => subscription.dispose();
        },
      });
      readActiveTarget = coordinator.readActiveTarget;
      nativeRuntime.setRuntimeReplacementLifecycle({
        beforeReplacement: async () => {},
        readPersonalModelSelection: coordinator.readReplacementPersonalModelSelection,
        onSuccessorBound: () => {},
        onSuccessorUsable: async () => {},
      });
      const submit = (localId: string, modelSelection?: typeof a) =>
        queue.push({ text: localId, localId }, { permissionMode: 'default', ...(modelSelection ? { modelSelection } : {}) });
      let ready = 0;
      let readsBeforeSend = 0;
      submit('opening');
      try {
        await runPermissionModePromptLoop({ providerName: 'Fixture Agent', agentMessageType: 'codex', explicitPermissionMode: undefined,
          session, messageQueue: queue, inputConsumer, permissionHandler, runtime,
          createOverrideSynchronizer: isStarted => createRuntimeOverrideSynchronizers({ agentTargetKey, session, isStarted,
            runtime: createRuntimeOverrideTarget({ runtime, transitionModelSelection: (selection, source) => coordinator.submit(selection, { source }) }) }),
          transitionModelSelectionBeforePrompt: (selection, runWithActiveSelection, restartRuntime) =>
            coordinator.submit(selection, { source: 'prompt', runWithActiveSelection, restartRuntime }),
          readArmedModelSelection: coordinator.readArmedSelection,
          readActiveModelSelection: () => coordinator.readActiveTarget().selection,
          messageBuffer: new MessageBuffer(), shouldExit: () => abort.signal.aborted, getAbortSignal: () => abort.signal,
          keepAlive() {}, setThinking() {}, async sendReady() {
            if (++ready === 1) {
              expect(conversations).toEqual([{ provider: connectionId, history: ['opening'], disposed: false }]);
              await expect(coordinator.submit(b, { source: 'command', applyTiming: 'next_prompt' }))
                .resolves.toMatchObject({ ok: true, status: 'armed', requestedSelection: b });
              if (cause) interruptNextProviderCatalogRead();
              else publishOtherEnablement(false);
              readsBeforeSend = readProviderCatalogRequests();
              submit('keep-this-input');
            } else if (ready === 2) {
              expect(readProviderCatalogRequests() - readsBeforeSend).toBe(1);
              expect(conversations).toEqual([{ provider: connectionId, history: ['opening'], disposed: false }]);
              if (coordinator.readArmedSelection()) {
                const restored = await coordinator.submit(a, { source: 'command', applyTiming: 'next_prompt' });
                expect(restored, JSON.stringify(restored)).toMatchObject({ ok: true });
              }
              submit('continue-on-a', a);
            } else {
              expect(conversations).toEqual([{ provider: connectionId, history: ['opening', 'continue-on-a'], disposed: false }]);
              expect(runtime.readSessionIdentity().sessionId).toBe('conversation-1');
              expect(answers).toEqual(['opening', 'opening, continue-on-a']);
              abort.abort();
            }
          },
          currentPermissionModeUpdatedAt: 0, setCurrentPermissionMode() {}, setCurrentPermissionModeUpdatedAt() {},
          formatPromptErrorMessage: String, registerProviderAcceptedEffect: () => undefined,
          onPromptFailure: async () => {},
        });
        expect(settleInput).toHaveBeenCalledWith(expect.objectContaining({
          kind: 'rejected_before_effect', localId: 'keep-this-input', retireLocalCustodyAfterDurableBlock: true,
          diagnostic: expect.objectContaining({
            code: refusal,
            ...(cause ? { details: expect.objectContaining({
              failureCause: expect.objectContaining({ actionCause: expect.objectContaining({ errorCode: cause }) }),
            }) } : {}),
          }),
        }));
      } finally {
        abort.abort();
        subscription?.();
        await runtime.resetOrDisposeRuntime();
        await coordinator.dispose();
      }
    } finally { await active.cleanup(); }
  } finally { await transport.cleanup(); await fixture.cleanup(); }
});

it('prepares an external Provider for an admitted native Session using its requester Account and retires it on close', { timeout: 60_000 }, async () => {
  const { fixture, transport, send } = await createRequesterProviderFixture();
  const prepare = { kind: 'plugin_services.prepare_v1' as const, requestId: 'prepare', invocationId: 'successor' };
  const selection = { agentTargetKey: fixture.fixture.agentTargetKey, providerConnectionId: connectionId, modelId };
  const launch = fixture.tracked.spawnOptions;
  const authorize = (requestId: string, requested: typeof selection) =>
    authorizeCurrentAgentRuntimeDaemonModelTransition({ authority: transport.authority, requestId, selection: requested });
  try {
    await expect(send({ ...prepare, invocationId: 'native-control' })).resolves.toHaveProperty('availability');
    await send({ kind: 'plugin_services.close_v1', requestId: 'close-control', invocationId: 'native-control' });

    await expect(send({ ...prepare, requestId: 'missing-key', invocationId: 'missing-key',
      providerTransition: { ...selection, providerConnectionId: missingSecretConnectionId },
    })).rejects.toMatchObject({ code: 'provider_secret_missing', details: { providerError: {
      code: 'provider_secret_missing', connectionId: missingSecretConnectionId, machineId: fixture.fixture.machineId,
      savedSecretReason: 'reference_forbidden', action: 'add_secret',
    } } });

    const transition = send({ ...prepare, providerTransition: selection });
    await expect(transition).resolves.toMatchObject({ providerTransition: { handoff: {
      sessionBindingMetadata: { connectionId, model: { id: modelId } },
      materialization: { kind: 'configFile', relativePaths: ['selected.json'] },
    }, environmentOverlay: expect.arrayContaining([{ name: 'RUN_PROVIDER_TOKEN', value: providerKey, source: 'provider' }]),
      additionalRedactionValues: expect.arrayContaining([providerKey]) } });
    const response = await transition;
    if (!response || typeof response !== 'object') throw new TypeError('Expected Provider transition response');
    const { handoff: { materialization, sessionBindingMetadata } } = RunnerDaemonProviderTransitionPreparationV1Schema.parse(
      Reflect.get(response, 'providerTransition'),
    );
    if (materialization.kind !== 'configFile') throw new TypeError('Expected Provider configuration file');
    const configPath = join(materialization.rootPath, 'selected.json');
    await expect(access(configPath)).resolves.toBeUndefined();
    if (!sessionBindingMetadata) throw new TypeError('Expected prepared Provider binding');
    // The runner now runs on this binding: the daemon checks its later model requests against it.
    await expect(authorize('running-model', selection)).resolves.toMatchObject({ selection, sessionBindingMetadata: {
      connectionId, model: { id: modelId }, bindingSecurityFingerprint: sessionBindingMetadata.bindingSecurityFingerprint } });
    const replacement = { ...selection, modelId: replacementModelId };
    await expect(authorize('other-model', replacement)).resolves.toMatchObject({ selection: replacement });

    // The next replacement is prepared before the one it replaces is closed.
    await expect(send({ ...prepare, requestId: 'change-model', invocationId: 'change-model', providerTransition: replacement }))
      .resolves.toMatchObject({ providerTransition: { handoff: { sessionBindingMetadata: { connectionId, model: { id: replacementModelId } } } } });
    await send({ kind: 'plugin_services.close_v1', requestId: 'close-successor', invocationId: 'successor' });
    await expect(access(configPath)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(authorize('replaced-model', replacement)).resolves.toMatchObject({ selection: replacement });

    // Closed without a successor: the Session is back on the launch it was started with.
    await send({ kind: 'plugin_services.close_v1', requestId: 'close-model', invocationId: 'change-model' });
    await expect(authorize('closed-model', replacement)).rejects.toMatchObject({ kind: 'authority_unavailable_before_effect' });
    expect(fixture.tracked.spawnOptions?.modelSelection).toEqual(launch?.modelSelection);
    expect(fixture.tracked.spawnOptions?.providerBindingMetadataV1).toEqual(launch?.providerBindingMetadataV1);

    await expect(send({ ...prepare, requestId: 'foreign-connection', invocationId: 'foreign-connection',
      providerTransition: { ...selection, providerConnectionId: ProviderConnectionIdSchema.parse('run-gateway'), modelId: 'example' },
    })).rejects.toMatchObject({ code: 'provider_connection_not_found' });
  } finally {
    await transport.cleanup();
    await fixture.cleanup();
  }
});

it('prepares an external Provider for a Session that runs on a Connected Account', { timeout: 60_000 }, async () => {
  const { fixture, transport, send } = await createRequesterProviderFixture();
  // A Connected Account launch hands its gateway to the Agent without a Provider connection's binding record.
  const context = fixture.tracked.runnerAgentInvocationContext;
  if (!context) throw new TypeError('Expected runner invocation context');
  fixture.tracked.runnerAgentInvocationContext = { ...context, providerBindingActive: true };
  const selection = { agentTargetKey: fixture.fixture.agentTargetKey, providerConnectionId: connectionId, modelId };
  try {
    await expect(send({ kind: 'plugin_services.prepare_v1', requestId: 'leave-account', invocationId: 'leave-account',
      providerTransition: selection,
    })).resolves.toMatchObject({ providerTransition: { handoff: { sessionBindingMetadata: { connectionId, model: { id: modelId } } } } });
  } finally {
    await transport.cleanup();
    await fixture.cleanup();
  }
});

it.each(['manual', 'probe'] as const)("changes the model of an encrypted guest's Session on the Provider they lent to it (%s model list)", { timeout: 60_000 }, async catalog => {
  const { fixture, transport, send, lent } = await createRequesterProviderFixture({ requesterEncryption: 'e2ee', catalog });
  const change = (invocationId: string, providerConnectionId = connectionId) => send({ kind: 'plugin_services.prepare_v1', requestId: invocationId, invocationId,
    providerTransition: { agentTargetKey: fixture.fixture.agentTargetKey, providerConnectionId, modelId: replacementModelId } });
  try {
    const provider = lent();
    fixture.tracked.lentProvider = provider;
    await expect(change('lent')).resolves.toMatchObject({ providerTransition: {
      handoff: { sessionBindingMetadata: { connectionId, model: { id: replacementModelId } } },
      environmentOverlay: expect.arrayContaining([{ name: 'RUN_PROVIDER_TOKEN', value: providerKey, source: 'provider' }]) } });
    // What the Session's runner asks before a background Agent takes the running model.
    const running = fixture.tracked.spawnOptions?.providerBindingMetadataV1;
    await expect(authorizeCurrentAgentRuntimeDaemonModelTransition({ authority: transport.authority, requestId: 'running-model',
      selection: { agentTargetKey: fixture.fixture.agentTargetKey, providerConnectionId: connectionId, modelId: replacementModelId } }))
      .resolves.toMatchObject({ sessionBindingMetadata: { bindingSecurityFingerprint: running?.bindingSecurityFingerprint } });
    // Another of their Providers comes only with a new start.
    await expect(change('not-lent', ProviderConnectionIdSchema.parse('pc_not_lent'))).rejects.toMatchObject({ code: 'provider_switch_unsupported' });

    // After a restart of this daemon only the start's own record is left, without the key.
    const { credentials: _key, ...withoutKey } = provider;
    fixture.tracked.lentProvider = undefined;
    if (!fixture.requester) throw new TypeError('Expected issued requester');
    fixture.tracked.scopedSessionRequester = { attribution: fixture.requester.bootstrap.attribution, homeServerIdentityId: 'home',
      startValues: { provider: withoutKey } };
    // A background Agent on the running model needs that key too: the runner learns how its person goes on.
    await expect(authorizeCurrentAgentRuntimeDaemonModelTransition({ authority: transport.authority, requestId: 'running-after-restart',
      selection: { agentTargetKey: fixture.fixture.agentTargetKey, providerConnectionId: connectionId, modelId: replacementModelId } }))
      .rejects.toMatchObject({ failureCause: { actionCause: { errorCode: 'lent_accounts_session_restart_required' } } });
    await expect(change('restarted')).rejects.toMatchObject({ code: 'lent_accounts_session_restart_required' });
  } finally {
    await transport.cleanup();
    await fixture.cleanup();
  }
});

it("keeps a guest's Session and its Runs on the Provider they sent when their sign-in never came here", { timeout: 60_000 }, async () => {
  let signInIsHere = true;
  const { fixture, transport, send, lent } = await createRequesterProviderFixture({
    requesterEncryption: 'e2ee', requesterSignInIsHere: () => signInIsHere,
    requesterInstallationId: async () => (await readOrCreateInstallationIdentity()).installationId,
  });
  const { tracked, requester } = fixture;
  const { agentTargetKey, agentId, machineId } = fixture.fixture;
  if (!requester) throw new TypeError('Expected issued requester');
  const { attribution } = requester.bootstrap;
  const { installationId } = await readOrCreateInstallationIdentity();
  const requestedScope = (accountId: string) => resolveAccountSettingsScopeKeyForAccount(accountId);
  const authorize = (requestId: string, selected: string = modelId, providerConnectionId = connectionId) =>
    authorizeCurrentAgentRuntimeDaemonModelTransition({ authority: transport.authority, requestId,
      selection: { agentTargetKey, providerConnectionId, modelId: selected } });
  const prepareRun = async (providerConnectionId = connectionId, expectedAccountSettingsScopeKey = requestedScope(attribution.accountId)) => {
    const acquired = await fixture.dispatch({ kind: 'execution_run.snapshot.acquire_v1', backendTarget: { kind: 'backend', backendId: agentId } });
    if (!acquired.ok || acquired.result.kind !== 'execution_run.snapshot') throw new Error('Missing the Run snapshot');
    const { snapshotId } = acquired.result;
    try {
      const prepared = await fixture.dispatchRequest({ v: 1,
        context: { token: 'a'.repeat(43), sessionId: 'parent-session', executionRunSnapshotId: snapshotId }, operation: { kind: 'execution_run.provider.prepare_v1', selection: { agentTargetKey, providerConnectionId, modelId },
        backendTarget: { kind: 'backend', backendId: agentId }, agentId, runId: fixture.proof.executionRunId, controllerOccurrenceId: fixture.proof.executionRunOccurrenceId, expectedAccountSettingsScopeKey } });
      if (!prepared.ok) return { refused: prepared.error };
      if (prepared.result.kind !== 'execution_run.provider.prepared') throw new Error('Unexpected answer');
      const binding = prepared.result.ok ? prepared.result.providerBinding : undefined;
      return prepared.result.ok ? { connectionId: binding && 'connectionId' in binding ? binding.connectionId : undefined,
        key: prepared.result.environmentOverlay.find(entry => entry.name === 'RUN_PROVIDER_TOKEN')?.value }
        : { refused: prepared.result.providerError };
    } finally { await fixture.dispatch({ kind: 'execution_run.snapshot.release_v1', snapshotId }); }
  };
  try {
    const provider = lent();
    // The Session runs on the Provider the guest picked: as after a start, its launch keeps the model and the binding.
    tracked.lentProvider = provider;
    await send({ kind: 'plugin_services.prepare_v1', requestId: 'started', invocationId: 'started',
      providerTransition: { agentTargetKey, providerConnectionId: connectionId, modelId } });
    const admitted = tracked.spawnOptions?.providerBindingMetadataV1;
    if (!admitted) throw new TypeError('Expected the running Provider binding');
    // Restricted access: the Home signed the start, and only the Provider the guest picked came along.
    tracked.requesterSessionRuntimeContext = undefined;
    signInIsHere = false;
    const { credentials: _key, ...withoutKey } = provider;
    tracked.scopedSessionRequester = { attribution, homeServerIdentityId: 'home', startValues: { provider: withoutKey },
      start: { v: 1, token: 'signed-start', binding: { actionId: 'session.spawn_new',
        authentication: { kind: 'account', tokenEpoch: 1 }, accountEncryptionMode: 'e2ee', accountId: attribution.accountId,
        custodianAccountId: 'account', serverIdentityId: 'home', machineId, installationId,
        requestId: 'start', requestEnvelopeDigest: 'a'.repeat(43), restrictedTarget: true, target: { kind: 'machine', machineId } } } };

    await expect(authorize('running-model')).resolves.toMatchObject({ selection: { providerConnectionId: connectionId, modelId },
      sessionBindingMetadata: { bindingSecurityFingerprint: admitted.bindingSecurityFingerprint } });
    await expect(authorize('not-sent', modelId, otherConnectionId)).rejects.toThrow();

    expect(await prepareRun()).toEqual({ connectionId, key: providerKey });
    await expect(prepareRun(otherConnectionId)).resolves.toMatchObject({ refused: { code: 'provider_switch_unsupported' } });
    await expect(prepareRun(connectionId, requestedScope('someone-else'))).resolves.toMatchObject({ refused: { code: 'provider_authorization_changed' } });

    // A restart of this daemon keeps the start's record without the key.
    tracked.lentProvider = undefined;
    await expect(authorize('after-restart')).rejects.toMatchObject({ failureCause: { actionCause: { errorCode: 'lent_accounts_session_restart_required' } } });
  } finally {
    await transport.cleanup();
    await fixture.cleanup();
  }
});

it('admits only a guest Provider sealed for this Session and enabled on its Machine', { timeout: 60_000 }, async () => {
  const { fixture, transport, send, lent, publishOtherEnablement } = await createRequesterProviderFixture({
    requesterEncryption: 'e2ee',
    requesterInstallationId: async () => (await readOrCreateInstallationIdentity()).installationId,
  });
  const { tracked, requester } = fixture;
  const { agentTargetKey, machineId, snapshot } = fixture.fixture;
  const sessionId = transport.authority.sessionId;
  try {
    const homeId = requester?.bootstrap.homeServerIdentityId;
    if (!requester || !homeId) throw new Error('Expected an issued requester and its Home');
    const { attribution } = requester.bootstrap;
    const installation = await readOrCreateInstallationIdentity();
    const installed = await readOwnInstallationRecipient(installation);
    const scope = { homeId, accountId: attribution.accountId, sessionId, machineId, installationId: installation.installationId };
    const checked = await checkGuestSessionInstallationRecipientV1({
      binding: { ...scope, serverIdentityId: homeId, custodianAccountId: 'account' },
      installation: { installationId: scope.installationId, accessClass: 'full',
        installationMlDsa65PublicKey: encodeBase64(installed.installationMlDsa65PublicKey, 'base64url'),
        installationXWingPublicKey: encodeBase64(installed.installationXWing.publicKey, 'base64url') },
    });
    if (!checked.ok) throw new Error(checked.reason);
    const recipient = await loadInstallationRecipientV1(checked.verified);
    tracked.scopedSessionRequester = { attribution, homeServerIdentityId: homeId,
      start: { v: 1, token: 'signed-start', binding: { actionId: 'session.spawn_new',
        authentication: { kind: 'account', tokenEpoch: 1 }, accountEncryptionMode: 'e2ee', accountId: attribution.accountId,
        custodianAccountId: 'account', serverIdentityId: homeId, machineId, installationId: installation.installationId,
        requestId: 'start', requestEnvelopeDigest: 'a'.repeat(43), restrictedTarget: true, target: { kind: 'machine', machineId } } } };
    tracked.lentProvider = lent();

    const seal = (selectedProviderConnection: SelectedProviderConnectionV1, scopeOverride: Partial<typeof scope> = {}) =>
      sealSessionModelTransitionProviderV1({ ...recipient, randomBytes, selectedProviderConnection, ...scope, ...scopeOverride });
    const target = { agentTargetKey, providerConnectionId: otherConnectionId, modelId: replacementModelId };
    const prepare = (
      invocationId: string,
      requesterProviderConnection?: ReturnType<typeof seal>,
      providerTransition = target,
    ) => send({ kind: 'plugin_services.prepare_v1', requestId: invocationId, invocationId, providerTransition,
      ...(requesterProviderConnection ? { requesterProviderConnection } : {}) });

    await expect(prepare('old-client')).rejects.toMatchObject({ code: 'provider_switch_unsupported' });
    await expect(prepare('wrong-session', seal(lent(otherConnectionId), { sessionId: 'another-session' })))
      .rejects.toMatchObject({ code: 'provider_authorization_changed' });
    await expect(prepare('wrong-requester', seal(lent(otherConnectionId), { accountId: 'account' })))
      .rejects.toMatchObject({ code: 'provider_authorization_changed' });

    const identityReadFailure = vi.spyOn(installationStore, 'readInstallationIdentityIfExistsSync')
      .mockImplementation(() => { throw { v: 1, code: 'provider_catalog_unavailable', retryable: true, action: 'retry' }; });
    try {
      await expect(prepare('identity-read-failure', seal(lent(otherConnectionId))))
        .rejects.toMatchObject({ code: 'provider_catalog_unavailable' });
    } finally {
      identityReadFailure.mockRestore();
    }

    publishOtherEnablement(false);
    const accountOnly = lent(otherConnectionId, true);
    expect(accountOnly.catalog.accountGrants).toHaveLength(1);
    expect(accountOnly.catalog.machineGrants).toHaveLength(0);
    await expect(prepare('disabled', seal(accountOnly))).rejects.toMatchObject({ code: 'provider_not_enabled_on_machine' });

    const gatewayId = ProviderConnectionIdSchema.parse('run-gateway');
    const gatewayCatalog = snapshot.providerConnectionsCatalog;
    const gateway = gatewayCatalog && projectSelectedProviderConnectionV1({ snapshot: gatewayCatalog, machineId, connectionId: gatewayId });
    if (!gateway) throw new Error('Expected the managed Gateway with an upstream Account binding');
    await expect(prepare('oauth', seal(gateway), { ...target, providerConnectionId: gatewayId, modelId: 'example' }))
      .rejects.toMatchObject({ code: 'provider_own_machine_required' });

    publishOtherEnablement(true);
    const replacementKey = 'synthetic-replacement-provider-key';
    const selected = lent(otherConnectionId);
    await expect(prepare('enabled', seal({ ...selected,
      credentials: selected.credentials?.map(credential => ({ ...credential, value: replacementKey })),
    }))).resolves.toMatchObject({ providerTransition: {
      handoff: { sessionBindingMetadata: { connectionId: otherConnectionId, model: { id: replacementModelId } } },
      environmentOverlay: expect.arrayContaining([{ name: 'RUN_PROVIDER_TOKEN', value: replacementKey, source: 'provider' }]),
    } });
    await send({ kind: 'plugin_services.close_v1', requestId: 'close-enabled', invocationId: 'enabled' });
  } finally {
    await transport.cleanup();
    await fixture.cleanup();
  }
});

it('refuses native-home Provider staging for an isolated requester without an admitted native source', { timeout: 60_000 }, async () => {
  const { fixture, transport, send } = await createRequesterProviderFixture({ materializeInNativeHome: true });
  const requester = fixture.requester;
  if (!requester) throw new TypeError('Expected issued requester');
  // The Connected Account owner selected this Session's native home at Start;
  // its materialization identity alone does not name that directory.
  requester.connectedServiceRuntimeRegistry.registerTarget({ pid: process.pid, agentId: fixture.fixture.agentId,
    sessionId: fixture.tracked.happySessionId ?? null, requesterWorkAttributionV1: requester.bootstrap.attribution,
    connectedServiceMaterializationIdentityV1: { v: 1, id: 'requester-native-home', createdAt: 1 } });
  const stagingRoot = join(requester.activeServerDir, 'providers', 'materialized');
  const staged = async () => await readdir(stagingRoot).catch(() => []);
  try {
    const before = await staged();
    await expect(send({ kind: 'plugin_services.prepare_v1', requestId: 'native-home', invocationId: 'native-home',
      providerTransition: { agentTargetKey: fixture.fixture.agentTargetKey, providerConnectionId: connectionId, modelId },
    })).rejects.toMatchObject({ code: 'provider_switch_unsupported' });
    expect(await staged()).toEqual(before);
  } finally {
    await transport.cleanup();
    await fixture.cleanup();
  }
});

it('keeps a reopened guest\'s private home for Provider switches and lent selection for attached Runs', { timeout: 60_000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'happier-provider-relent-'));
  const machineHome = join(directory, 'machine-native');
  const privateHome = join(directory, 'guest-native');
  const processEnv = { NODE_ENV: 'test', [MANAGED_RUN_FIXTURE_NATIVE_HOME_ENV]: machineHome };
  const { fixture, transport, send } = await createRequesterProviderFixture({ directory, materializeInNativeHome: true, processEnv });
  const { requester, tracked } = fixture;
  try {
    if (!requester || !tracked.happySessionId) throw new TypeError('Expected an issued requester and an existing Session');
    await mkdir(join(machineHome, 'sessions'), { recursive: true });
    await mkdir(join(privateHome, 'sessions'), { recursive: true });
    await writeFile(join(machineHome, 'sessions', 'machine-history'), 'Machine history');
    await writeFile(join(privateHome, 'sessions', 'guest-history'), 'Guest history');
    const registry = requester.connectedServiceRuntimeRegistry;
    const lentSelection = { v: 2, bindingsByServiceId: {
      'happier.agent.claude/anthropic': { source: 'connected', selection: 'profile', profileId: 'lent' },
    } } as const;
    // The resumed launch already materialized the grant and assigned it to the existing Session.
    const launch = await prepareDaemonSpawnLifecycle({
      runnerAgentSessionBootstrap: null,
      normalizedExistingSessionId: '',
      sessionAttachPayload: null,
      extraEnv: {},
      extraEnvForChild: {
        [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: JSON.stringify([{
          kind: 'profile', serviceId: 'happier.agent.claude/anthropic', profileId: 'lent',
        }]),
      },
      providerBindingLaunchHandoff: null,
      processEnv,
      effectiveConnectedServicesBindings: lentSelection,
      connectedServiceSelectionsEnv: {
        [HAPPIER_CONNECTED_SERVICE_TARGET_MATERIALIZED_ROOT_ENV_KEY]: privateHome,
        ANTHROPIC_API_KEY: 'synthetic-lent-key',
      },
      agentLaunchMaterials: {
        runtimeHome: privateHome,
        environment: { ANTHROPIC_API_KEY: 'synthetic-lent-key' },
        selectedMaterials: [{ relativePath: 'auth.json', contentBase64: Buffer.from('synthetic-lent-key').toString('base64') }],
      },
      catalogAgentId: fixture.fixture.agentId,
      connectedServiceAuthSessionId: tracked.happySessionId,
      materializationKey: 'reopened-session-home',
      hasConnectedServiceAuth: false,
      connectedServiceRefreshCoordinator: null,
      connectedServiceQuotasCoordinator: null,
      connectedServiceRuntimeRegistry: registry,
      requesterSessionRuntimeContext: requester,
      spawnResourceCleanupByKey: fixture.spawnResourceCleanupByKey,
      sessionAttachCleanupByKey: new Map(),
      setPendingSessionAttachCleanup() {},
      getSpawnResourceCleanupOnExit: () => null,
      onSpawnResourceCleanupArmed() {},
    });
    launch.spawnLifecycleCallbacks.registerConnectedServiceSpawnTarget(tracked.pid, tracked.trackingKey);

    const transition = send({ kind: 'plugin_services.prepare_v1', requestId: 'relent-home', invocationId: 'relent-home',
      providerTransition: { agentTargetKey: fixture.fixture.agentTargetKey, providerConnectionId: connectionId, modelId },
    });
    await expect(transition).resolves.toMatchObject({ providerTransition: { handoff: {
      sessionBindingMetadata: { connectionId, model: { id: modelId } },
    } } });
    const response = await transition;
    if (!response || typeof response !== 'object') throw new TypeError('Expected Provider transition response');
    const { environmentOverlay } = RunnerDaemonProviderTransitionPreparationV1Schema.parse(Reflect.get(response, 'providerTransition'));
    const stagedHome = environmentOverlay.find(entry => entry.name === MANAGED_RUN_FIXTURE_NATIVE_HOME_ENV)?.value;
    if (!stagedHome) throw new TypeError('Expected staged Provider home');
    await expect(readdir(join(stagedHome, 'sessions'))).resolves.toEqual(['guest-history']);
    const target = registry.getSessionTarget(tracked.pid, tracked.happySessionId, tracked.trackingKey);
    expect(target).toMatchObject({
      agentLaunchTarget: { runtimeHome: privateHome },
      connectedServicesBindingsRaw: {},
      connectedServiceSelections: [],
      connectedServiceSelectionsEnv: { [HAPPIER_CONNECTED_SERVICE_TARGET_MATERIALIZED_ROOT_ENV_KEY]: privateHome },
      boundProfiles: [{ serviceId: 'happier.agent.claude/anthropic', profileId: 'lent' }],
      activeBindings: [{
        serviceId: 'happier.agent.claude/anthropic',
        profileId: 'lent',
        groupId: null,
        groupGeneration: null,
        credentialRevision: null,
      }],
    });
    expect(target?.agentLaunchMaterials).toBeUndefined();
    expect(target?.connectedServiceSelectionsEnv).not.toHaveProperty('ANTHROPIC_API_KEY');

    // The attached Run reads the closed Account's admitted launch selection through the daemon.
    const readApplied = fixture.control?.readAppliedSessionConnectedServices;
    const spawnOptions = tracked.spawnOptions;
    const identity = await readProcessIdentityByPid(tracked.pid);
    if (!readApplied || !spawnOptions?.backendTarget || !identity?.processStartTimeMs || !identity.command) {
      throw new TypeError('Expected the applied selection reader and a live Session runner');
    }
    tracked.runnerProcessIdentity = { pid: tracked.pid, processStartTimeMs: identity.processStartTimeMs,
      processCommandHash: hashProcessCommand(identity.command) };
    tracked.scopedSessionRequester = { attribution: requester.bootstrap.attribution, homeServerIdentityId: 'home' };
    tracked.spawnOptions = { ...spawnOptions, connectedServices: lentSelection };
    const applied = await readApplied({ runnerPid: tracked.pid, sessionId: tracked.happySessionId, agentId: fixture.fixture.agentId });
    expect(applied).toEqual({ status: 'applied', connectedServices: lentSelection });
    const backendTarget = spawnOptions.backendTarget;
    expect(resolveExecutionRunChildSelection({
      backendTarget,
      lifecycle: 'attached',
      parent: applied.status === 'applied' ? { ...applied, backendTarget, modelId: null } : applied,
    })).toMatchObject({ selectionSource: 'inherited', connectedServices: lentSelection });
  } finally {
    await transport.cleanup();
    await fixture.cleanup();
  }
});

it.each(['a shared model', 'a connected account', 'an admitted connected account'] as const)(
  'keeps the connected account’s model a guest Session changed to for its next start (started on %s)', { timeout: 60_000 }, async startedOn => {
  const modelId = 'account-model';
  const fixture = await createAttachedManagedRunFixture({ issuedRequester: true, requesterAccountId: 'session-requester',
    connectedAccountModels: [{ id: modelId, name: 'Account model' }],
    browserStartup: { getApiMachineForSessions: () => null, resolveServerFeaturesSnapshot: () => ({ status: 'ready',
      features: FeaturesResponseSchema.parse({ features: { providers: { enabled: true } } }) }) } });
  const { tracked, requester, dispatch } = fixture;
  const { agentTargetKey, gateway } = fixture.fixture;
  if (!requester || !gateway || !tracked.spawnOptions || !tracked.happySessionId) throw new Error('Expected the guest Session');
  const sessionId = tracked.happySessionId;
  const transport = await createAttachedManagedRunControlTransport(fixture);
  const send = (operation: Parameters<typeof dispatchCurrentRunnerDaemonPluginService>[0]['operation']) =>
    dispatchCurrentRunnerDaemonPluginService({ authority: transport.authority, operation });
  try {
    const purpose = { consumer: { pluginId: gateway.pluginId, localId: 'gateway' }, purpose: 'upstream' };
    const accountModel = { source: 'connected_account' as const, purpose, endpointTemplateId: 'api', agentTargetKey, modelId };
    const account = { service: { pluginId: gateway.pluginId, localId: 'accounts' }, accountId: 'upstream-account' };
    const startedModel = { ...accountModel, modelId: 'started-model' };
    // The shared model's owner has withdrawn it since.
    const shared = { v: 1 as const, slot: { kind: 'provider_model' as const }, resourceId: 'withdrawn', teamId: 'team',
      deliveryMode: 'direct' as const, expectedResourceRevision: 3, providerModelSelection: { agentTargetKey, modelId: 'shared-model' } };
    const { service } = account;
    tracked.scopedSessionRequester = { attribution: requester.bootstrap.attribution, homeServerIdentityId: 'home',
      picks: { teamCredentialBindings: [shared] } };
    tracked.spawnOptions = { ...tracked.spawnOptions, teamCredentialBindings: [shared],
      connectedServices: { v: 2, bindingsByServiceId: {
        [`${service.pluginId}/${service.localId}`]: { source: 'connected', selection: 'profile', profileId: 'upstream-account' } } },
      modelSelection: { v: 2, updatedAt: 1, ref: startedOn !== 'a shared model' ? startedModel : { source: 'team_resource', resourceId: 'withdrawn', teamId: 'team',
        deliveryMode: 'direct', expectedResourceRevision: 3, agentTargetKey, modelId: 'shared-model' } },
      ...(startedOn === 'an admitted connected account' ? { connectedAccountProviderAdmissionV1: ConnectedAccountProviderSessionAdmissionV1Schema.parse({
        v: 1, binding: { purpose, target: { kind: 'account', account } }, selection: startedModel, accountAtAdmission: account,
        model: { id: startedModel.modelId, name: 'Started model' }, protocol: 'openai-responses', compatibilityFingerprint: 'fixture',
        credentialTransport: { id: 'bearer', protocols: ['openai-responses'], uses: ['runtime'],
          destination: { kind: 'httpHeader', name: 'authorization', format: 'bearer' } } }) } : {}) };
    const started = tracked.spawnOptions;
    tracked.agentRuntimeDaemonServiceAuthorityFilePath = transport.authority.path;
    await writeSessionMarker({ trackingKey: tracked.trackingKey, pid: tracked.pid, happySessionId: sessionId, startedBy: 'daemon',
      cwd: fixture.fixture.happyHomeDir, agentRuntimeDaemonServiceAuthorityFilePath: transport.authority.path,
      respawn: buildSessionRunnerRespawnDescriptorV1FromSpawnOptions(tracked.spawnOptions)!,
      scopedSessionRequester: tracked.scopedSessionRequester });

    const { handoff: { providerBinding }, cleanup } = await prepareRunnerProviderBindingReplacement({
      selection: { connectedAccountSelection: accountModel,
        connectedAccountBinding: { purpose, target: { kind: 'account', account } } },
      signal: new AbortController().signal, dispatch: send });
    for (const phase of ['prepare', 'commit'] as const) {
      await expect(dispatch({ kind: 'session.open.attest', requestId: `open-${phase}`, phase, providerSessionId: null,
        request: { kind: 'create', sessionId, cwd: fixture.fixture.happyHomeDir, providerBinding } })).resolves.toMatchObject({ ok: true });
    }
    const leave = await dispatch({ kind: 'model_transition.refresh',
      selection: { agentTargetKey, providerConnectionId: null, modelId: 'own-model' } });
    if (startedOn !== 'a shared model') {
      // That start left out the Agent's own sign-in, so the running Agent can't change to its own model.
      expect(leave).toMatchObject({ ok: false, error: { code: 'provider_authorization_changed' } });
      expect(tracked.spawnOptions).toEqual(started);
      await cleanup();
      return;
    }
    // It can leave that model again while it runs, as before.
    expect(leave).toMatchObject({ ok: true, result: { status: 'unchanged' } });
    // Stop closes what the runner held.
    await cleanup();

    const kept = await readSessionMarker(tracked.trackingKey);
    expect(kept?.respawn?.modelSelection?.ref).toEqual(accountModel);
    expect(kept?.scopedSessionRequester?.picks?.teamCredentialBindings).toEqual([]);
  } finally {
    await removeSessionMarker(tracked.trackingKey);
    await transport.cleanup();
    await fixture.cleanup();
  }
});
