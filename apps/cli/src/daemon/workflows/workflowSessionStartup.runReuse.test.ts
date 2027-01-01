import type { WorkflowRunStorageOperation } from '@happier-dev/protocol/workflows/workflowRunStorageV1';
import { rm } from 'node:fs/promises';
import axios from 'axios';
import tweetnacl from 'tweetnacl';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { ConnectedAccountCatalogRowReadResponseV1Schema, sealConnectedAccountCatalogContentV1 } from '@happier-dev/protocol/connect/connectedAccountConfigurationRowsV1';
import { HomeSessionDefaultsProjectionV1Schema } from '@happier-dev/protocol/home/governance/projection';
import { projectRequesterRolesV1 } from '@happier-dev/protocol/prompts/roles/requesterRolesV1';
import { PROMPT_LIBRARY_ROWS_ROUTE_V1 } from '@happier-dev/protocol/prompts/library/promptLibraryRowsV1';
import {
  createActionExecutor,
  DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1,
  DEFAULT_SESSION_AGENT_START_ALLOW_LISTS_V1,
  FeaturesResponseSchema,
  materializeWorkflowAcceptedSnapshotV1,
  NO_TEAM_CAPABILITIES_V1,
  resolveTeamAdmissionProjectionV1,
  sealWorkflowAcceptedSnapshotStoredEnvelopeV1,
  serializeWorkflowStoredContentEnvelopeV1,
  TeamSummaryV1Schema,
  WorkflowDefinitionV1Schema,
  convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1,
  createAccountScopedCryptoMaterialSnapshotV1,
  prepareWorkflowRunDataKeyV1,
  type AvailableAutomationAccountEncryptionV1,
} from '@happier-dev/protocol';
import { createProductionWorkflowRunCoordinator } from './production';
import { createEncryptedWorkflowRunKeyCensusFixture, createPlainWorkflowRunKeyCensusFixture, createWorkflowRunStorageTestkit } from './workflowRunStorage.testkit';
import { SpawnDaemonSessionRequestSchema } from '@/rpc/handlers/spawnSessionOptionsContract';
import { SessionCreationTargetPreparationRequestV1Schema } from '@happier-dev/protocol/sessions/creation/sessionCreationTargetPreparationV1';
import * as persistence from '@/persistence';
import * as machineRpc from '@/session/transport/rpc/machineRpc';
import * as cliActionExecutorHarness from '@/session/actions/createCliActionExecutorHarness';
import * as cliActionDeps from '@/session/actions/createCliActionDeps';
import * as accountSettingsBootstrap from '@/settings/accountSettings/bootstrapAccountSettingsContext';
import * as serverFeaturesClient from '@/features/serverFeaturesClient';
import * as authorizedSession from './authorizedSession';
import { createAccountEncryptionCurrentnessFixture, createAccountEncryptionCurrentnessRequestFixture, createEncryptedSessionContentFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { artifactListResponse } from '@/testkit/http/artifactHome';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { admitAccountWritePolicy, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { configuration } from '@/configuration';
import { resolveAccountSettingsCachePath, writeAccountSettingsCacheAtomic } from '@/settings/accountSettings/accountSettingsCache';
import { resetActiveAccountSettingsSnapshotForTests } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { resetInMemoryAccountSettingsContextForTests } from '@/settings/accountSettings/bootstrapAccountSettingsContext';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { prepareSessionCreationTarget } from '@/session/creation/prepareSessionCreationTarget';
import { buildCommittedLaunchMetadata } from '@/agent/runtime/createSessionMetadata';
import { createHostActionOperationRuntime } from '@/daemon/actionOperations/createHostActionOperationRuntime';
import { normalizeSpawnSessionNonceResolution } from '@happier-dev/protocol/sessions/spawnSessionNonce';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { writeSessionMarker, removeSessionMarker } from '@/daemon/sessionRegistry';
import { legacyPidSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';
import { WorkflowSessionCompositionError } from './workflowConversation';
import { createWorkflowRunSessionStartupScope, deriveWorkflowSessionCreationTag, resolveScopedWorkflowOriginSessionRoles } from './workflowSessionStartup';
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
  resetActiveAccountSettingsSnapshotForTests();
});

function installHomeAndMachineBoundaries(credentials: persistence.StoredCredentials, options: Readonly<{
  spawnDelayMs?: number;
  getAccountSettingsResponse?: () => Readonly<{ version: number; settings: Record<string, unknown> }>;
}> = {}) {
  let spawnCounter = 0;
  let authenticatedFeaturesHttpCalls = 0;
  let teamsGetHttpCalls = 0;
  let leadSessionGetHttpCalls = 0;
  const spawnedRequests: Array<{
    sessionId: string;
    spawnNonce?: string;
    sessionCreationTag?: string;
    permissionMode?: string;
  }> = [];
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
    if (path === '/v1/artifacts') return { status: 200, data: artifactListResponse(String(input), []) };
    if (path === PROMPT_LIBRARY_ROWS_ROUTE_V1) {
      return {
        status: 200,
        data: {
          status: 'listed',
          rows: [{ key: 'role-overrides', revision: 1, content: { t: 'plain', v: { key: 'role-overrides', value: { v: 1, overrides: {} } } } }],
        },
      };
    }
    if (path === '/v2/account/settings') {
      const response = options.getAccountSettingsResponse?.() ?? { version: 9, settings: {} };
      return { status: 200, data: { version: response.version, content: { t: 'plain', v: response.settings } } };
    }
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
      if (sessionId.startsWith('lead-session-')) {
        leadSessionGetHttpCalls++;
        return {
          status: 200,
          data: {
            session: createSessionRecordFixture({
              id: sessionId,
              encryptionMode: 'plain',
              workDepth: 0,
              metadata: JSON.stringify({
                path: process.cwd(),
                host: 'fixture',
                machineId: 'machine-1',
                flavor: 'claude',
              }),
            }),
          },
        };
      }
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

  vi.spyOn(axios, 'request').mockImplementation(async ({ url, data }) => {
    const pathname = new URL(String(url)).pathname;
    if (pathname === '/v1/home/governance/get') {
      return { status: 200, data: HomeSessionDefaultsProjectionV1Schema.parse({ homeDefaults: null }) };
    }
    if (pathname === '/v1/teams/get') {
      teamsGetHttpCalls++;
      const teamId = typeof data === 'object' && data !== null && 'teamId' in data && typeof (data as { teamId?: unknown }).teamId === 'string'
        ? (data as { teamId: string }).teamId
        : 'team-1';
      return {
        status: 200,
        data: TeamSummaryV1Schema.parse({
          id: teamId,
          name: `Team ${teamId}`,
          description: null,
          logo: null,
          archivedAt: null,
          recovery: null,
          policy: {
            v: 1,
            sessionCreationPolicy: 'private_default',
            externalSharingPolicy: 'allowed',
            defaultSessionHistoryAccess: 'from_membership',
            admissionMode: 'invite_only',
            authenticationPolicy: null,
            managedDefaults: null,
            homeDefaults: null,
          },
          managedDefaultsGroupIds: [],
          viewerRole: 'owner',
          capabilities: { ...NO_TEAM_CAPABILITIES_V1, viewTeam: true },
          admission: resolveTeamAdmissionProjectionV1(),
          counts: null,
        }),
      };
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
      ...(parsed.permissionMode ? { permissionMode: parsed.permissionMode } : {}),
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
    getTeamsGetHttpCalls: () => teamsGetHttpCalls,
    getLeadSessionGetHttpCalls: () => leadSessionGetHttpCalls,
    spawnedRequests,
  };
}

function countAuthenticatedFeaturesCalls(spy: ReturnType<typeof vi.spyOn>): number {
  return spy.mock.calls.filter((call: readonly unknown[]) => Boolean((call[0] as { token?: string } | undefined)?.token)).length;
}

describe('a Run step started with an API token', () => {
  const machine = { machineId: 'machine-1', installationId: 'installation-1' };
  const plainCredentials: persistence.StoredCredentials = { token: makeToken('person-1'), encryption: null, credentialProvenance: 'stored_session' };
  const limited = { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: ['workflow.run.start', 'session.spawn_new'] }, approve: false };

  async function startStep(options: Readonly<{ grant?: unknown; custodianAccountId?: string; encrypted?: boolean; home: () => unknown; cleanupOnFailure?: () => Promise<void> }>) {
    // An encrypted Account's own computer holds its keys. This one has saved nothing yet.
    const credentials: persistence.StoredCredentials = options.encrypted
      ? { ...plainCredentials, encryption: { type: 'legacy', secret: new Uint8Array(32).fill(7) } } : plainCredentials;
    const boundary = installHomeAndMachineBoundaries(credentials);
    const asked: string[] = [];
    if (options.encrypted) {
      const get = vi.mocked(axios.get).getMockImplementation()!;
      const current = await createAccountEncryptionCurrentnessRequestFixture(credentials)();
      const saved: Record<string, unknown> = {
        '/v1/account/encryption': { mode: 'e2ee', updatedAt: 1 },
        '/v1/account/encryption/currentness': current.data,
        '/v2/account/settings': { version: 0, content: null },
        '/v1/account/entity-rows/connected-accounts/purposes': ConnectedAccountCatalogRowReadResponseV1Schema.parse({ status: 'present', revision: 1,
          content: sealConnectedAccountCatalogContentV1({ mode: 'e2ee', writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
            material: { type: 'legacy', secret: new Uint8Array(32).fill(7) }, record: { key: 'purposes', value: { v: 1, bindings: [] } } }) }),
        [PROMPT_LIBRARY_ROWS_ROUTE_V1]: { status: 'listed', rows: [] },
      };
      vi.mocked(axios.get).mockImplementation(async (url, ...rest) => {
        const data = saved[new URL(String(url)).pathname];
        return data ? { status: 200, data } : await get(url, ...rest);
      });
    }
    const post = vi.mocked(axios.post).getMockImplementation()!;
    vi.mocked(axios.post).mockImplementation(async (url, ...rest) => {
      const path = new URL(String(url)).pathname;
      if (!path.endsWith('/execution-authorization/verify')) return await post(url, ...rest);
      asked.push(path);
      return options.home();
    });
    const externalActionExecutionAuthorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'signed-token-run-root', binding: {
      serverIdentityId: 'server-identity-1', accountId: 'person-1', principalId: 'person-1', credentialId: 'token-1',
      grant: options.grant ?? API_TOKEN_FULL_GRANT_V1, custodianAccountId: options.custodianAccountId ?? 'person-1', ...machine,
      actionId: 'workflow.run.start', requestId: 'run-request', requestEnvelopeDigest: 'a'.repeat(43),
      target: { kind: 'machine', machineId: 'machine-1' }, admittedMachineRole: 'manage' } });
    const create = createAdmittedFreshWorkflowSessionConversation({ credentials, serverId: 'server-1', machineId: 'machine-1',
      workDepth: 0, originRunId: 'token-run', machineAdmissionTransport: async () => ({ status: 'accepted', localId: 'unused' }) },
    { installationId: machine.installationId, privateKey: Buffer.from(tweetnacl.sign.keyPair().secretKey).toString('base64url') }, options.cleanupOnFailure);
    const result = await runWithServerHttpBaseUrl('https://workflow-home.example', () => create({
      selection: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
      workspace: { machineId: 'machine-1', directory: process.cwd(), checkoutRootPath: process.cwd() }, creationKey: 'workflow:token-run:step-1',
      startupAuthorization: { admittedPermissionCeiling: 'yolo', externalActionExecutionAuthorization,
        principal: { kind: 'api', accountId: 'person-1', principalId: 'person-1', credentialId: 'token-1' } },
    })).then(created => ({ sessionId: created.sessionId }), (error: { code?: unknown }) => ({ code: error.code }));
    const sent = JSON.stringify([...vi.mocked(machineRpc.callExactMachineRpc).mock.calls, ...vi.mocked(machineRpc.callMachineRpc).mock.calls]);
    return { result, asked, started: boundary.spawnedRequests.length, sent };
  }
  const valid = () => ({ status: 200, data: { ok: true } });

  it('starts its Session with this computer’s own sign-in once Home says the token is valid', async () => {
    const step = await startStep({ home: valid });
    expect(step).toMatchObject({ result: { sessionId: 'workflow-session-1' }, started: 1,
      asked: ['/v1/actions/workflow.run.start/execution-authorization/verify'] });
    // The new Session gets neither the token's signed request nor the token's identity.
    expect(step.sent).not.toContain('signed-token-run-root');
  });

  it.each([
    { name: 'a token revoked after Run now', options: { home: () => ({ status: 401, data: { error: 'invalid_token' } }) }, code: 'credential_scope_denied' },
    { name: 'a Home that can’t be asked', options: { home: () => { throw Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }); } }, code: expect.any(String) },
  ])('starts nothing for $name', async ({ options, code }) => {
    expect(await startStep(options)).toMatchObject({ started: 0, result: { code } });
  });

  it('retires prepared requester custody after a token refusal and preserves its typed cause', async () => {
    const custody = new Set(['prepared-requester']);
    const step = await startStep({
      home: () => ({ status: 401, data: { error: 'invalid_token' } }),
      cleanupOnFailure: async () => {
        custody.delete('prepared-requester');
        throw new Error('Secondary cleanup failure');
      },
    });
    expect(step).toMatchObject({ started: 0, result: { code: 'credential_scope_denied' } });
    expect(custody.size).toBe(0);
  });

  it('starts it on an encrypted Account too, because only its keys could make the accepted Run', async () => {
    const step = await startStep({ home: valid, encrypted: true });
    expect(step).toMatchObject({ result: { sessionId: 'workflow-session-1' }, started: 1,
      asked: ['/v1/actions/workflow.run.start/execution-authorization/verify'] });
    expect(step.sent).not.toContain('signed-token-run-root');
  });

  it('starts it for a limited token too, because the Run was accepted with these steps', async () => {
    const step = await startStep({ home: valid, grant: limited });
    expect(step).toMatchObject({ result: { sessionId: 'workflow-session-1' }, started: 1,
      asked: ['/v1/actions/workflow.run.start/execution-authorization/verify'] });
    expect(step.sent).not.toContain('signed-token-run-root');
  });

  it.each([
    { name: 'a remote assistant', options: { home: valid, grant: { ...limited, oauth: { resource: 'https://home.example/mcp', scope: 'mcp:tools' } } } },
    { name: 'another person’s computer', options: { home: valid, custodianAccountId: 'machine-owner' } },
  ])('never lends this computer’s sign-in to $name', async ({ options }) => {
    expect(await startStep(options)).toMatchObject({ started: 0, asked: [] });
  });
});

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
          backendTarget: { kind: 'backend', backendId: 'claude', sourceKind: 'built_in' },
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

  it('reads held guest Session Roles and the approved source profile without the guest Account key', async () => {
    const instructions = [{ kind: 'inline', id: 'guest-review', scope: 'session', text: 'Check the guest contract' }] as const;
    const sessionId = 'lead-session-guest';
    const metadata = { path: process.cwd(), host: 'fixture', machineId: 'machine-1', flavor: 'claude', approvalProfileId: 'builtin:read-only' };
    const credentials = persistence.bindHeldWorkflowRun({ token: makeToken('encrypted-guest'), encryption: null }, {
      runId: 'held-workflow',
      birth: {
        runDataKey: Buffer.alloc(32, 3).toString('base64'),
        originSelection: { agentTargetKey: 'agent:happier.agent.claude/claude', roleIds: ['reviewer'] },
        namedSessions: [{ sessionId, dataKey: Buffer.alloc(32, 44).toString('base64') }],
        dataEncryptionKey: 'unused-by-role-resolution',
        launchFacts: { policy: DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1,
          workDepthLimit: 3, allowLists: DEFAULT_SESSION_AGENT_START_ALLOW_LISTS_V1 },
        roles: projectRequesterRolesV1({
          overrides: { status: 'ready', overrides: { reviewer: { roleId: 'reviewer', instructionsOverride: [...instructions] } } },
          inventory: { status: 'ready', entries: [], diagnostics: [] },
        }),
      },
    });
    installHomeAndMachineBoundaries(credentials);
    const http = vi.mocked(axios.get);
    const read = http.getMockImplementation()!;
    http.mockImplementation(async (url, config) => {
      const path = new URL(String(url)).pathname;
      if (path === PROMPT_LIBRARY_ROWS_ROUTE_V1) return { status: 403, data: { error: 'private_role_catalog_unavailable' } };
      if (path === '/v2/account/settings') {
        return { status: 200, data: { version: 9, content: {
          t: 'encrypted',
          c: sealAccountScopedBlobCiphertext({
            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
            kind: 'account_settings',
            material: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
            payload: { sessionDefaultWorkingDirectory: '/guest/private' },
            randomBytes: length => new Uint8Array(length).fill(5),
          }),
        } } };
      }
      if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'e2ee', updatedAt: 1 } };
      if (path === '/v1/account/encryption/currentness') {
        return { status: 200, data: createAccountEncryptionCurrentnessFixture({ mode: 'e2ee' }) };
      }
      if (path === `/v2/sessions/${sessionId}`) {
        const content = createEncryptedSessionContentFixture({ sessionId, metadata,
          machineKey: new Uint8Array(32).fill(7), contentRoot: new Uint8Array(32).fill(8), keyMadeByAccount: true });
        return { status: 200, data: { session: createSessionRecordFixture({ id: sessionId, workDepth: 0, ...content }) } };
      }
      return await read(url, config);
    });

    const trackingKey = legacyPidSessionTrackingKey(process.pid);
    await writeSessionMarker({ trackingKey, pid: process.pid, happySessionId: sessionId, metadata,
      scopedSessionRequester: { homeServerIdentityId: 'server-1',
        attribution: { serverId: 'server-1', accountId: 'encrypted-guest', machineId: 'machine-1', installationId: 'installation-1' } } });
    try {
      const snapshot = await runWithServerHttpBaseUrl('https://workflow-home.example', () => resolveScopedWorkflowOriginSessionRoles({
        credentials, originSessionId: sessionId, serverId: 'server-1',
        resolvedAgentBackendTarget: { kind: 'backend', backendId: 'claude', sourceKind: 'built_in' },
        permissionMode: 'read-only',
      }));
      expect(snapshot?.sessionRoles.reviewer).toMatchObject({ instructions });
      expect(http.mock.calls.map(([url]) => new URL(String(url)).pathname)).not.toContain(`/v2/sessions/${sessionId}`);
      const deps = cliActionDeps.createCliActionDeps({ credentials, token: credentials.token, sessionId,
        serverId: 'server-1', serverHttpBaseUrl: 'https://workflow-home.example', mode: 'plain', ctx: null });
      await expect(runWithServerHttpBaseUrl('https://workflow-home.example', () => deps.readActionApprovalProfileId!({
        surface: 'ui', authority: 'account_automation', defaultSessionId: sessionId,
        actionCaller: { kind: 'workflowRun', runId: 'held-workflow',
          authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'read-only' } },
      }))).resolves.toEqual({ approvalProfileId: 'builtin:read-only', approvalProfileTeamOrGroupDerived: false });
      const reads = http.mock.calls.map(([url]) => new URL(String(url)).pathname);
      expect(reads).not.toContain(PROMPT_LIBRARY_ROWS_ROUTE_V1);
      expect(reads).not.toContain('/v2/account/settings');
    } finally {
      await removeSessionMarker(trackingKey);
    }
  });

  it('reuses Account settings bootstrap, createCliActionDeps, lead session read, and teams.get across fresh Session steps in one Run claim and isolates distinct requesters/claims (WR P1-1)', async () => {
    const credentialsA: persistence.StoredCredentials = {
      token: makeToken('workflow-account-wr-p1-a'),
      encryption: null,
      credentialProvenance: 'stored_session',
    };
    const credentialsB: persistence.StoredCredentials = {
      token: makeToken('workflow-account-wr-p1-b'),
      encryption: null,
      credentialProvenance: 'stored_session',
    };
    const boundary = installHomeAndMachineBoundaries(credentialsA);
    const settingsBootstrapSpy = vi.spyOn(accountSettingsBootstrap, 'bootstrapAccountSettingsContext');
    const createCliActionDepsSpy = vi.spyOn(cliActionDeps, 'createCliActionDeps');
    const resolveLeadSpy = vi.spyOn(authorizedSession, 'resolveWorkflowAuthorizedSession');

    const claim1 = new AbortController();
    const runStartupScope1 = createWorkflowRunSessionStartupScope({ signal: claim1.signal });
    const createClaim1 = createAdmittedFreshWorkflowSessionConversation({
      credentials: credentialsA,
      serverId: 'server-1',
      machineId: 'machine-1',
      workDepth: 0,
      originRunId: 'workflow-run-wr-p1-1',
      originSessionId: 'lead-session-1',
      visibleTeamId: 'team-1',
      runStartupScope: runStartupScope1,
      machineAdmissionTransport: async () => ({ status: 'accepted', localId: 'unused' }),
    });
    settingsBootstrapSpy.mockClear();
    createCliActionDepsSpy.mockClear();
    resolveLeadSpy.mockClear();

    const step1 = await runWithServerHttpBaseUrl('https://workflow-home.example', () => createClaim1({
      selection: {
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
      },
      workspace: { machineId: 'machine-1', directory: process.cwd(), checkoutRootPath: process.cwd() },
      creationKey: 'workflow:wr-p1:claim1:step-1',
      signal: claim1.signal,
    }));
    const [step2, step3] = await runWithServerHttpBaseUrl('https://workflow-home.example', () => Promise.all([
      createClaim1({
        selection: {
          agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
        },
        workspace: { machineId: 'machine-1', directory: process.cwd(), checkoutRootPath: process.cwd() },
        creationKey: 'workflow:wr-p1:claim1:step-2',
        signal: claim1.signal,
      }),
      createClaim1({
        selection: {
          agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
        },
        workspace: { machineId: 'machine-1', directory: process.cwd(), checkoutRootPath: process.cwd() },
        creationKey: 'workflow:wr-p1:claim1:step-3',
        signal: claim1.signal,
      }),
    ]));

    expect(new Set([step1.sessionId, step2.sessionId, step3.sessionId]).size).toBe(3);
    // Across 3 fresh Session steps in one Run claim:
    // - teams.get executes once (not 3x)
    // - invocation Account settings bootstrap executes once per child step admission (6 -> 3: shared between role resolution and spawn within each step, fresh across steps)
    // - lead session resolution executes once (not 3x)
    // - role createCliActionDeps executes once (not 3x)
    const invocationBootstrapsClaim1 = settingsBootstrapSpy.mock.calls.filter(
      call => (call[0] as { publication?: string } | undefined)?.publication === 'invocation',
    ).length;
    const isRoleDepsCall = (call: readonly unknown[]) => {
      const arg = call[0] as Record<string, unknown> | undefined;
      return Boolean(arg && Object.prototype.hasOwnProperty.call(arg, 'workflowStepRoleDefaultEngine'));
    };
    const roleDepsBuildsClaim1 = createCliActionDepsSpy.mock.calls.filter(isRoleDepsCall).length;
    expect({
      teamsGetHttpCalls: boundary.getTeamsGetHttpCalls(),
      invocationBootstraps: invocationBootstrapsClaim1,
      resolveLeadCalls: resolveLeadSpy.mock.calls.length,
      roleDepsBuilds: roleDepsBuildsClaim1,
    }).toEqual({
      teamsGetHttpCalls: 1,
      invocationBootstraps: 3,
      resolveLeadCalls: 1,
      roleDepsBuilds: 1,
    });

    // Distinct requester credentials on the same scope must NEVER reuse Account A's cached entries.
    vi.spyOn(persistence, 'readStoredCredentials').mockResolvedValue(credentialsB);
    const createAccountB = createAdmittedFreshWorkflowSessionConversation({
      credentials: credentialsB,
      serverId: 'server-1',
      machineId: 'machine-1',
      workDepth: 0,
      originRunId: 'workflow-run-wr-p1-1',
      originSessionId: 'lead-session-1',
      visibleTeamId: 'team-1',
      runStartupScope: runStartupScope1,
      machineAdmissionTransport: async () => ({ status: 'accepted', localId: 'unused' }),
    });
    await runWithServerHttpBaseUrl('https://workflow-home.example', () => createAccountB({
      selection: {
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
      },
      workspace: { machineId: 'machine-1', directory: process.cwd(), checkoutRootPath: process.cwd() },
      creationKey: 'workflow:wr-p1:accountB:step-1',
      signal: claim1.signal,
    }));

    expect(boundary.getTeamsGetHttpCalls()).toBe(2);
    expect(resolveLeadSpy.mock.calls.length).toBe(2);
    expect(settingsBootstrapSpy.mock.calls.filter(
      call => (call[0] as { publication?: string } | undefined)?.publication === 'invocation',
    ).length).toBe(4);
    expect(createCliActionDepsSpy.mock.calls.filter(isRoleDepsCall).length).toBe(2);

    // Aborting claim1 clears the scope immediately; a new Run claim must execute fresh reads.
    claim1.abort();
    expect(runStartupScope1.disposed).toBe(true);

    vi.spyOn(persistence, 'readStoredCredentials').mockResolvedValue(credentialsA);
    const claim2 = new AbortController();
    const runStartupScope2 = createWorkflowRunSessionStartupScope({ signal: claim2.signal });
    const createClaim2 = createAdmittedFreshWorkflowSessionConversation({
      credentials: credentialsA,
      serverId: 'server-1',
      machineId: 'machine-1',
      workDepth: 0,
      originRunId: 'workflow-run-wr-p1-2',
      originSessionId: 'lead-session-1',
      visibleTeamId: 'team-1',
      runStartupScope: runStartupScope2,
      machineAdmissionTransport: async () => ({ status: 'accepted', localId: 'unused' }),
    });
    await runWithServerHttpBaseUrl('https://workflow-home.example', () => createClaim2({
      selection: {
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
      },
      workspace: { machineId: 'machine-1', directory: process.cwd(), checkoutRootPath: process.cwd() },
      creationKey: 'workflow:wr-p1:claim2:step-1',
      signal: claim2.signal,
    }));
    runStartupScope2.dispose();

    expect(boundary.getTeamsGetHttpCalls()).toBe(3);
    expect(resolveLeadSpy.mock.calls.length).toBe(3);
    expect(settingsBootstrapSpy.mock.calls.filter(
      call => (call[0] as { publication?: string } | undefined)?.publication === 'invocation',
    ).length).toBe(5);
    expect(createCliActionDepsSpy.mock.calls.filter(isRoleDepsCall).length).toBe(3);
  });

  it.each([
    { name: 'a plain Run, for the Team Home names', mode: 'plain', sealedTeamId: undefined, sharedWith: 'team-visible-1' },
    { name: 'an encrypted Run, for the Team sealed in its start', mode: 'e2ee', sealedTeamId: 'team-visible-1', sharedWith: 'team-visible-1' },
    { name: 'an encrypted Run without a sealed Team, for its owner alone', mode: 'e2ee', sealedTeamId: undefined, sharedWith: null },
  ] as const)('starts the Sessions of $name, with no run-key.census per step and at most one teams.get per claim (WR P1-1)', async ({ mode, sealedTeamId, sharedWith }) => {
    const accountId = 'workflow-account-wr-p1-census';
    const machineId = 'machine-1';
    const runId = '00000000-0000-4000-8000-000000009111';
    const token = makeToken(accountId);
    const secret = new Uint8Array(32).fill(7);
    const randomBytes = (length: number) => new Uint8Array(length).fill(5);
    const material = createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee',
      material: { type: 'legacy', secret, contentRoot: deriveAccountContentRootV2(secret) } });
    const accountEncryption: AvailableAutomationAccountEncryptionV1 = mode === 'plain'
      ? { kind: 'available', witness: { mode, version: 1, contentKeyFingerprint: null } }
      : { kind: 'available', witness: { mode, version: 1,
        contentKeyFingerprint: convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(material.contentPublicKeyFingerprint) }, material };
    const encryptionWitness = accountEncryption.witness;
    const census = mode === 'plain' ? createPlainWorkflowRunKeyCensusFixture({ runId, accountId })
      : await createEncryptedWorkflowRunKeyCensusFixture({ runId, accountId, witness: encryptionWitness, recoverySecret: secret, randomBytes });
    const prepared = await prepareWorkflowRunDataKeyV1({ accountId, encryption: accountEncryption, census, randomBytes });
    const ownerEnvelope = prepared.recipientKeyEnvelopes[0]?.encryptedDataKey ?? null;
    const definition = WorkflowDefinitionV1Schema.parse({
      version: 1,
      inputs: [],
      defaults: {
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
        conversation: { kind: 'fresh' },
      },
      blocks: [
        { kind: 'step', id: 'step-1', document: { text: 'First step', references: [], attachments: [] } },
        { kind: 'step', id: 'step-2', document: { text: 'Second step', references: [], attachments: [] } },
      ],
    });
    const materialized = await materializeWorkflowAcceptedSnapshotV1({
      definition,
      context: {
        source: { kind: 'inline' },
        inputs: {},
        machineId,
        executionTarget: { kind: 'session' },
        workspaceTarget: { project: { machineId, directory: process.cwd(), checkoutRootPath: process.cwd() } },
        origin: { kind: 'direct' },
        authorization: { principal: { kind: 'host' } },
      },
      admission: { kind: 'user' },
      effects: { resolveTargetAvailability: async () => true },
    });
    if (!materialized.ok) throw new Error(materialized.error.code);
    const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
      ...(prepared.runCrypto.mode === 'plain' ? prepared.runCrypto : { ...prepared.runCrypto, randomBytes }),
      binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId },
      acceptedSnapshot: { ...materialized.snapshot, ...(sealedTeamId ? { visibleTeamId: sealedTeamId } : {}) },
    }));
    const storage = createWorkflowRunStorageTestkit({
      runId,
      accountId,
      machineId,
      origin: { kind: 'direct' },
      acceptedEnvelope,
      state: 'claimed',
      keyCensus: { ...census, dataEncryptionKey: ownerEnvelope, callerDataEncryptionKey: ownerEnvelope },
    });
    let censusCalls = 0;
    const wrappedStorage = {
      observeChanges: () => ({ dispose: async () => {} }),
      execute: async (operation: WorkflowRunStorageOperation, options?: { signal?: AbortSignal }) => {
        const opName = String(operation.operation ?? '');
        if (opName === 'run-key.census') censusCalls += 1;
        const result = await storage.execute(operation, options);
        if (opName === 'get' && result && typeof result === 'object' && 'keyCensus' in result) {
          const rec = result as { keyCensus: Record<string, unknown>; run: Record<string, unknown> };
          return {
            ...rec,
            run: { ...rec.run, visibleTeamId: 'team-visible-1' },
            keyCensus: { ...rec.keyCensus, visibleTeamId: 'team-visible-1' },
          };
        }
        return result;
      },
    };
    let createdSessions = 0;
    const sharedWithTeams: unknown[] = [];
    const coordinate = createProductionWorkflowRunCoordinator({
      token,
      accountId,
      machineId,
      resolveAccountEncryption: async () => accountEncryption,
      isAcceptedAuthorizationCurrent: async () => true,
      resolveControllerContext: async () => ({ surface: 'cli', authority: 'account_automation' }),
      storage: wrappedStorage,
      onCommittedTransition: vi.fn(),
      workspaceScm: {
        inspectLocation: async () => null,
        verifyRecordedWorkspace: async () => 'available',
      },
      execution: {
        credentials: { token, encryption: null },
        serverId: 'server-1',
        machineAdmissionTransport: async () => ({ status: 'accepted', localId: 'local-1' }),
        resolveExistingSessionConversation: async () => null,
        sessionStartup: async ({ request }) => {
          sharedWithTeams.push(request.initialAccess?.grants.map(({ subject }) => subject) ?? null);
          return { sessionId: `fresh-session-${++createdSessions}` };
        },
        action: {
          executor: createActionExecutor({}),
          buildContext: async () => ({ surface: 'cli', authority: 'account_automation' }),
          observeRun: async () => ({ kind: 'failed', code: 'unsupported' }),
        },
        sessionInput: {
          enqueue: async ({ localInputId }) => ({ status: 'accepted', localId: localInputId ?? `local-${createdSessions}` }),
          observe: async ({ sessionId, localId, onInputMaterialized }) => {
            await onInputMaterialized?.(Date.now());
            return { ok: true, sessionId, localId, result: { kind: 'final_text', text: 'done' } };
          },
        },
        detachedRun: {
          actionExecutor: createActionExecutor({}),
          buildActionContext: async () => ({ surface: 'cli', authority: 'account_automation' }),
        },
      },
    });
    vi.spyOn(axios, 'get').mockImplementation(async input => {
      const path = new URL(String(input)).pathname;
      const sessionMatch = /^\/v2\/sessions\/([^/]+)$/.exec(path);
      if (sessionMatch) {
        return {
          status: 200,
          data: {
            session: createSessionRecordFixture({
              id: sessionMatch[1]!,
              encryptionMode: 'plain',
              metadata: JSON.stringify({
                path: process.cwd(),
                host: 'fixture',
                machineId,
                flavor: 'claude',
              }),
            }),
          },
        };
      }
      return { status: 404, data: { error: 'unsupported' } };
    });
    const requestSpy = vi.spyOn(axios, 'request').mockImplementation(async ({ url }) => {
      if (new URL(String(url)).pathname === '/v1/teams/get') {
        return {
          status: 200,
          data: TeamSummaryV1Schema.parse({
            id: 'team-visible-1', name: 'Visible Team', description: null, logo: null, archivedAt: null, recovery: null,
            policy: { v: 1, sessionCreationPolicy: 'private_default', externalSharingPolicy: 'allowed',
              defaultSessionHistoryAccess: 'from_membership', admissionMode: 'invite_only',
              authenticationPolicy: null, managedDefaults: null, homeDefaults: null },
            managedDefaultsGroupIds: [], viewerRole: 'owner',
            capabilities: { ...NO_TEAM_CAPABILITIES_V1, viewTeam: true },
            admission: resolveTeamAdmissionProjectionV1(), counts: null,
          }),
        };
      }
      throw new Error(`Unexpected Home request: ${String(url)}`);
    });
    const outcome = await runWithServerHttpBaseUrl('https://workflow-home.example', () => coordinate({
      runId,
      attempt: 0,
      expectedRevision: 0,
      accountCurrentness: encryptionWitness,
    }));
    expect(outcome).toMatchObject({ state: 'succeeded' });
    expect(createdSessions).toBe(2);
    const audience = sharedWith ? [{ kind: 'team', teamId: sharedWith }] : null;
    expect(sharedWithTeams).toEqual([audience, audience]);
    expect(censusCalls).toBe(0);
    expect(requestSpy).toHaveBeenCalledTimes(sharedWith ? 1 : 0);
  });

  it.each([
    { name: 'starts all three Agent steps', rolesReadable: true, outcome: { sessionId: expect.any(String) } },
    { name: 'starts none of three Agent steps when Home refuses the Roles', rolesReadable: false,
      outcome: { code: 'target_unavailable', message: 'role_overrides_unavailable' } },
  ])('$name that one Run begins at the same moment', async ({ rolesReadable, outcome }) => {
    const credentials: persistence.StoredCredentials = {
      token: makeToken('workflow-account-three-builds'), encryption: null, credentialProvenance: 'stored_session' };
    const boundary = installHomeAndMachineBoundaries(credentials);
    const get = vi.mocked(axios.get).getMockImplementation()!;
    vi.mocked(axios.get).mockImplementation(async (url, ...rest) => {
      if (!rolesReadable && new URL(String(url)).pathname === PROMPT_LIBRARY_ROWS_ROUTE_V1) return { status: 403, data: { error: 'forbidden' } };
      return await get(url, ...rest);
    });
    const claim = new AbortController();
    const runStartupScope = createWorkflowRunSessionStartupScope({ signal: claim.signal });
    const create = createAdmittedFreshWorkflowSessionConversation({ credentials, serverId: 'server-1', machineId: 'machine-1',
      workDepth: 0, originRunId: 'workflow-run-three-builds', originSessionId: 'lead-session-three-builds', runStartupScope,
      machineAdmissionTransport: async () => ({ status: 'accepted', localId: 'unused' }) });
    try {
      const builds = await runWithServerHttpBaseUrl('https://workflow-home.example', () => Promise.all([0, 1, 2].map(index => create({
        selection: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
        workspace: { machineId: 'machine-1', directory: process.cwd(), checkoutRootPath: process.cwd() },
        creationKey: `workflow:three-builds:${index}`, signal: claim.signal,
      }).then(({ sessionId }) => ({ sessionId }), (error: { code?: unknown; message?: unknown }) => ({ code: error.code, message: error.message })))));
      expect(builds).toEqual([outcome, outcome, outcome]);
      expect(boundary.spawnedRequests).toHaveLength(rolesReadable ? 3 : 0);
    } finally { runStartupScope.dispose(); }
  });

  it('omits the scoped savedSecretOperationContext proxy when credentials cannot read private session defaults (api_token + approvalProfileId) while keeping stored_session reuse intact (SECURITY-58 F1)', async () => {
    const apiTokenCredentials: persistence.StoredCredentials = {
      token: makeToken('workflow-account-api-token'),
      encryption: null,
      credentialProvenance: 'api_token',
    };
    const storedSessionCredentials: persistence.StoredCredentials = {
      token: makeToken('workflow-account-stored-session'),
      encryption: null,
      credentialProvenance: 'stored_session',
    };
    installHomeAndMachineBoundaries(apiTokenCredentials);
    const harnessSpy = vi.spyOn(cliActionExecutorHarness, 'createCliActionExecutorHarness');
    const settingsBootstrapSpy = vi.spyOn(accountSettingsBootstrap, 'bootstrapAccountSettingsContext');

    const claimController = new AbortController();
    const runStartupScope = createWorkflowRunSessionStartupScope({ signal: claimController.signal });
    const machineAdmissionTransport = async () => ({ status: 'accepted' as const, localId: 'unused' });

    const runStep = async (credentials: persistence.StoredCredentials, accountId: string, creationKey: string) => {
      vi.spyOn(persistence, 'readStoredCredentials').mockResolvedValue(credentials);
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
          sessionCreationTag: deriveWorkflowSessionCreationTag('server-1', 'workflow-run-sec58-f1', creationKey),
          agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
          backendTarget: { kind: 'backend', backendId: 'claude', sourceKind: 'built_in' },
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

    // api_token cannot read private session defaults; with approvalProfileId ('builtin:full-trust'),
    // startup must NOT receive an empty savedSecretOperationContext proxy and must succeed via readBoundCliApprovalProfile.
    const apiStep1 = await runStep(apiTokenCredentials, 'workflow-account-api-token', 'workflow:sec58-f1:api-1');
    const apiStep2 = await runStep(apiTokenCredentials, 'workflow-account-api-token', 'workflow:sec58-f1:api-2');
    expect(apiStep1.sessionId).toBe('workflow-session-1');
    expect(apiStep2.sessionId).toBe('workflow-session-2');
    expect(harnessSpy).toHaveBeenCalledTimes(1);
    expect(harnessSpy.mock.calls[0]?.[0]?.savedSecretOperationContext).toBeUndefined();

    // stored_session inside the same active Run scope still uses scoped account settings, performing 1 fresh invocation bootstrap per child step admission.
    const storedStep1 = await runStep(storedSessionCredentials, 'workflow-account-stored-session', 'workflow:sec58-f1:stored-1');
    const storedStep2 = await runStep(storedSessionCredentials, 'workflow-account-stored-session', 'workflow:sec58-f1:stored-2');
    runStartupScope.dispose();

    expect(storedStep1.sessionId).toBe('workflow-session-3');
    expect(storedStep2.sessionId).toBe('workflow-session-4');
    expect(harnessSpy).toHaveBeenCalledTimes(2);
    expect(harnessSpy.mock.calls[1]?.[0]?.savedSecretOperationContext).toBeDefined();
    expect(settingsBootstrapSpy.mock.calls.filter(
      call => (call[0] as { publication?: string } | undefined)?.publication === 'invocation',
    ).length).toBe(2);
  });

  it('re-reads private Account settings at each child Session step admission so tightened default permission mode applies to Step 2 while keeping harness reuse intact (SEC-CUT72 F10)', async () => {
    const credentials: persistence.StoredCredentials = {
      token: makeToken('workflow-account-sec72-f10'),
      encryption: null,
      credentialProvenance: 'stored_session',
    };
    const claudeTarget = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.claude', localId: 'claude' } };
    const claudeTargetKey = buildBackendTargetKeyV2(claudeTarget);
    let currentSettingsResponse: { version: number; settings: Record<string, unknown> } = {
      version: 10,
      settings: { sessionDefaultPermissionModeByTargetKey: { [claudeTargetKey]: 'yolo' } },
    };
    const boundary = installHomeAndMachineBoundaries(credentials, {
      getAccountSettingsResponse: () => currentSettingsResponse,
    });
    const settingsBootstrapSpy = vi.spyOn(accountSettingsBootstrap, 'bootstrapAccountSettingsContext');
    const harnessSpy = vi.spyOn(cliActionExecutorHarness, 'createCliActionExecutorHarness');

    const claim = new AbortController();
    const runStartupScope = createWorkflowRunSessionStartupScope({ signal: claim.signal });
    const createStep = createAdmittedFreshWorkflowSessionConversation({
      credentials,
      serverId: 'server-1',
      machineId: 'machine-1',
      workDepth: 0,
      originRunId: 'workflow-run-sec72-f10',
      runStartupScope,
      machineAdmissionTransport: async () => ({ status: 'accepted', localId: 'unused' }),
    });
    // Warm the configured-Home Account settings projection with the initial permissive default ('yolo').
    await runWithServerHttpBaseUrl(configuration.apiServerUrl, () => accountSettingsBootstrap.bootstrapAccountSettingsContext({
      credentials,
      mode: 'blocking',
      refresh: 'force',
    }));
    settingsBootstrapSpy.mockClear();
    harnessSpy.mockClear();

    await runWithServerHttpBaseUrl(configuration.apiServerUrl, () => createStep({
      selection: { agentTarget: claudeTarget },
      workspace: { machineId: 'machine-1', directory: process.cwd(), checkoutRootPath: process.cwd() },
      creationKey: 'workflow:sec72-f10:step-1',
      signal: claim.signal,
    }));

    // Account tightens its default permission mode between Step 1 and Step 2 in the same Run claim.
    currentSettingsResponse = {
      version: 11,
      settings: { sessionDefaultPermissionModeByTargetKey: { [claudeTargetKey]: 'read-only' } },
    };

    await runWithServerHttpBaseUrl(configuration.apiServerUrl, () => createStep({
      selection: { agentTarget: claudeTarget },
      workspace: { machineId: 'machine-1', directory: process.cwd(), checkoutRootPath: process.cwd() },
      creationKey: 'workflow:sec72-f10:step-2',
      signal: claim.signal,
    }));
    runStartupScope.dispose();

    expect(boundary.spawnedRequests.map(req => req.permissionMode)).toEqual(['yolo', 'read-only']);

    const invocationBootstrapCalls = settingsBootstrapSpy.mock.calls.filter(
      call => (call[0] as { publication?: string } | undefined)?.publication === 'invocation',
    );
    expect(invocationBootstrapCalls.map(call => ({
      refresh: (call[0] as { refresh?: string } | undefined)?.refresh,
      allowCacheFallback: (call[0] as { allowCacheFallback?: boolean } | undefined)?.allowCacheFallback,
    }))).toEqual([
      { refresh: 'force', allowCacheFallback: false },
      { refresh: 'force', allowCacheFallback: false },
    ]);
    expect({
      invocationBootstraps: invocationBootstrapCalls.length,
      harnessBuilds: harnessSpy.mock.calls.length,
    }).toEqual({
      invocationBootstraps: 2,
      harnessBuilds: 1,
    });
  });

  // Another step chose yolo, so the Run's ceiling is yolo. This step chose nothing.
  it.each([
    { name: 'nobody saved a default', provenance: 'stored_session', saved: {}, ceiling: 'yolo', expected: 'default' },
    { name: 'an API token cannot read the read-only default', provenance: 'api_token', saved: 'read-only', ceiling: 'yolo', expected: 'default' },
    { name: 'the Run itself is read-only', provenance: 'stored_session', saved: {}, ceiling: 'read-only', expected: 'read-only' },
  ] as const)('starts a step without a permission at $expected when $name', async ({ name, provenance, saved, ceiling, expected }) => {
    const credentials: persistence.StoredCredentials = {
      token: makeToken(`workflow-account-unset-${provenance}-${ceiling}`), encryption: null, credentialProvenance: provenance,
    };
    const claudeTarget = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.claude', localId: 'claude' } };
    const boundary = installHomeAndMachineBoundaries(credentials, {
      getAccountSettingsResponse: () => ({ version: 10, settings: saved === 'read-only'
        ? { sessionDefaultPermissionModeByTargetKey: { [buildBackendTargetKeyV2(claudeTarget)]: saved } } : saved }),
    });
    const claim = new AbortController();
    const runStartupScope = createWorkflowRunSessionStartupScope({ signal: claim.signal });
    const createStep = createAdmittedFreshWorkflowSessionConversation({
      credentials, serverId: 'server-1', machineId: 'machine-1', workDepth: 0, originRunId: 'workflow-run-unset',
      runStartupScope, machineAdmissionTransport: async () => ({ status: 'accepted', localId: 'unused' }),
    });
    await runWithServerHttpBaseUrl(configuration.apiServerUrl, () => createStep({
      selection: { agentTarget: claudeTarget },
      workspace: { machineId: 'machine-1', directory: process.cwd(), checkoutRootPath: process.cwd() },
      startupAuthorization: { principal: { kind: 'host' }, admittedPermissionCeiling: ceiling },
      creationKey: `workflow:unset:${name}`, signal: claim.signal,
    }));
    runStartupScope.dispose();
    expect(boundary.spawnedRequests.map(request => request.permissionMode)).toEqual([expected]);
  });

  it('fails closed with a typed retryable error instead of falling back to a permissive encrypted disk snapshot when the forced per-step settings read fails (SEC-CUT72 F10)', async () => {
    const secret = new Uint8Array(32).fill(9);
    const credentials: persistence.StoredCredentials = {
      token: makeToken('workflow-account-sec72-f10-disk-fail-closed'),
      encryption: { type: 'legacy', secret },
      credentialProvenance: 'stored_session',
    };
    const claudeTarget = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.claude', localId: 'claude' } };
    const claudeTargetKey = buildBackendTargetKeyV2(claudeTarget);
    const cachePath = resolveAccountSettingsCachePath(credentials);
    const permissiveCiphertext = sealAccountScopedBlobCiphertext({
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
      kind: 'account_settings',
      material: { type: 'legacy', secret },
      payload: { sessionDefaultPermissionModeByTargetKey: { [claudeTargetKey]: 'yolo' } },
      randomBytes: length => new Uint8Array(length).fill(5),
    });
    await writeAccountSettingsCacheAtomic(cachePath, {
      version: 2,
      cachedAt: Date.now(),
      settingsVersion: 10,
      settingsContent: { t: 'encrypted', c: permissiveCiphertext },
    });

    const boundary = installHomeAndMachineBoundaries(credentials, {
      getAccountSettingsResponse: () => {
        throw Object.assign(new Error('ECONNREFUSED'), { code: 'ECONNREFUSED' });
      },
    });
    const claim = new AbortController();
    const runStartupScope = createWorkflowRunSessionStartupScope({ signal: claim.signal });
    const createStep = createAdmittedFreshWorkflowSessionConversation({
      credentials,
      serverId: 'server-1',
      machineId: 'machine-1',
      workDepth: 0,
      originRunId: 'workflow-run-sec72-f10-fail-closed',
      runStartupScope,
      machineAdmissionTransport: async () => ({ status: 'accepted', localId: 'unused' }),
    });

    try {
      let caught: unknown;
      try {
        await runWithServerHttpBaseUrl(configuration.apiServerUrl, () => createStep({
          selection: { agentTarget: claudeTarget },
          workspace: { machineId: 'machine-1', directory: process.cwd(), checkoutRootPath: process.cwd() },
          creationKey: 'workflow:sec72-f10:fail-closed:step-1',
          signal: claim.signal,
        }));
      } catch (error) {
        caught = error;
      }

      expect(caught).toBeInstanceOf(WorkflowSessionCompositionError);
      expect(caught).toMatchObject({
        code: 'account_settings_unavailable',
        retryable: true,
      });
      expect(boundary.spawnedRequests).toEqual([]);
    } finally {
      runStartupScope.dispose();
      await rm(cachePath, { force: true });
    }
  });
});
