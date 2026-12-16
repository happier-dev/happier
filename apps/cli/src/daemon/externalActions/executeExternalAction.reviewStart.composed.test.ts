import { randomBytes } from 'node:crypto';
import axios from 'axios';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { MACHINE_PLAIN_DATA_KEY_MARKER, projectSessionAccessCapabilitiesV1 } from '@happier-dev/protocol';
import { createActionExecutor, computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions';
import { sealExternalActionRequesterAccountContextV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { emptyPromptLibraryRecordV1 } from '@happier-dev/protocol/prompts/library/promptLibraryCatalogV1';
import { PromptLibraryCatalogKeyV1Schema } from '@happier-dev/protocol/prompts/library/promptLibraryRowsV1';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { WorkflowRunStartRequestV1Schema, WorkflowRunStartResultV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { readCarrierMutation } from '@/api/artifacts/accountArtifactStore.testkit';
import { verifyExternalActionExecutionAuthorizationCurrent } from '@/api/externalActionExecutionAuthorization';
import { readOrCreateInstallationIdentity } from '@/daemon/identity/store';
import { withConfiguredDaemonTestHome } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import { resetServerFeaturesClientForTests } from '@/features/serverFeaturesClient';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { resolveExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import { createCliActionExecutorFromCredentials } from '@/session/actions/createCliActionExecutorFromCredentials';
import { createSnapshotActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { projectAccountRowsReadHttpResponse } from '@/workspaces/projectAccountRows.testkit';
import { prepareInstalledRequesterAccountActionContext } from '../sessionEncryption/requesterAccountActionProjection';
import { createDaemonExternalActionTargetResolver } from './daemonExternalActionTargetResolver';
import { executeExternalAction } from './executeExternalAction';

const requesterId = 'review-requester';
const machineId = 'review-machine';
const homeId = 'srv_review';
const actionId = 'review.start';
const sessionId = 'c123456789012345678901234';
const otherSessionId = 'c223456789012345678901234';
const target = { kind: 'machine' as const, machineId };
const tokenFor = (accountId: string, authority: 'present_user' | 'account_automation' = 'present_user') =>
  `fixture.${Buffer.from(JSON.stringify({ sub: accountId, tokenEpoch: 7,
    provenance: { v: 1, kind: 'account', authority } })).toString('base64url')}.signature`;

type ReviewRequest = Readonly<{
  /** Another Account installed this Machine. */
  installedAccountId?: string;
  /** An agent Session, not the person, asks for the Review. */
  agentSession?: boolean;
  /** An ordinary Account request names a different person's Session in its private box. */
  unsignedForeignCaller?: boolean;
  /** The Session's own facts as this requester's Home reports them. */
  session?: 'readable' | 'another person' | 'another Machine';
  /** The sender writes its own admitted Session into the authorization it sends. */
  forgedAdmission?: boolean;
  /** Runs inside the admitted request, with the context the real ingress produced. */
  afterStart?: (execute: ReturnType<typeof createCliActionExecutorFromCredentials>['execute'],
    context: ActionExecutorContext) => Promise<void>;
}>;

const reviewInput = (reviewedSessionId: string) => ({
  sessionId: reviewedSessionId, cwd: '/repo', scope: 'repository', instructions: 'Review this.',
  reviewers: [{ kind: 'model', launch: {
    agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.opencode', localId: 'opencode' } },
    executionTarget: { serverId: homeId, machineId }, directory: { kind: 'path', path: '/repo' },
  } }],
});

/** Sends one Review through the daemon's real ingress and the requester's real executor. */
async function startReview(request: ReviewRequest = {}) {
  const channel = await createRequesterCurrentnessSocketHarness();
  const homeUrl = channel.serverUrl;
  // The asking Session's own runner, reached through Home, reports what its agent runs with.
  channel.server.on('connection', socket => socket.on(SOCKET_RPC_EVENTS.CALL, (call: { method: string }, answer: (reply: unknown) => void) =>
    answer(call.method === `${sessionId}:${SESSION_RPC_METHODS.SESSION_AGENT_START_SELECTION_READ_V1}`
      ? { ok: true, result: { sessionId, turnId: 'asking-turn', selection: { status: 'applied',
        backendTarget: { kind: 'backend', backendId: 'claude', sourceKind: 'built_in' }, modelId: null, connectedServices: null } } }
      : { ok: false, errorCode: 'method_not_found', error: 'method_not_found' })));
  try { return await withConfiguredDaemonTestHome({ prefix: 'happier-admitted-review-', machineId,
    env: { HAPPIER_SERVER_URL: homeUrl } }, async () => {
    resetServerFeaturesClientForTests();
    const installation = await readOrCreateInstallationIdentity();
    const installationKey = Buffer.from(installation.publicKey, 'base64url');
    const installationPrivateKey = Buffer.from(installation.privateKey, 'base64url');
    const custodianAccountId = request.installedAccountId ?? requesterId;
    const token = tokenFor(requesterId);
    const { sessionId: reviewedSessionId, ...review } = reviewInput(sessionId);
    const envelope = { v: 1 as const, requestId: 'review-request', target,
      input: request.unsignedForeignCaller ? { ...review, target: { kind: 'detached' as const } }
        : { ...review, sessionId: reviewedSessionId } };
    const sessionActionOrigin = { v: 1 as const, requestId: envelope.requestId, sourceTurnId: 'asking-turn',
      callerPermissionMode: 'default' as const,
      caller: { kind: 'session' as const, sessionId, starterDepth: 0, turnDepth: 0 } };
    const authorization = sealExternalActionRequesterAccountContextV1({ authorization: { v: 1, token: 'review-root', binding: {
      accountId: requesterId, custodianAccountId, authentication: { kind: 'account', tokenEpoch: 7 },
      accountEncryptionMode: 'plain', serverIdentityId: homeId, machineId, installationId: installation.installationId,
      actionId, requestId: envelope.requestId, target, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
      ...(request.agentSession ? { sessionActionOrigin,
        sessionActionSource: { machineId, installationId: installation.installationId } } : {}),
    } }, credentials: { token }, purpose: { kind: 'external_action' }, installationPublicKey: installationKey, randomBytes,
      ...(request.agentSession ? {} : {
        invocation: request.unsignedForeignCaller ? {
          caller: { kind: 'session' as const, sessionId: otherSessionId, starterDepth: 0, turnDepth: 0 },
          surface: 'agent' as const, authority: 'account_automation' as const, callerPermissionMode: 'default' as const,
          defaultSessionId: otherSessionId,
        } : { caller: { kind: 'host' as const }, surface: 'ui' as const, authority: 'present_user' as const } }) });

    const artifacts = new Map<string, Record<string, unknown> & { bodyVersion: number }>();
    const sessionRow = (id: string) => ({ id, machineId: request.session === 'another Machine' ? 'another-machine' : machineId,
      seq: 0, createdAt: 1, updatedAt: 1, active: false, activeAt: 1, encryptionMode: 'plain',
      metadata: JSON.stringify({ machineId: request.session === 'another Machine' ? 'another-machine' : machineId,
        flavor: 'claude', path: '/repo' }), metadataVersion: 1, metadataLayoutVersion: 0, agentState: null, agentStateVersion: 0,
      dataEncryptionKey: null, latestTurnStatus: 'completed', pendingCount: 0, pendingPermissionRequestCount: 0,
      pendingUserActionRequestCount: 0, effectiveAccess: { v: 1, level: 'owner', sources: [{ kind: 'owner' }],
        capabilities: projectSessionAccessCapabilitiesV1({ owner: true, grants: [] }) } });
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({ features: {},
      capabilities: { serverIdentity: { serverIdentityId: homeId } } }));
    const openedSessionReads: string[] = [];
    vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
      const path = new URL(String(url)).pathname;
      if (path === '/v1/account/profile') return { status: 200, data: { id: requesterId } };
      if (path === '/v2/account/settings') return { status: 200, data: { content: { t: 'plain', v: {
        actionsSettingsV1: { v: 1, actions: {}, approvalWaivedSurfaces: { [actionId]: ['ui', 'agent'] } } } }, version: 1 } };
      if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
      if (path === '/v1/account/encryption/currentness') return { status: 200, data: { mode: 'plain', version: 1,
        signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
      if (path.startsWith('/v2/sessions/')) {
        const requestedSessionId = path.split('/')[3]!;
        if (request.unsignedForeignCaller && requestedSessionId === otherSessionId) {
          expect(config?.headers?.Authorization).toBe(`Bearer ${token}`);
          return { status: 404, data: { error: 'Not Found' } };
        }
        if (request.session === 'another person') return { status: 403, data: { error: 'Forbidden' } };
        openedSessionReads.push(requestedSessionId);
        return { status: 200, data: { session: sessionRow(requestedSessionId) } };
      }
      if (path === `/v1/machines/${machineId}`) return { status: 200, data: { machine: { id: machineId,
        installationId: installation.installationId, installationPublicKey: installationKey.toString('base64'),
        dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER, storageMode: 'plain' } } };
      // This Account saved no Roles and no approval consents.
      if (path === '/v1/account/entity-rows/prompt-library') return { status: 200, data: { status: 'listed',
        rows: PromptLibraryCatalogKeyV1Schema.options.map(key => ({ key, revision: 1,
          content: { t: 'plain', v: emptyPromptLibraryRecordV1(key) } })) } };
      if (path === '/v1/artifacts') return { status: 200, data: { items: [], hasUnclassified: false,
        coverage: { status: 'complete', unclassifiedCount: 0 } } };
      const artifact = artifacts.get(path.split('/')[3] ?? '');
      return path.startsWith('/v1/artifacts/') && artifact ? { status: 200, data: artifact } : { status: 404, data: {} };
    });
    vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
      const path = new URL(String(url)).pathname;
      if (path === `/v1/actions/${actionId}/execution-authorization/verify`) return { status: 200, data: { ok: true } };
      if (path.startsWith('/v1/account/project-rows/')) return projectAccountRowsReadHttpResponse([], path, body);
      if (!path.startsWith('/v1/artifacts')) return { status: 404, data: {} };
      const mutation = readCarrierMutation(body);
      const id = String(mutation.id ?? path.split('/')[3]);
      const previous = artifacts.get(id);
      const version = (previous?.bodyVersion ?? 0) + 1;
      const row = { ...previous, ...mutation, id, ownerAccountId: requesterId, access: 'owner', encryptionMode: 'plain',
        publicAudience: 'none', seq: version, createdAt: 1, updatedAt: version, headerVersion: version, bodyVersion: version };
      artifacts.set(id, row);
      return { status: 200, data: { ...row, success: true } };
    });

    const launched: string[] = [];
    const result = await executeExternalAction({ actionId, envelope,
      executionAuthorization: request.forgedAdmission ? { ...authorization, requesterHttpProjection: {
        accountId: requesterId, serverId: homeId, serverIdentityId: homeId, admittedSessionId: sessionId } } : authorization,
      principal: { accountId: requesterId, authority: request.agentSession ? 'account_automation' : 'present_user',
        authentication: { kind: 'account', tokenEpoch: 7 }, ...(request.agentSession ? { sessionActionOrigin } : {}) },
      currentMachineId: machineId, currentServerId: homeId, currentServerHttpBaseUrl: homeUrl,
      currentAccountId: custodianAccountId, currentInstallationId: installation.installationId,
      externalActionMachineRequestPrivateKey: installationPrivateKey,
      verifyExecutionAuthorization: current => verifyExternalActionExecutionAuthorizationCurrent({ ...current,
        privateKey: installationPrivateKey, installationId: installation.installationId, serverHttpBaseUrl: homeUrl }),
      resolveTarget: createDaemonExternalActionTargetResolver({ credentials: { token, encryption: null } }),
      executor: createActionExecutor(createUnavailableActionTransportDeps()),
      prepareRequesterAccountContext: preparation => prepareInstalledRequesterAccountActionContext({ ...preparation,
        purpose: { kind: 'external_action' }, machineId, serverId: homeId, serverHttpBaseUrl: homeUrl,
        resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: homeId, machineId }),
        createExecutor: admitted => {
          const executor = createCliActionExecutorFromCredentials({ credentials: admitted.credentials,
            serverId: homeId, serverApiUrl: homeUrl, serverIdentityId: homeId, machineId,
            externalActionMachineRequestPrivateKey: installationPrivateKey,
            externalActionMachineInstallationId: installation.installationId,
            savedSecretOperationContext: admitted.savedSecretOperationContext,
            actionsSettingsProvider: createSnapshotActionSettingsProvider(
              () => admitted.savedSecretOperationContext.readSnapshot()!, admitted.savedSecretOperationContext),
            pluginActionExecutionOwner: 'current_process',
            // This Review asks nothing of the Machine's RPC handlers before its Workflow starts.
            machineActionDirectTargetTransport: { machineId,
              invoke: async method => { throw new Error(`Unexpected Machine request ${method}`); } },
            // The daemon's Workflow coordinator is the process boundary this Review hands off to.
            workflowAction: async invocation => {
              if (invocation.actionId !== 'workflow.run.start') return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action' };
              const runId = WorkflowRunStartRequestV1Schema.parse(invocation.input).runId!;
              launched.push(runId);
              return WorkflowRunStartResultV1Schema.parse({ admission: 'created', run: {
                id: runId, sourceArtifactId: null, ownerAccountId: requesterId, visibleTeamId: null,
                origin: { kind: 'direct', originSessionId: sessionId }, state: 'running', revision: 1, machineId,
                workflowCustodyState: 'pending', originDeliveryAckRevision: null, attentionSeenFailureAt: null,
                failureUnseen: false, invocationAttentionRequired: false, attentionRequired: false, finishedAt: null,
                availability: { pause: true, resumeBoundary: false, restoreWorkspace: false, cancel: true,
                  inspectExecution: true, disabledReasons: [] },
                createdAt: '2026-12-15T00:00:00.000Z', updatedAt: '2026-12-15T00:00:00.000Z' } });
            } });
          return { ...executor, execute: async (id, input, context) => {
            const started = await executor.execute(id, input, context);
            if (context) await request.afterStart?.(executor.execute, context);
            return started;
          } };
        } }) });
    return { execution: result.kind === 'response' && result.response.v === 1 ? result.response.execution : result,
      launched, artifacts, openedSessionReads };
  }); } finally { await channel.close(); }
}

beforeAll(async () => {
  // The daemon applies its plugin registry before it receives Actions. These Reviews use no plugin of it.
  const registry = await resolveExecutablePluginRuntimeRegistry({
    contributes: createResolvedContributionRegistry({}), pluginIds: [] });
  expect((await pluginReloadController.adoptPreparedRuntimeRegistry({ registry, changedPluginIds: [],
    isDevelopmentCandidateCurrent: () => true, runningSessionDisposition: 'retainRunningSessions' })).ok).toBe(true);
});
afterAll(async () => { await pluginReloadController.shutdown(); });
afterEach(() => { vi.restoreAllMocks(); resetServerFeaturesClientForTests(); });

describe('a Review with a model reviewer sent to the Machine that holds its Session', () => {
  it.each([
    ['the person who installed the Machine', {}],
    ['a person who did not install the Machine', { installedAccountId: 'machine-custodian' }],
    ['an agent Session', { agentSession: true }],
  ] as const)('starts for %s', async (_requester, request) => {
    const review = await startReview(request);
    expect(review.execution, JSON.stringify(review.execution)).toMatchObject({ ok: true });
    expect(review.launched).toHaveLength(1);
  });

  it.each([
    ['another person’s Session', { session: 'another person' }],
    ['a Session on another Machine', { session: 'another Machine' }],
  ] as const)('refuses %s before saving or starting anything', async (_case, request) => {
    const review = await startReview(request);
    expect(review.execution).toMatchObject({ ok: false });
    expect(review.launched).toEqual([]);
    expect(review.artifacts.size).toBe(0);
  });

  it('refuses a detached Review when an unsigned requester box names another person’s Session caller', async () => {
    const review = await startReview({ unsignedForeignCaller: true });

    expect(review.execution).toMatchObject({ ok: false, errorCode: 'approval_context_unavailable' });
    expect(review.openedSessionReads).not.toContain(otherSessionId);
    expect(review.launched).toEqual([]);
    expect(review.artifacts.size).toBe(0);
  });

  it('refuses a second Session under the same admitted request', async () => {
    let second: unknown;
    const review = await startReview({ afterStart: async (execute, context) => {
      second = await execute(actionId, reviewInput(otherSessionId), { ...context, actionRequestId: 'second-review',
        defaultSessionId: otherSessionId, externalActionTarget: { kind: 'session', sessionId: otherSessionId } });
    } });
    expect(review.execution, JSON.stringify(review.execution)).toMatchObject({ ok: true });
    expect(second, JSON.stringify(second)).toMatchObject({ ok: false, errorCode: 'credential_scope_denied',
      failureCause: { errorCode: 'issuer_target' } });
    expect(review.launched).toHaveLength(1);
  });

  it('takes no admitted Session from the request itself', async () => {
    const review = await startReview({ forgedAdmission: true });
    // The authorization schema is strict, so a sender-written admission fails its parse at ingress.
    expect(review.execution).toMatchObject({ kind: 'invalid_request', errorCode: 'invalid_envelope',
      failureCause: { nativeErrorReason: 'authorization_schema' } });
    expect(review.launched).toEqual([]);
    expect(review.artifacts.size).toBe(0);
  });
});
