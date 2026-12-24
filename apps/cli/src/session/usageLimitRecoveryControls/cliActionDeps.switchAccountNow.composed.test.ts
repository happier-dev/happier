import axios from 'axios';
import tweetnacl from 'tweetnacl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SESSION_USAGE_LIMIT_RECOVERY_ACTION_IDS_V1 } from '@happier-dev/protocol/actions/actionIds';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { projectSessionAccessCapabilitiesV1 } from '@happier-dev/protocol';
import type { RpcHandler, RpcHandlerContext, RpcHandlerRegistrar } from '@/api/rpc/types';
import { registerMachineSessionGoalRpcHandlers } from '@/api/machine/rpcHandlers.sessionGoals';
import { DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V2 } from '@/daemon/connectedServices/accountGroups/selection/selectConnectedServiceAuthGroupCandidate';
import { ConnectedServiceAuthGroupSwitchCoordinator, InMemoryConnectedServiceAuthGroupSwitchLeaseRegistry,
  type ConnectedServiceAuthGroupSwitchState } from '@/daemon/connectedServices/accountGroups/switching/ConnectedServiceAuthGroupSwitchCoordinator';
import { handleConnectedServiceRuntimeAuthFailureForSession } from '@/daemon/connectedServices/runtimeAuth/handleConnectedServiceRuntimeAuthFailureForSession';
import type { ConnectedServiceRuntimeFailureClassification } from '@/daemon/connectedServices/runtimeAuth/types';
import * as controlHttp from '@/daemon/controlHttp';
import { legacyPidSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';
import { registerSessionControlHandlers } from '@/rpc/handlers/sessionControls';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import * as sessionRpc from '@/session/transport/rpc/sessionRpc';
import { createEmptyActionAutomationPort } from '@/testkit/actionTransportDeps';
import type { StoredCredentials } from '@/persistence';
import { createAccountEncryptionCurrentnessRequestFixture, createEncryptedSessionContentFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';

const sessionId = 'c123456789012345678901234';
const machineId = 'machine';
const serviceId = 'happier.agent.codex/openai-codex';
const groupId = 'two-accounts';
const plainAccount = { token: 'fixture', encryption: null } as const;
const machineKey = new Uint8Array(32).fill(41);
const contentRoot = new Uint8Array(32).fill(42);
const encryptedAccount: StoredCredentials = { token: 'fixture', encryption: { type: 'dataKey', machineKey, contentRoot,
  publicKey: tweetnacl.box.keyPair.fromSecretKey(machineKey).publicKey } };
const limited = {
  v: 1, scope: 'primary_session', status: 'failed', source: 'usage_limit', code: 'usage_limit',
  agentId: 'codex', agentTurnId: 'turn', occurredAt: 100,
  usageLimit: { v: 1, resetAtMs: null, retryAfterMs: null, quotaScope: 'account', recoverability: 'switch_account',
    connectedService: { serviceId: 'openai-codex', profileId: 'first', groupId: 'two-accounts' } },
} as const;

function createRegistrar() {
  const handlers = new Map<string, (raw: unknown, context?: RpcHandlerContext) => Promise<unknown>>();
  const registrar = { registerHandler: <TRequest, TResponse>(method: string, handler: RpcHandler<TRequest, TResponse>) => {
    handlers.set(method, async (raw, context) => await handler(raw as TRequest, context as RpcHandlerContext));
  } } satisfies RpcHandlerRegistrar;
  return { handlers, registrar };
}

/** The computer's pool of two accounts; only its stored state and the Session's process are substituted. */
function createPool(secondLeftPercent: number) {
  let current: ConnectedServiceAuthGroupSwitchState = { serviceId, groupId, activeProfileId: 'first', generation: 1,
    policy: { ...DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V2, strategy: 'priority', autoSwitch: true },
    members: ['first', 'second'].map((profileId, priority) => ({ profileId, priority, enabled: true, createdAtMs: 1 })),
    memberStatesByProfileId: new Map(['first', 'second'].map(profileId => [profileId, { quotaSnapshot: {
      capturedAtMs: 1_000, staleAfterMs: 60_000, effectiveRemainingPercent: profileId === 'second' ? secondLeftPercent : 0 } }])) };
  const changes: string[] = [];
  const coordinator = new ConnectedServiceAuthGroupSwitchCoordinator({ leases: new InMemoryConnectedServiceAuthGroupSwitchLeaseRegistry(),
    nowMs: () => 1_000, loadState: async () => current, applyGeneration: async () => ({ ok: true, mode: 'hot_apply' }),
    commitSwitch: async ({ toProfileId }) => {
      changes.push(toProfileId);
      return current = { ...current, activeProfileId: toProfileId, generation: current.generation + 1 };
    } });
  return { coordinator, changes };
}

// Home HTTP, the two sockets, the daemon's control port, the stored pool and the Session's process are the boundaries. The
// Action, its routing, the runner's and the Machine's own handlers, the switch request and the pool's own move stay real.
describe('Switch account now', () => {
  const checked = vi.fn(async () => ({ ok: true, status: 'waiting' }));
  const continued = vi.fn(async () => undefined);

  beforeEach(() => vi.clearAllMocks());
  afterEach(() => vi.restoreAllMocks());

  function createSwitch(options: Readonly<{ active?: boolean; turn?: 'failed' | 'in_progress'; account?: StoredCredentials; secondLeftPercent?: number; editor?: boolean }>) {
    const { active = true, turn = 'failed', account = plainAccount } = options;
    const pool = createPool(options.secondLeftPercent ?? 60);
    const metadata = createTestMetadata({ machineId, flavor: 'codex' });
    const readCurrentness = createAccountEncryptionCurrentnessRequestFixture(account);
    vi.spyOn(axios, 'get').mockImplementation(async url => {
      if (String(url).endsWith('/v1/account/encryption/currentness')) return await readCurrentness();
      if (String(url).includes(`/v2/sessions/${sessionId}`)) return { status: 200, data: { session: createSessionRecordFixture({
        id: sessionId, active, machineId, latestTurnId: 'turn', latestTurnStatus: turn, lastRuntimeIssue: limited,
        ...(options.editor ? { effectiveAccess: { v: 1, level: 'edit', sources: [], capabilities: projectSessionAccessCapabilitiesV1(
          { owner: false, grants: [{ accessLevel: 'edit', canApprovePermissions: false }] }) } } : {}),
        ...(account.encryption ? createEncryptedSessionContentFixture({ sessionId, metadata, machineKey, contentRoot, keyMadeByAccount: true })
          : { encryptionMode: 'plain', metadata: JSON.stringify(metadata) }) }) } };
      throw new Error(`Unexpected HTTP read: ${url}`);
    });
    const tracked = { trackingKey: legacyPidSessionTrackingKey(112), startedBy: 'daemon' as const, pid: 112, happySessionId: sessionId };
    vi.spyOn(controlHttp, 'daemonPost').mockImplementation(async (path, body) => {
      if (path !== '/connected-service-runtime-auth/failure') throw new Error(`Unexpected daemon request: ${path}`);
      const report = body as { sessionId: string; switchesThisTurn: number; classification: ConnectedServiceRuntimeFailureClassification };
      return { ok: true, result: await handleConnectedServiceRuntimeAuthFailureForSession({ ...report, getChildren: () => [tracked],
        switchCoordinator: pool.coordinator, continueAfterRuntimeAuthSwitch: continued,
        sourceAuthorization: { status: 'authorized', tracked, inactive: null,
          sourceBinding: { serviceId, groupId, profileId: 'first', generation: 1, credentialRevision: null } } }) };
    });
    const runner = createRegistrar();
    registerSessionControlHandlers(runner.registrar, { sessionId, isUsageLimitRecoveryEnabled: () => true,
      sessionRuntimeControls: { checkUsageLimitRecoveryNow: checked } });
    vi.spyOn(sessionRpc, 'callSessionRpc').mockImplementation(async ({ method, request }) =>
      await runner.handlers.get(method.slice(method.indexOf(':') + 1))!(request));
    const machine = createRegistrar();
    registerMachineSessionGoalRpcHandlers({ rpcHandlerManager: machine.registrar, deps: { currentMachineId: machineId,
      readStoredCredentials: async () => account, isUsageLimitRecoveryEnabled: () => true, stageUsageLimitRecoveryMutation: async () => undefined } });
    const common = { token: account.token, credentials: account, sessionId, serverId: 'home', serverIdentityId: 'home',
      serverHttpBaseUrl: 'https://home.example.test', isUsageLimitRecoveryEnabled: async () => true,
      machineActionDirectTargetTransport: { machineId, invoke: async (method: string, request: unknown) => await machine.handlers.get(method)!(request) } };
    const executor = createActionExecutor({ ...createCliActionDeps(account.encryption
      ? { ...common, mode: 'e2ee', ctx: { encryptionKey: new Uint8Array(32).fill(44), encryptionVariant: 'dataKey' } }
      : { ...common, mode: 'plain', ctx: null }), actionAutomations: createEmptyActionAutomationPort('owner') });
    return { changes: pool.changes, press: (surface: 'cli' | 'mcp') => executor.execute(SESSION_USAGE_LIMIT_RECOVERY_ACTION_IDS_V1.checkNow,
      { sessionId, operation: 'switch_account_now' }, { surface, bypassApprovals: true }) };
  }

  it.each([
    ['a live Session by CLI', 'cli', { active: true }],
    ['a live Session by an Agent tool', 'mcp', { active: true }],
    ['a stopped Session', 'cli', { active: false }],
    ['a live Session of an encrypted Account', 'cli', { active: true, account: encryptedAccount }],
  ] as const)('moves the pool once and continues once for %s', async (_name, surface, options) => {
    const { changes, press } = createSwitch(options);
    expect(await press(surface)).toMatchObject({ ok: true, result: { ok: true, status: 'switch_applied', sessionId } });
    expect(changes).toEqual(['second']);
    expect(continued).toHaveBeenCalledTimes(1);
    expect(checked).not.toHaveBeenCalled();
  });

  it.each([['cli', true], ['cli', false], ['mcp', true]] as const)('tells an editor that only the owner switches (%s, live: %s)', async (surface, active) => {
    const { changes, press } = createSwitch({ active, editor: true });
    expect(await press(surface)).toMatchObject({ ok: false, errorCode: 'permission_denied', error: expect.stringContaining('Only the Session owner') });
    expect(changes).toEqual([]);
    expect(checked).not.toHaveBeenCalled();
  });

  it.each([
    ['no other account has anything left', { secondLeftPercent: 0 }, 'session_usage_limit_recovery_control_no_eligible_member'],
    ['the Agent is answering again', { turn: 'in_progress' }, 'session_usage_limit_recovery_control_inactive'],
  ] as const)('says why nothing was switched when %s', async (_name, options, errorCode) => {
    const { changes, press } = createSwitch(options);
    const result = await press('cli');
    expect(JSON.stringify(result)).toContain(errorCode);
    expect(result).not.toMatchObject({ ok: true, result: { ok: true } });
    expect(changes).toEqual([]);
    expect(continued).not.toHaveBeenCalled();
    expect(checked).not.toHaveBeenCalled();
  });
});
