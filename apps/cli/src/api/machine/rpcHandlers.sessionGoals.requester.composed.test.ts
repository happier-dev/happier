import axios from 'axios';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildUsageLimitIssueFingerprint } from '@happier-dev/protocol/sessions/state/valueSchemas/usageLimitRecovery';
import { projectSessionAccessCapabilitiesV1 } from '@happier-dev/protocol';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';

import * as controlHttp from '@/daemon/controlHttp';
import { requesterActionContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import type { RequesterSessionRuntimeContext } from '@/daemon/sessionEncryption/requesterSessionCredentials';
import type { SessionUsageLimitRecoveryV1 } from '@happier-dev/protocol';
import { createAccountEncryptionCurrentnessFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { installAxiosRequestMethodAdapter } from '@/testkit/http/axiosAdapter';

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
  const stageAsRequester = vi.fn(async () => undefined);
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
    homeReads = [];
    sessions = { active: false, lastRuntimeIssue: issue };
    sessionAccount = {
      bootstrap: { credentials: requester, serverHttpBaseUrl: 'https://home.example.test', allowNativeAccountCredentials: false,
        isCurrent: async () => true },
      daemonSessionMutationCustody: { stage: stageAsRequester, stageWorkState: vi.fn() },
      readAccountSettingsSnapshot: () => ({ settings: {} }),
    } as unknown as RequesterSessionRuntimeContext;
    const armed = (id: string) => ({ ...row(id, 'owner'), metadata: JSON.stringify({ ...createTestMetadata({ machineId, flavor: 'codex' }),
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
      if (path === '/v1/account/encryption/currentness') return { status: 200, data: createAccountEncryptionCurrentnessFixture() };
      if (path === '/v2/sessions' || path === '/v2/sessions/archived') {
        return { status: 200, data: { sessions: [], nextCursor: null, hasNext: false } };
      }
      const session = visible[token]?.[path.split('/').at(-1)!];
      return session ? { status: 200, data: { session: { ...session, ...sessions } } } : { status: 404, data: { error: 'session_not_found' } };
    });
    vi.spyOn(axios, 'post').mockImplementation(async (url) => {
      const path = new URL(String(url)).pathname;
      if (path !== '/v2/sessions/lookup-by-tags') throw new Error(`Unexpected Home request: ${path}`);
      return { status: 200, data: { sessions: [] } };
    });
    installAxiosRequestMethodAdapter();
    registration = registerMachineSessionGoalRpcHandlers({
      rpcHandlerManager: { registerHandler: <TRequest, TResponse>(method: string, handler: RpcHandler<TRequest, TResponse>) => {
        handlers.set(method, async (raw, context) => await handler(raw as TRequest, context as RpcHandlerContext));
      } } satisfies RpcHandlerRegistrar,
      deps: {
        currentMachineId: machineId, readStoredCredentials: readInstalled, isUsageLimitRecoveryEnabled: () => true,
        stageUsageLimitRecoveryMutation: stage, resumeInactiveSessionWhenUsageLimitReady: resume,
        scheduleInactiveSessionUsageLimitRecoveryCheck: schedule, cancelInactiveSessionUsageLimitRecoveryCheck: cancel,
        withSessionAccountContext: async (sessionId, operation) => await operation(
          [requesterSessionId, waitingSessionId, finishedSessionId].includes(sessionId) ? sessionAccount : null),
        readInactiveSessionUsageLimitRecovery: (): SessionUsageLimitRecoveryV1 | null => null,
      },
    });
  });
  afterEach(() => vi.restoreAllMocks());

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
