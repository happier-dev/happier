import { installationRecipientFixture, installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import fastify from 'fastify';
import tweetnacl from 'tweetnacl';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { RpcError } from '@happier-dev/protocol/rpcErrors';
import { ExternalActionExecutionAuthorizationV1Schema, ExternalActionRequestEnvelopeSchema } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { deriveSessionInputActionRequestAttributionV1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import { SESSION_APPROVAL_CONSENTS_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/actions/sessionApprovalConsentsV1';
import { AutomationDefinitionDetailsRequestSchema, AutomationDefinitionDetailsResponseSchema, HomeMonitorStoredAutomationDefinitionV1Schema } from '@happier-dev/protocol/automations/automationApiV3';
import { HOME_MONITOR_EVENT_REFS_V1 } from '@happier-dev/protocol/deployments/healthCheckV1';
import { sealExternalActionRequesterAccountContextV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { SessionActionRpcOriginV1Schema } from '@happier-dev/protocol/socketRpc';
import { prepareRequesterAccountActionContext, type RequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { encodeRequesterCredentials } from '@/persistence';
import { resolveAccountProofKeys } from '@/auth/accountProofKeys';
import { resolveSessionRoleRpcOrigin } from '@/session/actions/sessionRoleRpcOrigin';
import type { RpcLocalActionContext } from '@/api/rpc/types';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import * as machineRpc from '@/session/transport/rpc/machineRpc';
import { createCliActionExecutor } from '@/session/actions/createCliActionExecutor';
import { createCounterWidgetFixture, registerAccountHomeHttp, registerPlainArtifactRoutes } from '@/session/actions/widgetApproval.testkit';
import { createDaemonExternalActionTargetResolver } from './daemonExternalActionTargetResolver';
import { executeExternalAction, type ExternalActionPrincipal } from './executeExternalAction';
import * as installationStore from '@/daemon/identity/store';
import { readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';
import { testAccountActionCustody } from '@/rpc/handlers/externalAction.testkit';

beforeEach(() => { vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity); });

const home = 'http://widget-catalog-pat.test';
const homeId = 'srv_widget_catalog_pat';
const machineId = 'widget-catalog-machine';
const installationId = 'widget-catalog-installation';
const owner = 'machine-owner';
const requesterSessionId = 'requester-session';
const jwt = (sub: string) => `header.${Buffer.from(JSON.stringify({ sub })).toString('base64url')}.signature`;

afterEach(() => { vi.restoreAllMocks(); });

/**
 * The receiving daemon of an HTTP or SDK Action call (Home's PAT ingress
 * forwards the signed root here). Home HTTP, Machine RPC and the plugin
 * daemon's projection handler are the substituted boundaries.
 */
function setupReceiver() {
  const app = fastify();
  const restore = installAxiosFastifyAdapter({ app, origin: home });
  const installation = installationKeyPairFixture(new Uint8Array(32).fill(43));
  const credentials = { token: jwt(owner), encryption: null };
  const { projection } = createCounterWidgetFixture();
  const projectionReads: Array<Readonly<{ machineId: string; localActionContext?: RpcLocalActionContext }>> = [];
  // A fall-through to Home Machine RPC would use the installed Account's sign-in.
  const networkRpc = vi.spyOn(machineRpc, 'callMachineRpc').mockRejectedValue(new RpcError('unexpected Home RPC', 'unexpected_rpc'));
  const exactRpc = vi.spyOn(machineRpc, 'callExactMachineRpc').mockRejectedValue(new RpcError('unexpected Home RPC', 'unexpected_rpc'));
  const createExecutor = (requester?: RequesterAccountActionContext) => createCliActionExecutor({
    credentials: requester?.credentials ?? credentials, token: requester?.credentials.token ?? credentials.token,
    mode: 'plain', ctx: null, sessionId: requester ? requesterSessionId : 'cli-global',
    ...(requester ? {
      getCurrentSessionMetadata: () => ({ machineId, path: '/requester-workspace' }),
      admittedAccountEncryptionMode: requester.accountEncryptionCurrentness.mode,
      savedSecretOperationContext: requester.savedSecretOperationContext,
    } : {}),
    serverId: homeId, serverIdentityId: homeId, serverHttpBaseUrl: home,
    externalActionMachineInstallationId: installationId, externalActionMachineRequestPrivateKey: installation.secretKey,
    machineActionDirectTargetTransport: {
      machineId,
      invoke: async (method, request, options) => {
        if (method !== RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) throw new Error(`unexpected local ${method}`);
        projectionReads.push({ machineId: (request as { machineId: string }).machineId,
          ...(options?.localActionContext ? { localActionContext: options.localActionContext } : {}) });
        return { protocolVersion: 1, projection };
      },
    },
  });
  return { app, restore, installation, credentials, executor: createExecutor(), createExecutor, projectionReads, networkRpc, exactRpc };
}

async function callCatalog(receiver: ReturnType<typeof setupReceiver>, input: Readonly<{
  requester: string; requestId: string; role?: 'use' | 'manage'; verified?: boolean; surfaceAccountId?: string;
  agentSession?: true;
  actionId?: 'widgets.catalog.list' | 'home.hub.layout.get' | 'home.hub.layout.update'; input?: Record<string, unknown>;
}>) {
  const actionId = input.actionId ?? 'widgets.catalog.list';
  const target = { kind: 'machine' as const, machineId };
  const surface = { serverId: homeId, accountId: input.surfaceAccountId ?? input.requester, owner: { kind: 'home' as const } };
  const credentialId = '00000000-0000-4000-8000-0000000000' + (input.requester === owner ? '01' : '02');
  const envelope = ExternalActionRequestEnvelopeSchema.parse({ v: 1, requestId: input.requestId, target, input: input.input ?? { surface } });
  const token = { accountId: input.requester, principalId: `principal-${input.requester}`, credentialId, grant: API_TOKEN_FULL_GRANT_V1 };
  const sessionActionOrigin = input.agentSession ? SessionActionRpcOriginV1Schema.parse(resolveSessionRoleRpcOrigin({
    actionCaller: { kind: 'session', sessionId: requesterSessionId, starterDepth: 1, turnDepth: 1 },
    sessionInputSource: { sourceSessionId: requesterSessionId, sourceTurnId: 'turn', sourceInputId: 'input' },
    actionRequestAttributionV1: deriveSessionInputActionRequestAttributionV1({ requestRef: 'input',
      persona: { serverId: homeId, sessionId: requesterSessionId }, messageRole: 'user', origin: null,
      inputAdmissionReceipt: { v: 1, issuer: 'authenticatedAccount', actorAccountId: input.requester, sessionRelationship: 'owner' } }) ?? undefined,
    callerPermissionMode: 'read-only',
    causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'read-only' },
    workspaceWrites: 'deny', actionRequestId: input.requestId,
  })) : undefined;
  const authentication = { kind: 'account' as const, tokenEpoch: 7 };
  const principal: ExternalActionPrincipal = sessionActionOrigin
    ? { accountId: input.requester, authority: 'account_automation', authentication, sessionActionOrigin }
    : { ...token, authority: 'account_automation' };
  const issuer = sessionActionOrigin
    ? { accountId: input.requester, authentication, sessionActionOrigin,
      sessionActionSource: { machineId: 'requester-machine', installationId: 'requester-installation' },
      admittedMachineRole: input.role ?? 'use' }
    : { ...token, admittedMachineRole: input.role ?? 'use' };
  const root = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: `catalog-root-${input.requestId}`, binding: {
    ...issuer, serverIdentityId: homeId, custodianAccountId: owner, accountEncryptionMode: 'plain',
    machineId, installationId, actionId,
    requestId: input.requestId, target, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
  } });
  const authorization = sessionActionOrigin ? sealExternalActionRequesterAccountContextV1({
    authorization: root,
    credentials: await encodeRequesterCredentials({ token: jwt(input.requester), encryption: null }), accountProofKeys: resolveAccountProofKeys({ token: jwt(input.requester), encryption: null }),
    purpose: { kind: 'external_action' },
    ...installationRecipientFixture(receiver.installation),
    randomBytes: tweetnacl.randomBytes,
  }) : root;
  const verifyExecutionAuthorization = async () => input.verified ?? true;
  const response = await executeExternalAction({
    receivingCustody: testAccountActionCustody,
    actionId, envelope, principal,
    currentServerHttpBaseUrl: home, currentMachineId: machineId, currentAccountId: owner,
    currentServerId: homeId, currentInstallationId: installationId,
    executionAuthorization: authorization, externalActionMachineRequestPrivateKey: receiver.installation.secretKey,
    machineAdmission: { machineId, installationId, actorAccountId: input.requester, custodianAccountId: owner,
      role: input.role ?? 'use', encryptionMode: 'plain' },
    verifyExecutionAuthorization,
    isInstallationCurrent: () => true,
    resolveTarget: createDaemonExternalActionTargetResolver({ credentials: receiver.credentials }),
    executor: receiver.executor,
    prepareRequesterAccountContext: sessionActionOrigin
      ? request => prepareRequesterAccountActionContext({
        ...request, purpose: { kind: 'external_action' }, machineId, installationId,
        installationPrivateKey: receiver.installation.secretKey, ownCredentials: receiver.credentials,
        serverId: homeId, serverIdentityId: homeId, serverHttpBaseUrl: home,
        isCurrent: verifyExecutionAuthorization, isCustodyCurrent: async () => true,
        createExecutor: receiver.createExecutor,
      })
      : () => { throw new Error('a PAT catalog read must not request full Account sign-in'); },
  });
  expect(response, JSON.stringify(response)).toMatchObject({ kind: 'response' });
  if (response.kind !== 'response' || !('execution' in response.response)) throw new Error(JSON.stringify(response));
  return response.response.execution;
}

describe('widgets.catalog.list over a personal access token (HTTP and SDK receiver)', () => {
  it('returns the Home catalog for the Machine owner, again on a second call', async () => {
    const receiver = setupReceiver();
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json(registerAccountHomeHttp(receiver.app, { accountId: owner, serverId: homeId })));
    registerPlainArtifactRoutes(receiver.app, owner);
    try {
      const readsPerCall: number[] = [];
      for (const requestId of ['catalog-first', 'catalog-second']) {
        const before = receiver.projectionReads.length;
        const execution = await callCatalog(receiver, { requester: owner, requestId, role: 'manage' });
        expect(execution, JSON.stringify(execution)).toMatchObject({ ok: true, result: {
          entries: expect.arrayContaining([expect.objectContaining({ definition: { kind: 'installed', surface: { pluginId: 'example.widgets', localId: 'counter' } } })]) } });
        readsPerCall.push(receiver.projectionReads.length - before);
      }
      // Each call reads the installed declaration from this Machine's local transport, the same way both times.
      expect(readsPerCall[0]).toBeGreaterThan(0);
      expect(readsPerCall[1]).toBe(readsPerCall[0]);
      expect(new Set(receiver.projectionReads.map(read => read.machineId))).toEqual(new Set([machineId]));
      expect(receiver.networkRpc).not.toHaveBeenCalled();
      expect(receiver.exactRpc).not.toHaveBeenCalled();
    } finally { receiver.restore(); await receiver.app.close(); }
  });

  it('refuses a member PAT before any read when this Machine holds no member Home custody', async () => {
    const receiver = setupReceiver();
    const member = 'machine-member';
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json(registerAccountHomeHttp(receiver.app, { accountId: member, serverId: homeId })));
    const homeReads: string[] = [];
    receiver.app.addHook('onRequest', async request => {
      homeReads.push(`${request.method} ${request.url} ${request.headers.authorization === `Bearer ${receiver.credentials.token}` ? 'installed-account-bearer' : ''}`);
    });
    registerPlainArtifactRoutes(receiver.app, member);
    try {
      const execution = await callCatalog(receiver, { requester: member, requestId: 'member-catalog' });
      // The installed Account's scope must never stand in for another person's Home.
      expect(execution, JSON.stringify(execution)).toMatchObject({ ok: false, errorCode: 'widget_scope_unavailable' });
      expect(homeReads.join('\n')).not.toMatch(/machine-owner|installed-account-bearer/);
      expect(receiver.projectionReads).toEqual([]);
      expect(receiver.networkRpc).not.toHaveBeenCalled();
      expect(receiver.exactRpc).not.toHaveBeenCalled();
    } finally { receiver.restore(); await receiver.app.close(); }
  });

  it('keeps refusing a PAT whose admission Home no longer verifies, and another person\'s Home', async () => {
    const receiver = setupReceiver();
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json(registerAccountHomeHttp(receiver.app, { accountId: owner, serverId: homeId })));
    registerPlainArtifactRoutes(receiver.app, owner);
    try {
      expect(await callCatalog(receiver, { requester: owner, requestId: 'revoked-catalog', verified: false }))
        .toMatchObject({ ok: false, errorCode: 'not_authenticated' });
      const foreign = await callCatalog(receiver, { requester: 'machine-member', surfaceAccountId: owner, requestId: 'foreign-catalog' });
      expect(foreign, JSON.stringify(foreign)).toMatchObject({ ok: false, errorCode: 'account_target_mismatch' });
      expect(receiver.projectionReads).toEqual([]);
    } finally { receiver.restore(); await receiver.app.close(); }
  });
});

describe('Home layout over a member personal access token (HTTP and SDK receiver)', () => {
  const member = 'machine-member';
  const inputs = {
    'home.hub.layout.get': {},
    'home.hub.layout.update': { intent: { kind: 'visibility', sectionId: 'reviews', hidden: true } },
  } as const;
  // A removal is classified for approval from the current layout, so it must be refused before that read too.
  const memberCases = [
    ['home.hub.layout.get', inputs['home.hub.layout.get']],
    ['home.hub.layout.update', inputs['home.hub.layout.update']],
    ['home.hub.layout.update', { intent: { kind: 'widget_remove', instanceId: 'default:builtin:usage_capacity' } }],
  ] as const;

  function recordHomeReads(receiver: ReturnType<typeof setupReceiver>) {
    const homeReads: string[] = [];
    receiver.app.addHook('onRequest', async request => {
      homeReads.push(`${request.method} ${request.url} ${request.headers.authorization === `Bearer ${receiver.credentials.token}` ? 'installed-account-bearer' : ''}`);
    });
    return homeReads;
  }

  it.each(memberCases)('%s %j refuses a member before reading the installed Account\'s Home', async (actionId, input) => {
    const receiver = setupReceiver();
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json(registerAccountHomeHttp(receiver.app, { accountId: owner, serverId: homeId })));
    const homeReads = recordHomeReads(receiver);
    registerPlainArtifactRoutes(receiver.app, owner);
    try {
      const execution = await callCatalog(receiver, { requester: member, requestId: `member-${actionId}`, actionId, input });
      expect(execution, JSON.stringify(execution)).toMatchObject({ ok: false, errorCode: 'account_target_mismatch' });
      expect(homeReads.join('\n')).not.toMatch(/\/artifacts|installed-account-bearer/);
    } finally { receiver.restore(); await receiver.app.close(); }
  });

  it('still reads the Machine owner\'s own Home layout', async () => {
    const receiver = setupReceiver();
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json(registerAccountHomeHttp(receiver.app, { accountId: owner, serverId: homeId })));
    registerPlainArtifactRoutes(receiver.app, owner);
    try {
      const execution = await callCatalog(receiver, { requester: owner, requestId: 'owner-home-layout', role: 'manage',
        actionId: 'home.hub.layout.get', input: inputs['home.hub.layout.get'] });
      expect(execution, JSON.stringify(execution)).toMatchObject({ ok: true, result: { layout: { v: 1 } } });
    } finally { receiver.restore(); await receiver.app.close(); }
  });
});

describe('widgets.catalog.list from an admitted agent Session', () => {
  it('offers the requester’s saved Check on their Home and refuses the installed Account’s Home before catalog reads', async () => {
    const channel = await createRequesterCurrentnessSocketHarness();
    const receiver = setupReceiver();
    const requester = 'agent-requester';
    try {
      const requesterBearer = `Bearer ${jwt(requester)}`;
      const installedBearer = `Bearer ${receiver.credentials.token}`;
      const installedAccountReads: string[] = [];
      const catalogReads: string[] = [];
      receiver.app.addHook('onRequest', async request => {
        const url = new URL(request.url, home);
        const bearer = request.headers.authorization;
        if (bearer === installedBearer) installedAccountReads.push(request.url);
        // The Agent approval owner can read only the caller’s own Session consents before the target is admitted.
        const callerConsentRead = bearer === requesterBearer && url.pathname === '/v1/artifacts'
          && url.searchParams.get('approvalSessionIds') === JSON.stringify([requesterSessionId])
          && url.searchParams.get('kinds') === JSON.stringify([SESSION_APPROVAL_CONSENTS_ARTIFACT_KIND_V1]);
        const catalogDemand = /^\/v1\/(?:artifacts|machines)(?:\/|$)/u.test(url.pathname)
          || url.pathname === '/v3/automations/query';
        if (catalogDemand && !callerConsentRead) catalogReads.push(url.pathname);
      });
      const features = registerAccountHomeHttp(receiver.app, { accountId: requester, serverId: homeId });
      vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json(features));
      registerPlainArtifactRoutes(receiver.app, requester);
      receiver.app.get('/v2/changes', async () => ({ changes: [], nextCursor: 0 }));
      const savedCheck = AutomationDefinitionDetailsResponseSchema.parse({ automations: [{
        id: 'requester-check', name: 'Requester website', description: null, enabled: true,
        targetType: null, existingSessionId: null, templateVersion: 1, lastRunAt: null, createdAt: 1, updatedAt: 1,
        assignments: [], managedTarget: null, observationOnly: { kind: 'observationOnly', templateVersion: 1 },
        triggers: [{
          id: '33333333-3333-4333-8333-333333333333', revision: 1, enabled: true, createdAt: 1, updatedAt: 1,
          kind: 'pluginEvent', eventRef: HOME_MONITOR_EVENT_REFS_V1.monitor,
          sourceSelectorId: '22222222-2222-4222-8222-222222222222', sourceContractVersion: 1,
          observation: { kind: 'checkpointedPull', watcher: null }, sourceStatus: null, sourceCatalogStatus: null,
          triggerDefinitionEnvelope: JSON.stringify(HomeMonitorStoredAutomationDefinitionV1Schema.parse({ v: 1,
            definition: { kind: 'http', target: { endpoint: 'https://requester.example/health', expectStatus: 200 },
              intervalSeconds: 300, timeoutMs: 1000, consecutiveFailuresBeforeAlerting: 1 } })),
        }],
      }], nextCursor: null });
      receiver.app.post('/v3/automations/query', async request => {
        AutomationDefinitionDetailsRequestSchema.parse(request.body);
        return request.headers.authorization === requesterBearer ? savedCheck : { automations: [], nextCursor: null };
      });

      const foreign = await callCatalog(receiver, { requester, surfaceAccountId: owner, requestId: 'agent-foreign', agentSession: true });
      expect(foreign).toMatchObject({ ok: false, errorCode: 'account_target_mismatch' });
      expect(receiver.projectionReads).toEqual([]);
      expect(catalogReads).toEqual([]);

      const own = await callCatalog(receiver, { requester, surfaceAccountId: requester, requestId: 'agent-own', agentSession: true });
      expect(own).toMatchObject({ ok: true, result: {
        surface: { serverId: homeId, accountId: requester, owner: { kind: 'home' } },
        entries: expect.arrayContaining([
          expect.objectContaining({ definition: { kind: 'installed', surface: { pluginId: 'example.widgets', localId: 'counter' } } }),
          expect.objectContaining({ definition: { kind: 'builtin', id: 'deployment_status' } }),
        ]),
      } });
      expect(installedAccountReads).toEqual([]);
      expect(receiver.networkRpc).not.toHaveBeenCalled();
      expect(receiver.exactRpc).not.toHaveBeenCalled();
    } finally { receiver.restore(); await receiver.app.close(); await channel.close(); }
  });
});
