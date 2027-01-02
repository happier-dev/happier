import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { createSessionLiveWorkProducer } from '@/daemon/lifecycle/sessionLiveWorkProducer';
import { type ChildProcess } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { afterEach, beforeEach, onTestFinished, vi } from 'vitest';
import axios from 'axios';
import { randomUUID } from 'node:crypto';
import { actionSpecToActionDefinitionV1, freezeWorkflowActionContractV1 } from '@happier-dev/protocol/actions/actionCatalog';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { projectVerifiedOtherResourceRecipientV1 } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { admitAgentStartV1, createAccountScopedCryptoMaterialSnapshotV1, convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1, DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, getActionSpec, ActionIdSchema, WorkflowProgressEnvelopeV1Schema, WorkflowStepSchema, openWorkflowProgressSnapshotV1, materializeWorkflowAcceptedSnapshotV1, parseWorkflowStoredContentEnvelopeV1, prepareWorkflowRunDataKeyV1, admitHeldWorkflowRunEncryptionV1, sealWorkflowAcceptedSnapshotStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1, type WorkflowDefinitionV1, type WorkflowRunDataKeyV1, type WorkflowRunInvocationIndexV1, type WorkflowStep } from '@happier-dev/protocol';
import type { WaitForSessionInputReplyResult } from '@/session/services/sendSessionMessage';
import type { AutomationRunCause } from '@happier-dev/protocol/automations/automationRunCause';
import type { ActionRequestAttributionV1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import { SessionInputWorkflowV2Schema } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import type { WorkflowAcceptedAuthorizationV1, WorkflowAcceptedOriginV1, WorkflowRunExecutionSeedV1 } from '@happier-dev/protocol/workflows/workflowDefinitionV1';
import type { WorkflowApprovedOperationV1 } from '@happier-dev/protocol/actions/approvedOperationV1';
import type { AdmittedAutomationAccountEncryptionV1 } from '@/plugins/runtime/automations/automationAccountCurrentness';
import { writeDaemonState, type StoredCredentials } from '@/persistence';
import { installVitestRnShim } from '../../../../../apps/ui/sources/dev/vitestRnShim';
import { createCredentialedWorkflowMaterializationHostV1 } from '@/session/actions/workflowMaterializationHost';
import { createArtifactOwnerRecipientFixture } from '@/api/artifacts/accountArtifactStore.testkit';
import { createAccountEncryptionCurrentnessFixture, createSessionRecordFixture, type SessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { encodeBase64 } from '@/api/encryption';
import { buildCommittedLaunchMetadata } from '@/agent/runtime/createSessionMetadata';
import { SpawnDaemonSessionRequestSchema } from '@/rpc/handlers/spawnSessionOptionsContract';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { SessionMessageReplyCapabilityV1Schema, SessionMessageReplyReadResultV1Schema } from '@happier-dev/protocol/sessions/messages/sessionMessageReplyV1';
import { createWorkflowDefinitionActions } from '@happier-dev/protocol/actions/executor/workflowDefinitions';
import { projectWorkflowConversationRoleSelection } from '@/session/actions/workflowMaterializationHost';
import { resetInMemoryAccountSettingsContextForTests } from '@/settings/accountSettings/bootstrapAccountSettingsContext';
import { createInstalledProjectAgentLaunchFixture } from '@/daemon/testkit/installedProjectAgentLaunchFixture';
import type { RpcActionExecutor } from '@/rpc/handlers/_actionDispatchAdapter';
import { completeExecutionRunServiceActionResult } from '@happier-dev/protocol/actions/executor/resultProjection';
import { resolveWorkflowSessionConversation } from './daemonRuntime';
import { createGitWorkflowWorkspaceTestDependencies } from './workflowWorkspace.testkit';
import { createProductionWorkflowRunCoordinator } from './production';
import { type WorkflowSessionStartup } from './sessionStepExecutor';
import { createAdmittedWorkflowSessionHost } from './workflowSessionStartup.testkit';
import { createPlainWorkflowRunKeyCensusFixture, type WorkflowRunStorageTestkit } from './workflowRunStorage.testkit';

const nativeLaunchBoundary = vi.hoisted(() => ({ child: null as ChildProcess | null,
  cancel: null as import('../spawn/startupLaunchCancellation').CancelStartupLaunch | null }));
export function readNativeLaunchBoundary() {
  return nativeLaunchBoundary;
}
installVitestRnShim();

// The real App projection imports Expo at module load. Use the existing native boundary.
vi.mock('react-native-unistyles', async () => (
  await import('../../../../../apps/ui/sources/dev/testkit/runtime/unistylesRuntime')
).createUnistylesRuntime());
vi.mock('@shopify/react-native-skia', async () => (
  await import('../../../../../apps/ui/sources/dev/testkit/mocks/reactNativeSkia')
).createReactNativeSkiaMock());
vi.mock('expo-updates', async () => (
  await import('../../../../../apps/ui/sources/dev/testkit/mocks/expoUpdates')
).createExpoUpdatesMock());

vi.mock('node:child_process', async importOriginal => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return { ...actual, spawn: (...args: Parameters<typeof actual.spawn>) =>
    nativeLaunchBoundary.child && args[0] === '/bin/sh'
      ? nativeLaunchBoundary.child : actual.spawn(...args) };
});
vi.mock('../platform/windows/spawnHappyCliVisibleConsole', () => ({
  startHappySessionInVisibleWindowsConsole: async () => {
    if (!nativeLaunchBoundary.child?.pid || !nativeLaunchBoundary.cancel) throw new Error('missing_windows_os_boundary');
    return { ok: true, pid: nativeLaunchBoundary.child.pid, processStartTimeMs: 1,
      cancel: nativeLaunchBoundary.cancel };
  },
}));

// Machine RPC is the process-launch boundary. Keep authorization, persisted
// Agent resume selection and readiness-before-input ownership real.
vi.mock('@/session/transport/rpc/machineRpc', async importOriginal => {
  const actual = await importOriginal<typeof import('@/session/transport/rpc/machineRpc')>();
  const launch = async ({ method, request }: {
    method: string; request: { sessionId?: string; spawnNonce?: string; directory?: unknown };
  }) => {
    if (method === RPC_METHODS.DAEMON_SESSION_CREATION_PREPARE
      || method === RPC_METHODS.DAEMON_SESSION_CREATION_DIRECTORY_PREFLIGHT) {
      const { createSessionCreationTargetPreparationRpcResult } = await import('@/testkit/backends/apiSessionSocketHarness');
      return createSessionCreationTargetPreparationRpcResult(request);
    }
    if (method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE
      || method === RPC_METHODS.CAPABILITIES_DETECT) {
      const { readCurrentContributionRegistry } = await import('@/agent/catalog/snapshot');
      const agentIds = [...readCurrentContributionRegistry().agentDefinitionsById.keys()];
      if (method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
        return { protocolVersion: 1, projection: { v: 2, generation: 1, familiesById: {},
          agentsById: Object.fromEntries(agentIds.map(id => [id, { id, title: id,
            capabilities: { sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } } }])) } };
      }
      return { protocolVersion: 1, results: Object.fromEntries(agentIds.map(id => [`cli.${id}`, {
        ok: true, checkedAt: 1, data: { installed: true, version: null, latestVersion: null,
          update: { supported: false, command: null }, signIn: { status: 'signedIn', loginSupport: 'unsupported' },
          platform: { supported: true }, install: { available: false, mode: 'none', sizeBytes: null, guideUrl: null }, dependencies: [] },
      }])) };
    }
    if (method === RPC_METHODS.SPAWN_HAPPY_SESSION && !request.sessionId && sessionReadiness.start) {
      const response = await sessionReadiness.start(request);
      if (response && typeof response === 'object' && 'sessionId' in response && typeof response.sessionId === 'string') {
        const spawn = SpawnDaemonSessionRequestSchema.parse(request);
        if (spawn.sessionCreationTag) freshSessionCreationTags.set(spawn.sessionCreationTag, response.sessionId);
        const existing = freshSessionRecords.get(response.sessionId);
        const birth = buildCommittedLaunchMetadata({ options: spawn, directory: spawn.directory, accountSettings: {} });
        freshSessionRecords.set(response.sessionId, existing?.metadataLayoutVersion === 1 ? existing : existing ? { ...existing,
          metadata: JSON.stringify({ ...JSON.parse(existing.metadata ?? '{}'), sessionCreationCorrespondenceV1: birth.sessionCreationCorrespondenceV1 }) }
          : createSessionRecordFixture({ id: response.sessionId, encryptionMode: 'plain', metadata: JSON.stringify(birth) }));
      }
      return response;
    }
    if (method === RPC_METHODS.DAEMON_SPAWN_SESSION_RESOLVE_BY_NONCE && sessionReadiness.resolveNonce) {
      return sessionReadiness.resolveNonce(request);
    }
    if (method === RPC_METHODS.SPAWN_HAPPY_SESSION && request.sessionId && request.spawnNonce) {
      const { createSpawnNewSessionLifecycleActionHandler } = await import('@/session/actions/lifecycle/createSpawnNewSessionLifecycleActionHandler');
      // Only the native process boundary is substituted. Defer the import
      // until invocation because the lifecycle owner's Account ports use RPC.
      const resume = createSpawnNewSessionLifecycleActionHandler({
        // Native process lifecycle boundary: a webhook alone does not attest
        // successful Agent construction. Keep the readiness owner real.
        stopSession: async () => true,
        awaitAgentSessionOpen: async ({ sessionId }) => ({
          status: 'opened', request: { kind: 'create', sessionId, cwd: String(request.directory) },
        }),
        spawnSession: async options => {
          const existing = freshSessionRecords.get(options.existingSessionId!);
          if (existing) freshSessionRecords.set(existing.id, { ...existing, active: true });
          return { type: 'success', sessionId: options.existingSessionId! };
        },
      });
      return await resume(request);
    }
    return { status: 'not_found' };
  };
  return { ...actual, callMachineRpc: launch, callExactMachineRpc: launch };
});

export const sessionChanges = createSessionLiveWorkProducer({
  readSessions: () => [],
  readActivity: async () => ({ session: 'unknown', input: 'unknown' }),
});

export function unexpectedWorkflowDefinitions() {
  const unexpected = (): never => { throw new Error('unexpected_definition_effect'); };
  // Fake only Artifact persistence; definition admission and codecs stay real.
  return createWorkflowDefinitionActions({
    artifactStore: { read: unexpected, list: unexpected, create: unexpected, update: unexpected, delete: unexpected },
    encodeListCursor: unexpected,
    assertDefinitionWriteAllowed: unexpected,
  });
}

export const accountId = 'account-1';
export const machineId = 'machine-1';
export const sessionId = 'session-1';
export const currentness = { mode: 'plain' as const, version: 1, contentKeyFingerprint: null };
export const authorization = { admittedPermissionCeiling: 'safe-yolo' as const, principal: { kind: 'host' as const } };
export const agentTarget = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.claude', localId: 'claude' } };

const temporaryDirectories: string[] = [];
export const authorizedConversations = new Map<string, string>();
export const freshSessionRecords: Map<string, SessionRecordFixture> = new Map();
export const freshSessionCreationTags = new Map<string, string>();
export const sessionReadiness: {
  start: ((request: unknown) => unknown) | null;
  resolveNonce: ((request: unknown) => unknown) | null;
  currentness: AdmittedAutomationAccountEncryptionV1['witness'];
} = { start: null, resolveNonce: null, currentness };

export async function readSessionReadiness(url: string): Promise<{
  status: number;
  data: Record<string, unknown> & { session?: SessionRecordFixture };
}> {
  if (url.endsWith('/v2/account/settings')) return { status: 200,
    data: { version: 1, content: { t: 'plain', v: {} } } };
  if (url.endsWith('/v2/account/settings/history')) return { status: 200, data: { snapshots: [] } };
  if (url.endsWith('/v1/account/entity-rows/connected-accounts/purposes')) return { status: 200, data: {
    status: 'present', revision: 1, content: { t: 'plain', v: { key: 'purposes', value: { v: 1, bindings: [] } } },
  } };
  if (url.endsWith('/messages/reply-capability')) return { status: 200,
    data: SessionMessageReplyCapabilityV1Schema.parse({ v: 1, protocolVersions: [1] }) };
  if (/\/messages\/by-local-id\/[^/]+\/reply$/.test(new URL(url, 'http://workflow-home.test').pathname)) return { status: 200,
    data: SessionMessageReplyReadResultV1Schema.parse({ v: 1, status: 'none' }) };
  if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200,
    data: createAccountEncryptionCurrentnessFixture({ ...sessionReadiness.currentness, updatedAt: 1 }) };
  const id = /\/v2\/sessions\/([^/?]+)/.exec(url)?.[1];
  const fresh = id ? freshSessionRecords.get(id) : undefined;
  if (fresh) return { status: 200, data: { session: fresh } };
  const directory = id ? authorizedConversations.get(id) : undefined;
  if (!id || !directory) throw new Error(`Unexpected Session readiness read: ${url}`);
  return { status: 200, data: { session: createSessionRecordFixture({ id, active: true,
    encryptionMode: 'plain', machineId, metadata: JSON.stringify({ machineId, path: directory,
      claudeSessionId: 'native-session', runtimeDescriptorV1: { v: 1, agentId: 'claude', agent: {} },
    }),
  }) } };
}

export async function writeSessionReadiness(url: string, body: unknown): Promise<{
  status: number;
  data: { sessions: SessionRecordFixture[] };
}> {
  if (!url.endsWith('/v2/sessions/lookup-by-tags') || !body || typeof body !== 'object'
    || !('tags' in body) || !Array.isArray(body.tags) || typeof body.tags[0] !== 'string') {
    throw new Error(`Unexpected Session readiness write: ${url}`);
  }
  if (body.tags[0].startsWith('create:v1:')) {
    const tags = body.tags;
    return { status: 200, data: { sessions: [...freshSessionCreationTags].flatMap(([tag, id]) => {
      const session = freshSessionRecords.get(id);
      return tags.includes(tag) && session ? [session] : [];
    }) } };
  }
  const response = await readSessionReadiness(`/v2/sessions/${body.tags[0]}`);
  if (!response.data.session) throw new Error('Session readiness response missing record');
  return { status: 200, data: { sessions: [response.data.session] } };
}

beforeEach(() => {
  authorizedConversations.clear();
  freshSessionRecords.clear();
  freshSessionCreationTags.clear();
  sessionReadiness.start = null;
  sessionReadiness.resolveNonce = null;
  sessionReadiness.currentness = currentness;
  vi.spyOn(axios, 'get').mockImplementation(readSessionReadiness);
  vi.spyOn(axios, 'post').mockImplementation(writeSessionReadiness);
  vi.spyOn(axios, 'request').mockImplementation(async ({ url }) => {
    if (String(url).endsWith('/v1/home/governance/get')) return { status: 200, data: { homeDefaults: null } };
    throw new Error(`Unexpected Home Action request: ${String(url)}`);
  });
});

afterEach(async () => {
  nativeLaunchBoundary.child = null;
  // Each test supplies its own Account Settings replies for a fresh daemon.
  resetInMemoryAccountSettingsContextForTests();
  // Restoring spies leaves their implementations and accumulated call state intact.
  vi.resetAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  while (temporaryDirectories.length > 0) {
    await rm(temporaryDirectories.pop()!, { recursive: true, force: true });
  }
});

/**
 * A real project directory. The production workspace resolver stats and
 * inspects the accepted checkout through the canonical SCM/path owners, so a
 * composed run cannot use an invented `/repo` string.
 */
export async function projectDirectory(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'happier-composed-workflow-'));
  temporaryDirectories.push(directory);
  return directory;
}

export function step(id: string, overrides: Partial<WorkflowStep> = {}): WorkflowStep {
  return WorkflowStepSchema.parse({
    kind: 'step', id, document: { text: id, references: [], attachments: [] },
    input: [], result: { kind: 'text' }, ...overrides,
  });
}

/** Every composed definition reuses one already-open conversation so the leaf never spawns a real Session. */
export function retainedConversationDefaults() {
  return { agentTarget, conversation: { kind: 'existing_session' as const, sessionId, machineId } };
}

export async function sealDirectAccepted(input: Readonly<{
  runId: string;
  sourceArtifactId?: string;
  definition: WorkflowDefinitionV1;
  directory: string;
  machineId?: string;
  accountId?: string;
  newSessionPlacement?: { kind: 'pool'; homeId: string; poolId: string };
  projectFiles?: import('@happier-dev/protocol/sessions/creation/sessionPlacementSelectionV1').SessionProjectFilesV1;
  deliverResult?: boolean;
  authorization?: WorkflowAcceptedAuthorizationV1;
  inputs?: Parameters<typeof materializeWorkflowAcceptedSnapshotV1>[0]['context']['inputs'];
  runCrypto?: WorkflowRunDataKeyV1;
  executionSeed?: WorkflowRunExecutionSeedV1;
  approvedOperation?: WorkflowApprovedOperationV1;
  actionRequestAttributionV1?: ActionRequestAttributionV1;
  authenticatedStarterV1?: NonNullable<WorkflowAcceptedOriginV1['authenticatedStarterV1']>;
  originPolicy?: Pick<WorkflowAcceptedOriginV1, 'actionPolicy' | 'startApprovedBy'>;
  projectMachineId?: string;
  scheduledBy?: { automationId: string; cause: AutomationRunCause };
  admitWorkPlaces?: number;
  readWorkflowDefinition?: Parameters<typeof materializeWorkflowAcceptedSnapshotV1>[0]['effects']['readWorkflowDefinition'];
  readLaunchProfile?: Parameters<typeof materializeWorkflowAcceptedSnapshotV1>[0]['effects']['readLaunchProfile'];
}>): Promise<string> {
  const runAuthorization = input.authorization ?? authorization;
  const admitWorkPlaces = input.admitWorkPlaces;
  const acceptedMachineId = input.machineId ?? machineId;
  const runCrypto = input.runCrypto ?? { mode: 'plain' as const };
  const sealMode = runCrypto.mode === 'e2ee'
    ? { ...runCrypto, randomBytes: (length: number) => new Uint8Array(length).fill(3) } : runCrypto;
  const materialized = await materializeWorkflowAcceptedSnapshotV1({
    definition: input.definition,
    admission: admitWorkPlaces === undefined ? { kind: 'user' } : {
      kind: 'agent', needsRunWorkCapacityAdmission: true,
      admitRun: async ({ permissionCeiling }) => admitAgentStartV1(DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1,
        { kind: 'workflow_run', facts: { machineId: acceptedMachineId, directory: input.directory, permissionMode: permissionCeiling } }, {
          caller: { kind: 'originless', runId: input.runId, runDepth: 0 },
          baseline: { machineId: acceptedMachineId, directory: input.directory },
          ledSubtreeSessionIds: [], roles: {}, workDepthLimit: 4, callerPermissionCeiling: permissionCeiling,
          workCapacityV1: { freePlaces: admitWorkPlaces, requestedPlaces: admitWorkPlaces },
        }),
      admitLeaf: async (leaf, { permissionCeiling }) => admitAgentStartV1(DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1,
        { kind: 'workflow_run_leaf', leaf }, {
          caller: { kind: 'originless', runId: input.runId, runDepth: 0 },
          baseline: { machineId: acceptedMachineId, directory: input.directory },
          ledSubtreeSessionIds: [], roles: {}, workDepthLimit: 4, callerPermissionCeiling: permissionCeiling,
        }),
    },
    effects: {
      resolveTargetAvailability: async () => true,
      ...(input.readWorkflowDefinition ? { readWorkflowDefinition: input.readWorkflowDefinition } : {}),
      readLaunchProfile: input.readLaunchProfile,
      readActionContract: async actionId => {
        const spec = getActionSpec(ActionIdSchema.parse(actionId));
        return freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(spec));
      },
    },
    context: {
      source: { kind: 'inline', ...(input.sourceArtifactId ? { sourceArtifactId: input.sourceArtifactId } : {}) },
      inputs: input.inputs ?? {},
      machineId: acceptedMachineId,
      executionTarget: { kind: 'session' },
      workspaceTarget: { project: { machineId: input.projectMachineId ?? acceptedMachineId, directory: input.directory, checkoutRootPath: input.directory },
        ...(input.newSessionPlacement ? { newSessionPlacement: input.newSessionPlacement } : {}),
        ...(input.projectFiles ? { projectFiles: input.projectFiles } : {}) },
      origin: { kind: 'direct', ...input.originPolicy, ...(input.deliverResult ? { originSessionId: sessionId } : {}),
        ...(input.authenticatedStarterV1 ? { authenticatedStarterV1: input.authenticatedStarterV1 } : {}),
        ...(input.actionRequestAttributionV1 ? { actionRequestAttributionV1: input.actionRequestAttributionV1 } : {}) },
      authorization: runAuthorization,
      ...(input.scheduledBy ? { actionCaller: { kind: 'automationRun', runId: input.runId, ...input.scheduledBy } } : {}),
      ...(input.deliverResult ? { resultDelivery: { kind: 'originating_session' as const, originSessionId: sessionId } } : {}),
    },
  });
  if (!materialized.ok) throw new Error(JSON.stringify(materialized.error));
  return serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
    ...sealMode,
    binding: { v: 1, purpose: 'accepted_snapshot', accountId: input.accountId ?? accountId, runId: input.runId },
    acceptedSnapshot: { ...materialized.snapshot, authorization: runAuthorization,
      ...(input.approvedOperation ? { approvedOperation: input.approvedOperation } : {}),
      ...(input.executionSeed ? { executionSeed: input.executionSeed } : {}) },
  }));
}

export type LeafOutcome = 'completed' | 'failed' | 'needs_attention';

export function configureNativeWorkflowAgent(
  module: import('@/plugins/runtime/types').PluginDaemonModuleNamespace,
  runtime: import('@happier-dev/plugin-sdk/agents/runtime').AgentRuntime,
): import('@/plugins/runtime/types').PluginDaemonModuleNamespace {
  const { configure } = module;
  if (typeof configure !== 'function') throw new Error('Missing native fixture factory');
  // The committed ESM instance outlives the fixture directory and registry.
  onTestFinished(() => { configure(undefined); });
  const configured: unknown = configure(() => runtime);
  if (!configured || typeof configured !== 'object' || !('activate' in configured) || typeof configured.activate !== 'function') {
    throw new Error('Missing native fixture activation');
  }
  return configured as import('@/plugins/runtime/types').PluginDaemonModuleNamespace;
}

/** bce7392465a8's installed Machine recipe keeps native launch/requester owners
 * real; only Home HTTP and the native Agent implementation are boundaries. */
export async function installedNativeWorkflowFixture(
  readAdditionalHttpResponse?: NonNullable<Parameters<typeof createInstalledProjectAgentLaunchFixture>[0]>['readAdditionalHttpResponse'],
) {
  const homeServerIdentityId = 'srv_0123456789abcdefghijklmnopqrstuv';
  const credentials: StoredCredentials = { token: `header.${Buffer.from(JSON.stringify({ sub: 'requester',
    session: 'workflow-native' })).toString('base64url')}.signature`, encryption: null };
  const installed = await createInstalledProjectAgentLaunchFixture({ prepareProject: false, preserveLaunchEnvironment: true,
    serverId: 'server-1', serverUrl: `https://workflow-native-${randomUUID()}.test`,
    homeServerIdentityId, accountActionCredentials: credentials,
    ...(readAdditionalHttpResponse ? { readAdditionalHttpResponse } : {}),
    agentIsolationEnabled: false, agentIsolation: { read: () => ({ enabled: false, status: { kind: 'disabled' }, workspaceRoots: [] }) } });
  const { f, rpc } = installed;
  const daemonHttp = createServer((request, response) => {
    if (request.url !== '/execution-run/admission') { response.writeHead(404).end(); return; }
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ admitted: true }));
  });
  await new Promise<void>(resolve => daemonHttp.listen(0, '127.0.0.1', resolve));
  onTestFinished(() => new Promise<void>((resolve, reject) => daemonHttp.close(error => error ? reject(error) : resolve())));
  const address = daemonHttp.address();
  if (!address || typeof address === 'string') throw new Error('Missing fixture daemon');
  writeDaemonState({ pid: process.pid, httpPort: address.port, startedAt: Date.now(),
    startedWithCliVersion: 'fixture', controlToken: 'fixture-control-token' });
  const rpcContext = { callerAuthority: 'present_user' as const, signal: f.signal, requesterSessionBootstrap: f.bootstrap,
    machineAdmission: { actorAccountId: 'requester', custodianAccountId: 'requester', machineId: 'machine',
      installationId: f.installation.installationId, role: 'manage' as const, encryptionMode: 'plain' as const },
    verifyMachineAdmissionCurrent: f.bootstrap.isCurrent };
  const makeExecutor = (rpc: typeof installed.rpc): RpcActionExecutor => ({ execute: async (actionId, input, context) => {
    const method = getActionSpec(actionId).bindings?.rpcMethod;
    if (!method) throw new Error(`Missing native Action RPC: ${actionId}`);
    const result = await rpc.invokeLocal(method, input, { signal: context?.signal ?? f.signal,
      rpcContext: { ...rpcContext, callerAuthority: 'account_automation' },
      ...(context ? { localActionContext: context } : {}) });
    return completeExecutionRunServiceActionResult(actionId, result);
  } });
  return { credentials, directory: f.directory, machineId: 'machine', accountId: 'requester', executor: makeExecutor(rpc), rpc, rpcContext,
    shutdown: () => installed.machine.shutdown(),
    restart: () => {
      const rpc = installed.createMachine().getMachineRoleRpcHandlerManager();
      return { rpc, executor: makeExecutor(rpc) };
    },
    localRootCustody: { serverIdentityId: homeServerIdentityId, accountId: 'requester', machineId: 'machine',
      installationId: f.installation.installationId } };
}

/** The first prompt line is the authored step document, so it labels the leaf. */
export function leafLabel(text: string): string {
  return text.split('\n', 1)[0]!.trim();
}

export function sessionInputBoundary(
  outcomes: Readonly<Record<string, LeafOutcome | Extract<WaitForSessionInputReplyResult, { ok: true }>['result']>> = {},
  hooks: Readonly<{ sessionId?: string; onObserve?: (label: string, signal?: AbortSignal) => Promise<void>; validateProtocol?: boolean }> = {},
) {
  const destinationSessionId = hooks.sessionId ?? sessionId;
  const enqueue = vi.fn(async (request: Parameters<typeof import('./stepExecution').enqueueWorkflowSessionInput>[0]) => {
    if (hooks.validateProtocol) SessionInputWorkflowV2Schema.parse(request.workflow);
    return { status: 'accepted' as const, localId: leafLabel(request.text) };
  });
  const observe = vi.fn(async (request: Parameters<typeof import('./stepExecution').observeWorkflowSessionInputResult>[0]): Promise<WaitForSessionInputReplyResult> => {
    // The Session boundary reports the persisted input before its terminal turn.
    await request.onInputMaterialized?.(Date.now());
    await hooks.onObserve?.(request.localId, request.signal);
    const outcome = outcomes[request.localId] ?? 'completed';
    if (typeof outcome !== 'string') {
      return { ok: true as const, sessionId: destinationSessionId, localId: request.localId, result: outcome };
    }
    switch (outcome) {
      case 'needs_attention':
        return { ok: false, code: 'session_reply_timeout' };
      case 'failed':
        return { ok: true as const, sessionId: destinationSessionId, localId: request.localId,
          result: { kind: 'failed' as const, message: 'Provider rejected the required step input' } };
      default:
        return {
          ok: true as const, sessionId: destinationSessionId, localId: request.localId,
          result: { kind: 'final_text' as const, text: request.localId },
        };
    }
  });
  const cancel = vi.fn(async () => ({ kind: 'turn_cancel_requested' as const }));
  return {  enqueue, observe, cancel };
}

/**
 * One production daemon "process". Each call builds a brand new coordinator,
 * conversation owner, workspace resolver and `DurableWorkflowCoordinatorStore`
 * over whatever bytes the storage boundary already holds, so calling it twice
 * is a genuine process replacement rather than a reused in-memory store.
 */
export function workflowDaemonProcess(input: Readonly<{
  storage: Readonly<{ execute: WorkflowRunStorageTestkit['execute'] }>;
  sessionInput?: Parameters<typeof createProductionWorkflowRunCoordinator>[0]['execution']['sessionInput'];
  machineAdmissionTransport?: Parameters<typeof createProductionWorkflowRunCoordinator>[0]['execution']['machineAdmissionTransport'];
  directory: string;
  machineId?: string;
  accountId?: string;
  isAcceptedAuthorizationCurrent?: Parameters<typeof createProductionWorkflowRunCoordinator>[0]['isAcceptedAuthorizationCurrent'];
  encryption?: AdmittedAutomationAccountEncryptionV1;
  credentials?: StoredCredentials;
  homeReadConnection?: Parameters<typeof createProductionWorkflowRunCoordinator>[0]['homeReadConnection'];
  conversationSessionId?: string;
  originAgentTarget?: NonNullable<WorkflowDefinitionV1['defaults']['agentTarget']>;
  originRuntimeSnapshot?: Parameters<typeof projectWorkflowConversationRoleSelection>[0]['runtimeSnapshot'];
  readActualConversation?: boolean;
  materializeWithHomeSources?: boolean;
  materializationMachineAction?: Parameters<typeof createCredentialedWorkflowMaterializationHostV1>[0]['callMachineAction'];
  readLaunchProfile?: NonNullable<Parameters<typeof materializeWorkflowAcceptedSnapshotV1>[0]['effects']['readLaunchProfile']>;
  readGithubPullRequestForAdmission?: Parameters<typeof createProductionWorkflowRunCoordinator>[0]['readGithubPullRequestForAdmission'];
  preparePullRequestPublication?: Parameters<typeof createProductionWorkflowRunCoordinator>[0]['preparePullRequestPublication'];
  onCommittedTransition?: Parameters<typeof createProductionWorkflowRunCoordinator>[0]['onCommittedTransition'];
  readLocatorRepairSearchRefusal?: Parameters<typeof createProductionWorkflowRunCoordinator>[0]['readLocatorRepairSearchRefusal'];
  readWorkflowDefinition?: Parameters<typeof materializeWorkflowAcceptedSnapshotV1>[0]['effects']['readWorkflowDefinition'];
  onReviewEntered?: (entry: Readonly<{ runId: string }>) => Promise<void>;
  sessionStartup?: WorkflowSessionStartup;
  prepareFreshSessionTarget?: Parameters<typeof createProductionWorkflowRunCoordinator>[0]['execution']['prepareFreshSessionTarget'];
  remoteSessionStartup?: Parameters<typeof createProductionWorkflowRunCoordinator>[0]['execution']['remoteSessionStartup'];
  detachedRun?: Parameters<typeof createProductionWorkflowRunCoordinator>[0]['execution']['detachedRun'];
  action?: Parameters<typeof createProductionWorkflowRunCoordinator>[0]['execution']['action'];
  readTryItView?: Parameters<typeof createProductionWorkflowRunCoordinator>[0]['execution']['readTryItView'];
  prepareAcceptedWorkspaceTarget?: Parameters<typeof createProductionWorkflowRunCoordinator>[0]['prepareAcceptedWorkspaceTarget'];
  copyScheduledProjectFiles?: Parameters<typeof createProductionWorkflowRunCoordinator>[0]['copyScheduledProjectFiles'];
  resolveRequesterFolder?: Parameters<typeof createProductionWorkflowRunCoordinator>[0]['resolveRequesterFolder'];
}>) {
  const workflowMachineId = input.machineId ?? machineId;
  authorizedConversations.set(input.conversationSessionId ?? sessionId, input.directory);
  sessionReadiness.currentness = input.encryption?.witness ?? currentness;
  const unusedRunActions = { execute: vi.fn(async () => ({ ok: false as const, errorCode: 'unused' })) };
  const actionContext = () => ({ surface: 'agent' as const, authority: 'account_automation' as const });
  const credentials = input.credentials ?? { token: 'token', encryption: null };
  const machineAdmissionTransport = input.machineAdmissionTransport
    ?? (async () => ({ status: 'accepted' as const, localId: 'local-1' }));
  const sessionHost = createAdmittedWorkflowSessionHost({ credentials, serverId: 'server-1', machineId: workflowMachineId,
    workDepth: 0, originRunId: 'composed-workflow', machineAdmissionTransport,
    ...(input.action ? { action: input.action } : {}),
    ...(input.sessionStartup ? { sessionStartup: input.sessionStartup } : {}),
  });
  const resolveHomeMaterializer = input.materializeWithHomeSources ? createCredentialedWorkflowMaterializationHostV1({
    credentials, accountId: input.accountId ?? accountId, serverId: 'server-1',
    callMachineAction: input.materializationMachineAction
      ?? (async () => { throw new Error('Existing Session must not inspect Agent launch inventory'); }),
    readWorkflowDefinition: async () => { throw new Error('Frozen predecessor template must not read saved Workflows'); },
  }) : undefined;
  const coordinate = createProductionWorkflowRunCoordinator({
    resolveControllerContext: async () => ({ surface: 'cli', authority: 'account_automation', callerPermissionMode: 'yolo' }),
    token: credentials.token,
    homeReadConnection: input.homeReadConnection,
    accountId: input.accountId ?? accountId,
    machineId: workflowMachineId,
    resolveAccountEncryption: async () => {
      const encryption = input.encryption ?? { kind: 'available' as const, witness: currentness };
      if (!credentials.heldWorkflowRun) return encryption;
      const admitted = admitHeldWorkflowRunEncryptionV1({ kind: 'retry', witness: encryption.witness }, credentials.heldWorkflowRun);
      if (admitted.kind !== 'available') throw new Error('test_workflow_run_key_unavailable');
      return admitted;
    },
    isAcceptedAuthorizationCurrent: input.isAcceptedAuthorizationCurrent ?? (async () => true),
    // Opened Account policy and exact-Machine availability are host boundaries;
    // the canonical materializer and ORC admission decision remain real.
    resolveMaterializationHost: async ({ runId, workDepth, directory, originSessionId }) => ({
      ...(originSessionId && input.originAgentTarget ? { roleSelection: projectWorkflowConversationRoleSelection({
        sessionId: originSessionId, machineId: workflowMachineId, directory, agentTarget: input.originAgentTarget,
        runtimeSnapshot: input.originRuntimeSnapshot,
      }, workflowMachineId) } : {}),
      ...(resolveHomeMaterializer ? await resolveHomeMaterializer({ machineId: workflowMachineId, directory }) : {
        effects: {
          resolveTargetAvailability: async () => true,
          readWorkflowDefinition: input.readWorkflowDefinition,
          ...(input.readLaunchProfile ? { readLaunchProfile: input.readLaunchProfile } : {}),
          readActionContract: async actionId => {
            const parsed = ActionIdSchema.safeParse(actionId);
            if (!parsed.success) return null;
            const spec = getActionSpec(parsed.data);
            return freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(spec));
          },
        },
      }),
      admitLeaf: async (leaf, facts) => admitAgentStartV1(DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1,
        { kind: 'workflow_run_leaf', leaf }, {
          caller: { kind: 'originless', runId, runDepth: workDepth,
            ...(originSessionId ? { runOriginSessionId: originSessionId } : {}) },
          baseline: { machineId: workflowMachineId, directory }, ledSubtreeSessionIds: [],
          roles: facts.role ? { [facts.role.roleId]: facts.role } : {},
          workDepthLimit: 4, callerPermissionCeiling: facts.permissionCeiling,
        }),
    }),
    execution: {
      credentials, serverId: 'server-1', ...sessionHost, machineAdmissionTransport,
      ...(input.remoteSessionStartup ? { serverIdentityId: 'stable-home', remoteSessionStartup: input.remoteSessionStartup } : {}),
      ...(input.prepareFreshSessionTarget ? { prepareFreshSessionTarget: input.prepareFreshSessionTarget } : {}),
      resolveExistingSessionConversation: input.readActualConversation
        ? async params => await resolveWorkflowSessionConversation({ ...params, credentials: input.credentials ?? { token: 'token', encryption: null } })
        : async () => ({ sessionId: input.conversationSessionId ?? sessionId, machineId: workflowMachineId, directory: input.directory, agentTarget }),
      ...(input.sessionInput ? { sessionInput: input.sessionInput } : {}),
      readTryItView: input.readTryItView,
      detachedRun: input.detachedRun ?? { actionExecutor: unusedRunActions as never, buildActionContext: actionContext as never },
    },
    // The daemon-applied plugin process is a real boundary. Exercise its real
    // Git registration and SCM logic through the canonical workspace testkit.
    prepareAcceptedWorkspaceTarget: input.prepareAcceptedWorkspaceTarget ?? (async () => ({
      ok: true,
      workspaceTarget: { project: { machineId: workflowMachineId, directory: input.directory, checkoutRootPath: input.directory } },
    })),
    copyScheduledProjectFiles: input.copyScheduledProjectFiles,
    resolveRequesterFolder: input.resolveRequesterFolder,
    workspaceScm: createGitWorkflowWorkspaceTestDependencies(),
    readGithubPullRequestForAdmission: input.readGithubPullRequestForAdmission,
    preparePullRequestPublication: input.preparePullRequestPublication,
    onCommittedTransition: input.onCommittedTransition ?? vi.fn(),
    readLocatorRepairSearchRefusal: input.readLocatorRepairSearchRefusal,
    onReviewEntered: input.onReviewEntered ?? vi.fn(),
    storage: input.storage as never,
  });
  return (claim: Parameters<typeof coordinate>[0]) => coordinate(claim);
}

export function openRowProgress(kit: WorkflowRunStorageTestkit, index: WorkflowRunInvocationIndexV1, runCrypto: WorkflowRunDataKeyV1 = { mode: 'plain' }) {
  const row = kit.rowById(index.id);
  if (!row) throw new Error('missing_row');
  const opened = openWorkflowProgressSnapshotV1({
    ...runCrypto,
    binding: {
      v: 1, purpose: 'invocation_progress', accountId: kit.run().ownerAccountId, runId: index.runId,
      recordId: index.id, sequence: index.sequence, parentRecordId: index.parentRecordId,
      memberOrdinal: index.memberOrdinal, attempt: index.attempt,
    },
    envelope: parseWorkflowStoredContentEnvelopeV1(row.contentEnvelope),
    destinationEnvelopes: row.destinationEnvelopes,
  });
  if (opened.kind !== 'available') throw new Error(opened.kind);
  return WorkflowProgressEnvelopeV1Schema.parse(opened.content);
}

export function rowFor(kit: WorkflowRunStorageTestkit, blockId: string, runCrypto: WorkflowRunDataKeyV1 = { mode: 'plain' }): WorkflowRunInvocationIndexV1 | undefined {
  return kit.rows()
    .map((row) => row.index)
    .find((index) => openRowProgress(kit, index, runCrypto).invocationPath.blockId === blockId);
}

export async function createDirectRunKeyFixture(mode: 'plain' | 'e2ee', accountScopedWriteV2At: number | null = 1, requesterAccountId = accountId) {
  const accountSecret = new Uint8Array(32).fill(7);
  const homeId = 'srv_0123456789abcdefghijklmnopqrstuv';
  const material = mode === 'e2ee' ? createAccountScopedCryptoMaterialSnapshotV1({
    accountEncryptionMode: 'e2ee', material: { type: 'legacy', secret: accountSecret,
      contentRoot: deriveAccountContentRootV2(accountSecret) },
  }) : undefined;
  const encryption: AdmittedAutomationAccountEncryptionV1 = material
    ? { kind: 'available', witness: { mode: 'e2ee', version: 1,
      contentKeyFingerprint: convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(material.contentPublicKeyFingerprint) },
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At }), material }
    : { kind: 'available', witness: currentness };
  const enrolled = material ? await createArtifactOwnerRecipientFixture({ homeId, accountId: requesterAccountId, accountSecret }) : undefined;
  const ownerRecipient = enrolled && projectVerifiedOtherResourceRecipientV1(enrolled.signedXWingRecipient.binding);

  const admissionCensus = (runId: string) => ({
    ...createPlainWorkflowRunKeyCensusFixture({ runId, accountId: requesterAccountId }),
    encryptionMode: mode, ownerAccountCurrentness: encryption.witness,
    ...(ownerRecipient ? { ownerWriteRecipient: { kind: 'other' as const,
      publicKey: encodeBase64(ownerRecipient.publicKey), bindingFingerprint: ownerRecipient.bindingFingerprint } } : {}),
  });
  return {
    encryption,
    admissionCensus,
    accountSecret,
    material,
    enrolled,
    homeId,
    async prepare(runId: string, keyByte: number) {
      const census = admissionCensus(runId);
      const { runCrypto, recipientKeyEnvelopes } = await prepareWorkflowRunDataKeyV1({ accountId: requesterAccountId, encryption, census,
        randomBytes: length => new Uint8Array(length).fill(keyByte) });
      const ownerEnvelope = recipientKeyEnvelopes[0]?.encryptedDataKey ?? null;
      const keyCensus = { ...census, dataEncryptionKey: ownerEnvelope, callerDataEncryptionKey: ownerEnvelope };
      return { runCrypto, keyCensus };
    },
  };
}
