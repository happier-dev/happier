import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { ExternalActionExecutionAuthorizationV1Schema, ExternalActionRequestEnvelopeV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { createActionExecuteFailureError, type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { refuseAgentActionWithoutRequesterSignInV1 } from '@happier-dev/protocol/auth/restrictedMachineCredentialScope';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { createProjectSessionRuntimeFixture } from '@/daemon/testkit/projectSessionRuntimeFixture';
import { admitRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { retainVerifiedExternalActionRequester } from '@/daemon/agentIsolation/verifiedExternalActionRequester';
import { decodeBase64 } from '@/api/encryption';
import { createCapabilitiesService } from '@/capabilities/service';
import { executionRunsCapability } from '@/capabilities/registry/toolExecutionRuns';
import { CHECKLIST_IDS } from '@/capabilities/checklistIds';
import { createCliExecutionRunActionDeps, type CliExecutionRunHost } from './executionRuns';
import { createCliMachineActionTransport } from './machineTransport';
import { createSessionRpcAuthority } from '@/session/transport/cliActionTransport';
import { enableLocalSessionRpcCalls, registerLocalSessionRpcTarget } from '@/session/transport/rpc/localSessionRpcChannel';
import type { CliActionDepsParams } from './types';
import type { ActionExecutorDeps } from '@happier-dev/protocol/actions';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { createCliActionDeps } from '../createCliActionDeps';
import { createAccountEncryptionCurrentnessRequestFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import axios from 'axios';
import { RpcError, RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import type { RpcActionExecutorContext } from '@/rpc/handlers/_actionDispatchAdapter';

const { callSessionRpc } = vi.hoisted(() => ({ callSessionRpc: vi.fn() }));
// Session RPC is the process/network boundary; preserve its neighboring helpers.
vi.mock('@/session/transport/rpc/sessionRpc', async importOriginal => ({
  ...await importOriginal<typeof import('@/session/transport/rpc/sessionRpc')>(), callSessionRpc,
}));

const requirement = { detachedScope: true, startAndWait: false, exactInputResults: true,
  runScopedAgentBindings: false, secretReferenceOverlay: false };

async function fixture(
  actionId: 'scm.diffSummary.generate' | 'session.delete' = 'scm.diffSummary.generate',
  readSession?: CliExecutionRunHost['resolveTransportForSession'],
) {
  const home = await createProjectSessionRuntimeFixture({ serverId: 'session-home', serverUrl: 'https://session-home.test' });
  const target = { kind: 'machine', machineId: 'machine' } as const;
  const envelope = ExternalActionRequestEnvelopeV1Schema.parse({ v: 1, requestId: randomUUID(), target, input: {} });
  const requester = await admitRequesterAccountActionContext({
    authorization: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'fixture-admitted-root', binding: {
      accountId: 'requester', custodianAccountId: 'requester', authentication: { kind: 'account', tokenEpoch: 1 },
      accountEncryptionMode: 'plain', serverIdentityId: 'session-home', machineId: 'machine',
      installationId: home.installation.installationId, actionId,
      requestId: envelope.requestId, target, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
    } }), credentials: home.bootstrap.credentials, serverId: 'session-home', serverIdentityId: 'session-home',
    serverHttpBaseUrl: 'https://session-home.test', isCurrent: async () => home.isHomeCurrent(),
  });
  if (!requester) throw new Error('Fixture requester admission failed');
  onTestFinished(() => requester.dispose());
  const service = createCapabilitiesService({ capabilities: [executionRunsCapability],
    checklists: { [CHECKLIST_IDS.NEW_SESSION]: [], [CHECKLIST_IDS.MACHINE_DETAILS]: [] },
    buildContext: async () => { throw new Error('Preflight must not discover native capabilities'); } });
  // Installed Machine invocation is the transport boundary; keep the real
  // authority guard and the real capability descriptor producer beneath it.
  const invoke = vi.fn<NonNullable<CliActionDepsParams['machineActionDirectTargetTransport']>['invoke']>(async method => {
    if (method !== RPC_METHODS.CAPABILITIES_DESCRIBE) throw new Error('Unexpected Machine effect');
    return service.describe();
  });
  const params: CliActionDepsParams = { token: home.bootstrap.credentials.token, credentials: home.bootstrap.credentials,
    sessionId: 'cli-global', mode: 'plain', ctx: null, serverId: 'session-home', serverIdentityId: 'session-home', serverHttpBaseUrl: 'https://session-home.test',
    externalActionMachineInstallationId: home.installation.installationId,
    externalActionMachineRequestPrivateKey: decodeBase64(home.installation.privateKey, 'base64url'),
    machineActionDirectTargetTransport: { machineId: 'machine', invoke } };
  const unreachable = () => { throw new Error('An admitted exact target must not be reselected'); };
  const host: CliExecutionRunHost = { ...createCliMachineActionTransport(params),
    sessionRpcAuthority: createSessionRpcAuthority(params),
    resolveTransportForSession: readSession ?? unreachable, readCurrentMachineControlIdentity: unreachable,
    readTransportSessionOwnerMetadata: unreachable, resumeInactiveSessionTransport: unreachable,
    readApprovalProfile: async () => { throw new Error('This preflight chooses no approval profile'); },
    readReviewRecord: unreachable,
    normalizeStringValue: value => typeof value === 'string' && value.trim() ? value.trim() : null,
    isExecutionRunActionAbort: (error, signal) => Boolean(signal?.aborted || error instanceof Error && error.name === 'AbortError'),
    executionRunActionFailure: (code, _message, details) => ({ ok: false, errorCode: code, error: code,
      ...(details === undefined ? {} : { details }) }),
  };
  const options = { exactMachineId: 'machine', authority: 'account_automation',
    serverId: 'session-home', externalActionExecutionAuthorization: requester.authorization, externalActionTarget: target } satisfies NonNullable<Parameters<NonNullable<ActionExecutorDeps['executionRunCheckProtocolV2']>>[2]>;
  return { deps: createCliExecutionRunActionDeps(params, host).actionDeps, invoke, options, params };
}

describe('signed exact Execution Run preflight', () => {
  afterEach(() => { callSessionRpc.mockReset(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

  it.each(['plain', 'e2ee'] as const)('describes the admitted computer for a guest’s attached Review with %s encryption', async accountEncryptionMode => {
    // The guest owns the Session. Home hides it from the computer's installed Account.
    const readSession = vi.fn<CliExecutionRunHost['resolveTransportForSession']>(async () => ({ ok: false, code: 'session_not_found' }));
    const { deps, options, invoke, params } = await fixture(undefined, readSession);
    const sessionId = 'guest-session';
    const { serverId } = options;
    const isCurrent = async () => true;
    // Substitute the authorization already opened by the receiving daemon's ingress.
    const authorization = retainVerifiedExternalActionRequester({ isCurrent, authorization: {
      ...ExternalActionExecutionAuthorizationV1Schema.parse({ ...options.externalActionExecutionAuthorization, binding: {
        ...options.externalActionExecutionAuthorization.binding,
        actionId: 'review.start', accountId: 'guest', custodianAccountId: 'requester', accountEncryptionMode,
        ...(accountEncryptionMode === 'e2ee' ? { restrictedReviewStartCodec: true } : {}),
      } }),
      requesterHttpProjection: { accountId: 'guest', accountEncryptionMode, admittedSessionId: sessionId,
        serverId, serverIdentityId: serverId, serverHttpBaseUrl: params.serverHttpBaseUrl!, isCurrent,
        createRequestHeaders: async () => ({ authorization: 'Bearer fixture-scoped-token' }) },
    } });
    const machineAdmission = { actorAccountId: 'guest', custodianAccountId: 'requester', machineId: 'machine',
      installationId: authorization.binding.installationId, role: 'manage', encryptionMode: accountEncryptionMode } as const;
    const attachedRequirement = { detachedScope: false, startAndWait: false, exactInputResults: false,
      runScopedAgentBindings: true, secretReferenceOverlay: false };
    const attached = { authority: 'present_user', serverId, externalActionExecutionAuthorization: authorization,
      externalActionTarget: { kind: 'session', sessionId }, runtimeAccountContext: {
        surface: 'rpc', authority: 'present_user', serverId, machineAdmission, verifyMachineAdmissionCurrent: isCurrent,
      } } as const;
    await expect(deps.executionRunCheckProtocolV2?.(sessionId, attachedRequirement, attached))
      .resolves.toEqual({ ok: true, exactMachineId: 'machine' });
    expect(readSession).not.toHaveBeenCalled();
    await expect(deps.executionRunCheckProtocolV2?.('another-session', attachedRequirement, attached))
      .resolves.toMatchObject({ ok: false, errorCode: 'execution_run_target_unavailable' });
    expect(invoke).toHaveBeenCalledOnce();

    // Register the guest's private route. Only substitute the Session RPC process boundary.
    const guestToken = `fixture.${Buffer.from(JSON.stringify({ sub: 'guest' })).toString('base64url')}.signature`;
    enableLocalSessionRpcCalls();
    const retire = await registerLocalSessionRpcTarget({ sessionId, credentialToken: guestToken,
      rpcCalls: false, admittedStarts: { reviewAccountId: 'guest' }, handleRequest: async () => ({}),
      cancelRequest: () => {}, readTrustedCaller: async () => null });
    onTestFinished(retire);
    const onStartMachine = vi.fn();
    const run = { runId: 'guest-review-run', callId: 'guest-review-call', sidechainId: 'guest-review-call' };
    callSessionRpc.mockResolvedValue(run);
    await expect(deps.executionRunStart(sessionId, { instructions: 'Review the checkout.', intent: 'review' },
      { ...attached, onStartMachine })).resolves.toMatchObject({ ok: true, data: run });
    expect(callSessionRpc).toHaveBeenCalledWith(expect.objectContaining({
      method: `${sessionId}:${SESSION_RPC_METHODS.EXECUTION_RUN_START}`, hostPid: process.pid,
      localActionContext: expect.objectContaining({ admittedSessionRunStarter: { sessionId, accountId: 'guest' } }),
    }));
    expect(onStartMachine).toHaveBeenCalledExactlyOnceWith('machine');
  });

  it('keeps signed Session deletion on the admitted Machine when the Session view omits placement', async () => {
    const { params, options } = await fixture('session.delete');
    const sessionId = 'c123456789012345678901234';
    const homeRead = vi.mocked(axios.get).getMockImplementation();
    if (!homeRead) throw new Error('Fixture Home adapter is unavailable');
    vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
      if (new URL(String(url)).pathname === `/v2/sessions/${sessionId}`) {
        return { status: 200, data: { session: createSessionRecordFixture({ id: sessionId, active: false,
          encryptionMode: 'plain', dataEncryptionKey: null, metadata: '{}' }) } };
      }
      return homeRead(url, config);
    });
    const deps = createCliActionDeps({ ...params, machineActionDirectTargetTransport: { machineId: 'machine',
      invoke: async () => { throw new Error('Delete must use the native Session transport'); },
      sessionDelete: async ({ deleteFromHome }) => deleteFromHome(async () =>
        ({ ok: false, errorCode: 'session_directory_unavailable', error: 'session_directory_unavailable' })),
    } });
    const result = await deps.sessionDelete!({ input: { sessionId }, context: {
      surface: 'rpc', authority: 'present_user', serverId: 'session-home',
      externalActionExecutionAuthorization: options.externalActionExecutionAuthorization,
      externalActionTarget: options.externalActionTarget,
    }, deleteFromHome: async beforeDelete => await beforeDelete?.() ?? { ok: true, result: { success: true } } });
    expect(result).toMatchObject({ ok: false, errorCode: 'session_directory_unavailable' });
  });

  it('prepares the managed directory for a guest’s exact retained encrypted Session', async () => {
    const { params, options } = await fixture('session.delete');
    const sessionId = 'c123456789012345678901234';
    const root = ExternalActionExecutionAuthorizationV1Schema.parse({ ...options.externalActionExecutionAuthorization,
      binding: { ...options.externalActionExecutionAuthorization.binding, custodianAccountId: 'owner', accountEncryptionMode: 'e2ee' } });
    const credentials = params.credentials!;
    const accountCurrentness = createAccountEncryptionCurrentnessRequestFixture({ ...credentials,
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(11) } });
    const homeRead = vi.mocked(axios.get).getMockImplementation();
    if (!homeRead) throw new Error('Fixture Home adapter is unavailable');
    vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
      const path = new URL(String(url)).pathname;
      if (path === '/v1/account/encryption/currentness') return accountCurrentness();
      if (path === `/v2/sessions/${sessionId}`) {
        return { status: 200, data: { session: createSessionRecordFixture({ id: sessionId, active: false, encryptionMode: 'e2ee' }) } };
      }
      return homeRead(url, config);
    });
    const requester = await admitRequesterAccountActionContext({ authorization: root, credentials, isCurrent: async () => true,
      serverId: 'session-home', serverIdentityId: 'session-home', serverHttpBaseUrl: 'https://session-home.test' });
    if (!requester) throw new Error('Guest sign-in should admit the request without Account keys');
    onTestFinished(() => requester.dispose());
    const context: RpcActionExecutorContext = { surface: 'rpc', authority: 'present_user', serverId: 'session-home',
      externalActionExecutionAuthorization: requester.authorization, externalActionTarget: options.externalActionTarget,
      // The daemon supplies its retained Session custody, which carries a Session key only.
      openRequesterSessionHere: async id => id === sessionId ? {
        material: { mode: 'e2ee', dataEncryptionKey: new Uint8Array(32).fill(44) }, stoppedByPerson: true,
        directory: '/managed', directoryKind: 'managed' as const,
        readProjectWorkspace: async () => { throw new Error('Deletion should not read a Project'); },
      } : undefined,
    };
    const deleteFromHome = vi.fn(async () => ({ ok: true as const, result: { success: true } }));
    const deps = createCliActionDeps({ ...params, machineActionDirectTargetTransport: { machineId: 'machine',
      invoke: async () => { throw new Error('Delete must use the native Session transport'); },
      sessionDelete: async ({ input, sessionMetadata }) => ({ ok: false, errorCode: 'session_directory_unavailable',
        error: 'session_directory_unavailable', details: { sessionId: input.sessionId, sessionMetadata } }),
    } });
    await expect(deps.sessionDelete!({ input: { sessionId }, context, deleteFromHome })).resolves.toMatchObject({
      ok: false, errorCode: 'session_directory_unavailable', details: { sessionId,
        sessionMetadata: { sessionDirectoryV1: { v: 1, kind: 'managed' } } },
    });
    expect(deleteFromHome).not.toHaveBeenCalled();
  });

  it('deletes detached history through the original session delete Action on its exact Machine', async () => {
    const { deps, invoke, options } = await fixture('session.delete');
    invoke.mockResolvedValueOnce({ success: true });
    const input = { machineId: 'machine', runId: 'retained-run' };
    await expect(deps.detachedSessionDelete?.({ input, context: {
      surface: 'agent', authority: options.authority, serverId: options.serverId,
      externalActionExecutionAuthorization: options.externalActionExecutionAuthorization, externalActionTarget: options.externalActionTarget,
    } })).resolves.toEqual({ success: true });
    expect(invoke).toHaveBeenCalledWith('session.delete', input, expect.anything());
    expect(callSessionRpc).not.toHaveBeenCalled();
  });

  it('starts an attached SCM child through the public Run Action with its signed root', async () => {
    const { params, options, invoke } = await fixture();
    const homeRead = vi.mocked(axios.get).getMockImplementation();
    if (!homeRead) throw new Error('Fixture Home adapter is unavailable');
    vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
      if (new URL(String(url)).pathname === '/v2/sessions/source-session') {
        return { status: 200, data: { session: createSessionRecordFixture({ id: 'source-session', active: true,
          machineId: 'machine', encryptionMode: 'plain', dataEncryptionKey: null,
          metadata: JSON.stringify({ machineId: 'machine' }) }) } };
      }
      return homeRead(url, config);
    });
    callSessionRpc.mockResolvedValue({ runId: 'signed-attached-run', callId: 'attached-call', sidechainId: 'attached-call' });
    const result = await createActionExecutor(createCliActionDeps(params)).execute('execution.run.start', {
      sessionId: 'source-session', intent: 'delegate', backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
      instructions: 'Summarize the captured comparison.', localInputId: 'scm-summary-input',
      permissionMode: 'read_only', retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response',
    }, { surface: 'rpc', authority: 'present_user', serverId: 'session-home', executionRunTargetMachineId: 'machine',
      externalActionExecutionAuthorization: options.externalActionExecutionAuthorization,
      externalActionTarget: options.externalActionTarget });
    expect(result).toMatchObject({ ok: true, result: { runId: 'signed-attached-run' } });
    expect(invoke.mock.calls.filter(([method]) => method === RPC_METHODS.CAPABILITIES_DESCRIBE)).toHaveLength(1);
    expect(callSessionRpc).toHaveBeenCalledWith(expect.objectContaining({
      method: `source-session:${SESSION_RPC_METHODS.EXECUTION_RUN_START}`,
      request: expect.objectContaining({ localInputId: 'scm-summary-input' }),
    }));
  });

  it.each(['source-session', null])('admits the signed SCM root for Session %s without native discovery', async sessionId => {
    const { deps, options, invoke } = await fixture();
    await expect(deps.executionRunCheckProtocolV2?.(sessionId, requirement, options))
      .resolves.toEqual({ ok: true, exactMachineId: 'machine' });
    expect(invoke).toHaveBeenCalledOnce();
    expect(invoke.mock.calls[0]?.[2]?.localActionContext?.externalActionExecutionAuthorization)
      .toBe(options.externalActionExecutionAuthorization);
  });

  it('retains the unsigned exact-target control', async () => {
    const { deps, invoke } = await fixture();
    await expect(deps.executionRunCheckProtocolV2?.(null, requirement, { exactMachineId: 'machine' }))
      .resolves.toEqual({ ok: true, exactMachineId: 'machine' });
    expect(invoke).toHaveBeenCalledOnce();
  });

  it('carries a non-retryable signed preflight refusal through the public Start result without creating a Run', async () => {
    const { params, options, invoke } = await fixture();
    await expect(createActionExecutor(createCliActionDeps(params)).execute('execution.run.start', {
      sessionId: null, intent: 'delegate', backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
      instructions: 'Must not start without target authority.', permissionMode: 'read_only',
      retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response',
    }, { surface: 'rpc', authority: 'present_user', serverId: 'session-home', executionRunTargetMachineId: 'machine',
      externalActionExecutionAuthorization: options.externalActionExecutionAuthorization }))
      .resolves.toMatchObject({ ok: false, errorCode: 'not_authenticated', failureCause: {
        phase: 'capabilities.describe', errorCode: 'not_authenticated',
      }, details: {
        executionRunPreflight: { phase: 'capabilities.describe', cause: { code: 'not_authenticated' } },
        executionRunStart: { runCreation: 'noRunCreated' },
      } });
    expect(invoke).not.toHaveBeenCalled();
    expect(callSessionRpc).not.toHaveBeenCalled();
  });

  it('refuses a wrong Home with its cause and preflight phase before invoking the Machine', async () => {
    const { deps, options, invoke } = await fixture();
    await expect(deps.executionRunCheckProtocolV2?.(null, requirement, { ...options, serverId: 'wrong-home' }))
      .resolves.toMatchObject({ ok: false, errorCode: 'server_scope_mismatch',
        details: { executionRunPreflight: { phase: 'capabilities.describe', cause: { code: 'server_scope_mismatch' } } } });
    expect(invoke).not.toHaveBeenCalled();
  });

  it('retains a typed transport refusal while excluding arbitrary exception content', async () => {
    const { deps, options, invoke } = await fixture();
    const failureCause = { phase: 'rpc.admission', errorClass: 'Error' as const,
      errorCode: RPC_ERROR_CODES.FORBIDDEN, httpStatus: null };
    invoke.mockRejectedValueOnce(Object.assign(new RpcError('private receiver content', RPC_ERROR_CODES.FORBIDDEN), { failureCause }));
    await expect(deps.executionRunCheckProtocolV2?.(null, requirement, options)).resolves.toEqual({
      ok: false, errorCode: RPC_ERROR_CODES.FORBIDDEN, error: RPC_ERROR_CODES.FORBIDDEN,
      failureCause,
      details: { executionRunPreflight: { phase: 'capabilities.describe', cause: { code: RPC_ERROR_CODES.FORBIDDEN } } },
    });
    invoke.mockRejectedValueOnce(Object.assign(new Error('private receiver content'), { code: 'private receiver code' }));
    await expect(deps.executionRunCheckProtocolV2?.(null, requirement, options)).resolves.toEqual({
      ok: false, errorCode: 'execution_run_target_unavailable', error: 'execution_run_target_unavailable',
      failureCause: { phase: 'capabilities.describe', errorClass: 'Error', errorCode: null, httpStatus: null },
      details: { executionRunPreflight: { phase: 'capabilities.describe', cause: { code: null } } },
    });
    expect(invoke).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['answers', (refusal: ActionExecuteFailure) => refusal, true],
    ['throws', (refusal: ActionExecuteFailure) => { throw createActionExecuteFailureError(refusal); }, false],
  ] as const)('keeps the requester refusal a Machine %s instead of calling its protocol or the Machine unavailable', async (_how, reply, sentence) => {
    const { deps, options, invoke } = await fixture();
    const refusal = refuseAgentActionWithoutRequesterSignInV1();
    invoke.mockImplementationOnce(async () => reply(refusal));
    await expect(deps.executionRunCheckProtocolV2?.(null, requirement, options)).resolves.toEqual({
      ok: false, errorCode: refusal.errorCode, error: sentence ? refusal.error : refusal.errorCode,
      failureCause: refusal.failureCause,
      details: { executionRunPreflight: { phase: 'capabilities.describe', cause: { code: null } } },
    });
  });

  it('keeps an untyped handler error as an unavailable target', async () => {
    const { deps, options, invoke } = await fixture();
    invoke.mockResolvedValueOnce({ error: 'private receiver content' });
    await expect(deps.executionRunCheckProtocolV2?.(null, requirement, options)).resolves
      .toMatchObject({ ok: false, errorCode: 'execution_run_target_unavailable', error: 'execution_run_target_unavailable' });
  });
});
