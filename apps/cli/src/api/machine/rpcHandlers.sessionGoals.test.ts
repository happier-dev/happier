import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import type { ActionExecutorDeps } from '@happier-dev/protocol/actions';
import { SESSION_USAGE_LIMIT_RECOVERY_ACTION_IDS_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';

import type { Credentials, StoredCredentials } from '@/persistence';
import type { RpcHandler, RpcHandlerContext, RpcHandlerRegistrar } from '../rpc/types';
import { createSessionRecordFixture, createSessionTransportResolverFixture } from '@/testkit/backends/sessionFixtures';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';

const routeMocks = vi.hoisted(() => ({
  routeSessionUsageLimitRecoveryWaitResumeEnable: vi.fn(),
  routeSessionUsageLimitRecoveryWaitResumeCancel: vi.fn(),
  routeSessionUsageLimitRecoveryCheckNow: vi.fn(),
  routeSessionUsageLimitRecoverySwitchAccountNow: vi.fn(),
}));
const qualifiedGroupApiMocks = vi.hoisted(() => ({
  read: vi.fn(),
}));

vi.mock('@/session/usageLimitRecoveryControls/sessionUsageLimitRecoveryControlRouter', () => ({
  routeSessionUsageLimitRecoveryWaitResumeEnable: routeMocks.routeSessionUsageLimitRecoveryWaitResumeEnable,
  routeSessionUsageLimitRecoveryWaitResumeCancel: routeMocks.routeSessionUsageLimitRecoveryWaitResumeCancel,
  routeSessionUsageLimitRecoveryCheckNow: routeMocks.routeSessionUsageLimitRecoveryCheckNow,
}));
vi.mock('@/session/usageLimitRecoveryControls/sessionUsageLimitRecoverySwitchAccountNow', () => ({
  routeSessionUsageLimitRecoverySwitchAccountNow: routeMocks.routeSessionUsageLimitRecoverySwitchAccountNow,
}));
vi.mock('@/api/client/qualifiedConnectedAccountApi', () => ({
  readQualifiedConnectedAccountGroupV4: qualifiedGroupApiMocks.read,
}));

import { registerMachineSessionGoalRpcHandlers } from './rpcHandlers.sessionGoals';

describe('rpcHandlers.sessionGoals', () => {
  const credentials: Credentials = {
    token: 'token-1',
    encryption: { type: 'legacy', secret: new Uint8Array(32) },
  };
  const tokenOnlyCredentials: StoredCredentials = {
    token: 'token-only',
    encryption: null,
  };

  let handlers: Map<string, (raw: unknown, context?: RpcHandlerContext) => Promise<unknown>>;
  let sessionGoalSet: Mock<NonNullable<ActionExecutorDeps['sessionGoalSet']>>;
  let sessionGoalClear: Mock<NonNullable<ActionExecutorDeps['sessionGoalClear']>>;
  let sessionGoalGet: Mock<NonNullable<ActionExecutorDeps['sessionGoalGet']>>;
  let sessionUsageLimitWaitResumeEnable: Mock<NonNullable<ActionExecutorDeps['sessionUsageLimitWaitResumeEnable']>>;
  let sessionUsageLimitWaitResumeCancel: Mock<NonNullable<ActionExecutorDeps['sessionUsageLimitWaitResumeCancel']>>;
  let sessionUsageLimitCheckNow: Mock<NonNullable<ActionExecutorDeps['sessionUsageLimitCheckNow']>>;
  let sessionUsageLimitSwitchAccountNow: Mock<NonNullable<ActionExecutorDeps['sessionUsageLimitSwitchAccountNow']>>;
  let sessionUsageLimitConsumeResetCredit: Mock<NonNullable<ActionExecutorDeps['sessionUsageLimitConsumeResetCredit']>>;
  let sessionVendorPluginCatalogList: Mock<NonNullable<ActionExecutorDeps['sessionVendorPluginCatalogList']>>;
  let sessionSkillCatalogList: Mock<NonNullable<ActionExecutorDeps['sessionSkillCatalogList']>>;
  let createCliActionDepsParams: unknown;
  let stageUsageLimitRecoveryMutation: Mock;

  beforeEach(() => {
    handlers = new Map();
    sessionGoalSet = vi.fn(async () => ({ ok: true }));
    sessionGoalClear = vi.fn(async () => ({ ok: true }));
    sessionGoalGet = vi.fn(async () => ({ workState: null }));
    sessionUsageLimitWaitResumeEnable = vi.fn(async () => ({ ok: true, recovery: { status: 'waiting' } }));
    sessionUsageLimitWaitResumeCancel = vi.fn(async () => ({ ok: true, recovery: { status: 'cancelled' } }));
    sessionUsageLimitCheckNow = vi.fn(async () => ({ ok: true, status: 'waiting' }));
    sessionUsageLimitSwitchAccountNow = vi.fn(async () => ({ ok: true, status: 'waiting' }));
    sessionUsageLimitConsumeResetCredit = vi.fn(async () => ({ ok: true, status: 'ready' }));
    sessionVendorPluginCatalogList = vi.fn(async () => ({ vendorPlugins: [] }));
    sessionSkillCatalogList = vi.fn(async () => ({ skills: [] }));
    createCliActionDepsParams = null;
    stageUsageLimitRecoveryMutation = vi.fn(async () => undefined);
    routeMocks.routeSessionUsageLimitRecoveryWaitResumeEnable.mockReset();
    routeMocks.routeSessionUsageLimitRecoveryWaitResumeCancel.mockReset();
    routeMocks.routeSessionUsageLimitRecoveryCheckNow.mockReset();
    routeMocks.routeSessionUsageLimitRecoverySwitchAccountNow.mockReset();
    qualifiedGroupApiMocks.read.mockReset();
    routeMocks.routeSessionUsageLimitRecoveryWaitResumeEnable.mockResolvedValue({ ok: true, status: 'waiting' });
    routeMocks.routeSessionUsageLimitRecoveryWaitResumeCancel.mockResolvedValue({ ok: true, status: 'cancelled' });
    routeMocks.routeSessionUsageLimitRecoveryCheckNow.mockResolvedValue({ ok: true, status: 'waiting' });
    routeMocks.routeSessionUsageLimitRecoverySwitchAccountNow.mockResolvedValue({ ok: true, status: 'waiting' });
  });

  function registerWithTransport(extraDeps: Partial<Parameters<typeof registerMachineSessionGoalRpcHandlers>[0]['deps']> = {}) {
    const rawSession = createSessionRecordFixture({
      id: 'resolved-session',
      metadata: '{}',
      path: '/repo',
      host: 'localhost',
      machineId: 'machine-1',
      encryptionMode: 'e2ee',
    });
    registerMachineSessionGoalRpcHandlers({
      rpcHandlerManager: {
        registerHandler: <TRequest, TResponse>(method: string, handler: RpcHandler<TRequest, TResponse>) => {
          handlers.set(method, async (raw: unknown, context) => await handler(raw as TRequest, context));
        },
      } satisfies RpcHandlerRegistrar,
      deps: {
        isUsageLimitRecoveryEnabled: async () => true,
        readStoredCredentials: async () => credentials,
        resolveSessionTransportContext: createSessionTransportResolverFixture(async () => ({
          ok: true,
          sessionId: 'resolved-session',
          rawSession,
          accountEncryptionCurrentness: {
            mode: 'e2ee', version: 1, signingKeyFingerprint: null,
            contentKeyFingerprint: 'content-fingerprint', updatedAt: 1,
            recipientEnvelopeReadiness: { status: 'available' },
          },
          ctx: {
            encryptionKey: new Uint8Array(32),
            encryptionVariant: 'legacy',
          },
          mode: 'e2ee',
        })),
        currentMachineId: 'machine-1',
        stageUsageLimitRecoveryMutation: async ({ mutation }) => {
          await stageUsageLimitRecoveryMutation(mutation);
        },
        createCliActionDeps: (input) => {
          createCliActionDepsParams = input;
          return {
            ...createCliActionDeps(input),
            sessionGoalSet,
            sessionGoalClear,
            sessionGoalGet,
            sessionUsageLimitWaitResumeEnable,
            sessionUsageLimitWaitResumeCancel,
            sessionUsageLimitCheckNow,
            sessionUsageLimitSwitchAccountNow,
            sessionUsageLimitConsumeResetCredit,
            sessionVendorPluginCatalogList,
            sessionSkillCatalogList,
          };
        },
        ...extraDeps,
      },
    });
  }

  it('routes inactive-session goal controls through CLI action deps', async () => {
    registerWithTransport();

    await expect(handlers.get(RPC_METHODS.DAEMON_SESSION_GOAL_SET)?.({
      sessionId: 'session-prefix',
      status: 'paused',
    })).resolves.toEqual({ ok: true });
    await expect(handlers.get(RPC_METHODS.DAEMON_SESSION_GOAL_CLEAR)?.({
      sessionId: 'session-prefix',
    })).resolves.toEqual({ ok: true });
    await expect(handlers.get(RPC_METHODS.DAEMON_SESSION_GOAL_GET)?.({
      sessionId: 'session-prefix',
    })).resolves.toEqual({ workState: null });

    expect(sessionGoalSet).toHaveBeenCalledWith({
      sessionId: 'resolved-session',
      status: 'paused',
      resumeInactiveWithInitialGoal: false,
    });
    expect(sessionGoalClear).toHaveBeenCalledWith({ sessionId: 'resolved-session' });
    expect(sessionGoalGet).toHaveBeenCalledWith({ sessionId: 'resolved-session' });
  });

  it('admits explicit wake intent only through the versioned daemon goal operation', async () => {
    registerWithTransport();
    const wake = handlers.get('daemon.sessionGoal.set.v2');
    expect(wake).toBeDefined();
    await expect(wake?.({ sessionId: 'session-prefix', objective: 'Finish the task',
      resumeInactiveWithInitialGoal: true, tokenBudget: null })).resolves.toEqual({ ok: true });
    expect(sessionGoalSet).toHaveBeenCalledWith({ sessionId: 'resolved-session', objective: 'Finish the task',
      resumeInactiveWithInitialGoal: true, tokenBudget: null });
    sessionGoalSet.mockClear();
    await expect(wake?.({ sessionId: 'session-prefix', status: 'paused',
      resumeInactiveWithInitialGoal: true })).resolves.toMatchObject({ errorCode: 'invalid_parameters' });
    await expect(wake?.({ sessionId: 'session-prefix', objective: 'Finish', unknownAuthority: true }))
      .resolves.toMatchObject({ ok: false, errorCode: 'invalid_parameters' });
    expect(sessionGoalSet).not.toHaveBeenCalled();
  });

  it('routes plaintext session goal controls with token-only credentials', async () => {
    const rawSession = createSessionRecordFixture({
      id: 'resolved-session',
      metadata: '{}',
      path: '/repo',
      host: 'localhost',
      machineId: 'machine-1',
      encryptionMode: 'plain',
    });
    registerWithTransport({
      readStoredCredentials: async () => tokenOnlyCredentials,
      resolveSessionTransportContext: createSessionTransportResolverFixture(async () => ({
        ok: true,
        sessionId: 'resolved-session',
        rawSession,
        accountEncryptionCurrentness: {
          mode: 'plain', version: 1, signingKeyFingerprint: null,
          contentKeyFingerprint: null, updatedAt: 1,
          recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' },
        },
        ctx: null,
        mode: 'plain',
      })),
    });

    await expect(handlers.get(RPC_METHODS.DAEMON_SESSION_GOAL_GET)?.({
      sessionId: 'session-prefix',
    })).resolves.toEqual({ workState: null });
    expect(createCliActionDepsParams).toMatchObject({
      credentials: tokenOnlyCredentials,
      mode: 'plain',
      ctx: null,
    });
  });

  it('returns stable invalid-parameter errors before dispatching malformed controls', async () => {
    registerWithTransport();

    const result = await handlers.get(RPC_METHODS.DAEMON_SESSION_GOAL_SET)?.({
      sessionId: 'session-prefix',
    });

    expect(result).toEqual({
      ok: false,
      errorCode: 'invalid_parameters',
      error: 'invalid_parameters',
    });
    expect(sessionGoalSet).not.toHaveBeenCalled();
  });

  it('routes inactive-session catalog list controls through CLI action deps', async () => {
    sessionVendorPluginCatalogList.mockResolvedValueOnce({
      vendorPlugins: [{ name: 'gmail', vendorPluginRef: 'plugin://gmail@openai-curated' }],
    });
    sessionSkillCatalogList.mockResolvedValueOnce({
      skills: [{ name: 'review', origin: 'codex_native' }],
    });
    registerWithTransport();

    await expect(handlers.get(RPC_METHODS.DAEMON_SESSION_VENDOR_PLUGIN_CATALOG_LIST)?.({
      sessionId: 'session-prefix',
      cwd: '/repo ',
    })).resolves.toEqual({
      vendorPlugins: [{ name: 'gmail', vendorPluginRef: 'plugin://gmail@openai-curated' }],
    });
    await expect(handlers.get(RPC_METHODS.DAEMON_SESSION_SKILL_CATALOG_LIST)?.({
      sessionId: 'session-prefix',
      cwd: '/repo ',
    })).resolves.toEqual({
      skills: [{ name: 'review', origin: 'codex_native' }],
    });

    expect(sessionVendorPluginCatalogList).toHaveBeenCalledWith({
      sessionId: 'resolved-session',
      cwd: '/repo ',
    });
    expect(sessionSkillCatalogList).toHaveBeenCalledWith({
      sessionId: 'resolved-session',
      cwd: '/repo ',
    });
  });

  it('makes the daemon handler the sole local inactive usage-limit control owner', async () => {
    const resumeInactiveSessionWhenUsageLimitReady = vi.fn(async () => true);
    const scheduleInactiveSessionUsageLimitRecoveryCheck = vi.fn();
    const cancelInactiveSessionUsageLimitRecoveryCheck = vi.fn();
    registerWithTransport({
      resumeInactiveSessionWhenUsageLimitReady,
      scheduleInactiveSessionUsageLimitRecoveryCheck,
      cancelInactiveSessionUsageLimitRecoveryCheck,
    });

    await expect(handlers.get(RPC_METHODS.DAEMON_SESSION_USAGE_LIMIT_WAIT_RESUME_ENABLE)?.({
      sessionId: 'session-prefix',
      issueFingerprint: 'usage-limit:session-prefix:reset',
      resumePromptMode: 'custom',
    })).resolves.toEqual({ ok: true, status: 'waiting', sessionId: 'resolved-session' });
    await expect(handlers.get(RPC_METHODS.DAEMON_SESSION_USAGE_LIMIT_WAIT_RESUME_CANCEL)?.({
      sessionId: 'session-prefix',
      issueFingerprint: 'usage-limit:session-prefix:reset',
      armedAtMs: 123,
      runtimeAuthRecoveryAttemptId: 'runtime-auth-attempt:exact-1',
    })).resolves.toEqual({ ok: true, status: 'cancelled', sessionId: 'resolved-session' });
    await expect(handlers.get(RPC_METHODS.DAEMON_SESSION_USAGE_LIMIT_CHECK_NOW)?.({
      sessionId: 'session-prefix',
      provider: ' codex ',
      resumePromptMode: 'custom',
    })).resolves.toEqual({ ok: true, status: 'waiting', sessionId: 'resolved-session' });
    await expect(handlers.get(RPC_METHODS.DAEMON_SESSION_USAGE_LIMIT_CHECK_NOW)?.({
      sessionId: 'session-prefix',
      provider: ' codex ',
      operation: 'switch_account_now',
      resumePromptMode: 'custom',
    })).resolves.toEqual({ ok: true, status: 'waiting', sessionId: 'resolved-session' });
    await expect(handlers.get(RPC_METHODS.DAEMON_SESSION_USAGE_LIMIT_CONSUME_RESET_CREDIT)?.({
      sessionId: 'session-prefix',
      provider: ' codex ',
      issueFingerprint: 'usage-limit:codex:turn-1',
      resumePromptMode: 'custom',
    })).resolves.toEqual({ ok: true, status: 'waiting', sessionId: 'resolved-session' });

    expect(routeMocks.routeSessionUsageLimitRecoveryWaitResumeEnable).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: 'resolved-session',
      currentMachineId: 'machine-1',
      stageUsageLimitRecoveryMutation: expect.any(Function),
    }));
    expect(routeMocks.routeSessionUsageLimitRecoveryWaitResumeCancel).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: 'resolved-session',
      stageUsageLimitRecoveryMutation: expect.any(Function),
    }));
    expect(routeMocks.routeSessionUsageLimitRecoveryCheckNow).toHaveBeenCalledTimes(2);
    expect(routeMocks.routeSessionUsageLimitRecoverySwitchAccountNow).toHaveBeenCalledTimes(1);
    expect(createCliActionDepsParams).toBeNull();
    expect(sessionUsageLimitWaitResumeEnable).not.toHaveBeenCalled();
    expect(sessionUsageLimitWaitResumeCancel).not.toHaveBeenCalled();
    expect(sessionUsageLimitCheckNow).not.toHaveBeenCalled();
    expect(sessionUsageLimitSwitchAccountNow).not.toHaveBeenCalled();
    expect(sessionUsageLimitConsumeResetCredit).not.toHaveBeenCalled();

    const daemonStage = routeMocks.routeSessionUsageLimitRecoveryWaitResumeEnable.mock.calls[0]?.[0]
      ?.stageUsageLimitRecoveryMutation;
    await daemonStage?.({
      v: 1,
      sessionId: 'resolved-session',
      mutationId: 'usage-mutation-1',
      fieldId: 'runtime.usageLimitRecovery',
      deliveryClass: 'durable_required',
      source: 'daemon',
      observedAt: 1,
      op: { kind: 'clear' },
    });
    expect(stageUsageLimitRecoveryMutation).toHaveBeenCalledWith(expect.objectContaining({
      fieldId: 'runtime.usageLimitRecovery',
      source: 'daemon',
    }));
  });

  it('opens only the approved Session for the stopped credit receiver', async () => {
    registerWithTransport();
    const sessionId = 'resolved-session';
    const callerInputAuthorization = ExternalActionExecutionAuthorizationV1Schema.parse({
      v: 1, token: 'fixture-admitted-root',
      binding: {
        accountId: 'owner', custodianAccountId: 'owner', authentication: { kind: 'account', tokenEpoch: 0 },
        serverIdentityId: 'home', machineId: 'machine-1', installationId: 'installation',
        actionId: SESSION_USAGE_LIMIT_RECOVERY_ACTION_IDS_V1.consumeResetCredit,
        requestId: 'fixture-request', requestEnvelopeDigest: 'a'.repeat(43),
        target: { kind: 'session', sessionId },
      },
    });
    const handler = handlers.get(RPC_METHODS.DAEMON_SESSION_USAGE_LIMIT_CONSUME_RESET_CREDIT);
    if (!handler) throw new Error('Stopped credit receiver was not registered');
    const context = { signal: new AbortController().signal, callerInputAuthorization };
    const input = { sessionId, issueFingerprint: 'usage-limit:codex:turn-1' };
    await expect(handler({ ...input, sessionId: 'another-session' }, context)).resolves.toMatchObject({
      ok: false, errorCode: 'session_usage_limit_recovery_control_target_unavailable',
    });
    expect(routeMocks.routeSessionUsageLimitRecoveryCheckNow).not.toHaveBeenCalled();
    await expect(handler(input, context)).resolves.toMatchObject({ ok: true, sessionId });
    expect(routeMocks.routeSessionUsageLimitRecoveryCheckNow).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ sessionId, request: expect.objectContaining(input) }));
  });

  it('uses a stopped Session\'s credit when the daemon runs the approved request itself', async () => {
    registerWithTransport();
    const sessionId = 'resolved-session';
    const decisionRoot = (decision: 'approve' | 'reject') => ExternalActionExecutionAuthorizationV1Schema.parse({
      v: 1, token: 'fixture-admitted-root',
      binding: {
        accountId: 'owner', custodianAccountId: 'owner', authentication: { kind: 'account', tokenEpoch: 0 },
        serverIdentityId: 'home', machineId: 'machine-1', installationId: 'installation',
        actionId: 'approval.request.decide', approvalDecisionAdmission: { artifactId: 'approval-1', decision },
        requestId: 'fixture-request', requestEnvelopeDigest: 'a'.repeat(43),
        target: { kind: 'machine', machineId: 'machine-1' },
      },
    });
    const handler = handlers.get(RPC_METHODS.DAEMON_SESSION_USAGE_LIMIT_CONSUME_RESET_CREDIT);
    if (!handler) throw new Error('Stopped credit receiver was not registered');
    const input = { sessionId, issueFingerprint: 'usage-limit:codex:turn-1' };
    const signal = new AbortController().signal;
    await expect(handler(input, { signal, callerInputAuthorization: decisionRoot('reject') })).resolves.toMatchObject({
      ok: false, errorCode: 'session_usage_limit_recovery_control_target_unavailable',
    });
    expect(routeMocks.routeSessionUsageLimitRecoveryCheckNow).not.toHaveBeenCalled();
    await expect(handler(input, { signal, callerInputAuthorization: decisionRoot('approve') })).resolves.toMatchObject({ ok: true, sessionId });
    expect(routeMocks.routeSessionUsageLimitRecoveryCheckNow).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ sessionId, request: expect.objectContaining(input) }));
  });

  it('reads a scalar recovery group policy from the qualified V4 owner', async () => {
    qualifiedGroupApiMocks.read.mockResolvedValueOnce({
      policy: { resumePromptMode: 'off' },
    });
    registerWithTransport();

    await handlers.get(RPC_METHODS.DAEMON_SESSION_USAGE_LIMIT_WAIT_RESUME_ENABLE)?.({
      sessionId: 'session-prefix',
    });
    const loadGroupPolicy = routeMocks.routeSessionUsageLimitRecoveryWaitResumeEnable
      .mock.calls[0]?.[0]?.resumePromptTierSources?.loadGroupPolicy;

    await expect(loadGroupPolicy?.({
      kind: 'group',
      serviceId: 'openai-codex',
      groupId: 'codex-main',
      profileId: null,
    })).resolves.toEqual({ resumePromptMode: 'off' });
    expect(qualifiedGroupApiMocks.read).toHaveBeenCalledWith({
      token: 'token-1',
      group: {
        service: {
          pluginId: 'happier.agent.codex',
          localId: 'openai-codex',
        },
        groupId: 'codex-main',
      },
    });
  });

  it('routes plain inactive usage-limit control with token-only credentials and no crypto context', async () => {
    const rawSession = createSessionRecordFixture({
      id: 'resolved-session',
      metadata: '{}',
      path: '/repo',
      host: 'localhost',
      machineId: 'machine-1',
      encryptionMode: 'plain',
    });
    registerWithTransport({
      readStoredCredentials: async () => tokenOnlyCredentials,
      resolveSessionTransportContext: createSessionTransportResolverFixture(async () => ({
        ok: true,
        sessionId: 'resolved-session',
        rawSession,
        accountEncryptionCurrentness: {
          mode: 'plain', version: 1, signingKeyFingerprint: null,
          contentKeyFingerprint: null, updatedAt: 1,
          recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' },
        },
        ctx: null,
        mode: 'plain',
      })),
    });

    await expect(handlers.get(RPC_METHODS.DAEMON_SESSION_USAGE_LIMIT_WAIT_RESUME_ENABLE)?.({
      sessionId: 'session-prefix',
    })).resolves.toEqual({ ok: true, status: 'waiting', sessionId: 'resolved-session' });

    expect(routeMocks.routeSessionUsageLimitRecoveryWaitResumeEnable).toHaveBeenCalledWith(expect.objectContaining({
      credentials: tokenOnlyCredentials,
      ctx: null,
      mode: 'plain',
    }));
    expect(createCliActionDepsParams).toBeNull();
  });

  it('preserves typed unavailable for retained E2EE usage-limit control without material', async () => {
    registerWithTransport({
      readStoredCredentials: async () => tokenOnlyCredentials,
      resolveSessionTransportContext: createSessionTransportResolverFixture(async () => ({
        ok: false,
        code: 'encryption_material_unavailable',
        sessionId: 'resolved-session',
      })),
    });

    await expect(handlers.get(RPC_METHODS.DAEMON_SESSION_USAGE_LIMIT_WAIT_RESUME_ENABLE)?.({
      sessionId: 'session-prefix',
    })).resolves.toEqual({
      ok: false,
      status: 'unsupported',
      sessionId: 'resolved-session',
      errorCode: 'encryption_material_unavailable',
    });
    expect(routeMocks.routeSessionUsageLimitRecoveryWaitResumeEnable).not.toHaveBeenCalled();
  });

  it('returns invalid-parameter errors for malformed daemon usage-limit controls', async () => {
    registerWithTransport();

    await expect(handlers.get(RPC_METHODS.DAEMON_SESSION_USAGE_LIMIT_WAIT_RESUME_ENABLE)?.({
      sessionId: 'session-prefix',
      issueFingerprint: '   ',
    })).resolves.toEqual({
      ok: false,
      status: 'malformed_response',
      errorCode: 'invalid_parameters',
    });

    expect(sessionUsageLimitWaitResumeEnable).not.toHaveBeenCalled();
  });

  it('fails closed for daemon usage-limit controls when the feature is disabled', async () => {
    registerWithTransport({
      isUsageLimitRecoveryEnabled: async () => false,
    });

    await expect(handlers.get(RPC_METHODS.DAEMON_SESSION_USAGE_LIMIT_WAIT_RESUME_ENABLE)?.({
      sessionId: 'session-prefix',
    })).resolves.toEqual({
      ok: false,
      status: 'unsupported',
      sessionId: 'session-prefix',
      errorCode: 'feature_disabled',
    });

    expect(sessionUsageLimitWaitResumeEnable).not.toHaveBeenCalled();
  });
});
