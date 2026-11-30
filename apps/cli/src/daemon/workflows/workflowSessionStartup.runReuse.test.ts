import axios from 'axios';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { ConnectedAccountCatalogRowReadResponseV1Schema } from '@happier-dev/protocol/connect/connectedAccountConfigurationRowsV1';
import { HomeSessionDefaultsProjectionV1Schema } from '@happier-dev/protocol/home/governance/projection';
import { FeaturesResponseSchema } from '@happier-dev/protocol';
import { SpawnDaemonSessionRequestSchema } from '@/rpc/handlers/spawnSessionOptionsContract';
import { SessionCreationTargetPreparationRequestV1Schema } from '@happier-dev/protocol/sessions/creation/sessionCreationTargetPreparationV1';
import * as persistence from '@/persistence';
import * as machineRpc from '@/session/transport/rpc/machineRpc';
import * as cliActionExecutorHarness from '@/session/actions/createCliActionExecutorHarness';
import * as serverFeaturesClient from '@/features/serverFeaturesClient';
import { createAccountEncryptionCurrentnessFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { resetInMemoryAccountSettingsContextForTests } from '@/settings/accountSettings/bootstrapAccountSettingsContext';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { prepareSessionCreationTarget } from '@/session/creation/prepareSessionCreationTarget';
import { buildCommittedLaunchMetadata } from '@/agent/runtime/createSessionMetadata';
import { createHostActionOperationRuntime } from '@/daemon/actionOperations/createHostActionOperationRuntime';
import { normalizeSpawnSessionNonceResolution } from '@happier-dev/protocol/sessions/spawnSessionNonce';
import { createWorkflowRunSessionStartupScope, deriveWorkflowSessionCreationTag } from './workflowSessionStartup';
import {
  createAdmittedFreshWorkflowSessionConversation,
  runAdmittedObservedWorkflowSessionStartup,
} from './workflowSessionStartup.testkit';

function makeToken(accountId: string): string {
  return `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
}

let runtime: Awaited<ReturnType<typeof createAdmittedPluginRuntimeFixture>>;
beforeAll(async () => {
  runtime = await createAdmittedPluginRuntimeFixture({
    controller: pluginReloadController,
    runtimeOptions: { pluginIds: ['happier.agent.claude'] },
  });
});
afterAll(async () => {
  await runtime?.dispose();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  resetInMemoryAccountSettingsContextForTests();
});

function installHomeAndMachineBoundaries(credentials: persistence.StoredCredentials, options: Readonly<{
  spawnDelayMs?: number;
}> = {}) {
  let spawnCounter = 0;
  let authenticatedFeaturesHttpCalls = 0;
  const spawnedRequests: Array<{ sessionId: string; spawnNonce?: string; sessionCreationTag?: string }> = [];
  const metadataBySessionId = new Map<string, ReturnType<typeof buildCommittedLaunchMetadata>>();

  vi.spyOn(persistence, 'readStoredCredentials').mockResolvedValue(credentials);

  const readyFeatures = FeaturesResponseSchema.parse({
    features: {},
    capabilities: { serverIdentity: { serverIdentityId: 'server-identity-1' } },
  });

  vi.stubGlobal('fetch', vi.fn(async (input: unknown) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : (input as Request).url);
    if (url.pathname === '/v1/features/authenticated' || url.pathname === '/v1/features') {
      if (url.pathname === '/v1/features/authenticated') authenticatedFeaturesHttpCalls++;
      return new Response(JSON.stringify(readyFeatures), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    return new Response('{}', { status: 200 });
  }));

  vi.spyOn(axios, 'get').mockImplementation(async input => {
    const path = new URL(String(input)).pathname;
    if (path === '/v2/account/settings') return { status: 200, data: { version: 9, content: { t: 'plain', v: {} } } };
    if (path === '/v2/account/settings/history') return { status: 200, data: { snapshots: [] } };
    if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
    if (path === '/v1/account/encryption/currentness') return { status: 200, data: createAccountEncryptionCurrentnessFixture() };
    if (path === '/v1/account/entity-rows/connected-accounts/purposes') {
      return {
        status: 200,
        data: ConnectedAccountCatalogRowReadResponseV1Schema.parse({
          status: 'present',
          revision: 3,
          content: { t: 'plain', v: { key: 'purposes', value: { v: 1, bindings: [] } } },
        }),
      };
    }
    const sessionMatch = /^\/v2\/sessions\/([^/]+)$/.exec(path);
    if (sessionMatch) {
      const sessionId = sessionMatch[1]!;
      const birthMetadata = metadataBySessionId.get(sessionId);
      return {
        status: 200,
        data: {
          session: createSessionRecordFixture({
            id: sessionId,
            encryptionMode: 'plain',
            metadata: JSON.stringify({ path: process.cwd(), host: 'fixture', ...birthMetadata }),
          }),
        },
      };
    }
    return { status: 404, data: { error: 'unsupported' } };
  });

  vi.spyOn(axios, 'post').mockImplementation(async input => {
    if (new URL(String(input)).pathname === '/v2/sessions/lookup-by-tags') {
      return { status: 200, data: { sessions: [] } };
    }
    throw new Error(`Unexpected Home mutation: ${String(input)}`);
  });

  vi.spyOn(axios, 'request').mockImplementation(async ({ url }) => {
    if (new URL(String(url)).pathname === '/v1/home/governance/get') {
      return { status: 200, data: HomeSessionDefaultsProjectionV1Schema.parse({ homeDefaults: null }) };
    }
    throw new Error(`Unexpected Home Action: ${String(url)}`);
  });

  const machineBoundary: typeof machineRpc.callExactMachineRpc = async ({ method, request }) => {
    if (method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
      return {
        protocolVersion: 1,
        projection: {
          v: 2,
          generation: 1,
          familiesById: {},
          agentsById: {
            claude: {
              id: 'claude',
              title: 'Claude',
              capabilities: { sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } },
            },
          },
        },
      };
    }
    if (method === RPC_METHODS.CAPABILITIES_DETECT) {
      return {
        protocolVersion: 1,
        results: {
          'cli.claude': {
            ok: true,
            checkedAt: 1,
            data: {
              installed: true,
              version: null,
              latestVersion: null,
              update: { supported: false, command: null },
              signIn: { status: 'signedIn', loginSupport: 'unsupported' },
              platform: { supported: true },
              install: { available: false, mode: 'none', sizeBytes: null, guideUrl: null },
              dependencies: [],
            },
          },
        },
      };
    }
    if (method === RPC_METHODS.DAEMON_SESSION_CREATION_DIRECTORY_PREFLIGHT) {
      return prepareSessionCreationTarget({
        request: SessionCreationTargetPreparationRequestV1Schema.parse(request),
      });
    }
    if (method !== RPC_METHODS.SPAWN_HAPPY_SESSION) {
      throw new Error(`Unexpected Machine method: ${method}`);
    }
    if (options.spawnDelayMs) {
      await new Promise(resolve => setTimeout(resolve, options.spawnDelayMs));
    }
    const parsed = SpawnDaemonSessionRequestSchema.parse(request);
    spawnCounter++;
    const sessionId = `workflow-session-${spawnCounter}`;
    const birthMetadata = buildCommittedLaunchMetadata({
      options: parsed,
      directory: process.cwd(),
      accountSettings: {},
    });
    metadataBySessionId.set(sessionId, birthMetadata);
    spawnedRequests.push({
      sessionId,
      spawnNonce: parsed.spawnNonce,
      sessionCreationTag: parsed.sessionCreationTag,
    });
    return {
      type: 'success',
      sessionId,
      sessionCreationOutcome: {
        disposition: 'created',
        organizationPlacement: { folderId: null, tagIds: [] },
      },
    };
  };

  vi.spyOn(machineRpc, 'callExactMachineRpc').mockImplementation(machineBoundary);
  vi.spyOn(machineRpc, 'callMachineRpc').mockImplementation(machineBoundary);

  return {
    getAuthenticatedFeaturesHttpCalls: () => authenticatedFeaturesHttpCalls,
    spawnedRequests,
  };
}

function countAuthenticatedFeaturesCalls(spy: ReturnType<typeof vi.spyOn>): number {
  return spy.mock.calls.filter(call => Boolean((call[0] as { token?: string } | undefined)?.token)).length;
}

describe('workflowSessionStartup Run-claim harness & /v1/features reuse', () => {
  it('reuses the startup action executor harness and /v1/features read across 3 sequential fresh agent steps in one Run claim (3 -> 1) and rebuilds on a new Run claim', async () => {
    const credentials: persistence.StoredCredentials = {
      token: makeToken('workflow-account-1'),
      encryption: null,
      credentialProvenance: 'stored_session',
    };
    const boundary = installHomeAndMachineBoundaries(credentials);
    const harnessSpy = vi.spyOn(cliActionExecutorHarness, 'createCliActionExecutorHarness');
    const featuresSpy = vi.spyOn(serverFeaturesClient, 'fetchServerFeaturesSnapshot');

    const claim1 = new AbortController();
    const runStartupScope1 = createWorkflowRunSessionStartupScope({ signal: claim1.signal });
    const createRun1 = createAdmittedFreshWorkflowSessionConversation({
      credentials,
      serverId: 'server-1',
      machineId: 'machine-1',
      workDepth: 0,
      originRunId: 'workflow-run-1',
      runStartupScope: runStartupScope1,
      machineAdmissionTransport: async () => ({ status: 'accepted', localId: 'unused' }),
    });
    // Exclude the 1 testkit host harness build done during test setup above.
    harnessSpy.mockClear();
    featuresSpy.mockClear();

    const results = [];
    for (const stepId of ['step-1', 'step-2', 'step-3'] as const) {
      const conversation = await runWithServerHttpBaseUrl('https://workflow-home.example', () => createRun1({
        selection: {
          agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
        },
        workspace: { machineId: 'machine-1', directory: process.cwd(), checkoutRootPath: process.cwd() },
        creationKey: `workflow:run-1:${stepId}`,
        signal: claim1.signal,
      }));
      results.push(conversation);
    }

    expect(results.map(r => r.sessionId)).toEqual([
      'workflow-session-1',
      'workflow-session-2',
      'workflow-session-3',
    ]);
    expect(new Set(boundary.spawnedRequests.map(r => r.spawnNonce)).size).toBe(3);
    expect(new Set(boundary.spawnedRequests.map(r => r.sessionCreationTag)).size).toBe(3);

    // Cost contract: 3 sequential fresh steps -> 1 startup harness build & 1 /v1/features read.
    expect({
      harnessBuilds: harnessSpy.mock.calls.length,
      featuresReads: countAuthenticatedFeaturesCalls(featuresSpy),
      featuresHttpCalls: boundary.getAuthenticatedFeaturesHttpCalls(),
    }).toEqual({
      harnessBuilds: 1,
      featuresReads: 1,
      featuresHttpCalls: 1,
    });

    // A new Run claim must rebuild the harness and re-read /v1/features (never shared across Runs).
    runStartupScope1.dispose();
    const claim2 = new AbortController();
    const runStartupScope2 = createWorkflowRunSessionStartupScope({ signal: claim2.signal });
    const createRun2 = createAdmittedFreshWorkflowSessionConversation({
      credentials,
      serverId: 'server-1',
      machineId: 'machine-1',
      workDepth: 0,
      originRunId: 'workflow-run-2',
      runStartupScope: runStartupScope2,
      machineAdmissionTransport: async () => ({ status: 'accepted', localId: 'unused' }),
    });
    // Exclude the 1 testkit host harness build done during createRun2 setup.
    const harnessCountBeforeRun2 = harnessSpy.mock.calls.length;

    const run2Step1 = await runWithServerHttpBaseUrl('https://workflow-home.example', () => createRun2({
      selection: {
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
      },
      workspace: { machineId: 'machine-1', directory: process.cwd(), checkoutRootPath: process.cwd() },
      creationKey: 'workflow:run-2:step-1',
      signal: claim2.signal,
    }));
    runStartupScope2.dispose();

    expect(run2Step1.sessionId).toBe('workflow-session-4');
    expect(harnessSpy.mock.calls.length - harnessCountBeforeRun2).toBe(1);
    expect(countAuthenticatedFeaturesCalls(featuresSpy)).toBe(2);
    expect(boundary.getAuthenticatedFeaturesHttpCalls()).toBe(2);
  });

  it('clears the Run startup scope immediately on claim.signal abort so subsequent startups rebuild and re-read', async () => {
    const credentials: persistence.StoredCredentials = {
      token: makeToken('workflow-account-abort'),
      encryption: null,
      credentialProvenance: 'stored_session',
    };
    const boundary = installHomeAndMachineBoundaries(credentials);
    const harnessSpy = vi.spyOn(cliActionExecutorHarness, 'createCliActionExecutorHarness');
    const featuresSpy = vi.spyOn(serverFeaturesClient, 'fetchServerFeaturesSnapshot');

    const claimController = new AbortController();
    const runStartupScope = createWorkflowRunSessionStartupScope({ signal: claimController.signal });
    const create = createAdmittedFreshWorkflowSessionConversation({
      credentials,
      serverId: 'server-1',
      machineId: 'machine-1',
      workDepth: 0,
      originRunId: 'workflow-run-abort',
      runStartupScope,
      machineAdmissionTransport: async () => ({ status: 'accepted', localId: 'unused' }),
    });
    harnessSpy.mockClear();
    featuresSpy.mockClear();

    await runWithServerHttpBaseUrl('https://workflow-home.example', () => create({
      selection: {
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
      },
      workspace: { machineId: 'machine-1', directory: process.cwd(), checkoutRootPath: process.cwd() },
      creationKey: 'workflow:abort:step-1',
    }));

    expect(runStartupScope.disposed).toBe(false);
    expect(harnessSpy).toHaveBeenCalledTimes(1);
    expect(countAuthenticatedFeaturesCalls(featuresSpy)).toBe(1);

    // Aborting the claim signal clears the scope immediately and prevents future caching.
    claimController.abort('claim_lost');
    expect(runStartupScope.disposed).toBe(true);

    for (const stepId of ['step-2', 'step-3'] as const) {
      await runWithServerHttpBaseUrl('https://workflow-home.example', () => create({
        selection: {
          agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
        },
        workspace: { machineId: 'machine-1', directory: process.cwd(), checkoutRootPath: process.cwd() },
        creationKey: `workflow:abort:${stepId}`,
      }));
    }

    expect({
      harnessBuilds: harnessSpy.mock.calls.length,
      featuresReads: countAuthenticatedFeaturesCalls(featuresSpy),
      featuresHttpCalls: boundary.getAuthenticatedFeaturesHttpCalls(),
    }).toEqual({
      harnessBuilds: 3,
      featuresReads: 3,
      featuresHttpCalls: 3,
    });
  });

  it('never shares harness or /v1/features across distinct Accounts or encryption credentials', async () => {
    const accountAPlain: persistence.StoredCredentials = {
      token: makeToken('account-a'),
      encryption: null,
      credentialProvenance: 'stored_session',
    };
    const accountBPlain: persistence.StoredCredentials = {
      token: makeToken('account-b'),
      encryption: null,
      credentialProvenance: 'stored_session',
    };
    const accountAE2ee: persistence.StoredCredentials = {
      token: makeToken('account-a'),
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(7) },
      credentialProvenance: 'stored_session',
    };
    const boundary = installHomeAndMachineBoundaries(accountAPlain);
    const harnessSpy = vi.spyOn(cliActionExecutorHarness, 'createCliActionExecutorHarness');
    const featuresSpy = vi.spyOn(serverFeaturesClient, 'fetchServerFeaturesSnapshot');

    const claimController = new AbortController();
    const runStartupScope = createWorkflowRunSessionStartupScope({ signal: claimController.signal });
    const machineAdmissionTransport = async () => ({ status: 'accepted' as const, localId: 'unused' });

    const runWithCreds = async (credentials: persistence.StoredCredentials, creationKey: string) => {
      const accountId = credentials === accountBPlain ? 'account-b' : 'account-a';
      const operations = createHostActionOperationRuntime({
        machineId: 'machine-1',
        resolveAccountId: async () => accountId,
      });
      return await runWithServerHttpBaseUrl('https://workflow-home.example', () => runAdmittedObservedWorkflowSessionStartup({
        creationKey,
        runStartupScope,
        request: {
          credentials,
          serverId: 'server-1',
          machineId: 'machine-1',
          directory: process.cwd(),
          spawnNonce: creationKey,
          sessionCreationTag: deriveWorkflowSessionCreationTag('server-1', 'workflow-run-iso', creationKey),
          agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
          backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
          machineAdmissionTransport,
        },
      }, {
        serverId: 'server-1',
        machineId: 'machine-1',
        observeExecution: operations.observeExecution,
        rpcContext: {},
        transport: () => ({
          spawn: (request, options) => machineRpc.callExactMachineRpc({
            credentials,
            machineId: 'machine-1',
            method: RPC_METHODS.SPAWN_HAPPY_SESSION,
            request,
            ...options,
          }),
          resolveSpawnSessionByNonce: async (spawnNonce, options) => normalizeSpawnSessionNonceResolution(
            await machineRpc.callExactMachineRpc({
              credentials,
              machineId: 'machine-1',
              method: RPC_METHODS.DAEMON_SPAWN_SESSION_RESOLVE_BY_NONCE,
              request: { spawnNonce, ...(options?.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}) },
              ...(options?.signal ? { signal: options.signal } : {}),
            }),
          ),
        }),
        observeOperation: (target, options) => operations.handlers.getV2({
          operationId: target.operationId,
          ...(options.waitForTerminal ? { waitForTerminal: true } : {}),
          ...(options.includeSetupReview ? { includeSetupReview: true } : {}),
        }, options.signal ? { signal: options.signal } : undefined),
        cancelOperation: async target => operations.runner.cancel({ accountId, machineId: 'machine-1' }, target.operationId),
        cleanupOnFailure: async () => {},
      }));
    };

    await runWithCreds(accountAPlain, 'workflow:iso:a-plain');
    await runWithCreds(accountBPlain, 'workflow:iso:b-plain');
    // Same token as accountAPlain, different E2EE key: must still miss both caches
    // (the plain Home fixture rejects E2EE spawn downstream after harness construction).
    await runWithCreds(accountAE2ee, 'workflow:iso:a-e2ee').catch(() => undefined);
    runStartupScope.dispose();

    expect({
      harnessBuilds: harnessSpy.mock.calls.length,
      featuresReads: countAuthenticatedFeaturesCalls(featuresSpy),
      featuresHttpCalls: boundary.getAuthenticatedFeaturesHttpCalls(),
    }).toEqual({
      harnessBuilds: 3,
      featuresReads: 3,
      featuresHttpCalls: 3,
    });
  });

  it('keeps concurrent parallel steps isolated on the shared Run harness', async () => {
    const credentials: persistence.StoredCredentials = {
      token: makeToken('workflow-account-parallel'),
      encryption: null,
      credentialProvenance: 'stored_session',
    };
    const boundary = installHomeAndMachineBoundaries(credentials, { spawnDelayMs: 25 });
    const harnessSpy = vi.spyOn(cliActionExecutorHarness, 'createCliActionExecutorHarness');

    const claimController = new AbortController();
    const runStartupScope = createWorkflowRunSessionStartupScope({ signal: claimController.signal });
    const create = createAdmittedFreshWorkflowSessionConversation({
      credentials,
      serverId: 'server-1',
      machineId: 'machine-1',
      workDepth: 0,
      originRunId: 'workflow-run-parallel',
      runStartupScope,
      machineAdmissionTransport: async () => ({ status: 'accepted', localId: 'unused' }),
    });
    harnessSpy.mockClear();

    // Warm the harness on step 1, then run steps 2 & 3 concurrently on the reused harness.
    const step1 = await runWithServerHttpBaseUrl('https://workflow-home.example', () => create({
      selection: {
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
      },
      workspace: { machineId: 'machine-1', directory: process.cwd(), checkoutRootPath: process.cwd() },
      creationKey: 'workflow:parallel:step-1',
      signal: claimController.signal,
    }));
    const [step2, step3] = await runWithServerHttpBaseUrl('https://workflow-home.example', () => Promise.all([
      create({
        selection: {
          agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
        },
        workspace: { machineId: 'machine-1', directory: process.cwd(), checkoutRootPath: process.cwd() },
        creationKey: 'workflow:parallel:step-2',
        signal: claimController.signal,
      }),
      create({
        selection: {
          agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
        },
        workspace: { machineId: 'machine-1', directory: process.cwd(), checkoutRootPath: process.cwd() },
        creationKey: 'workflow:parallel:step-3',
        signal: claimController.signal,
      }),
    ]));
    runStartupScope.dispose();

    expect(new Set([step1.sessionId, step2.sessionId, step3.sessionId]).size).toBe(3);
    expect(new Set(boundary.spawnedRequests.map(r => r.spawnNonce)).size).toBe(3);
    expect(new Set(boundary.spawnedRequests.map(r => r.sessionCreationTag)).size).toBe(3);
    expect(harnessSpy).toHaveBeenCalledTimes(1);
  });
});
