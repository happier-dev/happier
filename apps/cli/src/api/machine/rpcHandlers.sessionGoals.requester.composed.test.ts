import axios from 'axios';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildUsageLimitIssueFingerprint } from '@happier-dev/protocol/sessions/state/valueSchemas/usageLimitRecovery';
import { projectSessionAccessCapabilitiesV1 } from '@happier-dev/protocol';
import { projectSessionRuntimeIssueForRecipientV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueMetadataV1';
import { RPC_METHODS, SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { SessionGoalSetRequestV1Schema } from '@happier-dev/protocol/sessions/work/state/sessionWorkStateRpc';
import { writeSessionGoalConditionFieldsV1 } from '@happier-dev/protocol/sessions/work/state/sessionWorkStateMerge';
import { readSessionWorkStateV1FromMetadata } from '@happier-dev/protocol/sessions/work/state/sessionWorkStateV1';

import { encodeBase64, encrypt } from '@/api/encryption';
import { configuration } from '@/configuration';
import * as controlHttp from '@/daemon/controlHttp';
import { requesterActionContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { createRequesterSessionAccountContextCustody } from '@/daemon/sessionEncryption/requesterSessionAccountContextCustody';
import { createRequesterSessionRuntimeContextResolver } from '@/daemon/sessionEncryption/requesterSessionCredentials';
import * as sessionRpc from '@/session/transport/rpc/sessionRpc';
import { mintSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';
import type { TrackedSession } from '@/daemon/types';
import type { RequesterSessionRuntimeContext } from '@/daemon/sessionEncryption/requesterSessionCredentials';
import type { SessionUsageLimitRecoveryV1 } from '@happier-dev/protocol';
import { createAccountEncryptionCurrentnessFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { installAxiosRequestMethodAdapter } from '@/testkit/http/axiosAdapter';

import { RpcHandlerManager } from '../rpc/RpcHandlerManager';
import { authorizeMachineRpcRequest } from './machineRpcAuthorization';
import type { RpcHandler, RpcHandlerContext, RpcHandlerRegistrar } from '../rpc/types';
import { registerMachineSessionGoalRpcHandlers } from './rpcHandlers.sessionGoals';

const machineId = 'machine-1';
const ownerSessionId = 'c111111111111111111111111';
const requesterSessionId = 'c222222222222222222222222';
const viewedSessionId = 'c333333333333333333333333';
const unprojectedSessionId = 'c333333333333333333333338';
const waitingSessionId = 'c555555555555555555555555';
const finishedSessionId = 'c666666666666666666666666';
const editedSessionId = 'c444444444444444444444444';
const owner = { token: 'owner-token', encryption: null } as const;
const requester = { token: 'requester-token', encryption: null } as const;
const issue = {
  v: 1, scope: 'primary_session', status: 'failed', source: 'usage_limit', code: 'usage_limit',
  agentId: 'codex', agentTurnId: 'turn', occurredAt: 100,
  usageLimit: { v: 1, resetAtMs: null, retryAfterMs: null, quotaScope: 'account', recoverability: 'wait' },
} as const;
const limitedInPool = { ...issue, usageLimit: { ...issue.usageLimit, recoverability: 'switch_account',
  connectedService: { serviceId: 'openai-codex', profileId: 'first', groupId: 'pool' } } } as const;
const issueFingerprint = buildUsageLimitIssueFingerprint(issue);
const controls = [
  ['enable', RPC_METHODS.DAEMON_SESSION_USAGE_LIMIT_WAIT_RESUME_ENABLE, { issueFingerprint, resumePromptMode: 'off' }],
  ['cancel', RPC_METHODS.DAEMON_SESSION_USAGE_LIMIT_WAIT_RESUME_CANCEL, { issueFingerprint, armedAtMs: 1 }],
  ['check now', RPC_METHODS.DAEMON_SESSION_USAGE_LIMIT_CHECK_NOW, {}],
  ['reset credit', RPC_METHODS.DAEMON_SESSION_USAGE_LIMIT_CONSUME_RESET_CREDIT, { issueFingerprint }],
] as const;

/** What the Machine receives from a person who may only Use it. `custody` is present when Home sealed their Account to this call. */
function granteeContext(custody: boolean): RpcHandlerContext {
  const callerInputAuthorization = { requesterAccountProjection: { [requesterActionContext]: {
    credentials: requester, serverHttpBaseUrl: 'https://home.example.test', isCurrent: async () => true,
  } } } as unknown as NonNullable<RpcHandlerContext['callerInputAuthorization']>;
  return {
    signal: new AbortController().signal,
    machineAdmission: { actorAccountId: 'requester', custodianAccountId: 'owner', machineId, installationId: 'installation',
      role: 'use', encryptionMode: 'plain' },
    ...(custody ? { callerInputAuthorization } : {}),
  };
}

describe('Machine Session controls requested by someone other than the installed Account', () => {
  const handlers = new Map<string, (raw: unknown, context?: RpcHandlerContext) => Promise<unknown>>();
  const readInstalled = vi.fn(async () => owner);
  const stage = vi.fn(async () => undefined);
  const resume = vi.fn(async () => true);
  const schedule = vi.fn(async () => undefined);
  const cancel = vi.fn(async () => undefined);
  const checkRuntimeAuthUsageLimitRecovery = vi.fn(async (_input: { sessionId: string; attemptId: string }): Promise<unknown> => ({ ok: true, status: 'waiting' }));
  let hasOwnerRecovery: boolean;
  let editedSessionMetadata: Record<string, unknown> | null;
  const stageAsRequester = vi.fn(async () => undefined);
  let machine: RpcHandlerManager;
  let mode: 'plain' | 'e2ee';
  const requesterEncryption = { type: 'legacy', secret: new Uint8Array(32).fill(19) } as const;
  const trackedSessions = new Map<TrackedSession['trackingKey'], TrackedSession>();
  let registration: ReturnType<typeof registerMachineSessionGoalRpcHandlers>;
  /** What the daemon retained when the requester's Session started here; null when it retained nothing. */
  let sessionAccount: RequesterSessionRuntimeContext | null;
  let homeReads: string[];
  /** What every Session on this Home is doing: stopped on a wait, or stopped or live on a used-up pool account. */
  let sessions: Readonly<{ active: boolean; lastRuntimeIssue: typeof issue | typeof limitedInPool }>;
  const expectNoEffect = () => {
    for (const effect of [stage, stageAsRequester, resume, schedule, cancel]) expect(effect).not.toHaveBeenCalled();
  };

  beforeEach(() => {
    vi.clearAllMocks();
    hasOwnerRecovery = false;
    editedSessionMetadata = null;
    homeReads = [];
    mode = 'plain';
    trackedSessions.clear();
    sessions = { active: false, lastRuntimeIssue: issue };
    sessionAccount = {
      bootstrap: { credentials: requester, serverHttpBaseUrl: 'https://home.example.test', allowNativeAccountCredentials: false,
        isCurrent: async () => true },
      daemonSessionMutationCustody: { stage: stageAsRequester, stageWorkState: vi.fn() },
      readAccountSettingsSnapshot: () => ({ settings: {} }),
    } as unknown as RequesterSessionRuntimeContext;
    const armed = (id: string) => ({ ...row(id, 'owner'), metadata: JSON.stringify({ ...createTestMetadata({ machineId, flavor: 'claude' }),
      sessionUsageLimitRecoveryV1: { v: 1, status: 'waiting', issueFingerprint, armedAtMs: 100, resetAtMs: null, nextCheckAtMs: null,
        attemptCount: 0, maxAttempts: 5, lastProbeError: null, selectedAuth: { kind: 'native' }, resumePromptMode: 'off' } }) });
    const row = (id: string, level: 'owner' | 'edit' | 'view') => createSessionRecordFixture({
      id, encryptionMode: 'plain', machineId, latestTurnId: 'turn', latestTurnStatus: 'failed', lastRuntimeIssue: issue,
      metadata: JSON.stringify(createTestMetadata({ machineId, flavor: 'codex' })),
      effectiveAccess: { v: 1, level, sources: level === 'owner' ? [{ kind: 'owner' }] : [],
        capabilities: projectSessionAccessCapabilitiesV1(level === 'owner' ? { owner: true, grants: [] }
          : { owner: false, grants: [{ accessLevel: level, canApprovePermissions: false }] }) },
    });
    const visible: Record<string, Record<string, ReturnType<typeof row>>> = {
      [owner.token]: { [ownerSessionId]: row(ownerSessionId, 'owner'), [editedSessionId]: row(editedSessionId, 'owner') },
      [requester.token]: { [requesterSessionId]: row(requesterSessionId, 'owner'), [viewedSessionId]: row(viewedSessionId, 'view'),
        [unprojectedSessionId]: { ...row(unprojectedSessionId, 'edit'), effectiveAccess: undefined },
        [editedSessionId]: row(editedSessionId, 'edit'), [waitingSessionId]: armed(waitingSessionId),
        [finishedSessionId]: { ...armed(finishedSessionId), latestTurnStatus: 'completed' } },
    };
    // Home HTTP is the boundary: each Account sees only the Sessions it may open.
    vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
      const path = new URL(String(url)).pathname;
      const token = String(new Headers(config?.headers as Record<string, string>).get('authorization')).replace('Bearer ', '');
      homeReads.push(`${token} ${path}`);
      const encryptionMode = token === requester.token ? mode : 'plain';
      if (path === '/v1/account/encryption/currentness') return { status: 200,
        data: createAccountEncryptionCurrentnessFixture({ mode: encryptionMode }) };
      if (path === '/v2/sessions' || path === '/v2/sessions/archived') {
        return { status: 200, data: { sessions: [], nextCursor: null, hasNext: false } };
      }
      const session = visible[token]?.[path.split('/').at(-1)!];
      const goalMetadata = session?.id === editedSessionId && editedSessionMetadata
        ? { metadata: JSON.stringify(editedSessionMetadata) } : {};
      const content = session && encryptionMode === 'e2ee'
        ? { encryptionMode, metadata: encodeBase64(encrypt(requesterEncryption.secret, 'legacy', JSON.parse(session.metadata))) } : {};
      const isRecoveryFixture = hasOwnerRecovery && session?.id === editedSessionId;
      const ownerRecovery = isRecoveryFixture && token === owner.token ? {
        metadata: JSON.stringify({ ...JSON.parse(session.metadata), sessionUsageLimitRecoveryV1: {
          ...JSON.parse(armed(waitingSessionId).metadata).sessionUsageLimitRecoveryV1,
          issueFingerprint: buildUsageLimitIssueFingerprint(sessions.lastRuntimeIssue),
          runtimeAuthRecoveryAttemptId: 'owner-attempt',
        } }),
      } : {};
      const lastRuntimeIssue = isRecoveryFixture
        ? projectSessionRuntimeIssueForRecipientV1(sessions.lastRuntimeIssue, token === owner.token)
        : sessions.lastRuntimeIssue;
      return session ? { status: 200, data: { session: { ...session, ...sessions, lastRuntimeIssue, ...goalMetadata, ...content, ...ownerRecovery } } }
        : { status: 404, data: { error: 'session_not_found' } };
    });
    vi.spyOn(axios, 'post').mockImplementation(async (url) => {
      const path = new URL(String(url)).pathname;
      if (path !== '/v2/sessions/lookup-by-tags') throw new Error(`Unexpected Home request: ${path}`);
      return { status: 200, data: { sessions: [] } };
    });
    installAxiosRequestMethodAdapter();
    const custody = createRequesterSessionAccountContextCustody({
      trackedSessions,
      externalActionAccountId: 'owner', serverId: configuration.activeServerId, machineId, isRetired: () => false,
      resolveRequesterSessionRuntimeContext: createRequesterSessionRuntimeContextResolver({
        trackedSessions, getCreateRuntime: () => null, recoverBootstrap: async () => null,
      }),
    });
    machine = new RpcHandlerManager({
      scopePrefix: machineId, localMachineId: machineId, encryptionMode: 'plain', logger: () => {},
      authorizeRequest: (request, source) => authorizeMachineRpcRequest(request, {
        machineId, resolveCustodianAccountId: async () => 'owner', resolveInstallationId: () => 'installation',
        verifyMachineAdmission: async () => true,
      }, source === 'authenticated_home_socket' ? source : undefined),
    });
    registration = registerMachineSessionGoalRpcHandlers({
      rpcHandlerManager: { registerHandler: <TRequest, TResponse>(method: string, handler: RpcHandler<TRequest, TResponse>) => {
        machine.registerHandler(method, handler);
        handlers.set(method, async (raw, context) => await handler(raw as TRequest, context as RpcHandlerContext));
      } } satisfies RpcHandlerRegistrar,
      deps: {
        currentMachineId: machineId, readStoredCredentials: readInstalled, isUsageLimitRecoveryEnabled: () => true,
        stageUsageLimitRecoveryMutation: stage, resumeInactiveSessionWhenUsageLimitReady: resume,
        scheduleInactiveSessionUsageLimitRecoveryCheck: schedule, cancelInactiveSessionUsageLimitRecoveryCheck: cancel,
        withSessionAccountContext: async (sessionId, operation, attribution, signal) =>
          [...trackedSessions.values()].some(session => session.happySessionId === sessionId) ? await custody.withSessionAccountContext(sessionId, operation, attribution, signal)
            : await operation([requesterSessionId, waitingSessionId, finishedSessionId].includes(sessionId) ? sessionAccount : null),
        checkRuntimeAuthUsageLimitRecovery,
        readInactiveSessionUsageLimitRecovery: (): SessionUsageLimitRecoveryV1 | null => null,
      },
    });
  });
  afterEach(() => vi.restoreAllMocks());

  function retainRequester(id: string) {
    const source = sessionAccount!;
    const attribution = { accountId: 'requester', serverId: configuration.activeServerId, machineId, installationId: 'installation' };
    const trackingKey = mintSessionTrackingKey();
    trackedSessions.set(trackingKey, {
      trackingKey, startedBy: 'daemon', pid: 1, happySessionId: id,
      requesterWorkAttributionV1: attribution,
      requesterSessionRuntimeContext: {
        ...source, isCurrent: async () => true,
        bootstrap: { ...source.bootstrap, attribution, getBoundSessionId: () => id,
          accountEncryptionMode: mode,
          credentials: mode === 'e2ee' ? { ...requester, encryption: requesterEncryption } : requester },
      },
    });
  }

  async function pressCard(method: string, input: Readonly<Record<string, unknown>>, actorAccountId = 'requester') {
    // Home's ordinary Machine route supplies the admission stamp and the request, without an Action carrier.
    return await machine.handleRequest({
      method: `${machineId}:${method}`,
      params: input,
      callerAuthority: 'present_user',
      machineAdmission: { ...granteeContext(false).machineAdmission!, actorAccountId },
    }, undefined, 'authenticated_home_socket');
  }

  it.each(['plain', 'e2ee'] as const)('arms a wait after an ordinary Machine request for the requester\'s %s Session', async encryptionMode => {
    mode = encryptionMode;
    retainRequester(requesterSessionId);
    await expect(pressCard(RPC_METHODS.DAEMON_SESSION_USAGE_LIMIT_WAIT_RESUME_ENABLE,
      { sessionId: requesterSessionId, issueFingerprint, resumePromptMode: 'off' },
    )).resolves.toMatchObject({ ok: true, status: 'waiting' });
    expect(stageAsRequester).toHaveBeenCalledWith(expect.objectContaining({
      rawSession: expect.objectContaining({ id: requesterSessionId, encryptionMode }),
      mutation: expect.objectContaining({ op: expect.objectContaining({ value: expect.objectContaining({ issueFingerprint }) }) }),
    }));
    expect(readInstalled).not.toHaveBeenCalled();
    expect(homeReads.every(read => read.startsWith(requester.token))).toBe(true);
  });

  it('lets the requester check and cancel their stored wait through the Machine route', async () => {
    retainRequester(waitingSessionId);
    await expect(pressCard(RPC_METHODS.DAEMON_SESSION_USAGE_LIMIT_CHECK_NOW,
      { sessionId: waitingSessionId })).resolves.toMatchObject({ ok: true, status: 'waiting' });
    await expect(pressCard(RPC_METHODS.DAEMON_SESSION_USAGE_LIMIT_WAIT_RESUME_CANCEL,
      { sessionId: waitingSessionId, issueFingerprint, armedAtMs: 100 })).resolves.toMatchObject({ ok: true, status: 'cancelled' });
    expect(cancel).toHaveBeenCalledWith(expect.objectContaining({ sessionId: waitingSessionId, issueFingerprint, armedAtMs: 100 }));
    expect(readInstalled).not.toHaveBeenCalled();
    expect(stage).not.toHaveBeenCalled();
  });

  it('directs a manual switch to the requester\'s live Session through the same route', async () => {
    retainRequester(requesterSessionId);
    sessions = { active: true, lastRuntimeIssue: limitedInPool };
    const effect = vi.spyOn(controlHttp, 'daemonPost').mockResolvedValue({
      ok: true, result: { status: 'switch_attempted', result: { status: 'switched' } },
    });
    await expect(pressCard(RPC_METHODS.DAEMON_SESSION_USAGE_LIMIT_CHECK_NOW,
      { sessionId: requesterSessionId, operation: 'switch_account_now' })).resolves.toMatchObject({ ok: true, status: 'switch_applied' });
    expect(effect).toHaveBeenCalledWith('/connected-service-runtime-auth/failure',
      expect.objectContaining({ sessionId: requesterSessionId }), expect.anything());
    expect(readInstalled).not.toHaveBeenCalled();
  });

  it('refuses another Machine guest on the requester\'s Session without reading either Account', async () => {
    retainRequester(requesterSessionId);
    await expect(pressCard(RPC_METHODS.DAEMON_SESSION_USAGE_LIMIT_WAIT_RESUME_ENABLE,
      { sessionId: requesterSessionId, issueFingerprint, resumePromptMode: 'off' }, 'another-account',
    )).resolves.toMatchObject({ ok: false, errorCode: 'requester_session_not_current' });
    expect(homeReads).toEqual([]);
    expect(readInstalled).not.toHaveBeenCalled();
    expectNoEffect();
  });

  it('discloses missing Account material only to the scoped Session requester', async () => {
    const trackingKey = mintSessionTrackingKey();
    const attribution = { accountId: 'requester', serverId: 'home-identity', machineId, installationId: 'installation' };
    trackedSessions.set(trackingKey, {
      trackingKey, startedBy: 'daemon', pid: 1, happySessionId: requesterSessionId,
      scopedSessionRequester: { attribution, homeServerIdentityId: 'home-identity' },
    });
    const input = { sessionId: requesterSessionId };
    await expect(pressCard(RPC_METHODS.DAEMON_SESSION_USAGE_LIMIT_CHECK_NOW, input, 'another-account'))
      .resolves.toMatchObject({ ok: false, errorCode: 'requester_session_not_current' });
    await expect(pressCard(RPC_METHODS.DAEMON_SESSION_USAGE_LIMIT_CHECK_NOW, input))
      .resolves.toMatchObject({ ok: false, errorCode: 'requester_account_material_unavailable' });
    expect(homeReads).toEqual([]);
    expect(readInstalled).not.toHaveBeenCalled();
    expectNoEffect();
  });

  it.each(controls)('refuses %s on the owner\'s Session from a Machine Use grantee before any read or effect', async (_name, method, input) => {
    await expect(handlers.get(method)!({ sessionId: ownerSessionId, ...input }, granteeContext(false)))
      .resolves.toMatchObject({ ok: false, errorCode: 'target_unavailable' });
    expect(readInstalled).not.toHaveBeenCalled();
    expect(homeReads).toEqual([]);
    expectNoEffect();
  });

  it.each(controls)('never opens the owner\'s Session as the owner for %s when the grantee\'s Account is admitted', async (_name, method, input) => {
    await expect(handlers.get(method)!({ sessionId: ownerSessionId, ...input }, granteeContext(true)))
      .resolves.toMatchObject({ ok: false, errorCode: 'session_not_found' });
    expect(homeReads.filter(read => read.startsWith(owner.token))).toEqual([]);
    expectNoEffect();
  });

  it.each(controls)('refuses %s on a Session the requester may only view', async (_name, method, input) => {
    await expect(handlers.get(method)!({ sessionId: viewedSessionId, ...input }, granteeContext(true)))
      .resolves.toMatchObject({ ok: false, errorCode: 'target_unavailable' });
    expectNoEffect();
  });

  it('refuses recovery when Home sent no access facts for the requester', async () => {
    await expect(handlers.get(RPC_METHODS.DAEMON_SESSION_USAGE_LIMIT_WAIT_RESUME_ENABLE)!(
      { sessionId: unprojectedSessionId, issueFingerprint, resumePromptMode: 'off' }, granteeContext(true),
    )).resolves.toMatchObject({ ok: false, errorCode: 'target_unavailable' });
    expectNoEffect();
  });

  it('arms recovery on the requester\'s own Session with writes that run as the requester', async () => {
    await expect(handlers.get(RPC_METHODS.DAEMON_SESSION_USAGE_LIMIT_WAIT_RESUME_ENABLE)!(
      { sessionId: requesterSessionId, issueFingerprint, resumePromptMode: 'off' }, granteeContext(true),
    )).resolves.toMatchObject({ ok: true, status: 'waiting', sessionId: requesterSessionId });
    expect(stageAsRequester).toHaveBeenCalledTimes(1);
    expect(stage).not.toHaveBeenCalled();
    expect(homeReads.filter(read => read.startsWith(owner.token))).toEqual([]);
  });

  it('runs the scheduled check on the requester\'s Session as the requester', async () => {
    await handlers.get(RPC_METHODS.DAEMON_SESSION_USAGE_LIMIT_WAIT_RESUME_ENABLE)!(
      { sessionId: requesterSessionId, issueFingerprint, resumePromptMode: 'off' }, granteeContext(true));
    const scheduled = vi.mocked(schedule).mock.calls as unknown as ReadonlyArray<readonly [{ runCheckNow(): Promise<unknown> }]>;
    homeReads = [];
    await scheduled[0]![0].runCheckNow();
    expect(homeReads).toContain(`${requester.token} /v2/sessions/${requesterSessionId}`);
    expect(homeReads.filter(read => read.startsWith(owner.token))).toEqual([]);
    expect(stage).not.toHaveBeenCalled();
  });

  it.each(controls)('refuses %s on the requester\'s own Session when this Machine cannot open their Account later', async (_name, method, input) => {
    sessionAccount = null;
    await expect(handlers.get(method)!({ sessionId: requesterSessionId, ...input }, granteeContext(true)))
      .resolves.toMatchObject({ ok: false, errorCode: 'target_unavailable' });
    expectNoEffect();
  });

  it('arms recovery for an Editor of the owner\'s Session through the owner\'s custody', async () => {
    await expect(handlers.get(RPC_METHODS.DAEMON_SESSION_USAGE_LIMIT_WAIT_RESUME_ENABLE)!(
      { sessionId: editedSessionId, issueFingerprint, resumePromptMode: 'off' }, granteeContext(true),
    )).resolves.toMatchObject({ ok: true, status: 'waiting' });
    expect(stage).toHaveBeenCalledTimes(1);
    expect(stageAsRequester).not.toHaveBeenCalled();
  });

  it('checks a stopped Session from an Editor using the owner’s recovery attempt', async () => {
    sessions = { active: false, lastRuntimeIssue: limitedInPool };
    hasOwnerRecovery = true;
    checkRuntimeAuthUsageLimitRecovery.mockResolvedValueOnce({
      ok: true, status: 'waiting',
      uxDiagnostic: { code: 'provider_account_adoption_mismatch', failurePhase: 'post_switch_verification', source: 'manual_auth_switch',
        serviceId: 'openai-codex', profileId: 'first', groupId: 'pool', retryable: false, suggestedActions: [] },
    });
    const result = await handlers.get(RPC_METHODS.DAEMON_SESSION_USAGE_LIMIT_CHECK_NOW)!(
      { sessionId: editedSessionId, agentId: 'claude', resumePromptMode: 'off' }, granteeContext(true),
    );
    expect(result).toMatchObject({ ok: true, status: 'waiting', sessionId: editedSessionId });
    expect(result).not.toHaveProperty('uxDiagnostic');
    expect(checkRuntimeAuthUsageLimitRecovery).toHaveBeenCalledExactlyOnceWith({ sessionId: editedSessionId, attemptId: 'owner-attempt' });
    expect(homeReads).toEqual(expect.arrayContaining([
      `${requester.token} /v2/sessions/${editedSessionId}`,
      `${owner.token} /v2/sessions/${editedSessionId}`,
    ]));
  });

  it.each([['live', true], ['stopped', false]] as const)('moves only the pool of a %s Session\'s own Account', async (_name, active) => {
    sessions = { active, lastRuntimeIssue: limitedInPool };
    const reports = vi.spyOn(controlHttp, 'daemonPost').mockResolvedValue({ ok: true, result: { status: 'switch_attempted', result: { status: 'switched' } } });
    const press = (sessionId: string, context?: RpcHandlerContext) => handlers.get(RPC_METHODS.DAEMON_SESSION_USAGE_LIMIT_CHECK_NOW)!(
      { sessionId, operation: 'switch_account_now' }, context);
    await expect(press(editedSessionId, granteeContext(true))).resolves.toMatchObject({ ok: false, errorCode: 'permission_denied' });
    expect(reports).not.toHaveBeenCalled();
    // The owner of that Session, and the requester in their own, move their own pool.
    for (const [sessionId, context] of [[editedSessionId, undefined], [requesterSessionId, granteeContext(true)]] as const) {
      reports.mockClear();
      await expect(press(sessionId, context)).resolves.toMatchObject({ ok: true, status: 'switch_applied', sessionId });
      expect(reports).toHaveBeenCalledExactlyOnceWith('/connected-service-runtime-auth/failure', expect.objectContaining({ sessionId }), expect.anything());
    }
    // Without the requester's Account here, the move would fall to the installed one.
    reports.mockClear();
    sessionAccount = null;
    await expect(press(requesterSessionId, granteeContext(true))).resolves.toMatchObject({ ok: false, errorCode: 'target_unavailable' });
    expect(reports).not.toHaveBeenCalled();
  });

  it('restores the requester\'s wait after a daemon start', async () => {
    await registration.restoreSessionAccountUsageLimitRecovery(waitingSessionId);
    expect(schedule).toHaveBeenCalledWith(expect.objectContaining({ sessionId: waitingSessionId }));
    expect(homeReads.filter(read => read.startsWith(owner.token))).toEqual([]);
  });

  it('ends the requester\'s stored wait after a daemon start when the Session went on without it', async () => {
    await registration.restoreSessionAccountUsageLimitRecovery(finishedSessionId);
    expect(schedule).not.toHaveBeenCalled();
    expect(stageAsRequester).toHaveBeenCalledWith(expect.objectContaining({ mutation: expect.objectContaining({
      op: { kind: 'set', value: expect.objectContaining({ status: 'cancelled', nextCheckAtMs: null }) } }) }));
    expect(stage).not.toHaveBeenCalled();
    expect(homeReads.filter(read => read.startsWith(owner.token))).toEqual([]);
  });

  it.each([
    ['a command with saved values', { kind: 'command', input: { command: 'report fixture',
      env: { FIXTURE_VALUE: 'happier:shared-secret:v1:fixture' } }, report: { kind: 'reading' } }],
    ['a command', { kind: 'command', input: { command: 'report fixture' }, report: { kind: 'reading' } }],
    ['a Project script', { kind: 'project_script', input: { workspace: { serverId: 'home', workspaceId: 'other', machineId: 'other-machine', rootPath: '/work' },
      selection: { kind: 'named', name: 'measure' } }, report: { kind: 'reading' } }],
    ['an app reading', { kind: 'reading', binding: { action: { pluginId: 'fixture.metrics', localId: 'latency' }, inputs: {}, rangeInput: 'period',
      granularity: 'hour', measure: 'p95', unit: 's', subject: 'checkout' }, range: { from: 0, to: 1 } }],
    ['a Review', { kind: 'review', round: { reviewId: 'review', roundOrdinal: 1 } }],
  ])('refuses %s as a new Goal source from the Session editor on the Machine route', async (_name, source) => {
    const condition = source.kind === 'review' ? {
      id: 'report', name: 'Report', kind: 'qualitative', words: 'The Review is clear', mustStay: false, proof: 'independent', source,
    } : {
      id: 'report', name: 'Report', kind: 'measure', unit: 's', target: '2', comparator: 'lt',
      precision: 1, mustStay: false, proof: 'self', measure: 'p95', subject: 'checkout', source,
    };
    const handler = handlers.get(RPC_METHODS.DAEMON_SESSION_GOAL_SET_CONDITIONS)!;
    await expect(handler({ sessionId: editedSessionId, conditions: [condition] }, granteeContext(true)))
      .resolves.toMatchObject({ ok: false, errorCode: 'permission_denied' });
    expectNoEffect();
  });

  it('saves a target change at the read Goal revision when the editor keeps the source', async () => {
    const condition = {
      id: 'report', name: 'Report', kind: 'measure', unit: 's', target: '2', comparator: 'lt',
      precision: 1, mustStay: false, proof: 'self',
      source: { kind: 'command', input: { command: 'report fixture',
        env: { FIXTURE_VALUE: 'happier:shared-secret:v1:fixture' } }, report: { kind: 'reading' } },
    } as const;
    const goal = {
      id: 'goal', kind: 'goal', origin: 'happier', title: 'Review the report', status: 'active',
      updatedAt: 1, revision: 'goal-revision', conditions: [{ ...condition }],
    } as const;
    editedSessionMetadata = {
      ...createTestMetadata({ machineId, flavor: 'codex' }),
      sessionWorkStateV1: { v: 1, backendId: 'happier', updatedAt: 1, primaryItemId: goal.id, items: [goal] },
    };
    expect(readSessionWorkStateV1FromMetadata(editedSessionMetadata)?.items[0]).toMatchObject({
      revision: goal.revision, conditions: [condition],
    });
    sessions = { ...sessions, active: true };
    const handler = handlers.get(RPC_METHODS.DAEMON_SESSION_GOAL_SET_CONDITIONS)!;
    const grantee = granteeContext(true);
    const person: RpcHandlerContext = {
      ...grantee, callerAuthority: 'present_user', actingAccountId: 'requester',
      callerInputAuthorization: {
        ...grantee.callerInputAuthorization!,
        v: 1, token: 'fixture-admission',
        binding: {
          accountId: 'requester', custodianAccountId: 'owner', serverIdentityId: 'home',
          authentication: { kind: 'account', tokenEpoch: 0 },
          machineId, installationId: 'installation', target: { kind: 'machine', machineId },
          actionId: 'session.goal.set', requestId: 'fixture-goal-edit', requestEnvelopeDigest: 'A'.repeat(43),
        },
      },
    };
    const changedTarget = { ...condition, target: '3' };
    // The running Session receives the Machine's RPC through Home and applies its Goal writer.
    const relay = vi.spyOn(sessionRpc, 'callSessionRpc').mockImplementation(async ({ method, request, token }) => {
      expect(method).toBe(`${editedSessionId}:${SESSION_RPC_METHODS.SESSION_GOAL_SET_CONDITIONS}`);
      expect(token).toBe(requester.token);
      const edit = SessionGoalSetRequestV1Schema.parse(request);
      expect(edit.expectedRevision).toBe(goal.revision);
      if (!editedSessionMetadata) throw new Error('Missing Goal metadata');
      const result = writeSessionGoalConditionFieldsV1(editedSessionMetadata, {
        ...(edit.conditions === undefined ? {} : { conditions: edit.conditions }),
        ...(edit.expectedRevision === undefined ? {} : { expectedRevision: edit.expectedRevision }),
      }, 2);
      if (result.ok) editedSessionMetadata = result.metadata;
      return result.ok ? { workState: result.workState } : result;
    });

    await expect(handler({ sessionId: editedSessionId, conditions: [changedTarget] }, person))
      .resolves.toMatchObject({ workState: { items: [{ conditions: [changedTarget] }] } });
    const saved = readSessionWorkStateV1FromMetadata(editedSessionMetadata);
    expect(saved).toMatchObject({ items: [{ conditions: [changedTarget], revision: expect.any(String) }] });
    expect(saved?.items[0]?.revision).not.toBe(goal.revision);

    const changedSource = { ...changedTarget, source: { ...condition.source,
      input: { ...condition.source.input, command: 'other report fixture' } } };
    await expect(handler({ sessionId: editedSessionId, conditions: [changedSource] }, person))
      .resolves.toMatchObject({ ok: false, errorCode: 'permission_denied' });
    expect(relay).toHaveBeenCalledTimes(1);
    expect(readSessionWorkStateV1FromMetadata(editedSessionMetadata)).toEqual(saved);
  });

  it('refuses a viewer\'s Goal change on the same admission', async () => {
    await expect(handlers.get(RPC_METHODS.DAEMON_SESSION_GOAL_CLEAR)!({ sessionId: viewedSessionId }, granteeContext(true)))
      .resolves.toMatchObject({ ok: false, errorCode: 'target_unavailable' });
  });

  it.each([
    ['skill', RPC_METHODS.DAEMON_SESSION_SKILL_CATALOG_LIST],
    ['vendor plugin', RPC_METHODS.DAEMON_SESSION_VENDOR_PLUGIN_CATALOG_LIST],
  ])('refuses the %s catalog of the owner\'s Session before any read', async (_name, method) => {
    await expect(handlers.get(method)!({ sessionId: ownerSessionId }, granteeContext(false)))
      .resolves.toMatchObject({ ok: false, errorCode: 'target_unavailable' });
    expect(homeReads).toEqual([]);
  });
});
