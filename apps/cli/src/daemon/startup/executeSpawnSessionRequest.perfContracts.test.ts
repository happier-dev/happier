import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getAgentCliRuntimeSpec } from '@happier-dev/agents';
import { resolveAgentCliOverrideEnvKey } from '@happier-dev/cli-common/agents/resolution';
import type { VendorResumeSupportParams } from '@/agent/catalog/types';
import { ConnectedServiceRuntimeRegistry } from '../connectedServices/runtimeRegistry/registry';

const hoisted = vi.hoisted(() => {
  const vendorResumeSupport = vi.fn((_: VendorResumeSupportParams) => true);
  const resolveSpawnBackendIdentity = vi.fn();
  const getVendorResumeSupport = vi.fn(async () => vendorResumeSupport);
  const requireCatalogEntry = vi.fn();
  const refreshAccountSettingsForMinimumVersion = vi.fn();
  const ensureSessionDirectory = vi.fn(async () => ({ ok: true as const, directoryCreated: false }));
  const prepareSessionTargetPlacement = vi.fn();
  const prepareDaemonConnectedServices = vi.fn();
  const routeSpawnModeAndWaitForWebhook = vi.fn();
  const prepareDaemonProviderLaunch = vi.fn();

  return {
    vendorResumeSupport,
    resolveSpawnBackendIdentity,
    getVendorResumeSupport,
    requireCatalogEntry,
    refreshAccountSettingsForMinimumVersion,
    ensureSessionDirectory,
    prepareSessionTargetPlacement,
    prepareDaemonConnectedServices,
    routeSpawnModeAndWaitForWebhook,
    prepareDaemonProviderLaunch,
  };
});

vi.mock('@/session/runtime/catalogHooks', () => ({
  getVendorResumeSupport: hoisted.getVendorResumeSupport,
}));

vi.mock('@/agent/catalog/registry', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/agent/catalog/registry')>();
  return {
    ...actual,
    findCatalogEntry: hoisted.requireCatalogEntry,
    requireCatalogEntry: hoisted.requireCatalogEntry,
  };
});

vi.mock('@/configuration', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/configuration')>();
  return {
    ...actual,
    configuration: {
      ...actual.configuration,
      happyHomeDir: '/tmp/happier-home',
      activeServerDir: '/tmp/happier-home/servers/active',
      activeServerId: 'cloud',
      serverUrl: 'https://api.happier.test',
      webappUrl: 'https://app.happier.test',
      currentCliVersion: '0.3.0-test',
    },
  };
});

vi.mock('@/settings/accountSettings/refreshAccountSettingsForMinimumVersion', () => ({
  refreshAccountSettingsForMinimumVersion: hoisted.refreshAccountSettingsForMinimumVersion,
}));

vi.mock('@/settings/accountSettings/activeAccountSettingsSnapshot', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/settings/accountSettings/activeAccountSettingsSnapshot')>();
  return {
    ...actual,
    getActiveAccountSettingsSnapshot: () => ({
      source: 'network',
      settings: {},
      settingsVersion: 1,
      loadedAtMs: 0,
      settingsSecretsReadKeys: [],
    }),
    getActiveAccountSettingsSnapshotLifetimeToken: () => 1,
  };
});

vi.mock('@/plugins/runtime/reload/singleton', () => {
  const registry = {
    contributes: {
      agentDefinitionsById: new Map([['pi', { id: 'pi' }]]),
      catalogEntriesById: { pi: {} },
      hookHandlersByHookId: new Map(),
      providerDefinitionsById: new Map(),
      acpBackendDefinitionsById: new Map(),
      backendExecutionSurfacesById: new Map(),
      pluginDeclarations: [],
      pluginEnablementById: {},
    },
    acquireAgentCatalogEntry: async (id: string) => (id === 'pi' ? {} : null),
  };
  const lease = {
    generation: 1,
    registry,
    release: vi.fn(),
  };
  return {
    pluginReloadController: {
      getState: () => ({ activeRegistry: registry }),
      isRuntimeRegistryCurrent: () => true,
      tryAcquireRuntimeRegistry: () => lease,
      acquireLease: () => lease,
      recoverFailedAccountCensus: vi.fn(async () => {}),
    },
  };
});

vi.mock('./prepareExecuteSpawnSessionRequest', () => ({
  prepareExecuteSpawnSessionRequest: async (options: Record<string, unknown>) => ({
    directory: options.directory ?? '/tmp/project',
    directoryKind: 'path' as const,
    environmentVariablesValidation: { env: {}, rejectedKeys: [] },
    normalizedExistingSessionId: '',
    effectiveResume: '',
    effectiveBackendTargetV2: { kind: 'backend', sourceKind: 'built_in', backendId: 'pi' },
    sessionAttachPayload: null,
    catalogAgentId: 'pi',
    daemonSpawnHooks: null,
    persistedProviderResumeState: { binding: null, modelSelection: null },
    modelSelection: undefined,
    profileId: undefined,
    managedTargetPlacement: options.managedTargetPlacement,
    memoryHighBytes: null,
  }),
}));

vi.mock('../spawn/resolveSpawnBackendIdentity', () => ({
  resolveSpawnBackendIdentity: hoisted.resolveSpawnBackendIdentity,
}));

vi.mock('./ensureSessionDirectory', () => ({
  ensureSessionDirectory: hoisted.ensureSessionDirectory,
}));

vi.mock('../spawn/spawnPluginRuntimeLease', () => ({
  createSpawnPluginRuntimeLease: () => {
    const registry = {
      contributes: {
        agentDefinitionsById: new Map([['pi', { id: 'pi', runtimeSpec: getAgentCliRuntimeSpec('pi') }]]),
        catalogEntriesById: { pi: {} },
        hookHandlersByHookId: new Map(),
        providerDefinitionsById: new Map(),
        acpBackendDefinitionsById: new Map(),
        backendExecutionSurfacesById: new Map(),
        pluginDeclarations: [],
        pluginEnablementById: {},
      },
      acquireAgentCatalogEntry: async (id: string) => (id === 'pi' ? {} : null),
    };
    const lease = { generation: 1, registry, release: vi.fn(async () => {}) };
    return {
      currentRegistry: registry,
      projectRefusals: new Map(),
      acquire: async () => lease,
      release: vi.fn(async () => {}),
    };
  },
}));

vi.mock('../spawn/prepareSessionTargetPlacement', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../spawn/prepareSessionTargetPlacement')>();
  return {
    ...actual,
    prepareSessionTargetPlacement: hoisted.prepareSessionTargetPlacement,
  };
});

vi.mock('../spawn/prepareDaemonConnectedServices', () => ({
  prepareDaemonConnectedServices: hoisted.prepareDaemonConnectedServices,
}));

vi.mock('../spawn/prepareDaemonProviderLaunch', () => ({
  prepareDaemonProviderLaunch: hoisted.prepareDaemonProviderLaunch,
}));

vi.mock('../spawn/prepareDaemonSpawnChildEnvironment', () => ({
  prepareDaemonSpawnChildEnvironment: vi.fn(async (input: { options: Record<string, unknown> }) => ({
    ok: true,
    spawnEnvironment: {
      ok: true,
      extraEnv: {},
      unsetEnvKeys: [],
      providerBindingLaunchHandoff: null,
      providerEnvironmentKeys: [],
    },
    extraEnv: {},
    extraEnvForChild: {},
    trackedSpawnOptions: input.options,
    terminalRequest: { requested: null },
    revalidateManagedProviderBeforeCommit: async () => ({ ok: true as const }),
    sanitizeDiagnosticText: (s: string) => s,
    createStreamingSanitizer: undefined,
  })),
}));

vi.mock('@/agent/runtime/registry/engineRegistry', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/agent/runtime/registry/engineRegistry')>();
  return {
    ...actual,
    resolveBackendExecutionSurfaces: vi.fn(async () => ({})),
  };
});

vi.mock('../spawn/prepareAgentRuntimeSessionBridge', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../spawn/prepareAgentRuntimeSessionBridge')>();
  return {
    ...actual,
    resolveRunnerAgentSessionDescriptorForLease: vi.fn(async () => null),
  };
});

vi.mock('../spawn/routeSpawnModeAndWaitForWebhook', async (importOriginal) => ({
  ...await importOriginal<typeof import('../spawn/routeSpawnModeAndWaitForWebhook')>(),
  routeSpawnModeAndWaitForWebhook: hoisted.routeSpawnModeAndWaitForWebhook,
}));

vi.mock('../spawn/createSpawnLifecycleCallbacks', () => ({
  createSpawnLifecycleCallbacks: () => ({
    extraEnvForChildWithMessage: {},
    unsetEnvKeys: [],
    runnerAgentSessionBootstrapAuthorization: null,
    spawnLifecycleCallbacks: {
      registerConnectedServiceSpawnTarget: vi.fn(),
      registerSpawnResourceCleanupForSession: vi.fn(),
      consumeSessionAttachCleanupForSession: vi.fn(),
      cleanupPendingSessionAttach: vi.fn(async () => {}),
      persistAcceptedSpawnMarker: vi.fn(async () => {}),
      removeAcceptedSpawnMarkerIfOwned: vi.fn(async () => true),
    },
  }),
}));

function buildBaseParams(extraOptions: Record<string, unknown> = {}) {
  return {
    options: {
      directory: '/tmp/project',
      backendTarget: { kind: 'backend', backendId: 'pi', sourceKind: 'built_in' },
      ...extraOptions,
    },
    credentials: {
      token: 'token-1',
      encryption: { type: 'legacy' as const, secret: new Uint8Array([1, 2, 3]) },
    },
    api: { getOrCreateSession: async () => ({ id: 'session-1',
        sessionCreationOutcome: { disposition: 'created', organizationPlacement: { folderId: null, tagIds: [] } },
        launchWitness: { accountEncryptionMode: 'plain', rawSession: {
          id: 'session-1', encryptionMode: 'plain', metadata: '{}', metadataVersion: 0,
          agentState: null, agentStateVersion: 0, seq: 0,
        } },
        encryptionMode: 'plain', metadata: {}, agentState: null, metadataVersion: 0, agentStateVersion: 0, seq: 0,
    }) } as never,
    connectedServicesMaterializationBaseDir: '/tmp/connected-services',
    connectedServiceRefreshCoordinator: null,
    connectedServiceQuotasCoordinator: null,
    connectedServiceRuntimeRegistry: new ConnectedServiceRuntimeRegistry(),
    trackedSessionsByKey: new Map(),
    spawnAwaiterByKey: new Map(),
    spawnResultResolverByKey: new Map(),
    spawnWebhookTimeoutByKey: new Map(),
    resolveCanonicalTrackedSessionId: vi.fn(() => 'tracked-session-1'),
    onChildExited: vi.fn(),
    spawnResourceCleanupByKey: new Map(),
    sessionAttachCleanupByKey: new Map(),
    processEnv: { [resolveAgentCliOverrideEnvKey('pi')]: process.execPath },
  } as const;
}

describe('executeSpawnSessionRequest perf contracts (A4 & A9)', () => {
  beforeEach(() => {
    hoisted.requireCatalogEntry.mockReset().mockReturnValue({});
    hoisted.resolveSpawnBackendIdentity.mockReset().mockResolvedValue({
      ok: true,
      normalizedExistingSessionId: '',
      effectiveResume: '',
      effectiveBackendTargetV2: { kind: 'backend', sourceKind: 'built_in', backendId: 'pi' },
      sessionAttachPayload: null,
      catalogAgentId: 'pi',
      persistedProviderResumeState: { binding: null, modelSelection: null },
    });
    hoisted.prepareDaemonProviderLaunch.mockReset().mockImplementation(async (input: { options: Record<string, unknown> }) => ({
      ok: true,
      options: input.options,
      attempt: null,
      agentTargetKey: null,
      providerSessionId: null,
    }));
    hoisted.prepareDaemonConnectedServices.mockReset().mockImplementation(async (input: { options: Record<string, unknown> }) => ({
      ok: true,
      options: input.options,
      auth: null,
      materializationIdentity: null,
      effectiveBindings: null,
      materializationKey: null,
      authSessionId: null,
      qualifiedPurposeBindingSnapshot: null,
    }));
    hoisted.routeSpawnModeAndWaitForWebhook.mockReset().mockImplementation(async (input: { revalidateBeforeCommit?: () => Promise<unknown> }) => {
      const refusal = await input.revalidateBeforeCommit?.();
      if (refusal) return refusal;
      return { type: 'success', sessionId: 'session-1' };
    });
  });

  it('starts the idle host for an explicitly plain fresh Session while settings are pending', async () => {
    const { executeSpawnSessionRequest } = await import('./executeSpawnSessionRequest');
    const caller = new AbortController();
    const settingsPending = Promise.withResolvers<boolean>();
    const settingsRead = Promise.withResolvers<void>();
    hoisted.refreshAccountSettingsForMinimumVersion.mockImplementationOnce(() => {
      settingsRead.resolve();
      return settingsPending.promise;
    });
    let prestartSignal: AbortSignal | undefined;
    const prestart = vi.fn(async (signal: AbortSignal) => {
      prestartSignal = signal;
    });
    const spawn = executeSpawnSessionRequest({
      ...buildBaseParams({ terminal: { mode: 'plain' }, accountSettingsVersionHint: 2 }),
      freshCallerDemand: caller.signal,
      sessionHost: { prestart },
    } as never);

    try {
      await settingsRead.promise;
      expect(prestart).toHaveBeenCalledWith(expect.any(AbortSignal), { preloadRunner: false });
      caller.abort();
      expect(prestartSignal?.aborted).toBe(true);
    } finally {
      settingsPending.resolve(true);
      await spawn;
    }
  });

  it('A4: overlaps prepareSessionTargetPlacement with prepareDaemonConnectedServices', async () => {
    const { executeSpawnSessionRequest } = await import('./executeSpawnSessionRequest');

    let placementStarted = false;
    let connectedServicesStartedDuringPlacement = false;
    let releasePlacement!: () => void;
    let releaseConnectedServices!: () => void;

    hoisted.prepareSessionTargetPlacement.mockImplementationOnce(async () => {
      placementStarted = true;
      await new Promise<void>((resolve) => { releasePlacement = resolve; });
      return {
        ok: false,
        result: { type: 'error', errorCode: 'SPAWN_VALIDATION_FAILED', errorMessage: 'stop-after-overlap' },
      };
    });

    hoisted.prepareDaemonConnectedServices.mockImplementationOnce(async () => {
      connectedServicesStartedDuringPlacement = placementStarted;
      await new Promise<void>((resolve) => { releaseConnectedServices = resolve; });
      return { ok: true, auth: null, materializationIdentity: null };
    });

    const spawnPromise = executeSpawnSessionRequest(
      buildBaseParams({
        managedTargetPlacement: { managedId: 'managed-1' },
      }) as never,
    );

    await vi.waitFor(() => {
      expect(placementStarted).toBe(true);
      expect(connectedServicesStartedDuringPlacement).toBe(true);
    }, { timeout: 5_000 });

    releasePlacement();
    releaseConnectedServices();

    const result = await spawnPromise;
    expect(result).toMatchObject({ type: 'error', errorMessage: 'stop-after-overlap' });
  });

  it('A9: invokes beforeSessionRunnerLaunch (revalidateLaunchAdmission) once instead of three times', async () => {
    const { executeSpawnSessionRequest } = await import('./executeSpawnSessionRequest');
    const beforeSessionRunnerLaunch = vi.fn(async () => true);

    const result = await executeSpawnSessionRequest(
      buildBaseParams({
        beforeSessionRunnerLaunch,
      }) as never,
    );

    expect(result).toEqual({ type: 'success', sessionId: 'session-1' });
    expect(beforeSessionRunnerLaunch).toHaveBeenCalledTimes(1);
  });

  it('F18: invokes connected-service materialization cleanupOnFailure when parallel target placement refuses', async () => {
    const { executeSpawnSessionRequest } = await import('./executeSpawnSessionRequest');
    const disposePurposeLease = vi.fn(async () => {});
    const cleanupOnFailure = vi.fn(async () => {});

    hoisted.prepareSessionTargetPlacement.mockResolvedValueOnce({
      ok: false,
      result: {
        type: 'error',
        errorCode: 'SPAWN_VALIDATION_FAILED',
        errorMessage: 'target-placement-refused',
      },
    });

    hoisted.prepareDaemonConnectedServices.mockImplementationOnce(async (input: { options: Record<string, unknown> }) => ({
      ok: true,
      options: input.options,
      auth: {
        materializationPurposeLease: { dispose: disposePurposeLease },
        cleanupOnFailure,
        cleanupOnExit: vi.fn(async () => {}),
      },
      materializationIdentity: null,
      effectiveBindings: null,
      materializationKey: null,
      authSessionId: null,
      qualifiedPurposeBindingSnapshot: null,
    }));

    const result = await executeSpawnSessionRequest(
      buildBaseParams({
        managedTargetPlacement: { managedId: 'managed-f18' },
      }) as never,
    );

    expect(result).toMatchObject({ type: 'error', errorMessage: 'target-placement-refused' });
    expect(disposePurposeLease).toHaveBeenCalledTimes(1);
    expect(cleanupOnFailure).toHaveBeenCalledTimes(1);
  });
});
