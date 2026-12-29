import { access, mkdir, mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, it } from 'vitest';
import { DEFAULT_PROVIDER_SETTINGS_V1, FeaturesResponseSchema, ProviderConnectionIdSchema, ProviderSettingsV1Schema, splitProviderSettingsV1 } from '@happier-dev/protocol';
import { projectSelectedProviderConnectionV1, type SelectedProviderConnectionV1 } from '@happier-dev/protocol/providers/connections/selectedConnectionV1';
import { SavedSecretResourceMaterialsResponseV1Schema } from '@happier-dev/protocol/account/settings/savedSecretCatalogV1';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { sealSavedSecretResourceStoredContentV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { resolveProviderConnectionForMachine } from '@/providers/registry';
import { readLeasedAgentProviderBindingAdapter } from '@/plugins/runtime/providerBindings/adapter';
import { authorizeCurrentAgentRuntimeDaemonModelTransition, dispatchCurrentRunnerDaemonPluginService } from '@/agent/runtime/session/process/agentRuntimeDaemonServiceAuthorityClient';
import { RunnerDaemonProviderTransitionPreparationV1Schema } from '@/agent/runtime/session/process/agentRuntimeDaemonPluginServicesProtocol';
import { HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY, HAPPIER_CONNECTED_SERVICE_TARGET_MATERIALIZED_ROOT_ENV_KEY } from '@/daemon/connectedServices/connectedServiceChildEnvironment';
import { prepareDaemonSpawnLifecycle } from '@/daemon/spawn/prepareDaemonSpawnLifecycle';
import { MANAGED_RUN_FIXTURE_NATIVE_HOME_ENV } from '@/providers/lifecycle/managedRunLaunch.testkit';
import { resolveExecutionRunChildSelection } from '@/agent/runtime/bridges/executionRun/runtime/openInputs';
import { readProcessIdentityByPid } from '@/daemon/processIdentity';
import { hashProcessCommand } from '@/daemon/sessionRegistry';
import { adoptTrackedSessionRunnerIdentity } from '@/daemon/sessions/sessionReportCorrelation';
import { createAttachedManagedRunFixture, createAttachedManagedRunControlTransport } from './startDaemonSessionControlRuntime.accountManagedRun.testkit';

const connectionId = ProviderConnectionIdSchema.parse('requester-provider');
const missingSecretConnectionId = ProviderConnectionIdSchema.parse('missing-key-provider');
const modelId = 'selected-model';
const replacementModelId = 'replacement-model';
const providerKey = 'synthetic-requester-provider-key';

async function createRequesterProviderFixture({
  catalog = 'manual', requesterAccountId = 'session-requester', ...options
}: Readonly<{
  materializeInNativeHome?: true;
  requesterEncryption?: 'e2ee';
  catalog?: 'manual' | 'probe';
  requesterAccountId?: string;
  directory?: string;
  spawnPrerequisiteMarkerPath?: string;
  processEnv?: NodeJS.ProcessEnv;
}> = {}) {
  let selected: SelectedProviderConnectionV1 | null = null;
  const endpointUrl = 'https://1.1.1.1/v1';
  const resourceId = 'requester-provider-key';
  const ref = formatSharedSavedSecretRefV1(resourceId);
  const fixture = await createAttachedManagedRunFixture({ issuedRequester: true, requesterAccountId, ...options,
    // This computer can't read an encrypted requester's own list; it has what they lent to the Session.
    ...(options.requesterEncryption ? { coldProviderCatalog: true } : {}),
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
      const connectionIds = [connectionId, missingSecretConnectionId];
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
      selected = projectSelectedProviderConnectionV1({ snapshot, machineId, connectionId });
      return snapshot;
    },
  });
  adoptTrackedSessionRunnerIdentity(fixture.tracked, fixture.context.runner);
  const transport = await createAttachedManagedRunControlTransport(fixture);
  const send = (operation: Parameters<typeof dispatchCurrentRunnerDaemonPluginService>[0]['operation']) =>
    dispatchCurrentRunnerDaemonPluginService({ authority: transport.authority, operation });
  const lent = (): SelectedProviderConnectionV1 => {
    if (!selected) throw new Error('Expected a selected requester Provider');
    return { ...selected, credentials: [{ ref, value: providerKey }] };
  };
  return { fixture, transport, send, lent };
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
      boundProfiles: [],
      activeBindings: [],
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
