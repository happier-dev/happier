import { machineRowKeysFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { artifactListResponse } from '@/testkit/http/artifactHome';
import axios from 'axios';
import { expect, it, onTestFinished, vi } from 'vitest';
import type { Socket } from 'socket.io';
import {
  EXTERNAL_ACTION_HTTP_PATH_PREFIX_V1,
  ExternalActionExecutionAuthorizationRequestV1Schema,
  ExternalActionExecutionAuthorizationV1Schema,
  bindExternalActionExecutionAuthorizationHttpPathV1,
  projectExternalActionDeploymentMetadataEnvelopeEnvironmentIdV1,
  projectExternalActionDeploymentNativeEnvelopeAdmissionV1,
  projectExternalActionDeploymentReadEnvelopeAdmissionV1,
} from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1, isExternalActionAuthorizationBoundToEnvelope } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import {
  normalizeActionsSettingsV1,
  setActionApprovalOverride,
} from '@happier-dev/protocol/actions/actionSettings';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { AUTHORITY_CEILING_HEADER_V1 } from '@happier-dev/protocol/actions/invocationAuthority';
import {
  SOCKET_RPC_EVENTS,
  type SocketRpcRequestPayload,
} from '@happier-dev/protocol/socketRpc';
import { DEPLOYMENT_ENVIRONMENT_MAINTENANCE_SET_ACTION_ID_V1, isDeploymentChildRootActionIdV1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { createDeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/testing/v1';
import type { startDaemonControlServer } from '@/daemon/controlServer';
import { createInstalledProjectAgentDaemonFixture } from '@/daemon/testkit/installedProjectAgentDaemonFixture';
import { writeDaemonSettingsFixture } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import { reloadConfiguration } from '@/configuration';
import { logger } from '@/ui/logger';
import { RPC_METHODS, SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { DEPLOYMENT_DOMAIN_ARTIFACT_KIND_V1, DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1 } from '@happier-dev/deployment-protocol';
import { MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { unwrapActionResultForRpc } from '@/rpc/handlers/registerActionSpecRpcHandlers';
import { formatHappierMcpToolFailure } from '@/mcp/server/registerHappierMcpBuiltInTools';

const boundary = vi.hoisted(() => ({
  control: null as Parameters<typeof startDaemonControlServer>[0] | null,
}));
// Only the private HTTP listener is substituted. The installed Session source,
// requester runtime, Session issuer, real factory and delivery owners stay real;
// Home (mint, Environment read, admitted-root relay) is the axios boundary.
vi.mock('@/daemon/controlServer', () => ({
  startDaemonControlServer: async (
    input: Parameters<typeof startDaemonControlServer>[0],
  ) => {
    boundary.control = input;
    return { port: 43131, stop: async () => {} };
  },
}));

const domainAddActionId = 'deployments.domains.add';
const controllerMachineId = 'remote-controller';

type Scenario = Readonly<{
  actionId?: typeof DEPLOYMENT_ENVIRONMENT_MAINTENANCE_SET_ACTION_ID_V1
    | 'deployments.domains.add' | 'deployments.rollback' | 'deployments.health.current'
    | 'machines.capabilities.detect' | 'machines.terminal.list' | 'session.spawn_new'
    | 'providers.connections.enabled.set';
  relayedResult?: unknown;
  relayExecution?: ActionExecuteResult;
  input?: Readonly<Record<string, unknown>>;
  approvalRequired?: boolean;
  mintRefusal?: Readonly<{ status: number; data: unknown }>;
  rpcReply?: unknown;
  /** What the target Machine answers when asked which Agents it has. */
  agentsReply?: unknown;
  rpcReadError?: Error;
}>;

/** Home's mint binds these envelope projections (apps/server/sources/app/auth/auth.ts). */
function rootEnvironmentBinding(actionId: string, machineId: string,
  envelope: ReturnType<typeof ExternalActionExecutionAuthorizationRequestV1Schema.parse>['envelope']) {
  const environmentId = projectExternalActionDeploymentMetadataEnvelopeEnvironmentIdV1({ actionId, envelope });
  const native = projectExternalActionDeploymentNativeEnvelopeAdmissionV1({ actionId, envelope });
  const read = projectExternalActionDeploymentReadEnvelopeAdmissionV1({ actionId, machineId, envelope });
  return {
    ...(isDeploymentChildRootActionIdV1(actionId) ? { deploymentChildRoot: true as const } : {}),
    ...(native?.environmentId ?? environmentId ? { environmentId: native?.environmentId ?? environmentId } : {}),
    ...(native && 'kind' in native ? { deploymentNativeAdmission: native }
      : native ? { deploymentCandidatePublication: { environmentId: native.environmentId,
        source: { id: 'source', revision: 1 }, contentArtifactId: 'candidate-content' } } : {}),
    ...(read ? { deploymentReadAdmission: read } : {}),
  };
}

function storedDocument(id: string, kind: string, content: unknown) {
  return { id, ownerAccountId: 'requester', access: 'owner', publicAudience: 'none', encryptionMode: 'plain',
    dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, header: encodePlainArtifactStoredContent({ kind, title: kind }),
    body: encodePlainArtifactStoredContent({ body: JSON.stringify(content) }), headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
}

async function runSessionDomainAdd(scenario: Scenario = {}) {
  const actionId = scenario.actionId ?? domainAddActionId;
  const maintenance = actionId === DEPLOYMENT_ENVIRONMENT_MAINTENANCE_SET_ACTION_ID_V1;
  const relayedActionId = maintenance ? domainAddActionId : actionId;
  onTestFinished(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    boundary.control = null;
  });
  const refusalLog = vi.spyOn(logger, 'warnLocalFile');
  const home = `srv_${'b'.repeat(32)}`;
  const credentials = {
    token: `e30.${Buffer.from(
      JSON.stringify({
        sub: 'requester',
        tokenEpoch: 0,
        provenance: { v: 1, kind: 'terminal', authority: 'account_automation' },
      }),
    ).toString('base64url')}.signature`,
    encryption: null,
  };
  const custodianCredentials = {
    token: `e30.${Buffer.from(
      JSON.stringify({
        sub: 'custodian',
        tokenEpoch: 0,
        provenance: { v: 1, kind: 'terminal', authority: 'account_automation' },
      }),
    ).toString('base64url')}.signature`,
    encryption: null,
  };
  const h = await createInstalledProjectAgentDaemonFixture(
    () => boundary.control,
    undefined,
    true,
    undefined,
    undefined,
    {
      credentials: custodianCredentials,
      accountActionCredentials: credentials,
      requesterCredentials: credentials,
      homeServerIdentityId: home,
      machineAccess: { custodianAccountId: 'custodian', role: 'use' },
      resolveCurrentMachineExecutionOriginContext: async () => ({
        serverIdentityId: home,
        machineId: 'machine',
      }),
      accountSettings: {
        actionsSettingsV1: setActionApprovalOverride({
          settings: normalizeActionsSettingsV1(),
          actionId: relayedActionId,
          surface: 'agent',
          approvalRequired: scenario.approvalRequired === true,
        }),
      },
    },
  );
  const serverId = h.f.bootstrap.attribution.serverId;
  await writeDaemonSettingsFixture(h.f.directory, {
    activeServerId: serverId,
    servers: {
      [serverId]: {
        id: serverId,
        name: 'Session Home',
        serverUrl: 'https://session-home.test',
        webappUrl: 'https://session-home.test',
        createdAt: 0,
        updatedAt: 0,
        lastUsedAt: 0,
        homeConnectionDescriptorAuthority: 'exact',
        homeConnectionDescriptor: {
          v: 1,
          homeServerIdentityId: home,
          canonicalServerUrl: 'https://session-home.test',
          revision: 1,
          endpoints: [{ kind: 'https', url: 'https://session-home.test' }],
        },
      },
    },
    machineIdByServerId: { [serverId]: 'machine' },
    lastTokenSubByServerId: { [serverId]: 'requester' },
  });
  reloadConfiguration();
  const environment = createDeploymentEnvironmentDetailV1();
  environment.environment.id = 'environment';
  environment.environment.serverId = home;
  environment.environment.owner = { kind: 'account', accountId: 'requester' };
  environment.environment.controllerMachineId = controllerMachineId;
  const domain = { v: 1 as const, id: 'domain', environmentId: environment.environment.id,
    targetLinkId: environment.targetLinks[0]!.targetLink.id, revision: 2, state: 'active' as const,
    contentArtifactId: 'domain-content', contentHeaderVersion: 1, contentBodyVersion: 1,
    createdByAccountId: 'requester', createdAtMs: 1, updatedAtMs: 1 };
  const input = scenario.input ? actionId === 'session.spawn_new' || actionId === 'providers.connections.enabled.set' ? scenario.input : { serverId: home, ...scenario.input } : {
    serverId: home,
    environmentId: 'environment',
    targetLinkId: 'runtime',
    requestKey: 'agent-domain',
    domainId: 'domain',
    expectedRevision: 3,
    expectedTargetLinkRevision: 2,
    contentArtifactId: 'domain-content',
    contentHeaderVersion: 1,
    contentBodyVersion: 1,
  };
  const homeRead = vi.mocked(axios.get).getMockImplementation();
  const homeWrite = vi.mocked(axios.post).getMockImplementation();
  if (!homeRead || !homeWrite)
    throw new Error('Missing canonical Home network fixture');
  const mintMachineIds: string[] = [];
  const relayed: Array<
    Readonly<{
      body: ReturnType<
        typeof ExternalActionExecutionAuthorizationRequestV1Schema.parse
      >;
      headers: Readonly<Record<string, string>>;
    }>
  > = [];
  let minted:
    | ReturnType<typeof ExternalActionExecutionAuthorizationV1Schema.parse>
    | undefined;
  if (maintenance) {
    const requestHome = vi.mocked(axios.request).getMockImplementation();
    vi.mocked(axios.request).mockImplementation(async (...args) => {
      switch (new URL(String(args[0].url)).pathname) {
        case '/v1/deployments/environments/environment':
          return { status: 200, data: { ok: true, environment: environment.environment,
            targetLinks: environment.targetLinks.map(item => item.targetLink) } };
        case '/v1/deployments/environments/environment/domains':
          return { status: 200, data: { ok: true, environmentId: domain.environmentId,
            revision: environment.environment.revision, domains: [domain], nextCursor: null } };
        default:
          if (!requestHome) throw new Error('Unexpected maintenance storage request');
          return requestHome(...args);
      }
    });
  }
  vi.mocked(axios.get).mockImplementation(async (...args) => {
    if (new URL(String(args[0])).pathname === `/v1/machines/${controllerMachineId}`) {
      if (scenario.rpcReadError) throw scenario.rpcReadError;
      return { status: 200, data: { machine: { id: controllerMachineId, kind: 'persistent', managedMachineRef: null, active: true,
        storageMode: 'plain', dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER, installationId: 'controller-installation',
        revokedAt: null, replacedByMachineId: null,
        ...machineRowKeysFixture(h.f.installation, 'controller-installation'),
        access: { custodian: { accountId: 'requester', displayName: 'Requester' }, role: 'manage',
          resourceMode: 'plain', accessState: 'ready' } } } };
    }
    // The requester's own Environment read is the placement fact; Home still admits.
    if (
      new URL(String(args[0])).pathname ===
      '/v1/deployments/environments/environment'
    )
      return {
        status: 200,
        data: {
          ok: true,
          environment: environment.environment,
          targetLinks: environment.targetLinks.map((item) => item.targetLink),
        },
      };
    if (new URL(String(args[0])).pathname === '/v1/artifacts') return { status: 200, data: artifactListResponse(String(args[0]), []) };
    if (new URL(String(args[0])).pathname === `/v1/artifacts/${environment.environment.contentArtifactId}`) return { status: 200,
      data: storedDocument(environment.environment.contentArtifactId, DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, environment.content) };
    if (new URL(String(args[0])).pathname === `/v1/artifacts/${environment.targetLinks[0]!.targetLink.contentArtifactId}`) return { status: 200,
      data: storedDocument(environment.targetLinks[0]!.targetLink.contentArtifactId, DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1, environment.targetLinks[0]!.content) };
    // Maintenance opens the saved Domain it is about to replace.
    if (new URL(String(args[0])).pathname === `/v1/artifacts/${domain.contentArtifactId}`) return { status: 200,
      data: storedDocument(domain.contentArtifactId, DEPLOYMENT_DOMAIN_ARTIFACT_KIND_V1,
        { hostname: 'app.example.test', target: { service: 'web', containerPort: 8080 } }) };
    // No approval or operation Artifact has been retained for this invocation.
    if (maintenance && /^\/v1\/artifacts\/[0-9a-f-]{36}$/u.test(new URL(String(args[0])).pathname))
      return { status: 404, data: { error: 'Artifact not found' } };
    return homeRead(...args);
  });
  vi.mocked(axios.post).mockImplementation(async (...args) => {
    const path = new URL(String(args[0])).pathname;
    if (path === bindExternalActionExecutionAuthorizationHttpPathV1(relayedActionId)) {
      const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(
        args[1],
      );
      mintMachineIds.push(request.machineId);
      if (scenario.mintRefusal) return scenario.mintRefusal;
      if (!request.sessionActionOrigin || !request.sessionActionSource)
        throw new Error('Missing installed Session root proof');
      minted = ExternalActionExecutionAuthorizationV1Schema.parse({
        v: 1,
        token: 'session-domain-root',
        binding: {
          accountId: 'requester',
          authentication: { kind: 'terminal', tokenEpoch: 0 },
          serverIdentityId: home,
          machineId: request.machineId,
          custodianAccountId: 'requester',
          installationId: 'controller-installation',
          actionId: relayedActionId,
          requestId: request.envelope.requestId,
          target: request.envelope.target,
          accountEncryptionMode: 'plain',
          requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(
            request.envelope,
          ),
          sessionActionOrigin: request.sessionActionOrigin,
          sessionActionSource: request.sessionActionSource,
          // Home binds the Environment facts its own projections derive from the envelope.
          ...rootEnvironmentBinding(relayedActionId, request.machineId, request.envelope),
        },
      });
      if (!isExternalActionAuthorizationBoundToEnvelope(minted.binding, { actionId: relayedActionId, machineId: request.machineId, envelope: request.envelope })) {
        throw new Error('Home fixture root is not bound to its envelope');
      }
      return { status: 200, data: minted };
    }
    if (path === `${EXTERNAL_ACTION_HTTP_PATH_PREFIX_V1}${relayedActionId}`) {
      const body = ExternalActionExecutionAuthorizationRequestV1Schema.parse(
        args[1],
      );
      relayed.push({
        body,
        headers: (args[2]?.headers ?? {}) as Record<string, string>,
      });
      const requestId = body.envelope.requestId;
      const execution = scenario.relayExecution ?? (scenario.approvalRequired
        ? {
            ok: true,
            result: {
              kind: 'approval_request_created',
              actionId: relayedActionId,
              artifactId: 'approval-on-controller',
            },
          }
        : { ok: true, result: scenario.relayedResult ?? (maintenance
          ? { ok: true, environmentId: domain.environmentId, revision: environment.environment.revision + 1, domain }
          : { ok: true, domain: { id: 'domain' } }) });
      return { status: 200, data: { v: 1, actionId: relayedActionId, requestId, execution } };
    }
    return homeWrite(...args);
  });
  const published: SocketRpcRequestPayload[] = [];
  const observeSocket = (socket: Socket) =>
    socket.on(
      SOCKET_RPC_EVENTS.CALL,
      (
        packet: SocketRpcRequestPayload,
        acknowledge: (result: unknown) => void,
      ) => {
        // The asking Session's own runner reports what its Agent runs with; that read is not a targeted start.
        if (packet.method === `${h.sessionId}:${SESSION_RPC_METHODS.SESSION_AGENT_START_SELECTION_READ_V1}`) {
          acknowledge({ ok: true, result: { sessionId: h.sessionId, turnId: 'domain-turn', selection: { status: 'unavailable' } } });
          return;
        }
        // Admission asks the target Machine for its Agents before it asks that Machine to start one.
        if (packet.method === `${controllerMachineId}:${RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE}`) {
          acknowledge(scenario.agentsReply ?? { ok: true, result: { protocolVersion: 1, projection: { v: 2, generation: 1, familiesById: {},
            agentsById: { agent: { id: 'agent', title: 'Agent', identity: { pluginId: 'acme.project-launch', localId: 'agent' },
              capabilities: { sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } } } } } } });
          return;
        }
        published.push(packet);
        acknowledge(scenario.rpcReply ?? {
          ok: false,
          errorCode: 'rpc_method_not_found',
          error: 'rpc_method_not_found',
        });
      },
    );
  for (const socket of h.f.channel.server.sockets.sockets.values())
    observeSocket(socket);
  h.f.channel.server.on('connection', observeSocket);
  const result = await h.dispatch({
    kind: 'action.execute',
    surface: 'agent',
    actionId,
    requestId: h.operationBase().requestId,
    input,
    witness: {
      turnId: 'domain-turn',
      inputId: 'domain-input',
      userMessageSeq: 1,
      userMessageSeqs: [1],
      workDepth: 0,
      agentStartCaller: {
        kind: 'session',
        sessionId: h.sessionId,
        starterDepth: 0,
        turnDepth: 0,
      },
      callerPermissionMode: 'default',
    },
  });
  const outcome =
    result.ok && result.result.kind === 'action.execution'
      ? result.result.outcome
      : undefined;
  // Closed producer phase/reason identifiers only, never roots, operands or credentials.
  const phases = refusalLog.mock.calls.flatMap(([message, data]) => {
    if ((message !== '[Session Account Action] Refused' && message !== '[external-action-phase]')
      || !data || typeof data !== 'object') return [];
    const row = data as Record<string, unknown>;
    return [['reason', 'phase', 'refusalPhase', 'refusalBranch', 'refusalReason', 'errorCode']
      .flatMap(key => typeof row[key] === 'string' ? [`${key}=${row[key] as string}`] : []).join(',')];
  });
  const diagnostic = JSON.stringify({ errorCode: outcome && !outcome.ok ? outcome.errorCode : null,
    error: outcome && !outcome.ok ? outcome.error : null,
    cause: outcome && !outcome.ok ? outcome.failureCause : null,
    details: outcome && !outcome.ok && outcome.details && typeof outcome.details === 'object'
      ? Object.fromEntries(Object.entries(outcome.details).filter(([, value]) => typeof value === 'string')) : null,
    phases });
  return {
    h,
    diagnostic,
    outcome,
    mintMachineIds,
    relayed,
    published,
    minted: () => minted,
    credentials,
  };
}

const spawnRpcInput = {
  creationKey: 'targeted-refusal',
  executionTarget: { serverId: `srv_${'b'.repeat(32)}`, machineId: controllerMachineId },
  directory: { kind: 'managed' },
  agentTarget: { kind: 'agent', identity: { pluginId: 'acme.project-launch', localId: 'agent' } },
};

it.each(['custodian_only', 'machine_unavailable'] as const)('retains the targeted Session RPC refusal %s without foreign prose', async reason => {
  const failureCause = { phase: 'rpc.admission.machine', errorClass: 'Error', errorCode: reason, httpStatus: 403 };
  const run = await runSessionDomainAdd({ actionId: 'session.spawn_new', input: spawnRpcInput,
    rpcReply: { ok: false, errorCode: 'RPC_FORBIDDEN', error: 'private inaccessible Machine description', failureCause } });
  expect(run.published, run.diagnostic).toHaveLength(1);
  expect(run.published[0]!.method).toBe(`${controllerMachineId}:session.spawnNew`);
  expect(run.outcome, run.diagnostic).toMatchObject({ ok: false, errorCode: 'RPC_FORBIDDEN', failureCause });
  expect(JSON.stringify(run.outcome)).not.toContain('private inaccessible Machine description');
}, 120_000);

it('returns the target Machine\'s own refusal when it will not say which Agents it has', async () => {
  const failureCause = { phase: 'rpc.admission.machine', errorClass: 'Error', errorCode: 'custodian_only', httpStatus: 403 };
  const run = await runSessionDomainAdd({ actionId: 'session.spawn_new', input: spawnRpcInput,
    agentsReply: { ok: false, errorCode: 'RPC_FORBIDDEN', error: 'private inaccessible Machine description', failureCause } });
  expect(run.published).toEqual([]);
  expect(run.outcome, run.diagnostic).toMatchObject({ ok: false, errorCode: 'RPC_FORBIDDEN', failureCause });
  expect(JSON.stringify(run.outcome)).not.toContain('private inaccessible Machine description');
}, 120_000);

it('retains returned targeted Session Action refusal through a successful transport ACK', async () => {
  const failureCause = { phase: 'rpc.admission.machine', errorClass: 'Error' as const,
    errorCode: 'custodian_only', httpStatus: 403 };
  const run = await runSessionDomainAdd({ actionId: 'session.spawn_new', input: spawnRpcInput,
    rpcReply: { ok: true, result: unwrapActionResultForRpc('session.spawn_new', {
      ok: false, errorCode: 'RPC_FORBIDDEN', error: 'private inaccessible Machine description',
      failureCause, effectAttempted: false,
    }) } });
  expect(run.published, run.diagnostic).toHaveLength(1);
  expect(run.outcome, run.diagnostic).toMatchObject({ ok: false, errorCode: 'RPC_FORBIDDEN',
    failureCause, effectAttempted: false });
  expect(JSON.stringify(run.outcome)).not.toContain('private inaccessible Machine description');
}, 120_000);

it.each([
  { code: 'provider_not_enabled_on_machine', action: 'enable_on_machine', says: `happier providers enable pc_example --machine ${controllerMachineId}` },
  { code: 'provider_connection_disabled', action: 'enable_connection', says: 'happier providers enable pc_example"' },
] as const)('tells the Agent what to turn on when the target Machine refuses a Session start with $code', async ({ code, action, says }) => {
  // The target Machine's Session RPC answers a refused start with its typed refusal, not with an Action failure.
  const refusal = { type: 'error', code: 'spawn_failed', retryable: false,
    providerError: { v: 1, code, connectionId: 'pc_example', machineId: controllerMachineId, retryable: false, action },
    launchError: { kind: 'launch_error', code, message: code } };
  const run = await runSessionDomainAdd({ actionId: 'session.spawn_new', input: spawnRpcInput,
    rpcReply: { ok: true, result: refusal } });
  expect(run.published, run.diagnostic).toHaveLength(1);
  if (!run.outcome || run.outcome.ok) throw new Error(`A refused start reached the Agent as a success: ${JSON.stringify(run.outcome)}`);
  expect(run.outcome).toMatchObject({ errorCode: 'spawn_failed', details: refusal });
  const answer = formatHappierMcpToolFailure(run.outcome);
  expect(answer.isError).toBe(true);
  expect(answer.content.map(block => block.type === 'text' ? JSON.parse(block.text).error : '').join()).toContain(says);
}, 120_000);

it('retains targeted Session RPC success', async () => {
  const run = await runSessionDomainAdd({ actionId: 'session.spawn_new', input: spawnRpcInput,
    rpcReply: { ok: true, result: { sessionId: 'spawned-session' } } });
  expect(run.published, run.diagnostic).toHaveLength(1);
  expect(run.outcome, run.diagnostic).toMatchObject({ ok: true });
}, 120_000);

it('keeps an untyped targeted Session transport error generic', async () => {
  const run = await runSessionDomainAdd({ actionId: 'session.spawn_new', input: spawnRpcInput,
    rpcReadError: new Error('private untyped transport prose') });
  expect(run.published).toEqual([]);
  expect(run.outcome, run.diagnostic).toMatchObject({ ok: false, errorCode: 'internal_error' });
  expect(JSON.stringify(run.outcome)).not.toContain('private untyped transport prose');
}, 120_000);

it('delivers a Session-origin domain root to the Environment controller through the admitted-root relay', async () => {
  const run = await runSessionDomainAdd();
  expect(
    run.mintMachineIds,
    'Home mints the root for the recorded controller, not the Session host',
  ).toEqual([controllerMachineId]);
  expect(
    run.published.map((packet) => packet.method),
    'no exact Machine RPC to an unregistered method',
  ).toEqual([]);
  expect(run.relayed, run.diagnostic).toHaveLength(1);
  const delivered = run.relayed[0]!;
  const minted = run.minted();
  if (!minted) throw new Error('Missing minted root');
  expect(delivered.body.machineId).toBe(controllerMachineId);
  expect(delivered.body.executionAuthorization).toEqual({
    v: 1,
    token: minted.token,
    binding: minted.binding,
    // Saved Settings and secrets of the asking person reach only the controller's installation.
    requesterAccountContext: { kind: 'installation_sealed_v1', installationId: 'controller-installation', ciphertext: expect.any(String) },
  });
  expect(
    computeExternalActionRequestEnvelopeDigestV1(delivered.body.envelope),
  ).toBe(minted.binding.requestEnvelopeDigest);
  expect(
    delivered.body.executionAuthorization?.binding.sessionActionOrigin?.caller,
  ).toMatchObject({ kind: 'session', sessionId: run.h.sessionId });
  expect(delivered.headers.Authorization).toBe(
    `Bearer ${run.credentials.token}`,
  );
  expect(delivered.headers[AUTHORITY_CEILING_HEADER_V1]).toBe(
    'account_automation',
  );
  expect(run.outcome).toMatchObject({
    ok: true,
    result: { ok: true, domain: { id: 'domain' } },
  });
}, 120_000);

it('uses the original agent Session requester to admit each maintenance replacement', async () => {
  const run = await runSessionDomainAdd({ actionId: DEPLOYMENT_ENVIRONMENT_MAINTENANCE_SET_ACTION_ID_V1,
    input: { environmentId: 'environment', enabled: true } });
  expect(run.outcome, run.diagnostic).toMatchObject({ ok: true, result: { ok: true,
    outcomes: [{ domainId: 'domain', ok: true, state: 'active' }] } });
  expect(run.mintMachineIds).toEqual([controllerMachineId]);
  expect(run.relayed).toHaveLength(1);
  const { body, headers } = run.relayed[0]!;
  expect(body.envelope.input).toMatchObject({ maintenancePage: true, domainId: 'domain', contentArtifactId: 'domain-content' });
  expect(body.executionAuthorization?.binding).toMatchObject({ accountId: 'requester', actionId: domainAddActionId,
    sessionActionOrigin: { caller: { kind: 'session', sessionId: run.h.sessionId } },
    deploymentNativeAdmission: { maintenanceSource: { contentArtifactId: 'domain-content' } } });
  expect(headers.Authorization).toBe(`Bearer ${run.credentials.token}`);
}, 120_000);

it('returns the controller-decided approval to the agent unchanged', async () => {
  const run = await runSessionDomainAdd({ approvalRequired: true });
  expect(run.mintMachineIds).toEqual([controllerMachineId]);
  expect(run.relayed, run.diagnostic).toHaveLength(1);
  expect(
    run.relayed[0]!.body.executionAuthorization?.binding.sessionActionOrigin
      ?.caller.sessionId,
  ).toBe(run.h.sessionId);
  expect(run.outcome).toMatchObject({
    ok: true,
    result: {
      kind: 'approval_request_created',
      artifactId: 'approval-on-controller',
    },
  });
}, 120_000);

it('settles a Home refusal for the controller before any delivery, keeping its remedy', async () => {
  const remedy = `Run this from Machine ${controllerMachineId}`;
  const run = await runSessionDomainAdd({
    mintRefusal: {
      status: 403,
      data: {
        error: 'credential_scope_denied',
        details: { requiredFact: 'deployment.controller.placement', remedy },
      },
    },
  });
  expect(run.mintMachineIds).toEqual([controllerMachineId]);
  expect(run.relayed).toEqual([]);
  expect(run.published).toEqual([]);
  expect(run.outcome).toMatchObject({ ok: false });
}, 120_000);

it.each([
  ['deployments.rollback', { environmentId: 'environment', deploymentId: 'deployment-1', requestKey: 'agent-rollback' }],
  ['deployments.health.current', { environmentId: 'environment', targetLinkId: 'runtime', machineId: controllerMachineId }],
] as const)('delivers the Account-placed controller root %s from a Session on another Machine', async (actionId, input) => {
  const run = await runSessionDomainAdd({ actionId, input });
  expect(run.mintMachineIds).toEqual([controllerMachineId]);
  expect(run.published).toEqual([]);
  expect(run.relayed, run.diagnostic).toHaveLength(1);
  expect(run.relayed[0]!.body.machineId).toBe(controllerMachineId);
  expect(run.relayed[0]!.body.executionAuthorization?.binding.sessionActionOrigin?.caller.sessionId).toBe(run.h.sessionId);
  expect(run.outcome).toMatchObject({ ok: true });
}, 120_000);

// These Machine-placed Actions carry a raw daemon rpcMethod but no Action RPC
// registration (surfaces.rpc false), so the receiver has no handler that opens
// a targeted Action envelope. A cross-Machine Session root must take the
// admitted-root relay, never the raw method that would answer an empty request.
it.each([
  ['machines.capabilities.detect', { machineId: controllerMachineId }, { status: 'completed' }],
  ['machines.terminal.list', { machineId: controllerMachineId }, { ok: true, terminals: [] }],
] as const)('delivers the non-RPC Machine Action %s from a Session on another Machine through the admitted-root relay', async (actionId, input, relayedResult) => {
  const run = await runSessionDomainAdd({ actionId, input, relayedResult });
  expect(run.published.map((packet) => packet.method), 'no raw Machine RPC for an Action without an RPC registration').toEqual([]);
  expect(run.relayed, run.diagnostic).toHaveLength(1);
  expect(run.relayed[0]!.body.machineId).toBe(controllerMachineId);
  const delivered = run.relayed[0]!.body;
  expect(delivered.envelope).toMatchObject({ v: 1, input });
  expect(run.mintMachineIds).toEqual([controllerMachineId]);
  expect(computeExternalActionRequestEnvelopeDigestV1(delivered.envelope))
    .toBe(run.minted()?.binding.requestEnvelopeDigest);
  expect(run.outcome).toMatchObject({ ok: true, result: relayedResult });
}, 120_000);

it('asks before an Agent turns a Provider connection on for the owner\'s other Machine', async () => {
  // Registered as an Action RPC, but Home routes no such method: sent that way it is refused before anybody is asked.
  const input = { action: 'setEnabled', connectionId: 'pc_custom', scope: 'machine', machineId: controllerMachineId, enabled: true };
  const run = await runSessionDomainAdd({ actionId: 'providers.connections.enabled.set', input, approvalRequired: true });
  expect(run.published).toEqual([]);
  expect(run.relayed, run.diagnostic).toHaveLength(1);
  expect(run.relayed[0]!.body).toMatchObject({ machineId: controllerMachineId, envelope: { v: 1, input } });
  expect(run.outcome).toMatchObject({ ok: true, result: { kind: 'approval_request_created', actionId: 'providers.connections.enabled.set' } });
}, 120_000);

it.each([
  { errorCode: 'target_unavailable', details: { reason: 'machine_offline', requiredFact: 'machine_online', remedy: 'reconnect_machine' } },
  { errorCode: 'target_not_local', details: { phase: 'target_installation' } },
])('returns the remote Machine Action refusal $errorCode', async ({ errorCode, details }) => {
  const relayExecution = { ok: false as const, errorCode, error: errorCode, details };
  const run = await runSessionDomainAdd({
    actionId: 'machines.capabilities.detect',
    input: { machineId: controllerMachineId },
    relayExecution,
  });
  expect(run.mintMachineIds).toEqual([controllerMachineId]);
  expect(run.published).toEqual([]);
  expect(run.relayed, run.diagnostic).toHaveLength(1);
  expect(run.outcome).toMatchObject(relayExecution);
}, 120_000);
