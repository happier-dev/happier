import { once } from 'node:events';
import { mkdir, readdir } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { createPlainSessionOwnerMetadataEnvelopeV1, createSessionOwnerMetadataV1, projectSessionOwnerCompatibilityViewV1, ProviderContributionV1Schema } from '@happier-dev/protocol';
import { resolveProviderConnectedAccountDeclarationsV1 } from '@happier-dev/protocol/providers/contributions';
import { resolveSessionModelSelectionFromMetadata } from '@happier-dev/agents/session/state/metadataReaders';
import type { AgentSessionRuntimeEvent } from '@happier-dev/plugin-sdk/agents/runtime';
import { projectSessionModelTransitionRequestedSelectionV1, SessionModelTransitionRequestV1Schema } from '@happier-dev/protocol/sessions/control/modelTransitionV1';
import { createSessionModelIntentCandidate } from '@/agent/runtime/identity/metadata/ownerRuntimeFacts';
import { ProviderEnforcedPermissionHandler } from '@/agent/permissions/providerEnforced/handler';
import { runInHostedSessionScope } from '@/agent/runtime/lifecycle/hostedSessionScope';
import {
  createExternalContributionFixtures,
  createLease,
  createNativeAgentRuntimeSessionPlanFixture,
  createSessionHostServiceOwners,
} from '@/agent/runtime/registry/engineRegistry/nativeAgentSession.composed.testkit';
import { createSessionProviderInputConsumer } from '@/agent/runtime/session/input/sessionProviderInputConsumer';
import { RunnerDaemonPluginServiceOperationV1Schema } from '@/agent/runtime/session/process/agentRuntimeDaemonPluginServicesProtocol';
import { prepareRunnerProviderBindingReplacement } from '@/agent/runtime/session/process/runnerDaemonPluginServices';
import { MessageQueue2 } from '@/agent/runtime/modeMessageQueue';
import { prepareRunnerProviderTransition } from '@/daemon/spawn/prepareRunnerProviderTransition';
import { prepareDaemonProviderLaunch } from '@/daemon/spawn/prepareDaemonProviderLaunch';
import { prepareDaemonSpawnChildEnvironment } from '@/daemon/spawn/prepareDaemonSpawnChildEnvironment';
import { withConfiguredDaemonTestHome } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import { createManagedRunLaunchFixture, MANAGED_RUN_FIXTURE_NATIVE_HOME_ENV } from '@/providers/lifecycle/managedRunLaunch.testkit';
import { createProviderLaunchResourceScope } from '@/providers/lifecycle/resourceScope';
import { createRuntimeProviderModelManagementServices } from '@/providers/modelManagement/runtimeServices';
import {
  assertProviderBindingHandoffMatchesSelection,
  consumeProviderBindingLaunchHandoffFromEnvironments,
  HAPPIER_PROVIDER_BINDING_LAUNCH_MATERIALIZATION_V1_ENV_KEY,
  serializeProviderBindingLaunchHandoffForEnv,
  type ProviderBindingLaunchHandoffV1,
} from '@/plugins/runtime/providerBindings/handoff';
import { buildPluginSessionBindingInput } from '@/plugins/runtime/runtimeCore/plugin/sessionLaunch';
import { createSessionModelTransitionCoordinator, type AuthorizedSessionModelTransitionTarget } from '@/providers/sessions/sessionModelTransitionCoordinator';
import { createProviderRedactionLease } from '@/providers/spawn/redaction';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { createMutableApiSessionClientFixture } from '@/testkit/backends/sessionFixtures';
import { MessageBuffer } from '@/ui/ink/messageBuffer';

const { fetchSessionById, patchSessionMetadataEnvelopeTuple, fetchAccountEncryptionCurrentness, callSessionRpc } = vi.hoisted(() => ({
  fetchSessionById: vi.fn(), patchSessionMetadataEnvelopeTuple: vi.fn(), fetchAccountEncryptionCurrentness: vi.fn(), callSessionRpc: vi.fn(),
}));
// The Home transport is the boundary for both the Session record and the running Session RPC.
vi.mock('@/session/transport/http/sessionsHttp', async importOriginal => ({
  ...await importOriginal<typeof import('@/session/transport/http/sessionsHttp')>(),
  fetchSessionById, fetchSessionByIdCompat: fetchSessionById, patchSessionMetadataEnvelopeTuple,
}));
vi.mock('@/api/client/accountEncryptionCurrentness', async importOriginal => ({
  ...await importOriginal<typeof import('@/api/client/accountEncryptionCurrentness')>(), fetchAccountEncryptionCurrentness,
}));
vi.mock('@/session/transport/rpc/sessionRpc', () => ({ callSessionRpc }));
import { setSessionModel } from './setSessionModel';

const purpose = { consumer: { pluginId: 'acme.shared-registry', localId: 'gateway' }, purpose: 'upstream' };
const accountModels: Readonly<Record<string, readonly string[]>> = {
  'first-account': ['shared', 'first-only'],
  'second-account': ['shared', 'second-only'],
};

it.each([
  { route: 'own environment-only account', nativeFiles: false },
  { route: 'member native-file account', nativeFiles: true },
])('preserves the Session binding and its custody for an $route', async ({ nativeFiles }) => {
  await withConfiguredDaemonTestHome({ prefix: 'session-account-model-',
    env: { [MANAGED_RUN_FIXTURE_NATIVE_HOME_ENV]: undefined } }, ({ homeDir }) => runInHostedSessionScope({ environment: {} }, async () => {
    const processEnv = { [MANAGED_RUN_FIXTURE_NATIVE_HOME_ENV]: join(homeDir, 'custodian-native') };
    await mkdir(processEnv[MANAGED_RUN_FIXTURE_NATIVE_HOME_ENV]);
    process.env[MANAGED_RUN_FIXTURE_NATIVE_HOME_ENV] = processEnv[MANAGED_RUN_FIXTURE_NATIVE_HOME_ENV];
    let accountOf: (capability: unknown) => string | null = () => null;
    const requests: { account: string | null; model: string; input: string }[] = [];
    const upstream = createServer(async (request, response) => {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const { model, input } = JSON.parse(Buffer.concat(chunks).toString()) as { model: string; input: string };
      requests.push({ account: accountOf(request.headers['x-fixture-capability']), model, input });
      response.writeHead(200).end('answered');
    });
    upstream.listen(0, '127.0.0.1');
    await once(upstream, 'listening');
    const address = upstream.address();
    if (!address || typeof address === 'string') throw new Error('Expected TCP Provider fixture');
    const fixture = await createManagedRunLaunchFixture({ directory: join(homeDir, 'fixture'), happyHomeDir: homeDir,
      physicalGateway: true, sourceEnvelopeTransport: 'cpx-v1', upstreamUrl: `http://127.0.0.1:${address.port}/responses`,
      connectedAccountModels: [{ id: 'shared', name: 'Shared' }],
      ...(nativeFiles ? { materializeInNativeHome: true, materializationFiles: [{ relativePath: 'models.json', utf8: '{}' }] } : {}),
    });
    const gateway = fixture.gateway!;
    accountOf = capability => {
      const target = gateway.requestAuthRegistry.authenticate(capability)?.resolvePurposeUse(purpose)?.binding.target;
      return target?.kind === 'account' ? target.account.accountId : null;
    };
    const registry = { ...fixture.lease.registry, contributes: { ...fixture.lease.registry.contributes,
      providersByContributionKey: new Map([...fixture.lease.registry.contributes.providersByContributionKey].map(([key, row]) => {
        const definition = ProviderContributionV1Schema.parse({ ...row.definition,
          connectedAccounts: row.definition.connectedAccounts?.map(family => ({ ...family,
            catalogObservation: { agent: fixture.lease.registry.contributes.agentDefinitionsById.get(fixture.agentId)!.identity } })) });
        return [key, { ...row, definition,
          connectedAccountDeclarations: resolveProviderConnectedAccountDeclarationsV1({ identity: row.identity, definition }) }];
      })),
    } };
    const lease = { ...fixture.lease, registry };
    const catalogs = createRuntimeProviderModelManagementServices({ machineId: fixture.machineId,
      acquireRuntimeLease: async () => lease, featureGate: { isEnabled: () => true },
      getAccountSettingsSnapshot: () => fixture.snapshot,
      resolveManagedPurposeBindingIntentSelection: gateway.purposeBindingOwner.resolveBindingIntentSelection,
      modelSettingsMutation: async (): Promise<never> => { throw new Error('Unexpected catalog mutation'); },
      // The vendor's own model listing is the external boundary: each account has its own.
      invokeConnectedAccountNativeModels: async request => {
        const asked = JSON.stringify(request.params);
        const account = Object.keys(accountModels).find(id => asked.includes(`"${id}"`));
        if (!account) throw new Error('Expected an exact account listing');
        return { ok: true, result: { agentId: fixture.agentId, source: 'dynamic', supportsFreeform: false,
          availableModels: accountModels[account]!.map(id => ({ id, name: id })) } };
      },
    });
    const connectedServices = { v: 2 as const, bindingsByServiceId: {
      'acme.shared-registry/accounts': { source: 'connected' as const, profileId: 'second-account' } } };
    const chosen = { source: 'connected_account' as const, purpose, endpointTemplateId: 'api',
      agentTargetKey: fixture.agentTargetKey, modelId: 'shared' };
    const converted = createSessionOwnerMetadataV1({ metadata: { flavor: fixture.agentId, connectedServices,
      modelSelectionIntentV2: { v: 2, updatedAt: 10, ref: chosen } } });
    if (!converted.ok) throw new Error(JSON.stringify(converted));
    const rawSession = { id: 'cmwdryqwk00inmcwxg5822z0k', active: false, activeAt: 1,
      metadataLayoutVersion: 1, encryptionMode: 'plain', metadata: JSON.stringify({ v: 1 }), metadataVersion: 1,
      ownerMetadata: createPlainSessionOwnerMetadataEnvelopeV1(converted.ownerMetadata), ownerMetadataVersion: 1,
      agentState: null, agentStateVersion: 0 };
    fetchSessionById.mockResolvedValue(rawSession);
    fetchAccountEncryptionCurrentness.mockResolvedValue({ mode: 'plain', version: 1,
      signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 });
    patchSessionMetadataEnvelopeTuple.mockResolvedValue({ success: true,
      sharedMetadata: { version: 2 }, ownerMetadata: { version: 2 }, agentState: { version: 1 } });
    const resources = createProviderLaunchResourceScope();
    const replacementResources = createProviderLaunchResourceScope();
    const redaction = createProviderRedactionLease({ values: [] });
    const backendTarget = { kind: 'backend' as const, backendId: fixture.agentId };
    const launchInput = {
      options: { directory: homeDir, backendTarget, machineId: fixture.machineId, connectedServices },
      effectiveBackendTarget: backendTarget, catalogAgentId: fixture.agentId,
      profileEnvironmentVariables: {}, daemonSpawnHooks: null, persistedProviderBinding: null,
      normalizedExistingSessionId: rawSession.id, processEnv, accountSettingsSnapshot: fixture.snapshot,
      providerRuntimeHomeDir: homeDir, resolveProvidersFeatureEnabled: () => true,
      resolveManagedPurposeBindingIntentSelection: gateway.purposeBindingOwner.resolveBindingIntentSelection,
      readModelProjection: catalogs.projectModels,
      pluginRuntimeLease: { currentRegistry: registry, acquire: async () => lease, release: async () => {} },
      launchResourceScope: resources,
    };
    // Each launch reads the choice the Session kept, as Home stored it.
    const change = async (modelId: string) => {
      patchSessionMetadataEnvelopeTuple.mockClear();
      await expect(setSessionModel({ credentials: { token: 'fixture', encryption: null },
        idOrPrefix: 'cmwdryqwk00inmcwxg5822z0k', modelId })).resolves.toMatchObject({ ok: true, status: 'intent_updated' });
      const kept = resolveSessionModelSelectionFromMetadata(projectSessionOwnerCompatibilityViewV1({
        sharedMetadata: { v: 1 }, ownerMetadata: patchSessionMetadataEnvelopeTuple.mock.calls[0]?.[0]?.patch.ownerMetadata.v }), fixture.agentTargetKey);
      if (!kept) throw new Error('Expected a stored model choice');
      return kept;
    };
    try {
      const unavailable = await change('first-only');
      const other = await prepareDaemonProviderLaunch({ ...launchInput, modelSelection: unavailable });
      expect.soft(other).toMatchObject({ ok: false,
        result: { errorDetail: { providerError: { code: 'provider_model_not_found' } } } });

      const kept = await change('shared');
      if (kept.v !== 2 || kept.ref.source !== 'connected_account') throw new Error('Expected the stored Connected Account model');
      const prepared = await prepareDaemonProviderLaunch({ ...launchInput, modelSelection: kept });
      if (!prepared.ok || !prepared.managedPurpose) throw new Error('Expected the Session account to serve the new model');
      const child = await prepareDaemonSpawnChildEnvironment({
        options: { ...prepared.options, existingSessionId: rawSession.id },
        effectiveModelSelection: kept, terminal: undefined, resolvedAgentId: fixture.agentId,
        profileEnvironmentVariables: {}, daemonSpawnHooks: null, pluginRuntimeRegistry: fixture.lease.registry,
        processEnv, connectedServiceAuth: null, connectedServiceMaterializationIdentity: null,
        providerBindingAttempt: null, managedPurpose: prepared.managedPurpose,
        providerAgentTargetKey: prepared.agentTargetKey, providerDiagnosticRedactionLease: redaction,
        launchResourceScope: resources });
      if (!child.ok) throw new Error(JSON.stringify(child.result));
      const daemonHandoff = child.spawnEnvironment.providerBindingLaunchHandoff;
      if (!daemonHandoff) throw new Error('Expected the daemon’s Connected Account launch');
      const initialHandoff = consumeProviderBindingLaunchHandoffFromEnvironments([{
        [HAPPIER_PROVIDER_BINDING_LAUNCH_MATERIALIZATION_V1_ENV_KEY]: serializeProviderBindingLaunchHandoffForEnv(daemonHandoff),
      }]);
      const connectedAccountBinding = initialHandoff?.connectedAccountBinding;
      expect(initialHandoff).toMatchObject({ connectedAccountBinding: { target: { kind: 'account',
        account: { accountId: 'second-account' } } }, providerBinding: {
        source: { kind: 'connected_account', account: { accountId: 'second-account' } }, model: { id: 'shared' } } });
      const send = async (environment: Readonly<Record<string, string>>, model: string, input: string) => {
        const response = await fetch(environment.RUN_PROVIDER_URL + '/responses', { method: 'POST', headers: {
          authorization: 'Bearer ' + environment.RUN_PROVIDER_TOKEN, 'content-type': 'application/json',
        }, body: JSON.stringify({ model, input }) });
        expect(await response.text()).toBe('answered');
      };
      if (!initialHandoff?.selection || !connectedAccountBinding) throw new Error('Expected the runner’s Connected Account launch');
      const replacement = (selection: Parameters<typeof prepareRunnerProviderBindingReplacement>[0]['selection'],
        options = child.trackedSpawnOptions, signal = new AbortController().signal) => prepareRunnerProviderBindingReplacement({
        selection, signal,
        dispatch: async rawOperation => {
          const operation = RunnerDaemonPluginServiceOperationV1Schema.parse(JSON.parse(JSON.stringify(rawOperation)));
          if (operation.kind === 'plugin_services.close_v1') return;
          if (operation.kind !== 'plugin_services.prepare_v1' || !operation.providerTransition
            || !('connectedAccountBinding' in operation.providerTransition)) throw new Error('Expected the runner’s qualified replacement');
          const providerTransition = await prepareRunnerProviderTransition({
            ...launchInput, options,
            modelSelection: { v: 2, updatedAt: 20, ref: operation.providerTransition.connectedAccountSelection },
            connectedAccountBinding: operation.providerTransition.connectedAccountBinding,
            launchResourceScope: replacementResources, memberLaunch: nativeFiles, isolatedNativeHomeSourceRoot: null,
          });
          return JSON.parse(JSON.stringify({ providerTransition }));
        },
      });
      if (nativeFiles) {
        const changed = await change('second-only');
        if (changed.v !== 2 || changed.ref.source !== 'connected_account') throw new Error('Expected a Connected Account model');
        const materializedDir = join(homeDir, 'providers', 'materialized');
        const before = (await readdir(materializedDir)).sort();
        await expect(replacement({ connectedAccountSelection: changed.ref, connectedAccountBinding })).rejects.toMatchObject({
          code: 'provider_switch_unsupported',
        });
        expect((await readdir(materializedDir)).sort()).toEqual(before);
        return;
      }
      await expect(replacement({ connectedAccountSelection: initialHandoff.selection, connectedAccountBinding }, {
        ...child.trackedSpawnOptions, connectedServices: { v: 2, bindingsByServiceId: {
          'acme.shared-registry/accounts': { source: 'connected', profileId: 'first-account' },
        } },
      })).rejects.toMatchObject({ code: 'provider_binding_changed' });

      const targetFromHandoff = (handoff: ProviderBindingLaunchHandoffV1): AuthorizedSessionModelTransitionTarget => {
        if (!handoff.selection || !handoff.connectedAccountBinding) throw new Error('Expected a Connected Account model');
        const selection = projectSessionModelTransitionRequestedSelectionV1(handoff.selection);
        assertProviderBindingHandoffMatchesSelection({ selection, connectedAccountSelection: handoff.selection, handoff });
        return { selection, policy: 'live', providerBinding: handoff.providerBinding,
          connectedAccountSelection: handoff.selection, connectedAccountBinding: handoff.connectedAccountBinding,
          sessionBindingMetadata: null, runtimeBindingBasis: null, revalidateBeforeEffect: async () => true };
      };
      const session = createMutableApiSessionClientFixture({ sessionId: rawSession.id,
        metadata: createTestMetadata({ modelSelectionIntentV2: kept }) });
      const conversationId = 'retained-native-conversation';
      const nativeOpens: { kind: string; model: string }[] = [];
      const { backend } = createExternalContributionFixtures(fixture.agentId);
      const agent = registry.contributes.agentDefinitionsById.get(fixture.agentId);
      if (!agent?.identity) throw new Error('Expected the installed fixture Agent identity');
      const plan = await createNativeAgentRuntimeSessionPlanFixture({
        agent, backend: { ...backend, pluginId: agent.identity.pluginId },
        lease: { ...createLease(fixture.agentId), pluginId: agent.identity.pluginId, localAgentId: agent.identity.localId },
        createSessionHostServiceOwners,
        sessionCapabilities: { open: ['create', 'resume'], delivery: ['newTurn'], cancel: false },
        sessionInput: buildPluginSessionBindingInput({ credentials: { token: 'fixture', encryption: null },
          directory: homeDir, backendTarget, modelSelection: kept, environmentVariables: child.extraEnvForChild }),
        prepareProviderBindingReplacement: ({ selection, signal }) => replacement(selection, child.trackedSpawnOptions, signal),
        runtime: { sessions: { async open(request, context) {
          const model = request.providerBinding?.model.id;
          const launchEnvironment = request.launchEnvironment?.values;
          if (!model || !launchEnvironment) throw new Error('Expected the native model and gateway environment');
          if (request.kind === 'resume') expect(request.providerSessionId).toBe(conversationId);
          nativeOpens.push({ kind: request.kind, model });
          const models = context.session.services.models.bind({
            read: () => ({ models: null, currentModelId: model }), subscribe: () => ({ dispose() {} }),
          });
          let listener: ((event: AgentSessionRuntimeEvent) => void) | undefined;
          let sequence = 0;
          return {
            async send(input) {
              await send(launchEnvironment, model, input.input.text);
              const emit = (event: Record<string, unknown>) => listener?.({ sessionId: context.session.id,
                emittedAtMs: ++sequence, sequence, ...event } as AgentSessionRuntimeEvent);
              emit({ kind: 'provider-session-id', providerSessionId: conversationId });
              emit({ kind: 'input-accepted', inputIds: input.inputIds, delivery: input.delivery });
              if (input.delivery.kind === 'newTurn') {
                emit({ kind: 'turn-start', turnId: input.delivery.turnId, startedBy: 'host' });
                emit({ kind: 'turn-complete', turnId: input.delivery.turnId });
              }
              return { status: 'admitted' };
            },
            watch(value) { listener = value; return { dispose() { listener = undefined; } }; },
            async dispose() { models.dispose(); },
          };
        } } },
      });
      const { operations: runtime } = await plan.config.createSessionRuntime({
        directory: homeDir, metadata: session.getMetadataSnapshot() ?? createTestMetadata(), machineId: fixture.machineId,
        agentTargetKey: fixture.agentTargetKey, providerBindingLaunchHandoff: initialHandoff,
        session, transcriptSession: session, messageBuffer: new MessageBuffer(), mcpServers: {},
        permissionHandler: new ProviderEnforcedPermissionHandler(session, { logPrefix: '[ConnectedAccountModel]' }),
        getPermissionMode: () => 'default', memoryRecallGuidanceEnabled: false, runnerProcessIdentity: null,
        startupModelSelection: null, runWithTerminalModelSelection: async () => { throw new Error('Expected a remote Session'); },
      });
      const input = createSessionProviderInputConsumer({ messageQueue: new MessageQueue2<{ id: string }, string>(() => 'mode'),
        session: { waitForMetadataUpdate: () => new Promise<boolean>(() => {}) } });
      const admission = (epochId: string) => ({ kind: 'action_required' as const, reason: 'generation_pending' as const,
        serviceId: 'host-runtime', groupId: 'model-transition', epochId });
      const coordinator = createSessionModelTransitionCoordinator({
        runId: 'connected-account-host', agentTargetKey: fixture.agentTargetKey,
        initialActiveTarget: targetFromHandoff(initialHandoff), initialActiveTargetConfirmed: true,
        readModelSelectionIntent: () => resolveSessionModelSelectionFromMetadata(session.getMetadataSnapshot(), fixture.agentTargetKey) ?? null,
        isCurrentRun: () => true, checkCurrentPublisherAuthority: async () => true,
        authorize: async () => { throw new Error('Expected to reopen the admitted account'); },
        publishIntent: async (selection, expected) => {
          const candidate = createSessionModelIntentCandidate({ selection, expected, notBefore: 20 }, undefined);
          session.updateMetadata(metadata => candidate.update(metadata ?? createTestMetadata()));
          const state = candidate.readState();
          return { accepted: state.accepted, updatedAt: state.updatedAt ?? 0 };
        },
        applyRuntime: async target => ({ status: target.selection.modelId === runtime.models?.read().currentModelId ? 'applied' : 'failed' }),
        publishActive: async () => {}, revokeActiveSelectionProof: async () => {},
        fencePromptAdmission: async epochId => { await input.enforceProviderInputAdmission(admission(epochId)); },
        clearPromptAdmission: async epochId => { await input.clearProviderInputAdmission(admission(epochId)); },
        transferPromptAdmission: (epochId, opts) => input.runProviderInputDispatchFromAdmission({ admission: admission(epochId), ...opts }),
      });
      runtime.setRuntimeReplacementLifecycle?.({
        beforeReplacement: async () => {}, onSuccessorBound: () => {}, onSuccessorUsable: async () => {},
        readPersonalModelSelection: coordinator.readReplacementPersonalModelSelection,
        onSuccessorProviderBindingAdmitted: async handoff => {
          expect(handoff).toMatchObject({ connectedAccountBinding, providerBinding: {
            source: { kind: 'connected_account', account: { accountId: 'second-account' } }, model: { id: 'second-only' },
          } });
          await coordinator.admitReplacementTarget(targetFromHandoff(handoff));
        },
      });
      try {
        await runtime.sendTurnPrompt('first message', { localId: 'first', turnId: 'first' });
        const resumeId = runtime.readSessionIdentity().sessionId;
        expect(resumeId).toBe(conversationId);
        if (!resumeId) throw new Error('Expected the original native conversation identity');
        fetchSessionById.mockResolvedValue({ ...rawSession, active: true });
        callSessionRpc.mockImplementation(async ({ request }) => {
          const decoded = SessionModelTransitionRequestV1Schema.parse(JSON.parse(JSON.stringify(request)));
          if ('unarm' in decoded) throw new Error('Expected a model pick');
          return coordinator.submit(decoded.selection, { source: 'command', applyTiming: decoded.applyTiming,
            connectedAccountBinding: decoded.connectedAccountBinding });
        });
        await expect(setSessionModel({ credentials: { token: 'fixture', encryption: null },
          idOrPrefix: rawSession.id, modelSelection: { ...initialHandoff.selection, modelId: 'second-only' },
          connectedAccountBinding, applyTiming: 'next_prompt' })).resolves.toMatchObject({ ok: true, status: 'armed' });
        const intent = resolveSessionModelSelectionFromMetadata(session.getMetadataSnapshot(), fixture.agentTargetKey);
        if (!intent) throw new Error('Expected a stored model pick');
        await expect(coordinator.submit(intent.ref, { source: 'prompt',
          restartRuntime: { required: false, getRuntimeLifetimeSignal: runtime.getRuntimeLifetimeSignal,
            run: () => runtime.resetOrDisposeRuntime(undefined, { kind: 'resume', providerSessionId: resumeId }) },
          runWithActiveSelection: async transfer => { await transfer({
            abortSignal: new AbortController().signal,
            dispatch: () => runtime.sendTurnPrompt('next message', { localId: 'second', turnId: 'second' }),
          }); },
        })).resolves.toMatchObject({ ok: true, activeSelection: { modelId: 'second-only' } });
      } finally {
        await coordinator.dispose();
        await runtime.resetOrDisposeRuntime();
      }
      expect(nativeOpens).toEqual([{ kind: 'create', model: 'shared' }, { kind: 'resume', model: 'second-only' }]);
      expect(requests).toEqual([
        { account: 'second-account', model: 'shared', input: 'first message' },
        { account: 'second-account', model: 'second-only', input: 'next message' },
      ]);
    } finally {
      await replacementResources.retire();
      await resources.retire();
      redaction.close();
      await fixture.cleanup();
      upstream.closeAllConnections();
      await new Promise<void>(resolve => upstream.close(() => resolve()));
    }
  }));
});
