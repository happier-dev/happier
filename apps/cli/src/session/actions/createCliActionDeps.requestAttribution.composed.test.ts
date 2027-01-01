import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import axios from 'axios';
import { projectRequesterAccountActionAuthorization } from '@/daemon/sessionEncryption/requesterSessionCredentials';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import type { AgentSessionRuntime, AgentSessionRuntimeContext, AgentSessionRuntimeEvent } from '@happier-dev/plugin-sdk/agents/runtime';
import { createNativeAgentSessionOperations } from '@/agent/runtime/registry/engineRegistry/nativeAgentSession';
import * as machineRpc from '@/session/transport/rpc/machineRpc';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import * as daemonControl from '@/daemon/controlHttp';
import { createCliBrowserRuntimeActionExecutor } from '@/daemon/browser/actions/controlTransport';
import {
  ApprovalRequestV2Schema, SessionInputRequestV1Schema, ActionsSettingsV1Schema, FeaturesResponseSchema,
  buildTrustedHostSessionInputAdmissionV1, settleSessionInputRequestV1, withSessionInputAuthorityV1,
  accountSettingsParse, type ActionExecutorDeps, type ApprovalRequest, type SessionInputAdmissionReceiptV1,
} from '@happier-dev/protocol';
import { buildCommittedLaunchMetadata } from '@/agent/runtime/createSessionMetadata';
import { pickDefinedSpawnSessionOptions, SpawnDaemonSessionRequestSchema } from '@/rpc/handlers/spawnSessionOptionsContract';
import { createSessionOwnerMetadataV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { createProfileOperations } from '@happier-dev/protocol/profiles/profileOperations';
import { ProfileRecordV1Schema } from '@happier-dev/protocol/profiles/profileRecordV1';
import { createProfileActionExecuteV1 } from '@happier-dev/protocol/profiles/profileActionsV1';
import { SESSION_PRESET_BODY_VERSION } from '@happier-dev/protocol/profiles/v2/schema';
import { deriveSessionInputActionRequestAttributionV1, materializeActionRequestAttributionV1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import { decideApprovalRequestTransition } from '@happier-dev/protocol/approvals/approvalRequestTransition';
import { createMcpServerActionExecuteV1 } from '@happier-dev/protocol/mcp/servers/serverActionsV1';
import { createAccountEncryptionCurrentnessFixture, createMutableApiSessionClientFixture, createSessionReadBatchResponseFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { encryptSessionPayload, openSessionStoredContent, sealSessionStoredContent } from '@/session/transport/encryption/sessionEncryptionContext';
import { createCliActionDeps } from './createCliActionDeps';
import { UserMessageSchema, SessionMessageContentSchema, type UserMessage } from '@/api/types';
import { createPermissionModeQueueState } from '@/agent/runtime/createPermissionModeQueueState';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { createEmptyActionAutomationPort } from '@/testkit/actionTransportDeps';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { resolveCliAgentStartContextV1 } from './resolveCliAgentStartContextV1';
import { isAuthoritativeHumanSessionFollowMessageV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowUpdateEnvelopeV1';
import { settleSessionMessageProvenanceV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { sendSessionMessage } from '@/session/services/sendSessionMessage';
import { buildSessionSpawnInitialInputAdmissionForLocalIdV1 } from '@/session/services/sessionInputAdmissionIdentity';
import { createDaemonApprovalExecutionOriginCurrentnessFromCredentials, createDaemonExternalActionTargetResolver } from '@/daemon/externalActions/daemonExternalActionTargetResolver';
import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { handleSessionNewMessageUpdate } from '@/api/session/sessionNewMessageUpdate';
import { bootstrapAccountSettingsContext } from '@/settings/accountSettings/bootstrapAccountSettingsContext';
import { resetActiveAccountSettingsSnapshotForTests } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { projectAgentRuntimeDaemonServiceTurnWitnessV1 } from '@/agent/runtime/session/process/agentRuntimeDaemonServiceTurnWitness';
import { createDaemonSessionAccountActionExecutor } from '@/daemon/agentRuntime/createDaemonSessionAccountActionExecutor';
import { createActionToolExecutorBridge } from '@/agent/tools/happierTools/createActionToolExecutorBridge';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { getActionSpec, projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import { DISCUSSION_ACTION_INPUT_SCHEMAS_V1 } from '@happier-dev/protocol/discussions/actions';
import { SessionActionRpcOriginV1Schema } from '@happier-dev/protocol/socketRpc';
import { resolveSessionRoleRpcOrigin } from './sessionRoleRpcOrigin';
import { buildActionExecutorContextForRpc } from '@/rpc/handlers/_actionDispatchAdapter';
import { executeExternalAction } from '@/daemon/externalActions/executeExternalAction';
import { ExternalActionRequesterInvocationV1Schema, projectExternalActionRequesterInvocationV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { sealExternalActionRequestV2, openExternalActionResponseV2 } from '@happier-dev/protocol/actions/externalActionEncryption';
import { AUTOMATION_ACTION_INDEX_HTTP_PATH_V1, ActionAutomationIndexV1Schema } from '@happier-dev/protocol/automations/automationActionTriggerV1';
import tweetnacl from 'tweetnacl';
import { testAccountActionCustody } from '@/rpc/handlers/externalAction.testkit';

const accountId = 'cli-sender';
const serverId = 'srv_request_attribution';
const sessionId = 'cmv3requestattributionaaa';
const machineId = 'shared-machine';
const localId = 'cli-original-input';
const token = `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
const secret = new Uint8Array(32).fill(31);
const persona = { serverId, sessionId };
const mcpEffect = { actionId: 'mcp.servers.test',
  input: { t: 'byId', serverId: 'mcp-server', machineId, directory: '/workspace' },
  output: { ok: true, toolCount: 1, durationMs: 1 } } as const;
const storageItem = { ref: { itemId: 'own-file', path: '/workspace/own-file',
  identity: { dev: '1', ino: '2', kind: 'file' }, collectedAt: 1,
  collectedBy: { accountId, kind: 'person' } }, expect: 'reviewed-file' } as const;
const processTarget = { ref: 'owned-process', expect: { level: 'proven' } } as const;
const machineEffects = [
  { actionId: 'machines.storage.trash.move', input: { machineId, items: [{ ...storageItem, claimedVerdict: 'safe' }] },
    output: { batchId: 'approved-batch', mode: 'trash', outcomes: [{ itemId: 'own-file', status: 'moved' }], inTrashBytes: 64, freedBytes: 0 } },
  { actionId: 'machines.storage.deleteNow', input: { machineId, items: [storageItem] },
    output: { batchId: 'approved-batch', mode: 'delete', outcomes: [{ itemId: 'own-file', status: 'deleted' }], inTrashBytes: 0, freedBytes: 64 } },
  { actionId: 'machines.processes.stop', input: { machineId, targets: [processTarget] },
    output: { status: 'ended', outcomes: [{ ref: 'owned-process', outcome: 'ended', freedBytes: 64 }] } },
  { actionId: 'machines.processes.kill', input: { machineId, targets: [processTarget], tree: false },
    output: { status: 'ended', outcomes: [{ ref: 'owned-process', outcome: 'ended', freedBytes: 64 }] } },
  { actionId: 'machines.guard.sessionCeiling.set', input: { machineId, sessionId, bytes: 1073741824 },
    output: { status: 'applied', appliesAt: 'next_start' } },
] as const;
const accountAuthorization = {
  v: 1 as const, token: 'home-issued-input-authorization', binding: {
    accountId, authentication: { kind: 'account' as const, tokenEpoch: 0 },
    custodianAccountId: 'machine-owner', machineId, installationId: 'installed-machine',
    serverIdentityId: 'srv_request_attribution', actionId: 'session.message.send', requestId: 'input-action',
    requestEnvelopeDigest: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
    target: { kind: 'session' as const, sessionId }, accountEncryptionMode: 'e2ee' as const,
  },
};

afterEach(() => { resetActiveAccountSettingsSnapshotForTests(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function installHomeBoundary(mode: 'e2ee' | 'plain', plainSettings?: Record<string, unknown>) {
  const credentials = mode === 'plain' ? { token, encryption: null }
    : { token, encryption: { type: 'legacy' as const, secret } };
  const metadata = { machineId, permissionMode: 'default', permissionModeUpdatedAt: 1 };
  let rawSession = createSessionRecordFixture({ id: sessionId, active: true, encryptionMode: mode,
    machineId, metadata: mode === 'plain' ? JSON.stringify(metadata)
      : encryptSessionPayload({ ctx: { encryptionKey: secret, encryptionVariant: 'legacy' }, payload: metadata }),
    dataEncryptionKey: null });
  const reads: string[] = [];
  vi.spyOn(axios, 'get').mockImplementation(async url => {
    reads.push(new URL(String(url)).pathname);
    if (String(url).endsWith('/v1/account/encryption/currentness')) return { status: 200,
      data: createAccountEncryptionCurrentnessFixture({ mode }) };
    if (String(url).endsWith('/v1/account/profile')) return { status: 200, data: { id: accountId } };
    if (String(url).endsWith('/v2/account/settings')) return { status: 200, data: plainSettings
      ? { content: { t: 'plain', v: plainSettings }, version: 1 } : { content: null, version: 0 } };
    if (String(url).endsWith(`/v2/sessions/${sessionId}/messages/reply-capability`)) {
      return { status: 200, data: { v: 1, protocolVersions: [1] } };
    }
    if (String(url).includes(`/v2/sessions/${sessionId}`)) return { status: 200, data: { session: rawSession } };
    throw new Error(`Unexpected Home read: ${url}`);
  });
  const accepted: ReturnType<typeof UserMessageSchema.parse>[] = [];
  const acceptedLocalIds: string[] = [];
  const acceptedIssuers: Array<SessionInputAdmissionReceiptV1['issuer']> = [];
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async url => String(url).endsWith('/v1/account/profile')
    ? Response.json({ id: accountId }) : Response.json(FeaturesResponseSchema.parse({
    features: {}, capabilities: { serverIdentity: { serverIdentityId: 'srv_request_attribution' },
      encryption: { storagePolicy: 'optional', allowAccountOptOut: true, defaultAccountMode: 'plain' } },
  }))));
  const accept = (content: Parameters<typeof openSessionStoredContent>[0]['content'], admittedLocalId: string,
    issuer: SessionInputAdmissionReceiptV1['issuer'] = 'authenticatedMachine') => {
    acceptedLocalIds.push(admittedLocalId);
    acceptedIssuers.push(issuer);
    accepted.push(UserMessageSchema.parse(mode === 'plain'
      ? openSessionStoredContent({ mode: 'plain', ctx: null, content })
      : openSessionStoredContent({ mode: 'e2ee', ctx: { encryptionKey: secret, encryptionVariant: 'legacy' }, content })));
  };
  vi.spyOn(axios, 'post').mockImplementation(async (url, body: unknown) => {
    if (String(url).endsWith('/lookup-by-tags')) return { status: 200, data: { sessions: [] } };
    if (!body || typeof body !== 'object') throw new Error('Expected Pending HTTP body');
    const pendingLocalId: unknown = Reflect.get(body, 'localId');
    if (typeof pendingLocalId !== 'string') throw new Error('Missing Pending local id');
    accept(SessionMessageContentSchema.parse(Reflect.get(body, 'content')
      ?? { t: 'encrypted', c: Reflect.get(body, 'ciphertext') }), pendingLocalId, 'authenticatedAccount');
    return { status: 200, data: { didWrite: true, terminal: false, suppressed: false } };
  });
  return { credentials, reads, accept, accepted, acceptedLocalIds, acceptedIssuers, spawned: (options: Parameters<typeof buildCommittedLaunchMetadata>[0]['options'] & { directory?: string }) => {
    const launched = buildCommittedLaunchMetadata({ options, directory: options.directory ?? '/workspace' });
    rawSession = { ...rawSession, active: true, metadata: mode === 'plain' ? JSON.stringify(launched)
      : encryptSessionPayload({ ctx: { encryptionKey: secret, encryptionVariant: 'legacy' }, payload: launched }) };
    return launched;
  } };
}

const preparedTarget = { ok: true, directory: '/workspace', directoryKind: 'path', directoryCreationRequired: false, checkout: null } as const;

function installBirthMachine() {
  // Session birth asks the Machine to preflight a path folder (49abd3d602d)
  // and to describe its Agents; only that authenticated network hop is replaced.
  const birthMachine = async (request: Readonly<{ machineId: string; method: string; request?: unknown }>) => {
    expect(request.machineId).toBe(machineId);
    if (request.method === RPC_METHODS.DAEMON_SESSION_CREATION_DIRECTORY_PREFLIGHT) {
      expect(request.request).toMatchObject({ directory: { kind: 'path', path: '/workspace' }, prepareAgentIsolationMember: true });
      return preparedTarget;
    }
    if (request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) return { protocolVersion: 1,
      projection: { v: 2, generation: 1, familiesById: {}, agentsById: { codex: { id: 'codex', title: 'Codex',
        capabilities: { sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } } } } } };
    // Agent readiness reads the installed, signed-in Codex detection.
    if (request.method === RPC_METHODS.CAPABILITIES_DETECT) return { protocolVersion: 1, results: { 'cli.codex': {
      ok: true, checkedAt: Date.now(), data: { installed: true, available: true, resolvedPath: '/agent/codex',
        version: null, latestVersion: null, update: { supported: false, command: null },
        signIn: { status: 'signedIn', loginSupport: 'login_terminal' },
        platform: { supported: true }, install: { available: false, mode: 'manual', sizeBytes: null, guideUrl: null }, dependencies: [] },
    } } };
    throw new Error(`Unexpected Machine RPC ${request.method}`);
  };
  vi.spyOn(machineRpc, 'callExactMachineRpc').mockImplementation(birthMachine as typeof machineRpc.callExactMachineRpc);
  vi.spyOn(machineRpc, 'callMachineRpc').mockImplementation(birthMachine as typeof machineRpc.callMachineRpc);
}

describe('CLI input requester through protected custody and danger approval', () => {
  it.each(['approve', 'reject', 'background'] as const)('uses the admitted requester of a hosted new-Session send when deciding a Task draft (%s)', async scenario => {
    const { credentials, accept, accepted, reads } = installHomeBoundary('e2ee');
    await bootstrapAccountSettingsContext({ credentials, mode: 'blocking', refresh: 'force' });
    const installation = tweetnacl.sign.keyPair();
    const writes: Array<{ content: Parameters<typeof accept>[0]; localId: string }> = [];
    const deps = createCliActionDeps({ credentials, token, sessionId, mode: 'e2ee', ctx: null, serverId, serverIdentityId: serverId,
      externalActionMachineRequestPrivateKey: installation.secretKey, externalActionMachineInstallationId: 'installed-machine',
      machineAdmissionTransport: async request => {
        writes.push(request);
        return { status: 'accepted', localId: request.localId };
      } });
    const actionCaller = { kind: 'plugin', pluginId: 'happier.triage', contributionLocalId: 'tasks/create-v1' } as const;
    const authorization = { ...accountAuthorization, binding: { ...accountAuthorization.binding,
      actionId: ACTION_INVOKE_ACTION_ID_V1, requestId: 'mounted-task-create', custodianAccountId: accountId,
      target: { kind: 'machine' as const, machineId } } };
    const externalActionExecutionAuthorization = await projectRequesterAccountActionAuthorization({
      authorization, serverIdentityId: serverId,
      bootstrap: { credentials, attribution: { accountId, serverId, machineId, installationId: 'installed-machine' },
        serverHttpBaseUrl: resolveServerHttpBaseUrl(), isCurrent: async () => true },
    });
    if (!externalActionExecutionAuthorization || !deps.sessionSendMessage) throw new Error('Missing admitted plugin sender');
    const delivered = await deps.sessionSendMessage({
      sessionId, localId: 'first-task-message', message: 'What would the old delivery price cost us?',
      idempotencyKey: 'task-first-input', requestedAction: { v: 1, kind: 'enqueue' }, actionCaller, callerSurface: 'plugin',
      context: { surface: 'plugin', authority: 'account_automation', serverId, serverIdentityId: serverId,
        runtimeAccountId: accountId, actionCaller, externalActionExecutionAuthorization,
        ...(scenario === 'background' ? {} : { mountedHostedUiEffect: true }) },
    });
    expect(delivered, JSON.stringify({ delivered, reads })).toMatchObject({ status: 'accepted' });
    expect(writes).toHaveLength(1);
    const { content, localId: requestRef } = writes[0]!;
    accept(content, requestRef);
    const request = SessionInputRequestV1Schema.parse(accepted[0]?.meta?.happierInputRequestV1);
    expect(request.producer).toBe('pluginSession');
    const inputAdmissionReceipt = { v: 1, issuer: 'authenticatedMachine' } as const;
    const inputAuthority = settleSessionInputRequestV1({ request, inputAdmissionReceipt, currentSessionPermissionCeiling: 'default' });
    expect(requestRef).toMatch(/^plugin-input-v1:/);
    const actionRequestAttributionV1 = deriveSessionInputActionRequestAttributionV1({
      requestRef, persona, messageRole: 'user', inputAdmissionReceipt, inputAuthority,
      origin: null,
    });

    expect(actionRequestAttributionV1?.requester).toEqual(scenario === 'background' ? null : { serverId, accountId });

    let stored: ApprovalRequest | null = null;
    let discussionId = 'original-discussion';
    const posted: string[] = [];
    const daemon = (artifactReader = accountId) => createActionExecutor({
      internalTaskAction: async () => ({ status: 'applied', scope: { serverId, accountId }, todo: {
        id: 'task', title: 'Delivery prices', createdBy: accountId, createdAt: 1, updatedAt: 2,
        done: true, state: 'completed', version: 5, discussion: { serverId, discussionId },
      } }),
      approvalsCreate: async ({ request: draft }) => { stored = ApprovalRequestV2Schema.parse(draft); return { artifactId: 'draft' }; },
      // The Home artifact reader is Account-scoped.
      approvalsGet: async () => artifactReader === accountId ? stored : null,
      approvalsUpdate: async ({ request: next, expectedStatus }) => {
        if (!stored) throw new Error('Missing approval');
        const result = decideApprovalRequestTransition(stored, next, { expectedStatus });
        if (!result.ok) return result;
        stored = ApprovalRequestV2Schema.parse(next);
        return { ok: true };
      },
      isApprovalExecutionOriginCurrent: async () => true,
      sessionSendMessage: async ({ localId }) => ({ status: 'accepted', localId }),
      discussionAction: async ({ actionId, input }) => {
        if (actionId === 'discussion.participants.list') return { discussionId, ownerAccountId: accountId, access: 'owner', grants: [], participants: [] };
        if (actionId !== 'discussion.post') throw new Error('Unexpected Discussion operation');
        const post = DISCUSSION_ACTION_INPUT_SCHEMAS_V1['discussion.post'].parse(input);
        posted.push(post.discussionId);
        return { v: 1, serverId, messageSeq: 1, message: { id: 'answer', discussionId: post.discussionId,
          localId: post.localId, seq: 1, authorAccountId: null, accountActor: null,
          producerV1: { v: 1, kind: 'agent', sessionId }, content: post.content, mentionedAccountIds: [], createdAt: 1,
          messageRef: { kind: 'discussion', discussion: { serverId, discussionId: post.discussionId }, messageId: 'answer' } } };
      },
    });
    expect(await daemon().execute('tasks.internal.transition', { taskId: 'task', expectedVersion: 4, state: 'completed',
      claim: { kind: 'result', report: 'Found the old delivery prices.' } }, {
      surface: 'agent', authority: 'account_automation', serverId, serverIdentityId: serverId, runtimeAccountId: accountId,
      defaultSessionId: sessionId, defaultSessionMachineId: machineId,
      actionCaller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 }, actionRequestId: 'finish-task',
      sessionInputSource: { sourceSessionId: sessionId, sourceInputId: requestRef, sourceTurnId: 'first-task-turn', via: 'action' },
      actionRequestAttributionV1,
      actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: { 'tasks.internal.transition': ['agent'], 'discussion.post': ['agent'] } }),
    })).toMatchObject({ ok: true, result: { status: 'applied' } });
    expect(stored).toMatchObject({ v: 2, status: 'open', actionId: 'discussion.post', discussionDraftReview: true,
      executionOriginV1: { accountId, caller: { kind: 'session', sessionId },
        ...(scenario === 'background' ? {} : { actionRequestAttributionV1 }) } });

    // Reopen the stored draft on a new executor after the Task has been relinked.
    discussionId = 'relinked-discussion';
    const decide = (runtimeAccountId: string, decision: 'approve' | 'reject') => daemon(runtimeAccountId).execute('approval.request.decide', {
      artifactId: 'draft', decision, ...(decision === 'approve' ? { narrowedInput: { reviewedAudience: 'reviewed-audience' } } : {}),
    }, { surface: 'ui', authority: 'present_user', serverId, serverIdentityId: serverId, runtimeAccountId });
    await expect(decide('colleague', 'approve')).resolves.toMatchObject({ ok: false });
    await expect(decide('colleague', 'reject')).resolves.toMatchObject({ ok: false });
    expect(stored).toMatchObject({ status: 'open' });
    if (scenario === 'background') {
      // Nobody asked in this turn, so the draft claims nobody: it is the Task owner's own.
      expect(stored).not.toHaveProperty('executionOriginV1.actionRequestAttributionV1');
    }
    const decision = scenario === 'reject' ? 'reject' : 'approve';
    const result = await decide(accountId, decision);
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
    expect(stored).toMatchObject({ status: decision === 'approve' ? 'executed' : 'rejected' });
    expect(posted).toEqual(decision === 'approve' ? ['original-discussion'] : []);
  });

  it.each(['plain', 'e2ee'] as const)('retains the requester when an approval result resumes the agent before Browser navigation (%s)', async mode => {
    const { credentials, accept, accepted, acceptedLocalIds, acceptedIssuers, reads } = installHomeBoundary(mode);
    vi.spyOn(axios, 'request').mockImplementation(async config => {
      const path = new URL(String(config.url)).pathname;
      if (config.method === 'GET' && path === AUTOMATION_ACTION_INDEX_HTTP_PATH_V1) {
        return { status: 200, data: ActionAutomationIndexV1Schema.parse({ v: 1, rows: [] }) };
      }
      throw new Error(`Unexpected Home request: ${config.method} ${path}`);
    });
    await bootstrapAccountSettingsContext({ credentials, mode: 'blocking', refresh: 'force' });
    const installation = tweetnacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(69));
    const cli = createCliActionDeps({ token, credentials, sessionId, mode: 'plain', ctx: null, serverId,
      serverIdentityId: serverId, externalActionMachineRequestPrivateKey: installation.secretKey,
      externalActionMachineInstallationId: 'installed-machine',
      machineAdmissionTransport: async request => {
        accept(request.content, request.localId);
        return { status: 'accepted', localId: request.localId };
      } });
    const requests = new Map<string, ApprovalRequest>();
    let postAllowed = false;
    let publications = 0;
    const navigated: unknown[] = [];
    // Authenticated daemon IPC is the Browser process boundary; Action admission remains real.
    vi.spyOn(daemonControl, 'daemonPost').mockImplementation(async (_path, body) => {
      navigated.push(body);
      return { result: { v: 1, commandId: 'continued-navigation', status: 'dispatched',
        adapterKind: 'chromiumSidecar', events: [] } };
    });
    const receiver = createActionExecutor({ actionAutomations: cli.actionAutomations, sessionSendMessage: cli.sessionSendMessage });
    const resolveTarget = createDaemonExternalActionTargetResolver({ credentials, serverApiUrl: resolveServerHttpBaseUrl() });
    const executor = createActionExecutor({ sessionSendMessage: async args => {
      // The UI projection is tested at its real Account transport. This closed
      // private wire and receiver preserve the same approved origin to Pending.
      const invocation = ExternalActionRequesterInvocationV1Schema.parse(JSON.parse(JSON.stringify({
        caller: { kind: 'host' }, surface: args.context.surface, authority: args.context.authority,
        actionRequestAttributionV1: args.context.actionRequestAttributionV1,
      })));
      const target = { kind: 'machine' as const, machineId };
      const input = args.authoredInput ?? { sessionId: args.sessionId, message: args.message };
      const authentication = { kind: 'account' as const, tokenEpoch: 0 };
      const binding = { serverIdentityId: serverId, accountId, authentication, actionId: 'session.message.send',
        requestId: `continuation-${args.localId}`, target };
      const material = { type: 'dataKey' as const, machineKey: secret };
      const envelope = mode === 'plain' ? { v: 1 as const, requestId: binding.requestId, target, input }
        : sealExternalActionRequestV2({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), binding, material, input, randomBytes: tweetnacl.randomBytes,
          projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1 });
      const result = await executeExternalAction({ receivingCustody: testAccountActionCustody, actionId: 'session.message.send', envelope,
        principal: { accountId, authority: 'account_automation', authentication }, localRootInvocation: invocation,
        currentMachineId: machineId, currentServerId: serverId, currentInstallationId: 'installed-machine',
        executionAuthorization: { v: 1, token: 'continuation-authorization', binding: {
          accountId, authentication, custodianAccountId: accountId, serverIdentityId: serverId,
          machineId, installationId: 'installed-machine', actionId: 'session.message.send', requestId: envelope.requestId,
          target, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope), accountEncryptionMode: mode,
        } }, externalActionMachineRequestPrivateKey: installation.secretKey,
        resolveEncryption: async () => ({ serverIdentityId: serverId, material }),
        verifyExecutionAuthorization: async () => true, resolveTarget, executor: receiver,
      });
      if (result.kind !== 'response') throw new Error(`Missing private continuation receipt: ${result.kind}`);
      const execution = envelope.v === 2
        ? openExternalActionResponseV2({ envelope: result.response, binding, material, request: envelope })
        : result.response.v === 1 ? result.response.execution : null;
      if (!execution) throw new Error('Invalid private continuation response');
      return execution.ok ? execution.result : execution;
    },
      runtimeActionExecute: createCliBrowserRuntimeActionExecutor({ sessionId }),
      approvalsCreate: async ({ request }) => {
        const artifactId = `doc-review-${requests.size + 1}`;
        requests.set(artifactId, ApprovalRequestV2Schema.parse(request));
        return { artifactId };
      },
      approvalsGet: async ({ artifactId }) => requests.get(artifactId) ?? null,
      approvalsUpdate: async ({ artifactId, request }) => {
        const previous = requests.get(artifactId);
        if (!previous) throw new Error('Missing approval');
        const transition = decideApprovalRequestTransition(previous, request);
        if (!transition.ok) return transition;
        requests.set(artifactId, ApprovalRequestV2Schema.parse(request));
        return { ok: true };
      },
      isApprovalExecutionOriginCurrent: createDaemonApprovalExecutionOriginCurrentnessFromCredentials({
        credentials, machineId, serverId, serverApiUrl: resolveServerHttpBaseUrl(),
        isSessionCallerCurrent: ({ caller }) => caller.sessionId === sessionId
          && native.readActiveTurnAdmissionWitness?.() !== null,
      }),
      discussionAction: async ({ actionId, input }) => {
        if (actionId === 'discussion.invite') {
          postAllowed = true;
          return { discussionId: 'doc-thread', ownerAccountId: accountId, access: 'owner', grants: [], changed: true };
        }
        if (actionId !== 'discussion.post') throw new Error('Unexpected Discussion operation');
        if (!postAllowed) return { ok: false, errorCode: 'discussion_post_denied', error: 'discussion_post_denied' };
        publications++;
        const post = DISCUSSION_ACTION_INPUT_SCHEMAS_V1['discussion.post'].parse(input);
        return { v: 1, serverId, messageSeq: 1, message: { id: 'proposal-message', discussionId: 'doc-thread',
          localId: post.localId, seq: 1, authorAccountId: null, accountActor: null, producerV1: null,
          content: post.content, replyTarget: post.replyTarget, mentionedAccountIds: [], createdAt: 1,
          messageRef: { kind: 'discussion', discussion: { serverId, discussionId: 'doc-thread' }, messageId: 'proposal-message' } } };
      },
    });
    const crypto = mode === 'plain' ? { mode, ctx: null }
      : { mode, ctx: { encryptionKey: secret, encryptionVariant: 'legacy' as const } };
    const humanReceipt = { v: 1, issuer: 'authenticatedAccount', actorAccountId: accountId, sessionRelationship: 'owner' } as const;
    const humanRequest = buildTrustedHostSessionInputAdmissionV1('ui').request;
    const humanAuthority = settleSessionInputRequestV1({ request: humanRequest,
      currentSessionPermissionCeiling: 'default', inputAdmissionReceipt: humanReceipt });
    expect(humanAuthority.actionRequestAttributionV1).toBeUndefined();
    const humanInputs: ReturnType<typeof UserMessageSchema.parse>[] = [];
    handleSessionNewMessageUpdate({ ...crypto, sessionId, serverId,
      update: { id: 'fresh-person-update', seq: 1, createdAt: 1, body: { t: 'new-message', delivery: 'full', sid: sessionId, message: {
        id: 'fresh-person-input', seq: 1, localId: 'person-request', messageRole: 'user', inputAdmissionReceipt: humanReceipt,
        content: sealSessionStoredContent({ ...crypto, payload: { role: 'user', content: { type: 'text', text: 'Propose the Doc correction' },
          meta: withSessionInputAuthorityV1({}, humanAuthority) } }), createdAt: 1, updatedAt: 1,
      } } }, receivedMessageIds: new Set(), lastObservedMessageSeq: 0, lastObservedUserMessageSeq: 0,
      emit: (event, message) => { if (event === 'user-message') humanInputs.push(UserMessageSchema.parse(message)); },
      debug: () => {}, debugLargeJson: () => {},
    });
    const original = humanInputs[0]?.actionRequestAttributionV1;
    if (!original) throw new Error('Fresh authenticated Account input has no requester');
    expect(original.requester).toEqual({ serverId, accountId });
    let publish: ((event: AgentSessionRuntimeEvent) => void) | undefined;
    const provider: AgentSessionRuntime = { async send() { return { status: 'admitted' }; },
      watch: listener => { publish = listener; return { dispose() {} }; }, dispose() {} };
    const native = createNativeAgentSessionOperations(provider, sessionId, undefined, undefined, undefined, undefined, undefined,
      { context: {} as AgentSessionRuntimeContext, // The external provider never calls SDK services.
        cwd: '/workspace', connectedAccounts: [], capabilities: { open: ['create'], delivery: ['newTurn'], cancel: false },
        cancellation: { declared: false }, configuration: { declared: false }, compaction: { capability: null } });
    onTestFinished(async () => { await native.resetOrDisposeRuntime(); });
    await native.sendTurnPrompt('Propose the Doc correction', { localId: original.requestRef, turnId: 'doc-turn',
      actionRequestAttributionV1: original,
      agentStartCaller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 } });
    publish?.({ kind: 'input-accepted', sequence: 0, sessionId, emittedAtMs: 0,
      inputIds: [original.requestRef], delivery: { kind: 'newTurn', turnId: 'doc-turn' } });
    publish?.({ kind: 'turn-start', sequence: 1, sessionId, emittedAtMs: 1, turnId: 'doc-turn', startedBy: 'host' });
    if (mode === 'plain') {
      // Capture what the real Session Action executor asks Home to sign for the Send.
      const prepare = vi.fn<NonNullable<Parameters<typeof createDaemonSessionAccountActionExecutor>[0]['prepareExternalActionAuthorization']>>()
        .mockResolvedValue({ ok: false, errorCode: 'test_home_boundary', error: 'test_home_boundary' });
      const execute = createDaemonSessionAccountActionExecutor({
        serverId, serverHttpBaseUrl: resolveServerHttpBaseUrl(), token, credentials, machineId,
        readAccountEncryptionMode: async () => 'plain', createExecutor: () => executor,
        prepareExternalActionAuthorization: prepare,
      });
      const witness = native.readActiveTurnAdmissionWitness?.();
      if (!witness) throw new Error('Missing active owner turn');
      const send = await execute({ kind: 'action.execute', actionId: 'execution.run.send', surface: 'agent', requestId: 'owner-run-send',
        input: { sessionId, runId: 'owner-run', message: 'Continue the Run.', resume: true },
        witness: projectAgentRuntimeDaemonServiceTurnWitnessV1(witness),
      }, { sessionId, signal: new AbortController().signal, isCurrent: async () => true });
      expect(send, JSON.stringify({ send, reads })).toMatchObject({ ok: false, errorCode: 'test_home_boundary' });
      expect(prepare).toHaveBeenCalledWith(expect.objectContaining({
        sessionActionOrigin: expect.objectContaining({ actionRequestAttributionV1: expect.objectContaining({
          requester: { serverId, accountId }, requestRef: original.requestRef,
        }) }),
      }));
    }
    const agent = { surface: 'agent' as const, authority: 'account_automation' as const, runtimeAccountId: accountId,
      serverId, serverIdentityId: 'srv_request_attribution', defaultSessionId: sessionId, defaultSessionMachineId: machineId,
      actionCaller: { kind: 'session' as const, sessionId, starterDepth: 0, turnDepth: 0 } };
    const bridge = createActionToolExecutorBridge({ surface: 'agent',
      resolveCallerPermissionMode: () => 'default',
      resolveActiveTurnPermissionWitness: () => native.readActiveTurnAdmissionWitness?.(),
      executor: { execute: (id, input, context) => {
        // The authenticated socket is the boundary: retain the real producer,
        // closed wire parser and receiving projection beneath it.
        const origin = SessionActionRpcOriginV1Schema.parse(JSON.parse(JSON.stringify(
          resolveSessionRoleRpcOrigin({ ...agent, ...context }))));
        const received = buildActionExecutorContextForRpc({ sessionActionOrigin: origin,
          serverId, defaultSessionId: sessionId });
        return executor.execute(id, input, { ...agent, ...received });
      } },
    });
    const proposal = { target: { ref: { kind: 'doc', artifactId: 'doc', serverId }, revision: { headerVersion: 1, bodyVersion: 1 },
      range: { start: 0, end: 4 }, quote: 'Read' }, discussionRef: { serverId, discussionId: 'doc-thread' },
      baseRevision: { headerVersion: 1, bodyVersion: 1 }, before: 'Read', after: 'Review', reason: 'Clarify', localId: 'first-proposal' };
    let invocation = 0;
    const invoke = (actionId: string, input: unknown) => bridge.executeActionByToolName('action_execute', { actionId, input }, sessionId,
      { actionRequestId: `doc-tool-${++invocation}` });
    const approve = (artifactId: string) => executor.execute('approval.request.decide', { artifactId, decision: 'approve' },
      { surface: 'ui', authority: 'present_user', runtimeAccountId: accountId, serverId,
        serverIdentityId: 'srv_request_attribution', actionCaller: { kind: 'host' } });
    const firstProposal = await invoke('doc.edit.propose', proposal);
    expect(firstProposal, JSON.stringify(firstProposal)).toMatchObject({ ok: true, result: { artifactId: 'doc-review-1' } });
    const firstDecision = await approve('doc-review-1');
    expect(firstDecision, JSON.stringify({ firstDecision, reads })).toMatchObject({ ok: true,
      result: { status: 'failed', execution: { ok: false, errorCode: 'discussion_post_denied' } } });
    expect(await invoke('discussion.invite', { discussionId: 'doc-thread', participant: { kind: 'session', sessionId } }))
      .toMatchObject({ ok: true, result: { artifactId: 'doc-review-2' } });
    expect(await approve('doc-review-2')).toMatchObject({ ok: true, result: {
      delivery: { status: 'accepted', localId: 'approval-result:doc-review-2' },
    } });
    expect(await invoke('approval.request.decide', { artifactId: 'doc-review-2', decision: 'approve' }))
      .toMatchObject({ ok: false, errorCode: 'present_user_required' });
    // Consume the actual host-authored receipt through the production attribution owner.
    // This is an admitted approval-result input, not a fabricated replacement actor.
    const continued = accepted.at(-1);
    if (!continued) throw new Error('Missing approval-result Session input');
    const request = SessionInputRequestV1Schema.parse(continued.meta?.happierInputRequestV1);
    const receipt: SessionInputAdmissionReceiptV1 = acceptedIssuers.at(-1) === 'authenticatedAccount'
      ? { v: 1, issuer: 'authenticatedAccount', actorAccountId: accountId, sessionRelationship: 'owner' }
      : { v: 1, issuer: 'authenticatedMachine' };
    const authority = settleSessionInputRequestV1({ request, currentSessionPermissionCeiling: 'default', inputAdmissionReceipt: receipt });
    const continuedLocalId = acceptedLocalIds.at(-1);
    if (!continuedLocalId) throw new Error('Missing continuation identity');
    const delivered: ReturnType<typeof UserMessageSchema.parse>[] = [];
    handleSessionNewMessageUpdate({ ...crypto, sessionId, serverId,
      update: { id: 'approval-update', seq: 1, createdAt: 1, body: { t: 'new-message', delivery: 'full', sid: sessionId, message: {
        id: 'approval-input', seq: 1, localId: continuedLocalId, messageRole: 'user', inputAdmissionReceipt: receipt,
        content: sealSessionStoredContent({ ...crypto, payload: { ...continued,
          meta: withSessionInputAuthorityV1(continued.meta, authority) } }), createdAt: 1, updatedAt: 1,
      } } }, receivedMessageIds: new Set(), lastObservedMessageSeq: 0, lastObservedUserMessageSeq: 0,
      emit: (event, message) => { if (event === 'user-message') delivered.push(UserMessageSchema.parse(message)); },
      debug: () => {}, debugLargeJson: () => {},
    });
    expect(delivered).toHaveLength(1);
    expect(native.readActiveTurnAdmissionWitness?.()).toMatchObject({ turnId: 'doc-turn', actionRequestAttributionV1: original });
    const retry = await invoke('doc.edit.propose', { ...proposal, localId: 'retry-proposal' });
    expect(retry, JSON.stringify(retry)).toMatchObject({ ok: true, result: { artifactId: 'doc-review-3' } });
    expect(await approve('doc-review-3')).toMatchObject({ ok: true, result: { status: 'executed' } });
    expect(publications).toBe(1);
    publish?.({ kind: 'turn-complete', sequence: 2, sessionId, emittedAtMs: 2, turnId: 'doc-turn' });
    await vi.waitFor(() => expect(native.readActiveTurnAdmissionWitness?.()).toBeNull());
    await native.sendTurnPrompt('Continue after the approved invitation', {
      localId: continuedLocalId, turnId: 'approval-result-turn',
      actionRequestAttributionV1: delivered[0]!.actionRequestAttributionV1,
      agentStartCaller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 },
    });
    publish?.({ kind: 'input-accepted', sequence: 3, sessionId, emittedAtMs: 3,
      inputIds: [continuedLocalId], delivery: { kind: 'newTurn', turnId: 'approval-result-turn' } });
    publish?.({ kind: 'turn-start', sequence: 4, sessionId, emittedAtMs: 4, turnId: 'approval-result-turn', startedBy: 'host' });
    await vi.waitFor(() => expect(native.readActiveTurnAdmissionWitness?.()).toMatchObject({ turnId: 'approval-result-turn',
      actionRequestAttributionV1: delivered[0]!.actionRequestAttributionV1 }));
    const navigation = await invoke('browser.navigate', { commandId: 'continued-navigation', kind: 'navigate',
      browserSessionId: sessionId, viewId: 'own-browser-view', url: 'https://example.com' });
    expect(navigation, JSON.stringify(navigation)).toMatchObject({ ok: true, result: { artifactId: 'doc-review-4' } });
    expect(navigated).toEqual([]);
    expect(await approve('doc-review-4')).toMatchObject({ ok: true, result: { status: 'executed' } });
    expect(navigated).toMatchObject([{ actionId: 'browser.navigate', sessionId,
      input: { commandId: 'continued-navigation', viewId: 'own-browser-view' } }]);
    expect(delivered[0]!.actionRequestAttributionV1).toEqual(original);
  });
  it.each([...([
    { mode: 'e2ee', surface: 'cli', toolSurface: 'agent', senderKind: 'account' },
    { mode: 'plain', surface: 'cli', toolSurface: 'agent', senderKind: 'account' },
    { mode: 'e2ee', surface: 'ui', toolSurface: 'mcp', senderKind: 'account' },
    { mode: 'plain', surface: 'ui', toolSurface: 'mcp', senderKind: 'account' },
    { mode: 'e2ee', surface: 'voice', toolSurface: 'agent', senderKind: 'account' },
    { mode: 'e2ee', surface: 'rpc', toolSurface: 'mcp', senderKind: 'account' },
    { mode: 'e2ee', surface: 'cli', toolSurface: 'agent', senderKind: 'terminal' },
  ] as const).map(test => ({ ...test, effect: mcpEffect })),
    ...machineEffects.map(effect => ({ mode: 'e2ee' as const, surface: 'rpc' as const,
      toolSurface: 'mcp' as const, senderKind: 'account' as const, effect })),
  ])('retains the $senderKind sender on $surface $mode input through $toolSurface for $effect.actionId and executes Allow only once', async ({ mode, surface, toolSurface, senderKind, effect }) => {
    const { credentials, accept, accepted, acceptedLocalIds, spawned } = installHomeBoundary(mode);
    await bootstrapAccountSettingsContext({ credentials, mode: 'blocking', refresh: 'force' });
    const deps = createCliActionDeps({ token, credentials, sessionId: 'cli-global', mode: 'plain', ctx: null, serverId,
      sessionSpawnDirectTargetTransport: { machineId,
        prepare: async () => preparedTarget,
        // Session birth reads this daemon's own published metadata (d3f37986068).
        readMachineMetadataSnapshot: () => ({ status: 'ready', metadataVersion: 1, metadata: {} }),
        spawnedSession: {
          spawn: async options => { spawned(options); return { type: 'success', sessionId,
            sessionCreationOutcome: { disposition: 'created', organizationPlacement: { folderId: null, tagIds: [] } } }; },
          resolveSpawnSessionByNonce: async () => ({ status: 'not_found' }),
        } },
      machineAdmissionTransport: async request => {
        accept(request.content, request.localId);
        return { status: 'accepted', localId: request.localId };
      } });
    // The public Action owner builds the CLI request; only Home HTTP and the
    // authenticated Machine socket are replaced. Encryption/admission stay real.
    installBirthMachine();
    const sender = createActionExecutor(deps);
    const firstInputHandoff = buildSessionSpawnInitialInputAdmissionForLocalIdV1({
      actionCaller: { kind: 'host' }, callerSurface: surface, callerAuthority: 'present_user', localId,
    });
    const firstInput = surface === 'ui' || surface === 'voice' || surface === 'rpc';
    const sent = surface === 'rpc' ? await sender.execute('session.spawn_new', {
      creationKey: localId, executionTarget: { serverId, machineId }, directory: { kind: 'path', path: '/workspace' },
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
      connectedServices: { v: 2, bindingsByServiceId: {} }, memoryEnabled: false, initialInput: { text: 'Review my own fixture' },
    }, { surface, authority: 'present_user', serverId, runtimeAccountId: accountId, actionCaller: { kind: 'host' } })
      : firstInput ? await sendSessionMessage({ credentials, idOrPrefix: sessionId, localId,
      serverId, expectedSessionAddress: persona, message: 'Review my own fixture', wait: false, timeoutMs: 30_000,
      // The same producer that createSpawnedSession uses for the Ask composer.
      inputAdmission: firstInputHandoff.inputAdmission,
      executionAuthority: firstInputHandoff.executionAuthority,
      machineAdmissionTransport: async request => { accept(request.content, request.localId); return { status: 'accepted', localId: request.localId }; },
    }) : senderKind === 'terminal' ? await sendSessionMessage({ credentials, idOrPrefix: sessionId, localId,
      expectedSessionAddress: persona, message: 'Test the configured MCP server', wait: false, timeoutMs: 30_000,
      inputAdmission: buildTrustedHostSessionInputAdmissionV1('cli'), callerInputAuthorization: {
        ...accountAuthorization, binding: { ...accountAuthorization.binding,
          authentication: { kind: 'terminal', tokenEpoch: 0 } },
      },
      machineAdmissionTransport: async request => { accept(request.content, request.localId); return { status: 'accepted', localId: request.localId }; },
    }) : await sender.execute('session.message.send', { sessionId, localId, message: 'Test the configured MCP server',
      requestedAction: { v: 1, kind: 'enqueue' } }, {
      surface, authority: 'present_user', serverId, runtimeAccountId: accountId,
      actionCaller: { kind: 'host' }, actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: { 'session.message.send': ['cli'] } }),
    });
    expect(sent, JSON.stringify(sent)).toMatchObject(surface === 'rpc'
      ? { ok: true, result: { sessionId, initialInput: { status: 'accepted' } } }
      : senderKind === 'terminal' || firstInput
      ? { ok: true, admissionResult: { status: 'accepted', localId } }
      : { ok: true, result: { status: 'accepted', localId } });
    const acceptedRecord = accepted[0];
    if (!acceptedRecord) throw new Error('Input was not admitted');
    const admittedLocalId = acceptedLocalIds[0];
    if (!admittedLocalId) throw new Error('Missing admitted input identity');
    const request = acceptedRecord.meta?.happierInputRequestV1 === undefined ? undefined
      : SessionInputRequestV1Schema.parse(acceptedRecord.meta.happierInputRequestV1);
    // Encrypted host input uses Machine admission for UI as well as CLI;
    // that receipt cannot supply the sending person's Account by itself.
    const receipt: SessionInputAdmissionReceiptV1 = mode === 'plain'
      ? { v: 1, issuer: 'authenticatedAccount', actorAccountId: accountId, sessionRelationship: 'owner' }
      : { v: 1, issuer: 'authenticatedMachine' };
    const authority = request ? settleSessionInputRequestV1({ request, currentSessionPermissionCeiling: 'default', inputAdmissionReceipt: receipt }) : undefined;
    const crypto = mode === 'plain' ? { mode, ctx: null }
      : { mode, ctx: { encryptionKey: secret, encryptionVariant: 'legacy' as const } };
    const delivered: ReturnType<typeof UserMessageSchema.parse>[] = [];
    handleSessionNewMessageUpdate({ ...crypto, sessionId, serverId,
      update: { id: 'new-input', seq: 1, createdAt: 1, body: { t: 'new-message', delivery: 'full' as const, sid: sessionId, message: {
        id: 'committed-input', seq: 1, localId: admittedLocalId, messageRole: 'user', inputAdmissionReceipt: receipt,
        content: sealSessionStoredContent({ ...crypto, payload: { ...acceptedRecord,
          ...(authority ? { meta: withSessionInputAuthorityV1(acceptedRecord.meta, authority) } : {}) } }),
        createdAt: 1, updatedAt: 1,
      } } }, receivedMessageIds: new Set(), lastObservedMessageSeq: 0, lastObservedUserMessageSeq: 0,
      emit: (event, message) => { if (event === 'user-message') delivered.push(UserMessageSchema.parse(message)); },
      debug: () => {}, debugLargeJson: () => {},
    });
    expect(delivered).toHaveLength(1);
    const attribution = delivered[0]?.actionRequestAttributionV1;
    if (mode === 'plain' && request) expect(request).not.toHaveProperty('actionRequestAttributionV1');

    let stored: ApprovalRequest | null = null;
    let cardCount = 0;
    let effects = 0;
    const effectInput = getActionSpec(effect.actionId).inputSchema.parse(effect.input);
    // Replace only the authenticated Machine network hop, retaining the real
    // CLI adapters, captured-target admission and strict result consumers.
    vi.spyOn(machineRpc, 'callExactMachineRpc').mockImplementation(async request => {
      expect(request.machineId).toBe(machineId);
      expect(request.method).toBe(getActionSpec(effect.actionId).bindings?.rpcMethod);
      effects++;
      return effect.output;
    });
    const machineDeps = createCliActionDeps({ token, credentials, sessionId, serverId, mode: 'plain', ctx: null });
    // The external Agent accepts the prompt; the actual native host owns its
    // copied admission witness and never exposes attribution to the Agent.
    const provider: AgentSessionRuntime = { async send() { return { status: 'admitted' }; },
      watch: () => ({ dispose() {} }), dispose() {} };
    const native = createNativeAgentSessionOperations(provider, sessionId, undefined, undefined, undefined, undefined, undefined,
      { context: {} as AgentSessionRuntimeContext, // This boundary Agent never calls SDK services.
        cwd: '/workspace', connectedAccounts: [], capabilities: { open: ['create'], delivery: ['newTurn'], cancel: false },
        cancellation: { declared: false }, configuration: { declared: false }, compaction: { capability: null } });
    onTestFinished(async () => { await native.resetOrDisposeRuntime(); });
    await native.sendTurnPrompt(delivered[0]!.content.text, { localId: admittedLocalId, turnId: 'admitted-turn',
      actionRequestAttributionV1: attribution,
      agentStartCaller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 } });
    const danger = createActionExecutor({
      machineStorageAction: machineDeps.machineStorageAction,
      machineProcessesAction: machineDeps.machineProcessesAction,
      machineGuardAction: machineDeps.machineGuardAction,
      // Artifact persistence and the actual MCP process are system boundaries.
      // Real approval admission, transitions, replay and MCP schemas run here.
      approvalsCreate: async ({ request: proposal }) => { cardCount++; stored = ApprovalRequestV2Schema.parse(proposal); return { artifactId: 'd22-card' }; },
      approvalsGet: async () => stored,
      approvalsUpdate: async ({ request: next }) => {
        if (!stored) throw new Error('Missing approval');
        const transition = decideApprovalRequestTransition(stored, next);
        if (!transition.ok) return transition;
        stored = ApprovalRequestV2Schema.parse(next);
        return { ok: true };
      },
      isApprovalExecutionOriginCurrent: createDaemonApprovalExecutionOriginCurrentnessFromCredentials({
        credentials, machineId, serverId, serverApiUrl: resolveServerHttpBaseUrl(),
      }),
      mcpServerAction: createMcpServerActionExecuteV1({
        readCatalog: async () => { throw new Error('Test is a Machine operation'); },
        mutate: async () => { throw new Error('Test does not edit the catalog'); },
        machine: async () => { effects++; return { ok: true, toolCount: 1, durationMs: 1 }; },
      }),
    });
    const context = { surface: 'agent' as const, authority: 'account_automation' as const,
      runtimeAccountId: accountId, serverId, defaultSessionId: sessionId, actionRequestId: 'danger-call',
      defaultSessionMachineId: machineId, serverIdentityId: 'srv_request_attribution',
      actionCaller: { kind: 'host' as const } };
    // A connected assistant is asked before some of these only where the person chose it.
    let actionSettings = ActionsSettingsV1Schema.parse({ v: 1,
      actions: toolSurface === 'mcp' ? { [effect.actionId]: { approvalRequiredSurfaces: ['mcp'] } } : {} });
    const bridge = createActionToolExecutorBridge({ surface: toolSurface,
      resolveActiveTurnPermissionWitness: () => native.readActiveTurnAdmissionWitness?.(),
      executor: { execute: (id, input, toolContext) => danger.execute(id, input, { ...context, ...toolContext, actionsSettings: actionSettings }) },
    });
    const call = () => bridge.executeActionByToolName('action_execute', { actionId: effect.actionId,
      input: effectInput }, sessionId);
    const proposal = await call();
    expect(proposal, JSON.stringify(proposal)).toMatchObject({ ok: true,
      result: { kind: 'approval_request_created', artifactId: 'd22-card', actionId: effect.actionId } });
    expect(attribution).toMatchObject({ requestRef: admittedLocalId, requester: { serverId, accountId }, persona });
    expect(stored).toMatchObject({ executionOriginV1: { actionRequestAttributionV1: { requester: { accountId } } } });
    expect(cardCount).toBe(1);
    expect(effects).toBe(0);
    expect(await danger.execute('approval.request.decide', { artifactId: 'd22-card', decision: 'approve' },
      { surface: 'agent', authority: 'account_automation', runtimeAccountId: accountId, serverId }))
      .toMatchObject({ ok: false, errorCode: 'present_user_required' });
    expect(effects).toBe(0);
    const approve = () => danger.execute('approval.request.decide', { artifactId: 'd22-card', decision: 'approve' },
      { surface: 'ui', authority: 'present_user', runtimeAccountId: accountId, serverId });
    const decision = await approve();
    expect(decision, JSON.stringify(decision)).toMatchObject({ ok: true,
      result: { status: 'executed', execution: { ok: true, result: effect.output } } });
    expect(stored).toMatchObject({ status: 'executed', execution: { ok: true, result: effect.output } });
    await approve();
    expect(effects).toBe(1);
    expect(cardCount).toBe(1);
    actionSettings = ActionsSettingsV1Schema.parse({ v: 1,
      approvalWaivedSurfaces: { [effect.actionId]: [toolSurface] } });
    expect(await call()).toMatchObject({ ok: true, result: effect.output });
    expect(effects).toBe(2);
    expect(cardCount).toBe(1);
  });

  it.each([
    { scenario: 'Me', afterMinutes: 3, intervalMs: 180_000 },
    { scenario: 'Me Never', afterMinutes: null, intervalMs: null },
    { scenario: 'Preset Never over Project', afterMinutes: 3, intervalMs: null, hasPreset: true },
    { scenario: 'Crew row Never over Project', afterMinutes: 3, intervalMs: null, hasCrewRow: true },
    { scenario: 'guest uses Home instead of the lead’s Project or Me', afterMinutes: 3, intervalMs: 420_000, guest: true },
    { scenario: 'the lead’s typed Project read refusal', afterMinutes: 3, intervalMs: null, leadRefused: true },
  ])('retains the quiet choice at managed Session birth ($scenario)', async ({ afterMinutes, intervalMs, hasPreset, hasCrewRow, guest, leadRefused }) => {
      const projectRef = { serverId, projectKey: 'quiet-project' };
      const projectSettings = { coordinationHelperQuietReport: { afterMinutes: 5 } };
      const projectKey = { kind: 'project-session-defaults', ...projectRef };
      const { credentials: accountCredentials, spawned } = installHomeBoundary('plain', {
        coordinationHelperQuietReport: { afterMinutes },
      });
      // The local person's sign-in opens the private Account preference through the real settings reader.
      const credentials = { ...accountCredentials, credentialProvenance: 'stored_session' as const };
      installBirthMachine();
      const leadId = 'cmv3guestledsessionaaaaaa';
      const lead = createSessionRecordFixture({ id: leadId, active: true, encryptionMode: 'plain', machineId,
        dataEncryptionKey: null, metadata: JSON.stringify({ machineId }) });
      const readHome = vi.mocked(axios.get).getMockImplementation()!;
      vi.mocked(axios.get).mockImplementation(async (url, options) => {
        const path = new URL(String(url)).pathname;
        if (path === `/v2/sessions/${leadId}`) return { status: 200, data: { session: lead } };
        if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
        if (path === '/v1/account/entity-rows/connected-accounts/purposes') {
          return { status: 200, data: { status: 'present', revision: 1,
            content: { t: 'plain', v: { key: 'purposes', value: { v: 1, bindings: [] } } } } };
        }
        return await readHome(url, options);
      });
      const postHome = vi.mocked(axios.post).getMockImplementation()!;
      vi.mocked(axios.post).mockImplementation(async (url, body, options) => {
        if ((hasPreset || hasCrewRow) && String(url).endsWith('/v1/account/project-rows/read')) {
          expect(body).toEqual({ key: projectKey });
          return { status: 200, data: { status: 'present', row: { revision: 1, key: projectKey,
            content: { t: 'plain', v: { key: projectKey, value: { settings: projectSettings } } } } } };
        }
        return await postHome(url, body, options);
      });
      vi.spyOn(axios, 'request').mockImplementation(async ({ method, url }) => {
        if (method === 'POST' && new URL(String(url)).pathname === '/v1/home/governance/get') {
          return { status: 200, data: { homeDefaults: guest
            ? { settings: { coordinationHelperQuietReport: { afterMinutes: 7 } } } : null } };
        }
        throw new Error(`Unexpected Home Action: ${method} ${url}`);
      });
      // Sign in with this case's Settings before starting the helper under this Account.
      await bootstrapAccountSettingsContext({ credentials, mode: 'blocking', refresh: 'force', allowCacheFallback: false });
      const births: ReturnType<typeof spawned>[] = [];
      const refusal = { ok: false as const, effectAttempted: false as const, errorCode: 'project_forbidden', error: 'Project access withdrawn' };
      const readLeadDefaults = vi.fn(async () => leadRefused ? { readFailures: { 'personal-project': refusal } }
        : { personalProjectDefaults: { settings: projectSettings } });
      const deps = createCliActionDeps({ token, credentials, sessionId: leadId, mode: 'plain', ctx: null, serverId,
        isCredentialCurrent: async () => true,
        readCurrentSessionManagedDefaults: readLeadDefaults,
        sessionSpawnDirectTargetTransport: { machineId, prepare: async () => preparedTarget,
          readMachineMetadataSnapshot: () => ({ status: 'ready', metadataVersion: 1, metadata: {} }),
          spawnedSession: {
            spawn: async options => {
              const request = SpawnDaemonSessionRequestSchema.parse(options);
              births.push(spawned({ ...pickDefinedSpawnSessionOptions(request), directory: request.directory }));
              return { type: 'success', sessionId,
                sessionCreationOutcome: { disposition: 'created', organizationPlacement: { folderId: null, tagIds: [] } } };
            },
            resolveSpawnSessionByNonce: async () => ({ status: 'not_found' }),
          } },
      });
      const profileId = 'quiet-preset';
      const profile = ProfileRecordV1Schema.parse({
        v: 1, id: profileId, enabled: true, secretBindings: {},
        definition: { kind: 'inline', profile: {
          v: SESSION_PRESET_BODY_VERSION, id: profileId, name: 'Quiet helper', createdAt: 1, updatedAt: 1,
          settings: { coordinationHelperQuietReport: { afterMinutes: null } },
        } },
      });
      const profileActionExecute = hasPreset ? createProfileActionExecuteV1({ operations: createProfileOperations({
        readCatalog: () => ({ status: 'ready', source: 'destination', authority: 'active', control: null, controlRevision: 'absent',
          referenceGuardRevision: 1, diagnostics: [], records: [{ record: profile, revision: 1 }] }),
        writeRecord: async () => { throw new Error('Unexpected Profile write'); },
        deleteRecord: async () => { throw new Error('Unexpected Profile deletion'); },
      }) }) : deps.profileActionExecute;
      const agentTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } as const;
      const guestStart = resolveCliAgentStartContextV1({ sessionId: leadId, machineId, directory: '/workspace', metadata: {},
        backendTarget: agentTarget, starterDepth: 0, turnDepth: 0, callerPermissionMode: 'default', settings: accountSettingsParse({}), roles: {} });
      if (!guestStart || 'ok' in guestStart) throw new Error('Missing Agent start context');
      const prepare = deps.prepareSessionSpawnNewInput!;
      const result = await createActionExecutor({
        ...deps, profileActionExecute,
        ...(hasCrewRow ? { readPersonSessionCrewStart: async (id: string) => id === leadId ? {
          roles: { v: 1 as const, crew: { source: { kind: 'session_edit' as const, sessionId: leadId }, rows: [{
            rowId: 'quiet-review', as: 'session' as const, label: 'Quiet review', job: 'Read the diff',
            setup: { kind: 'custom' as const, setup: {
              defaultPermissionModeByTargetKey: {}, defaultPersistenceModeByTargetKey: {},
              settings: { coordinationHelperQuietReport: { afterMinutes: null } },
            } },
          }] } },
          parent: { agentTarget, executionTarget: { serverId, machineId }, directory: { kind: 'path' as const, path: '/workspace' } },
        } : undefined } : {}),
        // The signed private invocation serializes these host-stamped facts between Machines.
        ...(hasPreset || leadRefused ? { prepareSessionSpawnNewInput: async (...args: Parameters<typeof prepare>) => {
          const prepared = await prepare(...args);
          const defaults = ExternalActionRequesterInvocationV1Schema.shape.sessionCreationDefaults.parse(
            JSON.parse(JSON.stringify(prepared.defaults)));
          if (!defaults) throw new Error('Expected prepared Session defaults');
          if (leadRefused) {
            expect(defaults.quietReport).toMatchObject({ status: 'unavailable', source: 'personal-project', failure: refusal });
            expect(defaults.unavailableDefaults).toContainEqual(refusal);
          }
          return { ...prepared, defaults };
        } } : {}),
      }).execute('session.spawn_new', {
        creationKey: 'managed-quiet-start', executionTarget: { serverId, machineId },
        directory: { kind: 'path', path: '/workspace' },
        agentTarget,
        ...(hasPreset ? { profileId } : {}),
        ...(hasCrewRow ? { crewRowId: 'quiet-review' } : {}),
        ...(hasPreset || hasCrewRow ? { projectContext: { projectRef } } : {}),
        connectedServices: { v: 2, bindingsByServiceId: {} }, memoryEnabled: false, manager: { sessionId: leadId },
      }, { serverId, runtimeAccountId: accountId, bypassApprovals: true,
        ...(guest || leadRefused ? {
          surface: 'agent', authority: 'account_automation', defaultSessionId: leadId, defaultSessionMachineId: machineId,
          actionCaller: { kind: 'session', sessionId: leadId, starterDepth: 0, turnDepth: 0 }, agentStartContext: guestStart,
          callerPermissionMode: 'default', causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default' },
          sessionInputSource: { sourceSessionId: leadId, sourceTurnId: 'guest-turn', via: 'action' },
          ...(guest ? { actionRequestAttributionV1: { requestRef: 'guest-message', requester: { serverId, accountId: 'guest' },
            persona: { serverId, sessionId: leadId }, origin: null } } : {}),
        } : { surface: 'cli', authority: 'present_user' }),
      });
      expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { type: 'success', sessionId } });
      if (guest) expect(readLeadDefaults).not.toHaveBeenCalled();
      expect(births).toEqual([expect.objectContaining({ tellLeadWhenQuietAfterMs: intervalMs })]);
      expect(createSessionOwnerMetadataV1({ metadata: births[0] })).toMatchObject({
        ok: true, ownerMetadata: { runtime: { tellLeadWhenQuietAfterMs: intervalMs } },
      });
    });

  it('keeps the approved quiet interval after the Account default changes', async () => {
    const startSettings = { coordinationHelperQuietReport: { afterMinutes: 4 } };
    let defaultMinutes = 3;
    let settingsVersion = 1;
    const { credentials: accountCredentials, spawned } = installHomeBoundary('plain');
    const credentials = { ...accountCredentials, credentialProvenance: 'stored_session' as const };
    installBirthMachine();
    const readHome = vi.mocked(axios.get).getMockImplementation()!;
    vi.mocked(axios.get).mockImplementation(async (url, options) => {
      const path = new URL(String(url)).pathname;
      if (path === '/v1/account/encryption/currentness') return { status: 200,
        data: createAccountEncryptionCurrentnessFixture({ mode: 'plain', settingsVersion }) };
      if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
      if (path === '/v2/account/settings') return { status: 200, data: { version: settingsVersion,
        content: { t: 'plain', v: { coordinationHelperQuietReport: { afterMinutes: defaultMinutes } } } } };
      if (path === '/v1/account/entity-rows/connected-accounts/purposes') return { status: 200, data: { status: 'present', revision: 1,
        content: { t: 'plain', v: { key: 'purposes', value: { v: 1, bindings: [] } } } } };
      return await readHome(url, options);
    });
    vi.spyOn(axios, 'request').mockImplementation(async ({ method, url }) => {
      const path = new URL(String(url)).pathname;
      if (method === 'POST' && path === '/v1/home/governance/get') return { status: 200, data: { homeDefaults: null } };
      if (method === 'GET' && path === AUTOMATION_ACTION_INDEX_HTTP_PATH_V1) {
        return { status: 200, data: ActionAutomationIndexV1Schema.parse({ v: 1, rows: [] }) };
      }
      throw new Error(`Unexpected Home Action: ${method} ${url}`);
    });
    const refresh = () => bootstrapAccountSettingsContext({ credentials, mode: 'blocking', refresh: 'force', allowCacheFallback: false });
    expect((await refresh()).settings.coordinationHelperQuietReport).toEqual({ afterMinutes: 3 });

    const births: ReturnType<typeof spawned>[] = [];
    const deps = createCliActionDeps({ token, credentials, sessionId, mode: 'plain', ctx: null, serverId, serverIdentityId: serverId,
      sessionSpawnDirectTargetTransport: { machineId, prepare: async () => preparedTarget,
        readMachineMetadataSnapshot: () => ({ status: 'ready', metadataVersion: 1, metadata: {} }),
        spawnedSession: {
          spawn: async options => {
            const request = SpawnDaemonSessionRequestSchema.parse(options);
            births.push(spawned({ ...pickDefinedSpawnSessionOptions(request), directory: request.directory }));
            return { type: 'success', sessionId,
              sessionCreationOutcome: { disposition: 'created', organizationPlacement: { folderId: null, tagIds: [] } } };
          },
          resolveSpawnSessionByNonce: async () => ({ status: 'not_found' }),
        },
      },
    });
    let approval: ApprovalRequest | null = null;
    const artifactId = 'quiet-choice';
    const executor = createActionExecutor({
      ...deps,
      approvalsCreate: async ({ request }) => { approval = ApprovalRequestV2Schema.parse(request); return { artifactId }; },
      approvalsGet: async () => approval,
      approvalsUpdate: async ({ request }) => {
        if (!approval) throw new Error('Missing Approval');
        const result = decideApprovalRequestTransition(approval, request);
        if (!result.ok) return result;
        approval = ApprovalRequestV2Schema.parse(request);
        return { ok: true };
      },
      isApprovalExecutionOriginCurrent: createDaemonApprovalExecutionOriginCurrentnessFromCredentials({
        credentials, machineId, serverId, serverApiUrl: resolveServerHttpBaseUrl(),
        resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: serverId, machineId }),
      }),
    });
    const target = { serverId, machineId };
    const proposed = await executor.execute('session.spawn_new', {
      creationKey: 'approved-quiet-start', executionTarget: target, startSettings, manager: { sessionId },
      directory: { kind: 'path', path: '/workspace' },
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
      connectedServices: { v: 2, bindingsByServiceId: {} }, memoryEnabled: false,
    }, {
      surface: 'voice', authority: 'account_automation', actionCaller: { kind: 'host' }, ...target,
      serverIdentityId: serverId, runtimeAccountId: accountId,
      actionsSettings: { v: 1, actions: { 'session.spawn_new': { approvalRequiredSurfaces: ['voice'] } } },
    });
    expect(proposed, JSON.stringify(proposed)).toMatchObject({ ok: true, result: { kind: 'approval_request_created', artifactId } });
    expect(approval).toMatchObject({ status: 'open', actionArgs: { startSettings } });
    expect(births).toEqual([]);

    defaultMinutes = 8;
    settingsVersion = 2;
    expect((await refresh()).settings.coordinationHelperQuietReport).toEqual({ afterMinutes: 8 });
    const decision = await executor.execute('approval.request.decide', { artifactId, decision: 'approve' }, {
      surface: 'ui', authority: 'present_user', serverId, serverIdentityId: serverId, runtimeAccountId: accountId,
    });
    expect(decision, JSON.stringify(decision)).toMatchObject({ ok: true, result: { status: 'executed', execution: { ok: true } } });
    expect(births).toHaveLength(1);
    expect(createSessionOwnerMetadataV1({ metadata: births[0] })).toMatchObject({
      ok: true, ownerMetadata: {
        runtime: { tellLeadWhenQuietAfterMs: 240_000 },
        work: { sessionStartSettingsV1: { coordinationHelperQuietReport: { value: startSettings.coordinationHelperQuietReport, source: 'request' } } },
      },
    });
  });

  // A fork starts without a message: what the guest's Agent sends there next is its first input.
  it.each(['session.spawn_new', 'session.input.handoff', 'session.message.send'] as const)('keeps the guest\u2019s limits in a Session their Agent starts, until the owner types there (%s)', async actionId => {
    const { credentials, accept, accepted, acceptedLocalIds, spawned } = installHomeBoundary('e2ee');
    await bootstrapAccountSettingsContext({ credentials, mode: 'blocking', refresh: 'force' });
    const leadId = 'cmv3guestledsessionaaaaaa';
    // Home also knows the Session the guest writes in, and that it leads the new one.
    const lead = createSessionRecordFixture({ id: leadId, active: true, encryptionMode: 'e2ee', machineId, dataEncryptionKey: null,
      metadata: encryptSessionPayload({ ctx: { encryptionKey: secret, encryptionVariant: 'legacy' }, payload: { machineId, permissionMode: 'default', permissionModeUpdatedAt: 1 } }) });
    installBirthMachine();
    const [readHome, writeHome] = [vi.mocked(axios.get).getMockImplementation()!, vi.mocked(axios.post).getMockImplementation()!];
    vi.mocked(axios.get).mockImplementation(async (url, options) => String(url).includes(`/v2/sessions/${leadId}`) ? { status: 200, data: { session: lead } } : await readHome(url, options));
    vi.mocked(axios.post).mockImplementation(async (url, body, options) => String(url).endsWith('/v2/sessions/read-batch')
      ? { status: 200, data: createSessionReadBatchResponseFixture({ request: body, sessions: [lead, createSessionRecordFixture({ id: sessionId, active: true, manager: { sessionId: leadId } })] }) }
      : await writeHome(url, body, options));
    const caller = { kind: 'session' as const, sessionId: leadId, starterDepth: 0, turnDepth: 0 };
    const asked = (requester: string, requestRef: string) => ({ requestRef, requester: { serverId, accountId: requester },
      persona: { serverId, sessionId: leadId }, origin: null });
    const agentStartContext = resolveCliAgentStartContextV1({ sessionId: leadId, machineId, directory: '/workspace', metadata: {},
      backendTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } }, starterDepth: 0, turnDepth: 0,
      callerPermissionMode: 'default', settings: accountSettingsParse({}), roles: {} });
    if (!agentStartContext || 'ok' in agentStartContext) throw new Error('Missing Agent start context');
    const deps = createCliActionDeps({ token, credentials, sessionId: leadId, mode: 'plain', ctx: null, serverId,
      getCurrentTurnWorkDepth: () => 0, getCurrentSessionWorkDepth: () => 0,
      sessionSpawnDirectTargetTransport: { machineId, prepare: async () => preparedTarget,
        readMachineMetadataSnapshot: () => ({ status: 'ready', metadataVersion: 1, metadata: {} }),
        spawnedSession: {
          spawn: async options => { spawned(options); return { type: 'success', sessionId,
            sessionCreationOutcome: { disposition: 'created', organizationPlacement: { folderId: null, tagIds: [] } } }; },
          resolveSpawnSessionByNonce: async () => ({ status: 'not_found' }),
        } },
      machineAdmissionTransport: async request => { accept(request.content, request.localId); return { status: 'accepted', localId: request.localId }; } });
    const start = { executionTarget: { serverId, machineId }, directory: { kind: 'path', path: '/workspace' },
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
      connectedServices: { v: 2, bindingsByServiceId: {} }, memoryEnabled: false };
    const text = 'Read the owner\u2019s documents';
    const input = actionId === 'session.spawn_new' ? { creationKey: localId, ...start, initialInput: { text } }
      : actionId === 'session.message.send' ? { sessionId, localId, message: text, requestedAction: { v: 1, kind: 'enqueue' } }
      : { v: 1, sessionChoice: { kind: 'configured' }, delivery: 'send', idempotencyKey: localId, input: { text },
        defaults: { delivery: 'send', destination: { kind: 'new', seed: {}, spawn: start } } };
    const sent = await createActionExecutor(deps).execute(actionId, input, { surface: 'agent', authority: 'account_automation', serverId, runtimeAccountId: accountId,
      defaultSessionId: leadId, defaultSessionMachineId: machineId, actionCaller: caller, agentStartContext, bypassApprovals: true,
      callerPermissionMode: 'default', causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default' },
      sessionInputSource: { sourceSessionId: leadId, sourceTurnId: 'guest-turn', via: 'action' }, actionRequestAttributionV1: asked('guest', 'guest-message') });
    if (actionId === 'session.input.handoff') {
      // It creates the Session and sends the first message separately. The guest has to confirm that send; unconfirmed, nothing arrives.
      expect(sent, JSON.stringify(sent)).toMatchObject({ ok: true, result: { kind: 'failed', phase: 'send', failure: { errorCode: 'approval_requester_unavailable' } } });
      expect(accepted).toEqual([]);
      return;
    }
    expect(accepted, JSON.stringify(sent)).toHaveLength(1);

    // The new Session's own intake, queue and turn. Only the Home that hands it the stored message is replaced.
    let receive: ((message: UserMessage) => unknown) | undefined;
    const state = createPermissionModeQueueState({ agentTargetKey: 'agent:happier.agent.codex/codex', initialPermissionMode: 'default',
      session: createMutableApiSessionClientFixture({ sessionId, metadata: createTestMetadata({}),
        overrides: { onUserMessage: handler => { receive = handler; }, createdHere: true, ownAccountId: accountId } }) });
    const crypto = { mode: 'e2ee' as const, ctx: { encryptionKey: secret, encryptionVariant: 'legacy' as const } };
    let seq = 0;
    const receiveMessage = (record: UserMessage, id: string, inputAdmissionReceipt: SessionInputAdmissionReceiptV1) => {
      const request = record.meta?.happierInputRequestV1 === undefined ? null : SessionInputRequestV1Schema.parse(record.meta.happierInputRequestV1);
      const meta = request ? withSessionInputAuthorityV1(record.meta, settleSessionInputRequestV1({ request, currentSessionPermissionCeiling: 'default', inputAdmissionReceipt })) : record.meta;
      seq += 1;
      handleSessionNewMessageUpdate({ ...crypto, sessionId, serverId, update: { id: `update-${seq}`, seq, createdAt: seq, body: { t: 'new-message', delivery: 'full' as const, sid: sessionId,
        message: { id: `committed-${seq}`, seq, localId: id, messageRole: 'user', inputAdmissionReceipt, content: sealSessionStoredContent({ ...crypto, payload: { ...record, meta } }), createdAt: seq, updatedAt: seq } } },
        receivedMessageIds: new Set(), lastObservedMessageSeq: seq - 1, lastObservedUserMessageSeq: seq - 1,
        emit: (event, message) => { if (event === 'user-message') receive!(UserMessageSchema.parse(message)); }, debug: () => {} });
    };
    const nextTurn = async () => await state.turnRequester.resolve((await state.messageQueue.waitForMessagesAndGetAsString())!.message);
    /** What an Agent's turn for this person gets for the owner's content, settings, outside accounts and sharing. */
    const refused = async (actionRequestAttributionV1: Awaited<ReturnType<typeof nextTurn>>) => {
      const reached: string[] = [];
      const executor = createActionExecutor(new Proxy({}, { get: (_target, port) => port === 'actionAutomations' ? createEmptyActionAutomationPort(accountId)
        : typeof port !== 'string' || ['interceptActionExecution', 'observeActionExecution', 'getCurrentWorkspaceWrites', 'readActionApprovalProfileId', 'readSessionApprovalConsents', 'runActionOperation'].includes(port) ? undefined
        : port === 'readActionsSettings' ? () => ActionsSettingsV1Schema.parse({ v: 1 })
        : async () => { reached.push(port); return { ok: false, errorCode: 'reached', error: 'reached' }; } }) as ActionExecutorDeps);
      const answers: Record<string, boolean> = {};
      for (const [id, value] of [['prompts.library.list', {}], ['settings.set', { anchor: 'usage.coachPreferences', value: {} }], ['connectedServices.pools.selection.get', {}],
        ['scm.remote.push', { cwd: '/workspace' }], ['session.access.grant.set', { sessionId }]] as const) {
        const result = await executor.execute(id as ActionId, value, { surface: 'agent', authority: 'account_automation', serverId, runtimeAccountId: accountId,
          defaultSessionId: sessionId, defaultSessionMachineId: machineId, actionRequestId: id, bypassApprovals: true,
          actionCaller: { kind: 'session', sessionId, starterDepth: 1, turnDepth: 0 }, ...(actionRequestAttributionV1 ? { actionRequestAttributionV1 } : {}) });
        answers[id] = !result.ok && result.errorCode === 'permission_denied' && /Ask the Session owner to send this request/u.test(result.error);
      }
      return answers;
    };
    const all = (value: boolean) => ({ 'prompts.library.list': value, 'settings.set': value, 'connectedServices.pools.selection.get': value, 'scm.remote.push': value, 'session.access.grant.set': value });

    receiveMessage(accepted[0]!, acceptedLocalIds[0]!, { v: 1, issuer: 'authenticatedMachine' });
    const first = await nextTurn();
    expect(first).toMatchObject({ requester: { serverId, accountId: 'guest' } });
    expect(await refused(first)).toEqual(all(true));
    // Work the Agent goes on with by itself, and a Session it follows that ended and names nobody.
    expect(await refused(state.turnRequester.limit(first)!.person)).toEqual(all(true));
    const wake = async () => await state.turnRequester.resolve({ text: '', localId: 'follow-wake', hostContextOnly: {} as never });
    expect(await refused(await wake())).toEqual(all(true));

    receiveMessage(UserMessageSchema.parse({ role: 'user', content: { type: 'text', text: 'Go on.' }, meta: { happierProvenanceV1: { v: 1, kind: 'happierApp', actor: { kind: 'owner' } } } }),
      'owner-message', { v: 1, issuer: 'authenticatedAccount', actorAccountId: accountId, sessionRelationship: 'owner' });
    expect(await refused(await nextTurn())).toEqual(all(false));
    expect(await refused(await wake())).toEqual(all(false));
  });
  it.each(['ui', 'voice'] as const)('keeps causal permission authority for an existing %s Session send', async surface => {
    const { credentials, accept, accepted, acceptedLocalIds } = installHomeBoundary('e2ee');
    const deps = createCliActionDeps({ token, credentials, sessionId: 'cli-global', mode: 'e2ee', ctx: null, serverId,
      machineAdmissionTransport: async request => { accept(request.content, request.localId); return { status: 'accepted', localId: request.localId }; } });
    const result = await deps.sessionSendMessage({ sessionId, localId, message: 'Existing Session authority', requestedAction: { v: 1, kind: 'enqueue' },
      context: { surface, callerSurface: surface, authority: 'present_user', callerPermissionMode: 'default', serverId,
        runtimeAccountId: accountId, actionCaller: { kind: 'host' } }, callerSurface: surface, actionCaller: { kind: 'host' } });
    expect(result, JSON.stringify(result)).toMatchObject({ status: 'accepted', localId });
    expect(accepted.length, JSON.stringify({ result, accepted: accepted.length, acceptedLocalIds: acceptedLocalIds })).toBe(1);
    expect(accepted[0], JSON.stringify(accepted[0])).toBeDefined();
    const request = SessionInputRequestV1Schema.parse(accepted[0]?.meta?.happierInputRequestV1);
    expect(request.actionRequestAttributionV1).toMatchObject({ requestRef: localId,
      requester: { accountId, serverId }, persona, origin: null });
    expect(request.producer).toBe(surface === 'ui' ? 'happierApp' : 'voiceInput');
    expect(request.permission).toEqual({});
  });

  it.each([
    { effect: 'send', author: 'agent', actionId: 'session.message.send', producer: 'sessionAction' },
    { effect: 'send', author: 'person', actionId: 'session.message.send', producer: 'happierApp' },
    { effect: 'start', author: 'agent', actionId: 'session.spawn_new', producer: 'sessionAction' },
    { effect: 'start', author: 'person', actionId: 'session.spawn_new', producer: 'happierApp' },
  ] as const)('attributes App $effect input to its $author author', async ({ effect, author, actionId, producer }) => {
    const { credentials, accept, accepted } = installHomeBoundary('e2ee');
    const askingSessionId = 'asking-session';
    const target = { kind: 'machine', machineId } as const;
    const custodianAccountId = author === 'agent' ? 'machine-owner' : accountId;
    const spawnResult = { type: 'success', disposition: 'created', sessionId, executionTarget: { serverId, machineId },
      organizationPlacement: { folderId: null, tagIds: [] }, initialInput: { status: 'accepted', localId } } as const;
    const message = 'Please answer.';
    const actionArgs = effect === 'send' ? { sessionId, localId, message, reply: 'wait' }
      : { creationKey: localId, executionTarget: { serverId, machineId: target.machineId },
        directory: { kind: 'path', path: '/workspace' },
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
        initialInput: { text: message } };
    const askingCause = materializeActionRequestAttributionV1({
      requestRef: 'asking-turn-input', requester: { serverId, accountId },
      persona: { serverId, sessionId: askingSessionId }, origin: null,
    });
    let request: ApprovalRequest = ApprovalRequestV2Schema.parse({
      v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1,
      createdBy: { surface: 'agent', sessionId: askingSessionId },
      requestedSurface: 'agent', actionId, actionArgs,
      summary: 'Agent input', approval: { flow: 'deferred', result: 'required' },
      deciderRequirement: 'person',
      preview: effect === 'send' ? { requesterAppSessionAccess: true } : {
        requesterCredentialDisclosure: { disposition: 'ordinary_requester', accountId, machineId: target.machineId },
      },
      executionOriginV1: { v: 1, authority: 'account_automation', surface: 'agent',
        serverId,
        serverIdentityId: serverId, accountId, actionId, requestId: 'asking-action', actionRequestAttributionV1: askingCause,
        caller: { kind: 'session', sessionId: askingSessionId, starterDepth: 0, turnDepth: 0 },
        sessionId, machineId: effect === 'start' ? target.machineId : 'asking-machine', requesterSessionMachineId: 'asking-machine',
        target: effect === 'send' ? { kind: 'session', sessionId } : target },
    });
    const installation = tweetnacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(69));
    const authentication = { kind: 'account', tokenEpoch: 0 } as const;
    const binding = { serverIdentityId: serverId, accountId, authentication, actionId,
      requestId: 'asking-action', target };
    const material = { type: 'dataKey', machineKey: secret } as const;
    const authorization = { v: 1 as const, token: 'home-issued-input-authorization', binding: {
      ...binding, custodianAccountId, machineId, installationId: 'installed-machine',
      requestEnvelopeDigest: accountAuthorization.binding.requestEnvelopeDigest, accountEncryptionMode: 'e2ee' as const,
    } };
    const admit = async (text: string, context: Parameters<NonNullable<ActionExecutorDeps['sessionSendMessage']>>[0]['context'],
      callerSurface: typeof context.surface) => {
      expect(context).toMatchObject({ surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } });
      const firstInput = effect === 'start' ? buildSessionSpawnInitialInputAdmissionForLocalIdV1({
        actionCaller: { kind: 'host' }, callerSurface, callerAuthority: context.authority, localId,
        actionRequestAttributionV1: context.actionRequestAttributionV1,
      }) : undefined;
      const sent = await sendSessionMessage({
        credentials, idOrPrefix: sessionId, targetMachineId: machineId, expectedSessionAddress: persona,
        localId, message: text, wait: false, timeoutMs: 30_000,
        ...(effect === 'send' ? { replyIntent: { mode: 'wait' } } : {}),
        inputAdmission: firstInput?.inputAdmission
          ?? buildTrustedHostSessionInputAdmissionV1(callerSurface, context.actionRequestAttributionV1),
        executionAuthority: context.authority, callerInputAuthorization: context.externalActionExecutionAuthorization,
        machineAdmissionTransport: async admission => {
          accept(admission.content, admission.localId);
          return { status: 'accepted', localId: admission.localId };
        },
      });
      expect(sent, JSON.stringify(sent)).toMatchObject({ ok: true, admissionResult: { status: 'accepted', localId } });
      return sent.admissionResult!;
    };
    const actionAutomations = createEmptyActionAutomationPort(accountId);
    const receiver = createActionExecutor({
      actionAutomations,
      sessionSendMessage: input => admit(input.message, input.context, input.callerSurface ?? undefined),
      sessionSpawnNew: async input => {
        if (!input.context || !input.initialInput) throw new Error('Missing admitted Start input');
        await admit(input.initialInput.text, input.context, input.callerSurface ?? undefined);
        return spawnResult;
      },
    });
    const forward = async (context: Parameters<NonNullable<ActionExecutorDeps['sessionSendMessage']>>[0]['context'],
      input: unknown) => {
      const invocation = projectExternalActionRequesterInvocationV1({
        actionId, context, account: { accountId, serverId, serverIdentityId: serverId }, target,
      });
      if (!invocation) throw new Error('Missing Account invocation');
      expect(invocation).toMatchObject({ authority: 'present_user', caller: { kind: 'host' } });
      const requestEnvelope = sealExternalActionRequestV2({
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
        binding, material, input, randomBytes: tweetnacl.randomBytes,
        projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
      });
      const result = await executeExternalAction({ receivingCustody: testAccountActionCustody, actionId, envelope: requestEnvelope,
        principal: { accountId, authority: 'present_user', authentication }, localRootInvocation: invocation,
        currentMachineId: machineId, currentServerId: serverId, currentInstallationId: 'installed-machine',
        executionAuthorization: { ...authorization, binding: { ...authorization.binding,
          requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(requestEnvelope) } },
        externalActionMachineRequestPrivateKey: installation.secretKey,
        resolveEncryption: async () => ({ serverIdentityId: serverId, material }),
        verifyExecutionAuthorization: async () => true,
        resolveTarget: createDaemonExternalActionTargetResolver({ credentials, serverApiUrl: resolveServerHttpBaseUrl() }),
        executor: receiver,
      });
      if (result.kind !== 'response') throw new Error(`Missing private execution receipt: ${JSON.stringify(result)}`);
      const execution = openExternalActionResponseV2({ envelope: result.response, binding, material, request: requestEnvelope });
      if (!execution) throw new Error('Invalid private execution response');
      return execution.ok ? execution.result : execution;
    };
    const app = createActionExecutor({
      actionAutomations,
      approvalsGet: async () => request,
      approvalsUpdate: async ({ request: next }) => { request = next; return { ok: true }; },
      isApprovalExecutionOriginCurrent: async () => true,
      sessionSendMessage: async input => input.sessionId === askingSessionId ? { status: 'accepted', localId: input.localId }
        : forward(input.context, input.authoredInput),
      sessionSpawnNew: input => forward(input.context, input.admittedInput),
    });
    const appContext = { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
      runtimeAccountId: accountId, serverId, serverIdentityId: serverId } as const;
    const result = author === 'agent' ? await app.execute('approval.request.decide', { artifactId: 'input-ask', decision: 'approve' }, appContext)
      : await app.execute(actionId, actionArgs, appContext);
    expect(result, JSON.stringify(result)).toMatchObject(author === 'agent'
      ? { ok: true, result: { status: 'executed', execution: { ok: true } } } : { ok: true });
    expect(accepted).toHaveLength(1);
    const inputRequest = SessionInputRequestV1Schema.parse(accepted[0]?.meta?.happierInputRequestV1);
    const provenance = settleSessionMessageProvenanceV1({ request: inputRequest,
      requestedProvenance: accepted[0]?.meta?.happierProvenanceV1, inputAdmissionReceipt: { v: 1, issuer: 'authenticatedMachine' } });
    expect([inputRequest.producer, provenance.kind, isAuthoritativeHumanSessionFollowMessageV1({ provenance })])
      .toEqual([producer, author === 'agent' ? 'host' : 'happierApp', author === 'person']);
    expect(inputRequest.actionRequestAttributionV1).toMatchObject({
      requestRef: localId, requester: { serverId, accountId }, persona, origin: null,
    });
  });

  it.each((['e2ee', 'plain'] as const).flatMap(mode => (['cli', 'ui', 'voice'] as const).map(surface => ({ mode, surface }))))('attributes an admitted shared Machine $surface $mode send to its authenticated Account rather than the custodian', async ({ mode, surface }) => {
    const { credentials, accept, accepted } = installHomeBoundary(mode);
    expect(await sendSessionMessage({ credentials, idOrPrefix: sessionId, localId, expectedSessionAddress: persona,
      message: 'A shared Machine is not the sending person', wait: false, timeoutMs: 30_000,
      inputAdmission: buildTrustedHostSessionInputAdmissionV1(surface), callerInputAuthorization: {
        ...accountAuthorization, binding: { ...accountAuthorization.binding, accountEncryptionMode: mode },
      },
      machineAdmissionTransport: async request => { accept(request.content, request.localId); return { status: 'accepted', localId: request.localId }; },
    })).toMatchObject({ ok: true });
    expect(accepted[0]).toMatchObject({ meta: { happierInputRequestV1: { actionRequestAttributionV1: {
      requester: { serverId, accountId },
    } } } });
  });

  it.each([
    ...(['cli', 'ui', 'voice', 'rpc'] as const).map(surface => ({ surface, apiToken: true })),
    { surface: 'rpc' as const, apiToken: false },
  ])('does not promote an unattended $surface Account into an original human requester (API token: $apiToken)', async ({ surface, apiToken }) => {
    const { credentials, accept, accepted } = installHomeBoundary('e2ee');
    const { authentication: _authentication, ...binding } = accountAuthorization.binding;
    expect(await sendSessionMessage({ credentials, idOrPrefix: sessionId, localId, expectedSessionAddress: persona,
      message: 'Unattended input', wait: false, timeoutMs: 30_000,
      inputAdmission: buildSessionSpawnInitialInputAdmissionForLocalIdV1({ actionCaller: { kind: 'host' },
        callerSurface: surface, callerAuthority: apiToken ? 'present_user' : 'account_automation', localId }).inputAdmission,
      executionAuthority: apiToken ? 'present_user' : 'account_automation',
      ...(apiToken ? { callerInputAuthorization: {
        ...accountAuthorization, binding: { ...binding, principalId: 'api-principal', credentialId: 'api-credential',
          grant: API_TOKEN_FULL_GRANT_V1 },
      } } : {}),
      machineAdmissionTransport: async request => { accept(request.content, request.localId); return { status: 'accepted', localId: request.localId }; },
    })).toMatchObject({ ok: true });
    const request = SessionInputRequestV1Schema.parse(accepted[0]?.meta?.happierInputRequestV1);
    expect(request.actionRequestAttributionV1).toBeUndefined();
    const inputAdmissionReceipt = { v: 1, issuer: 'authenticatedMachine' } as const;
    const inputAuthority = settleSessionInputRequestV1({ request, inputAdmissionReceipt,
      currentSessionPermissionCeiling: 'default' });
    const cause = deriveSessionInputActionRequestAttributionV1({ requestRef: localId, persona, origin: null,
      messageRole: 'user', inputAdmissionReceipt, inputAuthority });
    expect(cause).toMatchObject({ requester: null });
    let cards = 0;
    const danger = createActionExecutor({ approvalsCreate: async () => { cards++; return { artifactId: 'forbidden' }; } });
    expect(await danger.execute('mcp.servers.test', { t: 'byId', serverId: 'mcp-server', machineId, directory: '/workspace' },
      { surface: 'agent', authority: 'account_automation', runtimeAccountId: accountId, serverId,
        defaultSessionId: sessionId, actionRequestAttributionV1: cause }))
      .toMatchObject({ ok: false, errorCode: 'approval_requester_unavailable' });
    expect(cards).toBe(0);
  });

  it.each((['requester', 'request', 'persona', 'credential', 'foreign-machine'] as const)
    .flatMap(mismatch => (['cli', 'ui'] as const).map(surface => ({ mismatch, surface }))))('refuses a mismatched $mismatch on $surface before admitting input', async ({ mismatch, surface }) => {
    const { credentials, accept, accepted } = installHomeBoundary('e2ee');
    const admission = buildTrustedHostSessionInputAdmissionV1(surface);
    const cause = { requestRef: mismatch === 'request' ? 'forged-input' : localId,
      requester: { serverId, accountId: mismatch === 'requester' ? 'machine-owner' : accountId },
      persona: mismatch === 'persona' ? { serverId, sessionId: 'foreign-session' } : persona, origin: null };
    const result = await sendSessionMessage({ credentials, idOrPrefix: sessionId, localId,
      expectedSessionAddress: persona, message: 'Untrusted attribution', wait: false, timeoutMs: 30_000,
      inputAdmission: { ...admission, request: { ...admission.request, actionRequestAttributionV1: cause } },
      ...(mismatch === 'credential' ? { callerInputAuthorization: { ...accountAuthorization,
        binding: { ...accountAuthorization.binding, accountId: 'another-account' } } } : {}),
      ...(mismatch === 'foreign-machine' ? { targetMachineId: 'another-accounts-machine' } : {}),
      machineAdmissionTransport: async request => { accept(request.content, request.localId); return { status: 'accepted', localId: request.localId }; },
    });
    expect(result).toMatchObject({ ok: false, code: 'admission_rejected', admissionResult: {
      status: 'rejected', code: mismatch === 'foreign-machine' ? 'session_input_target_unavailable' : 'session_input_untrusted_assertion',
    } });
    expect(accepted).toEqual([]);
  });

  it('keeps persisted missing and malformed Machine attribution fail-closed without creating a card', async () => {
    let cards = 0;
    const danger = createActionExecutor({ approvalsCreate: async () => { cards++; return { artifactId: 'forbidden' }; } });
    const legacy = settleSessionInputRequestV1({ request: buildTrustedHostSessionInputAdmissionV1('cli').request,
      currentSessionPermissionCeiling: 'default', inputAdmissionReceipt: { v: 1, issuer: 'authenticatedMachine' } });
    for (const inputAuthority of [legacy, { ...legacy, actionRequestAttributionV1: { requester: { accountId: 'forged' } } }]) {
      const cause = deriveSessionInputActionRequestAttributionV1({ requestRef: localId, persona, origin: null,
        messageRole: 'user', inputAdmissionReceipt: { v: 1, issuer: 'authenticatedMachine' }, inputAuthority });
      const bridge = createActionToolExecutorBridge({ surface: 'agent',
        resolveActiveTurnPermissionWitness: () => ({ turnId: 'legacy-turn', inputId: localId,
          actionRequestAttributionV1: cause }),
        executor: { execute: (id, input, context) => danger.execute(id, input, {
          ...context, serverId, runtimeAccountId: accountId,
        }) },
      });
      expect(await bridge.executeActionByToolName('action_execute', { actionId: 'mcp.servers.test',
        input: { t: 'byId', serverId: 'mcp-server', machineId, directory: '/workspace' } }, sessionId))
        .toMatchObject({ ok: false, errorCode: 'approval_requester_unavailable' });
    }
    expect(cards).toBe(0);
  });
});
